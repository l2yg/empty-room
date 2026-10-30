import hashlib
import json
import math
import time
from .workspace_routines import next_monthly, monthly_schedule, next_weekly, weekly_schedule
from .workspace_routine_events import event_trigger


class WorkspaceProposals:
    def __init__(self, workspace):
        self.workspace = workspace

    def reconcile(self, item):
        if item["status"] == "pending":
            with self.workspace.db:
                if not self.workspace.db.in_transaction:
                    self.workspace.db.execute("BEGIN IMMEDIATE")
                item = self.workspace.get("proposal", item["id"])
                if item["status"] != "pending":
                    return item
                row = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind=? AND id=?", (item["kind"], item.get("targetId", item["id"]))).fetchone()
                target = json.loads(row[0]) if row else None
                if target and (not item.get("targetId") or target.get("lastProposalId") == item["id"]):
                    item.update(status="accepted", resultId=target["id"], resolvedAt=time.time(), appliedPayload={key: target[key] for key in item["payload"] if key in target}, enabled=target.get("enabled", item["agentId"] in target.get("enabledAgentIds", [])))
                    self.workspace.put("proposal", item)
        return item

    def list(self):
        return [self.reconcile(item) for item in self.workspace.all("proposal")]

    def create(self, params):
        w = self.workspace
        conversation = w.get("conversation", params.get("conversationId"))
        agent = w.get("agent", params.get("agentId"))
        root = w.get("message", params.get("rootId"))
        if conversation["archived"] or agent["id"] not in conversation["members"] or not agent["canCommunicate"] or root["conversationId"] != conversation["id"] or root["senderId"] != "user" or root.get("cancelledAt") or root["status"] == "interrupted":
            raise ValueError("사용자와 소통하는 현재 대화의 에이전트만 초안을 제안할 수 있습니다.")
        operation = w.text(params.get("operationId"), "초안 요청 ID", 200)
        source_id = w.runtime_source(params)
        fingerprint = hashlib.sha256(json.dumps({"kind": params.get("kind"), "payload": params.get("payload")}, sort_keys=True, ensure_ascii=False, allow_nan=False).encode("utf-8")).hexdigest()
        identity = hashlib.sha256((conversation["id"] + ":" + agent["id"] + ":" + root["id"] + ":" + operation).encode()).hexdigest()[:32]
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='proposal' AND id=?", (identity,)).fetchone()
        previous = json.loads(row[0]) if row else None
        if previous:
            if previous.get("fingerprint") is not None and previous["fingerprint"] != fingerprint:
                raise ValueError("같은 초안 요청 ID의 종류나 내용을 변경할 수 없습니다.")
            if previous.get("sourceMessageId") is not None and previous["sourceMessageId"] != source_id:
                raise ValueError("같은 초안 요청의 출발 작업을 변경할 수 없습니다.")
            return self.reconcile(previous)
        if sum(item["status"] == "pending" for item in self.list()) >= 100:
            raise ValueError("검토 대기 초안이 많습니다. 기존 초안을 정리해주세요.")
        kind = params.get("kind")
        source = params.get("payload")
        if kind not in {"skill", "routine"} or not isinstance(source, dict):
            raise ValueError("지원하지 않는 초안 형식입니다.")
        target = None
        action = source.get("action", "save")
        if action not in {"save", "delete"} or (action == "delete" and not source.get("targetId")):
            raise ValueError("삭제할 대상을 지정해주세요.")
        if source.get("targetId"):
            target = w.get(kind, source["targetId"])
            if kind == "routine" and target["conversationId"] != conversation["id"]:
                raise ValueError("다른 대화의 루틴은 수정할 수 없습니다.")
            if kind == "skill" and agent["id"] not in target["enabledAgentIds"]:
                raise ValueError("현재 에이전트에서 사용하는 스킬만 수정할 수 있습니다.")
        payload = {"instructions": w.text(source.get("instructions"), "작업 절차", 12000)} if action == "save" else {}
        if action == "delete":
            payload = {key: target[key] for key in ("instructions", "name", "description", "title", "intervalSeconds", "nextAt", "weekly", "monthly", "trigger") if key in target}
        elif kind == "skill":
            payload.update(name=w.text(source.get("name"), "스킬 이름", 80), description=w.text(source.get("description", (target or {}).get("description", "")), "스킬 설명", 500, False))
            payload["inputVariables"] = w.skills.variables(source.get("inputVariables", (target or {}).get("inputVariables", [])), payload["instructions"])
            if root.get("demonstrationId"):
                w.get("skill_demonstration", root["demonstrationId"])
                payload["demonstrationId"] = root["demonstrationId"]
        else:
            weekly = weekly_schedule(source.get("weekly", (target or {}).get("weekly")))
            monthly = monthly_schedule(source.get("monthly", (target or {}).get("monthly")))
            trigger = event_trigger(w, source.get("trigger", (target or {}).get("trigger")), conversation["id"])
            interval = source.get("intervalSeconds", 0 if weekly or monthly or trigger else (target or {}).get("intervalSeconds", 0))
            if type(interval) is not int or (interval != 0 and not 300 <= interval <= 31536000):
                raise ValueError("반복 간격은 최소 5분, 최대 1년입니다.")
            if sum(bool(value) for value in (weekly, monthly, interval, trigger)) > 1:
                raise ValueError("주간 일정·월간 일정·고정 간격·이벤트는 하나만 지정해주세요.")
            next_at = source.get("nextAt", (target or {}).get("nextAt", time.time() + max(300, interval)))
            if trigger:
                if "nextAt" in source and next_at is not None:
                    raise ValueError("이벤트 초안에는 다음 실행 시각을 지정하지 마세요.")
                next_at = None
            elif weekly or monthly:
                if "nextAt" in source and (not target or next_at != target["nextAt"]):
                    raise ValueError("주간·월간 일정의 다음 실행은 달력과 시간대로 계산합니다.")
                next_at = target["nextAt"] if target and weekly == target.get("weekly") and monthly == target.get("monthly") else next_weekly(weekly, time.time()) if weekly else next_monthly(monthly, time.time())
            if not trigger and (type(next_at) not in (float, int) or not math.isfinite(next_at) or next_at <= 0):
                raise ValueError("다음 실행 시각을 확인해주세요.")
            payload.update(title=w.text(source.get("title"), "루틴 이름", 100), intervalSeconds=interval, nextAt=next_at, weekly=weekly, monthly=monthly, trigger=trigger)
        item = {"id": identity, "kind": kind, "conversationId": conversation["id"], "agentId": agent["id"],
                "rootId": root["id"], "payload": payload, "status": "pending", "createdAt": time.time()}
        item["action"] = action
        item["fingerprint"] = fingerprint
        if target:
            item.update(targetId=target["id"], before=target)
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='proposal' AND id=?", (identity,)).fetchone()
            if row:
                existing = json.loads(row[0])
                if existing.get("fingerprint") is not None and existing["fingerprint"] != fingerprint or existing.get("sourceMessageId") is not None and existing["sourceMessageId"] != source_id:
                    raise ValueError("같은 초안 요청의 내용이나 출발 작업을 변경할 수 없습니다.")
                return existing
            if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='proposal' AND json_extract(data,'$.status')='pending'").fetchone()[0] >= 100:
                raise ValueError("검토 대기 초안이 많습니다. 기존 초안을 정리해주세요.")
            if source_id is not None:
                w.runtime_source(params)
                item["sourceMessageId"] = source_id
            w.put("proposal", item)
        w.publish("proposal", item)
        return item

    def resolve(self, params):
        w = self.workspace
        item = self.reconcile(w.get("proposal", params.get("id")))
        approved = params.get("approved")
        if type(approved) is not bool:
            raise ValueError("저장 여부를 확인해주세요.")
        if item["status"] != "pending":
            if (item["status"] == "accepted") == approved:
                return item
            raise ValueError("이미 처리한 초안입니다.")
        if approved:
            conversation = w.get("conversation", item["conversationId"])
            if conversation["archived"]:
                raise ValueError("보관된 대화의 초안입니다. 대화를 복원한 뒤 저장해주세요.")
            agent = w.get("agent", item["agentId"])
            if agent["id"] not in conversation["members"] or not agent["canCommunicate"]:
                raise ValueError("제안한 에이전트의 현재 대화 권한을 확인해주세요.")
            source = params.get("changes", {})
            if not isinstance(source, dict):
                raise ValueError("수정 내용을 확인해주세요.")
            allowed = {"name", "description", "instructions", "inputVariables"} if item["kind"] == "skill" else {"title", "instructions", "nextAt", "intervalSeconds", "weekly", "monthly", "trigger"}
            if set(source) - allowed:
                raise ValueError("초안의 대화·소유자·사용 대상을 변경할 수 없습니다.")
            payload = {**item["payload"], **source}
            enabled = params.get("enabled", False)
            if type(enabled) is not bool:
                raise ValueError("사용 설정은 참/거짓이어야 합니다.")
            target = None
            if item.get("targetId"):
                target = w.get(item["kind"], item["targetId"])
                if target != item["before"]:
                    raise ValueError("대상이 초안 작성 후 변경됐습니다. 최신 내용으로 다시 제안해주세요.")
            if item.get("action") == "delete":
                if source or enabled:
                    raise ValueError("삭제 검토에서는 수정 내용이나 실행 설정을 지정할 수 없습니다.")
                item.update(status="accepted", resultId=target["id"], resolvedAt=time.time(), appliedPayload=item["payload"])
                (w.skills if item["kind"] == "skill" else w.routines).delete(target["id"], proposal=item)
                w.publish("proposal", item)
                return item
            if item["kind"] == "skill":
                result = w.skills.save({**payload, **({"id": target["id"], "enabledAgentIds": target["enabledAgentIds"]} if target else {"enabledAgentIds": [item["agentId"]] if enabled else []})}, create_id=None if target else item["id"], proposal_id=item["id"])
            else:
                values = {**payload, **({"id": target["id"]} if target else {}), "conversationId": item["conversationId"], "enabled": enabled}
                if payload.get("weekly") or payload.get("monthly") or payload.get("trigger"):
                    values.pop("nextAt", None)
                result = w.routines.save(values, create_id=None if target else item["id"], proposal_id=item["id"])
            item.update(status="accepted", resultId=result["id"], appliedPayload={key: result[key] for key in payload if key in result}, enabled=result.get("enabled", item["agentId"] in result.get("enabledAgentIds", [])))
        else:
            item["status"] = "rejected"
        item["resolvedAt"] = time.time()
        with w.db:
            w.put("proposal", item)
        w.publish("proposal", item)
        return item
