import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt } from "better-auth/plugins/jwt";
import { mcp } from "@better-auth/mcp";
import { passkey } from "@better-auth/passkey";
import { Pool } from "pg";
import type { JWTPayload } from "jose";
import { getAccountConfig, PROPOSE_SCOPE, REQUIRED_READ_SCOPE, type AccountConfig, type AccountId } from "../accounts";
import type { GatewayConfig } from "../config";
import { parseAuthRuntimeConfig, type AuthRuntimeConfig } from "./better-auth-config";

export const AUTH_ACCESS_TOKEN_SECONDS = 300;
export const AUTH_COOKIE_SECONDS = 3_600;

function requireVerifiedUser(verified: boolean, userVerified: boolean | undefined): void {
  if (!verified || userVerified !== true) throw new APIError("UNAUTHORIZED", { error: "access_denied" });
}

/** No import-time connections, migrations, schema creation, or fallback memory DB. */
export function createAuthPool(runtime: AuthRuntimeConfig): Pool {
  const pool = new Pool({
    connectionString: runtime.databaseUrl,
    max: 3,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    maxLifetimeSeconds: 300,
    statement_timeout: 5_000,
    query_timeout: 6_000,
    idle_in_transaction_session_timeout: 5_000,
    application_name: "telegram-mcp-auth",
    options: `-c search_path=${runtime.schema},pg_catalog`,
    allowExitOnIdle: true,
  });
  pool.on("error", () => console.error("[auth] database connection unavailable"));
  return pool;
}

/** Tests inject isolated storage explicitly; production always uses its fixed PG role. */
export function createBetterAuthOptions(
  account: AccountConfig,
  config: GatewayConfig,
  runtime: AuthRuntimeConfig,
  database: NonNullable<BetterAuthOptions["database"]>,
) {
  const prefix = `telegram-${account.id}`;
  const options = {
    appName: `Telegram ${account.label}`,
    baseURL: account.authIssuer,
    basePath: `/api/auth/${account.id}`,
    secret: runtime.secret,
    database,
    trustedOrigins: [config.publicOrigin],
    emailAndPassword: { enabled: false },
    account: { accountLinking: { enabled: false } },
    user: { changeEmail: { enabled: false }, deleteUser: { enabled: false } },
    session: {
      expiresIn: AUTH_COOKIE_SECONDS,
      updateAge: 600,
      freshAge: 300,
      cookieCache: { enabled: false },
    },
    advanced: {
      cookiePrefix: prefix,
      useSecureCookies: new URL(config.publicOrigin).protocol === "https:",
      crossSubDomainCookies: { enabled: false },
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" as const, path: "/" },
      disableCSRFCheck: false,
      disableOriginCheck: false,
      // Our boundary removes untrusted forwarding headers and supplies a fixed,
      // per-account bucket. This deliberately rate-limits the whole private service.
      ipAddress: { ipAddressHeaders: ["x-telegram-auth-rate-limit"], trustedProxies: [] },
    },
    rateLimit: {
      enabled: true,
      storage: "database" as const,
      window: 60,
      max: 60,
      customRules: {
        "/passkey/generate-authenticate-options": { window: 60, max: 10 },
        "/passkey/verify-authentication": { window: 60, max: 10 },
        "/oauth2/token": { window: 60, max: 20 },
      },
    },
    logger: {
      // Provider errors can contain query parameters, claims, or SQL connection details.
      log: (level: string) => {
        if (level === "error") console.error("[auth] request failed");
      },
    },
    telemetry: { enabled: false },
    disabledPaths: [
      "/token", "/sign-up/email", "/sign-in/email", "/sign-in/social",
      "/forget-password", "/request-password-reset", "/reset-password",
      "/change-password", "/set-password", "/change-email", "/update-user",
      "/delete-user", "/link-social", "/unlink-account",
    ],
    databaseHooks: {
      // Enrollment must be a separate reviewed offline operation, never first-user-wins.
      user: { create: { before: async () => false as const } },
      session: { create: { before: async (session: { userId: string }) => account.allowedSubjects.has(session.userId) } },
    },
    plugins: [
      jwt({
        jwt: { issuer: account.authIssuer, audience: account.resourceUrl, expirationTime: "5m" },
        jwks: {
          keyPairConfig: { alg: "RS256", modulusLength: 2048 },
          disablePrivateKeyEncryption: false,
          rotationInterval: 7 * 24 * 3_600,
          gracePeriod: 3_600,
        },
        disableSettingJwtHeader: true,
      }),
      passkey({
        rpID: new URL(config.publicOrigin).hostname,
        rpName: `Telegram ${account.label}`,
        origin: config.publicOrigin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        // In 1.7.2 authenticatorSelection changes registration options only;
        // the upstream verifiers explicitly allow absent UV. Enforce the signed
        // verification result before storing a credential or creating a session.
        registration: {
          requireSession: true,
          afterVerification: async ({ verification }) => requireVerifiedUser(verification.verified, verification.registrationInfo?.userVerified),
        },
        authentication: {
          afterVerification: async ({ verification }) => requireVerifiedUser(verification.verified, verification.authenticationInfo.userVerified),
        },
        advanced: { webAuthnChallengeCookie: `${prefix}-passkey` },
      }),
      mcp({
        resource: account.resourceUrl,
        resources: [{ identifier: account.resourceUrl, allowedScopes: [REQUIRED_READ_SCOPE, PROPOSE_SCOPE], accessTokenTtl: AUTH_ACCESS_TOKEN_SECONDS, signingAlgorithm: "RS256" }],
        scopes: [REQUIRED_READ_SCOPE, PROPOSE_SCOPE],
        loginPage: `/auth/${account.id}/sign-in`,
        consentPage: `/auth/${account.id}/consent`,
        // 1.7.2 still documents a refresh-family invalidation race. Do not expose
        // offline_access/refresh until a fix and real-PG concurrency tests pass.
        grantTypes: ["authorization_code"],
        refreshTokenReuseInterval: 0,
        accessTokenExpiresIn: AUTH_ACCESS_TOKEN_SECONDS,
        codeExpiresIn: 60,
        allowDynamicClientRegistration: false,
        allowUnauthenticatedClientRegistration: false,
        clientRegistrationRequirePKCE: true,
        enforcePerClientResources: true,
        resourceSeedMode: "insertOnly",
        storeClientSecret: "hashed",
        storeTokens: "hashed",
        clientPrivileges: () => false,
        resourcePrivileges: () => false,
        customAccessTokenClaims: ({ user, resources }) => {
          if (!user || !account.allowedSubjects.has(user.id) || resources?.length !== 1 || resources[0] !== account.resourceUrl) {
            throw new APIError("FORBIDDEN", { error: "access_denied" });
          }
          return {};
        },
      }),
    ],
  } satisfies BetterAuthOptions;
  return options;
}

export function createBetterAuthServer(
  account: AccountConfig,
  config: GatewayConfig,
  runtime: AuthRuntimeConfig,
  database: NonNullable<BetterAuthOptions["database"]>,
) {
  return betterAuth(createBetterAuthOptions(account, config, runtime, database));
}

export type AccountAuthServer = ReturnType<typeof createBetterAuthServer>;
const servers = new Map<AccountId, AccountAuthServer>();

export function getBetterAuthServer(accountId: AccountId, config: GatewayConfig): AccountAuthServer {
  let server = servers.get(accountId);
  if (!server) {
    const account = getAccountConfig(config, accountId);
    const runtime = parseAuthRuntimeConfig(account, config, process.env);
    server = createBetterAuthServer(account, config, runtime, createAuthPool(runtime));
    servers.set(accountId, server);
  }
  return server;
}

/** Recheck owner-session/client revocation against durable account-specific state. */
export async function isAccountTokenActive(
  server: AccountAuthServer,
  account: AccountConfig,
  claims: JWTPayload,
): Promise<boolean> {
  if (typeof claims.sid !== "string" || typeof claims.client_id !== "string" ||
      typeof claims.sub !== "string" || !account.allowedSubjects.has(claims.sub) ||
      !account.allowedClientIds.has(claims.client_id)) return false;
  const { adapter } = await server.$context;
  const session = await adapter.findOne<{ userId: string; expiresAt: Date }>({ model: "session", where: [{ field: "id", value: claims.sid }] });
  const expiresAt = session ? new Date(session.expiresAt).getTime() : NaN;
  if (!session || session.userId !== claims.sub || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
  const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
  if (scopes.length === 0) return false;
  const client = await adapter.findOne<{ disabled?: boolean; requirePKCE?: boolean; skipConsent?: boolean; scopes?: string[] }>({ model: "oauthClient", where: [{ field: "clientId", value: claims.client_id }] });
  if (!client || client.disabled === true || client.requirePKCE !== true || client.skipConsent === true) return false;
  if (!scopes.every((scope) => client.scopes?.includes(scope))) return false;
  const resource = await adapter.findOne<{ disabled?: boolean; allowedScopes?: string[] }>({ model: "oauthResource", where: [{ field: "identifier", value: account.resourceUrl }] });
  if (!resource || resource.disabled === true || !scopes.every((scope) => resource.allowedScopes?.includes(scope))) return false;
  const link = await adapter.findOne({ model: "oauthClientResource", where: [
    { field: "clientId", value: claims.client_id }, { field: "resourceId", value: account.resourceUrl },
  ] });
  if (!link) return false;
  const consents = await adapter.findMany<{ resources?: string[]; scopes: string[] }>({ model: "oauthConsent", where: [
    { field: "clientId", value: claims.client_id }, { field: "userId", value: claims.sub },
  ] });
  return consents.some((consent) => consent.resources?.length === 1 && consent.resources[0] === account.resourceUrl && scopes.every((scope) => consent.scopes.includes(scope)));
}
