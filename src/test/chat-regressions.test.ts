import { beforeEach, describe, expect, it } from 'vitest';
import { lastActivityOf, unreadCountOf, useChatStore } from '../gibbon/store/chatStore';
import { parseChatSocketEvent, parseNotificationEvent } from '../gibbon/services/websocket/events';
import type { MessageRead } from '../gibbon/types/api';
const chatId = 'c310837d-27f5-46cf-b36d-5eaf25be9e1d';
const clearedAt = '2026-11-07T17:10:07.437924+00:00';
const notification = { type: 'notification', notification: { id: 'b2949d02-03d7-422a-9cb3-a3a5601b5e05', user_id: 23, actor_id: 23, chat_id: chatId, type: 'chat_cleared_by_me', title: 'Вы очистили чат', content: 'История переписки успешно очищена', is_read: false, created_at: clearedAt } };
const clear = { type: 'chat_cleared', chat_id: chatId, cleared_by: 23 };
function message(id = 'old', created_at = '2026-11-07T16:00:00Z'): MessageRead {
  return { id, chat_id: chatId, sender_id: 24, content: 'Сообщение', created_at, reads: [], reactions: [], edited_at: null, forwarded_from_user_id: null, forwarded_from_message_id: null, forwarded_from_name: null, reply_to_id: null, reply_to: null };
}
function notice() { const n = notification.notification; useChatStore.getState().addNotice(chatId, n.content, { id: n.id, kind: n.type, createdAt: n.created_at, unread: true }); }
beforeEach(() => useChatStore.getState().resetSession());
describe('Chat rules', () => {
  for (const parse of [parseNotificationEvent, parseChatSocketEvent]) {
    it(`parses the two supplied clear events using ${parse.name}`, () => { expect(parse(clear)).toEqual(clear); expect(parse(notification)).toEqual(notification); });
  }
  for (const noticeFirst of [true, false]) {
    it(`clears messages and old notices, retaining clear notice (${noticeFirst ? 'notice first' : 'clear first'})`, () => {
      const store = useChatStore.getState(); store.receiveMessage(message(), 23); store.addPending(chatId, 'pending', null); store.addNotice(chatId, 'old notice', { createdAt: '2026-11-07T16:00:00Z' });
      if (noticeFirst) notice(); store.applyChatCleared(chatId); if (!noticeFirst) notice();
      const state = useChatStore.getState(); expect(state.messagesByChat[chatId]).toEqual([]); expect(state.pendingByChat[chatId]).toEqual([]); expect(state.noticesByChat[chatId]?.map(n => n.id)).toEqual([notification.notification.id]);
    });
  }
  it('does not resurrect pre-clear messages or notifications from history', () => {
    notice(); const store = useChatStore.getState(); store.applyChatCleared(chatId); store.mergeHistory(chatId, [message()], true); store.mergeNotices(chatId, [{ id: 'old-notice', text: 'old', createdAt: '2026-11-07T16:00:00Z', unread: true }]);
    expect(useChatStore.getState().messagesByChat[chatId]).toEqual([]); expect(useChatStore.getState().noticesByChat[chatId]).toHaveLength(1);
    store.receiveMessage(message('new', '2026-11-07T18:00:00Z'), 23); expect(useChatStore.getState().messagesByChat[chatId]?.map(m => m.id)).toEqual(['new']);
  });
  it('removes message and notification unread indicators immediately', () => {
    const store = useChatStore.getState(); store.receiveMessage(message(), 23); notice(); expect(unreadCountOf(useChatStore.getState().messagesByChat[chatId], 23)).toBe(1);
    store.recordReads(chatId, ['old'], 23, clearedAt); store.markNoticesRead(chatId, [notification.notification.id]);
    expect(unreadCountOf(useChatStore.getState().messagesByChat[chatId], 23)).toBe(0); expect(useChatStore.getState().noticesByChat[chatId]?.[0]?.unread).toBe(false);
  });
  it('selects the last message, notification or reaction by time', () => {
    const m = message(); expect(lastActivityOf([m], [])?.kind).toBe('message'); notice(); const notices = useChatStore.getState().noticesByChat[chatId]; expect(lastActivityOf([m], notices)?.kind).toBe('notice');
    m.reactions = [{ user_id: 23, emoji: '👍', created_at: '2026-11-07T18:00:00Z' }]; expect(lastActivityOf([m], notices)?.kind).toBe('reaction');
  });
});
