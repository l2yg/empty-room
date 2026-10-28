import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { existsSync } from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localPython = path.join(root, 'api/.venv-build', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = process.env.EMPTY_ROOM_PYTHON || (existsSync(localPython) ? localPython : 'python');
const result = spawnSync(python, [
  '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--name', 'empty-room-api',
  '--distpath', path.join(root, 'app/resources/backend'),
  '--workpath', path.join(root, 'api/build'), '--specpath', path.join(root, 'api'),
  '--paths', path.join(root, 'api'), path.join(root, 'api/apps/main.py'),
], { cwd: root, stdio: 'inherit', windowsHide: true });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
