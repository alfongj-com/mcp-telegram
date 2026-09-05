import type { SafeErrorCode, SafeJobFailure } from "./model.js";

export class WorkerError extends Error {
  readonly code: SafeErrorCode;
  readonly retryable: boolean;
  readonly outcomeUnknown: boolean;

  constructor(code: SafeErrorCode, options: { retryable?: boolean; outcomeUnknown?: boolean; cause?: unknown } = {}) {
    super(code, { cause: options.cause });
    this.name = "WorkerError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.outcomeUnknown = options.outcomeUnknown ?? false;
  }
}

export class TelegramSendError extends WorkerError {
  constructor(dispatched: boolean, cause?: unknown) {
    super(dispatched ? "SEND_OUTCOME_UNKNOWN" : "TELEGRAM_UNAVAILABLE", {
      retryable: !dispatched,
      outcomeUnknown: dispatched,
      cause,
    });
    this.name = "TelegramSendError";
  }
}

export function safeFailure(error: unknown): SafeJobFailure {
  if (error instanceof WorkerError) {
    return {
      code: error.code,
      retryable: error.retryable,
      outcome: error.outcomeUnknown ? "unknown" : "failed",
    };
  }
  return { code: "INTERNAL_ERROR", retryable: false, outcome: "failed" };
}
