# Deploy & Submit Runbook — AevumX402 Gate

**Deadline:** Dec 11, 2026 — 08:00 UTC (09:00 CET) on `https://dorahacks.io/hackathon/qday`  
**Notice:** **Testnet Only — `tUSD8` has no real value.**

---

## Step 1: Claim QDay Aevum Testnet Faucet (`1 tQDAY + 5 tUSD8`)
1. Join the official QDay Discord and open the `#faucet` channel.
2. Request testnet funds for your **Payer / Deployer wallet address** (`1 tQDAY` for gas + `5 tUSD8` for live settlement).
3. Verify your live balance & `tUSD8` EIP-712 parity from CLI:
```bash
npm run check:token
```

## Step 2: Configure `.env` (Never Commit)
```bash
cp .env.example .env
```
Edit `.env` and fill in:
```env
AEVUM_RPC_URL=https://rpc-test.qday.info
AEVUM_EXPLORER_URL=https://explorer-test.qday.info
TUSD8_ADDRESS=0x456569838f1d43009A91ebA4263147Afd7233483
PAYER_PRIVATE_KEY=0x<YOUR_FUNDED_TESTNET_PRIVATE_KEY>
# Optional (defaults to payer / deterministic merchant if omitted):
AGENT_PRIVATE_KEY=
MERCHANT_ADDRESS=
```

## Step 3: Deploy Contract, Run Live E2E Proofs & Verify Bytecode
Run the single-command live ship pipeline:
```bash
npm run ship:live
```
This executes:
1. `node scripts/deploy.mjs` -> deploys `AevumX402Gate` on Chain `44005` and writes `deployments/chain-44005.json`.
2. `node scripts/demo.mjs` -> creates a live policy, executes a real `tUSD8` settlement, verifies adversarial reverts, fires the kill-switch, and writes `web/public/proofs.json`.
3. `node scripts/verify-contract.mjs` -> verifies deployed bytecode hash and updates `VERIFICATION.md`.
4. `node scripts/check-leaks.mjs` -> confirms zero leaked private keys or `.env` files.

## Step 4: Final Local Verification Gate
```bash
npm run verify
cd contracts && forge test -vv
```
Confirm:
- `check-leaks`: `0 leaks`
- `web` build: `0 errors`
- `forge test`: `40 passed, 0 failed`

## Step 5: Paste Live Links & Push to GitHub
1. Paste the deployed `AevumX402Gate` address, explorer tx hashes (from `web/public/proofs.json`), and Render live URL into `README.md` and `JUDGING.md`.
2. Initialize git (if not already initialized) and push to your public GitHub repo:
```bash
git init
git add .
node scripts/check-leaks.mjs
git commit -m "feat: AevumX402 Gate — non-custodial HTTP 402 & EIP-3009 policy rail on Chain 44005"
git branch -M main
git remote add origin https://github.com/<YOUR_GITHUB_USERNAME>/aevum-x402-gate.git
git push -u origin main
```
3. Deploy the web + HTTP 402 server via Render Blueprint (`render.yaml`) and submit on `https://dorahacks.io/hackathon/qday`.
