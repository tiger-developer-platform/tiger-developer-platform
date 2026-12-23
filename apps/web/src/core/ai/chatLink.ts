import type { AiChatAttachment } from '@tiger-developer-platform/contracts';
import { useEffect, useRef } from 'react';

/**
 * Connects the AI chat with the tools: they offer what can be attached, and
 * open the SQL and requests of answers. Modules do not import each other;
 * each registers its part here.
 */

/** Something of a tool that can be attached to a chat; it is read when it is chosen. */
export interface ChatSource {
  group: 'Query' | 'Table Structure' | 'Schema' | 'HTTP Request';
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
  /** Adds an attachment to the chat on screen, or to a new one. */
  attach: (attachment: AiChatAttachment) => void;
  openSql: (request: OpenSqlRequest) => void;
  /** Opens a cURL command as a request; throws when it cannot be read. */
  openCurl: (command: string) => void;
}

const parts = new Set<Partial<ChatLink>>();

/** Registers what a module offers (its latest functions are used). */
export function useChatLink(part: Partial<ChatLink>): void {
  const latest = useRef(part);
  useEffect(() => {
    latest.current = part;
  });
  useEffect(() => {
    const link: Partial<ChatLink> = {
      sources: () => latest.current.sources?.() ?? [],
      ...(latest.current.attach ? { attach: (attachment) => latest.current.attach?.(attachment) } : {}),
      ...(latest.current.openSql ? { openSql: (request) => latest.current.openSql?.(request) } : {}),
      ...(latest.current.openCurl ? { openCurl: (command) => latest.current.openCurl?.(command) } : {}),
    };
    parts.add(link);
    return () => {
      parts.delete(link);
    };
  }, []);
}

export const chatSources = (): ChatSource[] => [...parts].flatMap((part) => part.sources?.() ?? []);
export const attachToChat: ChatLink['attach'] = (attachment) => [...parts].find((part) => part.attach)?.attach?.(attachment);
export const openSqlInEditor: ChatLink['openSql'] = (request) => [...parts].find((part) => part.openSql)?.openSql?.(request);
export const openCurlInClient: ChatLink['openCurl'] = (command) => [...parts].find((part) => part.openCurl)?.openCurl?.(command);
