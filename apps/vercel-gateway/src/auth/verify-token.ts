import type { AuthInfo } from "@modelcontextprotocol/server";
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import type { AccountConfig, AccountId } from "../accounts";
import type { GatewayConfig } from "../config";

const MAX_TOKEN_LENGTH = 8_192;
const MAX_SCOPE_LENGTH = 2_048;
const MAX_SCOPES = 64;
const CLOCK_TOLERANCE_SECONDS = 5;
const MAX_IAT_FUTURE_SECONDS = 60;

export interface GatewayAuthExtra extends Readonly<Record<string, unknown>> {
  readonly account: AccountId;
  readonly subject: string;
}

export interface TokenVerifierDependencies {
  readonly keyResolver?: JWTVerifyGetKey;
}

const remoteKeyResolvers = new Map<string, JWTVerifyGetKey>();

function getRemoteKeyResolver(issuer: string): JWTVerifyGetKey {
  const existing = remoteKeyResolvers.get(issuer);
  if (existing) return existing;

  const resolver = createRemoteJWKSet(new URL("/oauth2/jwks", `${issuer}/`), {
    timeoutDuration: 5_000,
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
  });
  remoteKeyResolvers.set(issuer, resolver);
  return resolver;
}

function parseScopes(payload: JWTPayload): string[] | undefined {
  if (payload.scope === undefined) return [];
  if (typeof payload.scope !== "string" || payload.scope.length > MAX_SCOPE_LENGTH) return undefined;

  const scopes = payload.scope.split(/\s+/).filter(Boolean);
  if (scopes.length > MAX_SCOPES) return undefined;
  if (scopes.some((scope) => /[\u0000-\u0020\u007F]/.test(scope))) return undefined;
  return [...new Set(scopes)];
}

function isNonemptyString(value: unknown, maxLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    !/[\u0000-\u001F\u007F]/.test(value)
  );
}

/**
 * Build an MCP bearer-token verifier for exactly one protected Telegram account.
 * Signature, issuer, and the full path-specific audience are verified before any
 * subject/client policy is considered.
 */
export function createTokenVerifier(
  account: AccountConfig,
  config: GatewayConfig,
  dependencies: TokenVerifierDependencies = {},
) {
  const keyResolver = dependencies.keyResolver ?? getRemoteKeyResolver(config.authIssuer);

  return async (_request: Request, bearerToken?: string): Promise<AuthInfo | undefined> => {
    if (!bearerToken || bearerToken.length > MAX_TOKEN_LENGTH) return undefined;

    try {
      const { payload } = await jwtVerify(bearerToken, keyResolver, {
        issuer: config.authIssuer,
        audience: account.resourceUrl,
        algorithms: ["RS256"],
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });

      // AuthKit currently emits a single resource-indicator audience. Requiring
      // that exact shape prevents a multi-audience token from becoming an
      // accidental bridge between the work and personal account endpoints.
      if (payload.aud !== account.resourceUrl) return undefined;
      if (!isNonemptyString(payload.sub, 256) || !account.allowedSubjects.has(payload.sub)) return undefined;
      if (!isNonemptyString(payload.client_id, 512) || !account.allowedClientIds.has(payload.client_id)) {
        return undefined;
      }
      if (typeof payload.exp !== "number" || typeof payload.iat !== "number") return undefined;
      if (payload.iat > Math.floor(Date.now() / 1_000) + MAX_IAT_FUTURE_SECONDS) return undefined;

      const scopes = parseScopes(payload);
      if (!scopes) return undefined;

      const extra: GatewayAuthExtra = Object.freeze({
        account: account.id,
        subject: payload.sub,
      });
      return {
        token: bearerToken,
        scopes,
        clientId: payload.client_id,
        expiresAt: payload.exp,
        resource: new URL(account.resourceUrl),
        extra,
      };
    } catch {
      // Invalid credentials are routine untrusted input. Do not log JWTs, claims, or JOSE errors.
      return undefined;
    }
  };
}

export function isGatewayAuthExtra(value: unknown): value is GatewayAuthExtra {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<GatewayAuthExtra>;
  return (
    (candidate.account === "work" || candidate.account === "personal") &&
    isNonemptyString(candidate.subject, 256)
  );
}
