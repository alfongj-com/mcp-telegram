import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { getAccountConfig } from "../src/accounts";
import { parseAuthRuntimeConfig } from "../src/auth/better-auth-config";
import { makeTestConfig } from "./fixtures";

describe("portable account-isolated authentication configuration", () => {
  const config = makeTestConfig({ environment: "production" });
  const account = getAccountConfig(config, "work");
  function env(): NodeJS.ProcessEnv {
    const url = new URL("postgresql://db.example.test/app?sslmode=verify-full");
    url.username = "telegram_auth_work";
    url.password = randomBytes(32).toString("base64url");
    return { NODE_ENV: "production", MCP_WORK_AUTH_SECRET: randomBytes(32).toString("base64url"), MCP_WORK_AUTH_DATABASE_URL: url.href };
  }
  it("accepts generic PostgreSQL with a verified TLS connection and fixed account role", () => {
    const variables = env();
    const parsed = parseAuthRuntimeConfig(account, config, variables);
    assert.equal(parsed.schema, "telegram_auth_work");
    assert.equal(parsed.databaseUrl, variables.MCP_WORK_AUTH_DATABASE_URL);
  });
  it("rejects missing, reused, weak and noncanonical secrets without fallback", () => {
    for (const secret of [undefined, "", "x".repeat(43), randomBytes(16).toString("base64url")]) {
      assert.throws(() => parseAuthRuntimeConfig(account, config, { ...env(), MCP_WORK_AUTH_SECRET: secret }), /not configured/);
    }
    const variables = env();
    assert.throws(() => parseAuthRuntimeConfig(account, config, { ...variables, MCP_PERSONAL_AUTH_SECRET: variables.MCP_WORK_AUTH_SECRET }), /not configured/);
    assert.throws(() => parseAuthRuntimeConfig(account, config, { NODE_ENV: "production", DATABASE_URL: variables.MCP_WORK_AUTH_DATABASE_URL }), /not configured/);
  });
  it("rejects admin/other-account roles, TLS downgrades, duplicate SSL modes and injected pg options", () => {
    const variables = env();
    for (const change of [
      (url: URL) => { url.username = "admin"; },
      (url: URL) => { url.username = "telegram_auth_personal"; },
      (url: URL) => { url.search = "sslmode=require"; },
      (url: URL) => { url.search = "sslmode=disable"; },
      (url: URL) => { url.searchParams.append("sslmode", "verify-full"); },
      (url: URL) => { url.searchParams.set("options", "-c search_path=public"); },
    ]) {
      const url = new URL(variables.MCP_WORK_AUTH_DATABASE_URL!);
      change(url);
      assert.throws(() => parseAuthRuntimeConfig(account, config, { ...variables, MCP_WORK_AUTH_DATABASE_URL: url.href }), /not configured/);
    }
    assert.throws(() => parseAuthRuntimeConfig(account, config, { ...variables, NODE_TLS_REJECT_UNAUTHORIZED: "0" }), /not configured/);
  });
});
