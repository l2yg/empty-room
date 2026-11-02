import json
import time
from contextlib import nullcontext
from pathlib import Path

from apps.domains.orchestration.policy import canonical_file, file_identity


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
        rows = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='file_owner' AND json_extract(data,'$.project')=? ORDER BY rowid", (project,)).fetchall()
        return [json.loads(row[0]) for row in rows]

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

    def owner_identity(self, item):
        return self.owner_state(item)[1]

    def owner_state(self, item):
        physical = self.owner_path(item)
        root = item.get("projectRoot") or self.workspace.get("agent", item["agentId"]).get("projectRoot")
        return physical, file_identity(root, item["path"])

    def legacy_runs(self):
        if not self.workspace.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").fetchone():
            return
        rows = self.workspace.db.execute("SELECT data FROM runs WHERE COALESCE(json_extract(data,'$.status'),'') NOT IN ('completed','failed','stopped','blocked') AND COALESCE(json_extract(data,'$.projectRoot'),'')<>''")
        try:
            for row in rows:
                run = json.loads(row[0])
                if run.get("projectRoot"):
                    yield run
        finally:
            rows.close()

    def check_legacy(self, root, plan, run_id=None):
        resolved_root = str(Path(root).resolve())
        requested = tuple(tuple(worker.get("ownedFiles", [])) for worker in plan["workers"])
        states = {value: (self.physical_path(root, value), file_identity(root, value)) for files in requested for value in files}
        assigned = {location for location, _ in states.values()}
        identities = {identity for _, identity in states.values() if identity is not None}
        if not assigned:
            return
        for item in self.workspace.all("file_owner"):
            location, identity = self.owner_state(item)
            if location in assigned or identity in identities:
                raise ValueError("새 에이전트 실행이 소유한 실제 파일입니다. 해당 실행을 먼저 완료하거나 중단해주세요.")
        for other in self.legacy_runs():
            if other.get("id") == run_id:
                continue
            existing = {self.physical_path(other["projectRoot"], value) for worker in other.get("workers", []) for value in worker.get("ownedFiles", [])}
            existing_ids = {identity for worker in other.get("workers", []) for value in worker.get("ownedFiles", []) if (identity := file_identity(other["projectRoot"], value)) is not None}
            if assigned & existing or identities & existing_ids:
                raise ValueError("다른 CLI 실행이 소유한 파일입니다. 해당 실행을 먼저 완료하거나 중단해주세요.")
        if str(Path(root).resolve()) != resolved_root or tuple(tuple(worker.get("ownedFiles", [])) for worker in plan["workers"]) != requested:
            raise ValueError("CLI 배정 확인 중 프로젝트 경로나 소유 파일 계획이 변경됐습니다. 다시 배정해주세요.")
        for value, state in states.items():
            if (self.physical_path(root, value), file_identity(root, value)) != state:
                raise ValueError("CLI 배정 확인 중 파일 경로나 실제 파일이 변경됐습니다. 다시 배정해주세요.")

    def active_message(self, conversation, agent, identity):
        w = self.workspace
        message = w.get("message", identity)
        root = w.get("message", message["rootId"]) if message.get("rootId") else message
        delivery = message.get("deliveries", {}).get(agent["id"], {})
        if message["conversationId"] != conversation["id"] or agent["id"] not in message.get("targets", []) or message.get("cancelledAt") or message.get("status") == "interrupted" or root.get("conversationId") != conversation["id"] or root.get("senderId") != "user" or root.get("cancelledAt") or root.get("status") == "interrupted" or delivery.get("status") not in {"accepted", "running", "waiting"}:
            raise ValueError("중단되지 않은 원래 사용자 요청의 진행 중 담당 작업에서만 파일 소유권을 사용할 수 있습니다.")
        return message

    def check(self, params):
        with nullcontext() if self.workspace.db.in_transaction else self.workspace.db:
            if not self.workspace.db.in_transaction:
                self.workspace.db.execute("BEGIN IMMEDIATE")
            return self.check_locked(params)

    def check_locked(self, params):
        conversation, agent, root, project = self.scope(params)
        values = params.get("files")
        if not isinstance(values, list) or not values or len(values) > 200:
            raise ValueError("변경 파일 목록을 확인해주세요.")
        if any(not isinstance(value, str) for value in values):
            raise ValueError("변경 파일 경로를 확인해주세요.")
        active_ids = params.get("messageIds")
        if active_ids is not None:
            if not isinstance(active_ids, list) or not active_ids or any(not isinstance(identity, str) for identity in active_ids):
                raise ValueError("진행 중인 담당 작업을 확인해주세요.")
            for identity in dict.fromkeys(active_ids):
                self.active_message(conversation, agent, identity)
        resolved_root = str(Path(root).resolve())

        def relative(value):
            target = Path(value)
            if target.is_absolute():
                try:
                    value = target.resolve().relative_to(Path(root).resolve()).as_posix()
                except ValueError as error:
                    raise ValueError("프로젝트 밖 파일 변경을 감지했습니다.") from error
            return value

        files = []
        for requested in values:
            value = relative(requested)
            files.append((requested, value, canonical_file(root, value)))
        states = {canonical: (self.physical_path(root, canonical), file_identity(root, canonical)) for _, _, canonical in files}
        all_owners = self.workspace.all("file_owner")
        owners = {item["path"].casefold(): item for item in all_owners if item["project"] == project}
        owner_ids = {}
        for item in all_owners:
            identity = self.owner_identity(item)
            if identity is not None:
                owner_ids.setdefault(identity, set()).add((item["project"], item["conversationId"], item["agentId"]))
        legacy_paths, legacy_ids = set(), set()
        for run in self.legacy_runs():
            for worker in run.get("workers", []):
                for value in worker.get("ownedFiles", []):
                    legacy_paths.add(self.physical_path(run["projectRoot"], value))
                    identity = file_identity(run["projectRoot"], value)
                    if identity is not None:
                        legacy_ids.add(identity)
        for _, value, canonical in files:
            if canonical_file(root, value) != canonical:
                raise ValueError("확인 중 파일 경로의 연결 대상이 바뀌었습니다. 다시 확인해주세요.")
            owner = owners.get(canonical.casefold())
            if not owner or (owner["conversationId"], owner["agentId"]) != (conversation["id"], agent["id"]):
                raise ValueError("미배정 또는 다른 실행 소유 파일 변경을 감지했습니다: " + canonical)
            if self.owner_path(owner) != self.physical_path(root, canonical):
                raise ValueError("배정 이후 변경된 파일 경로입니다: " + canonical)
            if active_ids is not None and owner["messageId"] not in active_ids:
                raise ValueError("현재 작업에 배정되지 않은 파일입니다: " + canonical)
            identity = file_identity(root, canonical)
            if self.physical_path(root, canonical) in legacy_paths or identity is not None and identity in legacy_ids:
                raise ValueError("기존 CLI 실행이 같은 실제 파일을 소유하고 있습니다: " + canonical)
            if identity is not None and owner_ids.get(identity, set()) - {(project, conversation["id"], agent["id"])}:
                raise ValueError("다른 실행이 같은 실제 파일의 별칭을 소유하고 있습니다: " + canonical)
        current_conversation, current_agent, current_root, current_project = self.scope(params)
        if str(Path(root).resolve()) != resolved_root or str(Path(current_root).resolve()) != resolved_root or current_project != project:
            raise ValueError("파일 소유권 확인 중 프로젝트 경로가 변경됐습니다. 다시 확인해주세요.")
        if active_ids is not None:
            for identity in dict.fromkeys(active_ids):
                self.active_message(current_conversation, current_agent, identity)
        for requested, value, canonical in files:
            if relative(requested) != value or canonical_file(root, value) != canonical or (self.physical_path(root, canonical), file_identity(root, canonical)) != states[canonical]:
                raise ValueError("파일 소유권 확인 중 파일 경로나 실제 파일이 변경됐습니다. 다시 확인해주세요.")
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
        resolved_root = str(Path(root).resolve())
        files = [canonical_file(root, value) for value in values]
        identities = {value: file_identity(root, value) for value in files}
        physical = {value: self.physical_path(root, value) for value in files}
        existing_ids = [identity for identity in identities.values() if identity is not None]
        if len(set(existing_ids)) != len(existing_ids):
            raise ValueError("이름이 다른 같은 실제 파일을 중복 배정할 수 없습니다.")
        if len({value.casefold() for value in files}) != len(files):
            raise ValueError("중복된 파일 경로입니다.")
        owners = w.all("file_owner")
        owned_paths, owned_ids = {}, {}
        for item in owners:
            location, identity = self.owner_state(item)
            scope = (item["project"], item["conversationId"], item["agentId"])
            owned_paths.setdefault(location, set()).add(scope)
            if identity is not None:
                owned_ids.setdefault(identity, set()).add(scope)
        for run in self.legacy_runs():
            legacy_files = {self.physical_path(run["projectRoot"], value) for worker in run.get("workers", []) for value in worker.get("ownedFiles", [])}
            legacy_ids = {identity for worker in run.get("workers", []) for value in worker.get("ownedFiles", []) if (identity := file_identity(run["projectRoot"], value)) is not None}
            if any(value in legacy_files for value in physical.values()) or set(existing_ids) & legacy_ids:
                raise ValueError("기존 CLI 실행이 소유한 파일입니다. 해당 실행을 먼저 완료하거나 중단해주세요.")
        current_scope = {(project, conversation["id"], agent["id"])}
        for value in files:
            if owned_paths.get(physical[value], set()) - current_scope:
                raise ValueError("다른 실행이 소유한 파일입니다: " + value)
            if identities[value] is not None and owned_ids.get(identities[value], set()) - current_scope:
                raise ValueError("다른 실행이 같은 실제 파일을 소유하고 있습니다: " + value)
        if str(Path(root).resolve()) != resolved_root or w.memory.project(root) != project:
            raise ValueError("배정 확인 중 프로젝트 경로가 변경됐습니다. 다시 배정해주세요.")
        for original, value in zip(values, files):
            if canonical_file(root, original) != value or self.physical_path(root, value) != physical[value] or file_identity(root, value) != identities[value]:
                raise ValueError("배정 확인 중 파일 경로나 실제 파일이 변경됐습니다. 다시 배정해주세요.")
        items = []
        for value in files:
            identity = project + ":" + value.casefold()
            item = {"id": identity, "project": project, "projectRoot": resolved_root, "physicalPath": physical[value], "path": value, "conversationId": conversation["id"], "agentId": agent["id"], "messageId": message["id"], "updatedAt": time.time()}
            w.put("file_owner", item)
            items.append(item)
        return items

    def release(self, params):
        w = self.workspace
        conversation_id, agent_id = params.get("conversationId"), params.get("agentId")
        identities = params.get("messageIds")
        if not isinstance(identities, list) or any(not isinstance(identity, str) for identity in identities):
            raise ValueError("종료한 작업 ID를 확인해주세요.")
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            w.get("conversation", conversation_id)
            w.get("agent", agent_id)
            items = []
            identities = list(dict.fromkeys(identities))
            for start in range(0, len(identities), 400):
                batch = identities[start:start + 400]
                placeholders = ",".join("?" for _ in batch)
                rows = w.db.execute("SELECT data,rowid FROM workspace_objects WHERE kind='file_owner' AND json_extract(data,'$.conversationId')=? AND json_extract(data,'$.agentId')=? AND json_extract(data,'$.messageId') IN (" + placeholders + ") ORDER BY rowid", (conversation_id, agent_id, *batch)).fetchall()
                items.extend((position, json.loads(data)) for data, position in rows)
            items = [item for _, item in sorted(items, key=lambda entry: entry[0])]
            for item in items:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='file_owner' AND id=?", (item["id"],))
        for item in items:
            w.emit({"type": "workspace.file_owner.released", "id": item["id"]})
        return {"released": len(items)}
