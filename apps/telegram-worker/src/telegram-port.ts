import type {
  GetChatInput,
  GetChatResult,
  GetMessageInput,
  GetMessageResult,
  ListChatMembersInput,
  ListChatMembersResult,
  ListChatsInput,
  ListChatsResult,
  ListMessagesInput,
  ListMessagesResult,
  SearchMessagesInput,
  SearchMessagesResult,
} from "./model.js";

export interface TelegramV1Port {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  getMe(): Promise<{ id: string }>;
  listChats(input: ListChatsInput): Promise<ListChatsResult>;
  getChat(input: GetChatInput): Promise<GetChatResult>;
  listChatMembers(input: ListChatMembersInput): Promise<ListChatMembersResult>;
  listMessages(input: ListMessagesInput): Promise<ListMessagesResult>;
  searchMessages(input: SearchMessagesInput): Promise<SearchMessagesResult>;
  getMessage(input: GetMessageInput): Promise<GetMessageResult>;
  sendApprovedText(input: {
    peer: import("./model.js").CanonicalPeer;
    text: string;
    replyToMessageId?: number;
    telegramRandomId: string;
  }, beforeDispatch: () => void): Promise<{ messageId: number }>;
}
