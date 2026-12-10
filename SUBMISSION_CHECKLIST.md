# Submission Checklist — AevumX402 Gate

- [x] Project named **AevumX402 Gate** (`aevum-x402-gate`), MIT License (`https://github.com/nadir-belarbi`)
- [x] `contracts/foundry.toml` configured (`solc 0.8.24`, `evm_version = "shanghai"`, `optimizer = true`, `runs = 200`, `ffi = false`)
- [x] `contracts/src/AevumX402Gate.sol` implemented with `createPolicy`, `updatePolicy`, `revokePolicy`, `settleX402WithAuthorization` (EIP-3009), and `settleX402WithAllowance`
- [x] `contracts/test/mocks/MockTUSD8.sol` matches live FiatTokenV2 (`name = "tUSD8"`, `version = "2"`, `decimals = 6`)
- [x] 40 Foundry test entries passing (`forge test -vvv` exit 0: 37 unit + 2 fuzz + 1 invariant suite running 4 stateful invariants / 2,048 calls)
- [x] `server/index.mjs` serves stateless HMAC-SHA256 TTL HTTP `402 Payment Required` (`WWW-Authenticate: x402`), verifies `X402Settled` logs, blocks duplicate/post-restart `txHash` replay (`409`/`401`/`402`), and serves `/api/health` + `/api/proofs`
- [x] Local Anvil Chain `44005` E2E + mid-run Express server restart-replay dry-run verified and saved to `artifacts/local-anvil-dryrun.json`
- [x] Judge-First Web UI (`web/`) builds with strict `tsc --noEmit && vite build` and loads in logged-out incognito browser
- [x] `render.yaml` configured with `buildCommand: npm install --include=dev && npm run build`
- [x] `SECURITY.md`, `JUDGING.md`, `VERIFICATION.md`, `COMPETITION_INTEL.md`, `README.md`, and `JUDGE_HANDOFF_BRIEF.md` complete
- [x] `node scripts/check-leaks.mjs` exits 0 with zero leaked secrets
- [ ] Run `npm run ship:live` with funded QDay Aevum Testnet (Chain 44005) wallet to populate live explorer tx hashes
- [ ] Push to public GitHub repo (`https://github.com/nadir-belarbi/aevum-x402-gate`) and deploy to Render
