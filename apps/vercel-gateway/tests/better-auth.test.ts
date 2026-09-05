import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLocalJWKSet, decodeJwt } from "jose";
import { createTokenVerifier } from "../src/auth/verify-token";
import { isAccountTokenActive } from "../src/auth/better-auth-server";
import { CALLBACK, createAuthFixture } from "./better-auth-fixture";
import { TEST_CLIENT_ID } from "./fixtures";

describe("self-hosted Better Auth provider", () => {
  it("serves account-bound discovery without DCR, machine grants, or unsafe refresh", async () => {
    const f = await createAuthFixture();
    try {
      const response = await f.request("/.well-known/oauth-authorization-server");
      assert.equal(response.status, 200);
      const metadata = await response.json();
      assert.equal(metadata.issuer, f.account.authIssuer);
      assert.equal(metadata.jwks_uri, f.account.jwksUrl);
      assert.deepEqual(metadata.grant_types_supported, ["authorization_code"]);
      assert.deepEqual(metadata.scopes_supported, ["mcp:read", "mcp:propose"]);
      assert.equal(metadata.registration_endpoint, undefined);
    } finally { f.database.close(); }
  });

  it("issues a real Better Auth JWT through consent and PKCE, then rejects a revoked owner session", async () => {
    const f = await createAuthFixture();
    try {
      const { code, verifier } = await f.authorize();
      const response = await f.tokenPost({ grant_type: "authorization_code", client_id: TEST_CLIENT_ID, code, code_verifier: verifier, redirect_uri: "https://agent.example.test/callback", resource: f.account.resourceUrl });
      assert.equal(response.status, 200, "PKCE exchange must succeed");
      const tokens = await response.json();
      assert.equal(tokens.refresh_token, undefined);
      assert.equal(tokens.expires_in, 300);
      const jwks = await (await f.request("/jwks")).json();
      const verify = createTokenVerifier(f.account, f.config, { keyResolver: createLocalJWKSet(jwks), isActive: (claims) => isAccountTokenActive(f.auth, f.account, claims) });
      assert(await verify(new Request(f.account.resourceUrl), tokens.access_token));
      const claims = decodeJwt(tokens.access_token);
      assert.equal(claims.sid, f.session.id);
      assert.equal(claims.client_id, TEST_CLIENT_ID);
      await f.context.adapter.delete({ model: "session", where: [{ field: "id", value: f.session.id }] });
      assert.equal(await verify(new Request(f.account.resourceUrl), tokens.access_token), undefined);
    } finally { f.database.close(); }
  });

  for (const variant of ["verifier", "redirect", "resource", "scope"]) it(`rejects a ${variant} mismatch during actual code exchange`, async () => {
    const f = await createAuthFixture();
    try {
      const { code, verifier } = await f.authorize();
      const body: Record<string, string> = { grant_type: "authorization_code", client_id: TEST_CLIENT_ID, code, code_verifier: verifier, redirect_uri: CALLBACK, resource: f.account.resourceUrl };
      if (variant === "verifier") body.code_verifier = "x".repeat(64);
      if (variant === "redirect") body.redirect_uri = "https://evil.example/callback";
      if (variant === "resource") body.resource = `${f.config.publicOrigin}/mcp/personal`;
      if (variant === "scope") body.scope = "mcp:read mcp:propose";
      const response = await f.tokenPost(body);
      assert(response.status >= 400, `${variant} must not broaden the authorization grant`);
      assert.equal((await response.json()).access_token, undefined);
    } finally { f.database.close(); }
  });

  it("consumes an authorization code once under concurrent exchange and denies replay", async () => {
    const f = await createAuthFixture();
    try {
      const { code, verifier } = await f.authorize();
      const body = { grant_type: "authorization_code", client_id: TEST_CLIENT_ID, code, code_verifier: verifier, redirect_uri: CALLBACK, resource: f.account.resourceUrl };
      const responses = await Promise.all([f.tokenPost(body), f.tokenPost(body)]);
      assert.equal(responses.filter((response) => response.status === 200).length, 1);
      assert((await f.tokenPost(body)).status >= 400);
    } finally { f.database.close(); }
  });

  it("keeps real work/personal keys, owner cookies and bearer grants separate in both directions", async () => {
    const work = await createAuthFixture("work");
    const personal = await createAuthFixture("personal");
    try {
      for (const [source, other] of [[work, personal], [personal, work]] as const) {
        const sessionResponse = await other.request("/get-session", { headers: { cookie: source.cookie } });
        assert.equal(await sessionResponse.json(), null);
        const { code, verifier } = await source.authorize();
        const response = await source.tokenPost({ grant_type: "authorization_code", client_id: TEST_CLIENT_ID, code, code_verifier: verifier, redirect_uri: CALLBACK });
        assert.equal(response.status, 200);
        const token = (await response.json()).access_token;
        const sourceKeys = await (await source.request("/jwks")).json();
        const otherKeys = await (await other.request("/jwks")).json();
        assert.notDeepEqual(sourceKeys.keys, otherKeys.keys);
        // Even deliberately trusting the source key cannot bypass issuer/audience checks.
        const verify = createTokenVerifier(other.account, other.config, { keyResolver: createLocalJWKSet(sourceKeys), isActive: async () => true });
        assert.equal(await verify(new Request(other.account.resourceUrl), token), undefined);
      }
    } finally { work.database.close(); personal.database.close(); }
  });

  for (const model of ["oauthClient", "oauthResource", "oauthClientResource", "oauthConsent"]) it(`rechecks ${model} revocation for already issued tokens`, async () => {
    const f = await createAuthFixture();
    try {
      const { code, verifier } = await f.authorize();
      const tokens = await (await f.tokenPost({ grant_type: "authorization_code", client_id: TEST_CLIENT_ID, code, code_verifier: verifier, redirect_uri: CALLBACK })).json();
      const claims = decodeJwt(tokens.access_token);
      assert(await isAccountTokenActive(f.auth, f.account, claims));
      if (model === "oauthClient" || model === "oauthResource") {
        await f.context.adapter.update({ model, where: [{ field: model === "oauthClient" ? "clientId" : "identifier", value: model === "oauthClient" ? TEST_CLIENT_ID : f.account.resourceUrl }], update: { disabled: true } });
      } else {
        await f.context.adapter.deleteMany({ model, where: [{ field: "clientId", value: TEST_CLIENT_ID }] });
      }
      assert.equal(await isAccountTokenActive(f.auth, f.account, claims), false);
    } finally { f.database.close(); }
  });
});
