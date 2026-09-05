import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { AccountCipher, parseStorageKey, StorageError } from "../src/storage/crypto";

describe("account-bound encrypted storage", () => {
  const id = randomUUID();
  const key = randomBytes(32);
  const work = new AccountCipher("work", key);

  it("roundtrips bounded data with a fresh nonce and no visible message text", () => {
    const payload = { text: "private message 🌍", peer: "user:123" };
    const first = work.seal("proposal", id, payload);
    const second = work.seal("proposal", id, payload);
    assert.notEqual(first, second);
    assert(!first.includes("private"));
    assert.deepEqual(work.open("proposal", id, first), payload);
  });

  it("cannot transplant a ciphertext between accounts, purposes, records or keys", () => {
    const sealed = work.seal("proposal", id, { text: "secret" });
    for (const call of [
      () => new AccountCipher("personal", key).open("proposal", id, sealed),
      () => new AccountCipher("work", randomBytes(32)).open("proposal", id, sealed),
      () => work.open("result", id, sealed),
      () => work.open("proposal", randomUUID(), sealed),
    ]) assert.throws(call, StorageError);
  });

  it("rejects altered, truncated, noncanonical, and oversized ciphertext without leaking errors", () => {
    const sealed = work.seal("request", id, { text: "sensitive-canary" });
    const bytes = Buffer.from(sealed.slice(3), "base64url");
    bytes[28] = bytes[28]! ^ 1;
    for (const input of [`v1.${bytes.toString("base64url")}`, sealed + "=", sealed.slice(0, -1), "v2.abc", "x".repeat(1_500_000)]) {
      assert.throws(() => work.open("request", id, input), (error: unknown) => {
        assert(error instanceof StorageError);
        assert.equal(error.cause, undefined);
        assert.doesNotMatch(error.message, /sensitive-canary/);
        return true;
      });
    }
    assert.throws(() => work.seal("request", id, "x".repeat(1_048_576)), StorageError);
  });

  it("hashes identities with account and role separation", () => {
    const value = "owner@example.test";
    assert.equal(work.identityHash("subject", value), work.identityHash("subject", value));
    assert.notEqual(work.identityHash("subject", value), work.identityHash("client", value));
    assert.notEqual(work.identityHash("subject", value), new AccountCipher("personal", key).identityHash("subject", value));
  });

  it("only accepts canonical exact 256-bit keys", () => {
    assert.deepEqual(parseStorageKey(key.toString("base64url")), key);
    for (const bad of [undefined, "", key.toString("base64url") + "=", "short", "a".repeat(44), "-".repeat(43)]) {
      assert.throws(() => parseStorageKey(bad), StorageError);
    }
  });
});
