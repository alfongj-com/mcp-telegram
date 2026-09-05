import { isAbsolute, normalize, resolve } from "node:path";
import { AccountAliasSchema, type AccountAlias } from "./model.js";
import { WorkerError } from "./errors.js";

export type WorkerConfig = Readonly<{
  account: AccountAlias;
  apiId: number;
  expectedTelegramUserId: string;
  gatewayUrl: string;
  stateDir: string;
  installationId: string;
  keychainServicePrefix: string;
  requestTimeoutMs: number;
  pollIntervalMs: number;
  maxPollBackoffMs: number;
  heartbeatIntervalMs: number;
  leaseFailureGraceMs: number;
  telegramCallTimeoutMs: number;
}>;

const PLAINTEXT_SECRET_ENV_NAMES = [
  "TELEGRAM_API_HASH",
  "TELEGRAM_SESSION",
  "TELEGRAM_2FA_PASSWORD",
  "MCP_TELEGRAM_WORKER_TOKEN",
  "MCP_TELEGRAM_APPROVAL_RECEIPT_KEY",
] as const;

function invalid(cause?: unknown): never {
  throw new WorkerError("CONFIG_INVALID", { cause });
}

function parseAccount(argv: readonly string[]): AccountAlias {
  let value: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg?.startsWith("--account=")) {
      if (value !== undefined) invalid();
      value = arg.slice("--account=".length);
    } else if (arg === "--account") {
      if (value !== undefined || index + 1 >= argv.length) invalid();
      value = argv[index + 1];
      index += 1;
    } else {
      invalid();
    }
  }
  const parsed = AccountAliasSchema.safeParse(value);
  if (!parsed.success) invalid(parsed.error);
  return parsed.data;
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === "" || value !== value.trim()) invalid();
  return value;
}

function integerEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) invalid();
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid();
  return value;
}

function gatewayUrl(raw: string, allowInsecureLocalhost: boolean): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    invalid(error);
  }
  if (url.username || url.password || url.search || url.hash) invalid();
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(allowInsecureLocalhost && loopback && url.protocol === "http:")) invalid();
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}

export function parseWorkerConfig(options: {
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  allowInsecureLocalhost?: boolean;
}): WorkerConfig {
  const { env } = options;
  const account = parseAccount(options.argv);
  const prefix = `MCP_TELEGRAM_${account.toUpperCase()}_`;

  for (const name of [
    ...PLAINTEXT_SECRET_ENV_NAMES,
    `${prefix}API_HASH`,
    `${prefix}SESSION`,
    `${prefix}WORKER_TOKEN`,
    `${prefix}APPROVAL_RECEIPT_KEY`,
  ]) {
    if (env[name] !== undefined) invalid();
  }
  for (const accountName of ["WORK", "PERSONAL"] as const) {
    for (const suffix of ["API_HASH", "SESSION", "WORKER_TOKEN", "APPROVAL_RECEIPT_KEY"] as const) {
      if (env[`MCP_TELEGRAM_${accountName}_${suffix}`] !== undefined) invalid();
    }
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") invalid();

  const rawApiId = requireEnv(env, `${prefix}API_ID`);
  if (!/^[1-9]\d{0,9}$/.test(rawApiId)) invalid();
  const apiId = Number(rawApiId);
  if (!Number.isSafeInteger(apiId) || apiId > 2_147_483_647) invalid();

  const expectedTelegramUserId = requireEnv(env, `${prefix}EXPECTED_USER_ID`);
  if (!/^[1-9]\d{0,18}$/.test(expectedTelegramUserId) || BigInt(expectedTelegramUserId) > 9_223_372_036_854_775_807n) invalid();

  const installationId = requireEnv(env, `${prefix}INSTALLATION_ID`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(installationId)) invalid();

  const rawStateDir = requireEnv(env, "MCP_TELEGRAM_STATE_DIR");
  if (!isAbsolute(rawStateDir) || rawStateDir.includes("\0")) invalid();
  const stateDir = resolve(normalize(rawStateDir));
  if (stateDir === "/") invalid();

  const keychainServicePrefix = env.MCP_TELEGRAM_KEYCHAIN_SERVICE_PREFIX ?? "com.alfongj.mcp-telegram";
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/.test(keychainServicePrefix)) invalid();

  const heartbeatIntervalMs = integerEnv(env, "MCP_TELEGRAM_HEARTBEAT_INTERVAL_MS", 5_000, 1_000, 30_000);
  const leaseFailureGraceMs = integerEnv(env, "MCP_TELEGRAM_LEASE_FAILURE_GRACE_MS", 10_000, 2_000, 60_000);
  if (leaseFailureGraceMs < heartbeatIntervalMs * 2) invalid();

  return Object.freeze({
    account,
    apiId,
    expectedTelegramUserId,
    gatewayUrl: gatewayUrl(requireEnv(env, "MCP_TELEGRAM_GATEWAY_URL"), options.allowInsecureLocalhost === true),
    stateDir,
    installationId,
    keychainServicePrefix,
    requestTimeoutMs: integerEnv(env, "MCP_TELEGRAM_REQUEST_TIMEOUT_MS", 15_000, 1_000, 60_000),
    pollIntervalMs: integerEnv(env, "MCP_TELEGRAM_POLL_INTERVAL_MS", 1_000, 250, 10_000),
    maxPollBackoffMs: integerEnv(env, "MCP_TELEGRAM_MAX_POLL_BACKOFF_MS", 10_000, 1_000, 60_000),
    heartbeatIntervalMs,
    leaseFailureGraceMs,
    telegramCallTimeoutMs: integerEnv(env, "MCP_TELEGRAM_CALL_TIMEOUT_MS", 25_000, 5_000, 120_000),
  });
}
