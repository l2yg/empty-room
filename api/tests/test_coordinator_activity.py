import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.orchestration.prompts import PLAN_SCHEMA, REVIEW_SCHEMA, COORDINATION_SCHEMA
from apps.domains.orchestration.service import Room


class CoordinatorActivityTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.events = []
        self.room = Room(self.directory.name, self.events.append)
        self.room.connection = {"models": [{"id": "model", "provider": "codex"}]}
        self.run = {"id": "room", "projectRoot": self.directory.name, "status": "running", "provider": "codex",
                    "model": "model", "workers": [], "messages": [], "sequence": 0}
        self.coordinator = {"id": "coordinator", "threadId": "thread"}

    async def asyncTearDown(self):
        await self.room.close()
        self.directory.cleanup()

    async def test_active_phase_is_published_then_waiting_without_finishing_run(self):
        async def finish(method, params):
            self.assertTrue(self.run["coordinatorTurnActive"])
            self.assertTrue(self.coordinator["turnActive"])
            self.coordinator["output"] = "결과"
            self.room.turns["thread"].set_result(None)
            return {"turn": {"id": "turn"}}

        self.room.client.request = AsyncMock(side_effect=finish)
        for schema, phase in [(PLAN_SCHEMA, "planning"), (REVIEW_SCHEMA, "reviewing"), (COORDINATION_SCHEMA, "coordinating")]:
            self.events.clear()
            await self.room.turn(self.run, self.coordinator, "요청", schema)
            activities = [event["run"]["coordinatorActivity"] for event in self.events if event["type"] == "run.updated"]
            self.assertEqual(activities[0], phase)
            self.assertEqual(activities[-1], "waiting")
            self.assertEqual(self.run["status"], "running")
            self.assertFalse(self.run["coordinatorTurnActive"])
            self.assertFalse(self.coordinator["turnActive"])

    async def test_failed_turn_returns_to_waiting_until_run_error_is_handled(self):
        self.room.client.request = AsyncMock(side_effect=ValueError("연결 실패"))
        with self.assertRaises(ValueError):
            await self.room.turn(self.run, self.coordinator, "요청", PLAN_SCHEMA)
        self.assertEqual(self.run["coordinatorActivity"], "waiting")
        self.assertFalse(self.run["coordinatorTurnActive"])
        self.run["status"] = "failed"
        self.room.publish(self.run)
        self.assertEqual(self.run["coordinatorActivity"], "failed")

    async def test_terminal_run_status_overrides_stale_waiting_activity(self):
        for status in ("completed", "stopped", "failed", "blocked"):
            self.run.update(status=status, coordinatorActivity="waiting", coordinatorTurnActive=True, workers=[{"turnActive": True}])
            self.room.publish(self.run)
            self.assertEqual(self.events[-1]["run"]["coordinatorActivity"], status)
            self.assertFalse(self.run["coordinatorTurnActive"])
            self.assertFalse(self.run["workers"][0]["turnActive"])
