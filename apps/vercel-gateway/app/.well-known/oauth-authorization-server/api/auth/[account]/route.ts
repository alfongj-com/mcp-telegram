import { isAccountId } from "../../../../../../src/accounts";
import { handleAuthRequest } from "../../../../../../src/auth/auth-http";
import { getGatewayConfig } from "../../../../../../src/config";
import { unavailableResponse } from "../../../../../../src/http/request-boundary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ account: string }> }) {
  const { account } = await context.params;
  if (!isAccountId(account)) return new Response(null, { status: 404 });
  try {
    const { publicOrigin } = getGatewayConfig();
    return handleAuthRequest(account, new Request(`${publicOrigin}/api/auth/${account}/.well-known/oauth-authorization-server`));
  } catch { return unavailableResponse(); }
}
