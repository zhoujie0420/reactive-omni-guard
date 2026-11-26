# OmniVaultGuard

> **Reactive Omni Buildathon — Track: Set It and Forget It**
> A trustless, zero-server personal DeFi stop-loss & drawdown circuit breaker powered by **Reactive Omni** (`SYSTEM = 0x8888888888888888888888888888888888888888`), executing full cross-chain protection from **Ethereum Sepolia → Reactive Lasna Omni → Ethereum Sepolia Callback Proxy** in **12 seconds (1 Sepolia block)**.

- **Live On-Chain Status Dashboard**: `https://zhoujie0420.github.io/reactive-omni-guard/`
- **GitHub Repository**: `https://github.com/zhoujie0420/reactive-omni-guard`

---

## Personal Problem Solved
DeFi users holding collateral or managing personal vaults face 24/7 market volatility. Running an off-chain keeper bot on a VPS requires continuous maintenance, private-key custody on a server, and monthly hosting bills. **OmniVaultGuard** moves the entire stop-loss monitor on-chain using Reactive Omni: once deployed and armed with a stop-loss threshold and timestamp cooldown, it runs autonomously with zero off-chain infrastructure.

---

## Architecture (Reactive Omni Native)

1. **`contracts/PriceFeedOrigin.sol` (Ethereum Sepolia — Chain ID `11155111`)**
   - Emits `PriceUpdated(address indexed asset, uint256 priceE8, uint256 timestamp)`.
2. **`contracts/OmniGuardReactive.sol` (Reactive Lasna Omni — Chain ID `5318007`)**
   - Subscribes to `PriceUpdated` at deployment via `ISystemContractOmni(0x8888...8888).subscribe(...)`.
   - Validates `log_.topic0`, `log_.opCode == 2`, `armed == true`, timestamp-based cooldown (`cooldownSeconds`), and `priceE8 <= stopLossPriceE8`.
   - When breached, disarms itself and calls `SYSTEM.requestCallbackV_1_0(...)` with `CALLBACK_GAS_LIMIT = 1_000_000` and `address(0)` in the first payload slot for Reactive Proxy sender injection.
   - Implements `pay(uint256)` for Reactive Omni fee settlement.
3. **`contracts/VaultGuardCallback.sol` (Ethereum Sepolia — Callback Proxy `0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4`)**
   - Strictly authenticates **both** `msg.sender == callbackProxy` and `reactiveSender == authorizedReactive` (deterministically pre-computed before deployment via `CREATE` nonce).
   - Packs protection metadata into compact storage slots for low gas execution, flips `safeMode = true`, records end-to-end latency (`block.timestamp - originTimestamp`), emits `VaultProtected(...)`, and implements `pay(uint256)` for Callback Proxy fee settlement.

---

## Deployed Contracts & Verified Live Transactions

| Component | Network | Address / Hash |
|---|---|---|
| **PriceFeedOrigin** | Ethereum Sepolia (`11155111`) | [`0x82593E130C710946b0D065eCc385b302234Bc24A`](https://sepolia.etherscan.io/address/0x82593E130C710946b0D065eCc385b302234Bc24A) |
| **OmniGuardReactive** | Reactive Lasna Omni (`5318007`) | [`0x34dE44f0244432d1E6650138a78EB9F1D4C3874A`](https://lasna.reactscan.net/address/0x34dE44f0244432d1E6650138a78EB9F1D4C3874A) |
| **VaultGuardCallback** | Ethereum Sepolia (`11155111`) | [`0xCd7B8F5ae35A690BD2E5F81662B4fd41C613C3e0`](https://sepolia.etherscan.io/address/0xCd7B8F5ae35A690BD2E5F81662B4fd41C613C3e0) |
| **1. Safe Price ($2,820 > $2,500 — Ignored)** | Ethereum Sepolia | [`0xcd76aada29c28a4f32d2996b25f7be1d526e58864d8e93998e677967a2f256fd`](https://sepolia.etherscan.io/tx/0xcd76aada29c28a4f32d2996b25f7be1d526e58864d8e93998e677967a2f256fd) |
| **2. Breach Price ($2,350 ≤ $2,500 — Triggers)** | Ethereum Sepolia | [`0xe26c73c33d13892a23187527c6b01714e0804fc67875b76a3d7ff3c0f4cad4d7`](https://sepolia.etherscan.io/tx/0xe26c73c33d13892a23187527c6b01714e0804fc67875b76a3d7ff3c0f4cad4d7) |
| **3. Autonomous Callback (`VaultProtected`, 12s latency!)** | Ethereum Sepolia | [`0x9f15a0f6770bbaec17ddffe2f21de77358a7c110ad3d825a3e180912c212e87c`](https://sepolia.etherscan.io/tx/0x9f15a0f6770bbaec17ddffe2f21de77358a7c110ad3d825a3e180912c212e87c) |

### Live Verified On-Chain State (`deployment.json`)
- `eventsObserved`: `2` (observed both `$2,820` safe price and `$2,350` breach price)
- `callbacksRequested`: `1` (ignored `$2,820`, triggered only on `$2,350`)
- `vaultSafeMode`: `true`
- `vaultProtectionCount`: `1`
- `lastTriggerPriceUSD`: `$2,350`
- `callbackLatencySeconds`: **`12` seconds** (single Sepolia block!)

---

## Reproducing Locally

```bash
npm install
node --test tests/compile.test.js

# To deploy your own instance:
# 1. Create .env with DEPLOYER_ADDRESS and DEPLOYER_PRIVATE_KEY (funded on Sepolia & Lasna)
# 2. Run:
node scripts/deploy_and_run.js
```

## License
MIT License © 2026 Jie Zhou
