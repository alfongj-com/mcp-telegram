import {
  authorizationServerMetadataOptions,
  createAuthorizationServerMetadataProxy,
} from "@/src/auth/authorization-server-proxy";
import { GatewayConfigurationError, getGatewayConfig } from "@/src/config";
import { unavailableResponse } from "@/src/http/request-boundary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    return createAuthorizationServerMetadataProxy(getGatewayConfig())(request);
  } catch (error) {
    if (error instanceof GatewayConfigurationError) return unavailableResponse();
    return unavailableResponse();
  }
}

export const OPTIONS = authorizationServerMetadataOptions;
