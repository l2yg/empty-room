const methods = new Set(['runtime.handshake', 'cli.connect', 'cli.status', 'cli.setup-status', 'cli.login', 'mcp.status', 'mcp.reload', 'run.start', 'run.configure', 'run.list', 'run.get', 'run.stop', 'run.message', 'approval.resolve']);
const terminalActions = new Set(['list', 'attach', 'detach', 'write', 'resize', 'close', 'ack', 'resume']);
const workspaceMethods=new Set(['workspace.snapshot','workspace.agent.save','workspace.conversation.create','workspace.conversation.get','workspace.conversation.update','workspace.message.send','workspace.message.react','workspace.search','workspace.provider.status','workspace.provider.login','workspace.execution.stop','workspace.approval.resolve']);
for(const method of ['workspace.open','workspace.legacy.open','workspace.link.open'])workspaceMethods.add(method);
for(const action of ['delete','restore'])workspaceMethods.add('workspace.agent.'+action);
workspaceMethods.add('workspace.library');
workspaceMethods.add('workspace.message.retry');
for(const method of ['workspace.template.list','workspace.template.save','workspace.template.delete','workspace.template.export','workspace.template.import','workspace.template.download','workspace.template.builtins'])workspaceMethods.add(method);
for(const action of ['list','get','history','save','delete','search','proposals','proposal','resolve'])workspaceMethods.add('workspace.document.'+action);
workspaceMethods.add('workspace.approval.list');
workspaceMethods.add('workspace.approval.open');
for(const method of ['workspace.routine.list','workspace.routine.save','workspace.routine.run','workspace.routine.delete'])workspaceMethods.add(method);
for(const method of ['workspace.skill.list','workspace.skill.save','workspace.skill.delete'])workspaceMethods.add(method);
for(const method of ['workspace.proposal.list','workspace.proposal.resolve'])workspaceMethods.add(method);
for(const method of ['workspace.memory.search','workspace.memory.read','workspace.memory.remember','workspace.memory.forget'])workspaceMethods.add(method);
workspaceMethods.add('workspace.execution.list');
workspaceMethods.add('workspace.provider.models');
workspaceMethods.add('workspace.migration.status');
for(const method of ['workspace.mcp.list','workspace.mcp.login','workspace.mcp.reload'])workspaceMethods.add(method);

function validateMethod(method) {
  if (!methods.has(method)&&!workspaceMethods.has(method)) throw new Error('허용되지 않은 메서드입니다.');
}

function validateTerminalRequest(action, params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('터미널 요청을 확인해주세요.');
  if (action === 'create') return;
  if (!terminalActions.has(action)) throw new Error('허용되지 않은 터미널 요청입니다.');
  if (action !== 'list' && (typeof params.id !== 'string' || params.id.length > 80)) throw new Error('터미널 ID를 확인해주세요.');
  if (action === 'write' && (typeof params.data !== 'string' || params.data.length > 1048576)) throw new Error('터미널 입력이 너무 큽니다.');
  if (action === 'ack' && (!Number.isSafeInteger(params.sequence) || params.sequence < 0)) throw new Error('터미널 출력 순서를 확인해주세요.');
  if (action === 'resize' && (![params.cols, params.rows].every(Number.isInteger) || params.cols < 2 || params.cols > 500 || params.rows < 1 || params.rows > 300)) throw new Error('터미널 크기를 확인해주세요.');
}

function externalUrl(raw, hosts, message) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username || url.password) throw new Error(message);
  return url.href;
}

module.exports = { validateMethod, validateTerminalRequest, externalUrl };
