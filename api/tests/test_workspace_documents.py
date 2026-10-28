import asyncio
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace


class WorkspaceDocumentTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        agent = self.w.agent_save({"name": "담당"})
        self.chat = self.w.conversation_create({"members": [agent["id"]]})

    def tearDown(self):
        self.db.close()

    def create(self, **values):
        return self.w.documents.save({"conversationId": self.chat["id"], "title": "메모", "body": "# 제목\n본문  \n", **values})

    def test_documents_persist_exact_text_and_list_without_body(self):
        doc = self.create()
        restarted = AgentWorkspace(self.db, self.events.append)
        restored = asyncio.run(restarted.call("workspace.document.get", {"id": doc["id"]}))
        self.assertEqual(restored, doc)
        self.assertEqual(restored["body"], "# 제목\n본문  \n")
        listing = restarted.documents.list(self.chat["id"])
        self.assertEqual(listing[0]["revision"], 1)
        self.assertNotIn("body", listing[0])
        self.assertFalse(any(e["type"] == "workspace.execute" for e in self.events))

    def test_stale_edits_and_deletes_cannot_overwrite_current_document(self):
        doc = self.create()
        updated = self.w.documents.save({"id": doc["id"], "expectedRevision": 1, "body": "새 본문"})
        for revision in (1, None, True, "2"):
            with self.subTest(revision=revision), self.assertRaises(ValueError):
                self.w.documents.save({"id": doc["id"], "expectedRevision": revision, "body": "stale"})
            with self.assertRaises(ValueError):
                self.w.documents.delete(doc["id"], revision)
        self.assertEqual(self.w.documents.get(doc["id"]), updated)
        self.assertEqual(self.w.documents.get(doc["id"], 1)["body"], doc["body"])
        self.assertEqual(self.w.documents.get(doc["id"], 1)["id"], doc["id"])

    def test_history_is_bounded_and_delete_removes_only_its_document_revisions(self):
        doc, other = self.create(), self.create(title="다른 문서")
        for revision in range(1, 24):
            doc = self.w.documents.save({"id": doc["id"], "expectedRevision": revision, "body": str(revision)})
        history = self.w.documents.history(doc["id"])
        self.assertEqual([item["revision"] for item in history], list(range(24, 4, -1)))
        self.assertNotIn("body", history[0])
        with self.assertRaises(ValueError):
            self.w.documents.get(doc["id"], 1)
        self.w.documents.delete(doc["id"], 24)
        with self.assertRaises(ValueError):
            self.w.documents.get(doc["id"])
        self.assertEqual(self.w.documents.get(other["id"]), other)
        self.assertEqual(len(self.w.all("document_revision")), 1)

    def test_restore_saves_a_new_revision_and_rejects_a_stale_restore(self):
        original = self.create()
        current = self.w.documents.save({"id": original["id"], "expectedRevision": 1, "title": "수정된 제목", "body": "수정된 본문"})
        previous = self.w.documents.get(original["id"], 1)
        restored = self.w.documents.save({"id": original["id"], "expectedRevision": current["revision"], "title": previous["title"], "body": previous["body"]})
        self.assertEqual(restored["revision"], 3)
        self.assertEqual((restored["title"], restored["body"]), (original["title"], original["body"]))
        self.assertEqual(self.w.documents.get(original["id"], 2)["body"], "수정된 본문")
        with self.assertRaises(ValueError):
            self.w.documents.save({"id": original["id"], "expectedRevision": current["revision"], "body": previous["body"]})
        self.assertEqual(self.w.documents.get(original["id"]), restored)
        self.assertFalse(any(event["type"] == "workspace.execute" for event in self.events))

    def test_archived_or_foreign_conversation_and_invalid_content_cannot_be_saved(self):
        doc = self.create()
        other_agent = self.w.agent_save({"name": "다른 담당"})
        other_chat = self.w.conversation_create({"members": [other_agent["id"]]})
        self.assertEqual(self.w.documents.list(other_chat["id"]), [])
        with self.assertRaises(ValueError):
            self.w.documents.save({"id": doc["id"], "expectedRevision": 1, "conversationId": other_chat["id"]})
        for change in ({"body": "x" * 200001}, {"body": None}, {"title": " "}, {"revision": 10}, {"expectedRevision": 0}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.create(**change)
        self.w.conversation_update({"id": self.chat["id"], "archived": True})
        with self.assertRaises(ValueError):
            self.w.documents.save({"id": doc["id"], "expectedRevision": 1, "body": "덮어쓰기"})
        self.assertEqual(self.w.documents.get(doc["id"]), doc)
        with self.assertRaises(ValueError):
            self.w.documents.delete(doc["id"], doc["revision"])
