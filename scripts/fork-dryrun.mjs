#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  formatUnits,
  http,
  parseAbi,
  parseUnits,
  toHex
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

const FORK_RPC = process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info';
const REAL_TUSD8 = '0x456569838f1d43009A91ebA4263147Afd7233483';
const ANVIL_PORT = 18546;
const API_PORT = 14021;
const LOCAL_RPC = `http://127.0.0.1:${ANVIL_PORT}`;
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

async function waitForRpc(url, timeoutMs = 25000) {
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
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for forked Anvil RPC at ${url}`);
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

async function main() {
  const anvilBin = findAnvilBinary();
  console.log(`Starting local Shanghai fork of ${FORK_RPC} on port ${ANVIL_PORT}...`);
  const anvil = spawn(
    anvilBin,
    ['--fork-url', FORK_RPC, '--port', String(ANVIL_PORT), '--hardfork', 'shanghai', '--silent'],
    { stdio: 'ignore' }
  );

  const tempStorePath = join(tmpdir(), `aevum-fork-consumed-${Date.now()}.json`);
  let serverProc = null;

  try {
    await waitForRpc(LOCAL_RPC);

    const chain = defineChain({
      id: CHAIN_ID,
      name: 'QDay Aevum Fork',
      nativeCurrency: { name: 'QDay Testnet', symbol: 'tQDAY', decimals: 18 },
      rpcUrls: { default: { http: [LOCAL_RPC] } }
    });
    const publicClient = createPublicClient({ chain, transport: http(LOCAL_RPC) });
    const forkedChainId = await publicClient.getChainId();
    const blockNumber = await publicClient.getBlockNumber();
    console.log(`Forked live QDay Aevum Chain ID ${forkedChainId} at block #${blockNumber}`);

    const payerKey = generatePrivateKey();
    const agentKey = generatePrivateKey();
    const merchantKey = generatePrivateKey();
    const payer = privateKeyToAccount(payerKey);
    const agent = privateKeyToAccount(agentKey);
    const merchant = privateKeyToAccount(merchantKey);

    const hundredEthHex = toHex(100n * 10n ** 18n);
    await rpcCall(LOCAL_RPC, 'anvil_setBalance', [payer.address, hundredEthHex]);
    await rpcCall(LOCAL_RPC, 'anvil_setBalance', [agent.address, hundredEthHex]);

    // Fund payer with real tUSD8 on the fork via FiatTokenV2 masterMinter impersonation
    const fiatAbi = parseAbi([
      'function masterMinter() external view returns (address)',
      'function configureMinter(address minter, uint256 minterAllowedAmount) external returns (bool)',
      'function mint(address to, uint256 amount) external returns (bool)',
      'function balanceOf(address account) external view returns (uint256)',
      'function name() external view returns (string)',
      'function version() external view returns (string)'
    ]);

    const [name, version, masterMinter] = await Promise.all([
      publicClient.readContract({ address: REAL_TUSD8, abi: fiatAbi, functionName: 'name' }),
      publicClient.readContract({ address: REAL_TUSD8, abi: fiatAbi, functionName: 'version' }),
      publicClient.readContract({ address: REAL_TUSD8, abi: fiatAbi, functionName: 'masterMinter' })
    ]);
    console.log(`Real tUSD8 on fork: name="${name}" version="${version}" masterMinter=${masterMinter}`);

    await rpcCall(LOCAL_RPC, 'anvil_setBalance', [masterMinter, hundredEthHex]);
    await rpcCall(LOCAL_RPC, 'anvil_impersonateAccount', [masterMinter]);
    const masterWallet = createWalletClient({ account: masterMinter, chain, transport: http(LOCAL_RPC) });
    const cfgHash = await masterWallet.writeContract({
      address: REAL_TUSD8,
      abi: fiatAbi,
      functionName: 'configureMinter',
      args: [payer.address, parseUnits('1000', 6)]
    });
    await publicClient.waitForTransactionReceipt({ hash: cfgHash });
    await rpcCall(LOCAL_RPC, 'anvil_stopImpersonatingAccount', [masterMinter]);

    const payerWallet = createWalletClient({ account: payer, chain, transport: http(LOCAL_RPC) });
    const mintHash = await payerWallet.writeContract({
      address: REAL_TUSD8,
      abi: fiatAbi,
      functionName: 'mint',
      args: [payer.address, parseUnits('100', 6)]
    });
    await publicClient.waitForTransactionReceipt({ hash: mintHash });

    const payerBal = await publicClient.readContract({
      address: REAL_TUSD8,
      abi: fiatAbi,
      functionName: 'balanceOf',
      args: [payer.address]
    });
    console.log(`Funded payer ${payer.address} with ${formatUnits(payerBal, 6)} real tUSD8 on fork.`);

    // Deploy AevumX402Gate bound to REAL tUSD8 on the Shanghai fork
    const gateArtifact = JSON.parse(
      readFileSync(join(ROOT, 'contracts', 'out', 'AevumX402Gate.sol', 'AevumX402Gate.json'), 'utf8')
    );
    const gateTx = await payerWallet.deployContract({
      abi: gateArtifact.abi,
      bytecode: gateArtifact.bytecode.object,
      args: [REAL_TUSD8]
    });
    const gateReceipt = await publicClient.waitForTransactionReceipt({ hash: gateTx });
    const gateAddress = gateReceipt.contractAddress;
    console.log(`Deployed AevumX402Gate on Shanghai fork at ${gateAddress} (status=${gateReceipt.status})`);

    serverProc = spawn(process.execPath, [join(ROOT, 'server', 'index.mjs')], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(API_PORT),
        AEVUM_CHAIN_ID: String(CHAIN_ID),
        AEVUM_RPC_URL: LOCAL_RPC,
        AEVUM_EXPLORER_URL: 'https://explorer-test.qday.info',
        TUSD8_ADDRESS: REAL_TUSD8,
        GATE_ADDRESS: gateAddress,
        MERCHANT_ADDRESS: merchant.address,
        X402_HMAC_SECRET: randomBytes(32).toString('hex'),
        CONSUMED_STORE_PATH: tempStorePath
      },
      stdio: 'ignore'
    });
    await waitForHttp(`${API_BASE_URL}/api/health`);

    await runNodeScript(join(ROOT, 'scripts', 'demo.mjs'), {
      AEVUM_CHAIN_ID: String(CHAIN_ID),
      AEVUM_RPC_URL: LOCAL_RPC,
      AEVUM_EXPLORER_URL: 'https://explorer-test.qday.info',
      TUSD8_ADDRESS: REAL_TUSD8,
      GATE_ADDRESS: gateAddress,
      MERCHANT_ADDRESS: merchant.address,
      PAYER_PRIVATE_KEY: payerKey,
      AGENT_PRIVATE_KEY: agentKey,
      API_BASE_URL,
      PROOF_OUT: 'artifacts/local-fork-dryrun.json'
    });

    const merchantBal = await publicClient.readContract({
      address: REAL_TUSD8,
      abi: fiatAbi,
      functionName: 'balanceOf',
      args: [merchant.address]
    });
    const gateBal = await publicClient.readContract({
      address: REAL_TUSD8,
      abi: fiatAbi,
      functionName: 'balanceOf',
      args: [gateAddress]
    });

    console.log(
      `\nLIVE FORK VERIFICATION PASSED: real tUSD8 EIP-3009 settlement transferred ${formatUnits(merchantBal, 6)} tUSD8 to merchant; gate retained ${formatUnits(gateBal, 6)} tUSD8.`
    );
  } finally {
    if (serverProc && !serverProc.killed) serverProc.kill('SIGTERM');
    anvil.kill('SIGTERM');
    try {
      rmSync(tempStorePath, { force: true });
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
