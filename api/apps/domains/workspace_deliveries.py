import time


class WorkspaceDeliveries:
    def __init__(self, workspace):
        self.workspace = workspace

    @staticmethod
    def apply(item, agent_id, status, error=None, attempt_id=None):
        previous = item.setdefault("deliveries", {}).get(agent_id, {})
        now = time.time()
        item["deliveries"][agent_id] = {**previous, "status": status, "error": str(error or "")[:2000], "startedAt": previous.get("startedAt", now), "endedAt": now if status in {"completed", "failed", "interrupted"} else None}
        if attempt_id is not None:
            item["deliveries"][agent_id]["attemptId"] = attempt_id
            if previous.get("attemptId") != attempt_id:
                item["deliveries"][agent_id].pop("timing", None)
        states = [item["deliveries"].get(target, {}).get("status", "queued") for target in item["targets"]]
        item["status"] = "failed" if "failed" in states else "completed" if all(state == "completed" for state in states) else "interrupted" if all(state in {"completed", "interrupted"} for state in states) else "running" if "running" in states else "waiting" if "waiting" in states else "accepted"

    def claim(self, params):
        w = self.workspace
        attempt_id = w.text(params.get("attemptId"), "실행 시도 ID", 100)
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            item = w.get("message", params.get("id"))
            agent_id = params.get("agentId")
            if agent_id not in item.get("targets", []):
                raise ValueError("메시지 수신자가 아닙니다.")
            conversation = w.get("conversation", item["conversationId"])
            root = w.get("message", item["rootId"]) if item.get("rootId") else item
            if root.get("conversationId") != conversation["id"] or root.get("senderId") != "user":
                raise ValueError("원래 사용자 요청에 연결된 메시지만 실행할 수 있습니다.")
            if conversation["archived"] or agent_id not in conversation["members"] or item.get("cancelledAt") or item["status"] == "interrupted" or root.get("cancelledAt") or root["status"] == "interrupted":
                return {"claimed": False}
            w.active_agent(agent_id)
            previous = item.get("deliveries", {}).get(agent_id, {})
            denied = None
            try:
                w.teams.require_request(root)
            except PermissionError as error:
                denied = str(error)
            if denied:
                if previous.get("status", "queued") != "queued":
                    return {"claimed": False}
                self.apply(item, agent_id, "interrupted", denied)
            elif previous.get("status", "queued") != "queued":
                return {"claimed": previous.get("status") == "accepted" and previous.get("attemptId") == attempt_id}
            else:
                self.apply(item, agent_id, "accepted", attempt_id=attempt_id)
            w.put("message", item)
        w.publish("message", item)
        return {"claimed": not bool(denied)}

    def update(self, params):
        w = self.workspace
        status = params.get("status")
        if status not in {"accepted", "running", "waiting", "completed", "failed", "interrupted"}:
            raise ValueError("전달 상태를 확인해주세요.")
        timing = params.get("timing")
        if timing is not None:
            stages = timing.get("stages") if isinstance(timing, dict) else None
            allowed = {"claimedMs", "readyMs", "dispatchMs", "acceptedMs", "firstTextMs", "endedMs"}
            if not isinstance(timing, dict) or set(timing) != {"version", "scope", "mode", "stages"} or type(timing["version"]) is not int or timing["version"] != 1 or timing["scope"] != "native-observed" or timing["mode"] not in {"start", "steer"} or not isinstance(stages, dict) or set(stages) - allowed or any(type(value) is not int or not 0 <= value <= 31536000000 for value in stages.values()) or not isinstance(params.get("attemptId"), str):
                raise ValueError("실행 구간 측정 형식을 확인해주세요.")
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            item = w.get("message", params.get("id"))
            agent_id = params.get("agentId")
            if agent_id not in item["targets"]:
                raise ValueError("메시지 수신자가 아닙니다.")
            if item.get("deliveries", {}).get(agent_id, {}).get("status") in {"completed", "failed", "interrupted"}:
                return item
            if params.get("attemptId") is not None and item.get("deliveries", {}).get(agent_id, {}).get("attemptId") != params["attemptId"]:
                return item
            conversation = w.get("conversation", item["conversationId"])
            root = w.get("message", item["rootId"]) if item.get("rootId") else item
            if root.get("conversationId") != conversation["id"] or root.get("senderId") != "user":
                raise ValueError("원래 사용자 요청에 연결된 전달 상태만 갱신할 수 있습니다.")
            error = params.get("error")
            if conversation["archived"] or agent_id not in conversation["members"] or item.get("cancelledAt") or root.get("cancelledAt") or root.get("status") == "interrupted":
                status, error = "interrupted", "중단되었거나 현재 대화에서 실행할 수 없는 요청입니다."
                item["cancelledAt"] = item.get("cancelledAt") or root.get("cancelledAt") or time.time()
            self.apply(item, agent_id, status, error)
            if timing is not None:
                delivery = item["deliveries"][agent_id]
                previous = delivery.get("timing")
                if previous is not None and (previous.get("scope") != timing["scope"] or previous.get("mode") != timing["mode"]):
                    raise ValueError("같은 실행 시도의 측정 범위가 변경됐습니다.")
                stages = {**timing["stages"], **(previous or {}).get("stages", {})}
                delivery["timing"] = {**timing, "stages": stages}
            w.put("message", item)
        w.publish("message", item)
        return item
