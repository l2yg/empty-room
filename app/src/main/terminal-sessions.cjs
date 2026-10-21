const { utilityProcess, app } = require('electron');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

class TerminalSessions extends EventEmitter {
  constructor() { super(); this.pending = new Map(); this.sequence = 0; this.child = null; }
  start() {
    if (this.child) return;
    const ptyModule = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked/node_modules/node-pty') : require.resolve('node-pty');
    const child = utilityProcess.fork(path.join(__dirname, 'terminal-host.cjs'), [], { serviceName: 'empty-room terminals', stdio: 'ignore', env: { ...process.env, EMPTY_ROOM_PTY_MODULE: ptyModule } });
    this.child = child;
    child.on('message', message => {
      if (!message.requestId) { this.emit('event', message); return; }
      const request = this.pending.get(message.requestId);
      if (!request) return;
      clearTimeout(request.timer); this.pending.delete(message.requestId);
      if (message.error) request.reject(new Error(message.error)); else request.resolve(message.result);
    });
    child.on('exit', () => {
      this.child = null;
      for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(new Error('터미널 프로세스가 종료되었습니다. 앱을 다시 실행해주세요.')); }
      this.pending.clear(); this.emit('event', { type: 'disconnected' });
    });
  }
  request(action, params = {}) {
    this.start();
    return new Promise((resolve, reject) => {
      const requestId = ++this.sequence;
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error('터미널 응답 시간이 초과되었습니다.')); }, 20000);
      this.pending.set(requestId, { resolve, reject, timer });
      this.child.postMessage({ requestId, action, params });
    });
  }
  create(params, registry, launch = null) {
    const cwd = params.cwd;
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('작업할 프로젝트 폴더를 먼저 선택해주세요.');
    let executable, args = [], name, provider = params.provider;
    if (provider === 'shell') {
      if (process.platform === 'win32') {
        const gitBash = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'), path.join(process.env.LOCALAPPDATA || os.homedir(), 'Programs', 'Git', 'bin', 'bash.exe')].find(file => fs.existsSync(file));
        executable = gitBash || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        args = gitBash ? ['--login', '-i'] : ['-NoLogo']; name = gitBash ? 'Git Bash' : 'PowerShell';
      } else { executable = process.env.SHELL || '/bin/bash'; args = ['-l']; name = path.basename(executable); }
    } else {
      const agent = registry.terminal(provider);
      if (!agent?.installed || !agent.enabled) throw new Error('설치된 활성 CLI를 선택해주세요.');
      executable = agent.executable; name = agent.name; args = agent.args;
      if (launch) { args = [...args, ...launch.args]; name = launch.name || name; }
      if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
        if (launch) {
          const scripts = { codex: '@openai/codex/bin/codex.js', claude: '@anthropic-ai/claude-code/cli.js', gemini: '@google/gemini-cli/dist/index.js' };
          const script = scripts[provider] && path.join(path.dirname(executable), 'node_modules', scripts[provider]);
          if (!script || !fs.existsSync(script)) throw new Error('이 CLI의 배치 진입점을 찾지 못했습니다. 네이티브 실행 파일 경로를 지정해주세요.');
          args = [script, ...args]; executable = process.execPath;
          launch.env = { ...launch.env, ELECTRON_RUN_AS_NODE: '1' };
        } else {
        if (/["%\r\n]/.test(executable)) throw new Error('이 경로의 배치 파일은 직접 실행할 수 없습니다. 실행 파일 경로를 지정해주세요.');
        args = '/d /s /c ""' + executable + '""';
        executable = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
        }
      }
    }
    return this.request('create', { provider, name, executable, args, cwd, cols: 100, rows: 30, env: launch?.env, managed: !!launch });
  }
  async close() {
    if (!this.child) return;
    const child = this.child;
    try { await this.request('shutdown'); } finally { child.kill(); }
  }
}
module.exports = { TerminalSessions };
