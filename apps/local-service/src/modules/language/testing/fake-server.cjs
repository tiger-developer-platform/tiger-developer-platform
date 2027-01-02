/** A small language server for the tests: it answers with what it knows. */
const texts = {};
let buffer = Buffer.alloc(0);
const send = (message) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
  const all = Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
  // In two pieces, in the middle of it.
  process.stdout.write(all.subarray(0, 30));
  process.stdout.write(all.subarray(30));
};
let asked = null;
const early = [];
const handle = ({ id, method, params, result }) => {
  if (method === 'initialize') return send({ id, result: { capabilities: { hoverProvider: true }, options: params.initializationOptions, pid: process.pid } });
  if (method === 'initialized') return send({ id: 'q', method: 'workspace/configuration', params: { items: [{ section: 'fake.size' }, { section: 'other' }] } });
  if (id === 'q') {
    asked = result;
    early.splice(0).forEach(handle);
    return;
  }
  // The answer to its own question can come after the first question to it.
  if (method === 'textDocument/hover' && !asked) return void early.push({ id, method, params });
  if (method === 'textDocument/didOpen' || method === 'textDocument/didChange') {
    const { uri, version, text } = params.textDocument;
    texts[uri] = { version, text: text ?? params.contentChanges.reduce((before, change) => (change.range ? before.slice(0, change.range.start.character) + change.text + before.slice(change.range.end.character) : change.text), texts[uri]?.text ?? '') };
    return send({ method: 'textDocument/publishDiagnostics', params: { uri, version, diagnostics: [{ message: texts[uri].text }] } });
  }
  if (method === 'textDocument/didClose') return void delete texts[params.textDocument.uri];
  if (method === 'textDocument/hover') return send({ id, result: { text: texts[params.textDocument.uri]?.text ?? null, asked, open: Object.keys(texts).length } });
  if (method === 'textDocument/definition') return send({ id, result: [{ uri: params.target }] });
  if (method === 'die') return process.exit(3);
  if (method === 'shutdown') return send({ id, result: null });
  if (method === 'exit') return process.exit(0);
  if (method === '$/cancelRequest') return send({ id: params.id, error: { code: -32800, message: 'cancelled' } });
  if (id !== undefined && method !== 'wait') return send({ id, error: { code: -32601, message: 'unknown' } });
};
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf('\r\n\r\n');
    if (end < 0) return;
    const length = Number(/\d+/.exec(buffer.toString('ascii', 0, end))[0]);
    if (buffer.length < end + 4 + length) return;
    const body = buffer.toString('utf8', end + 4, end + 4 + length);
    buffer = buffer.subarray(end + 4 + length);
    handle(JSON.parse(body));
  }
});
