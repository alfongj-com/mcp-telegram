import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  computeApprovalReceiptHmacSha256,
  computeApprovedSendPayloadSha256,
  type WorkerOperation,
} from "@alfongj/telegram-hosted-contracts";
import { dispatchOperation } from "./dispatcher.js";
import { WorkerError } from "./errors.js";
import type { TelegramV1Port } from "./telegram-port.js";

function fakeTelegram(sentRandomIds: string[] = []): TelegramV1Port {
  return {
    connect: async () => {},
    disconnect: async () => {},
    getMe: async () => ({ id: "1" }),
    listChats: async () => ({ chats: [] }),
    getChat: async ({ peer }) => ({
      chat: { peer, kind: "direct", title: "x", isMember: true, untrustedExternalContent: true },
    }),
    listChatMembers: async () => ({ members: [] }),
    listMessages: async () => ({ messages: [] }),
    searchMessages: async () => ({ messages: [] }),
    getMessage: async ({ peer, messageId }) => ({
      message: {
        peer,
        messageId,
        sentAt: "2026-08-30T12:00:00.000Z",
        outgoing: false,
        untrustedExternalContent: true,
      },
    }),
    sendApprovedText: async ({ telegramRandomId }) => {
      sentRandomIds.push(telegramRandomId);
      return { messageId: 42 };
    },
  };
}

function readOperation(account: "work" | "personal" = "work"): WorkerOperation {
  return {
    jobId: randomUUID(),
    requestId: randomUUID(),
    account,
    deadlineAt: "2026-08-30T12:05:00.000Z",
    operation: "list_chats",
    input: { limit: 5 },
  };
}

function approvedOperation(text = "hello"): WorkerOperation {
  const digestPayload = {
    account: "work" as const,
    kind: "send" as const,
    actionId: randomUUID(),
    approvalId: randomUUID(),
    requesterSubjectSha256: "1".repeat(64),
    oauthClientIdSha256: "2".repeat(64),
    approverSubjectSha256: "3".repeat(64),
    peer: "user:123" as const,
    text,
    telegramRandomId: "9223372036854775806",
    approvedAt: "2026-08-30T11:59:30.000Z",
    expiresAt: "2026-08-30T12:05:00.000Z",
  };
  return {
    jobId: randomUUID(),
    requestId: randomUUID(),
    account: "work",
    deadlineAt: "2026-08-30T12:05:00.000Z",
    operation: "approved_send",
    input: {
      actionId: digestPayload.actionId,
      approvalId: digestPayload.approvalId,
      requesterSubjectSha256: digestPayload.requesterSubjectSha256,
      oauthClientIdSha256: digestPayload.oauthClientIdSha256,
      approverSubjectSha256: digestPayload.approverSubjectSha256,
      kind: digestPayload.kind,
      peer: digestPayload.peer,
      text: digestPayload.text,
      telegramRandomId: digestPayload.telegramRandomId,
      payloadSha256: computeApprovedSendPayloadSha256(digestPayload),
      approvalReceiptHmacSha256: computeApprovalReceiptHmacSha256(digestPayload, APPROVAL_SECRET),
      approvedAt: digestPayload.approvedAt,
      expiresAt: digestPayload.expiresAt,
    },
  };
}

const now = () => new Date("2026-08-30T12:00:00.000Z");
const APPROVAL_SECRET = Buffer.alloc(32, 7);

test("dispatcher blocks cross-account jobs before any Telegram method", async () => {
  let calls = 0;
  const telegram = fakeTelegram();
  telegram.listChats = async () => {
    calls += 1;
    return { chats: [] };
  };
  await assert.rejects(
    dispatchOperation("work", readOperation("personal"), telegram, APPROVAL_SECRET, () => {}, now),
    (error) => error instanceof WorkerError && error.code === "ACCOUNT_MISMATCH",
  );
  assert.equal(calls, 0);
});

test("dispatcher verifies identity-bound approval digest", async () => {
  const operation = approvedOperation() as Extract<WorkerOperation, { operation: "approved_send" }>;
  operation.input.oauthClientIdSha256 = "3".repeat(64);
  await assert.rejects(
    dispatchOperation("work", operation, fakeTelegram(), APPROVAL_SECRET, () => {}, now),
    (error) => error instanceof WorkerError && error.code === "JOB_INVALID",
  );
});

test("dispatcher rejects a valid payload digest with a forged approval receipt", async () => {
  const operation = approvedOperation() as Extract<WorkerOperation, { operation: "approved_send" }>;
  operation.input.approvalReceiptHmacSha256 = "f".repeat(64);
  const sent: string[] = [];
  await assert.rejects(
    dispatchOperation("work", operation, fakeTelegram(sent), APPROVAL_SECRET, () => {}, now),
    (error) => error instanceof WorkerError && error.code === "JOB_INVALID",
  );
  assert.deepEqual(sent, []);
});

test("recovery passes the exact persisted random_id on every attempt", async () => {
  const sentRandomIds: string[] = [];
  const telegram = fakeTelegram(sentRandomIds);
  const operation = approvedOperation();
  const first = await dispatchOperation("work", operation, telegram, APPROVAL_SECRET, () => {}, now);
  const second = await dispatchOperation("work", operation, telegram, APPROVAL_SECRET, () => {}, now);
  assert.equal(first.operation, "approved_send");
  assert.equal(second.operation, "approved_send");
  assert.deepEqual(sentRandomIds, ["9223372036854775806", "9223372036854775806"]);
});

test("approval expiry during peer resolution prevents the send dispatch", async () => {
  let clock = Date.parse("2026-08-30T12:00:00.000Z");
  let invoked = false;
  const telegram = fakeTelegram();
  telegram.sendApprovedText = async (_input, beforeDispatch) => {
    clock = Date.parse("2026-08-30T12:06:00.000Z");
    beforeDispatch();
    invoked = true;
    return { messageId: 42 };
  };
  await assert.rejects(
    dispatchOperation(
      "work",
      approvedOperation(),
      telegram,
      APPROVAL_SECRET,
      () => {},
      () => new Date(clock),
    ),
    (error) => error instanceof WorkerError && error.code === "JOB_EXPIRED",
  );
  assert.equal(invoked, false);
});

test("dispatcher rejects expired work before Telegram", async () => {
  await assert.rejects(
    dispatchOperation(
      "work",
      readOperation(),
      fakeTelegram(),
      APPROVAL_SECRET,
      () => {},
      () => new Date("2026-08-30T12:06:00.000Z"),
    ),
    (error) => error instanceof WorkerError && error.code === "JOB_EXPIRED",
  );
});

test("malformed send confirmation is an unknown outcome, never an ordinary failure", async () => {
  const telegram = fakeTelegram();
  telegram.sendApprovedText = async () => ({ messageId: Number.NaN });
  await assert.rejects(
    dispatchOperation("work", approvedOperation(), telegram, APPROVAL_SECRET, () => {}, now),
    (error) => error instanceof WorkerError && error.code === "SEND_OUTCOME_UNKNOWN" && error.outcomeUnknown && !error.retryable,
  );
});
