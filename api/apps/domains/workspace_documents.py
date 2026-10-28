import json
import time
import uuid


class WorkspaceDocuments:
    def __init__(self, workspace):
        self.workspace = workspace

    def list(self, conversation_id=None):
        if conversation_id:
            self.workspace.get("conversation", conversation_id)
        items = self.workspace.all("document")
        return [{key: value for key, value in item.items() if key != "body"} for item in sorted(items, key=lambda item: item["updatedAt"], reverse=True) if not conversation_id or item["conversationId"] == conversation_id]

    def get(self, identity, revision=None):
        current = self.workspace.get("document", identity)
        if revision is None or revision == current["revision"] and type(revision) is int:
            return current
        if type(revision) is not int or revision < 1:
            raise ValueError("문서 버전을 확인해주세요.")
        return {**self.workspace.get("document_revision", identity + ":" + str(revision)), "id": identity}

    def history(self, identity):
        self.workspace.get("document", identity)
        rows = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='document_revision' AND id LIKE ? ORDER BY rowid DESC", (identity + ":%",))
        return [{key: item[key] for key in ("title", "revision", "updatedAt")} for item in (json.loads(row[0]) for row in rows)]

    def save(self, params):
        w = self.workspace
        if set(params) - {"id", "conversationId", "title", "body", "expectedRevision"}:
            raise ValueError("문서 이름·본문·대화와 현재 버전만 지정해주세요.")
        existing = w.get("document", params["id"]) if params.get("id") else None
        conversation = w.get("conversation", params.get("conversationId", (existing or {}).get("conversationId")))
        if conversation["archived"]:
            raise ValueError("보관된 대화의 문서는 수정할 수 없습니다.")
        if existing and conversation["id"] != existing["conversationId"]:
            raise ValueError("문서의 대화는 변경할 수 없습니다.")
        if existing:
            if type(params.get("expectedRevision")) is not int or params["expectedRevision"] != existing["revision"]:
                raise ValueError("문서가 다른 곳에서 변경됐습니다. 최신 버전을 확인하고 다시 저장해주세요.")
        elif "expectedRevision" in params:
            raise ValueError("새 문서에는 기존 버전을 지정하지 마세요.")
        elif sum(item["conversationId"] == conversation["id"] for item in w.all("document")) >= 100:
            raise ValueError("대화마다 문서는 최대 100개입니다.")
        body = params.get("body", (existing or {}).get("body", ""))
        if not isinstance(body, str) or len(body) > 200000:
            raise ValueError("문서 본문은 최대 200,000자입니다.")
        now = time.time()
        item = {**(existing or {"id": uuid.uuid4().hex, "createdAt": now}), "conversationId": conversation["id"],
                "title": w.text(params.get("title", (existing or {}).get("title")), "문서 이름", 200), "body": body,
                "revision": (existing or {}).get("revision", 0) + 1, "updatedAt": now}
        revision_id = item["id"] + ":" + str(item["revision"])
        with w.db:
            w.put("document", item)
            w.put("document_revision", {**item, "id": revision_id, "documentId": item["id"]})
            old = w.db.execute("SELECT id FROM workspace_objects WHERE kind='document_revision' AND id LIKE ? ORDER BY rowid DESC LIMIT -1 OFFSET 20", (item["id"] + ":%",)).fetchall()
            for (identity,) in old:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='document_revision' AND id=?", (identity,))
        w.publish("document", {key: value for key, value in item.items() if key != "body"})
        return item

    def delete(self, identity, expected_revision):
        w = self.workspace
        item = w.get("document", identity)
        if type(expected_revision) is not int or expected_revision != item["revision"]:
            raise ValueError("문서가 변경됐습니다. 최신 버전을 확인한 뒤 삭제해주세요.")
        with w.db:
            w.db.execute("DELETE FROM workspace_objects WHERE kind='document' AND id=?", (identity,))
            w.db.execute("DELETE FROM workspace_objects WHERE kind='document_revision' AND id LIKE ?", (identity + ":%",))
        w.emit({"type": "workspace.document.deleted", "id": identity, "conversationId": item["conversationId"]})
        return {}
