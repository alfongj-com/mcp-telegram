import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import {
  Client,
  StreamableHTTPClientTransport,
  type ClientOptions,
  type FetchLike,
} from "@modelcontextprotocol/client";
import type { JWTVerifyGetKey } from "jose";
import { getAccountConfig } from "../src/accounts";
import { createAccountMcpHandler } from "../src/mcp/create-account-handler";
import { COMPATIBILITY_TOOL_NAME } from "../src/mcp/tools/compatibility";
import { createTestTokenSigner, makeTestConfig, TEST_PUBLIC_ORIGIN } from "./fixtures";

describe("authenticated MCP compatibility endpoint", () => {
  const config = makeTestConfig();
  const work = getAccountConfig(config, "work");
  let keyResolver: JWTVerifyGetKey;
  let sign: Awaited<ReturnType<typeof createTestTokenSigner>>["sign"];

  before(async () => {
    ({ keyResolver, sign } = await createTestTokenSigner());
  });

  function createHandler(account: "work" | "personal" = "work") {
    return createAccountMcpHandler(account, config, { keyResolver, isActive: async () => true });
  }

  function initializeRequest(token?: string, scopeHeaders: HeadersInit = {}): Request {
    const headers = new Headers({
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      ...scopeHeaders,
    });
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return new Request(work.resourceUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "security-test", version: "1.0.0" },
        },
      }),
    });
  }

  it("returns an account-specific OAuth challenge when authentication is absent", async () => {
    const response = await createHandler()(initializeRequest());
    assert.equal(response.status, 401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    assert.match(challenge, /invalid_token/);
    assert.match(
      challenge,
      new RegExp(
        `${TEST_PUBLIC_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\/.well-known\\/oauth-protected-resource\\/mcp\\/work`,
      ),
    );
    assert.doesNotMatch(challenge, /personal/);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  });

  it("returns insufficient_scope for a valid token without mcp:read", async () => {
    const token = await sign({ scope: null });
    const response = await createHandler()(initializeRequest(token));
    assert.equal(response.status, 403);
    const challenge = response.headers.get("www-authenticate") ?? "";
    assert.match(challenge, /insufficient_scope/);
    assert.match(challenge, /mcp:read/);
  });

  it("rejects a work token at the personal endpoint", async () => {
    const token = await sign();
    const response = await createHandler("personal")(
      new Request(`${TEST_PUBLIC_ORIGIN}/mcp/personal`, {
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: await initializeRequest().text(),
      }),
    );
    assert.equal(response.status, 401);
  });

  async function exerciseSdkClient(options?: ClientOptions): Promise<void> {
    const token = await sign();
    const handler = createHandler();
    const transportFetch: FetchLike = async (input, init) => {
      return handler(new Request(input, init));
    };
    const transport = new StreamableHTTPClientTransport(new URL(work.resourceUrl), {
      authProvider: { token: async () => token },
      fetch: transportFetch,
    });
    const client = new Client({ name: "gateway-compatibility-test", version: "1.0.0" }, options);

    try {
      await client.connect(transport);
      const listed = await client.listTools();
      assert.deepEqual(listed.tools.map((tool) => tool.name), [COMPATIBILITY_TOOL_NAME]);
      assert.equal(listed.tools[0]?.annotations?.readOnlyHint, true);
      assert.equal(listed.tools[0]?.annotations?.destructiveHint, false);

      const called = await client.callTool({ name: COMPATIBILITY_TOOL_NAME, arguments: {} });
      assert.equal(called.isError, undefined);
      assert.deepEqual(called.structuredContent, {
        account: "work",
        phase: "compatibility-spike",
        telegramConnected: false,
      });
    } finally {
      await client.close();
    }
  }

  it("works end-to-end with a legacy 2025 MCP SDK client", { timeout: 15_000 }, async () => {
    await exerciseSdkClient();
  });

  it("works end-to-end with current 2026 protocol auto-negotiation", { timeout: 15_000 }, async () => {
    await exerciseSdkClient({ versionNegotiation: { mode: "auto" } });
  });
});
