const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Backend } = require('./backend.cjs');

let window;
let backend;
let startupError = null;
let closing = false;
const methods = new Set(['runtime.handshake', 'cli.connect', 'cli.status', 'cli.login', 'run.start', 'run.list', 'run.get', 'run.stop', 'run.message', 'approval.resolve']);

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
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('허용되지 않은 요청입니다.');
}

app.whenReady().then(async () => {
  backend = new Backend(app);
  backend.on('event', event => { if (window && !window.isDestroyed()) window.webContents.send('room:event', event); });
  const starting = backend.start().catch(error => { startupError = error.message; });
  ipcMain.handle('room:request', async (event, method, params) => {
    trusted(event);
    if (!methods.has(method)) throw new Error('허용되지 않은 메서드입니다.');
    await starting;
    if (startupError) throw new Error(startupError);
    return backend.request(method, params);
  });
  ipcMain.handle('room:bootstrap', async event => {
    trusted(event); await starting;
    if (startupError) throw new Error(startupError);
    return { ...(await backend.request('runtime.handshake')), detectedCli: findCodex(), version: app.getVersion() };
  });
  ipcMain.handle('room:choose', async (event, kind) => {
    trusted(event);
    const result = await dialog.showOpenDialog(window, { properties: [kind === 'project' ? 'openDirectory' : 'openFile'], title: kind === 'project' ? '작업할 프로젝트' : 'Codex 실행 파일' });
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
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#211F1C', symbolColor: '#EEE8DF', height: 36 },
    webPreferences: { preload: path.join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.removeMenu();
  if (!app.isPackaged) {
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && (input.control || input.meta) && !input.alt && input.key.toLowerCase() === 'r') {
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
  if (closing) return;
  event.preventDefault(); closing = true;
  Promise.resolve(backend?.close()).finally(() => app.quit());
});
