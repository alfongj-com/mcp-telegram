import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AccountConfig } from "../../accounts";
import { isGatewayAuthExtra } from "../../auth/verify-token";

const statusInputSchema = z.object({}).strict();
const statusOutputSchema = z
  .object({
    account: z.enum(["work", "personal"]),
    phase: z.literal("compatibility-spike"),
    telegramConnected: z.literal(false),
  })
  .strict();

export const COMPATIBILITY_TOOL_NAME = "telegram_gateway_status";

export function registerCompatibilityTools(server: McpServer, account: AccountConfig): void {
  server.registerTool(
    COMPATIBILITY_TOOL_NAME,
    {
      title: `${account.label} Telegram gateway status`,
      description:
        "Verify that this authenticated, account-isolated Telegram MCP gateway is reachable. This compatibility tool does not connect to Telegram or return Telegram data.",
      inputSchema: statusInputSchema,
      outputSchema: statusOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (_input, context) => {
      const authInfo = context.http?.authInfo;
      if (!authInfo || !isGatewayAuthExtra(authInfo.extra) || authInfo.extra.account !== account.id) {
        return {
          content: [{ type: "text" as const, text: "Authorization context mismatch." }],
          isError: true,
        };
      }

      const status = {
        account: account.id,
        phase: "compatibility-spike" as const,
        telegramConnected: false as const,
      };
      return {
        content: [
          {
            type: "text" as const,
            text: `${account.label} Telegram MCP authentication is working. Telegram is not connected in this compatibility spike.`,
          },
        ],
        structuredContent: status,
      };
    },
  );
}
