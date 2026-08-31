import { z } from "zod";

import { HOSTED_V1_LIMITS } from "./limits.js";
import {
  CanonicalPeerSchema,
  OpaqueCursorSchema,
  OutboundMessageTextSchema,
  PositiveMessageIdSchema,
  SearchQuerySchema,
  UuidSchema,
} from "./primitives.js";

export const TOOL_NAMES = [
  "list_chats",
  "get_chat",
  "list_chat_members",
  "list_messages",
  "search_messages",
  "get_message",
  "propose_send",
  "propose_reply",
  "get_send_status",
] as const;

export const ToolNameSchema = z.enum(TOOL_NAMES);
export type ToolName = z.infer<typeof ToolNameSchema>;

export const ListChatsInputSchema = z.strictObject({
  limit: z
    .number()
    .int()
    .min(1)
    .max(HOSTED_V1_LIMITS.listChats.max)
    .default(HOSTED_V1_LIMITS.listChats.default),
  cursor: OpaqueCursorSchema.optional(),
});
export type ListChatsInput = z.infer<typeof ListChatsInputSchema>;

export const GetChatInputSchema = z.strictObject({
  peer: CanonicalPeerSchema,
});
export type GetChatInput = z.infer<typeof GetChatInputSchema>;

export const ListChatMembersInputSchema = z.strictObject({
  peer: CanonicalPeerSchema,
  limit: z
    .number()
    .int()
    .min(1)
    .max(HOSTED_V1_LIMITS.listChatMembers.max)
    .default(HOSTED_V1_LIMITS.listChatMembers.default),
  cursor: OpaqueCursorSchema.optional(),
});
export type ListChatMembersInput = z.infer<typeof ListChatMembersInputSchema>;

export const ListMessagesInputSchema = z.strictObject({
  peer: CanonicalPeerSchema,
  limit: z
    .number()
    .int()
    .min(1)
    .max(HOSTED_V1_LIMITS.listMessages.max)
    .default(HOSTED_V1_LIMITS.listMessages.default),
  cursor: OpaqueCursorSchema.optional(),
});
export type ListMessagesInput = z.infer<typeof ListMessagesInputSchema>;

export const SearchMessagesInputSchema = z.strictObject({
  query: SearchQuerySchema,
  peer: CanonicalPeerSchema,
  limit: z
    .number()
    .int()
    .min(1)
    .max(HOSTED_V1_LIMITS.searchMessages.max)
    .default(HOSTED_V1_LIMITS.searchMessages.default),
  cursor: OpaqueCursorSchema.optional(),
});
export type SearchMessagesInput = z.infer<typeof SearchMessagesInputSchema>;

export const GetMessageInputSchema = z.strictObject({
  peer: CanonicalPeerSchema,
  messageId: PositiveMessageIdSchema,
});
export type GetMessageInput = z.infer<typeof GetMessageInputSchema>;

export const ProposeSendInputSchema = z.strictObject({
  peer: CanonicalPeerSchema,
  text: OutboundMessageTextSchema,
});
export type ProposeSendInput = z.infer<typeof ProposeSendInputSchema>;

export const ProposeReplyInputSchema = z.strictObject({
  peer: CanonicalPeerSchema,
  replyToMessageId: PositiveMessageIdSchema,
  text: OutboundMessageTextSchema,
});
export type ProposeReplyInput = z.infer<typeof ProposeReplyInputSchema>;

export const GetSendStatusInputSchema = z.strictObject({
  actionId: UuidSchema,
});
export type GetSendStatusInput = z.infer<typeof GetSendStatusInputSchema>;

export const ToolCallSchema = z.discriminatedUnion("tool", [
  z.strictObject({ tool: z.literal("list_chats"), input: ListChatsInputSchema }),
  z.strictObject({ tool: z.literal("get_chat"), input: GetChatInputSchema }),
  z.strictObject({
    tool: z.literal("list_chat_members"),
    input: ListChatMembersInputSchema,
  }),
  z.strictObject({ tool: z.literal("list_messages"), input: ListMessagesInputSchema }),
  z.strictObject({
    tool: z.literal("search_messages"),
    input: SearchMessagesInputSchema,
  }),
  z.strictObject({ tool: z.literal("get_message"), input: GetMessageInputSchema }),
  z.strictObject({ tool: z.literal("propose_send"), input: ProposeSendInputSchema }),
  z.strictObject({ tool: z.literal("propose_reply"), input: ProposeReplyInputSchema }),
  z.strictObject({
    tool: z.literal("get_send_status"),
    input: GetSendStatusInputSchema,
  }),
]);
export type ToolCall = z.infer<typeof ToolCallSchema>;
