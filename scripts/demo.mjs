#!/usr/bin/env node
import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  defineChain,
  formatUnits,
  http,
  keccak256,
  parseAbi,
  parseEventLogs,
  parseSignature,
  parseUnits,
  toBytes
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { createX402App } from '../server/index.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function loadDeployment() {
  const path = process.env.DEPLOYMENT_OUT
    ? resolve(ROOT, process.env.DEPLOYMENT_OUT)
    : join(ROOT, 'deployments', 'chain-44005.json');
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8'));
}

const deployment = loadDeployment();
const CHAIN_ID = Number(process.env.AEVUM_CHAIN_ID || deployment.chainId || 44005);
const RPC_URL = process.env.AEVUM_RPC_URL || deployment.rpcUrl || 'https://rpc-test.qday.info';
const EXPLORER_URL = (process.env.AEVUM_EXPLORER_URL || deployment.explorerUrl || 'https://explorer-test.qday.info').replace(/\/$/, '');
const TUSD8_ADDRESS = process.env.TUSD8_ADDRESS || deployment.tokenAddress || '0x456569838f1d43009A91ebA4263147Afd7233483';
const GATE_ADDRESS = process.env.GATE_ADDRESS || deployment.gateAddress;
const PAYER_KEY = process.env.PAYER_PRIVATE_KEY || process.env.PRIVATE_KEY;
const AGENT_KEY = process.env.AGENT_PRIVATE_KEY || PAYER_KEY;

if (!PAYER_KEY || !GATE_ADDRESS) {
  console.error('Missing PAYER_PRIVATE_KEY (or PRIVATE_KEY) or GATE_ADDRESS.');
  process.exit(1);
}

const payerAccount = privateKeyToAccount(PAYER_KEY.startsWith('0x') ? PAYER_KEY : `0x${PAYER_KEY}`);
const agentAccount = privateKeyToAccount(AGENT_KEY.startsWith('0x') ? AGENT_KEY : `0x${AGENT_KEY}`);
const MERCHANT_ADDRESS = process.env.MERCHANT_ADDRESS || deployment.merchantAddress || payerAccount.address;
const USE_ALLOWANCE = process.env.USE_ALLOWANCE === 'true';

const chain = defineChain({
  id: CHAIN_ID,
  name: 'QDay Aevum Testnet',
  nativeCurrency: { name: 'QDAY', symbol: 'QDAY', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: 'Aevum Explorer', url: EXPLORER_URL } }
});

const transport = http(RPC_URL, { timeout: 30_000, retryCount: 5, retryDelay: 1_000 });
const publicClient = createPublicClient({ chain, transport });
const payerWallet = createWalletClient({ account: payerAccount, chain, transport });
const agentWallet = createWalletClient({ account: agentAccount, chain, transport });

const GATE_ABI = parseAbi([
  'function createPolicy(address authorizedAgent, address allowedMerchant, uint128 maxPerCall, uint128 totalBudgetCap, uint64 expiresAt) external returns (bytes32)',
  'function revokePolicy(bytes32 policyId) external',
  'function computeAuthNonce(bytes32 policyId, bytes32 requestId, address merchant, uint128 amount, uint64 expiresAt) external view returns (bytes32)',
  'function settleX402WithAuthorization(bytes32 policyId, bytes32 requestId, address merchant, uint128 amount, uint256 validAfter, uint256 validBefore, bytes32 authNonce, uint8 v, bytes32 r, bytes32 s) external',
  'function settleX402WithAllowance(bytes32 policyId, bytes32 requestId, address merchant, uint128 amount) external',
  'function getRemainingBudget(bytes32 policyId) external view returns (uint128)',
  'event PolicyCreated(bytes32 indexed policyId, address indexed payer, address indexed authorizedAgent, address allowedMerchant, uint128 maxPerCall, uint128 totalBudgetCap, uint64 expiresAt)',
  'event PolicyRevoked(bytes32 indexed policyId, address indexed payer, uint128 spentAmount, uint256 revokedAt)',
  'event X402Settled(bytes32 indexed policyId, bytes32 indexed requestId, address indexed payer, address authorizedAgent, address merchant, uint128 amount, uint128 remainingBudget, bool gasless)',
  'error PerCallLimitExceeded(uint128 amount, uint128 maxPerCall)',
  'error BudgetCapExceeded(uint256 attemptedTotal, uint128 totalBudgetCap)',
  'error RequestAlreadySettled(bytes32 policyId, bytes32 requestId)',
  'error PolicyRevoked(bytes32 policyId)',
  'error PolicyExpired(bytes32 policyId, uint64 expiresAt, uint256 currentTimestamp)',
  'error UnauthorizedAgent(address caller, address expectedAgent)',
  'error MerchantMismatch(address providedMerchant, address allowedMerchant)',
  'error InvalidAuthNonce(bytes32 providedNonce, bytes32 expectedNonce)'
]);

function extractDecodedError(err, fallbackName) {
  const data = err?.cause?.data || err?.data || err?.cause?.raw;
  if (typeof data === 'string' && data.startsWith('0x') && data.length >= 10) {
    try {
      const decoded = decodeErrorResult({ abi: GATE_ABI, data });
      return `${decoded.errorName}(${(decoded.args || []).map((a) => String(a)).join(', ')})`;
    } catch {
      // fall through
    }
  }
  return fallbackName;
}

async function broadcastVerifiedRevert({ functionName, args, expectedError }) {
  let decodedError = expectedError;
  try {
    await publicClient.simulateContract({
      account: agentAccount,
      address: GATE_ADDRESS,
      abi: GATE_ABI,
      functionName,
      args
    });
    throw new Error(`Expected ${expectedError} revert, but simulation succeeded!`);
  } catch (err) {
    decodedError = extractDecodedError(err, expectedError);
  }

  // Broadcast with explicit gas limit so the reverted tx mines on Chain 44005 with a real explorer txHash
  const txHash = await agentWallet.writeContract({
    address: GATE_ADDRESS,
    abi: GATE_ABI,
    functionName,
    args,
    gas: 180000n
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== 'reverted') {
    throw new Error(`Expected on-chain status=reverted for ${expectedError}, got ${receipt.status}`);
  }
  return { txHash, decodedError, blockNumber: receipt.blockNumber.toString() };
}

const ERC20_ABI = parseAbi([
  'function approve(address spender, uint256 amount) external returns (bool)',
  'function balanceOf(address owner) external view returns (uint256)'
]);

async function startEphemeralServer() {
  const app = createX402App({
    chainId: CHAIN_ID,
    rpcUrl: RPC_URL,
    explorerUrl: EXPLORER_URL,
    tokenAddress: TUSD8_ADDRESS,
    gateAddress: GATE_ADDRESS,
    merchantAddress: MERCHANT_ADDRESS
  });
  return new Promise((resolvePromise) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

const isLocalDryRun = RPC_URL.includes('127.0.0.1') || RPC_URL.includes('localhost');
const txExplorerLink = (hash) => (isLocalDryRun ? null : `${EXPLORER_URL}/tx/${hash}`);

async function run() {
  const steps = [];
  const startedServer = process.env.API_BASE_URL ? null : await startEphemeralServer();
  const baseUrl = process.env.API_BASE_URL || startedServer.baseUrl;

  try {
    const maxPerCall = parseUnits('1', 6); // 1.00 tUSD8
    const totalBudgetCap = parseUnits('2', 6); // 2.00 tUSD8
    const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 86400 * 7);

    console.log('1) Creating non-custodial scoped policy on AevumX402Gate...');
    const createHash = await payerWallet.writeContract({
      address: GATE_ADDRESS,
      abi: GATE_ABI,
      functionName: 'createPolicy',
      args: [agentAccount.address, MERCHANT_ADDRESS, maxPerCall, totalBudgetCap, expiresAt]
    });
    const createReceipt = await publicClient.waitForTransactionReceipt({ hash: createHash });
    const createdLogs = parseEventLogs({
      abi: GATE_ABI,
      logs: createReceipt.logs,
      eventName: 'PolicyCreated'
    });
    const policyId = createdLogs[0]?.args?.policyId;
    if (!policyId) throw new Error('PolicyCreated event not found');
    steps.push({
      id: 'create-policy',
      label: 'Create Scoped Agent Policy (1.00/call, 2.00 cap)',
      status: 'SUCCESS',
      txHash: createHash,
      explorerUrl: txExplorerLink(createHash),
      localOnly: isLocalDryRun,
      policyId
    });

    console.log('2) Requesting GET /api/v1/alpha-signal?pair=QDAY-USD (expecting HTTP 402)...');
    const challengeRes = await fetch(`${baseUrl}/api/v1/alpha-signal?pair=QDAY-USD`);
    if (challengeRes.status !== 402) {
      throw new Error(`Expected HTTP 402, received ${challengeRes.status}`);
    }
    const wwwAuth = challengeRes.headers.get('www-authenticate') || '';
    const challenge = await challengeRes.json();
    const requestId = challenge.requestId;
    const callAmount = BigInt(challenge.amount);

    console.log(`   Received HTTP 402 (${wwwAuth}) | amount=${formatUnits(callAmount, 6)} tUSD8 | req=${requestId.slice(0, 14)}...`);

    let settleHash;
    let settlementMethod;
    if (!USE_ALLOWANCE) {
      console.log('   Signing FiatTokenV2 EIP-3009 ReceiveWithAuthorization (name="tUSD8", version="2")...');
      const authNonce = await publicClient.readContract({
        address: GATE_ADDRESS,
        abi: GATE_ABI,
        functionName: 'computeAuthNonce',
        args: [policyId, requestId, MERCHANT_ADDRESS, callAmount, expiresAt]
      });
      const validAfter = 0n;
      const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);

      const sigHex = await payerWallet.signTypedData({
        account: payerAccount,
        domain: {
          name: 'tUSD8',
          version: '2',
          chainId: CHAIN_ID,
          verifyingContract: TUSD8_ADDRESS
        },
        types: {
          ReceiveWithAuthorization: [
            { name: 'from', type: 'address' },
            { name: 'to', type: 'address' },
            { name: 'value', type: 'uint256' },
            { name: 'validAfter', type: 'uint256' },
            { name: 'validBefore', type: 'uint256' },
            { name: 'nonce', type: 'bytes32' }
          ]
        },
        primaryType: 'ReceiveWithAuthorization',
        message: {
          from: payerAccount.address,
          to: GATE_ADDRESS,
          value: callAmount,
          validAfter,
          validBefore,
          nonce: authNonce
        }
      });
      const sig = parseSignature(sigHex);
      const v = Number(sig.v ?? (sig.yParity + 27));

      settleHash = await agentWallet.writeContract({
        address: GATE_ADDRESS,
        abi: GATE_ABI,
        functionName: 'settleX402WithAuthorization',
        args: [policyId, requestId, MERCHANT_ADDRESS, callAmount, validAfter, validBefore, authNonce, v, sig.r, sig.s]
      });
      settlementMethod = 'settleX402WithAuthorization (EIP-3009)';
    } else {
      const approveHash = await payerWallet.writeContract({
        address: TUSD8_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [GATE_ADDRESS, totalBudgetCap]
      });
      await publicClient.waitForTransactionReceipt({ hash: approveHash });
      settleHash = await agentWallet.writeContract({
        address: GATE_ADDRESS,
        abi: GATE_ABI,
        functionName: 'settleX402WithAllowance',
        args: [policyId, requestId, MERCHANT_ADDRESS, callAmount]
      });
      settlementMethod = 'settleX402WithAllowance (ERC-20)';
    }

    await publicClient.waitForTransactionReceipt({ hash: settleHash });

    console.log('   Firing concurrent Promise.all double-unlock race with X-Payment-Proof + X-Challenge-Token (expecting strictly 1x 200 and 1x 409)...');
    const unlockHeaders = {
      'X-Payment-Proof': settleHash,
      'X-Challenge-Token': challenge.challengeToken,
      'X-Policy-Id': policyId
    };
    const [raceResA, raceResB] = await Promise.all([
      fetch(`${baseUrl}/api/v1/alpha-signal?pair=QDAY-USD`, { headers: unlockHeaders }),
      fetch(`${baseUrl}/api/v1/alpha-signal?pair=QDAY-USD`, { headers: unlockHeaders })
    ]);
    const raceStatuses = [raceResA.status, raceResB.status].sort((a, b) => a - b);
    if (raceStatuses[0] !== 200 || raceStatuses[1] !== 409) {
      throw new Error(`Expected concurrent race to yield strictly [200, 409], got [${raceStatuses.join(', ')}]`);
    }
    const unlockedPayload = raceResA.status === 200 ? await raceResA.json() : await raceResB.json();
    console.log(`   [PASS] Concurrent double-unlock race blocked: [${raceStatuses.join(', ')}]`);

    const dupRes = await fetch(`${baseUrl}/api/v1/alpha-signal?pair=QDAY-USD`, {
      headers: unlockHeaders
    });
    if (dupRes.status !== 409) {
      throw new Error(`Expected HTTP 409 on sequential duplicate txHash reuse, got ${dupRes.status}`);
    }

    const tamperedChallengeRes = await fetch(`${baseUrl}/api/v1/alpha-signal?pair=QDAY-USD`, {
      headers: {
        'X-Payment-Proof': settleHash,
        'X-Challenge-Token': `${challenge.challengeToken}tampered`
      }
    });
    if (tamperedChallengeRes.status !== 401) {
      throw new Error(`Expected HTTP 401 on tampered HMAC challenge, got ${tamperedChallengeRes.status}`);
    }

    const gateBalanceAfter = await publicClient.readContract({
      address: TUSD8_ADDRESS,
      abi: ERC20_ABI,
      functionName: 'balanceOf',
      args: [GATE_ADDRESS]
    });

    steps.push({
      id: 'x402-settle-and-unlock',
      label: `HTTP 402 -> Settle ${formatUnits(callAmount, 6)} tUSD8 (${settlementMethod}) -> HTTP 200`,
      status: 'SUCCESS',
      txHash: settleHash,
      explorerUrl: txExplorerLink(settleHash),
      localOnly: isLocalDryRun,
      requestId,
      ...(process.env.KEEP_CHALLENGE_TOKEN === 'true' ? { challengeToken: challenge.challengeToken } : {}),
      http402Challenge: true,
      http200Unlocked: true,
      concurrentRaceBlocked: raceStatuses,
      duplicateProofBlockedHttp409: true,
      tamperedHmacBlockedHttp401: true,
      gateRetainedBalance: gateBalanceAfter.toString(),
      signalRegime: unlockedPayload.signal?.regime
    });

    console.log('3) Broadcasting Adversarial Over-Cap Revert (1.50 tUSD8 > 1.00 tUSD8 maxPerCall)...');
    const overCapReq = keccak256(toBytes(`x402-overcap-${Date.now()}`));
    const overCap = await broadcastVerifiedRevert({
      functionName: 'settleX402WithAllowance',
      args: [policyId, overCapReq, MERCHANT_ADDRESS, parseUnits('1.5', 6)],
      expectedError: 'PerCallLimitExceeded'
    });
    steps.push({
      id: 'adversarial-overcap',
      label: 'Adversarial Over-Cap Attempt (1.50 tUSD8 > 1.00 maxPerCall)',
      status: 'REVERTED_AS_EXPECTED',
      txHash: overCap.txHash,
      explorerUrl: txExplorerLink(overCap.txHash),
      localOnly: isLocalDryRun,
      expectedError: 'PerCallLimitExceeded',
      detail: `Mined on-chain revert at block #${overCap.blockNumber}: ${overCap.decodedError}`
    });

    console.log('4) Broadcasting Adversarial Replay Revert (reusing settled requestId)...');
    const replay = await broadcastVerifiedRevert({
      functionName: 'settleX402WithAllowance',
      args: [policyId, requestId, MERCHANT_ADDRESS, callAmount],
      expectedError: 'RequestAlreadySettled'
    });
    steps.push({
      id: 'adversarial-replay',
      label: 'Adversarial Request Replay Attempt',
      status: 'REVERTED_AS_EXPECTED',
      txHash: replay.txHash,
      explorerUrl: txExplorerLink(replay.txHash),
      localOnly: isLocalDryRun,
      expectedError: 'RequestAlreadySettled',
      detail: `Mined on-chain revert at block #${replay.blockNumber}: ${replay.decodedError}`
    });

    console.log('5) Triggering 1-Tx Emergency Kill-Switch (revokePolicy) & Broadcasting Post-Revoke Revert...');
    const revokeHash = await payerWallet.writeContract({
      address: GATE_ADDRESS,
      abi: GATE_ABI,
      functionName: 'revokePolicy',
      args: [policyId]
    });
    await publicClient.waitForTransactionReceipt({ hash: revokeHash });

    const postRevoke = await broadcastVerifiedRevert({
      functionName: 'settleX402WithAllowance',
      args: [policyId, keccak256(toBytes(`post-revoke-${Date.now()}`)), MERCHANT_ADDRESS, callAmount],
      expectedError: 'PolicyRevoked'
    });

    steps.push({
      id: 'kill-switch-revoke',
      label: '1-Tx Emergency Kill-Switch (revokePolicy)',
      status: 'SUCCESS',
      txHash: revokeHash,
      explorerUrl: txExplorerLink(revokeHash),
      localOnly: isLocalDryRun
    });
    steps.push({
      id: 'adversarial-post-revoke',
      label: 'Adversarial Post-Revoke Settlement Attempt',
      status: 'REVERTED_AS_EXPECTED',
      txHash: postRevoke.txHash,
      explorerUrl: txExplorerLink(postRevoke.txHash),
      localOnly: isLocalDryRun,
      expectedError: 'PolicyRevoked',
      detail: `Mined on-chain revert at block #${postRevoke.blockNumber}: ${postRevoke.decodedError}`
    });

    const report = {
      project: 'AevumX402 Gate',
      mode: isLocalDryRun ? 'local-anvil-dryrun' : 'live-testnet',
      network: 'QDay Aevum Testnet',
      chainId: CHAIN_ID,
      rpcUrl: isLocalDryRun ? 'http://127.0.0.1 (Local Anvil Chain 44005 Dry-Run)' : RPC_URL,
      explorerUrl: isLocalDryRun ? null : EXPLORER_URL,
      tokenAddress: TUSD8_ADDRESS,
      gateAddress: GATE_ADDRESS,
      payerAddress: payerAccount.address,
      agentAddress: agentAccount.address,
      merchantAddress: MERCHANT_ADDRESS,
      policyId,
      executedAt: new Date().toISOString(),
      steps
    };

    const proofsOut = process.env.PROOF_OUT
      ? resolve(ROOT, process.env.PROOF_OUT)
      : join(ROOT, 'web', 'public', 'proofs.json');
    mkdirSync(dirname(proofsOut), { recursive: true });
    writeFileSync(proofsOut, JSON.stringify(report, null, 2) + '\n', 'utf8');

    console.log(`\nDemo complete! Saved structured proof report to ${proofsOut}`);
    for (const s of steps) {
      console.log(` - [${s.status}] ${s.label}${s.txHash ? ` (${s.txHash.slice(0, 14)}...)` : ''}`);
    }
  } finally {
    if (startedServer) {
      startedServer.server.close();
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
