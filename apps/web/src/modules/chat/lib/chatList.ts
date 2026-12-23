import type { AiChat, AiChatMessage } from '@tiger-developer-platform/contracts';

const DAY = 24 * 60 * 60 * 1000;

/** The chats under "Today", "Yesterday"…, in their order. */
export function groupByDate(chats: AiChat[], now = new Date()): Array<{ label: string; chats: AiChat[] }> {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const labelOf = (chat: AiChat) => {
    const time = new Date(chat.updatedAt).getTime();
    if (time >= today) return 'Today';
    // Half a day of slack for days of 23 or 25 hours.
    const day = new Date(time).setHours(0, 0, 0, 0);
    const days = Math.floor((today - day + DAY / 2) / DAY);
    return days <= 1 ? 'Yesterday' : days <= 7 ? 'Previous 7 days' : days <= 30 ? 'Previous 30 days' : 'Older';
  };
  const groups: Array<{ label: string; chats: AiChat[] }> = [];
  for (const chat of chats) {
    const label = labelOf(chat);
    const last = groups.at(-1);
    if (last?.label === label) last.chats.push(chat);
    else groups.push({ label, chats: [chat] });
  }
  return groups;
}

export const usedTokens = (messages: AiChatMessage[]) => messages.reduce((sum, message) => sum + message.inputTokens + message.outputTokens, 0);

/** The attachment before a message whose database the SQL of the answer is for. */
export const databaseOf = (messages: AiChatMessage[]) => messages.flatMap((message) => message.attachments).findLast((item) => item.connectionId) ?? null;

/** The query attached last before an answer, whose tab can show the answer as changes. */
export const queryTabOf = (messages: AiChatMessage[]) => messages.flatMap((message) => message.attachments).findLast((item) => item.kind === 'query' && item.tabId)?.tabId ?? null;
