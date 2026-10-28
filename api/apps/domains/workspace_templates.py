import time
import uuid


class WorkspaceTemplates:
    def __init__(self, workspace):
        self.workspace = workspace

    def save(self, params):
        w = self.workspace
        if set(params) - {"id", "sourceAgentId", "name", "description"}:
            raise ValueError("템플릿 이름·설명과 원본 에이전트만 지정해주세요.")
        existing = w.get("agent_template", params["id"]) if params.get("id") else None
        if not existing and len(w.all("agent_template")) >= 100:
            raise ValueError("에이전트 템플릿은 최대 100개입니다.")
        item = existing or {"id": uuid.uuid4().hex, "createdAt": time.time()}
        if params.get("sourceAgentId") or not existing:
            source = w.get("agent", params.get("sourceAgentId"))
            if source.get("legacy", {}).get("providerUnconfirmed"):
                raise ValueError("원본 에이전트의 제공자를 확인하고 저장한 뒤 템플릿으로 만드세요.")
            item["settings"] = {key: source[key] for key in ("name", "instructions", "provider", "model", "effort", "projectRoot", "canCommunicate", "requestPermissions") if key in source}
        item.update(name=w.text(params.get("name", item.get("name")), "템플릿 이름", 80),
                    description=w.text(params.get("description", item.get("description", "")), "설명", 500, False), updatedAt=time.time())
        with w.db:
            w.put("agent_template", item)
        w.publish("agent_template", item)
        return item

    def delete(self, identity):
        w = self.workspace
        w.get("agent_template", identity)
        with w.db:
            w.db.execute("DELETE FROM workspace_objects WHERE kind='agent_template' AND id=?", (identity,))
        w.emit({"type": "workspace.template.deleted", "id": identity})
        return {}
