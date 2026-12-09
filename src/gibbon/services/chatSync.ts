import { useAuthStore } from '../store/authStore';
import { isReadBy, useChatStore, type SystemNotice } from '../store/chatStore';
import { useUiStore } from '../store/uiStore';
import type { ChatRole, MessageRead, ServerNotification } from '../types/api';
import { isPhoneBrowser } from '../utils/device';
import { fetchNotifications, markNotificationRead } from './api/notifications';
import {
  addChatMember,
  createDirectChat,
  createGroupChat,
  deleteGroupChat,
  fetchChats,
  fetchMessages,
  removeChatMember,
  renameGroupChat,
  type GroupChatInput,
  updateMemberRole,
  updateChatDescription,
  deleteMessage,
  editMessage,
  forwardMessage,
  clearDirectChat,
  leaveGroupChat,
  setMessageReaction,
} from './api/chats';
import { blockUser, fetchBlockedUserIds, unblockUser } from './api/blocks';
import { connectToChat, disconnectChat, markMessageAsRead, sendMessage } from './websocket/realtime';
import { sendUploadedMessage } from './api/media';

const PAGE_SIZE = 30;
export const MAX_MESSAGE_LENGTH = 10000;
const NO_CONNECTION_FAILURE = 'Нет соединения с чатом';

function currentToken(): string | null {

  return useAuthStore.getState().token;
}

export async function refreshChats(): Promise<void> {
  const token = currentToken();
  if (!token) return;
  const store = useChatStore.getState();
  store.setChatsLoading();
  try {
    const chats = await fetchChats(token);
    if (currentToken() !== token) return;
    useChatStore.getState().setChats(chats);
    await Promise.all([...chats.map((chat) => loadLatest(chat.id)), loadNotifications()]);
  } catch (error) {
    useChatStore.getState().setChatsError('Не удалось загрузить чаты. Попробуйте обновить страницу.');
  }
}

export async function loadLatest(chatId: string): Promise<void> {
  const token = currentToken();
  if (!token) return;
  const version = useChatStore.getState().clearVersionByChat[chatId] ?? 0;
  useChatStore.getState().setMessagesLoading(chatId);
  try {
    const { items, hasMore, nextCursor } = await fetchMessages(token, chatId, PAGE_SIZE, null);
    if (currentToken() !== token || (useChatStore.getState().clearVersionByChat[chatId] ?? 0) !== version) return;
    
    // Передаем items и hasMore из ответа сервера (раньше было messages.length === PAGE_SIZE)
    useChatStore.getState().mergeHistory(chatId, items, hasMore, nextCursor);
    if (useChatStore.getState().activeChatId === chatId) acknowledgeActiveChat();
  } catch {
    if (currentToken() === token && (useChatStore.getState().clearVersionByChat[chatId] ?? 0) === version) {
      useChatStore.getState().setMessagesError(chatId);
    }
  }
}

export async function loadOlder(chatId: string): Promise<void> {
  const token = currentToken();
  if (!token) return;
  const state = useChatStore.getState();
  const cursor = state.nextCursorByChat?.[chatId] ?? null; // нужно добавить хранение nextCursorByChat в chatStore
  const version = state.clearVersionByChat[chatId] ?? 0;
  
  state.setMessagesLoading(chatId);
  try {
    const { items, hasMore, nextCursor } = await fetchMessages(token, chatId, PAGE_SIZE, cursor);
    if (currentToken() !== token || (useChatStore.getState().clearVersionByChat[chatId] ?? 0) !== version) return;
    
    useChatStore.getState().mergeHistory(chatId, items, hasMore, nextCursor);
    if (useChatStore.getState().activeChatId === chatId) acknowledgeActiveChat();
  } catch {
    if (currentToken() === token && (useChatStore.getState().clearVersionByChat[chatId] ?? 0) === version) {
      useChatStore.getState().setMessagesError(chatId);
    }
  }
}

async function loadNotifications(): Promise<void> {
  const token = currentToken();
  if (!token) return;
  try {
    const notifications = await fetchNotifications(token);
    if (currentToken() !== token) return;
    const byChat = new Map<string, SystemNotice[]>();
    notifications.forEach((notification) => {
      const chatId = resolveNotificationChatId(notification);
      if (chatId === null) return;
      const notice: SystemNotice = {
        id: notification.id,
        text: notification.content,
        createdAt: notification.created_at,
        unread: !notification.is_read,
        kind: notification.type,
      };
      byChat.set(chatId, [...(byChat.get(chatId) ?? []), notice]);
    });
    byChat.forEach((notices, chatId) => useChatStore.getState().mergeNotices(chatId, notices));
    deriveBlockedByFromNotifications(notifications);
    const active = useChatStore.getState().activeChatId;
    if (active) void markChatNotificationsRead(active);
  } catch {
    useChatStore.getState().setNotice('Не удалось загрузить уведомления.');
  }
}

export async function markChatNotificationsRead(chatId: string): Promise<void> {
  const token = currentToken();
  if (!token) return;
  const unreadIds = (useChatStore.getState().noticesByChat[chatId] ?? [])
    .filter((notice) => notice.unread)
    .map((notice) => notice.id);
  if (unreadIds.length === 0) return;
  // Optimistic: the badge disappears immediately; failures are restored below.
  useChatStore.getState().markNoticesRead(chatId, unreadIds);
  const readIds = await Promise.all(
    unreadIds.map(async (id) => {
      try {
        await markNotificationRead(token, id);
        return id;
      } catch {
        return null;
      }
    }),
  );
  if (currentToken() !== token) return;
  const failed = unreadIds.filter((id) => !readIds.includes(id));
  if (failed.length > 0) {
    useChatStore.setState((state) => ({
      noticesByChat: {
        ...state.noticesByChat,
        [chatId]: (state.noticesByChat[chatId] ?? []).map((notice) =>
          failed.includes(notice.id) ? { ...notice, unread: true } : notice,
        ),
      },
    }));
  }
}

export function selectChat(chatId: string): void {
  const token = currentToken();
  if (!token) return;
  const previousChatId = useChatStore.getState().activeChatId;
  if (previousChatId && previousChatId !== chatId) void markChatNotificationsRead(previousChatId);
  const chat = useChatStore.getState().chats.find((item) => item.id === chatId);
  useChatStore.getState().openChat(chatId);
  useUiStore.getState().setRightPanelOpen(chat?.type === 'group' && !isPhoneBrowser());
  connectToChat(chatId, token);
  acknowledgeActiveChat();
  void markChatNotificationsRead(chatId);
  void loadLatest(chatId);
}

export function leaveChat(): void {
  const activeChatId = useChatStore.getState().activeChatId;
  if (activeChatId) void markChatNotificationsRead(activeChatId);
  useChatStore.getState().openChat(null);
  disconnectChat();
}

export async function loadBlockedUsers(): Promise<void> {
  const token = currentToken();
  if (!token) return;
  try {
    const ids = await fetchBlockedUserIds(token);
    if (currentToken() !== token) return;
    useChatStore.getState().setBlockedUsers(ids);
  } catch {
    useChatStore.getState().setNotice('Не удалось загрузить список заблокированных.');
  }
}

export async function blockOpponent(opponent: { id: number; username: string }): Promise<void> {
  const token = currentToken();
  if (!token) return;
  await blockUser(token, opponent.username);
  useChatStore.getState().addBlockedUser(opponent.id);
}

export async function unblockOpponent(opponent: { id: number; username: string }): Promise<void> {
  const token = currentToken();
  if (!token) return;
  await unblockUser(token, opponent.username);
  useChatStore.getState().removeBlockedUser(opponent.id);
}

export async function reactToMessage(chatId: string, messageId: string, emoji: string): Promise<void> {
  const token = currentToken();
  if (!token) return;
  try {
    await setMessageReaction(token, chatId, messageId, emoji);
  } catch {
    useChatStore.getState().setNotice('Не удалось поставить реакцию. Попробуйте ещё раз.');
  }
}

export async function leaveGroup(chatId: string): Promise<void> {
  const token = currentToken();
  if (!token) return;
  try {
    await leaveGroupChat(token, chatId);
  } catch {
    useChatStore.getState().setNotice('Не удалось покинуть группу. Попробуйте ещё раз.');
    return;
  }
  if (useChatStore.getState().activeChatId === chatId) leaveChat();
  await refreshChats();
}

export async function clearDirectChatMessages(chatId: string): Promise<void> {
  const token = currentToken();
  if (!token) return;
  try {
    const version = useChatStore.getState().clearVersionByChat[chatId] ?? 0;
    await clearDirectChat(token, chatId);
    if (currentToken() !== token) return;
    if ((useChatStore.getState().clearVersionByChat[chatId] ?? 0) === version) handleChatCleared(chatId);
  } catch {
    useChatStore.getState().setNotice('Не удалось очистить чат. Попробуйте ещё раз.');
  }
}

export async function sendChatMessage(chatId: string, rawContent: string, replyToId: string | null = null): Promise<void> {
  if (useChatStore.getState().activeChatId !== chatId || !currentToken()) return;
  const content = rawContent.trim();
  if (content.length === 0 || content.length > MAX_MESSAGE_LENGTH) return;
  const localId = useChatStore.getState().addPending(chatId, content, replyToId);
  const token = currentToken();
  if (!token) {
    useChatStore.getState().failPending(chatId, localId, NO_CONNECTION_FAILURE);
    return;
  }
  try {
    const message = await sendUploadedMessage(token, chatId, content, [], replyToId);
    if (currentToken() === token) useChatStore.getState().acknowledgeSentMessage(message);
  } catch {
    if (currentToken() === token) useChatStore.getState().failPending(chatId, localId, 'Не удалось отправить. Проверьте соединение и повторите.');
  }
}

export function retryPendingMessage(chatId: string, localId: string): void {
  const pending = useChatStore.getState().pendingByChat[chatId]?.find((item) => item.localId === localId);
  if (!pending) return;
  useChatStore.getState().removePending(chatId, localId);
  void sendChatMessage(chatId, pending.content, pending.replyToId);
}

/** Re-sends messages that failed only because the chat connection was not open yet. */
export function retryUnsentMessages(chatId: string): void {
  const pending = useChatStore.getState().pendingByChat[chatId] ?? [];
  pending
    .filter((item) => item.status === 'failed' && item.failure === NO_CONNECTION_FAILURE)
    .forEach((item) => retryPendingMessage(chatId, item.localId));
}

/** Read receipts that could not be sent yet (chat socket still connecting), per chat. */
const unsentReads = new Map<string, Set<string>>();

/**
 * Marks incoming messages as read. The local state is updated immediately so the
 * unread badge disappears as soon as the chat is opened; receipts that cannot be
 * delivered yet are queued and flushed once the chat socket opens.
 */
export function acknowledgeIncomingMessages(chatId: string, messages: MessageRead[], myId: number): void {
  const unread = messages.filter((message) => message.sender_id !== myId && !isReadBy(message, myId));
  if (unread.length === 0) return;
  const queue = unsentReads.get(chatId) ?? new Set<string>();
  unread.forEach((message) => queue.add(message.id));
  unsentReads.set(chatId, queue);
  useChatStore.getState().recordReads(chatId, unread.map((message) => message.id), myId, new Date().toISOString());
  flushUnsentReads(chatId);
}

function flushUnsentReads(chatId: string): void {
  if (useChatStore.getState().activeChatId !== chatId) return;
  const queue = unsentReads.get(chatId);
  if (!queue) return;
  for (const id of queue) {
    if (!markMessageAsRead(id)) return;
    // Keep until the server acknowledges; replay safely on reconnect.
  }
}

export function confirmRead(chatId: string, messageId: string): void {
  const queue = unsentReads.get(chatId);
  queue?.delete(messageId);
  if (queue?.size === 0) unsentReads.delete(chatId);
}

export function resetReadQueue(): void { unsentReads.clear(); }

export function handleChatCleared(chatId: string): void {
  unsentReads.delete(chatId);
  useChatStore.getState().applyChatCleared(chatId);
}

export function acknowledgeActiveChat(): void {
  const { activeChatId, messagesByChat } = useChatStore.getState();
  const myId = useAuthStore.getState().user?.id ?? null;
  if (!activeChatId || myId === null) return;
  acknowledgeIncomingMessages(activeChatId, messagesByChat[activeChatId] ?? [], myId);
  flushUnsentReads(activeChatId);
}


export async function createChatWith(username: string): Promise<string> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  const chatId = await createDirectChat(token, username);
  await refreshChats();
  return chatId;
}

export async function createGroupWith(input: GroupChatInput): Promise<string> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  const chatId = await createGroupChat(token, input);
  await refreshChats();
  return chatId;
}

export async function deleteGroup(chatId: string): Promise<void> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  await deleteGroupChat(token, chatId);
  handleChatDeleted(chatId);
}

export async function renameGroup(chatId: string, title: string): Promise<void> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  await renameGroupChat(token, chatId, title);
  await refreshChats();
}

export async function addMember(chatId: string, username: string): Promise<void> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  await addChatMember(token, chatId, username);
  await refreshChats();
}

export async function removeMember(chatId: string, username: string): Promise<void> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  await removeChatMember(token, chatId, username);
  await refreshChats();
}

export async function changeMemberRole(chatId: string, username: string, role: ChatRole): Promise<void> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  await updateMemberRole(token, chatId, username, role);
}

export async function changeChatDescription(chatId: string, description: string): Promise<void> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  await updateChatDescription(token, chatId, description);
  useChatStore.getState().setChatDescription(chatId, description);
}

export async function deleteChatMessage(chatId: string, messageId: string): Promise<void> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  await deleteMessage(token, messageId);
  useChatStore.getState().removeMessage(chatId, messageId);
}

export async function changeChatMessage(chatId: string, messageId: string, content: string): Promise<void> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  await editMessage(token, messageId, content);
  useChatStore.getState().updateMessage(chatId, messageId, content, new Date().toISOString());
}

export async function forwardChatMessage(message: MessageRead, targetChatIds: string[]): Promise<void> {
  const token = currentToken();
  if (!token) throw new Error('Not authenticated');
  await forwardMessage(token, message.forwarded_from_message_id ?? message.id, targetChatIds);
  await Promise.all(targetChatIds.map((chatId) => loadLatest(chatId)));
}

export function handleChatDeleted(chatId: string): void {
  if (useChatStore.getState().activeChatId === chatId) {
    leaveChat();
    useChatStore.getState().setNotice('Групповой чат был удалён');
  }
  void refreshChats();
}

const BLOCK_NOTIFICATION_TYPES = new Set(['user_blocked', 'user_unblocked']);

export function chatOpponentUserId(chatId: string): number | null {
  const myId = useAuthStore.getState().user?.id ?? null;
  if (myId === null) return null;
  const chat = useChatStore.getState().chats.find((item) => item.id === chatId);
  if (!chat || chat.type !== 'direct') return null;
  return chat.members.find((member) => member.id !== myId)?.id ?? chat.opponent?.id ?? null;
}

function chatIdByUserId(userId: number): string | null {
  const myId = useAuthStore.getState().user?.id ?? null;
  if (myId === null) return null;
  const chat = useChatStore.getState().chats.find(
    (item) => item.type === 'direct' && item.members.some((member) => member.id === userId),
  );
  return chat?.id ?? null;
}

function chatIdByUsername(username: string): string | null {
  const chat = useChatStore.getState().chats.find(
    (item) => item.type === 'direct' && item.members.some((member) => member.username === username),
  );
  return chat?.id ?? null;
}

export function chatIdByActorId(actorId: number): string | null {
  return chatIdByUserId(actorId);
}

export function chatIdByContent(content: string): string | null {
  const match = USERNAME_IN_CONTENT.exec(content);
  if (match) return chatIdByUsername(`*${match[1]}`);
  return null;
}

const USERNAME_IN_CONTENT = /\*([^\s]+)/;

function resolveNotificationChatId(notification: ServerNotification): string | null {
  if (notification.chat_id !== null) return notification.chat_id;
  const myId = useAuthStore.getState().user?.id ?? null;
  if (myId === null) return null;
  const otherId =
    notification.actor_id !== null && notification.actor_id !== myId
      ? notification.actor_id
      : notification.user_id !== null && notification.user_id !== myId
        ? notification.user_id
        : null;
  if (otherId !== null) return chatIdByUserId(otherId);
  const match = USERNAME_IN_CONTENT.exec(notification.content);
  if (match) return chatIdByUsername(`*${match[1]}`);
  return null;
}

function deriveBlockedByFromNotifications(notifications: ServerNotification[]): void {
  const myId = useAuthStore.getState().user?.id ?? null;
  if (myId === null) return;
  const byChat = new Map<string, ServerNotification[]>();
  notifications.forEach((notification) => {
    if (!BLOCK_NOTIFICATION_TYPES.has(notification.type)) return;
    const chatId = resolveNotificationChatId(notification);
    if (chatId === null) return;
    byChat.set(chatId, [...(byChat.get(chatId) ?? []), notification]);
  });
  const blockedBy = new Set(useChatStore.getState().blockedByUserIds);
  byChat.forEach((chatNotifications, chatId) => {
    const opponentId = chatOpponentUserId(chatId);
    if (opponentId === null) return;
    const sorted = [...chatNotifications].sort(
      (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
    );
    const latest = sorted[sorted.length - 1];
    if (!latest) return;
    if (latest.type === 'user_blocked') {
      const actorId = latest.actor_id;
      if (actorId !== null && actorId !== myId) {
        blockedBy.add(opponentId);
      } else if (actorId === null) {
        blockedBy.add(opponentId);
      }
    } else {
      blockedBy.delete(opponentId);
    }
  });
  useChatStore.getState().setBlockedByUsers([...blockedBy]);
}
