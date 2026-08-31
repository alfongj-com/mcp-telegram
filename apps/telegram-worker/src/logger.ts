import type { AccountAlias, SafeErrorCode } from "./model.js";

type LogFields = {
  account?: AccountAlias;
  instanceId?: string;
  jobId?: string;
  actionId?: string;
  code?: SafeErrorCode;
  attempt?: number;
  waitMs?: number;
};

const SAFE_STRING = /^[A-Za-z0-9._:-]{1,128}$/;
const SAFE_KEYS = new Set(["account", "instanceId", "jobId", "actionId", "code", "attempt", "waitMs"]);

function safeFields(fields: LogFields): Record<string, string | number> {
  const result: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!SAFE_KEYS.has(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) result[key] = value;
    else if (typeof value === "string" && SAFE_STRING.test(value)) result[key] = value;
  }
  return result;
}

export interface SafeLogger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

export function createLogger(write: (line: string) => void = (line) => process.stderr.write(`${line}\n`)): SafeLogger {
  const emit = (level: "info" | "warn" | "error", event: string, fields: LogFields = {}) => {
    if (!SAFE_STRING.test(event)) event = "invalid_log_event";
    write(JSON.stringify({ time: new Date().toISOString(), level, event, ...safeFields(fields) }));
  };
  return {
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
  };
}
