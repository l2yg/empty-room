const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ModelCatalog } = require('./model-catalog.cjs');
const { nativeSessionId } = require('./cli-session-identity.cjs');

const supportedProviders = new Set(['codex', 'claude', 'gemini']);
const protocolInstructions = '이 진행 규칙은 이전 대기·폴링 지시보다 우선합니다. developerInstructions의 역할·수정 범위를 지키고 history를 참고해 input의 현재 요청을 수행하세요. 첨부 이미지는 CLI의 이미지 읽기 기능으로 확인하세요. 결과를 CLI에도 출력하고 outputSchema가 있으면 해당 JSON을 문자열로 만들어 room_turn_complete(turnId, output)로 제출하세요. 이후 room_next(afterTurnId=완료한 turnId)를 한 번 확인하세요. 새 턴이면 이어서 수행하고 idle이면 추가 호출 없이 응답을 마치세요. 다음 요청은 앱이 전달하므로 폴링하거나 CLI 프로세스를 종료하지 마세요. MCP 연결 실패 시 성공을 주장하지 말고 오류를 알리세요.';
class TerminalOrchestrator {
  constructor({ app, terminals, registry, backend, browsers }) {
    this.app = app; this.terminals = terminals; this.registry = registry; this.backend = backend;
    this.browsers = browsers;
    this.sessions = new Map(); this.tokens = new Map(); this.server = null; this.endpoint = '';
    this.stoppedRuns = new Set();
    this.restoring = new Map();
    this.modelCatalog = new ModelCatalog(registry);
    this.directory = path.join(app.getPath('userData'), 'tmp', 'terminal-room');
    fs.mkdirSync(this.directory, { recursive: true });
    terminals.on('event', event => {
      if(event.type==='state'){
        const session=[...this.sessions.values()].find(item=>item.id===event.id);
        if(session){if(event.providerIssue)this.scheduleCapacityRetry(session);else {clearTimeout(session.capacityTimer);session.capacityTimer=null;session.capacityGeneration=(session.capacityGeneration||0)+1;}}
      }
      if (!['exit', 'disconnected'].includes(event.type)) return;
      for (const session of this.sessions.values()) if ((event.id === session.id || event.type === 'disconnected') && !session.closed) {
        session.closed = true; session.wake?.(); this.tokens.delete(session.token);
        if (session.configFile) fs.rmSync(session.configFile, { force: true });
        backend.request('terminal.exited', { threadId: session.threadId, turnId: session.turnId }).catch(() => {});
      }
    });
  }
  scheduleCapacityRetry(session) {
    if(session.capacityTimer||session.closed||session.paused||this.closing||session.completionReceived||this.stoppedRuns.has(session.packet.runId))return;
    if(session.capacityTurn!==session.turnId){session.capacityTurn=session.turnId;session.capacityAttempts=0;}
    const attempt=session.capacityAttempts||0,delay=[15000,30000,60000][attempt];
    if(!delay)return;
    const turnId=session.turnId,generation=session.capacityGeneration||0;
    session.capacityTimer=setTimeout(async()=>{
      session.capacityTimer=null;
      try{
        if(session.closed||session.paused||this.closing||session.turnId!==turnId||session.completionReceived||this.stoppedRuns.has(session.packet.runId))return;
        const lifecycle=await this.backend.request('terminal.lifecycle',{runId:session.packet.runId,threadId:session.threadId});
        if(!lifecycle.active||(session.capacityGeneration||0)!==generation||session.closed||session.paused||session.turnId!==turnId||this.closing||this.stoppedRuns.has(session.packet.runId))return;
        session.capacityAttempts=attempt+1;
        await this.terminals.request('write',{id:session.id,data:'모델 용량 오류로 중단된 현재 턴 '+turnId+'을 이어서 수행하세요. room_context로 현재 작업을 확인하고 이미 완료한 작업은 반복하지 마세요.\r'});
      }catch(error){console.error('모델 용량 오류 자동 재시도 실패:',error.message);}
    },delay);
    session.capacityTimer.unref();
    this.terminals.request('provider-issue',{id:session.id,message:'모델 용량 초과 · '+delay/1000+'초 후 자동 재시도 ('+(attempt+1)+'/3)'}).catch(()=>{});
  }
  async capabilities(forceModels = false) {
    const value = this.registry.list();
    const agents = value.agents.filter(agent => agent.installed && agent.enabled && supportedProviders.has(agent.id));
    const catalogs = await Promise.all(agents.map(agent => this.modelCatalog.load(agent, forceModels)));
    return { connected: agents.length > 0, account: null, requiresAuth: false, transport: 'pty', defaultProvider: value.defaultProvider,
      providers: agents.map((agent, index) => ({ id: agent.id, name: agent.name, ...this.registry.setupStatus(agent.id), modelSource: catalogs[index].source, modelsStale: catalogs[index].stale, modelWarning: catalogs[index].warning || null })),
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
        } else if (message.method === 'room/completionDelivered') {
          if (session.paused || this.stoppedRuns.has(session.packet.runId)) throw new Error('중단된 작업의 완료 보고는 처리하지 않습니다.');
          const completion = session.pendingCompletion;
          if (!completion || completion.delivering || completion.receipt !== message.params?.receipt || completion.turnId !== session.turnId) throw new Error('유효한 완료 응답 영수증이 아닙니다.');
          completion.delivering = true;
          const id = session.id || (await session.launch).id;
          await this.terminals.request('record', { id, turnId: completion.turnId, kind: 'result', text: completion.output });
          session.pendingCompletion = null;
          result = await this.backend.request('terminal.completionDelivered', { threadId: session.threadId, turnId: completion.turnId });
        } else if (message.method === 'ping') result = {};
        else if (message.method === 'tools/list') {
          result = { tools: [...session.tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
            { name: 'room_turn_complete', description: '현재 턴의 최종 결과를 전달합니다. room_context의 outputSchema가 있으면 그 JSON 결과를 문자열로 넣으세요. 호출 전 메시지를 처리하고 최종 결과를 CLI에도 출력하세요.', inputSchema: { type: 'object', properties: { turnId: { type: 'string' }, output: { type: 'string' } }, required: ['turnId', 'output'], additionalProperties: false } },
            { name: 'room_context', description: '현재 역할·작업·첨부 경로·완료 스키마와 turnId를 조회합니다. 반환된 protocolInstructions의 최신 진행 규칙을 따르세요.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] };
          result.tools.push({ name: 'room_next', description: '완료 보고 후 도착한 다음 작업을 한 번 확인합니다. idle이면 추가 도구 호출 없이 응답을 마치세요. 새 요청은 앱이 같은 CLI에 전달합니다.', inputSchema: { type: 'object', properties: { afterTurnId: { type: 'string' } }, required: ['afterTurnId'], additionalProperties: false } });
          if (session.packet.workerId === 'coordinator') result.tools.push({ name: 'room_continue', description: '작업 완료 후 사용자가 코디네이터 CLI에 직접 입력한 새 요청을 작업실에 접수합니다. 워커에게 지시하는 요청도 먼저 여기로 접수하세요. 접수 후 현재 응답을 마치면 앱이 새 작업 맥락을 전달합니다.', inputSchema: { type: 'object', properties: { body: { type: 'string' } }, required: ['body'], additionalProperties: false } });
        } else if (message.method === 'tools/call') {
          if (message.params?.name === 'room_context') {
            const lifecycle = await this.backend.request('terminal.lifecycle', { runId: session.packet.runId, threadId: session.threadId });
            if (!session.contextRecorded?.has(session.turnId)) {
              const text = (session.packet.input || []).filter(item => item.type === 'text' || typeof item.text === 'string').map(item => item.text).join('\n');
              const id = session.id || (await session.launch).id;
              await this.terminals.request('record', { id, turnId: session.turnId, kind: 'request', text });
              (session.contextRecorded ||= new Set()).add(session.turnId);
            }
            const context = lifecycle.active && !session.paused && !this.stoppedRuns.has(session.packet.runId) ? session.packet : { ...session.packet, input: [], outputSchema: null, idle: true, runStatus: lifecycle.runStatus, protocolInstructions: session.packet.workerId === 'coordinator' ? '이전 작업은 끝났거나 중단되었습니다. 사용자가 CLI에 직접 입력한 새 요청이 있으면 room_continue(body=새 요청)로 작업실에 접수하고 이번 응답을 마치세요. 이전 turnId로 완료 보고하거나 옛 작업을 재실행하지 마세요.' : '이전 턴은 끝났거나 중단되었습니다. 새 배정을 받기 전에는 이전 작업을 재실행하거나 완료 보고하지 마세요.' };
            result = { content: [{ type: 'text', text: JSON.stringify(context) }] };
          }
          else if (message.params?.name === 'room_continue') {
            if (session.packet.workerId !== 'coordinator') throw new Error('코디네이터만 후속 요청을 접수할 수 있습니다.');
            const lifecycle = await this.backend.request('terminal.lifecycle', { runId: session.packet.runId, threadId: session.threadId });
            if (lifecycle.active) throw new Error('코디네이터 작업이 진행 중입니다. 앱의 의견 입력으로 전달하세요.');
            session.awaitingNext = true;
            const clientOperationId = crypto.createHash('sha256').update(session.token + ':' + JSON.stringify(message.id)).digest('hex');
            const accepted = await this.backend.request('terminal.continue', { runId: session.packet.runId, threadId: session.threadId, body: message.params.arguments?.body, clientOperationId });
            result = { content: [{ type: 'text', text: JSON.stringify({ accepted: true, messageId: accepted.id, instruction: '새 요청을 작업실에 접수했습니다. 이번 응답을 마치세요. 앱이 새 작업 맥락을 전달합니다.' }) }] };
          }
          else if (message.params?.name === 'room_next') {
            const after = message.params.arguments?.afterTurnId;
            if (typeof after !== 'string') throw new Error('완료한 턴 ID가 필요합니다.');
            if (session.pendingCompletion) throw new Error('완료 응답 전달이 아직 확인되지 않았습니다.');
            if (session.packet.turnId === after && !session.closed) session.awaitingNext = true;
            result = { content: [{ type: 'text', text: JSON.stringify(session.closed || session.paused || this.stoppedRuns.has(session.packet.runId) ? { stopped: true, instruction:'현재 작업은 중단되었습니다. 작업을 계속하지 말고 CLI 입력 대기로 돌아가세요.' } : session.packet.turnId === after ? { idle: true, instruction: '이번 작업은 끝났습니다. 추가 MCP 호출 없이 응답을 마치고 CLI 입력 대기로 돌아가세요. 새 요청은 앱이 전달하므로 폴링하지 마세요.' } : session.packet) }] };
          }
          else {
            if (session.paused || this.stoppedRuns.has(session.packet.runId)) throw new Error('중단된 작업에는 메시지·배정·완료 보고를 전달할 수 없습니다.');
            const name = message.params?.name;
            if (name !== 'room_turn_complete' && !session.tools.some(tool => tool.name === name)) throw new Error('이 역할에 허용되지 않은 도구입니다.');
            const turnId = session.turnId;
            const value = await this.backend.request('terminal.tool', { threadId: session.threadId, turnId, tool: name, arguments: message.params.arguments || {} });
            if (session.paused || this.stoppedRuns.has(session.packet.runId) || session.turnId !== turnId) throw new Error('이미 중단되거나 교체된 턴입니다.');
            result = value.content ? value : { content: [{ type: 'text', text: JSON.stringify(value) }] };
            if (name === 'room_turn_complete' && value.prepared) {
              const receipt = crypto.randomBytes(24).toString('hex');
              session.pendingCompletion = { receipt, turnId, output: message.params.arguments.output };
              result._meta = { completionReceipt: receipt };
            }
          }
        } else throw new Error('지원하지 않는 MCP 요청입니다.');
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      } catch (error) {
        let message; try { message = JSON.parse(raw); } catch { message = {}; }
        const failure = message.method === 'tools/call' ? { result: { isError: true, content: [{ type: 'text', text: error.message }] } } : { error: { code: -32603, message: error.message } };
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id ?? null, ...failure }));
      }
    });
    await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(0, '127.0.0.1', resolve); });
    this.endpoint = 'http://127.0.0.1:' + this.server.address().port + '/bridge';
  }
  async handle(event) {
    try { await this.backend.request('terminal.resolve', { requestId: event.requestId, result: await this.command(event.action, event.params) }); }
    catch (error) { await this.backend.request('terminal.resolve', { requestId: event.requestId, error: error.message }); }
  }
  async restore(id, fallback = {}, sessionId = '') {
    if (this.closing) throw new Error('앱 종료 중에는 CLI를 복원할 수 없습니다.');
    if (this.restoring.has(id)) return this.restoring.get(id);
    const operation = (async () => {
      const list = await this.terminals.request('list');
      const related = new Set([id]);
      let size;
      do { size = related.size; for (const entry of list) if (related.has(entry.resumedFrom)) related.add(entry.id); } while (related.size !== size);
      const source = list.findLast(entry => related.has(entry.id));
      if (source && !source.exited) return source;
      const resumed = list.findLast(entry => related.has(entry.id) && !entry.exited);
      if (resumed) return resumed;
      const previous = [...this.sessions.values()].find(entry => related.has(entry.id));
      const nativeId = sessionId || (source && nativeSessionId(source));
      const runId = source?.runId || fallback.runId;
      const workerId = source?.workerId || fallback.workerId;
      if (!runId && !previous) return this.terminals.resume(id, this.registry, sessionId, fallback);
      if (!nativeId) throw new Error('작업실 CLI 대화 ID를 찾지 못했습니다. 저장된 대화 ID를 지정해 다시 연결하세요.');
      const packet = previous?.packet || await this.backend.request('terminal.restore', { runId, workerId });
      await this.command('turn', { ...packet, restoreOnly: true, restoreFrom: source?.id || id, nativeSessionId: nativeId });
      return (await this.terminals.request('list')).find(entry => entry.id === this.sessions.get(packet.threadId)?.id);
    })();
    this.restoring.set(id, operation);
    try { return await operation; } finally { this.restoring.delete(id); }
  }
  async command(action, packet) {
    if (this.closing && !['close', 'stop-run', 'interrupt'].includes(action)) throw new Error('앱 종료 중에는 새 작업을 실행할 수 없습니다.');
    if (action === 'close') { await this.closeSessions(); return {}; }
    if (action === 'resume-run') { this.stoppedRuns.delete(packet.runId); return {}; }
    if (action === 'stop-run') {
      this.stoppedRuns.add(packet.runId);
      const results = await Promise.allSettled([...this.sessions.values()].filter(session => session.packet.runId === packet.runId).map(session => this.interruptSession(session)));
      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length) throw new Error(failures.map(result => result.reason.message).join('\n'));
      return {};
    }
    const previous = this.sessions.get(packet.threadId);
    if (action === 'interrupt') {
      if (previous && (!packet.turnId || packet.turnId === previous.turnId)) await this.interruptSession(previous);
      return {};
    }
    if (action !== 'turn') throw new Error('지원하지 않는 터미널 명령입니다.');
    packet = { ...packet, protocolInstructions };
    const restoreOnly = packet.restoreOnly === true;
    if (this.stoppedRuns.has(packet.runId) && !restoreOnly) throw new Error('중단된 작업의 CLI는 실행하지 않습니다.');
    await this.listen();
    const provider = packet.provider || this.registry.list().defaultProvider;
    if (!supportedProviders.has(provider)) throw new Error('이 CLI는 터미널을 사용할 수 있지만 자동 MCP 주입 어댑터가 아직 없습니다: ' + provider);
    const browserUrl = packet.chromeDevtools || packet.agentBrowser ? await this.browsers.endpoint(packet) : null;
    if (browserUrl) packet.input = [...(packet.input || []), { type: 'text', text: '앱 내장 Chromium CDP 연결: ' + browserUrl + '. agent-browser는 --cdp ' + browserUrl + ' --session ' + packet.threadId + ' 인자를 항상 사용하세요. 외부 Chrome을 실행하거나 --auto-connect로 개인 브라우저에 연결하지 마세요. Chrome DevTools MCP와 같은 페이지에 연결되므로 두 도구를 동시에 조작하지 마세요.' }];
    const selection = JSON.stringify([provider, packet.model, packet.effort, !!packet.context7, !!packet.chromeDevtools, browserUrl]);
    if (previous && !previous.closed && previous.selection === selection) {
      if (restoreOnly) return { id: previous.id };
      await previous.interruption;
      clearTimeout(previous.capacityTimer);previous.capacityTimer=null;
      if (this.stoppedRuns.has(packet.runId)) throw new Error('중단된 작업입니다.');
      previous.paused = false; previous.interruptedTurnId = null; previous.pendingCompletion = null;
      previous.packet = packet; previous.turnId = packet.turnId;
      previous.tools = packet.dynamicTools || [];
      await this.terminals.request('continue',{id:previous.id || (await previous.launch).id});
      previous.completionReceived = false;previous.wake?.();
      if (previous.awaitingNext) {
        previous.awaitingNext = false;
        const id = previous.id || (await previous.launch).id;
        try {
          const prompt = 'room_context로 새 요청과 protocolInstructions를 확인하고 이어서 수행하세요.';
          if (provider === 'codex') {
            await this.terminals.request('write', { id, data: prompt + '\r' });
          } else {
            await this.terminals.request('write', { id, data: '\x1b[200~' + prompt + '\x1b[201~' });
            await new Promise(resolve => setTimeout(resolve, 100));
            if (previous.closed || this.stoppedRuns.has(packet.runId)) throw new Error('중단된 작업입니다.');
            await this.terminals.request('write', { id, data: '\r' });
          }
          if (previous.closed || this.stoppedRuns.has(packet.runId)) throw new Error('중단된 작업입니다.');
        } catch (error) { previous.awaitingNext = true; throw error; }
      }
      return { id: previous.id };
    }
    if (previous && !previous.closed) { previous.closed = true; previous.wake?.(); this.tokens.delete(previous.token); if(previous.configFile)fs.rmSync(previous.configFile,{force:true}); await this.terminals.request('terminate', { id: previous.id }); }
    const history = await this.terminals.request('list');
    const source = history.find(entry => entry.id === (packet.restoreFrom || previous?.id)) || history.findLast(entry => entry.runId === packet.runId && entry.workerId === packet.workerId && entry.provider === provider);
    const nativeId = packet.nativeSessionId || (source?.provider === provider ? nativeSessionId(source) : null);
    if (nativeId && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(nativeId)) throw new Error('저장된 CLI 대화 ID가 올바르지 않습니다.');
    if (source && source.provider === provider && !nativeId) throw new Error('기존 CLI 대화 ID를 찾지 못했습니다. CLI 보기에서 저장된 대화를 선택한 뒤 다시 전송해주세요.');
    if (source && !source.exited && source.id !== previous?.id) await this.terminals.request('terminate', { id: source.id });
    const session = { threadId: packet.threadId, turnId: packet.turnId, packet, tools: packet.dynamicTools || [], token: crypto.randomBytes(32).toString('hex'), selection, closed: false, mcpConnected: false, awaitingNext: restoreOnly };
    this.tokens.set(session.token, session);
    this.sessions.set(packet.threadId, session);
    const config = { command: process.execPath, args: [path.join(__dirname, 'room-mcp-stdio.cjs')], env: { ELECTRON_RUN_AS_NODE: '1' } };
    const args = [], env = { EMPTY_ROOM_MCP_ENDPOINT: this.endpoint, EMPTY_ROOM_MCP_TOKEN: session.token };
    if (browserUrl) { env.AGENT_BROWSER_CDP = browserUrl; env.EMPTY_ROOM_BROWSER_URL = browserUrl; }
    const prompt = 'empty-room-session:' + packet.threadId + '\nroom_context를 호출해 현재 요청과 protocolInstructions를 따르세요. 연결 실패 시 오류를 알리세요.';
    const explicitModel = packet.model && !packet.model.endsWith(':default') ? packet.model : null;
    const externalMcp = packet.context7 ? { context7: { type: 'http', url: 'https://mcp.context7.com/mcp' } } : {};
    if (packet.chromeDevtools) externalMcp['chrome-devtools'] = {
      command: process.platform === 'win32' ? 'cmd' : 'npx',
      args: [...(process.platform === 'win32' ? ['/c', 'npx'] : []), '--yes', 'chrome-devtools-mcp@1.11.0', '--browser-url', browserUrl, '--no-usage-statistics', '--no-performance-crux']
    };
    if (provider === 'codex') {
      args.push('-c', 'tui.disable_paste_burst=true');
      if (packet.context7) args.push('-c', 'mcp_servers.context7.url="https://mcp.context7.com/mcp"', '-c', 'mcp_servers.context7.startup_timeout_sec=30');
      if (packet.chromeDevtools) {
        for (const [key, value] of Object.entries(externalMcp['chrome-devtools'])) args.push('-c', 'mcp_servers.chrome-devtools.' + key + '=' + JSON.stringify(value));
        args.push('-c', 'mcp_servers.chrome-devtools.startup_timeout_sec=60');
      }
      for (const [key, value] of Object.entries(config)) {
        if (key === 'env') args.push('-c', 'mcp_servers.empty_room.env.ELECTRON_RUN_AS_NODE="1"');
        else args.push('-c', 'mcp_servers.empty_room.' + key + '=' + JSON.stringify(value));
      }
      args.push('-c','mcp_servers.empty_room.env_vars=["EMPTY_ROOM_MCP_ENDPOINT","EMPTY_ROOM_MCP_TOKEN"]');
      if (explicitModel) args.push('--model', explicitModel);
      if (packet.effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(packet.effort));
      if (nativeId) args.push('resume', nativeId);
      if (!restoreOnly) args.push(prompt);
    } else if (provider === 'claude') {
      const file=path.join(this.directory,session.threadId+'.claude.json');
      session.configFile = file;
      fs.writeFileSync(file,JSON.stringify({mcpServers:{...externalMcp,empty_room:{...config,env:{...config.env,...env}}}}),{mode:0o600});
      args.push('--mcp-config', file);
      if (explicitModel) args.push('--model', explicitModel);
      if (packet.effort) args.push('--effort', packet.effort);
      if (nativeId) args.push('--resume', nativeId);
      if (!restoreOnly) args.push(prompt);
    } else {
      const file = path.join(this.directory, session.threadId + '.gemini.json');
      session.configFile = file;
      fs.writeFileSync(file, JSON.stringify({ mcpServers: { ...(packet.context7 ? { context7: { httpUrl: 'https://mcp.context7.com/mcp' } } : {}), ...(packet.chromeDevtools ? { 'chrome-devtools': externalMcp['chrome-devtools'] } : {}), empty_room: {...config,env:{...config.env,...env}} } }), { mode: 0o600 });
      env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH = file;
      if (explicitModel) args.push('--model', explicitModel);
      if (nativeId) args.push('--resume', nativeId);
      if (!restoreOnly) args.push('--prompt-interactive', prompt);
    }
    try {
      if (this.closing) throw new Error('앱 종료 중에는 CLI를 실행할 수 없습니다.');
      session.launch = Promise.resolve(this.terminals.create({ cwd: packet.cwd, provider }, this.registry, { args, env, name: packet.role || provider, runId: packet.runId, workerId: packet.workerId, sessionMarker:packet.threadId, nativeSessionId:nativeId, resumedFrom:source?.id }));
      const info = await session.launch;
      session.id = info.id;
      await this.backend.request('terminal.state', { threadId: session.threadId, state: session.closed ? 'stopped' : session.mcpConnected ? 'ready' : 'connecting', terminalSessionId: info.id });
      if (session.closed) { await this.terminateSession(session); throw new Error('종료된 CLI입니다.'); }
      if (this.stoppedRuns.has(packet.runId) && !restoreOnly) await this.interruptSession(session);
      return { id: info.id };
    } catch (error) { session.closed = true; this.tokens.delete(session.token); if(session.configFile)fs.rmSync(session.configFile,{force:true}); throw error; }
  }
  status() { return { servers: [...this.sessions.values()].filter(session => !session.closed).map(session => ({ name: (session.packet.role || session.packet.provider) + ' · empty-room MCP', tools: session.tools.length + 3, status: session.mcpConnected ? 'CLI MCP 연결됨' : 'CLI MCP 초기화 대기' })) }; }
  async interruptSession(session) {
    clearTimeout(session.capacityTimer);session.capacityTimer=null;
    if (session.closed) return;
    session.paused = true; session.awaitingNext = true; session.pendingCompletion = null; session.wake?.();
    if (session.interruptedTurnId === session.turnId) return session.interruption;
    session.interruptedTurnId = session.turnId;
    session.interruption = (async()=>{
      const info = session.launch ? await session.launch.catch(()=>null) : null;
      const id = session.id || info?.id;
      if (id && !session.closed) {
        await this.terminals.request('interrupt',{id});
        await this.backend.request('terminal.state',{threadId:session.threadId,state:'stopped',terminalSessionId:id});
      }
    })();
    try { await session.interruption; }
    catch(error) { session.interruptedTurnId = null; session.interruption = null; throw error; }
  }
  async terminateSession(session) {
    if (session.terminated) return;
    session.closed = true; session.wake?.(); this.tokens.delete(session.token);
    const info = session.launch ? await session.launch.catch(() => null) : null;
    const id = session.id || info?.id;
    if (id) {
      await this.terminals.request('terminate', { id });
      await this.backend.request('terminal.state', { threadId: session.threadId, state: 'stopped', terminalSessionId: id });
    }
    session.terminated = true;
    if (session.configFile) fs.rmSync(session.configFile, { force: true });
  }
  async closeSessions() {
    await Promise.all([...this.sessions.values()].map(session => this.terminateSession(session)));
  }
  async close({ terminate = true } = {}) {
    this.closing = true;
    for(const session of this.sessions.values()){clearTimeout(session.capacityTimer);session.capacityTimer=null;}
    await this.modelCatalog.close();
    try {
      if (terminate) await this.closeSessions();
      else {
        for (const session of this.sessions.values()) { session.closed = true; session.wake?.(); }
        this.tokens.clear();
        await Promise.allSettled([...this.sessions.values()].map(session => session.launch));
      }
    } finally {
      if (this.server) {
        const closing = new Promise(resolve => this.server.close(resolve));
        this.server.closeAllConnections(); await closing;
      }
      for (const session of this.sessions.values()) if (session.configFile) fs.rmSync(session.configFile, { force: true });
    }
  }
}
module.exports = { TerminalOrchestrator, supportedProviders };
