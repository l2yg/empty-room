const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ModelCatalog } = require('./model-catalog.cjs');

const supportedProviders = new Set(['codex', 'claude', 'gemini']);
class TerminalOrchestrator {
  constructor({ app, terminals, registry, backend }) {
    this.app = app; this.terminals = terminals; this.registry = registry; this.backend = backend;
    this.sessions = new Map(); this.tokens = new Map(); this.server = null; this.endpoint = '';
    this.stoppedRuns = new Set();
    this.modelCatalog = new ModelCatalog(registry);
    this.directory = path.join(app.getPath('userData'), 'tmp', 'terminal-room');
    fs.mkdirSync(this.directory, { recursive: true });
    terminals.on('event', event => {
      if (!['exit', 'disconnected'].includes(event.type)) return;
      for (const session of this.sessions.values()) if ((event.id === session.id || event.type === 'disconnected') && !session.closed) {
        session.closed = true; session.wake?.(); this.tokens.delete(session.token);
        if (session.configFile) fs.rmSync(session.configFile, { force: true });
        backend.request('terminal.exited', { threadId: session.threadId, turnId: session.turnId }).catch(() => {});
      }
    });
  }
  async capabilities(forceModels = false) {
    const value = this.registry.list();
    const agents = value.agents.filter(agent => agent.installed && agent.enabled && supportedProviders.has(agent.id));
    const catalogs = await Promise.all(agents.map(agent => this.modelCatalog.load(agent, forceModels)));
    return { connected: agents.length > 0, account: null, requiresAuth: false, transport: 'pty', defaultProvider: value.defaultProvider,
      providers: agents.map((agent, index) => ({ id: agent.id, name: agent.name, modelSource: catalogs[index].source, modelsStale: catalogs[index].stale, modelWarning: catalogs[index].warning || null })),
      models: catalogs.flatMap(catalog => catalog.models.map(model => ({ ...model, stale: catalog.stale, fetchedAt: catalog.fetchedAt || null, catalogWarning: catalog.warning || null }))) };
  }
  async listen() {
    if (this.server) return;
    this.server = http.createServer(async (request, response) => {
      response.setHeader('Content-Type', 'application/json');
      const session = this.tokens.get((request.headers.authorization || '').replace(/^Bearer /, ''));
      if (request.method !== 'POST' || request.url !== '/bridge' || request.headers.origin || !session || session.closed) { response.writeHead(403).end('{}'); return; }
      let raw = '';
      try {
        for await (const chunk of request) { raw += chunk.toString('utf8'); if (raw.length > 1024 * 1024) throw new Error('요청 크기 초과'); }
        const message = JSON.parse(raw);
        let result;
        if (message.method === 'initialize') {
          const version = message.params?.protocolVersion;
          result = { protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(version) ? version : '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'empty-room', version: '0.1.0' } };
          session.mcpConnected = true;
          this.backend.request('terminal.state', { threadId: session.threadId, state: 'ready' }).catch(() => {});
        } else if (message.method === 'ping') result = {};
        else if (message.method === 'tools/list') {
          result = { tools: [...session.tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
            { name: 'room_turn_complete', description: '현재 턴의 최종 결과를 전달합니다. room_context의 outputSchema가 있으면 그 JSON 결과를 문자열로 넣으세요. 호출 전 메시지를 처리하고 최종 결과를 CLI에도 출력하세요.', inputSchema: { type: 'object', properties: { turnId: { type: 'string' }, output: { type: 'string' } }, required: ['turnId', 'output'], additionalProperties: false } },
            { name: 'room_context', description: '현재 역할·작업·첨부 경로·완료 스키마와 turnId를 조회합니다.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] };
          result.tools.push({ name: 'room_next', description: '완료 보고 후 같은 터미널에서 다음 작업을 받습니다. afterTurnId는 방금 마친 턴 ID입니다. waiting이면 다시 대기하세요. 새 작업이면 그 맥락으로 계속 작업합니다.', inputSchema: { type: 'object', properties: { afterTurnId: { type: 'string' } }, required: ['afterTurnId'], additionalProperties: false } });
        } else if (message.method === 'tools/call') {
          if (message.params?.name === 'room_context') result = { content: [{ type: 'text', text: JSON.stringify(session.packet) }] };
          else if (message.params?.name === 'room_next') {
            const after = message.params.arguments?.afterTurnId;
            if (typeof after !== 'string') throw new Error('완료한 턴 ID가 필요합니다.');
            if (session.wake) throw new Error('이미 다음 작업을 기다리는 요청이 있습니다.');
            if (session.packet.turnId === after && !session.closed) await new Promise(resolve => {
              const timer = setTimeout(() => { session.wake = null; resolve(); }, 50000);
              session.wake = () => { clearTimeout(timer); session.wake = null; resolve(); };
            });
            result = { content: [{ type: 'text', text: JSON.stringify(session.closed ? { stopped: true } : session.packet.turnId === after ? { waiting: true } : session.packet) }] };
          }
          else {
            const name = message.params?.name;
            if (name !== 'room_turn_complete' && !session.tools.some(tool => tool.name === name)) throw new Error('이 역할에 허용되지 않은 도구입니다.');
            const value = await this.backend.request('terminal.tool', { threadId: session.threadId, turnId: session.turnId, tool: name, arguments: message.params.arguments || {} });
            result = value.content ? value : { content: [{ type: 'text', text: JSON.stringify(value) }] };
          }
        } else throw new Error('지원하지 않는 MCP 요청입니다.');
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      } catch (error) { response.end(JSON.stringify({ jsonrpc: '2.0', id: (() => { try { return JSON.parse(raw).id; } catch { return null; } })(), error: { code: -32603, message: error.message } })); }
    });
    await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(0, '127.0.0.1', resolve); });
    this.endpoint = 'http://127.0.0.1:' + this.server.address().port + '/bridge';
  }
  async handle(event) {
    try { await this.backend.request('terminal.resolve', { requestId: event.requestId, result: await this.command(event.action, event.params) }); }
    catch (error) { await this.backend.request('terminal.resolve', { requestId: event.requestId, error: error.message }); }
  }
  async command(action, packet) {
    if (action === 'close') { await this.closeSessions(); return {}; }
    if (action === 'resume-run') { this.stoppedRuns.delete(packet.runId); return {}; }
    if (action === 'stop-run') {
      this.stoppedRuns.add(packet.runId);
      await Promise.all([...this.sessions.values()].filter(session => session.packet.runId === packet.runId).map(session => this.terminateSession(session)));
      return {};
    }
    const previous = this.sessions.get(packet.threadId);
    if (action === 'interrupt') {
      if (previous) await this.terminateSession(previous);
      return {};
    }
    if (action !== 'turn') throw new Error('지원하지 않는 터미널 명령입니다.');
    if (this.stoppedRuns.has(packet.runId)) throw new Error('중단된 작업의 CLI는 실행하지 않습니다.');
    await this.listen();
    const provider = packet.provider || this.registry.list().defaultProvider;
    if (!supportedProviders.has(provider)) throw new Error('이 CLI는 터미널을 사용할 수 있지만 자동 MCP 주입 어댑터가 아직 없습니다: ' + provider);
    const selection = JSON.stringify([provider, packet.model, packet.effort]);
    if (previous && !previous.closed && previous.selection === selection) {
      previous.packet = packet; previous.turnId = packet.turnId;
      previous.completionReceived = false;previous.wake?.();
      return { id: previous.id };
    }
    if (previous && !previous.closed) { previous.closed = true; previous.wake?.(); this.tokens.delete(previous.token); if(previous.configFile)fs.rmSync(previous.configFile,{force:true}); await this.terminals.request('terminate', { id: previous.id }); }
    const session = { threadId: packet.threadId, turnId: packet.turnId, packet, tools: packet.dynamicTools || [], token: crypto.randomBytes(32).toString('hex'), selection, closed: false, mcpConnected: false };
    this.tokens.set(session.token, session);
    this.sessions.set(packet.threadId, session);
    const config = { command: process.execPath, args: [path.join(__dirname, 'room-mcp-stdio.cjs')], env: { ELECTRON_RUN_AS_NODE: '1' } };
    const args = [], env = { EMPTY_ROOM_MCP_ENDPOINT: this.endpoint, EMPTY_ROOM_MCP_TOKEN: session.token };
    const prompt = 'empty-room 작업입니다. MCP room_context로 developerInstructions(역할·수정 범위), history(이전 맥락), input(현재 요청·첨부 경로), outputSchema(완료 조건)를 읽고 따르세요. 첨부 이미지는 해당 CLI의 이미지 읽기 기능으로 확인하세요. 작업 후 결과를 CLI에도 출력하고 room_turn_complete에 현재 turnId와 최종 결과를 보내세요. 그 뒤 종료하지 말고 room_next(afterTurnId=방금 마친 턴ID)로 다음 작업을 받으세요. waiting이면 대기를 다시 호출하고 새 turnId가 오면 그 작업을 수행하세요. stopped일 때만 종료하세요. MCP를 쓸 수 없으면 성공을 주장하지 말고 CLI에 오류를 표시하세요.';
    const explicitModel = packet.model && !packet.model.endsWith(':default') ? packet.model : null;
    if (provider === 'codex') {
      for (const [key, value] of Object.entries(config)) {
        if (key === 'env') args.push('-c', 'mcp_servers.empty_room.env.ELECTRON_RUN_AS_NODE="1"');
        else args.push('-c', 'mcp_servers.empty_room.' + key + '=' + JSON.stringify(value));
      }
      args.push('-c','mcp_servers.empty_room.env_vars=["EMPTY_ROOM_MCP_ENDPOINT","EMPTY_ROOM_MCP_TOKEN"]');
      args.push('--sandbox', packet.sandbox === 'read-only' ? 'read-only' : 'workspace-write', '--ask-for-approval', 'on-request');
      if (explicitModel) args.push('--model', explicitModel);
      if (packet.effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(packet.effort));
      args.push(prompt);
    } else if (provider === 'claude') {
      const file=path.join(this.directory,session.threadId+'.claude.json');
      session.configFile = file;
      fs.writeFileSync(file,JSON.stringify({mcpServers:{empty_room:{...config,env:{...config.env,...env}}}}),{mode:0o600});
      args.push('--mcp-config', file);
      if (packet.sandbox === 'read-only') args.push('--permission-mode', 'plan');
      if (explicitModel) args.push('--model', explicitModel);
      if (packet.effort) args.push('--effort', packet.effort);
      args.push(prompt);
    } else {
      const file = path.join(this.directory, session.threadId + '.gemini.json');
      session.configFile = file;
      fs.writeFileSync(file, JSON.stringify({ mcpServers: { empty_room: {...config,env:{...config.env,...env}} } }), { mode: 0o600 });
      env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH = file;
      if (explicitModel) args.push('--model', explicitModel);
      args.push('--prompt-interactive', prompt);
    }
    try {
      session.launch = Promise.resolve(this.terminals.create({ cwd: packet.cwd, provider }, this.registry, { args, env, name: packet.role || provider }));
      const info = await session.launch;
      session.id = info.id;
      if (session.closed || this.stoppedRuns.has(packet.runId)) { await this.terminateSession(session); throw new Error('중단된 작업입니다.'); }
      await this.backend.request('terminal.state', { threadId: session.threadId, state: session.mcpConnected ? 'ready' : 'connecting', terminalSessionId: info.id });
      return { id: info.id };
    } catch (error) { this.tokens.delete(session.token); if(session.configFile)fs.rmSync(session.configFile,{force:true}); throw error; }
  }
  status() { return { servers: [...this.sessions.values()].filter(session => !session.closed).map(session => ({ name: (session.packet.role || session.packet.provider) + ' · empty-room MCP', tools: session.tools.length + 3, status: session.mcpConnected ? 'CLI MCP 연결됨' : 'CLI MCP 초기화 대기' })) }; }
  async terminateSession(session) {
    if (session.terminated) return;
    session.closed = true; session.wake?.(); this.tokens.delete(session.token);
    const info = session.launch ? await session.launch.catch(() => null) : null;
    const id = session.id || info?.id;
    if (id) await this.terminals.request('terminate', { id });
    session.terminated = true;
    if (session.configFile) fs.rmSync(session.configFile, { force: true });
  }
  async closeSessions() {
    await Promise.all([...this.sessions.values()].map(session => this.terminateSession(session)));
  }
  async close() { await this.closeSessions(); if (this.server) await new Promise(resolve => this.server.close(resolve)); }
}
module.exports = { TerminalOrchestrator, supportedProviders };
