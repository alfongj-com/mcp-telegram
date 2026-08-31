import type { AccountSingletonLock } from "./singleton-lock.js";
import { dispatchOperation } from "./dispatcher.js";
import { safeFailure, WorkerError } from "./errors.js";
import type { JobClient } from "./gateway-job-client.js";
import type { SafeLogger } from "./logger.js";
import type { AccountAlias, ClaimedJob, Lease, WorkerIdentity } from "./model.js";
import type { TelegramV1Port } from "./telegram-port.js";

type WorkerRuntime = { jobs: JobClient; telegram: TelegramV1Port; approvalReceiptSecret: Uint8Array };

export type WorkerRunnerOptions = Readonly<{
  account: AccountAlias;
  installationId: string;
  instanceId: string;
  expectedTelegramUserId: string;
  workerVersion: string;
  pollIntervalMs: number;
  maxPollBackoffMs: number;
  heartbeatIntervalMs: number;
  leaseFailureGraceMs: number;
  telegramCallTimeoutMs: number;
}>;

export interface SingletonLockPort {
  acquire(instanceId: string): Promise<void>;
  release(): Promise<void>;
}

function abortableWait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

function fatalWorkerError(error: unknown): boolean {
  return (
    error instanceof WorkerError &&
    (error.code === "AUTHENTICATION_FAILED" ||
      error.code === "LEASE_LOST" ||
      error.code === "ACCOUNT_MISMATCH" ||
      error.code === "UPSTREAM_PROTOCOL_ERROR" ||
      error.code === "TELEGRAM_UNAVAILABLE" ||
      error.code === "SEND_OUTCOME_UNKNOWN")
  );
}

export class TelegramWorkerRunner {
  constructor(
    private readonly options: WorkerRunnerOptions,
    private readonly lock: SingletonLockPort,
    private readonly runtimeFactory: () => Promise<WorkerRuntime>,
    private readonly logger: SafeLogger,
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
    private readonly monotonicNow: () => number = () => performance.now(),
  ) {}

  private identity(): WorkerIdentity {
    return {
      account: this.options.account,
      installationId: this.options.installationId,
      instanceId: this.options.instanceId,
      expectedTelegramUserId: this.options.expectedTelegramUserId,
      workerVersion: this.options.workerVersion,
    };
  }

  private assertJobBoundary(job: ClaimedJob, lease: Lease): void {
    if (job.operation.account !== this.options.account) throw new WorkerError("ACCOUNT_MISMATCH");
    if (job.leaseEpoch !== lease.epoch) throw new WorkerError("LEASE_LOST");
    if (Date.parse(job.operation.deadlineAt) <= this.now()) throw new WorkerError("JOB_EXPIRED");
    this.assertLeaseFresh(lease);
  }

  private async boundedTelegramCall<T>(
    telegram: TelegramV1Port,
    kind: "read" | "send",
    call: () => Promise<T>,
    absoluteDeadlineMs: number,
  ): Promise<T> {
    const budgetMs = Math.min(this.options.telegramCallTimeoutMs, absoluteDeadlineMs - this.now());
    if (budgetMs <= 0) throw new WorkerError(kind === "send" ? "JOB_EXPIRED" : "LEASE_LOST");
    const callPromise = Promise.resolve().then(call);
    const timeoutMarker = Symbol("telegram-timeout");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof timeoutMarker>((resolve) => {
      timer = setTimeout(() => resolve(timeoutMarker), budgetMs);
    });
    try {
      const outcome = await Promise.race([callPromise, timeout]);
      if (outcome !== timeoutMarker) return outcome;

      // Destroy the transport, then wait for the original operation to settle.
      // If the transport never settles after destroy, retain the singleton forever;
      // releasing it could allow a second owner while the first send still runs.
      await telegram.disconnect();
      await callPromise.catch(() => undefined);
      throw new WorkerError(kind === "send" ? "SEND_OUTCOME_UNKNOWN" : "TELEGRAM_UNAVAILABLE", {
        retryable: kind === "read",
        outcomeUnknown: kind === "send",
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private assertLeaseFresh(lease: Lease): void {
    const expiresAt = Date.parse(lease.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt - this.now() <= this.options.leaseFailureGraceMs) {
      throw new WorkerError("LEASE_LOST");
    }
  }

  private async executeJob(
    runtime: WorkerRuntime,
    identity: WorkerIdentity,
    lease: Lease,
    job: ClaimedJob,
    signal: AbortSignal,
    currentLease: () => Lease,
  ): Promise<void> {
    this.assertJobBoundary(job, lease);
    const fields = { account: this.options.account, instanceId: this.options.instanceId, jobId: job.operation.jobId };
    await runtime.jobs.markExecuting(identity, lease, job, signal);
    if (signal.aborted) throw new WorkerError("LEASE_LOST");
    this.assertJobBoundary(job, currentLease());
    let result;
    try {
      result = await this.boundedTelegramCall(
        runtime.telegram,
        job.operation.operation === "approved_send" ? "send" : "read",
        () => {
          if (signal.aborted) throw new WorkerError("LEASE_LOST");
          this.assertJobBoundary(job, currentLease());
          return dispatchOperation(
            this.options.account,
            job.operation,
            runtime.telegram,
            runtime.approvalReceiptSecret,
            () => {
              if (signal.aborted) throw new WorkerError("LEASE_LOST");
              const freshLease = currentLease();
              if (freshLease.epoch !== job.leaseEpoch) throw new WorkerError("LEASE_LOST");
              this.assertLeaseFresh(freshLease);
              if (Date.parse(job.operation.deadlineAt) <= this.now()) throw new WorkerError("JOB_EXPIRED");
            },
            () => new Date(this.now()),
          );
        },
        Math.min(
          Date.parse(job.operation.deadlineAt),
          Date.parse(lease.expiresAt) - this.options.leaseFailureGraceMs,
        ),
      );
    } catch (error) {
      const failure = safeFailure(error);
      this.logger.warn("job_failed", { ...fields, code: failure.code, attempt: job.attempt });
      if (fatalWorkerError(error)) {
        // Reporting is best effort on a terminal Telegram/lease boundary. A
        // gateway timeout here must never mask the original fatal and leave the
        // disconnected worker polling for more jobs.
        try {
          await runtime.jobs.fail(identity, lease, job, failure, signal);
        } catch (reportError) {
          this.logger.warn("job_failure_report_failed", {
            ...fields,
            code: safeFailure(reportError).code,
            attempt: job.attempt,
          });
        }
        throw error;
      }
      await runtime.jobs.fail(identity, lease, job, failure, signal);
      return;
    }

    // Completion is deliberately outside the failure block. If Telegram sent a
    // message but the completion request fails, reporting it as a normal failure
    // could cause a fresh send. The gateway retains `executing`; recovery reuses
    // the exact persisted random_id or resolves to an unknown outcome.
    await runtime.jobs.complete(identity, lease, job, result, signal);
    this.logger.info("job_completed", fields);
  }

  private async pollLoop(
    runtime: WorkerRuntime,
    identity: WorkerIdentity,
    currentLease: () => Lease,
    pollSignal: AbortSignal,
    transitionSignal: AbortSignal,
  ): Promise<void> {
    let backoff = this.options.pollIntervalMs;
    while (!pollSignal.aborted) {
      try {
        const lease = currentLease();
        const job = await runtime.jobs.poll(identity, lease, pollSignal);
        if (pollSignal.aborted) return;
        if (job) await this.executeJob(runtime, identity, lease, job, transitionSignal, currentLease);
        backoff = this.options.pollIntervalMs;
        if (!job) {
          const jitter = Math.floor(this.options.pollIntervalMs * 0.25 * this.random());
          await abortableWait(this.options.pollIntervalMs + jitter, pollSignal);
        }
      } catch (error) {
        if (pollSignal.aborted) return;
        if (fatalWorkerError(error)) throw error;
        const failure = safeFailure(error);
        this.logger.warn("poll_failed", {
          account: this.options.account,
          instanceId: this.options.instanceId,
          code: failure.code,
          waitMs: backoff,
        });
        await abortableWait(backoff, pollSignal);
        backoff = Math.min(this.options.maxPollBackoffMs, backoff * 2);
      }
    }
  }

  async run(externalSignal: AbortSignal): Promise<void> {
    const identity = this.identity();
    let runtime: WorkerRuntime | undefined;
    let lockHeld = false;
    let heartbeat: Promise<void> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const pollController = new AbortController();
    const transitionController = new AbortController();
    const onExternalAbort = () => pollController.abort(externalSignal.reason);
    if (externalSignal.aborted) onExternalAbort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });

    try {
      await this.lock.acquire(this.options.instanceId);
      lockHeld = true;
      runtime = await this.runtimeFactory();
      let lease = await runtime.jobs.acquireLease(identity, externalSignal);
      this.assertLeaseFresh(lease);
      let lastHeartbeat = this.monotonicNow();
      let fatalReject: (error: unknown) => void = () => {};
      const fatal = new Promise<never>((_resolve, reject) => {
        fatalReject = reject;
      });
      // Heartbeat starts before Telegram connect completes. Attach a rejection
      // observer immediately so an early lease loss cannot become an unhandled
      // rejection before the main race is installed below.
      void fatal.catch(() => {});

      const loseLease = async (error: unknown) => {
        if (transitionController.signal.aborted) return;
        transitionController.abort(error);
        pollController.abort(error);
        fatalReject(error);
        await runtime?.telegram.disconnect();
      };

      const leaseRemainingMs = () =>
        Math.min(
          Date.parse(lease.expiresAt) - this.now() - this.options.leaseFailureGraceMs,
          this.options.leaseFailureGraceMs - (this.monotonicNow() - lastHeartbeat),
        );
      const currentLease = () => {
        if (transitionController.signal.aborted || leaseRemainingMs() <= 0) throw new WorkerError("LEASE_LOST");
        return lease;
      };
      const armWatchdog = () => {
        if (watchdog) clearTimeout(watchdog);
        if (transitionController.signal.aborted) return;
        watchdog = setTimeout(() => {
          if (transitionController.signal.aborted) return;
          if (leaseRemainingMs() <= 0) {
            // This timer is independent of the heartbeat HTTP request. A hung
            // renewal cannot keep Telegram alive past the safe lease window.
            void loseLease(new WorkerError("LEASE_LOST")).catch(() => {
              // The same failed disconnect is awaited in final cleanup; keep
              // its rejection observed here without releasing the singleton.
            });
          } else {
            armWatchdog();
          }
        }, Math.max(1, leaseRemainingMs()));
      };
      armWatchdog();

      heartbeat = (async () => {
        while (!transitionController.signal.aborted) {
          await abortableWait(this.options.heartbeatIntervalMs, transitionController.signal);
          if (transitionController.signal.aborted) return;
          try {
            const renewed = await runtime?.jobs.renewLease(identity, lease, transitionController.signal);
            if (!renewed || renewed.epoch !== lease.epoch) throw new WorkerError("LEASE_LOST");
            this.assertLeaseFresh(renewed);
            lease = renewed;
            lastHeartbeat = this.monotonicNow();
            armWatchdog();
          } catch (error) {
            if (transitionController.signal.aborted) return;
            if (fatalWorkerError(error) || this.monotonicNow() - lastHeartbeat >= this.options.leaseFailureGraceMs) {
              await loseLease(error instanceof WorkerError ? error : new WorkerError("LEASE_LOST", { cause: error }));
              return;
            }
            this.logger.warn("heartbeat_failed", {
              account: this.options.account,
              instanceId: this.options.instanceId,
              code: safeFailure(error).code,
            });
          }
        }
      })();
      // Cleanup later awaits this promise. Observe early failures while connect
      // or getMe is still pending, so they cannot become unhandled rejections.
      void heartbeat.catch(() => {});

      const leaseSafeDeadline = Date.parse(lease.expiresAt) - this.options.leaseFailureGraceMs;
      await this.boundedTelegramCall(runtime.telegram, "read", () => runtime!.telegram.connect(), leaseSafeDeadline);
      const me = await this.boundedTelegramCall(runtime.telegram, "read", () => runtime!.telegram.getMe(), leaseSafeDeadline);
      if (me.id !== this.options.expectedTelegramUserId) throw new WorkerError("ACCOUNT_MISMATCH");
      this.logger.info("worker_ready", { account: this.options.account, instanceId: this.options.instanceId });

      const polling = this.pollLoop(runtime, identity, currentLease, pollController.signal, transitionController.signal);
      try {
        await Promise.race([
          polling,
          fatal,
        ]);
      } finally {
        transitionController.abort();
        pollController.abort();
        await heartbeat;
        // Do not release the local singleton while a Telegram operation remains
        // in flight. Calls are deadline-bounded above and disconnect on timeout.
        await polling.catch(() => {});
      }
    } finally {
      externalSignal.removeEventListener("abort", onExternalAbort);
      if (watchdog) clearTimeout(watchdog);
      transitionController.abort();
      pollController.abort();
      if (heartbeat) await heartbeat;
      if (runtime) await runtime.telegram.disconnect();
      if (lockHeld) await this.lock.release();
      this.logger.info("worker_stopped", { account: this.options.account, instanceId: this.options.instanceId });
    }
  }
}

export function asSingletonLock(lock: AccountSingletonLock): SingletonLockPort {
  return lock;
}
