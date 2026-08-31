import { randomBytes } from "node:crypto";
import bigInt from "big-integer";
import { TelegramClient } from "teleproto";
import { Logger, LogLevel } from "teleproto/extensions/Logger.js";
import { StringSession } from "teleproto/sessions/index.js";
import { Api } from "teleproto/tl/index.js";
import {
  GetChatResultSchema,
  GetMessageResultSchema,
  ListChatMembersResultSchema,
  ListChatsResultSchema,
  ListMessagesResultSchema,
  SearchMessagesResultSchema,
  type CanonicalPeer,
  type ChatDetail,
  type ChatMember,
  type ChatSummary,
  type GetChatInput,
  type GetChatResult,
  type GetMessageInput,
  type GetMessageResult,
  type ListChatMembersInput,
  type ListChatMembersResult,
  type ListChatsInput,
  type ListChatsResult,
  type ListMessagesInput,
  type ListMessagesResult,
  type MediaMetadata,
  type Message,
  type SearchMessagesInput,
  type SearchMessagesResult,
} from "./model.js";
import { TelegramSendError, WorkerError } from "./errors.js";
import type { TelegramV1Port } from "./telegram-port.js";

type SafeEntity = Api.User | Api.Chat | Api.Channel;
type CursorKind = "members" | "messages" | "search";
const MAX_TELEGRAM_INT = 2_147_483_647;
const MAX_ENTITY_CACHE = 1_000;
const MAX_DIALOG_CURSORS = 128;
type DialogPosition = { offsetDate: number; offsetId: number; offsetPeer: SafeEntity };
type SafeDialog = { entity: SafeEntity; unreadCount: number; date?: number };

function bounded(value: string | undefined, max: number): string | undefined {
  if (!value) return undefined;
  const sanitized = value.replaceAll("\0", "").slice(0, max);
  return sanitized || undefined;
}

function canonicalPeer(entity: SafeEntity): CanonicalPeer {
  if (entity instanceof Api.User) return `user:${entity.id.toString()}`;
  if (entity instanceof Api.Chat) return `chat:${entity.id.toString()}`;
  return `channel:${entity.id.toString()}`;
}

function peerKind(entity: SafeEntity): ChatSummary["kind"] {
  if (entity instanceof Api.User) return "direct";
  if (entity instanceof Api.Chat) return "group";
  return entity.megagroup ? "supergroup" : "channel";
}

function displayName(entity: SafeEntity): string {
  if (entity instanceof Api.User) {
    return bounded([entity.firstName, entity.lastName].filter(Boolean).join(" ") || "Unknown", 256) as string;
  }
  return bounded(entity.title || "Unknown", 256) as string;
}

function peerFromApiPeer(peer: Api.TypePeer | undefined): CanonicalPeer | undefined {
  if (peer instanceof Api.PeerUser) return `user:${peer.userId.toString()}`;
  if (peer instanceof Api.PeerChat) return `chat:${peer.chatId.toString()}`;
  if (peer instanceof Api.PeerChannel) return `channel:${peer.channelId.toString()}`;
  return undefined;
}

function participantRole(participant: Api.TypeChannelParticipant): ChatMember["role"] {
  if (participant instanceof Api.ChannelParticipantCreator) return "owner";
  if (participant instanceof Api.ChannelParticipantAdmin) return "admin";
  if (participant instanceof Api.ChannelParticipantBanned) return "banned";
  if (participant instanceof Api.ChannelParticipantLeft) return "left";
  if (participant instanceof Api.ChannelParticipant) return "member";
  return "restricted";
}

function participantUserId(participant: Api.TypeChannelParticipant): string {
  if ("userId" in participant && participant.userId) return participant.userId.toString();
  if (participant instanceof Api.ChannelParticipantBanned && participant.peer instanceof Api.PeerUser) {
    return participant.peer.userId.toString();
  }
  throw new WorkerError("UPSTREAM_PROTOCOL_ERROR");
}

function encodeCursor(kind: CursorKind, offset: number): string {
  return Buffer.from(JSON.stringify([kind, offset]), "utf8").toString("base64url");
}

function decodeCursor(cursor: string | undefined, kind: CursorKind): number {
  if (cursor === undefined) return 0;
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      value[0] !== kind ||
      !Number.isSafeInteger(value[1]) ||
      (value[1] as number) <= 0 ||
      (value[1] as number) > MAX_TELEGRAM_INT
    ) {
      throw new Error("invalid");
    }
    return value[1] as number;
  } catch (error) {
    throw new WorkerError("JOB_INVALID", { cause: error });
  }
}

function extractMessageId(result: Api.TypeUpdates, expectedRandomId: bigInt.BigInteger): number | undefined {
  if (result instanceof Api.UpdateShortSentMessage) return result.id;
  if (result instanceof Api.Updates || result instanceof Api.UpdatesCombined) {
    for (const update of result.updates) {
      if (update instanceof Api.UpdateMessageID) {
        if (update.randomId?.equals(expectedRandomId)) return update.id;
      }
    }
  }
  return undefined;
}

function safePositive(value: number | undefined, max: number): number | undefined {
  if (value === undefined || !Number.isSafeInteger(value) || value <= 0 || value > max) return undefined;
  return value;
}

function mediaMetadata(media: Api.TypeMessageMedia | undefined): MediaMetadata | undefined {
  if (!media) return undefined;
  if (media instanceof Api.MessageMediaPhoto) {
    const photo = media.photo instanceof Api.Photo ? media.photo : undefined;
    let dimensions: { width: number; height: number } | undefined;
    for (const size of photo?.sizes ?? []) {
      if ("w" in size && "h" in size) {
        const width = safePositive(typeof size.w === "number" ? size.w : undefined, 32_768);
        const height = safePositive(typeof size.h === "number" ? size.h : undefined, 32_768);
        if (width && height && width * height > (dimensions?.width ?? 0) * (dimensions?.height ?? 0)) {
          dimensions = { width, height };
        }
      }
    }
    return { kind: "photo", ...(dimensions ? { dimensions } : {}) };
  }
  if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) {
    const document = media.document;
    let hasSticker = false;
    let hasAnimation = false;
    let hasVideo = false;
    let isVideoNote = false;
    let hasAudio = false;
    let isVoice = false;
    let untrustedFilename: string | undefined;
    let dimensions: { width: number; height: number } | undefined;
    let durationSeconds: number | undefined;
    for (const attribute of document.attributes) {
      if (attribute instanceof Api.DocumentAttributeFilename) {
        untrustedFilename = bounded(attribute.fileName, 255);
      } else if (attribute instanceof Api.DocumentAttributeSticker) {
        hasSticker = true;
      } else if (attribute instanceof Api.DocumentAttributeAnimated) {
        hasAnimation = true;
      } else if (attribute instanceof Api.DocumentAttributeAudio) {
        hasAudio = true;
        isVoice = Boolean(attribute.voice);
        durationSeconds = safePositive(Math.trunc(attribute.duration), 604_800) ?? 0;
      } else if (attribute instanceof Api.DocumentAttributeVideo) {
        hasVideo = true;
        isVideoNote = Boolean(attribute.roundMessage);
        const width = safePositive(attribute.w, 32_768);
        const height = safePositive(attribute.h, 32_768);
        if (width && height) dimensions = { width, height };
        durationSeconds = safePositive(Math.trunc(attribute.duration), 604_800) ?? 0;
      }
    }
    const kind: MediaMetadata["kind"] = hasSticker
      ? "sticker"
      : isVideoNote
        ? "video_note"
        : hasAnimation
          ? "animation"
          : hasVideo
            ? "video"
            : isVoice
              ? "voice"
              : hasAudio
                ? "audio"
                : "document";
    const rawSize = document.size?.toJSNumber?.() ?? Number(document.size);
    const sizeBytes = Number.isSafeInteger(rawSize) && rawSize >= 0 ? rawSize : undefined;
    const claimedMimeType = bounded(document.mimeType, 127);
    return {
      kind,
      ...(untrustedFilename ? { untrustedFilename } : {}),
      ...(claimedMimeType && !/[\u0000-\u001f\u007f]/u.test(claimedMimeType) ? { claimedMimeType } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(dimensions ? { dimensions } : {}),
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    };
  }
  return { kind: "other" };
}

export class TelegramAccountAdapter implements TelegramV1Port {
  private client: TelegramClient | null = null;
  private connecting: Promise<void> | null = null;
  private disconnecting: Promise<void> | null = null;
  private closed = false;
  private readonly entityCache = new Map<CanonicalPeer, SafeEntity>();
  private readonly dialogCursors = new Map<string, DialogPosition>();

  constructor(
    private readonly credentials: Readonly<{ apiId: number; apiHash: string; session: string }>,
    private readonly createClient: (
      session: StringSession,
      apiId: number,
      apiHash: string,
      options: Record<string, unknown>,
    ) => TelegramClient = (session, apiId, apiHash, options) =>
      new TelegramClient(session, apiId, apiHash, options),
  ) {}

  async connect(): Promise<void> {
    if (this.closed) throw new WorkerError("TELEGRAM_UNAVAILABLE");
    if (this.connecting) return this.connecting;
    if (this.client) return;
    const client = this.createClient(new StringSession(this.credentials.session), this.credentials.apiId, this.credentials.apiHash, {
      connectionRetries: 3,
      requestRetries: 1,
      floodSleepThreshold: 0,
      autoReconnect: false,
      reconnectRetries: 0,
      baseLogger: new Logger(LogLevel.NONE),
    });
    // Publish the connecting client before awaiting network I/O so lease-loss
    // shutdown can destroy an in-progress connection.
    this.client = client;
    this.connecting = (async () => {
      try {
        await client.connect();
        if (this.closed || this.client !== client) throw new WorkerError("TELEGRAM_UNAVAILABLE");
        await client.getMe();
        if (this.closed || this.client !== client) throw new WorkerError("TELEGRAM_UNAVAILABLE");
      } catch (error) {
        this.closed = true;
        // Retain the client reference until disconnect completes. Cleanup must
        // still be retried if destroy itself throws, and the runner must not
        // release its singleton before that cleanup has finished.
        await client.destroy();
        throw new WorkerError("TELEGRAM_UNAVAILABLE", { retryable: true, cause: error });
      }
    })();
    return this.connecting;
  }

  async disconnect(): Promise<void> {
    if (this.disconnecting) return this.disconnecting;
    this.closed = true;
    const client = this.client;
    this.client = null;
    this.entityCache.clear();
    this.dialogCursors.clear();
    this.disconnecting = (async () => {
      if (!client) return;
      try {
        await client.destroy();
        // A connect which races destroy may still finish its own network setup.
        // Wait for it and destroy once more before allowing singleton release.
        await this.connecting?.catch(() => undefined);
        await client.destroy();
      } catch (error) {
        throw new WorkerError("TELEGRAM_UNAVAILABLE", { cause: error });
      }
    })();
    return this.disconnecting;
  }

  private connected(): TelegramClient {
    if (!this.client) throw new WorkerError("TELEGRAM_UNAVAILABLE", { retryable: true });
    return this.client;
  }

  async getMe(): Promise<{ id: string }> {
    const me = await this.connected().getMe();
    if (!(me instanceof Api.User)) throw new WorkerError("UPSTREAM_PROTOCOL_ERROR");
    return { id: me.id.toString() };
  }

  private cache(entity: SafeEntity): CanonicalPeer {
    const peer = canonicalPeer(entity);
    if (!this.entityCache.has(peer) && this.entityCache.size >= MAX_ENTITY_CACHE) {
      const oldest = this.entityCache.keys().next().value;
      if (oldest) this.entityCache.delete(oldest);
    }
    this.entityCache.set(peer, entity);
    return peer;
  }

  private async resolve(peer: CanonicalPeer): Promise<SafeEntity> {
    const cached = this.entityCache.get(peer);
    if (cached) return cached;
    // Never resolve a bare number. The canonical prefix is verified against the
    // actual entity type discovered from dialogs, preventing user/channel confusion.
    let position: DialogPosition | undefined;
    for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
      const page = await this.dialogPage(100, position);
      for (const dialog of page.dialogs) {
        const discovered = this.cache(dialog.entity);
        if (discovered === peer) return dialog.entity;
      }
      if (!page.next) break;
      position = page.next;
    }
    throw new WorkerError("JOB_INVALID");
  }

  private async dialogPage(limit: number, position?: DialogPosition): Promise<{ dialogs: SafeDialog[]; next?: DialogPosition }> {
    // The legacy GramJS high-level helper had a payload logging path. Keep this
    // narrow raw path after migration too: it needs no custom message objects,
    // drafts, or message initialization to return the permitted metadata.
    const response = await this.connected().invoke(new Api.messages.GetDialogs({
      limit,
      offsetDate: position?.offsetDate ?? 0,
      offsetId: position?.offsetId ?? 0,
      offsetPeer: position?.offsetPeer ?? new Api.InputPeerEmpty(),
      excludePinned: position !== undefined,
      hash: bigInt.zero,
    }));
    if (!(response instanceof Api.messages.Dialogs) && !(response instanceof Api.messages.DialogsSlice)) {
      throw new WorkerError("UPSTREAM_PROTOCOL_ERROR");
    }
    const entities = new Map<CanonicalPeer, SafeEntity>();
    for (const entity of [...response.users, ...response.chats]) {
      if (entity instanceof Api.User || entity instanceof Api.Chat || entity instanceof Api.Channel) {
        entities.set(canonicalPeer(entity), entity);
      }
    }
    const dates = new Map<string, number>();
    for (const message of response.messages) {
      if (message instanceof Api.Message || message instanceof Api.MessageService) {
        const peer = peerFromApiPeer(message.peerId);
        const date = safePositive(message.date, MAX_TELEGRAM_INT);
        if (peer && date) dates.set(`${peer}/${message.id}`, date);
      }
    }
    const rawDialogs = response.dialogs.filter((dialog): dialog is Api.Dialog => dialog instanceof Api.Dialog).slice(0, limit);
    const dialogs: SafeDialog[] = [];
    let next: DialogPosition | undefined;
    for (const dialog of rawDialogs) {
      const peer = peerFromApiPeer(dialog.peer);
      const entity = peer ? entities.get(peer) : undefined;
      if (!peer || !entity) continue;
      const date = dates.get(`${peer}/${dialog.topMessage}`);
      dialogs.push({ entity, unreadCount: dialog.unreadCount, ...(date ? { date } : {}) });
      if (date && safePositive(dialog.topMessage, MAX_TELEGRAM_INT)) {
        next = { offsetDate: date, offsetId: dialog.topMessage, offsetPeer: entity };
      }
    }
    return {
      dialogs,
      ...(response instanceof Api.messages.DialogsSlice && rawDialogs.length === limit && next ? { next } : {}),
    };
  }

  private rememberDialogCursor(position: DialogPosition): string {
    if (this.dialogCursors.size >= MAX_DIALOG_CURSORS) {
      const oldest = this.dialogCursors.keys().next().value;
      if (oldest) this.dialogCursors.delete(oldest);
    }
    const cursor = randomBytes(24).toString("base64url");
    this.dialogCursors.set(cursor, position);
    return cursor;
  }

  async listChats(input: ListChatsInput): Promise<ListChatsResult> {
    const position = input.cursor ? this.dialogCursors.get(input.cursor) : undefined;
    if (input.cursor && !position) throw new WorkerError("JOB_INVALID");
    const page = await this.dialogPage(input.limit, position);
    const chats: ChatSummary[] = [];
    for (const dialog of page.dialogs) {
      const entity = dialog.entity;
      const lastMessageAt = dialog.date;
      chats.push({
        peer: this.cache(entity),
        kind: peerKind(entity),
        title: displayName(entity),
        ...(entity instanceof Api.User || entity instanceof Api.Channel
          ? entity.username
            ? { username: bounded(entity.username, 64) as string }
            : {}
          : {}),
        unreadCount: Math.min(1_000_000_000, Math.max(0, dialog.unreadCount)),
        ...(lastMessageAt ? { lastMessageAt: new Date(lastMessageAt * 1_000).toISOString() } : {}),
        untrustedExternalContent: true,
      });
    }
    return ListChatsResultSchema.parse({
      chats,
      ...(page.next ? { nextCursor: this.rememberDialogCursor(page.next) } : {}),
    });
  }

  async getChat(input: GetChatInput): Promise<GetChatResult> {
    const entity = await this.resolve(input.peer);
    let description: string | undefined;
    let memberCount: number | undefined;
    if (entity instanceof Api.Channel) {
      memberCount = entity.participantsCount ?? undefined;
      try {
        const full = await this.connected().invoke(new Api.channels.GetFullChannel({ channel: entity }));
        if (full.fullChat instanceof Api.ChannelFull) {
          description = bounded(full.fullChat.about, 4_096);
          memberCount ??= full.fullChat.participantsCount ?? undefined;
        }
      } catch {
        // Basic metadata remains available when Telegram withholds full details.
      }
    } else if (entity instanceof Api.Chat) {
      memberCount = entity.participantsCount ?? undefined;
      try {
        const full = await this.connected().invoke(new Api.messages.GetFullChat({ chatId: entity.id }));
        if (full.fullChat instanceof Api.ChatFull) description = bounded(full.fullChat.about, 4_096);
      } catch {
        // Basic metadata remains available when Telegram withholds full details.
      }
    }
    const chat: ChatDetail = {
      peer: this.cache(entity),
      kind: peerKind(entity),
      title: displayName(entity),
      ...(entity instanceof Api.User || entity instanceof Api.Channel
        ? entity.username
          ? { username: bounded(entity.username, 64) as string }
          : {}
        : {}),
      ...(description ? { description } : {}),
      ...(memberCount !== undefined ? { memberCount: Math.min(1_000_000_000, Math.max(0, memberCount)) } : {}),
      isMember: !("left" in entity && entity.left === true),
      untrustedExternalContent: true,
    };
    return GetChatResultSchema.parse({ chat });
  }

  async listChatMembers(input: ListChatMembersInput): Promise<ListChatMembersResult> {
    const entity = await this.resolve(input.peer);
    if (entity instanceof Api.User) throw new WorkerError("JOB_INVALID");
    const offset = decodeCursor(input.cursor, "members");
    let members: ChatMember[];
    let hasMore = false;
    if (entity instanceof Api.Channel) {
      const result = await this.connected().invoke(
        new Api.channels.GetParticipants({
          channel: entity,
          filter: new Api.ChannelParticipantsRecent(),
          offset,
          limit: input.limit,
          hash: bigInt.zero,
        }),
      );
      if (!(result instanceof Api.channels.ChannelParticipants)) throw new WorkerError("UPSTREAM_PROTOCOL_ERROR");
      const users = new Map(
        result.users.filter((user): user is Api.User => user instanceof Api.User).map((user) => [user.id.toString(), user]),
      );
      members = result.participants.map((participant) => {
        const id = participantUserId(participant);
        const user = users.get(id);
        return {
          peer: `user:${id}`,
          displayName: user ? displayName(user) : "Unknown",
          ...(user?.username ? { username: bounded(user.username, 64) as string } : {}),
          role: participantRole(participant),
          isBot: Boolean(user?.bot),
          untrustedExternalContent: true,
        };
      });
      hasMore = offset + result.participants.length < result.count;
    } else {
      const full = await this.connected().invoke(new Api.messages.GetFullChat({ chatId: entity.id }));
      if (!(full.fullChat instanceof Api.ChatFull) || !(full.fullChat.participants instanceof Api.ChatParticipants)) {
        throw new WorkerError("JOB_INVALID");
      }
      const participants = full.fullChat.participants.participants;
      const users = new Map(
        full.users.filter((user): user is Api.User => user instanceof Api.User).map((user) => [user.id.toString(), user]),
      );
      members = participants.slice(offset, offset + input.limit).map((participant) => {
        const id = participant.userId.toString();
        const user = users.get(id);
        return {
          peer: `user:${id}`,
          displayName: user ? displayName(user) : "Unknown",
          ...(user?.username ? { username: bounded(user.username, 64) as string } : {}),
          role: participant instanceof Api.ChatParticipantCreator
            ? "owner"
            : participant instanceof Api.ChatParticipantAdmin ? "admin" : "member",
          isBot: Boolean(user?.bot),
          untrustedExternalContent: true,
        };
      });
      hasMore = offset + members.length < participants.length;
    }
    return ListChatMembersResultSchema.parse({
      members,
      ...(hasMore && members.length ? { nextCursor: encodeCursor("members", offset + members.length) } : {}),
    });
  }

  private async summarizeMessage(message: Api.Message, peer: CanonicalPeer): Promise<Message> {
    // Telegram's non-channel getMessages(ids) RPC is account-wide. Although
    // the client currently filters it, verify the actual peer here rather than
    // relabeling whatever a dependency returns as the requested conversation.
    if (peerFromApiPeer(message.peerId) !== peer) throw new WorkerError("UPSTREAM_PROTOCOL_ERROR");
    const senderPeer = peerFromApiPeer(message.fromId);
    const replyToMessageId =
      message.replyTo && "replyToMsgId" in message.replyTo
        ? safePositive(message.replyTo.replyToMsgId, Number.MAX_SAFE_INTEGER)
        : undefined;
    const text = bounded(message.message ?? "", 4_096);
    return {
      peer,
      messageId: message.id,
      ...(senderPeer ? { senderPeer } : {}),
      sentAt: new Date((message.date ?? 0) * 1_000).toISOString(),
      ...(message.editDate ? { editedAt: new Date(message.editDate * 1_000).toISOString() } : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
      outgoing: Boolean(message.out),
      ...(text ? { text } : {}),
      ...(message.media ? { media: mediaMetadata(message.media) } : {}),
      untrustedExternalContent: true,
    };
  }

  async listMessages(input: ListMessagesInput): Promise<ListMessagesResult> {
    const entity = await this.resolve(input.peer);
    const offsetId = decodeCursor(input.cursor, "messages");
    const raw = await this.connected().getMessages(entity, { limit: input.limit, ...(offsetId ? { offsetId } : {}) });
    const telegramMessages = raw.filter((message): message is Api.Message => message instanceof Api.Message);
    const messages = await Promise.all(telegramMessages.map((message) => this.summarizeMessage(message, input.peer)));
    const lastId = telegramMessages.at(-1)?.id;
    return ListMessagesResultSchema.parse({
      messages,
      ...(messages.length === input.limit && lastId ? { nextCursor: encodeCursor("messages", lastId) } : {}),
    });
  }

  async searchMessages(input: SearchMessagesInput): Promise<SearchMessagesResult> {
    const entity = await this.resolve(input.peer);
    const offsetId = decodeCursor(input.cursor, "search");
    const raw = await this.connected().getMessages(entity, {
      search: input.query,
      limit: input.limit,
      ...(offsetId ? { offsetId } : {}),
    });
    const telegramMessages = raw.filter((message): message is Api.Message => message instanceof Api.Message);
    const messages = await Promise.all(telegramMessages.map((message) => this.summarizeMessage(message, input.peer)));
    const lastId = telegramMessages.at(-1)?.id;
    return SearchMessagesResultSchema.parse({
      messages,
      ...(messages.length === input.limit && lastId ? { nextCursor: encodeCursor("search", lastId) } : {}),
    });
  }

  async getMessage(input: GetMessageInput): Promise<GetMessageResult> {
    if (!Number.isInteger(input.messageId) || input.messageId <= 0 || input.messageId > MAX_TELEGRAM_INT) {
      throw new WorkerError("JOB_INVALID");
    }
    const entity = await this.resolve(input.peer);
    const raw = await this.connected().getMessages(entity, { ids: [input.messageId] });
    const message = raw[0];
    if (!(message instanceof Api.Message) || message.id !== input.messageId || peerFromApiPeer(message.peerId) !== input.peer) {
      throw new WorkerError("JOB_INVALID");
    }
    return GetMessageResultSchema.parse({ message: await this.summarizeMessage(message, input.peer) });
  }

  async sendApprovedText(input: {
    peer: CanonicalPeer;
    text: string;
    replyToMessageId?: number;
    telegramRandomId: string;
  }, beforeDispatch: () => void): Promise<{ messageId: number }> {
    let dispatched = false;
    try {
      const entity = await this.resolve(input.peer);
      if (input.replyToMessageId !== undefined) {
        // The approved reply ID must exist in the approved conversation; it may
        // not be borrowed from the account-wide non-channel message namespace.
        await this.getMessage({ peer: input.peer, messageId: input.replyToMessageId });
      }
      const randomId = bigInt(input.telegramRandomId);
      if (randomId.lesserOrEquals(0) || randomId.greater(bigInt("9223372036854775807"))) {
        throw new WorkerError("JOB_INVALID");
      }
      // Recheck approval and lease after all of our asynchronous resolution and
      // immediately before handing the request to the MTProto library. This is
      // not a guarantee about the later network/server acceptance time.
      beforeDispatch();
      dispatched = true;
      const result = await this.connected().invoke(
        new Api.messages.SendMessage({
          peer: entity,
          message: input.text,
          randomId,
          noWebpage: true,
          ...(input.replyToMessageId
            ? { replyTo: new Api.InputReplyToMessage({ replyToMsgId: input.replyToMessageId }) }
            : {}),
        }),
      );
      const messageId = extractMessageId(result, randomId);
      if (messageId === undefined || !Number.isInteger(messageId) || messageId <= 0 || messageId > MAX_TELEGRAM_INT) {
        throw new WorkerError("SEND_OUTCOME_UNKNOWN", { outcomeUnknown: true });
      }
      return { messageId };
    } catch (error) {
      if (error instanceof WorkerError) throw error;
      throw new TelegramSendError(dispatched, error);
    }
  }
}
