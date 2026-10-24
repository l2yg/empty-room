import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.orchestration.service import Room


def spec(role, **options):
    return {"role": role, "kind": "implementation", "spec": "관련 파일을 조사하고 결과를 보고하세요.",
            "ownedFiles": [], "dependencies": [], "completionCriteria": ["결과 보고"], **options}


class WorkerActivationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.room = Room(self.directory.name, lambda event: None)
        self.room.connection = {"providers": [{"id": "codex"}], "models": [
            {"id": "main", "provider": "codex", "default": True, "efforts": [{"reasoningEffort": "high"}], "defaultEffort": "high"},
            {"id": "small", "provider": "codex", "efforts": [{"reasoningEffort": "low"}], "defaultEffort": "low"}]}
        self.configs = [{"mode": "auto", "provider": "codex", "model": "main", "effort": "high"},
                        {"mode": "manual", "provider": "codex", "model": "main", "effort": "high"},
                        {"mode": "auto", "provider": "codex"}]
        self.run = {"id": "run", "status": "planning", "projectRoot": self.directory.name, "maxWorkers": 3,
                    "provider": "codex", "model": "main", "effort": "high", "workerConfigs": copy.deepcopy(self.configs),
                    "workers": [], "messages": [], "sequence": 0, "demo": False}

    async def asyncTearDown(self):
        await self.room.close()
        self.directory.cleanup()

    def assign(self, workers):
        self.room.assign_workers(self.run, {"response": "배정", "workers": workers})

    async def test_only_selected_worker_is_on_and_saved_settings_are_unchanged(self):
        self.assign([spec("조사", power="on", model="small", effort="low"), spec("예비", model="small", effort="low")])
        first, second = self.run["workers"]
        self.assertEqual((first["power"], first["model"], first["effort"]), ("on", "small", "low"))
        self.assertEqual((second["power"], second["model"], second["effort"]), ("off", "main", "high"))
        self.assertEqual(self.run["workerConfigs"], self.configs)
        self.assertEqual(self.room.client.sessions, {})
        self.room.control_worker(self.run, {"workerId": second["id"], "action": "on"})
        self.assertEqual(self.run["messages"][-1]["to"], second["id"])
        self.room.control_worker(self.run, {"workerId": second["id"], "action": "on"})
        self.assertEqual(len(self.run["messages"]), 1)

    async def test_invalid_model_or_effort_is_rejected_atomically(self):
        for options in ({"model": "missing"}, {"model": "small", "effort": "high"}, {"power": "invalid"}):
            with self.assertRaises(ValueError):
                self.assign([spec("조사", **{"power": "on", **options})])
            self.assertEqual(self.run["workers"], [])
            self.assertNotIn("plan", self.run)

    async def test_nonempty_plan_cannot_silently_finish_with_every_worker_off(self):
        with self.assertRaises(ValueError):
            self.assign([spec("조사")])

    async def test_additional_worker_respects_slot_ownership_and_limit(self):
        self.assign([spec("처음", power="on", ownedFiles=["one.py"])])
        self.run["status"] = "running"
        original = copy.deepcopy(self.run["workers"][0])
        self.assign([spec("추가", power="on", model="small")])
        self.assertEqual(self.run["workers"][0], original)
        self.assertEqual(self.run["workers"][1]["model"], "main")
        self.assertEqual(self.run["messages"][-1]["to"], "worker-2")
        before = copy.deepcopy(self.run)
        with self.assertRaises(ValueError):
            self.assign([spec("중복", power="on", ownedFiles=["one.py"])])
        self.assertEqual(self.run, before)
        with self.assertRaises(ValueError):
            self.assign([spec("셋"), spec("넷")])
        self.assertEqual(self.run, before)
        with patch("apps.domains.orchestration.service.mailbox.send", side_effect=ValueError("queue full")):
            with self.assertRaises(ValueError):
                self.assign([spec("셋", power="on")])
        self.assertEqual(self.run, before)

    async def test_selected_auto_model_reaches_thread_and_turn(self):
        self.assign([spec("조사", power="on", model="small", effort="low")])
        member = self.run["workers"][0]
        self.room.client.request = AsyncMock(return_value={"thread": {"id": "thread"}})
        member["threadId"] = await self.room.thread(self.run, member, "조사", False)
        self.assertEqual(self.room.client.request.call_args.args[1]["model"], "small")

        async def complete(method, params):
            self.assertTrue(member["turnActive"])
            member["output"] = "완료"
            self.room.turns[params["threadId"]].set_result(None)
            return {"turn": {"id": "turn"}}

        self.room.client.request = AsyncMock(side_effect=complete)
        await self.room.turn(self.run, member, "조사")
        packet = self.room.client.request.call_args.args[1]
        self.assertEqual((packet["model"], packet["effort"]), ("small", "low"))
        self.assertEqual(self.run["executionMetrics"]["workerTurns"], 1)
        self.assertFalse(member["turnActive"])

    async def test_off_drains_current_turn_without_marking_work_complete(self):
        self.assign([spec("조사", power="on")])
        member = self.run["workers"][0]
        member["status"] = "running"
        self.room.control_worker(self.run, {"workerId": member["id"], "action": "off"})
        self.assertEqual((member["power"], member["status"]), ("draining", "running"))

    async def test_scheduler_does_not_launch_standby_worker(self):
        self.assign([spec("실행", power="on"), spec("예비")])
        self.run["status"] = "running"

        async def finish(run, member, followup=None):
            member["status"] = "completed"

        self.room.work = AsyncMock(side_effect=finish)
        await self.room.run_workers(self.run, {"id": "coordinator"})
        self.room.work.assert_awaited_once()
        self.assertEqual(self.room.work.call_args.args[1]["id"], "worker-1")
        self.assertEqual(self.run["workers"][1]["status"], "pending")

    async def test_accept_cannot_hide_started_unfinished_work_by_switching_it_off(self):
        self.assign([spec("실행", power="on")])
        self.run.update(prompt="조사", approvals=[], automation={"memory": False}, summary="", error=None)
        self.room.client.command = AsyncMock()
        self.room.client.request = AsyncMock(return_value={"thread": {"id": "coordinator-thread"}})
        self.room.turn = AsyncMock(side_effect=[json.dumps(self.run["plan"]), json.dumps({"action": "accept", "summary": "완료", "message": "", "workerId": ""})])
        self.room.interrupt_run = AsyncMock()

        async def stop_pending_work(run, coordinator):
            run["workers"][0].update(power="off", status="waiting", startedAt=1)
            for message in run["messages"]:
                if message.get("queueState"):
                    message["queueState"] = "acknowledged"

        self.room.run_workers = AsyncMock(side_effect=stop_pending_work)
        await self.room.execute(self.run)
        self.assertEqual(self.run["status"], "failed", self.run.get("error"))
        self.assertIn("미해결", self.run["error"])
