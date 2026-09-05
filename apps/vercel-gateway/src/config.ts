const MAX_LIST_ITEMS = 64;
const MAX_LIST_ITEM_LENGTH = 512;

export type GatewayEnvironment = "development" | "test" | "production";

export interface GatewayConfig {
  readonly publicOrigin: string;
  readonly workAuthIssuer: string;
  readonly personalAuthIssuer: string;
  readonly workJwksUrl: string;
  readonly personalJwksUrl: string;
  readonly environment: GatewayEnvironment;
  readonly workAllowedSubjects: ReadonlySet<string>;
  readonly personalAllowedSubjects: ReadonlySet<string>;
  readonly workAllowedClientIds: ReadonlySet<string>;
  readonly personalAllowedClientIds: ReadonlySet<string>;
  readonly allowedOrigins: ReadonlySet<string>;
}

export class GatewayConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayConfigurationError";
  }
}

function parseEnvironment(value: string | undefined): GatewayEnvironment {
  if (value === undefined || value === "") return "development";
  if (value === "development" || value === "test" || value === "production") return value;
  throw new GatewayConfigurationError("NODE_ENV must be development, test, or production");
}

function parseOrigin(name: string, raw: string | undefined, allowLocalHttp: boolean): string {
  if (!raw) throw new GatewayConfigurationError(`${name} is required`);

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new GatewayConfigurationError(`${name} must be an absolute URL`);
  }

  const localHttp =
    allowLocalHttp &&
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
  if (url.protocol !== "https:" && !localHttp) {
    throw new GatewayConfigurationError(`${name} must use HTTPS`);
  }
  if (url.username || url.password) {
    throw new GatewayConfigurationError(`${name} must not contain credentials`);
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new GatewayConfigurationError(`${name} must be an origin without a path, query, or fragment`);
  }

  return url.origin;
}

function parseAllowlist(name: string, raw: string | undefined): ReadonlySet<string> {
  // An unconfigured account/client is denied, without preventing public OAuth
  // discovery for a different account. Empty must never mean unrestricted.
  if (raw === undefined || raw === "") return new Set();
  const items = raw.split(",").map((item) => item.trim());
  if (items.some((item) => item.length === 0)) {
    throw new GatewayConfigurationError(`${name} must not contain empty entries`);
  }
  if (items.length > MAX_LIST_ITEMS) {
    throw new GatewayConfigurationError(`${name} contains too many entries`);
  }
  for (const item of items) {
    if (item.length > MAX_LIST_ITEM_LENGTH || /[\u0000-\u001F\u007F]/.test(item)) {
      throw new GatewayConfigurationError(`${name} contains an invalid entry`);
    }
  }
  return new Set(items);
}

function parseAllowedOrigins(
  raw: string | undefined,
  environment: GatewayEnvironment,
  publicOrigin: string,
): ReadonlySet<string> {
  const origins = new Set<string>([publicOrigin]);
  if (!raw) return origins;

  const entries = raw.split(",").map((entry) => entry.trim());
  if (entries.length > MAX_LIST_ITEMS || entries.some((entry) => entry.length === 0)) {
    throw new GatewayConfigurationError("MCP_ALLOWED_ORIGINS is invalid");
  }
  for (const entry of entries) {
    origins.add(parseOrigin("MCP_ALLOWED_ORIGINS", entry, environment !== "production"));
  }
  return origins;
}

export function parseGatewayConfig(env: NodeJS.ProcessEnv): GatewayConfig {
  const environment = parseEnvironment(env.NODE_ENV);
  const publicOrigin = parseOrigin("MCP_PUBLIC_ORIGIN", env.MCP_PUBLIC_ORIGIN, environment !== "production");
  // Better Auth runs here, with separate issuers, cookie namespaces, signing
  // keys, and PostgreSQL schemas for each account. No external auth vendor.
  // Never derive these URLs from forwarded headers, tokens, or discovery input.
  const workAuthIssuer = `${publicOrigin}/api/auth/work`;
  const personalAuthIssuer = `${publicOrigin}/api/auth/personal`;

  return Object.freeze({
    publicOrigin,
    workAuthIssuer,
    personalAuthIssuer,
    workJwksUrl: `${workAuthIssuer}/jwks`,
    personalJwksUrl: `${personalAuthIssuer}/jwks`,
    environment,
    workAllowedSubjects: parseAllowlist("MCP_WORK_ALLOWED_SUBJECTS", env.MCP_WORK_ALLOWED_SUBJECTS),
    personalAllowedSubjects: parseAllowlist("MCP_PERSONAL_ALLOWED_SUBJECTS", env.MCP_PERSONAL_ALLOWED_SUBJECTS),
    workAllowedClientIds: parseAllowlist("MCP_WORK_ALLOWED_CLIENT_IDS", env.MCP_WORK_ALLOWED_CLIENT_IDS),
    personalAllowedClientIds: parseAllowlist(
      "MCP_PERSONAL_ALLOWED_CLIENT_IDS",
      env.MCP_PERSONAL_ALLOWED_CLIENT_IDS,
    ),
    allowedOrigins: parseAllowedOrigins(env.MCP_ALLOWED_ORIGINS, environment, publicOrigin),
  });
}

let cachedConfig: GatewayConfig | undefined;

export function getGatewayConfig(): GatewayConfig {
  cachedConfig ??= parseGatewayConfig(process.env);
  return cachedConfig;
}

export function resetGatewayConfigForTests(): void {
  cachedConfig = undefined;
}
