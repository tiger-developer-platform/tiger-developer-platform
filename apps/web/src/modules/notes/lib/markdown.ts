/** A page's document (ProseMirror JSON) as GitHub-flavored Markdown. */

export interface DocNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  content?: DocNode[];
}

/** Address of an image in the file (e.g. a data URI). */
export type ImageSource = (assetId: string) => string;

const escapeText = (text: string) => text.replace(/([\\`*_[\]<>~|])/g, '\\$1');
/** Characters that would start a block at the beginning of a line. */
const escapeLineStart = (line: string) => line.replace(/^(\s*)([#+-]|\d+(?=[.)]))(?=[\s.)]|$)/, (_, space: string, mark: string) => (/\d/.test(mark) ? `${space}${mark}\\` : `${space}\\${mark}`));

/** A fence longer than any run of backticks in the text. */
const fence = (text: string, least: number) => '`'.repeat(Math.max(least, ...[...text.matchAll(/`+/g)].map((run) => run[0].length + 1)));

const WRAPS: Record<string, [string, string]> = {
  bold: ['**', '**'],
  italic: ['*', '*'],
  strike: ['~~', '~~'],
  underline: ['<u>', '</u>'],
  highlight: ['<mark>', '</mark>'],
};

function textNode(node: DocNode): string {
  const text = node.text ?? '';
  const marks = node.marks ?? [];
  let result: string;
  if (marks.some((mark) => mark.type === 'code')) {
    const ticks = fence(text, 1);
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    result = `${ticks}${pad}${text}${pad}${ticks}`;
  } else result = escapeText(text);
  // Spaces stay outside the marks: "** bold**" is not bold.
  const [, before, inner, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(result)!;
  if (!inner) return result;
  let wrapped = inner;
  for (const mark of marks) {
    const wrap = WRAPS[mark.type];
    if (wrap) wrapped = `${wrap[0]}${wrapped}${wrap[1]}`;
  }
  const link = marks.find((mark) => mark.type === 'link');
  if (link) wrapped = `[${wrapped}](<${String(link.attrs?.href ?? '').replace(/[<>\n]/g, encodeURIComponent)}>)`;
  return `${before}${wrapped}${after}`;
}

const inline = (node: DocNode, lineBreak = '  \n'): string =>
  (node.content ?? []).map((child) => (child.type === 'hardBreak' ? lineBreak : textNode(child))).join('');

const indent = (text: string, prefix: string) => text.replace(/\n(?=[^\n])/g, `\n${prefix}`);

function table(node: DocNode, image: ImageSource): string {
  const rows = (node.content ?? []).map((row) =>
    (row.content ?? []).map((cell) =>
      (cell.content ?? [])
        .map((block) => (block.type === 'paragraph' || block.type === 'heading' ? inline(block, '<br>') : blockText(block, image).replace(/\|/g, '\\|')))
        .join('<br>')
        .replace(/\n/g, '<br>'),
    ),
  );
  const width = Math.max(1, ...rows.map((row) => row.length));
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, index) => cells[index] ?? '').join(' | ')} |`;
  const [head = [], ...body] = rows;
  return [line(head), line(Array<string>(width).fill('---')), ...body.map(line)].join('\n');
}

function list(node: DocNode, image: ImageSource): string {
  const start = typeof node.attrs?.start === 'number' ? node.attrs.start : 1;
  return (node.content ?? [])
    .map((item, index) => {
      const marker = node.type === 'orderedList' ? `${start + index}. ` : '- ';
      const check = item.type === 'taskItem' ? (item.attrs?.checked === true ? '[x] ' : '[ ] ') : '';
      const blocks = (item.content ?? []).map((block) => ({ block, text: blockText(block, image) }));
      // A nested list follows its line directly; other blocks need an empty line.
      const text = blocks.map(({ block, text: part }, at) => (at === 0 ? part : `${/List$/.test(block.type ?? '') ? '\n' : '\n\n'}${part}`)).join('');
      return `${marker}${check}${indent(text, ' '.repeat(marker.length))}`;
    })
    .join('\n');
}

function blockText(node: DocNode, image: ImageSource): string {
  switch (node.type) {
    case 'heading':
      return `${'#'.repeat(Number(node.attrs?.level) || 1)} ${inline(node, ' ')}`;
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return list(node, image);
    case 'blockquote':
      return blocks(node.content ?? [], image)
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n');
    case 'codeBlock': {
      const code = (node.content ?? []).map((child) => child.text ?? '').join('');
      const ticks = fence(code, 3);
      return `${ticks}${typeof node.attrs?.language === 'string' ? node.attrs.language : ''}\n${code}\n${ticks}`;
    }
    case 'horizontalRule':
      return '---';
    case 'table':
      return table(node, image);
    case 'noteImage':
      return `![${escapeText(String(node.attrs?.alt ?? ''))}](${image(String(node.attrs?.assetId ?? ''))})`;
    default:
      return inline(node).split('\n').map(escapeLineStart).join('\n');
  }
}

const blocks = (nodes: DocNode[], image: ImageSource) =>
  nodes
    .map((node) => blockText(node, image))
    .filter((text) => text.trim())
    .join('\n\n');

export function toMarkdown(title: string, document: DocNode, image: ImageSource): string {
  return `${[`# ${escapeText(title)}`, blocks(document.content ?? [], image)].filter(Boolean).join('\n\n')}\n`;
}

/** Name of an exported file, without characters Windows does not allow. */
export const fileName = (title: string) => {
  // eslint-disable-next-line no-control-regex
  const name = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[. ]+$/, '');
  return name || 'Untitled page';
};
