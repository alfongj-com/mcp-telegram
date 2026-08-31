import { getGatewayConfig } from "@/src/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function response(status: number, body: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function GET(): Response {
  try {
    getGatewayConfig();
    return response(200, { status: "ok", service: "mcp-telegram-gateway", phase: "compatibility-spike" });
  } catch {
    return response(503, { status: "unavailable", service: "mcp-telegram-gateway" });
  }
}
