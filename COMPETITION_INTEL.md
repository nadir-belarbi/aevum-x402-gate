# Competition Intel & Gate 0 Audit — AevumX402 Gate

**Project:** AevumX402 Gate (`aevum-x402-gate`)  
**Repository:** `https://github.com/nadir-belarbi/aevum-x402-gate`  
**License:** MIT  
**Target Network:** QDay Aevum Testnet — Chain ID `44005` (`0xABE5`)  
**RPC URL:** `https://rpc-test.qday.info`  
**Block Explorer:** `https://explorer-test.qday.info`  
**Official `tUSD8` Token:** `0x456569838f1d43009A91ebA4263147Afd7233483` (FiatTokenV2, `name = "tUSD8"`, `version = "2"`, `decimals = 6`, EIP-3009 `receiveWithAuthorization` + `authorizationState`, ERC-2612 `permit` + `nonces`)

---

## 1. Official Rules & Disqualification Traps

| Gate | Requirement | How AevumX402 Gate Satisfies It |
|---|---|---|
| Public Open-Source Repo | MIT license, clean git history, zero leaked secrets | `LICENSE` (MIT), `.gitignore` excludes `.env*` & `*.key`, `scripts/check-leaks.mjs` enforced |
| Native QDay Aevum Integration | Deployed on Chain ID `44005` using official `tUSD8` (`0x456569838f1d43009A91ebA4263147Afd7233483`) | `AevumX402Gate.sol` binds immutable `tUSD8` address; EIP-3009 domain verified (`name="tUSD8"`, `version="2"`) |
| Verified Contract Source | Explorer / Sourcify verification or reproducible bytecode proof | `scripts/verify-contract.mjs` automates Sourcify/explorer verification + generates `VERIFICATION.md` with exact `solc 0.8.24`, `evm_version = "shanghai"`, `runs = 200`, ABI, and SHA-256 bytecode digest |
| Verifiable On-Chain Proofs | Live Chain `44005` tx hashes showing real settlement + security reverts | `scripts/demo.mjs` writes structured proof receipts to `web/public/proofs.json`; local Anvil Chain `44005` dry-run proven in `artifacts/local-anvil-dryrun.json` |
| Judge-First Access (No Wallet Gate) | Must load and demonstrate value in a logged-out incognito browser | `web/` opens directly into the **Live Audit & X402 Console** with live Chain `44005` status, proof explorer links, and a `viem` Tx Hash Receipt Verifier without requiring wallet connection |
| Top 5 Live Demo Readiness | Live end-to-end interactive flow ready for screen-share | One-click MetaMask network switch to Chain `44005`, Policy Creator, 1-Tx Red Emergency Kill-Switch, and interactive HTTP `402 -> 200` API unlock |

---

## 2. Official Judging Rubric Map (100 Points)

| # | Rubric Criterion | Weight | Exact Implementation & Proof Mapping |
|---|---|---|---|
| 1 | **Protocol Fit & QDay Primitives** | 20 pts | Native `tUSD8` FiatTokenV2 EIP-3009 `receiveWithAuthorization` gasless settlement + ERC-20 allowance fallback in `contracts/src/AevumX402Gate.sol` |
| 2 | **End-to-End Working Execution** | 20 pts | Real HTTP `402 Payment Required` (`WWW-Authenticate: x402`) API in `server/index.mjs`, on-chain `X402Settled` log verification, and `scripts/demo.mjs` end-to-end driver |
| 3 | **Security & Non-Custodial Design** | 20 pts | Zero funds held in contract (`balance == 0` invariant), deterministic `authNonce` bound to `(chainId, gate, policyId, requestId, merchant, amount, expiresAt)`, `settledRequests[policyId][requestId]` replay guard, 1-tx `revokePolicy` kill-switch, `SECURITY.md` STRIDE audit |
| 4 | **Testing & Verification Rigor** | 15 pts | 32+ Foundry unit, fuzz, and stateful invariant tests (`contracts/test/AevumX402Gate.t.sol` + `AevumX402Gate.invariant.t.sol`) + local Anvil Chain `44005` E2E dry-run |
| 5 | **UX & Judge-First Presentation** | 10 pts | Incognito-ready **Live Audit & X402 Console** (`web/src/App.tsx`), live `viem` Tx Receipt Verifier, one-click Chain `44005` switch, and interactive HTTP 402 flow |
| 6 | **Architecture & Code Quality** | 10 pts | Clean TypeScript strict build, zero `any` hacks, flat repository structure, `render.yaml` deployment manifest, reproducible `ship:live` pipeline |
| 7 | **Documentation & Reproducibility** | 5 pts | `README.md` (Mermaid architecture + quickstart), `SECURITY.md`, `JUDGING.md`, `VERIFICATION.md`, `JUDGE_HANDOFF_BRIEF.md` |

---

## 3. Unified Single-Flow Strategy

Aevum hackathon judging rewards **one cohesive, verifiable end-to-end flow** rather than fragmented prototypes. AevumX402 Gate unifies:
1. **Owner Policy Scoping** (`createPolicy` / `updatePolicy` / `revokePolicy`) — funds remain in the payer's wallet.
2. **HTTP 402 Machine-Payable API** (`GET /api/v1/alpha-signal?pair=QDAY-USD`) — returns a cryptographic `x402` challenge.
3. **Atomic Non-Custodial Settlement** (`settleX402WithAuthorization` via EIP-3009 or `settleX402WithAllowance`) — validates policy caps, expiry, merchant lock, and replay protection before forwarding `tUSD8` atomically to the merchant.
4. **On-Chain Proof Verification** — server verifies `X402Settled` event logs on Chain `44005`, rejects reused `txHash`, and returns HTTP `200 OK` with the unlocked signal.

---

## 4. Competitive Kill-Matrix

| Rival Archetype | Typical Weakness | How AevumX402 Gate Decisively Beats It |
|---|---|---|
| **Custodial Vault / Escrowed Streaming Rails** | Requires pre-depositing user funds into a pooled contract (honeypot risk, capital lockup). | **100% Non-Custodial:** `tUSD8` stays in the payer's wallet until exact per-call settlement; contract `tUSD8` balance is proven `0` via Foundry stateful invariant testing. |
| **Unbounded Agent Approval Bots** | Grants unlimited ERC-20 allowance to an agent key; a compromised agent drains the entire wallet. | **Multi-Dimensional Policy Caps + 1-Tx Kill-Switch:** Enforces `maxPerCall`, cumulative `totalBudgetCap`, `allowedMerchant`, `expiresAt`, and 1-tx `revokePolicy` on-chain. |
| **Off-Chain Quote / Signature Paywalls** | Relies on backend-only accounting or reusable signatures vulnerable to replay or front-running. | **Deterministic On-Chain Replay & Domain Binding:** `authNonce = keccak256(abi.encode(block.chainid, address(this), policyId, requestId, merchant, amount, expiresAt))` + `settledRequests[policyId][requestId]` + server-side `txHash` deduplication. |
| **Wallet-Gated Demo Frontends** | Judges in incognito browsers see a blank "Connect Wallet" screen and cannot inspect proofs. | **Judge-First Incognito Console:** Loads live Chain `44005` status, proof explorer links, and a `viem` on-chain `X402Settled` receipt verifier immediately with zero wallet required. |
