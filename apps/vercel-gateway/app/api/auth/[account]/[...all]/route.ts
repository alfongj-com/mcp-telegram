import { isAccountId } from "../../../../../src/accounts";
import { handleAuthRequest } from "../../../../../src/auth/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function handle(request: Request, context: { params: Promise<{ account: string; all: string[] }> }) {
  const { account } = await context.params;
  if (!isAccountId(account)) return new Response(null, { status: 404 });
  return handleAuthRequest(account, request);
}

export { handle as GET, handle as POST };
