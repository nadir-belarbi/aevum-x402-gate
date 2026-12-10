import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  http,
  parseAbi,
  type Address,
  type Hex
} from 'viem';

export const AEVUM_CHAIN_ID = 44005;
export const AEVUM_CHAIN_HEX = '0xabe5';
export const AEVUM_RPC_URL = 'https://rpc-test.qday.info';
export const AEVUM_EXPLORER_URL = 'https://explorer-test.qday.info';
export const OFFICIAL_TUSD8_ADDRESS: Address = '0x456569838f1d43009A91ebA4263147Afd7233483';

export const aevumTestnet = defineChain({
  id: AEVUM_CHAIN_ID,
  name: 'QDay Aevum Testnet',
  nativeCurrency: { name: 'QDay Testnet', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: { default: { http: [AEVUM_RPC_URL] } },
  blockExplorers: { default: { name: 'QDay Aevum Explorer', url: AEVUM_EXPLORER_URL } }
});

// Strictly HTTPS polling transport (QDay Aevum has no WebSocket RPC)
export const publicClient = createPublicClient({
  chain: aevumTestnet,
  transport: http(AEVUM_RPC_URL)
});

export const AEVUM_X402_GATE_ABI = parseAbi([
  'function token() external view returns (address)',
  'function createPolicy(address authorizedAgent, address allowedMerchant, uint128 maxPerCall, uint128 totalBudgetCap, uint64 expiresAt) external returns (bytes32)',
  'function updatePolicy(bytes32 policyId, uint128 newMaxPerCall, uint128 newTotalBudgetCap, uint64 newExpiresAt) external',
  'function revokePolicy(bytes32 policyId) external',
  'function computeAuthNonce(bytes32 policyId, bytes32 requestId, address merchant, uint128 amount, uint64 expiresAt) external view returns (bytes32)',
  'function settleX402WithAuthorization(bytes32 policyId, bytes32 requestId, address merchant, uint128 amount, uint256 validAfter, uint256 validBefore, bytes32 authNonce, uint8 v, bytes32 r, bytes32 s) external',
  'function settleX402WithAllowance(bytes32 policyId, bytes32 requestId, address merchant, uint128 amount) external',
  'function getPolicy(bytes32 policyId) external view returns ((address payer, address authorizedAgent, address allowedMerchant, uint128 maxPerCall, uint128 totalBudgetCap, uint128 spentAmount, uint64 expiresAt, bool revoked))',
  'function getRemainingBudget(bytes32 policyId) external view returns (uint128)',
  'function isRequestSettled(bytes32 policyId, bytes32 requestId) external view returns (bool)',
  'event PolicyCreated(bytes32 indexed policyId, address indexed payer, address indexed authorizedAgent, address allowedMerchant, uint128 maxPerCall, uint128 totalBudgetCap, uint64 expiresAt)',
  'event PolicyUpdated(bytes32 indexed policyId, address indexed payer, uint128 maxPerCall, uint128 totalBudgetCap, uint64 expiresAt)',
  'event PolicyRevoked(bytes32 indexed policyId, address indexed payer, uint128 spentAmount, uint256 revokedAt)',
  'event X402Settled(bytes32 indexed policyId, bytes32 indexed requestId, address indexed payer, address authorizedAgent, address merchant, uint128 amount, uint128 remainingBudget, bool gasless)'
]);

export const TUSD8_ABI = parseAbi([
  'function name() external view returns (string)',
  'function symbol() external view returns (string)',
  'function decimals() external view returns (uint8)',
  'function balanceOf(address owner) external view returns (uint256)',
  'function approve(address spender, uint256 amount) external returns (bool)'
]);

export interface EthereumProvider {
  isMetaMask?: boolean;
  isRabby?: boolean;
  providers?: EthereumProvider[];
  request: (args: { method: string; params?: unknown[] | Record<string, unknown> }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
}

export interface DiscoveredWallet {
  id: string;
  name: string;
  provider: EthereumProvider;
}

let activeProvider: EthereumProvider | null = null;
const discoveredMap = new Map<string, DiscoveredWallet>();

/**
 * Discovers EIP-6963 browser wallets (MetaMask, Rabby, Brave, Coinbase, etc.)
 * plus legacy window.ethereum / window.ethereum.providers fallbacks.
 */
export function discoverWallets(onUpdate: (wallets: DiscoveredWallet[]) => void): () => void {
  const emit = () => onUpdate(Array.from(discoveredMap.values()));

  const onAnnounce = (event: Event) => {
    const detail = (event as CustomEvent<{ info?: { uuid?: string; name?: string }; provider?: EthereumProvider }>)
      .detail;
    if (!detail?.provider) return;
    const id = detail.info?.uuid || detail.info?.name || `eip6963-${discoveredMap.size}`;
    const name = detail.info?.name || 'Injected Wallet';
    discoveredMap.set(id, { id, name, provider: detail.provider });
    if (!activeProvider) activeProvider = detail.provider;
    emit();
  };

  window.addEventListener('eip6963:announceProvider', onAnnounce);
  window.dispatchEvent(new Event('eip6963:requestProvider'));

  const win = window as unknown as { ethereum?: EthereumProvider };
  if (win.ethereum) {
    const list = Array.isArray(win.ethereum.providers) && win.ethereum.providers.length > 0
      ? win.ethereum.providers
      : [win.ethereum];
    list.forEach((p, idx) => {
      const name = p.isRabby ? 'Rabby Wallet' : p.isMetaMask ? 'MetaMask' : `Browser Wallet ${idx + 1}`;
      const id = `legacy-${name.toLowerCase().replace(/\s+/g, '-')}-${idx}`;
      if (!Array.from(discoveredMap.values()).some((w) => w.provider === p)) {
        discoveredMap.set(id, { id, name, provider: p });
      }
      if (!activeProvider) activeProvider = p;
    });
    emit();
  }

  return () => {
    window.removeEventListener('eip6963:announceProvider', onAnnounce);
  };
}

export function setActiveProvider(provider: EthereumProvider): void {
  activeProvider = provider;
}

export function getInjectedProvider(): EthereumProvider | null {
  if (activeProvider) return activeProvider;
  const win = window as unknown as { ethereum?: EthereumProvider };
  if (!win.ethereum) return null;
  if (Array.isArray(win.ethereum.providers) && win.ethereum.providers.length > 0) {
    const preferred =
      win.ethereum.providers.find((p) => p.isRabby || p.isMetaMask) ?? win.ethereum.providers[0];
    activeProvider = preferred;
    return preferred;
  }
  activeProvider = win.ethereum;
  return win.ethereum;
}

export async function getLiveWalletChainId(): Promise<number | null> {
  const provider = getInjectedProvider();
  if (!provider) return null;
  const chainHex = (await provider.request({ method: 'eth_chainId' })) as string;
  return Number.parseInt(chainHex, 16);
}

export async function hasContractCodeOnAevum(address: Address): Promise<boolean> {
  const code = await publicClient.getCode({ address });
  return Boolean(code && code !== '0x');
}

export async function connectInjectedWallet(
  preferred?: EthereumProvider
): Promise<{ address: Address; chainId: number }> {
  const provider = preferred ?? getInjectedProvider();
  if (!provider) {
    throw new Error(
      'No EIP-1193 / EIP-6963 browser wallet detected. Unlock MetaMask or Rabby and refresh the page.'
    );
  }
  activeProvider = provider;

  const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as string[];
  const chainHex = (await provider.request({ method: 'eth_chainId' })) as string;
  if (!accounts || !accounts[0]) {
    throw new Error('Wallet returned no accounts. Unlock your wallet and approve the connection prompt.');
  }
  return {
    address: accounts[0] as Address,
    chainId: Number.parseInt(chainHex, 16)
  };
}

export async function switchToAevumChain(preferred?: EthereumProvider): Promise<void> {
  const provider = preferred ?? getInjectedProvider();
  if (!provider) {
    throw new Error('No browser wallet detected. Install or unlock MetaMask / Rabby first.');
  }
  activeProvider = provider;

  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: AEVUM_CHAIN_HEX }]
    });
  } catch (err) {
    const e = err as {
      code?: number;
      message?: string;
      data?: { originalError?: { code?: number } };
      cause?: { code?: number };
    };
    const code = e?.code ?? e?.data?.originalError?.code ?? e?.cause?.code;
    const msg = String(e?.message || '');
    const isMissingChain =
      code === 4902 ||
      code === -32603 ||
      /unrecognized chain|unknown chain|not been added|try adding|4902/i.test(msg);

    if (isMissingChain) {
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: AEVUM_CHAIN_HEX,
            chainName: 'QDay Aevum Testnet',
            nativeCurrency: { name: 'QDay Testnet', symbol: 'tQDAY', decimals: 18 },
            rpcUrls: [AEVUM_RPC_URL],
            blockExplorerUrls: [AEVUM_EXPLORER_URL]
          }
        ]
      });
      return;
    }
    throw err;
  }
}

export function createInjectedWalletClient(account: Address) {
  const provider = getInjectedProvider();
  if (!provider) {
    throw new Error('No EIP-1193 wallet detected.');
  }
  return createWalletClient({
    account,
    chain: aevumTestnet,
    transport: custom(provider)
  });
}

export function shortHex(value: string, lead = 8, tail = 6): string {
  if (!value || value.length <= lead + tail + 3) return value;
  return `${value.slice(0, lead)}...${value.slice(-tail)}`;
}

export function isValidBytes32(value: string): value is Hex {
  return /^0x[a-fA-F0-9]{64}$/.test(value.trim());
}

export function isValidAddress(value: string): value is Address {
  return /^0x[a-fA-F0-9]{40}$/.test(value.trim());
}
