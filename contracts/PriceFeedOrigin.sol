// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PriceFeedOrigin
/// @notice Origin-chain price feed emitter on Ethereum Sepolia watched by OmniGuardReactive on Reactive Lasna.
contract PriceFeedOrigin {
    address public immutable owner;
    uint256 public updateCount;

    mapping(address => uint256) public latestPriceE8;
    mapping(address => uint256) public latestTimestamp;

    event PriceUpdated(
        address indexed asset,
        uint256 priceE8,
        uint256 timestamp
    );

    error OnlyOwner();
    error InvalidPrice();

    constructor() {
        owner = msg.sender;
    }

    /// @notice Publish a new asset price (8 decimals, e.g. 2500_00000000 = $2,500.00).
    function publishPrice(address asset, uint256 priceE8) external {
        if (msg.sender != owner) revert OnlyOwner();
        if (priceE8 == 0) revert InvalidPrice();
        latestPriceE8[asset] = priceE8;
        latestTimestamp[asset] = block.timestamp;
        updateCount += 1;
        emit PriceUpdated(asset, priceE8, block.timestamp);
    }
}
