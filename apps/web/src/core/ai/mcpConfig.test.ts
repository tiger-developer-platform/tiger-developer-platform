import assert from 'node:assert/strict';
import { test } from 'node:test';

import { joinCommand, parseMcpConfig, splitCommand } from './mcpConfig.ts';

test('command lines are split and joined again', () => {
  assert.deepEqual(splitCommand(`npx  -y "@a/b" 'C:\\My Files' ""`), ['npx', '-y', '@a/b', 'C:\\My Files', '']);
  assert.throws(() => splitCommand('npx "a'), /not closed/);
  for (const parts of [['npx', '-y', 'a b', '', `it's "both"`, '"', '{"a": 1}'], ['C:\\x\\y.exe']]) assert.deepEqual(splitCommand(joinCommand(parts)), parts);
});

test('server settings of other apps are read', () => {
  const server = { command: 'npx', args: ['-y', 'x'], env: { TOKEN: 'a' } };
  const expected = { name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'x'], url: '', values: [{ name: 'TOKEN', value: 'a' }], enabled: true };
  assert.deepEqual(parseMcpConfig(JSON.stringify({ mcpServers: { files: server } })), [expected]);
  assert.deepEqual(parseMcpConfig(JSON.stringify({ servers: { files: server } })), [expected]);
  assert.deepEqual(parseMcpConfig(`"files": ${JSON.stringify(server)},`), [expected]);
  assert.equal(parseMcpConfig(JSON.stringify(server))[0].name, 'MCP server');
  assert.deepEqual(parseMcpConfig('{"docs":{"type":"http","url":"https://a.example/mcp","headers":{"Authorization":"Bearer a"}}}'), [
    { name: 'docs', transport: 'http', command: '', args: [], url: 'https://a.example/mcp', values: [{ name: 'Authorization', value: 'Bearer a' }], enabled: true },
  ]);
  assert.throws(() => parseMcpConfig('{'), /not valid JSON/);
  assert.throws(() => parseMcpConfig('{"a": 1}'), /No server/);
});
