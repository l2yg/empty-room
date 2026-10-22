const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const catalog = [
  { id: 'claude', name: 'Claude', command: 'claude', docs: 'https://code.claude.com/docs/en/setup' },
  { id: 'codex', name: 'Codex', command: 'codex', orchestration: true },
  { id: 'gemini', name: 'Gemini', command: 'gemini', docs: 'https://geminicli.com/docs/get-started/installation/' },
  { id: 'copilot', name: 'GitHub Copilot', command: 'copilot', docs: 'https://docs.github.com/en/copilot/get-started/cli-quickstart' },
  { id: 'opencode', name: 'OpenCode', command: 'opencode', docs: 'https://opencode.ai/docs/' },
  { id: 'grok', name: 'Grok', command: 'grok' },
  { id: 'cursor', name: 'Cursor Agent', command: 'cursor-agent' },
  { id: 'aider', name: 'Aider', command: 'aider' },
  { id: 'goose', name: 'Goose', command: 'goose' },
  { id: 'amp', name: 'Amp', command: 'amp' },
  { id: 'pi', name: 'Pi', command: 'pi' },
  { id: 'qwen', name: 'Qwen Code', command: 'qwen' },
  { id: 'kimi', name: 'Kimi', command: 'kimi' },
  { id: 'cline', name: 'Cline', command: 'cline' },
  { id: 'kiro', name: 'Kiro', command: 'kiro-cli' },
  { id: 'trae', name: 'Trae', command: 'traecli' },
  { id: 'mimo', name: 'MiMo Code', command: 'mimo' },
  { id: 'ante', name: 'Ante', command: 'ante' },
  { id: 'omp', name: 'OMP', command: 'omp' },
  { id: 'prime-agent', name: 'Prime Agent', command: 'prime-agent' },
  { id: 'antigravity', name: 'Antigravity', command: 'agy' },
  { id: 'kilo', name: 'Kilocode', command: 'kilo' },
  { id: 'crush', name: 'Charm', command: 'crush' },
  { id: 'auggie', name: 'Auggie', command: 'auggie' },
  { id: 'codebuff', name: 'Codebuff', command: 'codebuff' },
  { id: 'command-code', name: 'Command Code', command: 'command-code' },
  { id: 'continue', name: 'Continue', command: 'cn' },
  { id: 'droid', name: 'Droid', command: 'droid' },
  { id: 'vibe', name: 'Mistral Vibe', command: 'vibe' },
  { id: 'rovo', name: 'Rovo Dev', command: 'rovo' },
  { id: 'hermes', name: 'Hermes', command: 'hermes' },
  { id: 'devin', name: 'Devin', command: 'devin' },
  { id: 'openclaw', name: 'OpenClaw', command: 'openclaw' }
];

class AgentRegistry {
  constructor(app, findCodex) {
    this.file = path.join(app.getPath('userData'), 'agents.json');
    this.findCodex = findCodex;
    this.settings = { defaultProvider: 'codex', agents: {}, custom: [] };
    if (fs.existsSync(this.file)) {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!saved || typeof saved !== 'object' || !saved.agents || !Array.isArray(saved.custom)) throw new Error('에이전트 설정 파일 형식이 올바르지 않습니다.');
      this.settings = saved;
    }
  }
  detect(command) {
    const directories = [...(process.env.PATH || '').split(path.delimiter), path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.cargo', 'bin'), path.join(os.homedir(), '.opencode', 'bin'), path.join(os.homedir(), '.bun', 'bin')];
    if (process.env.APPDATA) directories.push(path.join(process.env.APPDATA, 'npm'));
    const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
    for (const directory of directories.filter(Boolean)) for (const suffix of suffixes) {
      const candidate = path.join(directory.replace(/^"|"$/g, ''), command + suffix);
      if (this.isExecutable(command, candidate)) return candidate;
    }
    return '';
  }
  isFile(value) { try { return fs.statSync(value).isFile(); } catch { return false; } }
  isExecutable(command, value) {
    if (!value || !this.isFile(value)) return false;
    // The editor shim prompts to install Copilot; it is not the CLI itself.
    if (command === 'copilot' && /[\\/]github\.copilot-chat[\\/]copilotCli[\\/]/i.test(value)) return false;
    return true;
  }
  nodeRuntime(executable) {
    const sibling = path.join(path.dirname(executable), process.platform === 'win32' ? 'node.exe' : 'node');
    return this.isFile(sibling) ? sibling : this.detect('node');
  }
  setupStatus(provider) {
    if (provider !== 'claude') return {setupRequired:false};
    const file = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR,'.claude.json') : path.join(os.homedir(),'.claude.json');
    try {
      const config = JSON.parse(fs.readFileSync(file,'utf8'));
      if (config.hasCompletedOnboarding === true) return {setupRequired:false};
    } catch {}
    return {setupRequired:true,setupMessage:'Claude 최초 설정이 필요합니다. 초기 설정에서 테마·로그인을 완료한 뒤 연결을 새로고침해주세요.'};
  }
  npmLaunch(provider, executable) {
    const packages = {codex:'@openai/codex',claude:'@anthropic-ai/claude-code',gemini:'@google/gemini-cli'};
    if (!packages[provider]) throw new Error('이 CLI의 npm 실행 정보를 지원하지 않습니다.');
    const directory = path.join(path.dirname(executable), 'node_modules', packages[provider]);
    const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const bin = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.[provider];
    if (typeof bin !== 'string') throw new Error('CLI 패키지에 실행 진입점이 없습니다.');
    const target = path.resolve(directory, bin), relative = path.relative(directory, target);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !this.isFile(target)) throw new Error('CLI 패키지 실행 파일을 찾지 못했습니다.');
    if (/\.exe$/i.test(target)) return {executable:target,args:[]};
    const node = this.nodeRuntime(executable);
    if (!node) throw new Error('npm CLI를 실행할 Node.js를 찾지 못했습니다.');
    return {executable:node,args:[target]};
  }
  list() {
    return { defaultProvider: this.settings.defaultProvider, agents: [...catalog, ...this.settings.custom].map(agent => {
      const config = this.settings.agents[agent.id] || {};
      const detected = agent.id === 'codex' ? this.findCodex() || this.detect(agent.command) : this.detect(agent.command);
      const executable = config.executable || detected;
      return { ...agent, executable, detected, installed: this.isExecutable(agent.command, executable), enabled: config.enabled !== false, custom: !catalog.some(item => item.id === agent.id), orchestration: ['codex', 'claude', 'gemini'].includes(agent.id), transport: 'pty' };
    }) };
  }
  save(input) {
    if (!input || typeof input !== 'object') throw new Error('에이전트 설정을 확인해주세요.');
    const agent = [...catalog, ...this.settings.custom].find(agent => agent.id === input.id);
    if (!agent) throw new Error('등록되지 않은 에이전트입니다.');
    const previous = this.settings.agents[agent.id] || {};
    const next = { ...previous };
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean') throw new Error('활성 상태를 확인해주세요.');
      if (!input.enabled && this.settings.defaultProvider === agent.id) throw new Error('다른 에이전트를 기본값으로 선택한 뒤 비활성화하세요.');
      next.enabled = input.enabled;
    }
    if (input.executable !== undefined) {
      if (typeof input.executable !== 'string' || input.executable.length > 4096) throw new Error('실행 파일 경로를 확인해주세요.');
      const executable = input.executable.trim();
      if (executable && (!path.isAbsolute(executable) || !this.isFile(executable))) throw new Error('존재하는 실행 파일의 전체 경로를 지정해주세요.');
      next.executable = executable;
    }
    const current = this.list().agents.find(item => item.id === agent.id);
    const effectivePath = next.executable || current.detected;
    if (input.setDefault && (next.enabled === false || !this.isExecutable(agent.command, effectivePath))) throw new Error('설치된 활성 에이전트만 기본값으로 선택할 수 있습니다.');
    this.settings.agents[agent.id] = next;
    if (input.setDefault) this.settings.defaultProvider = agent.id;
    this.persist(); return this.list();
  }
  add({ name, command }) {
    if (typeof name !== 'string' || !name.trim() || name.length > 60 || typeof command !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(command)) throw new Error('이름과 실행 명령 이름을 확인해주세요. 인수나 셸 명령은 넣지 않습니다.');
    if ([...catalog, ...this.settings.custom].some(agent => agent.command === command)) throw new Error('이미 등록된 실행 명령입니다.');
    this.settings.custom.push({ id: 'custom-' + crypto.randomUUID(), name: name.trim(), command });
    this.persist(); return this.list();
  }
  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.settings, null, 2), 'utf8'); fs.renameSync(temporary, this.file);
  }
  get(id) { return this.list().agents.find(agent => agent.id === id); }
  terminal(id) {
    const agent = this.get(id);
    if (!agent) return null;
    let executable = this.settings.agents[id]?.executable || this.detect(agent.command) || agent.executable;
    if (process.platform === 'win32' && id === 'claude' && /\.(cmd|bat)$/i.test(executable)) {
      const directory = path.join(path.dirname(executable), 'node_modules', '@anthropic-ai', 'claude-code');
      const manifest = path.join(directory, 'package.json');
      if (this.isFile(manifest)) {
        const metadata = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        const bin = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.claude;
        if (typeof bin === 'string' && /\.exe$/i.test(bin)) {
          const native = path.resolve(directory, bin);
          if (!this.isFile(native)) throw new Error('Claude 네이티브 실행 파일이 없습니다. Claude CLI 설치를 복구한 뒤 다시 불러와주세요.');
          executable = native;
        }
      }
    }
    const extensionCodex = id === 'codex' && /[\\/]extensions[\\/]openai\.chatgpt-[^\\/]+[\\/]/i.test(executable);
    return { ...agent, executable, installed: this.isExecutable(agent.command, executable), args: extensionCodex ? ['--no-daemon'] : [] };
  }
}
module.exports = { AgentRegistry };
