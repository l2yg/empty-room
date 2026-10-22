const { execFile } = require('node:child_process');

function killOwnedProcessTree(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return Promise.reject(new Error('종료할 소유 프로세스 ID가 올바르지 않습니다.'));
  if (process.platform !== 'win32') {
    try { process.kill(pid, 'SIGKILL'); return Promise.resolve(); }
    catch (error) { return error.code === 'ESRCH' ? Promise.resolve() : Promise.reject(error); }
  }
  return new Promise((resolve, reject) => {
    execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, error => {
      if (error) {
        try { process.kill(pid, 0); }
        catch (state) { if (state.code === 'ESRCH') { resolve(); return; } }
        reject(new Error('앱 소유 프로세스 트리를 종료하지 못했습니다. PID: ' + pid));
      }
      else resolve();
    });
  });
}

module.exports = { killOwnedProcessTree };
