import type { AiChatToolCall } from '@tiger-developer-platform/contracts';

export type AnswerPart = { kind: 'text'; text: string } | { kind: 'tools'; calls: AiChatToolCall[] };

/** An answer in the order it was made: its text, with the tool calls where they came. */
export function answerParts(text: string, calls: AiChatToolCall[]): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let from = 0;
  const addText = (to?: number) => {
    const part = text.slice(from, to);
    if (part.trim()) parts.push({ kind: 'text', text: part });
  };
  for (const call of calls) {
    if (call.position > from) {
      addText(call.position);
      from = call.position;
    }
    const last = parts.at(-1);
    if (last?.kind === 'tools') last.calls.push(call);
    else parts.push({ kind: 'tools', calls: [call] });
  }
  addText();
  return parts;
}

/** The calls with this one added, or replaced when it is known. */
export const withCall = (calls: AiChatToolCall[], call: AiChatToolCall): AiChatToolCall[] =>
  calls.some(({ id }) => id === call.id) ? calls.map((item) => (item.id === call.id ? call : item)) : [...calls, call];
