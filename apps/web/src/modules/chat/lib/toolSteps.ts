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

/** Invisible characters, and those that change the order of the text around them, could hide what a command does. */
// eslint-disable-next-line no-control-regex, no-misleading-character-class
const DECEPTIVE = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]|[\u{e0000}-\u{e01ef}]/gu;
const visible = (text: string) => text.replace(DECEPTIVE, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);

/** What a call passes, as it is read best: a command as such, the content of a file with its lines. */
export function inputParts({ computer, input }: AiChatToolCall): Array<{ label: string; text: string }> {
  const whole = [{ label: 'Input', text: visible(input) }];
  if (!computer) return whole;
  try {
    return Object.entries(JSON.parse(input) as Record<string, unknown>).map(([name, value]) => ({
      label: name.charAt(0).toUpperCase() + name.slice(1).replaceAll('_', ' '),
      text: visible(typeof value === 'string' ? value : JSON.stringify(value)),
    }));
  } catch {
    return whole;
  }
}

/** The input in one line, for a call that is folded. */
export function inputLine(call: AiChatToolCall): string {
  if (call.computer) return inputParts(call)[0]?.text ?? '';
  try {
    return visible(
      Object.values(JSON.parse(call.input) as Record<string, unknown>)
        .map((value) => (typeof value === 'string' ? value : JSON.stringify(value)))
        .join(' · '),
    );
  } catch {
    return visible(call.input);
  }
}

/** From this many on, calls that need nothing from the user are shown as one line. */
const FOLD_FROM = 3;

/** Calls made one after the other: those to fold into one line, and those to show. */
export function foldCalls(calls: AiChatToolCall[]): { folded: AiChatToolCall[]; shown: AiChatToolCall[] } {
  const waits = ({ status, computer }: AiChatToolCall) => status === 'asking' || (status === 'running' && Boolean(computer));
  const folded = calls.filter((call) => !waits(call));
  return folded.length < FOLD_FROM ? { folded: [], shown: calls } : { folded, shown: calls.filter(waits) };
}
