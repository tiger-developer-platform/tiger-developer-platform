import { lexer, type Token, type Tokens } from 'marked';

import { decodeEntities, safeLink } from '../../../core/lib/markdownText.ts';
import type { DocNode } from './markdown.ts';

/**
 * Markdown (an answer of the AI chat) as a page's document. HTML stays text,
 * and images become links: a page only shows images of its own.
 */

type Mark = NonNullable<DocNode['marks']>[number];

const textNode = (text: string, marks: Mark[]): DocNode[] => (text ? [{ type: 'text', text, ...(marks.length ? { marks } : {}) }] : []);

const inline = (tokens: Token[] | undefined, marks: Mark[] = []): DocNode[] => (tokens ?? []).flatMap((token) => inlineToken(token, marks));

/** Marks may appear once each. */
const withMark = (marks: Mark[], mark: Mark) => [...marks.filter((item) => item.type !== mark.type), mark];

function inlineToken(token: Token, marks: Mark[]): DocNode[] {
  switch (token.type) {
    case 'strong':
      return inline(token.tokens, withMark(marks, { type: 'bold' }));
    case 'em':
      return inline(token.tokens, withMark(marks, { type: 'italic' }));
    case 'del':
      return inline(token.tokens, withMark(marks, { type: 'strike' }));
    case 'codespan':
      // Code takes no other marks.
      return textNode((token as Tokens.Codespan).text, [{ type: 'code' }]);
    case 'br':
      return [{ type: 'hardBreak' }];
    case 'link':
    case 'image': {
      const { href, text } = token as Tokens.Link;
      const target = safeLink(href);
      const linked = target ? withMark(marks, { type: 'link', attrs: { href: target } }) : marks;
      return token.type === 'link' ? inline(token.tokens, linked) : textNode(text || href, linked);
    }
    case 'checkbox':
      return [];
    case 'text':
      return token.tokens ? inline(token.tokens, marks) : textNode(decodeEntities(token.text as string).replace(/\n/g, ' '), marks);
    case 'escape':
      return textNode((token as Tokens.Escape).text, marks);
    default:
      return textNode(token.raw, marks);
  }
}

const paragraph = (content: DocNode[]): DocNode => ({ type: 'paragraph', ...(content.length ? { content } : {}) });

/** Blocks for a place that needs at least one, starting with a paragraph where it must. */
function filled(blocks: DocNode[], paragraphFirst = false): DocNode[] {
  return !blocks.length || (paragraphFirst && blocks[0].type !== 'paragraph') ? [paragraph([]), ...blocks] : blocks;
}

function list(token: Tokens.List): DocNode {
  // A list of tasks holds nothing but tasks.
  const tasks = token.items.length > 0 && token.items.every((item) => item.task);
  const content = token.items.map(
    (item): DocNode => ({
      type: tasks ? 'taskItem' : 'listItem',
      ...(tasks ? { attrs: { checked: Boolean(item.checked) } } : {}),
      content: filled(blocks(item.tokens), true),
    }),
  );
  if (tasks) return { type: 'taskList', content };
  return token.ordered ? { type: 'orderedList', attrs: { start: Number(token.start) || 1 }, content } : { type: 'bulletList', content };
}

function table(token: Tokens.Table): DocNode {
  const row = (cells: Tokens.TableCell[], type: string): DocNode => ({ type: 'tableRow', content: cells.map((cell) => ({ type, content: [paragraph(inline(cell.tokens))] })) });
  return { type: 'table', content: [row(token.header, 'tableHeader'), ...token.rows.map((cells) => row(cells, 'tableCell'))] };
}

function block(token: Token): DocNode[] {
  switch (token.type) {
    case 'space':
    case 'def':
    case 'checkbox':
      return [];
    case 'heading': {
      const content = inline(token.tokens);
      return content.length ? [{ type: 'heading', attrs: { level: Math.min(3, (token as Tokens.Heading).depth) }, content }] : [];
    }
    case 'code': {
      const { lang, text } = token as Tokens.Code;
      const language = (lang ?? '').trim().split(/[\s,{]/)[0].toLowerCase();
      return [{ type: 'codeBlock', attrs: { language: language || null }, content: textNode(text, []) }];
    }
    case 'blockquote':
      return [{ type: 'blockquote', content: filled(blocks(token.tokens)) }];
    case 'list':
      return [list(token as Tokens.List)];
    case 'table':
      return [table(token as Tokens.Table)];
    case 'hr':
      return [{ type: 'horizontalRule' }];
    case 'paragraph':
      return [paragraph(inline(token.tokens))];
    default:
      return [paragraph(inlineToken(token, []))];
  }
}

const blocks = (tokens: Token[] | undefined): DocNode[] => (tokens ?? []).flatMap(block);

export const fromMarkdown = (markdown: string): DocNode => ({ type: 'doc', content: filled(blocks(lexer(markdown))) });
