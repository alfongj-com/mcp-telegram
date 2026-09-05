import type { AccountConfig } from "../accounts";
import { GatewayConfigurationError, type GatewayConfig } from "../config";

export interface AuthRuntimeConfig {
  readonly secret: string;
  readonly databaseUrl: string;
  readonly schema: "telegram_auth_work" | "telegram_auth_personal";
}

export function parseAuthRuntimeConfig(
  account: AccountConfig,
  config: GatewayConfig,
  env: NodeJS.ProcessEnv,
): AuthRuntimeConfig {
  const prefix = `MCP_${account.id.toUpperCase()}_AUTH`;
  const secret = env[`${prefix}_SECRET`];
  const databaseUrl = env[`${prefix}_DATABASE_URL`];
  const fail = (): never => { throw new GatewayConfigurationError("Account authentication is not configured"); };
  // Exactly 32 random bytes, base64url encoded. Never reuse the other account's key.
  if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(secret) ||
      Buffer.from(secret, "base64url").toString("base64url") !== secret ||
      new Set(Buffer.from(secret, "base64url")).size < 16) return fail();
  const other = account.id === "work" ? "PERSONAL" : "WORK";
  if (secret === env[`MCP_${other}_AUTH_SECRET`]) return fail();
  if (!databaseUrl || env.NODE_TLS_REJECT_UNAUTHORIZED === "0") return fail();
  try {
    const url = new URL(databaseUrl);
    const local = config.environment !== "production" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.username || !url.password ||
        !url.pathname || url.pathname === "/" || url.hash) return fail();
    // No caller-controlled pg options/search_path, SSL downgrade, or certificate paths.
    if ([...url.searchParams.keys()].some((key) => key !== "sslmode") || url.searchParams.getAll("sslmode").length !== 1) return fail();
    if (!local && url.searchParams.get("sslmode") !== "verify-full") return fail();
    if (local && !["verify-full", "disable"].includes(url.searchParams.get("sslmode") ?? "")) return fail();
    // Separate production runtime credentials; never fall back to DATABASE_URL/admin.
    if (config.environment === "production" && url.username !== `telegram_auth_${account.id}`) return fail();
  } catch { return fail(); }
  return { secret, databaseUrl, schema: `telegram_auth_${account.id}` };
}
