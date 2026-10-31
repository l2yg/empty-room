import hashlib
import json
import re
import time


class WorkspaceTeamVault:
    """Host-only audit of locally approved input; never a secret access API."""

    def __init__(self, workspace):
        self.workspace = workspace

    def request_principals(self, conversation_id, agent_id, sources):
        w = self.workspace
        if not isinstance(sources, list) or not sources or len(sources) > 128 or any(not isinstance(item, dict) or set(item) != {"sourceMessageId", "rootId"} or any(not isinstance(value, str) or not value or len(value) > 240 for value in item.values()) for item in sources) or len({item["sourceMessageId"] for item in sources}) != len(sources):
            raise ValueError("현재 작업의 출발 요청 목록을 확인해주세요.")
        conversation, agent = w.get("conversation", conversation_id), w.active_agent(agent_id)
        if conversation["archived"] or agent["id"] not in conversation["members"]:
            raise PermissionError("현재 대화 참여 작업만 비밀 사용을 확인할 수 있습니다.")
        principals = {}
        for entry in sources:
            source, root = w.get("message", entry["sourceMessageId"]), w.get("message", entry["rootId"])
            if source["conversationId"] != conversation_id or root["conversationId"] != conversation_id or root["senderId"] != "user" or (source.get("rootId") or source["id"]) != root["id"] or root.get("cancelledAt") or source.get("cancelledAt") or root["status"] == "interrupted" or source["status"] == "interrupted" or source.get("deliveries", {}).get(agent_id, {}).get("status") not in {"accepted", "running", "waiting"}:
                raise PermissionError("진행 중인 현재 담당 요청만 비밀 사용을 확인할 수 있습니다.")
            w.teams.require_request(root)
            actor = root.get("teamActor")
            if actor:
                member = w.get("team_member", actor["memberId"])
                principals[root["id"]] = {"teamId": actor["teamId"], "rootId": root["id"], "actor": {key: member[key] for key in ("id", "name", "role", "credentialVersion")}}
        return principals

    def authorize(self, params):
        if not isinstance(params, dict) or set(params) != {"conversationId", "agentId", "sources", "allowedTeams"}:
            raise ValueError("팀 비밀 사용 범위를 확인해주세요.")
        policy = params["allowedTeams"]
        if not isinstance(policy, list) or len(policy) > 20 or any(not isinstance(item, dict) or set(item) != {"teamId", "roles"} or not isinstance(item["teamId"], str) or not re.fullmatch(r"[a-f0-9]{32}", item["teamId"]) or not isinstance(item["roles"], list) or not 1 <= len(item["roles"]) <= 2 or any(not isinstance(role, str) or role not in {"member", "admin"} for role in item["roles"]) or len(set(item["roles"])) != len(item["roles"]) for item in policy) or len({item["teamId"] for item in policy}) != len(policy):
            raise ValueError("허용 팀과 역할을 중복 없이 최대 20개 지정해주세요.")
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            principals = self.request_principals(w.text(params["conversationId"], "대화", 240), w.text(params["agentId"], "에이전트", 240), params["sources"])
            allowed = {item["teamId"]: item["roles"] for item in policy}
            if any(principal["actor"]["role"] not in allowed.get(principal["teamId"], []) for principal in principals.values()):
                raise PermissionError("이 비밀 항목의 사용을 허용하지 않은 팀 또는 역할의 요청입니다.")
        return {"allowed": True}

    def receipt_identity(self, params):
        operation, sources = params["operationId"], params["sources"]
        if not isinstance(operation, str) or not re.fullmatch(r"[a-f0-9-]{32,36}", operation):
            raise ValueError("비밀 사용 감사 ID를 확인해주세요.")
        if not isinstance(sources, list) or not sources or len(sources) > 128 or any(not isinstance(item, dict) or set(item) != {"sourceMessageId", "rootId"} or any(not isinstance(value, str) or not value or len(value) > 240 for value in item.values()) for item in sources):
            raise ValueError("현재 작업의 출발 요청 목록을 확인해주세요.")
        if len({item["sourceMessageId"] for item in sources}) != len(sources):
            raise ValueError("출발 요청은 중복 없이 지정해주세요.")
        w = self.workspace
        conversation_id = w.text(params["conversationId"], "대화", 240)
        agent_id = w.text(params["agentId"], "에이전트", 240)
        identity = hashlib.sha256(json.dumps([conversation_id, agent_id, operation]).encode()).hexdigest()
        signature = hashlib.sha256(json.dumps(sources, sort_keys=True).encode()).hexdigest()
        return conversation_id, agent_id, identity, signature

    def receipt(self, params):
        """Inspect one host-owned attempt without granting permission or replaying input."""
        if not isinstance(params, dict) or set(params) != {"conversationId", "agentId", "sources", "operationId"}:
            raise ValueError("비밀 사용 감사 확인 항목을 확인해주세요.")
        _, _, identity, signature = self.receipt_identity(params)
        row = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='team_vault_use' AND id=?", (identity,)).fetchone()
        if not row:
            return {"tracked": False}
        item = json.loads(row[0])
        if item["sourceSignature"] != signature:
            raise ValueError("기존 비밀 사용 감사의 출발 요청과 다릅니다.")
        if item["phase"] not in {"pending", "approved", "canceled", "failed", "inserted", "unknown"}:
            raise ValueError("비밀 사용 감사의 저장 단계를 확인할 수 없습니다.")
        return {"tracked": True, "phase": item["phase"]}

    def record(self, params):
        if not isinstance(params, dict) or set(params) != {"conversationId", "agentId", "sources", "operationId", "phase"}:
            raise ValueError("비밀 사용 감사 요청 항목을 확인해주세요.")
        operation, phase, sources = params["operationId"], params["phase"], params["sources"]
        if not isinstance(phase, str) or phase not in {"pending", "approved", "canceled", "failed", "inserted", "unknown"}:
            raise ValueError("비밀 사용 감사 단계를 확인해주세요.")
        conversation_id, agent_id, identity, signature = self.receipt_identity(params)
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='team_vault_use' AND id=?", (identity,)).fetchone()
            item = json.loads(row[0]) if row else None
            if item and item["sourceSignature"] != signature:
                raise ValueError("같은 비밀 사용 감사 ID의 출발 요청을 바꿀 수 없습니다.")
            if item and item["phase"] == phase and phase not in {"pending", "approved"}:
                return {"tracked": True, "phase": phase, "duplicate": True}
            if item is None or phase in {"pending", "approved"}:
                principals = self.request_principals(conversation_id, agent_id, sources)
                if item is None:
                    if phase != "pending":
                        raise ValueError("먼저 비밀 사용 시도를 기록해주세요.")
                    if not principals:
                        return {"tracked": False}
                    if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='team_vault_use'").fetchone()[0] >= 10000:
                        raise ValueError("비밀 사용 감사의 10,000개 요청 한도에 도달했습니다.")
                    item = {"id": identity, "conversationId": conversation_id, "agentId": agent_id, "sourceSignature": signature, "principals": list(principals.values()), "phase": "pending", "createdAt": time.time()}
                elif {entry["rootId"] for entry in item["principals"]} != set(principals):
                    raise PermissionError("승인 전 원래 팀 요청의 인증 연결이 변경됐습니다.")
            if row and item["phase"] == phase:
                return {"tracked": True, "phase": phase, "duplicate": True}
            if row:
                allowed = {"pending": {"approved", "canceled", "failed"}, "approved": {"inserted", "unknown", "failed"}}
                if phase not in allowed.get(item["phase"], set()):
                    raise ValueError("종료했거나 순서가 다른 비밀 사용 감사 상태입니다.")
            item["phase"] = phase
            item["updatedAt"] = time.time()
            w.put("team_vault_use", item)
            for principal in item["principals"]:
                w.teams.audit(principal["teamId"], principal["actor"], "vault.use." + phase, principal["rootId"], details={"operationId": operation, "agentId": agent_id, "vaultPhase": phase, "approvalActor": "local-owner"})
        return {"tracked": True, "phase": phase, "duplicate": False}
