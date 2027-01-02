interface Position {
  line: number;
  character: number;
}

export interface TextChange {
  range?: { start: Position; end: Position };
  text: string;
}

function offsetOf(text: string, { line, character }: Position): number {
  let start = 0;
  for (let i = 0; i < line; i++) {
    const next = text.indexOf('\n', start);
    if (next < 0) return text.length;
    start = next + 1;
  }
  const end = text.indexOf('\n', start);
  return Math.min(start + character, end < 0 ? text.length : end);
}

/** The text after the changes of a "didChange", which come one after the other. */
export function applyChanges(text: string, changes: TextChange[]): string {
  return changes.reduce((before, { range, text: inserted }) => (range ? before.slice(0, offsetOf(before, range.start)) + inserted + before.slice(offsetOf(before, range.end)) : inserted), text);
}
