# Security Architecture & Audit — AevumX402 Gate

**Contract:** `contracts/src/AevumX402Gate.sol`  
**API Server:** `server/index.mjs` (x402-style settle-then-prove HTTP 402 flow)  
**Compiler:** `solc 0.8.24`, `evm_version = "shanghai"`, `optimizer = true`, `runs = 200`, `bytecode_hash = "none"`, `cbor_metadata = false`, `ffi = false`  
**Target Token:** Official QDay Aevum `tUSD8` (`0x456569838f1d43009A91ebA4263147Afd7233483`, FiatTokenV2, `name = "tUSD8"`, `version = "2"`, `decimals = 6` — verified live via `node scripts/live-readonly-check.mjs`)

---

## 1. STRIDE Threat Model

| Category | Threat Scenario | Architectural Mitigation |
|---|---|---|
| **S — Spoofing** | Rogue EOA or compromised relay calls `settleX402WithAuthorization`, `settleX402WithAllowance`, `updatePolicy`, or `revokePolicy` | Strict caller binding: settlements require `msg.sender == policy.authorizedAgent`; policy updates and kill-switch require `msg.sender == policy.payer`. Direct mempool front-run of `tUSD8.receiveWithAuthorization` is blocked by the token's EIP-3009 `to == msg.sender` check (`test_39`). |
| **T — Tampering** | Attacker alters `merchant`, `amount`, `requestId`, `expiresAt`, or `chainId` on an EIP-3009 signature or HTTP 402 challenge | On-chain: deterministic `authNonce = keccak256(abi.encode(block.chainid, address(this), policyId, requestId, merchant, amount, expiresAt))` + FiatTokenV2 EIP-712 `DOMAIN_SEPARATOR` (`test_17`, `test_36`). Off-chain: stateless HMAC-SHA256 signed `challengeToken` verified with `crypto.timingSafeEqual`. |
| **R — Repudiation** | Disputed agent charges or unverified API unlocks | Every state transition emits indexed audit events (`PolicyCreated`, `PolicyUpdated`, `PolicyRevoked`, `X402Settled`); API server verifies `X402Settled` logs directly from Chain `44005` RPC receipts and fails closed (`503`) if `GATE_ADDRESS` is unset/zero or RPC chainId != `44005`. |
| **I — Information Disclosure** | Secret key or mnemonic exposure in repo, frontend bundle, or error payloads | `.gitignore` excludes `.env*`, `*.key`, `data/`, and internal audit files; `scripts/check-leaks.mjs` scans all files; API catch handlers return generic error codes without leaking upstream RPC URLs. |
| **D — Denial of Service** | Compromised agent loops API calls to drain payer's `tUSD8` balance | Dual caps (`maxPerCall` + cumulative `totalBudgetCap`), mandatory `expiresAt` TTL, and 1-tx `revokePolicy` emergency kill-switch. |
| **E — Elevation of Privilege** | Reentrant token callback, merchant substitution, self-custody trap (`allowedMerchant == address(gate)`), concurrent TOCTOU double-unlock, or post-restart `txHash` replay | OpenZeppelin `ReentrancyGuard` + CEI + `allowedMerchant != address(this)` (`test_38`) + zero-retention settlement invariant (`invariant_GateRetainsZeroFromSettlements`) + synchronous `inFlightTxHashes`/`inFlightRequestIds` TOCTOU lock + HMAC-SHA256 TTL + bounded async consumed store. |

---

## 2. 8-Row Attack Matrix (Mapped to Functions & Foundry Tests)

| # | Attack Vector | Expected Guardrail / Error | Enforcement Function | Test Proof (`AevumX402Gate.t.sol` / `.invariant.t.sol` / `anvil-dryrun.mjs`) |
|---|---|---|---|---|
| 1 | **Over-Per-Call Spend** (`amount > maxPerCall`) | Gate reverts `PerCallLimitExceeded` | `_validateAndRecord` | `test_21_SettleRevertsOnOverPerCallLimit` |
| 2 | **Cumulative Budget Drain** (`spent + amount > totalBudgetCap`) | Gate reverts `BudgetCapExceeded` | `_validateAndRecord` | `test_22_SettleRevertsOnCumulativeBudgetCapExceeded` + `invariant_SpentNeverExceedsTotalBudgetCap` |
| 3 | **Post-Kill-Switch Execution** (agent settles after payer revokes) | Gate reverts `PolicyRevoked` | `revokePolicy` + `_validateAndRecord` | `test_23_SettleRevertsAfterKillSwitchRevoke` + `invariant_RevokedPolicyNeverSpendsAgain` |
| 4 | **Expired Policy Settlement** (`block.timestamp > expiresAt`) | Gate reverts `PolicyExpired` | `_validateAndRecord` | `test_24_SettleRevertsAfterPolicyExpiry` + `test_25_SettleSucceedsAtExactExpiryBoundary` |
| 5 | **Request Replay, Concurrent TOCTOU Race & Post-Restart Replay** | On-chain `RequestAlreadySettled`; API HTTP `409` / `401` / `402` | `settledRequests[policyId][requestId]`; `server/index.mjs` (`inFlightTxHashes`, `usedRequestIds`, HMAC TTL) | `test_26_SettleRevertsOnRequestReplay` + `scripts/demo.mjs` (`Promise.all` `[200, 409]`) + `scripts/anvil-dryrun.mjs` |
| 6 | **Unauthorized Caller / Agent Spoofing / Direct EIP-3009 Front-Run** | Gate reverts `UnauthorizedAgent` / `UnauthorizedPayer`; token reverts `InvalidCaller` | `_validateAndRecord`, `updatePolicy`, `revokePolicy`; `tUSD8.receiveWithAuthorization` | `test_10`, `test_14`, `test_27`, `test_39_DirectEIP3009FrontRunBlockedByReceiveWithAuthorizationCallerCheck` |
| 7 | **Merchant Substitution, Wrong ChainId & Tampered Nonce** | Gate reverts `MerchantMismatch` / `InvalidAuthNonce`; token reverts `InvalidSignature` | `computeAuthNonce`, `settleX402WithAuthorization`; `tUSD8` EIP-712 verification | `test_17`, `test_18`, `test_28`, `test_36_SettleX402WithAuthorizationRevertsOnWrongChainIdDomain` |
| 8 | **Reentrant Token Callback, Custody Trap & Fail-Open Gate** | Gate reverts `ReentrancyGuardReentrantCall` / `InvalidPolicyParams`; server returns HTTP `503 GATE_NOT_CONFIGURED` | `createPolicy`, `nonReentrant` + CEI; `server/index.mjs` fail-closed guard | `test_31`, `test_32`, `test_38`, `invariant_GateRetainsZeroFromSettlements`, `scripts/anvil-dryrun.mjs` zero-gate `503` check |

---

## 3. Server-Side Replay, TOCTOU & Fail-Closed Guarantees (`server/index.mjs`)

1. **Fail-Closed Chain & Gate Pinning:** Startup throws if `chainId !== 44005`; `/api/v1/alpha-signal` verifies `await publicClient.getChainId() === 44005` (cached after first success, returning HTTP `503 CHAIN_ID_MISMATCH` otherwise) and returns HTTP `503 GATE_NOT_CONFIGURED` whenever `GATE_ADDRESS` or `MERCHANT_ADDRESS` is unset or zero. `X402Settled` log emitters must match `ch.gate === gateAddress`.
2. **Synchronous TOCTOU Lock:** `inFlightTxHashes` and `inFlightRequestIds` are checked and populated synchronously *before* `await publicClient.getTransactionReceipt(...)` and cleared in `finally`, guaranteeing concurrent `Promise.all` requests with the same proof yield strictly `[200, 409]`.
3. **Stateless HMAC-SHA256 TTL + Bounded Async Consumed Store:** Challenges embed `{ requestId, resourceHash, pair, amount, gate, merchant, issuedAt, expiresAt }` signed with HMAC-SHA256 (`120s` default TTL). Consumed `txHash` values are persisted asynchronously via `fs/promises` (bounded to `5000` entries, logging a warning if disk write fails).
4. **Honest Residual Risk (Ephemeral Free-Tier Disk):** On ephemeral-disk deployments (e.g., Render free tier), leaving `X402_HMAC_SECRET` unset rotates the HMAC secret on every cold start (invalidating all pre-restart challenge tokens with HTTP `401`). If a static `X402_HMAC_SECRET` is configured *without* persistent disk/Redis, a cold restart within the `120s` TTL window could allow one additional read of an already-settled `0.25 tUSD8` resource until TTL expiry.

---

## 4. Design Notes & Static Audit

- **Non-Custodial Boundary:** `AevumX402Gate` retains `0 tUSD8` from every settlement (`invariant_GateRetainsZeroFromSettlements` accounts for unsolicited direct ERC-20 transfers via `ghostDonated`; no sweep function is included so custody surface stays zero).
- **`updatePolicy` and Pre-Signed Authorizations:** Because `computeAuthNonce` binds `policy.expiresAt`, calling `updatePolicy` with a new `expiresAt` intentionally invalidates previously signed but unexecuted EIP-3009 authorizations.
- **Allowance Fallback:** `settleX402WithAllowance` is not gasless (requires a payer `approve(gate, ...)` tx) and shares the payer's ERC-20 allowance across that payer's policies, while enforcing identical per-call, total-cap, merchant, expiry, and replay checks.
