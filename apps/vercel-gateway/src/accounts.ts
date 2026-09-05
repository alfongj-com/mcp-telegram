import type { GatewayConfig } from "./config";

export const ACCOUNT_IDS = ["work", "personal"] as const;
export type AccountId = (typeof ACCOUNT_IDS)[number];

export const REQUIRED_READ_SCOPE = "mcp:read";
export const PROPOSE_SCOPE = "mcp:propose";

export interface AccountConfig {
  readonly id: AccountId;
  readonly label: "Work" | "Personal";
  readonly resourceUrl: string;
  readonly metadataPath: string;
  readonly authIssuer: string;
  readonly jwksUrl: string;
  readonly allowedSubjects: ReadonlySet<string>;
  readonly allowedClientIds: ReadonlySet<string>;
}

export function isAccountId(value: string): value is AccountId {
  return value === "work" || value === "personal";
}

export function getAccountConfig(config: GatewayConfig, account: AccountId): AccountConfig {
  const metadataPath = `/.well-known/oauth-protected-resource/mcp/${account}`;
  if (account === "work") {
    return Object.freeze({
      id: account,
      label: "Work",
      resourceUrl: `${config.publicOrigin}/mcp/work`,
      metadataPath,
      authIssuer: config.workAuthIssuer,
      jwksUrl: config.workJwksUrl,
      allowedSubjects: config.workAllowedSubjects,
      allowedClientIds: config.workAllowedClientIds,
    });
  }
  return Object.freeze({
    id: account,
    label: "Personal",
    resourceUrl: `${config.publicOrigin}/mcp/personal`,
    metadataPath,
    authIssuer: config.personalAuthIssuer,
    jwksUrl: config.personalJwksUrl,
    allowedSubjects: config.personalAllowedSubjects,
    allowedClientIds: config.personalAllowedClientIds,
  });
}
