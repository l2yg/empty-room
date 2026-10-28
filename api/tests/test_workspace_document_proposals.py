import asyncio
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from apps.domains.workspace import AgentWorkspace


class DocumentProposalTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        self.agent = self.w.agent_save({"name": "문서 담당"})
        self.chat = self.w.conversation_create({"members": [self.agent["id"]]})
        self.root = self.w.message_send({"conversationId": self.chat["id"], "body": "문서 정리", "clientOperationId": "root"})
        self.doc = self.w.documents.save({"conversationId": self.chat["id"], "title": "원본", "body": "원문  \n"})

    def tearDown(self):
        self.db.close()

    def tool(self, arguments, **options):
        return self.w.documents.runtime({"conversationId": self.chat["id"], "agentId": self.agent["id"], "rootId": self.root["id"], "operationId": "draft", "arguments": arguments, **options})

    def draft(self, **values):
        return self.tool({"action": "propose", "title": "제안 제목", "body": "검토 전 초안\n", **values})

    def test_search_is_literal_scoped_and_returns_bounded_excerpts(self):
        self.w.documents.save({"conversationId": self.chat["id"], "title": "검색", "body": "앞" * 800 + "needle %_ " + "뒤" * 500})
        result = self.tool({"action": "search", "query": "needle %_"})["documents"]
        self.assertEqual(len(result), 1)
        self.assertNotIn("body", result[0])
        self.assertIn("needle %_", result[0]["excerpt"])
        self.assertLessEqual(len(result[0]["excerpt"]), 300)
        self.assertTrue(result[0]["truncated"])
        self.assertEqual(self.tool({"action": "search", "query": "없는 내용"})["documents"], [])
        for query in (None, [], "x" * 501):
            with self.assertRaises(ValueError):
                self.w.documents.search(query)
        with self.assertRaises(ValueError):
            self.w.documents.search(limit=True)

    def test_read_paginates_exact_body_and_denies_other_conversations(self):
        text = "본문  \n" * 3000
        doc = self.w.documents.save({"id": self.doc["id"], "expectedRevision": 1, "body": text})
        first = self.tool({"action": "read", "id": doc["id"]})
        second = self.tool({"action": "read", "id": doc["id"], "offset": first["nextOffset"]})
        self.assertEqual(first["body"] + second["body"], text)
        self.assertIsNone(second["nextOffset"])
        for offset in (-1, True, len(text) + 1):
            with self.assertRaises(ValueError):
                self.tool({"action": "read", "id": doc["id"], "offset": offset})
        other_agent = self.w.agent_save({"name": "다른 담당"})
        other = self.w.conversation_create({"members": [self.agent["id"], other_agent["id"]], "title": "다른 대화"})
        foreign = self.w.documents.save({"conversationId": other["id"], "title": "다른 문서", "body": "비공개"})
        with self.assertRaises(ValueError):
            self.tool({"action": "read", "id": foreign["id"]})
        with self.assertRaises(ValueError):
            self.draft(id=foreign["id"], expectedRevision=1)

    def test_proposal_does_not_write_document_and_acceptance_is_idempotent(self):
        before = len(self.w.documents.list())
        proposal = self.draft()
        self.assertEqual(len(self.w.documents.list()), before)
        self.assertEqual(self.draft()["id"], proposal["id"])
        self.assertNotIn("body", self.w.documents.proposals.list()[0])
        result = self.w.documents.proposals.resolve({"id": proposal["id"], "approved": True, "changes": {"body": "사용자 검토 수정\n"}})
        self.assertEqual(self.w.documents.get(result["resultId"])["body"], "사용자 검토 수정\n")
        self.assertEqual(self.w.documents.proposals.resolve({"id": proposal["id"], "approved": True}), result)
        self.assertEqual(len(self.w.documents.list()), before + 1)
        with self.assertRaises(ValueError):
            self.draft(body="다른 요청")

    def test_rejected_proposal_never_saves_or_executes(self):
        proposal = self.draft()
        self.events.clear()
        self.w.documents.proposals.resolve({"id": proposal["id"], "approved": False})
        self.assertEqual(len(self.w.documents.list()), 1)
        self.assertFalse(any(event["type"] == "workspace.execute" for event in self.events))
        with self.assertRaises(ValueError):
            self.w.documents.proposals.resolve({"id": proposal["id"], "approved": True})

    def test_stale_revision_is_not_overwritten_and_explicit_copy_preserves_original(self):
        proposal = self.draft(id=self.doc["id"], expectedRevision=1)
        latest = self.w.documents.save({"id": self.doc["id"], "expectedRevision": 1, "body": "다른 창의 저장"})
        with self.assertRaises(ValueError):
            self.w.documents.proposals.resolve({"id": proposal["id"], "approved": True})
        self.assertEqual(self.w.get("document_proposal", proposal["id"])["status"], "pending")
        result = self.w.documents.proposals.resolve({"id": proposal["id"], "approved": True, "saveAsNew": True})
        self.assertNotEqual(result["resultId"], self.doc["id"])
        self.assertEqual(self.w.documents.get(self.doc["id"]), latest)

    def test_invalid_authority_fields_and_changed_membership_are_rejected(self):
        for change in ({"conversationId": "other"}, {"expectedRevision": True}, {"body": None}, {"title": " "}):
            with self.assertRaises(ValueError):
                self.draft(**change)
        with self.assertRaises(ValueError):
            self.draft(id=self.doc["id"], expectedRevision=True)
        proposal = self.draft()
        for params in ({"approved": "yes"}, {"approved": True, "changes": {"conversationId": "other"}}, {"approved": True, "saveAsNew": "yes"}):
            with self.assertRaises(ValueError):
                self.w.documents.proposals.resolve({"id": proposal["id"], **params})
        other_agent = self.w.agent_save({"name": "새 담당"})
        self.chat["members"].append(other_agent["id"])
        self.chat["resultOwnerId"] = other_agent["id"]
        with self.db:
            self.w.put("conversation", self.chat)
        self.w.agent_save({"id": self.agent["id"], "canCommunicate": False})
        with self.assertRaises(ValueError):
            self.w.documents.proposals.resolve({"id": proposal["id"], "approved": True})
        with self.assertRaises(ValueError):
            self.draft()

    def test_document_and_review_status_commit_atomically(self):
        proposal = self.draft(id=self.doc["id"], expectedRevision=1)
        self.db.execute("CREATE TRIGGER reject_acceptance BEFORE INSERT ON workspace_objects WHEN NEW.kind='document_proposal' AND json_extract(NEW.data,'$.status')='accepted' BEGIN SELECT RAISE(ABORT, 'test failure'); END")
        self.db.commit()
        with self.assertRaises(sqlite3.IntegrityError):
            self.w.documents.proposals.resolve({"id": proposal["id"], "approved": True})
        self.assertEqual(self.w.documents.get(self.doc["id"]), self.doc)
        self.assertEqual(len(self.w.documents.history(self.doc["id"])), 1)
        self.assertEqual(self.w.get("document_proposal", proposal["id"])["status"], "pending")

    def test_archived_or_cancelled_requests_cannot_create_new_proposals(self):
        self.root["cancelledAt"] = 1
        with self.db:
            self.w.put("message", self.root)
        with self.assertRaises(ValueError):
            self.draft()
        self.w.conversation_update({"id": self.chat["id"], "archived": True})
        with self.assertRaises(ValueError):
            self.tool({"action": "search"})

    def test_api_lists_and_resolves_persisted_drafts(self):
        proposal = self.draft()
        self.assertEqual(asyncio.run(self.w.call("workspace.document.proposal", {"id": proposal["id"]}))["body"], "검토 전 초안\n")
        self.assertEqual(len(asyncio.run(self.w.call("workspace.document.proposals", {"conversationId": self.chat["id"]}))), 1)
        result = asyncio.run(self.w.call("workspace.document.resolve", {"id": proposal["id"], "approved": True}))
        self.assertEqual(result["status"], "accepted")
        self.assertEqual(asyncio.run(self.w.call("workspace.document.proposals", {})), [])
