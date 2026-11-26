const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const solc = require("solc");

test("all 3 OmniVaultGuard Solidity contracts compile cleanly with zero errors", () => {
  const dir = path.join(__dirname, "..", "contracts");
  const sources = {};
  for (const file of ["PriceFeedOrigin.sol", "VaultGuardCallback.sol", "OmniGuardReactive.sol"]) {
    sources[file] = { content: fs.readFileSync(path.join(dir, file), "utf8") };
  }
  const output = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: "Solidity",
        sources,
        settings: {
          optimizer: { enabled: true, runs: 200 },
          evmVersion: "paris",
          outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } }
        }
      })
    )
  );
  const fatal = (output.errors || []).filter((e) => e.severity === "error");
  assert.equal(fatal.length, 0, fatal.map((e) => e.formattedMessage).join("\n"));
  assert.ok(output.contracts["PriceFeedOrigin.sol"].PriceFeedOrigin.evm.bytecode.object.length > 100);
  assert.ok(output.contracts["VaultGuardCallback.sol"].VaultGuardCallback.evm.bytecode.object.length > 100);
  assert.ok(output.contracts["OmniGuardReactive.sol"].OmniGuardReactive.evm.bytecode.object.length > 100);
});

test("deployment.json records a verified full end-to-end cross-chain callback loop", () => {
  const dep = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployment.json"), "utf8"));
  assert.equal(dep.fullLoopVerified, true);
  assert.equal(dep.verifiedState.vaultSafeMode, true);
  assert.equal(dep.verifiedState.vaultProtectionCount, 1);
  assert.equal(dep.verifiedState.eventsObserved, 2);
  assert.equal(dep.verifiedState.callbacksRequested, 1);
  assert.match(dep.transactions.destinationCallbackTx, /^0x[0-9a-f]{64}$/i);
});
