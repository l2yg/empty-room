import json
import time
import uuid


class WorkspaceFileShares:
    def __init__(self, workspace):
        self.workspace = workspace

    def source(self, identity):
        item = next((item for item in self.workspace.library() if item["id"] == identity), None)
        if not item:
            raise ValueError("원본 보관함 파일을 찾을 수 없습니다.")
        return item

    def list(self, identity):
        source = self.source(identity)
        return [item for item in self.workspace.all("file_share") if item["fileId"] == source["id"]]

    def change(self, params):
        w = self.workspace
        source = self.source(w.text(params.get("id"), "파일 ID", 600))
        owner = w.get("conversation", source["conversationId"])
        target = w.get("conversation", params.get("targetId"))
        allowed = params.get("allowed")
        if type(allowed) is not bool or target["id"] == owner["id"]:
            raise ValueError("공유 대상과 허용 여부를 확인해주세요.")
        if allowed and (owner["archived"] or target["archived"]):
            raise ValueError("보관되지 않은 대화 사이에서만 공유할 수 있습니다.")
        if params.get("attachmentId") != source["attachment"]["id"]:
            raise ValueError("원본 파일이 변경됐습니다. 보관함을 다시 확인해주세요.")
        identity = json.dumps([source["id"], target["id"]], ensure_ascii=False)
        exists = w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='file_share' AND id=?", (identity,)).fetchone() is not None
        if allowed and not exists and len(self.list(source["id"])) >= 100:
            raise ValueError("파일 하나는 최대 100개 대화에 공유할 수 있습니다.")
        record = {"id": identity, "fileId": source["id"], "attachmentId": source["attachment"]["id"], "conversationId": owner["id"], "targetId": target["id"], "allowed": allowed, "updatedAt": time.time()}
        if exists == allowed:
            return record
        with w.db:
            if allowed:
                w.put("file_share", record)
            else:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='file_share' AND id=?", (identity,))
            w.put("file_share_audit", {**record, "id": uuid.uuid4().hex, "actor": "local-user"})
            old = [item for item in w.all("file_share_audit") if item["fileId"] == source["id"]][:-100]
            for item in old:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='file_share_audit' AND id=?", (item["id"],))
        w.publish("file_share", record)
        return record

    def history(self, identity):
        self.source(identity)
        return [item for item in self.workspace.all("file_share_audit") if item["fileId"] == identity][-50:][::-1]

    def visible_ids(self, conversation_id, sources):
        w = self.workspace
        target = w.get("conversation", conversation_id)
        if target["archived"]:
            return set()
        active = {item["id"] for item in w.all("conversation") if not item["archived"]}
        files = {item["id"]: item for item in sources}
        return {item["fileId"] for item in w.all("file_share")
                if item["targetId"] == conversation_id and item["conversationId"] in active
                and item["fileId"] in files
                and files[item["fileId"]]["conversationId"] == item["conversationId"]
                and files[item["fileId"]]["attachment"]["id"] == item.get("attachmentId")}

    def runtime(self, params):
        w = self.workspace
        chat = w.get("conversation", params.get("conversationId"))
        agent = w.get("agent", params.get("agentId"))
        if chat["archived"] or agent.get("deletedAt") or agent["id"] not in chat["members"]:
            raise ValueError("현재 대화의 활성 참여자만 보관함을 읽을 수 있습니다.")
        args = params.get("arguments")
        if not isinstance(args, dict) or args.get("action") not in {"search", "read"}:
            raise ValueError("파일 검색 또는 읽기를 선택해주세요.")
        items = w.library(chat["id"])
        if args["action"] == "read":
            item = next((item for item in items if item["id"] == args.get("id")), None)
            if not item:
                raise ValueError("현재 대화에서 읽을 수 있는 파일이 아닙니다.")
            return item
        query = w.text(args.get("query", ""), "검색어", 200, required=False).casefold()
        found = [item for item in items if query in item["attachment"]["name"].casefold()]
        return {"files": [{"id": item["id"], "name": item["attachment"]["name"], "kind": item["attachment"]["kind"], "size": item["attachment"].get("size"), "readOnlyShared": item["readOnlyShared"]} for item in found[:20]], "truncated": len(found) > 20}

