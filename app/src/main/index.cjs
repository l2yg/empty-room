const { app, BrowserWindow, ipcMain, dialog, shell, Menu, clipboard, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { findCodex } = require('./cli-discovery.cjs');
const { validateMethod, validateTerminalRequest, externalUrl } = require('./ipc-policy.cjs');
const { Backend } = require('./backend.cjs');
const { AgentRegistry } = require('./agent-registry.cjs');
const { TerminalSessions } = require('./terminal-sessions.cjs');
const { ChatAttachments } = require('./chat-attachments.cjs');
const { TerminalOrchestrator } = require('./terminal-orchestrator.cjs');
const { WorkspaceRuntime } = require('./workspace-runtime.cjs');
const { registerProjectFiles } = require('./workspace-files.cjs');
const { exportTemplate } = require('./workspace-template-export.cjs');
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
let workspaceRuntime;

function trusted(event) {
  if (closing) throw new Error('앱 종료 중에는 새 요청을 처리할 수 없습니다.');
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('허용되지 않은 요청입니다.');
}

function publishRoom(channel,value) {
  if(window&&!window.isDestroyed())window.webContents.send(channel,value);
}

async function nativeDialog(event,open) {
  return open(BrowserWindow.fromWebContents(event.sender));
}

app.whenReady().then(async () => {
  if (browserProcess) { openBrowserWindow(app, BrowserWindow); return; }
  chatAttachments = new ChatAttachments(app);
  ipcMain.handle('room:attachments', async (event, action, params = {}) => {
    trusted(event);
    if (action === 'choose') {
      const result = await nativeDialog(event,owner=>dialog.showOpenDialog(owner, { properties: ['openFile', 'multiSelections'], title: '첨부할 파일', ...(params.imagesOnly ? { filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] } : {}) }));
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
      const owner=BrowserWindow.fromWebContents(event.sender);
      const report = error => { if (owner && !owner.isDestroyed()) owner.webContents.send('room:event', { type: 'attachment.error', message: error.message }); };
      Menu.buildFromTemplate([
        { label: 'Add to chat', click: () => { try { owner.webContents.send('room:event', { type: 'attachment.add', item: chatAttachments.describe(chatAttachments.get(item.id)) }); } catch (error) { report(error); } } },
        { label: 'Copy image', click: () => { try { const image = nativeImage.createFromPath(chatAttachments.get(item.id).path); if (image.isEmpty()) throw new Error('이미지를 읽을 수 없습니다.'); clipboard.writeImage(image); } catch (error) { report(error); } } },
        { label: 'Open in Explorer', click: () => { try { shell.showItemInFolder(chatAttachments.get(item.id).path); } catch (error) { report(error); } } },
        { label: 'Download a copy', click: async () => { try { const source = chatAttachments.get(item.id); const result = await nativeDialog(event,parent=>dialog.showSaveDialog(parent, { defaultPath: source.name })); if (!result.canceled && result.filePath && path.resolve(result.filePath) !== path.resolve(source.path)) await fs.promises.copyFile(source.path, result.filePath); } catch (error) { report(error); } } }
      ]).popup({ window:owner });
      return;
    }
    throw new Error('허용되지 않은 첨부 작업입니다.');
  });
  terminals = new TerminalSessions();
  terminals.on('event', event => publishRoom('room:terminal-event', event));
  ipcMain.handle('room:terminal', (event, action, params = {}) => {
    trusted(event);
    validateTerminalRequest(action, params);
    if (action === 'create') { agentRegistry ||= new AgentRegistry(app, findCodex); return terminals.create(params, agentRegistry); }
    if (action === 'resume') { agentRegistry ||= new AgentRegistry(app, findCodex); return orchestrator.restore(params.id, {provider:params.provider,cwd:params.cwd,runId:params.runId,workerId:params.workerId}, params.sessionId); }
    return terminals.request(action, params);
  });
  ipcMain.on('room:terminal-focus', (event, focused) => { if (closing) return; trusted(event); terminalFocused = focused === true; });
  backend = new Backend(app);
  agentRegistry ||= new AgentRegistry(app, findCodex);
  embeddedBrowsers = new EmbeddedBrowsers(app);
  embeddedBrowsers.on('changed', () => publishRoom('room:event', { type: 'browser.changed' }));
  ipcMain.handle('room:browser', (event, action, params = {}) => {
    trusted(event);
    if (action === 'list') return embeddedBrowsers.list();
    if (action === 'show' && typeof params.runId === 'string' && typeof params.workerId === 'string') return embeddedBrowsers.show(params.runId, params.workerId);
    throw new Error('허용되지 않은 브라우저 요청입니다.');
  });
  orchestrator = new TerminalOrchestrator({ app, terminals, registry: agentRegistry, backend, browsers: embeddedBrowsers });
  workspaceRuntime = new WorkspaceRuntime({backend,resolveExecutable:()=>agentRegistry.terminal('codex')?.executable||findCodex(),home:app.getPath('home'),publish:event=>publishRoom('room:event',event),registerArtifact:(agent,files)=>registerProjectFiles(agent,files,{home:app.getPath('home'),attachments:chatAttachments})});
  backend.on('event', event => {
    if(event.type==='workspace.execute'){workspaceRuntime.execute(event.message).catch(error=>publishRoom('room:event',{type:'workspace.error',message:error.message}));return;}
    if (event.type === 'run.updated' && ['completed', 'failed', 'stopped', 'blocked'].includes(event.run?.status)) embeddedBrowsers.closeRun(event.run.id).catch(error => console.error('내장 브라우저 종료 실패:', error.message));
    if (event.type === 'terminal.command') { orchestrator.handle(event).catch(() => {}); return; }
    publishRoom('room:event', event);
  });
  const starting = backend.start().catch(error => { startupError = error.message; });
  ipcMain.handle('room:request', async (event, method, params) => {
    trusted(event);
    validateMethod(method);
    if (['run.start', 'run.message', 'workspace.message.send'].includes(method)) params = { ...params, attachments: chatAttachments.resolve(params?.attachments) };
    await starting;
    if (startupError) throw new Error(startupError);
    if(method==='workspace.agent.delete')workspaceRuntime.assertAgentIdle(params?.id);
    if(method==='workspace.template.download')return exportTemplate({backend,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),writeFile:fs.promises.writeFile},params?.id);
    if(method==='workspace.provider.status')return workspaceRuntime.status();
    if(method==='workspace.provider.models')return workspaceRuntime.models();
    if(method==='workspace.mcp.list')return workspaceRuntime.mcpServers(params);
    if(method==='workspace.mcp.reload')return workspaceRuntime.mcpReload();
    if(method==='workspace.mcp.login'){
      const result=await workspaceRuntime.mcpLogin(params?.name,{conversationId:params?.conversationId,agentId:params?.agentId});
      const url=new URL(result.authorizationUrl);if(url.protocol!=='https:'||url.username||url.password)throw new Error('허용되지 않은 인증 주소입니다.');
      try{await shell.openExternal(url.href);}catch{throw new Error('인증 안내를 열지 못했습니다. 기본 브라우저를 확인해주세요.');}return {started:true};
    }
    if(method==='workspace.provider.login'){
      const result=await workspaceRuntime.login();
      if(result.authUrl)await shell.openExternal(externalUrl(result.authUrl,['auth.openai.com','chatgpt.com','openai.com'],'허용되지 않은 로그인 주소입니다.'));
      return {started:true};
    }
    if(method==='workspace.execution.stop')return workspaceRuntime.stop(params?.conversationId);
    if(method==='workspace.execution.list')return workspaceRuntime.executions();
    if(method==='workspace.approval.resolve')return workspaceRuntime.resolveApproval(params?.id,params);
    if(method==='workspace.approval.list')return workspaceRuntime.pendingApprovals();
    if(method==='workspace.approval.open'){
      const url=workspaceRuntime.elicitationUrl(params?.id);try{await shell.openExternal(url);}catch{throw new Error('웹 안내를 열지 못했습니다. 기본 브라우저를 확인해주세요.');}workspaceRuntime.markElicitationOpened(params?.id);return {opened:true};
    }
    if(method==='workspace.legacy.open'){setImmediate(()=>window.loadFile(path.join(__dirname,'../renderer/index.html')));return {};}
    if(method==='workspace.open'){setImmediate(()=>window.loadFile(path.join(__dirname,'../renderer/agent-workspace.html')));return {};}
    if(method==='workspace.link.open'){
      const url=new URL(params?.url);
      if(url.protocol!=='https:'||url.username||url.password)throw new Error('HTTPS 웹 주소만 열 수 있습니다.');
      await shell.openExternal(url.href);return {};
    }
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
      await shell.openExternal(externalUrl(agent.docs, ['code.claude.com', 'geminicli.com', 'docs.github.com', 'opencode.ai'], '허용되지 않은 안내 주소입니다.')); return;
    }
    if (!['save', 'add'].includes(action)) throw new Error('허용되지 않은 에이전트 작업입니다.');
    await starting;
    if (startupError) throw new Error(startupError);
    const runs = await backend.request('run.list');
    if (runs.some(run => !['completed', 'failed', 'stopped'].includes(run.status))) throw new Error('작업을 마친 뒤 에이전트 설정을 변경하세요.');
    const result = action === 'save' ? agentRegistry.save(params) : agentRegistry.add(params);
    await backend.request('terminal.configure', await orchestrator.capabilities());
    publishRoom('room:event',{type:'agents.changed'});
    return result;
  });
  ipcMain.handle('room:choose', async (event, kind) => {
    trusted(event);
    const result = await nativeDialog(event,owner=>dialog.showOpenDialog(owner, { properties: [kind === 'project' ? 'openDirectory' : 'openFile'], title: kind === 'project' ? '작업할 프로젝트' : 'CLI 실행 파일' }));
    if(kind==='project'&&!result.canceled&&result.filePaths[0]) {
      publishRoom('room:event',{type:'project.changed',root:result.filePaths[0]});
    }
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
    await shell.openExternal(externalUrl(raw, ['auth.openai.com', 'chatgpt.com', 'openai.com'], '허용되지 않은 로그인 주소입니다.'));
  });
  window = new BrowserWindow({ width: 1280, height: 800, minWidth: 1080, minHeight: 720, show: false,
    backgroundColor: '#211F1C', title: 'empty-room', autoHideMenuBar: true,
    icon: path.join(__dirname, '../../resources/app-icon.png'),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#1B1917', symbolColor: '#EEE8DF', height: 38 },
    webPreferences: { preload: path.join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  window.once('ready-to-show', () => window.show());
  window.on('close', event => { if (!closing) { event.preventDefault(); app.quit(); } });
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
  window.loadFile(path.join(__dirname, '../renderer/agent-workspace.html'));
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (closing) return;
  closing = true;
  (async () => {
    const failures = [];
    for (const stop of [() => workspaceRuntime?.close(), () => embeddedBrowsers?.close(), () => orchestrator?.close({ terminate: false }), () => terminals?.close(), () => backend?.close()]) {
      try { await stop(); } catch (error) { failures.push(error.message); }
    }
    if (failures.length) console.error('앱 종료 정리 실패:', failures.join('\n'));
  })().finally(() => { shutdownComplete = true; app.quit(); });
});
