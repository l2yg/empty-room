import asyncio
import copy
import json
import time
import uuid
from pathlib import Path

from apps.core.storage import Storage
from apps.domains.orchestration.attachments import input_items, validate_attachments
from apps.domains.orchestration.automation import PROFILES, WORKFLOWS, load_config, route_workers, tool_instructions, workflow_for
from apps.domains.orchestration.context import RoomContext
from apps.domains.orchestration import mailbox
from apps.domains.orchestration.policy import TERMINAL, canonical_file, validate_plan
from apps.domains.orchestration.prompts import ASSIGN_TOOL, CONTROL_TOOL, COORDINATION_SCHEMA, COORDINATOR, MAIL_TOOLS, PLAN_SCHEMA, REVIEW_SCHEMA, SAY_TOOL
from apps.integrations.cli.terminal import TerminalClient
from apps.domains.workspace import AgentWorkspace
from apps.domains.workspace_legacy import WorkspaceLegacy


def identifier():
    return uuid.uuid4().hex


class Room:
    def __init__(self, directory, emit):
        self.storage = Storage(directory)
        self.workspace = AgentWorkspace(self.storage.db, emit)
        WorkspaceLegacy(self.workspace).migrate()
        self.memory = self.workspace.memory
        self.room_context = RoomContext(self.storage.db)
        self.runs = {run["id"]: run for run in self.storage.list()}
        self.emit = emit
        self.client = TerminalClient(emit, self.on_event)
        self.connection = {"connected": False, "account": None, "models": []}
        self.contexts = {}
        self.coordinators = {}
        self.turns = {}
        self.approval_waiters = {}
        self.jobs = {}
        self.operations = {}
        self.proposed_changes = {}
        self.mail_events = {}

    def publish(self, run):
        if run["status"] in TERMINAL:
            run["coordinatorActivity"] = run["status"]
            run["coordinatorTurnActive"] = False
            for member in run.get("workers", []):
                member["turnActive"] = False
        if run["status"] in TERMINAL and run.get("orchestrationStartedAt") and not run.get("orchestrationEndedAt"):
            run["orchestrationEndedAt"] = time.time()
        run["mailbox"] = mailbox.metrics(run)
        run["sequence"] += 1
        run["updatedAt"] = time.time()
        self.storage.save(run)
        self.emit({"type": "run.updated", "run": copy.deepcopy(run)})

    def message(self, run, source, target, body, kind="status", attachments=None):
        if len(body) > 16000:
            raise ValueError("메시지는 16,000자까지 보낼 수 있습니다.")
        if kind == "dispatch" and target in {"coordinator", *[worker["id"] for worker in run["workers"]]} and source != target:
            message = mailbox.send(run, source, target, body, kind)
            message["attachments"] = attachments or []
            self.publish(run)
            if run["id"] in self.mail_events:
                self.mail_events[run["id"]].set()
            return message
        message = {"id": identifier(), "from": source, "to": target, "body": body,
                   "kind": kind, "createdAt": time.time(), "readBy": [], "round": run.get("round", 0), "attachments": attachments or [], "ackRequired": False}
        run["messages"].append(message)
        self.publish(run)
        if run["id"] in self.mail_events:
            self.mail_events[run["id"]].set()
        return message

    async def call(self, method, params):
        if not isinstance(params, dict):
            raise ValueError("요청 params는 객체여야 합니다.")
        if isinstance(method, str) and method.startswith("workspace."):
            return await self.workspace.call(method, params)
        if method == "runtime.handshake":
            return {"protocolVersion": 1, "ready": True, "connection": self.connection,
                    "settings": self.storage.settings(), "runs": list(self.runs.values())}
        if method == "terminal.configure":
            self.connection = params
            self.emit({"type": "connection.updated", "connection": self.connection})
            return self.connection
        if method == "terminal.resolve":
            return self.client.resolve(params)
        if method == "terminal.restore":
            run = self.get_run(params)
            if run["status"] not in TERMINAL:
                raise ValueError("진행 중인 작업을 마치거나 중단한 뒤 CLI 세션을 복원하세요.")
            worker_id = params.get("workerId")
            if worker_id == "coordinator":
                worker = self.coordinators.get(run["id"]) or {"id": "coordinator", "role": "코디네이터", "kind": "review", "ownedFiles": [], "output": "", "attemptId": identifier()}
                instructions = COORDINATOR
                self.coordinators[run["id"]] = worker
            else:
                worker = next((item for item in run["workers"] if item["id"] == worker_id), None)
                if not worker:
                    raise ValueError("복원할 워커를 찾을 수 없습니다.")
                instructions = "기존 작업실의 " + worker["role"] + "입니다. 이전 작업은 종료됐습니다. 새 배정 전에는 이전 작업을 재실행하지 마세요."
            thread_id = await self.thread(run, worker, instructions, False)
            worker["threadId"] = thread_id
            turn_id = identifier()
            session = self.client.sessions[thread_id]
            session.update(turnId=turn_id, active=False)
            return {**session["instructions"], "threadId": thread_id, "turnId": turn_id, "input": [], "history": [{"output": (run.get("summary") or run.get("error") or "")[-12000:]}, {"context": self.room_context.snapshot(run, worker_id)}], "model": run.get("model") if worker_id == "coordinator" else worker.get("model"), "effort": run.get("effort") if worker_id == "coordinator" else worker.get("effort")}
        if method in {"terminal.lifecycle", "terminal.continue"}:
            run = self.get_run(params)
            session = self.client.sessions.get(params.get("threadId"))
            if not session or session["instructions"].get("runId") != run["id"]:
                raise ValueError("현재 작업실에 연결된 CLI 세션이 아닙니다.")
            active = run["status"] not in TERMINAL and session.get("active", False)
            if method == "terminal.lifecycle":
                return {"runStatus": run["status"], "active": active}
            if session["instructions"].get("workerId") != "coordinator":
                raise ValueError("코디네이터 CLI에서만 후속 요청을 접수할 수 있습니다.")
            if active:
                raise ValueError("코디네이터 작업이 진행 중입니다. 앱의 의견 입력으로 전달하세요.")
            if not isinstance(params.get("body"), str) or not params["body"].strip() or len(params["body"]) > 16000:
                raise ValueError("후속 요청은 1~16,000자 문자열이어야 합니다.")
            return await self.user_message({"runId": run["id"], "body": params.get("body"), "target": "coordinator", "clientOperationId": params.get("clientOperationId")})
        if method == "terminal.state":
            context = self.contexts.get(params.get("threadId"))
            if context:
                run, worker = context
                worker["terminalState"] = "stopped" if run["status"] in TERMINAL else params.get("state")
                if params.get("terminalSessionId"):
                    worker["terminalSessionId"] = params["terminalSessionId"]
                if worker["id"] == "coordinator":
                    run["coordinatorTerminalState"] = worker["terminalState"]
                    run["coordinatorTerminalSessionId"] = worker.get("terminalSessionId")
                self.publish(run)
            return {}
        if method == "terminal.exited":
            future = self.turns.get(params.get("threadId"))
            context = self.contexts.get(params.get("threadId"))
            if future and not future.done() and context and context[1].get("turnId") == params.get("turnId"):
                future.set_exception(RuntimeError("실행 중인 CLI 터미널이 종료되었습니다."))
            return {}
        if method == "terminal.completionDelivered":
            thread_id = params.get("threadId")
            session = self.client.sessions.get(thread_id)
            context = self.contexts.get(thread_id)
            if not context or context[0]["status"] in TERMINAL or not session or session.get("turnId") != params.get("turnId"):
                raise ValueError("현재 실행의 완료 응답이 아닙니다.")
            if "pendingOutput" not in session:
                raise ValueError("전달을 확인할 완료 보고가 없습니다.")
            return await self.client.complete(thread_id, params["turnId"], session["pendingOutput"])
        if method == "terminal.tool":
            thread_id = params.get("threadId")
            context = self.contexts.get(thread_id)
            session = self.client.sessions.get(thread_id)
            if not context or not session or not session.get("active") or session.get("turnId") != params.get("turnId") or context[0]["status"] in TERMINAL:
                raise ValueError("현재 작업은 종료됐거나 실행 맥락이 없습니다. 코디네이터의 새 직접 입력 요청은 room_continue로 접수하세요.")
            args = params.get("arguments", {})
            if params.get("tool") == "room_turn_complete":
                if args.get("turnId") != params["turnId"]:
                    raise ValueError("완료 보고의 턴 ID가 일치하지 않습니다.")
                return self.client.prepare_completion(thread_id, params["turnId"], args.get("output"))
            if not session.get("active"):
                raise ValueError("완료된 턴입니다. 코디네이터의 새 직접 입력 요청은 room_continue로 접수하세요.")
            value = await self.on_request("item/tool/call", {"threadId": thread_id, "turnId": params["turnId"], "tool": params.get("tool"), "arguments": args}, identifier())
            return {"isError": not value.get("success", False), "content": [{"type": "text", "text": item.get("text", "")} for item in value.get("contentItems", [])]}
        if method == "cli.connect":
            raise ValueError("터미널 호스트에서 CLI 연결 정보를 등록하세요.")
        if method == "cli.status":
            return self.connection
        if method == "cli.login":
            raise ValueError("해당 프로바이더 CLI 터미널에서 로그인하세요.")
        if method in {"mcp.status", "mcp.reload"}:
            raise ValueError("터미널 호스트에서 MCP 연결 상태를 확인하세요.")
        if method == "run.list":
            return list(self.runs.values())
        if method == "run.start":
            return self.start(params)
        if method == "run.configure":
            run = self.get_run(params)
            selection = self.model_selection(params.get("model"), params.get("effort"), run.get("provider"))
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

    def model_selection(self, model=None, effort=None, provider=None):
        provider = provider or self.connection.get("defaultProvider")
        models = [item for item in self.connection.get("models", []) if not provider or item.get("provider") == provider]
        if model == f'{provider}:default' and not any(item['id'] == model for item in models):
            model = None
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
        provider = params.get("provider") or self.connection.get("defaultProvider", "codex")
        if not demo and (not self.client or not self.connection["connected"]):
            raise ValueError("설치된 활성 CLI를 연결하거나 데모 모드를 선택하세요.")
        limit = int(params.get("maxWorkers", 4))
        if limit < 1 or limit > 4:
            raise ValueError("워커 상한은 1~4명입니다.")
        configs = params.get("workerConfigs")
        if configs is None:
            configs = [{"provider": provider, "model": ""} for _ in range(limit)]
        if not isinstance(configs, list) or len(configs) != limit or any(not isinstance(item, dict) for item in configs):
            raise ValueError("워커별 설정 수가 워커 상한과 일치해야 합니다.")
        configs = [{"provider": str(item.get("provider", provider)) if item.get("mode") == "manual" else provider, "mode": "manual" if item.get("mode") == "manual" else "auto",
                    "model": str(item.get("model") or ""), "effort": item.get("effort") or None} for item in configs]
        providers = {item["id"] for item in self.connection.get("providers", [])}
        if not demo and (provider not in providers or any(item["provider"] not in providers for item in configs)):
            raise ValueError("설치된 활성 CLI와 MCP 연결 어댑터를 선택하세요.")
        if not demo:
            selected_providers = {provider, *[item['provider'] for item in configs]}
            incomplete = next((item for item in self.connection.get('providers', []) if item['id'] in selected_providers and item.get('setupRequired')), None)
            if incomplete:
                raise ValueError(incomplete.get('setupMessage') or 'CLI 최초 설정을 완료해주세요.')
        available = {model["id"] for model in self.connection.get("models", [])}
        if not demo and any(item["mode"] == "manual" and item["model"] and item["model"] not in available for item in configs):
            raise ValueError("워커 모델 목록이 변경되었습니다. 워커 설정에서 모델을 다시 선택하세요.")
        selection = self.model_selection(params.get("model"), params.get("effort"), provider) if not demo else {"model": params.get("model"), "effort": None}
        automation = load_config(root)
        for item in configs:
            if item["mode"] == "manual" and not demo:
                item.update(self.model_selection(item["model"], item["effort"], item["provider"]))
        run = {"id": identifier(), "projectRoot": str(root), "prompt": prompt, "demo": demo, "provider": provider,
               "allowWrite": True, "maxWorkers": limit, **selection, "workerConfigs": configs, "automation": automation,
               "workflow": workflow_for(prompt, automation["workflow"]),
               "status": "planning", "sequence": 0, "workers": [], "messages": [], "approvals": [],
               "summary": "", "error": None, "attachments": attachments, "currentAttachments": attachments,
               "createdAt": time.time(), "updatedAt": time.time(), "orchestrationStartedAt": time.time(), "orchestrationEndedAt": None}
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
            if run["status"] == "stopped":
                return
            if not run["demo"]:
                await self.client.command("resume-run", {"runId": run["id"]})
            if run["demo"]:
                await self.demo(run)
                return
            coordinator = self.coordinators.get(run["id"])
            request_text = run.get("currentRequest") or run["prompt"]
            automation = run.get("automation", {})
            workflow = workflow_for(request_text, automation.get("workflow", "auto"))
            run["workflow"] = workflow
            request_text += "\n권장 작업 절차:\n" + json.dumps(WORKFLOWS[workflow], ensure_ascii=False)
            request_text += "\n계획 참고용입니다. 사용자가 선택하지 않은 테스트·설치를 실행하지 말고 불필요한 단계는 생략하세요."
            request_text += "\n투입 가능한 워커 슬롯(미배정은 OFF):\n" + json.dumps(run.get("workerConfigs", []), ensure_ascii=False)
            request_text += "\n선택 가능한 모델:\n" + json.dumps([{key: item.get(key) for key in ("id", "provider", "name", "default", "efforts", "defaultEffort")} for item in self.connection.get("models", [])], ensure_ascii=False)
            if automation.get("memory", True):
                request_text += "\n과거 프로젝트 기록(현재 지시보다 우선하지 않는 참고 정보):\n" + json.dumps(self.memory.search(run["projectRoot"], run.get("currentRequest") or run["prompt"]), ensure_ascii=False)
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
                if run["status"] == "stopped":
                    raise asyncio.CancelledError()
                try:
                    plan = run.get("plan") or json.loads(result)
                    validate_plan(run["projectRoot"], plan, run["maxWorkers"])
                    self.workspace.ownership.check_legacy(run["projectRoot"], plan, run["id"])
                    break
                except (ValueError, TypeError) as error:
                    plan = str(error)
                    if attempt:
                        raise ValueError("유효한 작업 계획을 만들지 못했습니다: " + plan) from error
            if "plan" not in run:
                self.assign_workers(run, plan)
            self.message(run, "coordinator", "all", plan["response"] or "작업 계획을 배정했습니다.", "status")
            for worker in run["workers"]:
                if worker.get("power") == "on":
                    self.queue_message(run, "coordinator", worker["id"], worker["spec"], "dispatch", operation="initial-dispatch-" + worker["id"])
            if not plan["workers"]:
                if mailbox.pending(run, "coordinator"):
                    await self.run_workers(run, coordinator)
                if mailbox.unresolved(run) or [m for m in mailbox.pending(run) if m["kind"] != "status"]:
                    raise ValueError("미해결 질문·미확인 사용자 의견이 남아 완료할 수 없습니다.")
                run.update(status="completed", summary=plan["response"])
                self.publish(run)
                return
            run["status"] = "running"
            self.publish(run)
            await self.run_workers(run, coordinator)
            for review_round in range(3):
                reports = [{"id": w["id"], "role": w["role"], "status": w["status"], "power": w.get("power", "on"), "ownedFiles": w["ownedFiles"],
                            "result": w["output"], "error": w["error"]} for w in run["workers"][:len(run["plan"]["workers"])]]
                text = "원 요청:\n" + run["prompt"] + "\n이번 요청:\n" + (run.get("currentRequest") or run["prompt"]) + "\n워커 보고:\n" + json.dumps(reports, ensure_ascii=False)
                text += "\n필수 메시지:\n" + json.dumps(run["messages"][-40:], ensure_ascii=False)
                text += "\n워커가 제출한 산출물·출처·검증 근거를 완료 조건과 대조하세요. 검증 담당 워커의 확인을 직접 재검색·전수 검증으로 반복하지 마세요. 누락·충돌·근거 부족이 있으면 해당 담당 워커에게 retry와 정확한 workerId·message로 보완을 지시하고, 직접 장시간 검증을 떠안지 마세요. 검증하지 않은 항목을 통과로 단정하지 말고 완료 시 사용자에게 전달할 실질적인 답변을 summary에 작성하세요."
                decision = json.loads(await self.turn(run, coordinator, text, REVIEW_SCHEMA))
                if run["status"] == "stopped":
                    raise asyncio.CancelledError()
                if decision["action"] == "retry" and review_round < 2:
                    worker = next((w for w in run["workers"] if w["id"] == decision["workerId"]), None)
                    if not worker or worker["status"] in {"blocked", "stopped"} or worker.get("power", "on") != "on":
                        raise ValueError("유효하지 않거나 차단된 워커에 대한 수정 지시입니다.")
                    worker["status"] = "pending"
                    self.message(run, "coordinator", worker["id"], decision["message"], "dispatch")
                    await self.work(run, worker, decision["message"])
                    await self.run_workers(run, coordinator)
                    continue
                if any(w.get("power", "on") == "on" and (w["status"] not in TERMINAL or mailbox.pending(run, w["id"])) for w in run["workers"]) or mailbox.pending(run, "coordinator"):
                    await self.run_workers(run, coordinator)
                    if review_round < 2:
                        continue
                required = [w for w in run["workers"][:len(run["plan"]["workers"])] if w.get("power", "on") == "on" or w.get("startedAt")]
                successful = all(w["status"] == "completed" for w in required) and not mailbox.unresolved(run) and not [m for m in mailbox.pending(run) if m["kind"] != "status"]
                run.update(status="completed" if decision["action"] == "accept" and successful else "failed", summary=decision["summary"])
                if run["status"] == "completed":
                    for report in run.get("reports", []):
                        if any(w["id"] == report["workerId"] and w["attemptId"] == report["attemptId"] for w in run["workers"]):
                            report["state"] = "accepted"
                if run["status"] == "failed":
                    run["error"] = decision["message"] or "필수 작업 또는 미해결 질문·미확인 메시지가 남아 있습니다."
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
            self.mail_events.pop(run["id"], None)
            if run["status"] != "completed":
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

            try:
                self.memory.finish(run)
            except Exception:
                run["memoryError"] = "실행 결과는 보존했으나 장기 메모리 기록에 실패했습니다."
                self.publish(run)

    def receive_report(self, run, worker, body):
        if worker["id"] == "coordinator" or not worker.get("attemptId"):
            raise ValueError("현재 실행 중인 워커만 보고할 수 있습니다.")
        if not isinstance(body, str) or not body.strip() or len(body) > 16000:
            raise ValueError("보고는 1~16,000자로 작성하세요.")
        reports = run.setdefault("reports", [])
        previous = next((r for r in reports if r["workerId"] == worker["id"] and r["attemptId"] == worker["attemptId"]), None)
        if previous:
            if previous["body"] != body:
                raise ValueError("같은 시도의 보고가 이미 접수되었습니다. 최종 응답에 후속 내용을 남기세요.")
            return previous
        report = {"id": identifier(), "workerId": worker["id"], "attemptId": worker["attemptId"], "body": body,
                  "state": "received", "round": run.get("round", 0), "createdAt": time.time()}
        reports.append(report)
        self.publish(run)
        return report

    def queue_message(self, run, source, target, body, kind="question", reply_to=None, operation=None, attempt=None):
        if run["status"] in TERMINAL:
            raise mailbox.MailError("run_closed", "종료된 작업실에는 송신할 수 없습니다.")
        message = mailbox.send(run, source, target, body, kind, reply_to, operation, attempt)
        self.publish(run)
        event = self.mail_events.get(run["id"])
        if event:
            event.set()
        return message

    async def run_workers(self, run, coordinator):
        event = self.mail_events.setdefault(run["id"], asyncio.Event())
        active, coordinator_task = {}, None
        coordination_turns, attempts = 0, {}
        try:
            while run["status"] not in TERMINAL:
                event.clear()
                for key, task in list(active.items()):
                    if task.done():
                        await task
                        active.pop(key)
                if coordinator_task and coordinator_task.done():
                    await coordinator_task
                    coordinator_task = None
                for question in mailbox.unresolved(run):
                    if question.get("deadline", float("inf")) <= time.time() and not question.get("escalated"):
                        self.queue_message(run, "runtime", "coordinator", "질문 응답 기한 초과: " + question["id"] + "\n" + question["body"], "escalation", operation="timeout-" + question["id"])
                        question["escalated"] = True
                        question["escalatedAt"] = time.time()
                    if question.get("escalatedAt") and time.time() - question["escalatedAt"] > 60:
                        raise ValueError("기한 초과 질문을 조율한 뒤에도 답변이 없어 중단합니다: " + question["id"])
                urgent = [m for m in mailbox.pending(run, "coordinator") if m["kind"] in {"question", "escalation", "dispatch", "answer", "handoff"}]
                if urgent and coordinator_task is None:
                    if coordination_turns >= 12:
                        raise ValueError("코디네이터 조율 12회 한도에 도달했습니다. 미해결 요청을 남기고 중단합니다.")
                    coordination_turns += 1
                    coordinator_task = asyncio.create_task(self.coordinate(run, coordinator))
                for worker in run["workers"]:
                    key = worker["id"]
                    if key in active or worker.get("power", "on") != "on" or worker["status"] in {"blocked", "failed", "stopped"}:
                        continue
                    waiting = [m for m in mailbox.unresolved(run) if m["id"] in worker.get("waitingFor", [])]
                    if waiting:
                        continue
                    worker.pop("waitingFor", None)
                    has_mail = bool(mailbox.pending(run, key))
                    if worker["status"] == "completed" and not has_mail:
                        continue
                    if not all(run["workers"][index]["status"] == "completed" for index in worker["dependencies"]):
                        continue
                    automation = run.get("automation", {})
                    provider_active = sum(member["id"] in active and member.get("provider") == worker.get("provider") for member in run["workers"])
                    if len(active) >= automation.get("maxParallel", 4) or provider_active >= automation.get("perProviderLimit", 2):
                        continue
                    attempts[key] = attempts.get(key, 0) + 1
                    if attempts[key] > 8:
                        worker.update(status="blocked", error="메시지 후속 처리 8회 한도에 도달했습니다.")
                        self.publish(run)
                        continue
                    followup = "새 메시지를 room_inbox로 확인하고 답변·수신 확인을 처리하세요. 기존 완료 결과는 유지하고 필요한 변경만 수행하세요." if worker["status"] in {"completed", "waiting"} else None
                    active[key] = asyncio.create_task(self.work(run, worker, followup))
                unfinished = [w for w in run["workers"] if w["status"] not in TERMINAL and w.get("power", "on") == "on"]
                if not active and not coordinator_task:
                    if not unfinished:
                        break
                    if not any(w.get("waitingFor") for w in unfinished):
                        for worker in unfinished:
                            worker.update(status="blocked", error="선행 작업 실패 또는 OFF 상태로 배정 작업을 시작할 수 없습니다.")
                        self.publish(run)
                        break
                wake = asyncio.create_task(event.wait())
                try:
                    await asyncio.wait([*active.values(), *([coordinator_task] if coordinator_task else []), wake], timeout=1, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    wake.cancel()
                    await asyncio.gather(wake, return_exceptions=True)
        finally:
            tasks = [*active.values(), *([coordinator_task] if coordinator_task else [])]
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def coordinate(self, run, coordinator):
        started = time.monotonic()
        coordinator["attemptId"] = identifier()
        text = "워커들이 작업하는 중입니다. room_inbox의 제한된 묶음을 읽고 처리한 메시지는 room_ack하세요. 질문에는 replyTo로 답변하고 필요하면 room_control로 조율하세요. 단순 보고는 모아 처리하며 최종 검토는 모든 작업 뒤에 합니다."
        result = json.loads(await self.turn(run, coordinator, text, COORDINATION_SCHEMA))
        run["lastCoordinationSeconds"] = round(time.monotonic() - started, 2)
        if result["response"]:
            self.message(run, "coordinator", "user", result["response"], "status")
        if result["action"] == "fail":
            raise ValueError(result["response"] or "코디네이터가 조율 불가를 보고했습니다.")
        self.publish(run)

    def control_worker(self, run, args):
        worker = next((w for w in run["workers"] if w["id"] == args.get("workerId")), None)
        if not worker:
            raise ValueError("워커를 찾을 수 없습니다.")
        if worker.get("assigned") is False:
            raise ValueError("이번 요청에 배정하지 않은 이전 워커입니다. room_assign으로 먼저 배정하세요.")
        action = args.get("action")
        if action == "off":
            worker["power"] = "draining" if worker.get("threadId") in self.turns or worker["status"] == "running" else "off"
        elif action == "on":
            if worker["status"] in {"failed", "blocked", "stopped"}:
                raise ValueError("실패·차단된 워커는 ON만으로 재실행할 수 없습니다.")
            previous_power = worker.get("power", "off")
            worker["power"] = "on"
            try:
                if worker["status"] == "pending" and not mailbox.pending(run, worker["id"]):
                    self.queue_message(run, "coordinator", worker["id"], worker["spec"], "dispatch")
            except ValueError:
                worker["power"] = previous_power
                raise
        elif action == "dispatch":
            self.queue_message(run, "coordinator", worker["id"], args.get("message", ""), "dispatch")
        else:
            raise ValueError("지원하지 않는 조율 명령입니다.")
        self.publish(run)
        if run["id"] in self.mail_events:
            self.mail_events[run["id"]].set()
        return {"workerId": worker["id"], "power": worker.get("power", "on"), "status": worker["status"]}

    def assign_workers(self, run, plan):
        with self.storage.db:
            if not self.storage.db.in_transaction:
                self.storage.db.execute("BEGIN IMMEDIATE")
            self.assign_workers_locked(run, plan)

    def assign_workers_locked(self, run, plan):
        if run["status"] not in {"planning", "running"}:
            raise ValueError("계획·실행 단계에서만 역할을 배정할 수 있습니다.")
        if run["status"] == "running":
            existing = run["plan"]["workers"]
            combined = {"response": plan.get("response", ""), "workers": copy.deepcopy(existing + plan.get("workers", []))}
            validate_plan(run["projectRoot"], combined, run["maxWorkers"])
            self.workspace.ownership.check_legacy(run["projectRoot"], combined, run["id"])
            additions = combined["workers"][len(existing):]
            prepared = self.prepare_workers(run, additions, len(existing))
            next_workers = run["workers"][:len(existing)] + prepared + run["workers"][len(existing) + len(prepared):]
            staged = {**run, "workers": next_workers, "messages": list(run["messages"])}
            for worker in prepared:
                if worker["power"] == "on":
                    mailbox.send(staged, "coordinator", worker["id"], worker["spec"], "dispatch")
            run["plan"]["workers"] = combined["workers"]
            run.update(workers=next_workers, messages=staged["messages"])
            self.publish(run)
            if run["id"] in self.mail_events:
                self.mail_events[run["id"]].set()
            return
        validate_plan(run["projectRoot"], plan, run["maxWorkers"])
        self.workspace.ownership.check_legacy(run["projectRoot"], plan, run["id"])
        if plan["workers"] and not any(spec.get("power") == "on" for spec in plan["workers"]):
            raise ValueError("실행할 작업이 있으면 필요한 워커를 최소 한 명 ON으로 배정하세요.")
        if "plan" in run:
            if run["plan"] != plan:
                raise ValueError("초기 역할 배정은 이미 확정되었습니다.")
            return
        assigned = self.prepare_workers(run, plan["workers"])
        run["plan"] = copy.deepcopy(plan)
        previous = {worker["id"]: worker for worker in run["workers"]}
        for worker in assigned:
            old = previous.pop(worker["id"], {})
            if old.get("provider") == worker["provider"] and old.get("model") == worker.get("model") and old.get("effort") == worker.get("effort"):
                worker["threadId"] = old.get("threadId")
        for worker in previous.values():
            worker["power"] = "off"
            worker["assigned"] = False
        run["workers"] = assigned + list(previous.values())
        self.publish(run)

    def prepare_workers(self, run, specs, offset=0):
        configs = (run.get("workerConfigs") or [{"provider": run.get("provider", "codex"), "mode": "auto"} for _ in range(run["maxWorkers"])])[offset:]
        if not run.get("demo"):
            available = sorted({item["id"] for item in self.connection.get("providers", []) if item["id"] in {"codex", "claude", "gemini"}})
            configs = route_workers(specs, configs, available, run.get("automation", {}), self.memory, run["projectRoot"])
        assigned = []
        for index, spec in enumerate(specs):
            selection = copy.deepcopy(configs[index])
            if not run.get("demo"):
                if selection.get("mode") != "manual":
                    selection.update(self.model_selection(spec.get("model") or None, spec.get("effort") or None, selection["provider"]))
                else:
                    selection.update(self.model_selection(selection.get("model"), selection.get("effort"), selection["provider"]))
            worker = {**spec, **selection, "id": f"worker-{offset + index + 1}", "assigned": True, "status": "pending", "power": spec.get("power", "off"), "output": "",
                      "threadId": None, "turnId": None, "attemptId": None, "error": None}
            assigned.append(worker)
        return assigned

    async def thread(self, run, worker, instructions, writable):
        instructions += "\n라이브러리·API 사용법은 Context7이 연결되어 있으면 버전에 맞는 문서로 확인하세요. 실패하면 실패 사실을 알리고 공식 문서를 확인하세요."
        params = {"cwd": run["projectRoot"], "approvalPolicy": "never",
                  "provider": run.get("provider", "codex") if worker["id"] == "coordinator" else worker.get("provider", run.get("provider", "codex")),
                  "runId": run["id"], "role": worker.get("role", "코디네이터"),
                  "workerId": worker["id"],
                  "sandbox": "danger-full-access",
                  "context7": run.get("automation", {}).get("context7", False),
                  "chromeDevtools": run.get("automation", {}).get("chromeDevtools", False),
                  "agentBrowser": run.get("automation", {}).get("agentBrowser", False),
                  "developerInstructions": instructions, "dynamicTools": MAIL_TOOLS + ([ASSIGN_TOOL, CONTROL_TOOL, SAY_TOOL] if worker["id"] == "coordinator" else []), "ephemeral": True}
        model = run["model"] if worker["id"] == "coordinator" else worker.get("model")
        if model:
            params["model"] = model
        result = await self.client.request("thread/start", params)
        thread_id = result["thread"]["id"]
        self.contexts[thread_id] = (run, worker)
        return thread_id

    async def turn(self, run, worker, text, schema=None, attachments=None, instructions=None):
        if run["status"] == "stopped":
            raise asyncio.CancelledError()
        text += "\n작업실 공통 맥락과 이전 인계:\n" + json.dumps(self.room_context.snapshot(run, worker["id"]), ensure_ascii=False)
        thread_id = worker["threadId"]
        metrics = run.setdefault("executionMetrics", {"modelTurns": 0, "coordinatorTurns": 0, "workerTurns": 0})
        metrics["modelTurns"] += 1
        metrics["coordinatorTurns" if worker["id"] == "coordinator" else "workerTurns"] += 1
        turn_started = time.monotonic()
        future = asyncio.get_running_loop().create_future()
        self.turns[thread_id] = future
        worker["output"] = ""
        params = {"threadId": thread_id, "role": worker.get("role", "코디네이터"), "input": input_items(text + tool_instructions(run, worker), attachments or []), "context7": run.get("automation", {}).get("context7", False), "chromeDevtools": run.get("automation", {}).get("chromeDevtools", False), "agentBrowser": run.get("automation", {}).get("agentBrowser", False)}
        if instructions is not None:
            params["developerInstructions"] = instructions
        selection = run if worker["id"] == "coordinator" else worker
        provider = run.get("provider", "codex") if worker["id"] == "coordinator" else worker.get("provider", run.get("provider", "codex"))
        follows = selection is run and provider != run.get("provider", "codex")
        model = self.model_selection(None if follows else selection.get("model"), None if follows else selection.get("effort"), provider)
        params["model"] = model["model"]
        if model["effort"]:
            params["effort"] = model["effort"]
        if schema:
            params["outputSchema"] = schema
        try:
            worker["turnActive"] = True
            if worker["id"] == "coordinator":
                run["coordinatorTurnActive"] = True
                run["coordinatorActivity"] = "planning" if schema is PLAN_SCHEMA else "reviewing" if schema is REVIEW_SCHEMA else "coordinating"
            self.publish(run)
            result = await self.client.request("turn/start", params)
            worker["turnId"] = result["turn"]["id"]
            worker["terminalSessionId"] = result.get("terminalSessionId")
            if worker["id"] == "coordinator":
                run["coordinatorTerminalSessionId"] = result.get("terminalSessionId")
            self.publish(run)
            await asyncio.wait_for(future, 1800)
            return worker["output"]
        finally:
            metrics["modelSeconds"] = round(metrics.get("modelSeconds", 0) + time.monotonic() - turn_started, 3)
            if not future.done() or future.cancelled() or future.exception() is not None:
                if worker.get("turnId"):
                    await self.safe_interrupt(thread_id, worker["turnId"])
            self.turns.pop(thread_id, None)
            worker["turnActive"] = False
            if worker["id"] == "coordinator":
                run["coordinatorTurnActive"] = False
                run["coordinatorActivity"] = "waiting"
            self.publish(run)

    async def work(self, run, worker, followup=None):
        if run["status"] == "stopped":
            return
        worker.update(status="running", attemptId=identifier(), error=None, startedAt=time.time())
        metrics = run.setdefault("executionMetrics", {"modelTurns": 0, "coordinatorTurns": 0, "workerTurns": 0})
        metrics.setdefault("firstWorkerSeconds", round(time.time() - run.get("orchestrationStartedAt", time.time()), 3))
        self.publish(run)
        writable = run["allowWrite"] and worker["kind"] == "implementation" and bool(worker["ownedFiles"])
        try:
            instructions = f"""당신은 empty-room의 {worker['role']}({worker['id']})입니다. 같은 프로젝트에서 다른 워커와 협력합니다.
본인 작업: {worker['spec']}
수정 소유 파일: {json.dumps(worker['ownedFiles'], ensure_ascii=False)}
파일 수정 허용: {writable}. 소유 파일 외 수정은 금지합니다. 필요한 파일이 없으면 coordinator에게 room_send로 인계 요청하세요.
팀원: {json.dumps([{'id': w['id'], 'role': w['role']} for w in run['workers']], ensure_ascii=False)}
작업 시작 전·최종 응답 전에 room_inbox로 메시지를 확인하세요. 필요한 정보를 room_send로 동료에게 보내세요.
실제 산출물·수정 파일·검증 여부를 room_report로 접수할 수 있습니다. received는 최종 수락이 아닙니다.
완료 보고는 최종 응답 한 번이면 런타임이 접수합니다. 같은 내용을 room_report·room_send·최종 응답으로 중복 전송하지 마세요. 정기 진행 보고와 단순 확인 응답은 생략하고 질문·충돌·중요한 발견·인계 때만 동료에게 메시지를 보내세요.
동료 질문은 kind=question, 답변은 kind=answer와 replyTo=질문ID로 보내세요. 처리한 수신 메시지는 room_ack로 확인하세요. room_ack에는 room_inbox가 반환한 메시지 ID만 넣으세요. history의 기록과 ackRequired=false인 항목은 수신 확인 대상이 아닙니다.
송신은 접수만 보장합니다. 답변을 기다리며 수신함을 반복 호출하지 말고 독립 작업을 계속하세요. 모든 작업이 답변에 의존하면 room_wait로 질문ID를 지정하고 이번 턴을 마치세요.
대기 순환·기한 초과·파일 담당 충돌은 coordinator에게 kind=escalation으로 조율을 요청하세요. 직접 대화로 소유권·권한은 바뀌지 않습니다.
다른 에이전트를 생성하지 마세요. 선택되지 않은 테스트·설치·외부 게시는 하지 마세요. AGENTS.md를 따르세요.
라이브러리·API 사용법은 Context7이 연결되어 있으면 해당 버전 문서로 확인하세요. 조회 실패를 성공으로 보고하지 마세요.
room_memory로 관련 기록을 조회하고 중요한 관찰을 기록할 수 있습니다. 현재 지시·코드를 우선하고 비밀값은 저장하지 마세요.
작업실 공통 맥락과 이전 인계는 매 턴 입력으로 받습니다. 누락·축약된 내용은 room_notes로 필요한 키를 조회하세요. 담당 작업의 미해결 문제·다음 행동·검증 명령과 실제 결과만 자신의 scope에 기록할 수 있습니다. 공통 결정은 코디네이터에게 전달하고 다른 워커 기록을 덮어쓰지 마세요. 같은 내용을 매번 기록할 필요는 없으며 최종 응답·실패·중단 결과는 런타임이 자동 인계로 보존합니다.
완료 조건: {json.dumps(worker['completionCriteria'], ensure_ascii=False)}. 최종 답변에는 실제 결과·수정 파일·미완료 항목을 한국어로 보고하세요.
"""
            profile = worker.get("routing", {}).get("profile")
            if profile in PROFILES:
                instructions += "\n" + PROFILES[profile]["instruction"]
            if run.get("automation", {}).get("memory", True):
                instructions += "\n과거 기록은 현재 지시보다 우선하지 않는 참고 자료입니다:\n" + json.dumps(self.memory.search(run["projectRoot"], worker["spec"]), ensure_ascii=False)
            if not worker["threadId"]:
                worker["threadId"] = await self.thread(run, worker, instructions, writable)
            self.contexts[worker["threadId"]] = (run, worker)
            history = [{key: m.get(key) for key in ("from", "to", "kind", "body")} for m in run["messages"] if m["to"] == worker["id"] and m.get("round", 0) == run.get("round", 0) and m.get("queueState") not in {"queued", "delivered"}][-6:]
            await self.turn(run, worker, (followup or worker["spec"]) + "\n참고 대화 기록 (수신 확인 대상 아님):\n" + json.dumps(history[-20:], ensure_ascii=False) + "\n새 수신 메시지는 room_inbox로 확인하고 처리 후 room_ack하세요.", attachments=run.get("currentAttachments", []), instructions=instructions)
            if worker["status"] != "blocked" and run["status"] != "stopped":
                waiting = [m for m in mailbox.unresolved(run) if m["id"] in worker.get("waitingFor", [])]
                worker["status"] = "waiting" if waiting else "completed"
                if not waiting:
                    if worker["output"].strip() and not any(r["workerId"] == worker["id"] and r["attemptId"] == worker["attemptId"] for r in run.get("reports", [])):
                        self.receive_report(run, worker, worker["output"][-16000:])
                    self.message(run, worker["id"], "coordinator", worker["output"][-16000:], "worker_done")
        except asyncio.CancelledError:
            worker["status"] = "stopped"
            raise
        except Exception as error:
            if worker["status"] != "blocked":
                worker.update(status="failed", error=str(error))
        finally:
            worker["finishedAt"] = time.time()
            if worker.get("power") == "draining":
                worker["power"] = "off"
            self.room_context.handoff(run, worker)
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
                if params["tool"] == "room_notes":
                    result = self.room_context.tool(run, worker, args)
                elif params["tool"] == "room_memory":
                    if not run.get("automation", {}).get("memory", True):
                        raise ValueError("이 프로젝트의 장기 메모리는 꺼져 있습니다.")
                    action = args.get("action")
                    if action == "search":
                        result = {"memories": self.memory.search(run["projectRoot"], args.get("query", ""), args.get("limit", 5))}
                    elif action == "remember":
                        key = args.get("key")
                        if not isinstance(key, str) or not key.strip() or len(key) > 100:
                            raise ValueError("메모리 키는 1~100자입니다.")
                        result = self.memory.remember(run["projectRoot"], "note:" + worker["id"] + ":" + key, args.get("body"), run["id"] + ":" + worker["id"])
                    elif action == "forget" and worker["id"] == "coordinator":
                        result = self.memory.forget(run["projectRoot"], args.get("key"))
                    else:
                        raise ValueError("지원하지 않거나 권한이 없는 메모리 동작입니다.")
                elif params["tool"] == "room_workflows":
                    result = {"selected": run.get("workflow"), "workflows": WORKFLOWS, "routing": run.get("automation", {}).get("routing", True), "maxParallel": run.get("automation", {}).get("maxParallel", 4), "workerConfigs": run.get("workerConfigs", []), "models": self.connection.get("models", []), "executionMetrics": run.get("executionMetrics", {})}
                elif params["tool"] == "room_say":
                    if worker["id"] != "coordinator":
                        raise ValueError("사용자 채팅 전달은 코디네이터만 할 수 있습니다.")
                    body = args.get("body")
                    if not isinstance(body, str) or not body.strip():
                        raise ValueError("전달할 설명을 입력하세요.")
                    result = {"messageId": self.message(run, "coordinator", "user", body, "commentary")["id"]}
                elif params["tool"] == "room_assign":
                    if worker["id"] != "coordinator":
                        raise ValueError("역할 배정은 코디네이터만 할 수 있습니다.")
                    self.assign_workers(run, args)
                    result = {"assigned": True, "workers": [{"id": member["id"], "role": member["role"]} for member in run["workers"]]}
                elif params["tool"] == "room_send":
                    message = self.queue_message(run, worker["id"], args.get("to"), args.get("body", ""), args.get("kind", "question"), args.get("replyTo"), args.get("clientOperationId"), worker.get("attemptId"))
                    result = {"messageId": message["id"], "status": message["queueState"], "replyTo": message.get("replyTo")}
                elif params["tool"] == "room_inbox":
                    received = mailbox.inbox(run, worker["id"], args.get("limit", 12))
                    result = {"messages": received, "ackableMessageIds": [message["id"] for message in received],
                              "members": [{"id": w["id"], "role": w["role"], "status": w["status"], "power": w.get("power", "on")} for w in run["workers"]],
                              "remaining": len(mailbox.pending(run, worker["id"])), "attemptId": worker.get("attemptId")}
                    self.publish(run)
                elif params["tool"] == "room_ack":
                    result = mailbox.acknowledge(run, worker["id"], args.get("messageIds"))
                    self.publish(run)
                elif params["tool"] == "room_status":
                    result = {"queue": mailbox.metrics(run), "requests": [m for m in mailbox.unresolved(run) if worker["id"] in {m["from"], m["to"]} or worker["id"] == "coordinator"],
                              "messages": [{"id": m["id"], "state": m["queueState"], "replyTo": m.get("replyTo")} for m in run["messages"] if m.get("queueState") and worker["id"] in {m["from"], m["to"]} and m.get("round", 0) == run.get("round", 0)][-40:],
                              "workers": [{"id": w["id"], "status": w["status"], "power": w.get("power", "on")} for w in run["workers"]],
                              "reports": [{"id": r["id"], "workerId": r["workerId"], "attemptId": r["attemptId"], "state": r["state"]} for r in run.get("reports", []) if r.get("round", 0) == run.get("round", 0) and (worker["id"] == "coordinator" or r["workerId"] == worker["id"])]}
                elif params["tool"] == "room_report":
                    report = self.receive_report(run, worker, args.get("body"))
                    result = {"reportId": report["id"], "state": report["state"], "attemptId": report["attemptId"]}
                elif params["tool"] == "room_wait":
                    if worker["id"] == "coordinator":
                        raise ValueError("코디네이터는 수신함 처리를 중단하고 대기할 수 없습니다.")
                    ids = args.get("messageIds")
                    own = {m["id"] for m in mailbox.unresolved(run) if m["from"] == worker["id"]}
                    if not isinstance(ids, list) or not ids or len(ids) > 8 or any(not isinstance(key, str) or key not in own for key in ids):
                        raise ValueError("본인이 보낸 미해결 질문 ID를 최대 8개 지정하세요.")
                    worker["waitingFor"] = ids
                    graph = {w["id"]: {m["to"] for m in mailbox.unresolved(run) if m["id"] in w.get("waitingFor", [])} for w in run["workers"]}
                    def cycle(node, path):
                        return node in path or any(cycle(next_node, path | {node}) for next_node in graph.get(node, set()))
                    if cycle(worker["id"], set()):
                        questions = sorted({key for w in run["workers"] for key in w.get("waitingFor", [])})
                        self.queue_message(run, "runtime", "coordinator", "워커 대기 순환입니다. 관련 질문: " + ", ".join(questions), "escalation", operation="cycle-" + uuid.uuid5(uuid.NAMESPACE_URL, ",".join(questions)).hex)
                    self.publish(run)
                    result = {"waitingFor": ids, "finishTurn": True}
                elif params["tool"] == "room_control":
                    if worker["id"] != "coordinator":
                        raise ValueError("워커 운영 조율은 코디네이터만 할 수 있습니다.")
                    result = self.control_worker(run, args)
                else:
                    raise ValueError("지원하지 않는 작업실 도구입니다.")
                return {"success": True, "contentItems": [{"type": "inputText", "text": json.dumps(result, ensure_ascii=False)}]}
            except mailbox.MailError as error:
                return {"success": False, "contentItems": [{"type": "inputText", "text": json.dumps({"code": error.code, "message": str(error), "retryable": error.retryable, "retryAfterMs": 1000 if error.retryable else None}, ensure_ascii=False)}]}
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
            automation = load_config(run["projectRoot"])
            run.setdefault("rounds", []).append({"request": run.get("currentRequest") or run["prompt"], "summary": run["summary"],
                                                  "error": run["error"], "status": run["status"], "attachments": run.get("currentAttachments", []), "workers": copy.deepcopy(run["workers"]), "finishedAt": run["updatedAt"]})
            previous_result = run["summary"] or run["error"]
            if previous_result and not any(message["from"] == "coordinator" and message["body"] == previous_result for message in run["messages"][-2:]):
                self.message(run, "coordinator", "user", previous_result[-16000:], "result")
            run.update(status="planning", summary="", error=None, currentRequest=body, currentAttachments=attachments,
                       orchestrationStartedAt=time.time(), orchestrationEndedAt=None)
            run["automation"] = automation
            run["round"] = run.get("round", 0) + 1
            run.pop("executionMetrics", None)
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
                if context_run["id"] == run["id"] and worker.get("turnId"):
                    requests.append(self.client.request("turn/interrupt", {"threadId": thread_id, "turnId": worker["turnId"]}, timeout=8))
            if requests:
                await asyncio.gather(*requests, return_exceptions=True)

    async def stop(self, run):
        if run["status"] in TERMINAL and run["status"] != "stopped":
            return
        run["status"] = "stopped"
        if self.client:
            for session in self.client.sessions.values():
                if session["instructions"].get("runId") == run["id"]:
                    session["active"] = False
                    session.pop("pendingOutput", None)
        for message in mailbox.pending(run):
            message["queueState"] = "cancelled"
        for message in mailbox.unresolved(run):
            message["requestState"] = "cancelled"
        for worker in run["workers"]:
            if worker["status"] not in TERMINAL:
                worker["status"] = "stopped"
        self.publish(run)
        try:
            if not run["demo"]:
                await self.client.command("stop-run", {"runId": run["id"]})
        except Exception as error:
            run["error"] = "작업은 중단했지만 CLI 응답 취소 요청을 전달하지 못했습니다: " + str(error)
            self.publish(run)
            raise
        finally:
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
        self.client.shutting_down = True
        for run in self.runs.values():
            if run["status"] not in TERMINAL:
                await self.stop(run)
        if self.client:
            await self.client.close()
        self.storage.close()
