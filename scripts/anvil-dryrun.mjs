#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseAbi,
  parseUnits,
  toHex
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

const ANVIL_PORT = 18545;
const API_PORT = 14020;
const RPC_URL = `http://127.0.0.1:${ANVIL_PORT}`;
const API_BASE_URL = `http://127.0.0.1:${API_PORT}`;
const CHAIN_ID = 44005;

function findAnvilBinary() {
  const candidates = [
    join(homedir(), '.foundry', 'bin', process.platform === 'win32' ? 'anvil.exe' : 'anvil'),
    'anvil'
  ];
  for (const c of candidates) {
    if (c === 'anvil' || existsSync(c)) return c;
  }
  return 'anvil';
}

async function waitForRpc(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] })
      });
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Anvil RPC at ${url}`);
}

async function waitForHttp(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for HTTP server at ${url}`);
}

async function stopChild(child) {
  if (!child || child.killed) return;
  await new Promise((resolveStop) => {
    child.once('exit', () => resolveStop());
    child.kill('SIGTERM');
    setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // already exited
      }
      resolveStop();
    }, 2000);
  });
}

async function rpcCall(url, method, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  const json = await res.json();
  if (json.error) throw new Error(`${method} failed: ${json.error.message}`);
  return json.result;
}

function runNodeScript(scriptPath, env) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: 'inherit'
    });
    child.on('exit', (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`${scriptPath} exited with code ${code}`));
    });
    child.on('error', rejectPromise);
  });
}

function spawnExpressServer(env) {
  return spawn(process.execPath, [join(ROOT, 'server', 'index.mjs')], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: 'ignore'
  });
}

async function main() {
  const anvilBin = findAnvilBinary();
  console.log(`Starting local Anvil (--chain-id ${CHAIN_ID} --port ${ANVIL_PORT})...`);
  const anvil = spawn(anvilBin, ['--chain-id', String(CHAIN_ID), '--port', String(ANVIL_PORT), '--silent'], {
    stdio: 'ignore'
  });

  const tempStorePath = join(tmpdir(), `aevum-x402-consumed-${Date.now()}.json`);
  let serverProc = null;

  try {
    await waitForRpc(RPC_URL);

    const payerKey = generatePrivateKey();
    const agentKey = generatePrivateKey();
    const merchantKey = generatePrivateKey();
    const payer = privateKeyToAccount(payerKey);
    const agent = privateKeyToAccount(agentKey);
    const merchant = privateKeyToAccount(merchantKey);

    const hundredEthHex = toHex(100n * 10n ** 18n);
    await rpcCall(RPC_URL, 'anvil_setBalance', [payer.address, hundredEthHex]);
    await rpcCall(RPC_URL, 'anvil_setBalance', [agent.address, hundredEthHex]);

    const chain = defineChain({
      id: CHAIN_ID,
      name: 'QDay Aevum Local Anvil',
      nativeCurrency: { name: 'QDAY', symbol: 'QDAY', decimals: 18 },
      rpcUrls: { default: { http: [RPC_URL] } }
    });

    const publicClient = createPublicClient({ chain, transport: http(RPC_URL) });
    const payerWallet = createWalletClient({ account: payer, chain, transport: http(RPC_URL) });

    const mockArtifact = JSON.parse(
      readFileSync(join(ROOT, 'contracts', 'out', 'MockTUSD8.sol', 'MockTUSD8.json'), 'utf8')
    );
    const gateArtifact = JSON.parse(
      readFileSync(join(ROOT, 'contracts', 'out', 'AevumX402Gate.sol', 'AevumX402Gate.json'), 'utf8')
    );

    console.log('Deploying MockTUSD8 (FiatTokenV2 parity: name="tUSD8", version="2")...');
    const tokenTx = await payerWallet.deployContract({
      abi: mockArtifact.abi,
      bytecode: mockArtifact.bytecode.object
    });
    const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenTx });
    const tokenAddress = tokenReceipt.contractAddress;

    const mintTx = await payerWallet.writeContract({
      address: tokenAddress,
      abi: parseAbi(['function mint(address to, uint256 amount) external']),
      functionName: 'mint',
      args: [payer.address, parseUnits('100', 6)]
    });
    await publicClient.waitForTransactionReceipt({ hash: mintTx });

    console.log('Deploying AevumX402Gate...');
    const gateTx = await payerWallet.deployContract({
      abi: gateArtifact.abi,
      bytecode: gateArtifact.bytecode.object,
      args: [tokenAddress]
    });
    const gateReceipt = await publicClient.waitForTransactionReceipt({ hash: gateTx });
    const gateAddress = gateReceipt.contractAddress;

    console.log(`MockTUSD8:     ${tokenAddress}`);
    console.log(`AevumX402Gate: ${gateAddress}`);

    const sharedHmacSecret = randomBytes(32).toString('hex');
    const baseServerEnv = {
      PORT: String(API_PORT),
      AEVUM_CHAIN_ID: String(CHAIN_ID),
      AEVUM_RPC_URL: RPC_URL,
      AEVUM_EXPLORER_URL: 'https://explorer-test.qday.info',
      TUSD8_ADDRESS: tokenAddress,
      GATE_ADDRESS: gateAddress,
      MERCHANT_ADDRESS: merchant.address,
      X402_HMAC_SECRET: sharedHmacSecret,
      X402_CHALLENGE_TTL_SEC: '120',
      CONSUMED_STORE_PATH: tempStorePath
    };

    console.log(`Starting Express x402 server #1 on ${API_BASE_URL}...`);
    serverProc = spawnExpressServer(baseServerEnv);
    await waitForHttp(`${API_BASE_URL}/api/health`);

    const outRel = 'artifacts/local-anvil-dryrun.json';
    await runNodeScript(join(ROOT, 'scripts', 'demo.mjs'), {
      AEVUM_CHAIN_ID: String(CHAIN_ID),
      AEVUM_RPC_URL: RPC_URL,
      AEVUM_EXPLORER_URL: 'https://explorer-test.qday.info',
      TUSD8_ADDRESS: tokenAddress,
      GATE_ADDRESS: gateAddress,
      MERCHANT_ADDRESS: merchant.address,
      PAYER_PRIVATE_KEY: payerKey,
      AGENT_PRIVATE_KEY: agentKey,
      API_BASE_URL,
      KEEP_CHALLENGE_TOKEN: 'true',
      PROOF_OUT: outRel
    });

    const dryrunFull = join(ROOT, outRel);
    const report = JSON.parse(readFileSync(dryrunFull, 'utf8'));
    const settleStep = report.steps.find((s) => s.id === 'x402-settle-and-unlock');
    if (!settleStep?.txHash || !settleStep?.challengeToken) {
      throw new Error('Missing settled txHash or challengeToken from demo report');
    }

    // --- RESTART-REPLAY VERIFICATION ---
    console.log('\n6) Restarting Express server process mid-run to verify post-restart txHash replay rejection...');
    await stopChild(serverProc);

    // Boot #2: Same HMAC secret + persisted consumed store (within TTL) -> expect HTTP 409
    serverProc = spawnExpressServer(baseServerEnv);
    await waitForHttp(`${API_BASE_URL}/api/health`);

    const replaySameSecret = await fetch(`${API_BASE_URL}/api/v1/alpha-signal?pair=QDAY-USD`, {
      headers: {
        'X-Payment-Proof': settleStep.txHash,
        'X-Challenge-Token': settleStep.challengeToken,
        'X-Policy-Id': report.policyId
      }
    });
    const replaySameBody = await replaySameSecret.json();
    if (replaySameSecret.status !== 409) {
      throw new Error(`Expected HTTP 409 on post-restart same-secret replay, got ${replaySameSecret.status}`);
    }
    console.log(`   [PASS] Post-restart replay (same HMAC secret, durable store): HTTP ${replaySameSecret.status} (${replaySameBody.code})`);

    // Boot #3: Cold start with fresh/rotated ephemeral HMAC secret + empty store -> expect HTTP 401
    await stopChild(serverProc);
    const rotatedEnv = {
      ...baseServerEnv,
      X402_HMAC_SECRET: randomBytes(32).toString('hex'),
      CONSUMED_STORE_PATH: join(tmpdir(), `aevum-x402-cold-${Date.now()}.json`)
    };
    serverProc = spawnExpressServer(rotatedEnv);
    await waitForHttp(`${API_BASE_URL}/api/health`);

    const replayColdStart = await fetch(`${API_BASE_URL}/api/v1/alpha-signal?pair=QDAY-USD`, {
      headers: {
        'X-Payment-Proof': settleStep.txHash,
        'X-Challenge-Token': settleStep.challengeToken
      }
    });
    const replayColdBody = await replayColdStart.json();
    if (replayColdStart.status !== 401) {
      throw new Error(`Expected HTTP 401 on cold-start replay with rotated HMAC, got ${replayColdStart.status}`);
    }
    console.log(`   [PASS] Post-restart cold-start replay (rotated HMAC): HTTP ${replayColdStart.status} (${replayColdBody.code})`);

    // Boot #3 continued: Attacker requests brand-new 402 challenge and submits OLD txHash -> expect HTTP 402 EVENT_MISMATCH
    const fresh402 = await fetch(`${API_BASE_URL}/api/v1/alpha-signal?pair=QDAY-USD`);
    const freshChallenge = await fresh402.json();
    const replayFreshChallenge = await fetch(`${API_BASE_URL}/api/v1/alpha-signal?pair=QDAY-USD`, {
      headers: {
        'X-Payment-Proof': settleStep.txHash,
        'X-Challenge-Token': freshChallenge.challengeToken
      }
    });
    const replayFreshBody = await replayFreshChallenge.json();
    if (replayFreshChallenge.status !== 402 || replayFreshBody.code !== 'EVENT_MISMATCH') {
      throw new Error(
        `Expected HTTP 402 EVENT_MISMATCH when replaying old txHash against new challenge, got ${replayFreshChallenge.status} (${replayFreshBody.code})`
      );
    }
    console.log(`   [PASS] Post-restart old txHash vs new signed challenge: HTTP ${replayFreshChallenge.status} (${replayFreshBody.code})`);

    // Boot #4: Zero/unconfigured GATE_ADDRESS -> must fail closed with HTTP 503 GATE_NOT_CONFIGURED
    await stopChild(serverProc);
    const zeroGateEnv = {
      ...baseServerEnv,
      GATE_ADDRESS: '0x0000000000000000000000000000000000000000'
    };
    serverProc = spawnExpressServer(zeroGateEnv);
    await waitForHttp(`${API_BASE_URL}/api/health`);

    const zeroGateChallenge = await fetch(`${API_BASE_URL}/api/v1/alpha-signal?pair=QDAY-USD`);
    const zeroGateChallengeBody = await zeroGateChallenge.json();
    const zeroGateProof = await fetch(`${API_BASE_URL}/api/v1/alpha-signal?pair=QDAY-USD`, {
      headers: {
        'X-Payment-Proof': settleStep.txHash,
        'X-Challenge-Token': settleStep.challengeToken
      }
    });
    const zeroGateProofBody = await zeroGateProof.json();
    if (
      zeroGateChallenge.status !== 503 ||
      zeroGateChallengeBody.code !== 'GATE_NOT_CONFIGURED' ||
      zeroGateProof.status !== 503 ||
      zeroGateProofBody.code !== 'GATE_NOT_CONFIGURED'
    ) {
      throw new Error(
        `Expected HTTP 503 GATE_NOT_CONFIGURED for zero gate, got challenge=${zeroGateChallenge.status} proof=${zeroGateProof.status}`
      );
    }
    console.log(`   [PASS] Zero GATE_ADDRESS fail-closed check: challenge=HTTP ${zeroGateChallenge.status} (${zeroGateChallengeBody.code}), proof=HTTP ${zeroGateProof.status} (${zeroGateProofBody.code})`);

    // Strip internal challengeToken from public proof step before saving, and append restart-replay + fail-closed proof steps
    delete settleStep.challengeToken;
    report.steps.push({
      id: 'adversarial-server-restart-replay',
      label: 'Post-Restart Express Replay & Fail-Closed Zero-Gate Checks (4/4 Blocked)',
      status: 'REVERTED_AS_EXPECTED',
      expectedError: 'HTTP 409 / HTTP 401 / HTTP 402 / HTTP 503',
      detail: `Same-secret restart=${replaySameSecret.status} (${replaySameBody.code}); Cold-start rotated HMAC=${replayColdStart.status} (${replayColdBody.code}); Fresh-challenge old-tx=${replayFreshChallenge.status} (${replayFreshBody.code}); Zero-gate fail-closed=${zeroGateProof.status} (${zeroGateProofBody.code})`
    });

    const formatted = JSON.stringify(report, null, 2) + '\n';
    writeFileSync(dryrunFull, formatted, 'utf8');

    const webProofs = join(ROOT, 'web', 'public', 'proofs.json');
    mkdirSync(dirname(webProofs), { recursive: true });
    writeFileSync(webProofs, formatted, 'utf8');

    console.log(`\nLocal Anvil Chain 44005 E2E + Restart-Replay dry-run PASSED. Report saved to ${outRel}`);
  } finally {
    await stopChild(serverProc);
    anvil.kill('SIGTERM');
    try {
      rmSync(tempStorePath, { force: true });
    } catch {
      // ignore cleanup
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
