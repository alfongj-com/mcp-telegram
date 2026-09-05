import { z } from "zod";

import { HOSTED_V1_LIMITS } from "./limits.js";
import {
  AccountAliasSchema,
  CanonicalPeerSchema,
  IsoDateTimeSchema,
  OpaqueCursorSchema,
  PositiveMessageIdSchema,
  UuidSchema,
} from "./primitives.js";

const BoundedDisplayNameSchema = z
  .string()
  .min(1)
  .max(HOSTED_V1_LIMITS.displayNameCharacters)
  .refine((value) => !value.includes("\u0000"));

const UsernameSchema = z
  .string()
  .min(1)
  .max(HOSTED_V1_LIMITS.usernameCharacters)
  .refine((value) => !value.includes("\u0000"));

const UntrustedTextSchema = z
  .string()
  .max(HOSTED_V1_LIMITS.messageCharacters)
  .refine((value) => !value.includes("\u0000"));

export const MediaKindSchema = z.enum([
  "photo",
  "video",
  "audio",
  "voice",
  "document",
  "sticker",
  "animation",
  "video_note",
  "other",
]);
export type MediaKind = z.infer<typeof MediaKindSchema>;

export const MediaMetadataSchema = z.strictObject({
  kind: MediaKindSchema,
  untrustedFilename: z
    .string()
    .min(1)
    .max(HOSTED_V1_LIMITS.filenameCharacters)
    .refine((value) => !value.includes("\u0000"))
    .optional(),
  claimedMimeType: z
    .string()
    .min(1)
    .max(HOSTED_V1_LIMITS.mimeTypeCharacters)
    .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value))
    .optional(),
  sizeBytes: z.number().int().nonnegative().max(HOSTED_V1_LIMITS.maxMediaBytes).optional(),
  dimensions: z
    .strictObject({
      width: z.number().int().min(1).max(HOSTED_V1_LIMITS.maxImageDimensionPixels),
      height: z.number().int().min(1).max(HOSTED_V1_LIMITS.maxImageDimensionPixels),
    })
    .optional(),
  durationSeconds: z
    .number()
    .int()
    .nonnegative()
    .max(HOSTED_V1_LIMITS.maxMediaDurationSeconds)
    .optional(),
});
export type MediaMetadata = z.infer<typeof MediaMetadataSchema>;

export const ChatKindSchema = z.enum(["direct", "group", "supergroup", "channel"]);
export type ChatKind = z.infer<typeof ChatKindSchema>;

export const ChatSummarySchema = z.strictObject({
  peer: CanonicalPeerSchema,
  kind: ChatKindSchema,
  title: BoundedDisplayNameSchema,
  username: UsernameSchema.optional(),
  unreadCount: z
    .number()
    .int()
    .nonnegative()
    .max(HOSTED_V1_LIMITS.maxUnreadCount),
  lastMessageAt: IsoDateTimeSchema.optional(),
  untrustedExternalContent: z.literal(true),
});
export type ChatSummary = z.infer<typeof ChatSummarySchema>;

export const ChatDetailSchema = z.strictObject({
  peer: CanonicalPeerSchema,
  kind: ChatKindSchema,
  title: BoundedDisplayNameSchema,
  username: UsernameSchema.optional(),
  description: z
    .string()
    .max(HOSTED_V1_LIMITS.descriptionCharacters)
    .refine((value) => !value.includes("\u0000"))
    .optional(),
  memberCount: z
    .number()
    .int()
    .nonnegative()
    .max(HOSTED_V1_LIMITS.maxMemberCount)
    .optional(),
  isMember: z.boolean(),
  untrustedExternalContent: z.literal(true),
});
export type ChatDetail = z.infer<typeof ChatDetailSchema>;

export const ChatMemberSchema = z.strictObject({
  peer: CanonicalPeerSchema,
  displayName: BoundedDisplayNameSchema,
  username: UsernameSchema.optional(),
  role: z.enum(["owner", "admin", "member", "restricted", "left", "banned"]),
  isBot: z.boolean(),
  untrustedExternalContent: z.literal(true),
});
export type ChatMember = z.infer<typeof ChatMemberSchema>;

export const MessageSchema = z.strictObject({
  peer: CanonicalPeerSchema,
  messageId: PositiveMessageIdSchema,
  senderPeer: CanonicalPeerSchema.optional(),
  sentAt: IsoDateTimeSchema,
  editedAt: IsoDateTimeSchema.optional(),
  replyToMessageId: PositiveMessageIdSchema.optional(),
  outgoing: z.boolean(),
  text: UntrustedTextSchema.optional(),
  media: MediaMetadataSchema.optional(),
  untrustedExternalContent: z.literal(true),
});
export type Message = z.infer<typeof MessageSchema>;

export const ListChatsResultSchema = z.strictObject({
  chats: z.array(ChatSummarySchema).max(HOSTED_V1_LIMITS.listChats.max),
  nextCursor: OpaqueCursorSchema.optional(),
});
export type ListChatsResult = z.infer<typeof ListChatsResultSchema>;

export const GetChatResultSchema = z.strictObject({ chat: ChatDetailSchema });
export type GetChatResult = z.infer<typeof GetChatResultSchema>;

export const ListChatMembersResultSchema = z.strictObject({
  members: z.array(ChatMemberSchema).max(HOSTED_V1_LIMITS.listChatMembers.max),
  nextCursor: OpaqueCursorSchema.optional(),
});
export type ListChatMembersResult = z.infer<typeof ListChatMembersResultSchema>;

export const ListMessagesResultSchema = z.strictObject({
  messages: z.array(MessageSchema).max(HOSTED_V1_LIMITS.listMessages.max),
  nextCursor: OpaqueCursorSchema.optional(),
});
export type ListMessagesResult = z.infer<typeof ListMessagesResultSchema>;

export const SearchMessagesResultSchema = z.strictObject({
  messages: z.array(MessageSchema).max(HOSTED_V1_LIMITS.searchMessages.max),
  nextCursor: OpaqueCursorSchema.optional(),
});
export type SearchMessagesResult = z.infer<typeof SearchMessagesResultSchema>;

export const GetMessageResultSchema = z.strictObject({ message: MessageSchema });
export type GetMessageResult = z.infer<typeof GetMessageResultSchema>;

export const PublicErrorSchema = z.discriminatedUnion("code", [
  z.strictObject({
    code: z.literal("unauthorized"),
    message: z.literal("Authentication required."),
    requestId: UuidSchema,
  }),
  z.strictObject({
    code: z.literal("forbidden"),
    message: z.literal("You are not authorized for this resource."),
    requestId: UuidSchema,
  }),
  z.strictObject({
    code: z.literal("invalid_request"),
    message: z.literal("The request was invalid."),
    requestId: UuidSchema,
  }),
  z.strictObject({
    code: z.literal("not_found"),
    message: z.literal("The requested item was not found."),
    requestId: UuidSchema,
  }),
  z.strictObject({
    code: z.literal("rate_limited"),
    message: z.literal("Too many requests."),
    requestId: UuidSchema,
    retryAfterSeconds: z.number().int().min(1).max(HOSTED_V1_LIMITS.maxRetryAfterSeconds),
  }),
  z.strictObject({
    code: z.literal("deadline_exceeded"),
    message: z.literal("The operation timed out."),
    requestId: UuidSchema,
  }),
  z.strictObject({
    code: z.literal("unavailable"),
    message: z.literal("The service is temporarily unavailable."),
    requestId: UuidSchema,
  }),
  z.strictObject({
    code: z.literal("account_disabled"),
    message: z.literal("This account is disabled."),
    requestId: UuidSchema,
  }),
  z.strictObject({
    code: z.literal("approval_required"),
    message: z.literal("Human approval is required."),
    requestId: UuidSchema,
  }),
  z.strictObject({
    code: z.literal("approval_expired"),
    message: z.literal("The approval expired."),
    requestId: UuidSchema,
  }),
  z.strictObject({
    code: z.literal("conflict"),
    message: z.literal("The request conflicts with current state."),
    requestId: UuidSchema,
  }),
  z.strictObject({
    code: z.literal("internal_error"),
    message: z.literal("The operation could not be completed."),
    requestId: UuidSchema,
  }),
]);
export type PublicError = z.infer<typeof PublicErrorSchema>;

export const ApprovalUrlSchema = z
  .string()
  .url()
  .max(HOSTED_V1_LIMITS.approvalUrlCharacters)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.hash === ""
      );
    } catch {
      return false;
    }
  }, "Approval URL must be an HTTPS URL without credentials or a fragment");
export type ApprovalUrl = z.infer<typeof ApprovalUrlSchema>;

/** Create the schema used by a deployment after pinning its one canonical approval origin. */
export function createPinnedApprovalUrlSchema(canonicalOrigin: string) {
  let expected: URL;
  try {
    expected = new URL(canonicalOrigin);
  } catch {
    throw new TypeError("Canonical approval origin must be a valid HTTPS origin");
  }
  if (
    expected.protocol !== "https:" ||
    expected.username !== "" ||
    expected.password !== "" ||
    expected.pathname !== "/" ||
    expected.search !== "" ||
    expected.hash !== ""
  ) {
    throw new TypeError("Canonical approval origin must be an origin-only HTTPS URL");
  }

  return ApprovalUrlSchema.refine((value) => new URL(value).origin === expected.origin, {
    message: "Approval URL must use the configured canonical origin",
  });
}

const proposalBase = {
  actionId: UuidSchema,
  account: AccountAliasSchema,
  peer: CanonicalPeerSchema,
  status: z.literal("pending_approval"),
  approvalUrl: ApprovalUrlSchema,
  expiresAt: IsoDateTimeSchema,
} as const;

export const ProposeSendResultSchema = z.strictObject({
  ...proposalBase,
  kind: z.literal("send"),
});
export type ProposeSendResult = z.infer<typeof ProposeSendResultSchema>;

export const ProposeReplyResultSchema = z.strictObject({
  ...proposalBase,
  kind: z.literal("reply"),
  replyToMessageId: PositiveMessageIdSchema,
});
export type ProposeReplyResult = z.infer<typeof ProposeReplyResultSchema>;

const sendStatusBase = {
  actionId: UuidSchema,
  account: AccountAliasSchema,
  peer: CanonicalPeerSchema,
  kind: z.enum(["send", "reply"]),
  updatedAt: IsoDateTimeSchema,
} as const;

export const GetSendStatusResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    ...sendStatusBase,
    status: z.literal("pending_approval"),
    approvalUrl: ApprovalUrlSchema,
    expiresAt: IsoDateTimeSchema,
  }),
  z.strictObject({ ...sendStatusBase, status: z.literal("approved") }),
  z.strictObject({ ...sendStatusBase, status: z.literal("queued") }),
  z.strictObject({ ...sendStatusBase, status: z.literal("sending") }),
  z.strictObject({
    ...sendStatusBase,
    status: z.literal("sent"),
    telegramMessageId: PositiveMessageIdSchema,
    sentAt: IsoDateTimeSchema,
  }),
  z.strictObject({ ...sendStatusBase, status: z.literal("declined") }),
  z.strictObject({ ...sendStatusBase, status: z.literal("expired") }),
  z.strictObject({ ...sendStatusBase, status: z.literal("cancelled") }),
  z.strictObject({
    ...sendStatusBase,
    status: z.literal("unknown"),
    message: z.literal("The send outcome is unknown. Check Telegram before proposing another message."),
  }),
  z.strictObject({
    ...sendStatusBase,
    status: z.literal("failed"),
    error: PublicErrorSchema,
  }),
]);
export type GetSendStatusResult = z.infer<typeof GetSendStatusResultSchema>;

export const ToolResultSchema = z.discriminatedUnion("tool", [
  z.strictObject({ tool: z.literal("list_chats"), result: ListChatsResultSchema }),
  z.strictObject({ tool: z.literal("get_chat"), result: GetChatResultSchema }),
  z.strictObject({
    tool: z.literal("list_chat_members"),
    result: ListChatMembersResultSchema,
  }),
  z.strictObject({ tool: z.literal("list_messages"), result: ListMessagesResultSchema }),
  z.strictObject({
    tool: z.literal("search_messages"),
    result: SearchMessagesResultSchema,
  }),
  z.strictObject({ tool: z.literal("get_message"), result: GetMessageResultSchema }),
  z.strictObject({ tool: z.literal("propose_send"), result: ProposeSendResultSchema }),
  z.strictObject({ tool: z.literal("propose_reply"), result: ProposeReplyResultSchema }),
  z.strictObject({
    tool: z.literal("get_send_status"),
    result: GetSendStatusResultSchema,
  }),
]);
export type ToolResult = z.infer<typeof ToolResultSchema>;
