import asyncio
import copy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.core.storage import Storage
from apps.domains.orchestration.context import RoomContext
from apps.domains.orchestration.service import Room


class RoomContextTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.room = Room(self.directory.name, lambda event: None)
        self.notes = self.room.room_context
        self.worker = {"id": "worker-1", "role": "조사", "kind": "implementation", "spec": "파일 조사",
                       "ownedFiles": [], "completionCriteria": ["결과 보고"], "dependencies": [], "provider": "codex",
                       "model": "small", "effort": None, "status": "pending", "power": "on", "threadId": None}
        self.run = {"id": "room", "projectRoot": self.directory.name, "prompt": "기존 동작을 보존하며 조사",
                    "provider": "codex", "model": "main", "allowWrite": False, "status": "running", "round": 0,
                    "workers": [self.worker], "messages": [], "sequence": 0, "automation": {"memory": False}}
        self.coordinator = {"id": "coordinator", "attemptId": "coordinator-attempt"}

    async def asyncTearDown(self):
        await self.room.close()
        self.directory.cleanup()

    def write(self, body="기존 파일을 보존", **options):
        args = {"action": "write", "key": "policy", "category": "constraint", "body": body, "expectedRevision": 0, **options}
        return self.notes.tool(self.run, self.coordinator, args)

    async def test_reopen_and_project_room_isolation(self):
        self.write()
        storage = Storage(self.directory.name)
        try:
            reopened = RoomContext(storage.db)
            self.assertEqual(reopened.snapshot(self.run, "worker-1")["notes"][0]["body"], "기존 파일을 보존")
            for other in ({**self.run, "id": "another"}, {**self.run, "projectRoot": str(Path(self.directory.name) / "other")}):
                self.assertEqual(reopened.snapshot(other, "worker-1")["notes"], [])
        finally:
            storage.close()

    async def test_revisions_preserve_original_and_reject_stale_updates(self):
        self.write()
        self.write("변경된 제약과 이유", expectedRevision=1)
        with self.assertRaises(ValueError):
            self.write("오래된 응답으로 덮어쓰기", expectedRevision=1)
        latest = self.notes.tool(self.run, self.coordinator, {"action": "read", "key": "policy"})
        self.assertEqual(latest["notes"][0]["revision"], 2)
        history = self.notes.tool(self.run, self.coordinator, {"action": "history", "key": "policy"})
        self.assertEqual([note["body"] for note in history["notes"]], ["변경된 제약과 이유", "기존 파일을 보존"])
        self.assertEqual(history["notes"][0]["author"], "coordinator")
        self.assertIn("coordinator-attempt", history["notes"][0]["source"])
        older = self.notes.tool(self.run, self.coordinator, {"action": "history", "key": "policy", "beforeRevision": 2})
        self.assertEqual([note["revision"] for note in older["notes"]], [1])
        original = self.notes.tool(self.run, self.coordinator, {"action": "read", "key": "policy", "revision": 1})
        self.assertEqual(original["notes"][0]["body"], "기존 파일을 보존")

    async def test_worker_cannot_overwrite_shared_or_peer_context(self):
        for scope in ("room", "worker-2"):
            with self.assertRaises(ValueError):
                self.notes.tool(self.run, self.worker, {"action": "write", "scope": scope, "key": "decision", "category": "decision", "body": "임의 변경", "expectedRevision": 0})
        saved = self.notes.tool(self.run, self.worker, {"action": "write", "key": "todo", "category": "next", "body": "남은 조사", "expectedRevision": 0})
        self.assertEqual(saved["scope"], "worker-1")
        self.assertEqual(self.notes.tool(self.run, self.coordinator, {"action": "read", "scope": "worker-1"})["notes"][0]["body"], "남은 조사")
        with self.assertRaises(ValueError):
            self.write(expectedRevision=None)

    async def test_search_matches_literal_terms_and_masks_common_secrets(self):
        self.write("호환 규칙\npassword=sample-secret\nAuthorization: Bearer sample-private-token")
        result = self.notes.tool(self.run, self.coordinator, {"action": "read", "query": "호환"})
        body = result["notes"][0]["body"]
        self.assertNotIn("sample-secret", body)
        self.assertNotIn("sample-private-token", body)
        self.assertEqual(self.notes.tool(self.run, self.coordinator, {"action": "read", "query": "not_found_%"})["notes"], [])

    async def test_snapshot_budget_and_explicit_full_record_lookup(self):
        for index in range(12):
            self.write("가" * 7900, key=f"note-{index}")
        snapshot = self.notes.snapshot(self.run, "worker-1")
        self.assertLessEqual(sum(len(note["body"]) for note in snapshot["notes"]), 10000)
        self.assertGreater(snapshot["omittedCount"], 0)
        self.assertTrue(snapshot["notes"][0]["truncated"])
        full = self.notes.tool(self.run, self.coordinator, {"action": "read", "key": "note-0"})
        self.assertEqual(len(full["notes"][0]["body"]), 7900)
        self.assertFalse(full["notes"][0]["truncated"])

    async def test_handoff_is_idempotent_and_keeps_attempt_history(self):
        self.worker.update(attemptId="attempt-one", status="completed", output="테스트는 실행하지 않았습니다.")
        self.notes.handoff(self.run, self.worker)
        self.notes.handoff(self.run, self.worker)
        self.worker.update(attemptId="attempt-two", status="failed", error="연결 오류", output="")
        self.notes.handoff(self.run, self.worker)
        result = self.notes.tool(self.run, self.worker, {"action": "history", "key": "last-handoff"})
        self.assertEqual(len(result["notes"]), 2)
        self.assertIn("연결 오류", result["notes"][0]["body"])
        self.assertIn("attempt-one", result["notes"][1]["source"])
        with self.assertRaises(ValueError):
            self.notes.tool(self.run, self.worker, {"action": "write", "key": "last-handoff", "category": "progress", "body": "완료", "expectedRevision": 2})

    async def test_new_model_receives_common_context_and_prior_handoff_without_old_thread(self):
        self.write()
        self.worker.update(attemptId="old-attempt", status="completed", output="이전 조사 결과")
        self.notes.handoff(self.run, self.worker)
        self.worker.update(status="pending", model="small", threadId=None)
        self.room.connection = {"models": [{"id": "small", "provider": "codex", "default": True}]}
        packets = []

        async def complete(method, params):
            if method == "thread/start":
                return {"thread": {"id": "new-thread"}}
            packets.append(copy.deepcopy(params))
            self.worker["output"] = "새 모델의 결과, 검증 미실행"
            self.room.turns[params["threadId"]].set_result(None)
            return {"turn": {"id": "new-turn"}}

        self.room.client.request = AsyncMock(side_effect=complete)
        await self.room.work(self.run, self.worker)
        self.assertEqual(self.worker["status"], "completed")
        text = " ".join(item.get("text", "") for item in packets[0]["input"])
        self.assertIn("기존 파일을 보존", text)
        self.assertIn("이전 조사 결과", text)
        latest = self.notes.tool(self.run, self.worker, {"action": "read", "key": "last-handoff"})
        self.assertIn("새 모델의 결과", latest["notes"][0]["body"])

    async def test_cancelled_worker_preserves_handoff_without_restarting(self):
        self.room.client.request = AsyncMock(side_effect=asyncio.CancelledError())
        with self.assertRaises(asyncio.CancelledError):
            await self.room.work(self.run, self.worker)
        note = self.notes.tool(self.run, self.worker, {"action": "read", "key": "last-handoff"})["notes"][0]
        self.assertIn("stopped", note["body"])
        self.assertEqual(self.worker["status"], "stopped")
        self.room.client.request.assert_awaited_once()
