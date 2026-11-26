const fs = require("fs");
const path = require("path");
const solc = require("solc");
const { ethers } = require("ethers");

const SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";
const LASNA_RPC = "https://lasna-rpc.rnk.dev/";
const SEPOLIA_CHAIN_ID = 11155111;
const SEPOLIA_CALLBACK_PROXY = "0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4";
const LASNA_SYSTEM = "0x8888888888888888888888888888888888888888";

function loadEnv() {
  const raw = fs.readFileSync(path.join(__dirname, "..", ".env"), "utf8");
  return Object.fromEntries(
    raw
      .trim()
      .split("\n")
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => l.split("="))
  );
}

function compileContracts() {
  const dir = path.join(__dirname, "..", "contracts");
  const sources = {};
  for (const file of ["PriceFeedOrigin.sol", "VaultGuardCallback.sol", "OmniGuardReactive.sol"]) {
    sources[file] = { content: fs.readFileSync(path.join(dir, file), "utf8") };
  }
  const input = {
    language: "Solidity",
    sources,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "paris",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } }
    }
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  if (output.errors) {
    const fatal = output.errors.filter((e) => e.severity === "error");
    if (fatal.length) {
      console.error(fatal.map((e) => e.formattedMessage).join("\n"));
      process.exit(1);
    }
  }
  return {
    PriceFeedOrigin: output.contracts["PriceFeedOrigin.sol"].PriceFeedOrigin,
    VaultGuardCallback: output.contracts["VaultGuardCallback.sol"].VaultGuardCallback,
    OmniGuardReactive: output.contracts["OmniGuardReactive.sol"].OmniGuardReactive
  };
}

async function main() {
  const env = loadEnv();
  const compiled = compileContracts();
  console.log("COMPILED_OK: PriceFeedOrigin, VaultGuardCallback, OmniGuardReactive");

  const sepProv = new ethers.JsonRpcProvider(SEPOLIA_RPC);
  const lasnaProv = new ethers.JsonRpcProvider(LASNA_RPC);
  const sepWallet = new ethers.Wallet(env.DEPLOYER_PRIVATE_KEY, sepProv);
  const lasnaWallet = new ethers.Wallet(env.DEPLOYER_PRIVATE_KEY, lasnaProv);

  console.log("DEPLOYER:", sepWallet.address);
  console.log("SEPOLIA_BAL:", ethers.formatEther(await sepProv.getBalance(sepWallet.address)));
  console.log("LASNA_BAL:", ethers.formatEther(await lasnaProv.getBalance(lasnaWallet.address)));

  // 1. Predict deterministic Reactive Contract address on Lasna before deploying Callback on Sepolia
  const lasnaNonce = await lasnaProv.getTransactionCount(lasnaWallet.address);
  const predictedReactiveAddr = ethers.getCreateAddress({
    from: lasnaWallet.address,
    nonce: lasnaNonce
  });
  console.log("PREDICTED_REACTIVE_ADDR:", predictedReactiveAddr, "(lasnaNonce=", lasnaNonce, ")");

  // 2. Deploy PriceFeedOrigin on Ethereum Sepolia
  const OriginFactory = new ethers.ContractFactory(
    compiled.PriceFeedOrigin.abi,
    compiled.PriceFeedOrigin.evm.bytecode.object,
    sepWallet
  );
  const origin = await OriginFactory.deploy();
  const originDeployTx = origin.deploymentTransaction().hash;
  await origin.waitForDeployment();
  const originAddr = await origin.getAddress();
  console.log("ORIGIN_DEPLOYED:", originAddr, "tx:", originDeployTx);

  // 3. Deploy VaultGuardCallback on Ethereum Sepolia (funded with 0.008 ETH for callback fees)
  const CallbackFactory = new ethers.ContractFactory(
    compiled.VaultGuardCallback.abi,
    compiled.VaultGuardCallback.evm.bytecode.object,
    sepWallet
  );
  const callback = await CallbackFactory.deploy(SEPOLIA_CALLBACK_PROXY, predictedReactiveAddr, {
    value: ethers.parseEther("0.008")
  });
  const callbackDeployTx = callback.deploymentTransaction().hash;
  await callback.waitForDeployment();
  const callbackAddr = await callback.getAddress();
  console.log("CALLBACK_DEPLOYED:", callbackAddr, "tx:", callbackDeployTx);

  // Deposit 0.004 ETH reserves for VaultGuardCallback at the Sepolia Callback Proxy (if depositTo exists)
  let proxyDepositTx = null;
  try {
    const proxy = new ethers.Contract(
      SEPOLIA_CALLBACK_PROXY,
      ["function depositTo(address receiver) external payable"],
      sepWallet
    );
    const dtx = await proxy.depositTo(callbackAddr, { value: ethers.parseEther("0.004") });
    await dtx.wait(1);
    proxyDepositTx = dtx.hash;
    console.log("SEPOLIA_PROXY_DEPOSIT_TX:", proxyDepositTx);
  } catch (e) {
    console.log("SEPOLIA_PROXY_DEPOSIT_SKIP:", e.shortMessage || e.message);
  }

  // 4. Deploy OmniGuardReactive on Reactive Lasna (funded with 1.0 lREACT, stopLoss = $2,500.00 = 2500_00000000)
  const priceUpdatedTopic0 = ethers.id("PriceUpdated(address,uint256,uint256)");
  const STOP_LOSS_E8 = 2500n * 100000000n;
  const COOLDOWN_S = 30n;

  const ReactiveFactory = new ethers.ContractFactory(
    compiled.OmniGuardReactive.abi,
    compiled.OmniGuardReactive.evm.bytecode.object,
    lasnaWallet
  );
  const reactive = await ReactiveFactory.deploy(
    SEPOLIA_CHAIN_ID,
    originAddr,
    SEPOLIA_CHAIN_ID,
    callbackAddr,
    priceUpdatedTopic0,
    STOP_LOSS_E8,
    COOLDOWN_S,
    { value: ethers.parseEther("1.0") }
  );
  const reactiveDeployTx = reactive.deploymentTransaction().hash;
  await reactive.waitForDeployment();
  const reactiveAddr = await reactive.getAddress();
  console.log("REACTIVE_DEPLOYED:", reactiveAddr, "tx:", reactiveDeployTx);
  if (reactiveAddr.toLowerCase() !== predictedReactiveAddr.toLowerCase()) {
    throw new Error(`Address mismatch: expected ${predictedReactiveAddr}, got ${reactiveAddr}`);
  }

  // Deposit 0.5 lREACT reserves at Reactive SYSTEM so react() runs immediately
  let systemDepositTx = null;
  try {
    const sys = new ethers.Contract(
      LASNA_SYSTEM,
      ["function depositTo(address receiver) external payable"],
      lasnaWallet
    );
    const stx = await sys.depositTo(reactiveAddr, { value: ethers.parseEther("0.5") });
    await stx.wait(1);
    systemDepositTx = stx.hash;
    console.log("LASNA_SYSTEM_DEPOSIT_TX:", systemDepositTx);
  } catch (e) {
    console.log("LASNA_SYSTEM_DEPOSIT_SKIP:", e.shortMessage || e.message);
  }

  // 5. Trigger Event #1: Normal price ($2,850.00 > $2,500.00 stop-loss -> should observe, NOT trigger)
  const WETH_ASSET = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
  const tx1 = await origin.publishPrice(WETH_ASSET, 2850n * 100000000n);
  await tx1.wait(1);
  console.log("TX1_SAFE_PRICE ($2850):", tx1.hash);

  // 6. Trigger Event #2: Crash price ($2,380.00 <= $2,500.00 stop-loss -> MUST trigger OmniGuardReactive -> Callback!)
  const tx2 = await origin.publishPrice(WETH_ASSET, 2380n * 100000000n);
  await tx2.wait(1);
  console.log("TX2_BREACH_PRICE ($2380):", tx2.hash);

  // 7. Poll Reactive Lasna & Sepolia VaultGuardCallback for up to 75 seconds to confirm full cross-chain loop!
  let protectedDone = false;
  let finalState = {};
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const [obs, cbReq, armed, safeMode, pCount, lat] = await Promise.all([
      reactive.eventsObserved(),
      reactive.callbacksRequested(),
      reactive.armed(),
      callback.safeMode(),
      callback.protectionCount(),
      callback.lastLatencySeconds()
    ]);
    finalState = {
      eventsObserved: Number(obs),
      callbacksRequested: Number(cbReq),
      reactiveArmed: armed,
      vaultSafeMode: safeMode,
      vaultProtectionCount: Number(pCount),
      callbackLatencySeconds: Number(lat)
    };
    console.log(`POLL #${i + 1}:`, JSON.stringify(finalState));
    if (safeMode && Number(pCount) >= 1) {
      protectedDone = true;
      break;
    }
  }

  // Query VaultProtected event log to capture the EXACT destination callback transaction hash!
  let callbackTxHash = null;
  if (protectedDone) {
    const latestBlock = await sepProv.getBlockNumber();
    const logs = await callback.queryFilter(callback.filters.VaultProtected(), Math.max(0, latestBlock - 50), latestBlock);
    if (logs.length > 0) {
      callbackTxHash = logs[logs.length - 1].transactionHash;
      console.log("DESTINATION_CALLBACK_TX:", callbackTxHash);
    }
  }

  const deployment = {
    network: {
      originChain: "Ethereum Sepolia (11155111)",
      reactiveChain: "Reactive Lasna Omni (5318007)",
      sepoliaCallbackProxy: SEPOLIA_CALLBACK_PROXY,
      lasnaSystemContract: LASNA_SYSTEM
    },
    deployer: sepWallet.address,
    contracts: {
      PriceFeedOrigin: originAddr,
      VaultGuardCallback: callbackAddr,
      OmniGuardReactive: reactiveAddr
    },
    transactions: {
      originDeployTx,
      callbackDeployTx,
      proxyDepositTx,
      reactiveDeployTx,
      systemDepositTx,
      safePriceTx: tx1.hash,
      breachPriceTx: tx2.hash,
      destinationCallbackTx: callbackTxHash
    },
    verifiedState: finalState,
    fullLoopVerified: protectedDone,
    timestamp: new Date().toISOString()
  };

  fs.writeFileSync(path.join(__dirname, "..", "deployment.json"), JSON.stringify(deployment, null, 2));
  console.log("SAVED deployment.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
