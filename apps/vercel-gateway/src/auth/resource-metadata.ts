import { metadataCorsOptionsRequestHandler, protectedResourceHandler } from "mcp-handler";
import type { AccountConfig } from "../accounts";
import type { GatewayConfig } from "../config";

export function createProtectedResourceMetadataHandler(account: AccountConfig, config: GatewayConfig) {
  return protectedResourceHandler({
    authServerUrls: [config.authIssuer],
    resourceUrl: account.resourceUrl,
  });
}

export const protectedResourceMetadataOptions = metadataCorsOptionsRequestHandler();
