// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {AevumX402Gate} from "../src/AevumX402Gate.sol";

contract DeployAevumX402Gate is Script {
    address internal constant DEFAULT_AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    function run() external returns (AevumX402Gate gate) {
        address tokenAddress = vm.envOr("TUSD8_ADDRESS", DEFAULT_AEVUM_TUSD8);

        vm.startBroadcast();
        gate = new AevumX402Gate(tokenAddress);
        vm.stopBroadcast();

        console2.log("AevumX402Gate deployed at:", address(gate));
        console2.log("Bound tUSD8 token:", tokenAddress);
    }
}
