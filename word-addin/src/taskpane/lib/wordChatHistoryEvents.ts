export const WORD_CHAT_HISTORY_CHANGED = "pandian-word-chat-history-changed";

export function notifyWordChatHistoryChanged(): void {
  window.dispatchEvent(new Event(WORD_CHAT_HISTORY_CHANGED));
}
