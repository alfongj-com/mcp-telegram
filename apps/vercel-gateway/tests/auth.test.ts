import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { JWTVerifyGetKey } from "jose";
import { getAccountConfig } from "../src/accounts";
import { createTokenVerifier } from "../src/auth/verify-token";
import { createTestTokenSigner, makeTestConfig, TEST_AUTH_ISSUER, TEST_CLIENT_ID, TEST_PUBLIC_ORIGIN, TEST_SUBJECT } from "./fixtures";

describe("account-bound JWT verification", () => {
  const config = makeTestConfig();
  const work = getAccountConfig(config, "work");
  let keyResolver: JWTVerifyGetKey;
  let sign: Awaited<ReturnType<typeof createTestTokenSigner>>["sign"];

  before(async () => {
    ({ keyResolver, sign } = await createTestTokenSigner());
  });

  it("accepts an exact locally signed fixture and returns minimal auth context", async () => {
    const token = await sign({ scope: "openid openid profile" });
    const auth = await createTokenVerifier(work, config, { keyResolver })(new Request(work.resourceUrl), token);

    assert(auth);
    assert.equal(auth.clientId, TEST_CLIENT_ID);
    assert.deepEqual(auth.scopes, ["openid", "profile"]);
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
    assert.equal(config.authIssuer, TEST_AUTH_ISSUER);
  });
});
