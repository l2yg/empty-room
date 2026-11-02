import json
import time


class WorkspaceSkillEditor:
    def __init__(self, workspace):
        self.workspace = workspace

    def read(self, params):
        if params.get("slot") not in ("skill", "demonstration"):
            raise ValueError("보관할 스킬 편집 종류를 확인해주세요.")
        row = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='skill_editor' AND id=?", (params["slot"],)).fetchone()
        item = json.loads(row[0]) if row else {"id": params["slot"], "revision": 0, "draft": None}
        if not isinstance(item, dict) or item.get("id") != params["slot"] or type(item.get("revision")) is not int or item["revision"] < 0 or "draft" not in item:
            raise ValueError("보관된 편집 초안의 버전을 확인하지 못했습니다. 기존 기록은 유지합니다.")
        if item.get("draft") is not None:
            self.validate(params["slot"], item["draft"])
        return item

    @staticmethod
    def validate(slot, draft):
        fields = {"name": 80, "description": 500, "instructions": 12000, "variables": 410} if slot == "skill" else {"goal": 1000, "steps": 8000, "expected": 1000, "variables": 2600}
        extras = {"source", "agentIds"} if slot == "skill" else {"materials"}
        if not isinstance(draft, dict) or set(draft) != set(fields) | extras or any(not isinstance(draft.get(key), str) or len(draft[key]) > limit for key, limit in fields.items()):
            raise ValueError("편집 중인 내용의 항목과 길이 한도를 확인해주세요.")
        if slot == "skill":
            source = draft["source"]
            if not isinstance(source, dict) or set(source) - {"id", "demonstrationId", "updatedAt"} or any(not isinstance(value, str) or not value or len(value) > 240 for key, value in source.items() if key != "updatedAt") or "updatedAt" in source and (type(source["updatedAt"]) not in {int, float} or not 0 <= source["updatedAt"] <= 1e12):
                raise ValueError("편집 초안의 원본 연결을 확인해주세요.")
            agents = draft["agentIds"]
            if not isinstance(agents, list) or len(agents) > 200 or any(not isinstance(identity, str) or not 1 <= len(identity) <= 240 for identity in agents) or len(set(agents)) != len(agents):
                raise ValueError("편집 초안의 에이전트 목록을 확인해주세요.")
        else:
            materials = draft["materials"]
            if not isinstance(materials, list) or len(materials) > 4 or any(not isinstance(item, dict) or set(item) not in ({"id", "name", "kind"}, {"id", "name", "kind", "step", "stepText"}) or item.get("kind") != "image" or not isinstance(item.get("id"), str) or not 1 <= len(item["id"]) <= 512 or not isinstance(item.get("name"), str) or len(item["name"]) > 500 or "step" in item and (type(item["step"]) is not int or not 1 <= item["step"] <= 30 or not isinstance(item["stepText"], str) or not 1 <= len(item["stepText"]) <= 250) for item in materials):
                raise ValueError("편집 초안의 이미지 참조를 확인해주세요.")
        if len(json.dumps(draft, ensure_ascii=False).encode("utf-8")) > 128 * 1024:
            raise ValueError("편집 초안의 보관 크기 한도를 넘었습니다.")

    def history(self, params, action):
        slot = params.get("slot")
        if slot not in {"skill", "demonstration"}:
            raise ValueError("편집 이력 종류를 확인해주세요.")
        w = self.workspace
        if action == "list":
            cursor = params.get("cursor")
            if cursor is not None and (type(cursor) is not int or cursor < 1):
                raise ValueError("편집 이력의 다음 위치를 확인해주세요.")
            rows = w.db.execute("SELECT json_extract(data,'$.revision'),json_extract(data,'$.updatedAt'),substr(COALESCE(json_extract(data,'$.draft.name'),json_extract(data,'$.draft.goal'),''),1,100) FROM workspace_objects WHERE kind='skill_editor_history' AND json_extract(data,'$.slot')=? AND (? IS NULL OR json_extract(data,'$.revision')<?) ORDER BY json_extract(data,'$.revision') DESC LIMIT 21", (slot, cursor, cursor)).fetchall()
            return {"items": [{"revision": row[0], "updatedAt": row[1], "label": row[2]} for row in rows[:20]], "nextCursor": rows[19][0] if len(rows) > 20 else None}
        revision = params.get("revision")
        if type(revision) is not int or revision < 1:
            raise ValueError("편집 이력 버전을 확인해주세요.")
        identity = slot + ":" + str(revision)
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='skill_editor_history' AND id=?", (identity,)).fetchone()
        if action == "delete":
            with w.db:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='skill_editor_history' AND id=?", (identity,))
            return {"deleted": bool(row)}
        if not row:
            raise ValueError("보관된 편집 이력을 찾을 수 없습니다.")
        item = json.loads(row[0])
        self.validate(slot, item["draft"])
        return item

    def save(self, params):
        if type(params.get("expectedRevision")) is not int or params["expectedRevision"] < 0 or "draft" not in params:
            raise ValueError("편집 초안의 저장 버전을 확인해주세요.")
        if params.get("slot") not in ("skill", "demonstration"):
            raise ValueError("편집 초안의 종류를 확인해주세요.")
        if params["draft"] is not None:
            self.validate(params["slot"], params["draft"])
        if type(params.get("archivePrevious", False)) is not bool or params.get("archivePrevious") and params["draft"] is not None:
            raise ValueError("이전 편집 보관 옵션을 확인해주세요.")
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            current = self.read(params)
            if current["revision"] != params["expectedRevision"]:
                raise ValueError("다른 창에서 편집 초안이 변경됐습니다. 현재 입력과 기존 보관 내용을 유지합니다.")
            if params.get("archivePrevious") and current["draft"] is not None:
                count = w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='skill_editor_history' AND json_extract(data,'$.slot')=?", (params["slot"],)).fetchone()[0]
                if count >= 1000:
                    raise ValueError("종류별 편집 이력 1,000개 한도에 도달했습니다. 기존 이력을 선택해 정리한 뒤 다시 시도해주세요.")
                self.validate(params["slot"], current["draft"])
                identity = params["slot"] + ":" + str(current["revision"])
                w.put("skill_editor_history", {"id": identity, "slot": params["slot"], "revision": current["revision"], "draft": current["draft"], "updatedAt": current.get("updatedAt", time.time())})
            item = {"id": params["slot"], "revision": current["revision"] + 1, "draft": params["draft"], "updatedAt": time.time()}
            w.put("skill_editor", item)
        return item
