import hashlib
import hmac
import json
import re
import secrets
import time
import uuid


class WorkspaceTeams:
    ROLES = {"admin", "member", "viewer"}
    KINDS = {"document", "agent", "template", "conversation"}

    def __init__(self, workspace):
        self.workspace = workspace

    @staticmethod
    def public_member(item):
        return {key: value for key, value in item.items() if key != "tokenHash"}

    def objects(self, kind, team_id):
        return [json.loads(row[0]) for row in self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind=? AND json_extract(data,'$.teamId')=? ORDER BY rowid DESC", (kind, team_id))]

    def audit(self, team_id, actor, action, resource_id=""):
        w = self.workspace
        item = {"id": uuid.uuid4().hex, "teamId": team_id, "actorId": actor.get("id", "local-owner"), "actorName": actor.get("name", "로컬 소유자"), "role": actor.get("role", "owner"), "credentialVersion": actor.get("credentialVersion"), "action": action, "resourceId": resource_id, "createdAt": time.time()}
        w.put("team_audit", item)
        w.db.execute("DELETE FROM workspace_objects WHERE kind='team_audit' AND id IN (SELECT id FROM workspace_objects WHERE kind='team_audit' AND json_extract(data,'$.teamId')=? ORDER BY rowid DESC LIMIT -1 OFFSET 5000)", (team_id,))

    def list(self):
        return [{**team, "members": [self.public_member(member) for member in self.objects("team_member", team["id"])], "shares": self.objects("team_share", team["id"])} for team in self.workspace.all("team")]

    def save(self, params):
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            old = w.get("team", params["id"]) if params.get("id") else None
            if old and (type(params.get("expectedRevision")) is not int or params["expectedRevision"] != old["revision"]):
                raise ValueError("팀 설정이 변경됐습니다. 새로고침해주세요.")
            if not old and w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='team'").fetchone()[0] >= 20:
                raise ValueError("팀은 최대 20개입니다.")
            enabled = params.get("enabled", True)
            if type(enabled) is not bool:
                raise ValueError("팀 사용 여부를 확인해주세요.")
            item = {"id": old["id"] if old else uuid.uuid4().hex, "name": w.text(params.get("name"), "팀 이름", 80), "enabled": enabled, "revision": old["revision"] + 1 if old else 1, "updatedAt": time.time()}
            w.put("team", item)
            self.audit(item["id"], {}, "team.updated")
        w.publish("team", item)
        return item

    def member_save(self, params):
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            team = w.get("team", params.get("teamId"))
            old = w.get("team_member", params["id"]) if params.get("id") else None
            if old and (old["teamId"] != team["id"] or type(params.get("expectedRevision")) is not int or params["expectedRevision"] != old["revision"]):
                raise ValueError("멤버 설정이 변경됐습니다. 새로고침해주세요.")
            if params.get("role") not in self.ROLES or type(params.get("enabled", True)) is not bool:
                raise ValueError("멤버 역할과 사용 여부를 확인해주세요.")
            if not old and len(self.objects("team_member", team["id"])) >= 100:
                raise ValueError("팀마다 멤버는 최대 100명입니다.")
            item = {**(old or {"id": uuid.uuid4().hex, "teamId": team["id"], "credentialVersion": 0}), "name": w.text(params.get("name"), "멤버 이름", 80), "role": params["role"], "enabled": params.get("enabled", True), "revision": old["revision"] + 1 if old else 1, "updatedAt": time.time()}
            # Disabling invalidates the old key even if the member is re-enabled.
            if not item["enabled"]:
                item.pop("tokenHash", None)
                item["credentialVersion"] += 1
            w.put("team_member", item)
            self.audit(team["id"], {}, "member.updated", item["id"])
        w.publish("team_member", self.public_member(item))
        return self.public_member(item)

    def issue(self, params):
        w = self.workspace
        days = params.get("days", 7)
        if type(days) is not int or not 1 <= days <= 30:
            raise ValueError("접속 키 기한은 1~30일입니다.")
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            member = w.get("team_member", params.get("id"))
            team = w.get("team", member["teamId"])
            if not team["enabled"] or not member["enabled"] or type(params.get("expectedRevision")) is not int or params["expectedRevision"] != member["revision"]:
                raise ValueError("활성 팀/멤버의 최신 설정을 확인해주세요.")
            token = "ert_" + member["id"] + "." + secrets.token_urlsafe(32)
            member.update(tokenHash=hashlib.sha256(token.encode()).hexdigest(), expiresAt=time.time() + days * 86400, credentialVersion=member["credentialVersion"] + 1, revision=member["revision"] + 1, updatedAt=time.time())
            w.put("team_member", member)
            self.audit(team["id"], {}, "credential.rotated", member["id"])
        w.publish("team_member", self.public_member(member))
        return {"token": token, "member": self.public_member(member)}

    def resource(self, kind, identity):
        w = self.workspace
        if kind == "document":
            item = w.documents.get(identity)
            if w.get("conversation", item["conversationId"])["archived"]:
                raise ValueError("보관된 대화의 문서는 공유할 수 없습니다.")
            return {key: item[key] for key in ("id", "title", "body", "revision", "updatedAt")}
        if kind == "agent":
            item = w.active_agent(identity)
            return {key: item.get(key) for key in ("id", "name", "instructions", "provider", "model", "effort", "canCommunicate")}
        if kind == "template":
            return {"id": identity, **w.templates.export(identity)}
        if kind == "conversation":
            item = w.get("conversation", identity)
            if item["archived"]:
                raise ValueError("보관된 대화는 공유할 수 없습니다.")
            return {key: item.get(key) for key in ("id", "title", "members")}
        raise ValueError("공유 자료 종류를 확인해주세요.")

    def share(self, params):
        w = self.workspace
        kind, access = params.get("kind"), params.get("access")
        if kind not in self.KINDS or access not in {"read", "use", "none"} or access == "use" and kind != "conversation":
            raise ValueError("자료의 읽기/대화 사용 범위를 확인해주세요.")
        identity = w.text(params.get("resourceId"), "공유 자료 ID", 200)
        share_id = hashlib.sha256(json.dumps([params.get("teamId"), kind, identity]).encode()).hexdigest()[:32]
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            team = w.get("team", params.get("teamId"))
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='team_share' AND id=?", (share_id,)).fetchone()
            old = json.loads(row[0]) if row else None
            if type(params.get("expectedRevision", 0)) is not int or params.get("expectedRevision", 0) != (old or {}).get("revision", 0):
                raise ValueError("공유 범위가 변경됐습니다. 새로고침해주세요.")
            if access != "none":
                self.resource(kind, identity)
            if not old and len(self.objects("team_share", team["id"])) >= 500:
                raise ValueError("팀마다 공유 설정은 최대 500개입니다.")
            item = {"id": share_id, "teamId": team["id"], "kind": kind, "resourceId": identity, "access": access, "revision": (old or {}).get("revision", 0) + 1, "updatedAt": time.time()}
            w.put("team_share", item)
            self.audit(team["id"], {}, "share." + access, identity)
        w.publish("team_share", item)
        return item

    def history(self, team_id):
        self.workspace.get("team", team_id)
        return self.objects("team_audit", team_id)[:100]

    def authenticate(self, token):
        if not isinstance(token, str) or not re.fullmatch(r"ert_[a-f0-9]{32}\.[A-Za-z0-9_-]{43}", token):
            raise PermissionError("접속 인증을 확인해주세요.")
        row = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='team_member' AND id=?", (token[4:36],)).fetchone()
        if not row:
            raise PermissionError("접속 인증을 확인해주세요.")
        member = json.loads(row[0])
        team = self.workspace.get("team", member["teamId"])
        if not team["enabled"] or not member["enabled"] or member.get("expiresAt", 0) <= time.time() or not hmac.compare_digest(member.get("tokenHash", ""), hashlib.sha256(token.encode()).hexdigest()):
            raise PermissionError("접속 인증을 확인해주세요.")
        return team, member

    def require_request(self, root):
        actor = root.get("teamActor")
        if not actor:
            return
        w = self.workspace
        team, member, share = w.get("team", actor.get("teamId")), w.get("team_member", actor.get("memberId")), w.get("team_share", actor.get("shareId"))
        if not team["enabled"] or team["revision"] != actor.get("teamRevision") or not member["enabled"] or member["role"] not in {"member", "admin"} or member.get("expiresAt", 0) <= time.time() or member["credentialVersion"] != actor.get("credentialVersion") or member["teamId"] != team["id"] or share["teamId"] != team["id"] or share["kind"] != "conversation" or share["resourceId"] != root["conversationId"] or share["access"] != "use" or share["revision"] != actor.get("shareRevision"):
            raise PermissionError("팀 작업 요청의 접속/역할/공유 범위가 만료되거나 회수됐습니다.")

    @staticmethod
    def message_summary(item):
        body = item.get("body", "")
        return {"id": item["id"], "body": body[:8000], "nextOffset": 8000 if len(body) > 8000 else None,
                "revision": hashlib.sha256(body.encode("utf-8")).hexdigest(), "status": item["status"],
                "author": item.get("teamActor", {}).get("name") or ("사용자" if item["senderId"] == "user" else "에이전트"), "createdAt": item["createdAt"]}

    def conversation_page(self, identity, before_id=None):
        w = self.workspace
        clauses = ["kind='message'", "json_extract(data,'$.conversationId')=?", "(json_extract(data,'$.kind') IS NULL OR json_extract(data,'$.kind')='message')"]
        values = [identity]
        if before_id is not None:
            anchor = w.get("message", w.text(before_id, "이전 대화 위치", 240))
            if anchor["conversationId"] != identity or anchor.get("kind") not in {None, "message"}:
                raise PermissionError("이 대화의 본문 위치만 조회할 수 있습니다.")
            clauses.append("(json_extract(data,'$.createdAt')<? OR (json_extract(data,'$.createdAt')=? AND id<?))")
            values.extend([anchor["createdAt"], anchor["createdAt"], anchor["id"]])
        rows = w.db.execute("SELECT data FROM workspace_objects WHERE " + " AND ".join(clauses) + " ORDER BY json_extract(data,'$.createdAt') DESC,id DESC LIMIT 51", values)
        items = [json.loads(row[0]) for row in rows]
        shown = list(reversed(items[:50]))
        return {"messages": [self.message_summary(item) for item in shown], "beforeId": shown[0]["id"] if len(items) > 50 else None}

    def message_part(self, conversation_id, params):
        w = self.workspace
        item = w.get("message", w.text(params.get("messageId"), "메시지", 240))
        if item["conversationId"] != conversation_id or item.get("kind") not in {None, "message"}:
            raise PermissionError("이 대화의 공유된 본문만 읽을 수 있습니다.")
        body = item.get("body", "")
        revision = hashlib.sha256(body.encode("utf-8")).hexdigest()
        if params.get("revision") is not None and params["revision"] != revision:
            raise ValueError("본문이 변경됐습니다. 최신 본문을 처음부터 다시 조회해주세요.")
        offset = params.get("offset", 0)
        if type(offset) is not int or not 0 <= offset <= len(body):
            raise ValueError("본문 읽기 위치를 확인해주세요.")
        end = min(len(body), offset + 12000)
        return {"id": item["id"], "revision": revision, "body": body[offset:end], "nextOffset": end if end < len(body) else None}

    def remote(self, packet):
        try:
            return self.remote_request(packet)
        except (PermissionError, ValueError):
            # Only attribute denials to a credential that is still authenticated.
            # Invalid/expired keys are never copied into audit records.
            try:
                with self.workspace.db:
                    team, member = self.authenticate(packet.get("token"))
                    self.audit(team["id"], member, "remote.denied")
            except (PermissionError, ValueError):
                pass
            raise

    def remote_request(self, packet):
        w = self.workspace
        message = conversation = None
        created = False
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            team, member = self.authenticate(packet.get("token"))
            action, params = packet.get("action"), packet.get("params", {})
            if not isinstance(params, dict):
                raise ValueError("요청 형식을 확인해주세요.")
            fields = {"session": set(), "list": set(), "audit": set(), "read": {"shareId", "beforeId"}, "watch": {"shareId", "cursor"}, "message": {"shareId", "messageId", "revision", "offset"}, "send": {"shareId", "body", "operationId"}}
            if action not in fields or set(params) - fields[action]:
                raise ValueError("팀 요청 항목을 확인해주세요.")
            if action == "watch" and params.get("cursor") is not None and (not isinstance(params["cursor"], str) or not re.fullmatch(r"[a-f0-9]{64}", params["cursor"])):
                raise ValueError("대화 갱신 위치를 확인해주세요.")
            if action == "session":
                result = {"team": {"id": team["id"], "name": team["name"]}, "member": {key: member[key] for key in ("id", "name", "role", "expiresAt")}}
            elif action == "list":
                result = []
                for share in self.objects("team_share", team["id"]):
                    if share["access"] == "none":
                        continue
                    try:
                        resource = self.resource(share["kind"], share["resourceId"])
                    except ValueError:
                        continue
                    result.append({"id": share["id"], "kind": share["kind"], "resourceId": share["resourceId"], "access": share["access"], "name": resource.get("title") or resource.get("name") or resource.get("template", {}).get("name", "자료")})
            elif action == "audit":
                if member["role"] != "admin":
                    raise PermissionError("관리자만 팀 기록을 조회할 수 있습니다.")
                result = self.history(team["id"])
            elif action in {"read", "watch", "message", "send"}:
                share = w.get("team_share", params.get("shareId"))
                if share["teamId"] != team["id"] or share["access"] == "none":
                    raise PermissionError("이 팀에 공유되지 않은 자료입니다.")
                resource = self.resource(share["kind"], share["resourceId"])
                if action == "message":
                    if share["kind"] != "conversation":
                        raise ValueError("대화 본문만 구간 조회할 수 있습니다.")
                    result = self.message_part(resource["id"], params)
                elif action in {"read", "watch"}:
                    result = resource
                    if share["kind"] == "conversation":
                        result = {**resource, **self.conversation_page(resource["id"], params.get("beforeId")), "canSend": share["access"] == "use" and member["role"] in {"member", "admin"}}
                        cursor = hashlib.sha256(json.dumps(result, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
                        result["cursor"] = cursor
                        if action == "watch" and params.get("cursor") == cursor:
                            result = {"unchanged": True, "cursor": cursor, "canSend": result["canSend"]}
                    elif action == "watch" or params.get("beforeId") is not None:
                        raise ValueError("대화에만 이전 페이지와 응답 갱신을 사용할 수 있습니다.")
                else:
                    if share["kind"] != "conversation" or share["access"] != "use" or member["role"] not in {"admin", "member"} or set(params) - {"shareId", "body", "operationId"}:
                        raise PermissionError("이 대화에 작업을 요청할 수 없습니다.")
                    operation = w.text(params.get("operationId"), "전송 ID", 80)
                    if not re.fullmatch(r"[a-f0-9-]{32,36}", operation):
                        raise ValueError("전송 ID를 확인해주세요.")
                    message, conversation, created = w.message_send_locked({"conversationId": resource["id"], "body": params.get("body"), "clientOperationId": "team:" + member["id"] + ":" + operation})
                    if created:
                        message["teamActor"] = {"teamId": team["id"], "teamRevision": team["revision"], "memberId": member["id"], "name": member["name"], "credentialVersion": member["credentialVersion"], "shareId": share["id"], "shareRevision": share["revision"]}
                        w.put("message", message)
                    result = {"id": message["id"], "status": message["status"], "duplicate": not created}
            else:
                raise ValueError("지원하지 않는 팀 요청입니다.")
            if action != "watch" or not result.get("unchanged"):
                self.audit(team["id"], member, "remote." + action, params.get("shareId", "")[:200] if isinstance(params.get("shareId", ""), str) else "")
        if message:
            if created:
                w.publish("message", message)
                w.publish("conversation", conversation)
            w.dispatch_queued(message)
        return result
