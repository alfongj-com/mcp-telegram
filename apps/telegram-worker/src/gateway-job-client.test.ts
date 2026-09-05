import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { WorkerError } from "./errors.js";
import { HttpsGatewayJobClient } from "./gateway-job-client.js";
import type { WorkerIdentity } from "./model.js";

const identity: WorkerIdentity = {
  account: "work",
  installationId: "mac-work",
  instanceId: randomUUID(),
  expectedTelegramUserId: "123",
  workerVersion: "0.1.0",
};

test("gateway client binds account in path and bearer only in header", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const client = new HttpsGatewayJobClient({
    account: "work",
    baseUrl: "https://example.test/base",
    token: "x".repeat(48),
    timeoutMs: 1_000,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenInit = init;
      return new Response(
        JSON.stringify({ token: "lease-token-abcdefghijklmnopqrstuvwxyz012345", epoch: "7", expiresAt: "2026-08-30T12:00:30Z" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const lease = await client.acquireLease(identity, new AbortController().signal);
  assert.equal(lease.epoch, "7");
  assert.equal(seenUrl, "https://example.test/base/api/internal/worker/work/lease");
  assert.doesNotMatch(seenUrl, /xxx|Bearer|token/i);
  assert.equal((seenInit?.headers as Record<string, string>).authorization, `Bearer ${"x".repeat(48)}`);
  assert.equal(seenInit?.redirect, "error");
});

test("gateway client maps auth failures without consuming reflected bodies", async () => {
  const secret = "do-not-surface-this";
  const client = new HttpsGatewayJobClient({
    account: "work",
    baseUrl: "https://example.test",
    token: "x".repeat(48),
    timeoutMs: 1_000,
    fetchImpl: async () => new Response(secret, { status: 401 }),
  });
  await assert.rejects(
    client.acquireLease(identity, new AbortController().signal),
    (error) => error instanceof WorkerError && error.code === "AUTHENTICATION_FAILED" && !error.message.includes(secret),
  );
});

test("gateway client rejects oversized successful responses", async () => {
  const client = new HttpsGatewayJobClient({
    account: "work",
    baseUrl: "https://example.test",
    token: "x".repeat(48),
    timeoutMs: 1_000,
    fetchImpl: async () => new Response("x".repeat(1_048_577), { status: 200, headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(
    client.acquireLease(identity, new AbortController().signal),
    (error) => error instanceof WorkerError && error.code === "UPSTREAM_PROTOCOL_ERROR",
  );
});

test("lease epochs remain exact decimal strings and reject signed-64 overflow", async () => {
  const makeClient = (epoch: string) =>
    new HttpsGatewayJobClient({
      account: "work",
      baseUrl: "https://example.test",
      token: "x".repeat(48),
      timeoutMs: 1_000,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ token: "lease-token-abcdefghijklmnopqrstuvwxyz012345", epoch, expiresAt: "2026-08-30T12:00:30Z" }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
  const maximum = await makeClient("9223372036854775807").acquireLease(identity, new AbortController().signal);
  assert.equal(maximum.epoch, "9223372036854775807");
  await assert.rejects(
    makeClient("9223372036854775808").acquireLease(identity, new AbortController().signal),
    (error) => error instanceof WorkerError && error.code === "UPSTREAM_PROTOCOL_ERROR",
  );
});

test("gateway client refuses cross-account identities and unsafe origins before network I/O", async () => {
  let fetched = false;
  const makeClient = (baseUrl = "https://example.test") => new HttpsGatewayJobClient({
    account: "work",
    baseUrl,
    token: "x".repeat(48),
    timeoutMs: 1_000,
    fetchImpl: async () => { fetched = true; return new Response(null); },
  });
  for (const url of ["http://example.test", "https://user:pass@example.test", "https://example.test/?token=x", "https://example.test/#fragment"]) {
    assert.throws(() => makeClient(url), (error) => error instanceof WorkerError && error.code === "CONFIG_INVALID");
  }
  assert.throws(() => makeClient().acquireLease({ ...identity, account: "personal" }, new AbortController().signal),
    (error) => error instanceof WorkerError && error.code === "ACCOUNT_MISMATCH");
  assert.equal(fetched, false);
});

test("gateway body timeout cancels an indefinitely streaming successful response", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  const client = new HttpsGatewayJobClient({
    account: "work",
    baseUrl: "https://example.test",
    token: "x".repeat(48),
    timeoutMs: 10,
    fetchImpl: async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(client.acquireLease(identity, new AbortController().signal),
    (error) => error instanceof WorkerError && error.code === "UPSTREAM_TIMEOUT");
  assert.equal(cancelled, true);
});

test("gateway rejects declared oversized bodies without reading and cancels error bodies", async () => {
  for (const status of [200, 401, 403, 409, 429, 500]) {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    const client = new HttpsGatewayJobClient({
      account: "work",
      baseUrl: "https://example.test",
      token: "x".repeat(48),
      timeoutMs: 1_000,
      fetchImpl: async () => new Response(body, { status, headers: { "content-type": "application/json", "content-length": "1048577" } }),
    });
    await assert.rejects(client.acquireLease(identity, new AbortController().signal), (error) => error instanceof WorkerError);
    assert.equal(cancelled, true);
  }
});

test("gateway body deadline survives empty chunks that starve timers", async () => {
  let cancelled = false;
  let pulls = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (++pulls > 2) { controller.close(); return; }
      // A finite busy period makes the old timer-only reader miss its deadline
      // without leaving a runaway stream if the regression returns.
      const until = performance.now() + 20;
      while (performance.now() < until) {}
      controller.enqueue(new Uint8Array());
      controller.enqueue(new Uint8Array([123, 125]));
    },
    cancel() { cancelled = true; return new Promise<void>(() => {}); },
  });
  const client = new HttpsGatewayJobClient({
    account: "work", baseUrl: "https://example.test", token: "x".repeat(48), timeoutMs: 10,
    fetchImpl: async () => new Response(body, { headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(client.acquireLease(identity, new AbortController().signal),
    (error) => error instanceof WorkerError && error.code === "UPSTREAM_TIMEOUT");
  assert.equal(cancelled, true);
});

test("gateway reassembles tiny chunks and rejects dishonest lengths and malformed UTF-8", async () => {
  const encoded = new TextEncoder().encode(JSON.stringify({
    token: "lease-token-abcdefghijklmnopqrstuvwxyz012345", epoch: "7", expiresAt: "2026-08-30T12:00:30Z",
  }));
  const run = (bytes: Uint8Array, declaredLength = bytes.byteLength) => {
    let offset = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset < bytes.length) controller.enqueue(bytes.subarray(offset, ++offset));
        else controller.close();
      },
    });
    return new HttpsGatewayJobClient({
      account: "work", baseUrl: "https://example.test", token: "x".repeat(48), timeoutMs: 1_000,
      fetchImpl: async () => new Response(body, { headers: {
        "content-type": "application/json", "content-length": String(declaredLength),
      } }),
    }).acquireLease(identity, new AbortController().signal);
  };
  assert.equal((await run(encoded)).epoch, "7");
  await assert.rejects(run(encoded, encoded.length + 1),
    (error) => error instanceof WorkerError && error.code === "UPSTREAM_PROTOCOL_ERROR");
  const invalidUtf8 = new Uint8Array(encoded);
  invalidUtf8[15] = 0xff;
  await assert.rejects(run(invalidUtf8),
    (error) => error instanceof WorkerError && error.code === "UPSTREAM_PROTOCOL_ERROR");
});
