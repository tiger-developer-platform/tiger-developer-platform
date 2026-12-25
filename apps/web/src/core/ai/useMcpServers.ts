import type { McpServer } from '@tiger-developer-platform/contracts';
import { useEffect, useState } from 'react';

import { useDataChanged } from '../lib/dataChanges';
import { mcpApi } from './api';

/** The MCP servers, read again after a change here and when the window gets the focus. Empty when they cannot be read. */
export function useMcpServers(): McpServer[] {
  const [servers, setServers] = useState<McpServer[]>([]);
  const load = () => void mcpApi.list().then(setServers, () => undefined);
  useDataChanged('ai:mcp', load);
  useEffect(() => {
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, []);
  return servers;
}
