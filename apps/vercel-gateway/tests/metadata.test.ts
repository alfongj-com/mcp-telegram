import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getAccountConfig } from "../src/accounts";
import { createProtectedResourceMetadataHandler, protectedResourceMetadataOptions } from "../src/auth/resource-metadata";
import { makeTestConfig, readJson, TEST_PUBLIC_ORIGIN } from "./fixtures";

describe("account-specific OAuth resource metadata", () => {
  const config = makeTestConfig();

  it("publishes separate resources, issuers and least-privilege scopes", async () => {
    for (const accountId of ["work", "personal"] as const) {
      const account = getAccountConfig(config, accountId);
      const response = createProtectedResourceMetadataHandler(account, config)(new Request(`${TEST_PUBLIC_ORIGIN}${account.metadataPath}`));
      assert.deepEqual(await readJson(response), {
        resource: `${TEST_PUBLIC_ORIGIN}/mcp/${accountId}`,
        authorization_servers: [account.authIssuer],
        scopes_supported: ["mcp:read", "mcp:propose"],
        bearer_methods_supported: ["header"],
      });
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      assert.equal(response.headers.get("set-cookie"), null);
    }
    assert.notEqual(config.workAuthIssuer, config.personalAuthIssuer);
  });

  it("does not derive any URLs from a hostile request host or forwarding headers", async () => {
    const work = getAccountConfig(config, "work");
    const response = createProtectedResourceMetadataHandler(work, config)(new Request("https://attacker.test/.well-known/oauth-protected-resource", {
      headers: { "x-forwarded-host": "attacker.test", "x-forwarded-proto": "http" },
    }));
    assert.equal((await readJson(response)).resource, work.resourceUrl);
  });

  it("answers public metadata preflight without permitting credentials", () => {
    const response = protectedResourceMetadataOptions();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.equal(response.headers.get("access-control-allow-credentials"), null);
  });
});
