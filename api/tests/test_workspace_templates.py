import asyncio
import json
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

    def test_portable_roundtrip_previews_without_writing_and_imports_once_without_execution(self):
        original = self.w.templates.save({"sourceAgentId": self.agent["id"], "name": "내보낼 양식"})
        bundle = asyncio.run(self.w.call("workspace.template.export", {"id": original["id"]}))
        self.assertFalse(set(bundle["template"]["settings"]) & {"projectRoot", "requestPermissions", "id", "legacy"})
        content = json.dumps(bundle)
        preview = self.w.templates.import_template({"content": content, "preview": True})
        self.assertEqual(len(self.w.all("agent_template")), 1)
        self.assertEqual(preview["settings"]["projectRoot"], "")
        self.assertFalse(preview["settings"]["requestPermissions"])
        self.events.clear()
        imported = asyncio.run(self.w.call("workspace.template.import", {"content": content, "operationId": "import-once"}))
        restarted = AgentWorkspace(self.db, self.events.append)
        self.assertEqual(restarted.templates.import_template({"content": content, "operationId": "import-once"}), imported)
        self.assertNotEqual(imported["id"], original["id"])
        self.assertEqual(len(restarted.all("agent_template")), 2)
        self.assertEqual(len(restarted.all("agent")), 1)
        self.assertEqual(restarted.all("conversation"), [])
        self.assertFalse(any(event["type"] == "workspace.execute" for event in self.events))
        self.assertEqual(imported["settings"]["instructions"], self.agent["instructions"])
        bundle["template"]["name"] = "다른 내용"
        with self.assertRaises(ValueError):
            restarted.templates.import_template({"content": json.dumps(bundle), "operationId": "import-once"})

    def test_import_rejects_untrusted_fields_versions_types_and_oversized_documents(self):
        template = self.w.templates.save({"sourceAgentId": self.agent["id"], "name": "양식"})
        original = self.w.templates.export(template["id"])
        for settings in ({"name": "양식", "threadId": "foreign"}, {"name": "양식", "projectRoot": "C:/foreign"}, {"name": "양식", "requestPermissions": True}, {"name": "양식", "canCommunicate": "yes"}, {"name": "양식", "provider": "foreign"}, {"name": "양식", "instructions": "x" * 16001}):
            bundle = {**original, "template": {**original["template"], "settings": settings}}
            with self.subTest(settings=list(settings)), self.assertRaises(ValueError):
                self.w.templates.import_template({"content": json.dumps(bundle), "preview": True})
        for content in ("{", "[]", "null", "x" * 50001, json.dumps({**original, "version": True}), json.dumps({**original, "version": 2}), json.dumps({**original, "session": "foreign"})):
            with self.assertRaises(ValueError):
                self.w.templates.import_template({"content": content, "operationId": "invalid"})
        self.assertEqual(len(self.w.all("agent_template")), 1)

    def test_import_capacity_and_operation_record_are_atomic(self):
        template = self.w.templates.save({"sourceAgentId": self.agent["id"], "name": "양식"})
        content = json.dumps(self.w.templates.export(template["id"]))
        self.db.execute("CREATE TRIGGER reject_template_import BEFORE INSERT ON workspace_operations WHEN NEW.id LIKE 'template-import:%' BEGIN SELECT RAISE(ABORT, 'test failure'); END")
        self.db.commit()
        with self.assertRaises(sqlite3.IntegrityError):
            self.w.templates.import_template({"content": content, "operationId": "rollback"})
        self.assertEqual(len(self.w.all("agent_template")), 1)
        self.db.execute("DROP TRIGGER reject_template_import")
        with self.db:
            for index in range(99):
                self.w.put("agent_template", {**template, "id": "limit-" + str(index)})
        with self.assertRaisesRegex(ValueError, "100"):
            self.w.templates.import_template({"content": content, "operationId": "over-limit"})

    def test_builtin_templates_use_the_same_review_contract_without_automatic_creation(self):
        builtins = asyncio.run(self.w.call("workspace.template.builtins", {}))
        self.assertEqual({item["id"] for item in builtins}, {"research", "review"})
        for item in builtins:
            preview = self.w.templates.import_template({"content": json.dumps(item["bundle"]), "preview": True})
            self.assertEqual(preview["settings"]["provider"], "codex")
            self.assertFalse(preview["settings"]["requestPermissions"])
        self.assertEqual(self.w.all("agent_template"), [])
        self.assertEqual(len(self.w.all("agent")), 1)
