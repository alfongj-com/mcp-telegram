import { generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import type { GatewayConfig } from "../src/config";

export const TEST_PUBLIC_ORIGIN = "https://telegram-gateway.example.test";
export const TEST_AUTH_ISSUER = `${TEST_PUBLIC_ORIGIN}/api/auth/work`;
export const TEST_PERSONAL_ISSUER = `${TEST_PUBLIC_ORIGIN}/api/auth/personal`;
export const TEST_SUBJECT = "user_test";
export const TEST_CLIENT_ID = "https://agent.example.test/oauth/client-metadata.json";

export function makeTestConfig(overrides: Partial<GatewayConfig> = {}): GatewayConfig {
  return {
    publicOrigin: TEST_PUBLIC_ORIGIN,
    workAuthIssuer: TEST_AUTH_ISSUER,
    personalAuthIssuer: TEST_PERSONAL_ISSUER,
    workJwksUrl: `${TEST_AUTH_ISSUER}/jwks`,
    personalJwksUrl: `${TEST_PERSONAL_ISSUER}/jwks`,
    environment: "test",
    workAllowedSubjects: new Set([TEST_SUBJECT]),
    personalAllowedSubjects: new Set([TEST_SUBJECT]),
    workAllowedClientIds: new Set([TEST_CLIENT_ID]),
    personalAllowedClientIds: new Set([TEST_CLIENT_ID]),
    allowedOrigins: new Set([TEST_PUBLIC_ORIGIN, "https://chatgpt.com"]),
    ...overrides,
  };
}

export interface TestTokenClaims {
  readonly issuer?: string;
  readonly audience?: string | string[];
  readonly subject?: string;
  readonly clientId?: string;
  readonly scope?: string | null;
  readonly issuedAt?: number | null;
  readonly expiresAt?: number | null;
  readonly extraClaims?: Record<string, unknown>;
  readonly type?: string;
}

export async function createTestTokenSigner() {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const keyResolver: JWTVerifyGetKey = async () => publicKey;

  return {
    keyResolver,
    async sign(claims: TestTokenClaims = {}): Promise<string> {
      const now = Math.floor(Date.now() / 1_000);
      const payload: Record<string, unknown> = {
        azp: claims.clientId ?? TEST_CLIENT_ID,
        client_id: claims.clientId ?? TEST_CLIENT_ID,
        sid: "fixture-owner-session",
        jti: "fixture-access-token-id",
      };
      if (claims.scope !== null) payload.scope = claims.scope ?? "mcp:read";
      Object.assign(payload, claims.extraClaims);

      let token = new SignJWT(payload)
        .setProtectedHeader({ alg: "RS256", kid: "test-key", typ: claims.type ?? "at+jwt" })
        .setIssuer(claims.issuer ?? TEST_AUTH_ISSUER)
        .setAudience(claims.audience ?? `${TEST_PUBLIC_ORIGIN}/mcp/work`)
        .setSubject(claims.subject ?? TEST_SUBJECT);
      if (claims.issuedAt !== null) token = token.setIssuedAt(claims.issuedAt ?? now);
      if (claims.expiresAt !== null) token = token.setExpirationTime(claims.expiresAt ?? now + 300);
      return token.sign(privateKey);
    },
  };
}

export async function readJson(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}
