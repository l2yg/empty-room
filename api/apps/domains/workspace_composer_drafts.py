import json
import time


class WorkspaceComposerDrafts:
    def __init__(self, workspace):
        self.workspace = workspace

    @staticmethod
    def validate(draft):
        if not isinstance(draft, dict) or set(draft) != {"body", "replyTo", "attachments", "skills"}:
            raise ValueError("작성 초안의 항목을 확인해주세요.")
        if not isinstance(draft["body"], str) or len(draft["body"]) > 20000:
            raise ValueError("작성 초안 본문의 길이를 확인해주세요.")
        if draft["replyTo"] is not None and (not isinstance(draft["replyTo"], str) or not 1 <= len(draft["replyTo"]) <= 240):
            raise ValueError("작성 초안의 답장 연결을 확인해주세요.")
        files = draft["attachments"]
        if not isinstance(files, list) or len(files) > 16:
            raise ValueError("작성 초안의 첨부 개수를 확인해주세요.")
        for item in files:
            if not isinstance(item, dict) or set(item) not in ({"id", "name", "size"}, {"id", "name", "size", "fingerprint"}) or not isinstance(item["id"], str) or not 1 <= len(item["id"]) <= 512 or not isinstance(item["name"], str) or len(item["name"]) > 500 or type(item["size"]) is not int or not 0 <= item["size"] <= 1e12:
                raise ValueError("작성 초안의 첨부 참조를 확인해주세요.")
            if "fingerprint" in item:
                value = item["fingerprint"]
                if value != {"unverified": True} and (not isinstance(value, dict) or set(value) != {"sha256", "size"} or not isinstance(value.get("sha256"), str) or len(value["sha256"]) != 64 or any(char not in "0123456789abcdef" for char in value["sha256"]) or type(value.get("size")) is not int or value["size"] != item["size"]):
                    raise ValueError("작성 초안의 첨부 해시를 확인해주세요.")
        skills = draft["skills"]
        if not isinstance(skills, list) or len(skills) > 3:
            raise ValueError("작성 초안의 스킬 개수를 확인해주세요.")
        for item in skills:
            if not isinstance(item, dict) or set(item) != {"id", "inputValues"} or not isinstance(item["id"], str) or not 1 <= len(item["id"]) <= 240 or not isinstance(item["inputValues"], dict) or len(item["inputValues"]) > 10:
                raise ValueError("작성 초안의 스킬 참조를 확인해주세요.")
            if any(not isinstance(key, str) or not 1 <= len(key) <= 40 or not isinstance(value, str) or len(value) > 1000 for key, value in item["inputValues"].items()):
                raise ValueError("작성 초안의 스킬 입력값을 확인해주세요.")
        if len({item["id"] for item in files}) != len(files) or len({item["id"] for item in skills}) != len(skills) or len(json.dumps(draft, ensure_ascii=False).encode("utf-8")) > 128 * 1024:
            raise ValueError("작성 초안의 중복 참조 또는 보관 크기를 확인해주세요.")

    def read(self, params):
        w = self.workspace
        conversation = w.get("conversation", params.get("conversationId"))
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='composer_draft' AND id=?", (conversation["id"],)).fetchone()
        item = json.loads(row[0]) if row else {"id": conversation["id"], "revision": 0, "draft": None}
        if not isinstance(item, dict) or item.get("id") != conversation["id"] or type(item.get("revision")) is not int or item["revision"] < 0 or "draft" not in item:
            raise ValueError("보관된 작성 초안의 버전을 확인하지 못했습니다. 기존 기록은 유지합니다.")
        if item["draft"] is not None:
            self.validate(item["draft"])
        return item

    def inspect(self, params):
        item = self.read(params)
        draft = item["draft"]
        result = {"revision": item["revision"], "issues": [], "skills": [], "attachments": draft["attachments"] if draft else []}
        if not draft:
            return result
        w = self.workspace
        conversation = w.get("conversation", item["id"])
        if draft["replyTo"]:
            row = w.db.execute("SELECT json_extract(data,'$.conversationId'),json_extract(data,'$.senderId'),substr(json_extract(data,'$.body'),1,70) FROM workspace_objects WHERE kind='message' AND id=?", (draft["replyTo"],)).fetchone()
            if row and row[0] == item["id"]:
                result["reply"] = {"id": draft["replyTo"], "senderId": row[1], "body": row[2] or ""}
            else:
                result["issues"].append("답장할 메시지가 없거나 다른 대화에 속합니다. 답장 연결을 취소하거나 다시 선택해주세요.")
        members = {identity: w.get("agent", identity) for identity in conversation["members"]}
        targets = params.get("targets")
        if targets is None:
            targets = [identity for identity, agent in members.items() if "@" + agent["name"] in draft["body"]]
            if not targets:
                sender = result.get("reply", {}).get("senderId")
                targets = [sender if sender != "user" and sender in members else conversation["resultOwnerId"]]
        if not isinstance(targets, list) or not 1 <= len(targets) <= 6 or any(not isinstance(target, str) or target not in conversation["members"] for target in targets):
            raise ValueError("초안 확인의 실제 전송 대상을 확인해주세요.")
        for target in targets:
            if w.get("agent", target).get("deletedAt"):
                result["issues"].append("전송 대상에 삭제된 에이전트가 있습니다. 현재 대화 참여자를 확인해주세요.")
        for reference in draft["skills"]:
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='skill' AND id=?", (reference["id"],)).fetchone()
            if not row:
                result["issues"].append("삭제된 스킬이 있습니다. 선택을 제거하거나 다른 스킬을 골라주세요.")
                continue
            skill = json.loads(row[0])
            variables = skill.get("inputVariables", [])
            result["skills"].append({"id": skill["id"], "name": skill["name"], "inputVariables": variables})
            disabled = [w.get("agent", target)["name"] for target in targets if target not in skill["enabledAgentIds"]]
            if disabled:
                result["issues"].append(skill["name"] + " 스킬이 전송 대상 " + ", ".join(disabled) + "에게 활성화되지 않았습니다. 스킬 설정이나 전송 대상을 확인해주세요.")
            if set(reference["inputValues"]) != set(variables):
                result["issues"].append(skill["name"] + " 스킬의 입력 변수 구성이 바뀌었습니다. 기존 입력은 유지하므로 선택을 다시 확인해주세요.")
            elif any(not value.strip() for value in reference["inputValues"].values()):
                result["issues"].append(skill["name"] + " 스킬에 비어 있는 입력값이 있습니다.")
        return result

    def save(self, params):
        if type(params.get("expectedRevision")) is not int or params["expectedRevision"] < 0 or "draft" not in params:
            raise ValueError("작성 초안의 저장 버전을 확인해주세요.")
        if params["draft"] is not None:
            self.validate(params["draft"])
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            current = self.read(params)
            if current["draft"] == params["draft"]:
                return current
            if current["revision"] != params["expectedRevision"]:
                raise ValueError("다른 창에서 작성 초안이 변경됐습니다. 현재 입력과 기존 보관본은 유지합니다.")
            item = {"id": current["id"], "revision": current["revision"] + 1, "draft": params["draft"], "updatedAt": time.time()}
            w.put("composer_draft", item)
        return item
