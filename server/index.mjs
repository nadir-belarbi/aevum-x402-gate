import 'dotenv/config';
import express from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  createPublicClient,
  defineChain,
  formatUnits,
  http,
  keccak256,
  parseAbi,
  parseEventLogs,
  toHex
} from 'viem';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

export const REQUIRED_CHAIN_ID = 44005;
export const DEFAULT_RPC_URL = 'https://rpc-test.qday.info';
export const DEFAULT_EXPLORER_URL = 'https://explorer-test.qday.info';
export const DEFAULT_TUSD8_ADDRESS = '0x456569838f1d43009A91ebA4263147Afd7233483';
export const DEFAULT_SIGNAL_PRICE = 250000n; // 0.25 tUSD8 (6 decimals)
export const DEFAULT_CHALLENGE_TTL_SEC = 120;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const MAX_CONSUMED_STORE = 5000;

export const GATE_EVENTS_ABI = parseAbi([
  'event PolicyCreated(bytes32 indexed policyId, address indexed payer, address indexed authorizedAgent, address allowedMerchant, uint128 maxPerCall, uint128 totalBudgetCap, uint64 expiresAt)',
  'event PolicyUpdated(bytes32 indexed policyId, address indexed payer, uint128 maxPerCall, uint128 totalBudgetCap, uint64 expiresAt)',
  'event PolicyRevoked(bytes32 indexed policyId, address indexed payer, uint128 spentAmount, uint256 revokedAt)',
  'event X402Settled(bytes32 indexed policyId, bytes32 indexed requestId, address indexed payer, address authorizedAgent, address merchant, uint128 amount, uint128 remainingBudget, bool gasless)'
]);

function isConfiguredAddress(addr) {
  return (
    typeof addr === 'string' &&
    /^0x[a-fA-F0-9]{40}$/.test(addr) &&
    addr.toLowerCase() !== ZERO_ADDRESS
  );
}

function loadDeploymentConfig() {
  const deployPath = join(ROOT, 'deployments', 'chain-44005.json');
  if (!existsSync(deployPath)) return {};
  try {
    return JSON.parse(readFileSync(deployPath, 'utf8'));
  } catch {
    return {};
  }
}

function hashResource(method, path, pair) {
  return createHash('sha256').update(`${method.toUpperCase()}:${path}?pair=${pair}`).digest('hex');
}

function signChallengePayload(payloadB64, secret) {
  return createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

function issueSignedChallenge({ pair, amount, gate, merchant, ttlSec, hmacSecret }) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + ttlSec;
  const resourceHash = hashResource('GET', '/api/v1/alpha-signal', pair);
  const nonce = randomBytes(16).toString('hex');
  const requestId = keccak256(toHex(`x402:${resourceHash}:${expiresAt}:${nonce}`));

  const payload = {
    v: 1,
    requestId,
    resourceHash,
    pair,
    amount: amount.toString(),
    gate,
    merchant,
    issuedAt,
    expiresAt
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signChallengePayload(payloadB64, hmacSecret);
  const challengeToken = `${payloadB64}.${sig}`;

  return { ...payload, challengeToken };
}

function verifySignedChallenge(challengeToken, expectedPair, hmacSecret) {
  if (!challengeToken || typeof challengeToken !== 'string' || !challengeToken.includes('.')) {
    return { ok: false, status: 401, code: 'MISSING_OR_MALFORMED_CHALLENGE', error: 'Missing or malformed X-Challenge-Token' };
  }
  const parts = challengeToken.split('.');
  if (parts.length !== 2) {
    return { ok: false, status: 401, code: 'MALFORMED_CHALLENGE', error: 'Malformed X-Challenge-Token' };
  }
  const [payloadB64, providedSig] = parts;
  const expectedSig = signChallengePayload(payloadB64, hmacSecret);

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, status: 401, code: 'INVALID_CHALLENGE_SIGNATURE', error: 'Invalid HMAC signature on x402 challenge token' };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, status: 401, code: 'INVALID_CHALLENGE_PAYLOAD', error: 'Corrupted challenge token payload' };
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof parsed.expiresAt !== 'number' || now > parsed.expiresAt) {
    return { ok: false, status: 401, code: 'CHALLENGE_EXPIRED', error: 'x402 challenge TTL expired; request a new 402 challenge' };
  }

  const expectedResourceHash = hashResource('GET', '/api/v1/alpha-signal', expectedPair);
  if (parsed.resourceHash !== expectedResourceHash) {
    return { ok: false, status: 401, code: 'RESOURCE_MISMATCH', error: 'Challenge token does not match requested resource' };
  }

  return { ok: true, challenge: parsed };
}

function loadConsumedStore(storePath) {
  if (!storePath || !existsSync(storePath)) return new Set();
  try {
    const raw = JSON.parse(readFileSync(storePath, 'utf8'));
    if (Array.isArray(raw)) {
      return new Set(raw.slice(-MAX_CONSUMED_STORE).map((x) => String(x).toLowerCase()));
    }
  } catch {
    console.warn(`[aevum-x402-gate] Could not load consumed proof store at ${storePath}; starting fresh.`);
  }
  return new Set();
}

function pruneSet(set, maxSize) {
  while (set.size > maxSize) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

async function persistConsumedStore(storePath, set) {
  if (!storePath) return;
  try {
    pruneSet(set, MAX_CONSUMED_STORE);
    await mkdir(dirname(storePath), { recursive: true });
    await writeFile(storePath, JSON.stringify([...set], null, 2) + '\n', 'utf8');
  } catch (err) {
    console.warn(
      `[aevum-x402-gate] Failed to persist consumed proof store (${err instanceof Error ? err.code || err.message : 'unknown error'}).`
    );
  }
}

export function createX402App(overrides = {}) {
  const deployment = loadDeploymentConfig();
  const chainId = Number(overrides.chainId ?? process.env.AEVUM_CHAIN_ID ?? REQUIRED_CHAIN_ID);
  if (chainId !== REQUIRED_CHAIN_ID) {
    throw new Error(`Unsupported chainId ${chainId}: AevumX402Gate strictly requires QDay Aevum Chain ID ${REQUIRED_CHAIN_ID}.`);
  }

  const rpcUrl = overrides.rpcUrl || process.env.AEVUM_RPC_URL || DEFAULT_RPC_URL;
  const explorerUrl = (overrides.explorerUrl || process.env.AEVUM_EXPLORER_URL || DEFAULT_EXPLORER_URL).replace(/\/$/, '');
  const tokenAddress = overrides.tokenAddress || process.env.TUSD8_ADDRESS || deployment.tokenAddress || DEFAULT_TUSD8_ADDRESS;
  const gateAddress =
    (overrides.gateAddress !== undefined ? overrides.gateAddress : undefined) ??
    (process.env.GATE_ADDRESS?.trim() || deployment.gateAddress || '');
  const merchantAddress =
    (overrides.merchantAddress !== undefined ? overrides.merchantAddress : undefined) ??
    (process.env.MERCHANT_ADDRESS?.trim() || deployment.merchantAddress || '');
  const priceAmount = BigInt(overrides.priceAmount || DEFAULT_SIGNAL_PRICE);
  const challengeTtlSec = Number(overrides.challengeTtlSec || process.env.X402_CHALLENGE_TTL_SEC || DEFAULT_CHALLENGE_TTL_SEC);
  const hmacSecret = overrides.hmacSecret || process.env.X402_HMAC_SECRET || randomBytes(32).toString('hex');
  const consumedStorePath =
    overrides.consumedStorePath !== undefined
      ? overrides.consumedStorePath
      : process.env.CONSUMED_STORE_PATH || join(ROOT, 'data', 'consumed-txs.json');

  const gateConfigured = isConfiguredAddress(gateAddress) && isConfiguredAddress(merchantAddress);

  const aevumChain = defineChain({
    id: REQUIRED_CHAIN_ID,
    name: 'QDay Aevum Testnet',
    nativeCurrency: { name: 'QDay Testnet', symbol: 'tQDAY', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    blockExplorers: { default: { name: 'Aevum Explorer', url: explorerUrl } }
  });

  const publicClient = createPublicClient({
    chain: aevumChain,
    transport: http(rpcUrl)
  });

  let rpcChainVerified = false;
  async function ensureRpcChain44005() {
    if (rpcChainVerified) return true;
    try {
      const liveChainId = await publicClient.getChainId();
      if (BigInt(liveChainId) === BigInt(REQUIRED_CHAIN_ID)) {
        rpcChainVerified = true;
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  const usedTxHashes = loadConsumedStore(consumedStorePath);
  const inFlightTxHashes = new Set();
  const usedRequestIds = new Set();
  const inFlightRequestIds = new Set();

  const app = express();
  app.use(express.json());

  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Payment-Proof, X-Challenge-Token, X-Policy-Id');
    res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'aevum-x402-gate',
      chainId: REQUIRED_CHAIN_ID,
      explorerUrl,
      tokenAddress,
      gateAddress: gateConfigured ? gateAddress : null,
      merchantAddress: gateConfigured ? merchantAddress : null,
      gateConfigured,
      priceAmount: priceAmount.toString(),
      challengeTtlSec,
      statelessHmacChallenge: true,
      consumedProofs: usedTxHashes.size
    });
  });

  app.get('/api/proofs', (_req, res) => {
    const proofsPath = join(ROOT, 'web', 'public', 'proofs.json');
    if (!existsSync(proofsPath)) {
      res.json({
        network: 'QDay Aevum Testnet',
        chainId: REQUIRED_CHAIN_ID,
        explorerUrl,
        tokenAddress,
        gateAddress: gateConfigured ? gateAddress : null,
        mode: 'pending',
        steps: []
      });
      return;
    }
    try {
      const payload = JSON.parse(readFileSync(proofsPath, 'utf8'));
      res.json(payload);
    } catch {
      res.status(500).json({ error: 'Unable to parse proofs.json' });
    }
  });

  app.get('/api/v1/alpha-signal', async (req, res) => {
    // Fail closed if gate or merchant is unset / zero address
    if (!gateConfigured) {
      res.status(503).json({
        error: 'AevumX402Gate or merchant address is not configured on this server',
        code: 'GATE_NOT_CONFIGURED'
      });
      return;
    }

    // Hard-enforce live RPC Chain ID === 44005 (cached after first verified check)
    const chainOk = await ensureRpcChain44005();
    if (!chainOk) {
      res.status(503).json({
        error: `Upstream RPC failed Chain ID ${REQUIRED_CHAIN_ID} verification`,
        code: 'CHAIN_ID_MISMATCH'
      });
      return;
    }

    const pair = String(req.query.pair || 'QDAY-USD').toUpperCase().slice(0, 24);
    const rawProof = req.header('X-Payment-Proof');

    if (!rawProof) {
      const signed = issueSignedChallenge({
        pair,
        amount: priceAmount,
        gate: gateAddress,
        merchant: merchantAddress,
        ttlSec: challengeTtlSec,
        hmacSecret
      });
      res.setHeader(
        'WWW-Authenticate',
        `x402 realm="AevumX402Gate", chainId="${REQUIRED_CHAIN_ID}", token="${tokenAddress}", amount="${priceAmount.toString()}", requestId="${signed.requestId}", expiresAt="${signed.expiresAt}", challenge="${signed.challengeToken}"`
      );
      res.status(402).json({
        error: 'Payment Required',
        scheme: 'x402-settle-then-prove',
        chainId: REQUIRED_CHAIN_ID,
        token: tokenAddress,
        gate: gateAddress,
        merchant: merchantAddress,
        amount: priceAmount.toString(),
        amountFormatted: `${formatUnits(priceAmount, 6)} tUSD8`,
        pair,
        requestId: signed.requestId,
        resourceHash: signed.resourceHash,
        expiresAt: signed.expiresAt,
        challengeToken: signed.challengeToken,
        settlementMethods: ['settleX402WithAuthorization', 'settleX402WithAllowance']
      });
      return;
    }

    let txHash = rawProof.trim();
    let challengeToken = req.header('X-Challenge-Token')?.trim() || '';
    let expectedPolicyId = req.header('X-Policy-Id')?.trim() || undefined;

    if (txHash.startsWith('{')) {
      try {
        const parsed = JSON.parse(txHash);
        txHash = String(parsed.txHash || '').trim();
        if (parsed.challengeToken) challengeToken = String(parsed.challengeToken).trim();
        if (parsed.policyId) expectedPolicyId = String(parsed.policyId).trim();
      } catch {
        res.status(400).json({ error: 'Malformed JSON in X-Payment-Proof header', code: 'MALFORMED_PROOF' });
        return;
      }
    }

    // 1) Verify stateless HMAC-SHA256 challenge signature, resource binding, and short TTL
    const verifiedChallenge = verifySignedChallenge(challengeToken, pair, hmacSecret);
    if (!verifiedChallenge.ok) {
      res.status(verifiedChallenge.status).json({
        error: verifiedChallenge.error,
        code: verifiedChallenge.code
      });
      return;
    }

    const ch = verifiedChallenge.challenge;
    if (!isConfiguredAddress(ch.gate) || ch.gate.toLowerCase() !== gateAddress.toLowerCase()) {
      res.status(401).json({
        error: 'Challenge gate address does not match configured AevumX402Gate',
        code: 'GATE_MISMATCH'
      });
      return;
    }

    if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) {
      res.status(400).json({ error: 'Invalid X-Payment-Proof txHash format', code: 'INVALID_TX_HASH' });
      return;
    }

    // 2) Synchronous atomic TOCTOU lock BEFORE any await
    const normalizedHash = txHash.toLowerCase();
    const normalizedReqId = String(ch.requestId).toLowerCase();
    if (usedTxHashes.has(normalizedHash) || inFlightTxHashes.has(normalizedHash)) {
      res.status(409).json({
        error: 'Duplicate or in-flight payment proof rejected',
        code: 'TX_HASH_ALREADY_CONSUMED',
        txHash
      });
      return;
    }
    if (usedRequestIds.has(normalizedReqId) || inFlightRequestIds.has(normalizedReqId)) {
      res.status(409).json({
        error: 'Challenge requestId already consumed or in-flight',
        code: 'CHALLENGE_ALREADY_CONSUMED'
      });
      return;
    }

    inFlightTxHashes.add(normalizedHash);
    inFlightRequestIds.add(normalizedReqId);

    try {
      // 3) Verify on-chain receipt & exact X402Settled event match
      const receipt = await publicClient.getTransactionReceipt({ hash: txHash });
      if (!receipt || receipt.status !== 'success') {
        res.status(402).json({
          error: 'Transaction receipt not confirmed or reverted',
          code: 'RECEIPT_NOT_CONFIRMED',
          txHash
        });
        return;
      }

      const decodedLogs = parseEventLogs({
        abi: GATE_EVENTS_ABI,
        logs: receipt.logs,
        eventName: 'X402Settled'
      });

      const matching = decodedLogs.find((log) => {
        const fromGate =
          log.address.toLowerCase() === ch.gate.toLowerCase() &&
          ch.gate.toLowerCase() === gateAddress.toLowerCase();
        const toMerchant = log.args.merchant.toLowerCase() === ch.merchant.toLowerCase();
        const enoughAmount = log.args.amount >= BigInt(ch.amount);
        const matchesReq = log.args.requestId.toLowerCase() === normalizedReqId;
        const matchesPolicy =
          !expectedPolicyId || log.args.policyId.toLowerCase() === expectedPolicyId.toLowerCase();
        return fromGate && toMerchant && enoughAmount && matchesReq && matchesPolicy;
      });

      if (!matching) {
        res.status(402).json({
          error: 'No valid X402Settled event matching gate, policyId, requestId, merchant, and amount',
          code: 'EVENT_MISMATCH',
          txHash
        });
        return;
      }

      usedTxHashes.add(normalizedHash);
      usedRequestIds.add(normalizedReqId);
      pruneSet(usedRequestIds, MAX_CONSUMED_STORE);
      await persistConsumedStore(consumedStorePath, usedTxHashes);

      res.status(200).json({
        status: 'UNLOCKED',
        pair,
        signal: {
          pair,
          regime: 'ACCUMULATION',
          confidence: 0.87,
          fairValueBandUsd: [0.42, 0.49],
          liquidityDepthScore: 92,
          generatedAt: new Date().toISOString()
        },
        paymentReceipt: {
          txHash,
          blockNumber: receipt.blockNumber.toString(),
          policyId: matching.args.policyId,
          requestId: matching.args.requestId,
          payer: matching.args.payer,
          authorizedAgent: matching.args.authorizedAgent,
          merchant: matching.args.merchant,
          amount: matching.args.amount.toString(),
          amountFormatted: `${formatUnits(matching.args.amount, 6)} tUSD8`,
          remainingBudget: matching.args.remainingBudget.toString(),
          gasless: matching.args.gasless,
          explorerUrl: `${explorerUrl}/tx/${txHash}`
        }
      });
    } catch {
      res.status(402).json({
        error: 'Unable to verify on-chain X402Settled transaction receipt',
        code: 'RECEIPT_VERIFICATION_FAILED',
        txHash
      });
    } finally {
      inFlightTxHashes.delete(normalizedHash);
      inFlightRequestIds.delete(normalizedReqId);
    }
  });

  const webDist = join(ROOT, 'web', 'dist');
  if (existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(join(webDist, 'index.html'));
    });
  }

  return app;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 4020);
  const app = createX402App();
  app.listen(port, () => {
    console.log(`AevumX402 Gate server listening on http://localhost:${port}`);
  });
}
