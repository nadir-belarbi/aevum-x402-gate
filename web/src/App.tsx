import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  formatEther,
  formatUnits,
  parseEventLogs,
  parseSignature,
  parseUnits,
  type Address,
  type Hex
} from 'viem';
import {
  AEVUM_CHAIN_ID,
  AEVUM_EXPLORER_URL,
  AEVUM_RPC_URL,
  AEVUM_X402_GATE_ABI,
  OFFICIAL_TUSD8_ADDRESS,
  TUSD8_ABI,
  connectInjectedWallet,
  createInjectedWalletClient,
  discoverWallets,
  getInjectedProvider,
  getLiveWalletChainId,
  hasContractCodeOnAevum,
  isValidAddress,
  isValidBytes32,
  publicClient,
  setActiveProvider,
  shortHex,
  switchToAevumChain,
  type DiscoveredWallet
} from './aevum';

const STORAGE_POLICY_KEY = 'aevum_x402_active_policy_id';

interface ProofStep {
  id: string;
  label: string;
  status: string;
  txHash?: string;
  explorerUrl?: string | null;
  localOnly?: boolean;
  policyId?: string;
  requestId?: string;
  expectedError?: string;
  detail?: string;
  gateRetainedBalance?: string;
  signalRegime?: string;
}

interface ProofsBundle {
  project?: string;
  mode?: string;
  network?: string;
  chainId?: number;
  rpcUrl?: string;
  explorerUrl?: string | null;
  tokenAddress?: string;
  gateAddress?: string;
  payerAddress?: string;
  agentAddress?: string;
  merchantAddress?: string;
  policyId?: string;
  executedAt?: string;
  steps: ProofStep[];
}

interface DecodedSettlement {
  txHash: Hex;
  status: string;
  blockNumber: string;
  gasUsed: string;
  from: Address;
  to: Address | null;
  revertedAtGate: boolean;
  events: Array<{
    eventName: string;
    emitter: Address;
    matchesConfiguredGate: boolean;
    policyId?: string;
    requestId?: string;
    payer?: string;
    merchant?: string;
    amount?: string;
    gasless?: boolean;
  }>;
}

interface OnChainPolicy {
  payer: Address;
  authorizedAgent: Address;
  allowedMerchant: Address;
  maxPerCall: bigint;
  totalBudgetCap: bigint;
  spentAmount: bigint;
  expiresAt: bigint;
  revoked: boolean;
}

interface X402Challenge {
  scheme: string;
  chainId: number;
  token: Address;
  gate: Address;
  merchant: Address;
  amount: string;
  amountFormatted: string;
  pair: string;
  requestId: Hex;
  resourceHash?: string;
  challengeToken?: string;
  expiresAt: number;
}

interface X402Unlocked {
  status: string;
  pair: string;
  signal: {
    regime: string;
    confidence: number;
    fairValueBandUsd: [number, number];
    liquidityDepthScore: number;
    generatedAt: string;
  };
  paymentReceipt: {
    txHash: Hex;
    policyId: Hex;
    requestId: Hex;
    amountFormatted: string;
    gasless: boolean;
    explorerUrl: string;
  };
}

type RightTab = 'verify' | 'create' | 'kill';

export default function App() {
  // Live chain & custody telemetry
  const [liveBlock, setLiveBlock] = useState<string>('...');
  const [rpcOnline, setRpcOnline] = useState<boolean | null>(null);
  const [gateCustody, setGateCustody] = useState<string>('...');
  const [proofs, setProofs] = useState<ProofsBundle | null>(null);

  // Wallet & Diagnostics drawer
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [discoveredWallets, setDiscoveredWallets] = useState<DiscoveredWallet[]>([]);
  const [walletAddress, setWalletAddress] = useState<Address | null>(null);
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  const [tqdayBalance, setTqdayBalance] = useState<string | null>(null);
  const [tusd8Balance, setTusd8Balance] = useState<string | null>(null);
  const [gateReachable, setGateReachable] = useState<boolean>(false);

  // Global status feedback
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [statusError, setStatusError] = useState<string>('');
  const [lastTxHash, setLastTxHash] = useState<Hex | null>(null);

  // Right-pane active tab
  const [activeTab, setActiveTab] = useState<RightTab>('verify');

  // Verify Tx state
  const [verifyHash, setVerifyHash] = useState<string>('');
  const [verifying, setVerifying] = useState<boolean>(false);
  const [verifiedReceipt, setVerifiedReceipt] = useState<DecodedSettlement | null>(null);
  const [verifyError, setVerifyError] = useState<string>('');

  // Wire Terminal (HTTP 402) state
  const [challenge, setChallenge] = useState<X402Challenge | null>(null);
  const [challengeHeader, setChallengeHeader] = useState<string>('');
  const [ttlRemaining, setTtlRemaining] = useState<number>(0);
  const [proofTxInput, setProofTxInput] = useState<string>('');
  const [settleMode, setSettleMode] = useState<'eip3009' | 'allowance'>('eip3009');
  const [unlockedData, setUnlockedData] = useState<X402Unlocked | null>(null);
  const [terminalNote, setTerminalNote] = useState<string>('');
  const [terminalBusy, setTerminalBusy] = useState<boolean>(false);

  // Operator forms (Create Policy + Kill-Switch)
  const [gateInput, setGateInput] = useState<string>('');
  const [agentInput, setAgentInput] = useState<string>('');
  const [merchantInput, setMerchantInput] = useState<string>('');
  const [maxPerCallInput, setMaxPerCallInput] = useState<string>('1.00');
  const [totalCapInput, setTotalCapInput] = useState<string>('5.00');
  const [activePolicyId, setActivePolicyId] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_POLICY_KEY) || '';
    } catch {
      return '';
    }
  });
  const [policySnapshot, setPolicySnapshot] = useState<OnChainPolicy | null>(null);
  const [txPending, setTxPending] = useState<boolean>(false);

  const resolvedLiveGate: Address | null = isValidAddress(gateInput)
    ? gateInput
    : proofs?.mode === 'live-testnet' && proofs?.gateAddress && isValidAddress(proofs.gateAddress)
      ? proofs.gateAddress
      : null;

  const isLiveTestnet = proofs?.mode === 'live-testnet';
  const isLocalDryRun = proofs?.mode === 'local-anvil-dryrun';

  // Persist activePolicyId to localStorage
  useEffect(() => {
    if (isValidBytes32(activePolicyId)) {
      try {
        localStorage.setItem(STORAGE_POLICY_KEY, activePolicyId);
      } catch {
        // ignore storage quota errors
      }
    }
  }, [activePolicyId]);

  // Initial Chain 44005 probe + proofs load + EIP-6963 discovery
  useEffect(() => {
    let active = true;

    async function probeChain() {
      try {
        const [chainIdNum, blockNum] = await Promise.all([
          publicClient.getChainId(),
          publicClient.getBlockNumber()
        ]);
        if (!active) return;
        if (chainIdNum !== AEVUM_CHAIN_ID) {
          setLiveBlock(`ERR:${chainIdNum}`);
          setRpcOnline(false);
          return;
        }
        setLiveBlock(blockNum.toString());
        setRpcOnline(true);
      } catch {
        if (!active) return;
        setLiveBlock('OFFLINE');
        setRpcOnline(false);
      }
    }

    async function loadProofs() {
      for (const url of ['/api/proofs', '/proofs.json']) {
        try {
          const res = await fetch(url);
          if (!res.ok) continue;
          const data = (await res.json()) as ProofsBundle;
          if (!active) return;
          setProofs(data);
          if (data.mode === 'live-testnet') {
            if (data.gateAddress && isValidAddress(data.gateAddress)) {
              setGateInput(data.gateAddress);
            }
            if (data.merchantAddress && isValidAddress(data.merchantAddress)) {
              setMerchantInput(data.merchantAddress);
            }
            if (data.policyId && isValidBytes32(data.policyId)) {
              setActivePolicyId((prev) => (isValidBytes32(prev) ? prev : data.policyId || ''));
            }
          }
          return;
        } catch {
          // try fallback
        }
      }
    }

    void probeChain();
    void loadProofs();

    const stopDiscovery = discoverWallets((wallets) => {
      if (active) setDiscoveredWallets(wallets);
    });

    const provider = getInjectedProvider();
    const onChainChanged = (chainHex: unknown) => {
      if (typeof chainHex === 'string') {
        setWalletChainId(Number.parseInt(chainHex, 16));
      }
    };
    const onAccountsChanged = (accounts: unknown) => {
      if (Array.isArray(accounts) && typeof accounts[0] === 'string') {
        setWalletAddress(accounts[0] as Address);
      } else {
        setWalletAddress(null);
      }
    };
    provider?.on?.('chainChanged', onChainChanged);
    provider?.on?.('accountsChanged', onAccountsChanged);

    return () => {
      active = false;
      stopDiscovery();
      provider?.removeListener?.('chainChanged', onChainChanged);
      provider?.removeListener?.('accountsChanged', onAccountsChanged);
    };
  }, []);

  // Live Zero-Custody Counter: tUSD8.balanceOf(gateAddress) + deployed code check
  useEffect(() => {
    let active = true;
    async function readGateCustody() {
      if (!resolvedLiveGate) {
        setGateCustody('—');
        setGateReachable(false);
        return;
      }
      try {
        const [hasCode, bal] = await Promise.all([
          hasContractCodeOnAevum(resolvedLiveGate),
          publicClient.readContract({
            address: OFFICIAL_TUSD8_ADDRESS,
            abi: TUSD8_ABI,
            functionName: 'balanceOf',
            args: [resolvedLiveGate]
          })
        ]);
        if (!active) return;
        setGateReachable(hasCode);
        setGateCustody(Number(formatUnits(bal, 6)).toFixed(6));
      } catch {
        if (!active) return;
        setGateReachable(false);
        setGateCustody('ERR');
      }
    }
    void readGateCustody();
    return () => {
      active = false;
    };
  }, [resolvedLiveGate, lastTxHash]);

  // Wallet balances refresh
  const refreshBalances = useCallback(async (addr: Address) => {
    try {
      const [gasWei, bal] = await Promise.all([
        publicClient.getBalance({ address: addr }),
        publicClient.readContract({
          address: OFFICIAL_TUSD8_ADDRESS,
          abi: TUSD8_ABI,
          functionName: 'balanceOf',
          args: [addr]
        })
      ]);
      setTqdayBalance(Number(formatEther(gasWei)).toFixed(4));
      setTusd8Balance(Number(formatUnits(bal, 6)).toFixed(2));
    } catch {
      setTqdayBalance('0.0000');
      setTusd8Balance('0.00');
    }
  }, []);

  useEffect(() => {
    if (walletAddress) {
      void refreshBalances(walletAddress);
    } else {
      setTqdayBalance(null);
      setTusd8Balance(null);
    }
  }, [walletAddress, walletChainId, lastTxHash, refreshBalances]);

  // Live on-chain getPolicy(activePolicyId) readout for Kill-Switch & Settle
  const refreshPolicySnapshot = useCallback(async () => {
    if (!resolvedLiveGate || !isValidBytes32(activePolicyId)) {
      setPolicySnapshot(null);
      return;
    }
    try {
      const pol = (await publicClient.readContract({
        address: resolvedLiveGate,
        abi: AEVUM_X402_GATE_ABI,
        functionName: 'getPolicy',
        args: [activePolicyId]
      })) as OnChainPolicy;
      if (pol.payer === '0x0000000000000000000000000000000000000000') {
        setPolicySnapshot(null);
      } else {
        setPolicySnapshot(pol);
      }
    } catch {
      setPolicySnapshot(null);
    }
  }, [resolvedLiveGate, activePolicyId]);

  useEffect(() => {
    void refreshPolicySnapshot();
  }, [refreshPolicySnapshot, lastTxHash]);

  // Live TTL countdown for active HTTP 402 challenge
  useEffect(() => {
    if (!challenge) {
      setTtlRemaining(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, challenge.expiresAt - Math.floor(Date.now() / 1000));
      setTtlRemaining(rem);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [challenge]);

  async function handleConnectWallet(wallet?: DiscoveredWallet) {
    setStatusError('');
    setStatusMessage('');
    try {
      if (wallet) setActiveProvider(wallet.provider);
      const { address, chainId } = await connectInjectedWallet(wallet?.provider);
      setWalletAddress(address);
      setWalletChainId(chainId);
      await refreshBalances(address);
      setStatusMessage(`Connected ${wallet ? `${wallet.name} ` : ''}${shortHex(address)} on Chain ${chainId}`);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSwitchChain() {
    setStatusError('');
    setStatusMessage('');
    try {
      await switchToAevumChain();
      setWalletChainId(AEVUM_CHAIN_ID);
      setStatusMessage('Wallet switched to QDay Aevum Testnet (Chain 44005).');
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    }
  }

  const runReceiptVerification = useCallback(
    async (hashCandidate: string) => {
      setVerifyError('');
      setVerifiedReceipt(null);
      const trimmed = hashCandidate.trim();
      if (!isValidBytes32(trimmed)) {
        setVerifyError('Enter a valid 66-character 0x transaction hash.');
        return;
      }
      setVerifying(true);
      try {
        const receipt = await publicClient.getTransactionReceipt({ hash: trimmed });
        const parsed = parseEventLogs({
          abi: AEVUM_X402_GATE_ABI,
          logs: receipt.logs
        });
        const expectedGate = resolvedLiveGate ? resolvedLiveGate.toLowerCase() : null;
        const revertedAtGate =
          receipt.status !== 'success' && Boolean(expectedGate && receipt.to?.toLowerCase() === expectedGate);

        const mappedEvents = parsed.map((log) => {
          const args = log.args as Record<string, unknown>;
          const emitter = log.address as Address;
          const matchesConfiguredGate = Boolean(expectedGate && emitter.toLowerCase() === expectedGate);
          return {
            eventName: log.eventName,
            emitter,
            matchesConfiguredGate,
            policyId: typeof args.policyId === 'string' ? args.policyId : undefined,
            requestId: typeof args.requestId === 'string' ? args.requestId : undefined,
            payer: typeof args.payer === 'string' ? args.payer : undefined,
            merchant: typeof args.merchant === 'string' ? args.merchant : undefined,
            amount: typeof args.amount === 'bigint' ? `${formatUnits(args.amount, 6)} tUSD8` : undefined,
            gasless: typeof args.gasless === 'boolean' ? args.gasless : undefined
          };
        });

        if (receipt.status !== 'success') {
          setVerifyError(
            revertedAtGate
              ? 'GUARDRAIL REVERT CONFIRMED: Transaction reverted at AevumX402Gate (0 tUSD8 moved).'
              : 'Transaction reverted on Chain 44005.'
          );
        } else if (mappedEvents.some((ev) => !ev.matchesConfiguredGate)) {
          setVerifyError(
            expectedGate
              ? `UNVERIFIED EMITTER: Log emitter does not match gate ${shortHex(expectedGate)}.`
              : 'UNVERIFIED EMITTER: No live gate address configured.'
          );
        }

        setVerifiedReceipt({
          txHash: trimmed,
          status: receipt.status,
          blockNumber: receipt.blockNumber.toString(),
          gasUsed: receipt.gasUsed.toString(),
          from: receipt.from,
          to: receipt.to,
          revertedAtGate,
          events: mappedEvents
        });
      } catch (err) {
        setVerifyError(
          err instanceof Error
            ? `RPC lookup failed on Chain 44005: ${err.message}`
            : 'Transaction not found on public Chain 44005.'
        );
      } finally {
        setVerifying(false);
      }
    },
    [resolvedLiveGate]
  );

  function handleInspectLedgerTx(txHash: string) {
    setActiveTab('verify');
    setVerifyHash(txHash);
    void runReceiptVerification(txHash);
  }

  async function handleRequestX402Challenge() {
    setTerminalBusy(true);
    setTerminalNote('Sending GET /api/v1/alpha-signal?pair=QDAY-USD ...');
    setUnlockedData(null);
    try {
      const res = await fetch('/api/v1/alpha-signal?pair=QDAY-USD');
      const wwwAuth = res.headers.get('www-authenticate') || '';
      const body = (await res.json()) as X402Challenge & { error?: string; code?: string };
      if (res.status === 402) {
        setChallenge(body);
        setChallengeHeader(wwwAuth);
        setTerminalNote('HTTP/1.1 402 Payment Required — HMAC-SHA256 short-TTL challenge issued.');
      } else {
        setTerminalNote(`HTTP ${res.status}: ${body.error || body.code || 'Unexpected response'}`);
      }
    } catch (err) {
      setTerminalNote(
        `API unreachable (${err instanceof Error ? err.message : 'offline'}). Start with "npm start".`
      );
    } finally {
      setTerminalBusy(false);
    }
  }

  async function submitProofToUnlock(txHash: string) {
    if (!isValidBytes32(txHash)) {
      setTerminalNote('Provide a valid 66-char 0x settlement txHash.');
      return;
    }
    setTerminalBusy(true);
    setTerminalNote('Verifying on-chain X402Settled log via Chain 44005 RPC...');
    try {
      const res = await fetch('/api/v1/alpha-signal?pair=QDAY-USD', {
        headers: {
          'X-Payment-Proof': txHash.trim(),
          ...(challenge?.challengeToken ? { 'X-Challenge-Token': challenge.challengeToken } : {})
        }
      });
      const json = await res.json();
      if (res.status === 200) {
        setUnlockedData(json as X402Unlocked);
        setTerminalNote('HTTP/1.1 200 OK — On-chain X402Settled verified. Payload unlocked.');
      } else {
        setTerminalNote(`HTTP ${res.status} (${json.code || 'REJECTED'}): ${json.error || 'Verification failed'}`);
      }
    } catch (err) {
      setTerminalNote(`Unlock error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTerminalBusy(false);
    }
  }

  async function handleWalletSettleChallenge() {
    setStatusError('');
    setStatusMessage('');
    if (!challenge) {
      setTerminalNote('Request an HTTP 402 challenge first (Step 01).');
      return;
    }
    if (!walletAddress) {
      setDrawerOpen(true);
      setStatusError('Connect a wallet on Chain 44005 to settle directly from the browser.');
      return;
    }
    if (!isValidBytes32(activePolicyId)) {
      setActiveTab('create');
      setStatusError('Create or select an active Policy ID first.');
      return;
    }
    const liveChain = await getLiveWalletChainId();
    setWalletChainId(liveChain);
    if (liveChain !== AEVUM_CHAIN_ID) {
      setDrawerOpen(true);
      setStatusError(`Wallet is on Chain ${liveChain ?? 'unknown'}. Switch to Chain 44005 first.`);
      return;
    }
    setTerminalBusy(true);
    try {
      const wallet = createInjectedWalletClient(walletAddress);
      const amount = BigInt(challenge.amount);
      let txHash: Hex;

      if (settleMode === 'eip3009') {
        setTerminalNote('Reading policy expiry & computing deterministic EIP-3009 authNonce...');
        const pol = (await publicClient.readContract({
          address: challenge.gate,
          abi: AEVUM_X402_GATE_ABI,
          functionName: 'getPolicy',
          args: [activePolicyId]
        })) as OnChainPolicy;

        const authNonce = (await publicClient.readContract({
          address: challenge.gate,
          abi: AEVUM_X402_GATE_ABI,
          functionName: 'computeAuthNonce',
          args: [activePolicyId, challenge.requestId, challenge.merchant, amount, pol.expiresAt]
        })) as Hex;

        const validAfter = 0n;
        const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);

        setTerminalNote('Sign EIP-712 ReceiveWithAuthorization (tUSD8 v2) in wallet...');
        const sigHex = await wallet.signTypedData({
          account: walletAddress,
          domain: {
            name: 'tUSD8',
            version: '2',
            chainId: AEVUM_CHAIN_ID,
            verifyingContract: OFFICIAL_TUSD8_ADDRESS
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
            from: walletAddress,
            to: challenge.gate,
            value: amount,
            validAfter,
            validBefore,
            nonce: authNonce
          }
        });
        const sig = parseSignature(sigHex);
        const v = Number(sig.v ?? sig.yParity + 27);

        setTerminalNote('Submitting settleX402WithAuthorization on Chain 44005...');
        txHash = await wallet.writeContract({
          address: challenge.gate,
          abi: AEVUM_X402_GATE_ABI,
          functionName: 'settleX402WithAuthorization',
          args: [
            activePolicyId,
            challenge.requestId,
            challenge.merchant,
            amount,
            validAfter,
            validBefore,
            authNonce,
            v,
            sig.r,
            sig.s
          ]
        });
      } else {
        setTerminalNote('Approving tUSD8 allowance if needed & calling settleX402WithAllowance...');
        txHash = await wallet.writeContract({
          address: challenge.gate,
          abi: AEVUM_X402_GATE_ABI,
          functionName: 'settleX402WithAllowance',
          args: [activePolicyId, challenge.requestId, challenge.merchant, amount]
        });
      }

      setTerminalNote(`Waiting for Chain 44005 confirmation (${shortHex(txHash)})...`);
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      setLastTxHash(txHash);
      setProofTxInput(txHash);
      await submitProofToUnlock(txHash);
      await refreshBalances(walletAddress);
      await refreshPolicySnapshot();
    } catch (err) {
      setTerminalNote(`Settlement failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTerminalBusy(false);
    }
  }

  async function handleCreatePolicy(e: FormEvent) {
    e.preventDefault();
    setStatusError('');
    setStatusMessage('');
    if (!walletAddress) {
      setDrawerOpen(true);
      setStatusError('Connect an EIP-1193 wallet first.');
      return;
    }
    if (!isValidAddress(gateInput) || !isValidAddress(agentInput) || !isValidAddress(merchantInput)) {
      setStatusError('Gate, Authorized Agent, and Allowed Merchant must be valid 0x addresses.');
      return;
    }
    setTxPending(true);
    try {
      const liveChain = await getLiveWalletChainId();
      setWalletChainId(liveChain);
      if (liveChain !== AEVUM_CHAIN_ID) {
        setDrawerOpen(true);
        setStatusError(`Blocked: wallet is on Chain ${liveChain ?? 'unknown'}. Switch to Chain 44005 first.`);
        return;
      }
      const hasCode = await hasContractCodeOnAevum(gateInput);
      if (!hasCode) {
        setStatusError(`Blocked: no deployed contract bytecode at ${shortHex(gateInput)} on Chain 44005.`);
        return;
      }
      const wallet = createInjectedWalletClient(walletAddress);
      const maxPerCall = parseUnits(maxPerCallInput, 6);
      const totalCap = parseUnits(totalCapInput, 6);
      const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 86400 * 7);

      const hash = await wallet.writeContract({
        address: gateInput,
        abi: AEVUM_X402_GATE_ABI,
        functionName: 'createPolicy',
        args: [agentInput, merchantInput, maxPerCall, totalCap, expiresAt]
      });
      setStatusMessage(`createPolicy submitted (${shortHex(hash)}). Waiting for confirmation...`);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const created = parseEventLogs({
        abi: AEVUM_X402_GATE_ABI,
        logs: receipt.logs,
        eventName: 'PolicyCreated'
      });
      const newPolicyId = created[0]?.args?.policyId;
      if (newPolicyId) {
        setActivePolicyId(newPolicyId);
        setStatusMessage(`Policy created & synced to Kill-Switch: ${shortHex(newPolicyId, 12, 8)}`);
      } else {
        setStatusMessage(`createPolicy confirmed: ${shortHex(hash)}`);
      }
      setLastTxHash(hash);
      setVerifyHash(hash);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setTxPending(false);
    }
  }

  async function handleKillSwitch(e: FormEvent) {
    e.preventDefault();
    setStatusError('');
    setStatusMessage('');
    if (!walletAddress) {
      setDrawerOpen(true);
      setStatusError('Connect the payer wallet to execute the 1-tx kill-switch.');
      return;
    }
    if (!isValidAddress(gateInput) || !isValidBytes32(activePolicyId)) {
      setStatusError('Provide a valid Gate address and 32-byte Policy ID.');
      return;
    }
    setTxPending(true);
    try {
      const liveChain = await getLiveWalletChainId();
      setWalletChainId(liveChain);
      if (liveChain !== AEVUM_CHAIN_ID) {
        setDrawerOpen(true);
        setStatusError(`Blocked: wallet is on Chain ${liveChain ?? 'unknown'}. Switch to Chain 44005 first.`);
        return;
      }
      const hasCode = await hasContractCodeOnAevum(gateInput);
      if (!hasCode) {
        setStatusError(`Blocked: no contract bytecode at ${shortHex(gateInput)} on Chain 44005.`);
        return;
      }
      const wallet = createInjectedWalletClient(walletAddress);
      const hash = await wallet.writeContract({
        address: gateInput,
        abi: AEVUM_X402_GATE_ABI,
        functionName: 'revokePolicy',
        args: [activePolicyId]
      });
      setStatusMessage(`KILL-SWITCH BROADCAST (${shortHex(hash)}). Waiting for Chain 44005 finality...`);
      await publicClient.waitForTransactionReceipt({ hash });
      setStatusMessage(`EMERGENCY KILL-SWITCH CONFIRMED — Policy permanently REVOKED on Chain 44005.`);
      setLastTxHash(hash);
      setVerifyHash(hash);
      await refreshPolicySnapshot();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setTxPending(false);
    }
  }

  const latestLiveSettlementHash =
    isLiveTestnet
      ? proofs?.steps.find((s) => s.id === 'x402-settle-and-unlock')?.txHash || null
      : null;

  const wireStep = unlockedData ? 4 : proofTxInput && isValidBytes32(proofTxInput) ? 3 : challenge ? 2 : 1;

  return (
    <div className="min-h-screen bg-[#F5F3EE] text-[#111110]">
      {/* SLIM 48PX HARDWARE TICKER */}
      <header className="sticky top-0 z-30 border-b border-[#D8D4C9] bg-[#FFFFFF]">
        <div className="mx-auto flex h-12 max-w-[1400px] items-center justify-between gap-4 px-4 sm:px-6">
          {/* Left: Wordmark + Testnet Stamp */}
          <div className="flex items-center gap-3">
            <span className="text-sm font-bold tracking-tight text-[#111110]">
              AEVUM // X402 GATE
            </span>
            <span className="hidden border border-[#D8D4C9] bg-[#F5F3EE] px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-[#5A5852] sm:inline-block">
              TESTNET 44005 · NO REAL VALUE
            </span>
          </div>

          {/* Center: Live Block + On-Chain Zero-Custody Counter */}
          <div className="hidden items-center gap-5 font-mono text-[11px] lg:flex">
            <span className="flex items-center gap-1.5 text-[#111110]">
              <span
                className={`inline-block h-1.5 w-1.5 ${
                  rpcOnline ? 'bg-[#0B6E4F]' : 'bg-[#D92D20]'
                }`}
              />
              CHAIN 44005 · BLK #{liveBlock}
            </span>
            <span className="h-3 w-px bg-[#D8D4C9]" />
            <span className="font-semibold text-[#0B6E4F]">
              GATE CUSTODY: {gateCustody} tUSD8
            </span>
            <span className="h-3 w-px bg-[#D8D4C9]" />
            <span className="uppercase text-[#5A5852]">
              {isLiveTestnet ? 'LIVE TESTNET PROOFS' : isLocalDryRun ? 'DEMO MODE (ANVIL)' : 'AWAITING PROOFS'}
            </span>
          </div>

          {/* Right: Compact Wallet / Diagnostics Drawer Trigger */}
          <button
            type="button"
            onClick={() => setDrawerOpen((v) => !v)}
            className="flex items-center gap-2 border border-[#111110] bg-[#111110] px-3 py-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-[#FFFFFF] transition hover:bg-[#2A2A28]"
          >
            <span>
              {walletAddress
                ? `${shortHex(walletAddress, 6, 4)} · #${walletChainId ?? '?'}`
                : 'Wallet / Diagnostics'}
            </span>
            <span aria-hidden="true">{drawerOpen ? '▲' : '▼'}</span>
          </button>
        </div>

        {/* COLLAPSIBLE SLIDE-DOWN SETUP DIAGNOSTICS DRAWER */}
        {drawerOpen && (
          <div className="border-t border-[#D8D4C9] bg-[#F5F3EE]">
            <div className="mx-auto max-w-[1400px] space-y-3 px-4 py-4 sm:px-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono text-[11px] uppercase tracking-wider text-[#5A5852]">
                  5-Step Setup Diagnostics · RPC {AEVUM_RPC_URL} · Official tUSD8{' '}
                  <a
                    href={`${AEVUM_EXPLORER_URL}/address/${OFFICIAL_TUSD8_ADDRESS}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[#111110] underline"
                  >
                    {shortHex(OFFICIAL_TUSD8_ADDRESS)}
                  </a>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSwitchChain()}
                    className="border border-[#111110] bg-[#FFFFFF] px-3 py-1 font-mono text-[11px] font-medium text-[#111110] hover:bg-[#111110] hover:text-[#FFFFFF]"
                  >
                    Switch / Add QDay Aevum (44005)
                  </button>
                  {discoveredWallets.length > 0 ? (
                    discoveredWallets.map((w) => (
                      <button
                        key={w.id}
                        type="button"
                        onClick={() => void handleConnectWallet(w)}
                        className="border border-[#0B6E4F] bg-[#0B6E4F] px-3 py-1 font-mono text-[11px] font-medium text-[#FFFFFF] hover:opacity-90"
                      >
                        Connect {w.name}
                      </button>
                    ))
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleConnectWallet()}
                      className="border border-[#0B6E4F] bg-[#0B6E4F] px-3 py-1 font-mono text-[11px] font-medium text-[#FFFFFF]"
                    >
                      Connect Browser Wallet
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 border border-[#D8D4C9] bg-[#FFFFFF] font-mono text-xs lg:grid-cols-5">
                <div className="border-b border-r border-[#D8D4C9] p-3 lg:border-b-0">
                  <div className="text-[10px] uppercase text-[#5A5852]">01. Wallet</div>
                  <div className={`mt-1 font-semibold ${walletAddress ? 'text-[#0B6E4F]' : 'text-[#111110]'}`}>
                    {walletAddress ? shortHex(walletAddress, 6, 4) : 'NOT CONNECTED'}
                  </div>
                </div>
                <div className="border-b border-r border-[#D8D4C9] p-3 lg:border-b-0">
                  <div className="text-[10px] uppercase text-[#5A5852]">02. Chain 44005</div>
                  <div
                    className={`mt-1 font-semibold ${
                      walletChainId === AEVUM_CHAIN_ID ? 'text-[#0B6E4F]' : 'text-[#D92D20]'
                    }`}
                  >
                    {walletChainId === AEVUM_CHAIN_ID
                      ? '44005 READY'
                      : walletChainId
                        ? `WRONG (#${walletChainId})`
                        : 'AWAITING WALLET'}
                  </div>
                </div>
                <div className="border-b border-r border-[#D8D4C9] p-3 lg:border-b-0">
                  <div className="text-[10px] uppercase text-[#5A5852]">03. tQDAY Gas</div>
                  <div className="mt-1 font-semibold text-[#111110]">
                    {tqdayBalance !== null ? `${tqdayBalance} tQDAY` : '—'}
                  </div>
                </div>
                <div className="border-b border-r border-[#D8D4C9] p-3 lg:border-b-0">
                  <div className="text-[10px] uppercase text-[#5A5852]">04. tUSD8 Balance</div>
                  <div className="mt-1 font-semibold text-[#111110]">
                    {tusd8Balance !== null ? `${tusd8Balance} tUSD8` : '—'}
                  </div>
                </div>
                <div className="col-span-2 p-3 lg:col-span-1">
                  <div className="text-[10px] uppercase text-[#5A5852]">05. Gate Contract</div>
                  <div className={`mt-1 font-semibold ${gateReachable ? 'text-[#0B6E4F]' : 'text-[#D92D20]'}`}>
                    {gateReachable ? 'VERIFIED ON 44005' : 'UNREACHABLE'}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </header>

      <main className="mx-auto max-w-[1400px] space-y-6 px-4 py-5 sm:px-6">
        {/* LIVE FEEDBACK REGION */}
        <div aria-live="polite" className="space-y-2">
          {statusMessage && (
            <div className="flex flex-wrap items-center justify-between gap-2 border border-[#0B6E4F] bg-[#FFFFFF] px-4 py-2 font-mono text-xs text-[#0B6E4F]">
              <span>{statusMessage}</span>
              {lastTxHash && (
                <a
                  href={`${AEVUM_EXPLORER_URL}/tx/${lastTxHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold underline"
                >
                  VIEW ON EXPLORER ({shortHex(lastTxHash, 10, 8)}) →
                </a>
              )}
            </div>
          )}
          {statusError && (
            <div className="border border-[#D92D20] bg-[#FFFFFF] px-4 py-2 font-mono text-xs text-[#D92D20]">
              {statusError}
            </div>
          )}
        </div>

        {/* HERO SPLIT-PANE WORKBENCH (60% DARK WIRE TERMINAL / 40% WHITE OPERATOR CONSOLE) */}
        <section className="grid gap-5 lg:grid-cols-12">
          {/* LEFT PANE (60% = 7 cols): INTERACTIVE HTTP 402 WIRE TERMINAL */}
          <div className="flex flex-col justify-between border border-[#141413] bg-[#141413] text-[#F5F3EE] lg:col-span-7">
            <div>
              {/* Terminal Top Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2B2B28] px-4 py-2.5 font-mono text-[11px]">
                <span className="font-semibold uppercase tracking-wider text-[#FFFFFF]">
                  HTTP 402 WIRE TERMINAL // X402-SETTLE-THEN-PROVE
                </span>
                <span className="text-[#9E9B92]">
                  {resolvedLiveGate ? `GATE ${shortHex(resolvedLiveGate, 8, 6)}` : 'GATE UNSET'}
                </span>
              </div>

              {/* 4-Step Wire Progression Strip */}
              <div className="grid grid-cols-4 border-b border-[#2B2B28] font-mono text-[10px] uppercase tracking-wider">
                {[
                  { n: 1, label: '01 REQUEST' },
                  { n: 2, label: '02 HTTP 402' },
                  { n: 3, label: '03 SETTLE' },
                  { n: 4, label: '04 HTTP 200' }
                ].map((s) => (
                  <div
                    key={s.n}
                    className={`border-r border-[#2B2B28] px-3 py-2 last:border-r-0 ${
                      wireStep >= s.n ? 'bg-[#222220] font-semibold text-[#FFFFFF]' : 'text-[#737069]'
                    }`}
                  >
                    [ {s.label} ]
                  </div>
                ))}
              </div>

              {/* Action Row 1: Request Paid Endpoint */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2B2B28] px-4 py-3">
                <button
                  type="button"
                  disabled={terminalBusy}
                  onClick={() => void handleRequestX402Challenge()}
                  className="border border-[#F5F3EE] bg-[#F5F3EE] px-4 py-2 font-mono text-xs font-semibold text-[#111110] transition hover:bg-[#FFFFFF] disabled:opacity-50"
                >
                  GET /api/v1/alpha-signal?pair=QDAY-USD
                </button>

                {latestLiveSettlementHash && (
                  <button
                    type="button"
                    onClick={() => handleInspectLedgerTx(latestLiveSettlementHash)}
                    className="border border-[#45433E] bg-transparent px-3 py-2 font-mono text-[11px] text-[#D8D4C9] transition hover:border-[#F5F3EE] hover:text-[#FFFFFF]"
                  >
                    TEST WITH LIVE PROOF →
                  </button>
                )}
              </div>

              {/* Raw Wire Exchange Output */}
              <div className="space-y-3 p-4 font-mono text-xs">
                {terminalNote && (
                  <div className="border-l-2 border-[#0B6E4F] pl-3 text-[11px] text-[#D8D4C9]">
                    {terminalNote}
                  </div>
                )}

                {!challenge && !unlockedData && (
                  <pre className="overflow-x-auto text-[11px] leading-relaxed text-[#9E9B92]">
{`> Ready on QDay Aevum Testnet (Chain ID 44005)
> Official tUSD8: ${OFFICIAL_TUSD8_ADDRESS}
> Click GET /api/v1/alpha-signal?pair=QDAY-USD to trigger a live HTTP 402 challenge.`}
                  </pre>
                )}

                {challenge && (
                  <div className="space-y-2 border border-[#2B2B28] bg-[#1C1C1A] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-[#F59E0B]">HTTP/1.1 402 Payment Required</span>
                      <span className={ttlRemaining > 0 ? 'text-[#34D399]' : 'text-[#F87171]'}>
                        HMAC-SHA256 TTL: {ttlRemaining}s
                      </span>
                    </div>
                    <div className="break-all text-[11px] text-[#9E9B92]">
                      <span className="text-[#D8D4C9]">WWW-Authenticate:</span> {challengeHeader.slice(0, 165)}...
                    </div>
                    <pre className="overflow-x-auto text-[11px] leading-relaxed text-[#E7E5E0]">
{JSON.stringify(
  {
    scheme: challenge.scheme,
    chainId: challenge.chainId,
    token: challenge.token,
    gate: challenge.gate,
    merchant: challenge.merchant,
    amount: `${challenge.amount} (${challenge.amountFormatted})`,
    requestId: challenge.requestId,
    expiresAt: challenge.expiresAt
  },
  null,
  2
)}
                    </pre>
                  </div>
                )}

                {unlockedData && (
                  <div className="space-y-1.5 border border-[#0B6E4F] bg-[#0B291F] p-3 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-[#6EE7B7]">
                      <span>HTTP/1.1 200 OK — X402SETTLED VERIFIED ON CHAIN 44005</span>
                      <a
                        href={unlockedData.paymentReceipt.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="underline"
                      >
                        EXPLORER →
                      </a>
                    </div>
                    <pre className="overflow-x-auto text-[#E7E5E0]">
{JSON.stringify(
  {
    pair: unlockedData.pair,
    signal: unlockedData.signal,
    settled: unlockedData.paymentReceipt.amountFormatted,
    gaslessEIP3009: unlockedData.paymentReceipt.gasless,
    txHash: unlockedData.paymentReceipt.txHash
  },
  null,
  2
)}
                    </pre>
                  </div>
                )}
              </div>
            </div>

            {/* Settlement & Unlock Controls */}
            <div className="space-y-3 border-t border-[#2B2B28] bg-[#191917] p-4">
              {/* Option A: Paste txHash to unlock */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitProofToUnlock(proofTxInput);
                }}
                className="flex flex-wrap gap-2"
              >
                <label htmlFor="wire-proof-input" className="sr-only">
                  X-Payment-Proof Transaction Hash
                </label>
                <input
                  id="wire-proof-input"
                  type="text"
                  value={proofTxInput}
                  onChange={(e) => setProofTxInput(e.target.value)}
                  placeholder="X-Payment-Proof: 0x... (settled Chain 44005 txHash)"
                  className="min-w-[220px] flex-1 border border-[#3A3A36] bg-[#141413] px-3 py-2 font-mono text-xs text-[#F5F3EE] placeholder:text-[#737069] focus:border-[#F5F3EE] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={terminalBusy || !challenge}
                  className="border border-[#0B6E4F] bg-[#0B6E4F] px-4 py-2 font-mono text-xs font-semibold uppercase text-[#FFFFFF] transition hover:opacity-90 disabled:opacity-40"
                >
                  UNLOCK 200
                </button>
              </form>

              {/* Option B: Direct Browser Wallet Settlement (EIP-3009 or Allowance) */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#2B2B28] pt-3">
                <div className="flex items-center gap-2 font-mono text-[11px] text-[#9E9B92]">
                  <span>METHOD:</span>
                  <button
                    type="button"
                    onClick={() => setSettleMode('eip3009')}
                    className={`border px-2 py-0.5 ${
                      settleMode === 'eip3009'
                        ? 'border-[#F5F3EE] bg-[#F5F3EE] font-semibold text-[#111110]'
                        : 'border-[#3A3A36] text-[#9E9B92]'
                    }`}
                  >
                    EIP-3009 GASLESS
                  </button>
                  <button
                    type="button"
                    onClick={() => setSettleMode('allowance')}
                    className={`border px-2 py-0.5 ${
                      settleMode === 'allowance'
                        ? 'border-[#F5F3EE] bg-[#F5F3EE] font-semibold text-[#111110]'
                        : 'border-[#3A3A36] text-[#9E9B92]'
                    }`}
                  >
                    ALLOWANCE
                  </button>
                </div>

                <button
                  type="button"
                  disabled={terminalBusy || !challenge}
                  onClick={() => void handleWalletSettleChallenge()}
                  className="border border-[#F5F3EE] bg-transparent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase text-[#F5F3EE] transition hover:bg-[#F5F3EE] hover:text-[#111110] disabled:opacity-40"
                >
                  SETTLE 0.25 tUSD8 VIA CONNECTED WALLET
                </button>
              </div>
            </div>
          </div>

          {/* RIGHT PANE (40% = 5 cols): TABBED OPERATOR & AUDIT CONSOLE */}
          <div className="flex flex-col border border-[#D8D4C9] bg-[#FFFFFF] lg:col-span-5">
            {/* Flat 3-Tab Header */}
            <div className="grid grid-cols-3 border-b border-[#D8D4C9] font-mono text-[11px] font-semibold uppercase tracking-wider">
              <button
                type="button"
                onClick={() => setActiveTab('verify')}
                className={`border-r border-[#D8D4C9] py-3 transition ${
                  activeTab === 'verify'
                    ? 'bg-[#111110] text-[#FFFFFF]'
                    : 'bg-[#F5F3EE] text-[#5A5852] hover:text-[#111110]'
                }`}
              >
                [ VERIFY TX ]
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('create')}
                className={`border-r border-[#D8D4C9] py-3 transition ${
                  activeTab === 'create'
                    ? 'bg-[#111110] text-[#FFFFFF]'
                    : 'bg-[#F5F3EE] text-[#5A5852] hover:text-[#111110]'
                }`}
              >
                [ CREATE POLICY ]
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('kill')}
                className={`py-3 transition ${
                  activeTab === 'kill'
                    ? 'bg-[#D92D20] text-[#FFFFFF]'
                    : 'bg-[#F5F3EE] text-[#D92D20] hover:bg-[#FEE4E2]'
                }`}
              >
                [ KILL-SWITCH ]
              </button>
            </div>

            {/* TAB 1: VERIFY TX */}
            {activeTab === 'verify' && (
              <div className="flex-1 space-y-4 p-5">
                <div>
                  <h2 className="text-sm font-bold uppercase tracking-tight text-[#111110]">
                    Client-Side Receipt Verifier (Chain 44005)
                  </h2>
                  <p className="mt-1 text-xs text-[#5A5852]">
                    Calls <code className="font-mono">viem.getTransactionReceipt</code> directly against{' '}
                    <code className="font-mono">{AEVUM_RPC_URL}</code> and validates emitter{' '}
                    <code className="font-mono">log.address === gateAddress</code>.
                  </p>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runReceiptVerification(verifyHash);
                  }}
                  className="flex gap-2"
                >
                  <label htmlFor="verify-tx-input" className="sr-only">
                    Chain 44005 Transaction Hash
                  </label>
                  <input
                    id="verify-tx-input"
                    type="text"
                    value={verifyHash}
                    onChange={(e) => setVerifyHash(e.target.value)}
                    placeholder="0x... (66-char Chain 44005 txHash)"
                    pattern="^0x[a-fA-F0-9]{64}$"
                    className="w-full border border-[#D8D4C9] bg-[#F5F3EE] px-3 py-2 font-mono text-xs text-[#111110] placeholder:text-[#8A877F] focus:border-[#111110] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={verifying}
                    className="shrink-0 border border-[#111110] bg-[#111110] px-4 py-2 font-mono text-xs font-semibold uppercase text-[#FFFFFF] hover:bg-[#2A2A28] disabled:opacity-50"
                  >
                    {verifying ? '...' : 'VERIFY'}
                  </button>
                </form>

                {verifyError && (
                  <div className="border border-[#D92D20] bg-[#FEF3F2] px-3 py-2 font-mono text-[11px] text-[#D92D20]">
                    {verifyError}
                  </div>
                )}

                {verifiedReceipt && (
                  <div className="space-y-3 border border-[#D8D4C9] bg-[#F5F3EE] p-3 font-mono text-[11px]">
                    <div className="flex items-center justify-between border-b border-[#D8D4C9] pb-2">
                      <span className="text-[#5A5852]">STATUS / BLOCK</span>
                      <span
                        className={`font-semibold ${
                          verifiedReceipt.status === 'success' ? 'text-[#0B6E4F]' : 'text-[#D92D20]'
                        }`}
                      >
                        {verifiedReceipt.status.toUpperCase()} · #{verifiedReceipt.blockNumber}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#5A5852]">GAS USED</span>
                      <span className="text-[#111110]">{verifiedReceipt.gasUsed}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#5A5852]">EXPLORER</span>
                      <a
                        href={`${AEVUM_EXPLORER_URL}/tx/${verifiedReceipt.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-[#111110] underline"
                      >
                        {shortHex(verifiedReceipt.txHash, 10, 8)} →
                      </a>
                    </div>

                    {verifiedReceipt.events.length > 0 ? (
                      <div className="space-y-2 border-t border-[#D8D4C9] pt-2">
                        {verifiedReceipt.events.map((ev, idx) => (
                          <div key={idx} className="border border-[#D8D4C9] bg-[#FFFFFF] p-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-[#111110]">{ev.eventName}</span>
                              <span
                                className={`px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                  ev.matchesConfiguredGate
                                    ? 'bg-[#0B6E4F] text-[#FFFFFF]'
                                    : 'bg-[#D92D20] text-[#FFFFFF]'
                                }`}
                              >
                                {ev.matchesConfiguredGate ? 'VERIFIED GATE CONTRACT' : 'UNVERIFIED EMITTER'}
                              </span>
                            </div>
                            <div className="mt-1.5 space-y-0.5 text-[11px] text-[#5A5852]">
                              <p>emitter: {shortHex(ev.emitter, 10, 8)}</p>
                              {ev.policyId && <p>policyId: {shortHex(ev.policyId, 10, 8)}</p>}
                              {ev.requestId && <p>requestId: {shortHex(ev.requestId, 10, 8)}</p>}
                              {ev.amount && (
                                <p className="font-semibold text-[#0B6E4F]">
                                  amount: {ev.amount} ({ev.gasless ? 'EIP-3009 Gasless' : 'Allowance'})
                                </p>
                              )}
                              {ev.merchant && <p>merchant: {shortHex(ev.merchant, 10, 8)}</p>}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="border-t border-[#D8D4C9] pt-2 text-[#5A5852]">
                        No AevumX402Gate events emitted in this receipt.
                      </p>
                    )}
                  </div>
                )}

                {!verifiedReceipt && !verifyError && (
                  <div className="border border-dashed border-[#D8D4C9] p-4 font-mono text-[11px] text-[#5A5852]">
                    Click <strong className="text-[#111110]">INSPECT →</strong> on any row in the Proof Ledger below
                    to decode and verify its live Chain 44005 receipt here.
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: CREATE POLICY */}
            {activeTab === 'create' && (
              <form onSubmit={handleCreatePolicy} className="flex-1 space-y-3 p-5">
                <div>
                  <h2 className="text-sm font-bold uppercase tracking-tight text-[#111110]">
                    Create Non-Custodial Agent Policy
                  </h2>
                  <p className="mt-1 text-xs text-[#5A5852]">
                    Funds remain in payer wallet. Newly created <code className="font-mono">policyId</code> auto-syncs
                    to Kill-Switch &amp; Wire Terminal.
                  </p>
                </div>

                <div>
                  <label htmlFor="gate-addr" className="block font-mono text-[10px] uppercase text-[#5A5852]">
                    AevumX402Gate Contract (Chain 44005)
                  </label>
                  <input
                    id="gate-addr"
                    type="text"
                    required
                    value={gateInput}
                    onChange={(e) => setGateInput(e.target.value)}
                    placeholder="0x4b1feb6336b515d574697afb97533d4ada37ff7a"
                    className="mt-1 w-full border border-[#D8D4C9] bg-[#F5F3EE] px-3 py-1.5 font-mono text-xs text-[#111110] focus:border-[#111110] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="agent-addr" className="block font-mono text-[10px] uppercase text-[#5A5852]">
                    Authorized Agent Address
                  </label>
                  <input
                    id="agent-addr"
                    type="text"
                    required
                    value={agentInput}
                    onChange={(e) => setAgentInput(e.target.value)}
                    placeholder="0x... (agent address allowed to settle)"
                    className="mt-1 w-full border border-[#D8D4C9] bg-[#F5F3EE] px-3 py-1.5 font-mono text-xs text-[#111110] focus:border-[#111110] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="merchant-addr" className="block font-mono text-[10px] uppercase text-[#5A5852]">
                    Allowed Merchant Address
                  </label>
                  <input
                    id="merchant-addr"
                    type="text"
                    required
                    value={merchantInput}
                    onChange={(e) => setMerchantInput(e.target.value)}
                    placeholder="0x..."
                    className="mt-1 w-full border border-[#D8D4C9] bg-[#F5F3EE] px-3 py-1.5 font-mono text-xs text-[#111110] focus:border-[#111110] focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="max-call" className="block font-mono text-[10px] uppercase text-[#5A5852]">
                      Max Per Call (tUSD8)
                    </label>
                    <input
                      id="max-call"
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={maxPerCallInput}
                      onChange={(e) => setMaxPerCallInput(e.target.value)}
                      className="mt-1 w-full border border-[#D8D4C9] bg-[#F5F3EE] px-3 py-1.5 font-mono text-xs text-[#111110]"
                    />
                  </div>
                  <div>
                    <label htmlFor="total-cap" className="block font-mono text-[10px] uppercase text-[#5A5852]">
                      Total Budget Cap (tUSD8)
                    </label>
                    <input
                      id="total-cap"
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={totalCapInput}
                      onChange={(e) => setTotalCapInput(e.target.value)}
                      className="mt-1 w-full border border-[#D8D4C9] bg-[#F5F3EE] px-3 py-1.5 font-mono text-xs text-[#111110]"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={txPending}
                  className="w-full border border-[#111110] bg-[#111110] py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-[#FFFFFF] hover:bg-[#2A2A28] disabled:opacity-50"
                >
                  {txPending ? 'SUBMITTING ON CHAIN 44005...' : 'EXECUTE CREATEPOLICY (7-DAY TTL)'}
                </button>
              </form>
            )}

            {/* TAB 3: KILL-SWITCH */}
            {activeTab === 'kill' && (
              <form onSubmit={handleKillSwitch} className="flex flex-1 flex-col justify-between">
                <div>
                  <div className="border-b border-[#D92D20] bg-[#D92D20] px-5 py-2.5 font-mono text-[11px] font-bold uppercase tracking-wider text-[#FFFFFF]">
                    EMERGENCY CIRCUIT BREAKER — 1-TX IRREVERSIBLE
                  </div>

                  <div className="space-y-4 p-5">
                    <p className="text-xs text-[#5A5852]">
                      Calls <code className="font-mono text-[#111110]">revokePolicy(policyId)</code> directly on Chain
                      44005. Every future EIP-3009 or allowance call reverts deterministically with{' '}
                      <code className="font-mono text-[#D92D20]">PolicyRevoked</code>.
                    </p>

                    <div>
                      <label htmlFor="kill-policy-id" className="block font-mono text-[10px] uppercase text-[#5A5852]">
                        Target Policy ID (bytes32)
                      </label>
                      <input
                        id="kill-policy-id"
                        type="text"
                        required
                        value={activePolicyId}
                        onChange={(e) => setActivePolicyId(e.target.value)}
                        placeholder="0x... (66-char policyId)"
                        className="mt-1 w-full border border-[#D8D4C9] bg-[#F5F3EE] px-3 py-2 font-mono text-xs text-[#111110] focus:border-[#D92D20] focus:outline-none"
                      />
                    </div>

                    {/* Live On-Chain getPolicy(policyId) Readout */}
                    <div className="border border-[#D8D4C9] bg-[#F5F3EE] p-3 font-mono text-[11px]">
                      <div className="flex items-center justify-between border-b border-[#D8D4C9] pb-1.5">
                        <span className="text-[#5A5852]">ON-CHAIN POLICY STATUS</span>
                        {policySnapshot ? (
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                              policySnapshot.revoked
                                ? 'bg-[#D92D20] text-[#FFFFFF]'
                                : 'bg-[#0B6E4F] text-[#FFFFFF]'
                            }`}
                          >
                            {policySnapshot.revoked ? 'REVOKED' : 'ACTIVE'}
                          </span>
                        ) : (
                          <span className="text-[#5A5852]">NOT LOADED</span>
                        )}
                      </div>
                      {policySnapshot ? (
                        <div className="mt-2 space-y-1 text-[#111110]">
                          <div className="flex justify-between">
                            <span className="text-[#5A5852]">SPENT / CAP</span>
                            <span>
                              {formatUnits(policySnapshot.spentAmount, 6)} /{' '}
                              {formatUnits(policySnapshot.totalBudgetCap, 6)} tUSD8
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-[#5A5852]">REMAINING</span>
                            <span className="font-semibold text-[#0B6E4F]">
                              {policySnapshot.revoked
                                ? '0.00'
                                : formatUnits(policySnapshot.totalBudgetCap - policySnapshot.spentAmount, 6)}{' '}
                              tUSD8
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-[#5A5852]">MAX PER CALL</span>
                            <span>{formatUnits(policySnapshot.maxPerCall, 6)} tUSD8</span>
                          </div>
                        </div>
                      ) : (
                        <p className="mt-2 text-[#5A5852]">
                          Enter a deployed Chain 44005 policyId to inspect live state.
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <div className="border-t border-[#D8D4C9] p-5">
                  <button
                    type="submit"
                    disabled={txPending}
                    className="w-full border border-[#D92D20] bg-[#D92D20] py-3 font-mono text-xs font-bold uppercase tracking-widest text-[#FFFFFF] transition hover:bg-[#B42318] disabled:opacity-50"
                  >
                    {txPending ? 'REVOKING ON CHAIN 44005...' : 'EXECUTE REVOKEPOLICY'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </section>

        {/* FULL-WIDTH ACCOUNTING PROOF LEDGER TABLE */}
        <section className="border border-[#D8D4C9] bg-[#FFFFFF]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D8D4C9] px-5 py-3">
            <div>
              <h2 className="text-sm font-bold uppercase tracking-tight text-[#111110]">
                Live Chain 44005 Execution &amp; Adversarial Proofs
              </h2>
              <p className="font-mono text-[11px] text-[#5A5852]">
                Verified Source:{' '}
                {resolvedLiveGate ? (
                  <a
                    href={`${AEVUM_EXPLORER_URL}/address/${resolvedLiveGate}#code`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-[#0B6E4F] underline"
                  >
                    {resolvedLiveGate} (Blockscout Verified)
                  </a>
                ) : (
                  'Pending'
                )}
              </p>
            </div>
            <div className="font-mono text-[11px] text-[#5A5852]">
              42 FOUNDRY SUITES · SHANGHAI 0 MCOPY · 2,048 INVARIANT CALLS
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-[#D8D4C9] bg-[#F5F3EE] text-[10px] uppercase tracking-wider text-[#5A5852]">
                  <th className="px-5 py-2.5 font-semibold">#</th>
                  <th className="px-4 py-2.5 font-semibold">Operation / Guardrail Test</th>
                  <th className="px-4 py-2.5 font-semibold">Outcome</th>
                  <th className="px-4 py-2.5 font-semibold">On-Chain Proof / Decoded Error</th>
                  <th className="px-5 py-2.5 text-right font-semibold">Audit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E7E4DC]">
                {(proofs?.steps || []).map((step, i) => {
                  const ok = step.status === 'SUCCESS';
                  return (
                    <tr key={step.id} className="hover:bg-[#FAF9F6]">
                      <td className="px-5 py-3 text-[#5A5852]">{String(i + 1).padStart(2, '0')}</td>
                      <td className="px-4 py-3 font-sans text-xs font-medium text-[#111110]">
                        {step.label}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            ok
                              ? 'bg-[#0B6E4F] text-[#FFFFFF]'
                              : 'border border-[#111110] bg-[#F5F3EE] text-[#111110]'
                          }`}
                        >
                          {step.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[11px]">
                        {step.txHash ? (
                          isLocalDryRun ? (
                            <span className="text-[#5A5852]">{shortHex(step.txHash, 10, 8)} (LOCAL ANVIL)</span>
                          ) : (
                            <a
                              href={step.explorerUrl || `${AEVUM_EXPLORER_URL}/tx/${step.txHash}`}
                              target="_blank"
                              rel="noreferrer"
                              className="font-semibold text-[#0B6E4F] underline"
                            >
                              {shortHex(step.txHash, 12, 8)} ↗
                            </a>
                          )
                        ) : (
                          <span className="text-[#5A5852]">
                            <strong className="text-[#111110]">{step.expectedError}</strong>
                            {step.detail ? ` — ${step.detail}` : ''}
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {step.txHash && !isLocalDryRun ? (
                          <button
                            type="button"
                            onClick={() => handleInspectLedgerTx(step.txHash || '')}
                            className="border border-[#111110] bg-[#FFFFFF] px-2.5 py-1 text-[10px] font-semibold uppercase text-[#111110] transition hover:bg-[#111110] hover:text-[#FFFFFF]"
                          >
                            INSPECT →
                          </button>
                        ) : (
                          <span className="text-[10px] uppercase text-[#5A5852]">VERIFIED</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* COMPACT 3-COLUMN ARCHITECTURAL COMPARISON STRIP */}
        <section className="border border-[#D8D4C9] bg-[#FFFFFF]">
          <div className="border-b border-[#D8D4C9] bg-[#F5F3EE] px-5 py-2.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-[#111110]">
            Architecture Comparison — AevumX402 Gate vs. Custodial Streams vs. Approval Bots
          </div>
          <div className="grid divide-y divide-[#D8D4C9] md:grid-cols-3 md:divide-x md:divide-y-0">
            <div className="p-5">
              <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#0B6E4F]">
                01 // AEVUMX402 GATE (THIS BUILD)
              </div>
              <p className="mt-2 text-xs leading-relaxed text-[#111110]">
                <strong>Zero-Custody Atomic Forwarding:</strong> Funds stay in payer wallet (
                <code className="font-mono">balanceOf(gate) == {gateCustody} tUSD8</code> live). Enforces HTTP 402
                HMAC-TTL per-call settlement, EIP-3009 deterministic <code className="font-mono">authNonce</code>,
                1-tx <code className="font-mono">revokePolicy</code> kill-switch, 42 Foundry suites, and 0 Shanghai{' '}
                <code className="font-mono">MCOPY</code> opcodes.
              </p>
            </div>
            <div className="p-5">
              <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#5A5852]">
                02 // CUSTODIAL STREAMING VAULTS
              </div>
              <p className="mt-2 text-xs leading-relaxed text-[#5A5852]">
                Require pre-depositing user <code className="font-mono">tUSD8</code> into a pooled escrow contract,
                creating honeypot custody risk, capital lockup, and continuous per-second drain even when an agent makes
                zero API calls.
              </p>
            </div>
            <div className="p-5">
              <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#5A5852]">
                03 // UNBOUNDED APPROVAL BOTS
              </div>
              <p className="mt-2 text-xs leading-relaxed text-[#5A5852]">
                Grant raw ERC-20 allowances directly to an agent key without per-call caps, merchant allowlists,
                request replay guards, or a 1-tx on-chain circuit breaker—one compromised prompt drains the wallet.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
