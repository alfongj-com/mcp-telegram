import { z } from "zod";
import {
  AccountAliasSchema,
  WorkerOperationSchema,
  WorkerSuccessSchema,
  type AccountAlias,
  type ClaimedJob,
  type Lease,
  type SafeJobFailure,
  type WorkerIdentity,
  type WorkerSuccess,
} from "./model.js";
import { WorkerError } from "./errors.js";

const MAX_RESPONSE_BYTES = 1_048_576;
const LeaseEpochSchema = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,18})$/)
  .refine((value) => BigInt(value) <= 9_223_372_036_854_775_807n);

const LeaseSchema = z
  .object({
    token: z.string().min(32).max(4_096).regex(/^[A-Za-z0-9._~-]+$/),
    epoch: LeaseEpochSchema,
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

const ClaimedJobSchema = z
  .object({
    leaseEpoch: LeaseEpochSchema,
    attempt: z.number().int().min(1).max(10),
    operation: WorkerOperationSchema,
  })
  .strict();

const PollSchema = z.object({ job: ClaimedJobSchema.nullable() }).strict();
const OkSchema = z.object({ ok: z.literal(true) }).strict();

export interface JobClient {
  acquireLease(identity: WorkerIdentity, signal: AbortSignal): Promise<Lease>;
  renewLease(identity: WorkerIdentity, lease: Lease, signal: AbortSignal): Promise<Lease>;
  poll(identity: WorkerIdentity, lease: Lease, signal: AbortSignal): Promise<ClaimedJob | null>;
  markExecuting(identity: WorkerIdentity, lease: Lease, job: ClaimedJob, signal: AbortSignal): Promise<void>;
  complete(
    identity: WorkerIdentity,
    lease: Lease,
    job: ClaimedJob,
    result: WorkerSuccess,
    signal: AbortSignal,
  ): Promise<void>;
  fail(
    identity: WorkerIdentity,
    lease: Lease,
    job: ClaimedJob,
    failure: SafeJobFailure,
    signal: AbortSignal,
  ): Promise<void>;
}

async function readBoundedJson(response: Response, signal: AbortSignal, deadline: number): Promise<unknown> {
  const declaredLength = response.headers.get("content-length");
  if (
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json" ||
    (declaredLength !== null && (!/^(?:0|[1-9]\d*)$/.test(declaredLength) || Number(declaredLength) > MAX_RESPONSE_BYTES))
  ) {
    void response.body?.cancel().catch(() => undefined);
    throw new WorkerError("UPSTREAM_PROTOCOL_ERROR");
  }
  if (signal.aborted || performance.now() >= deadline) {
    void response.body?.cancel().catch(() => undefined);
    throw new WorkerError("UPSTREAM_TIMEOUT", { retryable: true });
  }
  if (!response.body) return null;
  const reader = response.body.getReader();
  let onAbort: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new WorkerError("UPSTREAM_TIMEOUT", { retryable: true }));
    timer = setTimeout(onAbort, Math.max(0, deadline - performance.now()));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  // Fixed capacity bounds memory even for a million one-byte or empty chunks.
  const bytes = new Uint8Array(MAX_RESPONSE_BYTES);
  const read = async () => {
    let total = 0;
    const checkDeadline = () => {
      if (signal.aborted || performance.now() >= deadline) {
        throw new WorkerError("UPSTREAM_TIMEOUT", { retryable: true });
      }
    };
    for (;;) {
      checkDeadline();
      const { done, value } = await reader.read();
      // Already-resolved reads may starve the abort timer; check monotonic time.
      checkDeadline();
      if (done) break;
      if (!(value instanceof Uint8Array) || total + value.byteLength > MAX_RESPONSE_BYTES) {
        throw new WorkerError("UPSTREAM_PROTOCOL_ERROR");
      }
      bytes.set(value, total);
      total += value.byteLength;
    }
    if (declaredLength !== null && Number(declaredLength) !== total) {
      throw new WorkerError("UPSTREAM_PROTOCOL_ERROR");
    }
    try {
      // Reject malformed UTF-8; silent replacement could alter a signed payload.
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, total));
      return text ? JSON.parse(text) as unknown : null;
    } catch {
      throw new WorkerError("UPSTREAM_PROTOCOL_ERROR");
    }
  };
  try {
    return await Promise.race([read(), interrupted]);
  } catch (error) {
    // Do not await an untrusted stream's cancellation promise.
    void reader.cancel().catch(() => undefined);
    throw error instanceof WorkerError ? error : new WorkerError("UPSTREAM_PROTOCOL_ERROR");
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

function linkedTimeout(parent: AbortSignal, timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new WorkerError("UPSTREAM_TIMEOUT", { retryable: true })), timeoutMs);
  const onAbort = () => controller.abort(parent.reason);
  if (parent.aborted) onAbort();
  else parent.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timeout);
      parent.removeEventListener("abort", onAbort);
    },
  };
}

export class HttpsGatewayJobClient implements JobClient {
  constructor(
    private readonly options: Readonly<{
      account: AccountAlias;
      baseUrl: string;
      token: string;
      timeoutMs: number;
      fetchImpl?: typeof fetch;
    }>,
  ) {
    let url: URL;
    try {
      url = new URL(options.baseUrl);
    } catch {
      throw new WorkerError("CONFIG_INVALID");
    }
    if (
      !AccountAliasSchema.safeParse(options.account).success ||
      url.protocol !== "https:" ||
      url.username || url.password || url.search || url.hash ||
      !/^[A-Za-z0-9._~-]{32,4096}$/.test(options.token) ||
      !Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 60_000
    ) {
      throw new WorkerError("CONFIG_INVALID");
    }
  }

  private endpoint(path: string): string {
    const url = new URL(this.options.baseUrl);
    const base = url.pathname.replace(/\/$/, "");
    url.pathname = `${base}/api/internal/worker/${this.options.account}${path}`;
    return url.toString();
  }

  private async post<T>(path: string, body: unknown, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
    const deadline = performance.now() + this.options.timeoutMs;
    const timed = linkedTimeout(signal, this.options.timeoutMs);
    try {
      const response = await (this.options.fetchImpl ?? fetch)(this.endpoint(path), {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.token}`,
          "content-type": "application/json",
          accept: "application/json",
          "cache-control": "no-store",
          "x-telegram-worker-protocol": "1",
        },
        body: JSON.stringify(body),
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: timed.signal,
      });
      if (!response.ok) {
        // Never consume or surface an error body; it may contain reflected job data.
        void response.body?.cancel().catch(() => undefined);
        if (response.status === 401 || response.status === 403) throw new WorkerError("AUTHENTICATION_FAILED");
        if (response.status === 409) throw new WorkerError("LEASE_LOST");
        if (response.status === 429) throw new WorkerError("RATE_LIMITED", { retryable: true });
        throw new WorkerError(response.status >= 500 ? "UPSTREAM_TIMEOUT" : "UPSTREAM_PROTOCOL_ERROR", {
          retryable: response.status >= 500,
        });
      }
      const parsed = schema.safeParse(await readBoundedJson(response, timed.signal, deadline));
      if (!parsed.success) throw new WorkerError("UPSTREAM_PROTOCOL_ERROR", { cause: parsed.error });
      return parsed.data;
    } catch (error) {
      if (error instanceof WorkerError) throw error;
      if (timed.signal.aborted) throw new WorkerError("UPSTREAM_TIMEOUT", { retryable: true, cause: error });
      throw new WorkerError("UPSTREAM_TIMEOUT", { retryable: true, cause: error });
    } finally {
      timed.cleanup();
    }
  }

  private binding(identity: WorkerIdentity, lease: Lease): Record<string, unknown> {
    this.assertIdentity(identity);
    return {
      installationId: identity.installationId,
      instanceId: identity.instanceId,
      leaseToken: lease.token,
      leaseEpoch: lease.epoch,
    };
  }

  private assertIdentity(identity: WorkerIdentity): void {
    if (identity.account !== this.options.account) throw new WorkerError("ACCOUNT_MISMATCH");
  }

  private assertJob(identity: WorkerIdentity, lease: Lease, job: ClaimedJob): void {
    this.assertIdentity(identity);
    if (job.operation.account !== this.options.account) throw new WorkerError("ACCOUNT_MISMATCH");
    if (job.leaseEpoch !== lease.epoch) throw new WorkerError("LEASE_LOST");
  }

  acquireLease(identity: WorkerIdentity, signal: AbortSignal): Promise<Lease> {
    this.assertIdentity(identity);
    return this.post(
      "/lease",
      {
        installationId: identity.installationId,
        instanceId: identity.instanceId,
        expectedTelegramUserId: identity.expectedTelegramUserId,
        workerVersion: identity.workerVersion,
      },
      LeaseSchema,
      signal,
    );
  }

  renewLease(identity: WorkerIdentity, lease: Lease, signal: AbortSignal): Promise<Lease> {
    return this.post("/lease/heartbeat", this.binding(identity, lease), LeaseSchema, signal);
  }

  async poll(identity: WorkerIdentity, lease: Lease, signal: AbortSignal): Promise<ClaimedJob | null> {
    const response = await this.post("/jobs/poll", this.binding(identity, lease), PollSchema, signal);
    return response.job;
  }

  async markExecuting(
    identity: WorkerIdentity,
    lease: Lease,
    job: ClaimedJob,
    signal: AbortSignal,
  ): Promise<void> {
    this.assertJob(identity, lease, job);
    await this.post(
      `/jobs/${encodeURIComponent(job.operation.jobId)}/start`,
      { ...this.binding(identity, lease), attempt: job.attempt },
      OkSchema,
      signal,
    );
  }

  async complete(
    identity: WorkerIdentity,
    lease: Lease,
    job: ClaimedJob,
    result: WorkerSuccess,
    signal: AbortSignal,
  ): Promise<void> {
    this.assertJob(identity, lease, job);
    const parsed = WorkerSuccessSchema.safeParse(result);
    if (
      !parsed.success ||
      result.jobId !== job.operation.jobId ||
      result.requestId !== job.operation.requestId ||
      result.account !== job.operation.account ||
      result.operation !== job.operation.operation
    ) {
      throw new WorkerError("JOB_INVALID");
    }
    await this.post(
      `/jobs/${encodeURIComponent(job.operation.jobId)}/complete`,
      { ...this.binding(identity, lease), attempt: job.attempt, result: parsed.data },
      OkSchema,
      signal,
    );
  }

  async fail(
    identity: WorkerIdentity,
    lease: Lease,
    job: ClaimedJob,
    failure: SafeJobFailure,
    signal: AbortSignal,
  ): Promise<void> {
    this.assertJob(identity, lease, job);
    await this.post(
      `/jobs/${encodeURIComponent(job.operation.jobId)}/fail`,
      { ...this.binding(identity, lease), attempt: job.attempt, failure },
      OkSchema,
      signal,
    );
  }
}
