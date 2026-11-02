import copy
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace
from apps.domains.workspace_composer_drafts import WorkspaceComposerDrafts


class WorkspaceComposerDraftTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.workspace = AgentWorkspace(self.db, lambda event: None)
        agent = self.workspace.agent_save({"name": "담당"})
        self.chat = self.workspace.conversation_create({"members": [agent["id"]]})
        self.draft = {"body": "응답 유실 후 같은 초안", "replyTo": None, "attachments": [{"id": "file-one", "name": "자료.txt", "size": 3, "fingerprint": {"sha256": "a" * 64, "size": 3}}], "skills": []}

    def tearDown(self):
        self.db.close()

    def save(self, revision, draft):
        return WorkspaceComposerDrafts(self.workspace).save({"conversationId": self.chat["id"], "expectedRevision": revision, "draft": draft})

    def test_same_request_after_lost_response_and_restart_returns_saved_revision(self):
        saved = self.save(0, self.draft)
        self.workspace = AgentWorkspace(self.db, lambda event: None)
        repeated = self.save(0, copy.deepcopy(self.draft))
        self.assertEqual(repeated, saved)
        self.assertEqual(repeated["revision"], 1)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='composer_draft'").fetchone()[0], 1)

    def test_changed_stale_request_preserves_latest_body_and_attachment_fingerprint(self):
        first = self.save(0, self.draft)
        newer = {**self.draft, "body": "다른 창의 최신 초안"}
        current = self.save(first["revision"], newer)
        for changed in ({**self.draft, "body": "늦은 수정"}, {**newer, "attachments": []}, {**newer, "attachments": [{**self.draft["attachments"][0], "fingerprint": {"unverified": True}}]}):
            with self.subTest(changed=changed):
                with self.assertRaises(ValueError):
                    self.save(first["revision"], changed)
                self.assertEqual(WorkspaceComposerDrafts(self.workspace).read({"conversationId": self.chat["id"]}), current)

    def test_same_clear_is_idempotent_and_old_content_cannot_restore_itself(self):
        first = self.save(0, self.draft)
        cleared = self.save(first["revision"], None)
        self.assertEqual(self.save(first["revision"], None), cleared)
        with self.assertRaises(ValueError):
            self.save(first["revision"], self.draft)
        self.assertIsNone(WorkspaceComposerDrafts(self.workspace).read({"conversationId": self.chat["id"]})["draft"])

    def test_equal_content_does_not_bypass_revision_type_or_draft_validation(self):
        self.save(0, self.draft)
        for revision in (True, -1, "0", None):
            with self.subTest(revision=revision):
                with self.assertRaises(ValueError):
                    self.save(revision, self.draft)
        with self.assertRaises(ValueError):
            self.save(0, {**self.draft, "body": "x" * 20001})
