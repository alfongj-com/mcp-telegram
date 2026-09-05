import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { createLocalJWKSet, decodeJwt } from "jose";
import { createBetterAuthServer, isAccountTokenActive } from "../src/auth/better-auth-server";
import { createTokenVerifier } from "../src/auth/verify-token";
import { withAuthBoundary } from "../src/auth/auth-http";
import { CALLBACK, createAuthFixture } from "./better-auth-fixture";
import { TEST_CLIENT_ID } from "./fixtures";

/** Explicit synthetic check, never imported by HTTP and never uses ambient DATABASE_URL. */
async function main() {
  let connectionString = process.env.AUTH_TEST_DATABASE_URL;
  if (!connectionString && process.env.AUTH_TEST_LOCAL_POSTGRES === "1") {
    const url = new URL("postgresql://127.0.0.1:5432/auth_test?sslmode=disable");
    url.username = "postgres";
    url.password = "synthetic-ci-only";
    connectionString = url.href;
  }
  if (!connectionString) throw new Error("Explicit synthetic PostgreSQL configuration is required");
  const url = new URL(connectionString);
  assert(["postgres:", "postgresql:"].includes(url.protocol));
  assert([...url.searchParams.keys()].every((key) => key === "sslmode"));
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) assert.equal(url.searchParams.get("sslmode"), "verify-full");
  const admin = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 15_000 });
  const created: string[] = [];
  const pools: Pool[] = [];
  const prefix = `telegram_auth_test_${randomBytes(12).toString("hex")}`;
  try {
    const fixtures = [];
    for (const account of ["work", "personal"] as const) {
      const schema = `${prefix}_${account}`;
      assert(/^telegram_auth_test_[a-f0-9]{24}_(work|personal)$/.test(schema));
      await admin.query(`CREATE SCHEMA "${schema}"`);
      created.push(schema);
      const pool = new Pool({ connectionString, max: 3, connectionTimeoutMillis: 10_000, statement_timeout: 15_000, options: `-c search_path=${schema},pg_catalog` });
      pools.push(pool);
      fixtures.push(await createAuthFixture(account, pool, (stage) => console.log(`[auth-postgres] ${account}: ${stage}`)));
    }
    const [work, personal] = fixtures;
    assert(work && personal);
    const replicaPool = new Pool({ connectionString, max: 3, connectionTimeoutMillis: 10_000, statement_timeout: 15_000, options: `-c search_path=${created[0]},pg_catalog` });
    pools.push(replicaPool);
    const replica = createBetterAuthServer(work.account, work.config, work.runtime, replicaPool);
    await replica.$context;
    const replicaHandler = withAuthBoundary(work.account, work.config, replica.handler);
    const { code, verifier } = await work.authorize();
    const body = new URLSearchParams({ grant_type: "authorization_code", client_id: TEST_CLIENT_ID, code, code_verifier: verifier, redirect_uri: CALLBACK, resource: work.account.resourceUrl });
    const exchange = (handler: typeof replicaHandler) => handler(new Request(`${work.account.authIssuer}/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }));
    const responses = await Promise.all([exchange(withAuthBoundary(work.account, work.config, work.auth.handler)), exchange(replicaHandler)]);
    assert.equal(responses.filter((response) => response.status === 200).length, 1, "separate pools must not redeem one code twice");
    const tokens = await responses.find((response) => response.status === 200)!.json();
    assert.equal(tokens.refresh_token, undefined);
    assert.equal(tokens.expires_in, 300);
    assert((await exchange(replicaHandler)).status >= 400);
    const claims = decodeJwt(tokens.access_token);
    assert(await isAccountTokenActive(replica, work.account, claims));
    assert.equal(await isAccountTokenActive(personal.auth, personal.account, claims), false);
    const keys = await (await work.request("/jwks")).json();
    const verify = createTokenVerifier(personal.account, personal.config, { keyResolver: createLocalJWKSet(keys), isActive: async () => true });
    assert.equal(await verify(new Request(personal.account.resourceUrl), tokens.access_token), undefined);
    await work.context.adapter.delete({ model: "session", where: [{ field: "id", value: work.session.id }] });
    assert.equal(await isAccountTokenActive(replica, work.account, claims), false);
    console.log("[auth-postgres] account isolation, real issuance, cross-pool code replay and session revocation passed");
  } finally {
    await Promise.all(pools.map((pool) => pool.end()));
    try {
      // Only exact, random schemas successfully created by this invocation.
      for (const schema of created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      console.log(`[auth-postgres] removed ${created.length} synthetic schemas; application schemas untouched`);
    } finally { await admin.end(); }
  }
}

main().catch((error: unknown) => {
  // Never dump driver exceptions/connection configuration into CI or the terminal.
  console.error("[auth-postgres] FAILED; inspect synthetic configuration and test assertions without logging credentials");
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string" && /^[A-Z0-9_]{2,24}$/.test(error.code)) console.error(`[auth-postgres] code: ${error.code}`);
  if (error instanceof Error) console.error(error.stack?.split("\n").filter((line) => /^\s+at .*\/node_modules\//.test(line)).slice(0, 3).join("\n"));
  process.exitCode = 1;
});
