// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AevumX402Gate, GateErrors} from "../src/AevumX402Gate.sol";
import {IEIP3009} from "../src/interfaces/IEIP3009.sol";
import {MockTUSD8} from "./mocks/MockTUSD8.sol";

contract ReentrantMaliciousToken is ERC20, IEIP3009 {
    AevumX402Gate public gate;
    bytes32 public attackPolicyId;
    bytes32 public attackRequestId;
    address public attackMerchant;
    uint128 public attackAmount;
    bool public attackEnabled;

    constructor() ERC20("tUSD8", "tUSD8") {}

    function configureAttack(
        AevumX402Gate _gate,
        bytes32 _policyId,
        bytes32 _requestId,
        address _merchant,
        uint128 _amount
    ) external {
        gate = _gate;
        attackPolicyId = _policyId;
        attackRequestId = _requestId;
        attackMerchant = _merchant;
        attackAmount = _amount;
        attackEnabled = true;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function DOMAIN_SEPARATOR() external pure override returns (bytes32) {
        return bytes32(0);
    }

    function authorizationState(address, bytes32) external pure override returns (bool) {
        return false;
    }

    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256,
        uint256,
        bytes32,
        uint8,
        bytes32,
        bytes32
    ) external override {
        _transfer(from, to, value);
        if (attackEnabled) {
            attackEnabled = false;
            gate.settleX402WithAllowance(attackPolicyId, attackRequestId, attackMerchant, attackAmount);
        }
    }

    function transferFrom(address from, address to, uint256 value) public override(ERC20, IERC20) returns (bool) {
        bool ok = super.transferFrom(from, to, value);
        if (attackEnabled) {
            attackEnabled = false;
            gate.settleX402WithAllowance(attackPolicyId, attackRequestId, attackMerchant, attackAmount);
        }
        return ok;
    }
}

contract AevumX402GateTest is Test {
    MockTUSD8 internal token;
    AevumX402Gate internal gate;

    uint256 internal payerPk = 0xA11CE;
    uint256 internal attackerPk = 0xBAD01;
    address internal payer;
    address internal agent = makeAddr("agent");
    address internal merchant = makeAddr("merchant");
    address internal wrongMerchant = makeAddr("wrongMerchant");
    address internal stranger = makeAddr("stranger");

    uint128 internal constant MAX_PER_CALL = 1_000_000; // 1.00 tUSD8
    uint128 internal constant TOTAL_CAP = 3_000_000; // 3.00 tUSD8
    uint128 internal constant CALL_AMOUNT = 250_000; // 0.25 tUSD8
    uint64 internal defaultExpiry;

    function setUp() public {
        vm.chainId(44005);
        payer = vm.addr(payerPk);
        token = new MockTUSD8();
        gate = new AevumX402Gate(address(token));
        defaultExpiry = uint64(block.timestamp + 7 days);

        token.mint(payer, 100_000_000); // 100 tUSD8
        vm.prank(payer);
        token.approve(address(gate), type(uint256).max);
    }

    function _createDefaultPolicy() internal returns (bytes32 policyId) {
        vm.prank(payer);
        policyId = gate.createPolicy(agent, merchant, MAX_PER_CALL, TOTAL_CAP, defaultExpiry);
    }

    function _signReceiveWithAuthorization(
        uint256 signerPk,
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce
    ) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 structHash = keccak256(
            abi.encode(
                token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                from,
                to,
                value,
                validAfter,
                validBefore,
                nonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
        (v, r, s) = vm.sign(signerPk, digest);
    }

    function test_01_ConstructorRevertsOnZeroToken() public {
        vm.expectRevert(GateErrors.ZeroAddress.selector);
        new AevumX402Gate(address(0));
    }

    function test_02_MockTUSD8MatchesFiatTokenV2Domain() public view {
        assertEq(token.name(), "tUSD8");
        assertEq(token.symbol(), "tUSD8");
        assertEq(token.version(), "2");
        assertEq(token.decimals(), 6);
    }

    function test_03_CreatePolicyHappyPathAndUniqueIds() public {
        bytes32 p1 = _createDefaultPolicy();
        bytes32 p2 = _createDefaultPolicy();
        assertTrue(p1 != p2);

        AevumX402Gate.Policy memory pol = gate.getPolicy(p1);
        assertEq(pol.payer, payer);
        assertEq(pol.authorizedAgent, agent);
        assertEq(pol.allowedMerchant, merchant);
        assertEq(pol.maxPerCall, MAX_PER_CALL);
        assertEq(pol.totalBudgetCap, TOTAL_CAP);
        assertEq(pol.spentAmount, 0);
        assertEq(pol.expiresAt, defaultExpiry);
        assertFalse(pol.revoked);
        assertEq(gate.getRemainingBudget(p1), TOTAL_CAP);
    }

    function test_04_CreatePolicyRevertsOnZeroAgent() public {
        vm.prank(payer);
        vm.expectRevert(GateErrors.ZeroAddress.selector);
        gate.createPolicy(address(0), merchant, MAX_PER_CALL, TOTAL_CAP, defaultExpiry);
    }

    function test_05_CreatePolicyRevertsOnZeroMerchant() public {
        vm.prank(payer);
        vm.expectRevert(GateErrors.ZeroAddress.selector);
        gate.createPolicy(agent, address(0), MAX_PER_CALL, TOTAL_CAP, defaultExpiry);
    }

    function test_06_CreatePolicyRevertsOnZeroMaxPerCall() public {
        vm.prank(payer);
        vm.expectRevert(GateErrors.InvalidPolicyParams.selector);
        gate.createPolicy(agent, merchant, 0, TOTAL_CAP, defaultExpiry);
    }

    function test_07_CreatePolicyRevertsWhenTotalCapBelowMaxPerCall() public {
        vm.prank(payer);
        vm.expectRevert(GateErrors.InvalidPolicyParams.selector);
        gate.createPolicy(agent, merchant, MAX_PER_CALL, MAX_PER_CALL - 1, defaultExpiry);
    }

    function test_08_CreatePolicyRevertsOnPastOrCurrentExpiry() public {
        vm.prank(payer);
        vm.expectRevert(GateErrors.InvalidPolicyParams.selector);
        gate.createPolicy(agent, merchant, MAX_PER_CALL, TOTAL_CAP, uint64(block.timestamp));
    }

    function test_09_UpdatePolicyHappyPath() public {
        bytes32 policyId = _createDefaultPolicy();
        uint64 newExpiry = uint64(block.timestamp + 14 days);

        vm.prank(payer);
        vm.expectEmit(true, true, false, true);
        emit AevumX402Gate.PolicyUpdated(policyId, payer, 2_000_000, 5_000_000, newExpiry);
        gate.updatePolicy(policyId, 2_000_000, 5_000_000, newExpiry);

        AevumX402Gate.Policy memory pol = gate.getPolicy(policyId);
        assertEq(pol.maxPerCall, 2_000_000);
        assertEq(pol.totalBudgetCap, 5_000_000);
        assertEq(pol.expiresAt, newExpiry);
    }

    function test_10_UpdatePolicyRevertsForNonPayer() public {
        bytes32 policyId = _createDefaultPolicy();
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.UnauthorizedPayer.selector, agent, payer));
        gate.updatePolicy(policyId, MAX_PER_CALL, TOTAL_CAP, defaultExpiry + 100);
    }

    function test_11_UpdatePolicyRevertsWhenBelowSpentAmount() public {
        bytes32 policyId = _createDefaultPolicy();
        vm.prank(agent);
        gate.settleX402WithAllowance(policyId, keccak256("req-1"), merchant, 1_000_000);

        vm.prank(payer);
        vm.expectRevert(GateErrors.InvalidPolicyParams.selector);
        gate.updatePolicy(policyId, 500_000, 900_000, defaultExpiry + 100);
    }

    function test_12_UpdatePolicyRevertsAfterRevoke() public {
        bytes32 policyId = _createDefaultPolicy();
        vm.prank(payer);
        gate.revokePolicy(policyId);

        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.PolicyRevoked.selector, policyId));
        gate.updatePolicy(policyId, MAX_PER_CALL, TOTAL_CAP, defaultExpiry + 100);
    }

    function test_13_RevokePolicyKillSwitchWorksAndEmitsEvent() public {
        bytes32 policyId = _createDefaultPolicy();
        vm.prank(payer);
        vm.expectEmit(true, true, false, true);
        emit AevumX402Gate.PolicyRevoked(policyId, payer, 0, block.timestamp);
        gate.revokePolicy(policyId);

        assertTrue(gate.getPolicy(policyId).revoked);
        assertEq(gate.getRemainingBudget(policyId), 0);
    }

    function test_14_RevokePolicyRevertsForUnauthorizedCaller() public {
        bytes32 policyId = _createDefaultPolicy();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.UnauthorizedPayer.selector, stranger, payer));
        gate.revokePolicy(policyId);
    }

    function test_15_RevokePolicyRevertsOnDoubleRevoke() public {
        bytes32 policyId = _createDefaultPolicy();
        vm.startPrank(payer);
        gate.revokePolicy(policyId);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.PolicyRevoked.selector, policyId));
        gate.revokePolicy(policyId);
        vm.stopPrank();
    }

    function test_16_SettleX402WithAuthorizationHappyPath() public {
        bytes32 policyId = _createDefaultPolicy();
        bytes32 reqId = keccak256("x402-req-1");
        bytes32 authNonce = gate.computeAuthNonce(policyId, reqId, merchant, CALL_AMOUNT, defaultExpiry);
        uint256 validAfter = block.timestamp - 1;
        uint256 validBefore = block.timestamp + 1 hours;

        (uint8 v, bytes32 r, bytes32 s) = _signReceiveWithAuthorization(
            payerPk,
            payer,
            address(gate),
            CALL_AMOUNT,
            validAfter,
            validBefore,
            authNonce
        );

        uint256 payerBefore = token.balanceOf(payer);
        uint256 merchantBefore = token.balanceOf(merchant);

        vm.prank(agent);
        vm.expectEmit(true, true, true, true);
        emit AevumX402Gate.X402Settled(
            policyId,
            reqId,
            payer,
            agent,
            merchant,
            CALL_AMOUNT,
            TOTAL_CAP - CALL_AMOUNT,
            true
        );
        gate.settleX402WithAuthorization(
            policyId,
            reqId,
            merchant,
            CALL_AMOUNT,
            validAfter,
            validBefore,
            authNonce,
            v,
            r,
            s
        );

        assertEq(token.balanceOf(payer), payerBefore - CALL_AMOUNT);
        assertEq(token.balanceOf(merchant), merchantBefore + CALL_AMOUNT);
        assertEq(token.balanceOf(address(gate)), 0);
        assertTrue(gate.isRequestSettled(policyId, reqId));
        assertTrue(token.authorizationState(payer, authNonce));
        assertEq(gate.getPolicy(policyId).spentAmount, CALL_AMOUNT);
    }

    function test_17_SettleX402WithAuthorizationRevertsOnTamperedNonce() public {
        bytes32 policyId = _createDefaultPolicy();
        bytes32 reqId = keccak256("x402-req-tamper");
        bytes32 expectedNonce = gate.computeAuthNonce(policyId, reqId, merchant, CALL_AMOUNT, defaultExpiry);
        bytes32 badNonce = keccak256("tampered-nonce");

        (uint8 v, bytes32 r, bytes32 s) = _signReceiveWithAuthorization(
            payerPk,
            payer,
            address(gate),
            CALL_AMOUNT,
            0,
            block.timestamp + 1 hours,
            badNonce
        );

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.InvalidAuthNonce.selector, badNonce, expectedNonce));
        gate.settleX402WithAuthorization(
            policyId,
            reqId,
            merchant,
            CALL_AMOUNT,
            0,
            block.timestamp + 1 hours,
            badNonce,
            v,
            r,
            s
        );
    }

    function test_18_SettleX402WithAuthorizationRevertsOnInvalidSigner() public {
        bytes32 policyId = _createDefaultPolicy();
        bytes32 reqId = keccak256("x402-req-badsig");
        bytes32 authNonce = gate.computeAuthNonce(policyId, reqId, merchant, CALL_AMOUNT, defaultExpiry);

        (uint8 v, bytes32 r, bytes32 s) = _signReceiveWithAuthorization(
            attackerPk,
            payer,
            address(gate),
            CALL_AMOUNT,
            0,
            block.timestamp + 1 hours,
            authNonce
        );

        vm.prank(agent);
        vm.expectRevert(MockTUSD8.InvalidSignature.selector);
        gate.settleX402WithAuthorization(
            policyId,
            reqId,
            merchant,
            CALL_AMOUNT,
            0,
            block.timestamp + 1 hours,
            authNonce,
            v,
            r,
            s
        );
    }

    function test_19_SettleX402WithAuthorizationRevertsOnExpiredAuthWindow() public {
        bytes32 policyId = _createDefaultPolicy();
        bytes32 reqId = keccak256("x402-req-expired-auth");
        bytes32 authNonce = gate.computeAuthNonce(policyId, reqId, merchant, CALL_AMOUNT, defaultExpiry);
        uint256 validBefore = block.timestamp; // already expired since block.timestamp >= validBefore

        (uint8 v, bytes32 r, bytes32 s) = _signReceiveWithAuthorization(
            payerPk,
            payer,
            address(gate),
            CALL_AMOUNT,
            0,
            validBefore,
            authNonce
        );

        vm.prank(agent);
        vm.expectRevert(MockTUSD8.AuthorizationExpired.selector);
        gate.settleX402WithAuthorization(
            policyId,
            reqId,
            merchant,
            CALL_AMOUNT,
            0,
            validBefore,
            authNonce,
            v,
            r,
            s
        );
    }

    function test_20_SettleX402WithAllowanceHappyPath() public {
        bytes32 policyId = _createDefaultPolicy();
        bytes32 reqId = keccak256("allow-req-1");

        vm.prank(agent);
        vm.expectEmit(true, true, true, true);
        emit AevumX402Gate.X402Settled(
            policyId,
            reqId,
            payer,
            agent,
            merchant,
            CALL_AMOUNT,
            TOTAL_CAP - CALL_AMOUNT,
            false
        );
        gate.settleX402WithAllowance(policyId, reqId, merchant, CALL_AMOUNT);

        assertEq(token.balanceOf(merchant), CALL_AMOUNT);
        assertEq(token.balanceOf(address(gate)), 0);
        assertEq(gate.getRemainingBudget(policyId), TOTAL_CAP - CALL_AMOUNT);
    }

    function test_21_SettleRevertsOnOverPerCallLimit() public {
        bytes32 policyId = _createDefaultPolicy();
        uint128 tooMuch = MAX_PER_CALL + 1;

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.PerCallLimitExceeded.selector, tooMuch, MAX_PER_CALL));
        gate.settleX402WithAllowance(policyId, keccak256("over-call"), merchant, tooMuch);
    }

    function test_22_SettleRevertsOnCumulativeBudgetCapExceeded() public {
        bytes32 policyId = _createDefaultPolicy();

        vm.startPrank(agent);
        gate.settleX402WithAllowance(policyId, keccak256("c-1"), merchant, MAX_PER_CALL);
        gate.settleX402WithAllowance(policyId, keccak256("c-2"), merchant, MAX_PER_CALL);
        gate.settleX402WithAllowance(policyId, keccak256("c-3"), merchant, MAX_PER_CALL);

        assertEq(gate.getRemainingBudget(policyId), 0);

        vm.expectRevert(abi.encodeWithSelector(GateErrors.BudgetCapExceeded.selector, TOTAL_CAP + 1, TOTAL_CAP));
        gate.settleX402WithAllowance(policyId, keccak256("c-4"), merchant, 1);
        vm.stopPrank();
    }

    function test_23_SettleRevertsAfterKillSwitchRevoke() public {
        bytes32 policyId = _createDefaultPolicy();
        vm.prank(payer);
        gate.revokePolicy(policyId);

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.PolicyRevoked.selector, policyId));
        gate.settleX402WithAllowance(policyId, keccak256("post-revoke"), merchant, CALL_AMOUNT);
    }

    function test_24_SettleRevertsAfterPolicyExpiry() public {
        bytes32 policyId = _createDefaultPolicy();
        vm.warp(defaultExpiry + 1);

        assertEq(gate.getRemainingBudget(policyId), 0);

        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(GateErrors.PolicyExpired.selector, policyId, defaultExpiry, block.timestamp)
        );
        gate.settleX402WithAllowance(policyId, keccak256("expired"), merchant, CALL_AMOUNT);
    }

    function test_25_SettleSucceedsAtExactExpiryBoundary() public {
        bytes32 policyId = _createDefaultPolicy();
        vm.warp(defaultExpiry);

        vm.prank(agent);
        gate.settleX402WithAllowance(policyId, keccak256("exact-expiry"), merchant, MAX_PER_CALL);
        assertEq(token.balanceOf(merchant), MAX_PER_CALL);
    }

    function test_26_SettleRevertsOnRequestReplay() public {
        bytes32 policyId = _createDefaultPolicy();
        bytes32 reqId = keccak256("replay-req");

        vm.startPrank(agent);
        gate.settleX402WithAllowance(policyId, reqId, merchant, CALL_AMOUNT);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.RequestAlreadySettled.selector, policyId, reqId));
        gate.settleX402WithAllowance(policyId, reqId, merchant, CALL_AMOUNT);
        vm.stopPrank();
    }

    function test_27_SettleRevertsForUnauthorizedAgent() public {
        bytes32 policyId = _createDefaultPolicy();

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.UnauthorizedAgent.selector, stranger, agent));
        gate.settleX402WithAllowance(policyId, keccak256("unauth"), merchant, CALL_AMOUNT);
    }

    function test_28_SettleRevertsOnMerchantMismatch() public {
        bytes32 policyId = _createDefaultPolicy();

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.MerchantMismatch.selector, wrongMerchant, merchant));
        gate.settleX402WithAllowance(policyId, keccak256("bad-merchant"), wrongMerchant, CALL_AMOUNT);
    }

    function test_29_SettleRevertsOnZeroAmount() public {
        bytes32 policyId = _createDefaultPolicy();

        vm.prank(agent);
        vm.expectRevert(GateErrors.ZeroAmount.selector);
        gate.settleX402WithAllowance(policyId, keccak256("zero"), merchant, 0);
    }

    function test_30_SettleRevertsOnNonexistentPolicy() public {
        bytes32 fakeId = keccak256("missing-policy");

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.PolicyNotFound.selector, fakeId));
        gate.settleX402WithAllowance(fakeId, keccak256("req"), merchant, CALL_AMOUNT);
    }

    function test_31_ReentrancyBlockedOnGaslessSettlement() public {
        ReentrantMaliciousToken malToken = new ReentrantMaliciousToken();
        AevumX402Gate malGate = new AevumX402Gate(address(malToken));
        malToken.mint(payer, 10_000_000);

        vm.startPrank(payer);
        malToken.approve(address(malGate), type(uint256).max);
        bytes32 policyId = malGate.createPolicy(agent, merchant, MAX_PER_CALL, TOTAL_CAP, defaultExpiry);
        vm.stopPrank();

        bytes32 req1 = keccak256("reenter-1");
        bytes32 req2 = keccak256("reenter-2");
        malToken.configureAttack(malGate, policyId, req2, merchant, CALL_AMOUNT);

        bytes32 authNonce = malGate.computeAuthNonce(policyId, req1, merchant, CALL_AMOUNT, defaultExpiry);

        vm.prank(agent);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        malGate.settleX402WithAuthorization(
            policyId,
            req1,
            merchant,
            CALL_AMOUNT,
            0,
            block.timestamp + 1 hours,
            authNonce,
            27,
            bytes32(uint256(1)),
            bytes32(uint256(2))
        );
    }

    function test_32_ReentrancyBlockedOnAllowanceSettlement() public {
        ReentrantMaliciousToken malToken = new ReentrantMaliciousToken();
        AevumX402Gate malGate = new AevumX402Gate(address(malToken));
        malToken.mint(payer, 10_000_000);

        vm.startPrank(payer);
        malToken.approve(address(malGate), type(uint256).max);
        bytes32 policyId = malGate.createPolicy(agent, merchant, MAX_PER_CALL, TOTAL_CAP, defaultExpiry);
        vm.stopPrank();

        malToken.configureAttack(malGate, policyId, keccak256("reenter-allow-2"), merchant, CALL_AMOUNT);

        vm.prank(agent);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        malGate.settleX402WithAllowance(policyId, keccak256("reenter-allow-1"), merchant, CALL_AMOUNT);
    }

    function test_33_SameRequestIdAllowedAcrossDifferentPolicies() public {
        bytes32 p1 = _createDefaultPolicy();
        bytes32 p2 = _createDefaultPolicy();
        bytes32 sharedReq = keccak256("shared-req-id");

        vm.startPrank(agent);
        gate.settleX402WithAllowance(p1, sharedReq, merchant, CALL_AMOUNT);
        gate.settleX402WithAllowance(p2, sharedReq, merchant, CALL_AMOUNT);
        vm.stopPrank();

        assertTrue(gate.isRequestSettled(p1, sharedReq));
        assertTrue(gate.isRequestSettled(p2, sharedReq));
        assertEq(token.balanceOf(merchant), CALL_AMOUNT * 2);
    }

    function testFuzz_34_AllowanceSettlementRespectsCaps(uint128 amount1, uint128 amount2) public {
        amount1 = uint128(bound(amount1, 1, MAX_PER_CALL));
        amount2 = uint128(bound(amount2, 1, MAX_PER_CALL));

        bytes32 policyId = _createDefaultPolicy();

        vm.startPrank(agent);
        gate.settleX402WithAllowance(policyId, keccak256("f-1"), merchant, amount1);
        gate.settleX402WithAllowance(policyId, keccak256("f-2"), merchant, amount2);
        vm.stopPrank();

        AevumX402Gate.Policy memory pol = gate.getPolicy(policyId);
        assertEq(pol.spentAmount, amount1 + amount2);
        assertLe(pol.spentAmount, pol.totalBudgetCap);
        assertEq(token.balanceOf(address(gate)), 0);
    }

    function testFuzz_35_GaslessEIP3009SettlementZeroBalanceRetained(uint128 amount, bytes32 reqId) public {
        amount = uint128(bound(amount, 1, MAX_PER_CALL));
        bytes32 policyId = _createDefaultPolicy();
        bytes32 authNonce = gate.computeAuthNonce(policyId, reqId, merchant, amount, defaultExpiry);
        uint256 validAfter = block.timestamp - 1;
        uint256 validBefore = block.timestamp + 1 hours;

        (uint8 v, bytes32 r, bytes32 s) = _signReceiveWithAuthorization(
            payerPk,
            payer,
            address(gate),
            amount,
            validAfter,
            validBefore,
            authNonce
        );

        vm.prank(agent);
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
        );

        assertEq(token.balanceOf(address(gate)), 0);
        assertEq(token.balanceOf(merchant), amount);
        assertTrue(gate.isRequestSettled(policyId, reqId));
    }

    function test_36_SettleX402WithAuthorizationRevertsOnWrongChainIdDomain() public {
        bytes32 policyId = _createDefaultPolicy();
        bytes32 reqId = keccak256("wrong-chain-req");
        bytes32 authNonce = gate.computeAuthNonce(policyId, reqId, merchant, CALL_AMOUNT, defaultExpiry);
        uint256 validAfter = block.timestamp - 1;
        uint256 validBefore = block.timestamp + 1 hours;

        uint8 v;
        bytes32 r;
        bytes32 s;
        {
            bytes32 wrongDomainSeparator = keccak256(
                abi.encode(
                    keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                    keccak256(bytes("tUSD8")),
                    keccak256(bytes("2")),
                    uint256(1),
                    address(token)
                )
            );
            bytes32 structHash = keccak256(
                abi.encode(
                    token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                    payer,
                    address(gate),
                    CALL_AMOUNT,
                    validAfter,
                    validBefore,
                    authNonce
                )
            );
            (v, r, s) = vm.sign(payerPk, keccak256(abi.encodePacked("\x19\x01", wrongDomainSeparator, structHash)));
        }

        vm.prank(agent);
        vm.expectRevert(MockTUSD8.InvalidSignature.selector);
        gate.settleX402WithAuthorization(
            policyId,
            reqId,
            merchant,
            CALL_AMOUNT,
            validAfter,
            validBefore,
            authNonce,
            v,
            r,
            s
        );
    }

    function test_37_SettleWithAllowanceRevertsOnInsufficientAllowance() public {
        bytes32 policyId = _createDefaultPolicy();
        vm.prank(payer);
        token.approve(address(gate), CALL_AMOUNT - 1);

        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(
                IERC20Errors.ERC20InsufficientAllowance.selector,
                address(gate),
                CALL_AMOUNT - 1,
                CALL_AMOUNT
            )
        );
        gate.settleX402WithAllowance(policyId, keccak256("low-allowance"), merchant, CALL_AMOUNT);
    }

    function test_38_CreatePolicyRevertsWhenMerchantIsGateSelf() public {
        vm.prank(payer);
        vm.expectRevert(GateErrors.InvalidPolicyParams.selector);
        gate.createPolicy(agent, address(gate), MAX_PER_CALL, TOTAL_CAP, defaultExpiry);
    }

    function test_39_DirectEIP3009FrontRunBlockedByReceiveWithAuthorizationCallerCheck() public {
        bytes32 policyId = _createDefaultPolicy();
        bytes32 reqId = keccak256("frontrun-req");
        bytes32 authNonce = gate.computeAuthNonce(policyId, reqId, merchant, CALL_AMOUNT, defaultExpiry);
        uint256 validAfter = block.timestamp - 1;
        uint256 validBefore = block.timestamp + 1 hours;

        (uint8 v, bytes32 r, bytes32 s) = _signReceiveWithAuthorization(
            payerPk,
            payer,
            address(gate),
            CALL_AMOUNT,
            validAfter,
            validBefore,
            authNonce
        );

        // Mempool attacker tries to front-run by calling receiveWithAuthorization directly on tUSD8
        vm.prank(stranger);
        vm.expectRevert(MockTUSD8.InvalidCaller.selector);
        token.receiveWithAuthorization(payer, address(gate), CALL_AMOUNT, validAfter, validBefore, authNonce, v, r, s);
    }

    function test_40_ReplayEIP3009AuthAcrossDifferentRequestReverts() public {
        bytes32 policyId = _createDefaultPolicy();
        bytes32 req1 = keccak256("order-1");
        bytes32 req2 = keccak256("order-2");
        bytes32 authNonce1 = gate.computeAuthNonce(policyId, req1, merchant, CALL_AMOUNT, defaultExpiry);
        bytes32 expectedNonce2 = gate.computeAuthNonce(policyId, req2, merchant, CALL_AMOUNT, defaultExpiry);
        uint256 validAfter = block.timestamp - 1;
        uint256 validBefore = block.timestamp + 1 hours;

        (uint8 v, bytes32 r, bytes32 s) = _signReceiveWithAuthorization(
            payerPk,
            payer,
            address(gate),
            CALL_AMOUNT,
            validAfter,
            validBefore,
            authNonce1
        );

        // Settle order-1 legitimately
        vm.prank(agent);
        gate.settleX402WithAuthorization(policyId, req1, merchant, CALL_AMOUNT, validAfter, validBefore, authNonce1, v, r, s);

        // Attempting to replay authNonce1 + signature on order-2 reverts with InvalidAuthNonce
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.InvalidAuthNonce.selector, authNonce1, expectedNonce2));
        gate.settleX402WithAuthorization(policyId, req2, merchant, CALL_AMOUNT, validAfter, validBefore, authNonce1, v, r, s);
    }

    function test_41_FrontRunGriefingWithOneWeiBlocked() public {
        bytes32 policyId = _createDefaultPolicy();
        bytes32 reqId = keccak256("victim-order-1");

        // 1) Unauthorized attacker attempts to grief order by settling 1 wei (0.000001 tUSD8) first
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.UnauthorizedAgent.selector, stranger, agent));
        gate.settleX402WithAllowance(policyId, reqId, merchant, 1);

        // 2) Even if agent tries to submit a payer signature signed for CALL_AMOUNT with amount=1 wei,
        //    authNonce binds exact amount and reverts with InvalidAuthNonce
        bytes32 authNonceFull = gate.computeAuthNonce(policyId, reqId, merchant, CALL_AMOUNT, defaultExpiry);
        bytes32 expectedNonceOneWei = gate.computeAuthNonce(policyId, reqId, merchant, 1, defaultExpiry);
        uint256 validAfter = block.timestamp - 1;
        uint256 validBefore = block.timestamp + 1 hours;

        (uint8 v, bytes32 r, bytes32 s) = _signReceiveWithAuthorization(
            payerPk,
            payer,
            address(gate),
            CALL_AMOUNT,
            validAfter,
            validBefore,
            authNonceFull
        );

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(GateErrors.InvalidAuthNonce.selector, authNonceFull, expectedNonceOneWei));
        gate.settleX402WithAuthorization(policyId, reqId, merchant, 1, validAfter, validBefore, authNonceFull, v, r, s);

        // Real settlement still succeeds cleanly for exact CALL_AMOUNT
        vm.prank(agent);
        gate.settleX402WithAuthorization(policyId, reqId, merchant, CALL_AMOUNT, validAfter, validBefore, authNonceFull, v, r, s);
        assertEq(token.balanceOf(merchant), CALL_AMOUNT);
        assertEq(token.balanceOf(address(gate)), 0);
    }
}
