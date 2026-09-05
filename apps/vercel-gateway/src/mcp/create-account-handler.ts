import type { JWTPayload, JWTVerifyGetKey } from "jose";
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { getAccountConfig, REQUIRED_READ_SCOPE, type AccountId } from "../accounts";
import { createTokenVerifier } from "../auth/verify-token";
import { getBetterAuthServer, isAccountTokenActive } from "../auth/better-auth-server";
import { GatewayConfigurationError, getGatewayConfig, type GatewayConfig } from "../config";
import {
  internalErrorResponse,
  unavailableResponse,
  withMcpRequestBoundary,
  type WebHandler,
} from "../http/request-boundary";
import { registerCompatibilityTools } from "./tools/compatibility";

const GATEWAY_VERSION = "0.1.0";

export interface AccountHandlerDependencies {
  readonly keyResolver?: JWTVerifyGetKey;
  readonly isActive?: (claims: JWTPayload) => Promise<boolean>;
}

export function createAccountMcpHandler(
  accountId: AccountId,
  config: GatewayConfig,
  dependencies: AccountHandlerDependencies = {},
): WebHandler {
  const account = getAccountConfig(config, accountId);
  const mcpHandler = createMcpHandler(
    (server) => {
      registerCompatibilityTools(server, account);
    },
    {
      serverInfo: { name: `mcp-telegram-${account.id}`, version: GATEWAY_VERSION },
      instructions:
        "This is an authenticated compatibility endpoint. It currently exposes only a harmless gateway-status tool and has no Telegram connection.",
      verboseLogs: false,
      maxSubscriptions: 0,
    },
  );

  const authenticatedHandler = withMcpAuth(
    mcpHandler,
    createTokenVerifier(account, config, {
      keyResolver: dependencies.keyResolver,
      isActive: dependencies.isActive ?? ((claims) => isAccountTokenActive(getBetterAuthServer(accountId, config), account, claims)),
    }),
    {
      required: true,
      requiredScopes: [REQUIRED_READ_SCOPE],
      // In mcp-handler 2.1.x this option is the public origin used to construct
      // the resource_metadata challenge, despite the option's resourceUrl name.
      resourceUrl: config.publicOrigin,
      resourceMetadataPath: account.metadataPath,
    },
  );

  return withMcpRequestBoundary(account, config, authenticatedHandler);
}

const productionHandlers = new Map<AccountId, WebHandler>();

export async function handleAccountMcpRequest(account: AccountId, request: Request): Promise<Response> {
  try {
    let handler = productionHandlers.get(account);
    if (!handler) {
      handler = createAccountMcpHandler(account, getGatewayConfig());
      productionHandlers.set(account, handler);
    }
    return await handler(request);
  } catch (error) {
    if (error instanceof GatewayConfigurationError) return unavailableResponse();
    // Keep logs useful without serializing request data, bearer tokens, JWT claims, or upstream errors.
    console.error("[vercel-gateway] MCP request failed");
    return internalErrorResponse();
  }
}
