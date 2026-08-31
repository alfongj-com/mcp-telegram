import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  computeApprovalReceiptHmacSha256,
  computeApprovedSendPayloadSha256,
  type WorkerOperation,
  type WorkerSuccess,
} from "@alfongj/telegram-hosted-contracts";
import { WorkerError } from "./errors.js";
import type { JobClient } from "./gateway-job-client.js";
import type { SafeLogger } from "./logger.js";
import type { ClaimedJob, Lease, SafeJobFailure, WorkerIdentity } from "./model.js";
import type { TelegramV1Port } from "./telegram-port.js";
import { TelegramWorkerRunner, type SingletonLockPort } from "./worker.js";

const lease: Lease = { token: "lease", epoch: "3", expiresAt: "2026-08-30T12:10:00Z" };
const runtimeSecret = Buffer.alloc(32, 9);

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function within<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`test timeout: ${label}`)), 1_000);
  });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

class MockLock implements SingletonLockPort {
  acquired = 0;
  released = 0;
  async acquire(): Promise<void> {
    this.acquired += 1;
  }
  async release(): Promise<void> {
    this.released += 1;
  }
}

class MockTelegram implements TelegramV1Port {
  connected = 0;
  disconnected = 0;
  listCalls = 0;
  constructor(readonly me = "123") {}
  async connect() {
    this.connected += 1;
  }
  async disconnect() {
    this.disconnected += 1;
  }
  async getMe() {
    return { id: this.me };
  }
  async listChats() {
    this.listCalls += 1;
    return { chats: [] };
  }
  async getChat(input: { peer: "user:1" }) {
    return { chat: { peer: input.peer, kind: "direct" as const, title: "x", isMember: true, untrustedExternalContent: true as const } };
  }
  async listChatMembers() {
    return { members: [] };
  }
  async listMessages() {
    return { messages: [] };
  }
  async searchMessages() {
    return { messages: [] };
  }
  async getMessage(input: { peer: "user:1"; messageId: number }) {
    return {
      message: {
        peer: input.peer,
        messageId: input.messageId,
        sentAt: "2026-08-30T12:00:00Z",
        outgoing: false,
        untrustedExternalContent: true as const,
      },
    };
  }
  async sendApprovedText(
    _input: Parameters<TelegramV1Port["sendApprovedText"]>[0],
    beforeDispatch: () => void,
  ) {
    beforeDispatch();
    return { messageId: 1 };
  }
}

class MockJobs implements JobClient {
  renewError?: unknown;
  failError?: unknown;
  nextJob: ClaimedJob | null = null;
  pollEntered?: () => void;
  completed: WorkerSuccess[] = [];
  failed: SafeJobFailure[] = [];
  failedEntered?: () => void;
  started = 0;
  pollCalls = 0;
  async acquireLease(_identity: WorkerIdentity, _signal: AbortSignal) {
    return lease;
  }
  async renewLease(_identity: WorkerIdentity, _lease: Lease, _signal: AbortSignal) {
    if (this.renewError) throw this.renewError;
    return lease;
  }
  async poll(_identity: WorkerIdentity, _lease: Lease, signal: AbortSignal): Promise<ClaimedJob | null> {
    this.pollCalls += 1;
    if (this.nextJob) {
      const job = this.nextJob;
      this.nextJob = null;
      return job;
    }
    this.pollEntered?.();
    return new Promise((resolve) => {
      if (signal.aborted) resolve(null);
      else signal.addEventListener("abort", () => resolve(null), { once: true });
    });
  }
  async markExecuting() {
    this.started += 1;
  }
  async complete(
    _identity: WorkerIdentity,
    _lease: Lease,
    _job: ClaimedJob,
    result: WorkerSuccess,
  ) {
    this.completed.push(result);
  }
  async fail(
    _identity: WorkerIdentity,
    _lease: Lease,
    _job: ClaimedJob,
    failure: SafeJobFailure,
  ) {
    this.failed.push(failure);
    this.failedEntered?.();
    if (this.failError) throw this.failError;
  }
}

const logger: SafeLogger = { info() {}, warn() {}, error() {} };

function options() {
  return {
    account: "work" as const,
    installationId: "mac-work",
    instanceId: randomUUID(),
    expectedTelegramUserId: "123",
    workerVersion: "0.1.0",
    pollIntervalMs: 5,
    maxPollBackoffMs: 20,
    heartbeatIntervalMs: 5,
    leaseFailureGraceMs: 10,
    telegramCallTimeoutMs: 50,
  };
}

function operation(account: "work" | "personal"): WorkerOperation {
  return {
    jobId: randomUUID(),
    requestId: randomUUID(),
    account,
    deadlineAt: "2026-08-30T12:05:00Z",
    operation: "list_chats",
    input: { limit: 5 },
  };
}

function approvedSendOperation(): WorkerOperation {
  const signed = {
    account: "work" as const,
    kind: "send" as const,
    actionId: randomUUID(),
    approvalId: randomUUID(),
    requesterSubjectSha256: "1".repeat(64),
    oauthClientIdSha256: "2".repeat(64),
    approverSubjectSha256: "3".repeat(64),
    peer: "user:123" as const,
    text: "approved text",
    telegramRandomId: "9223372036854775806",
    approvedAt: "2026-08-30T11:59:30.000Z",
    expiresAt: "2026-08-30T12:05:00.000Z",
  };
  return {
    jobId: randomUUID(),
    requestId: randomUUID(),
    account: "work",
    deadlineAt: signed.expiresAt,
    operation: "approved_send",
    input: {
      kind: signed.kind,
      actionId: signed.actionId,
      approvalId: signed.approvalId,
      requesterSubjectSha256: signed.requesterSubjectSha256,
      oauthClientIdSha256: signed.oauthClientIdSha256,
      approverSubjectSha256: signed.approverSubjectSha256,
      peer: signed.peer,
      text: signed.text,
      telegramRandomId: signed.telegramRandomId,
      approvedAt: signed.approvedAt,
      expiresAt: signed.expiresAt,
      payloadSha256: computeApprovedSendPayloadSha256(signed),
      approvalReceiptHmacSha256: computeApprovalReceiptHmacSha256(signed, runtimeSecret),
    },
  };
}

test("expected getMe mismatch disconnects and releases before polling", async () => {
  const lock = new MockLock();
  const telegram = new MockTelegram("999");
  const jobs = new MockJobs();
  const runner = new TelegramWorkerRunner(
    options(),
    lock,
    async () => ({ telegram, jobs, approvalReceiptSecret: runtimeSecret }),
    logger,
    () => Date.parse("2026-08-30T12:00:00Z"),
  );
  await assert.rejects(
    runner.run(new AbortController().signal),
    (error) => error instanceof WorkerError && error.code === "ACCOUNT_MISMATCH",
  );
  assert.equal(jobs.started, 0);
  assert.equal(telegram.disconnected, 1);
  assert.equal(lock.released, 1);
});

test("cross-account claimed job is fatal before Telegram dispatch", async () => {
  const lock = new MockLock();
  const telegram = new MockTelegram();
  const jobs = new MockJobs();
  jobs.nextJob = { leaseEpoch: "3", attempt: 1, operation: operation("personal") };
  const runner = new TelegramWorkerRunner(
    options(),
    lock,
    async () => ({ telegram, jobs, approvalReceiptSecret: runtimeSecret }),
    logger,
    () => Date.parse("2026-08-30T12:00:00Z"),
  );
  await assert.rejects(
    runner.run(new AbortController().signal),
    (error) => error instanceof WorkerError && error.code === "ACCOUNT_MISMATCH",
  );
  assert.equal(jobs.started, 0);
  assert.equal(telegram.listCalls, 0);
});

test("lease loss disconnects Telegram and terminates worker", async () => {
  const lock = new MockLock();
  const telegram = new MockTelegram();
  const jobs = new MockJobs();
  jobs.renewError = new WorkerError("LEASE_LOST");
  const runner = new TelegramWorkerRunner(
    options(),
    lock,
    async () => ({ telegram, jobs, approvalReceiptSecret: runtimeSecret }),
    logger,
    () => Date.parse("2026-08-30T12:00:00Z"),
  );
  await assert.rejects(
    runner.run(new AbortController().signal),
    (error) => error instanceof WorkerError && error.code === "LEASE_LOST",
  );
  assert.ok(telegram.disconnected >= 1);
  assert.equal(lock.released, 1);
});

test("graceful signal stops polling and cleans up", async () => {
  const lock = new MockLock();
  const telegram = new MockTelegram();
  const jobs = new MockJobs();
  let entered!: () => void;
  const polling = new Promise<void>((resolve) => {
    entered = resolve;
  });
  jobs.pollEntered = entered;
  const runner = new TelegramWorkerRunner(
    options(),
    lock,
    async () => ({ telegram, jobs, approvalReceiptSecret: runtimeSecret }),
    logger,
    () => Date.parse("2026-08-30T12:00:00Z"),
  );
  const controller = new AbortController();
  const running = runner.run(controller.signal);
  await polling;
  controller.abort();
  await running;
  assert.ok(telegram.disconnected >= 1);
  assert.equal(lock.released, 1);
});

test("a timed-out send keeps the singleton and terminates even when failure reporting fails", async () => {
  class BlockingSendTelegram extends MockTelegram {
    readonly sendStarted = deferred<void>();
    readonly disconnectSeen = deferred<void>();
    private readonly sendResult = deferred<{ messageId: number }>();

    override async disconnect() {
      await super.disconnect();
      this.disconnectSeen.resolve();
    }

    override async sendApprovedText(
      _input: Parameters<TelegramV1Port["sendApprovedText"]>[0],
      beforeDispatch: () => void,
    ) {
      beforeDispatch();
      this.sendStarted.resolve();
      return this.sendResult.promise;
    }

    settleSend() {
      this.sendResult.resolve({ messageId: 77 });
    }
  }

  const lock = new MockLock();
  const telegram = new BlockingSendTelegram();
  const jobs = new MockJobs();
  jobs.nextJob = { leaseEpoch: "3", attempt: 1, operation: approvedSendOperation() };
  jobs.failError = new WorkerError("UPSTREAM_TIMEOUT", { retryable: true });
  const failed = deferred<void>();
  jobs.failedEntered = () => failed.resolve();
  const runner = new TelegramWorkerRunner(
    { ...options(), telegramCallTimeoutMs: 10 },
    lock,
    async () => ({ telegram, jobs, approvalReceiptSecret: runtimeSecret }),
    logger,
    () => Date.parse("2026-08-30T12:00:00Z"),
  );
  const controller = new AbortController();
  const running = runner.run(controller.signal);
  try {
    await within(telegram.sendStarted.promise, "send start");
    await within(telegram.disconnectSeen.promise, "timeout disconnect");
    assert.equal(lock.released, 0);
    assert.deepEqual(jobs.failed, []);

    telegram.settleSend();
    await within(failed.promise, "unknown outcome report");
    assert.deepEqual(jobs.failed, [{ code: "SEND_OUTCOME_UNKNOWN", retryable: false, outcome: "unknown" }]);
  } finally {
    telegram.settleSend();
    controller.abort();
    await assert.rejects(
      within(running, "runner shutdown"),
      (error) => error instanceof WorkerError && error.code === "SEND_OUTCOME_UNKNOWN",
    );
  }
  assert.equal(lock.released, 1);
  assert.equal(jobs.pollCalls, 1);
});

test("a stalled heartbeat cannot keep the Telegram transport alive past the monotonic grace window", async () => {
  const lock = new MockLock();
  const telegram = new MockTelegram();
  const jobs = new MockJobs();
  let cancelled = false;
  jobs.renewLease = async (_identity, _lease, signal) => new Promise<Lease>((_resolve, reject) => {
    const abort = () => { cancelled = true; reject(new WorkerError("LEASE_LOST")); };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  const runner = new TelegramWorkerRunner(
    { ...options(), heartbeatIntervalMs: 5, leaseFailureGraceMs: 40 },
    lock,
    async () => ({ telegram, jobs, approvalReceiptSecret: runtimeSecret }),
    logger,
    () => Date.parse("2026-08-30T12:00:00Z"),
  );
  await assert.rejects(within(runner.run(new AbortController().signal), "stalled heartbeat"),
    (error) => error instanceof WorkerError && error.code === "LEASE_LOST");
  assert.equal(cancelled, true);
  assert.ok(telegram.disconnected >= 1);
  assert.equal(lock.released, 1);
});

test("failure to destroy Telegram preserves the singleton for operator recovery", async () => {
  const lock = new MockLock();
  const telegram = new MockTelegram("wrong-account");
  telegram.disconnect = async () => { throw new WorkerError("TELEGRAM_UNAVAILABLE"); };
  const runner = new TelegramWorkerRunner(
    options(),
    lock,
    async () => ({ telegram, jobs: new MockJobs(), approvalReceiptSecret: runtimeSecret }),
    logger,
    () => Date.parse("2026-08-30T12:00:00Z"),
  );
  await assert.rejects(runner.run(new AbortController().signal));
  assert.equal(lock.released, 0);
});
