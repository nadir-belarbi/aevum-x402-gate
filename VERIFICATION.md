# Contract Verification Report — AevumX402Gate

Generated: 2026-12-10T22:38:29.637Z

## Deployment Target
- **Contract:** `AevumX402Gate` (`contracts/src/AevumX402Gate.sol`)
- **Network:** QDay Aevum Testnet (Chain ID `44005` / `0xABE5`)
- **RPC URL:** https://rpc-test.qday.info
- **Block Explorer:** https://explorer-test.qday.info
- **Official `tUSD8` Token:** `0x456569838f1d43009A91ebA4263147Afd7233483`
- **Deployed Gate Address:** `0x4b1feb6336b515d574697afb97533d4ada37ff7a`
- **Explorer Source Verification Status:** VERIFIED ON QDAY BLOCKSCOUT EXPLORER (https://explorer-test.qday.info/address/0x4b1feb6336b515d574697afb97533d4ada37ff7a#code)

## Exact Compiler Settings (`contracts/foundry.toml`)
- **Solidity Compiler:** `0.8.24`
- **EVM Version:** `shanghai`
- **Optimizer:** Enabled (`runs = 200`)
- **FFI:** `false`
- **Constructor Argument (ABI-encoded):** `address tokenAddress = 0x456569838f1d43009A91ebA4263147Afd7233483`

## Deterministic Bytecode Digests (SHA-256)
- **Creation Bytecode Length:** 5591 bytes
- **Creation Bytecode SHA-256:** `fce2621117966eafeeab6044532cb7db7150c7dffe3efa9e1c159af2e14e31ac`
- **Runtime (Deployed) Bytecode Length:** 5395 bytes
- **Runtime (Deployed) Bytecode SHA-256:** `42c50a4c194209b4031af3ac87ec42221c0b4ff1b960f29d68154da7371da815`

## Reproducible Verification Command
```bash
cd contracts
forge verify-contract \
  --chain-id 44005 \
  --compiler-version 0.8.24 \
  --optimizer-runs 200 \
  --evm-version shanghai \
  --constructor-args $(cast abi-encode "constructor(address)" 0x456569838f1d43009A91ebA4263147Afd7233483) \
  --verifier blockscout \
  --verifier-url https://explorer-test.qday.info/api \
  0x4b1feb6336b515d574697afb97533d4ada37ff7a \
  src/AevumX402Gate.sol:AevumX402Gate
```

## ABI Surface Summary
- `function` **computeAuthNonce**(bytes32 policyId, bytes32 requestId, address merchant, uint128 amount, uint64 expiresAt)
- `function` **createPolicy**(address authorizedAgent, address allowedMerchant, uint128 maxPerCall, uint128 totalBudgetCap, uint64 expiresAt)
- `function` **getPolicy**(bytes32 policyId)
- `function` **getRemainingBudget**(bytes32 policyId)
- `function` **isRequestSettled**(bytes32 policyId, bytes32 requestId)
- `function` **payerPolicyNonces**(address )
- `function` **revokePolicy**(bytes32 policyId)
- `function` **settleX402WithAllowance**(bytes32 policyId, bytes32 requestId, address merchant, uint128 amount)
- `function` **settleX402WithAuthorization**(bytes32 policyId, bytes32 requestId, address merchant, uint128 amount, uint256 validAfter, uint256 validBefore, bytes32 authNonce, uint8 v, bytes32 r, bytes32 s)
- `function` **settledRequests**(bytes32 , bytes32 )
- `function` **token**()
- `function` **updatePolicy**(bytes32 policyId, uint128 newMaxPerCall, uint128 newTotalBudgetCap, uint64 newExpiresAt)
- `event` **PolicyCreated**(bytes32 policyId, address payer, address authorizedAgent, address allowedMerchant, uint128 maxPerCall, uint128 totalBudgetCap, uint64 expiresAt)
- `event` **PolicyRevoked**(bytes32 policyId, address payer, uint128 spentAmount, uint256 revokedAt)
- `event` **PolicyUpdated**(bytes32 policyId, address payer, uint128 maxPerCall, uint128 totalBudgetCap, uint64 expiresAt)
- `event` **X402Settled**(bytes32 policyId, bytes32 requestId, address payer, address authorizedAgent, address merchant, uint128 amount, uint128 remainingBudget, bool gasless)
- `error` **BudgetCapExceeded**(uint256 attemptedTotal, uint128 totalBudgetCap)
- `error` **InvalidAuthNonce**(bytes32 providedNonce, bytes32 expectedNonce)
- `error` **InvalidPolicyParams**()
- `error` **MerchantMismatch**(address providedMerchant, address allowedMerchant)
- `error` **PerCallLimitExceeded**(uint128 amount, uint128 maxPerCall)
- `error` **PolicyExpired**(bytes32 policyId, uint64 expiresAt, uint256 currentTimestamp)
- `error` **PolicyNotFound**(bytes32 policyId)
- `error` **PolicyRevoked**(bytes32 policyId)
- `error` **ReentrancyGuardReentrantCall**()
- `error` **RequestAlreadySettled**(bytes32 policyId, bytes32 requestId)
- `error` **SafeERC20FailedOperation**(address token)
- `error` **UnauthorizedAgent**(address caller, address expectedAgent)
- `error` **UnauthorizedPayer**(address caller, address expectedPayer)
- `error` **ZeroAddress**()
- `error` **ZeroAmount**()
