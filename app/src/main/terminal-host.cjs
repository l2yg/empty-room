const pty = require(process.env.EMPTY_ROOM_PTY_MODULE || 'node-pty');
const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');
const crypto = require('node:crypto');

const sessions = new Map();
const send = message => process.parentPort.postMessage(message);
function info(session) {
  return { id: session.id, provider: session.provider, name: session.name, cwd: session.cwd, cols: session.terminal.cols, rows: session.terminal.rows, exited: session.exited, exitCode: session.exitCode };
}
function find(id) {
  const session = sessions.get(id);
  if (!session) throw new Error('터미널 세션을 찾을 수 없습니다.');
  return session;
}
function flow(session) {
  if (session.exited) return;
  if (session.pending + session.pendingDisplay > 262144) session.child.pause();
  else if (session.pending + session.pendingDisplay < 65536) session.child.resume();
}
async function handle(action, params) {
  if (action === 'shutdown') {
    for (const session of sessions.values()) { const running = !session.exited; session.exited = true; if (running) session.child.kill(); session.terminal.dispose(); }
    sessions.clear(); return;
  }
  if (action === 'list') return [...sessions.values()].map(info);
  if (action === 'create') {
    if (params.managed && sessions.size >= 9) {
      const previous = [...sessions.values()].find(session => session.managed && session.exited);
      if (previous) { previous.terminal.dispose(); sessions.delete(previous.id); }
    }
    if (sessions.size >= 9) throw new Error('터미널은 최대 9개까지 열 수 있습니다. 종료한 탭을 닫아주세요.');
    const terminal = new Terminal({ cols: params.cols, rows: params.rows, scrollback: 5000, allowProposedApi: true });
    const serialize = new SerializeAddon(); terminal.loadAddon(serialize);
    const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
    delete env.ELECTRON_RUN_AS_NODE; delete env.EMPTY_ROOM_PTY_MODULE;
    if (params.env) Object.assign(env, params.env);
    let child;
    try { child = pty.spawn(params.executable, params.args, { name: 'xterm-256color', cwd: params.cwd, cols: params.cols, rows: params.rows, env, useConpty: true }); }
    catch (error) { terminal.dispose(); throw error; }
    const session = { ...params, id: crypto.randomUUID(), terminal, serialize, child, sequence: 0, parsed: 0, pending: 0, pendingDisplay: 0, outstanding: new Map(), attached: false, exited: false, exitCode: null };
    delete session.env;
    sessions.set(session.id, session);
    send({ type: 'created', ...info(session) });
    child.onData(data => {
      const sequence = ++session.sequence;
      session.pending += data.length;
      terminal.write(data, () => {
        session.parsed = sequence; session.pending -= data.length;
        flow(session);
      });
      if (session.attached) {
        session.outstanding.set(sequence, data.length); session.pendingDisplay += data.length;
        send({ type: 'data', id: session.id, sequence, data });
      }
      flow(session);
    });
    child.onExit(({ exitCode }) => {
      session.exited = true; session.exitCode = exitCode;
      send({ type: 'exit', id: session.id, exitCode });
      session.resolveExit?.();
    });
    return info(session);
  }
  const session = find(params.id);
  if (action === 'terminate') {
    if (session.exited) return;
    if (!session.termination) session.termination = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { session.termination = null; reject(new Error('CLI 종료를 확인하지 못했습니다. 터미널 상태를 확인해주세요.')); }, 8000);
      session.resolveExit = () => { clearTimeout(timer); resolve(); };
      try { session.child.kill(); } catch (error) { clearTimeout(timer); session.termination = null; reject(error); }
    });
    await session.termination;
    return;
  }
  if (action === 'attach') {
    session.attached = true;
    return new Promise(resolve => session.terminal.write('', () => resolve({ ...info(session), sequence: session.parsed, snapshot: session.serialize.serialize() })));
  }
  if (action === 'ack') {
    for (const [sequence, length] of session.outstanding) {
      if (sequence > params.sequence) break;
      session.pendingDisplay -= length; session.outstanding.delete(sequence);
    }
    flow(session); return;
  }
  if (action === 'detach') { session.attached = false; session.outstanding.clear(); session.pendingDisplay = 0; flow(session); return; }
  if (action === 'write') {
    if (session.exited) throw new Error('종료된 터미널입니다.');
    session.child.write(params.binary ? Buffer.from(params.data, 'binary') : params.data); return;
  }
  if (action === 'resize') {
    session.terminal.resize(params.cols, params.rows);
    if (!session.exited) session.child.resize(params.cols, params.rows);
    return;
  }
  if (action === 'close') {
    const running = !session.exited; session.exited = true;
    if (running) session.child.kill();
    session.terminal.dispose(); sessions.delete(session.id); return;
  }
  throw new Error('허용되지 않은 터미널 작업입니다.');
}
process.parentPort.on('message', async ({ data: message }) => {
  try { send({ requestId: message.requestId, result: await handle(message.action, message.params || {}) }); }
  catch (error) { send({ requestId: message.requestId, error: error.message }); }
});
