import hashlib
import json
import time


class WorkspaceDocumentProposals:
    def __init__(self, documents):
        self.documents = documents
        self.workspace = documents.workspace

    @staticmethod
    def summary(item):
        return {key: value for key, value in item.items() if key not in {"body", "before", "fingerprint", "resolveDigest"}}

    def list(self, conversation_id=None):
        if conversation_id:
            self.workspace.get("conversation", conversation_id)
        return [self.summary(item) for item in self.workspace.all("document_proposal")
                if item["status"] == "pending" and (not conversation_id or item["conversationId"] == conversation_id)]

    def create(self, params, conversation, agent):
        w = self.workspace
        root = w.get("message", params.get("rootId"))
        if not agent["canCommunicate"] or root["conversationId"] != conversation["id"] or root["senderId"] != "user" or root.get("cancelledAt") or root["status"] == "interrupted":
            raise ValueError("사용자와 소통하는 현재 요청의 에이전트만 문서 초안을 제안할 수 있습니다.")
        args = params["arguments"]
        source_id = w.runtime_source(params)
        if set(args) - {"action", "id", "title", "body", "expectedRevision"}:
            raise ValueError("문서 초안의 제목·본문·대상 버전만 지정해주세요.")
        operation = w.text(params.get("operationId"), "초안 요청 ID", 200)
        identity = hashlib.sha256(json.dumps([conversation["id"], agent["id"], root["id"], operation]).encode()).hexdigest()[:32]
        fingerprint = hashlib.sha256(json.dumps(args, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='document_proposal' AND id=?", (identity,)).fetchone()
        previous = json.loads(row[0]) if row else None
        if previous:
            if previous.get("sourceMessageId") is not None and previous["sourceMessageId"] != source_id:
                raise ValueError("같은 문서 초안 요청의 출발 작업을 변경할 수 없습니다.")
            if previous["fingerprint"] != fingerprint:
                raise ValueError("동일 초안 요청 ID에 다른 내용을 사용할 수 없습니다.")
            return self.summary(previous)
        if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='document_proposal' AND json_extract(data,'$.status')='pending'").fetchone()[0] >= 100:
            raise ValueError("검토 대기 문서 초안을 먼저 정리해주세요. 최대 100개입니다.")
        title = w.text(args.get("title"), "문서 이름", 200)
        body = args.get("body")
        if not isinstance(body, str) or len(body) > 200000:
            raise ValueError("문서 본문은 최대 200,000자입니다.")
        target = self.documents.get(args["id"]) if args.get("id") else None
        if target:
            if target["conversationId"] != conversation["id"]:
                raise ValueError("다른 대화의 문서는 수정 제안할 수 없습니다.")
            if type(args.get("expectedRevision")) is not int or args["expectedRevision"] != target["revision"]:
                raise ValueError("최신 문서를 읽은 버전으로 수정 제안해주세요.")
        elif "expectedRevision" in args:
            raise ValueError("새 문서에는 기존 버전을 지정하지 마세요.")
        item = {"id": identity, "conversationId": conversation["id"], "agentId": agent["id"], "rootId": root["id"],
                "title": title, "body": body, "status": "pending", "createdAt": time.time(), "fingerprint": fingerprint}
        if target:
            item.update(targetId=target["id"], expectedRevision=target["revision"], before=target)
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='document_proposal' AND id=?", (identity,)).fetchone()
            if row:
                existing = json.loads(row[0])
                if existing["fingerprint"] != fingerprint or existing.get("sourceMessageId") is not None and existing["sourceMessageId"] != source_id:
                    raise ValueError("같은 문서 초안 요청의 내용이나 출발 작업을 변경할 수 없습니다.")
                return self.summary(existing)
            if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='document_proposal' AND json_extract(data,'$.status')='pending'").fetchone()[0] >= 100:
                raise ValueError("검토 대기 문서 초안을 먼저 정리해주세요. 최대 100개입니다.")
            if source_id is not None:
                w.runtime_source(params)
                item["sourceMessageId"] = source_id
            w.put("document_proposal", item)
        w.publish("document_proposal", self.summary(item))
        return {**self.summary(item), "notice": "검토 대기 초안입니다. 사용자 승인 전에는 문서를 저장하지 않습니다."}

    def resolve(self, params):
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            item, document, changed = self.resolve_locked(params)
        if changed:
            if document is not None:
                self.documents.saved_events(document, proposal=item)
            else:
                w.publish("document_proposal", self.summary(item))
        return self.summary(item)

    def resolve_locked(self, params):
        w = self.workspace
        item = w.get("document_proposal", params.get("id"))
        approved = params.get("approved")
        if type(approved) is not bool:
            raise ValueError("초안 저장 여부를 확인해주세요.")
        resolution = {"approved": approved}
        if approved:
            as_new = params.get("saveAsNew", False)
            changes = params.get("changes", {})
            if type(as_new) is not bool:
                raise ValueError("새 문서로 저장할지 확인해주세요.")
            if not isinstance(changes, dict) or set(changes) - {"title", "body"}:
                raise ValueError("검토에서는 문서 이름과 본문만 수정할 수 있습니다.")
            title = w.text(changes.get("title", item["title"]), "문서 이름", 200)
            body = changes.get("body", item["body"])
            if not isinstance(body, str) or len(body) > 200000:
                raise ValueError("문서 본문은 최대 200,000자입니다.")
            resolution.update(saveAsNew=as_new, title=title, body=body)
        digest = hashlib.sha256(json.dumps(resolution, sort_keys=True, ensure_ascii=False, allow_nan=False).encode("utf-8")).hexdigest()
        if item["status"] != "pending":
            if (item["status"] == "accepted") == approved:
                if item.get("resolveDigest") is not None and item["resolveDigest"] != digest:
                    raise ValueError("처리한 문서 초안의 검토 내용이나 사본 저장 선택을 변경할 수 없습니다. 현재 결과는 유지합니다.")
                return item, None, False
            raise ValueError("이미 처리한 문서 초안입니다.")
        item["resolveDigest"] = digest
        if approved:
            conversation = w.get("conversation", item["conversationId"])
            agent = w.active_agent(item["agentId"])
            if conversation["archived"] or agent["id"] not in conversation["members"] or not agent["canCommunicate"]:
                raise ValueError("현재 대화와 제안한 에이전트의 권한을 확인해주세요.")
            values = {"conversationId": item["conversationId"], "title": title, "body": body}
            if item.get("targetId") and not as_new:
                values.update(id=item["targetId"], expectedRevision=item["expectedRevision"])
            document = self.documents.save(values, proposal=item, defer_events=True)
        else:
            document = None
            item.update(status="rejected", resolvedAt=time.time())
            w.put("document_proposal", item)
        return item, document, True
