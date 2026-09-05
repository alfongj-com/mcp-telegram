import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { JWTVerifyGetKey } from "jose";
import { getAccountConfig } from "../src/accounts";
import { createTokenVerifier } from "../src/auth/verify-token";
import { createTestTokenSigner, makeTestConfig, TEST_AUTH_ISSUER, TEST_PERSONAL_ISSUER, TEST_CLIENT_ID, TEST_PUBLIC_ORIGIN, TEST_SUBJECT } from "./fixtures";

describe("account-bound JWT verification", () => {
  const config = makeTestConfig();
  const work = getAccountConfig(config, "work");
  let keyResolver: JWTVerifyGetKey;
  let sign: Awaited<ReturnType<typeof createTestTokenSigner>>["sign"];

  before(async () => {
    ({ keyResolver, sign } = await createTestTokenSigner());
  });

  it("accepts an exact locally signed fixture and returns minimal auth context", async () => {
    const token = await sign({ scope: "mcp:read mcp:read mcp:propose" });
    const auth = await createTokenVerifier(work, config, { keyResolver })(new Request(work.resourceUrl), token);

    assert(auth);
    assert.equal(auth.clientId, TEST_CLIENT_ID);
    assert.deepEqual(auth.scopes, ["mcp:read", "mcp:propose"]);
    assert.equal(auth.resource?.href, work.resourceUrl);
    assert.deepEqual(auth.extra, { account: "work", subject: TEST_SUBJECT });
  });

  it("rejects a personal-account or multi-audience token at the work endpoint", async () => {
    const verifier = createTokenVerifier(work, config, { keyResolver });
    const personalToken = await sign({ audience: `${TEST_PUBLIC_ORIGIN}/mcp/personal` });
    const multiAudienceToken = await sign({
      audience: [`${TEST_PUBLIC_ORIGIN}/mcp/work`, `${TEST_PUBLIC_ORIGIN}/mcp/personal`],
    });

    assert.equal(await verifier(new Request(work.resourceUrl), personalToken), undefined);
    assert.equal(await verifier(new Request(work.resourceUrl), multiAudienceToken), undefined);
  });

  it("rejects the wrong issuer, subject, or OAuth client", async () => {
    const verifier = createTokenVerifier(work, config, { keyResolver });
    for (const token of [
      await sign({ issuer: "https://attacker.example.test" }),
      await sign({ issuer: TEST_PERSONAL_ISSUER }),
      await sign({ subject: "user_attacker" }),
      await sign({ clientId: "client_attacker" }),
    ]) {
      assert.equal(await verifier(new Request(work.resourceUrl), token), undefined);
    }
  });

  it("requires exp and iat and rejects expired or implausibly future tokens", async () => {
    const verifier = createTokenVerifier(work, config, { keyResolver });
    const now = Math.floor(Date.now() / 1_000);
    for (const token of [
      await sign({ expiresAt: null }),
      await sign({ issuedAt: null }),
      await sign({ expiresAt: now - 30 }),
      await sign({ issuedAt: now + 120, expiresAt: now + 300 }),
      await sign({ issuedAt: now, expiresAt: now }),
      await sign({ issuedAt: now, expiresAt: now + 3_601 }),
      await sign({ issuedAt: now + 0.5 }),
    ]) {
      assert.equal(await verifier(new Request(work.resourceUrl), token), undefined);
    }
  });

  it("returns no scopes when the claim is absent so the MCP scope gate can reject it", async () => {
    const token = await sign({ scope: null });
    const auth = await createTokenVerifier(work, config, { keyResolver })(new Request(work.resourceUrl), token);
    assert(auth);
    assert.deepEqual(auth.scopes, []);
  });

  it("does not accept missing or overlong bearer input", async () => {
    const verifier = createTokenVerifier(work, config, { keyResolver });
    assert.equal(await verifier(new Request(work.resourceUrl)), undefined);
    assert.equal(await verifier(new Request(work.resourceUrl), "x".repeat(8_193)), undefined);
  });

  it("uses the configured issuer exactly", () => {
    assert.equal(work.authIssuer, TEST_AUTH_ISSUER);
    assert.equal(getAccountConfig(config, "personal").authIssuer, TEST_PERSONAL_ISSUER);
  });

  it("accepts a singleton audience array, but not unrelated same-project audiences", async () => {
    const verifier = createTokenVerifier(work, config, { keyResolver });
    assert(await verifier(new Request(work.resourceUrl), await sign({ audience: [work.resourceUrl] })));
    for (const audience of [[work.resourceUrl, "Pfixture"], [], [work.resourceUrl, work.resourceUrl]]) {
      assert.equal(await verifier(new Request(work.resourceUrl), await sign({ audience })), undefined);
    }
  });

  it("requires Descope's signed azp and rejects conflicting client claims and JWT profiles", async () => {
    const verifier = createTokenVerifier(work, config, { keyResolver });
    for (const claims of [
      { extraClaims: { azp: null, client_id: TEST_CLIENT_ID } },
      { extraClaims: { azp: undefined, client_id: TEST_CLIENT_ID } },
      { extraClaims: { azp: [TEST_CLIENT_ID] } },
      { extraClaims: { client_id: "other-client" } },
      { type: "oauth-id-jag+jwt" },
    ]) {
      assert.equal(await verifier(new Request(work.resourceUrl), await sign(claims)), undefined);
    }
    assert(await verifier(new Request(work.resourceUrl), await sign({ type: "at+jwt" })));
  });

  it("rejects non-RFC scope characters rather than normalizing them into permissions", async () => {
    const verifier = createTokenVerifier(work, config, { keyResolver });
    for (const scope of ["mcp:read\nmcp:propose", "mcp:read\tmcp:propose", "mcp:read\u00a0mcp:propose", 'mcp:read"']) {
      assert.equal(await verifier(new Request(work.resourceUrl), await sign({ scope })), undefined);
    }
  });

  it("denies every token when either identity or client allowlists are empty", async () => {
    for (const override of [{ workAllowedSubjects: new Set<string>() }, { workAllowedClientIds: new Set<string>() }]) {
      const lockedConfig = makeTestConfig(override);
      let keyRequested = false;
      const neverFetchKeys: JWTVerifyGetKey = async () => { keyRequested = true; throw new Error("must not fetch"); };
      const verifier = createTokenVerifier(getAccountConfig(lockedConfig, "work"), lockedConfig, { keyResolver: neverFetchKeys });
      assert.equal(await verifier(new Request(work.resourceUrl), await sign()), undefined);
      assert.equal(keyRequested, false);
    }
  });
});
