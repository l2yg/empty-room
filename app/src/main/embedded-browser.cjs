const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { EventEmitter } = require('node:events');
const { WebSocket, WebSocketServer } = require('ws');
const { killOwnedProcessTree } = require('./owned-process-tree.cjs');
const { PendingRequests } = require('./pending-requests.cjs');
const { ipcMain } = require('electron');
const { BrowserDemonstration } = require('./browser-demonstration.cjs');
const { withLocalStoreLock } = require('./local-store-lock.cjs');

class EmbeddedBrowsers extends EventEmitter {
  constructor(app, { executable = process.execPath } = {}) {
    super();
    this.app = app;
    this.executable = executable;
    this.sessions = new Map();
    this.workspaces = new Map();
    this.catalogPath = path.join(app.getPath('userData'), 'browser-workspaces', 'catalog.json');
    this.recordDirectory = path.join(path.dirname(this.catalogPath),'records');
    this.catalogError = null;
    this.catalogWrites = Promise.resolve();
    this.closing = false;
  }
  async refreshWorkspaces() {
    const records = new Map();
    const add = (record, replace = false) => {
      if (!record || !['conversationId','agentId','name'].every(key=>typeof record[key]==='string'&&record[key].length>0&&record[key].length<=240)) throw new Error('invalid entry');
      const key = 'workspace:' + record.conversationId + ':' + record.agentId;
      if (!replace && records.has(key)) throw new Error('duplicate entry');
      records.set(key,{conversationId:record.conversationId,agentId:record.agentId,name:record.name});
      return key;
    };
    try {
      if (fs.existsSync(this.catalogPath)) {
        if ((await fs.promises.stat(this.catalogPath)).size > 1024*1024) throw new Error('catalog too large');
        const legacy = JSON.parse(await fs.promises.readFile(this.catalogPath,'utf8'));
        if (!Array.isArray(legacy) || legacy.length>1000) throw new Error('invalid catalog');
        for (const record of legacy) add(record);
      }
      let entries=[];
      try { entries=await fs.promises.readdir(this.recordDirectory,{withFileTypes:true}); }
      catch(error) { if(error.code!=='ENOENT')throw error; }
      const files=entries.filter(entry=>entry.name.endsWith('.json'));
      if(files.length>1000)throw new Error('too many records');
      for(let offset=0;offset<files.length;offset+=16){
        const batch=await Promise.all(files.slice(offset,offset+16).map(async entry=>{
          if(!entry.isFile()||!/^[a-f0-9]{64}\.json$/.test(entry.name))throw new Error('invalid record file');
          const file=path.join(this.recordDirectory,entry.name);
          if((await fs.promises.stat(file)).size>8192)throw new Error('record too large');
          return {name:entry.name,record:JSON.parse(await fs.promises.readFile(file,'utf8'))};
        }));
        for(const {name,record}of batch){
          const key=add(record,true);
          if(crypto.createHash('sha256').update(key).digest('hex')+'.json'!==name)throw new Error('record identity mismatch');
        }
      }
      if(records.size>1000)throw new Error('catalog too large');
      this.workspaces=records;this.catalogError=null;
    } catch {
      this.catalogError='브라우저 작업 공간 목록을 읽지 못했습니다. 기존 목록과 항목 파일은 덮어쓰지 않습니다.';
      throw new Error(this.catalogError);
    }
  }
  async rememberWorkspace(key, record) {
    if(this.closing)throw new Error('앱 내장 브라우저가 종료 중입니다.');
    if(!record||!['conversationId','agentId','name'].every(field=>typeof record[field]==='string'&&record[field].length>0&&record[field].length<=240)||key!=='workspace:'+record.conversationId+':'+record.agentId)throw new Error('브라우저 작업 공간 정보를 확인해주세요.');
    const snapshot = { conversationId:record.conversationId, agentId:record.agentId, name:record.name };
    const write = this.catalogWrites.then(() => {
      if(this.closing)throw new Error('앱 내장 브라우저가 종료 중입니다.');
      return withLocalStoreLock(this.catalogPath, () => this.writeWorkspace(key, snapshot));
    });
    this.catalogWrites = write.catch(() => {});
    return write;
  }
  async writeWorkspace(key, record) {
    await this.refreshWorkspaces();
    if(this.closing)throw new Error('앱 내장 브라우저가 종료 중입니다.');
    if (!this.workspaces.has(key) && this.workspaces.size >= 1000) throw new Error('브라우저 작업 공간 목록 한도에 도달했습니다.');
    if (JSON.stringify(this.workspaces.get(key)) === JSON.stringify(record)) return;
    await fs.promises.mkdir(this.recordDirectory, { recursive: true });
    const target=path.join(this.recordDirectory,crypto.createHash('sha256').update(key).digest('hex')+'.json');
    const temporary = target + '.' + crypto.randomUUID() + '.tmp';
    try {
      await fs.promises.writeFile(temporary, JSON.stringify({conversationId:record.conversationId,agentId:record.agentId,name:record.name}), { encoding: 'utf8', flag: 'wx' });
      await fs.promises.rename(temporary,target);this.workspaces.set(key,record);
    } finally { try { await fs.promises.unlink(temporary); } catch(error) { if(error.code!=='ENOENT')throw error; } }
  }
  async endpoint(packet) {
    if (this.closing) throw new Error('앱 내장 브라우저가 종료 중입니다.');
    const previous = this.sessions.get(packet.threadId);
    if (previous?.closed) { await previous.closing; return this.endpoint(packet); }
    if (previous) return previous.ready;
    const entry = { runId: packet.runId, workerId: packet.workerId, packet: { ...packet }, closed: false, token: crypto.randomBytes(24).toString('hex'), sockets: new Set(), requests: new PendingRequests(), nextId: 0 };
    this.sessions.set(packet.threadId, entry);
    entry.server = http.createServer(async (request, response) => {
      if (entry.userControl || entry.packet.workspace && entry.exited || request.method !== 'GET' || request.headers.origin || !['/json/version', '/json/list', '/json', '/json/'].includes(request.url)) {
        response.writeHead(403).end(); return;
      }
      try {
        const version=entry.controlVersion||0;
        const active=()=>!this.closing&&!entry.closed&&!entry.exited&&!entry.userControl&&(entry.controlVersion||0)===version;
        const endpoint = await this.launch(entry, packet);
        if(!active())throw new Error('연결 조회 중 브라우저 조작 상태가 변경됐습니다.');
        const child=entry.child;
        const result = await fetch(endpoint + request.url, { signal: AbortSignal.timeout(5000) });
        if(!active()||entry.child!==child)throw new Error('연결 조회 중 브라우저 조작 상태가 변경됐습니다.');
        const value = await result.json();
        if(!active()||entry.child!==child)throw new Error('연결 조회 중 브라우저 조작 상태가 변경됐습니다.');
        const routes=new Map();
        const rewrite = item => {
          if (item.webSocketDebuggerUrl) {
            const remote = new URL(item.webSocketDebuggerUrl);
            if (remote.hostname !== '127.0.0.1' && remote.hostname !== 'localhost') throw new Error('내장 브라우저의 CDP 주소가 아닙니다.');
            const route = '/devtools/' + entry.token + remote.pathname;
            routes.set(route, item.webSocketDebuggerUrl);
            item.webSocketDebuggerUrl = 'ws://127.0.0.1:' + entry.server.address().port + route;
          }
          return item;
        };
        const rewritten=Array.isArray(value)?value.map(rewrite):rewrite(value);
        for(const [route,remote]of routes)(entry.routes ||= new Map()).set(route,remote);
        response.writeHead(result.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(rewritten));
      } catch (error) {
        response.writeHead(503, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: error.message }));
      }
    });
    entry.websockets = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
    entry.server.on('upgrade', (request, socket, head) => {
      const remote = entry.routes?.get(request.url);
      const version=entry.controlVersion||0,child=entry.child;
      const active=()=>!this.closing&&!entry.closed&&!entry.exited&&!entry.userControl&&(entry.controlVersion||0)===version&&entry.child===child&&this.sessions.get(packet.threadId)===entry&&entry.routes?.get(request.url)===remote;
      if (!active() || request.headers.origin || !remote) { socket.destroy(); return; }
      entry.websockets.handleUpgrade(request, socket, head, client => {
        if(!active()){client.terminate();return;}
        const upstream = new WebSocket(remote, { maxPayload: 32 * 1024 * 1024 });
        entry.sockets.add(client); entry.sockets.add(upstream);
        const queue = [];
        let queuedBytes = 0;
        const stale=()=>{if(active())return false;queue.length=0;client.terminate();upstream.terminate();return true;};
        upstream.on('open', () => { if (stale()||client.readyState!==WebSocket.OPEN) { upstream.terminate(); return; } for (const data of queue) {if(stale())return;upstream.send(data);} queue.length = 0; });
        client.on('message', async data => {
          if(stale())return;
          let message;
          try {
            message = JSON.parse(data.toString());
            if (entry.userControl) throw new Error('사용자가 직접 조작 중입니다. 자동 작업 재개 후 다시 연결하세요.');
            if (message.method === 'Target.createTarget') {
              if (message.params?.browserContextId) throw new Error('내장 브라우저는 워커별 기본 컨텍스트를 사용합니다.');
              const result = await this.createPage(entry, message.params?.url || 'about:blank');
              if(stale())return;
              if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ id: message.id, result, ...(message.sessionId ? { sessionId: message.sessionId } : {}) }));
              return;
            }
            if (upstream.readyState === WebSocket.OPEN) upstream.send(data.toString());
            else if (upstream.readyState === WebSocket.CONNECTING && (queuedBytes += data.length) <= 1024 * 1024) queue.push(data.toString());
            else client.close();
          } catch (error) {
            if(stale())return;
            if (message?.id !== undefined && client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ id: message.id, error: { code: -32000, message: error.message }, ...(message.sessionId ? { sessionId: message.sessionId } : {}) }));
            else client.close();
          }
        });
        upstream.on('message', data => { if (!stale()&&client.readyState === WebSocket.OPEN) client.send(data.toString()); });
        client.on('error', () => upstream.terminate());
        upstream.on('error', () => client.terminate());
        client.on('close', () => { queue.length=0;entry.sockets.delete(client); upstream.terminate(); });
        upstream.on('close', () => { queue.length=0;entry.sockets.delete(upstream); client.terminate(); });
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
      const root = path.join(this.app.getPath('userData'), packet.workspace ? 'browser-workspaces' : 'browser-sessions');
      fs.mkdirSync(root, { recursive: true });
      const directory = packet.workspace ? path.join(root, crypto.createHash('sha256').update(packet.threadId).digest('hex')) : fs.mkdtempSync(path.join(root, crypto.randomBytes(8).toString('hex') + '-'));
      if (packet.workspace) fs.mkdirSync(directory, { recursive: true });
      entry.root = root;
      if (!packet.workspace) (entry.directories ||= []).push(directory);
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
      entry.demoSession = false;
      let launchError = null;
      child.on('error', error => { launchError = error; });
      child.on('exit', () => {
        if (entry.child !== child) return;
        entry.exited = true;
        if (entry.packet.workspace) entry.userControl = true;
        for (const socket of entry.sockets) socket.terminate();
        entry.routes?.clear();
        entry.requests.fail(new Error('내장 브라우저가 종료되었습니다.'));this.emit('changed');
      });
      readline.createInterface({ input: child.stdout }).on('line', line => {
        if (entry.child !== child || entry.closed) return;
        try {
          const value = JSON.parse(line);
          if (value.event === 'browser-ready') { entry.browserReady = true; this.emit('changed'); }
          if (value.error) entry.requests.reject(value.id, new Error(value.error)); else entry.requests.resolve(value.id, value.result);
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
      if (packet.workspace) entry.exited = true;
      entry.launching = null;
      throw error;
    }
  }
  async createPage(entry, url) {
    if (!/^https?:\/\//i.test(url) && url !== 'about:blank') throw new Error('HTTP·HTTPS 또는 빈 페이지만 열 수 있습니다.');
    return this.request(entry, 'create-page', { url });
  }
  async list() {
    await this.refreshWorkspaces();
    const result = [...this.sessions.values()].filter(entry => !entry.closed && (entry.browserReady && !entry.exited || entry.packet.workspace && entry.exited)).map(entry => ({ runId: entry.runId, workerId: entry.workerId, userControl: !!entry.userControl, name: entry.name || entry.workerId, exited: !!entry.exited, persistent: !!entry.packet.workspace, browserHandoffPending:!!entry.browserHandoffPending, demonstrationPending:!!entry.demoSession }));
    for (const [key, record] of this.workspaces) if (!this.sessions.has(key)) result.push({ runId: key, workerId: record.agentId, name: record.name, persistent: true, exited: true, userControl: true });
    return result;
  }
  async workspace({ conversationId, agentId, name, action, handoffId }) {
    if (!['open', 'status', 'handoff', 'resume', 'pause'].includes(action)) throw new Error('지원하지 않는 브라우저 작업입니다.');
    const key = 'workspace:' + conversationId + ':' + agentId;
    let entry = this.sessions.get(key);
    if (action === 'pause') {
      if(handoffId!==undefined&&entry?.browserHandoffId!==handoffId)return {userControl:!!entry?.userControl,stale:true};
      if (entry && !entry.closed) {
        entry.browserHandoffPending=false;
        entry.userControl = true;entry.controlVersion=(entry.controlVersion||0)+1;for (const socket of entry.sockets) socket.terminate();entry.routes?.clear();this.emit('changed');
      }
      return { userControl: true };
    }
    if (action === 'status') return { available: !!(entry?.browserReady && !entry.closed && !entry.exited), userControl: !!entry?.userControl, recoveryRequired: !!entry?.exited };
    if (action === 'resume') {
      if(!handoffId||entry?.browserHandoffId!==handoffId||!entry.browserHandoffPending)throw new Error('현재 브라우저의 사용자 인계 카드에서만 재개할 수 있습니다.');
      const result=await this.control(key,agentId,false,{handoffRelease:true});
      if(entry.closed||entry.exited||entry.browserHandoffId!==handoffId||entry.userControl)throw new Error('재개 중 브라우저 또는 사용자 인계가 변경됐습니다.');
      entry.browserHandoffPending=false;this.emit('changed');return result;
    }
    if (entry?.exited) return { available: false, recoveryRequired: true, message: '브라우저가 종료됐습니다. 사용자가 브라우저 작업 공간에서 복구해야 합니다. 자동으로 다시 열거나 다른 브라우저로 우회하지 마세요.' };
    if (action === 'handoff') {
      if (!entry || entry.closed || entry.exited) throw new Error('먼저 브라우저 작업 공간을 열어주세요.');
      if(typeof handoffId!=='string'||!/^[a-f0-9-]{32,36}$/.test(handoffId))throw new Error('호스트가 발급한 사용자 인계 ID가 필요합니다.');
      entry.browserHandoffId=handoffId;entry.browserHandoffPending=true;const child=entry.child;
      const result=await this.control(key, agentId, true);
      if(entry.closed||entry.exited||entry.child!==child||entry.browserHandoffId!==handoffId||!entry.browserHandoffPending||!entry.userControl||(entry.controlVersion||0)!==result.controlVersion)throw new Error('인계 준비 중 브라우저 제어 상태가 변경됐습니다.');
      return { userControl: true, message: '브라우저 작업 공간에서 사용자가 직접 조작 중입니다. 자동화는 차단됐습니다. 사용자가 재개한 뒤 상태를 확인하세요. 반복 조회하지 마세요.' };
    }
    if (entry?.userControl) return { userControl: true, message: '사용자가 직접 조작 중입니다. 자동화를 재개할 수 없습니다.' };
    const packet = { threadId: key, runId: key, workerId: agentId, role: name, workspace: true };
    await this.rememberWorkspace(key, { conversationId, agentId, name });
    const endpoint = await this.endpoint(packet);
    entry = this.sessions.get(key);entry.name = name;
    await this.launch(entry, packet);
    if (entry.userControl) return { userControl: true };
    return { available: true, userControl: false, cdpEndpoint: endpoint, message: '앱 내장 브라우저의 이 연결만 사용하세요. 개인 브라우저로 전환하지 마세요. 로그인·인증은 handoff로 사용자에게 넘기고 비밀번호를 요청하거나 기록하지 마세요.' };
  }
  async control(runId, workerId, userControl,{handoffRelease=false}={}) {
    const entry = [...this.sessions.values()].find(item => item.runId === runId && item.workerId === workerId && item.browserReady && !item.closed && !item.exited);
    if (!entry) throw new Error('이 워커가 열어 둔 브라우저가 없습니다.');
    if(!userControl&&entry.browserHandoffPending&&!handoffRelease)throw new Error('브라우저 사용자 인계 카드에서 완료하고 재개를 선택하세요.');
    const version=entry.controlVersion||0,child=entry.child;
    if(!userControl&&entry.demoSession)await this.request(entry,'demonstration-pause',{});
    if(entry.closed||entry.exited||entry.child!==child||(entry.controlVersion||0)!==version)throw new Error('조작 상태 변경 중 브라우저가 종료되거나 다른 제어 요청이 있었습니다. 상태를 다시 확인해주세요.');
    entry.userControl = userControl;
    entry.controlVersion=(entry.controlVersion||0)+1;
    const appliedVersion=entry.controlVersion;
    if(!handoffRelease&&!entry.browserHandoffPending)entry.browserHandoffId=null;
    if (userControl) {
      for (const socket of entry.sockets) socket.terminate();
      entry.routes?.clear();
    }
    this.emit('changed');
    if (userControl) await this.request(entry, 'show', {});
    if(entry.closed||entry.exited||entry.child!==child||entry.controlVersion!==appliedVersion)throw new Error('브라우저 창을 준비하는 동안 제어 상태가 변경됐습니다.');
    return { userControl: entry.userControl,controlVersion:appliedVersion };
  }
  async recover(runId, workerId) {
    let entry = [...this.sessions.values()].find(item => item.runId === runId && item.workerId === workerId && item.packet.workspace && !item.closed);
    if (!entry) {
      await this.refreshWorkspaces();
      const record = this.workspaces.get(runId);
      if (!record || record.agentId !== workerId) throw new Error('등록된 브라우저 작업 공간이 아닙니다.');
      const packet = { threadId: runId, runId, workerId, role: record.name, workspace: true };
      await this.endpoint(packet);entry = this.sessions.get(runId);entry.name = record.name;
      if(!entry.child&&!entry.launching)entry.exited = true;
      entry.userControl = true;
    }
    if (entry?.recovering) return entry.recovering;
    if (!entry || !entry.exited) throw new Error('종료된 브라우저 작업 공간을 선택해주세요.');
    entry.userControl = true;
    entry.recovering = (async () => {
      await this.launch(entry, entry.packet);
      await this.request(entry, 'show', {});
      this.emit('changed');
      return { recovered: true, userControl: true };
    })();
    try { return await entry.recovering; }
    finally { entry.recovering = null; }
  }
  async show(runId, workerId) {
    const entry = [...this.sessions.values()].find(item => item.runId === runId && item.workerId === workerId && item.browserReady && !item.closed && !item.exited);
    if (!entry) throw new Error('이 워커가 열어 둔 브라우저가 없습니다.');
    return this.request(entry, 'show', {});
  }
  async request(entry, action, params) {
    if (entry.closed || entry.exited || !entry.child) throw new Error('내장 브라우저가 연결되어 있지 않습니다.');
    const id = ++entry.nextId;
    return entry.requests.create(id, 15000, '내장 브라우저 요청 시간이 초과되었습니다.', done => {
      entry.child.stdin.write(JSON.stringify({ id, action, ...params }) + '\n', done);
    });
  }
  async vaultRequest(runId, workerId, action, params = {}) {
    const entry = [...this.sessions.values()].find(item => item.runId === runId && item.workerId === workerId && !item.closed && !item.exited && item.browserReady && item.userControl);
    if (!entry) throw new Error('직접 조작 중인 브라우저 작업 공간을 선택해주세요.');
    return this.request(entry, action, params);
  }
  async captureDemonstration(runId,workerId) {
    const entry=[...this.sessions.values()].find(item=>item.runId===runId&&item.workerId===workerId&&!item.closed&&!item.exited&&item.browserReady&&item.userControl);
    if(!entry)throw new Error('열려 있고 직접 조작 중인 브라우저 작업 공간을 선택해주세요.');
    if(entry.capturing)throw new Error('이 브라우저의 화면을 가져오는 중입니다.');
    const child=entry.child,controlVersion=entry.controlVersion||0;entry.capturing=true;
    try {
      const result=await this.request(entry,'capture-demonstration',{});
      if(entry.closed||entry.exited||!entry.userControl||entry.child!==child||(entry.controlVersion||0)!==controlVersion)throw new Error('화면을 가져오는 동안 브라우저 조작 상태가 바뀌었습니다. 다시 선택해주세요.');
      if(typeof result?.image!=='string'||result.image.length>Math.ceil(4*1024*1024/3)*4||result.image.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(result.image))throw new Error('화면 이미지의 형식이나 크기를 확인할 수 없습니다.');
      const bytes=Buffer.from(result.image,'base64');
      if(!bytes.length||bytes.length>4*1024*1024)throw new Error('화면 이미지가 보관 한도를 넘었습니다.');
      return bytes;
    } finally { entry.capturing=false; }
  }
  async demonstration(runId,workerId,action){
    if(this.closing||!['start','stop','discard'].includes(action))throw new Error('지원하지 않는 시연 기록 요청입니다.');
    const entry=[...this.sessions.values()].find(item=>item.runId===runId&&item.workerId===workerId&&!item.closed&&!item.exited&&item.browserReady);
    if(!entry||action==='start'&&!entry.userControl)throw new Error('직접 조작 중인 브라우저에서 시연 기록을 시작하세요.');
    if(entry.demoBusy||action==='start'&&entry.demoSession)throw new Error('이전 시연 기록을 먼저 가져오거나 버려주세요.');
    const child=entry.child,version=entry.controlVersion||0;entry.demoBusy=true;
    try{
      if(action==='start')entry.demoSession=true;
      const result=await this.request(entry,'demonstration-'+action,{});
      if(entry.child!==child||entry.closed||entry.exited||action==='start'&&(!entry.userControl||(entry.controlVersion||0)!==version))throw new Error('시연 기록 중 브라우저 상태가 바뀌었습니다.');
      if(action!=='start')entry.demoSession=false;this.emit('changed');return result;
    }catch(error){if(action==='start'){entry.demoSession=false;this.request(entry,'demonstration-discard',{}).catch(()=>{});}throw error;}
    finally{entry.demoBusy=false;}
  }
  async closeEntry(key, entry) {
    if (entry.closing) return entry.closing;
    entry.closing = this.disposeEntry(key, entry);
    return entry.closing;
  }
  async disposeEntry(key, entry) {
    entry.closed = true;
    this.emit('changed');
    entry.requests.fail(new Error('브라우저 작업이 종료되었습니다.'));
    for (const socket of entry.sockets) socket.terminate();
    entry.websockets.close();
    await entry.ready.catch(() => {});
    const stopped = new Promise(resolve => entry.server.close(resolve));
    entry.server.closeAllConnections();
    if (entry.packet.workspace && entry.child?.pid && !entry.exited) {
      await new Promise(resolve => {
        const child = entry.child;
        let timer;
        const done = () => { clearTimeout(timer); child.removeListener('exit', done); resolve(); };
        timer = setTimeout(done, 3000);child.once('exit', done);child.stdin.end();
      });
    }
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
    await Promise.all([this.catalogWrites, ...[...this.sessions].map(([key, entry]) => this.closeEntry(key, entry))]);
  }
}

function prepareBrowserProcess(app) {
  const directory = process.env.EMPTY_ROOM_BROWSER_PROFILE;
  if (!directory || !path.isAbsolute(directory)) throw new Error('브라우저 전용 프로필이 필요합니다.');
  app.setPath('userData', directory);
  app.setPath('sessionData', directory);
  if (!app.requestSingleInstanceLock()) {
    process.stderr.write('이 브라우저 프로필은 다른 실행에서 사용 중이거나 잠금을 얻지 못했습니다. 기존 창을 사용하거나 종료한 뒤 다시 복구하세요.\n');
    app.exit(1);
    return false;
  }
  app.commandLine.appendSwitch('user-data-dir', directory);
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
  app.commandLine.appendSwitch('remote-debugging-port', '0');
  process.stdin.resume();
  process.stdin.once('end', () => app.quit());
  return true;
}

function openBrowserWindow(app, BrowserWindow) {
  const windows = new Set();
  let lastFocused = null;
  app.on('browser-window-focus', (_event, browser) => { lastFocused = browser; });
  const vaultReplies = new Map();
  ipcMain.on('room:browser-vault-reply', (event, data) => {
    const pending = vaultReplies.get(data?.id);
    if (!pending || event.sender !== pending.contents || event.senderFrame !== pending.contents.mainFrame) return;
    vaultReplies.delete(data.id);clearTimeout(pending.timer);pending.resolve({ ok: data.ok === true, origin: data.origin, type: data.type });
  });
  function vaultIpc(contents, action, data) {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID(), timer = setTimeout(() => { vaultReplies.delete(id);reject(new Error('비밀 입력 요청이 만료됐습니다.')); }, 5000);
      vaultReplies.set(id, { contents, resolve, timer });
      try { contents.send('room:browser-vault-' + action, { id, ...data }); }
      catch { clearTimeout(timer);vaultReplies.delete(id);reject(new Error('비밀 입력 요청을 전달하지 못했습니다.')); }
    });
  }
  const demonstrations=new BrowserDemonstration(vaultIpc);
  const createWindow = url => {
    const browser = new BrowserWindow({
      width: 1280, height: 900, title: 'empty-room · ' + (process.env.EMPTY_ROOM_BROWSER_TITLE || '브라우저'),
      autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, '../preload/browser-vault.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true }
    });
    windows.add(browser);
    lastFocused = browser;browser.on('focus', () => { lastFocused = browser; });
    browser.on('closed', () => windows.delete(browser));
    browser.removeMenu();
    const session = browser.webContents.session;
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    browser.webContents.on('will-navigate', (event, url) => {
      if (!/^https?:\/\//i.test(url) && url !== 'about:blank') event.preventDefault();
    });
    browser.webContents.setWindowOpenHandler(({ url }) => /^https?:\/\//i.test(url) || url === 'about:blank'
      ? { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, '../preload/browser-vault.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true } } }
      : { action: 'deny' });
    browser.loadURL(url).catch(error => process.stderr.write(error.message + '\n'));
    return browser;
  };
  createWindow('about:blank');
  readline.createInterface({ input: process.stdin }).on('line', async line => {
    let command;
    try {
      command = JSON.parse(line);
      if(['demonstration-start','demonstration-stop','demonstration-discard','demonstration-pause'].includes(command.action)){
        let result;
        if(command.action==='demonstration-start'){
          const browser=lastFocused;if(!browser||browser.isDestroyed())throw new Error('기록할 브라우저 창이 없습니다.');
          result=await demonstrations.start(browser.webContents);
          if(lastFocused!==browser){demonstrations.stop(true);throw new Error('기록을 시작하는 동안 선택한 창이 바뀌었습니다.');}
        }else if(command.action==='demonstration-pause'){demonstrations.finish('automation-resumed');result={paused:true};}
        else result=demonstrations.stop(command.action==='demonstration-discard');
        process.stdout.write(JSON.stringify({id:command.id,result})+'\n');return;
      }
      if(command.action==='capture-demonstration'){
        const browser=lastFocused;
        if(!browser||browser.isDestroyed())throw new Error('가져올 브라우저 창이 없습니다.');
        const contents=browser.webContents,url=contents.getURL();
        if(!/^https?:\/\//i.test(url))throw new Error('일반 HTTP·HTTPS 페이지에서 화면을 가져오세요.');
        const image=await contents.capturePage(undefined,{stayHidden:true,stayAwake:false});
        if(browser.isDestroyed()||contents.isDestroyed()||contents.getURL()!==url||lastFocused!==browser||image.isEmpty())throw new Error('화면을 가져오는 동안 페이지나 선택한 창이 바뀌었습니다.');
        const size=image.getSize(),scale=Math.min(1,1600/size.width,1600/size.height);
        const preview=scale<1?image.resize({width:Math.max(1,Math.round(size.width*scale)),height:Math.max(1,Math.round(size.height*scale)),quality:'good'}):image;
        const png=preview.toPNG();if(png.length>4*1024*1024)throw new Error('화면 이미지가 4MiB를 초과합니다. 더 작은 창에서 가져오세요.');
        process.stdout.write(JSON.stringify({id:command.id,result:{image:png.toString('base64')}})+'\n');return;
      }
      if (command.action === 'vault-target' || command.action === 'vault-fill') {
        try {
          const browser = command.action === 'vault-target' ? lastFocused : BrowserWindow.getAllWindows().find(item => item.webContents.id === command.target?.contentsId);
          if (!browser || browser.isDestroyed()) throw new Error();
          const contents = browser.webContents, origin = new URL(contents.getURL()).origin;
          if (!origin.startsWith('https://')) throw new Error();
          let result;
          if (command.action === 'vault-target') {
            const token = crypto.randomUUID();
            const checked = await vaultIpc(contents, 'target', { token });
            if (!checked.ok || checked.origin !== origin) throw new Error();
            result = { contentsId: contents.id, token, origin, type: checked.type };
          } else {
            const target = command.target;
            if (target.origin !== origin || typeof command.value !== 'string' || !command.value || command.value.length > 16000 || !['account','value','cardNumber','cardholder','expiry'].includes(command.field)) throw new Error();
            const inserted = await vaultIpc(contents, 'fill', { token: target.token, origin, field: command.field, value: command.value });
            command.value = null;
            if (!inserted.ok) throw new Error();
            result = { inserted: true };
          }
          process.stdout.write(JSON.stringify({ id: command.id, result }) + '\n');
        } catch { command.value = null;process.stdout.write(JSON.stringify({ id: command.id, error: '선택한 HTTPS 페이지·입력칸이 바뀌었거나 입력할 수 없습니다. 다시 선택해주세요.' }) + '\n'); }
        return;
      }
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
