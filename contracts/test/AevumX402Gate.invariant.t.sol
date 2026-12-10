// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {AevumX402Gate} from "../src/AevumX402Gate.sol";
import {MockTUSD8} from "./mocks/MockTUSD8.sol";

contract AevumX402GateHandler is Test {
    MockTUSD8 public token;
    AevumX402Gate public gate;

    uint256 public payerPk = 0xBEEF1;
    address public payer;
    address public agent;
    address public merchant;
    address public donor;

    bytes32 public policyId;
    uint128 public maxPerCall = 1_000_000;
    uint128 public totalBudgetCap = 10_000_000;
    uint64 public expiresAt;

    uint256 public reqCounter;
    bool public wasRevoked;
    uint128 public spentAtRevoke;
    uint256 public ghostDonated;

    constructor(MockTUSD8 _token, AevumX402Gate _gate) {
        token = _token;
        gate = _gate;
        payer = vm.addr(payerPk);
        agent = makeAddr("inv-agent");
        merchant = makeAddr("inv-merchant");
        donor = makeAddr("inv-donor");
        expiresAt = uint64(block.timestamp + 30 days);

        token.mint(payer, 100_000_000);
        token.mint(donor, 10_000_000);
        vm.startPrank(payer);
        token.approve(address(gate), type(uint256).max);
        policyId = gate.createPolicy(agent, merchant, maxPerCall, totalBudgetCap, expiresAt);
        vm.stopPrank();
    }

    function settleAllowance(uint128 rawAmount) external {
        uint128 amount = uint128(bound(rawAmount, 1, maxPerCall + 500_000));
        bytes32 reqId = keccak256(abi.encode("allow", reqCounter++));

        vm.prank(agent);
        try gate.settleX402WithAllowance(policyId, reqId, merchant, amount) {} catch {}
    }

    function settleGasless(uint128 rawAmount) external {
        // Deliberately allow over-cap amounts (1..maxPerCall + 500_000) to fuzz both happy & reverting EIP-3009 paths
        uint128 amount = uint128(bound(rawAmount, 1, maxPerCall + 500_000));
        bytes32 reqId = keccak256(abi.encode("gasless", reqCounter++));
        uint64 currentExpiry = gate.getPolicy(policyId).expiresAt;
        bytes32 authNonce = gate.computeAuthNonce(policyId, reqId, merchant, amount, currentExpiry);
        uint256 validAfter = block.timestamp > 0 ? block.timestamp - 1 : 0;
        uint256 validBefore = block.timestamp + 1 hours;

        bytes32 structHash = keccak256(
            abi.encode(
                token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                payer,
                address(gate),
                amount,
                validAfter,
                validBefore,
                authNonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(payerPk, digest);

        vm.prank(agent);
        try
            gate.settleX402WithAuthorization(
                policyId,
                reqId,
                merchant,
                amount,
                validAfter,
                validBefore,
                authNonce,
                v,
                r,
                s
            )
        {} catch {}
    }

    function updatePolicy(uint128 rawMaxPerCall, uint128 rawTotalCap, uint64 rawExtraTtl) external {
        // Exercises both valid bounds and invalid bounds (zero cap, cap < spent, past expiry, post-revoke)
        uint128 nextMax = uint128(bound(rawMaxPerCall, 0, 2_000_000));
        uint128 nextCap = uint128(bound(rawTotalCap, 0, 20_000_000));
        uint64 nextExpiry = uint64(block.timestamp + bound(rawExtraTtl, 0, 30 days));

        vm.prank(payer);
        try gate.updatePolicy(policyId, nextMax, nextCap, nextExpiry) {
            maxPerCall = nextMax;
            totalBudgetCap = nextCap;
            expiresAt = nextExpiry;
        } catch {}
    }

    function donateToGate(uint128 rawAmount) external {
        uint256 bal = token.balanceOf(donor);
        if (bal == 0) return;
        uint256 amount = bound(rawAmount, 1, bal > 100_000 ? 100_000 : bal);
        vm.prank(donor);
        bool ok = token.transfer(address(gate), amount);
        if (ok) {
            ghostDonated += amount;
        }
    }

    function revoke() external {
        if (wasRevoked) return;
        vm.prank(payer);
        try gate.revokePolicy(policyId) {
            wasRevoked = true;
            spentAtRevoke = gate.getPolicy(policyId).spentAmount;
        } catch {}
    }

    function warpTime(uint64 delta) external {
        delta = uint64(bound(delta, 1, 5 days));
        vm.warp(block.timestamp + delta);
    }
}

contract AevumX402GateInvariantTest is StdInvariant, Test {
    MockTUSD8 internal token;
    AevumX402Gate internal gate;
    AevumX402GateHandler internal handler;

    function setUp() public {
        vm.chainId(44005);
        token = new MockTUSD8();
        gate = new AevumX402Gate(address(token));
        handler = new AevumX402GateHandler(token, gate);
        targetContract(address(handler));
    }

    function invariant_SpentNeverExceedsTotalBudgetCap() public view {
        AevumX402Gate.Policy memory pol = gate.getPolicy(handler.policyId());
        assertLe(pol.spentAmount, pol.totalBudgetCap);
    }

    function invariant_GateRetainsZeroFromSettlements() public view {
        // Gate retains 0 tUSD8 from settlements even if unsolicited direct transfers ("donations") occur
        assertEq(token.balanceOf(address(gate)), handler.ghostDonated());
    }

    function invariant_RevokedPolicyNeverSpendsAgain() public view {
        if (handler.wasRevoked()) {
            AevumX402Gate.Policy memory pol = gate.getPolicy(handler.policyId());
            assertTrue(pol.revoked);
            assertEq(pol.spentAmount, handler.spentAtRevoke());
            assertEq(gate.getRemainingBudget(handler.policyId()), 0);
        }
    }

    function invariant_MerchantBalanceMatchesSpentAmount() public view {
        AevumX402Gate.Policy memory pol = gate.getPolicy(handler.policyId());
        assertEq(token.balanceOf(handler.merchant()), pol.spentAmount);
    }
}
