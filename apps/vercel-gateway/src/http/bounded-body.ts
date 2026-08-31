export class BodyReadError extends Error {
  constructor(readonly code: "too_large" | "timeout" | "aborted" | "invalid") {
    super("Body could not be read within its limits");
    this.name = "BodyReadError";
  }
}

/** Bound memory and elapsed time, even when the peer never closes its stream. */
export async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  options: { maxBytes: number; timeoutMs: number; signal?: AbortSignal },
): Promise<Uint8Array<ArrayBuffer>> {
  if (options.signal?.aborted) {
    void body?.cancel().catch(() => {});
    throw new BodyReadError("aborted");
  }
  if (!body) return new Uint8Array(0);

  const reader = body.getReader();
  const deadline = performance.now() + options.timeoutMs;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => reject(new BodyReadError("timeout")), options.timeoutMs);
    onAbort = () => reject(new BodyReadError("aborted"));
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
  });

  const read = async (): Promise<Uint8Array<ArrayBuffer>> => {
    // A fixed buffer also bounds overhead from many tiny/empty chunks.
    const bytes = new Uint8Array(options.maxBytes);
    let size = 0;
    while (true) {
      if (options.signal?.aborted) throw new BodyReadError("aborted");
      if (performance.now() >= deadline) throw new BodyReadError("timeout");
      const { done, value } = await reader.read();
      // Resolved reads can starve timers; enforce the same monotonic deadline here.
      if (options.signal?.aborted) throw new BodyReadError("aborted");
      if (performance.now() >= deadline) throw new BodyReadError("timeout");
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new BodyReadError("invalid");
      if (size + value.byteLength > options.maxBytes) throw new BodyReadError("too_large");
      if (value.byteLength === 0) continue;
      bytes.set(value, size);
      size += value.byteLength;
    }
    return bytes.subarray(0, size);
  };

  try {
    return await Promise.race([read(), interrupted]);
  } catch (error) {
    // Do not await cancellation: an adversarial underlying source may not settle it.
    void reader.cancel().catch(() => {});
    throw error instanceof BodyReadError ? error : new BodyReadError("invalid");
  } finally {
    clearTimeout(timeout);
    if (onAbort) options.signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}
