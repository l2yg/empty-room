import asyncio
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from apps.domains.workspace import AgentWorkspace


class WorkspaceAgentLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        self.a = self.w.agent_save({"name": "삭제 대상"})
        self.b = self.w.agent_save({"name": "다른 담당"})
        self.chat = self.w.conversation_create({"members": [self.a["id"], self.b["id"]]})
        self.other = self.w.conversation_create({"members": [self.b["id"]]})

    def tearDown(self):
        self.db.close()

    def test_delete_archives_related_chats_pauses_routines_and_preserves_history_and_templates(self):
        doc = self.w.documents.save({"conversationId": self.chat["id"], "title": "원문", "body": "보존"})
        template = self.w.templates.save({"sourceAgentId": self.a["id"], "name": "독립 양식"})
        routine = self.w.routines.save({"conversationId": self.chat["id"], "title": "예약", "instructions": "요약", "nextAt": 2000, "enabled": True}, now=1000)
        deleted = asyncio.run(self.w.call("workspace.agent.delete", {"id": self.a["id"]}))
        self.assertTrue(deleted["deletedAt"])
        self.assertEqual(self.w.agent_lifecycle.delete({"id": self.a["id"]}), deleted)
        self.assertTrue(self.w.get("conversation", self.chat["id"])["archived"])
        self.assertFalse(self.w.get("conversation", self.other["id"])["archived"])
        self.assertFalse(self.w.get("routine", routine["id"])["enabled"])
        self.assertEqual(self.w.documents.get(doc["id"]), doc)
        self.assertEqual(self.w.get("agent_template", template["id"]), template)
        self.assertFalse(any(event["type"] == "workspace.execute" for event in self.events))
        restarted = AgentWorkspace(self.db, self.events.append)
        restored = asyncio.run(restarted.call("workspace.agent.restore", {"id": self.a["id"]}))
        self.assertNotIn("deletedAt", restored)
        self.assertFalse(restored["hidden"])
        self.assertTrue(restarted.get("conversation", self.chat["id"])["archived"])
        self.assertFalse(restarted.get("routine", routine["id"])["enabled"])
        restarted.conversation_update({"id": self.chat["id"], "archived": False})

    def test_queued_or_partially_active_deliveries_and_unreleased_files_block_deletion(self):
        message = self.w.message_send({"conversationId": self.chat["id"], "body": "작업", "targets": [self.b["id"]], "clientOperationId": "busy"})
        with self.assertRaisesRegex(ValueError, "완료하거나"):
            self.w.agent_lifecycle.delete({"id": self.a["id"]})
        self.w.cancel_messages(self.chat["id"])
        with self.db:
            self.w.put("file_owner", {"id": "pending-release", "conversationId": self.chat["id"], "agentId": self.b["id"], "messageId": message["id"]})
        with self.assertRaisesRegex(ValueError, "소유권"):
            self.w.agent_lifecycle.delete({"id": self.a["id"]})
        self.w.ownership.release({"conversationId": self.chat["id"], "agentId": self.b["id"], "messageIds": [message["id"]]})
        self.w.agent_lifecycle.delete({"id": self.a["id"]})

    def test_deleted_agents_cannot_edit_join_resume_or_become_runtime_targets(self):
        self.w.agent_lifecycle.delete({"id": self.a["id"]})
        for action in (lambda: self.w.agent_save({"id": self.a["id"], "hidden": False}),
                       lambda: self.w.conversation_create({"members": [self.a["id"]]}),
                       lambda: self.w.conversation_update({"id": self.chat["id"], "archived": False}),
                       lambda: asyncio.run(self.w.call("workspace.runtime.agent", {"id": self.a["id"]})),
                       lambda: self.w.templates.save({"sourceAgentId": self.a["id"], "name": "잘못된 양식"})):
            with self.assertRaises(ValueError):
                action()
        self.assertEqual(asyncio.run(self.w.call("workspace.search", {"query": self.a["name"]}))["agents"], [])

    def test_atomic_failure_keeps_agent_and_chats_unchanged(self):
        self.db.execute("CREATE TRIGGER reject_archive BEFORE INSERT ON workspace_objects WHEN NEW.kind='conversation' AND json_extract(NEW.data,'$.archived')=1 BEGIN SELECT RAISE(ABORT, 'test failure'); END")
        self.db.commit()
        self.events.clear()
        with self.assertRaises(sqlite3.IntegrityError):
            self.w.agent_lifecycle.delete({"id": self.a["id"]})
        self.assertNotIn("deletedAt", self.w.get("agent", self.a["id"]))
        self.assertFalse(self.w.get("conversation", self.chat["id"])["archived"])
        self.assertEqual(self.events, [])
