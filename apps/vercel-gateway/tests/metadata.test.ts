import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getAccountConfig } from "../src/accounts";
import {
  authorizationServerMetadataOptions,
  createAuthorizationServerMetadataProxy,
} from "../src/auth/authorization-server-proxy";
import {
  createProtectedResourceMetadataHandler,
  protectedResourceMetadataOptions,
} from "../src/auth/resource-metadata";
import { makeTestConfig, readJson, TEST_AUTH_ISSUER, TEST_PUBLIC_ORIGIN } from "./fixtures";

function workOsMetadata(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    issuer: TEST_AUTH_ISSUER,
    authorization_endpoint: `${TEST_AUTH_ISSUER}/oauth2/authorize`,
    token_endpoint: `${TEST_AUTH_ISSUER}/oauth2/token`,
    registration_endpoint: `${TEST_AUTH_ISSUER}/oauth2/register`,
    code_challenge_methods_supported: ["S256"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    scopes_supported: ["openid", "offline_access", "profile", "email"],
    ...overrides,
  };
}

function fetchReturning(response: Response): typeof fetch {
  return (async () => response) as typeof fetch;
}

describe("OAuth metadata", () => {
  const config = makeTestConfig();

  it("publishes distinct RFC 9728 resources for work and personal accounts", async () => {
    for (const accountId of ["work", "personal"] as const) {
      const account = getAccountConfig(config, accountId);
      const handler = createProtectedResourceMetadataHandler(account, config);
      const response = handler(new Request(`${TEST_PUBLIC_ORIGIN}${account.metadataPath}`));
      const metadata = await readJson(response);

      assert.equal(metadata.resource, `${TEST_PUBLIC_ORIGIN}/mcp/${accountId}`);
      assert.deepEqual(metadata.authorization_servers, [TEST_AUTH_ISSUER]);
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
    }
    assert.notEqual(
      getAccountConfig(config, "work").resourceUrl,
      getAccountConfig(config, "personal").resourceUrl,
    );
  });

  it("answers metadata CORS preflight without credentials", () => {
    for (const response of [protectedResourceMetadataOptions(), authorizationServerMetadataOptions()]) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      assert.match(response.headers.get("access-control-allow-methods") ?? "", /GET/);
    }
  });

  it("proxies current AuthKit OAuth metadata without incorrectly requiring jwks_uri", async () => {
    let requestedUrl = "";
    let requestedInit: RequestInit | undefined;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      requestedUrl = input.toString();
      requestedInit = init;
      return new Response(JSON.stringify(workOsMetadata()), {
        status: 200,
        headers: { "Content-Type": "application/json", "Set-Cookie": "must-not-leak=1" },
      });
    }) as typeof fetch;

    const response = await createAuthorizationServerMetadataProxy(config, fetchImpl)(
      new Request(`${TEST_PUBLIC_ORIGIN}/.well-known/oauth-authorization-server`),
    );
    assert.equal(response.status, 200);
    assert.equal(requestedUrl, `${TEST_AUTH_ISSUER}/.well-known/oauth-authorization-server`);
    assert.equal(requestedInit?.redirect, "error");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await readJson(response), workOsMetadata());
  });

  it("fails closed on issuer confusion or cross-origin authorization endpoints", async () => {
    for (const metadata of [
      workOsMetadata({ issuer: "https://attacker.example.test" }),
      workOsMetadata({ authorization_endpoint: "https://attacker.example.test/authorize" }),
      workOsMetadata({ token_endpoint: "http://auth.example.test/token" }),
      workOsMetadata({ token_endpoint: undefined }),
    ]) {
      const response = await createAuthorizationServerMetadataProxy(
        config,
        fetchReturning(new Response(JSON.stringify(metadata), { status: 200 })),
      )(new Request(`${TEST_PUBLIC_ORIGIN}/.well-known/oauth-authorization-server`));
      assert.equal(response.status, 502);
      assert.equal((await readJson(response)).error, "authorization_server_metadata_unavailable");
    }
  });

  it("fails closed on malformed, oversized, or unsuccessful upstream responses", async () => {
    const responses = [
      new Response("not-json", { status: 200 }),
      new Response("upstream failure", { status: 503 }),
      new Response("{}", { status: 200, headers: { "Content-Length": String(128 * 1_024 + 1) } }),
      new Response("x".repeat(128 * 1_024 + 1), { status: 200 }),
    ];
    for (const upstream of responses) {
      const response = await createAuthorizationServerMetadataProxy(config, fetchReturning(upstream))(
        new Request(`${TEST_PUBLIC_ORIGIN}/.well-known/oauth-authorization-server`),
      );
      assert.equal(response.status, 502);
    }
  });

  it("cancels oversized metadata without waiting for the upstream to finish", { timeout: 1_000 }, async () => {
    let canceled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(128 * 1_024 + 1)); },
      cancel() { canceled = true; },
    });
    const response = await createAuthorizationServerMetadataProxy(config, fetchReturning(new Response(body)))(
      new Request(`${TEST_PUBLIC_ORIGIN}/.well-known/oauth-authorization-server`),
    );
    assert.equal(response.status, 502);
    assert.equal(canceled, true);
  });
});
