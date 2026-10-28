import json
import sqlite3
import tempfile
import time
from pathlib import Path


directory = Path(tempfile.mkdtemp(prefix="empty-room-redesign-legacy-"))
runtime = directory / "runtime"
runtime.mkdir()
now = time.time()
run = {"id": "legacy-preview", "projectRoot": str(directory), "prompt": "이전 작업 기록 이관 검증", "provider": "codex", "model": "", "effort": None, "maxWorkers": 2,
       "status": "completed", "sequence": 2, "createdAt": now-3600, "updatedAt": now-3500,
       "workers": [{"id": "worker-1", "role": "기록 조사", "provider": "codex", "model": "", "effort": None, "kind": "implementation", "power": "off", "status": "completed", "ownedFiles": [], "spec": "이전 기록을 조사합니다.", "output": "보존할 검증 문구: 푸른 별 825"},
                   {"id": "worker-2", "role": "기록 검증", "provider": "gemini", "model": "saved-gemini-model", "effort": "low", "kind": "review", "power": "off", "status": "completed", "ownedFiles": [], "spec": "기록을 읽고 검증합니다.", "output": "원본 기록 유지 확인"}],
       "messages": [{"id": "legacy-mail", "from": "worker-1", "to": "coordinator", "body": "보존할 검증 문구: 푸른 별 825", "createdAt": now-3550}],
       "summary": "이전 결과의 검증 문구는 푸른 별 825입니다.", "error": None, "approvals": [], "attachments": []}
settings = {"projectRoot": str(directory), "model": "", "effort": "high", "maxWorkers": 2,
            "workerConfigs": [{"mode": "manual", "provider": "codex", "model": "saved-codex-model", "effort": "high"}, {"mode": "auto", "provider": "gemini", "model": "saved-gemini-model", "effort": "low"}]}
with sqlite3.connect(runtime / "room.sqlite3") as db:
    db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY,data TEXT NOT NULL)")
    db.execute("CREATE TABLE settings (id INTEGER PRIMARY KEY,data TEXT NOT NULL)")
    db.execute("INSERT INTO runs VALUES (?,?)", (run["id"], json.dumps(run, ensure_ascii=False)))
    db.execute("INSERT INTO settings VALUES (1,?)", (json.dumps(settings, ensure_ascii=False),))
print(directory)
