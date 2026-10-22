# empty-room

어두운 작업실에 에이전트들이 모여 함께 일하는 Electron MVP입니다.

## 바로 실행

Windows x64 빌드가 있는 경우 `dist/win-unpacked/empty-room.exe`를 실행합니다. 같은 폴더의 `resources`와 DLL을 함께 유지하세요. Python 백엔드와 런타임이 포함되어 있어 Python 설치가 필요하지 않습니다.

1. **연결 확인**을 눌러 자동으로 찾은 Codex CLI에 연결합니다. 찾지 못하면 실행 파일을 직접 선택합니다.
2. 로그인 상태를 확인합니다. 필요하면 **ChatGPT 로그인**을 누르고 브라우저 인증 후 **상태 새로고침**을 누릅니다.
3. **프로젝트 폴더 선택** → 요청 입력 → 모델·최대 워커 수 선택 → **작업실 열기** 순서로 진행합니다.
4. 기본은 읽기 전용입니다. 실제 소스 수정을 맡길 때만 **파일 수정 허용**을 켭니다.
5. 워커 카드, 작업실 대화, 승인·질문, 최종 결과를 확인합니다. 실행 중 수신자를 선택해 추가 지시를 보내거나 **전체 중단**할 수 있습니다.

로그인 없이 화면 흐름부터 보려면 프로젝트를 고르고 **데모**를 켜세요. 데모는 미리 정한 메시지 흐름이며 모델 호출·프로젝트 조사를 수행하지 않습니다.

첫 실제 요청 예시:

```text
두 조사 에이전트를 배정해줘. 하나는 프로젝트 구조를, 다른 하나는 실행 방법을 조사하고
room_send로 서로 결과를 공유한 뒤 종합해줘. 파일은 수정하지 마.
```

## 개발 및 패키징

Node.js 22.12 이상, Python 3.12 이상을 사용합니다. 현재 확인한 환경은 Node 24.13.0·Python 3.12.9·Windows x64입니다.

```powershell
npm ci
npm start
```

개발용 `npm start`는 Python으로 `api/apps/main.py`를 실행합니다. 동봉 백엔드는 패키징된 앱에서 사용합니다. 다른 Python을 쓰려면 `EMPTY_ROOM_PYTHON`에 실행 경로를 지정합니다. Python 실행 의존성은 없으며, 개발 실행에는 PyInstaller 설치나 패키징이 필요하지 않습니다. 최초 설치 후에는 저장소 루트에서 `npm start`만 실행하면 됩니다.

```powershell
python -m pip install pyinstaller==6.21.0
npm run package
```

Python 실행물 생성 → Electron 패키징 순으로 실행되며 산출물은 `dist/win-unpacked/`입니다. 이 폴더 전체가 실행 배포 단위입니다. CLI 자체는 동봉하지 않으며 설치된 Codex 또는 VS Code 확장의 `codex.exe`를 사용합니다.

## 테스트

```powershell
npm test
npm run test:app
python scripts/smoke-cli.py --cli "C:\경로\codex.exe"
```

`npm test`는 외부 모델 없이 정책·중단·메시지·복구를 확인합니다. `test:app`은 패키징된 앱이 필요하며 데모·동봉 백엔드·CLI 연결을 확인합니다. 마지막 명령은 **실제 로그인과 모델 사용량을 소비하는** 읽기 전용 워커 두 명의 통합 테스트입니다.

## MVP 범위

- Codex 수동 오케스트레이션, 워커 최대 4명, 계획 재생성 최대 1회, 필수 수정 최대 2회.
- `room_send`·`room_inbox` 도구로 같은 실행의 에이전트끼리 소통.
- SQLite에 설정·실행 기록 저장. 비정상 종료된 실행은 중단으로 복구하며 자동 재실행하지 않음.
- 자동 오케스트레이션 진입·동적 신규 워커·파일 소유권 이전·PTY 화면·worktree·PiP·WebGL은 현재 미지원.
- 공유 프로젝트의 파일 소유권은 계획 검사·프롬프트·파일 변경 이벤트로 관리합니다. 임의 셸의 모든 쓰기를 파일 단위로 격리하는 보안 경계는 아닙니다.
- 앱 자체 API 키 입력은 없으며 인증은 Codex CLI가 관리합니다. 실행 기록은 Electron 사용자 데이터의 `runtime/room.sqlite3`에 저장됩니다.

상세 문서는 [지식 번들](docs/index.md)과 [MVP 실행 안내](docs/3000_구현/3002_MVP_실행_안내.md)를 참고하세요.

