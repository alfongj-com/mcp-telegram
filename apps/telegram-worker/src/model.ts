export {
  AccountAliasSchema,
  CanonicalPeerSchema,
  GetChatResultSchema,
  GetMessageResultSchema,
  ListChatMembersResultSchema,
  ListChatsResultSchema,
  ListMessagesResultSchema,
  SearchMessagesResultSchema,
  WorkerOperationSchema,
  WorkerResultSchema,
  WorkerSuccessSchema,
  isApprovedSendReceiptFresh,
  verifyApprovalReceiptHmacSha256,
  verifyApprovedSendPayloadSha256,
} from "@alfongj/telegram-hosted-contracts";

export type {
  AccountAlias,
  ApprovedSendDigestPayload,
  CanonicalPeer,
  ChatDetail,
  ChatMember,
  ChatSummary,
  GetChatInput,
  GetChatResult,
  GetMessageInput,
  GetMessageResult,
  ListChatMembersInput,
  ListChatMembersResult,
  ListChatsInput,
  ListChatsResult,
  ListMessagesInput,
  ListMessagesResult,
  MediaMetadata,
  Message,
  SearchMessagesInput,
  SearchMessagesResult,
  WorkerOperation,
  WorkerResult,
  WorkerSuccess,
} from "@alfongj/telegram-hosted-contracts";

export interface Lease {
  token: string;
  epoch: string;
  expiresAt: string;
}

export type ClaimedJob = {
  leaseEpoch: string;
  attempt: number;
  operation: import("@alfongj/telegram-hosted-contracts").WorkerOperation;
};

export interface WorkerIdentity {
  account: import("@alfongj/telegram-hosted-contracts").AccountAlias;
  installationId: string;
  instanceId: string;
  expectedTelegramUserId: string;
  workerVersion: string;
}

export type SafeJobFailure = {
  code: SafeErrorCode;
  retryable: boolean;
  outcome: "failed" | "unknown";
};

export type SafeErrorCode =
  | "ACTIVATION_BLOCKED"
  | "ACCOUNT_MISMATCH"
  | "AUTHENTICATION_FAILED"
  | "CONFIG_INVALID"
  | "JOB_EXPIRED"
  | "JOB_INVALID"
  | "LEASE_LOST"
  | "RATE_LIMITED"
  | "TELEGRAM_UNAVAILABLE"
  | "UPSTREAM_PROTOCOL_ERROR"
  | "UPSTREAM_TIMEOUT"
  | "SEND_OUTCOME_UNKNOWN"
  | "INTERNAL_ERROR";
