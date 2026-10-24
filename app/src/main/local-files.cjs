const fs = require('node:fs');
const path = require('node:path');

function containedFile(directory, file) {
  const root = fs.realpathSync(directory);
  const resolved = fs.realpathSync(file);
  const relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;
  return resolved;
}

module.exports = { containedFile };
