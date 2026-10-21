import { createRequire } from 'node:module';
import { mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'app/package.json'));
const target = path.join(root, 'app/resources/terminal');
await mkdir(target, { recursive: true });
for (const [dependency, files] of [
  ['@xterm/xterm', [['lib/xterm.js', 'xterm.js'], ['css/xterm.css', 'xterm.css'], ['LICENSE', 'xterm-LICENSE']]],
  ['@xterm/addon-fit', [['lib/addon-fit.js', 'addon-fit.js'], ['LICENSE', 'addon-fit-LICENSE']]]
]) {
  const directory = path.dirname(path.dirname(require.resolve(dependency)));
  for (const [source, destination] of files) await copyFile(path.join(directory, source), path.join(target, destination));
}
