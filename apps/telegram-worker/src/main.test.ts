import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkerError } from "./errors.js";
import { MacKeychainSecretSource } from "./keychain.js";
import { main } from "./main.js";

test("real-account activation is unconditionally blocked before config, Keychain, or network", async () => {
  const originalLoad = MacKeychainSecretSource.prototype.load;
  let keychainRead = false;
  MacKeychainSecretSource.prototype.load = async () => {
    keychainRead = true;
    throw new Error("Keychain must never be called in this checkpoint");
  };
  try {
    for (const env of [{}, { MCP_TELEGRAM_ENABLE_WORKER: "true", NODE_ENV: "production" }]) {
      await assert.rejects(main(["--account=work"], env),
        (error) => error instanceof WorkerError && error.code === "ACTIVATION_BLOCKED");
    }
    assert.equal(keychainRead, false);
  } finally {
    MacKeychainSecretSource.prototype.load = originalLoad;
  }
});
