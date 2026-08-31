import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import {
  AccountAliasSchema,
  CanonicalPeerSchema,
  IsoDateTimeSchema,
  OutboundMessageTextSchema,
  PositiveMessageIdSchema,
  Sha256DigestSchema,
  TelegramRandomIdSchema,
  UuidSchema,
} from "./primitives.js";
import { HOSTED_V1_LIMITS } from "./limits.js";

export const ApprovalOperationKindSchema = z.enum(["send", "reply"]);
export type ApprovalOperationKind = z.infer<typeof ApprovalOperationKindSchema>;

const approvalPayloadBase = {
  account: AccountAliasSchema,
  actionId: UuidSchema,
  approvalId: UuidSchema,
  requesterSubjectSha256: Sha256DigestSchema,
  oauthClientIdSha256: Sha256DigestSchema,
  approverSubjectSha256: Sha256DigestSchema,
  peer: CanonicalPeerSchema,
  text: OutboundMessageTextSchema,
  telegramRandomId: TelegramRandomIdSchema,
  approvedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
} as const;

function hasValidApprovalWindow(value: { approvedAt: string; expiresAt: string }): boolean {
  const approvedAt = Date.parse(value.approvedAt);
  const expiresAt = Date.parse(value.expiresAt);
  const lifetimeMs = expiresAt - approvedAt;
  return (
    lifetimeMs > 0 &&
    lifetimeMs <= HOSTED_V1_LIMITS.approvalMaxLifetimeSeconds * 1_000
  );
}

/**
 * The exact payload covered by an approved-send digest. The canonical form is the
 * UTF-8 encoding of this JSON array, in this exact order:
 *
 * ["approved_send/v1", account, kind, actionId, approvalId, requesterSubjectSha256,
 *  oauthClientIdSha256, approverSubjectSha256, peer, text,
 *  replyToMessageId-or-null, telegramRandomId, approvedAt, expiresAt]
 */
export const ApprovedSendDigestPayloadSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...approvalPayloadBase,
      kind: z.literal("send"),
    }),
    z.strictObject({
      ...approvalPayloadBase,
      kind: z.literal("reply"),
      replyToMessageId: PositiveMessageIdSchema,
    }),
  ])
  .refine(hasValidApprovalWindow, {
    message: `Approval lifetime must be between 1 and ${HOSTED_V1_LIMITS.approvalMaxLifetimeSeconds} seconds`,
    path: ["expiresAt"],
  });
export type ApprovedSendDigestPayload = z.infer<typeof ApprovedSendDigestPayloadSchema>;

const approvedSendInputBase = {
  actionId: UuidSchema,
  approvalId: UuidSchema,
  requesterSubjectSha256: Sha256DigestSchema,
  oauthClientIdSha256: Sha256DigestSchema,
  approverSubjectSha256: Sha256DigestSchema,
  peer: CanonicalPeerSchema,
  text: OutboundMessageTextSchema,
  payloadSha256: Sha256DigestSchema,
  approvalReceiptHmacSha256: Sha256DigestSchema,
  telegramRandomId: TelegramRandomIdSchema,
  approvedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
} as const;

export const ApprovedSendInputSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...approvedSendInputBase,
      kind: z.literal("send"),
    }),
    z.strictObject({
      ...approvedSendInputBase,
      kind: z.literal("reply"),
      replyToMessageId: PositiveMessageIdSchema,
    }),
  ])
  .refine(hasValidApprovalWindow, {
    message: `Approval lifetime must be between 1 and ${HOSTED_V1_LIMITS.approvalMaxLifetimeSeconds} seconds`,
    path: ["expiresAt"],
  });
export type ApprovedSendInput = z.infer<typeof ApprovedSendInputSchema>;

export function canonicalizeApprovedSendPayload(payload: ApprovedSendDigestPayload): string {
  const parsed = ApprovedSendDigestPayloadSchema.parse(payload);
  return JSON.stringify([
    "approved_send/v1",
    parsed.account,
    parsed.kind,
    parsed.actionId,
    parsed.approvalId,
    parsed.requesterSubjectSha256,
    parsed.oauthClientIdSha256,
    parsed.approverSubjectSha256,
    parsed.peer,
    parsed.text,
    parsed.kind === "reply" ? parsed.replyToMessageId : null,
    parsed.telegramRandomId,
    parsed.approvedAt,
    parsed.expiresAt,
  ]);
}

export function computeApprovedSendPayloadSha256(
  payload: ApprovedSendDigestPayload,
): string {
  return createHash("sha256").update(canonicalizeApprovedSendPayload(payload), "utf8").digest("hex");
}

export function verifyApprovedSendPayloadSha256(
  payload: ApprovedSendDigestPayload,
  claimedDigest: string,
): boolean {
  const claimed = Sha256DigestSchema.safeParse(claimedDigest);
  if (!claimed.success) return false;

  const computed = Buffer.from(computeApprovedSendPayloadSha256(payload), "hex");
  return timingSafeEqual(computed, Buffer.from(claimed.data, "hex"));
}

function validateApprovalReceiptSecret(secret: Uint8Array): void {
  if (secret.byteLength < 32) {
    throw new RangeError("Approval receipt HMAC secret must contain at least 32 bytes");
  }
}

export function computeApprovalReceiptHmacSha256(
  payload: ApprovedSendDigestPayload,
  secret: Uint8Array,
): string {
  validateApprovalReceiptSecret(secret);
  return createHmac("sha256", secret)
    .update(canonicalizeApprovedSendPayload(payload), "utf8")
    .digest("hex");
}

export function verifyApprovalReceiptHmacSha256(
  payload: ApprovedSendDigestPayload,
  claimedHmac: string,
  secret: Uint8Array,
): boolean {
  validateApprovalReceiptSecret(secret);
  const claimed = Sha256DigestSchema.safeParse(claimedHmac);
  if (!claimed.success) return false;

  const computed = Buffer.from(computeApprovalReceiptHmacSha256(payload, secret), "hex");
  return timingSafeEqual(computed, Buffer.from(claimed.data, "hex"));
}

export function isApprovedSendReceiptFresh(
  payload: ApprovedSendDigestPayload,
  nowEpochMs = Date.now(),
  allowedFutureClockSkewMs = 30_000,
): boolean {
  const parsed = ApprovedSendDigestPayloadSchema.safeParse(payload);
  if (!parsed.success) return false;

  const approvedAt = Date.parse(parsed.data.approvedAt);
  const expiresAt = Date.parse(parsed.data.expiresAt);
  return approvedAt <= nowEpochMs + allowedFutureClockSkewMs && nowEpochMs < expiresAt;
}
