import { z } from "zod";

import { ApprovedSendInputSchema } from "./approval.js";
import {
  AccountAliasSchema,
  IsoDateTimeSchema,
  PositiveMessageIdSchema,
  UuidSchema,
} from "./primitives.js";
import {
  GetChatResultSchema,
  GetMessageResultSchema,
  ListChatMembersResultSchema,
  ListChatsResultSchema,
  ListMessagesResultSchema,
  PublicErrorSchema,
  SearchMessagesResultSchema,
} from "./results.js";
import {
  GetChatInputSchema,
  GetMessageInputSchema,
  ListChatMembersInputSchema,
  ListChatsInputSchema,
  ListMessagesInputSchema,
  SearchMessagesInputSchema,
} from "./tools.js";

export const WorkerOperationKindSchema = z.enum([
  "list_chats",
  "get_chat",
  "list_chat_members",
  "list_messages",
  "search_messages",
  "get_message",
  "approved_send",
]);
export type WorkerOperationKind = z.infer<typeof WorkerOperationKindSchema>;

const workerEnvelope = {
  jobId: UuidSchema,
  requestId: UuidSchema,
  account: AccountAliasSchema,
  deadlineAt: IsoDateTimeSchema,
} as const;

export const WorkerOperationSchema = z
  .discriminatedUnion("operation", [
    z.strictObject({
      ...workerEnvelope,
      operation: z.literal("list_chats"),
      input: ListChatsInputSchema,
    }),
    z.strictObject({
      ...workerEnvelope,
      operation: z.literal("get_chat"),
      input: GetChatInputSchema,
    }),
    z.strictObject({
      ...workerEnvelope,
      operation: z.literal("list_chat_members"),
      input: ListChatMembersInputSchema,
    }),
    z.strictObject({
      ...workerEnvelope,
      operation: z.literal("list_messages"),
      input: ListMessagesInputSchema,
    }),
    z.strictObject({
      ...workerEnvelope,
      operation: z.literal("search_messages"),
      input: SearchMessagesInputSchema,
    }),
    z.strictObject({
      ...workerEnvelope,
      operation: z.literal("get_message"),
      input: GetMessageInputSchema,
    }),
    z.strictObject({
      ...workerEnvelope,
      operation: z.literal("approved_send"),
      input: ApprovedSendInputSchema,
    }),
  ])
  .refine(
    (operation) =>
      operation.operation !== "approved_send" ||
      Date.parse(operation.deadlineAt) === Date.parse(operation.input.expiresAt),
    {
      message: "Approved-send deadline must equal the signed approval expiry",
      path: ["deadlineAt"],
    },
  );
export type WorkerOperation = z.infer<typeof WorkerOperationSchema>;

export const ApprovedSendResultSchema = z.strictObject({
  actionId: UuidSchema,
  telegramMessageId: PositiveMessageIdSchema,
  sentAt: IsoDateTimeSchema,
});
export type ApprovedSendResult = z.infer<typeof ApprovedSendResultSchema>;

const workerResultEnvelope = {
  jobId: UuidSchema,
  requestId: UuidSchema,
  account: AccountAliasSchema,
} as const;

export const WorkerSuccessSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    ...workerResultEnvelope,
    ok: z.literal(true),
    operation: z.literal("list_chats"),
    data: ListChatsResultSchema,
  }),
  z.strictObject({
    ...workerResultEnvelope,
    ok: z.literal(true),
    operation: z.literal("get_chat"),
    data: GetChatResultSchema,
  }),
  z.strictObject({
    ...workerResultEnvelope,
    ok: z.literal(true),
    operation: z.literal("list_chat_members"),
    data: ListChatMembersResultSchema,
  }),
  z.strictObject({
    ...workerResultEnvelope,
    ok: z.literal(true),
    operation: z.literal("list_messages"),
    data: ListMessagesResultSchema,
  }),
  z.strictObject({
    ...workerResultEnvelope,
    ok: z.literal(true),
    operation: z.literal("search_messages"),
    data: SearchMessagesResultSchema,
  }),
  z.strictObject({
    ...workerResultEnvelope,
    ok: z.literal(true),
    operation: z.literal("get_message"),
    data: GetMessageResultSchema,
  }),
  z.strictObject({
    ...workerResultEnvelope,
    ok: z.literal(true),
    operation: z.literal("approved_send"),
    data: ApprovedSendResultSchema,
  }),
]);
export type WorkerSuccess = z.infer<typeof WorkerSuccessSchema>;

export const WorkerFailureSchema = z.strictObject({
  ...workerResultEnvelope,
  ok: z.literal(false),
  operation: WorkerOperationKindSchema,
  error: PublicErrorSchema,
});
export type WorkerFailure = z.infer<typeof WorkerFailureSchema>;

export const WorkerResultSchema = z.union([WorkerSuccessSchema, WorkerFailureSchema]);
export type WorkerResult = z.infer<typeof WorkerResultSchema>;
