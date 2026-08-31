import {
  WorkerOperationSchema,
  WorkerSuccessSchema,
  isApprovedSendReceiptFresh,
  verifyApprovalReceiptHmacSha256,
  verifyApprovedSendPayloadSha256,
  type ApprovedSendDigestPayload,
  type AccountAlias,
  type WorkerOperation,
  type WorkerSuccess,
} from "./model.js";
import { WorkerError } from "./errors.js";
import type { TelegramV1Port } from "./telegram-port.js";

function assertNever(value: never): never {
  throw new WorkerError("JOB_INVALID", { cause: value });
}

export async function dispatchOperation(
  fixedAccount: AccountAlias,
  rawOperation: WorkerOperation,
  telegram: TelegramV1Port,
  approvalReceiptSecret: Uint8Array,
  beforeSendDispatch: () => void,
  now: () => Date = () => new Date(),
): Promise<WorkerSuccess> {
  const parsedOperation = WorkerOperationSchema.safeParse(rawOperation);
  if (!parsedOperation.success) throw new WorkerError("JOB_INVALID", { cause: parsedOperation.error });
  const operation = parsedOperation.data;
  if (operation.account !== fixedAccount) throw new WorkerError("ACCOUNT_MISMATCH");
  if (Date.parse(operation.deadlineAt) <= now().getTime()) throw new WorkerError("JOB_EXPIRED");

  const envelope = {
    jobId: operation.jobId,
    requestId: operation.requestId,
    account: operation.account,
    ok: true as const,
    operation: operation.operation,
  };

  let result: WorkerSuccess;
  switch (operation.operation) {
    case "list_chats":
      result = { ...envelope, operation: "list_chats", data: await telegram.listChats(operation.input) };
      break;
    case "get_chat":
      result = { ...envelope, operation: "get_chat", data: await telegram.getChat(operation.input) };
      break;
    case "list_chat_members":
      result = {
        ...envelope,
        operation: "list_chat_members",
        data: await telegram.listChatMembers(operation.input),
      };
      break;
    case "list_messages":
      result = { ...envelope, operation: "list_messages", data: await telegram.listMessages(operation.input) };
      break;
    case "search_messages":
      result = {
        ...envelope,
        operation: "search_messages",
        data: await telegram.searchMessages(operation.input),
      };
      break;
    case "get_message":
      result = { ...envelope, operation: "get_message", data: await telegram.getMessage(operation.input) };
      break;
    case "approved_send": {
      const input = operation.input;
      const signedPayloadBase = {
        account: operation.account,
        actionId: input.actionId,
        approvalId: input.approvalId,
        requesterSubjectSha256: input.requesterSubjectSha256,
        oauthClientIdSha256: input.oauthClientIdSha256,
        approverSubjectSha256: input.approverSubjectSha256,
        peer: input.peer,
        text: input.text,
        telegramRandomId: input.telegramRandomId,
        approvedAt: input.approvedAt,
        expiresAt: input.expiresAt,
      } as const;
      const signedPayload: ApprovedSendDigestPayload =
        input.kind === "reply"
          ? { ...signedPayloadBase, kind: "reply", replyToMessageId: input.replyToMessageId }
          : { ...signedPayloadBase, kind: "send" };
      if (
        !verifyApprovedSendPayloadSha256(signedPayload, input.payloadSha256) ||
        !verifyApprovalReceiptHmacSha256(signedPayload, input.approvalReceiptHmacSha256, approvalReceiptSecret) ||
        !isApprovedSendReceiptFresh(signedPayload, now().getTime())
      ) {
        throw new WorkerError("JOB_INVALID");
      }
      const sent = await telegram.sendApprovedText(
        {
          peer: input.peer,
          text: input.text,
          ...(input.kind === "reply" ? { replyToMessageId: input.replyToMessageId } : {}),
          telegramRandomId: input.telegramRandomId,
        },
        () => {
          beforeSendDispatch();
          if (Date.parse(operation.deadlineAt) <= now().getTime()) throw new WorkerError("JOB_EXPIRED");
          if (
            !verifyApprovedSendPayloadSha256(signedPayload, input.payloadSha256) ||
            !verifyApprovalReceiptHmacSha256(
              signedPayload,
              input.approvalReceiptHmacSha256,
              approvalReceiptSecret,
            ) ||
            !isApprovedSendReceiptFresh(signedPayload, now().getTime())
          ) {
            throw new WorkerError("JOB_EXPIRED");
          }
        },
      );
      result = {
        ...envelope,
        operation: "approved_send",
        data: { actionId: input.actionId, telegramMessageId: sent.messageId, sentAt: now().toISOString() },
      };
      break;
    }
    default:
      return assertNever(operation);
  }
  const parsedResult = WorkerSuccessSchema.safeParse(result);
  if (!parsedResult.success) {
    // A malformed confirmation is not evidence that an approved send failed.
    // Never let a downstream protocol error classify a possibly sent message as
    // retryable or authorize a replacement random_id.
    if (operation.operation === "approved_send") {
      throw new WorkerError("SEND_OUTCOME_UNKNOWN", { outcomeUnknown: true, cause: parsedResult.error });
    }
    throw new WorkerError("UPSTREAM_PROTOCOL_ERROR", { cause: parsedResult.error });
  }
  return parsedResult.data;
}
