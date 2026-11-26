// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface ISystemContractOmni {
    struct CallbackConfiguration_V_1_0 {
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

    function subscribe(
        uint256 chainId,
        address contractAddress,
        uint256 topic0,
        uint256 topic1,
        uint256 topic2,
        uint256 topic3
    ) external;

    function requestCallbackV_1_0(
        CallbackConfiguration_V_1_0 memory config
    ) external;
}

/// @title OmniGuardReactive
/// @notice Set-It-and-Forget-It personal stop-loss sentinel deployed on Reactive Lasna (Omni).
/// @dev Subscribes to PriceUpdated(address,uint256,uint256) on Ethereum Sepolia and triggers
///      VaultGuardCallback.executeEmergencyProtect via SYSTEM.requestCallbackV_1_0() when price <= stopLossPriceE8.
contract OmniGuardReactive {
    struct LogRecord {
        uint256 chainId;
        address contractAddress;
        uint256 topic0;
        uint256 topic1;
        uint256 topic2;
        uint256 topic3;
        bytes data;
        uint256 blockNumber;
        uint256 opCode;
        uint256 blockHash;
        uint256 txHash;
        uint256 logIndex;
    }

    address public constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    uint256 public constant REACTIVE_IGNORE =
        0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
    uint64 public constant CALLBACK_GAS_LIMIT = 1_000_000;

    address public immutable owner;
    uint256 public immutable originChainId;
    address public immutable originContract;
    uint256 public immutable destinationChainId;
    address public immutable callbackRecipient;
    uint256 public immutable priceUpdatedTopic0;

    uint256 public stopLossPriceE8;
    uint256 public cooldownSeconds;
    uint256 public lastTriggerTimestamp;
    uint256 public eventsObserved;
    uint256 public callbacksRequested;
    bool public armed;

    event GuardTriggered(
        address indexed asset,
        uint256 priceE8,
        uint256 originTimestamp,
        uint256 callbacksRequested
    );
    event GuardRearmed(uint256 newStopLossPriceE8, uint256 cooldownSeconds);
    event SystemFeePaid(uint256 amount);

    error OnlySystem();
    error OnlyOwner();
    error FeeTransferFailed();

    constructor(
        uint256 originChainId_,
        address originContract_,
        uint256 destinationChainId_,
        address callbackRecipient_,
        uint256 priceUpdatedTopic0_,
        uint256 stopLossPriceE8_,
        uint256 cooldownSeconds_
    ) payable {
        owner = msg.sender;
        originChainId = originChainId_;
        originContract = originContract_;
        destinationChainId = destinationChainId_;
        callbackRecipient = callbackRecipient_;
        priceUpdatedTopic0 = priceUpdatedTopic0_;
        stopLossPriceE8 = stopLossPriceE8_;
        cooldownSeconds = cooldownSeconds_;
        armed = true;

        ISystemContractOmni(SYSTEM_ADDR).subscribe(
            originChainId_,
            originContract_,
            priceUpdatedTopic0_,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE
        );
    }

    receive() external payable {}

    /// @notice Reactive Omni AbstractPayer fee settlement hook invoked by SYSTEM.
    function pay(uint256 amount) external {
        if (msg.sender != SYSTEM_ADDR) revert OnlySystem();
        (bool ok, ) = payable(SYSTEM_ADDR).call{value: amount}("");
        if (!ok) revert FeeTransferFailed();
        emit SystemFeePaid(amount);
    }

    /// @notice Reactive Omni entry point invoked by SYSTEM (0x8888...8888) on matching origin logs.
    function react(LogRecord memory log_) external {
        if (msg.sender != SYSTEM_ADDR) revert OnlySystem();
        eventsObserved += 1;

        // Check topic0 and opCode == 2 (LOG2: topic0 + indexed asset)
        if (log_.topic0 != priceUpdatedTopic0 || log_.opCode != 2) {
            return;
        }

        address asset = address(uint160(log_.topic1));
        (uint256 priceE8, uint256 originTs) = abi.decode(log_.data, (uint256, uint256));

        if (!armed) {
            return;
        }
        // Timestamp-based cooldown (safe across fast-block L2s and Omni)
        if (lastTriggerTimestamp != 0 && originTs < lastTriggerTimestamp + cooldownSeconds) {
            return;
        }
        if (priceE8 > stopLossPriceE8) {
            return;
        }

        armed = false;
        lastTriggerTimestamp = originTs;
        callbacksRequested += 1;

        bytes memory payload = abi.encodeWithSignature(
            "executeEmergencyProtect(address,address,uint256,uint256)",
            address(0),
            asset,
            priceE8,
            originTs
        );

        ISystemContractOmni(SYSTEM_ADDR).requestCallbackV_1_0(
            ISystemContractOmni.CallbackConfiguration_V_1_0({
                chainId: destinationChainId,
                recipient: callbackRecipient,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: payload
            })
        );

        emit GuardTriggered(asset, priceE8, originTs, callbacksRequested);
    }

    /// @notice Re-arm the personal guard with an updated stop-loss threshold.
    function rearm(uint256 newStopLossPriceE8_, uint256 cooldownSeconds_) external {
        if (msg.sender != owner) revert OnlyOwner();
        stopLossPriceE8 = newStopLossPriceE8_;
        cooldownSeconds = cooldownSeconds_;
        armed = true;
        emit GuardRearmed(newStopLossPriceE8_, cooldownSeconds_);
    }
}
