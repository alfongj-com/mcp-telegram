import { neon } from "@neondatabase/serverless";
import { StorageError } from "./crypto";

export function createDatabase(connectionString: string | undefined) {
  try {
    if (!connectionString || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new StorageError();
    const url = new URL(connectionString);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.username || !url.password ||
        !url.hostname.endsWith(".neon.tech") || url.hash ||
        !["require", "verify-full"].includes(url.searchParams.get("sslmode") ?? "")) throw new StorageError();
    return neon(connectionString);
  } catch {
    throw new StorageError();
  }
}

export function databaseRequestOptions() {
  // Create a new timeout per request; do not cache a signal that later expires.
  return { fetchOptions: { signal: AbortSignal.timeout(10_000), redirect: "error" as const, cache: "no-store" as const } };
}

export function assertStorageSchema(schema: string): void {
  if (!/^telegram_gateway_[a-z0-9_]{1,40}$/.test(schema)) throw new StorageError();
}
