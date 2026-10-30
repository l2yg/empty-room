import json
import sqlite3
from pathlib import Path
from apps.core.storage_lease import StorageLease


class Storage:
    def __init__(self, directory):
        Path(directory).mkdir(parents=True, exist_ok=True)
        self.lease = StorageLease(directory)
        try:
            self.initialize(directory)
        except BaseException:
            try:
                if hasattr(self, "db"):
                    self.db.close()
            finally:
                self.lease.close()
            raise

    def initialize(self, directory):
        self.db = sqlite3.connect(Path(directory) / "room.sqlite3")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, data TEXT NOT NULL)")
        self.db.execute("CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, data TEXT NOT NULL)")
        for run in self.list():
            if run["status"] not in {"completed", "failed", "stopped"}:
                run.update(status="stopped", error="앱 종료로 실행이 중단되었습니다. 자동 재실행하지 않습니다.")
                for worker in run.get("workers", []):
                    if worker["status"] not in {"completed", "failed", "blocked"}:
                        worker["status"] = "stopped"
                for approval in run.get("approvals", []):
                    approval["status"] = "cancelled"
                for message in run.get("messages", []):
                    if message.get("queueState") in {"queued", "delivered"}:
                        message["queueState"] = "cancelled"
                    if message.get("requestState") == "open":
                        message["requestState"] = "cancelled"
                self.save(run)

    def save(self, run):
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO runs VALUES (?, ?)", (run["id"], json.dumps(run, ensure_ascii=False)))

    def list(self):
        return [json.loads(row[0]) for row in self.db.execute("SELECT data FROM runs ORDER BY rowid DESC LIMIT 100")]

    def settings(self, value=None):
        if value is not None:
            with self.db:
                self.db.execute("INSERT OR REPLACE INTO settings VALUES (1, ?)", (json.dumps(value),))
        row = self.db.execute("SELECT data FROM settings WHERE id=1").fetchone()
        return json.loads(row[0]) if row else {}

    def close(self):
        try:
            self.db.close()
        finally:
            self.lease.close()
