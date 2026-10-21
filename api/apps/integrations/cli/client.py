import asyncio
import json
import os
import subprocess
from pathlib import Path


class CodexClient:
    def __init__(self, executable, on_event, on_request):
        self.executable = executable
        self.on_event = on_event
        self.on_request = on_request
        self.process = None
        self.pending = {}
        self.counter = 0
        self.tasks = []
        self.closed = False
        self.stderr_tail = ""

    async def start(self):
        if not Path(self.executable).is_file():
            raise ValueError("Codex 실행 파일을 찾을 수 없습니다. codex.exe 경로를 선택하세요.")
        self.process = await asyncio.create_subprocess_exec(
            self.executable, "app-server", "--listen", "stdio://",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE, limit=8 * 1024 * 1024,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        self.tasks = [asyncio.create_task(self._read()), asyncio.create_task(self._stderr())]
        try:
            result = await self.request("initialize", {
                "clientInfo": {"name": "empty_room", "title": "empty-room", "version": "0.1.0"},
                "capabilities": {"experimentalApi": True},
            })
            await self.send({"method": "initialized", "params": {}})
            return result
        except BaseException:
            await self.close()
            raise

    async def send(self, message):
        if self.closed or not self.process or self.process.returncode is not None:
            raise RuntimeError("CLI 연결이 종료되었습니다.")
        self.process.stdin.write((json.dumps(message, ensure_ascii=False) + "\n").encode("utf-8"))
        await self.process.stdin.drain()

    async def request(self, method, params, timeout=45):
        self.counter += 1
        key = self.counter
        future = asyncio.get_running_loop().create_future()
        self.pending[key] = future
        try:
            await self.send({"id": key, "method": method, "params": params})
            return await asyncio.wait_for(future, timeout)
        finally:
            self.pending.pop(key, None)

    async def _read(self):
        reason = "Codex 프로세스가 연결을 종료했습니다."
        try:
            while line := await self.process.stdout.readline():
                message = json.loads(line)
                if "method" in message:
                    if "id" in message:
                        task = asyncio.create_task(self._server_request(message))
                        self.tasks.append(task)
                        task.add_done_callback(lambda done: self.tasks.remove(done) if done in self.tasks else None)
                    else:
                        await self.on_event(message["method"], message.get("params", {}))
                elif message.get("id") in self.pending:
                    future = self.pending[message["id"]]
                    if not future.done():
                        if "error" in message:
                            future.set_exception(RuntimeError(message["error"].get("message", "CLI 요청 실패")))
                        else:
                            future.set_result(message.get("result", {}))
        except asyncio.CancelledError:
            raise
        except Exception as error:
            reason = "CLI 메시지 처리 실패: " + str(error)
        finally:
            for future in list(self.pending.values()):
                if not future.done():
                    future.set_exception(RuntimeError(reason))
            if not self.closed:
                await self.on_event("empty-room/disconnected", {"message": reason})

    async def _server_request(self, message):
        try:
            result = await self.on_request(message["method"], message.get("params", {}), message["id"])
            await self.send({"id": message["id"], "result": result})
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if not self.closed:
                await self.send({"id": message["id"], "error": {"code": -32000, "message": str(error)}})

    async def _stderr(self):
        while line := await self.process.stderr.readline():
            self.stderr_tail = (self.stderr_tail + line.decode("utf-8", "replace"))[-4000:]

    async def close(self):
        if self.closed:
            return
        self.closed = True
        if self.process and self.process.returncode is None:
            self.process.stdin.close()
            try:
                await asyncio.wait_for(self.process.wait(), 3)
            except asyncio.TimeoutError:
                if os.name == "nt":
                    killer = await asyncio.create_subprocess_exec(
                        "taskkill", "/PID", str(self.process.pid), "/T", "/F",
                        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
                        creationflags=subprocess.CREATE_NO_WINDOW,
                    )
                    await killer.wait()
                else:
                    self.process.kill()
                await self.process.wait()
        for task in list(self.tasks):
            if task is not asyncio.current_task():
                task.cancel()
        await asyncio.gather(*(task for task in self.tasks if task is not asyncio.current_task()), return_exceptions=True)
