#!/usr/bin/env node
import 'dotenv/config';
import { createPublicClient, defineChain, encodeAbiParameters, http, keccak256, parseAbi, toHex } from 'viem';

const CHAIN_ID = 44005;
const RPC_URL = process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info';
const TUSD8_ADDRESS = process.env.TUSD8_ADDRESS || '0x456569838f1d43009A91ebA4263147Afd7233483';

const chain = defineChain({
  id: CHAIN_ID,
  name: 'QDay Aevum Testnet',
  nativeCurrency: { name: 'QDAY', symbol: 'QDAY', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } }
});

const client = createPublicClient({ chain, transport: http(RPC_URL) });

const ABI = parseAbi([
  'function name() external view returns (string)',
  'function version() external view returns (string)',
  'function decimals() external view returns (uint8)',
  'function DOMAIN_SEPARATOR() external view returns (bytes32)'
]);

async function main() {
  const liveChainId = await client.getChainId();
  if (liveChainId !== CHAIN_ID) {
    throw new Error(`RPC chainId mismatch: expected ${CHAIN_ID}, got ${liveChainId}`);
  }

  const [name, version, decimals, onChainDomain] = await Promise.all([
    client.readContract({ address: TUSD8_ADDRESS, abi: ABI, functionName: 'name' }),
    client.readContract({ address: TUSD8_ADDRESS, abi: ABI, functionName: 'version' }),
    client.readContract({ address: TUSD8_ADDRESS, abi: ABI, functionName: 'decimals' }),
    client.readContract({ address: TUSD8_ADDRESS, abi: ABI, functionName: 'DOMAIN_SEPARATOR' })
  ]);

  const eip712DomainTypehash = keccak256(
    toHex('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')
  );
  const expectedDomain = keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }],
      [eip712DomainTypehash, keccak256(toHex(name)), keccak256(toHex(version)), BigInt(CHAIN_ID), TUSD8_ADDRESS]
    )
  );

  if (name !== 'tUSD8' || version !== '2' || decimals !== 6) {
    throw new Error(`Unexpected token metadata: name=${name}, version=${version}, decimals=${decimals}`);
  }
  if (onChainDomain.toLowerCase() !== expectedDomain.toLowerCase()) {
    throw new Error(`DOMAIN_SEPARATOR mismatch: onChain=${onChainDomain} expected=${expectedDomain}`);
  }

  console.log(`live-readonly-check: OK (Chain ${liveChainId}, tUSD8=${TUSD8_ADDRESS}, name="${name}", version="${version}", decimals=${decimals}, DOMAIN_SEPARATOR verified)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
