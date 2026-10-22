const { spawn } = require('node:child_process');
const path = require('node:path');

const url = process.env.EMPTY_ROOM_BROWSER_URL || process.env.AGENT_BROWSER_CDP;
if (!url) {
  process.stderr.write('앱이 시작한 CLI 세션에서 실행하거나 EMPTY_ROOM_BROWSER_URL에 앱 내장 브라우저의 CDP 주소를 지정하세요. 외부 Chrome은 자동 실행하지 않습니다.\n');
  process.exitCode = 1;
} else {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.username || endpoint.password || endpoint.pathname !== '/') throw new Error('앱 내장 브라우저의 로컬 CDP 주소가 필요합니다.');
  const bin = path.join(path.dirname(require.resolve('agent-browser/package.json')), 'bin', 'agent-browser.js');
  const args = process.argv.slice(2);
  if (args.some(value => value === '--cdp' || value.startsWith('--cdp=') || value === '--auto-connect' || value === '--executable-path' || value.startsWith('--executable-path='))) throw new Error('브라우저 연결은 앱에서 관리합니다.');
  const child = spawn(process.execPath, [bin, '--cdp', url, ...args], { stdio: 'inherit', windowsHide: true });
  child.on('error', error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
}
