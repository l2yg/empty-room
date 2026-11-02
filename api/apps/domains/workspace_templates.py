import hashlib
import json
import math
import time
import uuid


class WorkspaceTemplates:
    PORTABLE_FIELDS = {"name", "instructions", "provider", "model", "effort", "canCommunicate", "shellTools"}

    def __init__(self, workspace):
        self.workspace = workspace

    def save(self, params):
        w = self.workspace
        if set(params) - {"id", "sourceAgentId", "name", "description", "expectedUpdatedAt"}:
            raise ValueError("템플릿 이름·설명과 원본 에이전트만 지정해주세요.")
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            existing = w.get("agent_template", params["id"]) if params.get("id") else None
            if "expectedUpdatedAt" in params:
                expected = params["expectedUpdatedAt"]
                if not existing or type(expected) not in {int, float} or not math.isfinite(expected) or expected != existing["updatedAt"]:
                    raise ValueError("템플릿이 변경됐습니다. 현재 입력을 보존한 뒤 목록을 다시 확인해주세요.")
            if not existing and w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='agent_template'").fetchone()[0] >= 100:
                raise ValueError("에이전트 템플릿은 최대 100개입니다.")
            item = existing or {"id": uuid.uuid4().hex, "createdAt": time.time()}
            if params.get("sourceAgentId") or not existing:
                source = w.active_agent(params.get("sourceAgentId"))
                if source.get("legacy", {}).get("providerUnconfirmed"):
                    raise ValueError("원본 에이전트의 제공자를 확인하고 저장한 뒤 템플릿으로 만드세요.")
                item["settings"] = {key: source[key] for key in ("name", "instructions", "provider", "model", "effort", "projectRoot", "canCommunicate", "requestPermissions", "shellTools") if key in source}
            item.update(name=w.text(params.get("name", item.get("name")), "템플릿 이름", 80),
                        description=w.text(params.get("description", item.get("description", "")), "설명", 500, False), updatedAt=time.time())
            w.put("agent_template", item)
        w.publish("agent_template", item)
        return item

    def delete(self, identity, expected_updated_at=None):
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            current = w.get("agent_template", identity)
            if expected_updated_at is not None and (type(expected_updated_at) not in {int, float} or not math.isfinite(expected_updated_at) or expected_updated_at != current["updatedAt"]):
                raise ValueError("템플릿이 변경됐습니다. 목록을 다시 확인한 뒤 삭제해주세요.")
            w.db.execute("DELETE FROM workspace_objects WHERE kind='agent_template' AND id=?", (identity,))
        w.emit({"type": "workspace.template.deleted", "id": identity})
        return {}

    def export(self, identity):
        item = self.workspace.get("agent_template", identity)
        return {"format": "empty-room.agent-template", "version": 1, "template": {
            "name": item["name"], "description": item["description"],
            "settings": {key: value for key, value in item["settings"].items() if key in self.PORTABLE_FIELDS}}}

    def export_agent(self, identity):
        source = self.workspace.active_agent(identity)
        if source.get("legacy", {}).get("providerUnconfirmed"):
            raise ValueError("원본 에이전트의 제공자를 확인하고 저장한 뒤 내보내세요.")
        return {"format": "empty-room.agent-template", "version": 1, "template": {
            "name": source["name"], "description": "",
            "settings": {key: value for key, value in source.items() if key in self.PORTABLE_FIELDS}}}

    @staticmethod
    def builtins():
        roles = [("research", "근거 조사", "자료를 조사하고 출처와 한계를 정리합니다.", "사용자 요청에 필요한 자료를 조사하세요. 직접 확인한 사실과 추정을 구분하고 출처·확인 시각·남은 불확실성을 전달하세요. 과거 자료는 현재 상태와 대조하세요."),
                 ("review", "변경 검토", "변경의 오류·회귀·검증 공백을 확인합니다.", "요청한 변경의 실제 diff와 관련 동작을 검토하세요. 재현 가능한 오류와 검증 공백을 우선하고 근거 파일·재현 조건을 전달하세요. 검토만 요청받았다면 소스 파일을 수정하지 마세요. 동료가 확인한 검증을 불필요하게 반복하지 마세요.")]
        return [{"id": identity, "bundle": {"format": "empty-room.agent-template", "version": 1, "template": {
            "name": name, "description": description, "settings": {"name": name, "instructions": instructions, "provider": "codex", "model": "", "effort": "", "canCommunicate": True}}}} for identity, name, description, instructions in roles]

    def import_template(self, params):
        w = self.workspace
        if set(params) - {"content", "preview", "operationId"} or type(params.get("preview", False)) is not bool:
            raise ValueError("템플릿 가져오기 형식을 확인해주세요.")
        content = params.get("content")
        if not isinstance(content, str) or len(content) > 50000:
            raise ValueError("템플릿 JSON은 최대 50,000자입니다.")
        try:
            bundle = json.loads(content)
        except (ValueError, RecursionError) as error:
            raise ValueError("유효한 템플릿 JSON을 입력해주세요.") from error
        if not isinstance(bundle, dict) or set(bundle) != {"format", "version", "template"} or bundle["format"] != "empty-room.agent-template" or type(bundle["version"]) is not int or bundle["version"] != 1:
            raise ValueError("지원하는 템플릿 형식과 버전을 확인해주세요.")
        data = bundle["template"]
        if not isinstance(data, dict) or set(data) != {"name", "description", "settings"} or not isinstance(data["settings"], dict) or set(data["settings"]) - self.PORTABLE_FIELDS:
            raise ValueError("템플릿에 허용하지 않은 설정이 포함되어 있습니다.")
        settings = w.agent_settings(data["settings"])
        normalized = {"name": w.text(data["name"], "템플릿 이름", 80), "description": w.text(data["description"], "설명", 500, False), "settings": settings}
        if params.get("preview"):
            return normalized
        operation = w.text(params.get("operationId"), "가져오기 요청 ID", 100)
        try:
            fingerprint = hashlib.sha256(json.dumps(normalized, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
        except UnicodeError:
            raise ValueError("템플릿에 올바르지 않은 유니코드 문자가 있습니다.") from None
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            previous = w.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", ("template-import:" + operation,)).fetchone()
            if previous:
                item = w.get("agent_template", previous[0])
                same = item["importFingerprint"] == fingerprint if "importFingerprint" in item else all(item[key] == value for key, value in normalized.items())
                if not same:
                    raise ValueError("같은 가져오기 요청 ID에 다른 내용을 사용할 수 없습니다.")
                return item
            if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='agent_template'").fetchone()[0] >= 100:
                raise ValueError("에이전트 템플릿은 최대 100개입니다.")
            item = {"id": uuid.uuid4().hex, "createdAt": time.time(), "updatedAt": time.time(), "importFingerprint": fingerprint, **normalized}
            w.put("agent_template", item)
            w.db.execute("INSERT INTO workspace_operations (id, message_id) VALUES (?, ?)", ("template-import:" + operation, item["id"]))
        w.publish("agent_template", item)
        return item
