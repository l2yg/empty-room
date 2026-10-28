const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { PendingRequests } = require('../app/src/main/pending-requests.cjs');
const { validateMethod, validateTerminalRequest, externalUrl } = require('../app/src/main/ipc-policy.cjs');
const { containedFile } = require('../app/src/main/local-files.cjs');
const { Backend } = require('../app/src/main/backend.cjs');
const { EmbeddedBrowsers } = require('../app/src/main/embedded-browser.cjs');

test('workspace IPC exposes user actions but not runtime persistence or impersonation methods',()=>{
  assert.doesNotThrow(()=>validateMethod('workspace.message.send'));
  assert.doesNotThrow(()=>validateMethod('workspace.message.retry'));
  for(const action of ['delete','restore'])assert.doesNotThrow(()=>validateMethod('workspace.agent.'+action));
  for(const action of ['list','save','delete','export','import','download','builtins'])assert.doesNotThrow(()=>validateMethod('workspace.template.'+action));
  for(const action of ['list','get','history','save','delete','search','proposals','proposal','resolve'])assert.doesNotThrow(()=>validateMethod('workspace.document.'+action));
  assert.throws(()=>validateMethod('workspace.runtime.document'));
  assert.doesNotThrow(()=>validateMethod('workspace.approval.resolve'));
  assert.doesNotThrow(()=>validateMethod('workspace.approval.list'));
  assert.doesNotThrow(()=>validateMethod('workspace.approval.open'));
  for(const action of ['list','save','run','delete'])assert.doesNotThrow(()=>validateMethod('workspace.routine.'+action));
  assert.throws(()=>validateMethod('workspace.routine.tick'));
  for(const action of ['list','save','delete'])assert.doesNotThrow(()=>validateMethod('workspace.skill.'+action));
  assert.throws(()=>validateMethod('workspace.skill.resolve'));
  assert.doesNotThrow(()=>validateMethod('workspace.proposal.list'));
  assert.doesNotThrow(()=>validateMethod('workspace.proposal.resolve'));
  assert.throws(()=>validateMethod('workspace.runtime.proposal'));
  assert.throws(()=>validateMethod('workspace.runtime.history'));
  assert.throws(()=>validateMethod('workspace.runtime.cancel'));
  assert.doesNotThrow(()=>validateMethod('workspace.execution.list'));
  assert.doesNotThrow(()=>validateMethod('workspace.provider.models'));
  assert.doesNotThrow(()=>validateMethod('workspace.migration.status'));
  for(const action of ['list','login','reload'])assert.doesNotThrow(()=>validateMethod('workspace.mcp.'+action));
  for(const action of ['call','config.write','token.read'])assert.throws(()=>validateMethod('workspace.mcp.'+action));
  for(const action of ['search','read','remember','forget'])assert.doesNotThrow(()=>validateMethod('workspace.memory.'+action));
  assert.throws(()=>validateMethod('workspace.runtime.handoff'));
  assert.throws(()=>validateMethod('workspace.runtime.message'));
  assert.throws(()=>validateMethod('workspace.runtime.delivery'));
});

test('requests resolve out of order, ignore duplicate replies and release timers', async () => {
  const requests = new PendingRequests();
  const first = requests.create(1, 1000, 'timeout', () => {});
  const second = requests.create(2, 1000, 'timeout', () => {});
  requests.resolve(2, 'second'); requests.resolve(1, 'first'); requests.reject(1, new Error('late'));
  assert.deepEqual(await Promise.all([first, second]), ['first', 'second']);
  assert.equal(requests.pending.size, 0);
});

test('send failures clean up immediately and do not affect later requests', async () => {
  const requests = new PendingRequests(), error = new Error('closed pipe');
  await assert.rejects(requests.create(1, 1000, 'timeout', () => { throw error; }), error);
  await assert.rejects(requests.create(2, 1000, 'timeout', done => done(error)), error);
  assert.equal(requests.pending.size, 0);
  const next = requests.create(3, 1000, 'timeout', () => {});
  requests.resolve(3, 42);
  assert.equal(await next, 42);
});

test('timeout and process shutdown reject and release all outstanding requests', async () => {
  const requests = new PendingRequests();
  await assert.rejects(requests.create(1, 5, 'original timeout', () => {}), /original timeout/);
  const first = requests.create(2, 1000, 'timeout', () => {});
  const second = requests.create(3, 1000, 'timeout', () => {});
  const checks = [assert.rejects(first, /exit/), assert.rejects(second, /exit/)];
  requests.fail(new Error('exit'));
  await Promise.all(checks);
  assert.equal(requests.pending.size, 0);
});

test('backend transport retains the exact request envelope and handles write errors', async () => {
  const backend = new Backend({}); backend.ready = true;
  const packets = [];
  backend.child = { stdin: { write(raw, done) {
    packets.push(JSON.parse(raw)); done();
  } } };
  const response = backend.request('run.get', { id: 'run' });
  assert.deepEqual(packets, [{ id: 1, method: 'run.get', params: { id: 'run' } }]);
  backend.requests.resolve(1, { id: 'run' });
  assert.deepEqual(await response, { id: 'run' });
  backend.child.stdin.write = (_raw, done) => done(new Error('pipe closed'));
  await assert.rejects(backend.request('run.list'), /pipe closed/);
  assert.equal(backend.requests.pending.size, 0);
});

test('browser transport retains the exact request envelope and response', async () => {
  const browsers = new EmbeddedBrowsers({});
  const requests = new PendingRequests(), packets = [];
  const entry = { nextId: 0, requests, child: { stdin: { write(raw, done) { packets.push(JSON.parse(raw)); done(); } } } };
  const response = browsers.request(entry, 'create-page', { url: 'about:blank' });
  assert.deepEqual(packets, [{ id: 1, action: 'create-page', url: 'about:blank' }]);
  requests.resolve(1, { targetId: 'target' });
  assert.deepEqual(await response, { targetId: 'target' });
});

test('terminal transport preserves envelopes, events and process-exit cleanup', async () => {
  const file = path.resolve(__dirname, '../app/src/main/terminal-sessions.cjs');
  const localRequire = createRequire(file), child = new EventEmitter(), packets = [];
  child.postMessage = packet => packets.push(packet);
  const electron = { app: { isPackaged: false, getPath: () => os.tmpdir() }, utilityProcess: { fork: () => child } };
  const loaded = { exports: {} };
  const requireWithElectron = Object.assign(name => name === 'electron' ? electron : localRequire(name), { resolve: localRequire.resolve });
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: requireWithElectron,
    module: loaded, __dirname: path.dirname(file), process,
  });
  const sessions = new loaded.exports.TerminalSessions();
  const events = []; sessions.on('event', event => events.push(event));
  const response = sessions.request('list');
  assert.deepEqual(JSON.parse(JSON.stringify(packets)), [{ requestId: 1, action: 'list', params: {} }]);
  child.emit('message', { requestId: 1, result: ['session'] });
  assert.deepEqual(await response, ['session']);
  child.emit('message', { type: 'activity', id: 'session' });
  assert.equal(events[0].type, 'activity');
  const pending = sessions.request('attach', { id: 'session' });
  const rejected = assert.rejects(pending, /터미널 프로세스가 종료/);
  child.emit('exit'); await rejected;
  assert.equal(sessions.requests.pending.size, 0);
  assert.equal(events[1].type, 'disconnected');
});

test('terminal IPC preserves action limits and rejects unknown actions and malformed values', () => {
  for (const action of ['create', 'list', 'attach', 'detach', 'close', 'resume']) validateTerminalRequest(action, { id: 'session' });
  validateTerminalRequest('write', { id: 'session', data: 'a'.repeat(1048576) });
  validateTerminalRequest('ack', { id: 'session', sequence: 0 });
  for (const [cols, rows] of [[2, 1], [500, 300]]) validateTerminalRequest('resize', { id: 'session', cols, rows });
  for (const params of [null, [], 'params']) assert.throws(() => validateTerminalRequest('list', params));
  assert.throws(() => validateTerminalRequest('shutdown', {}));
  assert.throws(() => validateTerminalRequest('write', { id: 'session', data: 'a'.repeat(1048577) }));
  assert.throws(() => validateTerminalRequest('ack', { id: 'session', sequence: -1 }));
  assert.throws(() => validateTerminalRequest('resize', { id: 'session', cols: 501, rows: 24 }));
  assert.throws(() => validateTerminalRequest('attach', { id: 'a'.repeat(81) }));
  validateMethod('run.start'); validateMethod('approval.resolve');
  for (const method of ['runtime.shutdown', 'terminal.configure', '__proto__']) assert.throws(() => validateMethod(method));
});

test('external URLs retain allowed destinations and reject credential and host confusion', () => {
  const hosts = ['auth.openai.com'];
  const allowed = 'https://auth.openai.com/path?state=example#section';
  assert.equal(externalUrl(allowed, hosts, 'denied'), allowed);
  for (const raw of ['http://auth.openai.com/', 'https://auth.openai.com.attacker.example/', 'https://auth.openai.com@attacker.example/', 'https://user:pass@auth.openai.com/', 'file:///tmp/file']) {
    assert.throws(() => externalUrl(raw, hosts, 'denied'), /denied/);
  }
});

test('temporary file containment rejects traversal, sibling prefixes and junction escapes', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-room-boundary-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'attachments'), outside = path.join(directory, 'attachments-other');
  fs.mkdirSync(root); fs.mkdirSync(outside);
  const inside = path.join(root, 'text.txt'), secret = path.join(outside, 'text.txt');
  fs.writeFileSync(inside, 'inside'); fs.writeFileSync(secret, 'outside');
  assert.equal(containedFile(root, inside), fs.realpathSync(inside));
  assert.equal(containedFile(root, secret), null);
  assert.equal(containedFile(root, path.join(root, '..', 'attachments-other', 'text.txt')), null);
  const link = path.join(root, 'linked');
  fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(containedFile(root, path.join(link, 'text.txt')), null);
});
