import copy
import json
import time


class WorkspaceArtifactRecovery:
    def __init__(self, workspace):
        self.workspace = workspace

    def source(self, params):
        w = self.workspace
        item = w.get("message", w.text(params.get("id"), "실행 기록 ID", 240))
        if item.get("kind") != "tool":
            raise ValueError("산출물 보관을 다시 연결할 실행 기록을 선택해주세요.")
        conversation = w.get("conversation", item["conversationId"])
        if item["senderId"] not in conversation["members"]:
            raise ValueError("원래 대화 참여자의 산출물만 다시 연결할 수 있습니다.")
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='artifact_recovery' AND id=?", (item["id"],)).fetchone()
        queue = json.loads(row[0]) if row else None
        if queue is not None and (not isinstance(queue, dict) or queue.get("id") != item["id"] or queue.get("conversationId") != item["conversationId"] or queue.get("senderId") != item["senderId"]):
            raise ValueError("산출물 대기 목록과 실행 기록이 다릅니다.")
        pending = queue["pending"] if queue else item.get("details", {}).get("pendingArtifacts", [])
        self.validate(pending)
        if queue:
            self.validate(queue.get("references"))
            original = {ref["id"]: ref["attachmentId"] for ref in queue["references"]}
            if any(original.get(ref["id"]) != ref["attachmentId"] for ref in pending):
                raise ValueError("연결 대기 항목이 최초 첨부 목록과 다릅니다. 기존 기록은 유지합니다.")
        return item, pending, queue

    @staticmethod
    def validate(pending):
        if not isinstance(pending, list) or len(pending) > 1000 or any(not isinstance(ref, dict) or set(ref) != {"id", "attachmentId"} or not isinstance(ref["id"], str) or not 1 <= len(ref["id"]) <= 300 or not isinstance(ref["attachmentId"], str) or not 1 <= len(ref["attachmentId"]) <= 512 for ref in pending) or len({ref["id"] for ref in pending}) != len(pending) or len(json.dumps(pending, ensure_ascii=False).encode("utf-8")) > 512 * 1024:
            raise ValueError("보관 재연결 정보를 확인할 수 없습니다. 기존 기록은 유지합니다.")

    def restore_record(self, params):
        w = self.workspace
        identity = w.text(params.get("id"), "복구 실행 기록 ID", 240)
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            conversation = w.get("conversation", params.get("conversationId"))
            if params.get("senderId") not in conversation["members"]:
                raise ValueError("원래 대화 참여자의 보관 기록만 복구할 수 있습니다.")
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='message' AND id=?", (identity,)).fetchone()
            if row:
                item = json.loads(row[0])
                if item.get("kind") != "tool" or item.get("conversationId") != conversation["id"] or item.get("senderId") != params["senderId"]:
                    raise ValueError("복구 ID와 기존 실행 기록이 다릅니다. 기존 기록은 유지합니다.")
                return item
            item = {"id": identity, "conversationId": conversation["id"], "senderId": params["senderId"], "kind": "tool", "status": "failed", "body": "원래 실행 기록을 찾지 못해 산출물 보관 연결용 기록을 복구했습니다. 원래 출력/성공 여부는 복원하지 않았으며 모델 작업을 다시 실행하지 않습니다.", "details": {"type": "artifactRecovery", "title": "산출물 보관 기록 복구"}, "createdAt": time.time(), "reactions": {}}
            w.put("message", item)
        w.publish("message", item)
        return item

    def prepare(self, params):
        w = self.workspace
        refs = params.get("references")
        self.validate(refs)
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            item, pending, queue = self.source(params)
            if queue:
                if queue.get("references") != refs:
                    raise ValueError("기존 실행 기록의 보관 대기 목록을 다른 첨부로 바꿀 수 없습니다.")
                return {"remaining": len(pending)}
            queue = {"id": item["id"], "conversationId": item["conversationId"], "senderId": item["senderId"], "references": refs, "pending": refs, "createdAt": time.time()}
            w.put("artifact_recovery", queue)
            item.setdefault("details", {}).pop("pendingArtifacts", None)
            item["details"]["pendingArtifactCount"] = len(refs)
            w.put("message", item)
        return {"remaining": len(refs)}

    def read(self, params):
        item, pending, queue = self.source(params)
        if queue is None and not pending and item.get("details", {}).get("pendingArtifactCount", 0) > 0:
            raise ValueError("연결 대기 목록의 보관 결과를 확인하지 못했습니다. 로컬 파일은 삭제하지 않았습니다. 실행 기록과 보관 파일을 확인해주세요.")
        return {"id": item["id"], "conversationId": item["conversationId"], "senderId": item["senderId"], "pending": pending}

    def acknowledge(self, params):
        w = self.workspace
        accepted = params.get("accepted")
        if not isinstance(accepted, list) or len(accepted) > 1000 or any(not isinstance(value, str) or len(value) > 300 for value in accepted) or len(set(accepted)) != len(accepted):
            raise ValueError("보관 완료 항목을 확인해주세요.")
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            item, pending, queue = self.source(params)
            done = []
            for ref in pending:
                if ref["id"] not in accepted:
                    continue
                artifact = w.get("artifact", ref["id"])
                if artifact["conversationId"] != item["conversationId"] or artifact["senderId"] != item["senderId"] or artifact["attachment"]["id"] != ref["attachmentId"]:
                    raise ValueError("등록된 산출물과 원래 실행 기록이 다릅니다.")
                done.append(ref["id"])
            if done:
                item = copy.deepcopy(item)
                details = item["details"]
                remaining = [ref for ref in pending if ref["id"] not in done]
                if queue:
                    queue["pending"] = remaining
                    w.put("artifact_recovery", queue)
                    details.pop("pendingArtifacts", None)
                    details["pendingArtifactCount"] = len(remaining)
                else:
                    details["pendingArtifacts"] = remaining
                counts = details.setdefault("resultFiles", {})
                if queue:
                    requested = counts.get("requested", len(queue["references"]))
                    if type(requested) is not int or requested < len(queue["references"]) or type(counts.get("saved", 0)) is not int:
                        raise ValueError("보관 결과 개수를 확인할 수 없습니다. 기존 기록은 유지합니다.")
                    counts["saved"] = max(min(requested, max(0, counts.get("saved", 0))), len(queue["references"]) - len(remaining))
                    counts["failed"] = max(0, requested - counts["saved"])
                else:
                    counts["saved"] = max(0, counts.get("saved", 0)) + len(done)
                    counts["failed"] = max(0, counts.get("failed", len(pending)) - len(done))
                item["body"] = (item.get("body", "") + "\n보관 다시 연결: " + str(len(done)) + "개 완료 · 연결 대기 " + str(len(remaining)) + "개")[:200000]
                item["updatedAt"] = time.time()
                w.put("message", item)
        if done:
            w.publish("message", item)
        return {"saved": len(done), "remaining": len(queue["pending"]) if queue else len(item.get("details", {}).get("pendingArtifacts", []))}
