import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.orchestration.service import Room


class SessionReconnectTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.room = Room(self.directory.name, lambda event: None)
        self.run = {"id": "run", "status": "completed", "projectRoot": self.directory.name, "provider": "codex", "model": "codex:default", "summary": "이전 결과", "error": None,
                    "workers": [{"id": "worker-1", "role": "조사", "provider": "codex", "kind": "implementation", "ownedFiles": [], "mode": "auto", "status": "completed"}]}
        self.room.runs["run"] = self.run

    async def asyncTearDown(self):
        self.room.runs.clear()
        await self.room.close()
        self.directory.cleanup()

    async def restore(self, worker_id="coordinator"):
        return await self.room.call("terminal.restore", {"runId": "run", "workerId": worker_id})

    async def test_restore_rebuilds_tools_without_restarting_old_task(self):
        packet = await self.restore()
        self.assertEqual(self.run["status"], "completed")
        self.assertEqual(packet["input"], [])
        self.assertIn("room_send", {tool["name"] for tool in packet["dynamicTools"]})
        self.assertFalse(self.room.client.sessions[packet["threadId"]]["active"])
        lifecycle = await self.room.call("terminal.lifecycle", {"runId": "run", "threadId": packet["threadId"]})
        self.assertEqual(lifecycle, {"runStatus": "completed", "active": False})
        self.assertEqual(self.room.jobs, {})

    async def test_direct_coordinator_request_uses_normal_message_pipeline(self):
        packet = await self.restore()
        self.room.user_message = AsyncMock(return_value={"id": "message"})
        result = await self.room.call("terminal.continue", {"runId": "run", "threadId": packet["threadId"], "body": "조사 담당에게 인사해줘", "clientOperationId": "once"})
        self.assertEqual(result["id"], "message")
        self.room.user_message.assert_awaited_once_with({"runId": "run", "body": "조사 담당에게 인사해줘", "target": "coordinator", "clientOperationId": "once"})

    async def test_worker_and_unrelated_session_cannot_resume_coordinator(self):
        packet = await self.restore("worker-1")
        with self.assertRaises(ValueError):
            await self.room.call("terminal.continue", {"runId": "run", "threadId": packet["threadId"], "body": "새 요청"})
        with self.assertRaises(ValueError):
            await self.room.call("terminal.lifecycle", {"runId": "run", "threadId": "unrelated"})

    async def test_active_run_is_not_silently_restored(self):
        self.run["status"] = "running"
        with self.assertRaises(ValueError):
            await self.restore()
        self.assertEqual(self.room.client.sessions, {})
