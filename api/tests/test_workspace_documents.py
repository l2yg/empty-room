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

    def test_list_preserves_metadata_and_pin_order_without_full_body_ordering(self):
        first = self.create(title="첫 문서", body="긴 본문" * 1000)
        second = self.create(title="둘째 문서", body="다른 본문" * 1000)
        metadata = {"body": "중첩 메타데이터는 유지", "sequence": 2**70}
        first = {**first, "updatedAt": 42, "legacySource": metadata}
        second = {**second, "updatedAt": 42}
        with self.db:
            self.w.put("document", first)
            self.w.put("document", second)
        pin = self.w.documents.pin(second["id"], True)

        def no_full_ordered_list():
            raise AssertionError("목록 조회에서 전체 본문을 정렬했습니다.")

        self.w.documents.ordered = no_full_ordered_list
        listing = self.w.documents.list(self.chat["id"])
        self.assertEqual([item["id"] for item in listing], [second["id"], first["id"]])
        self.assertEqual(listing[0], {**{key: value for key, value in second.items() if key != "body"}, "pinned": True, "pinnedAt": pin["updatedAt"]})
        self.assertEqual(listing[1], {**{key: value for key, value in first.items() if key != "body"}, "pinned": False, "pinnedAt": None})
        self.assertEqual(listing[1]["legacySource"], metadata)
        self.w.documents.pin(second["id"], False)
        self.assertEqual([item["id"] for item in self.w.documents.list(self.chat["id"])], [first["id"], second["id"]])

    def test_document_page_does_not_commit_a_callers_pending_write(self):
        doc = self.create()
        self.db.execute('BEGIN IMMEDIATE')
        self.w.put('document', {**doc, 'title': '아직 저장하지 않은 제목'})
        page = self.w.documents.page({'conversationId': self.chat['id']})
        self.assertEqual(page['items'][0]['title'], '아직 저장하지 않은 제목')
        self.assertTrue(self.db.in_transaction)
        self.db.rollback()
        self.assertEqual(self.w.documents.get(doc['id'])['title'], doc['title'])

    def test_document_page_snapshot_failure_does_not_rollback_a_callers_write(self):
        doc = self.create()
        params = {'conversationId': self.chat['id']}
        before = self.w.documents.page(params)
        self.assertFalse(self.db.in_transaction)
        self.db.execute('BEGIN IMMEDIATE')
        changed = {**doc, 'title': '상위 작업이 결정할 제목', 'revision': doc['revision'] + 1}
        self.w.put('document', changed)
        with self.assertRaisesRegex(ValueError, '목록이 변경'):
            self.w.documents.page({**params, 'expectedSnapshot': before['snapshot']})
        self.assertTrue(self.db.in_transaction)
        self.assertEqual(self.w.documents.get(doc['id'])['title'], changed['title'])
        self.db.rollback()
        self.assertEqual(self.w.documents.get(doc['id'])['title'], doc['title'])
        with self.assertRaises(ValueError):
            self.w.documents.page({**params, 'expectedSnapshot': '0' * 64})
        self.assertFalse(self.db.in_transaction)

    def test_document_pages_count_complete_matches_and_apply_pin_filter_before_limit(self):
        targets = [self.create(title="alpha " + str(index), body="beta 본문") for index in range(51)]
        with self.db:
            for item in targets:
                self.w.put("document", {**item, "updatedAt": 42})
        for index in range(20):
            self.create(title="alpha 불일치 " + str(index), body="다른 내용")
        self.w.documents.pin(targets[-1]["id"], True)
        params = {"conversationId": self.chat["id"], "query": "ALPHA beta"}
        first = self.w.documents.page(params)
        second = self.w.documents.page({**params, "offset": first["nextOffset"], "expectedSnapshot": first["snapshot"]})
        expected = [targets[-1]["id"], *[item["id"] for item in targets[:-1]]]
        self.assertEqual([item["id"] for item in first["items"]], expected[:50])
        self.assertEqual(first["nextOffset"], 50)
        self.assertEqual([item["id"] for item in second["items"]], expected[50:])
        self.assertIsNone(second["nextOffset"])
        self.assertTrue(all("body" not in item for item in first["items"] + second["items"]))
        pinned = self.w.documents.page({**params, "pinnedOnly": True})
        self.assertEqual([item["id"] for item in pinned["items"]], [targets[-1]["id"]])
        self.assertIsNone(pinned["nextOffset"])
        self.assertEqual(len(self.w.documents.search("alpha beta", self.chat["id"])), 50)
        for invalid in ({"offset": -1}, {"offset": True}, {"offset": "50"}, {"pinnedOnly": 1}, {"unknown": True}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.w.documents.page({**params, **invalid})

    def test_document_page_rejects_changed_scope_and_pin_state(self):
        item = self.create(title="목록 변경 확인", body="본문")
        params = {"conversationId": self.chat["id"]}
        first = self.w.documents.page(params)
        for changed in ({"offset": 50}, {"expectedSnapshot": "invalid"}, {"query": "다른 검색", "expectedSnapshot": first["snapshot"]}):
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                self.w.documents.page({**params, **changed})
        self.w.documents.pin(item["id"], True)
        with self.assertRaisesRegex(ValueError, "목록이 변경"):
            self.w.documents.page({**params, "offset": 50, "expectedSnapshot": first["snapshot"]})
        refreshed = self.w.documents.page(params)
        self.assertNotEqual(first["snapshot"], refreshed["snapshot"])
        self.assertEqual(refreshed["items"][0]["id"], item["id"])

    def test_document_page_snapshot_tracks_save_share_revoke_and_source_archive(self):
        other = self.w.agent_save({"name": "원본 담당"})
        origin = self.w.conversation_create({"members": [other["id"]]})
        document = self.w.documents.save({"conversationId": origin["id"], "title": "공유 원본", "body": "처음"})
        params = {"conversationId": self.chat["id"]}
        request = {"id": document["id"], "targetConversationId": self.chat["id"], "expectedRevision": document["revision"], "enabled": True}
        before_share = self.w.documents.page(params)
        self.w.documents.share(request)
        with self.assertRaisesRegex(ValueError, "목록이 변경"):
            self.w.documents.page({**params, "offset": 50, "expectedSnapshot": before_share["snapshot"]})
        before_save = self.w.documents.page(params)
        document = self.w.documents.save({"id": document["id"], "conversationId": origin["id"], "expectedRevision": document["revision"], "title": "공유 원본", "body": "수정"})
        with self.assertRaisesRegex(ValueError, "목록이 변경"):
            self.w.documents.page({**params, "offset": 50, "expectedSnapshot": before_save["snapshot"]})
        before_revoke = self.w.documents.page(params)
        self.w.documents.share({**request, "enabled": False})
        with self.assertRaisesRegex(ValueError, "목록이 변경"):
            self.w.documents.page({**params, "offset": 50, "expectedSnapshot": before_revoke["snapshot"]})
        self.w.documents.share({**request, "expectedRevision": document["revision"]})
        before_archive = self.w.documents.page(params)
        self.w.conversation_update({"id": origin["id"], "archived": True})
        with self.assertRaisesRegex(ValueError, "목록이 변경"):
            self.w.documents.page({**params, "offset": 50, "expectedSnapshot": before_archive["snapshot"]})
        self.assertEqual(self.w.documents.page(params)["items"], [])

    def test_document_page_validates_before_reading_candidates(self):
        for params in ({"query": []}, {"query": "x" * 501}, {"offset": True}, {"offset": -1}, {"pinnedOnly": 1}, {"conversationId": []}, {"conversationId": ""}):
            with self.subTest(params=params), self.assertRaises(ValueError):
                self.w.documents.page(params)

    def test_search_streams_past_first_term_only_candidates_and_keeps_excerpt(self):
        target = self.create(title="Straße", body="x" * 150 + "alpha beta")
        for index in range(51):
            self.create(title="STRASSE " + str(index), body="alpha 없이 다른 내용")

        def no_full_ordered_list():
            raise AssertionError("문서 검색에 전체 본문 목록을 사용했습니다.")

        self.w.documents.ordered = no_full_ordered_list
        result = self.w.documents.search("strasse beta", limit=1)
        self.assertEqual([item["id"] for item in result], [target["id"]])
        self.assertEqual(result[0]["excerptOffset"], 0)
        self.assertEqual(result[0]["excerpt"], target["body"])
        self.assertNotIn("body", result[0])
        excerpt = self.w.documents.search("BETA", limit=1)[0]
        self.assertEqual(excerpt["excerptOffset"], target["body"].casefold().find("beta") - 70)
        self.assertEqual(excerpt["excerpt"], target["body"][excerpt["excerptOffset"]:])
        self.assertTrue(excerpt["truncated"])

    def test_search_preserves_pin_priority_and_current_shared_scope(self):
        own = self.create(title="공통 원본", body="읽을 내용")
        other = self.w.agent_save({"name": "다른 원본 담당"})
        origin = self.w.conversation_create({"members": [other["id"]]})
        shared = self.w.documents.save({"conversationId": origin["id"], "title": "공통 공유", "body": "공유 내용"})
        hidden = self.w.documents.save({"conversationId": origin["id"], "title": "공통 비공유", "body": "비공유 내용"})
        self.w.documents.share({"id": shared["id"], "targetConversationId": self.chat["id"], "expectedRevision": shared["revision"], "enabled": True})
        self.w.documents.pin(shared["id"], True)
        result = self.w.documents.search("공통", self.chat["id"])
        self.assertEqual([item["id"] for item in result], [shared["id"], own["id"]])
        self.assertEqual([item["id"] for item in self.w.documents.list(self.chat["id"])], [shared["id"], own["id"]])
        self.assertTrue(result[0]["pinned"])
        self.assertFalse(result[1]["pinned"])
        self.w.documents.share({"id": shared["id"], "targetConversationId": self.chat["id"], "enabled": False})
        self.assertEqual([item["id"] for item in self.w.documents.list(self.chat["id"])], [own["id"]])
        self.assertEqual([item["id"] for item in self.w.documents.search("공통", self.chat["id"])], [own["id"]])
        self.w.documents.share({"id": shared["id"], "targetConversationId": self.chat["id"], "expectedRevision": shared["revision"], "enabled": True})
        self.w.conversation_update({"id": origin["id"], "archived": True})
        self.assertEqual([item["id"] for item in self.w.documents.list(self.chat["id"])], [own["id"]])
        self.assertEqual([item["id"] for item in self.w.documents.search("공통", self.chat["id"])], [own["id"]])
        self.assertEqual({item["id"] for item in self.w.documents.search("공통")}, {own["id"], shared["id"], hidden["id"]})

    def test_share_audit_failure_rolls_back_permission_without_event(self):
        document = self.create()
        agent = self.w.agent_save({"name": "공유 대상"})
        target = self.w.conversation_create({"members": [agent["id"]]})
        self.db.execute("CREATE TEMP TRIGGER reject_share_audit BEFORE INSERT ON workspace_objects WHEN NEW.kind='document_share_audit' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END")
        before = len(self.events)
        with self.assertRaises(sqlite3.IntegrityError):
            self.w.documents.share({"id": document["id"], "targetConversationId": target["id"], "enabled": True, "expectedRevision": document["revision"]})
        self.assertFalse(self.w.documents.can_read(document, target["id"]))
        self.assertEqual(self.w.documents.share_history(document["id"]), [])
        self.assertEqual(len(self.events), before)

    def test_share_cap_and_duplicate_request_do_not_add_extra_permission_or_audit(self):
        document = self.create()
        agent = self.w.agent_save({"name": "공유 대상"})
        target = self.w.conversation_create({"members": [agent["id"]]})
        with self.db:
            for index in range(100):
                self.w.put("document_share", {"id": document["id"] + ":existing-" + str(index), "documentId": document["id"]})
        request = {"id": document["id"], "targetConversationId": target["id"], "enabled": True, "expectedRevision": document["revision"]}
        with self.assertRaises(ValueError):
            self.w.documents.share(request)
        with self.db:
            self.db.execute("DELETE FROM workspace_objects WHERE kind='document_share' AND id=?", (document["id"] + ":existing-0",))
        self.w.documents.share(request)
        before = len(self.events)
        self.w.documents.share(request)
        self.assertEqual(len(self.events), before)
        self.assertEqual(len(self.w.documents.share_history(document["id"])), 1)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='document_share' AND json_extract(data,'$.documentId')=?", (document["id"],)).fetchone()[0], 100)

    def test_share_history_and_trimming_use_document_id_not_like_pattern(self):
        original = self.create()
        document = {**original, "id": "document_%"}
        agent = self.w.agent_save({"name": "공유 대상"})
        target = self.w.conversation_create({"members": [agent["id"]]})
        with self.db:
            self.w.put("document", document)
            self.w.put("document_share_audit", {"id": "document_other:keep", "documentId": original["id"]})
            for index in range(101):
                self.w.put("document_share_audit", {"id": document["id"] + ":" + str(index), "documentId": document["id"]})
        self.w.documents.share({"id": document["id"], "targetConversationId": target["id"], "enabled": True, "expectedRevision": document["revision"]})
        self.assertEqual(self.w.get("document_share_audit", "document_other:keep")["documentId"], original["id"])
        history = self.w.documents.share_history(document["id"])
        self.assertEqual(len(history), 50)
        self.assertTrue(all(item["documentId"] == document["id"] for item in history))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='document_share_audit' AND json_extract(data,'$.documentId')=?", (document["id"],)).fetchone()[0], 100)

    def test_version_trim_and_delete_do_not_follow_wildcards_or_nested_id_prefixes(self):
        base = self.create()
        subject = {**base, "id": "doc_%"}
        neighbors = [{**base, "id": "doc_other"}, {**base, "id": "doc_%:nested"}]
        with self.db:
            for item in [subject, *neighbors]:
                self.w.put("document", item)
                revision = {**item, "id": item["id"] + ":1"}
                if item is not subject:
                    revision["documentId"] = item["id"]
                self.w.put("document_revision", revision)
                for kind in ("document_share", "document_share_audit"):
                    self.w.put(kind, {"id": item["id"] + ":target", "documentId": item["id"]})
        self.assertEqual([item["revision"] for item in self.w.documents.history(subject["id"])], [1])
        for revision in range(1, 24):
            subject = self.w.documents.save({"id": subject["id"], "expectedRevision": revision, "body": str(revision)})
        self.assertEqual([item["revision"] for item in self.w.documents.history(subject["id"])], list(range(24, 4, -1)))
        for neighbor in neighbors:
            self.assertEqual([item["revision"] for item in self.w.documents.history(neighbor["id"])], [1])
        self.w.documents.delete(subject["id"], subject["revision"])
        self.assertFalse(self.db.execute("SELECT 1 FROM workspace_objects WHERE kind='document_revision' AND json_extract(data,'$.documentId')=?", (subject["id"],)).fetchone())
        for neighbor in neighbors:
            self.assertEqual(self.w.documents.get(neighbor["id"]), neighbor)
            self.assertEqual([item["revision"] for item in self.w.documents.history(neighbor["id"])], [1])
            for kind in ("document_share", "document_share_audit"):
                self.assertEqual(self.w.get(kind, neighbor["id"] + ":target")["documentId"], neighbor["id"])
        for kind in ("document_share", "document_share_audit"):
            self.assertFalse(self.db.execute("SELECT 1 FROM workspace_objects WHERE kind=? AND json_extract(data,'$.documentId')=?", (kind, subject["id"])).fetchone())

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
