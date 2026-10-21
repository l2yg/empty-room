import unittest

from apps.integrations.cli.terminal import TerminalClient


class TerminalTransportTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.commands = []
        self.events = []

        async def event(method, params):
            self.events.append((method, params))

        def emit(packet):
            self.commands.append(packet)
            self.client.resolve({"requestId": packet["requestId"], "result": {"id": "actual-pty"}})

        self.client = TerminalClient(emit, event)

    async def test_provider_and_original_terminal_are_preserved(self):
        thread = await self.client.request("thread/start", {"provider": "claude", "cwd": "/project", "dynamicTools": []})
        key = thread["thread"]["id"]
        first = await self.client.request("turn/start", {"threadId": key, "input": [{"text": "조사"}]})
        self.assertEqual(first["terminalSessionId"], "actual-pty")
        self.assertEqual(self.commands[-1]["params"]["provider"], "claude")
        await self.client.complete(key, first["turn"]["id"], "조사 결과")
        await self.client.request("turn/start", {"threadId": key, "input": [{"text": "추가 확인"}]})
        self.assertIn({"output": "조사 결과"}, self.commands[-1]["params"]["history"])

    async def test_invalid_result_does_not_complete_current_turn(self):
        thread = await self.client.request("thread/start", {})
        key = thread["thread"]["id"]
        turn = await self.client.request("turn/start", {"threadId": key, "input": [], "outputSchema": {"type": "object", "required": ["result"], "properties": {"result": {"type": "string"}}, "additionalProperties": False}})
        with self.assertRaises(ValueError):
            await self.client.complete(key, "forged-turn", '{"result":"ok"}')
        with self.assertRaises(ValueError):
            await self.client.complete(key, turn["turn"]["id"], '{}')
        self.assertTrue(self.client.sessions[key]["active"])
        await self.client.complete(key, turn["turn"]["id"], '{"result":"ok"}')
        with self.assertRaises(ValueError):
            await self.client.complete(key, turn["turn"]["id"], '{"result":"duplicate"}')

    async def test_live_opinion_does_not_inject_terminal_keystrokes(self):
        thread = await self.client.request("thread/start", {})
        with self.assertRaises(ValueError):
            await self.client.request("turn/steer", {"threadId": thread["thread"]["id"], "input": []})
        self.assertEqual(self.commands, [])
