# AevumX402 Gate

**Non-Custodial HTTP 402 (`x402`) Agent Payment Policy Gate & EIP-3009 Gasless Rail for QDay Aevum (`tUSD8`)**

> **Testnet Only — `tUSD8` has no real value.** All contracts, proofs, and transactions run exclusively on **QDay Aevum Testnet (Chain ID `44005`)**.

- **Live Deployment URL:** `https://aevum-x402-gate.onrender.com`
- **Deployed `AevumX402Gate` Contract:** [`0x4b1feb6336b515d574697afb97533d4ada37ff7a`](https://explorer-test.qday.info/address/0x4b1feb6336b515d574697afb97533d4ada37ff7a#code) (**Blockscout Verified**)
- **Network:** QDay Aevum Testnet — Chain ID `44005` (`0xABE5`)
- **RPC:** `https://rpc-test.qday.info`
- **Explorer:** `https://explorer-test.qday.info`
- **Official `tUSD8` Token (FiatTokenV2):** `0x456569838f1d43009A91ebA4263147Afd7233483` (`name = "tUSD8"`, `version = "2"`, `decimals = 6`)
- **Live Deployed `AevumX402Gate` (Chain `44005`):** [`0x4b1feb6336b515d574697afb97533d4ada37ff7a`](https://explorer-test.qday.info/address/0x4b1feb6336b515d574697afb97533d4ada37ff7a)
- **Live Chain `44005` On-Chain Proof Receipts:**
  - Deploy `AevumX402Gate`: [`0xa379d34e401e...aaeebaf`](https://explorer-test.qday.info/tx/0xa379d34e401efa4f59d90562ea211f6d87c032f5dc2f8a5ed12d2d374aaeebaf)
  - Create Scoped Policy: [`0xff2277d7bdea...e8515d7`](https://explorer-test.qday.info/tx/0xff2277d7bdea268f6cd43c94ee0fb07c2741bf9cf15f463fcaed780cae8515d7)
  - Gasless EIP-3009 Settlement (`0.25 tUSD8`, HTTP `402 -> 200`, `0 tUSD8` retained): [`0xefa44c3d72d6...ae6ce7c`](https://explorer-test.qday.info/tx/0xefa44c3d72d6195799bc3d482d5a23f6b83758c96c72bde9347d4be5eae6ce7c)
  - 1-Tx Emergency Kill-Switch (`revokePolicy`): [`0x96929c86a732...df6cf5d2`](https://explorer-test.qday.info/tx/0x96929c86a732e305319657046bfd51c2e201f0d98b84c4e5e542d49bdf6cf5d2)
- **License:** MIT (`https://github.com/nadir-belarbi/aevum-x402-gate`)

### Live Chain `44005` Explorer Transaction Links
| Step | QDay Aevum Explorer Link |
|---|---|
| Contract Deploy (`AevumX402Gate`) | `https://explorer-test.qday.info/tx/0xa379d34e401efa4f59d90562ea211f6d87c032f5dc2f8a5ed12d2d374aaeebaf` |
| Create Scoped Agent Policy | `https://explorer-test.qday.info/tx/0xff2277d7bdea268f6cd43c94ee0fb07c2741bf9cf15f463fcaed780cae8515d7` |
| Valid `tUSD8` Payment Settlement | `https://explorer-test.qday.info/tx/0xefa44c3d72d6195799bc3d482d5a23f6b83758c96c72bde9347d4be5eae6ce7c` |
| 1-Tx Emergency Kill-Switch (`revokePolicy`) | `https://explorer-test.qday.info/tx/0x96929c86a732e305319657046bfd51c2e201f0d98b84c4e5e542d49bdf6cf5d2` |

---

## Architecture

```mermaid
flowchart LR
    Payer["Payer Wallet (Holds tUSD8)"] -->|"1. createPolicy / revokePolicy"| Gate["AevumX402Gate.sol (0 tUSD8 Retained)"]
    Agent["Authorized AI Agent"] -->|"2. GET /api/v1/alpha-signal"| API["Express x402 API Server"]
    API -->|"3. HTTP 402 + x402 Challenge"| Agent
    Payer -.->|"4. EIP-3009 Signature (name=tUSD8, v=2)"| Agent
    Agent -->|"5. settleX402WithAuthorization"| Gate
    Gate -->|"6. receiveWithAuthorization + atomic forward"| Token["Official tUSD8 (Chain 44005)"]
    Token -->|"7. 0.25 tUSD8"| Merchant["Allowed Merchant"]
    Agent -->|"8. Retry w/ X-Payment-Proof: txHash"| API
    API -->|"9. Verify X402Settled Log on RPC"| Gate
    API -->|"10. HTTP 200 OK + Alpha Signal"| Agent
```

### Core Security Properties
- **100% Non-Custodial Settlement:** `tUSD8` never stays in the gate contract from settlements (`invariant_GateRetainsZeroFromSettlements` proven across 2,048 stateful invariant calls including unsolicited token donations, plus `allowedMerchant != address(gate)` self-custody prevention).
- **Scoped Agent Policies:** Binds `(payer, authorizedAgent, allowedMerchant, maxPerCall, totalBudgetCap, expiresAt)` on-chain.
- **Deterministic EIP-3009 Nonce Binding:** `authNonce = keccak256(abi.encode(block.chainid, address(this), policyId, requestId, merchant, amount, expiresAt))` prevents signature tampering, cross-chain replay, and merchant substitution. Live `tUSD8` EIP-712 `DOMAIN_SEPARATOR` verified via `npm run check:token`.
- **Fail-Closed x402-Style (Settle-Then-Prove) API Server:** Hard-enforces Chain `44005`, returns HTTP `503` if `GATE_ADDRESS` is unset/zero, prevents concurrent TOCTOU double-unlocks (`Promise.all` `[200, 409]`), and uses stateless HMAC-SHA256 short-TTL challenges.
- **1-Tx Instant Emergency Kill-Switch:** `revokePolicy(policyId)` immediately halts all future agent settlements with `PolicyRevoked`.
- **Judge-First Incognito Web Console:** Opens directly into the **Live Audit & X402 Console** without a wallet gate, featuring live Chain `44005` RPC status, proof ledger, and a `viem` on-chain `X402Settled` receipt verifier with emitter-contract verification.

---

## Quickstart

### 1. Install Dependencies, Verify Live `tUSD8` Parity & Run Foundry Suite (39 Unit + 2 Fuzz + 1 Invariant Suite [4 Stateful Invariants] = 42 Suite Entries)
```bash
npm install
npm run check:token
cd contracts
forge test -vvv
```

### 2. Run Full Local Anvil Chain `44005` End-to-End Dry-Run + Restart-Replay Verification
Spins up a temporary local Anvil node (`--chain-id 44005`) and real Express x402 server processes, deploys `MockTUSD8` + `AevumX402Gate`, executes `createPolicy` -> HTTP `402` (HMAC-SHA256 signed TTL challenge) -> EIP-3009 settlement -> HTTP `200` -> HTTP `409` duplicate rejection -> HTTP `401` tampered HMAC rejection -> all 3 on-chain adversarial reverts -> 1-tx kill-switch -> **mid-run Express server process restarts** proving all 3 post-restart replay attacks fail (`409` durable / `401` cold-start HMAC / `402` requestId mismatch), and saves `artifacts/local-anvil-dryrun.json`:
```bash
node scripts/anvil-dryrun.mjs
```

### 3. Build & Run the Judge-First Web UI + HTTP 402 Server
```bash
npm run build
npm start
# Open http://localhost:4020
```

### 4. One-Command Live Deployment to QDay Aevum Testnet (Chain 44005)
Copy `.env.example` to `.env`, set `PAYER_PRIVATE_KEY` (funded with QDAY gas + `tUSD8`), optional `AGENT_PRIVATE_KEY` and `MERCHANT_ADDRESS`, then run:
```bash
npm run ship:live
```
This runs `scripts/deploy.mjs` -> `scripts/demo.mjs` -> `scripts/verify-contract.mjs` -> `scripts/check-leaks.mjs`, updating `deployments/chain-44005.json`, `web/public/proofs.json`, and `VERIFICATION.md`.

---

## Documentation
- [DEPLOY_AND_SUBMIT.md](DEPLOY_AND_SUBMIT.md) — Exact faucet, `.env`, deploy, verify, and GitHub push commands
- [DEMO_VIDEO_SCRIPT.md](DEMO_VIDEO_SCRIPT.md) — 90-second single-take screen recording script mapped to UI buttons
- [SECURITY.md](SECURITY.md) — STRIDE threat model, 8-row attack matrix mapped to Solidity lines & tests, static audit notes
- [JUDGING.md](JUDGING.md) — 1-to-1 map of all 100 rubric points to code, tests, and UI views
- [VERIFICATION.md](VERIFICATION.md) — Exact compiler settings, ABI surface, and SHA-256 bytecode verification
- [COMPETITION_INTEL.md](COMPETITION_INTEL.md) — Gate 0 rules, rubric audit, and competitive kill-matrix
