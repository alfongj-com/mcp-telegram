import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ApprovedSendInputSchema,
  WorkerOperationKindSchema,
  WorkerOperationSchema,
  WorkerResultSchema,
  canonicalizeApprovedSendPayload,
  computeApprovalReceiptHmacSha256,
  computeApprovedSendPayloadSha256,
  isApprovedSendReceiptFresh,
  verifyApprovalReceiptHmacSha256,
  verifyApprovedSendPayloadSha256,
} from "../src/index.js";

const JOB_ID = "00000000-0000-4000-8000-000000000001";
const REQUEST_ID = "00000000-0000-4000-8000-000000000002";
const ACTION_ID = "00000000-0000-4000-8000-000000000003";
const APPROVAL_ID = "00000000-0000-4000-8000-000000000004";
const NOW = "2026-08-30T12:00:00.000Z";
const EXPIRES = "2026-08-30T12:01:00.000Z";

const envelope = {
  jobId: JOB_ID,
  requestId: REQUEST_ID,
  account: "work",
  deadlineAt: EXPIRES,
} as const;

describe("worker operation boundary", () => {
  it("contains only reviewed reads and the distinct approved-send operation", () => {
    assert.deepEqual(WorkerOperationKindSchema.options, [
      "list_chats",
      "get_chat",
      "list_chat_members",
      "list_messages",
      "search_messages",
      "get_message",
      "approved_send",
    ]);
  });

  it("accepts a typed read operation", () => {
    const parsed = WorkerOperationSchema.parse({
      ...envelope,
      operation: "list_messages",
      input: { peer: "chat:7" },
    });
    if (parsed.operation !== "list_messages") assert.fail("wrong operation variant");
    assert.equal(parsed.input.limit, 20);
  });

  it("rejects generic dispatch and proposal operations", () => {
    assert.equal(
      WorkerOperationSchema.safeParse({
        ...envelope,
        operation: "tool_call",
        tool: "send_message",
        args: { peer: "user:1", text: "bypass" },
      }).success,
      false,
    );
    assert.equal(
      WorkerOperationSchema.safeParse({
        ...envelope,
        operation: "propose_send",
        input: { peer: "user:1", text: "bypass" },
      }).success,
      false,
    );
    assert.equal(
      WorkerOperationSchema.safeParse({
        ...envelope,
        operation: "send_message",
        input: { peer: "user:1", text: "bypass" },
      }).success,
      false,
    );
  });

  it("requires complete approval evidence for the only send operation", () => {
    const input = {
      actionId: ACTION_ID,
      approvalId: APPROVAL_ID,
      kind: "send",
      requesterSubjectSha256: "b".repeat(64),
      oauthClientIdSha256: "c".repeat(64),
      approverSubjectSha256: "d".repeat(64),
      peer: "user:9",
      text: "approved exact text",
      payloadSha256: "a".repeat(64),
      approvalReceiptHmacSha256: "e".repeat(64),
      telegramRandomId: "123456789",
      approvedAt: NOW,
      expiresAt: EXPIRES,
    } as const;
    assert.equal(ApprovedSendInputSchema.safeParse(input).success, true);
    assert.equal(
      WorkerOperationSchema.safeParse({
        ...envelope,
        operation: "approved_send",
        input,
      }).success,
      true,
    );

    const { approvalId: _approvalId, ...unapproved } = input;
    assert.equal(
      WorkerOperationSchema.safeParse({
        ...envelope,
        operation: "approved_send",
        input: unapproved,
      }).success,
      false,
    );
    assert.equal(
      ApprovedSendInputSchema.safeParse({ ...input, telegramRandomId: "-1" }).success,
      false,
    );
    assert.equal(
      ApprovedSendInputSchema.safeParse({ ...input, telegramRandomId: "9223372036854775808" })
        .success,
      false,
    );
    assert.equal(
      ApprovedSendInputSchema.safeParse({ ...input, replyToMessageId: 1 }).success,
      false,
    );
    assert.equal(
      ApprovedSendInputSchema.safeParse({ ...input, kind: "reply" }).success,
      false,
    );
    assert.equal(
      WorkerOperationSchema.safeParse({
        ...envelope,
        deadlineAt: "2026-08-30T12:00:30.000Z",
        operation: "approved_send",
        input,
      }).success,
      false,
    );
  });

  it("rejects extra fields at the envelope and approved-input levels", () => {
    const baseInput = {
      actionId: ACTION_ID,
      approvalId: APPROVAL_ID,
      kind: "send",
      requesterSubjectSha256: "b".repeat(64),
      oauthClientIdSha256: "c".repeat(64),
      approverSubjectSha256: "d".repeat(64),
      peer: "user:9",
      text: "approved exact text",
      payloadSha256: "a".repeat(64),
      approvalReceiptHmacSha256: "e".repeat(64),
      telegramRandomId: "123456789",
      approvedAt: NOW,
      expiresAt: EXPIRES,
    } as const;
    assert.equal(
      WorkerOperationSchema.safeParse({
        ...envelope,
        operation: "approved_send",
        bearerToken: "secret",
        input: baseInput,
      }).success,
      false,
    );
    assert.equal(
      WorkerOperationSchema.safeParse({
        ...envelope,
        operation: "approved_send",
        input: { ...baseInput, account: "personal" },
      }).success,
      false,
    );
  });
});

describe("approved-send digest", () => {
  const payload = {
    account: "work",
    kind: "reply",
    actionId: ACTION_ID,
    approvalId: APPROVAL_ID,
    requesterSubjectSha256: "b".repeat(64),
    oauthClientIdSha256: "c".repeat(64),
    approverSubjectSha256: "d".repeat(64),
    peer: "channel:42",
    text: "exact text\nincluding whitespace ",
    replyToMessageId: 7,
    telegramRandomId: "123456789",
    approvedAt: NOW,
    expiresAt: EXPIRES,
  } as const;

  it("has one documented deterministic canonical form", () => {
    assert.equal(
      canonicalizeApprovedSendPayload(payload),
      '["approved_send/v1","work","reply","00000000-0000-4000-8000-000000000003","00000000-0000-4000-8000-000000000004","bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd","channel:42","exact text\\nincluding whitespace ",7,"123456789","2026-08-30T12:00:00.000Z","2026-08-30T12:01:00.000Z"]',
    );
    assert.equal(computeApprovedSendPayloadSha256(payload).length, 64);
  });

  it("verifies exact payloads and fails after any material change", () => {
    const digest = computeApprovedSendPayloadSha256(payload);
    assert.equal(verifyApprovedSendPayloadSha256(payload, digest), true);
    assert.equal(
      verifyApprovedSendPayloadSha256({ ...payload, text: `${payload.text}!` }, digest),
      false,
    );
    assert.equal(
      verifyApprovedSendPayloadSha256({ ...payload, account: "personal" }, digest),
      false,
    );
    assert.equal(
      verifyApprovedSendPayloadSha256(
        { ...payload, requesterSubjectSha256: "d".repeat(64) },
        digest,
      ),
      false,
    );
    assert.equal(
      verifyApprovedSendPayloadSha256(
        { ...payload, oauthClientIdSha256: "e".repeat(64) },
        digest,
      ),
      false,
    );
    assert.equal(
      verifyApprovedSendPayloadSha256(
        { ...payload, approverSubjectSha256: "f".repeat(64) },
        digest,
      ),
      false,
    );
    assert.equal(
      verifyApprovedSendPayloadSha256(
        { ...payload, expiresAt: "2026-08-30T12:02:00.000Z" },
        digest,
      ),
      false,
    );
    assert.equal(verifyApprovedSendPayloadSha256(payload, "not-a-digest"), false);
  });

  it("authenticates approval receipts and enforces freshness", () => {
    const secret = new TextEncoder().encode("s".repeat(32));
    const receipt = computeApprovalReceiptHmacSha256(payload, secret);
    assert.equal(verifyApprovalReceiptHmacSha256(payload, receipt, secret), true);
    assert.equal(
      verifyApprovalReceiptHmacSha256({ ...payload, text: "tampered" }, receipt, secret),
      false,
    );
    assert.equal(
      verifyApprovalReceiptHmacSha256(
        payload,
        receipt,
        new TextEncoder().encode("x".repeat(32)),
      ),
      false,
    );
    assert.throws(
      () => computeApprovalReceiptHmacSha256(payload, new Uint8Array(31)),
      RangeError,
    );

    assert.equal(isApprovedSendReceiptFresh(payload, Date.parse(NOW) + 30_000), true);
    assert.equal(isApprovedSendReceiptFresh(payload, Date.parse(EXPIRES)), false);
    assert.equal(
      isApprovedSendReceiptFresh(
        { ...payload, expiresAt: "2026-08-30T12:11:00.000Z" },
        Date.parse(NOW),
      ),
      false,
    );
  });
});

describe("worker result boundary", () => {
  it("accepts operation-specific data and rejects mismatched/generic data", () => {
    const success = {
      jobId: JOB_ID,
      requestId: REQUEST_ID,
      account: "work",
      ok: true,
      operation: "list_chats",
      data: { chats: [] },
    } as const;
    assert.equal(WorkerResultSchema.safeParse(success).success, true);
    assert.equal(
      WorkerResultSchema.safeParse({ ...success, data: { telegramMessageId: 1 } }).success,
      false,
    );
  });

  it("accepts only redacted public failures", () => {
    const failure = {
      jobId: JOB_ID,
      requestId: REQUEST_ID,
      account: "work",
      ok: false,
      operation: "get_message",
      error: {
        code: "not_found",
        message: "The requested item was not found.",
        requestId: REQUEST_ID,
      },
    } as const;
    assert.equal(WorkerResultSchema.safeParse(failure).success, true);
    assert.equal(
      WorkerResultSchema.safeParse({
        ...failure,
        error: { ...failure.error, cause: "PHONE_NUMBER_INVALID +15551234567" },
      }).success,
      false,
    );
  });
});
