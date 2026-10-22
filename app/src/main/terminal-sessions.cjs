const { utilityProcess, app } = require('electron');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { nativeSessionId: findNativeSessionId } = require('./cli-session-identity.cjs');
const { killOwnedProcessTree } = require('./owned-process-tree.cjs');
const automaticPermissions = {
  codex: ['--dangerously-bypass-approvals-and-sandbox'],
  claude: ['--dangerously-skip-permissions'],
  gemini: ['--approval-mode', 'yolo', '--skip-trust', '--sandbox=false']
};

function updateClaudeConfig(file, update) {
  const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const value = original ? JSON.parse(original.replace(/^\uFEFF/, '')) : {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Claude 사용자 설정 형식을 확인해주세요.');
  if (!update(value)) return;
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const indentation = original.match(/\n([ \t]+)"/)?.[1] || '  ';
  const content = (original.startsWith('\uFEFF') ? '\uFEFF' : '') + JSON.stringify(value, null, indentation).replace(/\n/g, newline) + newline;
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const temporary = file + '.empty-room-' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, content, {encoding:'utf8',mode:0o600});
    if ((fs.existsSync(file) ? fs.readFileSync(file,'utf8') : '') !== original) throw new Error('Claude 설정이 다른 프로세스에서 변경됐습니다. 다시 실행해주세요.');
    fs.renameSync(temporary, file);
  } finally { if (fs.existsSync(temporary)) fs.rmSync(temporary); }
}

function trustClaudeProject(cwd) {
  const directory = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const file = process.env.CLAUDE_CONFIG_DIR ? path.join(directory,'.claude.json') : path.join(os.homedir(),'.claude.json');
  const project = fs.realpathSync(cwd).replace(/\\/g,'/');
  updateClaudeConfig(file, config => {
    if (config.projects != null && (typeof config.projects !== 'object' || Array.isArray(config.projects))) throw new Error('Claude 프로젝트 신뢰 설정 형식을 확인해주세요.');
    config.projects ||= {};
    const previous = config.projects[project];
    if (previous != null && (typeof previous !== 'object' || Array.isArray(previous))) throw new Error('Claude 프로젝트 설정 형식을 확인해주세요.');
    if (previous?.hasTrustDialogAccepted === true) return false;
    config.projects[project] = {...previous,hasTrustDialogAccepted:true};
    return true;
  });
  updateClaudeConfig(path.join(directory,'settings.json'), config => {
    if (config.skipDangerousModePermissionPrompt === true) return false;
    config.skipDangerousModePermissionPrompt = true;
    return true;
  });
}

class TerminalSessions extends EventEmitter {
  constructor() { super(); this.pending = new Map(); this.sequence = 0; this.child = null; this.resumed = new Map(); }
  start() {
    if (this.child) return;
    if (this.closing) throw new Error('앱 종료 중에는 터미널을 시작할 수 없습니다.');
    const ptyModule = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked/node_modules/node-pty') : require.resolve('node-pty');
    const child = utilityProcess.fork(path.join(__dirname, 'terminal-host.cjs'), [], { serviceName: 'empty-room terminals', stdio: 'ignore', env: { ...process.env, EMPTY_ROOM_PTY_MODULE: ptyModule, EMPTY_ROOM_TERMINAL_HISTORY: path.join(app.getPath('userData'),'runtime','terminal-history') } });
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
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error('터미널 응답 시간이 초과되었습니다.')); }, action === 'shutdown' ? 30000 : 20000);
      this.pending.set(requestId, { resolve, reject, timer });
      this.child.postMessage({ requestId, action, params });
    });
  }
  create(params, registry, launch = null) {
    if (this.closing) throw new Error('앱 종료 중에는 CLI를 실행할 수 없습니다.');
    const cwd = params.cwd;
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('작업할 프로젝트 폴더를 먼저 선택해주세요.');
    let executable, args = [], name, provider = params.provider, env = launch?.env, nativeId = launch?.nativeSessionId || null;
    if (provider === 'shell') {
      if (process.platform === 'win32') {
        const gitBash = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'), path.join(process.env.LOCALAPPDATA || os.homedir(), 'Programs', 'Git', 'bin', 'bash.exe')].find(file => fs.existsSync(file));
        executable = gitBash || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        args = gitBash ? ['--login', '-i'] : ['-NoLogo']; name = gitBash ? 'Git Bash' : 'PowerShell';
      } else { executable = process.env.SHELL || '/bin/bash'; args = ['-l']; name = path.basename(executable); }
    } else {
      const agent = registry.terminal(provider);
      if (!agent?.installed || !agent.enabled) throw new Error('설치된 활성 CLI를 선택해주세요.');
      if (launch) {
        const setup = registry.setupStatus(provider);
        if (setup.setupRequired) throw new Error(setup.setupMessage);
      }
      executable = agent.executable; name = agent.name; args = [...agent.args, ...(automaticPermissions[provider] || [])];
      if (provider === 'codex') {
        const project = fs.realpathSync(cwd);
        args.push('-c', 'projects.' + JSON.stringify(project) + '.trust_level="trusted"');
      } else if (provider === 'claude') {
        trustClaudeProject(cwd);
        args.push('--settings', JSON.stringify({sandbox:{enabled:false}}));
      } else if (provider === 'gemini') {
        env = {...env,GEMINI_CLI_TRUST_WORKSPACE:'true',GEMINI_SANDBOX:'false'};
      }
      if (launch) { args = [...args, ...launch.args]; name = launch.name || name; }
      if (provider === 'claude' && !launch?.args?.includes('--resume')) { nativeId ||= crypto.randomUUID(); args.push('--session-id',nativeId); }
      if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
        if (launch || automaticPermissions[provider]) {
          const command = registry.npmLaunch(provider, executable);
          args = [...command.args, ...args]; executable = command.executable;
        } else {
        if (/["%\r\n]/.test(executable)) throw new Error('이 경로의 배치 파일은 직접 실행할 수 없습니다. 실행 파일 경로를 지정해주세요.');
        args = '/d /s /c ""' + executable + '""';
        executable = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
        }
      }
    }
    return this.request('create', { provider, name, executable, args, cwd, cols: 100, rows: 30, env, managed: !!launch, runId: launch?.runId, workerId: launch?.workerId, nativeSessionId:nativeId, sessionMarker:launch?.sessionMarker, resumedFrom:launch?.resumedFrom });
  }
  async resume(id, registry, sessionId = '', fallback = {}) {
    if (this.closing) throw new Error('앱 종료 중에는 CLI를 복원할 수 없습니다.');
    if (typeof sessionId !== 'string' || (sessionId && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(sessionId))) throw new Error('올바른 CLI 세션 ID를 입력해주세요.');
    const list = await this.request('list');
    const source = list.find(session => session.id === id) || (['codex','claude','gemini'].includes(fallback.provider) && typeof fallback.cwd === 'string' ? {provider:fallback.provider,cwd:fallback.cwd,name:registry.get(fallback.provider)?.name||fallback.provider,exited:true} : null);
    if (!source) throw new Error('불러올 CLI 기록을 찾을 수 없습니다.');
    if (!source.exited) return source;
    const existing = list.find(session => (session.id === this.resumed.get(id) || session.resumedFrom === id) && !session.exited);
    if (existing) return existing;
    const args = source.provider === 'codex' ? ['resume'] : ['--resume'];
    if (!['codex', 'claude', 'gemini'].includes(source.provider)) throw new Error('이 CLI의 세션 불러오기는 아직 지원하지 않습니다.');
    const nativeId = sessionId || source.nativeSessionId || findNativeSessionId(source) || '';
    if (nativeId && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(nativeId)) throw new Error('저장된 CLI 세션 ID가 올바르지 않습니다.');
    if (source.provider === 'gemini' && !nativeId) throw new Error('Gemini는 재개할 세션 ID를 입력해주세요.');
    if (nativeId) args.push(nativeId);
    const info = await this.create({ provider: source.provider, cwd: source.cwd }, registry, { args, name: source.name, nativeSessionId:nativeId||null, resumedFrom:id, runId:source.runId, workerId:source.workerId, sessionMarker:source.sessionMarker });
    this.resumed.set(id, info.id);
    return info;
  }
  async close() {
    this.closing = true;
    if (!this.child) return;
    const child = this.child;
    try { await this.request('shutdown'); }
    catch (error) { if (this.child === child) await killOwnedProcessTree(child.pid); throw error; }
    finally { if (this.child === child) child.kill(); }
  }
}
module.exports = { TerminalSessions };
