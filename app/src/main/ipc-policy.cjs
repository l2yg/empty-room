const methods = new Set(['runtime.handshake', 'cli.connect', 'cli.status', 'cli.setup-status', 'cli.login', 'mcp.status', 'mcp.reload', 'run.start', 'run.configure', 'run.list', 'run.get', 'run.stop', 'run.message', 'approval.resolve']);
const terminalActions = new Set(['list', 'attach', 'detach', 'write', 'resize', 'close', 'ack', 'resume']);

function validateMethod(method) {
  if (!methods.has(method)) throw new Error('허용되지 않은 메서드입니다.');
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
