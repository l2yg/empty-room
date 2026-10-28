// Request bookkeeping shared by process transports; wire formats stay with callers.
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
      const entry = { resolve: finish(resolve), reject: finish(reject) };
      entry.timer = setTimeout(() => entry.reject(Object.assign(new Error(timeoutMessage), { code: 'REQUEST_TIMEOUT' })), timeout);
      this.pending.set(id, entry);
      try { send(error => { if (error) entry.reject(error); }); }
      catch (error) { entry.reject(error); }
    });
  }

  resolve(id, value) { this.pending.get(id)?.resolve(value); }
  reject(id, error) { this.pending.get(id)?.reject(error); }
  fail(error) {
    for (const entry of this.pending.values()) entry.reject(error);
  }
}

module.exports = { PendingRequests };
