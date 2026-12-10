#!/usr/bin/env node
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

const CHAIN_ID = Number(process.env.AEVUM_CHAIN_ID || 44005);
const RPC_URL = process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info';
const EXPLORER_URL = (process.env.AEVUM_EXPLORER_URL || 'https://explorer-test.qday.info').replace(/\/$/, '');
const TUSD8_ADDRESS = process.env.TUSD8_ADDRESS || '0x456569838f1d43009A91ebA4263147Afd7233483';

function sha256Hex(str) {
  return createHash('sha256').update(str).digest('hex');
}

async function main() {
  const artifactPath = join(ROOT, 'contracts', 'out', 'AevumX402Gate.sol', 'AevumX402Gate.json');
  if (!existsSync(artifactPath)) {
    console.error('Missing compiled artifact. Run forge build in contracts/ first.');
    process.exit(1);
  }

  const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
  const deployPath = join(ROOT, 'deployments', `chain-${CHAIN_ID}.json`);
  const deployment = existsSync(deployPath) ? JSON.parse(readFileSync(deployPath, 'utf8')) : null;
  const gateAddress = process.env.GATE_ADDRESS || deployment?.gateAddress || 'PENDING_LIVE_DEPLOY';

  const creationBytecode = artifact.bytecode?.object || '';
  const deployedBytecode = artifact.deployedBytecode?.object || '';
  const creationSha256 = sha256Hex(creationBytecode);
  const deployedSha256 = sha256Hex(deployedBytecode);

  let explorerVerifyStatus = 'SKIPPED (live deployment address not set)';
  if (gateAddress.startsWith('0x') && gateAddress.length === 42) {
    try {
      const checkRes = await fetch(
        `${EXPLORER_URL}/api?module=contract&action=getabi&address=${gateAddress}`
      );
      const checkJson = await checkRes.json();
      if (checkJson?.status === '1') {
        explorerVerifyStatus = `VERIFIED ON QDAY BLOCKSCOUT EXPLORER (${EXPLORER_URL}/address/${gateAddress}#code)`;
      } else {
        explorerVerifyStatus = `Pending (${checkJson?.message || 'not verified yet'})`;
      }
    } catch (err) {
      explorerVerifyStatus = `Explorer API error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const abiFunctions = (artifact.abi || [])
    .filter((item) => item.type === 'function' || item.type === 'event' || item.type === 'error')
    .map((item) => `- \`${item.type}\` **${item.name}**(${(item.inputs || []).map((i) => `${i.type} ${i.name}`).join(', ')})`)
    .join('\n');

  const md = `# Contract Verification Report — AevumX402Gate

Generated: ${new Date().toISOString()}

## Deployment Target
- **Contract:** \`AevumX402Gate\` (\`contracts/src/AevumX402Gate.sol\`)
- **Network:** QDay Aevum Testnet (Chain ID \`${CHAIN_ID}\` / \`0xABE5\`)
- **RPC URL:** ${RPC_URL}
- **Block Explorer:** ${EXPLORER_URL}
- **Official \`tUSD8\` Token:** \`${TUSD8_ADDRESS}\`
- **Deployed Gate Address:** \`${gateAddress}\`
- **Explorer Source Verification Status:** ${explorerVerifyStatus}

## Exact Compiler Settings (\`contracts/foundry.toml\`)
- **Solidity Compiler:** \`0.8.24\`
- **EVM Version:** \`shanghai\`
- **Optimizer:** Enabled (\`runs = 200\`)
- **FFI:** \`false\`
- **Constructor Argument (ABI-encoded):** \`address tokenAddress = ${TUSD8_ADDRESS}\`

## Deterministic Bytecode Digests (SHA-256)
- **Creation Bytecode Length:** ${Math.max(0, (creationBytecode.length - 2) / 2)} bytes
- **Creation Bytecode SHA-256:** \`${creationSha256}\`
- **Runtime (Deployed) Bytecode Length:** ${Math.max(0, (deployedBytecode.length - 2) / 2)} bytes
- **Runtime (Deployed) Bytecode SHA-256:** \`${deployedSha256}\`

## Reproducible Verification Command
\`\`\`bash
cd contracts
forge verify-contract \\
  --chain-id ${CHAIN_ID} \\
  --compiler-version 0.8.24 \\
  --optimizer-runs 200 \\
  --evm-version shanghai \\
  --constructor-args $(cast abi-encode "constructor(address)" ${TUSD8_ADDRESS}) \\
  --verifier blockscout \\
  --verifier-url ${EXPLORER_URL}/api \\
  ${gateAddress} \\
  src/AevumX402Gate.sol:AevumX402Gate
\`\`\`

## ABI Surface Summary
${abiFunctions}
`;

  const outPath = join(ROOT, 'VERIFICATION.md');
  writeFileSync(outPath, md, 'utf8');
  console.log(`Generated ${outPath}`);
  console.log(`Creation SHA-256: ${creationSha256}`);
  console.log(`Runtime  SHA-256: ${deployedSha256}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
