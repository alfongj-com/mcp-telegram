import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import type { AccountId } from "../accounts";

const MAX_CLEAR_BYTES = 1_048_576;
const MAX_ENCODED_BYTES = Math.ceil((MAX_CLEAR_BYTES + 28) * 4 / 3) + 4;
export type RecordPurpose = "request" | "proposal" | "approved-send" | "result";

export class StorageError extends Error {
  constructor() {
    // Never attach a crypto, JSON, SQL, or network error as a cause: these may
    // contain message text, connection credentials, or the full SQL parameters.
    super("Secure storage operation failed");
    this.name = "StorageError";
  }
}

function context(account: AccountId, purpose: RecordPurpose, recordId: string): Buffer {
  if ((account !== "work" && account !== "personal") ||
      !["request", "proposal", "approved-send", "result"].includes(purpose) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(recordId)) {
    throw new StorageError();
  }
  return Buffer.from(JSON.stringify(["telegram-store/v1", account, purpose, recordId]));
}

export function parseStorageKey(value: string | undefined): Buffer {
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new StorageError();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== value) throw new StorageError();
  return bytes;
}

/** One independent 256-bit key per account, held outside the database. */
export class AccountCipher {
  private readonly key: Buffer;
  private readonly identityKey: Buffer;
  constructor(readonly account: AccountId, key: Uint8Array) {
    if (key.length !== 32 || (account !== "work" && account !== "personal")) throw new StorageError();
    const salt = Buffer.from(`telegram-store/v1/${account}`);
    this.key = Buffer.from(hkdfSync("sha256", key, salt, "encryption", 32));
    this.identityKey = Buffer.from(hkdfSync("sha256", key, salt, "identity-hash", 32));
  }

  /** Stable keyed pseudonyms do not disclose guessable OAuth IDs to a DB reader. */
  identityHash(kind: "subject" | "client" | "approver", value: string): string {
    if (!["subject", "client", "approver"].includes(kind) ||
        typeof value !== "string" || value.length < 1 || value.length > 512) throw new StorageError();
    return createHmac("sha256", this.identityKey).update(JSON.stringify(["identity/v1", this.account, kind, value])).digest("hex");
  }

  seal(purpose: RecordPurpose, recordId: string, value: unknown): string {
    try {
      const bytes = Buffer.from(JSON.stringify(value), "utf8");
      if (bytes.length > MAX_CLEAR_BYTES) throw new StorageError();
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
      cipher.setAAD(context(this.account, purpose, recordId));
      const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
      return `v1.${Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64url")}`;
    } catch {
      throw new StorageError();
    }
  }

  open(purpose: RecordPurpose, recordId: string, value: string): unknown {
    try {
      if (typeof value !== "string" || value.length > MAX_ENCODED_BYTES || !/^v1\.[A-Za-z0-9_-]+$/.test(value)) throw new StorageError();
      const encoded = value.slice(3);
      const bytes = Buffer.from(encoded, "base64url");
      if (bytes.length < 30 || bytes.toString("base64url") !== encoded) throw new StorageError();
      const decipher = createDecipheriv("aes-256-gcm", this.key, bytes.subarray(0, 12));
      decipher.setAAD(context(this.account, purpose, recordId));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
      if (plaintext.length > MAX_CLEAR_BYTES) throw new StorageError();
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)) as unknown;
    } catch {
      throw new StorageError();
    }
  }
}
