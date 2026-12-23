import type { AiChatAttachment } from '@tiger-developer-platform/contracts';
import { useEffect, useRef } from 'react';

/**
 * Connects the AI chat with the tools: they offer what can be attached, and
 * open the SQL and requests of answers. Modules do not import each other;
 * each registers its part here.
 */

/** Something of a tool that can be attached to a chat; it is read when it is chosen. */
export interface ChatSource {
  group: 'Query' | 'Table Structure' | 'Schema' | 'HTTP Request' | 'Load Test' | 'Note';
  label: string;
  load: () => Promise<AiChatAttachment>;
}

export interface OpenSqlRequest {
  sql: string;
  /** Null: the connection in use. */
  connectionId: string | null;
  schema: string | null;
}

interface ChatLink {
  /** Offers what the tool has open. */
  sources: () => ChatSource[];
  /** Adds an attachment to the chat on screen, or to a new one; with a prompt, that is put into the message. */
  attach: (attachment: AiChatAttachment, prompt?: string) => void;
  openSql: (request: OpenSqlRequest) => void;
  /** Opens a cURL command as a request; throws when it cannot be read. */
  openCurl: (command: string) => void;
  /** Shows SQL of an answer as changes of the query in this tab; false when the tab is closed. */
  showChanges: (sql: string, tabId: string) => boolean;
  /** Saves Markdown as a new page and opens it. */
  saveNote: (title: string, markdown: string) => Promise<void>;
}

const parts = new Set<Partial<ChatLink>>();

/** Registers what a module offers (its latest functions are used). */
export function useChatLink(part: Partial<ChatLink>): void {
  const latest = useRef(part);
  useEffect(() => {
    latest.current = part;
  });
  useEffect(() => {
    const call =
      (name: keyof ChatLink) =>
      (...args: unknown[]) =>
        (latest.current[name] as ((...args: unknown[]) => unknown) | undefined)?.(...args);
    const link = Object.fromEntries((Object.keys(latest.current) as Array<keyof ChatLink>).map((name) => [name, call(name)])) as Partial<ChatLink>;
    parts.add(link);
    return () => {
      parts.delete(link);
    };
  }, []);
}

const find = <K extends keyof ChatLink>(name: K) => [...parts].find((part) => part[name])?.[name];

export const chatSources = (): ChatSource[] => [...parts].flatMap((part) => part.sources?.() ?? []);
export const attachToChat: ChatLink['attach'] = (attachment, prompt) => find('attach')?.(attachment, prompt);
export const openSqlInEditor: ChatLink['openSql'] = (request) => find('openSql')?.(request);
export const openCurlInClient: ChatLink['openCurl'] = (command) => find('openCurl')?.(command);
export const showSqlChanges: ChatLink['showChanges'] = (sql, tabId) => find('showChanges')?.(sql, tabId) ?? false;
export const saveAsNote: ChatLink['saveNote'] = async (title, markdown) => find('saveNote')?.(title, markdown);
