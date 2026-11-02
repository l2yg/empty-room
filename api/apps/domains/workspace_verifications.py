import hashlib
import json
import time


class WorkspaceVerifications:
    def __init__(self, workspace):
        self.workspace = workspace

    @staticmethod
    def validate_files(source):
        if not isinstance(source, dict) or source.get("type") not in {"project_file", "project_files"}:
            raise ValueError("검증 파일 해시의 종류를 확인해주세요.")
        bundle = source["type"] == "project_files"
        if set(source) != {"type", "path", "identity", "sha256", "size", "capturedAt"} | ({"files"} if bundle else set()) or not isinstance(source.get("path"), str) or not 1 <= len(source["path"]) <= 2000 or any(not isinstance(source.get(field), str) or len(source[field]) != 64 or any(char not in "0123456789abcdef" for char in source[field]) for field in ("identity", "sha256")) or type(source.get("size")) is not int or not 0 <= source["size"] <= 9007199254740991 or type(source.get("capturedAt")) not in {int, float} or not 0 <= time.time() - source["capturedAt"] <= 60:
            raise ValueError("검증 파일의 네이티브 해시 정보와 확인 시각을 확인해주세요.")
        if bundle:
            files = source["files"]
            if not isinstance(files, list) or not 1 <= len(files) <= 100 or any(not isinstance(file, dict) or file.get("type") != "project_file" for file in files):
                raise ValueError("검증 파일 묶음의 개수와 항목을 확인해주세요.")
            for file in files:
                WorkspaceVerifications.validate_files(file)
            identities = [file["identity"] for file in files]
            if len(set(identities)) != len(files) or identities != sorted(identities) or source["size"] != sum(file["size"] for file in files):
                raise ValueError("검증 파일 묶음의 중복·순서·크기를 확인해주세요.")
            identity = hashlib.sha256(json.dumps(identities, separators=(",", ":")).encode("utf-8")).hexdigest()
            digest = hashlib.sha256(json.dumps([[file["identity"], file["sha256"], file["size"]] for file in files], separators=(",", ":")).encode("utf-8")).hexdigest()
            if source["identity"] != identity or source["sha256"] != digest:
                raise ValueError("검증 파일 묶음의 요약 해시가 일치하지 않습니다.")

    def document_source(self, identity, conversation_id):
        identity = self.workspace.text(identity, "검증 문서 ID", 240)
        document = self.workspace.documents.read_scoped(identity, conversation_id)
        content = json.dumps([document["title"], document["body"]], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        return {"type": "document", "documentId": document["id"], "documentRevision": document["revision"], "path": document["title"], "identity": hashlib.sha256(document["id"].encode("utf-8")).hexdigest(), "sha256": hashlib.sha256(content).hexdigest(), "size": len(content), "capturedAt": time.time()}

    def source_set(self, document_ids, conversation_id, files=None):
        if not isinstance(document_ids, list) or not 1 <= len(document_ids) <= 100 or any(not isinstance(value, str) for value in document_ids) or len(set(document_ids)) != len(document_ids):
            raise ValueError("검증 문서 묶음은 중복 없이 1~100개 지정해주세요.")
        items = []
        if files is not None:
            self.validate_files(files)
            items.extend(files["files"] if files["type"] == "project_files" else [files])
        items.extend(self.document_source(identity, conversation_id) for identity in document_ids)
        if sum(item["size"] for item in items) > 9007199254740991:
            raise ValueError("검증 묶음의 전체 크기를 정확하게 표시할 수 없습니다.")
        items.sort(key=lambda item: (item["type"], item["identity"]))
        identities = [[item["type"], item["identity"]] for item in items]
        versions = [[item["type"], item["identity"], item["sha256"], item["size"], item.get("documentRevision")] for item in items]
        identity = hashlib.sha256(json.dumps(identities, separators=(",", ":")).encode("utf-8")).hexdigest()
        digest = hashlib.sha256(json.dumps(versions, separators=(",", ":")).encode("utf-8")).hexdigest()
        return {"type": "verification_set", "path": "파일·문서 " + str(len(items)) + "개 검증 묶음", "identity": identity, "sha256": digest, "size": sum(item["size"] for item in items), "capturedAt": time.time(), "items": items}

    def scope(self, params):
        w = self.workspace
        conversation = w.get("conversation", params.get("conversationId"))
        agent = w.active_agent(params.get("agentId"))
        root = w.get("message", params.get("rootId"))
        if conversation["archived"] or agent["id"] not in conversation["members"] or root["conversationId"] != conversation["id"] or root["senderId"] != "user" or root.get("cancelledAt") or root["status"] == "interrupted":
            raise ValueError("진행 중인 사용자 요청의 참여자만 검증 배정을 사용할 수 있습니다.")
        return conversation, agent, root

    def read(self, params):
        item = self.workspace.get("verification", params.get("id"))
        conversation = self.workspace.get("conversation", params.get("conversationId"))
        if item["conversationId"] != params["conversationId"] or params.get("rootId") is not None and item["rootId"] != params["rootId"]:
            raise ValueError("현재 대화/요청의 검증 기록이 아닙니다.")
        row = self.workspace.db.execute("SELECT json_extract(data,'$.conversationId'),json_extract(data,'$.senderId'),substr(json_extract(data,'$.body'),1,2000),length(json_extract(data,'$.body')),json_extract(data,'$.createdAt'),json_extract(data,'$.cancelledAt'),json_extract(data,'$.status') FROM workspace_objects WHERE kind='message' AND id=?", (item["rootId"],)).fetchone()
        request = {"id": item["rootId"], "available": False}
        if row and row[0] == item["conversationId"] and row[1] == "user":
            request.update(available=True, body=row[2] or "", truncated=(row[3] or 0) > 2000, createdAt=row[4])
        can_reassign = request["available"] and not conversation["archived"] and not row[5] and row[6] != "interrupted" and item["state"] in {"reported", "abandoned"} and item["outcome"] != "passed" and item.get("attempt", 1) < 3
        return {**item, "request": request, "canReassign": can_reassign}

    def list(self, params):
        w = self.workspace
        conversation = w.get("conversation", params.get("conversationId"))
        root_id = params.get("rootId")
        if root_id is not None:
            root = w.get("message", root_id)
            if root["conversationId"] != conversation["id"] or root["senderId"] != "user":
                raise ValueError("이 대화의 사용자 요청을 선택해주세요.")
        cursor = params.get("cursor")
        if cursor is not None and (not isinstance(cursor, str) or len(cursor) != 64 or any(char not in "0123456789abcdef" for char in cursor)):
            raise ValueError("검증 목록의 다음 위치를 확인해주세요.")
        rows = w.db.execute("SELECT data FROM workspace_objects WHERE kind='verification' AND json_extract(data,'$.conversationId')=? AND (? IS NULL OR json_extract(data,'$.rootId')=?) AND (? IS NULL OR id>?) ORDER BY id LIMIT 21", (conversation["id"], root_id, root_id, cursor, cursor)).fetchall()
        items = []
        for row in rows[:20]:
            item = json.loads(row[0])
            summary = {key: item[key] for key in ("id", "conversationId", "rootId", "agentId", "messageId", "subject", "revision", "method", "state", "outcome", "createdAt")}
            summary.update(attempt=item.get("attempt", 1), historyCount=len(item.get("history", [])), authority="agent_report")
            if item.get("source"):
                summary["source"] = {key: value for key, value in item["source"].items() if key not in {"files", "items"}}
            items.append(summary)
        return {"items": items, "nextCursor": items[-1]["id"] if len(rows) > 20 else None, "authority": "agent_report"}

    def dispatch(self, params):
        w = self.workspace
        action = params.get("action")
        if action not in {"list", "get", "claim", "report", "reclaim"}:
            raise ValueError("검증 기록 동작을 확인해주세요.")
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            conversation, agent, root = self.scope(params)
            if action == "list":
                return self.list(params)
            if action == "get":
                return self.read(params)
            message = w.get("message", params.get("messageId"))
            if message["conversationId"] != conversation["id"] or (message.get("rootId") or message["id"]) != root["id"] or message.get("cancelledAt") or message.get("deliveries", {}).get(agent["id"], {}).get("status") not in {"accepted", "running", "waiting"}:
                raise ValueError("현재 담당 작업에 연결된 검증만 등록할 수 있습니다.")
            document_source = None
            grouped_source = None
            if params.get("documentIds") is not None:
                if params.get("documentId") is not None:
                    raise ValueError("단일 문서와 문서 묶음을 동시에 지정하지 마세요.")
                grouped_source = self.source_set(params["documentIds"], conversation["id"], params.get("source"))
                actual_revision = "sources:" + grouped_source["sha256"]
                if params.get("revision") is not None and params["revision"] != actual_revision:
                    raise ValueError("검증 묶음의 원본 버전이 변경됐습니다. 새 버전으로 배정해주세요.")
                params = {**params, "subject": "sources:" + grouped_source["identity"], "revision": actual_revision}
            if params.get("documentId") is not None:
                if params.get("source") is not None:
                    raise ValueError("파일과 문서 검증 대상을 동시에 지정하지 마세요.")
                document_id = w.text(params["documentId"], "검증 문서 ID", 240)
                document = w.documents.read_scoped(document_id, conversation["id"])
                content = json.dumps([document["title"], document["body"]], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                digest = hashlib.sha256(content).hexdigest()
                actual_revision = "document:" + str(document["revision"]) + ":" + digest
                if params.get("revision") is not None and params["revision"] != actual_revision:
                    raise ValueError("검증 배정 이후 문서 저장 버전이 바뀌었습니다. 새 버전으로 배정해주세요.")
                document_source = {"type": "document", "documentId": document["id"], "documentRevision": document["revision"], "path": document["title"], "identity": hashlib.sha256(document["id"].encode("utf-8")).hexdigest(), "sha256": digest, "size": len(content), "capturedAt": time.time()}
                params = {**params, "subject": "document:" + document["id"], "revision": actual_revision}
            subject = w.text(params.get("subject"), "검증 대상", 500)
            revision = w.text(params.get("revision"), "검증 원본 버전", 200)
            method = w.text(params.get("method"), "검증 방법/판정 기준", 1000)
            source = params.get("source")
            if source is not None and grouped_source is None:
                self.validate_files(source)
                if subject != ("files:" if source["type"] == "project_files" else "file:") + source["identity"] or revision != "sha256:" + source["sha256"]:
                    raise ValueError("검증 대상/버전과 파일 해시가 일치하지 않습니다.")
            if document_source is not None:
                source = document_source
            if grouped_source is not None:
                source = grouped_source
            key = hashlib.sha256(json.dumps([conversation["id"], root["id"], subject.casefold(), revision, method.casefold()], ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='verification' AND id=?", (key,)).fetchone()
            previous = json.loads(row[0]) if row else None
            if previous and previous.get("source") and (source is None or any(previous["source"][field] != source[field] for field in ("identity", "sha256", "size"))):
                raise ValueError("원본에 연결된 검증은 같은 filePath 또는 documentId로 현재 버전을 다시 확인해야 합니다.")
            if action == "reclaim":
                if not previous or type(params.get("attempt")) is not int or params["attempt"] != previous.get("attempt", 1):
                    raise ValueError("재배정할 검증의 최신 시도 번호를 확인해주세요.")
                if previous["state"] not in {"reported", "abandoned"} or previous["outcome"] == "passed":
                    raise ValueError("진행 중이거나 통과 보고된 같은 검증을 다시 배정할 수 없습니다.")
                attempt = previous.get("attempt", 1)
                if attempt >= 3:
                    raise ValueError("같은 검증의 명시적 재배정 3회 한도에 도달했습니다. 미확인 범위를 정리해주세요.")
                reason = w.text(params.get("reason"), "재배정 이유", 1000)
                history = previous.get("history", []) + [{key: value for key, value in previous.items() if key != "history"}]
                item = {**previous, "agentId": agent["id"], "messageId": message["id"], "attempt": attempt + 1, "history": history, "state": "claimed", "outcome": "unverified", "evidence": "", "limitations": "재배정 후 결과가 아직 보고되지 않았습니다.", "reclaimReason": reason, "claimedAt": time.time()}
                item.pop("reportedAt", None)
                item.pop("abandonedAt", None)
                item.pop("reportSource", None)
            elif action == "claim":
                if previous:
                    return {"claimed": False, "item": previous, "authority": "agent_report"}
                count = w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='verification' AND json_extract(data,'$.rootId')=?", (root["id"],)).fetchone()[0]
                if count >= 64:
                    raise ValueError("사용자 요청당 검증 배정 64개 한도에 도달했습니다.")
                item = {"id": key, "conversationId": conversation["id"], "rootId": root["id"], "agentId": agent["id"], "messageId": message["id"], "subject": subject, "revision": revision, "method": method, "state": "claimed", "outcome": "unverified", "evidence": "", "limitations": "아직 결과가 보고되지 않았습니다.", "authority": "agent_report", "createdAt": time.time()}
                item["attempt"] = 1
            else:
                if not previous or previous["agentId"] != agent["id"]:
                    raise ValueError("본인이 배정받은 검증만 보고할 수 있습니다.")
                if type(params.get("attempt")) is not int or params["attempt"] != previous.get("attempt", 1) or previous["state"] == "abandoned":
                    raise ValueError("종료되었거나 다른 시도로 재배정된 검증입니다. 최신 배정과 시도 번호를 확인해주세요.")
                outcome = params.get("outcome")
                if outcome not in {"passed", "failed", "unverified"}:
                    raise ValueError("검증 결과는 통과/실패/미확인으로 구분해주세요.")
                evidence = w.text(params.get("evidence"), "검증 근거", 8000)
                limitations = w.text(params.get("limitations", ""), "검증 미확인 범위", 2000, required=False)
                if previous["state"] == "reported":
                    if any(previous.get(key) != value for key, value in {"outcome": outcome, "evidence": evidence, "limitations": limitations}.items()):
                        raise ValueError("이미 보고된 검증 결과는 덮어쓸 수 없습니다. 변경된 대상/버전/방법을 별도로 배정해주세요.")
                    return {"item": previous, "authority": "agent_report"}
                item = {**previous, "state": "reported", "outcome": outcome, "evidence": evidence, "limitations": limitations, "reportedAt": time.time()}
            if source is not None:
                if action == "report":
                    item["reportSource"] = source
                else:
                    item["source"] = source
            w.put("verification", item)
        w.publish("verification", item)
        return {"claimed": action in {"claim", "reclaim"}, "item": item, "authority": "agent_report"}

    def reassign(self, params):
        w = self.workspace
        operation = "verification-reassign:" + w.text(params.get("clientOperationId"), "재배정 전송 ID", 100)
        reason = w.text(params.get("reason"), "재배정 이유", 1000)
        request = {key: params.get(key) for key in ("id", "attempt", "agentId")}
        request["reason"] = reason
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            conversation = w.get("conversation", params.get("conversationId"))
            saved = w.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", (operation,)).fetchone()
            if saved:
                message = w.get("message", saved[0])
                if message["conversationId"] != conversation["id"] or message.get("verificationRequest") != request:
                    raise ValueError("다른 재배정에 사용한 전송 ID입니다.")
                if not conversation["archived"]:
                    w.dispatch_queued(message)
                return message
            previous = w.get("verification", params.get("id"))
            root = w.get("message", previous["rootId"])
            agent = w.active_agent(params.get("agentId"))
            if previous["conversationId"] != conversation["id"] or root["conversationId"] != conversation["id"] or root["senderId"] != "user" or conversation["archived"] or agent["id"] not in conversation["members"] or root.get("cancelledAt") or root["status"] == "interrupted":
                raise ValueError("보관/중단되지 않은 원래 요청의 현재 참여자에게만 재배정할 수 있습니다.")
            if type(params.get("attempt")) is not int or params["attempt"] != previous.get("attempt", 1) or params["attempt"] >= 3 or previous["state"] not in {"reported", "abandoned"} or previous["outcome"] == "passed":
                raise ValueError("최신 실패/미확인 검증만 총 3회 시도 안에서 재배정할 수 있습니다.")
            source = previous.get("source")
            if source and source["type"] == "verification_set":
                has_files = any(item["type"] == "project_file" for item in source["items"])
                if has_files and params.get("expectedProjectRoot") != agent.get("projectRoot"):
                    raise ValueError("재배정 대상 프로젝트가 변경됐습니다.")
                current = self.source_set([item["documentId"] for item in source["items"] if item["type"] == "document"], conversation["id"], params.get("source") if has_files else None)
                if any(current[field] != source[field] for field in ("identity", "sha256", "size")):
                    raise ValueError("검증 묶음의 원본 버전이 변경됐습니다. 새 버전은 별도 요청으로 배정해주세요.")
                source = current
            if source and source["type"] in {"project_file", "project_files"}:
                current = params.get("source")
                self.validate_files(current)
                if not isinstance(current, dict) or any(current.get(key) != source[key] for key in ("type", "identity", "sha256", "size")) or type(current.get("capturedAt")) not in {int, float} or not 0 <= time.time() - current["capturedAt"] <= 60 or params.get("expectedProjectRoot") != agent.get("projectRoot"):
                    raise ValueError("재배정 대상 프로젝트 파일의 현재 해시를 확인하지 못했습니다. 새 버전은 별도 요청으로 배정해주세요.")
                source = current
            elif source and source["type"] == "document":
                document = w.documents.read_scoped(source["documentId"], conversation["id"])
                digest = hashlib.sha256(json.dumps([document["title"], document["body"]], ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
                if document["revision"] != source["documentRevision"] or digest != source["sha256"]:
                    raise ValueError("문서 버전이 변경됐습니다. 새 버전은 별도 요청으로 배정해주세요.")
                source = {**source, "capturedAt": time.time()}
            attempt = previous.get("attempt", 1) + 1
            body = "사용자가 검증을 다시 배정했습니다. 원래 요청의 금지/승인/사용자 테스트 대기를 유지하세요. 원래 사용자 지시는 workspace_history로 확인하고 검증 상세와 파일 목록은 work_checks get으로 읽으세요. 아래 대상의 배정은 이미 확보되어 있으므로 다시 claim하지 말고 실제로 허용된 범위만 수행한 뒤 같은 대상/버전/방법과 새 attempt로 보고하세요.\n" + json.dumps({"verificationId": previous["id"], "originalRequestId": root["id"], "attempt": attempt, "subject": previous["subject"], "revision": previous["revision"], "method": previous["method"], "reason": reason, "sourceType": source["type"] if source else None}, ensure_ascii=False)
            message, updated_conversation, _ = w.message_send_locked({"conversationId": conversation["id"], "clientOperationId": operation, "targets": [agent["id"]], "body": body})
            message.update(rootId=root["id"], verificationRequest=request)
            history = previous.get("history", []) + [{key: value for key, value in previous.items() if key != "history"}]
            item = {**previous, "agentId": agent["id"], "messageId": message["id"], "attempt": attempt, "history": history, "state": "claimed", "outcome": "unverified", "evidence": "", "limitations": "사용자가 재배정한 검증의 결과가 아직 보고되지 않았습니다.", "reclaimReason": reason, "claimedAt": time.time()}
            for field in ("reportedAt", "abandonedAt", "reportSource"):
                item.pop(field, None)
            if source:
                item["source"] = source
            w.put("message", message)
            w.put("verification", item)
        w.publish("message", message)
        w.publish("conversation", updated_conversation)
        w.publish("verification", item)
        w.dispatch_queued(message)
        return message

    def settle(self, params):
        w = self.workspace
        identities = params.get("messageIds")
        if not isinstance(identities, list) or len(identities) > 1000 or any(not isinstance(value, str) for value in identities):
            raise ValueError("종료한 검증 담당 작업 목록을 확인해주세요.")
        changed = []
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            rows = w.db.execute("SELECT data FROM workspace_objects WHERE kind='verification' AND json_extract(data,'$.conversationId')=? AND json_extract(data,'$.agentId')=? AND json_extract(data,'$.state')='claimed'", (params.get("conversationId"), params.get("agentId"))).fetchall()
            for row in rows:
                item = json.loads(row[0])
                if item["messageId"] not in identities:
                    continue
                message = w.get("message", item["messageId"])
                if message.get("deliveries", {}).get(item["agentId"], {}).get("status") not in {"completed", "failed", "interrupted"}:
                    continue
                item.update(state="abandoned", outcome="unverified", limitations="담당 작업이 종료되었지만 검증 결과를 보고하지 않았습니다. 통과로 간주하지 않습니다.", abandonedAt=time.time())
                w.put("verification", item)
                changed.append(item)
        for item in changed:
            w.publish("verification", item)
        return {"unverified": len(changed)}
