import { getAccountConfig } from "@/src/accounts";
import {
  createProtectedResourceMetadataHandler,
  protectedResourceMetadataOptions,
} from "@/src/auth/resource-metadata";
import { GatewayConfigurationError, getGatewayConfig } from "@/src/config";
import { unavailableResponse } from "@/src/http/request-boundary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const config = getGatewayConfig();
    return createProtectedResourceMetadataHandler(getAccountConfig(config, "personal"), config)(request);
  } catch (error) {
    if (error instanceof GatewayConfigurationError) return unavailableResponse();
    return unavailableResponse();
  }
}

export const OPTIONS = protectedResourceMetadataOptions;
