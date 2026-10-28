const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {killOwnedProcessTree}=require('../app/src/main/owned-process-tree.cjs');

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
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await Promise.all([page.waitForURL('**/index.html'),page.locator('#legacy-open').click()]);
    await page.waitForFunction(() => document.getElementById('backend-state')?.textContent === '작업실 준비됨', null, { timeout: 20000 });
    await app.evaluate(({ dialog }, project) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] }); }, data);
    await page.locator('#choose-project').click();
    await page.locator('#prompt').fill('두 에이전트가 서로 메시지를 전달하는 데모');
    // Demo is an internal fixture flag, not an exposed user control.
    await page.locator('#demo').evaluate(input=>{input.checked=true;});
    await page.locator('#start').click();
    await page.waitForFunction(() => document.getElementById('run-status')?.textContent === '데모 · 완료', null, { timeout: 15000 });
    assert.equal(await page.locator('#agents .room-worker-row:not(.is-unassigned)').count(), 2);
    const runs=await page.evaluate(()=>window.room.request('run.list'));
    assert.equal(runs.length,1);assert.equal(runs[0].workers.length,2);
    assert.ok(runs[0].messages.some(message=>message.from==='worker-1'&&message.to==='worker-2'));
    assert.match(runs[0].summary,/데모 완료/);
    await page.screenshot({ path: path.join(root, 'test-results/mvp.png'), fullPage: true });
    assert.deepEqual(errors, []);
    console.log('Packaged legacy regression: bundled backend, UI start with internal demo fixture, two worker cards, persisted peer messages/outcome, renderer errors checked. No model inference or CLI authentication.');
    await page.locator('#home-link').click();
    assert.equal(await page.locator('#home-view').isVisible(),true);
  } finally {
    let timer;
    await Promise.race([app.close(),new Promise((resolve,reject)=>{timer=setTimeout(()=>killOwnedProcessTree(app.process().pid).then(resolve,reject),8000);})]).finally(()=>clearTimeout(timer));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
