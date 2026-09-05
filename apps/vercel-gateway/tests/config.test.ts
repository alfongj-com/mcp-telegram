import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GatewayConfigurationError, parseGatewayConfig } from "../src/config";

const productionEnv: NodeJS.ProcessEnv = {
  NODE_ENV: "production",
  MCP_PUBLIC_ORIGIN: "https://telegram.example.test",
  MCP_WORK_ALLOWED_SUBJECTS: "user_work,user_shared",
  MCP_PERSONAL_ALLOWED_SUBJECTS: "user_personal,user_shared",
  MCP_WORK_ALLOWED_CLIENT_IDS: "client_work,client_shared",
  MCP_PERSONAL_ALLOWED_CLIENT_IDS: "client_personal,client_shared",
};

describe("gateway configuration", () => {
  it("normalizes strict production origins and account allowlists", () => {
    const config = parseGatewayConfig({
      ...productionEnv,
      MCP_PUBLIC_ORIGIN: "https://telegram.example.test:443",
      MCP_ALLOWED_ORIGINS: "https://chatgpt.com, https://grok.com",
    });

    assert.equal(config.publicOrigin, "https://telegram.example.test");
    assert.deepEqual([...config.workAllowedSubjects], ["user_work", "user_shared"]);
    assert(config.allowedOrigins.has("https://telegram.example.test"));
    assert(config.allowedOrigins.has("https://chatgpt.com"));
  });

  it("allows loopback HTTP only outside production", () => {
    const config = parseGatewayConfig({
      ...productionEnv,
      NODE_ENV: "development",
      MCP_PUBLIC_ORIGIN: "http://localhost:3000",
    });
    assert.equal(config.publicOrigin, "http://localhost:3000");

    assert.throws(
      () => parseGatewayConfig({ ...productionEnv, MCP_PUBLIC_ORIGIN: "http://localhost:3000" }),
      GatewayConfigurationError,
    );
  });

  it("rejects origins with credentials, paths, queries, or non-HTTPS schemes", () => {
    for (const origin of [
      "https://user:pass@telegram.example.test",
      "https://telegram.example.test/mcp",
      "https://telegram.example.test?preview=1",
      "ftp://telegram.example.test",
    ]) {
      assert.throws(
        () => parseGatewayConfig({ ...productionEnv, MCP_PUBLIC_ORIGIN: origin }),
        GatewayConfigurationError,
      );
    }
  });

  it("treats missing allowlists as deny-all and rejects malformed nonempty lists", () => {
    const requiredNames = [
      "MCP_WORK_ALLOWED_SUBJECTS",
      "MCP_PERSONAL_ALLOWED_SUBJECTS",
      "MCP_WORK_ALLOWED_CLIENT_IDS",
      "MCP_PERSONAL_ALLOWED_CLIENT_IDS",
    ] as const;

    for (const name of requiredNames) {
      assert.doesNotThrow(() => parseGatewayConfig({ ...productionEnv, [name]: undefined }));
      assert.throws(
        () => parseGatewayConfig({ ...productionEnv, [name]: "valid,,also-valid" }),
        GatewayConfigurationError,
      );
    }
    const denied = parseGatewayConfig({ ...productionEnv, MCP_WORK_ALLOWED_SUBJECTS: undefined, MCP_PERSONAL_ALLOWED_CLIENT_IDS: "" });
    assert.equal(denied.workAllowedSubjects.size, 0);
    assert.equal(denied.personalAllowedClientIds.size, 0);
  });

  it("pins self-hosted account-specific issuers and keys without external provider settings", () => {
    const config = parseGatewayConfig(productionEnv);
    assert.equal(config.workAuthIssuer, "https://telegram.example.test/api/auth/work");
    assert.equal(config.personalAuthIssuer, "https://telegram.example.test/api/auth/personal");
    assert.equal(config.workJwksUrl, `${config.workAuthIssuer}/jwks`);
    assert.equal(config.personalJwksUrl, `${config.personalAuthIssuer}/jwks`);
    assert.deepEqual(parseGatewayConfig({ ...productionEnv, DESCOPE_PROJECT_ID: "obsolete", MCP_AUTH_ISSUER: "https://attacker.test" }), config);
  });

  it("bounds list sizes and validates browser origins", () => {
    assert.throws(
      () =>
        parseGatewayConfig({
          ...productionEnv,
          MCP_WORK_ALLOWED_SUBJECTS: Array.from({ length: 65 }, (_, index) => `user_${index}`).join(","),
        }),
      GatewayConfigurationError,
    );
    assert.throws(
      () => parseGatewayConfig({ ...productionEnv, MCP_ALLOWED_ORIGINS: "https://chatgpt.com/path" }),
      GatewayConfigurationError,
    );
  });
});
