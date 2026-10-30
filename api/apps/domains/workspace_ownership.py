import json
import time
from pathlib import Path

from apps.domains.orchestration.policy import canonical_file


class WorkspaceOwnership:
    def __init__(self, workspace):
        self.workspace = workspace

    def scope(self, params):
        w = self.workspace
        conversation = w.get("conversation", params.get("conversationId"))
        agent = w.active_agent(params.get("agentId"))
        if agent["id"] not in conversation["members"] or conversation["archived"]:
            raise ValueError("현재 대화의 참여자만 파일 소유권을 사용할 수 있습니다.")
        root = agent.get("projectRoot")
        if not root or not Path(root).is_absolute() or not Path(root).is_dir():
            raise ValueError("실제 프로젝트 폴더를 먼저 선택해주세요.")
        expected = params.get("expectedProjectRoot")
        if expected is not None and w.memory.project(expected) != w.memory.project(root):
            raise ValueError("프로젝트가 변경됐습니다. 파일 소유권을 다시 확인해주세요.")
        return conversation, agent, root, w.memory.project(root)

    def list(self, params):
        _, _, _, project = self.scope(params)
        return [item for item in self.workspace.all("file_owner") if item["project"] == project]

    @staticmethod
    def physical_path(root, value):
        relative = canonical_file(root, value)
        return str((Path(root).resolve() / relative).resolve()).casefold()

    def owner_path(self, item):
        root = item.get("projectRoot")
        if root is None:
            root = self.workspace.get("agent", item["agentId"]).get("projectRoot")
        if not root or not Path(root).is_absolute() or self.workspace.memory.project(root) != item["project"]:
            raise ValueError("기존 파일 배정의 프로젝트 경로를 확인할 수 없습니다. 기존 실행을 완료하거나 중단한 뒤 다시 배정해주세요.")
        physical = self.physical_path(root, item["path"])
        if item.get("physicalPath") is not None and item["physicalPath"] != physical:
            raise ValueError("기존 배정 이후 파일 경로의 연결 대상이 바뀌었습니다. 기존 실행을 완료하거나 중단한 뒤 다시 배정해주세요.")
        return physical

    def check_legacy(self, root, plan, run_id=None):
        assigned = {self.physical_path(root, value) for worker in plan["workers"] for value in worker.get("ownedFiles", [])}
        if not assigned:
            return
        if any(self.owner_path(item) in assigned for item in self.workspace.all("file_owner")):
            raise ValueError("새 에이전트 실행이 소유한 파일입니다. 해당 실행을 먼저 완료하거나 중단해주세요.")
        if self.workspace.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").fetchone():
            for row in self.workspace.db.execute("SELECT data FROM runs"):
                other = json.loads(row[0])
                if other.get("id") == run_id or other.get("status") in {"completed", "failed", "stopped", "blocked"} or not other.get("projectRoot"):
                    continue
                existing = {self.physical_path(other["projectRoot"], value) for worker in other.get("workers", []) for value in worker.get("ownedFiles", [])}
                if assigned & existing:
                    raise ValueError("다른 CLI 실행이 소유한 파일입니다. 해당 실행을 먼저 완료하거나 중단해주세요.")

    def active_message(self, conversation, agent, identity):
        w = self.workspace
        message = w.get("message", identity)
        root = w.get("message", message["rootId"]) if message.get("rootId") else message
        delivery = message.get("deliveries", {}).get(agent["id"], {})
        if message["conversationId"] != conversation["id"] or agent["id"] not in message.get("targets", []) or message.get("cancelledAt") or message.get("status") == "interrupted" or root.get("conversationId") != conversation["id"] or root.get("senderId") != "user" or root.get("cancelledAt") or root.get("status") == "interrupted" or delivery.get("status") not in {"accepted", "running", "waiting"}:
            raise ValueError("중단되지 않은 원래 사용자 요청의 진행 중 담당 작업에서만 파일 소유권을 사용할 수 있습니다.")
        return message

    def check(self, params):
        with self.workspace.db:
            if not self.workspace.db.in_transaction:
                self.workspace.db.execute("BEGIN IMMEDIATE")
            return self.check_locked(params)

    def check_locked(self, params):
        conversation, agent, root, _ = self.scope(params)
        values = params.get("files")
        if not isinstance(values, list) or not values or len(values) > 100:
            raise ValueError("변경 파일 목록을 확인해주세요.")
        owners = {item["path"].casefold(): item for item in self.list(params)}
        active_ids = params.get("messageIds")
        if active_ids is not None:
            if not isinstance(active_ids, list) or not active_ids or any(not isinstance(identity, str) for identity in active_ids):
                raise ValueError("진행 중인 담당 작업을 확인해주세요.")
            for identity in active_ids:
                self.active_message(conversation, agent, identity)
        for value in values:
            if not isinstance(value, str):
                raise ValueError("변경 파일 경로를 확인해주세요.")
            target = Path(value)
            if target.is_absolute():
                try:
                    value = target.resolve().relative_to(Path(root).resolve()).as_posix()
                except ValueError as error:
                    raise ValueError("프로젝트 밖 파일 변경을 감지했습니다.") from error
            canonical = canonical_file(root, value)
            owner = owners.get(canonical.casefold())
            if not owner or (owner["conversationId"], owner["agentId"]) != (conversation["id"], agent["id"]):
                raise ValueError("미배정 또는 다른 실행 소유 파일 변경을 감지했습니다: " + canonical)
            if self.owner_path(owner) != self.physical_path(root, canonical):
                raise ValueError("배정 이후 변경된 파일 경로입니다: " + canonical)
            if active_ids is not None and owner["messageId"] not in active_ids:
                raise ValueError("현재 작업에 배정되지 않은 파일입니다: " + canonical)
        return {"allowed": True}

    def claim(self, params):
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            items = self.claim_locked(params)
        for item in items:
            w.publish("file_owner", item)
        return items

    def claim_locked(self, params):
        w = self.workspace
        conversation, agent, root, project = self.scope(params)
        message = self.active_message(conversation, agent, params.get("messageId"))
        values = params.get("files")
        if not isinstance(values, list) or not 1 <= len(values) <= 100:
            raise ValueError("개별 파일을 1~100개 지정해주세요.")
        files = [canonical_file(root, value) for value in values]
        if len({value.casefold() for value in files}) != len(files):
            raise ValueError("중복된 파일 경로입니다.")
        owners = w.all("file_owner")
        owned_paths = [(self.owner_path(item), item) for item in owners]
        physical = {value: self.physical_path(root, value) for value in files}
        if w.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").fetchone():
            for row in w.db.execute("SELECT data FROM runs"):
                run = json.loads(row[0])
                if run.get("status") in {"completed", "failed", "stopped", "blocked"} or not run.get("projectRoot"):
                    continue
                legacy_files = {self.physical_path(run["projectRoot"], value) for worker in run.get("workers", []) for value in worker.get("ownedFiles", [])}
                if any(value in legacy_files for value in physical.values()):
                    raise ValueError("기존 CLI 실행이 소유한 파일입니다. 해당 실행을 먼저 완료하거나 중단해주세요.")
        for value in files:
            if any(location == physical[value] and (item["project"] != project or (item["conversationId"], item["agentId"]) != (conversation["id"], agent["id"])) for location, item in owned_paths):
                raise ValueError("다른 실행이 소유한 파일입니다: " + value)
        items = []
        for value in files:
            identity = project + ":" + value.casefold()
            item = {"id": identity, "project": project, "projectRoot": str(Path(root).resolve()), "physicalPath": physical[value], "path": value, "conversationId": conversation["id"], "agentId": agent["id"], "messageId": message["id"], "updatedAt": time.time()}
            w.put("file_owner", item)
            items.append(item)
        return items

    def release(self, params):
        w = self.workspace
        conversation_id, agent_id = params.get("conversationId"), params.get("agentId")
        w.get("conversation", conversation_id)
        w.get("agent", agent_id)
        identities = params.get("messageIds")
        if not isinstance(identities, list) or any(not isinstance(identity, str) for identity in identities):
            raise ValueError("종료한 작업 ID를 확인해주세요.")
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            items = [item for item in w.all("file_owner") if item["conversationId"] == conversation_id and item["agentId"] == agent_id and item["messageId"] in identities]
            for item in items:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='file_owner' AND id=?", (item["id"],))
        for item in items:
            w.emit({"type": "workspace.file_owner.released", "id": item["id"]})
        return {"released": len(items)}
