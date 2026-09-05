import { getAccountConfig, type AccountConfig, type AccountId } from "../accounts";
import { getGatewayConfig, GatewayConfigurationError, type GatewayConfig } from "../config";
import { BodyReadError, readBoundedBody } from "../http/bounded-body";
import { hardenMcpResponse, unavailableResponse, type WebHandler } from "../http/request-boundary";
import { getBetterAuthServer } from "./better-auth-server";

const MAX_AUTH_BYTES = 32_768;
const READ_PATHS = new Set(["/jwks", "/.well-known/oauth-authorization-server", "/get-session", "/oauth2/authorize", "/oauth2/public-client", "/passkey/generate-authenticate-options"]);
const WRITE_PATHS = new Set(["/sign-out", "/passkey/verify-authentication", "/oauth2/consent", "/oauth2/continue", "/oauth2/token", "/oauth2/revoke"]);
const PUBLIC_PATHS = new Set(["/jwks", "/.well-known/oauth-authorization-server"]);
const MACHINE_PATHS = new Set(["/oauth2/token", "/oauth2/revoke"]);
const KNOWN_ERRORS = new Set(["invalid_request", "invalid_client", "invalid_grant", "invalid_scope", "invalid_target", "access_denied", "unsupported_grant_type", "unsupported_response_type", "temporarily_unavailable", "server_error"]);

function hardened(response: Response): Response {
  const result = hardenMcpResponse(response);
  result.headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  result.headers.set("X-Frame-Options", "DENY");
  return result;
}

function denied(status: number, error: string): Response {
  return hardened(Response.json({ error }, { status }));
}

export function withAuthBoundary(account: AccountConfig, config: GatewayConfig, handler: WebHandler): WebHandler {
  return async (request) => {
    const url = new URL(request.url);
    const basePath = new URL(account.authIssuer).pathname;
    if (url.origin !== config.publicOrigin || !url.pathname.startsWith(`${basePath}/`) ||
        url.search.length > 8_192 || /%|\/\//.test(url.pathname)) return denied(400, "invalid_request");
    const path = url.pathname.slice(basePath.length);
    if (!(request.method === "GET" ? READ_PATHS : request.method === "POST" ? WRITE_PATHS : new Set()).has(path)) {
      return denied(404, "not_found");
    }
    if (!PUBLIC_PATHS.has(path) && account.allowedSubjects.size === 0) return denied(403, "access_denied");
    const machine = MACHINE_PATHS.has(path);
    if ((request.headers.get("cookie")?.length ?? 0) > 8_192 ||
        (request.headers.get("authorization")?.length ?? 0) > 2_048) return denied(400, "invalid_request");
    const origin = request.headers.get("origin");
    if (origin !== null && !(machine ? config.allowedOrigins : new Set([config.publicOrigin])).has(origin)) {
      return denied(403, "access_denied");
    }
    // An agent token never substitutes for the independent human browser session.
    if (!machine && request.headers.has("authorization")) return denied(403, "access_denied");
    if (request.headers.has("dpop")) return denied(400, "invalid_request");
    if (request.method === "POST" && !machine && origin !== config.publicOrigin) return denied(403, "access_denied");
    const headers = new Headers(request.headers);
    for (const name of [...headers.keys()]) {
      if (name.startsWith("x-forwarded-") || ["forwarded", "host", "x-real-ip", "cf-connecting-ip", "x-client-ip", "x-telegram-auth-rate-limit"].includes(name)) headers.delete(name);
    }
    // One fixed bucket for this small, private account: supplied IP headers cannot
    // evade rate limits. Work/personal DB schemas hold independent rate-limit rows.
    headers.set("x-telegram-auth-rate-limit", "127.0.0.1");
    if (machine || PUBLIC_PATHS.has(path)) headers.delete("cookie");
    let body: Uint8Array<ArrayBuffer> | undefined;
    let parameters = url.searchParams;
    if (request.method === "POST") {
      if (url.search) return denied(400, "invalid_request");
      const type = headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
      if (!((machine && type === "application/x-www-form-urlencoded") || type === "application/json")) return denied(415, "invalid_request");
      if (headers.has("content-encoding") && headers.get("content-encoding") !== "identity") return denied(415, "invalid_request");
      const length = headers.get("content-length");
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_AUTH_BYTES)) return denied(413, "invalid_request");
      try {
        body = await readBoundedBody(request.body, { maxBytes: MAX_AUTH_BYTES, timeoutMs: 5_000, signal: request.signal });
        if (length !== null && Number(length) !== body.length) return denied(400, "invalid_request");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
        if (type === "application/x-www-form-urlencoded") parameters = new URLSearchParams(text);
        else {
          const value: unknown = JSON.parse(text);
          if (!value || typeof value !== "object" || Array.isArray(value)) return denied(400, "invalid_request");
          parameters = new URLSearchParams(Object.entries(value).filter((pair): pair is [string, string] => typeof pair[1] === "string"));
        }
      } catch (error) {
        return denied(error instanceof BodyReadError && error.code === "timeout" ? 408 : 400, "invalid_request");
      }
    }
    for (const name of ["client_id", "resource", "grant_type", "redirect_uri", "code", "scope", "code_challenge", "code_challenge_method"]) {
      if (parameters.getAll(name).length > 1) return denied(400, "invalid_request");
    }
    let client = parameters.get("client_id");
    if (machine && headers.has("authorization")) {
      const basic = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(headers.get("authorization")!);
      if (!basic) return denied(400, "invalid_client");
      try {
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(basic[1]!, "base64"));
        const separator = decoded.indexOf(":");
        if (separator < 1) return denied(400, "invalid_client");
        const basicClient = new URLSearchParams(`id=${decoded.slice(0, separator)}`).get("id")!;
        if (client !== null && client !== basicClient) return denied(400, "invalid_client");
        client = basicClient;
      } catch { return denied(400, "invalid_client"); }
    }
    if (client !== null && !account.allowedClientIds.has(client)) return denied(400, "invalid_client");
    if (parameters.has("resource") && parameters.get("resource") !== account.resourceUrl) return denied(400, "invalid_target");
    if (path === "/oauth2/authorize" && (!client || parameters.get("resource") !== account.resourceUrl ||
        parameters.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(parameters.get("code_challenge") ?? ""))) return denied(400, "invalid_request");
    if (machine && !client) return denied(400, "invalid_client");
    if (path === "/oauth2/token" && parameters.get("grant_type") !== "authorization_code") return denied(400, "unsupported_grant_type");
    // Code exchange inherits the consented scopes; no caller override is needed.
    if (path === "/oauth2/token" && parameters.has("scope")) return denied(400, "invalid_scope");
    let response: Response;
    try {
      response = await handler(new Request(url, { method: request.method, headers, body, signal: request.signal }));
    } catch {
      return denied(503, "temporarily_unavailable");
    }
    // Never forward dependency exception messages or database diagnostics.
    if (response.status >= 400) {
      let code = response.status >= 500 ? "server_error" : "invalid_request";
      try {
        const bytes = await readBoundedBody(response.body, { maxBytes: MAX_AUTH_BYTES, timeoutMs: 5_000 });
        const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
        if (parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string" && KNOWN_ERRORS.has(parsed.error)) code = parsed.error;
      } catch { /* stable generic error only */ }
      const result = denied(response.status, code);
      if (response.status === 429) result.headers.set("Retry-After", "60");
      return result;
    }
    if (response.body && response.headers.get("content-type")?.includes("application/json")) {
      try {
        const bytes = await readBoundedBody(response.body, { maxBytes: MAX_AUTH_BYTES, timeoutMs: 5_000 });
        let value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        if (path === "/passkey/generate-authenticate-options") value.userVerification = "required";
        if (["/get-session", "/passkey/verify-authentication"].includes(path) && value !== null) {
          // Browser code needs identity/expiry, never a copy of the HttpOnly token.
          value = { user: { id: value.user?.id }, session: { expiresAt: value.session?.expiresAt } };
        }
        const headers = new Headers(response.headers);
        headers.delete("content-length");
        return hardened(new Response(JSON.stringify(value), { status: response.status, headers }));
      } catch { return denied(503, "server_error"); }
    }
    return hardened(response);
  };
}

export async function handleAuthRequest(accountId: AccountId, request: Request): Promise<Response> {
  try {
    const config = getGatewayConfig();
    const account = getAccountConfig(config, accountId);
    // Delay DB/key initialization until after the public boundary has rejected
    // unavailable routes, locked owners, malicious origins and invalid grants.
    return await withAuthBoundary(account, config, (bounded) => getBetterAuthServer(accountId, config).handler(bounded))(request);
  } catch (error) {
    if (error instanceof GatewayConfigurationError) return unavailableResponse();
    return denied(503, "temporarily_unavailable");
  }
}
