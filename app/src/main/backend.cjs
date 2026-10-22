const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const readline = require('node:readline');
const { killOwnedProcessTree } = require('./owned-process-tree.cjs');

class Backend extends EventEmitter {
  constructor(app) {
    super();
    this.app = app;
    this.pending = new Map();
    this.nextId = 1;
    this.ready = false;
    this.closing = false;
  }

  async start() {
    const directory = this.app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../../resources');
    const executable = path.join(directory, 'backend/empty-room-api', process.platform === 'win32' ? 'empty-room-api.exe' : 'empty-room-api');
    const bundled = this.app.isPackaged && fs.existsSync(executable);
    if (this.app.isPackaged && !bundled) throw new Error('동봉된 Python 백엔드를 찾을 수 없습니다.');
    const api = path.resolve(__dirname, '../../..', 'api');
    const command = bundled ? executable : (process.env.EMPTY_ROOM_PYTHON || 'python');
    const args = bundled ? [] : ['-u', '-m', 'apps.main'];
    args.push('--data-dir', path.join(this.app.getPath('userData'), 'runtime'));
    this.child = spawn(command, args, { cwd: bundled ? path.dirname(executable) : api, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = readline.createInterface({ input: this.child.stdout });
    let stderr = '';
    this.child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-3000); });
    this.child.on('error', error => this.fail(error));
    this.child.on('exit', () => {
      this.ready = false;
      this.fail(new Error(this.closing ? '앱이 종료되었습니다.' : '백엔드가 종료되었습니다. ' + stderr));
      this.emit('event', { type: 'runtime.disconnected', message: '백엔드 연결이 종료되었습니다. 앱을 다시 열어주세요.' });
    });
    this.child.stdin.on('error', error => this.fail(error));
    lines.on('line', line => {
      try {
        const message = JSON.parse(line);
        if (message.event) {
          if (message.event.type === 'runtime.ready') { this.ready = true; this.emit('ready'); }
          this.emit('event', message.event);
        } else {
          const request = this.pending.get(message.id);
          if (request) {
            clearTimeout(request.timer); this.pending.delete(message.id);
            if (message.error) request.reject(new Error(message.error.message));
            else request.resolve(message.result);
          }
        }
      } catch (error) { this.fail(error); }
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error('백엔드 준비 시간이 초과되었습니다.')); }, 20000);
      const onReady = () => { cleanup(); resolve(); };
      const onFailure = error => { cleanup(); reject(error); };
      const cleanup = () => { clearTimeout(timer); this.off('ready', onReady); this.off('failure', onFailure); };
      this.once('ready', onReady); this.once('failure', onFailure);
    });
    return { bundled };
  }

  fail(error) {
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    this.pending.clear(); this.emit('failure', error);
  }

  request(method, params = {}) {
    if (!this.ready || this.closing) return Promise.reject(new Error('백엔드가 준비되지 않았습니다.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('요청 응답 시간이 초과되었습니다.')); }, 65000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }

  async close() {
    this.closing = true;
    const child = this.child;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise(resolve => {
      const done = () => { clearTimeout(timer); child.off('exit', done); resolve(); };
      const timer = setTimeout(done, 7000);
      child.once('exit', done);
      try {
        if (child.stdin.writable) child.stdin.end(JSON.stringify({ id: 0, method: 'runtime.shutdown', params: {} }) + '\n');
        else done();
      } catch { done(); }
    });
    if (child.exitCode === null && child.signalCode === null) await killOwnedProcessTree(child.pid);
  }
}
module.exports = { Backend };
