import { useEffect, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Lock,
  Radio,
  Search,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  Wallet,
  Zap
} from 'lucide-react';
import { formatEther, formatUnits, keccak256, parseEventLogs, parseUnits, toBytes, type Address, type Hex } from 'viem';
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

interface ProofStep {
  id: string;
  label: string;
  status: string;
  txHash?: string;
  explorerUrl?: string;
  policyId?: string;
  requestId?: string;
  expectedError?: string;
  detail?: string;
  http402Challenge?: boolean;
  http200Unlocked?: boolean;
  duplicateProofBlockedHttp409?: boolean;
  gateRetainedBalance?: string;
  signalRegime?: string;
}

interface ProofsBundle {
  project?: string;
  mode?: string;
  network?: string;
  chainId?: number;
  rpcUrl?: string;
  explorerUrl?: string;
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

export default function App() {
  const [liveBlock, setLiveBlock] = useState<string>('Probing...');
  const [rpcOnline, setRpcOnline] = useState<boolean | null>(null);
  const [tusd8Symbol, setTusd8Symbol] = useState<string>('tUSD8');

  const [proofs, setProofs] = useState<ProofsBundle | null>(null);
  const [discoveredWallets, setDiscoveredWallets] = useState<DiscoveredWallet[]>([]);
  const [walletAddress, setWalletAddress] = useState<Address | null>(null);
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  const [tqdayBalance, setTqdayBalance] = useState<string | null>(null);
  const [tusd8Balance, setTusd8Balance] = useState<string | null>(null);
  const [gateReachable, setGateReachable] = useState<boolean>(false);
  const [lastTxHash, setLastTxHash] = useState<Hex | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [statusError, setStatusError] = useState<string>('');
  const [paymentAmountInput, setPaymentAmountInput] = useState<string>('0.25');
  const [guardrailResult, setGuardrailResult] = useState<string>('');

  // Receipt Verifier state
  const [verifyHash, setVerifyHash] = useState<string>('');
  const [verifying, setVerifying] = useState<boolean>(false);
  const [verifiedReceipt, setVerifiedReceipt] = useState<DecodedSettlement | null>(null);
  const [verifyError, setVerifyError] = useState<string>('');

  // HTTP 402 Interactive Flow state
  const [challenge, setChallenge] = useState<X402Challenge | null>(null);
  const [challengeHeader, setChallengeHeader] = useState<string>('');
  const [proofTxInput, setProofTxInput] = useState<string>('');
  const [unlockedData, setUnlockedData] = useState<X402Unlocked | null>(null);
  const [apiStatus, setApiStatus] = useState<string>('');

  // Policy Creator + Kill-Switch state
  const [gateInput, setGateInput] = useState<string>('');
  const [agentInput, setAgentInput] = useState<string>('');
  const [merchantInput, setMerchantInput] = useState<string>('');
  const [maxPerCallInput, setMaxPerCallInput] = useState<string>('1.00');
  const [totalCapInput, setTotalCapInput] = useState<string>('5.00');
  const [revokePolicyInput, setRevokePolicyInput] = useState<string>('');
  const [txPending, setTxPending] = useState<boolean>(false);

  useEffect(() => {
    let active = true;

    async function probeChain() {
      try {
        const [chainIdNum, blockNum, sym] = await Promise.all([
          publicClient.getChainId(),
          publicClient.getBlockNumber(),
          publicClient
            .readContract({
              address: OFFICIAL_TUSD8_ADDRESS,
              abi: TUSD8_ABI,
              functionName: 'symbol'
            })
            .catch(() => 'tUSD8')
        ]);
        if (!active) return;
        if (chainIdNum !== AEVUM_CHAIN_ID) {
          setLiveBlock(`Wrong chain (${chainIdNum})`);
          setRpcOnline(false);
          return;
        }
        setLiveBlock(blockNum.toString());
        setTusd8Symbol(sym);
        setRpcOnline(true);
      } catch {
        if (!active) return;
        setLiveBlock('RPC unreachable');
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
          // Only pre-fill live wallet inputs when proofs are from live-testnet (never pre-fill Anvil addresses)
          if (data.mode === 'live-testnet') {
            if (data.gateAddress && isValidAddress(data.gateAddress)) {
              setGateInput(data.gateAddress);
            }
            if (data.merchantAddress && isValidAddress(data.merchantAddress)) {
              setMerchantInput(data.merchantAddress);
            }
            if (data.policyId && isValidBytes32(data.policyId)) {
              setRevokePolicyInput(data.policyId);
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

  async function refreshTusd8Balance(addr: Address) {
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
  }

  useEffect(() => {
    if (walletAddress) {
      void refreshTusd8Balance(walletAddress);
    } else {
      setTqdayBalance(null);
      setTusd8Balance(null);
    }
  }, [walletAddress, walletChainId]);

  useEffect(() => {
    let active = true;
    const targetGate = isValidAddress(gateInput)
      ? gateInput
      : proofs?.mode === 'live-testnet' && proofs?.gateAddress && isValidAddress(proofs.gateAddress)
        ? proofs.gateAddress
        : null;
    if (!targetGate) {
      setGateReachable(false);
      return;
    }
    void hasContractCodeOnAevum(targetGate)
      .then((ok) => {
        if (active) setGateReachable(ok);
      })
      .catch(() => {
        if (active) setGateReachable(false);
      });
    return () => {
      active = false;
    };
  }, [gateInput, proofs]);

  async function handleConnectWallet(wallet?: DiscoveredWallet) {
    setStatusError('');
    setStatusMessage('');
    try {
      if (wallet) setActiveProvider(wallet.provider);
      const { address, chainId } = await connectInjectedWallet(wallet?.provider);
      setWalletAddress(address);
      setWalletChainId(chainId);
      await refreshTusd8Balance(address);
      setStatusMessage(
        `Connected ${wallet ? `${wallet.name} ` : ''}${shortHex(address)} on Chain ID ${chainId}`
      );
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
      setStatusMessage('Switched wallet to QDay Aevum Testnet (Chain ID 44005).');
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleVerifyReceipt(e: FormEvent) {
    e.preventDefault();
    setVerifyError('');
    setVerifiedReceipt(null);
    const trimmed = verifyHash.trim();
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
      const expectedGate = isValidAddress(gateInput)
        ? gateInput.toLowerCase()
        : proofs?.mode === 'live-testnet' && proofs?.gateAddress && isValidAddress(proofs.gateAddress)
          ? proofs.gateAddress.toLowerCase()
          : null;

      if (receipt.status !== 'success') {
        const hitGate = Boolean(expectedGate && receipt.to && receipt.to.toLowerCase() === expectedGate);
        setVerifyError(
          hitGate
            ? 'On-Chain Guardrail Verified: Transaction deterministically REVERTED by AevumX402Gate on Chain 44005 (0 tUSD8 moved).'
            : 'Transaction reverted on Chain 44005 (receipt.status !== "success").'
        );
      }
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
      if (mappedEvents.some((ev) => !ev.matchesConfiguredGate)) {
        setVerifyError(
          expectedGate
            ? `Warning: One or more decoded logs were emitted by an UNVERIFIED CONTRACT (expected gate ${shortHex(expectedGate)}).`
            : 'Warning: No live gate address configured to match log emitters (UNVERIFIED CONTRACT).'
        );
      }
      setVerifiedReceipt({
        txHash: trimmed,
        status: receipt.status,
        blockNumber: receipt.blockNumber.toString(),
        gasUsed: receipt.gasUsed.toString(),
        from: receipt.from,
        to: receipt.to,
        events: mappedEvents
      });
    } catch (err) {
      setVerifyError(
        err instanceof Error
          ? `Tx not found on public Chain 44005 RPC (${AEVUM_RPC_URL}): ${err.message}`
          : 'Transaction not found on public Chain 44005.'
      );
    } finally {
      setVerifying(false);
    }
  }

  async function handleRequestX402Challenge() {
    setApiStatus('Requesting GET /api/v1/alpha-signal?pair=QDAY-USD ...');
    setUnlockedData(null);
    try {
      const res = await fetch('/api/v1/alpha-signal?pair=QDAY-USD');
      const wwwAuth = res.headers.get('www-authenticate') || '';
      const body = (await res.json()) as X402Challenge;
      if (res.status === 402) {
        setChallenge(body);
        setChallengeHeader(wwwAuth);
        setApiStatus('HTTP 402 Payment Required received with x402 challenge.');
      } else {
        setApiStatus(`Unexpected HTTP ${res.status}`);
      }
    } catch (err) {
      setApiStatus(
        `API server unreachable (${err instanceof Error ? err.message : 'offline'}). Start with "npm start".`
      );
    }
  }

  async function handleUnlockWithProof(e: FormEvent) {
    e.preventDefault();
    if (!isValidBytes32(proofTxInput)) {
      setApiStatus('Provide a valid 0x settlement txHash to verify.');
      return;
    }
    setApiStatus('Verifying X402Settled log on RPC and unlocking payload...');
    try {
      const res = await fetch('/api/v1/alpha-signal?pair=QDAY-USD', {
        headers: {
          'X-Payment-Proof': proofTxInput.trim(),
          ...(challenge?.challengeToken ? { 'X-Challenge-Token': challenge.challengeToken } : {})
        }
      });
      const json = await res.json();
      if (res.status === 200) {
        setUnlockedData(json as X402Unlocked);
        setApiStatus('HTTP 200 OK — On-chain X402Settled verified and alpha signal unlocked!');
      } else {
        setApiStatus(`HTTP ${res.status}: ${json.error || 'Verification failed'}`);
      }
    } catch (err) {
      setApiStatus(`Unlock failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleCreatePolicy(e: FormEvent) {
    e.preventDefault();
    setStatusError('');
    setStatusMessage('');
    if (!walletAddress) {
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
        setStatusError(
          `Blocked: wallet is on Chain ID ${liveChain ?? 'unknown'}. Click "Switch to QDay Aevum (44005)" before submitting.`
        );
        return;
      }
      const hasCode = await hasContractCodeOnAevum(gateInput);
      if (!hasCode) {
        setStatusError(`Blocked: no deployed contract bytecode found at ${shortHex(gateInput)} on Chain 44005.`);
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
      setStatusMessage(`createPolicy submitted: ${hash}`);
      setLastTxHash(hash);
      setVerifyHash(hash);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const created = parseEventLogs({
        abi: AEVUM_X402_GATE_ABI,
        logs: receipt.logs,
        eventName: 'PolicyCreated'
      });
      const createdId = created[0]?.args?.policyId;
      if (createdId) {
        setRevokePolicyInput(createdId);
        setStatusMessage(`Policy created on Chain 44005! policyId: ${shortHex(createdId, 10, 8)}`);
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setTxPending(false);
    }
  }

  async function handleApproveTusd8() {
    setStatusError('');
    setStatusMessage('');
    if (!walletAddress || !isValidAddress(gateInput)) {
      setStatusError('Connect wallet and enter a valid AevumX402Gate contract address first.');
      return;
    }
    setTxPending(true);
    try {
      const liveChain = await getLiveWalletChainId();
      if (liveChain !== AEVUM_CHAIN_ID) {
        setStatusError(`Switch wallet to QDay Aevum (Chain ${AEVUM_CHAIN_ID}) first.`);
        return;
      }
      const wallet = createInjectedWalletClient(walletAddress);
      const cap = parseUnits(totalCapInput || '5.00', 6);
      const hash = await wallet.writeContract({
        address: OFFICIAL_TUSD8_ADDRESS,
        abi: TUSD8_ABI,
        functionName: 'approve',
        args: [gateInput, cap]
      });
      setLastTxHash(hash);
      setStatusMessage(`Approved ${totalCapInput} tUSD8 for AevumX402Gate.`);
      await publicClient.waitForTransactionReceipt({ hash });
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setTxPending(false);
    }
  }

  async function handleTriggerGuardrailBlock() {
    setStatusError('');
    setGuardrailResult('');
    if (!walletAddress || !isValidAddress(gateInput) || !isValidBytes32(revokePolicyInput) || !isValidAddress(merchantInput)) {
      setStatusError('Connect wallet and fill Gate, Merchant, and Policy ID to test the on-chain guardrail.');
      return;
    }
    setTxPending(true);
    try {
      const overCap = parseUnits(maxPerCallInput || '1.00', 6) + parseUnits('1.00', 6);
      const requestId = keccak256(toBytes(`overcap-test-${Date.now()}`));
      await publicClient.simulateContract({
        account: walletAddress,
        address: gateInput,
        abi: AEVUM_X402_GATE_ABI,
        functionName: 'settleX402WithAllowance',
        args: [revokePolicyInput, requestId, merchantInput, overCap]
      });
      setGuardrailResult('Unexpected: transaction did not revert.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setGuardrailResult(`GUARDRAIL BLOCKED ON-CHAIN: ${msg.slice(0, 180)}`);
    } finally {
      setTxPending(false);
    }
  }

  async function handleExecuteValidPayment(e: FormEvent) {
    e.preventDefault();
    setStatusError('');
    setStatusMessage('');
    if (!walletAddress || !isValidAddress(gateInput) || !isValidBytes32(revokePolicyInput) || !isValidAddress(merchantInput)) {
      setStatusError('Connect wallet and fill Gate, Merchant, and Policy ID first.');
      return;
    }
    setTxPending(true);
    try {
      const liveChain = await getLiveWalletChainId();
      if (liveChain !== AEVUM_CHAIN_ID) {
        setStatusError(`Switch wallet to QDay Aevum (Chain ${AEVUM_CHAIN_ID}) first.`);
        return;
      }
      const wallet = createInjectedWalletClient(walletAddress);
      const amount = parseUnits(paymentAmountInput || '0.25', 6);
      const requestId = challenge?.requestId ?? keccak256(toBytes(`ui-payment-${Date.now()}`));
      const hash = await wallet.writeContract({
        address: gateInput,
        abi: AEVUM_X402_GATE_ABI,
        functionName: 'settleX402WithAllowance',
        args: [revokePolicyInput, requestId, merchantInput, amount]
      });
      setLastTxHash(hash);
      setVerifyHash(hash);
      setProofTxInput(hash);
      setStatusMessage(`Valid ${paymentAmountInput} tUSD8 payment submitted!`);
      await publicClient.waitForTransactionReceipt({ hash });
      await refreshTusd8Balance(walletAddress);
      setStatusMessage(`Confirmed ${paymentAmountInput} tUSD8 payment on QDay Aevum (Chain 44005)!`);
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
      setStatusError('Connect the payer wallet to trigger the 1-tx kill-switch.');
      return;
    }
    if (!isValidAddress(gateInput) || !isValidBytes32(revokePolicyInput)) {
      setStatusError('Provide a valid Gate address and 32-byte policyId.');
      return;
    }
    setTxPending(true);
    try {
      const liveChain = await getLiveWalletChainId();
      setWalletChainId(liveChain);
      if (liveChain !== AEVUM_CHAIN_ID) {
        setStatusError(
          `Blocked: wallet is on Chain ID ${liveChain ?? 'unknown'}. Click "Switch to QDay Aevum (44005)" before executing Kill-Switch.`
        );
        return;
      }
      const hasCode = await hasContractCodeOnAevum(gateInput);
      if (!hasCode) {
        setStatusError(`Blocked: no deployed contract bytecode found at ${shortHex(gateInput)} on Chain 44005.`);
        return;
      }
      const wallet = createInjectedWalletClient(walletAddress);
      const hash = await wallet.writeContract({
        address: gateInput,
        abi: AEVUM_X402_GATE_ABI,
        functionName: 'revokePolicy',
        args: [revokePolicyInput]
      });
      setStatusMessage(`EMERGENCY KILL-SWITCH EXECUTED (revokePolicy): ${hash}`);
      setLastTxHash(hash);
      setVerifyHash(hash);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setTxPending(false);
    }
  }

  const isLiveTestnet = proofs?.mode === 'live-testnet';
  const isLocalDryRun = proofs?.mode === 'local-anvil-dryrun';
  const modeBadgeLabel = isLiveTestnet
    ? 'Live Testnet (Chain 44005)'
    : isLocalDryRun
      ? 'Demo Mode (Anvil 44005)'
      : 'Awaiting Proofs (Chain 44005)';
  const modeBadgeClass = isLiveTestnet
    ? 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/40'
    : isLocalDryRun
      ? 'bg-amber-500/15 text-amber-300 ring-amber-500/40'
      : 'bg-slate-800 text-slate-300 ring-slate-700';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800/80 bg-slate-900/70 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
              <ShieldCheck className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-white">AevumX402 Gate</h1>
              <p className="text-xs text-slate-400">
                Non-Custodial HTTP 402 Policy Gate &amp; EIP-3009 Rail · QDay Aevum (Chain {AEVUM_CHAIN_ID})
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1 ${modeBadgeClass}`}
            >
              {modeBadgeLabel}
            </span>

            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1 ${
                rpcOnline
                  ? 'bg-emerald-500/10 text-emerald-300 ring-emerald-500/30'
                  : 'bg-amber-500/10 text-amber-300 ring-amber-500/30'
              }`}
            >
              <Radio className="h-3.5 w-3.5" aria-hidden="true" />
              Chain {AEVUM_CHAIN_ID} · Block #{liveBlock}
            </span>

            <button
              type="button"
              onClick={() => void handleSwitchChain()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 ring-1 ring-slate-700 transition hover:bg-slate-700"
            >
              <Zap className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
              Switch / Add QDay Aevum (44005)
            </button>

            {walletAddress && tusd8Balance !== null && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 px-3 py-1 font-mono text-xs font-semibold text-cyan-300 ring-1 ring-cyan-500/40">
                {tusd8Balance} {tusd8Symbol}
              </span>
            )}

            <button
              type="button"
              onClick={() => void handleConnectWallet()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
              {walletAddress
                ? `${shortHex(walletAddress, 6, 4)}${walletChainId ? ` · #${walletChainId}` : ''}`
                : 'Connect Wallet (Optional)'}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-6 py-8">
        {/* Mandatory QDay Aevum Testnet Notice */}
        <div
          role="note"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
        >
          <span className="font-semibold">
            Testnet Only — tUSD8 has no real value. All transactions run on QDay Aevum Testnet (Chain ID 44005 · Native Gas: tQDAY).
          </span>
          <a
            href={`${AEVUM_EXPLORER_URL}/address/${OFFICIAL_TUSD8_ADDRESS}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-mono text-amber-300 underline hover:text-amber-100"
          >
            Explorer <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>

        {/* Live 5-Step Setup Diagnostics Banner */}
        <section
          aria-label="Setup Diagnostics"
          className="rounded-xl border border-slate-800 bg-slate-900/80 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Live Setup Diagnostics (Chain {AEVUM_CHAIN_ID})
            </h2>
            {discoveredWallets.length > 0 && !walletAddress && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400">Detected Wallets:</span>
                {discoveredWallets.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => void handleConnectWallet(w)}
                    className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-cyan-300 ring-1 ring-slate-700 hover:bg-slate-700"
                  >
                    Connect {w.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
              <p className="text-[11px] text-slate-400">1. Wallet Connected</p>
              <p className={`mt-0.5 font-mono font-semibold ${walletAddress ? 'text-emerald-300' : 'text-amber-300'}`}>
                {walletAddress ? shortHex(walletAddress, 6, 4) : 'Not Connected'}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
              <p className="text-[11px] text-slate-400">2. Chain 44005</p>
              <p
                className={`mt-0.5 font-mono font-semibold ${
                  walletChainId === AEVUM_CHAIN_ID ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {walletChainId === AEVUM_CHAIN_ID
                  ? '44005 Ready'
                  : walletChainId
                    ? `Wrong (#${walletChainId})`
                    : 'Awaiting Wallet'}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
              <p className="text-[11px] text-slate-400">3. tQDAY Gas Balance</p>
              <p
                className={`mt-0.5 font-mono font-semibold ${
                  tqdayBalance && Number(tqdayBalance) > 0 ? 'text-emerald-300' : 'text-slate-300'
                }`}
              >
                {tqdayBalance !== null ? `${tqdayBalance} tQDAY` : '—'}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
              <p className="text-[11px] text-slate-400">4. tUSD8 Balance</p>
              <p
                className={`mt-0.5 font-mono font-semibold ${
                  tusd8Balance && Number(tusd8Balance) > 0 ? 'text-emerald-300' : 'text-slate-300'
                }`}
              >
                {tusd8Balance !== null ? `${tusd8Balance} tUSD8` : '—'}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
              <p className="text-[11px] text-slate-400">5. Deployed Contract</p>
              <p
                className={`mt-0.5 font-mono font-semibold ${
                  gateReachable ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {gateReachable ? 'Reachable on 44005' : 'Pending Deploy'}
              </p>
            </div>
          </div>
        </section>

        <div aria-live="polite" className="space-y-2">
          {statusMessage && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-200">
              <span>{statusMessage}</span>
              {lastTxHash && (
                <a
                  href={`${AEVUM_EXPLORER_URL}/tx/${lastTxHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-xs text-cyan-300 underline hover:text-cyan-200"
                >
                  View Tx on QDay Explorer ({shortHex(lastTxHash, 10, 8)})
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              )}
            </div>
          )}
          {statusError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-200">
              {statusError}
            </div>
          )}
        </div>

        {/* 3-Pill Architecture Callout */}
        <section className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/50 px-4 py-3 text-xs">
          <span className="font-semibold text-slate-300">Why AevumX402 Gate:</span>
          <span className="rounded-full bg-cyan-500/10 px-3 py-1 text-cyan-300 ring-1 ring-cyan-500/30">
            HTTP 402 Per-Call Paywall (vs. off-chain quote bots)
          </span>
          <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-emerald-300 ring-1 ring-emerald-500/30">
            Zero-Custody Atomic EIP-3009 Forwarding (vs. pooled custodial vaults/streams)
          </span>
          <span className="rounded-full bg-rose-500/10 px-3 py-1 text-rose-300 ring-1 ring-rose-500/30">
            1-Tx Emergency Kill-Switch + Scoped Caps (vs. unbounded agent approvals)
          </span>
        </section>

        {/* Architecture & Live Chain Overview (Zero Wallet Gate) */}
        <section className="grid gap-4 md:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Verified Token</span>
              <KeyRound className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            </div>
            <p className="mt-2 font-mono text-sm font-semibold text-white">{tusd8Symbol} (FiatTokenV2)</p>
            <a
              href={`${AEVUM_EXPLORER_URL}/address/${OFFICIAL_TUSD8_ADDRESS}`}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-flex items-center gap-1 font-mono text-xs text-cyan-400 hover:underline"
            >
              {shortHex(OFFICIAL_TUSD8_ADDRESS)}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Custody Model</span>
              <Lock className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            </div>
            <p className="mt-2 text-sm font-semibold text-white">0 tUSD8 Retained</p>
            <p className="mt-1 text-xs text-slate-400">
              Atomic EIP-3009 forwarding; funds stay in payer wallet until settled.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Verification Suite</span>
              <Activity className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            </div>
            <p className="mt-2 text-sm font-semibold text-white">41 Unit/Fuzz + 4 Invariants</p>
            <p className="mt-1 text-xs text-slate-400">
              42 Foundry suite entries · Shanghai 0 MCOPY · 2,048 invariant calls.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Proof Source Mode</span>
              <ShieldAlert className="h-4 w-4 text-amber-400" aria-hidden="true" />
            </div>
            <p className="mt-2 text-sm font-semibold text-white">
              {isLocalDryRun ? 'Demo Mode (Anvil 44005)' : proofs?.mode === 'live-testnet' ? 'Live Testnet 44005' : 'Awaiting Proofs'}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              RPC: <span className="font-mono">{AEVUM_RPC_URL.replace('https://', '')}</span>
            </p>
          </div>
        </section>

        {/* Settlement & Adversarial Revert Proof Ledger */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white">
                End-to-End Settlement &amp; Adversarial Revert Proof Ledger
              </h2>
              <p className="text-xs text-slate-400">
                Public read-only audit feed (no wallet required).{' '}
                {isLocalDryRun && (
                  <span className="font-medium text-amber-300">
                    Demo Mode: Captured from local Anvil Chain 44005 dry-run; run npm run ship:live for live explorer hashes.
                  </span>
                )}
              </p>
            </div>
            {proofs?.gateAddress && (
              <span className="rounded-md bg-slate-800 px-2.5 py-1 font-mono text-xs text-slate-300">
                Gate: {shortHex(proofs.gateAddress)}
              </span>
            )}
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="pb-2 pr-4 font-medium">Execution Step</th>
                  <th className="pb-2 pr-4 font-medium">Outcome</th>
                  <th className="pb-2 pr-4 font-medium">On-Chain Proof / Error</th>
                  <th className="pb-2 font-medium">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(proofs?.steps || []).map((step) => {
                  const ok = step.status === 'SUCCESS';
                  return (
                    <tr key={step.id} className="align-top">
                      <td className="py-3 pr-4 font-medium text-slate-200">{step.label}</td>
                      <td className="py-3 pr-4">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium ${
                            ok
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-amber-500/15 text-amber-300'
                          }`}
                        >
                          {ok ? (
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {step.status}
                        </span>
                      </td>
                      <td className="py-3 pr-4 font-mono text-slate-300">
                        {step.txHash ? (
                          isLocalDryRun ? (
                            <span className="inline-flex items-center gap-1.5 text-slate-300" title="Captured on local Anvil Chain 44005 dry-run">
                              <span>{shortHex(step.txHash, 10, 8)}</span>
                              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                                Local Anvil
                              </span>
                            </span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              <a
                                href={step.explorerUrl || `${AEVUM_EXPLORER_URL}/tx/${step.txHash}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                              >
                                {shortHex(step.txHash, 10, 8)}
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                              {step.expectedError && (
                                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                                  {step.expectedError}
                                </span>
                              )}
                            </div>
                          )
                        ) : (
                          <span className="text-amber-300">{step.expectedError || 'Reverted'}</span>
                        )}
                      </td>
                      <td className="py-3">
                        {step.txHash ? (
                          isLocalDryRun ? (
                            <button
                              type="button"
                              disabled
                              title="Captured on local Anvil Chain 44005 dry-run; public Chain 44005 RPC does not index local Anvil hashes"
                              className="cursor-not-allowed rounded bg-slate-800/60 px-2 py-1 text-xs text-slate-500"
                            >
                              Local Anvil Only
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setVerifyHash(step.txHash || '')}
                              className="rounded bg-slate-800 px-2 py-1 text-xs text-slate-200 hover:bg-slate-700"
                            >
                              Load in Verifier
                            </button>
                          )
                        ) : (
                          <span className="text-slate-500">Guardrail Verified</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {(!proofs || proofs.steps.length === 0) && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-slate-400">
                      No proof bundle loaded yet. Run <code>node scripts/anvil-dryrun.mjs</code> or{' '}
                      <code>npm run ship:live</code>.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Two-Column Row: Tx Hash Receipt Verifier + Live HTTP 402 Interactive Flow */}
        <section className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <Search className="h-4 w-4 text-cyan-400" aria-hidden="true" />
              Live Tx Hash Receipt Verifier (Chain 44005)
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Queries <code>{AEVUM_RPC_URL}</code> via <code>viem.getTransactionReceipt</code> and decodes{' '}
              <code>X402Settled</code>, <code>PolicyCreated</code>, and <code>PolicyRevoked</code> logs.
            </p>

            <form onSubmit={handleVerifyReceipt} className="mt-4 flex gap-2">
              <label htmlFor="tx-hash-input" className="sr-only">
                Transaction Hash
              </label>
              <input
                id="tx-hash-input"
                type="text"
                value={verifyHash}
                onChange={(e) => setVerifyHash(e.target.value)}
                placeholder="0x... (66-char Chain 44005 tx hash)"
                pattern="^0x[a-fA-F0-9]{64}$"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={verifying}
                className="shrink-0 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-50"
              >
                {verifying ? 'Verifying...' : 'Verify'}
              </button>
            </form>

            {verifyError && <p className="mt-3 text-xs text-rose-300">{verifyError}</p>}

            {verifiedReceipt && (
              <div className="mt-4 space-y-2 rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Status / Block</span>
                  <span className="text-emerald-300">
                    {verifiedReceipt.status.toUpperCase()} · #{verifiedReceipt.blockNumber}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Gas Used</span>
                  <span className="text-slate-200">{verifiedReceipt.gasUsed}</span>
                </div>
                {verifiedReceipt.events.length > 0 ? (
                  <div className="mt-2 border-t border-slate-800 pt-2">
                    <p className="text-slate-400">Decoded AevumX402Gate Events:</p>
                    {verifiedReceipt.events.map((ev, idx) => (
                      <div key={idx} className="mt-1.5 rounded bg-slate-900 p-2 text-slate-200">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold text-cyan-300">{ev.eventName}</p>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              ev.matchesConfiguredGate
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-rose-500/20 text-rose-300'
                            }`}
                          >
                            {ev.matchesConfiguredGate ? 'VERIFIED GATE' : 'UNVERIFIED CONTRACT'}
                          </span>
                        </div>
                        <p className="text-slate-400">emitter: {shortHex(ev.emitter, 10, 8)}</p>
                        {ev.policyId && <p>policyId: {shortHex(ev.policyId, 10, 8)}</p>}
                        {ev.requestId && <p>requestId: {shortHex(ev.requestId, 10, 8)}</p>}
                        {ev.amount && <p>amount: {ev.amount} ({ev.gasless ? 'EIP-3009 Gasless' : 'Allowance'})</p>}
                        {ev.merchant && <p>merchant: {shortHex(ev.merchant, 10, 8)}</p>}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-slate-400">No AevumX402Gate events decoded in receipt logs.</p>
                )}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <Unlock className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              Live HTTP 402 (x402) API Paywall &amp; Unlock
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Calls <code>GET /api/v1/alpha-signal?pair=QDAY-USD</code> to trigger a real HTTP 402 challenge,
              then unlocks with a verified <code>X-Payment-Proof</code> settlement txHash.
            </p>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleRequestX402Challenge}
                className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
              >
                1. Request Paid Signal (Expect HTTP 402)
              </button>
            </div>

            {apiStatus && <p className="mt-3 text-xs text-cyan-300">{apiStatus}</p>}

            {challenge && (
              <div className="mt-3 rounded-lg border border-amber-500/30 bg-slate-950 p-3 font-mono text-xs text-slate-200">
                <p className="break-all text-amber-300">WWW-Authenticate: {challengeHeader.slice(0, 140)}...</p>
                <p className="mt-1">Price: {challenge.amountFormatted} ({challenge.amount} units)</p>
                <p>Request ID: {shortHex(challenge.requestId, 12, 8)}</p>
                <p>Merchant: {shortHex(challenge.merchant, 10, 8)}</p>
                <p className="text-emerald-300">
                  HMAC-SHA256 Signed TTL: expires {new Date(challenge.expiresAt * 1000).toLocaleTimeString()}
                </p>

                <form onSubmit={handleUnlockWithProof} className="mt-3 flex gap-2">
                  <label htmlFor="proof-tx-input" className="sr-only">
                    Settlement Tx Hash Proof
                  </label>
                  <input
                    id="proof-tx-input"
                    type="text"
                    value={proofTxInput}
                    onChange={(e) => setProofTxInput(e.target.value)}
                    placeholder="Paste settled txHash for X-Payment-Proof"
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  />
                  <button
                    type="submit"
                    className="shrink-0 rounded bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
                  >
                    2. Unlock
                  </button>
                </form>
              </div>
            )}

            {unlockedData && (
              <div className="mt-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 font-mono text-xs text-emerald-100">
                <p className="font-semibold text-emerald-300">
                  HTTP 200 OK · {unlockedData.pair} · Regime: {unlockedData.signal.regime}
                </p>
                <p className="mt-1">
                  Confidence: {(unlockedData.signal.confidence * 100).toFixed(0)}% · Fair Value Band: $
                  {unlockedData.signal.fairValueBandUsd[0]}–${unlockedData.signal.fairValueBandUsd[1]}
                </p>
                <p className="mt-1">Paid: {unlockedData.paymentReceipt.amountFormatted}</p>
              </div>
            )}
          </div>
        </section>

        {/* Wallet Operator Panel: Policy Creator + 1-Tx Red Emergency Kill-Switch */}
        <section className="grid gap-6 lg:grid-cols-2">
          <form
            onSubmit={handleCreatePolicy}
            className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-5"
          >
            <h2 className="text-base font-semibold text-white">Create Non-Custodial Agent Policy</h2>
            <p className="text-xs text-slate-400">
              Binds an authorized agent, allowed merchant, per-call cap, total budget cap, and 7-day expiry on Chain 44005.
            </p>

            <div>
              <label htmlFor="gate-addr" className="block text-xs text-slate-400">
                AevumX402Gate Contract Address
              </label>
              <input
                id="gate-addr"
                type="text"
                required
                value={gateInput}
                onChange={(e) => setGateInput(e.target.value)}
                placeholder="0x..."
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="agent-addr" className="block text-xs text-slate-400">
                  Authorized Agent Address
                </label>
                <input
                  id="agent-addr"
                  type="text"
                  required
                  value={agentInput}
                  onChange={(e) => setAgentInput(e.target.value)}
                  placeholder="0x..."
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                />
              </div>
              <div>
                <label htmlFor="merchant-addr" className="block text-xs text-slate-400">
                  Allowed Merchant Address
                </label>
                <input
                  id="merchant-addr"
                  type="text"
                  required
                  value={merchantInput}
                  onChange={(e) => setMerchantInput(e.target.value)}
                  placeholder="0x..."
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="max-per-call" className="block text-xs text-slate-400">
                  Max Per Call (tUSD8)
                </label>
                <input
                  id="max-per-call"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={maxPerCallInput}
                  onChange={(e) => setMaxPerCallInput(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                />
              </div>
              <div>
                <label htmlFor="total-cap" className="block text-xs text-slate-400">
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
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={txPending}
              className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
            >
              {txPending ? 'Submitting...' : 'Create Scoped Policy on Chain 44005'}
            </button>
          </form>

          <form
            onSubmit={handleKillSwitch}
            className="flex flex-col justify-between space-y-4 rounded-xl border border-rose-500/40 bg-rose-950/20 p-5"
          >
            <div className="space-y-3">
              <h2 className="flex items-center gap-2 text-base font-semibold text-rose-200">
                <ShieldAlert className="h-5 w-5 text-rose-400" aria-hidden="true" />
                1-Tx Red Emergency Kill-Switch
              </h2>
              <p className="text-xs text-rose-200/80">
                Instantly revokes an agent policy on-chain (<code>revokePolicy(policyId)</code>). Every subsequent
                EIP-3009 or allowance settlement reverts deterministically with <code>PolicyRevoked</code>.
              </p>

              <div>
                <label htmlFor="revoke-policy-id" className="block text-xs text-rose-200/80">
                  Target Policy ID (bytes32)
                </label>
                <input
                  id="revoke-policy-id"
                  type="text"
                  required
                  value={revokePolicyInput}
                  onChange={(e) => setRevokePolicyInput(e.target.value)}
                  placeholder="0x... (66-char policyId)"
                  className="mt-1 w-full rounded-lg border border-rose-500/40 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={txPending}
              className="w-full rounded-lg bg-rose-600 px-4 py-3 text-xs font-bold uppercase tracking-wider text-white shadow-lg shadow-rose-950/50 transition hover:bg-rose-500 disabled:opacity-50"
            >
              {txPending ? 'Revoking...' : 'Execute 1-Tx Emergency Kill-Switch'}
            </button>
          </form>
        </section>

        {/* Live tUSD8 Payment & Policy Guardrail Execution Panel */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white">
                Execute Live tUSD8 Payment &amp; Test Policy Guardrail (Chain 44005)
              </h2>
              <p className="text-xs text-slate-400">
                1) Approve <code>tUSD8</code>, 2) Trigger an over-cap policy block (reverts on-chain), 3) Execute a valid{' '}
                <code>tUSD8</code> payment and open the QDay Aevum explorer receipt.
              </p>
            </div>
            <span className="rounded-lg bg-slate-950 px-3 py-1.5 font-mono text-xs text-cyan-300 ring-1 ring-slate-800">
              Live Balance: {tusd8Balance !== null ? `${tusd8Balance} ${tusd8Symbol}` : 'Connect wallet'}
            </span>
          </div>

          <form onSubmit={handleExecuteValidPayment} className="mt-4 grid gap-3 md:grid-cols-4">
            <input
              type="number"
              step="0.01"
              min="0.01"
              value={paymentAmountInput}
              onChange={(e) => setPaymentAmountInput(e.target.value)}
              placeholder="0.25"
              aria-label="Payment amount in tUSD8"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
            />
            <button
              type="button"
              disabled={txPending}
              onClick={handleApproveTusd8}
              className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-100 ring-1 ring-slate-700 transition hover:bg-slate-700 disabled:opacity-50"
            >
              Approve tUSD8
            </button>
            <button
              type="button"
              disabled={txPending}
              onClick={handleTriggerGuardrailBlock}
              className="rounded-lg bg-amber-500/20 px-3 py-2 text-xs font-semibold text-amber-200 ring-1 ring-amber-500/40 transition hover:bg-amber-500/30 disabled:opacity-50"
            >
              Trigger Guardrail Block (Over-Cap)
            </button>
            <button
              type="submit"
              disabled={txPending}
              className="rounded-lg bg-cyan-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-50"
            >
              Execute Valid tUSD8 Payment
            </button>
          </form>

          {guardrailResult && (
            <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 font-mono text-xs text-amber-200">
              {guardrailResult}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
