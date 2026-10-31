import hashlib
import json
import re
import time
import uuid

from apps.domains.orchestration.attachments import validate_attachments


class WorkspaceTeamUploads:
    """Host-only staging contract; public transport must never accept native paths."""

    def __init__(self, workspace):
        self.workspace = workspace

    @staticmethod
    def identity(team, member, operation):
        if not isinstance(operation, str) or not re.fullmatch(r"[a-f0-9-]{32,36}", operation):
            raise ValueError("업로드 요청 ID를 확인해주세요.")
        return hashlib.sha256(json.dumps([team["id"], member["id"], operation]).encode()).hexdigest()[:32]

    @staticmethod
    def public(item):
        return {**{key: item[key] for key in ("id", "state", "name", "size", "sha256", "conversationId")}, "expiresAt": item.get("expiresAt", item["createdAt"] + 900)}

    def prepare(self, team, member, share, params):
        w = self.workspace
        if not w.db.in_transaction:
            raise RuntimeError("업로드 준비에는 쓰기 트랜잭션이 필요합니다.")
        identity = self.identity(team, member, params.get("operationId"))
        name, size, fingerprint = params.get("name"), params.get("size"), params.get("sha256")
        if not isinstance(name, str) or not name.strip() or len(name) > 200 or name in {".", ".."} or any(char in '/\\' or ord(char) < 32 or ord(char) == 127 for char in name):
            raise ValueError("경로가 포함되지 않은 200자 이하 파일 이름을 사용해주세요.")
        if type(size) is not int or not 0 <= size <= 67108864 or not isinstance(fingerprint, str) or not re.fullmatch(r"[a-f0-9]{64}", fingerprint):
            raise ValueError("64MiB 이하 파일의 크기와 SHA-256을 확인해주세요.")
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='team_upload' AND id=?", (identity,)).fetchone()
        request = {"shareId": share["id"], "conversationId": share["resourceId"], "name": name, "size": size, "sha256": fingerprint}
        if row:
            item = json.loads(row[0])
            if any(item[key] != value for key, value in request.items()):
                raise ValueError("같은 업로드 ID에 다른 파일이나 대화를 사용할 수 없습니다.")
            if item["state"] not in {"pending", "ready"}:
                raise ValueError("취소한 업로드 ID는 다시 사용할 수 없습니다.")
            if item["state"] == "pending" and item.get("expiresAt", item["createdAt"] + 900) <= time.time():
                raise PermissionError("업로드 준비 기한이 지났습니다.")
            if item["teamRevision"] != team["revision"] or item["credentialVersion"] != member["credentialVersion"] or item["shareRevision"] != share["revision"]:
                raise PermissionError("업로드 준비 이후 팀·키·공유 범위가 변경됐습니다.")
            if item["state"] == "ready":
                artifact_id = "team-upload:" + identity
                artifact = w.get("artifact", artifact_id)
                if artifact["conversationId"] != item["conversationId"] or artifact["attachment"] != item.get("attachment"):
                    raise ValueError("등록된 업로드의 보관함 연결을 확인해주세요.")
                return {**self.public(item), "artifactId": artifact_id}
            return self.public(item)
        if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='team_upload' AND json_extract(data,'$.teamId')=?", (team["id"],)).fetchone()[0] >= 1000:
            raise ValueError("팀 업로드 요청 기록의 1,000개 한도에 도달했습니다.")
        count, total = w.db.execute("SELECT COUNT(*),COALESCE(SUM(json_extract(data,'$.size')),0) FROM workspace_objects WHERE kind='team_upload' AND json_extract(data,'$.teamId')=? AND json_extract(data,'$.state') IN ('pending','ready','cleaning')", (team["id"],)).fetchone()
        if count >= 100 or total + size > 268435456:
            raise ValueError("팀 업로드의 100개/256MiB 준비·등록·정리 한도에 도달했습니다.")
        now = time.time()
        item = {"id": identity, "operationId": params["operationId"], "teamId": team["id"], "memberId": member["id"], "teamRevision": team["revision"], "credentialVersion": member["credentialVersion"], "shareRevision": share["revision"], "state": "pending", "createdAt": now, "expiresAt": now + 900, **request}
        w.put("team_upload", item)
        return self.public(item)

    def finish(self, team, member, share, params):
        w = self.workspace
        if not w.db.in_transaction:
            raise RuntimeError("업로드 확정에는 쓰기 트랜잭션이 필요합니다.")
        identity = self.identity(team, member, params.get("operationId"))
        item = w.get("team_upload", identity)
        if item["shareId"] != share["id"] or item["conversationId"] != share["resourceId"] or item["state"] not in {"pending", "ready"}:
            raise PermissionError("현재 대화의 준비된 업로드만 등록할 수 있습니다.")
        if item["state"] == "pending" and item.get("expiresAt", item["createdAt"] + 900) <= time.time():
            raise PermissionError("업로드 준비 기한이 지났습니다.")
        if item["teamRevision"] != team["revision"] or item["credentialVersion"] != member["credentialVersion"] or item["shareRevision"] != share["revision"]:
            raise PermissionError("업로드 준비 이후 팀·키·공유 범위가 변경됐습니다.")
        source = params.get("attachment")
        if not isinstance(source, dict) or set(source) - {"id", "path", "name", "kind", "size", "characters"} or source.get("id") != identity or source.get("name") != item["name"] or type(source.get("size")) is not int or source["size"] != item["size"]:
            raise ValueError("호스트가 확인한 등록 첨부 정보가 준비한 업로드와 다릅니다.")
        attachment = validate_attachments([source])[0]
        artifact_id = "team-upload:" + identity
        if item["state"] == "ready":
            if item["attachment"] != attachment:
                raise ValueError("등록된 업로드의 파일 연결은 변경할 수 없습니다.")
            existing = w.get("artifact", artifact_id)
            if existing["attachment"] != attachment or existing["conversationId"] != item["conversationId"]:
                raise ValueError("업로드 보관함 연결이 변경됐습니다.")
            return {**self.public(item), "artifactId": artifact_id}, None
        if w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='artifact' AND id=?", (artifact_id,)).fetchone():
            raise ValueError("다른 파일과 같은 보관함 ID를 사용할 수 없습니다.")
        artifact = {"id": artifact_id, "conversationId": item["conversationId"], "senderId": "user", "attachment": attachment, "createdAt": time.time(), "teamActor": {"teamId": team["id"], "memberId": member["id"], "name": member["name"]}}
        item.update(state="ready", attachment=attachment, completedAt=time.time())
        w.put("artifact", artifact)
        w.put("team_upload", item)
        return {**self.public(item), "artifactId": artifact_id}, artifact

    def cancel(self, team, member, params):
        w = self.workspace
        if not w.db.in_transaction:
            raise RuntimeError("업로드 취소에는 쓰기 트랜잭션이 필요합니다.")
        identity = self.identity(team, member, params.get("operationId"))
        row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='team_upload' AND id=?", (identity,)).fetchone()
        if not row:
            share_id = params.get("shareId")
            if not isinstance(share_id, str) or not re.fullmatch(r"[a-f0-9]{32}", share_id):
                raise ValueError("업로드 대화 공유 ID를 확인해주세요.")
            if w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='team_upload' AND json_extract(data,'$.teamId')=?", (team["id"],)).fetchone()[0] >= 1000:
                raise ValueError("팀 업로드 요청 기록 한도에 도달했습니다.")
            now = time.time()
            item = {"id": identity, "operationId": params["operationId"], "teamId": team["id"], "memberId": member["id"], "shareId": share_id, "conversationId": "", "name": "", "size": 0, "sha256": "", "createdAt": now, "state": "canceled", "cleanupConfirmedAt": now}
            w.put("team_upload", item)
            return self.public(item)
        item = json.loads(row[0])
        if item["teamId"] != team["id"] or item["memberId"] != member["id"] or item["shareId"] != params.get("shareId"):
            raise PermissionError("자신이 준비한 대화 업로드만 취소할 수 있습니다.")
        if item["state"] == "ready":
            raise ValueError("보관함에 등록한 파일은 준비 취소로 삭제할 수 없습니다.")
        if item["state"] == "pending":
            item.update(state="cleaning", cleanupRequestedAt=time.time())
            w.put("team_upload", item)
        return self.public(item)

    def status(self, team, member, params):
        identity = self.identity(team, member, params.get("operationId"))
        row = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='team_upload' AND id=?", (identity,)).fetchone()
        if not row:
            return {"id": identity, "state": "missing"}
        item = json.loads(row[0])
        if item["teamId"] != team["id"] or item["memberId"] != member["id"] or item["shareId"] != params.get("shareId"):
            raise PermissionError("자신이 준비한 업로드 상태만 확인할 수 있습니다.")
        return {**self.public(item), **({"artifactId": "team-upload:" + item["id"]} if item["state"] == "ready" else {})}

    def history(self, team, member, before_id=None):
        w = self.workspace
        where = "kind='team_upload' AND json_extract(data,'$.teamId')=? AND json_extract(data,'$.memberId')=?"
        values = [team["id"], member["id"]]
        if before_id is not None:
            if not isinstance(before_id, str) or not re.fullmatch(r"[a-f0-9]{32}", before_id):
                raise ValueError("업로드 기록 위치를 확인해주세요.")
            boundary = w.db.execute("SELECT json_extract(data,'$.createdAt') FROM workspace_objects WHERE " + where + " AND id=?", (*values, before_id)).fetchone()
            if not boundary:
                raise ValueError("자신의 업로드 기록 위치만 사용할 수 있습니다.")
            where += " AND (json_extract(data,'$.createdAt')<? OR (json_extract(data,'$.createdAt')=? AND id<?))"
            values.extend([boundary[0], boundary[0], before_id])
        rows = w.db.execute("SELECT data FROM workspace_objects WHERE " + where + " ORDER BY json_extract(data,'$.createdAt') DESC,id DESC LIMIT 51", values).fetchall()
        items = []
        for row in rows[:50]:
            item = json.loads(row[0])
            operation = item.get("operationId")
            recoverable = isinstance(operation, str) and re.fullmatch(r"[a-f0-9-]{32,36}", operation) is not None and self.identity(team, member, operation) == item["id"]
            items.append({**self.public(item), "shareId": item["shareId"], "createdAt": item["createdAt"], "recoverable": recoverable,
                          **({"operationId": operation} if recoverable else {})})
        return {"items": items, "beforeId": items[-1]["id"] if len(rows) > 50 else None}

    def maintenance(self, params):
        """Local host claims cleanup, then acknowledges verified filesystem removal."""
        w = self.workspace
        if not isinstance(params, dict):
            raise ValueError("업로드 정리 요청 형식을 확인해주세요.")
        action = params.get("action")
        allowed = {"action"} if action == "claim" else {"action", "id", "cleanupToken"}
        if action not in {"claim", "check", "complete"} or set(params) - allowed:
            raise ValueError("업로드 정리 요청을 확인해주세요.")
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            now = time.time()
            if action == "claim":
                rows = w.db.execute("SELECT data FROM workspace_objects WHERE kind='team_upload' AND ((json_extract(data,'$.state')='pending' AND COALESCE(json_extract(data,'$.expiresAt'),json_extract(data,'$.createdAt')+900)<=?) OR (json_extract(data,'$.state')='cleaning' AND COALESCE(json_extract(data,'$.cleanupLeaseUntil'),0)<=?)) ORDER BY rowid", (now, now)).fetchall()
                result = []
                for row in rows:
                    item = json.loads(row[0])
                    if self.referenced(item["id"]):
                        if not item.get("cleanupBlockedByReference"):
                            item["cleanupBlockedByReference"] = True
                            w.put("team_upload", item)
                            w.teams.audit(item["teamId"], {}, "upload.cleanup.retained", item["id"])
                        continue
                    item.pop("cleanupBlockedByReference", None)
                    item.update(state="cleaning", cleanupToken=uuid.uuid4().hex, cleanupLeaseUntil=now + 120, cleanupRequestedAt=item.get("cleanupRequestedAt", now))
                    w.put("team_upload", item)
                    w.teams.audit(item["teamId"], {}, "upload.cleanup.claimed", item["id"])
                    result.append({"id": item["id"], "cleanupToken": item["cleanupToken"]})
                    if len(result) == 20:
                        break
                return result
            identity, token = params.get("id"), params.get("cleanupToken")
            if not isinstance(identity, str) or not re.fullmatch(r"[a-f0-9]{32}", identity) or not isinstance(token, str) or not re.fullmatch(r"[a-f0-9]{32}", token):
                raise ValueError("업로드 정리 ID와 선점을 확인해주세요.")
            item = w.get("team_upload", identity)
            if item["state"] not in {"cleaning", "canceled"} or item.get("cleanupToken") != token:
                raise ValueError("업로드 정리 선점이 변경됐습니다.")
            if action == "check":
                if item["state"] != "cleaning" or self.referenced(identity):
                    raise ValueError("현재 정리 가능한 업로드가 아닙니다.")
                return self.public(item)
            if item["state"] == "cleaning" and self.referenced(identity):
                raise ValueError("다른 메시지/보관함에서 참조하는 업로드는 정리할 수 없습니다.")
            if item["state"] == "cleaning":
                item.update(state="canceled", cleanupConfirmedAt=now)
                w.put("team_upload", item)
                w.teams.audit(item["teamId"], {}, "upload.cleanup.completed", item["id"])
            return self.public(item)

    def referenced(self, identity):
        w = self.workspace
        return (w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='artifact' AND json_extract(data,'$.attachment.id')=? LIMIT 1", (identity,)).fetchone() is not None
                or w.db.execute("SELECT 1 FROM workspace_objects m,json_each(m.data,'$.attachments') a WHERE m.kind='message' AND json_extract(a.value,'$.id')=? LIMIT 1", (identity,)).fetchone() is not None)

    def message_attachments(self, team, member, share, operations):
        if not isinstance(operations, list) or len(operations) > 16 or any(not isinstance(value, str) for value in operations) or len(set(operations)) != len(operations):
            raise ValueError("업로드 요청 ID는 중복 없이 최대 16개만 지정하세요.")
        if operations and not share.get("allowUploads"):
            raise PermissionError("현재 대화의 파일 업로드 사용이 허용되지 않았습니다.")
        result = []
        for operation in operations:
            item = self.workspace.get("team_upload", self.identity(team, member, operation))
            if item["teamId"] != team["id"] or item["memberId"] != member["id"] or item["shareId"] != share["id"] or item["conversationId"] != share["resourceId"] or item["state"] != "ready":
                raise PermissionError("현재 공유 대화에 본인이 등록한 파일만 요청에 첨부할 수 있습니다.")
            artifact = self.workspace.get("artifact", "team-upload:" + item["id"])
            if artifact["conversationId"] != item["conversationId"] or artifact.get("attachment") != item.get("attachment"):
                raise ValueError("등록 파일의 보관함 연결이 변경됐습니다.")
            result.append(item["attachment"])
        return result

    def require_registered_attachments(self, attachments):
        for source in attachments:
            identity = source.get("id")
            if not isinstance(identity, str):
                continue
            row = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='team_upload' AND id=?", (identity,)).fetchone()
            if not row:
                continue
            item = json.loads(row[0])
            metadata = {key: source[key] for key in ("id", "path", "name", "kind", "size", "characters") if key in source}
            if item["state"] != "ready" or metadata != item.get("attachment"):
                raise ValueError("등록이 확정된 업로드 첨부만 메시지에 사용할 수 있습니다.")
