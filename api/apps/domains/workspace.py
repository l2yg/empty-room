import copy
import json
import time
import uuid
from pathlib import Path
from apps.domains.orchestration.attachments import validate_attachments
from apps.domains.orchestration.memory import ProjectMemory
from apps.domains.workspace_routines import WorkspaceRoutines
from apps.domains.workspace_skills import WorkspaceSkills
from apps.domains.workspace_proposals import WorkspaceProposals
from apps.domains.workspace_ownership import WorkspaceOwnership
from apps.domains.workspace_templates import WorkspaceTemplates
from apps.domains.workspace_documents import WorkspaceDocuments
from apps.domains.workspace_agent_lifecycle import WorkspaceAgentLifecycle


class AgentWorkspace:
    def __init__(self, db, emit):
        self.db = db
        self.emit = emit
        self.memory = ProjectMemory(db)
        self.db.execute("CREATE TABLE IF NOT EXISTS workspace_objects (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,id))")
        self.db.execute("CREATE TABLE IF NOT EXISTS workspace_operations (id TEXT PRIMARY KEY, message_id TEXT NOT NULL)")
        self.db.commit()
        with self.db:
            self.db.execute("DELETE FROM workspace_objects WHERE kind='file_owner'")
            for item in self.all("message"):
                if item.get("status") in {"queued", "accepted", "running", "waiting"}:
                    item["status"] = "interrupted"
                    item["error"] = "앱 종료로 작업이 중단되었습니다. 자동으로 재실행하지 않습니다."
                    for target in item.get("targets", []):
                        delivery = item.setdefault("deliveries", {}).get(target, {})
                        if delivery.get("status") not in {"completed", "failed", "interrupted"}:
                            item["deliveries"][target] = {**delivery, "status": "interrupted", "endedAt": time.time(), "error": item["error"]}
                    self.put("message", item)
        self.routines = WorkspaceRoutines(self)
        self.skills = WorkspaceSkills(self)
        self.proposals = WorkspaceProposals(self)
        self.ownership = WorkspaceOwnership(self)
        self.templates = WorkspaceTemplates(self)
        self.documents = WorkspaceDocuments(self)
        self.agent_lifecycle = WorkspaceAgentLifecycle(self)

    def all(self, kind):
        return [json.loads(row[0]) for row in self.db.execute("SELECT data FROM workspace_objects WHERE kind=? ORDER BY rowid", (kind,))]

    def get(self, kind, identity):
        row = self.db.execute("SELECT data FROM workspace_objects WHERE kind=? AND id=?", (kind, identity)).fetchone()
        if not row:
            raise ValueError("대상을 찾을 수 없습니다.")
        return json.loads(row[0])

    def put(self, kind, item):
        self.db.execute("INSERT OR REPLACE INTO workspace_objects VALUES(?,?,?)", (kind, item["id"], json.dumps(item, ensure_ascii=False)))

    def publish(self, kind, item):
        self.emit({"type": "workspace.updated", "kind": kind, "item": copy.deepcopy(item)})

    @staticmethod
    def text(value, name, maximum=16000, required=True):
        if not isinstance(value, str) or len(value) > maximum or (required and not value.strip()):
            raise ValueError(name + " 값을 확인해주세요.")
        return value.strip()

    def snapshot(self):
        return {"agents": self.all("agent"), "conversations": self.all("conversation")}

    async def call(self, method, params):
        if method == "workspace.migration.status":
            return self.all("migration")
        if method == "workspace.runtime.files.check":
            return self.ownership.check(params)
        if method == "workspace.runtime.files.list":
            return self.ownership.list(params)
        if method == "workspace.runtime.files.claim":
            return self.ownership.claim(params)
        if method == "workspace.runtime.files.release":
            return self.ownership.release(params)
        if method == "workspace.runtime.cancel":
            return self.cancel_messages(params.get("conversationId"))
        if method in {"workspace.memory.search", "workspace.memory.read", "workspace.memory.remember", "workspace.memory.forget"}:
            agent = self.get("agent", params.get("agentId"))
            root = agent.get("projectRoot")
            if not root or not Path(root).is_absolute():
                raise ValueError("에이전트의 프로젝트 폴더를 먼저 선택해주세요.")
            expected = params.get("expectedProjectRoot")
            if expected is not None and (not isinstance(expected, str) or not Path(expected).is_absolute() or self.memory.project(expected) != self.memory.project(root)):
                raise ValueError("에이전트의 프로젝트가 변경됐습니다. 메모리를 다시 열어주세요.")
            if method == "workspace.memory.search":
                return self.memory.search(root, params.get("query", ""), params.get("limit", 10))
            if method == "workspace.memory.read":
                return self.memory.read(root, params.get("key"))
            if method == "workspace.memory.remember":
                key = self.text(params.get("key"), "메모리 키", 160)
                existing = self.db.execute("SELECT kind FROM memories WHERE project=? AND key=?", (self.memory.project(root), key)).fetchone()
                if existing and existing[0] != "note":
                    raise ValueError("기존 작업 기록은 다른 키로 새 메모를 저장해주세요.")
                result = self.memory.remember(root, key, params.get("body"), "workspace:" + agent["id"])
            else:
                result = self.memory.forget(root, params.get("key"))
            self.emit({"type": "workspace.memory.changed", "agentId": agent["id"]})
            return result
        if method == "workspace.runtime.history":
            conversation = self.get("conversation", params.get("conversationId"))
            if params.get("messageId"):
                message = self.get("message", params["messageId"])
                offset = params.get("offset", 0)
                if message["conversationId"] != conversation["id"] or type(offset) is not int or not 0 <= offset <= len(message["body"]):
                    raise ValueError("현재 대화의 메시지와 읽을 위치를 확인해주세요.")
                end = offset + 4000
                return {"id": message["id"], "senderId": message["senderId"], "body": message["body"][offset:end], "nextOffset": end if end < len(message["body"]) else None, "attachments": message.get("attachments", []), "skills": message.get("skills", [])}
            messages = sorted([item for item in self.all("message") if item["conversationId"] == conversation["id"] and item.get("kind") != "tool"], key=lambda item: item["createdAt"])
            before = params.get("beforeId")
            if before:
                positions = [index for index, item in enumerate(messages) if item["id"] == before]
                if not positions:
                    raise ValueError("현재 대화의 메시지를 기준으로 조회해주세요.")
                messages = messages[:positions[0]]
            page = messages[-20:]
            return {"messages": [{**{key: item.get(key) for key in ("id", "senderId", "createdAt", "status")}, "body": item["body"][:4000], "truncated": len(item["body"]) > 4000, "attachments": [{key: file.get(key) for key in ("id", "name", "kind")} for file in item.get("attachments", [])], "skills": [{"id": skill["id"], "name": skill["name"]} for skill in item.get("skills", [])]} for item in page], "beforeId": page[0]["id"] if len(messages) > 20 else None}
        if method == "workspace.runtime.proposal":
            return self.proposals.create(params)
        if method == "workspace.proposal.list":
            return self.proposals.list()
        if method == "workspace.proposal.resolve":
            return self.proposals.resolve(params)
        if method == "workspace.skill.list":
            return self.all("skill")
        if method == "workspace.skill.save":
            return self.skills.save(params)
        if method == "workspace.skill.delete":
            return self.skills.delete(params.get("id"))
        if method == "workspace.routine.list":
            return self.routines.list()
        if method == "workspace.template.list":
            return self.all("agent_template")
        if method == "workspace.template.builtins":
            return self.templates.builtins()
        if method == "workspace.template.export":
            return self.templates.export(params.get("id"))
        if method == "workspace.template.import":
            return self.templates.import_template(params)
        if method == "workspace.document.list":
            return self.documents.list(params.get("conversationId"))
        if method == "workspace.document.search":
            return self.documents.search(params.get("query", ""), params.get("conversationId"), params.get("limit", 50))
        if method == "workspace.document.proposals":
            return self.documents.proposals.list(params.get("conversationId"))
        if method == "workspace.document.proposal":
            return self.get("document_proposal", params.get("id"))
        if method == "workspace.document.resolve":
            return self.documents.proposals.resolve(params)
        if method == "workspace.runtime.document":
            return self.documents.runtime(params)
        if method == "workspace.document.get":
            return self.documents.get(params.get("id"), params.get("revision"))
        if method == "workspace.document.history":
            return self.documents.history(params.get("id"))
        if method == "workspace.document.save":
            return self.documents.save(params)
        if method == "workspace.document.delete":
            return self.documents.delete(params.get("id"), params.get("expectedRevision"))
        if method == "workspace.template.save":
            return self.templates.save(params)
        if method == "workspace.template.delete":
            return self.templates.delete(params.get("id"))
        if method == "workspace.routine.save":
            return self.routines.save(params)
        if method == "workspace.routine.run":
            return self.routines.run(params.get("id"), params.get("operationId"))
        if method == "workspace.routine.delete":
            return self.routines.delete(params.get("id"))
        if method == "workspace.runtime.agent":
            return self.active_agent(params.get("id"))
        if method == "workspace.runtime.session":
            item = self.get("conversation", params.get("conversationId"))
            if params.get("agentId") not in item["members"]:
                raise ValueError("대화 참여자가 아닙니다.")
            thread_id = self.text(params.get("threadId"), "실행 스레드", 200)
            version = params.get("toolVersion", 1)
            if type(version) is not int or version < 1:
                raise ValueError("실행 도구 버전을 확인해주세요.")
            signature = params.get("toolSignature", "")
            if not isinstance(signature, str) or (signature and (len(signature) != 64 or any(character not in "0123456789abcdef" for character in signature))):
                raise ValueError("실행 도구 구성을 확인해주세요.")
            previous = item.get("threadIds", {}).get(params["agentId"])
            if previous and previous != thread_id:
                item.setdefault("threadHistory", {}).setdefault(params["agentId"], []).append(previous)
            item.setdefault("threadIds", {})[params["agentId"]] = thread_id
            item.setdefault("threadToolVersions", {})[params["agentId"]] = version
            item.setdefault("threadToolSignatures", {})[params["agentId"]] = signature
            with self.db:
                self.put("conversation", item)
            return item
        if method == "workspace.runtime.message":
            return self.runtime_message(params)
        if method == "workspace.runtime.handoff":
            return self.runtime_handoff(params)
        if method == "workspace.runtime.artifact":
            conversation = self.get("conversation", params.get("conversationId"))
            if params.get("senderId") not in conversation["members"]:
                raise ValueError("대화 참여자의 산출물이 아닙니다.")
            attachment = validate_attachments([params.get("attachment")])[0]
            item = {"id": self.text(params.get("id"), "파일 ID", 300), "conversationId": conversation["id"],
                    "senderId": params["senderId"], "attachment": attachment, "createdAt": time.time()}
            with self.db:
                self.put("artifact", item)
            self.publish("artifact", item)
            return item
        if method == "workspace.runtime.delivery":
            item = self.get("message", params.get("id"))
            agent_id = params.get("agentId")
            if agent_id not in item["targets"]:
                raise ValueError("메시지 수신자가 아닙니다.")
            status = params.get("status")
            if status not in {"accepted", "running", "waiting", "completed", "failed", "interrupted"}:
                raise ValueError("전달 상태를 확인해주세요.")
            previous = item.setdefault("deliveries", {}).get(agent_id, {})
            if previous.get("status") in {"completed", "failed", "interrupted"}:
                return item
            now = time.time()
            item["deliveries"][agent_id] = {"status": status, "error": str(params.get("error") or "")[:2000],
                                           "startedAt": previous.get("startedAt", now),
                                           "endedAt": now if status in {"completed", "failed", "interrupted"} else None}
            states = [item["deliveries"].get(target, {}).get("status", "queued") for target in item["targets"]]
            item["status"] = "failed" if "failed" in states else "completed" if all(state == "completed" for state in states) else "interrupted" if all(state in {"completed", "interrupted"} for state in states) else "running" if "running" in states else "waiting" if "waiting" in states else "accepted"
            with self.db:
                self.put("message", item)
            self.publish("message", item)
            return item
        if method == "workspace.snapshot":
            return self.snapshot()
        if method == "workspace.agent.save":
            return self.agent_save(params)
        if method == "workspace.agent.delete":
            return self.agent_lifecycle.delete(params)
        if method == "workspace.agent.restore":
            return self.agent_lifecycle.restore(params)
        if method == "workspace.conversation.create":
            return self.conversation_create(params)
        if method == "workspace.conversation.get":
            conversation = self.get("conversation", params.get("id"))
            return {**conversation, "messages": sorted([item for item in self.all("message") if item["conversationId"] == conversation["id"]], key=lambda item: item["createdAt"])}
        if method == "workspace.conversation.update":
            return self.conversation_update(params)
        if method == "workspace.message.send":
            return self.message_send(params)
        if method == "workspace.message.retry":
            return self.message_retry(params)
        if method == "workspace.message.react":
            return self.message_react(params)
        if method == "workspace.search":
            query = self.text(params.get("query"), "검색어", 200).casefold()
            return {"agents": [item for item in self.all("agent") if not item.get("deletedAt") and query in (item["name"] + " " + item["instructions"]).casefold()],
                    "messages": sorted([item for item in self.all("message") if query in item["body"].casefold() or any(query in attachment["name"].casefold() for attachment in item.get("attachments", []))], key=lambda item: item["createdAt"], reverse=True)[:100],
                      "files": sorted([item for item in self.all("artifact") if query in item["attachment"]["name"].casefold()], key=lambda item: item["createdAt"], reverse=True)[:100],
                      "documents": self.documents.search(query, limit=20)}
        if method == "workspace.library":
            conversation_id = params.get("conversationId")
            if conversation_id:
                self.get("conversation", conversation_id)
            items = self.all("artifact")
            for message in self.all("message"):
                items.extend({"id": "attachment:" + message["id"] + ":" + item["id"], "conversationId": message["conversationId"],
                              "senderId": message["senderId"], "attachment": item, "createdAt": message["createdAt"]} for item in message.get("attachments", []))
            return sorted([item for item in items if not conversation_id or item["conversationId"] == conversation_id], key=lambda item: item["createdAt"], reverse=True)
        raise ValueError("허용되지 않은 워크스페이스 요청입니다.")

    def runtime_message(self, params):
        conversation = self.get("conversation", params.get("conversationId"))
        sender = params.get("senderId")
        if sender not in conversation["members"]:
            raise ValueError("대화 참여자만 응답할 수 있습니다.")
        identity = self.text(params.get("id"), "메시지 ID", 240)
        row = self.db.execute("SELECT data FROM workspace_objects WHERE kind='message' AND id=?", (identity,)).fetchone()
        previous = json.loads(row[0]) if row else None
        if previous and (previous["conversationId"] != conversation["id"] or previous["senderId"] != sender):
            raise ValueError("다른 메시지를 덮어쓸 수 없습니다.")
        status = params.get("status", "running")
        if status not in {"running", "completed", "failed", "interrupted", "waiting"}:
            raise ValueError("응답 상태를 확인해주세요.")
        item = previous or {"id": identity, "conversationId": conversation["id"], "senderId": sender, "createdAt": time.time(), "reactions": {}}
        item.update(body=self.text(params.get("body", ""), "응답", 200000, False), status=status,
                    kind=params.get("kind", "message"), updatedAt=time.time())
        if params.get("details") is not None:
            details = params["details"]
            if not isinstance(details, dict) or len(json.dumps(details, ensure_ascii=False)) > 32000:
                raise ValueError("실행 기록 크기를 확인해주세요.")
            item["details"] = details
        conversation["updatedAt"] = item["updatedAt"]
        if not previous:
            conversation["unread"] += 1
        with self.db:
            self.put("message", item)
            self.put("conversation", conversation)
        self.publish("message", item)
        if not previous or status != "running":
            self.publish("conversation", conversation)
        return item

    def runtime_handoff(self, params):
        conversation = self.get("conversation", params.get("conversationId"))
        sender, target = params.get("senderId"), params.get("targetId")
        if conversation["archived"] or sender not in conversation["members"] or target not in conversation["members"] or sender == target:
            raise ValueError("현재 대화의 다른 참여자에게만 인계할 수 있습니다.")
        root = self.get("message", params.get("rootId"))
        if root.get("cancelledAt") or root["status"] == "interrupted":
            raise ValueError("중단한 요청에는 새 작업을 인계할 수 없습니다.")
        if root["conversationId"] != conversation["id"] or root["senderId"] != "user":
            raise ValueError("사용자 요청에 연결된 인계가 아닙니다.")
        operation = "handoff:" + conversation["id"] + ":" + sender + ":" + self.text(params.get("operationId"), "인계 ID", 200)
        previous = self.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", (operation,)).fetchone()
        if previous:
            return self.get("message", previous[0])
        if len([item for item in self.all("message") if item.get("rootId") == root["id"] and item["senderId"] != "user"]) >= 24:
            raise ValueError("사용자 요청당 24회 인계 한도에 도달했습니다. 결과를 정리하세요.")
        item = {"id": uuid.uuid4().hex, "conversationId": conversation["id"], "senderId": sender,
                "body": self.text(params.get("body"), "인계 메시지"), "targets": [target], "rootId": root["id"],
                "kind": "handoff", "status": "queued", "reactions": {}, "createdAt": time.time()}
        with self.db:
            self.put("message", item)
            self.db.execute("INSERT INTO workspace_operations VALUES(?,?)", (operation, item["id"]))
        self.publish("message", item)
        self.emit({"type": "workspace.execute", "message": copy.deepcopy(item)})
        return item

    def agent_save(self, params):
        existing = self.active_agent(params["id"]) if params.get("id") else None
        item = existing or {"id": uuid.uuid4().hex, "createdAt": time.time(), "pinned": False, "hidden": False}
        for key in ("pinned", "hidden"):
            if key in params and type(params[key]) is not bool:
                raise ValueError(key + " 값은 참/거짓이어야 합니다.")
        if params.get("canCommunicate") is False and any(chat["resultOwnerId"] == item["id"] and not chat["archived"] for chat in self.all("conversation")):
            raise ValueError("진행 가능한 대화의 결과 담당자는 사용자 소통 권한을 유지해야 합니다.")
        item.update(self.agent_settings(params, item), pinned=params.get("pinned", item["pinned"]), hidden=params.get("hidden", item["hidden"]), updatedAt=time.time())
        if "provider" in params and item.get("legacy"):
            item["legacy"].pop("providerUnconfirmed", None)
        with self.db:
            self.put("agent", item)
        self.publish("agent", item)
        return item

    def agent_settings(self, params, existing=None):
        item = existing or {}
        for key in ("canCommunicate", "requestPermissions"):
            if key in params and type(params[key]) is not bool:
                raise ValueError(key + " 값은 참/거짓이어야 합니다.")
        provider = params.get("provider", item.get("provider", "codex"))
        if provider not in {"codex", "claude", "gemini"}:
            raise ValueError("지원하지 않는 제공자입니다.")
        if provider != "codex" and params.get("requestPermissions", item.get("requestPermissions", False)):
            raise ValueError("추가 권한 요청 도구는 Codex에서만 지원합니다.")
        return dict(name=self.text(params.get("name", item.get("name")), "이름", 80),
                    instructions=self.text(params.get("instructions", item.get("instructions", "")), "역할 지시", required=False),
                    provider=provider, model=self.text(params.get("model", item.get("model", "")), "모델", 200, False),
                    effort=self.text(params.get("effort", item.get("effort", "")), "추론 강도", 64, False),
                    projectRoot=self.text(params.get("projectRoot", item.get("projectRoot", "")), "프로젝트", 4096, False),
                    canCommunicate=params.get("canCommunicate", item.get("canCommunicate", True)),
                    requestPermissions=params.get("requestPermissions", item.get("requestPermissions", False)))

    def active_agent(self, identity):
        agent = self.get("agent", identity)
        if agent.get("deletedAt"):
            raise ValueError("삭제한 에이전트입니다. 관리에서 다시 사용으로 복원해주세요.")
        return agent

    def conversation_create(self, params):
        members = params.get("members")
        if not isinstance(members, list) or not 1 <= len(members) <= 6 or any(not isinstance(member, str) for member in members) or len(set(members)) != len(members):
            raise ValueError("대화에는 서로 다른 에이전트 1~6명이 필요합니다.")
        agents = [self.active_agent(member) for member in members]
        owner = params.get("resultOwnerId", members[0])
        if owner not in members or not next(agent for agent in agents if agent["id"] == owner)["canCommunicate"]:
            raise ValueError("결과 책임자는 사용자와 소통할 수 있는 대화 참여자여야 합니다.")
        if len(members) == 1:
            # 저장 시각이 같으면 마지막으로 복원하거나 읽은 대화를 우선한다.
            existing = next(iter(sorted([item for item in reversed(self.all("conversation")) if item["members"] == members and not item["archived"]], key=lambda item: item["updatedAt"], reverse=True)), None)
            if existing:
                return existing
        title = params.get("title") or ", ".join(agent["name"] for agent in agents)
        item = {"id": uuid.uuid4().hex, "title": self.text(title, "대화 이름", 200), "members": members,
                "resultOwnerId": owner, "kind": "direct" if len(members) == 1 else "group", "archived": False,
                "pinned": False, "unread": 0, "createdAt": time.time(), "updatedAt": time.time()}
        with self.db:
            self.put("conversation", item)
        self.publish("conversation", item)
        return item

    def conversation_update(self, params):
        item = self.get("conversation", params.get("id"))
        if params.get("archived") is False:
            for member in item["members"]:
                self.active_agent(member)
        if params.get("archived") is False and not self.get("agent", item["resultOwnerId"])["canCommunicate"]:
            raise ValueError("결과 담당자의 사용자 소통 권한을 켠 뒤 대화를 복원해주세요.")
        for key in ("archived", "pinned"):
            if key in params:
                if type(params[key]) is not bool:
                    raise ValueError(key + " 값은 참/거짓이어야 합니다.")
                item[key] = params[key]
        if "title" in params:
            item["title"] = self.text(params["title"], "대화 이름", 200)
        if params.get("markRead") is True:
            item["unread"] = 0
        item["updatedAt"] = time.time()
        with self.db:
            self.put("conversation", item)
        self.publish("conversation", item)
        return item

    def message_retry(self, params):
        source = self.get("message", params.get("id"))
        if source["senderId"] != "user" or not source.get("targets"):
            raise ValueError("사용자가 보낸 요청만 다시 시도할 수 있습니다.")
        operation = self.text(params.get("clientOperationId"), "전송 ID", 160)
        previous = self.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", (operation,)).fetchone()
        if previous:
            item = self.get("message", previous[0])
            if item.get("retryOf") != source["id"]:
                raise ValueError("다른 요청에 사용한 재시도 ID입니다.")
            return item
        targets = [target for target in source["targets"] if source.get("deliveries", {}).get(target, {}).get("status") in {"failed", "interrupted"}]
        if not targets:
            raise ValueError("실패하거나 중단된 대상이 없습니다.")
        return self.message_send({"conversationId": source["conversationId"], "clientOperationId": operation,
                                  "body": source["body"], "targets": targets, "attachments": source.get("attachments", []),
                                  "skillIds": [skill["id"] for skill in source.get("skills", [])], "replyTo": source.get("replyTo")}, retry_of=source["id"])

    def message_send(self, params, retry_of=None):
        conversation = self.get("conversation", params.get("conversationId"))
        if conversation["archived"]:
            raise ValueError("보관된 대화에는 메시지를 보낼 수 없습니다.")
        operation = self.text(params.get("clientOperationId"), "전송 ID", 160)
        previous = self.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", (operation,)).fetchone()
        if previous:
            message = self.get("message", previous[0])
            if message["conversationId"] != conversation["id"]:
                raise ValueError("다른 대화에 사용한 전송 ID입니다.")
            return message
        targets = params.get("targets", [conversation["resultOwnerId"]])
        if not isinstance(targets, list) or not targets or any(target not in conversation["members"] for target in targets):
            raise ValueError("대화 참여자만 지정할 수 있습니다.")
        for target in targets:
            self.active_agent(target)
        reply = params.get("replyTo")
        if reply and self.get("message", reply)["conversationId"] != conversation["id"]:
            raise ValueError("같은 대화의 메시지에만 답할 수 있습니다.")
        attachments = validate_attachments(params.get("attachments"))
        skills = self.skills.resolve(params.get("skillIds"), targets)
        item = {"id": uuid.uuid4().hex, "conversationId": conversation["id"], "senderId": "user",
                "body": self.text(params.get("body", ""), "메시지", required=not attachments and not skills), "targets": list(dict.fromkeys(targets)), "attachments": attachments, "skills": skills,
                "replyTo": reply, "status": "queued", "reactions": {}, "createdAt": time.time()}
        conversation["updatedAt"] = item["createdAt"]
        if retry_of:
            item["retryOf"] = retry_of
        with self.db:
            self.put("message", item)
            self.put("conversation", conversation)
            self.db.execute("INSERT INTO workspace_operations VALUES(?,?)", (operation, item["id"]))
        self.publish("message", item)
        self.publish("conversation", conversation)
        self.emit({"type": "workspace.execute", "message": copy.deepcopy(item)})
        return item

    def message_react(self, params):
        item = self.get("message", params.get("id"))
        reaction = self.text(params.get("reaction"), "반응", 16)
        if reaction in item["reactions"]:
            item["reactions"].pop(reaction)
        else:
            item["reactions"][reaction] = ["user"]
        with self.db:
            self.put("message", item)
        self.publish("message", item)
        return item

    def cancel_messages(self, conversation_id):
        self.get("conversation", conversation_id)
        changed, now = [], time.time()
        with self.db:
            for item in self.all("message"):
                if item["conversationId"] != conversation_id or not item.get("targets"):
                    continue
                deliveries = item.setdefault("deliveries", {})
                active = [target for target in item["targets"] if deliveries.get(target, {}).get("status") not in {"completed", "failed", "interrupted"}]
                if not active:
                    continue
                for target in active:
                    deliveries[target] = {**deliveries.get(target, {}), "status": "interrupted", "endedAt": now, "error": "사용자가 작업을 중단했습니다."}
                states = [deliveries[target]["status"] for target in item["targets"]]
                item.update(status="failed" if "failed" in states else "interrupted", cancelledAt=now)
                self.put("message", item)
                changed.append(item)
        for item in changed:
            self.publish("message", item)
        return {"messageIds": [item["id"] for item in changed]}
