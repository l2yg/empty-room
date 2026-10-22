const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function prefix(file) {
  const descriptor = fs.openSync(file, 'r');
  try { const buffer = Buffer.alloc(262144); return buffer.subarray(0, fs.readSync(descriptor, buffer, 0, buffer.length, 0)).toString('utf8'); }
  finally { fs.closeSync(descriptor); }
}
function nativeSessionId(session) {
  if (session.nativeSessionId) return session.nativeSessionId;
  if (!session.sessionMarker || !session.createdAt) return null;
  const marker = 'empty-room-session:' + session.sessionMarker;
  const files = [];
  try {
    if (session.provider === 'codex') {
      const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
      for (const offset of [-86400000, 0, 86400000]) {
        const date = new Date(session.createdAt + offset).toISOString().slice(0, 10).split('-');
        const directory = path.join(root, ...date);
        if (fs.existsSync(directory)) for (const entry of fs.readdirSync(directory)) if (/^rollout-.*\.jsonl$/.test(entry)) files.push(path.join(directory, entry));
      }
    } else if (session.provider === 'gemini') {
      const root = path.join(os.homedir(), '.gemini', 'tmp');
      if (fs.existsSync(root)) for (const project of fs.readdirSync(root, { withFileTypes: true })) {
        if (!project.isDirectory()) continue;
        const directory = path.join(root, project.name, 'chats');
        if (fs.existsSync(directory)) for (const entry of fs.readdirSync(directory)) if (/^session-.*\.json$/.test(entry)) files.push(path.join(directory, entry));
      }
    }
    const candidates = files.map(file => ({ file, modified: fs.statSync(file).mtimeMs })).filter(item => item.modified >= session.createdAt - 60000).sort((a,b) => b.modified-a.modified).slice(0,200);
    for (const { file } of candidates) {
      try {
        const text = prefix(file);
        if (!text.includes(marker)) continue;
        const id = session.provider === 'codex' ? JSON.parse(text.split('\n')[0]).payload?.id : text.match(/"sessionId"\s*:\s*"([0-9a-f-]+)"/i)?.[1];
        if (typeof id === 'string' && uuid.test(id)) return id;
      } catch {}
    }
  } catch {}
  return null;
}
module.exports = { nativeSessionId };
