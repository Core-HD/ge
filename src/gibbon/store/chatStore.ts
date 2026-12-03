import { create } from 'zustand';
import type { ChatSummary, MessageRead, UserStatus } from '../types/api';
import type { SocketName, SocketStatus } from '../services/websocket/realtime';

export interface PendingMessage {
  localId: string;
  chatId: string;
  content: string;
  createdAt: string;
  status: 'sending' | 'failed';
  failure: string | null;
  replyToId: string | null;
}

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface SystemNotice {
  id: string;
  text: string;
  createdAt: string;
  unread: boolean;
  /** Server notification type (e.g. `chat_cleared_by_me`), when known. */
  kind?: string;
}

export function isClearNotice(notice: SystemNotice): boolean {
  return typeof notice.kind === 'string' && notice.kind.startsWith('chat_cleared');
}

interface ChatState {
  chats: ChatSummary[];
  chatsStatus: LoadStatus;
  chatsError: string | null;
  activeChatId: string | null;
  messagesByChat: Record<string, MessageRead[]>;
  messagesStatus: Record<string, LoadStatus>;
  hasOlderByChat: Record<string, boolean>;
  pendingByChat: Record<string, PendingMessage[]>;
  noticesByChat: Record<string, SystemNotice[]>;
  clearVersionByChat: Record<string, number>;
  memberRolesVersion: Record<string, number>;
  blockedUserIds: number[];
  blockedByUserIds: number[];
  descriptionByChat: Record<string, string | null>;
  typingByChat: Record<string, Record<number, number>>;
  presence: Record<number, UserStatus>;
  socketStatus: Record<SocketName, SocketStatus>;
  notice: string | null;

  setChatsLoading: () => void;
  setChats: (chats: ChatSummary[]) => void;
  setChatsError: (message: string) => void;
  updateChatTitle: (chatId: string, title: string | null) => void;
  openChat: (chatId: string | null) => void;
  setMessagesLoading: (chatId: string) => void;
  setMessagesError: (chatId: string) => void;
  mergeHistory: (chatId: string, messages: MessageRead[], hasOlder: boolean) => void;
  clearChatMessages: (chatId: string) => void;
  addNotice: (chatId: string, text: string, options?: { id?: string; unread?: boolean; kind?: string; createdAt?: string }) => void;
  applyChatCleared: (chatId: string) => void;
  recordReads: (chatId: string, messageIds: string[], userId: number, readAt: string) => void;
  markNoticesRead: (chatId: string, ids: string[]) => void;
  bumpMemberRoles: (chatId: string) => void;
  removeMessage: (chatId: string, messageId: string) => void;
  updateMessage: (chatId: string, messageId: string, content: string, editedAt: string | null) => void;
  setMessageReactions: (chatId: string, messageId: string, reactions: MessageRead['reactions']) => void;
  setBlockedUsers: (userIds: number[]) => void;
  addBlockedUser: (userId: number) => void;
  removeBlockedUser: (userId: number) => void;
  addBlockedByUser: (userId: number) => void;
  removeBlockedByUser: (userId: number) => void;
  setBlockedByUsers: (userIds: number[]) => void;
  mergeNotices: (chatId: string, notices: SystemNotice[]) => void;
  setChatDescription: (chatId: string, description: string | null) => void;
  receiveMessage: (message: MessageRead, myId: number) => void;
  acknowledgeSentMessage: (message: MessageRead) => void;
  addPending: (chatId: string, content: string, replyToId: string | null) => string;
  failPending: (chatId: string, localId: string, failure: string) => void;
  removePending: (chatId: string, localId: string) => void;
  recordRead: (chatId: string, messageId: string, userId: number, readAt: string) => void;
  setPresence: (userId: number, status: UserStatus) => void;
  setTyping: (chatId: string, userId: number, typing: boolean) => void;
  setSocketStatus: (socket: SocketName, status: SocketStatus) => void;
  setNotice: (message: string | null) => void;
  resetSession: () => void;
}

const initialState = {
  chats: [],
  chatsStatus: 'idle' as LoadStatus,
  chatsError: null,
  activeChatId: null,
  messagesByChat: {},
  messagesStatus: {},
  hasOlderByChat: {},
  pendingByChat: {},
  noticesByChat: {},
  clearVersionByChat: {},
  memberRolesVersion: {},
  blockedUserIds: [],
  blockedByUserIds: [],
  descriptionByChat: {},
  typingByChat: {},
  presence: {},
  socketStatus: { notifications: 'idle', chat: 'idle' } as Record<SocketName, SocketStatus>,
  notice: null,
};

function byCreatedAt(a: MessageRead, b: MessageRead): number {
  return Date.parse(a.created_at) - Date.parse(b.created_at);
}

export type ChatActivity =
  | { kind: 'message'; at: string; message: MessageRead }
  | { kind: 'notice'; at: string; notice: SystemNotice }
  | { kind: 'reaction'; at: string; message: MessageRead; userId: number; emoji: string };

function toMs(iso: string): number {
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : 0;
}

/** The most recent thing that happened in a chat: a message, a system notice or a reaction. */
export function lastActivityOf(
  messages: MessageRead[] | undefined,
  notices: SystemNotice[] | undefined,
): ChatActivity | undefined {
  let best: ChatActivity | undefined;
  let bestMs = -1;
  const consider = (candidate: ChatActivity) => {
    const ms = toMs(candidate.at);
    if (ms >= bestMs) {
      best = candidate;
      bestMs = ms;
    }
  };
  const lastMessage = messages?.[messages.length - 1];
  if (lastMessage) consider({ kind: 'message', at: lastMessage.created_at, message: lastMessage });
  (messages ?? []).forEach((message) => {
    message.reactions.forEach((reaction) => {
      if (toMs(reaction.created_at) > bestMs) {
        consider({ kind: 'reaction', at: reaction.created_at, message, userId: reaction.user_id, emoji: reaction.emoji });
      }
    });
  });
  const lastNotice = notices?.[notices.length - 1];
  if (lastNotice) consider({ kind: 'notice', at: lastNotice.createdAt, notice: lastNotice });
  return best;
}

export function lastMessageOf(messages: MessageRead[] | undefined): MessageRead | undefined {
  return messages?.[messages.length - 1];
}

export function isReadBy(message: MessageRead, userId: number): boolean {
  return message.reads.some((receipt) => receipt.user_id === userId);
}

export function unreadCountOf(messages: MessageRead[] | undefined, myId: number): number {
  return (messages ?? []).filter((message) => message.sender_id !== myId && !isReadBy(message, myId)).length;
}

function mergeNoticeList(existing: SystemNotice[], incoming: SystemNotice[]): SystemNotice[] {
  const known = new Set(existing.map((notice) => notice.id));
  const fresh = incoming.filter((notice) => !known.has(notice.id));
  if (fresh.length === 0) return existing;
  return trimBeforeLastClear(
    [...existing, ...fresh].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
  );
}

/** Everything before the latest "chat cleared" notice is history that was wiped. */
function trimBeforeLastClear(sorted: SystemNotice[]): SystemNotice[] {
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const notice = sorted[i];
    if (notice && isClearNotice(notice)) return i === 0 ? sorted : sorted.slice(i);
  }
  return sorted;
}


export const useChatStore = create<ChatState>((set) => ({
  ...initialState,

  setChatsLoading: () => set({ chatsStatus: 'loading', chatsError: null }),

  setChats: (chats) => set({ chats, chatsStatus: 'ready', chatsError: null }),

  setChatsError: (message) => set({ chatsStatus: 'error', chatsError: message }),

  updateChatTitle: (chatId, title) =>
    set((state) => ({
      chats: state.chats.map((chat) => (chat.id === chatId ? { ...chat, title } : chat)),
    })),

  openChat: (chatId) => set({ activeChatId: chatId }),

  clearChatMessages: (chatId) =>
    set((state) => ({
      messagesByChat: { ...state.messagesByChat, [chatId]: [] },
      hasOlderByChat: { ...state.hasOlderByChat, [chatId]: false },
    })),

  applyChatCleared: (chatId) =>
    set((state) => {
      const notices = state.noticesByChat[chatId] ?? [];
      const lastClear = [...notices].reverse().find(isClearNotice);
      const typing = { ...state.typingByChat };
      delete typing[chatId];
      return {
        messagesByChat: { ...state.messagesByChat, [chatId]: [] },
        hasOlderByChat: { ...state.hasOlderByChat, [chatId]: false },
        messagesStatus: { ...state.messagesStatus, [chatId]: 'ready' },
        clearVersionByChat: { ...state.clearVersionByChat, [chatId]: (state.clearVersionByChat[chatId] ?? 0) + 1 },
        pendingByChat: { ...state.pendingByChat, [chatId]: [] },
        noticesByChat: { ...state.noticesByChat, [chatId]: lastClear ? [lastClear] : [] },
        typingByChat: typing,
      };
    }),

  recordReads: (chatId, messageIds, userId, readAt) =>
    set((state) => {
      const existing = state.messagesByChat[chatId];
      if (!existing || messageIds.length === 0) return {};
      const ids = new Set(messageIds);
      let changed = false;
      const next = existing.map((message) => {
        if (!ids.has(message.id) || isReadBy(message, userId)) return message;
        changed = true;
        return { ...message, reads: [...message.reads, { user_id: userId, read_at: readAt }] };
      });
      return changed ? { messagesByChat: { ...state.messagesByChat, [chatId]: next } } : {};
    }),

  addNotice: (chatId, text, options = {}) =>
    set((state) => ({
      noticesByChat: {
        ...state.noticesByChat,
        [chatId]: mergeNoticeList(state.noticesByChat[chatId] ?? [], [
          {
            id: options.id ?? crypto.randomUUID(),
            text,
            createdAt: options.createdAt ?? new Date().toISOString(),
            unread: options.unread ?? false,
            ...(options.kind ? { kind: options.kind } : {}),
          },
        ]),
      },
    })),

  updateMessage: (chatId, messageId, content, editedAt) =>
    set((state) => ({
      messagesByChat: {
        ...state.messagesByChat,
        [chatId]: (state.messagesByChat[chatId] ?? []).map((message) =>
          message.id === messageId ? { ...message, content, edited_at: editedAt } : message,
        ),
      },
    })),

  setBlockedUsers: (userIds) => set({ blockedUserIds: [...new Set(userIds)] }),

  addBlockedUser: (userId) =>
    set((state) => ({
      blockedUserIds: state.blockedUserIds.includes(userId) ? state.blockedUserIds : [...state.blockedUserIds, userId],
    })),

  removeBlockedUser: (userId) =>
    set((state) => ({
      blockedUserIds: state.blockedUserIds.filter((id) => id !== userId),
    })),

  addBlockedByUser: (userId) =>
    set((state) => ({
      blockedByUserIds: state.blockedByUserIds.includes(userId) ? state.blockedByUserIds : [...state.blockedByUserIds, userId],
    })),

  removeBlockedByUser: (userId) =>
    set((state) => ({
      blockedByUserIds: state.blockedByUserIds.filter((id) => id !== userId),
    })),

  setBlockedByUsers: (userIds) => set({ blockedByUserIds: [...new Set(userIds)] }),

  setMessageReactions: (chatId, messageId, reactions) =>
    set((state) => ({
      messagesByChat: {
        ...state.messagesByChat,
        [chatId]: (state.messagesByChat[chatId] ?? []).map((message) =>
          message.id === messageId ? { ...message, reactions } : message,
        ),
      },
    })),

  removeMessage: (chatId, messageId) =>
    set((state) => ({
      messagesByChat: {
        ...state.messagesByChat,
        [chatId]: (state.messagesByChat[chatId] ?? [])
          .filter((message) => message.id !== messageId)
          .map((message) =>
            message.reply_to?.id === messageId ? { ...message, reply_to_id: null, reply_to: null } : message,
          ),
      },
    })),

  bumpMemberRoles: (chatId) =>
    set((state) => ({
      memberRolesVersion: {
        ...state.memberRolesVersion,
        [chatId]: (state.memberRolesVersion[chatId] ?? 0) + 1,
      },
    })),

  markNoticesRead: (chatId, ids) =>
    set((state) => ({
      noticesByChat: {
        ...state.noticesByChat,
        [chatId]: (state.noticesByChat[chatId] ?? []).map((notice) =>
          ids.includes(notice.id) ? { ...notice, unread: false } : notice,
        ),
      },
    })),

  mergeNotices: (chatId, notices) =>
    set((state) => ({
      noticesByChat: {
        ...state.noticesByChat,
        [chatId]: mergeNoticeList(state.noticesByChat[chatId] ?? [], notices),
      },
    })),

  setChatDescription: (chatId, description) =>
    set((state) => ({ descriptionByChat: { ...state.descriptionByChat, [chatId]: description } })),

  setMessagesLoading: (chatId) =>
    set((state) => ({ messagesStatus: { ...state.messagesStatus, [chatId]: 'loading' } })),

  setMessagesError: (chatId) =>
    set((state) => ({ messagesStatus: { ...state.messagesStatus, [chatId]: 'error' } })),

  mergeHistory: (chatId, messages, hasOlder) =>
    set((state) => {
      const existing = state.messagesByChat[chatId] ?? [];
      const known = new Set(existing.map((message) => message.id));
      const cutoff = [...(state.noticesByChat[chatId] ?? [])].reverse().find(isClearNotice);
      const fresh = messages.filter((message) => !known.has(message.id) && (!cutoff || Date.parse(message.created_at) > Date.parse(cutoff.createdAt)));
      return {
        messagesByChat: { ...state.messagesByChat, [chatId]: [...fresh, ...existing].sort(byCreatedAt) },
        messagesStatus: { ...state.messagesStatus, [chatId]: 'ready' },
        hasOlderByChat: { ...state.hasOlderByChat, [chatId]: hasOlder },
      };
    }),

  receiveMessage: (message, myId) =>
    set((state) => {
      const chatId = message.chat_id;
      const existing = state.messagesByChat[chatId] ?? [];
      const cutoff = [...(state.noticesByChat[chatId] ?? [])].reverse().find(isClearNotice);
      if (cutoff && Date.parse(message.created_at) <= Date.parse(cutoff.createdAt)) return {};
      if (existing.some((item) => item.id === message.id)) return {};

      const pending = state.pendingByChat[chatId] ?? [];
      const ownEcho = message.sender_id === myId ? pending.find((item) => item.content === message.content && (item.replyToId === null || item.replyToId === message.reply_to_id)) : undefined;
      const nextPending = ownEcho
        ? pending.filter((item) => item.localId !== ownEcho.localId)
        : pending;

      return {
        messagesByChat: { ...state.messagesByChat, [chatId]: [...existing, message].sort(byCreatedAt) },
        pendingByChat: { ...state.pendingByChat, [chatId]: nextPending },
      };
    }),

  acknowledgeSentMessage: (message) => set((state) => {
    const existing = state.messagesByChat[message.chat_id] ?? [];
    const pending = state.pendingByChat[message.chat_id] ?? [];
    const matchIndex = pending.findIndex((item) => item.status === 'sending' && item.content === message.content && item.replyToId === message.reply_to_id);
    return {
      messagesByChat: { ...state.messagesByChat, [message.chat_id]: existing.some((item) => item.id === message.id) ? existing : [...existing, message].sort(byCreatedAt) },
      pendingByChat: { ...state.pendingByChat, [message.chat_id]: matchIndex < 0 ? pending : pending.filter((_, index) => index !== matchIndex) },
    };
  }),

  addPending: (chatId, content, replyToId) => {
    const localId = crypto.randomUUID();
    set((state) => ({
      pendingByChat: {
        ...state.pendingByChat,
        [chatId]: [
          ...(state.pendingByChat[chatId] ?? []),
          { localId, chatId, content, createdAt: new Date().toISOString(), status: 'sending', failure: null, replyToId },
        ],
      },
    }));
    return localId;
  },

  failPending: (chatId, localId, failure) =>
    set((state) => {
      const list = state.pendingByChat[chatId] ?? [];
      if (!list.some((item) => item.localId === localId)) return {};
      return {
        pendingByChat: {
          ...state.pendingByChat,
          [chatId]: list.map((item) =>
            item.localId === localId ? { ...item, status: 'failed', failure } : item,
          ),
        },
      };
    }),

  removePending: (chatId, localId) =>
    set((state) => ({
      pendingByChat: {
        ...state.pendingByChat,
        [chatId]: (state.pendingByChat[chatId] ?? []).filter((item) => item.localId !== localId),
      },
    })),

  recordRead: (chatId, messageId, userId, readAt) =>
    set((state) => {
      const existing = state.messagesByChat[chatId];
      if (!existing?.some((message) => message.id === messageId && !isReadBy(message, userId))) return {};
      return {
        messagesByChat: {
          ...state.messagesByChat,
          [chatId]: existing.map((message) =>
            message.id === messageId && !isReadBy(message, userId)
              ? { ...message, reads: [...message.reads, { user_id: userId, read_at: readAt }] }
              : message,
          ),
        },
      };
    }),

  setPresence: (userId, status) =>
    set((state) => ({ presence: { ...state.presence, [userId]: status } })),

  setTyping: (chatId, userId, typing) =>
    set((state) => {
      const current = { ...(state.typingByChat[chatId] ?? {}) };
      if (typing) {
        current[userId] = Date.now();
      } else {
        delete current[userId];
      }
      return { typingByChat: { ...state.typingByChat, [chatId]: current } };
    }),

  setSocketStatus: (socket, status) =>
    set((state) => ({ socketStatus: { ...state.socketStatus, [socket]: status } })),

  setNotice: (message) => set({ notice: message }),

  resetSession: () => set({ ...initialState }),
}));
