import asyncio
import json
import uuid


def validate_output(value, schema):
    if schema is None:
        return
    kind = schema.get("type")
    if kind == "object":
        if not isinstance(value, dict) or any(key not in value for key in schema.get("required", [])):
            raise ValueError("완료 결과의 필수 필드를 확인하세요.")
        properties = schema.get("properties", {})
        if schema.get("additionalProperties") is False and set(value) - set(properties):
            raise ValueError("완료 결과에 허용되지 않은 필드가 있습니다.")
        for key, item in value.items():
            if key in properties:
                validate_output(item, properties[key])
    elif kind == "array":
        if not isinstance(value, list):
            raise ValueError("완료 결과에 배열이 필요합니다.")
        for item in value:
            validate_output(item, schema.get("items", {}))
    elif kind == "string" and not isinstance(value, str):
        raise ValueError("완료 결과에 문자열이 필요합니다.")
    elif kind == "integer" and (not isinstance(value, int) or isinstance(value, bool)):
        raise ValueError("완료 결과에 정수가 필요합니다.")
    if "enum" in schema and value not in schema["enum"]:
        raise ValueError("허용되지 않은 완료 결과 값입니다.")


class TerminalClient:
    def __init__(self, emit, on_event):
        self.emit = emit
        self.on_event = on_event
        self.pending = {}
        self.sessions = {}
        self.shutting_down = False

    async def command(self, action, params):
        if self.shutting_down:
            return {}
        key = uuid.uuid4().hex
        future = asyncio.get_running_loop().create_future()
        self.pending[key] = future
        self.emit({"type": "terminal.command", "requestId": key, "action": action, "params": params})
        try:
            return await asyncio.wait_for(future, 45)
        finally:
            self.pending.pop(key, None)

    def resolve(self, params):
        future = self.pending.get(params.get("requestId"))
        if future and not future.done():
            if params.get("error"):
                future.set_exception(RuntimeError(params["error"]))
            else:
                future.set_result(params.get("result", {}))
        return {}

    async def request(self, method, params, timeout=45):
        if method == "thread/start":
            key = uuid.uuid4().hex
            self.sessions[key] = {"instructions": params, "turnId": None, "history": [], "terminalSessionId": None}
            return {"thread": {"id": key}}
        session = self.sessions.get(params.get("threadId"))
        if not session:
            raise ValueError("터미널 실행 맥락을 찾을 수 없습니다.")
        if method == "turn/start":
            turn_id = uuid.uuid4().hex
            session.pop("pendingOutput", None)
            session.update(turnId=turn_id, schema=params.get("outputSchema"), active=True)
            await self.on_event("turn/started", {"threadId": params["threadId"], "turn": {"id": turn_id}})
            packet = {**session["instructions"], **params, "turnId": turn_id, "history": session["history"][-12:]}
            while packet["history"] and len(json.dumps(packet["history"], ensure_ascii=False).encode("utf-8")) > 256000:
                packet["history"].pop(0)
            result = await self.command("turn", packet)
            session["terminalSessionId"] = result["id"]
            session["history"].append({"input": params["input"]})
            session["history"] = session["history"][-12:]
            return {"turn": {"id": turn_id}, "terminalSessionId": result["id"]}
        if method == "turn/steer":
            # Live keystroke injection could interrupt a CLI approval or a slash menu.
            # New opinions remain in the bounded inbox and are read through MCP.
            raise ValueError("진행 중 의견은 MCP 수신함으로 전달합니다.")
        if method == "turn/interrupt":
            if params.get("turnId") and params["turnId"] != session.get("turnId"):
                return {}
            session["active"] = False
            session.pop("pendingOutput", None)
            return await self.command("interrupt", {"threadId": params["threadId"], "turnId": params.get("turnId")})
        raise ValueError("지원하지 않는 터미널 동작입니다.")

    def prepare_completion(self, thread_id, turn_id, output):
        session = self.sessions.get(thread_id)
        if not session or not session.get("active") or session["turnId"] != turn_id:
            raise ValueError("현재 진행 중인 턴이 아닙니다.")
        if not isinstance(output, str) or not output.strip() or len(output) > 80000:
            raise ValueError("결과는 1~80,000자 문자열이어야 합니다.")
        if "pendingOutput" in session and session["pendingOutput"] != output:
            raise ValueError("전달 확인 중인 완료 보고를 변경할 수 없습니다.")
        if session.get("schema"):
            validate_output(json.loads(output), session["schema"])
        session["pendingOutput"] = output
        return {"prepared": True, "turnId": turn_id}

    async def complete(self, thread_id, turn_id, output):
        self.prepare_completion(thread_id, turn_id, output)
        session = self.sessions[thread_id]
        session.pop("pendingOutput", None)
        session["active"] = False
        session["history"].append({"output": output})
        session["history"] = session["history"][-12:]
        await self.on_event("item/completed", {"threadId": thread_id, "item": {"type": "agentMessage", "text": output}})
        await self.on_event("turn/completed", {"threadId": thread_id, "turn": {"id": turn_id, "status": "completed"}})
        return {"accepted": True, "turnId": turn_id}

    async def close(self):
        await self.command("close", {})
        self.sessions.clear()
