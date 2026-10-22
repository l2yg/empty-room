const { app, BrowserWindow, ipcMain, dialog, shell, Menu, clipboard, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Backend } = require('./backend.cjs');
const { AgentRegistry } = require('./agent-registry.cjs');
const { TerminalSessions } = require('./terminal-sessions.cjs');
const { ChatAttachments } = require('./chat-attachments.cjs');
const { TerminalOrchestrator } = require('./terminal-orchestrator.cjs');
const { EmbeddedBrowsers, prepareBrowserProcess, openBrowserWindow } = require('./embedded-browser.cjs');

const browserProcess = process.argv.includes('--room-browser');
if (browserProcess) prepareBrowserProcess(app);

let window;
let backend;
let startupError = null;
let closing = false;
let shutdownComplete = false;
let agentRegistry;
let terminals;
let terminalFocused = false;
let chatAttachments;
let orchestrator;
let embeddedBrowsers;
const methods = new Set(['runtime.handshake', 'cli.connect', 'cli.status', 'cli.setup-status', 'cli.login', 'mcp.status', 'mcp.reload', 'run.start', 'run.configure', 'run.list', 'run.get', 'run.stop', 'run.message', 'approval.resolve']);

function findCodex() {
  const candidates = [];
  if (process.env.EMPTY_ROOM_CODEX) candidates.push(process.env.EMPTY_ROOM_CODEX);
  for (const directory of (process.env.PATH || '').split(path.delimiter)) candidates.push(path.join(directory, process.platform === 'win32' ? 'codex.exe' : 'codex'));
  for (const folder of ['.vscode/extensions', '.cursor/extensions']) {
    const root = path.join(os.homedir(), folder);
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root).filter(name => name.startsWith('openai.chatgpt-')).sort().reverse()) {
      const bins = path.join(root, entry, 'bin');
      if (!fs.existsSync(bins)) continue;
      for (const platform of fs.readdirSync(bins)) candidates.push(path.join(bins, platform, process.platform === 'win32' ? 'codex.exe' : 'codex'));
    }
  }
  return candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) || '';
}

function trusted(event) {
  if (closing) throw new Error('앱 종료 중에는 새 요청을 처리할 수 없습니다.');
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('허용되지 않은 요청입니다.');
}

app.whenReady().then(async () => {
  if (browserProcess) { openBrowserWindow(app, BrowserWindow); return; }
  chatAttachments = new ChatAttachments(app);
  ipcMain.handle('room:attachments', async (event, action, params = {}) => {
    trusted(event);
    if (action === 'choose') {
      const result = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'], title: '첨부할 파일', ...(params.imagesOnly ? { filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] } : {}) });
      return result.canceled ? [] : chatAttachments.register(result.filePaths);
    }
    if (action === 'register') return chatAttachments.register(params.paths);
    if (action === 'text') return chatAttachments.pastedText(params.text);
    if (action === 'image') return chatAttachments.pastedImage(params.bytes);
    if (action === 'preview') return chatAttachments.preview(params.id);
    if (action === 'thumbnail') return chatAttachments.describe(chatAttachments.get(params.id)).thumbnail || '';
    if (action === 'reveal') { shell.showItemInFolder(chatAttachments.get(params.id).path); return; }
    if (action === 'context-menu') {
      const item = chatAttachments.get(params.id);
      if (item.kind !== 'image') throw new Error('이미지 첨부를 선택해주세요.');
      const report = error => { if (window && !window.isDestroyed()) window.webContents.send('room:event', { type: 'attachment.error', message: error.message }); };
      Menu.buildFromTemplate([
        { label: 'Add to chat', click: () => { try { window.webContents.send('room:event', { type: 'attachment.add', item: chatAttachments.describe(chatAttachments.get(item.id)) }); } catch (error) { report(error); } } },
        { label: 'Copy image', click: () => { try { const image = nativeImage.createFromPath(chatAttachments.get(item.id).path); if (image.isEmpty()) throw new Error('이미지를 읽을 수 없습니다.'); clipboard.writeImage(image); } catch (error) { report(error); } } },
        { label: 'Open in Explorer', click: () => { try { shell.showItemInFolder(chatAttachments.get(item.id).path); } catch (error) { report(error); } } },
        { label: 'Download a copy', click: async () => { try { const source = chatAttachments.get(item.id); const result = await dialog.showSaveDialog(window, { defaultPath: source.name }); if (!result.canceled && result.filePath && path.resolve(result.filePath) !== path.resolve(source.path)) await fs.promises.copyFile(source.path, result.filePath); } catch (error) { report(error); } } }
      ]).popup({ window });
      return;
    }
    throw new Error('허용되지 않은 첨부 작업입니다.');
  });
  terminals = new TerminalSessions();
  terminals.on('event', event => { if (window && !window.isDestroyed()) window.webContents.send('room:terminal-event', event); });
  ipcMain.handle('room:terminal', (event, action, params = {}) => {
    trusted(event);
    if (!params || typeof params !== 'object') throw new Error('터미널 요청을 확인해주세요.');
    if (action === 'create') { agentRegistry ||= new AgentRegistry(app, findCodex); return terminals.create(params, agentRegistry); }
    if (!['list', 'attach', 'detach', 'write', 'resize', 'close', 'ack', 'resume'].includes(action)) throw new Error('허용되지 않은 터미널 요청입니다.');
    if (action !== 'list' && (typeof params.id !== 'string' || params.id.length > 80)) throw new Error('터미널 ID를 확인해주세요.');
    if (action === 'resume') { agentRegistry ||= new AgentRegistry(app, findCodex); return orchestrator.restore(params.id, {provider:params.provider,cwd:params.cwd,runId:params.runId,workerId:params.workerId}, params.sessionId); }
    if (action === 'write' && (typeof params.data !== 'string' || params.data.length > 1048576)) throw new Error('터미널 입력이 너무 큽니다.');
    if (action === 'ack' && (!Number.isSafeInteger(params.sequence) || params.sequence < 0)) throw new Error('터미널 출력 순서를 확인해주세요.');
    if (action === 'resize' && (![params.cols, params.rows].every(Number.isInteger) || params.cols < 2 || params.cols > 500 || params.rows < 1 || params.rows > 300)) throw new Error('터미널 크기를 확인해주세요.');
    return terminals.request(action, params);
  });
  ipcMain.on('room:terminal-focus', (event, focused) => { if (closing) return; trusted(event); terminalFocused = focused === true; });
  backend = new Backend(app);
  agentRegistry ||= new AgentRegistry(app, findCodex);
  embeddedBrowsers = new EmbeddedBrowsers(app);
  embeddedBrowsers.on('changed', () => { if (window && !window.isDestroyed()) window.webContents.send('room:event', { type: 'browser.changed' }); });
  ipcMain.handle('room:browser', (event, action, params = {}) => {
    trusted(event);
    if (action === 'list') return embeddedBrowsers.list();
    if (action === 'show' && typeof params.runId === 'string' && typeof params.workerId === 'string') return embeddedBrowsers.show(params.runId, params.workerId);
    throw new Error('허용되지 않은 브라우저 요청입니다.');
  });
  orchestrator = new TerminalOrchestrator({ app, terminals, registry: agentRegistry, backend, browsers: embeddedBrowsers });
  backend.on('event', event => {
    if (event.type === 'run.updated' && ['completed', 'failed', 'stopped', 'blocked'].includes(event.run?.status)) embeddedBrowsers.closeRun(event.run.id).catch(error => console.error('내장 브라우저 종료 실패:', error.message));
    if (event.type === 'terminal.command') { orchestrator.handle(event).catch(() => {}); return; }
    if (window && !window.isDestroyed()) window.webContents.send('room:event', event);
  });
  const starting = backend.start().catch(error => { startupError = error.message; });
  ipcMain.handle('room:request', async (event, method, params) => {
    trusted(event);
    if (!methods.has(method)) throw new Error('허용되지 않은 메서드입니다.');
    if (['run.start', 'run.message'].includes(method)) params = { ...params, attachments: chatAttachments.resolve(params?.attachments) };
    await starting;
    if (startupError) throw new Error(startupError);
    if (method === 'cli.setup-status') {
      agentRegistry ||= new AgentRegistry(app, findCodex);
      return {providers:agentRegistry.list().agents.filter(agent=>agent.installed&&agent.enabled&&agent.orchestration).map(agent=>({id:agent.id,name:agent.name,...agentRegistry.setupStatus(agent.id)}))};
    }
    if (['cli.connect', 'cli.status'].includes(method)) {
      if (method === 'cli.connect' && params?.executable) {
        const runs = await backend.request('run.list');
        if (runs.some(run => !['completed', 'failed', 'stopped'].includes(run.status))) throw new Error('작업을 마친 뒤 CLI 경로를 변경하세요.');
        agentRegistry.save({ id: 'codex', executable: params.executable });
      }
      return backend.request('terminal.configure', await orchestrator.capabilities(params?.refreshModels === true));
    }
    if (method === 'cli.login') {
      await terminals.create({ provider: agentRegistry.list().defaultProvider, cwd: app.getPath('home') }, agentRegistry);
      return {};
    }
    if (['mcp.status', 'mcp.reload'].includes(method)) return orchestrator.status();
    if (method === 'run.start' && params?.demo !== true) {
      agentRegistry ||= new AgentRegistry(app, findCodex);
      const registry = agentRegistry.list();
      const selected = registry.agents.find(agent => agent.id === registry.defaultProvider);
      if (!selected?.enabled || !selected.orchestration) throw new Error('기본 에이전트의 구조화 실행 어댑터를 사용할 수 없습니다. 실행 가능한 활성 에이전트를 선택하세요.');
      await backend.request('terminal.configure', await orchestrator.capabilities());
      params = { ...params, provider: registry.defaultProvider };
    }
    return backend.request(method, params);
  });
  ipcMain.handle('room:bootstrap', async event => {
    trusted(event); await starting;
    if (startupError) throw new Error(startupError);
    await backend.request('terminal.configure', await orchestrator.capabilities());
    const snapshot = await backend.request('runtime.handshake');
    const detectedCli = findCodex();
    const saved = snapshot.settings.executable;
    if (saved && (!fs.existsSync(saved) || !fs.statSync(saved).isFile())) snapshot.settings.executable = '';
    return { ...snapshot, detectedCli, version: app.getVersion() };
  });
  ipcMain.handle('room:detect-cli', event => {
    trusted(event);
    return { executable: findCodex() };
  });
  ipcMain.handle('room:agents', async (event, action, params = {}) => {
    trusted(event);
    agentRegistry ||= new AgentRegistry(app, findCodex);
    if (action === 'list') return agentRegistry.list();
    if (action === 'docs') {
      const agent = agentRegistry.get(params.id);
      if (!agent?.docs) throw new Error('이 에이전트의 설치 안내는 등록되지 않았습니다.');
      const url = new URL(agent.docs);
      if (url.protocol !== 'https:' || !['code.claude.com', 'geminicli.com', 'docs.github.com', 'opencode.ai'].includes(url.hostname)) throw new Error('허용되지 않은 안내 주소입니다.');
      await shell.openExternal(url.href); return;
    }
    if (!['save', 'add'].includes(action)) throw new Error('허용되지 않은 에이전트 작업입니다.');
    await starting;
    if (startupError) throw new Error(startupError);
    const runs = await backend.request('run.list');
    if (runs.some(run => !['completed', 'failed', 'stopped'].includes(run.status))) throw new Error('작업을 마친 뒤 에이전트 설정을 변경하세요.');
    const result = action === 'save' ? agentRegistry.save(params) : agentRegistry.add(params);
    await backend.request('terminal.configure', await orchestrator.capabilities());
    return result;
  });
  ipcMain.handle('room:choose', async (event, kind) => {
    trusted(event);
    const result = await dialog.showOpenDialog(window, { properties: [kind === 'project' ? 'openDirectory' : 'openFile'], title: kind === 'project' ? '작업할 프로젝트' : 'CLI 실행 파일' });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle('room:appearance', (event, colors) => {
    trusted(event);
    if (!colors || !/^#[0-9a-f]{6}$/i.test(colors.background) || !/^#[0-9a-f]{6}$/i.test(colors.foreground)) throw new Error('올바르지 않은 테마 색상입니다.');
    window.setBackgroundColor(colors.background);
    if (process.platform === 'win32') window.setTitleBarOverlay({ color: colors.background, symbolColor: colors.foreground });
  });
  ipcMain.handle('room:open-login', async (event, raw) => {
    trusted(event);
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !['auth.openai.com', 'chatgpt.com', 'openai.com'].includes(url.hostname)) throw new Error('허용되지 않은 로그인 주소입니다.');
    await shell.openExternal(url.href);
  });
  window = new BrowserWindow({ width: 1440, height: 980, minWidth: 1080, minHeight: 720,
    backgroundColor: '#211F1C', title: 'empty-room', autoHideMenuBar: true,
    icon: path.join(__dirname, '../../resources/app-icon.png'),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#1B1917', symbolColor: '#EEE8DF', height: 38 },
    webPreferences: { preload: path.join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('did-start-loading', () => { if (terminals.child) terminals.request('list').then(sessions => Promise.all(sessions.map(session => terminals.request('detach', { id: session.id })))).catch(() => {}); });
  window.removeMenu();
  if (!app.isPackaged) {
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && (input.control || input.meta) && !input.alt && input.key.toLowerCase() === 'r') {
        if (terminalFocused && !input.shift) return;
        event.preventDefault();
        window.webContents.reload();
      }
    });
  }
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.loadFile(path.join(__dirname, '../renderer/index.html'));
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (closing) return;
  closing = true;
  (async () => {
    const failures = [];
    for (const stop of [() => embeddedBrowsers?.close(), () => orchestrator?.close({ terminate: false }), () => terminals?.close(), () => backend?.close()]) {
      try { await stop(); } catch (error) { failures.push(error.message); }
    }
    if (failures.length) console.error('앱 종료 정리 실패:', failures.join('\n'));
  })().finally(() => { shutdownComplete = true; app.quit(); });
});
