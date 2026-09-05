import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getAccountConfig } from "../src/accounts";
import {
  MAX_MCP_REQUEST_BYTES,
  withMcpRequestBoundary,
  type WebHandler,
} from "../src/http/request-boundary";
import { makeTestConfig, readJson, TEST_PUBLIC_ORIGIN } from "./fixtures";

async function errorCode(response: Response): Promise<string | undefined> {
  const body = await readJson(response);
  const error = body.error as Record<string, unknown> | undefined;
  return error?.code as string | undefined;
}

describe("MCP request boundary", () => {
  const config = makeTestConfig();
  const account = getAccountConfig(config, "work");

  function createBoundary(delegate?: WebHandler): WebHandler {
    return withMcpRequestBoundary(
      account,
      config,
      delegate ?? (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
    );
  }

  it("allows GET and hardens every delegated response", async () => {
    const response = await createBoundary()(new Request(account.resourceUrl));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("pragma"), "no-cache");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.match(response.headers.get("vary") ?? "", /Authorization/);
    assert.match(response.headers.get("vary") ?? "", /MCP-Protocol-Version/);
  });

  it("allows absent Origin and exact allowlisted browser origins only", async () => {
    assert.equal((await createBoundary()(new Request(account.resourceUrl))).status, 200);
    assert.equal(
      (
        await createBoundary()(
          new Request(account.resourceUrl, { headers: { Origin: "https://chatgpt.com" } }),
        )
      ).status,
      200,
    );

    for (const origin of ["null", "https://attacker.example", "https://chatgpt.com.attacker.example"]) {
      const response = await createBoundary()(new Request(account.resourceUrl, { headers: { Origin: origin } }));
      assert.equal(response.status, 403);
      assert.equal(await errorCode(response), "origin_not_allowed");
    }
  });

  it("rejects malformed bearer headers before the auth library sees them", async () => {
    for (const authorization of [
      "Basic abc",
      "Bearer opaque-token",
      "Bearer a.b",
      "Bearer a.b.c, Bearer d.e.f",
      `Bearer ${"a".repeat(8_201)}.b.c`,
    ]) {
      const response = await createBoundary()(
        new Request(account.resourceUrl, { headers: { Authorization: authorization } }),
      );
      assert.equal(response.status, 400);
      assert.equal(await errorCode(response), "malformed_authorization");
    }
  });

  it("accepts case-insensitive bearer schemes without relaxing token syntax", async () => {
    for (const authorization of ["bearer a.b.c", "BEARER a.b.c", "Bearer a.b.c"]) {
      const response = await createBoundary()(new Request(account.resourceUrl, {
        headers: { Authorization: authorization },
      }));
      assert.equal(response.status, 200);
    }
  });

  it("handles exact-origin CORS without cookies or auth-free tool calls", async () => {
    let delegated = false;
    const boundary = createBoundary(async () => { delegated = true; return new Response(null, { status: 401 }); });
    const headers = {
      Origin: TEST_PUBLIC_ORIGIN,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "Authorization, Content-Type, MCP-Protocol-Version, mcp-method, mcp-name",
    };
    const preflight = await boundary(new Request(account.resourceUrl, { method: "OPTIONS", headers }));
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), TEST_PUBLIC_ORIGIN);
    assert.equal(preflight.headers.get("access-control-allow-credentials"), null);
    assert.equal(delegated, false);
    assert.equal((await boundary(new Request(account.resourceUrl, { method: "OPTIONS",
      headers: { ...headers, Origin: "https://attacker.example" } }))).status, 403);
    assert.equal((await boundary(new Request(account.resourceUrl, { method: "OPTIONS",
      headers: { ...headers, "Access-Control-Request-Headers": "x-unreviewed-header" } }))).status, 400);
    assert.equal((await boundary(new Request(account.resourceUrl, { method: "OPTIONS" }))).status, 400);
    const unauthenticated = await boundary(new Request(account.resourceUrl, { headers: { Origin: TEST_PUBLIC_ORIGIN } }));
    assert.equal(unauthenticated.status, 401);
    assert.equal(unauthenticated.headers.get("access-control-allow-origin"), TEST_PUBLIC_ORIGIN);
    assert.match(unauthenticated.headers.get("access-control-expose-headers") ?? "", /WWW-Authenticate/);
  });

  it("accepts only uncompressed JSON POST bodies", async () => {
    const valid = await createBoundary()(
      new Request(account.resourceUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: "{}",
      }),
    );
    assert.equal(valid.status, 200);

    const wrongType = await createBoundary()(
      new Request(account.resourceUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "{}",
      }),
    );
    assert.equal(wrongType.status, 415);
    assert.equal(await errorCode(wrongType), "unsupported_media_type");

    const compressed = await createBoundary()(
      new Request(account.resourceUrl, {
        method: "POST",
        headers: { "Content-Encoding": "gzip", "Content-Type": "application/json" },
        body: "compressed-placeholder",
      }),
    );
    assert.equal(compressed.status, 415);
    assert.equal(await errorCode(compressed), "content_encoding_not_supported");
  });

  it("bounds both declared and actual request body sizes", async () => {
    const declaredTooLarge = await createBoundary()(
      new Request(account.resourceUrl, {
        method: "POST",
        headers: {
          "Content-Length": String(MAX_MCP_REQUEST_BYTES + 1),
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
    );
    assert.equal(declaredTooLarge.status, 413);

    const invalidLength = await createBoundary()(
      new Request(account.resourceUrl, {
        method: "POST",
        headers: { "Content-Length": "1e6", "Content-Type": "application/json" },
        body: "{}",
      }),
    );
    assert.equal(invalidLength.status, 400);
    assert.equal(await errorCode(invalidLength), "invalid_content_length");

    const actualTooLarge = await createBoundary()(
      new Request(account.resourceUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "x".repeat(MAX_MCP_REQUEST_BYTES + 1),
      }),
    );
    assert.equal(actualTooLarge.status, 413);
    assert.equal(await errorCode(actualTooLarge), "request_too_large");
  });

  it("reconstructs a bounded body for the delegate and rejects other methods", async () => {
    let delegatedBody = "";
    const delegate: WebHandler = async (request) => {
      delegatedBody = await request.text();
      return new Response(null, { status: 204 });
    };
    const response = await createBoundary(delegate)(
      new Request(account.resourceUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: TEST_PUBLIC_ORIGIN },
        body: '{"jsonrpc":"2.0"}',
      }),
    );
    assert.equal(response.status, 204);
    assert.equal(delegatedBody, '{"jsonrpc":"2.0"}');

    const deleted = await createBoundary()(new Request(account.resourceUrl, { method: "DELETE" }));
    assert.equal(deleted.status, 405);
    assert.equal(await errorCode(deleted), "method_not_allowed");
  });

  it("rejects an oversized chunked request before EOF and never calls the delegate", { timeout: 1_000 }, async () => {
    let canceled = false;
    let delegated = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(MAX_MCP_REQUEST_BYTES + 1)); },
      cancel() { canceled = true; },
    });
    const request = new Request(account.resourceUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const response = await createBoundary(async () => { delegated = true; return new Response(); })(request);
    assert.equal(response.status, 413);
    assert.equal(canceled, true);
    assert.equal(delegated, false);
  });

  it("rejects inconsistent content length", async () => {
    const response = await createBoundary()(new Request(account.resourceUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": "1" },
      body: "{}",
    }));
    assert.equal(response.status, 400);
    assert.equal(await errorCode(response), "content_length_mismatch");
  });
});
