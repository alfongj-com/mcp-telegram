import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  AccountAliasSchema,
  ApprovalUrlSchema,
  CanonicalPeerSchema,
  GetMessageInputSchema,
  GetSendStatusInputSchema,
  GetSendStatusResultSchema,
  HOSTED_V1_LIMITS,
  ListChatMembersInputSchema,
  ListChatsInputSchema,
  ListChatsResultSchema,
  ListMessagesInputSchema,
  MediaMetadataSchema,
  OutboundMessageTextSchema,
  ProposeReplyInputSchema,
  ProposeSendInputSchema,
  PublicErrorSchema,
  SearchMessagesInputSchema,
  TOOL_NAMES,
  ToolCallSchema,
  ToolNameSchema,
  createPinnedApprovalUrlSchema,
} from "../src/index.js";

const ACTION_ID = "00000000-0000-4000-8000-000000000001";

describe("identity primitives", () => {
  it("accepts only the two fixed account aliases", () => {
    assert.equal(AccountAliasSchema.parse("work"), "work");
    assert.equal(AccountAliasSchema.parse("personal"), "personal");

    for (const value of ["Work", "personal ", "test", "", 1, null]) {
      assert.equal(AccountAliasSchema.safeParse(value).success, false);
    }
  });

  it("accepts canonical positive-decimal peers", () => {
    for (const value of [
      "user:1",
      "chat:42",
      "channel:9223372036854775807",
    ]) {
      assert.equal(CanonicalPeerSchema.parse(value), value);
    }
  });

  it("rejects ambiguous, non-canonical, or out-of-range peers", () => {
    for (const value of [
      "user:0",
      "user:01",
      "user:-1",
      "user:+1",
      "user: 1",
      " user:1",
      "user:1 ",
      "@alice",
      "alice",
      "123",
      "group:1",
      "channel:9223372036854775808",
      "channel:999999999999999999999999999999999999",
    ]) {
      assert.equal(CanonicalPeerSchema.safeParse(value).success, false, String(value));
    }
  });
});

describe("exact v1 tool allowlist", () => {
  it("contains exactly the nine reviewed tools in stable order", () => {
    assert.deepEqual([...TOOL_NAMES], [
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

    for (const name of TOOL_NAMES) assert.equal(ToolNameSchema.parse(name), name);
    for (const name of ["send_message", "download_media", "list_accounts", "approved_send"]) {
      assert.equal(ToolNameSchema.safeParse(name).success, false);
    }
  });

  it("does not accept a generic tool/args envelope", () => {
    assert.equal(
      ToolCallSchema.safeParse({ tool: "list_chats", args: {}, input: {} }).success,
      false,
    );
    assert.equal(ToolCallSchema.safeParse({ tool: "send_message", input: {} }).success, false);
  });
});

describe("bounded strict tool inputs", () => {
  it("applies operation-specific pagination defaults and limits", () => {
    assert.equal(ListChatsInputSchema.parse({}).limit, 20);
    assert.equal(ListChatMembersInputSchema.parse({ peer: "chat:1" }).limit, 50);
    assert.equal(ListMessagesInputSchema.parse({ peer: "chat:1" }).limit, 20);
    assert.equal(
      SearchMessagesInputSchema.parse({ query: "needle", peer: "chat:1" }).limit,
      20,
    );

    assert.equal(ListChatsInputSchema.safeParse({ limit: 0 }).success, false);
    assert.equal(ListChatsInputSchema.safeParse({ limit: 51 }).success, false);
    assert.equal(
      ListChatMembersInputSchema.safeParse({ peer: "chat:1", limit: 101 }).success,
      false,
    );
    assert.equal(
      ListMessagesInputSchema.safeParse({ peer: "chat:1", limit: 51 }).success,
      false,
    );
    assert.equal(
      SearchMessagesInputSchema.safeParse({ query: "x", peer: "chat:1", limit: 51 }).success,
      false,
    );
  });

  it("bounds and canonicalizes cursors and queries", () => {
    assert.equal(
      ListChatsInputSchema.safeParse({ cursor: "a".repeat(256) }).success,
      true,
    );
    assert.equal(
      ListChatsInputSchema.safeParse({ cursor: "a".repeat(257) }).success,
      false,
    );
    assert.equal(ListChatsInputSchema.safeParse({ cursor: "not opaque" }).success, false);
    assert.equal(
      SearchMessagesInputSchema.safeParse({ query: "q".repeat(256), peer: "chat:1" }).success,
      true,
    );
    assert.equal(
      SearchMessagesInputSchema.safeParse({ query: "q".repeat(257), peer: "chat:1" }).success,
      false,
    );
    assert.equal(
      SearchMessagesInputSchema.safeParse({ query: " query", peer: "chat:1" }).success,
      false,
    );
    assert.equal(
      SearchMessagesInputSchema.safeParse({ query: "", peer: "chat:1" }).success,
      false,
    );
    assert.equal(SearchMessagesInputSchema.safeParse({ query: "needle" }).success, false);
  });

  it("bounds outbound text and rejects whitespace-only or NUL-bearing messages", () => {
    assert.equal(OutboundMessageTextSchema.safeParse("x".repeat(4096)).success, true);
    assert.equal(OutboundMessageTextSchema.safeParse("x".repeat(4097)).success, false);
    assert.equal(OutboundMessageTextSchema.safeParse(" \n\t ").success, false);
    assert.equal(OutboundMessageTextSchema.safeParse("hello\u0000world").success, false);
    assert.equal(OutboundMessageTextSchema.safeParse("hello\ud800world").success, false);
    assert.equal(OutboundMessageTextSchema.safeParse("hello\udc00world").success, false);
    assert.equal(OutboundMessageTextSchema.safeParse("hello 🌍").success, true);
  });

  it("requires canonical peers and positive message IDs", () => {
    assert.equal(GetMessageInputSchema.parse({ peer: "channel:9", messageId: 1 }).messageId, 1);
    assert.equal(GetMessageInputSchema.safeParse({ peer: "channel:9", messageId: 2_147_483_647 }).success, true);
    for (const messageId of [2_147_483_648, Number.MAX_SAFE_INTEGER]) {
      assert.equal(GetMessageInputSchema.safeParse({ peer: "channel:9", messageId }).success, false);
      assert.equal(ProposeReplyInputSchema.safeParse({ peer: "channel:9", replyToMessageId: messageId, text: "hello" }).success, false);
    }
    assert.equal(
      GetMessageInputSchema.safeParse({ peer: "@channel", messageId: 1 }).success,
      false,
    );
    assert.equal(
      GetMessageInputSchema.safeParse({ peer: "channel:9", messageId: 0 }).success,
      false,
    );
  });

  it("uses separate strict proposal schemas and UUID status lookup", () => {
    assert.equal(
      ProposeSendInputSchema.safeParse({ peer: "user:7", text: "hello" }).success,
      true,
    );
    assert.equal(
      ProposeSendInputSchema.safeParse({
        peer: "user:7",
        text: "hello",
        confirm: true,
      }).success,
      false,
    );
    assert.equal(
      ProposeReplyInputSchema.safeParse({
        peer: "user:7",
        text: "hello",
        replyToMessageId: 3,
      }).success,
      true,
    );
    assert.equal(GetSendStatusInputSchema.safeParse({ actionId: ACTION_ID }).success, true);
    assert.equal(GetSendStatusInputSchema.safeParse({ actionId: "guessable" }).success, false);
  });

  it("rejects unknown keys on every sampled input", () => {
    assert.equal(ListChatsInputSchema.safeParse({ account: "work" }).success, false);
    assert.equal(
      SearchMessagesInputSchema.safeParse({ query: "x", peer: "chat:1", raw: true }).success,
      false,
    );
  });
});

describe("safe bounded outputs", () => {
  it("represents an uncertain send without incorrectly labelling it failed or sent", () => {
    const status = {
      actionId: ACTION_ID, account: "work", peer: "user:1", kind: "send",
      updatedAt: "2026-09-05T00:00:00.000Z", status: "unknown",
      message: "The send outcome is unknown. Check Telegram before proposing another message.",
    };
    assert(GetSendStatusResultSchema.safeParse(status).success);
    assert(!GetSendStatusResultSchema.safeParse({ ...status, telegramMessageId: 1 }).success);
    assert(!GetSendStatusResultSchema.safeParse({ ...status, message: "retry automatically" }).success);
  });
  it("allows only credential-free HTTPS approval URLs", () => {
    assert.equal(
      ApprovalUrlSchema.safeParse("https://approval.example/actions/123?view=approval").success,
      true,
    );
    for (const value of [
      "http://approval.example/actions/123",
      "javascript:alert(1)",
      "data:text/html,unsafe",
      "https://user:password@approval.example/actions/123",
      "https://approval.example/actions/123#secret",
    ]) {
      assert.equal(ApprovalUrlSchema.safeParse(value).success, false, value);
    }
  });

  it("pins approval links to the deployment's canonical origin", () => {
    const schema = createPinnedApprovalUrlSchema("https://approval.example");
    assert.equal(schema.safeParse("https://approval.example/actions/123").success, true);
    assert.equal(schema.safeParse("https://evil.example/actions/123").success, false);
    assert.equal(schema.safeParse("https://127.0.0.1/actions/123").success, false);
    assert.throws(
      () => createPinnedApprovalUrlSchema("http://approval.example"),
      TypeError,
    );
    assert.throws(
      () => createPinnedApprovalUrlSchema("https://approval.example/not-an-origin"),
      TypeError,
    );
  });

  it("permits metadata only and rejects transport/file capabilities", () => {
    const safe = {
      kind: "video",
      untrustedFilename: "clip.mp4",
      claimedMimeType: "video/mp4",
      sizeBytes: 123,
      dimensions: { width: 1920, height: 1080 },
      durationSeconds: 30,
    };
    assert.equal(MediaMetadataSchema.safeParse(safe).success, true);

    for (const forbidden of ["bytes", "path", "url", "accessHash", "fileReference"]) {
      assert.equal(
        MediaMetadataSchema.safeParse({ ...safe, [forbidden]: "secret" }).success,
        false,
        forbidden,
      );
    }
  });

  it("enforces media and list output bounds", () => {
    assert.equal(
      MediaMetadataSchema.safeParse({
        kind: "document",
        untrustedFilename: "x".repeat(HOSTED_V1_LIMITS.filenameCharacters + 1),
      }).success,
      false,
    );
    const chat = {
      peer: "chat:1",
      kind: "group",
      title: "Group",
      unreadCount: 0,
      untrustedExternalContent: true,
    } as const;
    assert.equal(
      ListChatsResultSchema.safeParse({ chats: Array.from({ length: 50 }, () => chat) })
        .success,
      true,
    );
    assert.equal(
      ListChatsResultSchema.safeParse({ chats: Array.from({ length: 51 }, () => chat) })
        .success,
      false,
    );
  });

  it("allows only fixed public errors without raw details", () => {
    const safe = {
      code: "internal_error",
      message: "The operation could not be completed.",
      requestId: ACTION_ID,
    } as const;
    assert.equal(PublicErrorSchema.safeParse(safe).success, true);
    assert.equal(
      PublicErrorSchema.safeParse({ ...safe, message: "ECONNRESET from 10.0.0.1" }).success,
      false,
    );
    assert.equal(PublicErrorSchema.safeParse({ ...safe, stack: "secret stack" }).success, false);
    assert.equal(PublicErrorSchema.safeParse({ ...safe, details: { token: "x" } }).success, false);
  });
});
