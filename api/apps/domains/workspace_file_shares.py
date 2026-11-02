import json
import time
import uuid


class WorkspaceFileShares:
    def __init__(self, workspace):
        self.workspace = workspace

    def source(self, identity):
        item = self.workspace.library_item(identity)
        if not item:
            raise ValueError("원본 보관함 파일을 찾을 수 없습니다.")
        return item

    def list(self, identity):
        source = self.source(identity)
        rows = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='file_share' AND json_extract(data,'$.fileId')=? ORDER BY rowid", (source["id"],))
        return [json.loads(row[0]) for row in rows]

    def change(self, params):
        w = self.workspace
        allowed = params.get("allowed")
        if type(allowed) is not bool:
            raise ValueError("공유 대상과 허용 여부를 확인해주세요.")
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            source = self.source(w.text(params.get("id"), "파일 ID", 600))
            owner = w.get("conversation", source["conversationId"])
            target = w.get("conversation", params.get("targetId"))
            if target["id"] == owner["id"]:
                raise ValueError("공유 대상과 허용 여부를 확인해주세요.")
            if allowed and (owner["archived"] or target["archived"]):
                raise ValueError("보관되지 않은 대화 사이에서만 공유할 수 있습니다.")
            if params.get("attachmentId") != source["attachment"]["id"]:
                raise ValueError("원본 파일이 변경됐습니다. 보관함을 다시 확인해주세요.")
            identity = json.dumps([source["id"], target["id"]], ensure_ascii=False)
            exists = w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='file_share' AND id=?", (identity,)).fetchone() is not None
            count = w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='file_share' AND json_extract(data,'$.fileId')=?", (source["id"],)).fetchone()[0]
            if allowed and not exists and count >= 100:
                raise ValueError("파일 하나는 최대 100개 대화에 공유할 수 있습니다.")
            record = {"id": identity, "fileId": source["id"], "attachmentId": source["attachment"]["id"], "conversationId": owner["id"], "targetId": target["id"], "allowed": allowed, "updatedAt": time.time()}
            if exists == allowed:
                return record
            if allowed:
                w.put("file_share", record)
            else:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='file_share' AND id=?", (identity,))
            w.put("file_share_audit", {**record, "id": uuid.uuid4().hex, "actor": "local-user"})
            old = w.db.execute("SELECT id FROM workspace_objects WHERE kind='file_share_audit' AND json_extract(data,'$.fileId')=? ORDER BY rowid DESC LIMIT -1 OFFSET 100", (source["id"],)).fetchall()
            for row in old:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='file_share_audit' AND id=?", (row[0],))
        w.publish("file_share", record)
        return record

    def history(self, identity):
        self.source(identity)
        rows = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='file_share_audit' AND json_extract(data,'$.fileId')=? ORDER BY rowid DESC LIMIT 50", (identity,))
        return [json.loads(row[0]) for row in rows]

    def visible_ids(self, conversation_id, sources):
        w = self.workspace
        target = w.get("conversation", conversation_id)
        if target["archived"]:
            return set()
        files = {item["id"]: item for item in sources}
        identities = list(files)
        visible = set()
        for start in range(0, len(identities), 400):
            batch = identities[start:start + 400]
            placeholders = ",".join("?" for _ in batch)
            rows = w.db.execute("SELECT json_extract(s.data,'$.fileId'),json_extract(s.data,'$.conversationId'),json_extract(s.data,'$.attachmentId') FROM workspace_objects s JOIN workspace_objects c ON c.kind='conversation' AND c.id=json_extract(s.data,'$.conversationId') WHERE s.kind='file_share' AND json_extract(s.data,'$.targetId')=? AND json_extract(s.data,'$.fileId') IN (" + placeholders + ") AND json_extract(c.data,'$.archived')=0", (conversation_id, *batch))
            try:
                for file_id, owner_id, attachment_id in rows:
                    if files[file_id]["conversationId"] == owner_id and files[file_id]["attachment"]["id"] == attachment_id:
                        visible.add(file_id)
            finally:
                rows.close()
        return visible

    def runtime(self, params):
        w = self.workspace
        chat = w.get("conversation", params.get("conversationId"))
        agent = w.get("agent", params.get("agentId"))
        if chat["archived"] or agent.get("deletedAt") or agent["id"] not in chat["members"]:
            raise ValueError("현재 대화의 활성 참여자만 보관함을 읽을 수 있습니다.")
        args = params.get("arguments")
        if not isinstance(args, dict) or args.get("action") not in {"search", "read"}:
            raise ValueError("파일 검색 또는 읽기를 선택해주세요.")
        if args["action"] == "read":
            item = w.library_item(args.get("id"))
            if not item or item["conversationId"] != chat["id"] and item["id"] not in self.visible_ids(chat["id"], [item]):
                raise ValueError("현재 대화에서 읽을 수 있는 파일이 아닙니다.")
            return {**item, "readOnlyShared": item["conversationId"] != chat["id"]}
        query = w.text(args.get("query", ""), "검색어", 200, required=False).casefold()
        return w.library_search(chat["id"], query)

