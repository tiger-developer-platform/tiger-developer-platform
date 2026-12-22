/** Reads what the service needs from a page's document (ProseMirror JSON). */

interface DocNode {
  type?: unknown;
  text?: unknown;
  attrs?: { checked?: unknown; assetId?: unknown };
  content?: unknown;
}

export interface OpenTask {
  /** Position among all tasks of the page, checked ones too. */
  index: number;
  text: string;
}

export interface NoteContentInfo {
  /** Plain text, one line per block. */
  text: string;
  openTasks: OpenTask[];
  doneTasks: number;
}

const childrenOf = (node: DocNode): DocNode[] =>
  Array.isArray(node.content) ? node.content.filter((child): child is DocNode => typeof child === 'object' && child !== null) : [];

/** Text of the node's own inline content. */
const inlineText = (node: DocNode): string =>
  childrenOf(node)
    .map((child) => (typeof child.text === 'string' ? child.text : child.type === 'hardBreak' ? ' ' : ''))
    .join('');

/** The task's own line, without the tasks nested in it. */
const taskText = (node: DocNode): string => {
  const [line] = childrenOf(node);
  return line ? inlineText(line).trim() : '';
};

export const EMPTY_DOCUMENT: Record<string, unknown> = { type: 'doc', content: [{ type: 'paragraph' }] };

export function readContent(document: Record<string, unknown>): NoteContentInfo {
  const lines: string[] = [];
  const openTasks: OpenTask[] = [];
  let doneTasks = 0;

  const visit = (node: DocNode) => {
    const children = childrenOf(node);
    if (node.type === 'taskItem') {
      if (node.attrs?.checked === true) doneTasks += 1;
      // The task's own line; tasks nested in it are counted on their own.
      else openTasks.push({ index: openTasks.length + doneTasks, text: taskText(node) });
    }
    const text = inlineText(node);
    if (text.trim()) lines.push(text);
    for (const child of children) visit(child);
  };
  visit(document);

  return { text: lines.join('\n').normalize('NFC'), openTasks, doneTasks };
}

/** The document with an unchecked task at its end, in the task list there if it ends with one. */
export function withTask(document: Record<string, unknown>, text: string): Record<string, unknown> {
  const task = { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
  const blocks: DocNode[] = [...childrenOf(document)];
  // Empty lines at the end stay below the tasks.
  let end = blocks.length;
  while (end > 0 && blocks[end - 1].type === 'paragraph' && !childrenOf(blocks[end - 1]).length) end -= 1;
  const last = blocks[end - 1];
  if (last?.type === 'taskList') blocks[end - 1] = { ...last, content: [...childrenOf(last), task] };
  else blocks.splice(end, 0, { type: 'taskList', content: [task] });
  return { ...document, content: blocks };
}

/** The document with the task at `index` checked or not; null when that task has another text by now. */
export function withTaskChecked(document: Record<string, unknown>, { index, text }: OpenTask, checked: boolean): Record<string, unknown> | null {
  const copy = structuredClone(document);
  let count = 0;
  const find = (node: DocNode): DocNode | null => {
    if (node.type === 'taskItem' && count++ === index) return node;
    for (const child of childrenOf(node)) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  const task = find(copy);
  if (!task || taskText(task) !== text) return null;
  task.attrs = { ...task.attrs, checked };
  return copy;
}

/** Ids of the images a stored document names. */
export const assetIds = (json: string): string[] => [...json.matchAll(/"assetId":"([0-9a-f-]{36})"/g)].map((match) => match[1]);

/**
 * Lower case without accents, character by character, so a position in the
 * result is the same position in the (NFC) text. "İ", "I" and "ı" all become "i".
 */
export function foldText(text: string): string {
  let folded = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    folded += char === 'ı' ? 'i' : char < '\u0080' ? char.toLowerCase() : (char.normalize('NFD')[0].toLowerCase()[0] ?? char);
  }
  return folded;
}

const SNIPPET_BEFORE = 40;
const SNIPPET_LENGTH = 160;

/** Text around the first of the (folded) words found; '' when none is in it. */
export function snippetOf(text: string, words: string[]): string {
  const folded = foldText(text);
  const found = words.map((word) => folded.indexOf(word)).filter((index) => index >= 0);
  if (!found.length) return '';
  const start = Math.max(0, Math.min(...found) - SNIPPET_BEFORE);
  const end = Math.min(text.length, start + SNIPPET_LENGTH);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
}
