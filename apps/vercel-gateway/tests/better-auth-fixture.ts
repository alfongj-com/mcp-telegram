import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { serializeSignedCookie } from "better-call";
import { getMigrations } from "better-auth/db/migration";
import type { BetterAuthOptions } from "better-auth";
import { getAccountConfig, type AccountId } from "../src/accounts";
import { createBetterAuthOptions, createBetterAuthServer } from "../src/auth/better-auth-server";
import { withAuthBoundary } from "../src/auth/auth-http";
import type { AuthRuntimeConfig } from "../src/auth/better-auth-config";
import { makeTestConfig, TEST_CLIENT_ID, TEST_PUBLIC_ORIGIN, TEST_SUBJECT } from "./fixtures";

export const CALLBACK = "https://agent.example.test/callback";

/** Entirely synthetic, ephemeral SQL fixture; not a production storage fallback. */
export async function createAuthFixture(accountId: AccountId = "work", providedDatabase?: BetterAuthOptions["database"], progress: (stage: string) => void = () => {}) {
  const config = makeTestConfig();
  const account = getAccountConfig(config, accountId);
  const sqlite = providedDatabase ? undefined : new DatabaseSync(":memory:");
  const database = providedDatabase ?? sqlite!;
  const runtime: AuthRuntimeConfig = { secret: randomBytes(32).toString("base64url"), databaseUrl: "not-used-in-fixture", schema: `telegram_auth_${accountId}` };
  progress("plan synthetic migration");
  const migrations = await getMigrations(createBetterAuthOptions(account, config, runtime, database));
  progress("run synthetic migration");
  await migrations.runMigrations();
  progress("initialize provider");
  const auth = createBetterAuthServer(account, config, runtime, database);
  const context = await auth.$context;
  const { adapter } = context;
  progress("seed synthetic owner/client");
  await adapter.create({ model: "user", forceAllowId: true, data: { id: TEST_SUBJECT, name: "Synthetic owner", email: "owner@example.test", emailVerified: false, createdAt: new Date(), updatedAt: new Date() } });
  progress("create owner session");
  const session = await context.internalAdapter.createSession(TEST_SUBJECT);
  assert(session);
  const cookieName = context.authCookies.sessionToken.name;
  const cookie = (await serializeSignedCookie(cookieName, session.token, runtime.secret, { path: "/", secure: true, httpOnly: true })).split(";", 1)[0]!;
  await adapter.create({ model: "oauthClient", data: {
    clientId: TEST_CLIENT_ID, name: "Synthetic agent", userId: TEST_SUBJECT, redirectUris: [CALLBACK],
    scopes: ["mcp:read", "mcp:propose"], grantTypes: ["authorization_code"], responseTypes: ["code"],
    tokenEndpointAuthMethod: "none", applicationType: "web", requirePKCE: true, skipConsent: false, disabled: false,
  } });
  // Explicit resource registration and linking, equivalent to reviewed offline enrollment.
  progress("locate account resource");
  const resource = await adapter.findOne<{ id: string }>({ model: "oauthResource", where: [{ field: "identifier", value: account.resourceUrl }] });
  assert(resource);
  await adapter.create({ model: "oauthClientResource", data: { clientId: TEST_CLIENT_ID, resourceId: account.resourceUrl } });
  const handler = withAuthBoundary(account, config, auth.handler);
  const request = (path: string, init: RequestInit = {}) => handler(new Request(`${account.authIssuer}${path}`, init));
  const browserPost = (path: string, body: object, overrideCookie = cookie) => request(path, {
    method: "POST", headers: { "content-type": "application/json", origin: TEST_PUBLIC_ORIGIN, cookie: overrideCookie }, body: JSON.stringify(body),
  });
  const tokenPost = (data: Record<string, string>) => request("/oauth2/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(data),
  });
  const startAuthorization = async (overrides: Record<string, string> = {}) => {
    const verifier = randomBytes(48).toString("base64url");
    const query = new URLSearchParams({
      client_id: TEST_CLIENT_ID, response_type: "code", redirect_uri: CALLBACK, resource: account.resourceUrl,
      scope: "mcp:read", state: randomBytes(24).toString("base64url"),
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", ...overrides,
    });
    const response = await request(`/oauth2/authorize?${query}`, { headers: { cookie } });
    return { response, verifier, query };
  };
  const authorize = async () => {
    const { response, verifier, query } = await startAuthorization();
    assert.equal(response.status, 302, "authorization must prompt for consent");
    const consentUrl = new URL(response.headers.get("location")!, TEST_PUBLIC_ORIGIN);
    assert.equal(consentUrl.pathname, `/auth/${accountId}/consent`);
    const consent = await browserPost("/oauth2/consent", { accept: true, oauth_query: consentUrl.search.slice(1) });
    assert.equal(consent.status, 200, "explicit owner consent must succeed");
    const data = await consent.json() as { url: string; redirect: boolean };
    const callback = new URL(data.url);
    assert.equal(callback.origin + callback.pathname, CALLBACK);
    assert.equal(callback.searchParams.get("state"), query.get("state"));
    assert(callback.searchParams.get("code"), "callback must contain a code");
    return { code: callback.searchParams.get("code")!, verifier };
  };
  return { auth, runtime, database: { close: () => sqlite?.close() }, context, config, account, cookie, session, request, browserPost, tokenPost, startAuthorization, authorize };
}
