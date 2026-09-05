import { generateProtectedResourceMetadata, metadataCorsOptionsRequestHandler } from "mcp-handler";
import type { AccountConfig } from "../accounts";
import { REQUIRED_READ_SCOPE, PROPOSE_SCOPE } from "../accounts";
import type { GatewayConfig } from "../config";

export function createProtectedResourceMetadataHandler(account: AccountConfig, _config: GatewayConfig) {
  const metadata = generateProtectedResourceMetadata({
    authServerUrls: [account.authIssuer],
    resourceUrl: account.resourceUrl,
    additionalMetadata: {
      scopes_supported: [REQUIRED_READ_SCOPE, PROPOSE_SCOPE],
      bearer_methods_supported: ["header"],
    },
  });
  return (_request: Request): Response => Response.json(metadata, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export const protectedResourceMetadataOptions = metadataCorsOptionsRequestHandler();
