import asyncio
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace


class AgentWorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.events = []
        self.workspace = AgentWorkspace(self.db, self.events.append)

    def tearDown(self):
        self.db.close()

    def agent(self, name="조사", **values):
        return self.workspace.agent_save({"name": name, **values})

    def test_retry_only_failed_targets_is_durable_and_idempotent(self):
        first, second = self.agent(), self.agent("검증")
        chat = self.workspace.conversation_create({"members": [first["id"], second["id"]]})
        source = self.workspace.message_send({"conversationId": chat["id"], "body": "요약", "targets": chat["members"], "clientOperationId": "original"})
        for agent, status in ((first, "completed"), (second, "failed")):
            asyncio.run(self.workspace.call("workspace.runtime.delivery", {"id": source["id"], "agentId": agent["id"], "status": status}))
        retry = self.workspace.message_retry({"id": source["id"], "clientOperationId": "retry"})
        self.assertEqual(retry["targets"], [second["id"]])
        self.assertEqual(retry["retryOf"], source["id"])
        self.assertEqual(retry["body"], source["body"])
        self.assertNotEqual(retry["id"], source["id"])
        self.assertEqual(self.workspace.get("message", source["id"])["deliveries"][first["id"]]["status"], "completed")
        count = sum(event["type"] == "workspace.execute" for event in self.events)
        self.assertEqual(self.workspace.message_retry({"id": source["id"], "clientOperationId": "retry"})["id"], retry["id"])
        self.assertEqual(sum(event["type"] == "workspace.execute" for event in self.events), count)
        restarted = AgentWorkspace(self.db, self.events.append)
        self.assertEqual(restarted.message_retry({"id": source["id"], "clientOperationId": "retry"})["id"], retry["id"])

    def test_retry_rejects_active_assistant_archived_and_reused_operations(self):
        agent = self.agent();chat = self.workspace.conversation_create({"members": [agent["id"]]})
        source = self.workspace.message_send({"conversationId": chat["id"], "body": "요약", "clientOperationId": "original"})
        with self.assertRaises(ValueError):
            self.workspace.message_retry({"id": source["id"], "clientOperationId": "new"})
        assistant = self.workspace.runtime_message({"id": "assistant", "conversationId": chat["id"], "senderId": agent["id"], "body": "응답", "status": "failed"})
        with self.assertRaises(ValueError):
            self.workspace.message_retry({"id": assistant["id"], "clientOperationId": "new"})
        self.workspace.cancel_messages(chat["id"])
        with self.assertRaises(ValueError):
            self.workspace.message_retry({"id": source["id"], "clientOperationId": "original"})
        self.workspace.conversation_update({"id": chat["id"], "archived": True})
        with self.assertRaises(ValueError):
            self.workspace.message_retry({"id": source["id"], "clientOperationId": "new"})

    def test_stream_updates_use_message_identity_without_scanning_unrelated_history(self):
        agent = self.agent()
        chat = self.workspace.conversation_create({"members": [agent["id"]]})
        other = self.agent("다른 담당")
        other_chat = self.workspace.conversation_create({"members": [other["id"]]})
        with self.db:
            self.db.execute("INSERT INTO workspace_objects VALUES('message','unrelated','not valid json')")
        params = {"id": "stream", "conversationId": chat["id"], "senderId": agent["id"], "body": "첫 조각"}
        first = self.workspace.runtime_message(params)
        second = self.workspace.runtime_message({**params, "body": "전체 응답", "status": "completed"})
        self.assertEqual(second["createdAt"], first["createdAt"])
        self.assertEqual(second["body"], "전체 응답")
        self.assertEqual(self.workspace.get("conversation", chat["id"])["unread"], 1)
        with self.assertRaisesRegex(ValueError, "덮어쓸"):
            self.workspace.runtime_message({**params, "conversationId": other_chat["id"], "senderId": other["id"]})

    def test_search_finds_attachment_only_messages_and_artifacts_by_filename_after_restart(self):
        agent = self.agent()
        chat = self.workspace.conversation_create({"members": [agent["id"]]})
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "분기_REVIEW.txt"
            file.write_text("검증", encoding="utf-8")
            attachment = {"id": "search-file", "path": str(file), "name": file.name, "kind": "text", "size": file.stat().st_size}
            message = self.workspace.message_send({"conversationId": chat["id"], "body": "", "attachments": [attachment], "clientOperationId": "file-search"})
            asyncio.run(self.workspace.call("workspace.runtime.artifact", {"id": "artifact-search", "conversationId": chat["id"], "senderId": agent["id"], "attachment": attachment}))
            restarted = AgentWorkspace(self.db, self.events.append)
            result = asyncio.run(restarted.call("workspace.search", {"query": "review"}))
            self.assertEqual([item["id"] for item in result["messages"]], [message["id"]])
            self.assertEqual(result["files"][0]["attachment"]["name"], "분기_REVIEW.txt")
            empty = asyncio.run(restarted.call("workspace.search", {"query": "없는 파일"}))
            self.assertEqual(empty, {"agents": [], "messages": [], "files": [], "documents": []})

    def test_search_preserves_unicode_fold_and_individual_attachment_boundaries(self):
        agent = self.agent(name="Straße 조사", instructions="혼합 대소문자 확인")
        deleted = self.agent(name="STRASSE 삭제됨")
        with self.db:
            self.workspace.put("agent", {**deleted, "deletedAt": 1})
            self.workspace.put("message", {"id": "unicode-body", "body": "Straße 원문", "attachments": [], "createdAt": 5})
            self.workspace.put("message", {"id": "unicode-file", "body": "", "attachments": [{"name": "보고_STRASSE.txt"}], "createdAt": 4})
            self.workspace.put("message", {"id": "separate-files", "body": "", "attachments": [{"name": "foo"}, {"name": "bar"}], "createdAt": 3})
            self.workspace.put("artifact", {"id": "unicode-artifact", "attachment": {"name": "Straße.txt"}, "createdAt": 2})
        original = self.workspace.all

        def guarded(kind):
            if kind in {"agent", "message", "artifact"}:
                raise AssertionError("검색에 전체 객체 목록을 사용했습니다.")
            return original(kind)

        self.workspace.all = guarded
        result = asyncio.run(self.workspace.call("workspace.search", {"query": "STRASSE"}))
        self.assertEqual([item["id"] for item in result["agents"]], [agent["id"]])
        self.assertEqual([item["id"] for item in result["messages"]], ["unicode-body", "unicode-file"])
        self.assertEqual([item["id"] for item in result["files"]], ["unicode-artifact"])
        separated = asyncio.run(self.workspace.call("workspace.search", {"query": "foo bar"}))
        self.assertEqual(separated["messages"], [])

    def test_search_limits_and_equal_timestamp_order_match_original_contract(self):
        with self.db:
            for index in range(102):
                self.workspace.put("message", {"id": "message-" + str(index), "body": "검색 대상", "attachments": [], "createdAt": 7})
                self.workspace.put("artifact", {"id": "artifact-" + str(index), "attachment": {"name": "검색 대상.txt"}, "createdAt": 7})
        result = asyncio.run(self.workspace.call("workspace.search", {"query": "검색 대상"}))
        self.assertEqual([item["id"] for item in result["messages"]], ["message-" + str(index) for index in range(100)])
        self.assertEqual([item["id"] for item in result["files"]], ["artifact-" + str(index) for index in range(100)])

    def test_durable_agents_and_direct_conversation_reuse(self):
        agent = self.agent(projectRoot="C:/work/project")
        direct = self.workspace.conversation_create({"members": [agent["id"]]})
        self.assertEqual(self.workspace.conversation_create({"members": [agent["id"]]})["id"], direct["id"])
        restarted = AgentWorkspace(self.db, self.events.append)
        self.assertEqual(restarted.snapshot()["agents"][0]["projectRoot"], "C:/work/project")
        self.assertEqual(restarted.snapshot()["conversations"][0]["id"], direct["id"])

    def test_waiting_delivery_is_visible_and_remains_cancellable(self):
        agent = self.agent()
        chat = self.workspace.conversation_create({"members": [agent["id"]]})
        message = self.workspace.message_send({"conversationId": chat["id"], "body": "확인", "clientOperationId": "waiting"})
        waiting = asyncio.run(self.workspace.call("workspace.runtime.delivery", {"id": message["id"], "agentId": agent["id"], "status": "waiting"}))
        self.assertEqual(waiting["status"], "waiting")
        self.assertIsNone(waiting["deliveries"][agent["id"]]["endedAt"])
        self.workspace.cancel_messages(chat["id"])
        self.assertEqual(self.workspace.get("message", message["id"])["status"], "interrupted")

    def test_model_effort_survives_partial_edits_and_can_be_cleared(self):
        agent = self.agent(model="saved-model", effort="provider-specific")
        self.workspace.agent_save({"id": agent["id"], "pinned": True})
        restarted = AgentWorkspace(self.db, self.events.append)
        self.assertEqual(restarted.get("agent", agent["id"])["effort"], "provider-specific")
        with self.assertRaises(ValueError):
            restarted.agent_save({"id": agent["id"], "effort": 1})
        self.assertEqual(restarted.agent_save({"id": agent["id"], "effort": ""})["effort"], "")

    def test_pin_hide_and_archived_direct_restore_keep_identity_and_prefer_recent_chat(self):
        agent = self.agent()
        first = self.workspace.conversation_create({"members": [agent["id"]]})
        self.workspace.conversation_update({"id": first["id"], "archived": True})
        second = self.workspace.conversation_create({"members": [agent["id"]]})
        self.assertNotEqual(first["id"], second["id"])
        self.workspace.conversation_update({"id": first["id"], "archived": False})
        self.assertEqual(self.workspace.conversation_create({"members": [agent["id"]]})["id"], first["id"])
        self.workspace.agent_save({"id": agent["id"], "pinned": True, "hidden": True})
        restarted = AgentWorkspace(self.db, self.events.append)
        stored = restarted.get("agent", agent["id"])
        self.assertTrue(stored["pinned"] and stored["hidden"])
        self.assertEqual(len(restarted.all("conversation")), 2)

    def test_cancel_marks_pending_targets_and_terminal_delivery_cannot_be_overwritten(self):
        a, b = self.agent(), self.agent("동료")
        chat = self.workspace.conversation_create({"members": [a["id"], b["id"]]})
        message = self.workspace.message_send({"conversationId": chat["id"], "body": "작업", "targets": [a["id"], b["id"]], "clientOperationId": "cancel-root"})
        asyncio.run(self.workspace.call("workspace.runtime.delivery", {"id": message["id"], "agentId": a["id"], "status": "completed"}))
        completed = self.workspace.get("message", message["id"])["deliveries"][a["id"]]
        self.workspace.cancel_messages(chat["id"])
        cancelled = self.workspace.get("message", message["id"])
        self.assertEqual(cancelled["deliveries"][a["id"]], completed)
        self.assertEqual(cancelled["deliveries"][b["id"]]["status"], "interrupted")
        asyncio.run(self.workspace.call("workspace.runtime.delivery", {"id": message["id"], "agentId": b["id"], "status": "completed"}))
        self.assertEqual(self.workspace.get("message", message["id"]), cancelled)
        with self.assertRaisesRegex(ValueError, "중단"):
            self.workspace.runtime_handoff({"conversationId": chat["id"], "senderId": a["id"], "targetId": b["id"], "rootId": message["id"], "operationId": "late", "body": "늦은 인계"})

    def test_result_owner_requires_membership_and_communication_permission(self):
        owner = self.agent()
        specialist = self.agent("검증", canCommunicate=False)
        with self.assertRaisesRegex(ValueError, "결과 책임자"):
            self.workspace.conversation_create({"members": [owner["id"], specialist["id"]], "resultOwnerId": specialist["id"]})
        group = self.workspace.conversation_create({"members": [owner["id"], specialist["id"]]})
        self.assertEqual(group["resultOwnerId"], owner["id"])

    def test_idempotent_send_persists_before_execution_and_does_not_duplicate_delivery(self):
        agent = self.agent()
        chat = self.workspace.conversation_create({"members": [agent["id"]]})
        request = {"conversationId": chat["id"], "body": "현재 자료를 조사해", "clientOperationId": "send-1"}
        first = self.workspace.message_send(request)
        second = self.workspace.message_send(request)
        self.assertEqual(first["id"], second["id"])
        self.assertEqual(len(self.workspace.all("message")), 1)
        self.assertEqual(len([event for event in self.events if event["type"] == "workspace.execute"]), 1)
        self.assertEqual(self.workspace.get("message", first["id"])["status"], "queued")

    def test_archived_conversation_and_cross_conversation_replies_are_rejected(self):
        a, b = self.agent("A"), self.agent("B")
        one = self.workspace.conversation_create({"members": [a["id"]]})
        two = self.workspace.conversation_create({"members": [b["id"]]})
        message = self.workspace.message_send({"conversationId": one["id"], "body": "조사", "clientOperationId": "first"})
        with self.assertRaisesRegex(ValueError, "같은 대화"):
            self.workspace.message_send({"conversationId": two["id"], "body": "답변", "replyTo": message["id"], "clientOperationId": "second"})
        self.workspace.conversation_update({"id": one["id"], "archived": True})
        with self.assertRaisesRegex(ValueError, "보관"):
            self.workspace.message_send({"conversationId": one["id"], "body": "조사", "clientOperationId": "third"})

    def test_invalid_boolean_and_member_types_do_not_change_state(self):
        with self.assertRaises(ValueError):
            self.agent(canCommunicate="false")
        with self.assertRaises(ValueError):
            self.workspace.conversation_create({"members": [{"id": "not-a-string"}]})
        self.assertEqual(self.workspace.snapshot(), {"agents": [], "conversations": []})

    def test_permission_tool_is_opt_in_and_survives_partial_edit_and_restart(self):
        agent = self.agent()
        self.assertFalse(agent["requestPermissions"])
        saved = self.workspace.agent_save({"id": agent["id"], "requestPermissions": True})
        self.assertTrue(saved["requestPermissions"])
        self.workspace.agent_save({"id": agent["id"], "name": "새 이름"})
        restarted = AgentWorkspace(self.db, self.events.append)
        self.assertTrue(restarted.get("agent", agent["id"])["requestPermissions"])
        for value in ("true", 1, None):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.workspace.agent_save({"id": agent["id"], "requestPermissions": value})
        with self.assertRaises(ValueError):
            self.workspace.agent_save({"id": agent["id"], "provider": "gemini"})
        self.assertFalse(self.workspace.agent_save({"id": agent["id"], "requestPermissions": False})["requestPermissions"])

    def test_result_owner_communication_cannot_be_disabled_for_active_conversation(self):
        agent = self.agent()
        chat = self.workspace.conversation_create({"members": [agent["id"]]})
        with self.assertRaisesRegex(ValueError, "결과 담당자"):
            self.workspace.agent_save({"id": agent["id"], "canCommunicate": False})
        self.assertTrue(self.workspace.get("agent", agent["id"])["canCommunicate"])
        self.workspace.conversation_update({"id": chat["id"], "archived": True})
        self.assertFalse(self.workspace.agent_save({"id": agent["id"], "canCommunicate": False})["canCommunicate"])
        with self.assertRaisesRegex(ValueError, "소통 권한"):
            self.workspace.conversation_update({"id": chat["id"], "archived": False})
        self.assertTrue(self.workspace.get("conversation", chat["id"])["archived"])
        self.workspace.agent_save({"id": agent["id"], "canCommunicate": True})
        self.assertFalse(self.workspace.conversation_update({"id": chat["id"], "archived": False})["archived"])

    def test_attachment_only_message_and_library_survive_recreation(self):
        agent, other = self.agent(), self.agent("다른 대화")
        chat = self.workspace.conversation_create({"members": [agent["id"]]})
        unrelated = self.workspace.conversation_create({"members": [other["id"]]})
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "result.txt"
            file.write_text("첨부 검증", encoding="utf-8")
            attachment = {"id": "attachment-1", "path": str(file), "name": file.name, "kind": "text", "size": file.stat().st_size}
            message = self.workspace.message_send({"conversationId": chat["id"], "body": "", "attachments": [attachment], "clientOperationId": "attachment-send"})
            self.assertEqual(message["attachments"], [attachment])
            artifact = {"id": "artifact-1", "conversationId": chat["id"], "senderId": agent["id"], "attachment": attachment}
            asyncio.run(self.workspace.call("workspace.runtime.artifact", artifact))
            restarted = AgentWorkspace(self.db, self.events.append)
            library = asyncio.run(restarted.call("workspace.library", {"conversationId": chat["id"]}))
            self.assertEqual(len(library), 2)
            self.assertEqual(asyncio.run(restarted.call("workspace.library", {"conversationId": unrelated["id"]})), [])
            with self.assertRaises(ValueError):
                asyncio.run(restarted.call("workspace.runtime.artifact", {**artifact, "senderId": other["id"]}))
            file.unlink()
            with self.assertRaisesRegex(ValueError, "찾을 수 없습니다"):
                restarted.message_send({"conversationId": chat["id"], "body": "", "attachments": [attachment], "clientOperationId": "missing"})

    def test_handoff_is_durable_idempotent_and_bound_to_same_conversation(self):
        owner, reviewer = self.agent(), self.agent("검증", canCommunicate=False)
        chat = self.workspace.conversation_create({"members": [owner["id"], reviewer["id"]]})
        root = self.workspace.message_send({"conversationId": chat["id"], "body": "조사해", "clientOperationId": "root"})
        request = {"conversationId": chat["id"], "senderId": owner["id"], "targetId": reviewer["id"], "rootId": root["id"], "operationId": "handoff-1", "body": "검증해"}
        handoff = self.workspace.runtime_handoff(request)
        self.assertEqual(self.workspace.runtime_handoff(request)["id"], handoff["id"])
        self.assertEqual(handoff["targets"], [reviewer["id"]])
        self.assertEqual(len([event for event in self.events if event["type"] == "workspace.execute"]), 2)
        with self.assertRaises(ValueError):
            self.workspace.runtime_handoff({**request, "targetId": owner["id"], "operationId": "self"})

    def test_shared_root_limits_ping_pong_across_multiple_agent_turns(self):
        owner, reviewer = self.agent(), self.agent("검증")
        chat = self.workspace.conversation_create({"members": [owner["id"], reviewer["id"]]})
        root = self.workspace.message_send({"conversationId": chat["id"], "body": "조사해", "clientOperationId": "root"})
        for index in range(24):
            sender, target = (owner, reviewer) if index % 2 == 0 else (reviewer, owner)
            self.workspace.runtime_handoff({"conversationId": chat["id"], "senderId": sender["id"], "targetId": target["id"], "rootId": root["id"], "operationId": str(index), "body": "결과 인계"})
        with self.assertRaisesRegex(ValueError, "24회"):
            self.workspace.runtime_handoff({"conversationId": chat["id"], "senderId": owner["id"], "targetId": reviewer["id"], "rootId": root["id"], "operationId": "overflow", "body": "추가 인계"})

    def test_late_running_delivery_cannot_overwrite_completion_or_its_duration(self):
        agent = self.agent()
        chat = self.workspace.conversation_create({"members": [agent["id"]]})
        message = self.workspace.message_send({"conversationId": chat["id"], "body": "조사", "clientOperationId": "clock"})
        request = {"id": message["id"], "agentId": agent["id"], "status": "completed"}
        complete = asyncio.run(self.workspace.call("workspace.runtime.delivery", request))
        late = asyncio.run(self.workspace.call("workspace.runtime.delivery", {**request, "status": "running"}))
        self.assertEqual(late["status"], "completed")
        self.assertEqual(late["deliveries"], complete["deliveries"])
        self.assertIsNotNone(late["deliveries"][agent["id"]]["endedAt"])

    def test_restart_marks_unfinished_messages_interrupted_without_reexecution(self):
        agent = self.agent()
        chat = self.workspace.conversation_create({"members": [agent["id"]]})
        message = self.workspace.message_send({"conversationId": chat["id"], "body": "계속 작업", "clientOperationId": "recovery"})
        events = []
        restored = AgentWorkspace(self.db, events.append)
        result = restored.get("message", message["id"])
        self.assertEqual(result["status"], "interrupted")
        self.assertEqual(result["deliveries"][agent["id"]]["status"], "interrupted")
        self.assertFalse(events)
