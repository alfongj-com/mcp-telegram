import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getAccountConfig } from "../src/accounts";
import { withAuthBoundary } from "../src/auth/auth-http";
import { makeTestConfig, TEST_CLIENT_ID, TEST_PUBLIC_ORIGIN } from "./fixtures";

describe("owner/OAuth HTTP boundary", () => {
  const config = makeTestConfig();
  const account = getAccountConfig(config, "work");
  it("denies locked owners, public enrollment and provider administration before initialization", async () => {
    let calls = 0;
    const handler = () => { calls++; return Promise.resolve(Response.json({ ok: true })); };
    const locked = withAuthBoundary({ ...account, allowedSubjects: new Set() }, config, handler);
    assert.equal((await locked(new Request(`${account.authIssuer}/get-session`))).status, 403);
    const wrapped = withAuthBoundary(account, config, handler);
    for (const path of ["/token", "/sign-up/email", "/oauth2/register", "/oauth2/create-client", "/oauth2/create-resource", "/passkey/generate-register-options", "/passkey/verify-registration", "/link-social"]) {
      for (const method of ["GET", "POST"]) assert.equal((await wrapped(new Request(`${account.authIssuer}${path}`, { method }))).status, 404, path);
    }
    assert.equal(calls, 0);
  });
  it("rejects cross-origin owner writes and bearer-for-cookie substitutions", async () => {
    const wrapped = withAuthBoundary(account, config, () => { throw new Error("must not run"); });
    const cases: Record<string, string>[] = [{}, { origin: "https://evil.example" }, { origin: "https://chatgpt.com" }, { origin: TEST_PUBLIC_ORIGIN, authorization: "Bearer agent-token" }];
    for (const headers of cases) {
      assert.equal((await wrapped(new Request(`${account.authIssuer}/oauth2/consent`, { method: "POST", headers }))).status, 403);
    }
  });
  it("blocks grant widening, duplicate parameters, unknown clients, alternate hosts and oversized bodies", async () => {
    let calls = 0;
    const wrapped = withAuthBoundary(account, config, async () => { calls++; return Response.json({}); });
    const post = (body: string, headers = {}) => wrapped(new Request(`${account.authIssuer}/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body }));
    const query = new URLSearchParams({ client_id: TEST_CLIENT_ID, grant_type: "authorization_code", resource: account.resourceUrl });
    assert.equal((await post(`${query}&resource=${encodeURIComponent(account.resourceUrl)}`)).status, 400);
    for (const grant of ["refresh_token", "client_credentials", "password"]) assert.equal((await post(new URLSearchParams({ client_id: TEST_CLIENT_ID, grant_type: grant }).toString())).status, 400);
    assert.equal((await post(new URLSearchParams({ client_id: "not-registered", grant_type: "authorization_code" }).toString())).status, 400);
    assert.equal((await post(`${query}`, { "content-length": "32769" })).status, 413);
    assert.equal((await post("x".repeat(32_769))).status, 400);
    assert.equal((await wrapped(new Request(`https://evil.example/api/auth/work/jwks`))).status, 400);
    assert.equal(calls, 0);
  });
  it("strips machine cookies, normalizes the unspoofable rate bucket, and sanitizes errors", async () => {
    const wrapped = withAuthBoundary(account, config, async (request) => {
      assert.equal(request.headers.get("cookie"), null);
      assert.equal(request.headers.get("x-forwarded-host"), null);
      assert.equal(request.headers.get("x-telegram-auth-rate-limit"), "127.0.0.1");
      return Response.json({ error: "invalid_grant", error_description: "private SQL details" }, { status: 400 });
    });
    const response = await wrapped(new Request(`${account.authIssuer}/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", cookie: "owner-secret", "x-forwarded-host": "evil.example", "x-telegram-auth-rate-limit": "9.8.7.6" }, body: new URLSearchParams({ client_id: TEST_CLIENT_ID, grant_type: "authorization_code" }) }));
    assert.deepEqual(await response.json(), { error: "invalid_grant" });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  });
});
