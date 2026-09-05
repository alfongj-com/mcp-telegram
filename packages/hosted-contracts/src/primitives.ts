import { z } from "zod";

import { HOSTED_V1_LIMITS } from "./limits.js";

export const AccountAliasSchema = z.enum(["work", "personal"]);
export type AccountAlias = z.infer<typeof AccountAliasSchema>;

const MAX_TELEGRAM_PEER_ID = 9_223_372_036_854_775_807n;
const canonicalPeerPattern = /^(?:user|chat|channel):[1-9][0-9]{0,18}$/;

export const CanonicalPeerSchema = z
  .string()
  .max("channel:".length + 19)
  .regex(
    canonicalPeerPattern,
    "Expected user:<positive decimal>, chat:<positive decimal>, or channel:<positive decimal>",
  )
  .refine((value) => {
    if (!canonicalPeerPattern.test(value)) return false;
    const separator = value.indexOf(":");
    return BigInt(value.slice(separator + 1)) <= MAX_TELEGRAM_PEER_ID;
  }, "Telegram peer ID is outside the signed 64-bit range");
export type CanonicalPeer = z.infer<typeof CanonicalPeerSchema>;

export const UuidSchema = z.string().uuid();
export type Uuid = z.infer<typeof UuidSchema>;

export const IsoDateTimeSchema = z.string().datetime({ offset: true });
export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;

export const PositiveMessageIdSchema = z
  .number()
  .int()
  .positive()
  .max(2_147_483_647);
export type PositiveMessageId = z.infer<typeof PositiveMessageIdSchema>;

export const OpaqueCursorSchema = z
  .string()
  .min(1)
  .max(HOSTED_V1_LIMITS.opaqueCursorCharacters)
  .regex(/^[A-Za-z0-9_-]+$/, "Cursor must be an opaque base64url value");
export type OpaqueCursor = z.infer<typeof OpaqueCursorSchema>;

export const SearchQuerySchema = z
  .string()
  .min(1)
  .max(HOSTED_V1_LIMITS.queryCharacters)
  .refine((value) => value === value.trim(), "Query must not have surrounding whitespace")
  .refine((value) => !value.includes("\u0000"), "Query must not contain NUL");
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

export const OutboundMessageTextSchema = z
  .string()
  .min(1)
  .max(HOSTED_V1_LIMITS.messageCharacters)
  .refine((value) => /\S/u.test(value), "Message must contain a non-whitespace character")
  .refine((value) => !value.includes("\u0000"), "Message must not contain NUL")
  .refine((value) => !/[\uD800-\uDFFF]/u.test(value), "Message must contain well-formed Unicode");
export type OutboundMessageText = z.infer<typeof OutboundMessageTextSchema>;

export const Sha256DigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export type Sha256Digest = z.infer<typeof Sha256DigestSchema>;

const MAX_SIGNED_64 = 2n ** 63n - 1n;

export const TelegramRandomIdSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/, "Expected a positive non-zero canonical decimal")
  .refine((value) => {
    if (!/^[1-9][0-9]{0,18}$/.test(value)) return false;
    const parsed = BigInt(value);
    return parsed <= MAX_SIGNED_64;
  }, "Telegram random_id is outside the positive signed 63-bit range");
export type TelegramRandomId = z.infer<typeof TelegramRandomIdSchema>;
