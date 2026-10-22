const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { EventEmitter } = require('node:events');
const { WebSocket, WebSocketServer } = require('ws');
const { killOwnedProcessTree } = require('./owned-process-tree.cjs');

class EmbeddedBrowsers extends EventEmitter {
  constructor(app, { executable = process.execPath } = {}) {
    super();
    this.app = app;
    this.executable = executable;
    this.sessions = new Map();
    this.closing = false;
  }
  async endpoint(packet) {
    if (this.closing) throw new Error('앱 내장 브라우저가 종료 중입니다.');
    const previous = this.sessions.get(packet.threadId);
    if (previous?.closed) { await previous.closing; return this.endpoint(packet); }
    if (previous) return previous.ready;
    const entry = { runId: packet.runId, workerId: packet.workerId, closed: false, token: crypto.randomBytes(24).toString('hex'), sockets: new Set(), pending: new Map(), nextId: 0 };
    this.sessions.set(packet.threadId, entry);
    entry.server = http.createServer(async (request, response) => {
      if (request.method !== 'GET' || request.headers.origin || !['/json/version', '/json/list', '/json', '/json/'].includes(request.url)) {
        response.writeHead(403).end(); return;
      }
      try {
        const endpoint = await this.launch(entry, packet);
        const result = await fetch(endpoint + request.url, { signal: AbortSignal.timeout(5000) });
        const value = await result.json();
        const rewrite = item => {
          if (item.webSocketDebuggerUrl) {
            const remote = new URL(item.webSocketDebuggerUrl);
            if (remote.hostname !== '127.0.0.1' && remote.hostname !== 'localhost') throw new Error('내장 브라우저의 CDP 주소가 아닙니다.');
            const route = '/devtools/' + entry.token + remote.pathname;
            (entry.routes ||= new Map()).set(route, item.webSocketDebuggerUrl);
            item.webSocketDebuggerUrl = 'ws://127.0.0.1:' + entry.server.address().port + route;
          }
          return item;
        };
        response.writeHead(result.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(Array.isArray(value) ? value.map(rewrite) : rewrite(value)));
      } catch (error) {
        response.writeHead(503, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: error.message }));
      }
    });
    entry.websockets = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
    entry.server.on('upgrade', (request, socket, head) => {
      const remote = entry.routes?.get(request.url);
      if (entry.closed || request.headers.origin || !remote) { socket.destroy(); return; }
      entry.websockets.handleUpgrade(request, socket, head, client => {
        const upstream = new WebSocket(remote, { maxPayload: 32 * 1024 * 1024 });
        entry.sockets.add(client); entry.sockets.add(upstream);
        const queue = [];
        let queuedBytes = 0;
        upstream.on('open', () => { for (const data of queue) upstream.send(data); queue.length = 0; });
        client.on('message', async data => {
          let message;
          try {
            message = JSON.parse(data.toString());
            if (message.method === 'Target.createTarget') {
              if (message.params?.browserContextId) throw new Error('내장 브라우저는 워커별 기본 컨텍스트를 사용합니다.');
              const result = await this.createPage(entry, message.params?.url || 'about:blank');
              if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ id: message.id, result, ...(message.sessionId ? { sessionId: message.sessionId } : {}) }));
              return;
            }
            if (upstream.readyState === WebSocket.OPEN) upstream.send(data.toString());
            else if (upstream.readyState === WebSocket.CONNECTING && (queuedBytes += data.length) <= 1024 * 1024) queue.push(data.toString());
            else client.close();
          } catch (error) {
            if (message?.id !== undefined && client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ id: message.id, error: { code: -32000, message: error.message }, ...(message.sessionId ? { sessionId: message.sessionId } : {}) }));
            else client.close();
          }
        });
        upstream.on('message', data => { if (client.readyState === WebSocket.OPEN) client.send(data.toString()); });
        client.on('error', () => upstream.terminate());
        upstream.on('error', () => client.terminate());
        client.on('close', () => { entry.sockets.delete(client); upstream.terminate(); });
        upstream.on('close', () => { entry.sockets.delete(upstream); client.terminate(); });
      });
    });
    entry.ready = new Promise((resolve, reject) => {
      entry.server.once('error', reject);
      entry.server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + entry.server.address().port));
    });
    try { return await entry.ready; }
    catch (error) { this.sessions.delete(packet.threadId); throw error; }
  }
  async launch(entry, packet) {
    if (entry.closed || this.closing) throw new Error('종료된 브라우저 연결입니다.');
    if (entry.exited) entry.launching = null;
    if (entry.launching) return entry.launching;
    entry.launching = (async () => {
      const root = path.join(this.app.getPath('userData'), 'browser-sessions');
      fs.mkdirSync(root, { recursive: true });
      const directory = fs.mkdtempSync(path.join(root, crypto.randomBytes(8).toString('hex') + '-'));
      entry.root = root;
      (entry.directories ||= []).push(directory);
      const env = { ...process.env, EMPTY_ROOM_BROWSER_PROFILE: directory, EMPTY_ROOM_BROWSER_TITLE: packet.role || packet.workerId };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.EMPTY_ROOM_MCP_TOKEN;
      delete env.EMPTY_ROOM_MCP_ENDPOINT;
      const child = spawn(this.executable, [...(this.app.isPackaged ? [] : [this.app.getAppPath()]), '--room-browser'], {
        env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
      });
      entry.child = child;
      entry.exited = false;
      entry.browserReady = false;
      let launchError = null;
      child.on('error', error => { launchError = error; });
      child.on('exit', () => { entry.exited = true; for (const pending of entry.pending.values()) pending.reject(new Error('내장 브라우저가 종료되었습니다.')); this.emit('changed'); });
      readline.createInterface({ input: child.stdout }).on('line', line => {
        try {
          const value = JSON.parse(line), pending = entry.pending.get(value.id);
          if (value.event === 'browser-ready') { entry.browserReady = true; this.emit('changed'); }
          if (pending) { if (value.error) pending.reject(new Error(value.error)); else pending.resolve(value.result); }
        } catch {}
      });
      child.stdin.on('error', () => {});
      let stderr = '';
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
      const file = path.join(directory, 'DevToolsActivePort');
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        if (entry.closed || this.closing) throw new Error('브라우저 시작이 취소되었습니다.');
        if (launchError || entry.exited) throw launchError || new Error('내장 브라우저가 종료되었습니다. ' + stderr);
        try {
          const port = Number(fs.readFileSync(file, 'utf8').split(/\r?\n/)[0]);
          if (entry.browserReady && Number.isInteger(port) && port > 0 && port <= 65535) return 'http://127.0.0.1:' + port;
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('내장 Chromium의 CDP 연결 준비 시간이 초과되었습니다.');
    })();
    try { return await entry.launching; }
    catch (error) {
      if (entry.child?.pid && !entry.exited) await killOwnedProcessTree(entry.child.pid);
      entry.launching = null;
      throw error;
    }
  }
  async createPage(entry, url) {
    if (!/^https?:\/\//i.test(url) && url !== 'about:blank') throw new Error('HTTP·HTTPS 또는 빈 페이지만 열 수 있습니다.');
    return this.request(entry, 'create-page', { url });
  }
  list() {
    return [...this.sessions.values()].filter(entry => entry.browserReady && !entry.closed && !entry.exited).map(entry => ({ runId: entry.runId, workerId: entry.workerId }));
  }
  async show(runId, workerId) {
    const entry = [...this.sessions.values()].find(item => item.runId === runId && item.workerId === workerId && item.browserReady && !item.closed && !item.exited);
    if (!entry) throw new Error('이 워커가 열어 둔 브라우저가 없습니다.');
    return this.request(entry, 'show', {});
  }
  async request(entry, action, params) {
    if (entry.closed || entry.exited || !entry.child) throw new Error('내장 브라우저가 연결되어 있지 않습니다.');
    const id = ++entry.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { entry.pending.delete(id); reject(new Error('내장 브라우저 요청 시간이 초과되었습니다.')); }, 15000);
      const finish = callback => value => { clearTimeout(timer); entry.pending.delete(id); callback(value); };
      entry.pending.set(id, { resolve: finish(resolve), reject: finish(reject) });
      entry.child.stdin.write(JSON.stringify({ id, action, ...params }) + '\n', error => { if (error) entry.pending.get(id)?.reject(error); });
    });
  }
  async closeEntry(key, entry) {
    if (entry.closing) return entry.closing;
    entry.closing = this.disposeEntry(key, entry);
    return entry.closing;
  }
  async disposeEntry(key, entry) {
    entry.closed = true;
    this.emit('changed');
    for (const pending of entry.pending.values()) pending.reject(new Error('브라우저 작업이 종료되었습니다.'));
    for (const socket of entry.sockets) socket.terminate();
    entry.websockets.close();
    await entry.ready.catch(() => {});
    const stopped = new Promise(resolve => entry.server.close(resolve));
    entry.server.closeAllConnections();
    if (entry.child?.pid && !entry.exited) await killOwnedProcessTree(entry.child.pid);
    await Promise.allSettled([entry.launching, stopped].filter(Boolean));
    for (const directory of entry.directories || []) {
      const target = path.resolve(directory);
      const root = path.resolve(entry.root);
      if (target.startsWith(root + path.sep)) fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
    this.sessions.delete(key);
  }
  async closeRun(runId) {
    await Promise.all([...this.sessions].filter(([, entry]) => entry.runId === runId).map(([key, entry]) => this.closeEntry(key, entry)));
  }
  async close() {
    this.closing = true;
    await Promise.all([...this.sessions].map(([key, entry]) => this.closeEntry(key, entry)));
  }
}

function prepareBrowserProcess(app) {
  const directory = process.env.EMPTY_ROOM_BROWSER_PROFILE;
  if (!directory || !path.isAbsolute(directory)) throw new Error('브라우저 전용 프로필이 필요합니다.');
  app.setPath('userData', directory);
  app.setPath('sessionData', directory);
  app.commandLine.appendSwitch('user-data-dir', directory);
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
  app.commandLine.appendSwitch('remote-debugging-port', '0');
  process.stdin.resume();
  process.stdin.once('end', () => app.quit());
}

function openBrowserWindow(app, BrowserWindow) {
  const windows = new Set();
  const createWindow = url => {
    const browser = new BrowserWindow({
      width: 1280, height: 900, title: 'empty-room · ' + (process.env.EMPTY_ROOM_BROWSER_TITLE || '브라우저'),
      autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true }
    });
    windows.add(browser);
    browser.on('closed', () => windows.delete(browser));
    browser.removeMenu();
    const session = browser.webContents.session;
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    browser.webContents.on('will-navigate', (event, url) => {
      if (!/^https?:\/\//i.test(url) && url !== 'about:blank') event.preventDefault();
    });
    browser.webContents.setWindowOpenHandler(({ url }) => /^https?:\/\//i.test(url) || url === 'about:blank'
      ? { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } } }
      : { action: 'deny' });
    browser.loadURL(url).catch(error => process.stderr.write(error.message + '\n'));
    return browser;
  };
  createWindow('about:blank');
  readline.createInterface({ input: process.stdin }).on('line', async line => {
    let command;
    try {
      command = JSON.parse(line);
      if (command.action === 'show') {
        const browser = BrowserWindow.getAllWindows().findLast(item => !item.isDestroyed());
        if (!browser) throw new Error('열려 있는 브라우저 창이 없습니다.');
        if (browser.isMinimized()) browser.restore();
        browser.show(); browser.focus();
        process.stdout.write(JSON.stringify({ id: command.id, result: { shown: true } }) + '\n');
        return;
      }
      if (command.action !== 'create-page' || typeof command.url !== 'string' || (!/^https?:\/\//i.test(command.url) && command.url !== 'about:blank')) throw new Error('허용되지 않은 브라우저 요청입니다.');
      const browser = createWindow(command.url);
      const debug = browser.webContents.debugger;
      let result;
      try { debug.attach('1.3'); result = await debug.sendCommand('Target.getTargetInfo'); }
      finally { if (debug.isAttached()) debug.detach(); }
      process.stdout.write(JSON.stringify({ id: command.id, result: { targetId: result.targetInfo.targetId } }) + '\n');
    } catch (error) { process.stdout.write(JSON.stringify({ id: command?.id, error: error.message }) + '\n'); }
  });
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => { if (!/^https?:\/\//i.test(url) && url !== 'about:blank') event.preventDefault(); });
  });
  process.stdout.write(JSON.stringify({ event: 'browser-ready' }) + '\n');
}

module.exports = { EmbeddedBrowsers, prepareBrowserProcess, openBrowserWindow };
