import type { AuthInfo } from "@modelcontextprotocol/server";
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import type { AccountConfig, AccountId } from "../accounts";
import type { GatewayConfig } from "../config";

const MAX_TOKEN_LENGTH = 8_192;
const MAX_SCOPE_LENGTH = 2_048;
const MAX_SCOPES = 64;
const CLOCK_TOLERANCE_SECONDS = 5;
const MAX_IAT_FUTURE_SECONDS = 60;
const MAX_TOKEN_LIFETIME_SECONDS = 300;

export interface GatewayAuthExtra extends Readonly<Record<string, unknown>> {
  readonly account: AccountId;
  readonly subject: string;
}

export interface TokenVerifierDependencies {
  readonly keyResolver?: JWTVerifyGetKey;
  /** Must consult durable session/client state; JWT validity alone is insufficient. */
  readonly isActive?: (claims: JWTPayload) => Promise<boolean>;
}

const remoteKeyResolvers = new Map<string, JWTVerifyGetKey>();

function getRemoteKeyResolver(jwksUrl: string): JWTVerifyGetKey {
  const existing = remoteKeyResolvers.get(jwksUrl);
  if (existing) return existing;

  const resolver = createRemoteJWKSet(new URL(jwksUrl), {
    timeoutDuration: 5_000,
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
  });
  remoteKeyResolvers.set(jwksUrl, resolver);
  return resolver;
}

function parseScopes(payload: JWTPayload): string[] | undefined {
  if (payload.scope === undefined) return [];
  if (typeof payload.scope !== "string" || payload.scope.length > MAX_SCOPE_LENGTH) return undefined;

  // RFC 6749 scope tokens are ASCII, space-delimited, without quotes/backslashes.
  if (!/^[\x21\x23-\x5B\x5D-\x7E ]*$/.test(payload.scope)) return undefined;
  const scopes = payload.scope.split(" ").filter(Boolean);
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
  const keyResolver = dependencies.keyResolver ?? getRemoteKeyResolver(account.jwksUrl);

  return async (_request: Request, bearerToken?: string): Promise<AuthInfo | undefined> => {
    // A locked account cannot accept anyone. Reject before signature/key lookup
    // so arbitrary internet JWTs cannot trigger provider requests during setup.
    if (account.allowedSubjects.size === 0 || account.allowedClientIds.size === 0) return undefined;
    if (!bearerToken || bearerToken.length > MAX_TOKEN_LENGTH) return undefined;

    try {
      const { payload, protectedHeader } = await jwtVerify(bearerToken, keyResolver, {
        issuer: account.authIssuer,
        audience: account.resourceUrl,
        algorithms: ["RS256"],
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });

      // Reject other JWT profiles (ID-JAG, refresh/session tokens, etc.).
      if (protectedHeader.typ !== "at+jwt" || payload.cnf !== undefined) return undefined;
      // JWT permits a string or singleton array. Never accept a token containing
      // any other audience: even same-project resources must not be bridged.
      const audience = Array.isArray(payload.aud) && payload.aud.length === 1 ? payload.aud[0] : payload.aud;
      if (audience !== account.resourceUrl) return undefined;
      if (!isNonemptyString(payload.sub, 256) || !account.allowedSubjects.has(payload.sub)) return undefined;
      // Better Auth 1.7 issues RFC 9068 client_id and the matching azp.
      // Never accept an ID token, browser-session JWT, or unsigned client hint.
      if (!isNonemptyString(payload.client_id, 512) || !account.allowedClientIds.has(payload.client_id)) {
        return undefined;
      }
      if (payload.azp !== payload.client_id) return undefined;
      if (!isNonemptyString(payload.sid, 256) || !isNonemptyString(payload.jti, 256)) return undefined;
      if (typeof payload.exp !== "number" || typeof payload.iat !== "number" ||
          !Number.isSafeInteger(payload.exp) || !Number.isSafeInteger(payload.iat)) return undefined;
      if (payload.iat < 0 || payload.exp <= payload.iat || payload.exp - payload.iat > MAX_TOKEN_LIFETIME_SECONDS) return undefined;
      if (payload.iat > Math.floor(Date.now() / 1_000) + MAX_IAT_FUTURE_SECONDS) return undefined;

      const scopes = parseScopes(payload);
      if (!scopes) return undefined;
      if (!dependencies.isActive || !await dependencies.isActive(payload)) return undefined;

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
