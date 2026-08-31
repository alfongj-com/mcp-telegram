import type { AccountId } from "../accounts";

/** Wire-safe identity passed to a future worker adapter. Never pass MCP SDK objects across this boundary. */
export interface BackendCaller {
  readonly account: AccountId;
  readonly subject: string;
  readonly clientId: string;
}

export interface TelegramBackendStatus {
  readonly connected: boolean;
  readonly account: AccountId;
}

/** Future read-only backend contract. The compatibility spike deliberately has no implementation. */
export interface TelegramReadBackend {
  getStatus(caller: BackendCaller): Promise<TelegramBackendStatus>;
}
