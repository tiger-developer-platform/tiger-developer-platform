import { common, createLowlight } from 'lowlight';
import { lexer, type Token, type Tokens } from 'marked';
import { createContext, Fragment, memo, useContext, useMemo, type ReactNode } from 'react';

import { decodeEntities, safeLink } from '../../../core/lib/markdownText';
import { codeAction, curlIn, highlightName, languageOf } from '../lib/codeActions';
import CopyButton from './CopyButton';

/**
 * Markdown of an answer as React elements. HTML in it is shown as text, and
 * images only as links: loading one would tell its server about the chat.
 */

export interface CodeHandlers {
  /** The chat is about MongoDB, whose commands are JavaScript. */
  mongo: boolean;
  openSql: (sql: string) => void;
  /** Shows SQL as changes of the attached query; null when there is none. */
  showChanges: ((sql: string) => void) | null;
  openCurl: (command: string) => void;
}

/** Null while the answer is being written: its last block is not complete. */
const Handlers = createContext<CodeHandlers | null>(null);

const lowlight = createLowlight(common);
type HighlightNode = ReturnType<typeof lowlight.highlight>['children'][number];

const highlighted = (nodes: HighlightNode[]): ReactNode =>
  nodes.map((node, index) => {
    if (node.type === 'text') return node.value;
    if (node.type !== 'element') return null;
    const names = node.properties.className;
    return (
      <span key={index} className={Array.isArray(names) ? names.join(' ') : undefined}>
        {highlighted(node.children as HighlightNode[])}
      </span>
    );
  });

const blockButton = 'rounded px-1.5 py-0.5 text-(--c-9ca3af) hover:bg-(--c-292e39) hover:text-white';

function CodeBlock({ token }: { token: Tokens.Code }) {
  const handlers = useContext(Handlers);
  const language = languageOf(token.lang);
  const code = token.text;
  const content = useMemo(() => {
    const name = highlightName(language);
    return lowlight.registered(name) ? highlighted(lowlight.highlight(name, code).children) : code;
  }, [language, code]);
  const action = handlers && codeAction(language, code, handlers.mongo);
  return (
    <div className="chat-code">
      <div className="flex items-center gap-1 border-b border-(--c-292d36) py-1 pl-3 pr-1.5 text-[11px]">
        <span className="mr-auto text-(--c-737d8d)">{language || 'text'}</span>
        {action === 'sql' && handlers!.showChanges && (
          <button type="button" onClick={() => handlers!.showChanges!(code)} title="Review it as changes of the query you attached" className={blockButton}>
            Show Changes
          </button>
        )}
        {action === 'sql' && (
          <button type="button" onClick={() => handlers!.openSql(code)} className={blockButton}>
            Open in Editor
          </button>
        )}
        {action === 'curl' && (
          <button type="button" onClick={() => handlers!.openCurl(curlIn(code)!)} className={blockButton}>
            Open in HTTP Client
          </button>
        )}
        <CopyButton text={code} label="Copy code" />
      </div>
      <pre>
        <code>{content}</code>
      </pre>
    </div>
  );
}

const inline = (tokens: Token[] | undefined): ReactNode => tokens?.map((token, index) => <Fragment key={index}>{inlineToken(token)}</Fragment>);

function inlineToken(token: Token): ReactNode {
  switch (token.type) {
    case 'strong':
      return <strong>{inline(token.tokens)}</strong>;
    case 'em':
      return <em>{inline(token.tokens)}</em>;
    case 'del':
      return <del>{inline(token.tokens)}</del>;
    case 'codespan':
      return <code>{(token as Tokens.Codespan).text}</code>;
    case 'br':
      return <br />;
    case 'link':
    case 'image': {
      const { href, text } = token as Tokens.Link;
      const content = token.type === 'link' ? inline(token.tokens) : `Image: ${text || href}`;
      const target = safeLink(href);
      return target ? (
        <a href={target} title={target} target="_blank" rel="noopener noreferrer">
          {content}
        </a>
      ) : (
        content
      );
    }
    case 'checkbox':
      return null;
    case 'text':
      return token.tokens ? inline(token.tokens) : decodeEntities(token.text as string);
    case 'escape':
      return (token as Tokens.Escape).text;
    default:
      return token.raw;
  }
}

function List({ token }: { token: Tokens.List }) {
  const items = token.items.map((item, index) => (
    <li key={index} className={item.task ? 'chat-task' : undefined}>
      {item.task && <input type="checkbox" checked={Boolean(item.checked)} readOnly disabled />}
      {item.tokens.map((child, childIndex) => (
        <Block key={childIndex} token={child} />
      ))}
    </li>
  ));
  return token.ordered ? <ol start={token.start === '' ? undefined : token.start}>{items}</ol> : <ul>{items}</ul>;
}

function Table({ token }: { token: Tokens.Table }) {
  return (
    <div className="chat-table">
      <table>
        <thead>
          <tr>
            {token.header.map((cell, index) => (
              <th key={index} style={{ textAlign: cell.align ?? undefined }}>
                {inline(cell.tokens)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {token.rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} style={{ textAlign: cell.align ?? undefined }}>
                  {inline(cell.tokens)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BlockContent({ token }: { token: Token }): ReactNode {
  switch (token.type) {
    case 'space':
    case 'def':
    case 'checkbox':
      return null;
    case 'heading': {
      const Heading = `h${Math.min(6, (token as Tokens.Heading).depth + 1)}` as 'h2';
      return <Heading>{inline(token.tokens)}</Heading>;
    }
    case 'paragraph':
      return <p>{inline(token.tokens)}</p>;
    case 'code':
      return <CodeBlock token={token as Tokens.Code} />;
    case 'blockquote':
      return (
        <blockquote>
          {token.tokens?.map((child, index) => (
            <Block key={index} token={child} />
          ))}
        </blockquote>
      );
    case 'list':
      return <List token={token as Tokens.List} />;
    case 'table':
      return <Table token={token as Tokens.Table} />;
    case 'hr':
      return <hr />;
    default:
      return inlineToken(token);
  }
}

/** Drawn again only when its text changed: while an answer grows, only its last block does. */
const Block = memo(BlockContent, (before, after) => before.token.raw === after.token.raw && before.token.type === after.token.type);

export default function Markdown({ text, handlers }: { text: string; handlers: CodeHandlers | null }) {
  const tokens = useMemo(() => lexer(text), [text]);
  return (
    <Handlers value={handlers}>
      <div className="chat-content">
        {tokens.map((token, index) => (
          <Block key={index} token={token} />
        ))}
      </div>
    </Handlers>
  );
}
