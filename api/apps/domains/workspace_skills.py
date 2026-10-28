import time
import uuid


class WorkspaceSkills:
    def __init__(self, workspace):
        self.workspace = workspace

    def save(self, params, create_id=None, proposal_id=None):
        w = self.workspace
        if create_id:
            previous = next((item for item in w.all("skill") if item["id"] == create_id), None)
            if previous:
                return previous
        item = w.get("skill", params["id"]) if params.get("id") else {"id": create_id or uuid.uuid4().hex, "createdAt": time.time()}
        name = w.text(params.get("name", item.get("name")), "스킬 이름", 80)
        if any(character in name for character in "/\r\n"):
            raise ValueError("스킬 이름에는 / 또는 줄바꿈을 넣을 수 없습니다.")
        if any(skill["id"] != item["id"] and skill["name"].casefold() == name.casefold() for skill in w.all("skill")):
            raise ValueError("같은 이름의 스킬이 있습니다.")
        enabled = params.get("enabledAgentIds", item.get("enabledAgentIds", []))
        if not isinstance(enabled, list) or len(enabled) > 200 or any(not isinstance(identity, str) for identity in enabled) or len(set(enabled)) != len(enabled):
            raise ValueError("스킬을 사용할 에이전트를 확인해주세요.")
        for identity in enabled:
            w.get("agent", identity)
        item.update(name=name, description=w.text(params.get("description", item.get("description", "")), "스킬 설명", 500, False),
                    instructions=w.text(params.get("instructions", item.get("instructions")), "스킬 절차", 12000),
                    enabledAgentIds=enabled, updatedAt=time.time())
        if proposal_id:
            item["lastProposalId"] = proposal_id
        else:
            item.pop("lastProposalId", None)
        with w.db:
            w.put("skill", item)
        w.publish("skill", item)
        return item

    def resolve(self, identities, targets):
        if identities is None:
            return []
        if not isinstance(identities, list) or len(identities) > 3 or any(not isinstance(identity, str) for identity in identities) or len(set(identities)) != len(identities):
            raise ValueError("서로 다른 스킬을 최대 3개 선택해주세요.")
        result = []
        for identity in identities:
            skill = self.workspace.get("skill", identity)
            if any(target not in skill["enabledAgentIds"] for target in targets):
                raise ValueError(skill["name"] + " 스킬을 메시지 담당 에이전트에게 먼저 켜주세요.")
            result.append({key: skill[key] for key in ("id", "name", "description", "instructions", "updatedAt")})
        if sum(len(skill["instructions"]) for skill in result) > 32000:
            raise ValueError("선택한 스킬의 전체 절차는 32,000자 이하여야 합니다.")
        return result

    def delete(self, identity, proposal=None):
        self.workspace.get("skill", identity)
        paused = []
        with self.workspace.db:
            if proposal:
                self.workspace.put("proposal", proposal)
            self.workspace.db.execute("DELETE FROM workspace_objects WHERE kind='skill' AND id=?", (identity,))
            for routine in self.workspace.all("routine"):
                if identity in routine.get("skillIds", []) and routine["enabled"]:
                    routine["enabled"] = False
                    self.workspace.put("routine", routine)
                    paused.append(routine)
        for routine in paused:
            self.workspace.publish("routine", routine)
        self.workspace.routines.changed.set()
        self.workspace.emit({"type": "workspace.skill.deleted", "id": identity})
        return {}
