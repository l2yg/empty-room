import asyncio
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace


class WorkspaceTemplateTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        self.agent = self.w.agent_save({"name": "조사", "instructions": "근거 확인", "model": "selected", "effort": "high", "projectRoot": "C:/project", "requestPermissions": True, "hidden": True, "pinned": True})

    def tearDown(self):
        self.db.close()

    def test_template_is_a_persistent_settings_snapshot_without_execution_or_display_state(self):
        template = self.w.templates.save({"sourceAgentId": self.agent["id"], "name": "조사 양식", "description": "근거 조사"})
        self.assertFalse(set(template["settings"]) & {"id", "createdAt", "hidden", "pinned", "legacy", "threadIds"})
        self.w.agent_save({"id": self.agent["id"], "instructions": "변경한 역할"})
        restarted = AgentWorkspace(self.db, self.events.append)
        restored = asyncio.run(restarted.call("workspace.template.list", {}))[0]
        self.assertEqual(restored, template)
        self.assertEqual(restored["settings"]["instructions"], "근거 확인")
        copy = restarted.agent_save(restored["settings"])
        self.assertNotEqual(copy["id"], self.agent["id"])
        self.assertTrue(copy["requestPermissions"])
        self.assertFalse(copy["hidden"])
        self.assertFalse(copy["pinned"])
        self.assertEqual(restarted.all("conversation"), [])

    def test_rename_keeps_snapshot_and_delete_does_not_delete_source_or_copy(self):
        template = self.w.templates.save({"sourceAgentId": self.agent["id"], "name": "양식"})
        self.w.agent_save({"id": self.agent["id"], "instructions": "변경"})
        renamed = self.w.templates.save({"id": template["id"], "name": "새 이름"})
        self.assertEqual(renamed["settings"], template["settings"])
        updated = self.w.templates.save({"id": template["id"], "sourceAgentId": self.agent["id"]})
        self.assertEqual(updated["settings"]["instructions"], "변경")
        self.w.templates.delete(template["id"])
        self.assertEqual(self.w.all("agent_template"), [])
        self.assertEqual(self.w.get("agent", self.agent["id"])["instructions"], "변경")

    def test_invalid_templates_do_not_persist_or_inject_settings(self):
        for change in ({"name": ""}, {"description": "x" * 501}, {"settings": {"threadId": "foreign"}}, {"sourceAgentId": "missing"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.w.templates.save({"sourceAgentId": self.agent["id"], "name": "양식", **change})
        self.assertEqual(self.w.all("agent_template"), [])
