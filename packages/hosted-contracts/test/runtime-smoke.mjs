import assert from "node:assert/strict";

const publicEntry = import.meta.resolve("@alfongj/telegram-hosted-contracts");
assert.match(publicEntry, /\/dist\/index\.js$/u);

const contracts = await import("@alfongj/telegram-hosted-contracts");

assert.deepEqual([...contracts.TOOL_NAMES], [
  "list_chats",
  "get_chat",
  "list_chat_members",
  "list_messages",
  "search_messages",
  "get_message",
  "propose_send",
  "propose_reply",
  "get_send_status",
]);

assert.equal(contracts.CanonicalPeerSchema.parse("channel:42"), "channel:42");
assert.equal(
  contracts.WorkerOperationSchema.safeParse({
    jobId: "00000000-0000-4000-8000-000000000001",
    requestId: "00000000-0000-4000-8000-000000000002",
    account: "work",
    deadlineAt: "2026-08-30T12:01:00.000Z",
    operation: "list_chats",
    input: {},
  }).success,
  true,
);
