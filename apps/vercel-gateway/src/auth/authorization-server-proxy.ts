import { metadataCorsOptionsRequestHandler } from "mcp-handler";
import type { GatewayConfig } from "../config";
import { readBoundedBody } from "../http/bounded-body";

const MAX_METADATA_BYTES = 128 * 1_024;
// RFC 8414 does not require jwks_uri, and AuthKit's OAuth metadata currently
// omits it (the separate OpenID metadata includes it). These two endpoints are
// the minimum needed for authorization-code + PKCE interoperability.
const REQUIRED_URL_FIELDS = ["authorization_endpoint", "token_endpoint"] as const;

function proxyError(): Response {
  return new Response(JSON.stringify({ error: "authorization_server_metadata_unavailable" }), {
    status: 502,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExpectedMetadata(metadata: unknown, issuer: string): metadata is Record<string, unknown> {
  if (!isRecord(metadata) || metadata.issuer !== issuer) return false;
  const issuerOrigin = new URL(issuer).origin;
  for (const field of REQUIRED_URL_FIELDS) {
    const raw = metadata[field];
    if (typeof raw !== "string") return false;
    try {
      const url = new URL(raw);
      if (url.protocol !== "https:" || url.origin !== issuerOrigin) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function createAuthorizationServerMetadataProxy(config: GatewayConfig, fetchImpl: typeof fetch = fetch) {
  return async (_request: Request): Promise<Response> => {
    const metadataUrl = new URL("/.well-known/oauth-authorization-server", `${config.authIssuer}/`);
    try {
      const upstream = await fetchImpl(metadataUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });
      if (!upstream.ok) return proxyError();

      const declaredLength = upstream.headers.get("content-length");
      if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_METADATA_BYTES)) {
        return proxyError();
      }
      const bytes = await readBoundedBody(upstream.body, {
        maxBytes: MAX_METADATA_BYTES,
        timeoutMs: 5_000,
      });

      const metadata: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!hasExpectedMetadata(metadata, config.authIssuer)) return proxyError();

      return new Response(JSON.stringify(metadata), {
        status: 200,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=300",
          "Content-Type": "application/json; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return proxyError();
    }
  };
}

export const authorizationServerMetadataOptions = metadataCorsOptionsRequestHandler();
