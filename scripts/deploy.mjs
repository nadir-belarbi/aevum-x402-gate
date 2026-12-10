#!/usr/bin/env node
import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, defineChain, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

const CHAIN_ID = Number(process.env.AEVUM_CHAIN_ID || 44005);
const RPC_URL = process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info';
const EXPLORER_URL = (process.env.AEVUM_EXPLORER_URL || 'https://explorer-test.qday.info').replace(/\/$/, '');
const TUSD8_ADDRESS = process.env.TUSD8_ADDRESS || '0x456569838f1d43009A91ebA4263147Afd7233483';
const DEPLOYER_KEY = process.env.PAYER_PRIVATE_KEY || process.env.PRIVATE_KEY;

if (!DEPLOYER_KEY) {
  console.error('Missing PAYER_PRIVATE_KEY (or PRIVATE_KEY) in environment.');
  process.exit(1);
}

const artifactPath = join(ROOT, 'contracts', 'out', 'AevumX402Gate.sol', 'AevumX402Gate.json');
if (!existsSync(artifactPath)) {
  console.error(`Missing compiled Foundry artifact at ${artifactPath}. Run forge build first.`);
  process.exit(1);
}

const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
const bytecode = artifact.bytecode?.object;
if (!bytecode || !bytecode.startsWith('0x')) {
  console.error('Invalid bytecode in Foundry artifact.');
  process.exit(1);
}

const chain = defineChain({
  id: CHAIN_ID,
  name: 'QDay Aevum Testnet',
  nativeCurrency: { name: 'QDAY', symbol: 'QDAY', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: 'Aevum Explorer', url: EXPLORER_URL } }
});

const account = privateKeyToAccount(DEPLOYER_KEY.startsWith('0x') ? DEPLOYER_KEY : `0x${DEPLOYER_KEY}`);
const publicClient = createPublicClient({ chain, transport: http(RPC_URL) });
const walletClient = createWalletClient({ account, chain, transport: http(RPC_URL) });

async function main() {
  console.log(`Deploying AevumX402Gate to Chain ${CHAIN_ID} (${RPC_URL})...`);
  console.log(`Deployer: ${account.address}`);
  console.log(`Bound tUSD8: ${TUSD8_ADDRESS}`);

  const txHash = await walletClient.deployContract({
    abi: artifact.abi,
    bytecode,
    args: [TUSD8_ADDRESS]
  });

  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (!receipt.contractAddress || receipt.status !== 'success') {
    throw new Error(`Deployment failed for tx ${txHash}`);
  }

  const gateAddress = receipt.contractAddress;
  const deployment = {
    project: 'AevumX402 Gate',
    contractName: 'AevumX402Gate',
    chainId: CHAIN_ID,
    rpcUrl: RPC_URL,
    explorerUrl: EXPLORER_URL,
    tokenAddress: TUSD8_ADDRESS,
    gateAddress,
    deployer: account.address,
    merchantAddress: process.env.MERCHANT_ADDRESS || account.address,
    txHash,
    blockNumber: receipt.blockNumber.toString(),
    deployedAt: new Date().toISOString()
  };

  const outPath = process.env.DEPLOYMENT_OUT
    ? resolve(ROOT, process.env.DEPLOYMENT_OUT)
    : join(ROOT, 'deployments', `chain-${CHAIN_ID}.json`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(deployment, null, 2) + '\n', 'utf8');

  const webConfigPath = join(ROOT, 'web', 'src', 'deployment.json');
  writeFileSync(
    webConfigPath,
    JSON.stringify(
      {
        chainId: CHAIN_ID,
        rpcUrl: RPC_URL,
        explorerUrl: EXPLORER_URL,
        tokenAddress: TUSD8_ADDRESS,
        gateAddress,
        merchantAddress: deployment.merchantAddress,
        deployTxHash: txHash
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  console.log(`AevumX402Gate deployed at: ${gateAddress}`);
  console.log(`Tx: ${EXPLORER_URL}/tx/${txHash}`);
  console.log(`Saved metadata to: ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
