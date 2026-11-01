import json
import time
import uuid
from contextlib import nullcontext

from apps.domains.workspace_document_proposals import WorkspaceDocumentProposals


class WorkspaceDocuments:
    def __init__(self, workspace):
        self.workspace = workspace
        self.proposals = WorkspaceDocumentProposals(self)

    def search(self, query="", conversation_id=None, limit=50):
        if not isinstance(query, str) or len(query) > 500:
            raise ValueError("문서 검색어는 500자 이내로 입력해주세요.")
        if type(limit) is not int or not 1 <= limit <= 50:
            raise ValueError("문서는 한 번에 1~50개 조회할 수 있습니다.")
        if conversation_id:
            self.workspace.get("conversation", conversation_id)
        terms = query.casefold().split()
        result = []
        for item in self.ordered():
            if conversation_id and not self.can_read(item, conversation_id):
                continue
            text = (item["title"] + "\n" + item["body"]).casefold()
            if not all(term in text for term in terms):
                continue
            position = item["body"].casefold().find(terms[0]) if terms else 0
            start = max(0, position - 70)
            result.append({**{key: value for key, value in item.items() if key != "body"},
                           "excerpt": item["body"][start:start + 300], "excerptOffset": start,
                           "truncated": start > 0 or len(item["body"]) > start + 300})
            if len(result) == limit:
                break
        return result

    def runtime(self, params):
        w = self.workspace
        conversation = w.get("conversation", params.get("conversationId"))
        agent = w.get("agent", params.get("agentId"))
        if agent["id"] not in conversation["members"] or conversation["archived"]:
            raise ValueError("현재 참여 중인 대화의 문서만 사용할 수 있습니다.")
        args = params.get("arguments", {})
        if not isinstance(args, dict):
            raise ValueError("문서 요청 형식을 확인해주세요.")
        action = args.get("action", "search")
        if action == "search":
            return {"documents": self.search(args.get("query", ""), conversation["id"], 10)}
        if action == "read":
            item = self.get(args.get("id"), args.get("revision"))
            if not self.can_read(item, conversation["id"]):
                raise ValueError("현재 대화에 공유되지 않은 문서입니다.")
            if item["conversationId"] != conversation["id"] and item["revision"] != self.get(item["id"])["revision"]:
                raise ValueError("공유 문서는 현재 버전만 읽을 수 있습니다.")
            offset = args.get("offset", 0)
            if type(offset) is not int or not 0 <= offset <= len(item["body"]):
                raise ValueError("문서 본문 위치를 확인해주세요.")
            end = min(len(item["body"]), offset + 12000)
            return {**{key: value for key, value in item.items() if key != "body"}, "readOnlyShared": item["conversationId"] != conversation["id"], "body": item["body"][offset:end],
                    "offset": offset, "nextOffset": end if end < len(item["body"]) else None, "totalCharacters": len(item["body"])}
        if action == "propose":
            return self.proposals.create(params, conversation, agent)
        raise ValueError("지원하지 않는 문서 동작입니다.")

    def list(self, conversation_id=None):
        if conversation_id:
            self.workspace.get("conversation", conversation_id)
        return [{key: value for key, value in item.items() if key != "body"} for item in self.ordered() if not conversation_id or self.can_read(item, conversation_id)]

    def can_read(self, document, conversation_id):
        if document["conversationId"] == conversation_id:
            return True
        if self.workspace.get("conversation", document["conversationId"])["archived"]:
            return False
        return self.workspace.db.execute("SELECT 1 FROM workspace_objects WHERE kind='document_share' AND id=?", (document["id"] + ":" + conversation_id,)).fetchone() is not None

    def read_scoped(self, identity, conversation_id, revision=None):
        self.workspace.get("conversation", conversation_id)
        current = self.get(identity)
        if not self.can_read(current, conversation_id):
            raise ValueError("현재 대화에서 읽을 수 없는 문서입니다.")
        shared = current["conversationId"] != conversation_id
        if shared and revision is not None and revision != current["revision"]:
            raise ValueError("공유 문서는 현재 버전만 읽을 수 있습니다.")
        return {**self.get(identity, revision), "readOnlyShared": shared}

    def shares(self, identity):
        self.get(identity)
        return [item for item in self.workspace.all("document_share") if item["documentId"] == identity]

    def share(self, params):
        w = self.workspace
        document = self.get(params.get("id"))
        target = w.get("conversation", params.get("targetConversationId"))
        enabled = params.get("enabled")
        if type(enabled) is not bool or target["id"] == document["conversationId"]:
            raise ValueError("공유 대상 대화와 허용 여부를 확인해주세요.")
        if enabled:
            if target["archived"] or w.get("conversation", document["conversationId"])["archived"]:
                raise ValueError("보관되지 않은 대화 사이에서만 새로 공유할 수 있습니다.")
            if type(params.get("expectedRevision")) is not int or params["expectedRevision"] != document["revision"]:
                raise ValueError("최신 저장 문서를 확인한 뒤 공유해주세요.")
            if len(self.shares(document["id"])) >= 100 and not self.can_read(document, target["id"]):
                raise ValueError("문서는 최대 100개 대화에 공유할 수 있습니다.")
        item = {"id": document["id"] + ":" + target["id"], "documentId": document["id"], "sourceConversationId": document["conversationId"],
                "targetConversationId": target["id"], "enabled": enabled, "revision": document["revision"], "updatedAt": time.time()}
        exists = w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='document_share' AND id=?", (item["id"],)).fetchone() is not None
        if exists == enabled:
            return item
        with w.db:
            if enabled:
                w.put("document_share", item)
            else:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='document_share' AND id=?", (item["id"],))
            w.put("document_share_audit", {**item, "id": document["id"] + ":" + uuid.uuid4().hex, "actor": "local-user"})
            old = w.db.execute("SELECT id FROM workspace_objects WHERE kind='document_share_audit' AND id LIKE ? ORDER BY rowid DESC LIMIT -1 OFFSET 100", (document["id"] + ":%",)).fetchall()
            for (identity,) in old:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='document_share_audit' AND id=?", (identity,))
        w.publish("document_share", item)
        return item

    def share_history(self, identity):
        self.get(identity)
        rows = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='document_share_audit' AND id LIKE ? ORDER BY rowid DESC LIMIT 50", (identity + ":%",)).fetchall()
        return [json.loads(row[0]) for row in rows]

    def ordered(self):
        pins = {item["id"]: item for item in self.workspace.all("document_pin")}
        items = [{**item, "pinned": item["id"] in pins, "pinnedAt": pins.get(item["id"], {}).get("updatedAt")} for item in self.workspace.all("document")]
        return sorted(items, key=lambda item: (item["pinned"], item["pinnedAt"] or 0, item["updatedAt"]), reverse=True)

    def pin(self, identity, pinned):
        if type(pinned) is not bool:
            raise ValueError("문서 고정 여부는 참/거짓이어야 합니다.")
        w = self.workspace
        document = self.get(identity)
        item = {"id": identity, "conversationId": document["conversationId"], "pinned": pinned, "updatedAt": time.time()}
        with w.db:
            if pinned:
                w.put("document_pin", item)
            else:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='document_pin' AND id=?", (identity,))
        w.publish("document_pin", item)
        return item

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

    def save(self, params, *, proposal=None, legacy_source=None, defer_events=False):
        w = self.workspace
        if not defer_events:
            with w.db:
                if not w.db.in_transaction:
                    w.db.execute("BEGIN IMMEDIATE")
                item = self.save(params, proposal=proposal, legacy_source=legacy_source, defer_events=True)
            self.saved_events(item, proposal=proposal)
            return item
        if defer_events and not w.db.in_transaction:
            raise ValueError("문서 저장 트랜잭션이 필요합니다.")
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
        elif w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='document' AND json_extract(data,'$.conversationId')=?", (conversation["id"],)).fetchone()[0] >= 100:
            raise ValueError("대화마다 문서는 최대 100개입니다.")
        body = params.get("body", (existing or {}).get("body", ""))
        if not isinstance(body, str) or len(body) > 200000:
            raise ValueError("문서 본문은 최대 200,000자입니다.")
        now = time.time()
        item = {**(existing or {"id": proposal["id"] if proposal else uuid.uuid4().hex, "createdAt": now}), "conversationId": conversation["id"],
                "title": w.text(params.get("title", (existing or {}).get("title")), "문서 이름", 200), "body": body,
                "revision": (existing or {}).get("revision", 0) + 1, "updatedAt": now}
        revision_id = item["id"] + ":" + str(item["revision"])
        if legacy_source is not None:
            item["legacySource"] = legacy_source
        if not existing and w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='document' AND id=?", (item["id"],)).fetchone():
            raise ValueError("새 문서 ID가 이미 사용 중입니다. 기존 문서는 유지합니다.")
        with nullcontext() if defer_events else w.db:
            w.put("document", item)
            w.put("document_revision", {**item, "id": revision_id, "documentId": item["id"]})
            old = w.db.execute("SELECT id FROM workspace_objects WHERE kind='document_revision' AND id LIKE ? ORDER BY rowid DESC LIMIT -1 OFFSET 20", (item["id"] + ":%",)).fetchall()
            for (identity,) in old:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='document_revision' AND id=?", (identity,))
            if proposal is not None:
                proposal.update(status="accepted", resultId=item["id"], resolvedAt=now, appliedRevision=item["revision"])
                w.put("document_proposal", proposal)
            w.routines.events.prepare_document(item)
        return item

    def saved_events(self, item, *, proposal=None):
        w = self.workspace
        w.publish("document", {key: value for key, value in item.items() if key != "body"})
        if proposal is not None:
            w.publish("document_proposal", self.proposals.summary(proposal))
        w.routines.events.document_saved(item)

    def delete(self, identity, expected_revision):
        w = self.workspace
        paused = []
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            item = w.get("document", identity)
            if w.get("conversation", item["conversationId"])["archived"]:
                raise ValueError("보관된 대화의 문서는 삭제할 수 없습니다.")
            if type(expected_revision) is not int or expected_revision != item["revision"]:
                raise ValueError("문서가 변경됐습니다. 최신 버전을 확인한 뒤 삭제해주세요.")
            w.db.execute("DELETE FROM workspace_objects WHERE kind='document' AND id=?", (identity,))
            w.db.execute("DELETE FROM workspace_objects WHERE kind='document_pin' AND id=?", (identity,))
            w.db.execute("DELETE FROM workspace_objects WHERE kind='document_revision' AND id LIKE ?", (identity + ":%",))
            w.db.execute("DELETE FROM workspace_objects WHERE kind='document_share' AND id LIKE ?", (identity + ":%",))
            w.db.execute("DELETE FROM workspace_objects WHERE kind='document_share_audit' AND id LIKE ?", (identity + ":%",))
            for routine in w.all("routine"):
                if (routine.get("trigger") or {}).get("documentId") == identity and routine["enabled"]:
                    routine.update(enabled=False, updatedAt=time.time())
                    w.put("routine", routine)
                    paused.append(routine)
        for routine in paused:
            w.publish("routine", routine)
        w.emit({"type": "workspace.document.deleted", "id": identity, "conversationId": item["conversationId"]})
        return {}
