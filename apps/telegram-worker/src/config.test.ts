import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWorkerConfig } from "./config.js";
import { WorkerError } from "./errors.js";

function validEnv(): NodeJS.ProcessEnv {
  return {
    MCP_TELEGRAM_GATEWAY_URL: "https://telegram.example.test",
    MCP_TELEGRAM_STATE_DIR: "/Users/example/Library/Application Support/mcp-telegram",
    MCP_TELEGRAM_WORK_API_ID: "12345",
    MCP_TELEGRAM_WORK_EXPECTED_USER_ID: "987654321",
    MCP_TELEGRAM_WORK_INSTALLATION_ID: "mac-mini-work-1",
  };
}

function rejectsConfig(fn: () => unknown): void {
  assert.throws(fn, (error) => error instanceof WorkerError && error.code === "CONFIG_INVALID");
}

test("config fixes account from the only accepted CLI argument", () => {
  const config = parseWorkerConfig({ argv: ["--account=work"], env: validEnv() });
  assert.equal(config.account, "work");
  assert.equal(config.apiId, 12345);
  assert.ok(Object.isFrozen(config));
  rejectsConfig(() => parseWorkerConfig({ argv: [], env: validEnv() }));
  rejectsConfig(() => parseWorkerConfig({ argv: ["--account=work", "--debug"], env: validEnv() }));
  rejectsConfig(() => parseWorkerConfig({ argv: ["--account=other"], env: validEnv() }));
});

test("config refuses plaintext secrets and weakened TLS", () => {
  rejectsConfig(() =>
    parseWorkerConfig({ argv: ["--account=work"], env: { ...validEnv(), MCP_TELEGRAM_WORK_SESSION: "secret" } }),
  );
  rejectsConfig(() =>
    parseWorkerConfig({ argv: ["--account=work"], env: { ...validEnv(), TELEGRAM_API_HASH: "secret" } }),
  );
  rejectsConfig(() =>
    parseWorkerConfig({
      argv: ["--account=work"],
      env: { ...validEnv(), MCP_TELEGRAM_WORK_APPROVAL_RECEIPT_KEY: "secret" },
    }),
  );
  rejectsConfig(() =>
    parseWorkerConfig({ argv: ["--account=work"], env: { ...validEnv(), NODE_TLS_REJECT_UNAUTHORIZED: "0" } }),
  );
});

test("config requires HTTPS without credentials, query, or fragment", () => {
  rejectsConfig(() =>
    parseWorkerConfig({
      argv: ["--account=work"],
      env: { ...validEnv(), MCP_TELEGRAM_GATEWAY_URL: "http://example.test" },
    }),
  );
  rejectsConfig(() =>
    parseWorkerConfig({
      argv: ["--account=work"],
      env: { ...validEnv(), MCP_TELEGRAM_GATEWAY_URL: "https://user:pass@example.test/?token=x" },
    }),
  );
  const local = parseWorkerConfig({
    argv: ["--account=work"],
    env: { ...validEnv(), MCP_TELEGRAM_GATEWAY_URL: "http://127.0.0.1:3000" },
    allowInsecureLocalhost: true,
  });
  assert.equal(local.gatewayUrl, "http://127.0.0.1:3000");
});

test("config rejects relative state and unsafe timing relationships", () => {
  rejectsConfig(() =>
    parseWorkerConfig({ argv: ["--account=work"], env: { ...validEnv(), MCP_TELEGRAM_STATE_DIR: "relative" } }),
  );
  rejectsConfig(() =>
    parseWorkerConfig({
      argv: ["--account=work"],
      env: {
        ...validEnv(),
        MCP_TELEGRAM_HEARTBEAT_INTERVAL_MS: "5000",
        MCP_TELEGRAM_LEASE_FAILURE_GRACE_MS: "9000",
      },
    }),
  );
});

test("Telegram API and account IDs cannot overflow their wire types", () => {
  rejectsConfig(() => parseWorkerConfig({ argv: ["--account=work"], env: { ...validEnv(), MCP_TELEGRAM_WORK_API_ID: "2147483648" } }));
  rejectsConfig(() => parseWorkerConfig({ argv: ["--account=work"], env: { ...validEnv(), MCP_TELEGRAM_WORK_EXPECTED_USER_ID: "9223372036854775808" } }));
});
