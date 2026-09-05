import { handleAccountMcpRequest } from "@/src/mcp/create-account-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  return handleAccountMcpRequest("personal", request);
}

export async function POST(request: Request): Promise<Response> {
  return handleAccountMcpRequest("personal", request);
}

export async function OPTIONS(request: Request): Promise<Response> {
  return handleAccountMcpRequest("personal", request);
}
