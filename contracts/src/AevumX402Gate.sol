// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IEIP3009} from "./interfaces/IEIP3009.sol";

/// @notice Shared custom errors for AevumX402Gate (separated to avoid name collision with PolicyRevoked event).
library GateErrors {
    error ZeroAddress();
    error InvalidPolicyParams();
    error PolicyNotFound(bytes32 policyId);
    error UnauthorizedPayer(address caller, address expectedPayer);
    error PolicyRevoked(bytes32 policyId);
    error PolicyExpired(bytes32 policyId, uint64 expiresAt, uint256 currentTimestamp);
    error PerCallLimitExceeded(uint128 amount, uint128 maxPerCall);
    error BudgetCapExceeded(uint256 attemptedTotal, uint128 totalBudgetCap);
    error UnauthorizedAgent(address caller, address expectedAgent);
    error MerchantMismatch(address providedMerchant, address allowedMerchant);
    error RequestAlreadySettled(bytes32 policyId, bytes32 requestId);
    error InvalidAuthNonce(bytes32 providedNonce, bytes32 expectedNonce);
    error ZeroAmount();
}

/// @title AevumX402Gate
/// @notice Non-custodial HTTP 402 (x402) agent payment policy gate for QDay Aevum tUSD8.
///         Funds remain in the payer's wallet until an authorized agent settles an x402 request
///         via EIP-3009 receiveWithAuthorization or ERC-20 allowance fallback.
contract AevumX402Gate is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Policy {
        address payer;
        address authorizedAgent;
        address allowedMerchant;
        uint128 maxPerCall;
        uint128 totalBudgetCap;
        uint128 spentAmount;
        uint64 expiresAt;
        bool revoked;
    }

    IEIP3009 public immutable token;

    mapping(bytes32 => Policy) private _policies;
    mapping(bytes32 => mapping(bytes32 => bool)) public settledRequests;
    mapping(address => uint256) public payerPolicyNonces;

    event PolicyCreated(
        bytes32 indexed policyId,
        address indexed payer,
        address indexed authorizedAgent,
        address allowedMerchant,
        uint128 maxPerCall,
        uint128 totalBudgetCap,
        uint64 expiresAt
    );

    event PolicyUpdated(
        bytes32 indexed policyId,
        address indexed payer,
        uint128 maxPerCall,
        uint128 totalBudgetCap,
        uint64 expiresAt
    );

    event PolicyRevoked(
        bytes32 indexed policyId,
        address indexed payer,
        uint128 spentAmount,
        uint256 revokedAt
    );

    event X402Settled(
        bytes32 indexed policyId,
        bytes32 indexed requestId,
        address indexed payer,
        address authorizedAgent,
        address merchant,
        uint128 amount,
        uint128 remainingBudget,
        bool gasless
    );

    constructor(address tokenAddress) {
        if (tokenAddress == address(0)) revert GateErrors.ZeroAddress();
        token = IEIP3009(tokenAddress);
    }

    /// @notice Creates a non-custodial scoped payment policy owned by `msg.sender`.
    function createPolicy(
        address authorizedAgent,
        address allowedMerchant,
        uint128 maxPerCall,
        uint128 totalBudgetCap,
        uint64 expiresAt
    ) external returns (bytes32 policyId) {
        if (authorizedAgent == address(0) || allowedMerchant == address(0)) {
            revert GateErrors.ZeroAddress();
        }
        if (
            allowedMerchant == address(this) ||
            maxPerCall == 0 ||
            totalBudgetCap < maxPerCall ||
            expiresAt <= block.timestamp
        ) {
            revert GateErrors.InvalidPolicyParams();
        }

        uint256 nonce = payerPolicyNonces[msg.sender]++;
        policyId = keccak256(
            abi.encode(block.chainid, address(this), msg.sender, authorizedAgent, allowedMerchant, nonce)
        );

        _policies[policyId] = Policy({
            payer: msg.sender,
            authorizedAgent: authorizedAgent,
            allowedMerchant: allowedMerchant,
            maxPerCall: maxPerCall,
            totalBudgetCap: totalBudgetCap,
            spentAmount: 0,
            expiresAt: expiresAt,
            revoked: false
        });

        emit PolicyCreated(
            policyId,
            msg.sender,
            authorizedAgent,
            allowedMerchant,
            maxPerCall,
            totalBudgetCap,
            expiresAt
        );
    }

    /// @notice Updates limits and expiry on an active policy. Callable strictly by the payer.
    function updatePolicy(
        bytes32 policyId,
        uint128 newMaxPerCall,
        uint128 newTotalBudgetCap,
        uint64 newExpiresAt
    ) external {
        Policy storage policy = _policies[policyId];
        if (policy.payer == address(0)) revert GateErrors.PolicyNotFound(policyId);
        if (msg.sender != policy.payer) revert GateErrors.UnauthorizedPayer(msg.sender, policy.payer);
        if (policy.revoked) revert GateErrors.PolicyRevoked(policyId);
        if (
            newMaxPerCall == 0 ||
            newTotalBudgetCap < newMaxPerCall ||
            newTotalBudgetCap < policy.spentAmount ||
            newExpiresAt <= block.timestamp
        ) {
            revert GateErrors.InvalidPolicyParams();
        }

        policy.maxPerCall = newMaxPerCall;
        policy.totalBudgetCap = newTotalBudgetCap;
        policy.expiresAt = newExpiresAt;

        emit PolicyUpdated(policyId, msg.sender, newMaxPerCall, newTotalBudgetCap, newExpiresAt);
    }

    /// @notice 1-tx instant emergency kill-switch. Callable strictly by the policy payer.
    function revokePolicy(bytes32 policyId) external {
        Policy storage policy = _policies[policyId];
        if (policy.payer == address(0)) revert GateErrors.PolicyNotFound(policyId);
        if (msg.sender != policy.payer) revert GateErrors.UnauthorizedPayer(msg.sender, policy.payer);
        if (policy.revoked) revert GateErrors.PolicyRevoked(policyId);

        policy.revoked = true;
        emit PolicyRevoked(policyId, msg.sender, policy.spentAmount, block.timestamp);
    }

    /// @notice Deterministic EIP-3009 authNonce binding signature to chain, gate, policy, request, merchant, amount, and expiry.
    function computeAuthNonce(
        bytes32 policyId,
        bytes32 requestId,
        address merchant,
        uint128 amount,
        uint64 expiresAt
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(block.chainid, address(this), policyId, requestId, merchant, amount, expiresAt)
        );
    }

    /// @notice Gasless EIP-3009 x402 settlement using tUSD8 receiveWithAuthorization, atomically forwarding to merchant.
    function settleX402WithAuthorization(
        bytes32 policyId,
        bytes32 requestId,
        address merchant,
        uint128 amount,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 authNonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        (Policy memory snap, uint128 remainingBudget) = _validateAndRecord(
            policyId,
            requestId,
            merchant,
            amount
        );

        bytes32 expectedNonce = computeAuthNonce(policyId, requestId, merchant, amount, snap.expiresAt);
        if (authNonce != expectedNonce) {
            revert GateErrors.InvalidAuthNonce(authNonce, expectedNonce);
        }

        token.receiveWithAuthorization(
            snap.payer,
            address(this),
            amount,
            validAfter,
            validBefore,
            authNonce,
            v,
            r,
            s
        );
        IERC20(address(token)).safeTransfer(merchant, amount);

        emit X402Settled(
            policyId,
            requestId,
            snap.payer,
            snap.authorizedAgent,
            merchant,
            amount,
            remainingBudget,
            true
        );
    }

    /// @notice Allowance-based x402 settlement fallback using ERC-20 transferFrom directly from payer to merchant.
    function settleX402WithAllowance(
        bytes32 policyId,
        bytes32 requestId,
        address merchant,
        uint128 amount
    ) external nonReentrant {
        (Policy memory snap, uint128 remainingBudget) = _validateAndRecord(
            policyId,
            requestId,
            merchant,
            amount
        );

        IERC20(address(token)).safeTransferFrom(snap.payer, merchant, amount);

        emit X402Settled(
            policyId,
            requestId,
            snap.payer,
            snap.authorizedAgent,
            merchant,
            amount,
            remainingBudget,
            false
        );
    }

    function getPolicy(bytes32 policyId) external view returns (Policy memory) {
        return _policies[policyId];
    }

    function getRemainingBudget(bytes32 policyId) external view returns (uint128) {
        Policy storage policy = _policies[policyId];
        if (policy.payer == address(0) || policy.revoked || block.timestamp > policy.expiresAt) {
            return 0;
        }
        return policy.totalBudgetCap - policy.spentAmount;
    }

    function isRequestSettled(bytes32 policyId, bytes32 requestId) external view returns (bool) {
        return settledRequests[policyId][requestId];
    }

    function _validateAndRecord(
        bytes32 policyId,
        bytes32 requestId,
        address merchant,
        uint128 amount
    ) internal returns (Policy memory snap, uint128 remainingBudget) {
        Policy storage policy = _policies[policyId];
        if (policy.payer == address(0)) revert GateErrors.PolicyNotFound(policyId);
        if (policy.revoked) revert GateErrors.PolicyRevoked(policyId);
        if (block.timestamp > policy.expiresAt) {
            revert GateErrors.PolicyExpired(policyId, policy.expiresAt, block.timestamp);
        }
        if (msg.sender != policy.authorizedAgent) {
            revert GateErrors.UnauthorizedAgent(msg.sender, policy.authorizedAgent);
        }
        if (merchant != policy.allowedMerchant) {
            revert GateErrors.MerchantMismatch(merchant, policy.allowedMerchant);
        }
        if (amount == 0) revert GateErrors.ZeroAmount();
        if (amount > policy.maxPerCall) {
            revert GateErrors.PerCallLimitExceeded(amount, policy.maxPerCall);
        }
        if (settledRequests[policyId][requestId]) {
            revert GateErrors.RequestAlreadySettled(policyId, requestId);
        }

        uint256 nextSpent = uint256(policy.spentAmount) + uint256(amount);
        if (nextSpent > uint256(policy.totalBudgetCap)) {
            revert GateErrors.BudgetCapExceeded(nextSpent, policy.totalBudgetCap);
        }

        settledRequests[policyId][requestId] = true;
        policy.spentAmount = uint128(nextSpent);
        remainingBudget = policy.totalBudgetCap - policy.spentAmount;
        snap = policy;
    }
}
