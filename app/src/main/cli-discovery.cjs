const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function findCodex() {
  const candidates = [];
  if (process.env.EMPTY_ROOM_CODEX) candidates.push(process.env.EMPTY_ROOM_CODEX);
  for (const directory of (process.env.PATH || '').split(path.delimiter)) candidates.push(path.join(directory, process.platform === 'win32' ? 'codex.exe' : 'codex'));
  for (const folder of ['.vscode/extensions', '.cursor/extensions']) {
    const root = path.join(os.homedir(), folder);
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root).filter(name => name.startsWith('openai.chatgpt-')).sort().reverse()) {
      const bins = path.join(root, entry, 'bin');
      if (!fs.existsSync(bins)) continue;
      for (const platform of fs.readdirSync(bins)) candidates.push(path.join(bins, platform, process.platform === 'win32' ? 'codex.exe' : 'codex'));
    }
  }
  return candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) || '';
}

module.exports = { findCodex };
