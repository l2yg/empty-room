const pty = require(process.env.EMPTY_ROOM_PTY_MODULE || 'node-pty');
const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { nativeSessionId } = require('./cli-session-identity.cjs');
const { killOwnedProcessTree } = require('./owned-process-tree.cjs');
const { withTerminalGrid } = require('./terminal-grid.cjs');

const sessions = new Map();
const archives = new Map();
let createQueue = Promise.resolve();
let shuttingDown = false;
const send = message => process.parentPort.postMessage(message);
const historyDirectory = process.env.EMPTY_ROOM_TERMINAL_HISTORY;
const historyId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let saveTimer, historyError = false;
const dirty = new Set();
function historyFile(id) {
  if (!historyId.test(id)) throw new Error('터미널 기록 ID가 올바르지 않습니다.');
  return path.join(historyDirectory, id + '.json');
}
function save(session, identify = false) {
  if (!historyDirectory || session.disposed) return;
  try {
    fs.mkdirSync(historyDirectory, { recursive: true });
    if (identify) session.nativeSessionId ||= nativeSessionId(session);
    const record = { version: 1, ...info(session), createdAt: session.createdAt, sessionMarker:session.sessionMarker, sequence: session.parsed, snapshot: session.finalSnapshot || serialize(session) };
    const file = historyFile(session.id), temporary = file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(record), { encoding:'utf8', mode:0o600 }); fs.renameSync(temporary, file);
    dirty.delete(session.id); historyError = false;
  } catch {
    if (!historyError) send({type:'history-error',message:'CLI 기록을 저장하지 못했습니다. 저장 공간과 폴더 권한을 확인해주세요.'});
    historyError = true;
  }
}
function scheduleSave(session) {
  if (!historyDirectory) return;
  dirty.add(session.id);
  if (!saveTimer) saveTimer = setTimeout(() => {
    saveTimer = null;
    for (const id of [...dirty]) { const entry = sessions.get(id); if (entry) save(entry); else dirty.delete(id); }
  }, 2000);
}
if (historyDirectory && fs.existsSync(historyDirectory)) {
  try {
  for (const name of fs.readdirSync(historyDirectory)) {
    if (!historyId.test(name.replace(/\.json$/, '')) || !name.endsWith('.json')) continue;
    try {
      const file = path.join(historyDirectory,name);
      if (fs.statSync(file).size > 32*1024*1024) continue;
      const entry = JSON.parse(fs.readFileSync(file,'utf8'));
      if (entry.version !== 1 || entry.id+'.json' !== name || typeof entry.snapshot !== 'string' || typeof entry.cwd !== 'string') continue;
      if (typeof entry.provider !== 'string' || typeof entry.name !== 'string' || !Number.isInteger(entry.cols) || entry.cols < 2 || entry.cols > 500 || !Number.isInteger(entry.rows) || entry.rows < 1 || entry.rows > 300 || !Number.isInteger(entry.sequence) || entry.sequence < 0) continue;
      archives.set(entry.id,{...entry,exited:true,recovered:true});
    } catch {}
  }
  } catch { send({type:'history-error',message:'CLI 기록 폴더를 읽지 못했습니다. 폴더 권한을 확인해주세요.'}); }
}
function info(session) {
  return { id: session.id, provider: session.provider, name: session.name, cwd: session.cwd, runId: session.runId, workerId: session.workerId, sessionMarker:session.sessionMarker, nativeSessionId: session.nativeSessionId || null, resumedFrom:session.resumedFrom, createdAt:session.createdAt, lastActivityAt:session.lastActivityAt || null, cols: session.terminal.cols, rows: session.terminal.rows, exited: session.exited, interrupted:!!session.interrupted, providerIssue:session.providerIssue||null, exitCode: session.exitCode, records: session.records || [] };
}
function markActivity(session) {
  session.lastActivityAt = Date.now() / 1000;
  scheduleSave(session);
  if (session.activityTimer) return;
  session.activityTimer = setTimeout(() => {
    session.activityTimer = null;
    if (!session.disposed) send({ type:'activity', id:session.id, lastActivityAt:session.lastActivityAt });
  }, 1000);
  session.activityTimer.unref();
}
function find(id) {
  const session = sessions.get(id);
  if (!session) throw new Error('터미널 세션을 찾을 수 없습니다.');
  return session;
}
function flow(session) {
  if (session.exited) return;
  if (session.stopping) { session.child.resume(); return; }
  if (session.pending + session.pendingDisplay > 262144) session.child.pause();
  else if (session.pending + session.pendingDisplay < 65536) session.child.resume();
}
function snapshot(session) {
  return new Promise(resolve => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      const value = session.finalSnapshot || serialize(session);
      if (session.exited) session.finalSnapshot = value;
      resolve(value);
    };
    const timer = setTimeout(finish, 1000);
    session.terminal.write('', finish);
  });
}
function serialize(session) {
  // Pending writes may already have partially changed the buffer or mouse modes.
  const cacheable = !session.exited && session.sequence === session.parsed;
  if (cacheable && session.cachedSnapshot !== undefined) return session.cachedSnapshot;
  // SerializeAddon preserves mouse tracking, but omits its wire encoding.
  const encoding = session.mouseEncoding();
  const value = session.serialize.serialize() + '\x1b[?1006l\x1b[?1016l' + (encoding ? '\x1b[?' + encoding + 'h' : '');
  if (cacheable) session.cachedSnapshot = value;
  return value;
}
async function handle(action, params) {
  if (action === 'shutdown') {
    shuttingDown = true;
    await createQueue;
    clearTimeout(saveTimer);
    const results = await Promise.allSettled([...sessions.values()].map(async session => {
      if (!session.exited) {
        session.stopping = true; session.child.resume();
        try { await killOwnedProcessTree(session.child.pid); }
        catch (error) { if (!session.exited) { await handle('terminate', { id: session.id }); throw error; } }
      }
      await handle('terminate', { id: session.id });
    }));
    if (results.some(result => result.status === 'rejected')) throw new Error('일부 CLI의 종료를 확인하지 못했습니다.');
    await Promise.all([...sessions.values()].map(async session => { await snapshot(session); save(session,true); session.disposed = true; session.terminal.dispose(); }));
    sessions.clear(); archives.clear(); return;
  }
  if (action === 'list') return [...sessions.values()].map(info).concat([...archives.values()].map(({ snapshot, sequence, ...metadata }) => metadata));
  if (action === 'create') {
    if (shuttingDown) throw new Error('앱 종료 중에는 CLI를 실행할 수 없습니다.');
    if (params.managed && sessions.size >= 9) {
      const previous = [...sessions.values()].find(session => session.managed && session.exited);
      if (previous) {
        await previous.exitSaved;
        const previousSnapshot = await snapshot(previous);
        save(previous,true);
        archives.set(previous.id, { ...info(previous), sequence: previous.parsed, snapshot: previousSnapshot });
        previous.terminal.dispose(); sessions.delete(previous.id);
      }
    }
    if (sessions.size >= 9) throw new Error('터미널은 최대 9개까지 열 수 있습니다. 종료한 탭을 닫아주세요.');
    const terminal = new Terminal({ cols: params.cols, rows: params.rows, scrollback: 5000, allowProposedApi: true });
    const serialize = new SerializeAddon(); terminal.loadAddon(serialize);
    let mouseEncoding = 0;
    for (const [final, enabled] of [['h', true], ['l', false]]) {
      terminal.parser.registerCsiHandler({ prefix: '?', final }, modes => {
        for (const mode of modes) if (mode === 1006 || mode === 1016) mouseEncoding = enabled ? mode : 0;
        return false;
      });
    }
    terminal.parser.registerEscHandler({ final: 'c' }, () => { mouseEncoding = 0; return false; });
    const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
    delete env.ELECTRON_RUN_AS_NODE; delete env.EMPTY_ROOM_PTY_MODULE; delete env.EMPTY_ROOM_TERMINAL_HISTORY;
    if (params.env) Object.assign(env, params.env);
    let child;
    if (shuttingDown) { terminal.dispose(); throw new Error('앱 종료 중에는 CLI를 실행할 수 없습니다.'); }
    try { child = pty.spawn(params.executable, params.args, { name: 'xterm-256color', cwd: params.cwd, cols: params.cols, rows: params.rows, env, useConpty: true }); }
    catch (error) { terminal.dispose(); throw error; }
    const session = { ...params, id: crypto.randomUUID(), createdAt:Date.now(), terminal, serialize, mouseEncoding: () => mouseEncoding, child, sequence: 0, parsed: 0, pending: 0, pendingDisplay: 0, outstanding: new Map(), attached: false, exited: false, exitCode: null };
    delete session.env;
    sessions.set(session.id, session);
    save(session);
    send({ type: 'created', ...info(session) });
    child.onData(data => {
      if (session.disposed) return;
      if (data.length) markActivity(session);
      session.cachedSnapshot = undefined;
      const sequence = ++session.sequence;
      session.pending += data.length;
      terminal.write(data, () => {
        session.parsed = sequence; session.pending -= data.length;
        session.issueOutput=((session.issueOutput||'')+data).slice(-4096);
        const output=session.issueOutput.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g,'');
        if(!session.providerIssue&&/Selected model is at capacity\.\s*Please try a different model\./i.test(output)){
          session.providerIssue='모델 용량 초과 · 재시도 필요';
          send({type:'state',...info(session)});
        }
        scheduleSave(session);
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
      session.cachedSnapshot = undefined;
      session.resolveExit?.();
      session.resolveExit = null;
      session.exitSaved = (async () => { if (!session.disposed) {
        if (exitCode !== 0 && !session.stopping && !shuttingDown) {
          const message = '\r\n\x1b[31m' + session.name + ' CLI 실행이 종료되었습니다. 종료 코드: ' + exitCode + '\x1b[0m\r\n';
          await new Promise(resolve => terminal.write(message, resolve));
          if (session.attached) send({ type: 'data', id: session.id, sequence: ++session.sequence, data: message });
          session.parsed = session.sequence;
        }
        await snapshot(session); save(session,true);
        send({ type: 'exit', id: session.id, exitCode, nativeSessionId:session.nativeSessionId||null, records: session.records || [] });
      } })();
    });
    return info(session);
  }
  const archived = archives.get(params.id);
  if (archived) {
    if (action === 'attach') return archived;
    if (['ack', 'detach', 'resize', 'terminate'].includes(action)) return;
    if (action === 'close') { if(historyDirectory)fs.rmSync(historyFile(params.id),{force:true}); archives.delete(params.id); return; }
    if (action === 'write') throw new Error('종료된 터미널 기록은 읽기 전용입니다.');
  }
  const session = find(params.id);
  if(action==='provider-issue'){
    if(session.providerIssue){session.providerIssue=params.message;save(session);send({type:'state',...info(session)});}
    return;
  }
  if (action === 'interrupt' || action === 'continue') {
    if (session.exited || session.stopping || shuttingDown) return;
    const interrupted = action === 'interrupt';
    if (interrupted && !session.interrupted) session.child.write('\x1b');
    session.interrupted = interrupted;
    save(session);
    send({type:'state',...info(session)});
    return;
  }
  if (action === 'record') {
    if (!session.managed || session.exited || typeof params.turnId !== 'string' || !['request', 'result'].includes(params.kind) || typeof params.text !== 'string') throw new Error('유효한 실행 기록이 아닙니다.');
    session.records ||= [];
    if (!session.records.some(record => record.turnId === params.turnId && record.kind === params.kind)) session.records.push({ turnId: params.turnId, kind: params.kind, text: params.text });
    save(session);
    return;
  }
  if (action === 'terminate') {
    if (session.exited) { await session.exitSaved; return; }
    if (!session.termination) session.termination = (async () => {
      session.stopping = true;
      session.child.resume();
      if (session.exited) return;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { session.termination = null; session.stopping = false; session.resolveExit = null; reject(new Error(session.name + ': CLI 종료를 확인하지 못했습니다. 터미널 상태를 확인해주세요.')); }, 8000);
        session.resolveExit = () => { clearTimeout(timer); resolve(); };
        try { session.child.kill(); } catch (error) { clearTimeout(timer); session.termination = null; session.stopping = false; session.resolveExit = null; reject(error); }
      });
    })();
    try { await session.termination; }
    catch (error) { session.termination = null; session.stopping = false; throw error; }
    await session.exitSaved;
    return;
  }
  if (action === 'attach') {
    return withTerminalGrid(session, params, () => {
      session.attached = true;
      return { ...info(session), sequence: session.parsed, snapshot: session.finalSnapshot || serialize(session) };
    });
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
    if (shuttingDown) throw new Error('앱 종료 중에는 CLI에 입력할 수 없습니다.');
    if (session.exited || session.stopping) throw new Error('종료되었거나 중단 중인 터미널입니다.');
    if(session.providerIssue&&params.data.length){
      session.providerIssue=null;session.issueOutput='';
      send({type:'state',...info(session)});scheduleSave(session);
    }
    session.child.write(params.binary ? Buffer.from(params.data, 'binary') : params.data);
    if (params.data.length) markActivity(session);
    return;
  }
  if (action === 'resize') {
    return withTerminalGrid(session, params, () => undefined);
  }
  if (action === 'close') {
    await handle('terminate', { id: session.id });
    if(historyDirectory)fs.rmSync(historyFile(session.id),{force:true}); dirty.delete(session.id);
    session.disposed = true;
    session.terminal.dispose(); sessions.delete(session.id); return;
  }
  throw new Error('허용되지 않은 터미널 작업입니다.');
}
process.parentPort.on('message', async ({ data: message }) => {
  try {
    let operation;
    if (message.action === 'create') {
      operation = createQueue.then(() => handle(message.action, message.params || {}));
      createQueue = operation.catch(() => {});
    } else operation = handle(message.action, message.params || {});
    send({ requestId: message.requestId, result: await operation });
  }
  catch (error) { send({ requestId: message.requestId, error: error.message }); }
});
