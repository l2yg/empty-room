import asyncio
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace
from apps.domains.orchestration.memory import ProjectMemory


class WorkspaceMemoryTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.w = AgentWorkspace(self.db, lambda event: None)
        self.root = Path(self.directory.name)
        self.agent = self.w.agent_save({"name": "프로젝트 담당", "projectRoot": str(self.root)})
        self.other = self.w.agent_save({"name": "다른 프로젝트", "projectRoot": str(self.root / "other")})

    def call(self, method, **params):
        return asyncio.run(self.w.call("workspace.memory." + method, {"agentId": self.agent["id"], **params}))

    def test_legacy_memory_is_shared_and_full_read_does_not_truncate_it(self):
        legacy = ProjectMemory(self.db)
        legacy.remember(self.root, "legacy-result", "기존 결과 " + "x" * 5000, "legacy-run", "accepted")
        found = self.call("search", query="기존 결과")
        self.assertEqual(found[0]["source"], "legacy-run")
        self.assertTrue(found[0]["truncated"])
        self.assertGreater(len(self.call("read", key="legacy-result")["body"]), 5000)
        with self.assertRaisesRegex(ValueError, "다른 키"):
            self.call("remember", key="legacy-result", body="덮어쓰기")
        self.assertEqual(legacy.read(self.root, "legacy-result")["kind"], "accepted")

    def test_project_scope_cannot_be_overridden_by_request_root(self):
        self.call("remember", key="decision", body="프로젝트 전용 결정")
        self.assertEqual(self.call("search", agentId=self.other["id"], projectRoot=str(self.root)), [])
        with self.assertRaises(ValueError):
            self.call("read", agentId=self.other["id"], key="decision", projectRoot=str(self.root))
        alias = self.w.agent_save({"name": "같은 프로젝트", "projectRoot": str(self.root / "child" / "..")})
        self.assertEqual(self.call("read", agentId=alias["id"], key="decision")["body"], "프로젝트 전용 결정")

    def test_manual_notes_can_be_edited_deleted_and_reopened(self):
        self.call("remember", key="note", body="초안")
        self.call("remember", key="note", body="검토한 메모")
        restarted = AgentWorkspace(self.db, lambda event: None)
        self.assertEqual(restarted.memory.read(self.root, "note")["body"], "검토한 메모")
        self.assertTrue(self.call("forget", key="note")["deleted"])
        self.assertEqual(self.call("search"), [])

    def test_missing_project_and_invalid_keys_do_not_write(self):
        agent = self.w.agent_save({"name": "프로젝트 없음"})
        with self.assertRaisesRegex(ValueError, "프로젝트"):
            self.call("remember", agentId=agent["id"], key="note", body="내용")
        with self.assertRaises(ValueError):
            self.call("remember", key={"bad": True}, body="내용")
        self.assertEqual(self.call("search"), [])

    def test_changed_project_rejects_a_stale_editor_or_running_agent(self):
        self.w.agent_save({"id": self.agent["id"], "projectRoot": str(self.root / "changed")})
        with self.assertRaisesRegex(ValueError, "변경"):
            self.call("remember", expectedProjectRoot=str(self.root), key="note", body="다른 프로젝트로 쓰면 안 됨")
        self.assertEqual(self.call("search"), [])
