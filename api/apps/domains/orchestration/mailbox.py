import json
import time
import uuid


class MailError(ValueError):
    def __init__(self, code, message, retryable=False):
        super().__init__(message)
        self.code = code
        self.retryable = retryable


def pending(run, target=None):
    return [message for message in run["messages"] if message.get("queueState") in {"queued", "delivered"}
            and message.get("round", 0) == run.get("round", 0) and (target is None or message["to"] == target)]


def unresolved(run):
    return [message for message in run["messages"] if message.get("requestState") == "open"
            and message.get("round", 0) == run.get("round", 0)]


def send(run, source, target, body, kind="question", reply_to=None, operation=None, attempt=None):
    if not isinstance(body, str) or not body.strip() or len(body) > 16000:
        raise MailError("invalid_message", "메시지는 1~16,000자로 작성하세요.")
    if kind not in {"question", "answer", "status", "handoff", "escalation", "dispatch"}:
        raise MailError("invalid_kind", "지원하지 않는 메시지 종류입니다.")
    fingerprint = json.dumps([target, body, kind, reply_to], ensure_ascii=False)
    if operation:
        if not isinstance(operation, str) or len(operation) > 100:
            raise MailError("invalid_operation", "요청 ID는 100자 이하 문자열이어야 합니다.")
        previous = next((m for m in run["messages"] if m["from"] == source and m.get("clientOperationId") == operation and m.get("round", 0) == run.get("round", 0)), None)
        if previous:
            if previous.get("fingerprint") != fingerprint:
                raise MailError("conflict", "같은 요청 ID의 내용을 변경할 수 없습니다.")
            return previous
    original = next((m for m in unresolved(run) if m["id"] == reply_to), None) if reply_to else None
    if reply_to and (not original or original["from"] != target or source not in {original["to"], "coordinator"}):
        raise MailError("invalid_reply", "미해결 질문의 발신자에게 replyTo로 답변하세요.")
    if kind == "answer" and not original:
        raise MailError("invalid_reply", "답변에는 replyTo가 필요합니다.")
    target_worker = next((w for w in run["workers"] if w["id"] == target), None)
    if target != "coordinator" and not target_worker:
        raise MailError("invalid_target", "같은 작업실의 구성원만 지정할 수 있습니다.")
    if target == source:
        raise MailError("invalid_target", "자신에게 메시지를 보낼 수 없습니다.")
    if target_worker and (target_worker.get("power", "on") != "on" or target_worker["status"] in {"failed", "blocked", "stopped"}) and not original:
        raise MailError("target_unavailable", "대상 워커가 새 요청을 받을 수 없습니다. 코디네이터에게 조율을 요청하세요.")
    queue = pending(run)
    reserved = kind in {"answer", "escalation"} or source == "coordinator"
    if kind == "status":
        previous = next((m for m in queue if m["from"] == source and m["to"] == target and m["kind"] == "status"), None)
        if previous:
            previous["queueState"] = "superseded"
            queue.remove(previous)
    size = sum(len(m["body"].encode("utf-8")) for m in queue)
    if len(queue) >= (160 if reserved else 128) or size + len(body.encode("utf-8")) > (640000 if reserved else 512000) or sum(m["to"] == target for m in queue) >= (64 if reserved else 48):
        raise MailError("queue_full", "수신함이 가득 찼습니다. 수신 확인 후 제한적으로 재시도하세요.", True)
    if not reserved and sum(m["from"] == source for m in queue) >= 24:
        raise MailError("queue_full", "발신자별 미확인 메시지 한도입니다.", True)
    if kind == "question" and sum(m["from"] == source for m in unresolved(run)) >= 8:
        raise MailError("question_limit", "미해결 질문이 8개입니다. 기존 답변을 먼저 처리하세요.", True)
    message = {"id": uuid.uuid4().hex, "from": source, "to": target, "body": body, "kind": kind,
               "createdAt": time.time(), "readBy": [], "round": run.get("round", 0), "attachments": [],
               "queueState": "queued", "replyTo": reply_to, "attemptId": attempt, "ackRequired": True}
    if operation:
        message.update(clientOperationId=operation, fingerprint=fingerprint)
    if kind == "question":
        message.update(requestState="open", deadline=time.time() + 600)
    if original:
        original.update(requestState="resolved", resolvedBy=message["id"])
    run["messages"].append(message)
    return message


def inbox(run, target, limit=12):
    limit = max(1, min(20, int(limit)))
    batch, size = [], 0
    for message in run["messages"]:
        if message.get("queueState") not in {"queued", "delivered"} or message.get("round", 0) != run.get("round", 0) or (target is not None and message["to"] != target):
            continue
        cost = len(message["body"].encode("utf-8"))
        if batch and (len(batch) >= limit or size + cost > 32000):
            break
        message["queueState"] = "delivered"
        message.setdefault("deliveredAt", time.time())
        batch.append(message)
        size += cost
    return batch


def acknowledge(run, target, ids):
    if not isinstance(ids, list) or len(ids) > 20 or any(not isinstance(item, str) for item in ids):
        raise MailError("invalid_ack", "수신 확인은 메시지 ID 20개까지 지정하세요.")
    remaining, found = set(ids), {}
    for message in run["messages"]:
        if not remaining:
            break
        if message["id"] in remaining and message["to"] == target and message.get("round", 0) == run.get("round", 0):
            found[message["id"]] = message
            remaining.remove(message["id"])
    messages = [found.get(key) for key in ids]
    if any(not m or m.get("queueState") not in {"delivered", "acknowledged"} for m in messages):
        raise MailError("invalid_ack", "room_inbox를 조회하고 반환된 ackableMessageIds 중 처리한 ID만 확인하세요. 목록이 비면 room_ack를 호출하지 마세요. history·room_status·본인이 보낸 메시지 ID는 대상이 아닙니다.")
    for message in messages:
        message.update(queueState="acknowledged", acknowledgedAt=time.time())
        if target not in message["readBy"]:
            message["readBy"].append(target)
    return {"acknowledged": ids}


def metrics(run):
    queue = pending(run)
    return {"queued": len(queue), "bytes": sum(len(m["body"].encode("utf-8")) for m in queue),
            "oldestSeconds": round(max((time.time() - m["createdAt"] for m in queue), default=0), 1),
            "openQuestions": len(unresolved(run))}
