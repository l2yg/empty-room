const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { killOwnedProcessTree } = require('./owned-process-tree.cjs');

class ModelCatalog {
  constructor(registry) { this.registry = registry; this.cache = new Map(); this.pending = new Map(); this.probes = new Map(); this.closing = false; }
  fallback(agent) {
    return { id: agent.id + ':default', name: agent.name + ' CLI 기본 모델', provider: agent.id, default: false, defaultEffort: null, efforts: [], source: 'cli-default' };
  }
  codex() {
    const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
    if (fs.statSync(file).size > 8 * 1024 * 1024) throw new Error('모델 캐시가 너무 큽니다.');
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(value.models)) throw new Error('모델 캐시 형식을 확인할 수 없습니다.');
    const models = value.models.filter(item => item.visibility === 'list' && typeof item.slug === 'string').sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999)).map(item => ({
      id: item.slug, name: item.display_name || item.slug, provider: 'codex', default: false,
      defaultEffort: item.default_reasoning_level || null,
      efforts: (item.supported_reasoning_levels || []).filter(level => typeof level.effort === 'string').map(level => ({ reasoningEffort: level.effort })), source: 'cli-cache'
    }));
    if (!models.length) throw new Error('표시 가능한 모델이 캐시에 없습니다.');
    models[0].default = true;
    const fetched = Date.parse(value.fetched_at);
    return { models, source: 'cli-cache', fetchedAt: Number.isFinite(fetched) ? fetched : null, stale: !Number.isFinite(fetched) || Date.now() - fetched > 86400000 };
  }
  probe(agent, kind) {
    if (this.closing) return Promise.reject(new Error('앱 종료 중에는 모델 정보를 조회할 수 없습니다.'));
    return new Promise((resolve, reject) => {
      const entry = this.registry.terminal(agent.id);
      let executable = entry.executable, prefix = [];
      const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
      if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
        const script = path.join(path.dirname(executable), 'node_modules', kind === 'claude' ? '@anthropic-ai/claude-code/cli.js' : '@google/gemini-cli/dist/index.js');
        if (!fs.existsSync(script)) { reject(new Error('CLI 메타데이터 진입점을 찾지 못했습니다.')); return; }
        const node = this.registry.nodeRuntime(executable);
        if (!node) { reject(new Error('npm CLI의 모델 정보를 조회할 Node.js를 찾지 못했습니다.')); return; }
        executable = node; prefix = [script];
      }
      const args = kind === 'claude' ? ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'] : ['--acp'];
      const child = spawn(executable, [...prefix, ...args], { cwd: os.homedir(), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const lines = readline.createInterface({ input: child.stdout });
      let settled = false, bytes = 0, cleanup;
      const finish = (error, result) => {
        if (settled) return cleanup;
        settled = true; clearTimeout(timer); lines.close(); child.stdin.destroy();
        cleanup = (async () => {
          try { if (child.pid && child.exitCode === null && child.signalCode === null) await killOwnedProcessTree(child.pid); }
          catch (failure) { error ||= failure; }
          finally { child.kill(); this.probes.delete(child); }
          if (error) reject(error); else resolve(result);
        })();
        return cleanup;
      };
      const timer = setTimeout(() => finish(new Error('CLI 모델 정보 조회 시간이 초과되었습니다.')), 8000);
      this.probes.set(child, () => finish(new Error('앱 종료로 모델 정보 조회를 중단했습니다.')));
      const send = value => child.stdin.write(JSON.stringify(value) + '\n');
      child.stdin.on('error', () => finish(new Error('CLI 모델 정보 연결이 종료되었습니다.')));
      child.on('error', () => finish(new Error('CLI 모델 정보 프로세스를 실행하지 못했습니다.')));
      child.on('exit', () => finish(new Error('CLI가 모델 정보를 반환하지 않았습니다.')));
      child.stderr.on('data', () => {});
      lines.on('line', line => {
        bytes += Buffer.byteLength(line);
        if (bytes > 2 * 1024 * 1024) { finish(new Error('CLI 모델 정보 응답이 너무 큽니다.')); return; }
        let message; try { message = JSON.parse(line); } catch { return; }
        if (kind === 'claude') {
          if (message.type !== 'control_response' || message.response?.request_id !== 'models-init') return;
          const models = message.response.response?.models;
          if (!Array.isArray(models)) { finish(new Error('이 CLI 버전은 모델 목록 응답을 제공하지 않습니다.')); return; }
          finish(null, models.filter(item => typeof item.value === 'string').map((item, index) => ({ id: item.value, name: item.displayName || item.value, provider: 'claude', default: index === 0, defaultEffort: null,
            efforts: item.supportsEffort === false ? [] : (item.supportedEffortLevels || []).filter(level => typeof level === 'string').map(level => ({ reasoningEffort: level })), source: 'cli-metadata' })));
        } else {
          if (message.id === 1) {
            if (message.error) { finish(new Error('Gemini CLI 메타데이터 초기화에 실패했습니다.')); return; }
            send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: os.homedir(), mcpServers: [] } });
          } else if (message.id === 2) {
            const result = message.result || {}, selection = result.configOptions?.find(item => item.category === 'model' || item.id === 'model');
            const options = selection?.options?.flatMap(item => item.options || [item]) || result.models?.availableModels;
            if (!Array.isArray(options)) { finish(new Error('Gemini CLI 모델 목록을 확인하지 못했습니다. CLI 로그인을 확인해주세요.')); return; }
            finish(null, options.filter(item => typeof (item.value || item.modelId) === 'string').map((item, index) => ({ id: item.value || item.modelId, name: item.name || item.value || item.modelId, provider: 'gemini',
              default: selection?.currentValue ? selection.currentValue === item.value : result.models?.currentModelId ? result.models.currentModelId === item.modelId : index === 0,
              defaultEffort: null, efforts: [], source: 'cli-metadata' })));
          }
        }
      });
      if (kind === 'claude') send({ type: 'control_request', request_id: 'models-init', request: { subtype: 'initialize', hooks: {} } });
      else send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'empty-room-models', version: '0.1.0' } } });
    });
  }
  load(agent, force = false) {
    if (this.closing) return Promise.reject(new Error('앱 종료 중에는 모델 정보를 조회할 수 없습니다.'));
    const key = agent.id + '\0' + agent.executable;
    if (this.pending.has(key)) return this.pending.get(key);
    const task = this.read(agent, force).finally(() => this.pending.delete(key));
    this.pending.set(key, task); return task;
  }
  async close() {
    this.closing = true;
    await Promise.allSettled([...this.probes.values()].map(stop => stop()));
  }
  async read(agent, force = false) {
    const previous = this.cache.get(agent.id);
    if (agent.id !== 'codex' && !force && previous?.executable === agent.executable && Date.now() - previous.checkedAt < 300000) return previous.result;
    try {
      const data = agent.id === 'codex' ? this.codex() : { models: await this.probe(agent, agent.id), source: 'cli-metadata', stale: false, fetchedAt: Date.now() };
      if (!data.models.length) throw new Error('CLI에서 모델 목록을 반환하지 않았습니다.');
      const result = { ...data, models: [...data.models, this.fallback(agent)] };
      this.cache.set(agent.id, { executable: agent.executable, checkedAt: Date.now(), result }); return result;
    } catch (error) {
      const result = previous?.executable === agent.executable ? { ...previous.result, stale: true, warning: error.message } : { models: [{ ...this.fallback(agent), default: true }], source: 'cli-default', stale: true, warning: error.message };
      this.cache.set(agent.id, { executable: agent.executable, checkedAt: Date.now(), result }); return result;
    }
  }
}
module.exports = { ModelCatalog };
