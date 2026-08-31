import type { AccountConfig } from "../accounts";
import type { GatewayConfig } from "../config";
import { BodyReadError, readBoundedBody } from "./bounded-body";

export const MAX_MCP_REQUEST_BYTES = 256 * 1_024;
export const MAX_MCP_BODY_READ_MS = 5_000;
const MAX_AUTHORIZATION_HEADER_LENGTH = 8_200;
const STRICT_BEARER_JWT = /^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i;
const CORS_REQUEST_HEADERS = new Set([
  "accept", "authorization", "content-type", "mcp-protocol-version", "mcp-session-id", "last-event-id", "mcp-method", "mcp-name",
]);

export type WebHandler = (request: Request) => Response | Promise<Response>;

function errorResponse(status: number, code: string): Response {
  return hardenMcpResponse(
    new Response(JSON.stringify({ error: { code } }), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    }),
  );
}

function validateOrigin(request: Request, config: GatewayConfig): Response | undefined {
  const origin = request.headers.get("origin");
  if (origin === null) return undefined;
  if (origin === "null" || !config.allowedOrigins.has(origin)) {
    return errorResponse(403, "origin_not_allowed");
  }
  return undefined;
}

function validateAuthorizationHeader(request: Request): Response | undefined {
  const authorization = request.headers.get("authorization");
  if (authorization === null) return undefined;
  if (authorization.length > MAX_AUTHORIZATION_HEADER_LENGTH || !STRICT_BEARER_JWT.test(authorization)) {
    return errorResponse(400, "malformed_authorization");
  }
  return undefined;
}

function appendVary(headers: Headers, value: string): void {
  const current = headers.get("Vary");
  const values = new Set((current ?? "").split(",").map((part) => part.trim()).filter(Boolean));
  values.add(value);
  headers.set("Vary", [...values].join(", "));
}

function withAllowedCors(response: Response, request: Request, config: GatewayConfig): Response {
  const origin = request.headers.get("origin");
  if (!origin || !config.allowedOrigins.has(origin)) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, MCP-Session-Id, MCP-Protocol-Version, Retry-After");
  appendVary(headers, "Origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function preflightResponse(request: Request): Response {
  const method = request.headers.get("access-control-request-method");
  if (!request.headers.get("origin") || (method !== "GET" && method !== "POST")) {
    return errorResponse(400, "invalid_preflight");
  }
  const raw = request.headers.get("access-control-request-headers") ?? "";
  if (raw.length > 1_024) return errorResponse(400, "invalid_preflight");
  const requestedHeaders = raw ? raw.split(",").map((value) => value.trim().toLowerCase()) : [];
  if (requestedHeaders.some((value) => !CORS_REQUEST_HEADERS.has(value))) {
    return errorResponse(400, "invalid_preflight");
  }
  return hardenMcpResponse(new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": [...CORS_REQUEST_HEADERS].join(", "),
      Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
    },
  }));
}

export function hardenMcpResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  appendVary(headers, "Authorization");
  appendVary(headers, "MCP-Protocol-Version");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function boundPostBody(request: Request): Promise<Request | Response> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return errorResponse(415, "unsupported_media_type");

  const contentEncoding = request.headers.get("content-encoding");
  if (contentEncoding && contentEncoding.toLowerCase() !== "identity") {
    return errorResponse(415, "content_encoding_not_supported");
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) return errorResponse(400, "invalid_content_length");
    if (Number(contentLength) > MAX_MCP_REQUEST_BYTES) return errorResponse(413, "request_too_large");
  }

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await readBoundedBody(request.body, {
      maxBytes: MAX_MCP_REQUEST_BYTES,
      timeoutMs: MAX_MCP_BODY_READ_MS,
      signal: request.signal,
    });
  } catch (error) {
    if (error instanceof BodyReadError && error.code === "too_large") {
      return errorResponse(413, "request_too_large");
    }
    if (error instanceof BodyReadError && error.code === "timeout") {
      return errorResponse(408, "request_body_timeout");
    }
    return errorResponse(400, "invalid_request_body");
  }
  if (contentLength !== null && Number(contentLength) !== bytes.byteLength) {
    return errorResponse(400, "content_length_mismatch");
  }

  return new Request(request.url, {
    method: "POST",
    headers: request.headers,
    body: bytes,
    signal: request.signal,
  });
}

export function withMcpRequestBoundary(
  _account: AccountConfig,
  config: GatewayConfig,
  handler: WebHandler,
): WebHandler {
  return async (request: Request): Promise<Response> => {
    const respond = (response: Response): Response => withAllowedCors(response, request, config);
    if (!["GET", "POST", "OPTIONS"].includes(request.method)) {
      return respond(errorResponse(405, "method_not_allowed"));
    }

    const originError = validateOrigin(request, config);
    if (originError) return originError;
    if (request.method === "OPTIONS") return respond(preflightResponse(request));
    const authorizationError = validateAuthorizationHeader(request);
    if (authorizationError) return respond(authorizationError);

    const boundedRequest = request.method === "POST" ? await boundPostBody(request) : request;
    if (boundedRequest instanceof Response) return respond(boundedRequest);

    return respond(hardenMcpResponse(await handler(boundedRequest)));
  };
}

export function unavailableResponse(): Response {
  return hardenMcpResponse(
    new Response(JSON.stringify({ error: { code: "service_unavailable" } }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8", "Retry-After": "60" },
    }),
  );
}

export function internalErrorResponse(): Response {
  return hardenMcpResponse(
    new Response(JSON.stringify({ error: { code: "internal_error" } }), {
      status: 500,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    }),
  );
}
