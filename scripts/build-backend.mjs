import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { existsSync } from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localPython = path.join(root, 'api/.venv-build', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = process.env.EMPTY_ROOM_PYTHON || (existsSync(localPython) ? localPython : 'python');
const dependencies = spawnSync(python, ['-c', 'from holidays import country_holidays, list_supported_countries; import tzdata; import openpyxl; import defusedxml; from pypdf import PdfReader, apply_configuration'], { cwd: root, stdio: 'inherit', windowsHide: true, timeout: 30000 });
if (dependencies.error || dependencies.status !== 0) {
  console.error('백엔드 빌드 환경에 holidays·tzdata·openpyxl·defusedxml·pypdf가 필요합니다. 배포 문서의 의존성 준비 절차를 확인하세요.');
  process.exit(dependencies.status || 1);
}
const result = spawnSync(python, [
  '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--name', 'empty-room-api',
  '--collect-all', 'holidays', '--collect-all', 'tzdata',
  '--collect-all', 'openpyxl', '--collect-all', 'defusedxml',
  '--collect-all', 'pypdf',
  '--distpath', path.join(root, 'app/resources/backend'),
  '--workpath', path.join(root, 'api/build'), '--specpath', path.join(root, 'api'),
  '--paths', path.join(root, 'api'), path.join(root, 'api/apps/main.py'),
], { cwd: root, stdio: 'inherit', windowsHide: true });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
