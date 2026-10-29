// Request bookkeeping shared by process transports; wire formats stay with callers.
const { performance } = require('node:perf_hooks');

class PendingRequests {
  constructor() { this.pending = new Map(); }

  create(id, timeout, timeoutMessage, send) {
    return new Promise((resolve, reject) => {
      const finish = callback => value => {
        if (this.pending.get(id) !== entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(id);
        callback(value);
      };
      const delay=Number(timeout);
      const entry = { resolve: finish(resolve), reject: finish(reject), timeoutMessage, remaining:!Number.isFinite(delay)||delay<1||delay>2147483647?1:Math.trunc(delay), holds:new Set() };
      this.pending.set(id, entry);
      this.arm(entry);
      try { send(error => { if (error) entry.reject(error); }); }
      catch (error) { entry.reject(error); }
    });
  }

  arm(entry) {
    entry.deadline=performance.now()+entry.remaining;
    entry.timer=setTimeout(()=>entry.reject(Object.assign(new Error(entry.timeoutMessage),{code:'REQUEST_TIMEOUT'})),entry.remaining);
  }

  pause(id, token) {
    const entry=this.pending.get(id);if(!entry)return false;
    if(entry.holds.has(token))return true;
    if(!entry.holds.size){
      entry.remaining=Math.max(0,entry.deadline-performance.now());
      if(!entry.remaining){entry.reject(Object.assign(new Error(entry.timeoutMessage),{code:'REQUEST_TIMEOUT'}));return false;}
      clearTimeout(entry.timer);
    }
    entry.holds.add(token);return true;
  }

  resume(id, token) {
    const entry=this.pending.get(id);if(!entry||!entry.holds.delete(token))return false;
    if(!entry.holds.size)this.arm(entry);
    return true;
  }

  resolve(id, value) { this.pending.get(id)?.resolve(value); }
  reject(id, error) { this.pending.get(id)?.reject(error); }
  fail(error) {
    for (const entry of this.pending.values()) entry.reject(error);
  }
}

module.exports = { PendingRequests };
