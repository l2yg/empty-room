import hashlib
import json
import time
from apps.domains.workspace_presentation_paragraph import EDIT_STYLE_KEYS
from apps.domains.workspace_presentation_drafts import WorkspacePresentationDrafts


class WorkspacePresentationProposals:
    def __init__(self, workspace):
        self.workspace = workspace

    def scope(self, params):
        w = self.workspace
        chat = w.get("conversation", params.get("conversationId"))
        agent = w.get("agent", params.get("agentId"))
        root = w.get("message", params.get("rootId"))
        if chat["archived"] or agent.get("deletedAt") or agent["id"] not in chat["members"] or not agent["canCommunicate"] or root["conversationId"] != chat["id"] or root["senderId"] != "user" or root.get("cancelledAt") or root["status"] == "interrupted":
            raise ValueError("현재 대화에서 사용자와 소통하는 에이전트만 PPTX 편집을 제안할 수 있습니다.")
        w.runtime_source(params)
        return w.file_shares.runtime({"conversationId": chat["id"], "agentId": agent["id"], "arguments": {"action": "read", "id": params.get("fileId")}})

    async def create(self, params):
        w = self.workspace
        source = self.scope(params)
        attachment = source["attachment"]
        if not attachment["name"].lower().endswith(".pptx"):
            raise ValueError("등록된 PPTX를 선택해주세요.")
        WorkspacePresentationDrafts.key({"attachmentId": attachment["id"], "revision": params.get("revision")})
        WorkspacePresentationDrafts.validate(params.get("edits"), 1)
        if not params["edits"]:
            raise ValueError("제안할 텍스트 변경이 없습니다.")
        operation = w.text(params.get("operationId"), "PPTX 제안 요청 ID", 200)
        title = w.text(params.get("title"), "PPTX 제안 설명", 500)
        fingerprint = hashlib.sha256(json.dumps({"fileId": params.get("fileId"), "revision": params["revision"], "title": title, "edits": params["edits"]}, sort_keys=True, ensure_ascii=False, allow_nan=False).encode("utf-8")).hexdigest()
        identity = hashlib.sha256((params["conversationId"] + ":" + params["agentId"] + ":" + params["rootId"] + ":" + operation).encode()).hexdigest()
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='presentation_proposal' AND id=?", (identity,)).fetchone()
        existing = json.loads(row[0]) if row else None
        if existing:
            if existing.get("fingerprint") is not None and existing["fingerprint"] != fingerprint:
                raise ValueError("같은 PPTX 제안 요청 ID의 파일·버전·제목·편집 내용을 변경할 수 없습니다.")
            if existing.get("sourceMessageId") is not None and existing["sourceMessageId"] != params.get("sourceMessageId"):
                raise ValueError("같은 PPTX 제안 요청의 출발 작업을 변경할 수 없습니다.")
            return {"id": identity, "status": existing["status"], "message": "기존 PPTX 편집 제안입니다. 자동 적용하지 않습니다."}
        if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='presentation_proposal' AND json_extract(data,'$.status')='pending'").fetchone()[0] >= 100:
            raise ValueError("검토 대기 PPTX 제안이 많습니다. 기존 제안을 먼저 정리해주세요.")
        checked = await w.presentations.call("review", {"path": attachment["path"], "revision": params["revision"], "edits": params["edits"]})
        current = self.scope(params)
        if current["attachment"]["id"] != attachment["id"] or current["attachment"]["path"] != attachment["path"]:
            raise ValueError("제안 검토 중 파일 연결이 변경됐습니다.")
        item = {"id": identity, "conversationId": params["conversationId"], "agentId": params["agentId"], "rootId": params["rootId"], "fileId": source["id"], "attachmentId": attachment["id"], "baseRevision": checked["revision"], "title": title, "edits": checked["edits"], "status": "pending", "createdAt": time.time()}
        item["fingerprint"] = fingerprint
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='presentation_proposal' AND id=?", (identity,)).fetchone()
            if row:
                existing = json.loads(row[0])
                if existing.get("fingerprint") is not None and existing["fingerprint"] != fingerprint or existing.get("sourceMessageId") is not None and existing["sourceMessageId"] != params.get("sourceMessageId"):
                    raise ValueError("같은 PPTX 제안 요청의 내용이나 출발 작업을 변경할 수 없습니다.")
                return {"id": identity, "status": existing["status"], "message": "기존 PPTX 편집 제안입니다. 자동 적용하지 않습니다."}
            if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='presentation_proposal' AND json_extract(data,'$.status')='pending'").fetchone()[0] >= 100:
                raise ValueError("검토 대기 PPTX 제안 한도에 도달했습니다.")
            if params.get("sourceMessageId") is not None:
                w.runtime_source(params)
                item["sourceMessageId"] = params["sourceMessageId"]
            w.put("presentation_proposal", item)
        w.publish("presentation_proposal", item)
        return {"id": identity, "status": "pending", "count": len(item["edits"]), "message": "PPTX 텍스트 편집을 검토 대기로 보관했습니다. 원본과 사용자 초안은 변경하지 않았습니다."}

    def list(self, params):
        WorkspacePresentationDrafts.key(params)
        items = [item for item in self.workspace.all("presentation_proposal") if item["attachmentId"] == params["attachmentId"] and item["baseRevision"] == params["revision"] and item["status"] == "pending"]
        return {"items": [{key: item[key] for key in ("id", "title", "agentId", "createdAt", "status")} | {"count": len(item["edits"])} for item in sorted(items, key=lambda item: item["createdAt"], reverse=True)]}

    def get(self, params):
        WorkspacePresentationDrafts.key(params)
        item = self.workspace.get("presentation_proposal", params.get("proposalId"))
        if item["attachmentId"] != params["attachmentId"] or item["baseRevision"] != params["revision"]:
            raise ValueError("PPTX 제안의 첨부와 원본 버전이 다릅니다.")
        return item

    def resolve(self, params):
        with self.workspace.db:
            if not self.workspace.db.in_transaction:
                self.workspace.db.execute("BEGIN IMMEDIATE")
            result, changed = self.resolve_locked(params)
        if changed is not None:
            self.workspace.publish("presentation_proposal", changed)
        return result

    def resolve_locked(self, params):
        item = self.get(params)
        approved = params.get("approved")
        if type(approved) is not bool:
            raise ValueError("제안 처리 여부를 확인해주세요.")
        status = "accepted" if approved else "rejected"
        selected = params.get("selectedIndexes", list(range(len(item["edits"])))) if approved else []
        if approved and (not isinstance(selected, list) or not selected or len(selected) > len(item["edits"]) or any(type(index) is not int or not 0 <= index < len(item["edits"]) for index in selected) or len(set(selected)) != len(selected)):
            raise ValueError("적용할 PPTX 제안 구간을 하나 이상 선택해주세요. 중복 선택은 허용하지 않습니다.")
        selected = sorted(selected)
        if item["status"] != "pending":
            if item["status"] == status and (not approved or item.get("selectedIndexes", list(range(len(item["edits"])))) == selected):
                return {"status": status}, None
            raise ValueError("이미 처리된 PPTX 제안입니다.")
        if approved:
            if type(params.get("expectedRevision")) is not int or params["expectedRevision"] < 1:
                raise ValueError("제안을 보관한 초안 버전을 확인해주세요.")
            draft = WorkspacePresentationDrafts(self.workspace).read(params)["draft"]
            if not draft or draft["draftRevision"] != params.get("expectedRevision"):
                raise ValueError("PPTX 편집 초안이 변경됐습니다. 검토 내용을 다시 확인해주세요.")
            def edit_value(edit):
                return (edit["text"], bool(edit.get("removeParagraph")), tuple((name in edit, edit.get(name)) for name in EDIT_STYLE_KEYS))
            actual = {(edit.get("target", "slide"), edit["slideIndex"], edit["textIndex"]): edit_value(edit) for edit in draft["edits"]}
            if any(actual.get((item["edits"][index].get("target", "slide"), item["edits"][index]["slideIndex"], item["edits"][index]["textIndex"])) != edit_value(item["edits"][index]) for index in selected):
                raise ValueError("제안 텍스트가 초안에 보관되지 않았습니다. 원본은 변경하지 않았습니다.")
        item.update(status=status, resolvedAt=time.time(), selectedIndexes=selected)
        self.workspace.put("presentation_proposal", item)
        return {"status": status}, item
