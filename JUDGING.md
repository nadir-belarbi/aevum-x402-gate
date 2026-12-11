# Judging Rubric Mapping (100 / 100 Points) — AevumX402 Gate

**Project:** AevumX402 Gate (`aevum-x402-gate`)  
**Repository:** `https://github.com/nadir-belarbi/aevum-x402-gate`  
**Network:** QDay Aevum Testnet — Chain ID `44005` (`0xABE5`)  
**Official `tUSD8`:** `0x456569838f1d43009A91ebA4263147Afd7233483`

---

## 1-to-1 Rubric Coverage Matrix

| # | Criterion | Points | Code & Contract Evidence | Test & Runtime Proof | UI View / Proof Slot |
|---|---|---:|---|---|---|
| 1 | **Protocol Fit & QDay Primitives** | 20 | `contracts/src/AevumX402Gate.sol` (`settleX402WithAuthorization` using `tUSD8` FiatTokenV2 EIP-3009 `name="tUSD8", version="2"` + `settleX402WithAllowance`), `scripts/live-readonly-check.mjs` | `npm run check:token` (live Chain `44005` `tUSD8` `DOMAIN_SEPARATOR` verified), `test_02`, `test_16`, `test_36`, `testFuzz_35` | Top Chain `44005` Live Probe + Verified `tUSD8` Explorer Card (`web/src/App.tsx`) |
| 2 | **End-to-End Working Execution** | 20 | `server/index.mjs` (fail-closed Chain `44005`, `503` on unset gate, synchronous TOCTOU lock, HMAC-SHA256 TTL `x402-style` paywall); `scripts/demo.mjs`; `scripts/anvil-dryrun.mjs` | Local Anvil Chain `44005` E2E dry-run (`artifacts/local-anvil-dryrun.json`) — concurrent `Promise.all` `[200, 409]`, zero-gate `503`, and 3-case restart-replay all passed | **Live HTTP 402 (x402) API Paywall & Unlock** card + **Proof Ledger** (`web/src/App.tsx`) |
| 3 | **Security & Non-Custodial Design** | 20 | Zero settlement retention (`invariant_GateRetainsZeroFromSettlements`, `allowedMerchant != gate`), deterministic `computeAuthNonce`, `settledRequests[policyId][requestId]`, 1-tx `revokePolicy` kill-switch, `SECURITY.md` STRIDE + 8-row matrix | 42 Foundry suite entries: 39 unit + 2 fuzz (256 runs) + 1 invariant suite running 4 stateful invariants (`updatePolicy`, over-cap gasless, donations, 2,048 calls) | **1-Tx Red Emergency Kill-Switch** panel + Adversarial Revert rows in Proof Ledger |
| 4 | **Testing & Verification Rigor** | 15 | `contracts/test/AevumX402Gate.t.sol`, `contracts/test/AevumX402Gate.invariant.t.sol`, `scripts/verify-contract.mjs`, `VERIFICATION.md` | `forge test -vvv`: **42 passed, 0 failed, 0 skipped** (41 unit/fuzz + 1 invariant suite running 4 properties); SHA-256 bytecode digests in `VERIFICATION.md` | **Live Tx Hash Receipt Verifier** (`viem.getTransactionReceipt` + `X402Settled` decoder) |
| 5 | **UX & Judge-First Presentation** | 10 | `web/src/App.tsx`, `web/src/aevum.ts` (opens directly in logged-out incognito browser, zero wallet gate, one-click MetaMask Chain `44005` switch) | Production build (`tsc --noEmit && vite build`) + live Express production smoke test | Full **Live Audit & X402 Console** accessible immediately at `/` |
| 6 | **Architecture & Code Quality** | 10 | Strict TypeScript (zero `any`), flat repo, `render.yaml` (`npm install --include=dev && npm run build`), single `npm run ship:live` pipeline | `node scripts/check-leaks.mjs` (0 leaks) + `npm run build` (exit 0) | Clean Swiss Financial Ledger UI + matte dark HTTP 402 Wire Terminal with `aria-live` status announcements |
| 7 | **Documentation & Reproducibility** | 5 | `README.md` (Mermaid diagram + quickstart), `SECURITY.md`, `JUDGING.md`, `VERIFICATION.md`, `COMPETITION_INTEL.md` | One-command local Anvil dry-run (`node scripts/anvil-dryrun.mjs`) + `npm run ship:live` | Explorer links + live proof feed at `/api/proofs` |

**Total Mapped:** **100 / 100 points**

---

## Proof Slots (Live QDay Aevum Testnet Chain `44005` — Verified!)

| Proof Artifact | Live QDay Aevum Testnet (Chain `44005`) Proof |
|---|---|
| **Deployed & Verified Contract** | [`0x4b1feb6336b515d574697afb97533d4ada37ff7a`](https://explorer-test.qday.info/address/0x4b1feb6336b515d574697afb97533d4ada37ff7a#code) — **Blockscout Verified (`Pass - Verified`)** |
| **Deploy Tx** | [`0xa379d34e401e...aaeebaf`](https://explorer-test.qday.info/tx/0xa379d34e401efa4f59d90562ea211f6d87c032f5dc2f8a5ed12d2d374aaeebaf) |
| **Create Scoped Policy (`1.00/call`, `2.00 cap`)** | [`0xff2277d7bdea...e8515d7`](https://explorer-test.qday.info/tx/0xff2277d7bdea268f6cd43c94ee0fb07c2741bf9cf15f463fcaed780cae8515d7) |
| **HTTP `402 -> EIP-3009 Settle 0.25 tUSD8 -> 200`** | [`0xefa44c3d72d6...ae6ce7c`](https://explorer-test.qday.info/tx/0xefa44c3d72d6195799bc3d482d5a23f6b83758c96c72bde9347d4be5eae6ce7c) (`gateRetainedBalance: "0"`, concurrent TOCTOU `[200, 409]`) |
| **1-Tx Emergency Kill-Switch (`revokePolicy`)** | [`0x96929c86a732...df6cf5d2`](https://explorer-test.qday.info/tx/0x96929c86a732e305319657046bfd51c2e201f0d98b84c4e5e542d49bdf6cf5d2) |
| **3 Adversarial Reverts** | Verified against live `0x4b1f...ff7a`: `PerCallLimitExceeded`, `RequestAlreadySettled`, `PolicyRevoked` |
