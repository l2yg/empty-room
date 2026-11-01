import hashlib
import hmac
import json
import secrets
import time
from datetime import datetime, timezone


def event_trigger(workspace, value, conversation_id):
    if value is None:
        return None
    if not isinstance(value, dict) or value.get("type") not in {"document.saved", "webhook"}:
        raise ValueError("지원하는 이벤트와 실행 한도를 확인해주세요.")
    keys = {"type", "cooldownSeconds", "maxDailyRuns"} | ({"documentId"} if value["type"] == "document.saved" else set())
    if set(value) != keys:
        raise ValueError("이벤트 설정 항목을 확인해주세요.")
    if type(value["cooldownSeconds"]) is not int or not 60 <= value["cooldownSeconds"] <= 86400:
        raise ValueError("이벤트 실행 간격은 60초~24시간이어야 합니다.")
    if type(value["maxDailyRuns"]) is not int or not 1 <= value["maxDailyRuns"] <= 100:
        raise ValueError("하루 실행 시도 한도는 1~100회여야 합니다.")
    if value["type"] == "document.saved":
        if not isinstance(value["documentId"], str) or not value["documentId"] or len(value["documentId"]) > 200:
            raise ValueError("이벤트를 연결할 문서를 선택해주세요.")
        document = workspace.get("document", value["documentId"])
        if document["conversationId"] != conversation_id:
            raise ValueError("같은 대화의 문서만 이벤트에 연결할 수 있습니다.")
    return dict(value)


class WorkspaceRoutineEvents:
    def __init__(self, routines):
        self.routines = routines
        self.workspace = routines.workspace
        self.dispatch_owner = secrets.token_hex(16)

    @staticmethod
    def document_operation(document):
        return "event:" + hashlib.sha256((document["id"] + ":" + str(document["revision"])).encode()).hexdigest()[:40]

    def prepare_document(self, document):
        w = self.workspace
        if not w.db.in_transaction:
            raise ValueError("문서 이벤트 준비에는 저장 트랜잭션이 필요합니다.")
        rows = w.db.execute("SELECT data FROM workspace_objects WHERE kind='routine' AND json_extract(data,'$.enabled')=1 AND json_extract(data,'$.conversationId')=? AND json_extract(data,'$.trigger.type')='document.saved' AND json_extract(data,'$.trigger.documentId')=?", (document["conversationId"], document["id"])).fetchall()
        operation = self.document_operation(document)
        for row in rows:
            routine = json.loads(row[0])
            run_id = routine["id"] + ":" + operation
            if w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='routine_run' AND id=?", (run_id,)).fetchone():
                continue
            w.put("routine_run", {"id": run_id, "routineId": routine["id"], "createdAt": document["updatedAt"], "scheduled": True, "status": "interrupted", "error": "문서는 저장됐지만 이벤트 전달이 아직 확인되지 않았습니다. 자동 재실행하지 않습니다.", "event": {"type": "document.saved", "documentId": document["id"], "revision": document["revision"]}, "preparedForDispatch": True, "preparedOwner": self.dispatch_owner, "preparedRoutineRevision": routine["updatedAt"]})
            old = w.db.execute("SELECT id FROM workspace_objects WHERE kind='routine_run' AND json_extract(data,'$.routineId')=? ORDER BY json_extract(data,'$.createdAt') DESC,rowid DESC LIMIT -1 OFFSET 20", (routine["id"],)).fetchall()
            for (identity,) in old:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='routine_run' AND id=?", (identity,))

    def rotate_webhook_key(self, identity):
        w = self.workspace
        token = "erwh_" + secrets.token_urlsafe(32)
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            routine = w.get("routine", identity)
            if (routine.get("trigger") or {}).get("type") != "webhook" or w.get("conversation", routine["conversationId"])["archived"]:
                raise ValueError("사용 가능한 웹훅 루틴을 선택해주세요.")
            w.put("webhook_key", {"id": identity, "digest": hashlib.sha256(token.encode()).hexdigest(), "updatedAt": time.time()})
        return {"routineId": identity, "token": token}

    def verify_webhook_key(self, params):
        w = self.workspace
        identity, digest = params.get("id"), params.get("digest")
        if not isinstance(identity, str) or not isinstance(digest, str) or len(digest) != 64 or any(char not in "0123456789abcdef" for char in digest):
            return {"valid": False}
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='webhook_key' AND id=?", (identity,)).fetchone()
        if not row or not hmac.compare_digest(json.loads(row[0])["digest"], digest):
            return {"valid": False}
        routine = w.get("routine", identity)
        return {"valid": (routine.get("trigger") or {}).get("type") == "webhook" and not w.get("conversation", routine["conversationId"])["archived"]}

    def receive_webhook(self, params, now=None):
        w = self.workspace
        now = time.time() if now is None else now
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            reserved = self.reserve_webhook(params, now)
        if "response" in reserved:
            if reserved.get("recoveredRun"):
                w.publish("routine_run", reserved["recoveredRun"])
            if reserved.get("message"):
                w.dispatch_queued(reserved["message"])
            return reserved["response"]
        identity, receipt, event = reserved["routineId"], reserved["receipt"], reserved["event"]
        try:
            run = self.routines.run(identity, "webhook:" + reserved["digest"][:40], now, scheduled=True, event=event, skip_reason=reserved["skipReason"])
            status = run["status"]
            if reserved["skipReason"] or run.get("preparedForDispatch"):
                w.publish("routine_run", run)
        except Exception:
            status = "failed"
            try:
                recovered = self.recover_dispatch(w.get("routine", identity), event, receipt["runId"], now)
                status = recovered["status"]
            except Exception:
                w.emit({"type": "workspace.error", "message": "웹훅 전달과 복구 기록 저장을 확인하지 못했습니다. 자동 재실행하지 않습니다."})
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            current = w.db.execute("SELECT data FROM workspace_objects WHERE kind='webhook_receipt' AND id=?", (receipt["id"],)).fetchone()
            if current:
                receipt = json.loads(current[0])
                receipt["status"] = status
                w.put("webhook_receipt", receipt)
                old = w.db.execute("SELECT id FROM workspace_objects WHERE kind='webhook_receipt' AND id LIKE ? ORDER BY rowid DESC LIMIT -1 OFFSET 1000", (identity + ":%",)).fetchall()
                for (old_id,) in old:
                    w.db.execute("DELETE FROM workspace_objects WHERE kind='webhook_receipt' AND id=?", (old_id,))
        return {"accepted": status not in {"skipped", "failed"}, "duplicate": False, "status": status}

    def reserve_webhook(self, params, now):
        w = self.workspace
        if not w.db.in_transaction:
            raise ValueError("웹훅 수신 예약에는 저장 트랜잭션이 필요합니다.")
        identity, token = params.get("routineId"), params.get("token")
        if not isinstance(identity, str) or not identity or len(identity) > 100 or not isinstance(token, str) or not 1 <= len(token) <= 128:
            raise ValueError("웹훅 인증 정보를 확인해주세요.")
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='webhook_key' AND id=?", (identity,)).fetchone()
        if not row or not hmac.compare_digest(json.loads(row[0])["digest"], hashlib.sha256(token.encode()).hexdigest()):
            raise ValueError("웹훅 인증 정보를 확인해주세요.")
        routine = w.get("routine", identity)
        trigger = routine.get("trigger") or {}
        if trigger.get("type") != "webhook":
            raise ValueError("사용할 수 없는 웹훅입니다.")
        if not routine["enabled"] or w.get("conversation", routine["conversationId"])["archived"]:
            return {"response": {"accepted": False, "status": "paused"}}
        event_id, text = params.get("eventId"), params.get("text", "")
        if not isinstance(event_id, str) or not event_id.strip() or len(event_id) > 200 or not isinstance(text, str) or len(text) > 8000:
            raise ValueError("이벤트 ID는 1~200자, 본문은 8,000자 이내로 지정해주세요.")
        digest = hashlib.sha256(event_id.encode()).hexdigest()
        payload_digest = hashlib.sha256(json.dumps([event_id, text], ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
        receipt_id = identity + ":" + digest
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='webhook_receipt' AND id=?", (receipt_id,)).fetchone()
        if row:
            previous = json.loads(row[0])
            if previous.get("payloadDigest") is not None and not hmac.compare_digest(previous["payloadDigest"], payload_digest):
                raise ValueError("같은 이벤트 ID로 다른 본문을 전달할 수 없습니다. 기존 수신 기록은 유지합니다.")
            previous["duplicateCount"] = min(1000000000, previous.get("duplicateCount", 0) + 1)
            previous["lastDuplicateAt"] = now
            run_id = identity + ":webhook:" + digest[:40]
            recovered, message, reconciled = None, None, False
            if previous["status"] in {"received", "failed"}:
                run_row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='routine_run' AND id=?", (run_id,)).fetchone()
                run = json.loads(run_row[0]) if run_row else None
                event = {"type": "webhook", "eventId": event_id, "text": text}
                if run and (run.get("routineId") != identity or run.get("event") != event):
                    raise ValueError("웹훅 수신 기록과 실행의 원래 이벤트가 다릅니다.")
                operation = w.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", ("routine:" + run_id,)).fetchone()
                if operation:
                    candidate = w.get("message", operation[0])
                    if candidate.get("conversationId") == routine["conversationId"] and candidate.get("senderId") == "user" and candidate.get("targets") == [routine["agentId"]]:
                        message = candidate
                    else:
                        raise ValueError("웹훅 전송 영수증의 대화와 담당자를 확인할 수 없습니다.")
                if run and message and run.get("messageId") is not None and run["messageId"] != message["id"]:
                    raise ValueError("웹훅 실행과 전송 영수증의 메시지가 다릅니다.")
                if not run and message and previous.get("payloadDigest") == payload_digest:
                    run = {"id": run_id, "routineId": identity, "createdAt": previous["createdAt"], "status": message["status"], "scheduled": True, "messageId": message["id"], "event": {"type": "webhook", "eventId": event_id, "text": text}, "recoveredAt": now}
                    w.put("routine_run", run)
                    old = w.db.execute("SELECT id FROM workspace_objects WHERE kind='routine_run' AND json_extract(data,'$.routineId')=? ORDER BY json_extract(data,'$.createdAt') DESC,rowid LIMIT -1 OFFSET 20", (identity,)).fetchall()
                    for (old_id,) in old:
                        w.db.execute("DELETE FROM workspace_objects WHERE kind='routine_run' AND id=?", (old_id,))
                    recovered = run
                elif run and message and run.get("status") == "dispatching" and not run.get("messageId"):
                    run.update(status=message["status"], messageId=message["id"], recoveredAt=now)
                    run.pop("error", None)
                    w.put("routine_run", run)
                    recovered = run
                if run and run.get("routineId") == identity:
                    previous["status"] = message["status"] if message else run["status"]
                    previous["reconciledAt"] = now
                    reconciled = True
            w.put("webhook_receipt", previous)
            return {"response": {"accepted": previous["status"] not in {"received", "skipped", "failed"}, "duplicate": True, "status": previous["status"]}, "recoveredRun": recovered, "message": message if reconciled else None}
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='routine_event_state' AND id=?", (identity,)).fetchone()
        state = json.loads(row[0]) if row else {}
        if state.get("source") != "webhook":
            state = {"id": identity, "source": "webhook", "count": 0}
        day = datetime.fromtimestamp(now, timezone.utc).date().isoformat()
        if state.get("day") != day:
            state.update(day=day, count=0)
        reason = None
        if state.get("lastAt") is not None and now - state["lastAt"] < trigger["cooldownSeconds"]:
            reason = "웹훅 최소 실행 간격 안에 수신되어 건너뛰었습니다."
        elif state["count"] >= trigger["maxDailyRuns"]:
            reason = "UTC 기준 하루 웹훅 실행 시도 한도에 도달했습니다."
        if not reason:
            state.update(lastAt=now, count=state["count"] + 1)
        receipt = {"id": receipt_id, "routineId": identity, "status": "received", "createdAt": now, "runId": identity + ":webhook:" + digest[:40], "duplicateCount": 0, "payloadDigest": payload_digest}
        w.put("routine_event_state", state)
        w.put("webhook_receipt", receipt)
        event = {"type": "webhook", "eventId": event_id, "text": text}
        run = {"id": receipt["runId"], "routineId": identity, "createdAt": now, "scheduled": True, "event": event, "status": "skipped" if reason else "interrupted", "error": reason or "웹훅은 수신됐지만 이벤트 전달이 아직 확인되지 않았습니다. 자동 재실행하지 않습니다."}
        if not reason:
            run.update(preparedForDispatch=True, preparedOwner=self.dispatch_owner, preparedRoutineRevision=routine["updatedAt"])
        if w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='routine_run' AND id=?", (run["id"],)).fetchone():
            raise ValueError("수신 영수증 없이 같은 웹훅 실행 기록이 있습니다. 기존 실행은 유지합니다.")
        w.put("routine_run", run)
        old = w.db.execute("SELECT id FROM workspace_objects WHERE kind='routine_run' AND json_extract(data,'$.routineId')=? ORDER BY json_extract(data,'$.createdAt') DESC,rowid DESC LIMIT -1 OFFSET 20", (identity,)).fetchall()
        for (old_id,) in old:
            w.db.execute("DELETE FROM workspace_objects WHERE kind='routine_run' AND id=?", (old_id,))
        return {"routineId": identity, "receipt": receipt, "digest": digest, "event": event, "skipReason": reason}

    def receipts(self, identity):
        w = self.workspace
        w.get("routine", identity)
        rows = w.db.execute("SELECT data FROM workspace_objects WHERE kind='webhook_receipt' AND id LIKE ? ORDER BY rowid DESC LIMIT 50", (identity + ":%",)).fetchall()
        result = []
        for row in rows:
            receipt = json.loads(row[0])
            if receipt.get("routineId") != identity:
                continue
            run_id = receipt.get("runId") or identity + ":webhook:" + receipt["id"].rsplit(":", 1)[-1][:40]
            run_row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='routine_run' AND id=?", (run_id,)).fetchone()
            execution_status = None
            if run_row:
                run = json.loads(run_row[0])
                execution_status = run["status"]
                if run.get("messageId"):
                    message_row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='message' AND id=?", (run["messageId"],)).fetchone()
                    if message_row:
                        execution_status = json.loads(message_row[0])["status"]
            result.append({"eventKey": receipt["id"].rsplit(":", 1)[-1][:12], "createdAt": receipt["createdAt"],
                           "receiptStatus": receipt["status"], "executionStatus": execution_status,
                           "duplicateCount": receipt.get("duplicateCount", 0), "lastDuplicateAt": receipt.get("lastDuplicateAt")})
        return result

    def retry_webhook(self, params, now=None):
        return self.retry_event(params, now)

    def retry_event(self, params, now=None):
        now = time.time() if now is None else now
        with self.workspace.db:
            if not self.workspace.db.in_transaction:
                self.workspace.db.execute("BEGIN IMMEDIATE")
            reserved = self.reserve_retry(params, now)
        if "existing" in reserved:
            return reserved["existing"]
        try:
            return self.routines.run(reserved["routine"]["id"], reserved["operation"], now, event=reserved["event"], retry_of=reserved["retryOf"])
        except Exception:
            try:
                self.recover_dispatch(reserved["routine"], reserved["event"], reserved["id"], now, scheduled=False, retry_of=reserved["retryOf"])
            except Exception:
                self.workspace.emit({"type": "workspace.error", "message": "이벤트 재시도 전달과 복구 기록 저장을 확인하지 못했습니다. 자동 재실행하지 않습니다."})
            raise

    def reserve_retry(self, params, now):
        w = self.workspace
        if not w.db.in_transaction:
            raise ValueError("이벤트 재시도 예약에는 저장 트랜잭션이 필요합니다.")
        if set(params) != {"id", "runId", "operationId"}:
            raise ValueError("재시도할 루틴·실행·요청 ID만 지정해주세요.")
        routine = w.get("routine", params.get("id"))
        trigger = routine.get("trigger") or {}
        kind = trigger.get("type")
        if kind not in {"webhook", "document.saved"} or not routine["enabled"] or w.get("conversation", routine["conversationId"])["archived"]:
            raise ValueError("사용 중인 이벤트 루틴을 선택해주세요.")
        operation = w.text(params.get("operationId"), "재시도 ID", 64)
        retry_id = routine["id"] + ":retry:" + operation
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='routine_run' AND id=?", (retry_id,)).fetchone()
        previous = json.loads(row[0]) if row else None
        if previous:
            if previous.get("retryOf") != params.get("runId"):
                raise ValueError("다른 실행에 사용한 재시도 ID입니다.")
            return {"existing": previous}
        source = w.get("routine_run", params.get("runId"))
        event = source.get("event") or {}
        if source["routineId"] != routine["id"] or event.get("type") != kind:
            raise ValueError("현재 루틴과 같은 종류의 이벤트 실행을 선택해주세요.")
        status = w.get("message", source["messageId"])["status"] if source.get("messageId") else source["status"]
        if status not in {"failed", "interrupted"}:
            raise ValueError("실패하거나 중단된 이벤트 실행만 다시 시도할 수 있습니다.")
        if kind == "document.saved":
            if event.get("documentId") != trigger.get("documentId") or type(event.get("revision")) is not int or event["revision"] < 1:
                raise ValueError("루틴의 대상 문서가 바뀌었거나 원래 문서 버전을 확인할 수 없습니다.")
            current_document = w.documents.get(event["documentId"])
            if current_document["conversationId"] != routine["conversationId"]:
                raise ValueError("같은 대화의 문서 이벤트만 다시 시도할 수 있습니다.")
            try:
                w.documents.get(event["documentId"], event["revision"])
            except ValueError:
                raise ValueError("기록된 문서 버전이 없어 재시도할 수 없습니다. 최신 버전으로 자동 대체하지 않습니다.") from None
        if w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='message' AND json_extract(data,'$.status') IN ('queued','accepted','running','waiting') AND EXISTS (SELECT 1 FROM json_each(data,'$.targets') WHERE value=?) LIMIT 1", (routine["agentId"],)).fetchone():
            raise ValueError("담당 에이전트가 작업 중입니다. 완료 후 다시 시도해주세요.")
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='routine_event_state' AND id=?", (routine["id"],)).fetchone()
        state = json.loads(row[0]) if row else {}
        if kind == "webhook" and state.get("source") != "webhook":
            state = {"id": routine["id"], "source": "webhook", "count": 0}
        elif kind == "document.saved" and state.get("documentId") != trigger["documentId"]:
            state = {"id": routine["id"], "documentId": trigger["documentId"], "lastRevision": 0, "count": 0}
        day = datetime.fromtimestamp(now, timezone.utc).date().isoformat()
        if state.get("day") != day:
            state.update(day=day, count=0)
        if state.get("lastAt") is not None and now - state["lastAt"] < trigger["cooldownSeconds"]:
            raise ValueError("이벤트 최소 실행 간격이 지난 뒤 다시 시도해주세요.")
        if state["count"] >= trigger["maxDailyRuns"]:
            raise ValueError("UTC 기준 하루 이벤트 실행 시도 한도에 도달했습니다.")
        state.update(lastAt=now, count=state["count"] + 1)
        w.put("routine_event_state", state)
        w.put("routine_run", {"id": retry_id, "routineId": routine["id"], "createdAt": now, "status": "interrupted", "scheduled": False, "event": source["event"], "retryOf": source["id"], "error": "이벤트 재시도는 예약됐지만 전달이 확인되지 않았습니다. 자동 재실행하지 않습니다.", "preparedForDispatch": True, "preparedOwner": self.dispatch_owner, "preparedRoutineRevision": routine["updatedAt"]})
        old = w.db.execute("SELECT id FROM workspace_objects WHERE kind='routine_run' AND json_extract(data,'$.routineId')=? ORDER BY json_extract(data,'$.createdAt') DESC,rowid DESC LIMIT -1 OFFSET 20", (routine["id"],)).fetchall()
        for (identity,) in old:
            w.db.execute("DELETE FROM workspace_objects WHERE kind='routine_run' AND id=?", (identity,))
        return {"routine": routine, "operation": "retry:" + operation, "id": retry_id, "event": source["event"], "retryOf": source["id"]}

    def document_saved(self, document, now=None):
        now = time.time() if now is None else now
        for routine in self.workspace.all("routine"):
            trigger = routine.get("trigger")
            if not routine["enabled"] or not trigger or trigger["type"] != "document.saved" or trigger["documentId"] != document["id"] or routine["conversationId"] != document["conversationId"]:
                continue
            try:
                self.dispatch(routine, document, now)
            except Exception:
                try:
                    self.record_document_failure(routine, document, now)
                    message = "문서는 저장됐지만 이벤트 전달을 완료하지 못했습니다. 루틴 실행 이력에 실패 또는 확인된 메시지 연결을 보관했습니다. 자동 재실행하지 않습니다."
                except Exception:
                    message = "문서는 저장됐지만 이벤트 전달과 복구 기록 저장을 확인하지 못했습니다. 현재 문서와 루틴 실행 이력을 확인해주세요. 자동 재실행하지 않습니다."
                self.workspace.emit({"type": "workspace.error", "message": message})

    def record_document_failure(self, routine, document, now):
        event = {"type": "document.saved", "documentId": document["id"], "revision": document["revision"]}
        return self.recover_dispatch(routine, event, routine["id"] + ":" + self.document_operation(document), now)

    def recover_dispatch(self, routine, event, run_id, now, *, scheduled=True, retry_of=None):
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='routine_run' AND id=?", (run_id,)).fetchone()
            run = json.loads(row[0]) if row else {"id": run_id, "routineId": routine["id"], "createdAt": now, "scheduled": scheduled, "event": event, **({"retryOf": retry_of} if retry_of is not None else {})}
            if row and run.get("status") != "dispatching":
                return run
            if run.get("routineId") != routine["id"] or run.get("event") != event or run.get("retryOf") != retry_of:
                raise ValueError("이벤트의 기존 실행 연결을 확인할 수 없습니다.")
            receipt = w.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", ("routine:" + run_id,)).fetchone()
            if receipt and run.get("messageId") is not None and run["messageId"] != receipt[0]:
                raise ValueError("이벤트의 실행과 전송 영수증이 다릅니다.")
            message_id = receipt[0] if receipt else run.get("messageId")
            if message_id:
                source = w.get("message", message_id)
                if source["conversationId"] != routine["conversationId"] or source["senderId"] != "user" or source.get("targets") != [routine["agentId"]]:
                    raise ValueError("이벤트의 전송 영수증 연결을 확인할 수 없습니다.")
                run.update(status=source["status"], messageId=source["id"], recoveredAt=time.time())
                run.pop("error", None)
            else:
                run.update(status="failed", error="이벤트 전달 기록을 완료하지 못했습니다. 메시지 전송 영수증이 없어 명시적 재시도가 필요합니다.")
            w.put("routine_run", run)
            old = w.db.execute("SELECT id FROM workspace_objects WHERE kind='routine_run' AND json_extract(data,'$.routineId')=? ORDER BY json_extract(data,'$.createdAt') DESC,rowid DESC LIMIT -1 OFFSET 20", (routine["id"],)).fetchall()
            for (identity,) in old:
                w.db.execute("DELETE FROM workspace_objects WHERE kind='routine_run' AND id=?", (identity,))
        w.publish("routine_run", run)
        return run

    def dispatch(self, routine, document, now):
        w = self.workspace
        trigger = routine["trigger"]
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='routine_event_state' AND id=?", (routine["id"],)).fetchone()
        state = json.loads(row[0]) if row else {}
        if state.get("documentId") != document["id"]:
            state = {"id": routine["id"], "documentId": document["id"], "lastRevision": 0, "count": 0}
        if document["revision"] <= state["lastRevision"]:
            return
        day = datetime.fromtimestamp(now, timezone.utc).date().isoformat()
        if state.get("day") != day:
            state.update(day=day, count=0)
        reason = None
        if state.get("lastAt") is not None and now - state["lastAt"] < trigger["cooldownSeconds"]:
            reason = "이벤트 최소 실행 간격 안에 저장되어 건너뛰었습니다."
        elif state["count"] >= trigger["maxDailyRuns"]:
            reason = "UTC 기준 하루 이벤트 실행 시도 한도에 도달했습니다."
        state["lastRevision"] = document["revision"]
        if not reason:
            state.update(lastAt=now, count=state["count"] + 1)
        with w.db:
            w.put("routine_event_state", state)
        event = {"type": "document.saved", "documentId": document["id"], "revision": document["revision"]}
        operation = self.document_operation(document)
        return self.routines.run(routine["id"], operation, now, scheduled=True, event=event, skip_reason=reason)
