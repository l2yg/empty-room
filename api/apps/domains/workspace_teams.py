import hashlib
import hmac
import json
import re
import secrets
import time
import uuid
from contextlib import nullcontext

from apps.domains.workspace_team_uploads import WorkspaceTeamUploads
from apps.domains.workspace_team_vault import WorkspaceTeamVault


class WorkspaceTeams:
    ROLES = {"admin", "member", "viewer"}
    KINDS = {"document", "agent", "template", "conversation", "file"}

    def __init__(self, workspace):
        self.workspace = workspace
        self.uploads = WorkspaceTeamUploads(workspace)
        self.vault = WorkspaceTeamVault(workspace)

    @staticmethod
    def public_member(item):
        return {key: value for key, value in item.items() if key != "tokenHash"}

    def objects(self, kind, team_id):
        return [json.loads(row[0]) for row in self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind=? AND json_extract(data,'$.teamId')=? ORDER BY rowid DESC", (kind, team_id))]

    def audit(self, team_id, actor, action, resource_id="", *, details=None):
        w = self.workspace
        item = {"id": uuid.uuid4().hex, "teamId": team_id, "actorId": actor.get("id", "local-owner"), "actorName": actor.get("name", "로컬 소유자"), "role": actor.get("role", "owner"), "credentialVersion": actor.get("credentialVersion"), "action": action, "resourceId": resource_id, "createdAt": time.time()}
        if details is not None:
            # Only host-derived, explicitly named metadata belongs in audit.
            allowed = {"documentId", "beforeRevision", "revision", "operationId", "duplicate", "shareId", "shareRevision", "kind", "access", "allowUploads", "agentId", "vaultPhase", "approvalActor"}
            if not isinstance(details, dict) or set(details) - allowed or any(type(value) not in (str, int, bool) for value in details.values()):
                raise ValueError("팀 처리 기록의 메타데이터를 확인해주세요.")
            item["details"] = dict(details)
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

    def resource(self, kind, identity, *, metadata_only=False):
        w = self.workspace
        if kind == "document":
            if metadata_only:
                row = w.db.execute("SELECT id,json_extract(data,'$.title'),json_extract(data,'$.conversationId') FROM workspace_objects WHERE kind='document' AND id=?", (identity,)).fetchone()
                if not row:
                    raise ValueError("대상을 찾을 수 없습니다.")
                if w.get("conversation", row[2])["archived"]:
                    raise ValueError("보관된 대화의 문서는 공유할 수 없습니다.")
                return {"id": row[0], "title": row[1]}
            item = w.documents.get(identity)
            if w.get("conversation", item["conversationId"])["archived"]:
                raise ValueError("보관된 대화의 문서는 공유할 수 없습니다.")
            return {key: item[key] for key in ("id", "title", "body", "revision", "updatedAt")}
        if kind == "agent":
            item = w.active_agent(identity)
            return {key: item.get(key) for key in ("id", "name", "instructions", "provider", "model", "effort", "canCommunicate", "shellTools")}
        if kind == "template":
            return {"id": identity, **w.templates.export(identity)}
        if kind == "file":
            item = w.file_shares.source(identity)
            if w.get("conversation", item["conversationId"])["archived"]:
                raise ValueError("보관된 대화의 파일은 공유할 수 없습니다.")
            attachment = item["attachment"]
            return {"id": identity, "attachmentId": attachment["id"], **{key: attachment.get(key) for key in ("name", "kind", "size")}}
        if kind == "conversation":
            item = w.get("conversation", identity)
            if item["archived"]:
                raise ValueError("보관된 대화는 공유할 수 없습니다.")
            return {key: item.get(key) for key in ("id", "title", "members")}
        raise ValueError("공유 자료 종류를 확인해주세요.")

    def share(self, params):
        w = self.workspace
        kind, access = params.get("kind"), params.get("access")
        if kind not in self.KINDS or access not in {"read", "use", "edit", "download", "none"} or access == "use" and kind != "conversation" or access == "edit" and kind != "document" or access == "download" and kind != "file":
            raise ValueError("자료의 읽기/문서 편집/대화 사용 범위를 확인해주세요.")
        allow_uploads = params.get("allowUploads", False)
        if type(allow_uploads) is not bool or allow_uploads and (kind != "conversation" or access != "use"):
            raise ValueError("파일 업로드는 작업 요청을 허용한 대화에서만 별도로 허용할 수 있습니다.")
        identity = w.text(params.get("resourceId"), "공유 자료 ID", 600 if kind == "file" else 200)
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
                resource = self.resource(kind, identity)
            if not old and len(self.objects("team_share", team["id"])) >= 500:
                raise ValueError("팀마다 공유 설정은 최대 500개입니다.")
            item = {"id": share_id, "teamId": team["id"], "kind": kind, "resourceId": identity, "access": access, "revision": (old or {}).get("revision", 0) + 1, "updatedAt": time.time()}
            if kind == "conversation":
                item["allowUploads"] = allow_uploads
            if kind == "file" and access != "none":
                item["fileAttachmentId"] = resource["attachmentId"]
            w.put("team_share", item)
            self.audit(team["id"], {}, "share." + access, identity, details={"shareId": share_id, "shareRevision": item["revision"], "kind": kind, "access": access, "allowUploads": allow_uploads})
        w.publish("team_share", item)
        return item

    def history(self, team_id):
        self.workspace.get("team", team_id)
        rows = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='team_audit' AND json_extract(data,'$.teamId')=? ORDER BY rowid DESC LIMIT 100", (team_id,)).fetchall()
        return [json.loads(row[0]) for row in rows]

    def history_page(self, params):
        if set(params) - {"teamId", "cursor"}:
            raise ValueError("조회할 팀과 기록 위치만 지정해주세요.")
        cursor = params.get("cursor")
        if cursor is not None and (not isinstance(cursor, dict) or set(cursor) != {"id", "row"} or not isinstance(cursor["id"], str) or not re.fullmatch(r"[a-f0-9]{32}", cursor["id"]) or type(cursor["row"]) is not int or not 0 < cursor["row"] <= 2**63 - 1):
            raise ValueError("팀 기록의 조회 위치를 확인해주세요.")
        w = self.workspace
        with nullcontext() if w.db.in_transaction else w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN")
            team = w.get("team", params.get("teamId"))
            condition, values = "", [team["id"]]
            if cursor is not None:
                anchor = w.db.execute("SELECT rowid FROM workspace_objects WHERE kind='team_audit' AND id=? AND json_extract(data,'$.teamId')=?", (cursor["id"], team["id"])).fetchone()
                if not anchor or anchor[0] != cursor["row"]:
                    raise ValueError("팀 기록이 변경됐습니다. 처음부터 다시 조회해주세요.")
                condition = " AND rowid<?"
                values.append(cursor["row"])
            rows = w.db.execute("SELECT data,rowid FROM workspace_objects WHERE kind='team_audit' AND json_extract(data,'$.teamId')=?" + condition + " ORDER BY rowid DESC LIMIT 51", values).fetchall()
            items = [json.loads(row[0]) for row in rows[:50]]
            return {"items": items, "nextCursor": {"id": items[-1]["id"], "row": rows[49][1]} if len(rows) > 50 else None}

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
                "author": item.get("teamActor", {}).get("name") or ("사용자" if item["senderId"] == "user" else "에이전트"), "createdAt": item["createdAt"],
                "attachments": [{key: attachment[key] for key in ("name", "size", "kind") if key in attachment} for attachment in item.get("attachments", [])[:16]]}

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
        saved_document = None
        uploaded_artifact = None
        audit_details = None
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            team, member = self.authenticate(packet.get("token"))
            action, params = packet.get("action"), packet.get("params", {})
            if not isinstance(params, dict):
                raise ValueError("요청 형식을 확인해주세요.")
            fields = {"session": set(), "list": set(), "audit": set(), "read": {"shareId", "beforeId"}, "watch": {"shareId", "cursor"}, "message": {"shareId", "messageId", "revision", "offset"}, "send": {"shareId", "body", "operationId"}, "document.save": {"shareId", "title", "body", "expectedRevision", "operationId"}, "template.export": {"shareId"}, "file.source": {"shareId", "purpose"}, "upload.prepare": {"shareId", "operationId", "name", "size", "sha256"}, "upload.finish": {"shareId", "operationId", "attachment"}, "upload.cancel": {"shareId", "operationId"}, "upload.status": {"shareId", "operationId"}}
            fields["send"].add("uploadOperationIds")
            fields["upload.list"] = {"beforeId"}
            fields["audit.page"] = {"beforeId"}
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
                        resource = self.resource(share["kind"], share["resourceId"], metadata_only=True)
                        if share["kind"] == "file" and share.get("fileAttachmentId") != resource["attachmentId"]:
                            continue
                    except ValueError:
                        continue
                    result.append({"id": share["id"], "kind": share["kind"], "resourceId": share["resourceId"], "access": share["access"], "name": resource.get("title") or resource.get("name") or resource.get("template", {}).get("name", "자료")})
            elif action in {"audit", "audit.page"}:
                if member["role"] != "admin":
                    raise PermissionError("관리자만 팀 기록을 조회할 수 있습니다.")
                if action == "audit":
                    result = self.history(team["id"])
                else:
                    before = params.get("beforeId")
                    position = None
                    if before is not None:
                        if not isinstance(before, str) or not re.fullmatch(r"[a-f0-9]{32}", before):
                            raise ValueError("팀 기록의 조회 위치를 확인해주세요.")
                        anchor = w.db.execute("SELECT rowid FROM workspace_objects WHERE kind='team_audit' AND id=? AND json_extract(data,'$.teamId')=?", (before, team["id"])).fetchone()
                        if not anchor:
                            raise ValueError("팀 기록이 변경됐습니다. 처음부터 다시 조회해주세요.")
                        position = {"id": before, "row": anchor[0]}
                    page = self.history_page({"teamId": team["id"], "cursor": position})
                    result = {"items": page["items"], "beforeId": page["nextCursor"]["id"] if page["nextCursor"] else None}
            elif action == "upload.cancel":
                result = self.uploads.cancel(team, member, params)
            elif action == "upload.status":
                result = self.uploads.status(team, member, params)
            elif action == "upload.list":
                result = self.uploads.history(team, member, params.get("beforeId"))
            elif action in {"read", "watch", "message", "send", "document.save", "template.export", "file.source", "upload.prepare", "upload.finish"}:
                share = w.get("team_share", params.get("shareId"))
                if share["teamId"] != team["id"] or share["access"] == "none":
                    raise PermissionError("이 팀에 공유되지 않은 자료입니다.")
                resource = self.resource(share["kind"], share["resourceId"])
                if share["kind"] == "file" and share.get("fileAttachmentId") != resource["attachmentId"]:
                    raise PermissionError("파일 등록 정보가 변경됐습니다. 소유자가 다시 공유해야 합니다.")
                if action in {"upload.prepare", "upload.finish"}:
                    if share["kind"] != "conversation" or share["access"] != "use" or not share.get("allowUploads") or member["role"] not in {"member", "admin"}:
                        raise PermissionError("업로드를 별도로 허용한 대화의 멤버만 파일을 준비·등록할 수 있습니다.")
                    if action == "upload.prepare":
                        result = self.uploads.prepare(team, member, share, params)
                    else:
                        result, uploaded_artifact = self.uploads.finish(team, member, share, params)
                elif action == "file.source":
                    if share["kind"] != "file":
                        raise PermissionError("별도로 공유한 파일만 읽을 수 있습니다.")
                    if params.get("purpose") not in {"preview", "download"}:
                        raise ValueError("파일 읽기 목적을 확인해주세요.")
                    if params["purpose"] == "download" and share["access"] != "download":
                        raise PermissionError("소유자가 원본 파일 내려받기를 허용하지 않았습니다.")
                    result = {"attachment": w.file_shares.source(share["resourceId"])["attachment"], "shareRevision": share["revision"]}
                elif action == "template.export":
                    if share["kind"] not in {"template", "agent"}:
                        raise ValueError("템플릿이나 에이전트 설정만 이동 파일로 저장할 수 있습니다.")
                    result = w.templates.export(share["resourceId"]) if share["kind"] == "template" else w.templates.export_agent(share["resourceId"])
                    # Verify the exact portable contract without creating a local template.
                    w.templates.import_template({"content": json.dumps(result, ensure_ascii=False, indent=2), "preview": True})
                elif action == "document.save":
                    if share["kind"] != "document" or share["access"] != "edit" or member["role"] not in {"admin", "member"}:
                        raise PermissionError("이 문서를 편집할 수 없습니다.")
                    operation = params.get("operationId")
                    if not isinstance(operation, str) or not re.fullmatch(r"[a-f0-9-]{32,36}", operation):
                        raise ValueError("저장 ID를 확인해주세요.")
                    receipt_id = hashlib.sha256((member["id"] + ":" + operation).encode()).hexdigest()
                    fingerprint = hashlib.sha256(json.dumps(params, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
                    receipt = w.db.execute("SELECT data FROM workspace_objects WHERE kind='team_document_save' AND id=?", (receipt_id,)).fetchone()
                    if receipt:
                        previous = json.loads(receipt[0])
                        if previous["fingerprint"] != fingerprint:
                            raise ValueError("같은 저장 ID의 내용은 변경할 수 없습니다.")
                        result = {**previous["result"], "duplicate": True}
                    else:
                        saved_document = w.documents.save({"id": resource["id"], "title": params.get("title"), "body": params.get("body"), "expectedRevision": params.get("expectedRevision")}, defer_events=True)
                        result = {"id": saved_document["id"], "revision": saved_document["revision"], "duplicate": False}
                        w.put("team_document_save", {"id": receipt_id, "teamId": team["id"], "fingerprint": fingerprint, "result": result})
                        w.db.execute("DELETE FROM workspace_objects WHERE kind='team_document_save' AND id IN (SELECT id FROM workspace_objects WHERE kind='team_document_save' AND json_extract(data,'$.teamId')=? ORDER BY rowid DESC LIMIT -1 OFFSET 1000)", (team["id"],))
                    audit_details = {"documentId": result["id"], "beforeRevision": params["expectedRevision"], "revision": result["revision"], "operationId": operation, "duplicate": result["duplicate"], "shareId": share["id"], "shareRevision": share["revision"]}
                elif action == "message":
                    if share["kind"] != "conversation":
                        raise ValueError("대화 본문만 구간 조회할 수 있습니다.")
                    result = self.message_part(resource["id"], params)
                elif action in {"read", "watch"}:
                    result = resource
                    if share["kind"] == "conversation":
                        result = {**resource, **self.conversation_page(resource["id"], params.get("beforeId")), "canSend": share["access"] == "use" and member["role"] in {"member", "admin"}, "canUpload": share["access"] == "use" and member["role"] in {"member", "admin"} and share.get("allowUploads", False)}
                        cursor = hashlib.sha256(json.dumps(result, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
                        result["cursor"] = cursor
                        if action == "watch" and params.get("cursor") == cursor:
                            result = {"id": resource["id"], "unchanged": True, "cursor": cursor, "canSend": result["canSend"], "canUpload": result["canUpload"]}
                    elif action == "watch" or params.get("beforeId") is not None:
                        raise ValueError("대화에만 이전 페이지와 응답 갱신을 사용할 수 있습니다.")
                    elif share["kind"] == "document":
                        result = {**resource, "canEdit": share["access"] == "edit" and member["role"] in {"admin", "member"}}
                    elif share["kind"] == "file":
                        result = {**resource, "canDownload": share["access"] == "download"}
                else:
                    if share["kind"] != "conversation" or share["access"] != "use" or member["role"] not in {"admin", "member"} or set(params) - {"shareId", "body", "operationId", "uploadOperationIds"}:
                        raise PermissionError("이 대화에 작업을 요청할 수 없습니다.")
                    operation = w.text(params.get("operationId"), "전송 ID", 80)
                    if not re.fullmatch(r"[a-f0-9-]{32,36}", operation):
                        raise ValueError("전송 ID를 확인해주세요.")
                    attachments = self.uploads.message_attachments(team, member, share, params.get("uploadOperationIds", []))
                    message, conversation, created = w.message_send_locked({"conversationId": resource["id"], "body": params.get("body"), "attachments": attachments, "clientOperationId": "team:" + member["id"] + ":" + operation})
                    if created:
                        message["teamActor"] = {"teamId": team["id"], "teamRevision": team["revision"], "memberId": member["id"], "name": member["name"], "credentialVersion": member["credentialVersion"], "shareId": share["id"], "shareRevision": share["revision"]}
                        w.put("message", message)
                    result = {"id": message["id"], "status": message["status"], "duplicate": not created}
            else:
                raise ValueError("지원하지 않는 팀 요청입니다.")
            if action != "watch" or not result.get("unchanged"):
                audit_action = "remote." + action + ("." + params["purpose"] if action == "file.source" else "")
                self.audit(team["id"], member, audit_action, params.get("shareId", "")[:200] if isinstance(params.get("shareId", ""), str) else "", details=audit_details)
        if saved_document:
            w.documents.saved_events(saved_document)
        if uploaded_artifact:
            w.publish("artifact", uploaded_artifact)
        if message:
            if created:
                w.publish("message", message)
                w.publish("conversation", conversation)
            w.dispatch_queued(message)
        return result
