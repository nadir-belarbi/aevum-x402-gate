# Slow, Easy-English Demo Script & Screen Guide (~2 Minutes) — AevumX402 Gate

> **Tip before recording:** Speak slowly and take a short breath at every `...` pause. Short sentences sound clear, calm, and professional to judges.

---

### Setup Before You Hit Record
- Open your live Render URL (or `http://localhost:4020`) in Chrome (100% zoom).
- Have MetaMask / Rabby unlocked on **QDay Aevum Testnet (Chain 44005)**.
- Keep your mouse still while speaking, and move smoothly to each button when **[SCREEN]** says so.

---

## Shot 1 — [0:00 – 0:25] Intro & Problem
- **[SCREEN]:** Stay at the top of the page. Slowly move your mouse over the amber **Testnet Only** bar and the **Chain 44005 · Block #** badge.
- **[SAY]:**
  > *"Hello judges... This is **Aevum X-402 Gate**.*
  > *It is a safe payment gate for AI agents on **QDay Aevum Testnet**, using **tUSD8**.*
  > *Normal AI agents get full access to your wallet... That is risky.*
  > *With Aevum X-402 Gate, your money stays in **your** wallet... The agent can only spend inside strict on-chain limits."*

---

## Shot 2 — [0:25 – 0:50] Wallet & Setup Check
- **[SCREEN]:**
  1. Click **`Switch / Add QDay Aevum (44005)`** (if needed).
  2. Click **`Connect Wallet`**.
  3. Point your mouse across the 5 boxes in **Live Setup Diagnostics** (Wallet, Chain 44005, tQDAY gas, tUSD8 balance, Deployed Contract).
- **[SAY]:**
  > *"The app opens right away with no login needed.*
  > *When I connect my wallet... the top bar checks five things live.*
  > *My wallet... Chain 44005... my tQDAY gas... my real tUSD8 balance... and our deployed smart contract."*

---

## Shot 3 — [0:50 – 1:15] Live Proof Ledger & Explorer
- **[SCREEN]:**
  1. Scroll down to **End-to-End Settlement & Adversarial Revert Proof Ledger**.
  2. Click a live **tx link** to open **`explorer-test.qday.info`** for 3 seconds, then switch back to your app tab.
- **[SAY]:**
  > *"Here is our live Proof Ledger.*
  > *You can see the policy creation... the gasless 0.25 tUSD8 payment... and blocked attacks like over-cap spend and replay.*
  > *When I click a transaction... it opens directly on QDay Aevum Explorer as real on-chain proof."*

---

## Shot 4 — [1:15 – 1:35] Client-Side Receipt Verifier
- **[SCREEN]:**
  1. Click **`Load in Verifier`** on the settlement row.
  2. Click **`Verify`**.
  3. Point to **`X402Settled`** and the green **`VERIFIED GATE`** badge.
- **[SAY]:**
  > *"Back in the app, I click Verify.*
  > *It reads the receipt directly from QDay RPC... decodes the X-402 Settled event... and confirms it came from our real gate contract.*
  > *Zero tUSD8 stays inside the contract."*

---

## Shot 5 — [1:35 – 1:55] HTTP 402 Paywall & Red Kill-Switch
- **[SCREEN]:**
  1. Click **`1. Request Paid Signal (Expect HTTP 402)`** and wait 2 seconds for the 402 challenge box to appear.
  2. Scroll slightly to show the red **1-Tx Emergency Kill-Switch** panel.
- **[SAY]:**
  > *"Here is our paid API.*
  > *Without payment, it returns a real HTTP 402 challenge... protected against replay.*
  > *And down here is the red **Emergency Kill-Switch**.*
  > *If an agent ever acts wrong... one click revokes it on-chain immediately."*

---

## Shot 6 — [1:55 – 2:10] Close
- **[SCREEN]:** Scroll back up to the top overview cards and hold still for 3 seconds.
- **[SAY]:**
  > *"The contract is compiled for Shanghai EVM with zero MCOPY opcodes... tested with 42 Foundry tests... and verified on a live fork of real tUSD8.*
  > *Everything is open source. Thank you for watching!"*
