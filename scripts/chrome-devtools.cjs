const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const electron = require('electron');
const { EmbeddedBrowsers } = require('../app/src/main/embedded-browser.cjs');

let browsers, tool, closing = false;
async function close(code = 0) {
  if (closing) return;
  closing = true;
  tool?.kill();
  try { await browsers?.close(); }
  catch (error) { process.stderr.write(error.message + '\n'); code = 1; }
  process.exit(code);
}
async function start() {
  let url = process.env.EMPTY_ROOM_BROWSER_URL;
  if (!url) {
    browsers = new EmbeddedBrowsers({
      isPackaged: false,
      getAppPath: () => path.resolve(__dirname, '../app'),
      getPath: () => path.join(os.tmpdir(), 'empty-room-browser-tools')
    }, { executable: electron });
    url = await browsers.endpoint({ threadId: 'project-cli', runId: 'project-cli', role: '프로젝트 브라우저' });
  }
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.username || endpoint.password || endpoint.pathname !== '/') throw new Error('앱 내장 브라우저의 로컬 CDP 주소가 필요합니다.');
  const bin = path.join(path.dirname(require.resolve('chrome-devtools-mcp')), 'bin', 'chrome-devtools-mcp.js');
  tool = spawn(process.execPath, [bin, '--browser-url', url, '--no-usage-statistics', '--no-performance-crux'], { stdio: 'inherit', windowsHide: true });
  tool.on('error', error => { process.stderr.write(error.message + '\n'); close(1); });
  tool.on('exit', code => close(code ?? 1));
}
process.on('SIGINT', () => close());
process.on('SIGTERM', () => close());
start().catch(error => { process.stderr.write(error.message + '\n'); close(1); });
