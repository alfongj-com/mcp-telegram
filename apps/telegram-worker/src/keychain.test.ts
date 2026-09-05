import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkerError } from "./errors.js";
import { MacKeychainSecretSource } from "./keychain.js";

const records: Record<string, string> = {
  "api-hash": "a".repeat(32),
  session: "1".repeat(120),
  "worker-token": "worker-token-".repeat(4),
  "approval-receipt-key": Buffer.alloc(32, 7).toString("base64url"),
};

test("Keychain is read-only, account-bound, and never places secrets in process arguments", async () => {
  const seen: string[][] = [];
  const source = new MacKeychainSecretSource(async (args) => {
    seen.push([...args]);
    return records[args[4]!.replace("com.example.personal.", "")]!;
  });
  const secrets = await source.load("personal", "com.example");
  assert.equal(secrets.workerToken, records["worker-token"]);
  assert.equal(secrets.approvalReceiptSecret.byteLength, 32);
  assert.equal(seen.length, 4);
  for (const args of seen) {
    assert.equal(args[0], "find-generic-password");
    assert.equal(args[2], "personal");
    assert.match(args[4]!, /^com\.example\.personal\./);
    assert.equal(args.at(-1), "-w");
    for (const value of Object.values(records)) assert.ok(!args.includes(value));
  }
});

test("malformed, noncanonical, and header-unsafe secrets fail closed", async () => {
  for (const [kind, value] of [
    ["worker-token", "x".repeat(32) + "\0"],
    ["worker-token", "x".repeat(32) + "\r\n"],
    ["api-hash", "not a Telegram hash"],
    ["session", "invalid session"],
    ["approval-receipt-key", "A".repeat(42) + "B"],
  ]) {
    const source = new MacKeychainSecretSource(async (args) => {
      const key = args[4]!.replace("com.example.work.", "");
      return key === kind ? value! : records[key]!;
    });
    await assert.rejects(source.load("work", "com.example"), (error) => error instanceof WorkerError && error.code === "CONFIG_INVALID");
  }
});

test("invalid account and service selectors are rejected before invoking Keychain", async () => {
  let invoked = false;
  const source = new MacKeychainSecretSource(async () => {
    invoked = true;
    return "";
  });
  await assert.rejects(source.load("work", "invalid selector\n"));
  await assert.rejects(source.load("invalid" as never, "com.example"));
  assert.equal(invoked, false);
});
