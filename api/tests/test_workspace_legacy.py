import asyncio
import copy
import json
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace
from apps.domains.workspace_legacy import WorkspaceLegacy


class WorkspaceLegacyTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY,data TEXT NOT NULL)")
        self.db.execute("CREATE TABLE settings (id INTEGER PRIMARY KEY,data TEXT NOT NULL)")
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        self.migration = WorkspaceLegacy(self.w)
        self.run = {"id": "old", "prompt": "이전 작업", "provider": "codex", "model": "saved-model", "effort": "high", "projectRoot": "C:/old-project", "status": "completed", "createdAt": 1000, "updatedAt": 1100,
                    "workers": [{"id": "worker-1", "role": "조사", "provider": "claude", "model": "claude-saved", "effort": "low", "status": "completed", "output": "가"*200001}],
                    "messages": [{"id": "note", "from": "coordinator", "to": "worker-1", "body": "조사 지시", "createdAt": 1001}], "summary": "완료 결과"}

    def tearDown(self):
        self.db.close()

    def save(self, run):
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO runs VALUES (?,?)", (run["id"], json.dumps(run, ensure_ascii=False)))

    def test_import_is_archived_idempotent_and_retains_long_output_without_native_resume(self):
        self.save(self.run)
        original = self.db.execute("SELECT data FROM runs").fetchone()[0]
        self.migration.migrate()
        chat = self.w.all("conversation")[0]
        self.assertTrue(chat["archived"])
        self.assertNotIn("threadIds", chat)
        agents = self.w.all("agent")
        self.assertEqual(next(item for item in agents if item["name"] == "조사")["provider"], "claude")
        self.assertTrue(all(item["hidden"] for item in agents))
        messages = self.w.all("message")
        output = [item["body"] for item in messages if item["senderId"] != chat["resultOwnerId"] and item["senderId"] != "user"]
        self.assertEqual("".join(output), "가"*200001)
        self.migration.migrate()
        self.assertEqual(len(self.w.all("message")), len(messages))
        self.assertEqual(self.db.execute("SELECT data FROM runs").fetchone()[0], original)
        self.assertFalse(any(event["type"] == "workspace.execute" for event in self.events))

    def test_source_updates_append_history_without_overwriting_user_edits(self):
        self.save(self.run);self.migration.migrate()
        chat = self.w.all("conversation")[0]
        self.w.conversation_update({"id": chat["id"], "title": "사용자 제목", "archived": False})
        self.w.agent_save({"id": chat["resultOwnerId"], "model": "user-model"})
        updated = copy.deepcopy(self.run)
        updated["messages"].append({"id": "new", "from": "user", "body": "추가 요청"})
        updated["workers"].append({"id": "worker-2", "role": "검증", "status": "completed"})
        self.save(updated);self.migration.migrate()
        saved = self.w.get("conversation", chat["id"])
        self.assertEqual(saved["title"], "사용자 제목");self.assertFalse(saved["archived"])
        self.assertEqual(len(saved["members"]), 3)
        self.assertEqual(self.w.get("agent", chat["resultOwnerId"])["model"], "user-model")
        self.assertEqual(sum(item["body"] == "추가 요청" for item in self.w.all("message")), 1)

    def test_saved_slots_keep_provider_effort_mode_and_count(self):
        settings = {"projectRoot": "C:/saved", "model": "saved", "effort": "high", "maxWorkers": 2, "workerConfigs": [{"mode": "manual", "provider": "gemini", "model": "gemini-saved", "effort": "low"}, {"mode": "auto", "provider": "codex", "model": "", "effort": None}]}
        self.db.execute("INSERT INTO settings VALUES (1,?)", (json.dumps(settings),));self.db.commit()
        self.migration.migrate()
        agents = self.w.all("agent")
        self.assertEqual(len(agents), 3)
        manual = next(item for item in agents if item["provider"] == "gemini")
        self.assertEqual((manual["model"], manual["effort"], manual["legacy"]["mode"]), ("gemini-saved", "low", "manual"))
        self.assertFalse(manual["canCommunicate"])
        owner = next(item for item in agents if item["canCommunicate"])
        self.assertTrue(owner["legacy"]["providerUnconfirmed"])
        self.w.agent_save({"id": owner["id"], "provider": "codex"})
        self.assertNotIn("providerUnconfirmed", self.w.get("agent", owner["id"])["legacy"])
        self.migration.migrate();self.assertEqual(len(self.w.all("agent")), 3)

    def test_one_bad_source_does_not_block_other_records_or_leave_partial_agents(self):
        bad = {**self.run, "id": "bad", "workers": ["malformed"]}
        self.save(bad);self.save(self.run);self.migration.migrate()
        self.assertEqual(len(self.w.all("conversation")), 1)
        self.assertEqual(sum(item.get("status") == "failed" for item in self.w.all("migration")), 1)
        bad["workers"] = [];self.save(bad);self.migration.migrate()
        self.assertEqual(sum(item.get("status") == "failed" for item in self.w.all("migration")), 0)
        self.assertEqual(len(self.w.all("conversation")), 2)

    def test_all_stored_runs_are_imported_and_secret_patterns_are_redacted_in_new_records(self):
        for index in range(102):
            self.save({"id": str(index), "prompt": "과거 작업", "status": "stopped", "workers": [], "messages": [], "summary": "password=example-value"})
        self.migration.migrate()
        self.assertEqual(len(self.w.all("conversation")), 102)
        messages = self.w.all("message")
        self.assertFalse(any("example-value" in item["body"] for item in messages))
        self.assertTrue(any("[마스킹]" in item["body"] for item in messages))
