import hashlib
import json
import re
import time


class WorkspaceExternalActions:
    """Immutable review snapshots, separate from any service execution adapter."""

    def __init__(self, workspace):
        self.workspace = workspace
        with workspace.db:
            rows = workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='external_action' AND json_extract(data,'$.status')='executing'").fetchall()
            for row in rows:
                item = json.loads(row[0])
                now = time.time()
                item.update(status="unknown", revision=item["revision"] + 1, updatedAt=now)
                item["history"].append({"status": "unknown", "at": now, "source": "runtime", "evidence": "앱 종료로 실행 결과 미확인 · 자동 재실행하지 않음"})
                workspace.put("external_action", item)

    @staticmethod
    def public(item):
        return {key: value for key, value in item.items() if key != "fingerprint"}

    def list(self, params):
        conversation_id = params.get("conversationId")
        if conversation_id:
            self.workspace.get("conversation", conversation_id)
        before = None
        if params.get("cursor"):
            row = self.workspace.db.execute("SELECT rowid FROM workspace_objects WHERE kind='external_action' AND id=? AND (? IS NULL OR json_extract(data,'$.conversationId')=?)", (params["cursor"], conversation_id, conversation_id)).fetchone()
            if not row:
                raise ValueError("외부 작업 목록 위치가 변경됐습니다. 새로고침해주세요.")
            before = row[0]
        rows = self.workspace.db.execute(
            "SELECT data FROM workspace_objects WHERE kind='external_action' "
            "AND (? IS NULL OR json_extract(data,'$.conversationId')=?) AND (? IS NULL OR rowid<?) ORDER BY rowid DESC LIMIT 51",
            (conversation_id, conversation_id, before, before),
        )
        items = [self.public(json.loads(row[0])) for row in rows]
        return {"items": items[:50], "nextCursor": items[49]["id"] if len(items) > 50 else None}

    def create(self, params):
        w = self.workspace
        args = params.get("arguments")
        if not isinstance(args, dict) or set(args) - {"kind", "service", "account", "destination", "title", "body", "amount", "currency", "execution"}:
            raise ValueError("외부 작업의 대상과 초안 형식을 확인해주세요.")
        kind = args.get("kind")
        if kind not in {"message", "publish", "purchase"}:
            raise ValueError("메시지·게시·구매 초안만 지원합니다.")
        payload = {"kind": kind}
        for key, name, maximum in (("service", "서비스", 100), ("account", "사용 계정", 200), ("destination", "대상", 500), ("title", "제목", 200), ("body", "검토 본문", 16000)):
            payload[key] = w.text(args.get(key), name, maximum)
        # Message whitespace is part of the reviewed content, not normalization.
        payload["body"] = args["body"]
        if kind == "purchase":
            amount, currency = args.get("amount"), args.get("currency")
            if not isinstance(amount, str) or not re.fullmatch(r"(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,6})?", amount) or not any(char in "123456789" for char in amount):
                raise ValueError("구매 총액은 양의 십진수 문자열로 지정해주세요.")
            if not isinstance(currency, str) or not re.fullmatch(r"[A-Z]{3}", currency):
                raise ValueError("통화를 세 자리 대문자로 지정해주세요.")
            payload.update(amount=amount, currency=currency)
        elif "amount" in args or "currency" in args:
            raise ValueError("금액·통화는 구매 초안에만 지정해주세요.")
        if "execution" in args:
            execution = args["execution"]
            if not isinstance(execution, dict) or set(execution) != {"server", "tool", "arguments"} or not isinstance(execution["arguments"], dict):
                raise ValueError("실행할 MCP 서버·도구·객체 인수를 지정해주세요.")
            for key in ("server", "tool"):
                if not isinstance(execution[key], str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,200}", execution[key]):
                    raise ValueError("MCP 서버·도구 이름을 확인해주세요.")
            try:
                encoded = json.dumps(execution, ensure_ascii=False, allow_nan=False)
            except (ValueError, TypeError, RecursionError):
                raise ValueError("실행 인수는 유한한 JSON 값이어야 합니다.") from None
            if len(encoded.encode("utf-8")) > 32000:
                raise ValueError("실행 인수는 최대 32,000바이트입니다.")
            payload["execution"] = json.loads(encoded)
        operation = w.text(params.get("operationId"), "초안 요청 ID", 200)
        fingerprint = hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        identity = hashlib.sha256(json.dumps([params.get("conversationId"), params.get("agentId"), params.get("rootId"), operation]).encode()).hexdigest()[:32]
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            conversation = w.get("conversation", params.get("conversationId"))
            agent = w.active_agent(params.get("agentId"))
            root = w.get("message", params.get("rootId"))
            if conversation["archived"] or agent["id"] not in conversation["members"] or not agent["canCommunicate"] or root["conversationId"] != conversation["id"] or root["senderId"] != "user" or root.get("cancelledAt") or root["status"] == "interrupted":
                raise ValueError("현재 사용자 요청에서 소통 가능한 에이전트만 외부 작업을 제안할 수 있습니다.")
            source = w.runtime_source(params)
            if not source:
                raise ValueError("외부 작업 초안의 출발 작업이 필요합니다.")
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='external_action' AND id=?", (identity,)).fetchone()
            if row:
                previous = json.loads(row[0])
                if previous["fingerprint"] != fingerprint or previous["sourceMessageId"] != source:
                    raise ValueError("같은 외부 작업 요청의 내용이나 출발 작업을 변경할 수 없습니다.")
                return self.public(previous)
            if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='external_action'").fetchone()[0] >= 1000:
                raise ValueError("외부 작업 기록이 1,000개에 도달했습니다. 기록을 자동 삭제하지 않습니다.")
            if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='external_action' AND json_extract(data,'$.status')='pending'").fetchone()[0] >= 100:
                raise ValueError("대기 중인 외부 작업 초안을 먼저 정리해주세요.")
            now = time.time()
            item = {"id": identity, "conversationId": conversation["id"], "agentId": agent["id"], "rootId": root["id"], "sourceMessageId": source,
                    "payload": payload, "fingerprint": fingerprint, "status": "pending", "revision": 1, "createdAt": now, "updatedAt": now,
                    "history": [{"status": "pending", "at": now}], "executionMode": "mcp" if "execution" in payload else "manual"}
            w.put("external_action", item)
        w.publish("external_action", self.public(item))
        return {**self.public(item), "notice": "사용자 검토 대기 초안입니다. 전송·게시·구매를 실행하지 않았습니다. MCP 실행이 있으면 사용자 검토와 별도의 실행 확인이 필요합니다."}

    def resolve(self, params):
        w = self.workspace
        decision = params.get("decision")
        if decision not in {"approved", "canceled", "completed", "unknown"}:
            raise ValueError("외부 작업의 검토 결과를 확인해주세요.")
        changed = False
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            item = w.get("external_action", params.get("id"))
            if item["status"] == decision:
                return self.public(item)
            if type(params.get("expectedRevision")) is not int or params["expectedRevision"] != item["revision"]:
                raise ValueError("외부 작업 상태가 변경됐습니다. 최신 초안을 다시 검토해주세요.")
            allowed = {"pending": {"approved", "canceled"}, "approved": {"canceled", "completed", "unknown"}, "tool_completed": {"completed", "unknown"}, "tool_error": {"completed", "unknown"}, "unknown": {"completed"}}
            if item.get("executionMode") == "mcp" and item["status"] == "approved" and decision in {"completed", "unknown"}:
                raise ValueError("아직 MCP 실행을 요청하지 않았습니다. 실행하거나 초안을 취소해주세요.")
            if decision not in allowed.get(item["status"], set()):
                raise ValueError("이미 종료된 외부 작업입니다. 재실행하려면 새 초안을 요청해주세요.")
            if decision == "approved":
                conversation = w.get("conversation", item["conversationId"])
                agent = w.active_agent(item["agentId"])
                root = w.get("message", item["rootId"])
                if conversation["archived"] or agent["id"] not in conversation["members"] or not agent["canCommunicate"] or root.get("cancelledAt") or root["status"] == "interrupted":
                    raise ValueError("대화·에이전트·원래 요청 상태가 변경돼 승인할 수 없습니다.")
            now = time.time()
            item.update(status=decision, revision=item["revision"] + 1, updatedAt=now)
            entry = {"status": decision, "at": now, "source": "local_user"}
            if decision in {"completed", "unknown"}:
                entry["evidence"] = "사용자 직접 처리 보고 · 서비스 실행 결과를 독립 확인하지 않음"
            item["history"].append(entry)
            w.put("external_action", item)
            changed = True
        if changed:
            w.publish("external_action", self.public(item))
        return self.public(item)

    def begin(self, params):
        w = self.workspace
        attempt = params.get("attemptId")
        if not isinstance(attempt, str) or not re.fullmatch(r"[a-f0-9]{32}", attempt):
            raise ValueError("외부 실행 시도 ID를 확인해주세요.")
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            item = w.get("external_action", params.get("id"))
            if item.get("attemptId") == attempt:
                return {"started": item["status"] == "executing", "item": self.public(item)}
            if item["status"] != "approved" or item.get("executionMode") != "mcp" or type(params.get("expectedRevision")) is not int or params["expectedRevision"] != item["revision"]:
                raise ValueError("검토한 최신 초안만 한 번 실행할 수 있습니다.")
            conversation = w.get("conversation", item["conversationId"])
            agent = w.active_agent(item["agentId"])
            root = w.get("message", item["rootId"])
            if conversation["archived"] or agent["id"] not in conversation["members"] or not agent["canCommunicate"] or root.get("cancelledAt") or root["status"] == "interrupted":
                raise ValueError("원래 요청·대화·에이전트 상태가 변경돼 실행하지 않습니다.")
            now = time.time()
            item.update(status="executing", attemptId=attempt, revision=item["revision"] + 1, updatedAt=now)
            item["history"].append({"status": "executing", "at": now, "source": "runtime"})
            w.put("external_action", item)
        w.publish("external_action", self.public(item))
        return {"started": True, "item": self.public(item)}

    def finish(self, params):
        w = self.workspace
        outcome = params.get("outcome")
        if outcome not in {"tool_completed", "tool_error", "unknown", "not_dispatched"}:
            raise ValueError("외부 실행 결과 형식을 확인해주세요.")
        summary = w.text(params.get("summary", ""), "도구 응답 요약", 12000, False)
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            item = w.get("external_action", params.get("id"))
            if not params.get("attemptId") or item.get("attemptId") != params["attemptId"]:
                raise ValueError("다른 외부 실행의 결과를 덮어쓸 수 없습니다.")
            if item["status"] != "executing":
                return self.public(item)
            now = time.time()
            item.update(status=outcome, revision=item["revision"] + 1, updatedAt=now, resultSummary=summary)
            item["history"].append({"status": outcome, "at": now, "source": "runtime", "evidence": "도구 응답 상태 · 실제 외부 효과의 독립 검증과 구분"})
            w.put("external_action", item)
        w.publish("external_action", self.public(item))
        return self.public(item)
