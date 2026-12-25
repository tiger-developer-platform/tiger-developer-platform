// MCP server for the tests: over stdio, or over HTTP with a port as its argument.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const schema = (...names) => ({ $schema: 'x', type: 'object', properties: Object.fromEntries(names.map((name) => [name, { type: 'string' }])) });

function create() {
  const server = new Server({ name: 'test', version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      { name: 'echo', description: 'Says it again', inputSchema: schema('text'), annotations: { readOnlyHint: true } },
      { name: 'env.read', description: 'Reads a variable', inputSchema: schema('name') },
      { name: 'fail', inputSchema: schema() },
      { name: 'wait', inputSchema: schema() },
      { name: 'exit', inputSchema: schema() },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: input } }) => {
    if (name === 'wait') await new Promise(() => undefined);
    if (name === 'exit') process.exit(1);
    if (name === 'fail') return { content: [{ type: 'text', text: 'It broke' }], isError: true };
    return { content: [{ type: 'text', text: name === 'echo' ? `echo: ${input.text}` : String(process.env[input.name]) }] };
  });
  return server;
}

if (process.argv[2] === 'broken') {
  console.error(`Missing setting, got ${process.env.TOKEN}`);
  process.exit(2);
} else if (process.argv[2] === 'http') {
  const sessions = new Map();
  const http = createServer(async (req, res) => {
    if (req.url === '/forget') return sessions.clear(), res.end();
    if (req.headers.authorization !== 'Bearer secret-token') return res.writeHead(401).end();
    const id = req.headers['mcp-session-id'];
    if (id && !sessions.has(id)) return res.writeHead(404).end();
    let transport = sessions.get(id);
    if (!transport) {
      transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, onsessioninitialized: (session) => void sessions.set(session, transport) });
      await create().connect(transport);
    }
    await transport.handleRequest(req, res);
  });
  http.listen(0, '127.0.0.1', () => console.log(http.address().port));
} else await create().connect(new StdioServerTransport());
