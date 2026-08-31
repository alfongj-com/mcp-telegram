import assert from "node:assert/strict";
import { test } from "node:test";
import bigInt from "big-integer";
import type { TelegramClient } from "teleproto";
import { Api } from "teleproto/tl/index.js";
import { WorkerError } from "./errors.js";
import { TelegramAccountAdapter } from "./telegram-adapter.js";

// Translate simple test fixtures into raw MTProto responses. Production must
// never call GramJS's high-level dialog helper (it has a payload logging path).
function rawDialogsClient(client: TelegramClient): TelegramClient {
  const fixtureDialogs = client.getDialogs?.bind(client);
  const fixtureInvoke = client.invoke?.bind(client);
  client.getDialogs = async () => { throw new Error("high-level dialogs helper is forbidden"); };
  client.invoke = (async (request: unknown) => {
    if (!(request instanceof Api.messages.GetDialogs)) return fixtureInvoke(request as never);
    const fixtures = await fixtureDialogs({ limit: request.limit });
    const entities = fixtures.map((dialog) => dialog.entity).filter((entity): entity is Api.User | Api.Chat | Api.Channel =>
      entity instanceof Api.User || entity instanceof Api.Chat || entity instanceof Api.Channel);
    const peers = entities.map((entity) => entity instanceof Api.User
      ? new Api.PeerUser({ userId: entity.id })
      : entity instanceof Api.Chat ? new Api.PeerChat({ chatId: entity.id }) : new Api.PeerChannel({ channelId: entity.id }));
    return new Api.messages.Dialogs({
      dialogs: peers.map((peer, index) => new Api.Dialog({
        peer,
        topMessage: 1,
        readInboxMaxId: 0,
        readOutboxMaxId: 0,
        unreadCount: fixtures[index]!.unreadCount,
        unreadMentionsCount: 0,
        unreadReactionsCount: 0,
        unreadPollVotesCount: 0,
        notifySettings: new Api.PeerNotifySettings({}),
      })),
      messages: peers.map((peerId, index) => new Api.Message({ id: 1, peerId, date: Number(fixtures[index]!.date), message: "fixture only" })),
      users: entities.filter((entity): entity is Api.User => entity instanceof Api.User),
      chats: entities.filter((entity): entity is Api.Chat | Api.Channel => entity instanceof Api.Chat || entity instanceof Api.Channel),
    });
  }) as TelegramClient["invoke"];
  return client;
}

test("raw approved send reuses exact random_id and exact canonical entity", async () => {
  const me = new Api.User({ id: bigInt(1), self: true, firstName: "Owner" });
  const channel = new Api.Channel({
    id: bigInt(123),
    accessHash: bigInt(456),
    title: "Exact Channel",
    photo: new Api.ChatPhotoEmpty(),
    date: 1,
    broadcast: true,
  });
  const requests: Api.messages.SendMessage[] = [];
  const fake = {
    connect: async () => {},
    destroy: async () => {},
    getMe: async () => me,
    getDialogs: async () => [{ entity: channel, unreadCount: 0, date: 1 }],
    getMessages: async () => [new Api.Message({ id: 9, peerId: new Api.PeerChannel({ channelId: bigInt(123) }), date: 1, message: "reply context" })],
    invoke: async (request: unknown) => {
      assert.ok(request instanceof Api.messages.SendMessage);
      requests.push(request);
      return new Api.UpdateShortSentMessage({ id: 77, pts: 1, ptsCount: 1, date: 1 });
    },
  } as unknown as TelegramClient;
  const adapter = new TelegramAccountAdapter(
    { apiId: 1, apiHash: "a".repeat(32), session: "" },
    (_session, _apiId, _apiHash, options) => {
      assert.equal(options.requestRetries, 1);
      assert.equal(options.floodSleepThreshold, 0);
      assert.equal(options.autoReconnect, false);
      return rawDialogsClient(fake);
    },
  );
  await adapter.connect();
  const input = {
    peer: "channel:123" as const,
    text: "exact text",
    replyToMessageId: 9,
    telegramRandomId: "9223372036854775806",
  };
  assert.deepEqual(await adapter.sendApprovedText(input, () => {}), { messageId: 77 });
  assert.deepEqual(await adapter.sendApprovedText(input, () => {}), { messageId: 77 });
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.randomId?.toString(), input.telegramRandomId);
    assert.equal(request.message, input.text);
    assert.equal(request.peer, channel);
    assert.equal(request.noWebpage, true);
    assert.equal((request as unknown as { allowPaidStars?: unknown }).allowPaidStars, undefined);
    assert.ok(request.replyTo instanceof Api.InputReplyToMessage);
    assert.equal(request.replyTo.replyToMsgId, 9);
  }
});

test("canonical prefix mismatch never falls back to an ambiguous bare ID", async () => {
  const me = new Api.User({ id: bigInt(1), self: true, firstName: "Owner" });
  const channel = new Api.Channel({
    id: bigInt(123),
    accessHash: bigInt(456),
    title: "Channel",
    photo: new Api.ChatPhotoEmpty(),
    date: 1,
    broadcast: true,
  });
  let invoked = false;
  const fake = {
    connect: async () => {},
    destroy: async () => {},
    getMe: async () => me,
    getDialogs: async () => [{ entity: channel, unreadCount: 0, date: 1 }],
    invoke: async () => {
      invoked = true;
      throw new Error("must not invoke");
    },
  } as unknown as TelegramClient;
  const adapter = new TelegramAccountAdapter(
    { apiId: 1, apiHash: "a".repeat(32), session: "" },
    () => rawDialogsClient(fake),
  );
  await adapter.connect();
  await assert.rejects(
    adapter.sendApprovedText({ peer: "user:123", text: "x", telegramRandomId: "1" }, () => {}),
    (error) => error instanceof WorkerError && error.code === "JOB_INVALID",
  );
  assert.equal(invoked, false);
});

test("read results are shaped by shared contracts and mark Telegram content untrusted", async () => {
  const me = new Api.User({ id: bigInt(1), self: true, firstName: "Owner" });
  const user = new Api.User({ id: bigInt(2), firstName: "Alice", username: "alice" });
  const fake = {
    connect: async () => {},
    destroy: async () => {},
    getMe: async () => me,
    getDialogs: async () => [{ entity: user, unreadCount: 4, date: 1_700_000_000 }],
  } as unknown as TelegramClient;
  const adapter = new TelegramAccountAdapter(
    { apiId: 1, apiHash: "a".repeat(32), session: "" },
    () => rawDialogsClient(fake),
  );
  await adapter.connect();
  const result = await adapter.listChats({ limit: 5 });
  assert.deepEqual(result.chats[0], {
    peer: "user:2",
    kind: "direct",
    title: "Alice",
    username: "alice",
    unreadCount: 4,
    lastMessageAt: "2023-11-14T22:13:20.000Z",
    untrustedExternalContent: true,
  });
});

test("UpdateMessageID must match the persisted random_id", async () => {
  const me = new Api.User({ id: bigInt(1), self: true, firstName: "Owner" });
  const user = new Api.User({ id: bigInt(2), firstName: "Alice" });
  const fake = {
    connect: async () => {},
    destroy: async () => {},
    getMe: async () => me,
    getDialogs: async () => [{ entity: user, unreadCount: 0, date: 1 }],
    invoke: async () =>
      new Api.Updates({
        updates: [new Api.UpdateMessageID({ randomId: bigInt(999), id: 77 })],
        users: [],
        chats: [],
        date: 1,
        seq: 1,
      }),
  } as unknown as TelegramClient;
  const adapter = new TelegramAccountAdapter(
    { apiId: 1, apiHash: "a".repeat(32), session: "" },
    () => rawDialogsClient(fake),
  );
  await adapter.connect();
  await assert.rejects(
    adapter.sendApprovedText({ peer: "user:2", text: "x", telegramRandomId: "123" }, () => {}),
    (error) => error instanceof WorkerError && error.code === "SEND_OUTCOME_UNKNOWN" && error.outcomeUnknown,
  );
});

test("an unrelated new-message update is never accepted as send confirmation", async () => {
  const me = new Api.User({ id: bigInt(1), self: true, firstName: "Owner" });
  const user = new Api.User({ id: bigInt(2), firstName: "Alice" });
  const unrelated = new Api.Message({
    id: 88,
    peerId: new Api.PeerUser({ userId: bigInt(2) }),
    date: 1,
    message: "unrelated",
  });
  const fake = {
    connect: async () => {},
    destroy: async () => {},
    getMe: async () => me,
    getDialogs: async () => [{ entity: user, unreadCount: 0, date: 1 }],
    invoke: async () =>
      new Api.Updates({
        updates: [new Api.UpdateNewMessage({ message: unrelated, pts: 1, ptsCount: 1 })],
        users: [],
        chats: [],
        date: 1,
        seq: 1,
      }),
  } as unknown as TelegramClient;
  const adapter = new TelegramAccountAdapter(
    { apiId: 1, apiHash: "a".repeat(32), session: "" },
    () => rawDialogsClient(fake),
  );
  await adapter.connect();
  await assert.rejects(
    adapter.sendApprovedText({ peer: "user:2", text: "x", telegramRandomId: "123" }, () => {}),
    (error) => error instanceof WorkerError && error.code === "SEND_OUTCOME_UNKNOWN" && error.outcomeUnknown,
  );
});

test("the pre-dispatch guard runs after resolution and immediately before invoke", async () => {
  const me = new Api.User({ id: bigInt(1), self: true, firstName: "Owner" });
  const user = new Api.User({ id: bigInt(2), firstName: "Alice" });
  let fresh = true;
  let invoked = false;
  const fake = {
    connect: async () => {},
    destroy: async () => {},
    getMe: async () => me,
    getDialogs: async () => {
      fresh = false;
      return [{ entity: user, unreadCount: 0, date: 1 }];
    },
    invoke: async () => {
      invoked = true;
      return new Api.UpdateShortSentMessage({ id: 77, pts: 1, ptsCount: 1, date: 1 });
    },
  } as unknown as TelegramClient;
  const adapter = new TelegramAccountAdapter(
    { apiId: 1, apiHash: "a".repeat(32), session: "" },
    () => rawDialogsClient(fake),
  );
  await adapter.connect();
  await assert.rejects(
    adapter.sendApprovedText({ peer: "user:2", text: "x", telegramRandomId: "123" }, () => {
      if (!fresh) throw new WorkerError("JOB_EXPIRED");
    }),
    (error) => error instanceof WorkerError && error.code === "JOB_EXPIRED",
  );
  assert.equal(invoked, false);
});

test("disconnect can destroy a client while connect is still in flight", async () => {
  let rejectConnect!: (error: Error) => void;
  let connectStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    connectStarted = resolve;
  });
  let destroyed = 0;
  const fake = {
    connect: async () =>
      new Promise<void>((_resolve, reject) => {
        rejectConnect = reject;
        connectStarted();
      }),
    destroy: async () => {
      destroyed += 1;
      rejectConnect(new Error("destroyed"));
    },
    getMe: async () => new Api.User({ id: bigInt(1), self: true }),
  } as unknown as TelegramClient;
  const adapter = new TelegramAccountAdapter(
    { apiId: 1, apiHash: "a".repeat(32), session: "" },
    () => rawDialogsClient(fake),
  );
  const connecting = adapter.connect();
  await started;
  await adapter.disconnect();
  await assert.rejects(
    connecting,
    (error) => error instanceof WorkerError && error.code === "TELEGRAM_UNAVAILABLE",
  );
  assert.ok(destroyed >= 1);
});

function messageAdapter(message: Api.Message, invoke?: () => Promise<unknown>): TelegramAccountAdapter {
  const fake = {
    connect: async () => {},
    destroy: async () => {},
    getMe: async () => new Api.User({ id: bigInt(1), self: true }),
    getDialogs: async () => [{ entity: new Api.User({ id: bigInt(2), firstName: "Alice" }), unreadCount: 0, date: 1 }],
    getMessages: async () => [message],
    invoke: invoke ?? (async () => { throw new Error("unexpected mutation"); }),
  } as unknown as TelegramClient;
  return new TelegramAccountAdapter({ apiId: 1, apiHash: "a".repeat(32), session: "" }, () => rawDialogsClient(fake));
}

test("message IDs from another conversation cannot be relabeled or used for a reply", async () => {
  const message = new Api.Message({ id: 9, peerId: new Api.PeerUser({ userId: bigInt(99) }), date: 1, message: "other conversation" });
  let invoked = false;
  const adapter = messageAdapter(message, async () => {
    invoked = true;
    return new Api.UpdateShortSentMessage({ id: 77, pts: 1, ptsCount: 1, date: 1 });
  });
  await adapter.connect();
  await assert.rejects(adapter.getMessage({ peer: "user:2", messageId: 9 }), (error) => error instanceof WorkerError && error.code === "JOB_INVALID");
  await assert.rejects(adapter.listMessages({ peer: "user:2", limit: 5 }), (error) => error instanceof WorkerError && error.code === "UPSTREAM_PROTOCOL_ERROR");
  await assert.rejects(adapter.searchMessages({ peer: "user:2", query: "other", limit: 5 }), (error) => error instanceof WorkerError && error.code === "UPSTREAM_PROTOCOL_ERROR");
  await assert.rejects(adapter.sendApprovedText({ peer: "user:2", text: "reply", replyToMessageId: 9, telegramRandomId: "123" }, () => {}));
  assert.equal(invoked, false);
});

test("media results contain only declared metadata, never file credentials or bytes", async () => {
  const document = new Api.Document({
    id: bigInt(987654321),
    accessHash: bigInt(456),
    fileReference: Buffer.from("private-file-reference"),
    date: 1,
    mimeType: "application/pdf",
    size: bigInt(100),
    dcId: 4,
    attributes: [new Api.DocumentAttributeFilename({ fileName: "plan.pdf" })],
  });
  const message = new Api.Message({
    id: 9,
    peerId: new Api.PeerUser({ userId: bigInt(2) }),
    date: 1,
    message: "attachment",
    media: new Api.MessageMediaDocument({ document }),
  });
  const adapter = messageAdapter(message);
  await adapter.connect();
  const result = await adapter.getMessage({ peer: "user:2", messageId: 9 });
  assert.deepEqual(result.message.media, { kind: "document", untrustedFilename: "plan.pdf", claimedMimeType: "application/pdf", sizeBytes: 100 });
  assert.equal(result.message.untrustedExternalContent, true);
  assert.doesNotMatch(JSON.stringify(result), /accessHash|fileReference|private-file-reference|987654321|bytes|dcId/);
});

test("concurrent disconnect callers wait for the same cleanup and cannot reconnect", async () => {
  let finishDestroy!: () => void;
  let destroyStarted!: () => void;
  const destroying = new Promise<void>((resolve) => { destroyStarted = resolve; });
  const destroyed = new Promise<void>((resolve) => { finishDestroy = resolve; });
  const fake = {
    connect: async () => {},
    destroy: async () => { destroyStarted(); await destroyed; },
    getMe: async () => new Api.User({ id: bigInt(1), self: true }),
  } as unknown as TelegramClient;
  const adapter = new TelegramAccountAdapter({ apiId: 1, apiHash: "a".repeat(32), session: "" }, () => fake);
  await adapter.connect();
  const first = adapter.disconnect();
  await destroying;
  let secondFinished = false;
  const second = adapter.disconnect().then(() => { secondFinished = true; });
  await Promise.resolve();
  assert.equal(secondFinished, false);
  await assert.rejects(adapter.connect(), (error) => error instanceof WorkerError && error.code === "TELEGRAM_UNAVAILABLE");
  finishDestroy();
  await Promise.all([first, second]);
});

test("failed transport destruction remains a failure for every disconnect caller", async () => {
  const fake = {
    connect: async () => {},
    destroy: async () => { throw new Error("private transport details"); },
    getMe: async () => new Api.User({ id: bigInt(1), self: true }),
  } as unknown as TelegramClient;
  const adapter = new TelegramAccountAdapter({ apiId: 1, apiHash: "a".repeat(32), session: "" }, () => fake);
  await adapter.connect();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(adapter.disconnect(), (error) => error instanceof WorkerError && error.code === "TELEGRAM_UNAVAILABLE" && !error.message.includes("private"));
  }
});

test("raw dialog pagination never initializes messages and keeps access hashes inside the worker", async () => {
  const firstUser = new Api.User({ id: bigInt(2), accessHash: bigInt("9876543210"), firstName: "Alice" });
  const secondUser = new Api.User({ id: bigInt(3), accessHash: bigInt("8765432109"), firstName: "Bob" });
  let initializations = 0;
  let requests = 0;
  const page = (user: Api.User, messageId: number, more: boolean) => {
    const peer = new Api.PeerUser({ userId: user.id });
    const message = new Api.Message({ id: messageId, peerId: peer, date: 123, message: "never log me" });
    message._finishInit = () => { initializations += 1; throw new Error("payload canary"); };
    const args = {
      dialogs: [new Api.Dialog({ peer, topMessage: messageId, readInboxMaxId: 0, readOutboxMaxId: 0,
        unreadCount: 0, unreadMentionsCount: 0, unreadReactionsCount: 0, unreadPollVotesCount: 0, notifySettings: new Api.PeerNotifySettings({}) })],
      messages: [message], users: [user], chats: [],
    };
    return more ? new Api.messages.DialogsSlice({ ...args, count: 2 }) : new Api.messages.Dialogs(args);
  };
  const makeAdapter = () => new TelegramAccountAdapter({ apiId: 1, apiHash: "a".repeat(32), session: "" }, () => ({
    connect: async () => {}, destroy: async () => {},
    getMe: async () => new Api.User({ id: bigInt(1), self: true }),
    getDialogs: async () => { throw new Error("forbidden high-level helper"); },
    invoke: async (request: unknown) => {
      assert.ok(request instanceof Api.messages.GetDialogs);
      requests += 1;
      if (requests === 1) {
        assert.equal(request.offsetId, 0);
        return page(firstUser, 5, true);
      }
      assert.equal(request.offsetId, 5);
      assert.equal(request.offsetDate, 123);
      assert.equal(request.offsetPeer, firstUser);
      assert.equal(request.excludePinned, true);
      return page(secondUser, 4, false);
    },
  } as unknown as TelegramClient));
  const adapter = makeAdapter();
  await adapter.connect();
  const first = await adapter.listChats({ limit: 1 });
  assert.match(first.nextCursor!, /^[A-Za-z0-9_-]{32}$/);
  assert.doesNotMatch(JSON.stringify(first), /accessHash|9876543210|never log me/);
  const second = await adapter.listChats({ limit: 1, cursor: first.nextCursor });
  assert.equal(second.chats[0]!.peer, "user:3");
  assert.equal(second.nextCursor, undefined);
  assert.equal(initializations, 0);
  const restarted = makeAdapter();
  await restarted.connect();
  await assert.rejects(restarted.listChats({ limit: 1, cursor: first.nextCursor }),
    (error) => error instanceof WorkerError && error.code === "JOB_INVALID");
  assert.equal(requests, 2);
});

test("basic group member pagination preserves membership and roles without a mutation helper", async () => {
  const chat = new Api.Chat({ id: bigInt(10), title: "Team", photo: new Api.ChatPhotoEmpty(), participantsCount: 3, date: 1, version: 1 });
  const users = [1, 2, 3].map((id) => new Api.User({ id: bigInt(id), firstName: `User ${id}`, bot: id === 3 }));
  const full = new Api.messages.ChatFull({
    fullChat: new Api.ChatFull({
      id: bigInt(10), about: "Team group", notifySettings: new Api.PeerNotifySettings({}),
      participants: new Api.ChatParticipants({
        chatId: bigInt(10), version: 1,
        participants: [
          new Api.ChatParticipantCreator({ userId: bigInt(1) }),
          new Api.ChatParticipantAdmin({ userId: bigInt(2), inviterId: bigInt(1), date: 1 }),
          new Api.ChatParticipant({ userId: bigInt(3), inviterId: bigInt(1), date: 1 }),
        ],
      }),
    }),
    chats: [chat], users,
  });
  const fake = {
    connect: async () => {}, destroy: async () => {}, getMe: async () => users[0],
    getDialogs: async () => [{ entity: chat, unreadCount: 0, date: 1 }],
    invoke: async (request: unknown) => { assert.ok(request instanceof Api.messages.GetFullChat); return full; },
  } as unknown as TelegramClient;
  const adapter = new TelegramAccountAdapter({ apiId: 1, apiHash: "a".repeat(32), session: "" }, () => rawDialogsClient(fake));
  await adapter.connect();
  const first = await adapter.listChatMembers({ peer: "chat:10", limit: 2 });
  assert.deepEqual(first.members.map((member) => member.role), ["owner", "admin"]);
  const second = await adapter.listChatMembers({ peer: "chat:10", limit: 2, cursor: first.nextCursor });
  assert.deepEqual(second.members.map((member) => [member.peer, member.role, member.isBot]), [["user:3", "member", true]]);
  assert.equal(second.nextCursor, undefined);
});
