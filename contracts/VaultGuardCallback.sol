// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title VaultGuardCallback
/// @notice Destination-chain personal DeFi vault on Ethereum Sepolia protected by Reactive Omni callbacks.
/// @dev Strictly authenticates both the Reactive Callback Proxy (msg.sender) and the Reactive contract address
///      injected into the first argument (reactiveSender) by the proxy.
contract VaultGuardCallback {
    address public immutable owner;
    address public immutable callbackProxy;
    address public immutable authorizedReactive;

    bool public safeMode;
    uint32 public protectionCount;
    uint64 public lastOriginTimestamp;
    uint64 public lastCallbackTimestamp;
    uint64 public lastLatencySeconds;
    address public lastTriggeredAsset;
    uint256 public lastTriggerPriceE8;

    event VaultProtected(
        address indexed reactiveSender,
        address indexed asset,
        uint256 triggerPriceE8,
        uint256 originTimestamp,
        uint256 callbackTimestamp,
        uint256 latencySeconds
    );
    event VaultRearmed(address indexed owner, uint256 timestamp);
    event CallbackFeePaid(address indexed serviceProvider, uint256 amount);

    error OnlyOwner();
    error OnlyCallbackProxy();
    error UnauthorizedReactiveSender(address sender);
    error FeeTransferFailed();

    constructor(address callbackProxy_, address authorizedReactive_) payable {
        owner = msg.sender;
        callbackProxy = callbackProxy_;
        authorizedReactive = authorizedReactive_;
    }

    receive() external payable {}

    /// @notice Reactive Omni AbstractPayer fee settlement hook invoked by the Callback Proxy.
    function pay(uint256 amount) external {
        if (msg.sender != callbackProxy) revert OnlyCallbackProxy();
        (bool ok, ) = payable(callbackProxy).call{value: amount}("");
        if (!ok) revert FeeTransferFailed();
        emit CallbackFeePaid(callbackProxy, amount);
    }

    /// @notice Invoked automatically by Reactive Omni Callback Proxy when stop-loss threshold breaches.
    /// @param reactiveSender Overwritten by the Callback Proxy with the originating Reactive contract address.
    function executeEmergencyProtect(
        address reactiveSender,
        address asset,
        uint256 triggerPriceE8,
        uint256 originTimestamp
    ) external {
        if (msg.sender != callbackProxy) revert OnlyCallbackProxy();
        if (reactiveSender != authorizedReactive) {
            revert UnauthorizedReactiveSender(reactiveSender);
        }

        safeMode = true;
        protectionCount += 1;
        lastTriggeredAsset = asset;
        lastTriggerPriceE8 = triggerPriceE8;
        uint64 originTs64 = uint64(originTimestamp);
        uint64 cbTs64 = uint64(block.timestamp);
        uint64 lat64 = cbTs64 >= originTs64 ? cbTs64 - originTs64 : 0;
        lastOriginTimestamp = originTs64;
        lastCallbackTimestamp = cbTs64;
        lastLatencySeconds = lat64;

        emit VaultProtected(
            reactiveSender,
            asset,
            triggerPriceE8,
            originTimestamp,
            block.timestamp,
            lat64
        );
    }

    /// @notice Allows the vault owner to exit safeMode once market conditions stabilize.
    function rearmVault() external {
        if (msg.sender != owner) revert OnlyOwner();
        safeMode = false;
        emit VaultRearmed(owner, block.timestamp);
    }
}
