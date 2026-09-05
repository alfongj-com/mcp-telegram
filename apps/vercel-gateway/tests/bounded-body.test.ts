import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BodyReadError, readBoundedBody } from "../src/http/bounded-body";

describe("bounded streaming reads", () => {
  it("preserves a body split across chunks", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3]));
        controller.close();
      },
    });
    assert.deepEqual(await readBoundedBody(body, { maxBytes: 3, timeoutMs: 100 }), new Uint8Array([1, 2, 3]));
  });

  it("cancels an over-limit stream without waiting for EOF or cancel completion", { timeout: 1_000 }, async () => {
    let canceled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(4)); },
      cancel() { canceled = true; return new Promise<void>(() => {}); },
    });
    await assert.rejects(readBoundedBody(body, { maxBytes: 3, timeoutMs: 100 }),
      (error: unknown) => error instanceof BodyReadError && error.code === "too_large");
    assert.equal(canceled, true);
  });

  it("uses an absolute deadline and cancels stalled reads", { timeout: 1_000 }, async () => {
    let canceled = false;
    const body = new ReadableStream<Uint8Array>({ cancel() { canceled = true; } });
    await assert.rejects(readBoundedBody(body, { maxBytes: 3, timeoutMs: 10 }),
      (error: unknown) => error instanceof BodyReadError && error.code === "timeout");
    assert.equal(canceled, true);
  });

  it("honors both prior and in-flight aborts", async () => {
    await assert.rejects(readBoundedBody(null, { maxBytes: 3, timeoutMs: 100, signal: AbortSignal.abort() }),
      (error: unknown) => error instanceof BodyReadError && error.code === "aborted");
    let canceled = false;
    const controller = new AbortController();
    const body = new ReadableStream<Uint8Array>({ cancel() { canceled = true; } });
    const reading = readBoundedBody(body, { maxBytes: 3, timeoutMs: 100, signal: controller.signal });
    controller.abort();
    await assert.rejects(reading, (error: unknown) => error instanceof BodyReadError && error.code === "aborted");
    assert.equal(canceled, true);
  });

  it("cancels an already-aborted nonempty body before reading", async () => {
    let canceled = false;
    const body = new ReadableStream<Uint8Array>({ cancel() { canceled = true; } });
    await assert.rejects(readBoundedBody(body, { maxBytes: 3, timeoutMs: 100, signal: AbortSignal.abort() }),
      (error: unknown) => error instanceof BodyReadError && error.code === "aborted");
    assert.equal(canceled, true);
  });

  it("bounds empty-chunk overhead and enforces deadlines when microtasks starve timers", { timeout: 1_000 }, async () => {
    let canceled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(0)); },
      cancel() { canceled = true; },
    });
    await assert.rejects(readBoundedBody(body, { maxBytes: 3, timeoutMs: 10 }),
      (error: unknown) => error instanceof BodyReadError && error.code === "timeout");
    assert.equal(canceled, true);
  });
});
