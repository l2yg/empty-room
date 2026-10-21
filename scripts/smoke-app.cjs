const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = path.resolve(__dirname, '..');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-room-ui-'));
  const executablePath = path.join(root, 'dist/win-unpacked/empty-room.exe');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath, args: ['--user-data-dir=' + data], env, timeout: 30000 });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => document.getElementById('backend-state')?.textContent === '작업실 준비됨', { timeout: 20000 });
    await app.evaluate(({ dialog }, project) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] }); }, data);
    await page.locator('#choose-project').click();
    await page.locator('#prompt').fill('두 에이전트가 서로 메시지를 전달하는 데모');
    await page.locator('#demo').check();
    await page.locator('#start').click();
    await page.waitForFunction(() => document.getElementById('run-status')?.textContent === 'DEMO · 완료', { timeout: 15000 });
    assert.equal(await page.locator('.agent-card').count(), 2);
    assert.match(await page.locator('#messages').innerText(), /worker-1 → worker-2/);
    assert.match(await page.locator('#result').innerText(), /데모 완료/);
    const cli = await page.locator('#cli-path').inputValue();
    if (cli) {
      await page.locator('#connect').click();
      await page.waitForFunction(() => document.getElementById('cli-state').textContent !== 'CLI 연결하기', { timeout: 60000 });
      assert.match(await page.locator('#cli-state').innerText(), /Codex 연결됨|로그인 필요/);
    }
    await page.screenshot({ path: path.join(root, 'test-results/mvp.png'), fullPage: true });
    assert.deepEqual(errors, []);
    console.log('Packaged Electron + bundled Python: ready, demo, peer messages, outcome, CLI handshake, renderer errors checked.');
    await page.locator('#new-run').click();
    assert.equal(await page.locator('.agent-card').count(), 0);
  } finally {
    await app.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
