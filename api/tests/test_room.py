import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.core.storage import Storage
from apps.domains.orchestration.policy import canonical_file, validate_plan
from apps.domains.orchestration.service import Room


def worker(role, files=None, deps=None, kind="implementation"):
    return {"role": role, "kind": kind, "spec": "조사하고 결과를 공유하세요.", "ownedFiles": files or [],
            "dependencies": deps or [], "completionCriteria": ["조사 결과 보고"], "power": "on"}


class FakeCli:
    def __init__(self, room):
        self.room = room
        self.counter = 0
        self.interrupted = []

    async def command(self, action, params):
        return {}

    async def request(self, method, params, timeout=45):
        if method == "thread/start":
            self.counter += 1
            return {"thread": {"id": str(self.counter)}}
        if method == "turn/interrupt":
            self.interrupted.append(params)
            return {}
        if method == "turn/start":
            thread_id = params["threadId"]
            run, context = self.room.contexts[thread_id]
            turn_id = "turn-" + thread_id
            await self.room.on_event("turn/started", {"threadId": thread_id, "turn": {"id": turn_id}})
            inbox = await self.room.on_request("item/tool/call", {"threadId": thread_id, "turnId": turn_id, "tool": "room_inbox", "arguments": {}}, 80)
            if not inbox["success"]:
                raise AssertionError(inbox)
            received = json.loads(inbox["contentItems"][0]["text"])
            if received["ackableMessageIds"]:
                acknowledged = await self.room.on_request("item/tool/call", {"threadId": thread_id, "turnId": turn_id, "tool": "room_ack", "arguments": {"messageIds": received["ackableMessageIds"]}}, 82)
                if not acknowledged["success"]:
                    raise AssertionError(acknowledged)
            if params.get("outputSchema", {}).get("properties", {}).get("workers"):
                text = json.dumps({"response": "두 역할을 배정합니다.", "workers": [worker("조사"), worker("검토", deps=[0], kind="review")]})
            elif params.get("outputSchema"):
                if "response" in params["outputSchema"].get("properties", {}):
                    text = json.dumps({"action": "continue", "response": "인계를 확인했습니다."})
                else:
                    text = json.dumps({"action": "accept", "workerId": "", "message": "", "summary": "실제 보고를 대조했습니다."})
            else:
                if context["id"] == "worker-1":
                    sent = await self.room.on_request("item/tool/call", {"threadId": thread_id, "turnId": turn_id, "tool": "room_send", "arguments": {"to": "worker-2", "body": "조사 결과입니다.", "kind": "handoff"}}, 81)
                    if not sent["success"]:
                        raise AssertionError(sent)
                text = "조사를 마쳤습니다."
            await self.room.on_event("item/completed", {"threadId": thread_id, "item": {"type": "agentMessage", "text": text}})
            await self.room.on_event("turn/completed", {"threadId": thread_id, "turn": {"id": turn_id, "status": "completed"}})
            return {"turn": {"id": turn_id}}
        raise AssertionError(method)

    async def close(self):
        pass


class PolicyTests(unittest.TestCase):
    def test_rejects_escape_and_windows_drive(self):
        with tempfile.TemporaryDirectory() as root:
            for path in ["../secret", "C:/outside/file", "", "/absolute/file"]:
                with self.assertRaises(ValueError):
                    canonical_file(root, path)

    def test_rejects_duplicate_ownership_and_forward_dependency(self):
        with tempfile.TemporaryDirectory() as root:
            for workers in [[worker("하나", ["a.py"]), worker("둘", ["A.py"])], [worker("하나", deps=[1])]]:
                with self.assertRaises(ValueError):
                    validate_plan(root, {"workers": workers}, 4)

    def test_rejects_review_write_and_limit(self):
        with tempfile.TemporaryDirectory() as root:
            with self.assertRaises(ValueError):
                validate_plan(root, {"workers": [worker("리뷰", ["a.py"], kind="review")]}, 4)
            with self.assertRaises(ValueError):
                validate_plan(root, {"workers": [worker("하나"), worker("둘")]}, 1)


class RuntimeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.events = []
        self.room = Room(self.tmp.name, self.events.append)

    async def asyncTearDown(self):
        await self.room.close()
        self.tmp.cleanup()

    async def test_plan_workers_mail_and_early_turn_completion(self):
        self.room.client = FakeCli(self.room)
        self.room.connection = {"connected": True, "account": {"type": "test"}, "defaultProvider": "codex",
                                "providers": [{"id": "codex"}], "models": [{"id": "test", "provider": "codex", "default": True}]}
        run = self.room.start({"projectRoot": self.tmp.name, "prompt": "조사해줘", "maxWorkers": 2})
        await self.room.jobs[run["id"]]
        self.assertEqual(run["status"], "completed", run.get("error"))
        handoff = next(m for m in run["messages"] if m["from"] == "worker-1" and m["to"] == "worker-2")
        self.assertIn("worker-2", handoff["readBy"])
        self.assertTrue(all(w["status"] == "completed" for w in run["workers"]))
        self.assertEqual(self.room.storage.list()[0]["summary"], run["summary"])

    async def test_stop_is_terminal_and_does_not_finish_demo(self):
        run = self.room.start({"projectRoot": self.tmp.name, "prompt": "데모", "demo": True})
        await asyncio.sleep(0)
        await self.room.stop(run)
        self.assertEqual(run["status"], "stopped")
        self.assertFalse(run["summary"])
        self.assertTrue(all(w["status"] == "stopped" for w in run["workers"]))

    async def test_duplicate_start_and_changed_payload(self):
        params = {"projectRoot": self.tmp.name, "prompt": "데모", "demo": True, "clientOperationId": "once"}
        first = self.room.start(params)
        self.assertEqual(self.room.start(params)["id"], first["id"])
        with self.assertRaises(ValueError):
            self.room.start({**params, "prompt": "다른 내용"})
        await asyncio.sleep(0)
        await self.room.stop(first)

    async def test_failed_connection_is_not_reused(self):
        client = self.room.client
        with self.assertRaises(ValueError):
            await self.room.call("cli.connect", {"executable": str(Path(self.tmp.name) / "missing.exe")})
        self.assertIs(self.room.client, client)
        self.assertFalse(self.room.connection["connected"])
        self.assertEqual(self.events, [])
        with self.assertRaises(ValueError):
            self.room.start({"projectRoot": self.tmp.name, "prompt": "연결 없이 실행"})
        self.assertEqual(self.room.runs, {})

    async def test_mail_rejects_unknown_recipient_and_stale_turn(self):
        run = self.room.start({"projectRoot": self.tmp.name, "prompt": "데모", "demo": True})
        await asyncio.sleep(0)
        context = run["workers"][0]
        context["turnId"] = "current"
        self.room.contexts["fake"] = (run, context)
        result = await self.room.on_request("item/tool/call", {"threadId": "fake", "turnId": "current", "tool": "room_send", "arguments": {"to": "outside", "body": "test"}}, 1)
        self.assertFalse(result["success"])
        with self.assertRaises(ValueError):
            await self.room.on_request("item/tool/call", {"threadId": "fake", "turnId": "stale"}, 2)
        await self.room.stop(run)

    async def test_recovery_never_reexecutes_active_run(self):
        run = {"id": "interrupted", "status": "running", "workers": [{"status": "running"}], "approvals": [{"status": "pending"}]}
        self.room.storage.save(run)
        other = Storage(self.tmp.name)
        try:
            recovered = next(r for r in other.list() if r["id"] == "interrupted")
            self.assertEqual(recovered["status"], "stopped")
            self.assertEqual(recovered["approvals"][0]["status"], "cancelled")
        finally:
            other.close()

    async def test_read_only_file_approval_is_declined(self):
        run = self.room.start({"projectRoot": self.tmp.name, "prompt": "데모", "demo": True})
        await asyncio.sleep(0)
        context = run["workers"][0]
        self.room.contexts["fake"] = (run, context)
        result = await self.room.on_request("item/fileChange/requestApproval", {"threadId": "fake", "itemId": "patch"}, 1)
        self.assertEqual(result, {"decision": "decline"})
        await self.room.stop(run)


if __name__ == "__main__":
    unittest.main()
