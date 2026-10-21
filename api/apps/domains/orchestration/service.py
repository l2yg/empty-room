import asyncio
import copy
import json
import time
import uuid
from pathlib import Path

from apps.core.storage import Storage
from apps.domains.orchestration.attachments import input_items, validate_attachments
from apps.domains.orchestration.policy import TERMINAL, canonical_file, validate_plan
from apps.domains.orchestration.prompts import ASSIGN_TOOL, COORDINATOR, MAIL_TOOLS, PLAN_SCHEMA, REVIEW_SCHEMA
from apps.integrations.cli.client import CodexClient


def identifier():
    return uuid.uuid4().hex


class Room:
    def __init__(self, directory, emit):
        self.storage = Storage(directory)
        self.runs = {run["id"]: run for run in self.storage.list()}
        self.emit = emit
        self.client = None
        self.connection = {"connected": False, "account": None, "models": []}
        self.contexts = {}
        self.coordinators = {}
        self.turns = {}
        self.approval_waiters = {}
        self.jobs = {}
        self.operations = {}
        self.connect_lock = asyncio.Lock()
        self.proposed_changes = {}

    def publish(self, run):
        run["sequence"] += 1
        run["updatedAt"] = time.time()
        self.storage.save(run)
        self.emit({"type": "run.updated", "run": copy.deepcopy(run)})

    def message(self, run, source, target, body, kind="status", attachments=None):
        if len(body) > 16000:
            raise ValueError("메시지는 16,000자까지 보낼 수 있습니다.")
        message = {"id": identifier(), "from": source, "to": target, "body": body,
                   "kind": kind, "createdAt": time.time(), "readBy": [], "round": run.get("round", 0), "attachments": attachments or []}
        run["messages"].append(message)
        self.publish(run)
        return message

    async def call(self, method, params):
        if not isinstance(params, dict):
            raise ValueError("요청 params는 객체여야 합니다.")
        if method == "runtime.handshake":
            return {"protocolVersion": 1, "ready": True, "connection": self.connection,
                    "settings": self.storage.settings(), "runs": list(self.runs.values())}
        if method == "cli.connect":
            return await self.connect(params.get("executable", ""))
        if method == "cli.status":
            if self.client:
                return await self.refresh_account()
            return self.connection
        if method == "cli.login":
            if not self.client:
                raise ValueError("먼저 CLI에 연결하세요.")
            return await self.client.request("account/login/start", {"type": "chatgpt"})
        if method in {"mcp.status", "mcp.reload"}:
            if not self.client or not self.connection["connected"]:
                raise ValueError("먼저 Codex CLI에 연결하세요.")
            if method == "mcp.reload":
                if any(run["status"] not in TERMINAL for run in self.runs.values()):
                    raise ValueError("진행 중인 작업을 마친 뒤 MCP를 다시 연결하세요.")
                await self.client.request("config/mcpServer/reload", {})
            servers, cursor = [], None
            while True:
                result = await self.client.request("mcpServerStatus/list", {"cursor": cursor, "limit": 100})
                for server in result.get("data", []):
                    tools = server.get("tools") or {}
                    auth = server.get("authStatus")
                    status = "인증 필요" if auth == "notLoggedIn" else "도구 조회됨" if tools else "도구 없음 · 연결 또는 인증 확인 필요"
                    servers.append({"name": server.get("name", "MCP"), "tools": len(tools), "status": status})
                cursor = result.get("nextCursor")
                if not cursor:
                    break
            return {"servers": servers}
        if method == "run.list":
            return list(self.runs.values())
        if method == "run.start":
            return self.start(params)
        if method == "run.configure":
            run = self.get_run(params)
            selection = self.model_selection(params.get("model"), params.get("effort"))
            run.update(selection)
            self.publish(run)
            return run
        if method == "run.get":
            return self.get_run(params)
        if method == "run.stop":
            run = self.get_run(params)
            await self.stop(run)
            return run
        if method == "run.message":
            return await self.user_message(params)
        if method == "approval.resolve":
            return self.resolve_approval(params)
        raise ValueError("지원하지 않는 요청입니다: " + method)

    def get_run(self, params):
        run = self.runs.get(params.get("runId"))
        if not run:
            raise ValueError("실행을 찾을 수 없습니다.")
        return run

    async def connect(self, executable):
        async with self.connect_lock:
            if any(run["status"] not in TERMINAL for run in self.runs.values()):
                raise ValueError("실행을 중단한 뒤 CLI 연결을 변경하세요.")
            if self.client:
                await self.client.close()
            self.coordinators.clear()
            self.client = None
            self.connection = {"connected": False, "account": None, "models": []}
            self.emit({"type": "connection.updated", "connection": self.connection})
            candidate = CodexClient(executable, self.on_event, self.on_request)
            await candidate.start()
            self.client = candidate
            self.connection["connected"] = True
            try:
                await self.refresh_account()
            except Exception:
                await candidate.close()
                self.client = None
                self.connection["connected"] = False
                raise
            settings = self.storage.settings()
            settings["executable"] = executable
            self.storage.settings(settings)
            return self.connection

    async def refresh_account(self):
        result = await self.client.request("account/read", {"refreshToken": False})
        account = result.get("account")
        self.connection["account"] = {"type": account.get("type"), "plan": account.get("planType")} if account else None
        self.connection["requiresAuth"] = result.get("requiresOpenaiAuth", True)
        self.connection["models"] = []
        if account or not self.connection["requiresAuth"]:
            models = await self.client.request("model/list", {"limit": 100})
            self.connection["models"] = [{"id": m.get("model", m.get("id")), "name": m.get("displayName", m.get("id")),
                                           "default": m.get("isDefault", False), "defaultEffort": m.get("defaultReasoningEffort"),
                                           "efforts": m.get("supportedReasoningEfforts", [])} for m in models.get("data", [])]
        self.emit({"type": "connection.updated", "connection": self.connection})
        return self.connection

    def model_selection(self, model=None, effort=None):
        models = self.connection.get("models", [])
        selected = next((item for item in models if item["id"] == model), None) if model else next((item for item in models if item.get("default")), models[0] if models else None)
        if not selected:
            raise ValueError("사용 가능한 모델을 다시 확인해주세요.")
        supported = {item["reasoningEffort"] for item in selected.get("efforts", [])}
        if effort and effort not in supported:
            raise ValueError("이 모델이 제공하는 추론 강도를 선택해주세요.")
        return {"model": selected["id"], "effort": effort or selected.get("defaultEffort")}

    def start(self, params):
        operation = params.get("clientOperationId")
        fingerprint = json.dumps({k: v for k, v in params.items() if k != "clientOperationId"}, sort_keys=True)
        if operation in self.operations:
            previous = self.operations[operation]
            if previous[0] != fingerprint:
                raise ValueError("동일 요청 ID에 다른 내용을 사용할 수 없습니다.")
            return self.runs[previous[1]]
        root = Path(params.get("projectRoot", "")).expanduser().resolve()
        if not params.get("projectRoot") or not root.is_dir():
            raise ValueError("존재하는 프로젝트 폴더를 선택하세요.")
        attachments = validate_attachments(params.get("attachments"))
        prompt = str(params.get("prompt", "")).strip() or ("첨부한 자료를 확인해주세요." if attachments else "")
        if not prompt or len(prompt) > 24000:
            raise ValueError("요청을 1~24,000자로 입력하세요.")
        if any(run["status"] not in TERMINAL for run in self.runs.values()):
            raise ValueError("MVP에서는 작업실 하나만 동시에 실행합니다. 현재 실행을 마치거나 중단하세요.")
        demo = params.get("demo") is True
        if not demo and (not self.client or not self.connection["connected"]):
            raise ValueError("Codex CLI를 연결하거나 데모 모드를 선택하세요.")
        if not demo and not self.connection.get("account") and self.connection.get("requiresAuth", True):
            raise ValueError("Codex 로그인이 필요합니다.")
        limit = int(params.get("maxWorkers", 4))
        if limit < 1 or limit > 4:
            raise ValueError("워커 상한은 1~4명입니다.")
        configs = params.get("workerConfigs")
        if configs is None:
            configs = [{"provider": "codex", "model": ""} for _ in range(limit)]
        if not isinstance(configs, list) or len(configs) != limit or any(not isinstance(item, dict) for item in configs):
            raise ValueError("워커별 설정 수가 워커 상한과 일치해야 합니다.")
        configs = [{"provider": str(item.get("provider", "codex")), "mode": "manual" if item.get("mode") == "manual" else "auto",
                    "model": str(item.get("model") or ""), "effort": item.get("effort") or None} for item in configs]
        if not demo and any(item["provider"] != "codex" for item in configs):
            raise ValueError("선택한 프로바이더의 자동 실행 어댑터가 연결되지 않았습니다. 현재는 Codex 워커를 사용할 수 있습니다.")
        available = {model["id"] for model in self.connection.get("models", [])}
        if not demo and any(item["mode"] == "manual" and item["model"] and item["model"] not in available for item in configs):
            raise ValueError("워커 모델 목록이 변경되었습니다. 워커 설정에서 모델을 다시 선택하세요.")
        selection = self.model_selection(params.get("model"), params.get("effort")) if not demo else {"model": params.get("model"), "effort": None}
        for item in configs:
            if item["mode"] == "manual" and not demo:
                item.update(self.model_selection(item["model"], item["effort"]))
        run = {"id": identifier(), "projectRoot": str(root), "prompt": prompt, "demo": demo,
               "allowWrite": True, "maxWorkers": limit, **selection, "workerConfigs": configs,
               "status": "planning", "sequence": 0, "workers": [], "messages": [], "approvals": [],
               "summary": "", "error": None, "attachments": attachments, "currentAttachments": attachments,
               "createdAt": time.time(), "updatedAt": time.time()}
        self.runs[run["id"]] = run
        if operation:
            self.operations[operation] = (fingerprint, run["id"])
        settings = self.storage.settings()
        settings.update(projectRoot=str(root), model=run["model"], effort=run.get("effort"), maxWorkers=limit, workerConfigs=configs)
        self.storage.settings(settings)
        self.publish(run)
        self.jobs[run["id"]] = asyncio.create_task(self.execute(run))
        return run

    async def execute(self, run):
        try:
            if run["demo"]:
                await self.demo(run)
                return
            coordinator = self.coordinators.get(run["id"])
            request_text = run.get("currentRequest") or run["prompt"]
            if coordinator is None:
                coordinator = {"id": "coordinator", "role": "코디네이터", "threadId": None, "attemptId": identifier(),
                               "status": "running", "kind": "review", "ownedFiles": [], "output": "", "turnId": None}
                instruction = COORDINATOR + f"\n워커 상한은 {run['maxWorkers']}명입니다. 독립적인 작업만 나누세요. 리뷰는 최대 한 명이며 검토 대상 구현에 의존시킵니다.\n"
                instruction += "각 구현 워커는 겹치지 않는 파일 목록을 소유합니다. 읽기 조사 작업은 ownedFiles를 비울 수 있습니다."
                coordinator["threadId"] = await self.thread(run, coordinator, instruction, False)
                self.coordinators[run["id"]] = coordinator
                if run.get("rounds"):
                    history = {"originalRequest": run["prompt"], "originalAttachments": run.get("attachments", []),
                               "rounds": [{"request": item["request"], "summary": item["summary"], "error": item["error"], "attachments": item.get("attachments", [])} for item in run["rounds"]],
                               "messages": [{"from": item["from"], "to": item["to"], "body": item["body"], "attachments": item.get("attachments", [])} for item in run["messages"]]}
                    request_text = "같은 작업실의 대화를 이어갑니다. 다음은 저장된 이전 맥락입니다:\n" + json.dumps(history, ensure_ascii=False) + "\n이번 사용자 요청:\n" + request_text
            else:
                coordinator.update(attemptId=identifier(), status="running", turnId=None)
                self.contexts[coordinator["threadId"]] = (run, coordinator)
                request_text = "같은 작업실의 후속 요청입니다. 이전 대화와 산출물을 바탕으로 이어가세요.\n" + request_text
            plan = None
            for attempt in range(2):
                result = await self.turn(run, coordinator, request_text + ("\n이전 계획이 거절되었습니다. 유효한 계획을 다시 만드세요: " + str(plan) if attempt else ""), PLAN_SCHEMA, run.get("currentAttachments", []))
                try:
                    plan = run.get("plan") or json.loads(result)
                    validate_plan(run["projectRoot"], plan, run["maxWorkers"])
                    break
                except (ValueError, TypeError) as error:
                    plan = str(error)
                    if attempt:
                        raise ValueError("유효한 작업 계획을 만들지 못했습니다: " + plan) from error
            self.message(run, "coordinator", "all", plan["response"] or "작업 계획을 배정했습니다.", "dispatch")
            if not plan["workers"]:
                run.update(status="completed", summary=plan["response"])
                self.publish(run)
                return
            if not run["workers"]:
                self.assign_workers(run, plan)
            run["status"] = "running"
            self.publish(run)
            remaining = set(range(len(run["workers"])))
            while remaining:
                ready = [i for i in remaining if all(run["workers"][d]["status"] == "completed" for d in run["workers"][i]["dependencies"])]
                if not ready:
                    for i in remaining:
                        run["workers"][i].update(status="blocked", error="선행 작업이 완료되지 않았습니다.")
                    break
                await asyncio.gather(*(self.work(run, run["workers"][i]) for i in ready))
                remaining.difference_update(ready)
            for review_round in range(3):
                reports = [{"id": w["id"], "role": w["role"], "status": w["status"], "ownedFiles": w["ownedFiles"],
                            "result": w["output"], "error": w["error"]} for w in run["workers"]]
                text = "원 요청:\n" + run["prompt"] + "\n이번 요청:\n" + (run.get("currentRequest") or run["prompt"]) + "\n워커 보고:\n" + json.dumps(reports, ensure_ascii=False)
                text += "\n필수 메시지:\n" + json.dumps(run["messages"][-40:], ensure_ascii=False)
                text += "\n직접 파일을 읽어 실제 산출물과 완료 조건을 확인하세요. 필요한 수정은 retry와 정확한 workerId·message로 지시하세요. 완료 시 사용자에게 전달할 실질적인 답변을 summary에 작성하세요."
                decision = json.loads(await self.turn(run, coordinator, text, REVIEW_SCHEMA))
                if decision["action"] == "retry" and review_round < 2:
                    worker = next((w for w in run["workers"] if w["id"] == decision["workerId"]), None)
                    if not worker or worker["status"] == "blocked":
                        raise ValueError("유효하지 않거나 차단된 워커에 대한 수정 지시입니다.")
                    self.message(run, "coordinator", worker["id"], decision["message"], "dispatch")
                    await self.work(run, worker, decision["message"])
                    continue
                successful = all(w["status"] == "completed" for w in run["workers"])
                run.update(status="completed" if decision["action"] == "accept" and successful else "failed", summary=decision["summary"])
                if run["status"] == "failed":
                    run["error"] = decision["message"] or "필수 작업의 완료를 확인하지 못했습니다."
                self.publish(run)
                break
        except asyncio.CancelledError:
            if run["status"] != "stopped":
                run["status"] = "stopped"
                self.publish(run)
        except Exception as error:
            self.coordinators.pop(run["id"], None)
            if run["status"] != "stopped":
                run.update(status="failed", error=str(error))
                self.publish(run)
        finally:
            await self.interrupt_run(run)
            for thread_id, context in list(self.contexts.items()):
                if context[0]["id"] == run["id"]:
                    self.contexts.pop(thread_id, None)
            for approval in run["approvals"]:
                if approval["status"] == "pending":
                    approval["status"] = "cancelled"
                    waiter = self.approval_waiters.pop(approval["id"], None)
                    if waiter and not waiter.done():
                        waiter.set_result({"decision": "cancel"})
            self.publish(run)

    def assign_workers(self, run, plan):
        if run["status"] != "planning":
            raise ValueError("초기 계획 단계에서만 역할을 배정할 수 있습니다.")
        validate_plan(run["projectRoot"], plan, run["maxWorkers"])
        if "plan" in run:
            if run["plan"] != plan:
                raise ValueError("초기 역할 배정은 이미 확정되었습니다.")
            return
        run["plan"] = copy.deepcopy(plan)
        configs = run.get("workerConfigs") or [{"provider": "codex", "model": run.get("model")} for _ in range(run["maxWorkers"])]
        run["workers"] = [{**spec, **configs[index], "id": f"worker-{index + 1}", "status": "pending", "output": "",
                           "threadId": None, "turnId": None, "attemptId": None, "error": None}
                          for index, spec in enumerate(plan["workers"])]
        self.publish(run)

    async def thread(self, run, worker, instructions, writable):
        params = {"cwd": run["projectRoot"], "approvalPolicy": "on-request",
                  "sandbox": "workspace-write" if writable else "read-only",
                  "developerInstructions": instructions, "dynamicTools": MAIL_TOOLS + ([ASSIGN_TOOL] if worker["id"] == "coordinator" else []), "ephemeral": True}
        model = run["model"] if worker["id"] == "coordinator" or worker.get("mode", "auto") == "auto" else worker.get("model")
        if model:
            params["model"] = model
        result = await self.client.request("thread/start", params)
        thread_id = result["thread"]["id"]
        self.contexts[thread_id] = (run, worker)
        return thread_id

    async def turn(self, run, worker, text, schema=None, attachments=None):
        if run["status"] == "stopped":
            raise asyncio.CancelledError()
        thread_id = worker["threadId"]
        future = asyncio.get_running_loop().create_future()
        self.turns[thread_id] = future
        worker["output"] = ""
        params = {"threadId": thread_id, "input": input_items(text, attachments or [])}
        selection = run if worker["id"] == "coordinator" or worker.get("mode", "auto") == "auto" else worker
        model = self.model_selection(selection.get("model"), selection.get("effort"))
        params["model"] = model["model"]
        if model["effort"]:
            params["effort"] = model["effort"]
        if schema:
            params["outputSchema"] = schema
        try:
            result = await self.client.request("turn/start", params)
            worker["turnId"] = result["turn"]["id"]
            self.publish(run)
            await asyncio.wait_for(future, 1800)
            return worker["output"]
        finally:
            if not future.done() or future.cancelled() or future.exception() is not None:
                if worker.get("turnId"):
                    await self.safe_interrupt(thread_id, worker["turnId"])
            self.turns.pop(thread_id, None)

    async def work(self, run, worker, followup=None):
        if run["status"] == "stopped":
            return
        worker.update(status="running", attemptId=identifier(), error=None)
        self.publish(run)
        writable = run["allowWrite"] and worker["kind"] == "implementation" and bool(worker["ownedFiles"])
        try:
            if not worker["threadId"]:
                instructions = f"""당신은 empty-room의 {worker['role']}({worker['id']})입니다. 같은 프로젝트에서 다른 워커와 협력합니다.
본인 작업: {worker['spec']}
수정 소유 파일: {json.dumps(worker['ownedFiles'], ensure_ascii=False)}
파일 수정 허용: {writable}. 소유 파일 외 수정은 금지합니다. 필요한 파일이 없으면 coordinator에게 room_send로 인계 요청하세요.
팀원: {json.dumps([{'id': w['id'], 'role': w['role']} for w in run['workers']], ensure_ascii=False)}
작업 시작 전·최종 응답 전에 room_inbox로 메시지를 확인하세요. 필요한 정보를 room_send로 동료에게 보내세요.
다른 에이전트를 생성하지 마세요. 선택되지 않은 테스트·설치·외부 게시는 하지 마세요. AGENTS.md를 따르세요.
완료 조건: {json.dumps(worker['completionCriteria'], ensure_ascii=False)}. 최종 답변에는 실제 결과·수정 파일·미완료 항목을 한국어로 보고하세요.
"""
                worker["threadId"] = await self.thread(run, worker, instructions, writable)
            inbox = [m for m in run["messages"] if m["to"] in {worker["id"], "all"} and m.get("round", 0) == run.get("round", 0)]
            await self.turn(run, worker, (followup or worker["spec"]) + "\n받은 메시지:\n" + json.dumps(inbox[-20:], ensure_ascii=False), attachments=run.get("currentAttachments", []))
            if worker["status"] != "blocked" and run["status"] != "stopped":
                worker["status"] = "completed"
                self.message(run, worker["id"], "coordinator", worker["output"][-16000:], "worker_done")
        except asyncio.CancelledError:
            worker["status"] = "stopped"
            raise
        except Exception as error:
            if worker["status"] != "blocked":
                worker.update(status="failed", error=str(error))
        finally:
            self.publish(run)

    async def on_event(self, method, params):
        if method in {"account/updated", "account/login/completed"}:
            self.emit({"type": "account.changed", "success": params.get("success")})
            return
        if method == "empty-room/disconnected":
            self.coordinators.clear()
            self.connection.update(connected=False, account=None, models=[])
            self.emit({"type": "connection.updated", "connection": self.connection})
            for future in self.turns.values():
                if not future.done():
                    future.set_exception(RuntimeError(params["message"]))
            return
        thread_id = params.get("threadId")
        if thread_id not in self.contexts:
            return
        run, worker = self.contexts[thread_id]
        if run["status"] in {"stopped", "failed", "completed"}:
            return
        if method == "turn/started":
            worker["turnId"] = params["turn"]["id"]
        elif method == "item/agentMessage/delta":
            worker["output"] = (worker["output"] + params.get("delta", ""))[-80000:]
            self.emit({"type": "output.delta", "runId": run["id"], "workerId": worker["id"], "delta": params.get("delta", "")})
        elif method in {"item/started", "item/completed"}:
            item = params.get("item", {})
            if item.get("type") == "fileChange":
                self.proposed_changes[(thread_id, item.get("id"))] = item.get("changes", [])
            if method == "item/completed" and item.get("type") == "agentMessage" and item.get("phase") != "commentary":
                worker["output"] = item.get("text", worker["output"])[-80000:]
            if method == "item/completed" and item.get("type") == "agentMessage" and item.get("phase") == "commentary" and worker["id"] == "coordinator" and item.get("text"):
                self.message(run, "coordinator", "user", item["text"][-16000:], "commentary")
            if item.get("type") == "fileChange" and worker["id"] != "coordinator":
                changes = item.get("changes", [])
                allowed = {p.casefold() for p in worker["ownedFiles"]}
                for change in changes:
                    raw = change.get("path", "")
                    path = Path(raw)
                    if path.is_absolute():
                        try:
                            raw = path.resolve().relative_to(Path(run["projectRoot"])).as_posix()
                        except ValueError:
                            raw = "../outside"
                    try:
                        checked = canonical_file(run["projectRoot"], raw).casefold()
                    except ValueError:
                        checked = ""
                    if not run["allowWrite"] or checked not in allowed:
                        worker.update(status="blocked", error="소유 범위 밖의 변경을 감지했습니다: " + raw)
                        future = self.turns.get(thread_id)
                        if future and not future.done():
                            future.set_exception(RuntimeError(worker["error"]))
                        asyncio.create_task(self.safe_interrupt(thread_id, worker["turnId"]))
                        break
            self.publish(run)
        elif method == "turn/completed":
            future = self.turns.get(thread_id)
            if future and not future.done():
                turn = params.get("turn", {})
                if turn.get("status") == "completed":
                    future.set_result(turn)
                else:
                    error = turn.get("error") or {}
                    future.set_exception(RuntimeError(error.get("message", "턴이 중단되거나 실패했습니다.")))
        elif method == "serverRequest/resolved":
            for approval in run["approvals"]:
                if approval.get("externalId") == params.get("requestId") and approval["status"] == "pending":
                    approval["status"] = "cancelled"
                    future = self.approval_waiters.pop(approval["id"], None)
                    if future and not future.done():
                        future.set_result({"decision": "cancel"})
                    self.publish(run)

    async def on_request(self, method, params, external_id):
        context = self.contexts.get(params.get("threadId"))
        if not context:
            raise ValueError("유효한 작업실 실행 맥락이 없습니다.")
        run, worker = context
        if run["status"] in TERMINAL:
            raise ValueError("종료된 실행의 요청입니다.")
        if params.get("turnId") and worker.get("turnId") and params["turnId"] != worker["turnId"]:
            raise ValueError("현재 실행 시도와 다른 요청입니다.")
        if method == "item/tool/call":
            try:
                args = params.get("arguments", {})
                if isinstance(args, str):
                    args = json.loads(args)
                if params["tool"] == "room_assign":
                    if worker["id"] != "coordinator":
                        raise ValueError("역할 배정은 코디네이터만 할 수 있습니다.")
                    self.assign_workers(run, args)
                    result = {"assigned": True, "workers": [{"id": member["id"], "role": member["role"]} for member in run["workers"]]}
                elif params["tool"] == "room_send":
                    target = args.get("to")
                    if target not in {"coordinator", *[w["id"] for w in run["workers"]]}:
                        raise ValueError("같은 실행의 워커 또는 coordinator만 지정할 수 있습니다.")
                    result = self.message(run, worker["id"], target, str(args.get("body", "")), "handoff")
                elif params["tool"] == "room_inbox":
                    messages = [m for m in run["messages"] if m["to"] in {worker["id"], "all"} and worker["id"] not in m["readBy"]
                                and (worker["id"] == "coordinator" or m.get("round", 0) == run.get("round", 0))]
                    for message in messages:
                        message["readBy"].append(worker["id"])
                    result = {"messages": messages, "members": [{"id": w["id"], "role": w["role"], "status": w["status"]} for w in run["workers"]]}
                    self.publish(run)
                else:
                    raise ValueError("지원하지 않는 작업실 도구입니다.")
                return {"success": True, "contentItems": [{"type": "inputText", "text": json.dumps(result, ensure_ascii=False)}]}
            except Exception as error:
                return {"success": False, "contentItems": [{"type": "inputText", "text": str(error)}]}
        if method == "item/permissions/requestApproval":
            return {"permissions": {}, "scope": "turn"}
        if method == "item/fileChange/requestApproval":
            changes = self.proposed_changes.get((params.get("threadId"), params.get("itemId")), [])
            allowed = {value.casefold() for value in worker["ownedFiles"]}
            if not run["allowWrite"] or worker["kind"] != "implementation" or not changes:
                return {"decision": "decline"}
            for change in changes:
                value = change.get("path", "")
                if Path(value).is_absolute():
                    try:
                        value = Path(value).resolve().relative_to(Path(run["projectRoot"])).as_posix()
                    except ValueError:
                        return {"decision": "decline"}
                try:
                    if canonical_file(run["projectRoot"], value).casefold() not in allowed:
                        return {"decision": "decline"}
                except ValueError:
                    return {"decision": "decline"}
        if method == "mcpServer/elicitation/request":
            return {"action": "decline", "content": None}
        if method not in {"item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/tool/requestUserInput"}:
            raise ValueError("MVP에서 지원하지 않는 서버 요청입니다: " + method)
        approval = {"id": identifier(), "externalId": external_id, "workerId": worker["id"],
                    "attemptId": worker["attemptId"], "turnId": params.get("turnId"), "method": method,
                    "params": params, "status": "pending"}
        run["approvals"].append(approval)
        future = asyncio.get_running_loop().create_future()
        self.approval_waiters[approval["id"]] = future
        previous = worker["status"]
        worker["status"] = "waiting"
        self.publish(run)
        try:
            return await asyncio.wait_for(future, 600)
        except asyncio.TimeoutError:
            approval["status"] = "expired"
            if method == "item/tool/requestUserInput":
                return {"answers": {}}
            return {"decision": "cancel"}
        finally:
            self.approval_waiters.pop(approval["id"], None)
            if worker["status"] == "waiting":
                worker["status"] = previous
            self.publish(run)

    def resolve_approval(self, params):
        run = self.get_run(params)
        approval = next((a for a in run["approvals"] if a["id"] == params.get("approvalId")), None)
        if run["status"] in TERMINAL or not approval or approval["status"] != "pending":
            raise ValueError("만료되었거나 종료된 승인 요청입니다.")
        future = self.approval_waiters.get(approval["id"])
        if not future or future.done():
            raise ValueError("이미 처리된 승인 요청입니다.")
        if approval["method"] == "item/tool/requestUserInput":
            answers = params.get("answers", {})
            valid = {q["id"] for q in approval["params"].get("questions", [])}
            if set(answers) != valid or any(not isinstance(v, str) for v in answers.values()):
                raise ValueError("모든 질문에 답해주세요.")
            result = {"answers": {k: {"answers": [v]} for k, v in answers.items()}}
        else:
            decision = params.get("decision")
            if decision not in {"accept", "decline"}:
                raise ValueError("한 번 허용 또는 거절만 가능합니다.")
            result = {"decision": decision}
        approval["status"] = "resolved"
        future.set_result(result)
        self.publish(run)
        return {"resolved": True}

    async def user_message(self, params):
        run = self.get_run(params)
        attachments = validate_attachments(params.get("attachments"))
        body = str(params.get("body", "")).strip() or ("첨부한 자료를 확인해주세요." if attachments else "")
        operation = params.get("clientOperationId")
        if operation is not None:
            if not isinstance(operation, str) or not operation or len(operation) > 100:
                raise ValueError("메시지 요청 식별자를 확인해주세요.")
            previous = next((message for message in run["messages"] if message.get("clientOperationId") == operation and message["from"] == "user"), None)
            if previous:
                if previous["body"] != body or previous["to"] != params.get("target", "coordinator") or [item["id"] for item in previous.get("attachments", [])] != [item["id"] for item in attachments]:
                    raise ValueError("동일한 요청 식별자로 다른 의견을 보낼 수 없습니다.")
                return previous
        target = params.get("target", "coordinator")
        if target not in {"coordinator", *[w["id"] for w in run["workers"]]}:
            raise ValueError("메시지 수신자를 찾을 수 없습니다.")
        if not body:
            raise ValueError("메시지를 입력하세요.")
        if len(body) > 16000:
            raise ValueError("메시지는 16,000자까지 보낼 수 있습니다.")
        if run["status"] in TERMINAL:
            if target != "coordinator":
                raise ValueError("완료 후 이어가는 요청은 코디네이터에게 보내세요.")
            previous_job = self.jobs.get(run["id"])
            if previous_job and not previous_job.done():
                await asyncio.shield(asyncio.gather(previous_job, return_exceptions=True))
                return await self.user_message(params)
            if any(other["id"] != run["id"] and other["status"] not in TERMINAL for other in self.runs.values()):
                raise ValueError("다른 작업실이 실행 중입니다. 해당 작업을 마치거나 중단한 뒤 이어가세요.")
            if not run["demo"] and (not self.client or not self.connection["connected"]):
                raise ValueError("CLI에 다시 연결한 뒤 이 작업실에서 이어서 보내주세요.")
            if not run["demo"] and not self.connection.get("account") and self.connection.get("requiresAuth", True):
                raise ValueError("Codex 로그인이 필요합니다. 로그인 후 같은 작업실에서 이어갈 수 있습니다.")
            run.setdefault("rounds", []).append({"request": run.get("currentRequest") or run["prompt"], "summary": run["summary"],
                                                  "error": run["error"], "status": run["status"], "attachments": run.get("currentAttachments", []), "workers": copy.deepcopy(run["workers"]), "finishedAt": run["updatedAt"]})
            previous_result = run["summary"] or run["error"]
            if previous_result and not any(message["from"] == "coordinator" and message["body"] == previous_result for message in run["messages"][-2:]):
                self.message(run, "coordinator", "user", previous_result[-16000:], "result")
            run.update(status="planning", summary="", error=None, workers=[], currentRequest=body, currentAttachments=attachments)
            run["round"] = run.get("round", 0) + 1
            run.pop("plan", None)
            message = self.message(run, "user", "coordinator", body, "dispatch", attachments)
            message["delivery"] = "continued"
            if operation:
                message["clientOperationId"] = operation
            self.publish(run)
            self.jobs[run["id"]] = asyncio.create_task(self.execute(run))
            return message
        message = self.message(run, "user", target, body, "dispatch", attachments)
        message["delivery"] = "inbox"
        if operation:
            message["clientOperationId"] = operation
        context = next((w for r, w in self.contexts.values() if r["id"] == run["id"] and w["id"] == target), None)
        if context and context.get("turnId") and context["threadId"] in self.turns:
            self.publish(run)
            try:
                await self.client.request("turn/steer", {"threadId": context["threadId"], "expectedTurnId": context["turnId"],
                                                          "input": input_items(body, attachments)})
                message["delivery"] = "steered"
            except Exception:
                message["delivery"] = "inbox"
        self.publish(run)
        return message

    async def interrupt_run(self, run):
        if self.client:
            requests = []
            for thread_id, (context_run, worker) in list(self.contexts.items()):
                if context_run["id"] == run["id"] and worker.get("turnId") and thread_id in self.turns:
                    requests.append(self.client.request("turn/interrupt", {"threadId": thread_id, "turnId": worker["turnId"]}, timeout=8))
            if requests:
                await asyncio.gather(*requests, return_exceptions=True)

    async def stop(self, run):
        if run["status"] in TERMINAL:
            return
        run["status"] = "stopped"
        for worker in run["workers"]:
            if worker["status"] not in TERMINAL:
                worker["status"] = "stopped"
        self.publish(run)
        await self.interrupt_run(run)
        job = self.jobs.get(run["id"])
        if job and not job.done():
            job.cancel()
            await asyncio.gather(job, return_exceptions=True)

    async def demo(self, run):
        self.message(run, "coordinator", "all", "데모 실행입니다. 실제 CLI·모델 호출과 파일 수정은 없습니다. 워커의 메시지 전달을 확인합니다.", "dispatch")
        for index, role in enumerate(["맥락 조사", "실행 검토"][:run["maxWorkers"]]):
            run["workers"].append({"id": f"worker-{index + 1}", "role": role, "kind": "implementation",
                                   "ownedFiles": [], "status": "running", "output": "", "attemptId": identifier(),
                                   "threadId": None, "turnId": None, "error": None, "dependencies": [], "completionCriteria": []})
        run["status"] = "running"
        self.publish(run)
        await asyncio.sleep(1)
        self.message(run, "worker-1", "worker-2" if len(run["workers"]) > 1 else "coordinator", "요청 맥락을 확인했습니다. 검토 시 사용자 조건을 함께 확인해주세요.", "handoff")
        await asyncio.sleep(1)
        if len(run["workers"]) > 1:
            self.message(run, "worker-2", "worker-1", "맥락을 받았습니다. 완료 조건과 제외 범위를 대조하겠습니다.", "handoff")
        for worker in run["workers"]:
            worker.update(status="completed", output="데모 메시지 전달과 상태 변경을 마쳤습니다. 실제 프로젝트 파일을 조사하거나 수정하지 않았습니다.")
            self.message(run, worker["id"], "coordinator", worker["output"], "worker_done")
        await asyncio.sleep(1)
        run.update(status="completed", summary="데모 완료. 코디네이터의 배정 → 워커 간 메시지 → 보고 수집을 확인했습니다. 실제 작업은 데모를 끄고 Codex를 연결한 뒤 시작하세요.")
        self.publish(run)

    async def safe_interrupt(self, thread_id, turn_id):
        try:
            await self.client.request("turn/interrupt", {"threadId": thread_id, "turnId": turn_id}, timeout=8)
        except Exception:
            pass

    async def close(self):
        for run in self.runs.values():
            if run["status"] not in TERMINAL:
                await self.stop(run)
        if self.client:
            await self.client.close()
        self.storage.close()
