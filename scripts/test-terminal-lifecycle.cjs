const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { test } = require('node:test');
const { TerminalOrchestrator } = require('../app/src/main/terminal-orchestrator.cjs');

test('completion commits only after bridge delivery, with the result already recorded', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-room-lifecycle-'));
  const events = [];
  const terminals = new EventEmitter();
  terminals.request = async (action, params) => { events.push({ action, ...params }); };
  const backend = { request: async (method, params) => {
    events.push({ method, ...params });
    return method === 'terminal.tool' ? { prepared: true, turnId: params.turnId } : { accepted: true };
  } };
  const orchestrator = new TerminalOrchestrator({ app: { getPath: () => directory }, terminals, registry: {}, backend });
  t.after(async () => { await orchestrator.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const session = { id: 'pty', threadId: 'thread', turnId: 'turn', token: 'test-token', tools: [], packet: { turnId: 'turn', input: [{ type: 'text', text: '사용자 요청' }] } };
  orchestrator.sessions.set(session.threadId, session);
  orchestrator.tokens.set(session.token, session);
  await orchestrator.listen();
  const call = async (method, params) => {
    const response = await fetch(orchestrator.endpoint, { method: 'POST', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return response.json();
  };
  await call('tools/call', { name: 'room_context', arguments: {} });
  const result = await call('tools/call', { name: 'room_turn_complete', arguments: { turnId: 'turn', output: '실제 완료 결과' } });
  assert.equal(events.some(event => event.method === 'terminal.completionDelivered'), false);
  const forged = await call('room/completionDelivered', { receipt: 'forged' });
  assert.ok(forged.error);
  assert.equal(events.some(event => event.method === 'terminal.completionDelivered'), false);
  const delivered = await call('room/completionDelivered', { receipt: result.result._meta.completionReceipt });
  assert.equal(delivered.result.accepted, true);
  const recordIndex = events.findIndex(event => event.action === 'record' && event.kind === 'result');
  const completeIndex = events.findIndex(event => event.method === 'terminal.completionDelivered');
  assert.ok(recordIndex >= 0 && recordIndex < completeIndex);
  assert.equal(events[recordIndex].text, '실제 완료 결과');
  assert.equal(events.find(event => event.kind === 'request').text, '사용자 요청');
  const replay = await call('room/completionDelivered', { receipt: result.result._meta.completionReceipt });
  assert.ok(replay.error);
  assert.equal(events.filter(event => event.method === 'terminal.completionDelivered').length, 1);
});

test('stdio bridge confirms completion delivery without another model call', async t => {
  const messages = [];
  let resolveDelivery;
  const delivery = new Promise(resolve => { resolveDelivery = resolve; });
  const server = http.createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const message = JSON.parse(raw); messages.push(message);
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: message.method === 'room/completionDelivered' ? { accepted: true } : { content: [{ type: 'text', text: 'prepared' }], _meta: { completionReceipt: 'receipt' } } }));
    if (message.method === 'room/completionDelivered') resolveDelivery();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const child = spawn(process.execPath, [path.join(__dirname, '../app/src/main/room-mcp-stdio.cjs')], { env: { ...process.env, EMPTY_ROOM_MCP_ENDPOINT: 'http://127.0.0.1:' + server.address().port + '/bridge', EMPTY_ROOM_MCP_TOKEN: 'test' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(async () => { child.kill(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'room_turn_complete', arguments: {} } }) + '\n');
  await delivery;
  child.stdin.end(); await once(child, 'exit');
  assert.equal(messages[1].method, 'room/completionDelivered');
  assert.equal(messages[1].params.receipt, 'receipt');
  assert.equal(JSON.parse(output.trim()).id, 7);
});
