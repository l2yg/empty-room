import copy
import hashlib
import json
import time
import uuid
from pathlib import Path
from apps.domains.orchestration.attachments import validate_attachments
from apps.domains.orchestration.memory import ProjectMemory
from apps.domains.workspace_routines import WorkspaceRoutines
from apps.domains.workspace_skills import WorkspaceSkills
from apps.domains.workspace_deliveries import WorkspaceDeliveries
from apps.domains.workspace_skill_editor import WorkspaceSkillEditor
from apps.domains.workspace_composer_drafts import WorkspaceComposerDrafts
from apps.domains.workspace_speech_drafts import WorkspaceSpeechDrafts
from apps.domains.workspace_verifications import WorkspaceVerifications
from apps.domains.workspace_holidays import holiday_calendars
from apps.domains.workspace_proposals import WorkspaceProposals
from apps.domains.workspace_ownership import WorkspaceOwnership
from apps.domains.workspace_templates import WorkspaceTemplates
from apps.domains.workspace_documents import WorkspaceDocuments
from apps.domains.workspace_agent_lifecycle import WorkspaceAgentLifecycle
from apps.domains.workspace_file_shares import WorkspaceFileShares
from apps.domains.workspace_legacy import WorkspaceLegacy
from apps.domains.workspace_spreadsheets import WorkspaceSpreadsheets
from apps.domains.workspace_spreadsheet_drafts import WorkspaceSpreadsheetDrafts
from apps.domains.workspace_presentations import WorkspacePresentations
from apps.domains.workspace_presentation_drafts import WorkspacePresentationDrafts
from apps.domains.workspace_presentation_proposals import WorkspacePresentationProposals
from apps.domains.workspace_artifact_recovery import WorkspaceArtifactRecovery
from apps.domains.workspace_tool_files import WorkspaceToolFiles
from apps.domains.workspace_office_text import WorkspaceOfficeText
from apps.domains.workspace_office_edits import WorkspaceOfficeEdits
from apps.domains.workspace_office_drafts import WorkspaceOfficeDrafts
from apps.domains.workspace_office_proposals import WorkspaceOfficeProposals
from apps.domains.workspace_pdf_text import WorkspacePdfText
from apps.domains.workspace_external_actions import WorkspaceExternalActions
from apps.domains.workspace_teams import WorkspaceTeams


class AgentWorkspace:
    def __init__(self, db, emit):
        self.db = db
        self.db.create_function("workspace_casefold", 1, lambda value: value.casefold() if isinstance(value, str) else "")
        self.emit = emit
        self.memory = ProjectMemory(db)
        self.db.execute("CREATE TABLE IF NOT EXISTS workspace_objects (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,id))")
        self.db.execute("CREATE TABLE IF NOT EXISTS workspace_operations (id TEXT PRIMARY KEY, message_id TEXT NOT NULL)")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_message_conversation ON workspace_objects(json_extract(data,'$.conversationId'),json_extract(data,'$.createdAt')) WHERE kind='message'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_file_share_target ON workspace_objects(json_extract(data,'$.targetId'),json_extract(data,'$.fileId')) WHERE kind='file_share'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_document_share_source ON workspace_objects(json_extract(data,'$.documentId')) WHERE kind='document_share'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_document_share_history ON workspace_objects(json_extract(data,'$.documentId')) WHERE kind='document_share_audit'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_team_audit_scope ON workspace_objects(json_extract(data,'$.teamId')) WHERE kind='team_audit'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_webhook_receipt_scope ON workspace_objects(json_extract(data,'$.routineId')) WHERE kind='webhook_receipt'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_document_history_source ON workspace_objects(json_extract(data,'$.documentId')) WHERE kind='document_revision'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_file_owner_project ON workspace_objects(json_extract(data,'$.project')) WHERE kind='file_owner'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_file_owner_release ON workspace_objects(json_extract(data,'$.conversationId'),json_extract(data,'$.agentId'),json_extract(data,'$.messageId')) WHERE kind='file_owner'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_routine_run_history ON workspace_objects(json_extract(data,'$.routineId'),json_extract(data,'$.createdAt') DESC) WHERE kind='routine_run'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_proposal_status ON workspace_objects(json_extract(data,'$.status')) WHERE kind='proposal'")
        self.db.execute("CREATE INDEX IF NOT EXISTS workspace_proposal_history ON workspace_objects(COALESCE(json_extract(data,'$.resolvedAt'),json_extract(data,'$.createdAt')) DESC) WHERE kind='proposal' AND json_extract(data,'$.status') IN ('accepted','rejected')")
        self.db.commit()
        with self.db:
            self.db.execute("DELETE FROM workspace_objects WHERE kind='file_owner'")
            interrupted = self.db.execute("SELECT data FROM workspace_objects WHERE kind='message' AND json_extract(data,'$.status') IN ('queued','accepted','running','waiting') ORDER BY rowid").fetchall()
            for (data,) in interrupted:
                item = json.loads(data)
                if item.get("status") in {"queued", "accepted", "running", "waiting"}:
                    item["status"] = "interrupted"
                    item["error"] = "앱 종료로 작업이 중단되었습니다. 자동으로 재실행하지 않습니다."
                    for target in item.get("targets", []):
                        delivery = item.setdefault("deliveries", {}).get(target, {})
                        if delivery.get("status") not in {"completed", "failed", "interrupted"}:
                            item["deliveries"][target] = {**delivery, "status": "interrupted", "endedAt": time.time(), "error": item["error"]}
                    self.put("message", item)
            claimed = self.db.execute("SELECT data FROM workspace_objects WHERE kind='verification' AND json_extract(data,'$.state')='claimed' ORDER BY rowid").fetchall()
            for (data,) in claimed:
                item = json.loads(data)
                if item.get("state") == "claimed":
                    item.update(state="abandoned", outcome="unverified", limitations="앱 종료 후 미보고 검증입니다. 자동으로 재실행하거나 통과로 간주하지 않습니다.", abandonedAt=time.time())
                    self.put("verification", item)
        self.routines = WorkspaceRoutines(self)
        self.skills = WorkspaceSkills(self)
        self.skill_editor = WorkspaceSkillEditor(self)
        self.proposals = WorkspaceProposals(self)
        self.ownership = WorkspaceOwnership(self)
        self.templates = WorkspaceTemplates(self)
        self.documents = WorkspaceDocuments(self)
        self.agent_lifecycle = WorkspaceAgentLifecycle(self)
        self.file_shares = WorkspaceFileShares(self)
        self.spreadsheets = WorkspaceSpreadsheets()
        self.presentations = WorkspacePresentations()
        self.office_text = WorkspaceOfficeText()
        self.office_edits = WorkspaceOfficeEdits()
        self.pdf_text = WorkspacePdfText()
        self.external_actions = WorkspaceExternalActions(self)
        self.teams = WorkspaceTeams(self)
        self.speech_drafts = WorkspaceSpeechDrafts(self)

    def all(self, kind):
        return [json.loads(row[0]) for row in self.db.execute("SELECT data FROM workspace_objects WHERE kind=? ORDER BY rowid", (kind,))]

    def get(self, kind, identity):
        row = self.db.execute("SELECT data FROM workspace_objects WHERE kind=? AND id=?", (kind, identity)).fetchone()
        if not row:
            raise ValueError("대상을 찾을 수 없습니다.")
        return json.loads(row[0])

    def put(self, kind, item):
        self.db.execute("INSERT OR REPLACE INTO workspace_objects VALUES(?,?,?)", (kind, item["id"], json.dumps(item, ensure_ascii=False)))

    def publish(self, kind, item):
        self.emit({"type": "workspace.updated", "kind": kind, "item": copy.deepcopy(item)})

    @staticmethod
    def text(value, name, maximum=16000, required=True):
        if not isinstance(value, str) or len(value) > maximum or (required and not value.strip()):
            raise ValueError(name + " 값을 확인해주세요.")
        return value.strip()

    def snapshot(self):
        return {"agents": self.all("agent"), "conversations": self.all("conversation")}

    def runtime_source(self, params):
        identity = params.get("sourceMessageId")
        if identity is None:
            return None
        source = self.get("message", self.text(identity, "출발 메시지 ID", 240))
        conversation = self.get("conversation", params.get("conversationId"))
        agent = self.active_agent(params.get("agentId"))
        root = self.get("message", params.get("rootId"))
        self.teams.require_request(root)
        if conversation["archived"] or agent["id"] not in conversation["members"] or not agent["canCommunicate"] or root["conversationId"] != conversation["id"] or root["senderId"] != "user" or root.get("cancelledAt") or root["status"] == "interrupted" or source["conversationId"] != conversation["id"] or (source.get("rootId") or source["id"]) != root["id"] or agent["id"] not in source.get("targets", []) or source.get("cancelledAt") or source["status"] == "interrupted" or source.get("deliveries", {}).get(agent["id"], {}).get("status") not in {"accepted", "running", "waiting"}:
            raise ValueError("진행 중인 현재 담당 작업과 같은 원래 사용자 요청에서만 제안할 수 있습니다.")
        return source["id"]

    async def call(self, method, params):
        if method == "workspace.speech.draft.get":
            return self.speech_drafts.read(params)
        if method == "workspace.speech.draft.save":
            return self.speech_drafts.save(params)
        if method == "workspace.speech.draft.review":
            return self.speech_drafts.review(params)
        if method == "workspace.speech.draft.list":
            return self.speech_drafts.list(params.get("conversationId"))
        if method == "workspace.speech.draft.discard":
            return self.speech_drafts.discard(params)
        if method == "workspace.team.list":
            return self.teams.list()
        if method == "workspace.team.save":
            return self.teams.save(params)
        if method == "workspace.team.member.save":
            return self.teams.member_save(params)
        if method == "workspace.team.member.issue":
            return self.teams.issue(params)
        if method == "workspace.team.share":
            return self.teams.share(params)
        if method == "workspace.team.audit":
            return self.teams.history(params.get("teamId"))
        if method == "workspace.team.audit.page":
            return self.teams.history_page(params)
        if method == "workspace.runtime.team.remote":
            try:
                return {"ok": True, "result": self.teams.remote(params)}
            except PermissionError:
                return {"ok": False, "status": 403, "error": "접속 키·현재 역할·공유 범위를 확인해주세요."}
            except ValueError:
                return {"ok": False, "status": 409, "error": "자료/본문 버전이나 요청 상태가 변경됐습니다. 최신 내용을 확인해주세요. 전송 결과 미확인 시 같은 전송 ID를 유지하세요."}
        if method == "workspace.runtime.team.check":
            self.teams.require_request(self.get("message", params.get("rootId")))
            return {"allowed": True}
        if method == "workspace.runtime.team.upload.maintenance":
            return self.teams.uploads.maintenance(params)
        if method == "workspace.runtime.team.vault.audit":
            return self.teams.vault.record(params)
        if method == "workspace.runtime.team.vault.receipt":
            return self.teams.vault.receipt(params)
        if method == "workspace.runtime.team.vault.authorize":
            return self.teams.vault.authorize(params)
        if method == "workspace.runtime.tool.files.save":
            return WorkspaceToolFiles(self).save(params)
        if method == "workspace.tool.files.read":
            return WorkspaceToolFiles(self).read(params)
        if method == "workspace.runtime.artifact.recovery.prepare":
            return WorkspaceArtifactRecovery(self).prepare(params)
        if method == "workspace.runtime.artifact.recovery.restore":
            return WorkspaceArtifactRecovery(self).restore_record(params)
        if method == "workspace.runtime.artifact.recovery.get":
            return WorkspaceArtifactRecovery(self).read(params)
        if method == "workspace.runtime.artifact.recovery.ack":
            return WorkspaceArtifactRecovery(self).acknowledge(params)
        if method == "workspace.runtime.presentation.propose":
            return await WorkspacePresentationProposals(self).create(params)
        if method == "workspace.runtime.presentation.proposals":
            return WorkspacePresentationProposals(self).list(params)
        if method == "workspace.runtime.presentation.proposal.get":
            return WorkspacePresentationProposals(self).get(params)
        if method == "workspace.runtime.presentation.proposal.resolve":
            return WorkspacePresentationProposals(self).resolve(params)
        if method == "workspace.runtime.presentation.draft.get":
            return WorkspacePresentationDrafts(self).read(params)
        if method == "workspace.runtime.presentation.draft.list":
            return WorkspacePresentationDrafts(self).list_versions(params)
        if method == "workspace.runtime.presentation.draft.save":
            return WorkspacePresentationDrafts(self).save(params)
        if method == "workspace.runtime.presentation.read":
            return await self.presentations.call("read", params)
        if method == "workspace.runtime.presentation.export":
            return await self.presentations.call("export", params)
        if method == "workspace.runtime.presentation.review":
            return await self.presentations.call("review", params)
        if method == "workspace.migration.status":
            return self.all("migration")
        if method == "workspace.runtime.spreadsheet.read":
            return await self.spreadsheets.read(params)
        if method == "workspace.runtime.spreadsheet.model.read":
            return await self.spreadsheets.model_read(params)
        if method == "workspace.runtime.officeText.read":
            return await self.office_text.read(params)
        if method in {"workspace.runtime.officeEdit.read", "workspace.runtime.officeEdit.export", "workspace.runtime.officeEdit.review"}:
            return await self.office_edits.call(method.rsplit('.', 1)[-1], params)
        if method == "workspace.runtime.officeEdit.model.read":
            return await WorkspaceOfficeProposals(self).read_model(params)
        if method == "workspace.runtime.officeEdit.propose":
            return await WorkspaceOfficeProposals(self).create(params)
        if method == "workspace.runtime.officeEdit.proposals":
            return WorkspaceOfficeProposals(self).list(params)
        if method == "workspace.runtime.officeEdit.proposal.get":
            return WorkspaceOfficeProposals(self).get(params)
        if method == "workspace.runtime.officeEdit.proposal.resolve":
            return WorkspaceOfficeProposals(self).resolve(params)
        if method == "workspace.runtime.officeEdit.draft.get":
            return WorkspaceOfficeDrafts(self).read(params)
        if method == "workspace.runtime.officeEdit.draft.save":
            return WorkspaceOfficeDrafts(self).save(params)
        if method == "workspace.runtime.officeEdit.draft.list":
            return WorkspaceOfficeDrafts(self).list_versions(params)
        if method == "workspace.runtime.officeEdit.draft.discard":
            return WorkspaceOfficeDrafts(self).discard(params)
        if method == "workspace.runtime.pdfText.read":
            return await self.pdf_text.read(params)
        if method == "workspace.runtime.spreadsheet.export":
            return await self.spreadsheets.export(params)
        if method == "workspace.runtime.spreadsheet.draft.get":
            return WorkspaceSpreadsheetDrafts(self).read(params)
        if method == "workspace.runtime.spreadsheet.draft.save":
            return WorkspaceSpreadsheetDrafts(self).save(params)
        if method == "workspace.runtime.spreadsheet.draft.list":
            return WorkspaceSpreadsheetDrafts(self).list_versions(params)
        if method == "workspace.runtime.spreadsheet.draft.check":
            return await self.spreadsheets.check_draft(params)
        if method == "workspace.migration.sources":
            return WorkspaceLegacy(self).sources(params)
        if method == "workspace.migration.import":
            return WorkspaceLegacy(self).import_source(params)
        if method == "workspace.runtime.terminal.document":
            return WorkspaceLegacy(self).terminal_document(params)
        if method == "workspace.runtime.files.check":
            return self.ownership.check(params)
        if method == "workspace.runtime.files.list":
            return self.ownership.list(params)
        if method == "workspace.runtime.files.claim":
            return self.ownership.claim(params)
        if method == "workspace.runtime.files.release":
            return self.ownership.release(params)
        if method == "workspace.runtime.cancel":
            return self.cancel_messages(params.get("conversationId"))
        if method in {"workspace.memory.search", "workspace.memory.read", "workspace.memory.remember", "workspace.memory.forget"}:
            agent = self.get("agent", params.get("agentId"))
            root = agent.get("projectRoot")
            if not root or not Path(root).is_absolute():
                raise ValueError("에이전트의 프로젝트 폴더를 먼저 선택해주세요.")
            expected = params.get("expectedProjectRoot")
            if expected is not None and (not isinstance(expected, str) or not Path(expected).is_absolute() or self.memory.project(expected) != self.memory.project(root)):
                raise ValueError("에이전트의 프로젝트가 변경됐습니다. 메모리를 다시 열어주세요.")
            if method == "workspace.memory.search":
                return self.memory.search(root, params.get("query", ""), params.get("limit", 10))
            if method == "workspace.memory.read":
                return self.memory.read(root, params.get("key"))
            if method == "workspace.memory.remember":
                key = self.text(params.get("key"), "메모리 키", 160)
                existing = self.db.execute("SELECT kind FROM memories WHERE project=? AND key=?", (self.memory.project(root), key)).fetchone()
                if existing and existing[0] != "note":
                    raise ValueError("기존 작업 기록은 다른 키로 새 메모를 저장해주세요.")
                result = self.memory.remember(root, key, params.get("body"), "workspace:" + agent["id"])
            else:
                result = self.memory.forget(root, params.get("key"))
            self.emit({"type": "workspace.memory.changed", "agentId": agent["id"]})
            return result
        if method == "workspace.runtime.history":
            conversation = self.get("conversation", params.get("conversationId"))
            if params.get("messageId"):
                message = self.get("message", params["messageId"])
                offset = params.get("offset", 0)
                if message["conversationId"] != conversation["id"] or type(offset) is not int or not 0 <= offset <= len(message["body"]):
                    raise ValueError("현재 대화의 메시지와 읽을 위치를 확인해주세요.")
                end = offset + 4000
                return {"id": message["id"], "senderId": message["senderId"], "body": message["body"][offset:end], "nextOffset": end if end < len(message["body"]) else None, "attachments": message.get("attachments", []), "skills": message.get("skills", [])}
            before = params.get("beforeId")
            condition, values = "", [conversation["id"]]
            if before:
                boundary = self.db.execute("SELECT rowid,json_extract(data,'$.createdAt'),json_extract(data,'$.conversationId'),json_extract(data,'$.kind') FROM workspace_objects WHERE kind='message' AND id=?", (before,)).fetchone()
                if not boundary or boundary[2] != conversation["id"] or boundary[3] == "tool":
                    raise ValueError("현재 대화의 메시지를 기준으로 조회해주세요.")
                condition = " AND (json_extract(data,'$.createdAt')<? OR (json_extract(data,'$.createdAt')=? AND rowid<?))"
                values.extend([boundary[1], boundary[1], boundary[0]])
            rows = self.db.execute("SELECT data FROM workspace_objects WHERE kind='message' AND json_extract(data,'$.conversationId')=? AND COALESCE(json_extract(data,'$.kind'),'')!='tool'" + condition + " ORDER BY json_extract(data,'$.createdAt') DESC,rowid DESC LIMIT 21", values).fetchall()
            page = list(reversed([json.loads(row[0]) for row in rows[:20]]))
            return {"messages": [{**{key: item.get(key) for key in ("id", "senderId", "createdAt", "status")}, "body": item["body"][:4000], "truncated": len(item["body"]) > 4000, "attachments": [{key: file.get(key) for key in ("id", "name", "kind")} for file in item.get("attachments", [])], "skills": [{"id": skill["id"], "name": skill["name"]} for skill in item.get("skills", [])]} for item in page], "beforeId": page[0]["id"] if len(rows) > 20 else None}
        if method == "workspace.runtime.history.context":
            return self.history_context(params)
        if method == "workspace.runtime.conversation":
            return self.get("conversation", params.get("id"))
        if method == "workspace.runtime.execution.context":
            conversation = self.get("conversation", params.get("conversationId"))
            message = self.get("message", params.get("messageId"))
            if message["conversationId"] != conversation["id"]:
                raise ValueError("현재 대화의 실행 메시지가 아닙니다.")
            root = self.get("message", message["rootId"]) if message.get("rootId") else message
            if root["conversationId"] != conversation["id"] or root["senderId"] != "user":
                raise ValueError("원래 사용자 요청의 연결을 확인해주세요.")
            return {"conversation": conversation, "message": message, "root": {key: root.get(key) for key in ("id", "body", "cancelledAt", "status", "teamActor")}}
        if method == "workspace.runtime.proposal":
            return self.proposals.create(params)
        if method == "workspace.runtime.external_action":
            return self.external_actions.create(params)
        if method == "workspace.runtime.external_action.begin":
            return self.external_actions.begin(params)
        if method == "workspace.runtime.external_action.finish":
            return self.external_actions.finish(params)
        if method == "workspace.external_action.list":
            return self.external_actions.list(params)
        if method == "workspace.external_action.get":
            return self.external_actions.public(self.get("external_action", params.get("id")))
        if method == "workspace.external_action.resolve":
            return self.external_actions.resolve(params)
        if method == "workspace.runtime.library":
            return self.file_shares.runtime(params)
        if method == "workspace.proposal.list":
            return self.proposals.list(params.get("pendingOnly", False))
        if method == "workspace.proposal.page":
            return self.proposals.page(params)
        if method == "workspace.proposal.resolve":
            return self.proposals.resolve(params)
        if method == "workspace.skill.list":
            return self.all("skill")
        if method == "workspace.skill.editor.get":
            return self.skill_editor.read(params)
        if method == "workspace.skill.editor.save":
            return self.skill_editor.save(params)
        if method in {"workspace.skill.editor.history.list", "workspace.skill.editor.history.get", "workspace.skill.editor.history.delete"}:
            return self.skill_editor.history(params, method.rsplit(".", 1)[-1])
        if method == "workspace.skill.demonstration":
            return self.skills.demonstration(params)
        if method == "workspace.skill.demonstration.get":
            return self.get("skill_demonstration", params.get("id"))
        if method == "workspace.skill.demonstration.list":
            return self.skills.demonstrations()
        if method == "workspace.skill.demonstration.delete":
            return self.skills.delete_demonstration(params.get("id"))
        if method == "workspace.skill.save":
            return self.skills.save(params)
        if method == "workspace.skill.delete":
            return self.skills.delete(params.get("id"))
        if method == "workspace.routine.list":
            return self.routines.list()
        if method == "workspace.routine.history":
            return self.routines.history_page(params)
        if method == "workspace.routine.calendars":
            return holiday_calendars()
        if method == "workspace.routine.retry":
            return self.routines.retry(params)
        if method == "workspace.template.list":
            return self.all("agent_template")
        if method == "workspace.template.builtins":
            return self.templates.builtins()
        if method == "workspace.template.export":
            return self.templates.export(params.get("id"))
        if method == "workspace.template.import":
            return self.templates.import_template(params)
        if method == "workspace.document.list":
            return self.documents.list(params.get("conversationId"))
        if method == "workspace.document.page":
            return self.documents.page(params)
        if method == "workspace.document.search":
            return self.documents.search(params.get("query", ""), params.get("conversationId"), params.get("limit", 50))
        if method == "workspace.document.proposals":
            return self.documents.proposals.list(params.get("conversationId"))
        if method == "workspace.document.proposal":
            return self.get("document_proposal", params.get("id"))
        if method == "workspace.document.resolve":
            return self.documents.proposals.resolve(params)
        if method == "workspace.runtime.document":
            return self.documents.runtime(params)
        if method == "workspace.document.get":
            if params.get("conversationId"):
                return self.documents.read_scoped(params.get("id"), params["conversationId"], params.get("revision"))
            return self.documents.get(params.get("id"), params.get("revision"))
        if method == "workspace.document.shares":
            return self.documents.shares(params.get("id"))
        if method == "workspace.document.share":
            return self.documents.share(params)
        if method == "workspace.document.share-history":
            return self.documents.share_history(params.get("id"))
        if method == "workspace.document.history":
            return self.documents.history(params.get("id"))
        if method == "workspace.document.pin":
            return self.documents.pin(params.get("id"), params.get("pinned"))
        if method == "workspace.document.save":
            return self.documents.save(params)
        if method == "workspace.document.delete":
            return self.documents.delete(params.get("id"), params.get("expectedRevision"))
        if method == "workspace.template.save":
            return self.templates.save(params)
        if method == "workspace.template.delete":
            return self.templates.delete(params.get("id"), params.get("expectedUpdatedAt"))
        if method == "workspace.routine.save":
            return self.routines.save(params)
        if method == "workspace.routine.run":
            return self.routines.run(params.get("id"), params.get("operationId"))
        if method == "workspace.routine.delete":
            return self.routines.delete(params.get("id"), expected_updated_at=params.get("expectedUpdatedAt"))
        if method == "workspace.webhook.rotate":
            return self.routines.events.rotate_webhook_key(params.get("id"))
        if method == "workspace.webhook.receipts":
            return self.routines.events.receipts(params.get("id"))
        if method == "workspace.runtime.webhook.receive":
            return self.routines.events.receive_webhook(params)
        if method == "workspace.runtime.webhook.verify":
            return self.routines.events.verify_webhook_key(params)
        if method == "workspace.runtime.agent":
            return self.active_agent(params.get("id"))
        if method == "workspace.runtime.session":
            item = self.get("conversation", params.get("conversationId"))
            if params.get("agentId") not in item["members"]:
                raise ValueError("대화 참여자가 아닙니다.")
            thread_id = self.text(params.get("threadId"), "실행 스레드", 200)
            version = params.get("toolVersion", 1)
            if type(version) is not int or version < 1:
                raise ValueError("실행 도구 버전을 확인해주세요.")
            signature = params.get("toolSignature", "")
            if not isinstance(signature, str) or (signature and (len(signature) != 64 or any(character not in "0123456789abcdef" for character in signature))):
                raise ValueError("실행 도구 구성을 확인해주세요.")
            previous = item.get("threadIds", {}).get(params["agentId"])
            if previous and previous != thread_id:
                item.setdefault("threadHistory", {}).setdefault(params["agentId"], []).append(previous)
            item.setdefault("threadIds", {})[params["agentId"]] = thread_id
            item.setdefault("threadToolVersions", {})[params["agentId"]] = version
            item.setdefault("threadToolSignatures", {})[params["agentId"]] = signature
            with self.db:
                self.put("conversation", item)
            return item
        if method == "workspace.runtime.message":
            return self.runtime_message(params)
        if method == "workspace.runtime.message.receipt":
            item = self.get("message", params.get("id"))
            if item["conversationId"] != params.get("conversationId") or item["senderId"] != params.get("senderId"):
                raise ValueError("실행 기록의 원래 대화와 작성자를 확인해주세요.")
            return {"matched": bool(params.get("writeId")) and item.get("lastWriteId") == params["writeId"], "recordRevision": item.get("recordRevision", 0)}
        if method == "workspace.runtime.handoff":
            return self.runtime_handoff(params)
        if method == "workspace.runtime.artifact":
            conversation = self.get("conversation", params.get("conversationId"))
            if params.get("senderId") not in conversation["members"]:
                raise ValueError("대화 참여자의 산출물이 아닙니다.")
            identity = self.text(params.get("id"), "파일 ID", 300)
            source = params.get("attachment")
            if not isinstance(source, dict):
                raise ValueError("산출물 첨부 정보를 확인해주세요.")
            metadata = {key: source[key] for key in ("id", "path", "name", "kind", "size", "characters") if key in source}
            with self.db:
                if not self.db.in_transaction:
                    self.db.execute("BEGIN IMMEDIATE")
                row = self.db.execute("SELECT data FROM workspace_objects WHERE kind='artifact' AND id=?", (identity,)).fetchone()
                if row:
                    existing = json.loads(row[0])
                    if existing.get("conversationId") != conversation["id"] or existing.get("senderId") != params["senderId"] or existing.get("attachment") != metadata:
                        raise ValueError("같은 산출물 ID에 다른 대화·작성자·첨부를 저장할 수 없습니다. 기존 기록은 유지합니다.")
                    return existing
                attachment = validate_attachments([source])[0]
                item = {"id": identity, "conversationId": conversation["id"], "senderId": params["senderId"], "attachment": attachment, "createdAt": time.time()}
                self.put("artifact", item)
            self.publish("artifact", item)
            return item
        if method == "workspace.runtime.delivery":
            return WorkspaceDeliveries(self).update(params)
        if method == "workspace.runtime.delivery.claim":
            return WorkspaceDeliveries(self).claim(params)
        if method == "workspace.snapshot":
            return self.snapshot()
        if method == "workspace.agent.save":
            return self.agent_save(params)
        if method == "workspace.agent.delete":
            return self.agent_lifecycle.delete(params)
        if method == "workspace.agent.restore":
            return self.agent_lifecycle.restore(params)
        if method == "workspace.conversation.create":
            return self.conversation_create(params)
        if method == "workspace.conversation.get":
            conversation = self.get("conversation", params.get("id"))
            rows = self.db.execute("SELECT data FROM workspace_objects WHERE kind='message' AND json_extract(data,'$.conversationId')=? ORDER BY json_extract(data,'$.createdAt'),rowid", (conversation["id"],))
            return {**conversation, "messages": [json.loads(row[0]) for row in rows]}
        if method == "workspace.conversation.page":
            return self.conversation_page(params)
        if method == "workspace.conversation.update":
            return self.conversation_update(params)
        if method == "workspace.message.send":
            return self.message_send(params)
        if method == "workspace.message.retry":
            return self.message_retry(params)
        if method == "workspace.message.receipt":
            return self.message_receipt(params)
        if method == "workspace.composer.get":
            return WorkspaceComposerDrafts(self).read(params)
        if method == "workspace.composer.save":
            return WorkspaceComposerDrafts(self).save(params)
        if method == "workspace.runtime.composer.inspect":
            return WorkspaceComposerDrafts(self).inspect(params)
        if method == "workspace.runtime.verification":
            return WorkspaceVerifications(self).dispatch(params)
        if method == "workspace.runtime.verification.settle":
            return WorkspaceVerifications(self).settle(params)
        if method == "workspace.verification.list":
            return WorkspaceVerifications(self).list(params)
        if method == "workspace.verification.get":
            return WorkspaceVerifications(self).read(params)
        if method == "workspace.runtime.verification.reassign":
            return WorkspaceVerifications(self).reassign(params)
        if method == "workspace.message.react":
            return self.message_react(params)
        if method == "workspace.search":
            query = self.text(params.get("query"), "검색어", 200).casefold()
            agents = self.db.execute("SELECT data FROM workspace_objects WHERE kind='agent' AND instr(workspace_casefold(json_extract(data,'$.name')||' '||json_extract(data,'$.instructions')),?)>0 ORDER BY rowid", (query,)).fetchall()
            files = self.db.execute("SELECT data FROM workspace_objects WHERE kind='artifact' AND instr(workspace_casefold(json_extract(data,'$.attachment.name')),?)>0 ORDER BY json_extract(data,'$.createdAt') DESC,rowid LIMIT 100", (query,)).fetchall()
            return {"agents": [item for item in (json.loads(row[0]) for row in agents) if not item.get("deletedAt")],
                    "messages": self.search_messages(query),
                      "files": [json.loads(row[0]) for row in files],
                      "documents": self.documents.search(query, limit=20)}
        if method == "workspace.library":
            return self.library(params.get("conversationId"))
        if method == "workspace.library.page":
            return self.library_page(params)
        if method == "workspace.library.shares":
            return self.file_shares.list(params.get("id"))
        if method == "workspace.library.share":
            return self.file_shares.change(params)
        if method == "workspace.library.share-history":
            return self.file_shares.history(params.get("id"))
        if method == "workspace.library.pin":
            if type(params.get("pinned")) is not bool:
                raise ValueError("파일 고정 여부는 참/거짓이어야 합니다.")
            identity = self.text(params.get("id"), "파일 ID", 600)
            source = self.library_item(identity)
            if not source:
                raise ValueError("보관함에서 파일을 찾을 수 없습니다.")
            item = {"id": identity, "conversationId": source["conversationId"], "pinned": params["pinned"], "updatedAt": time.time()}
            with self.db:
                if item["pinned"]:
                    self.put("library_pin", item)
                else:
                    self.db.execute("DELETE FROM workspace_objects WHERE kind='library_pin' AND id=?", (identity,))
            self.publish("library_pin", item)
            return item
        raise ValueError("허용되지 않은 워크스페이스 요청입니다.")

    def history_context(self, params):
        conversation = self.get("conversation", params.get("conversationId"))
        rows = self.db.execute("SELECT data FROM workspace_objects WHERE kind='message' AND json_extract(data,'$.conversationId')=? AND id!=? AND COALESCE(json_extract(data,'$.kind'),'')!='tool' ORDER BY json_extract(data,'$.createdAt') DESC,rowid DESC LIMIT 1001", (conversation["id"], params.get("excludeId") or ""))
        parts, remaining, truncated = [], 32000, False
        for row in rows:
            if len(parts) == 1000:
                truncated = True
                break
            item = json.loads(row[0])
            entry = {"senderId": item["senderId"], "body": item["body"]}
            if "attachments" in item:
                entry["attachments"] = [{key: file.get(key) for key in ("name", "path", "kind")} for file in item["attachments"]]
            if "skills" in item:
                entry["skills"] = [skill["name"] for skill in item["skills"]]
            text = json.dumps(entry, ensure_ascii=False, separators=(",", ":"))
            if len(text) > remaining:
                parts.append(text[-remaining:] if remaining else "")
                truncated = True
                break
            parts.append(text)
            remaining -= len(text) + 1
            if remaining <= 0:
                truncated = rows.fetchone() is not None
                break
        return {"text": "\n".join(reversed(parts)), "truncated": truncated, "limit": 32000}

    def conversation_page(self, params):
        conversation = self.get("conversation", params.get("id"))
        before, anchor = params.get("beforeId"), params.get("anchorId")
        if before is not None and anchor is not None:
            raise ValueError("이전 기록과 이동 위치를 동시에 지정하지 마세요.")
        boundary = before if before is not None else anchor
        values = [conversation["id"]]
        condition = ""
        if boundary is not None:
            identity = self.text(boundary, "메시지 조회 위치", 240)
            row = self.db.execute("SELECT rowid,json_extract(data,'$.createdAt'),json_extract(data,'$.conversationId') FROM workspace_objects WHERE kind='message' AND id=?", (identity,)).fetchone()
            if not row or row[2] != conversation["id"]:
                raise ValueError("이 대화에 속한 메시지 조회 위치를 확인해주세요.")
            condition = " AND (json_extract(data,'$.createdAt')<? OR (json_extract(data,'$.createdAt')=? AND rowid" + ("<" if before is not None else "<=") + "?))"
            values.extend([row[1], row[1], row[0]])
        rows = self.db.execute("SELECT data FROM workspace_objects WHERE kind='message' AND json_extract(data,'$.conversationId')=?" + condition + " ORDER BY json_extract(data,'$.createdAt') DESC,rowid DESC LIMIT 101", values).fetchall()
        messages = [json.loads(row[0]) for row in rows[:100]]
        return {**conversation, "messages": list(reversed(messages)), "previousCursor": messages[-1]["id"] if len(rows) > 100 else None, "anchorId": anchor}

    def search_messages(self, query):
        rows = self.db.execute("SELECT m.data FROM workspace_objects m WHERE m.kind='message' AND (instr(workspace_casefold(json_extract(m.data,'$.body')),?)>0 OR EXISTS (SELECT 1 FROM json_each(m.data,'$.attachments') a WHERE instr(workspace_casefold(json_extract(a.value,'$.name')),?)>0)) ORDER BY json_extract(m.data,'$.createdAt') DESC,m.rowid LIMIT 100", (query, query)).fetchall()
        return [json.loads(row[0]) for row in rows]

    def library_item(self, identity):
        if not isinstance(identity, str) or not identity or len(identity) > 600:
            return None
        row = self.db.execute("SELECT data FROM workspace_objects WHERE kind='artifact' AND id=?", (identity,)).fetchone()
        if row:
            item = json.loads(row[0])
        else:
            if not identity.startswith("attachment:"):
                return None
            suffix = identity[len("attachment:"):]
            candidates = [suffix[:position] for position, char in enumerate(suffix) if char == ":"]
            if not candidates:
                return None
            placeholders = ",".join("?" for _ in candidates)
            row = self.db.execute("SELECT json_extract(m.data,'$.conversationId'),json_extract(m.data,'$.senderId'),json_extract(m.data,'$.createdAt'),a.value FROM workspace_objects m,json_each(m.data,'$.attachments') a WHERE m.kind='message' AND m.id IN (" + placeholders + ") AND 'attachment:'||m.id||':'||json_extract(a.value,'$.id')=? ORDER BY m.rowid,a.key LIMIT 1", (*candidates, identity)).fetchone()
            if not row:
                return None
            item = {"id": identity, "conversationId": row[0], "senderId": row[1], "createdAt": row[2], "attachment": json.loads(row[3])}
        pin = self.db.execute("SELECT json_extract(data,'$.updatedAt') FROM workspace_objects WHERE kind='library_pin' AND id=?", (identity,)).fetchone()
        return {**item, "readOnlyShared": False, "pinned": pin is not None, "pinnedAt": pin[0] if pin else None}

    def library_query(self, conversation_id=None, pinned_only=False):
        chat = self.get("conversation", conversation_id) if conversation_id is not None else None
        if type(pinned_only) is not bool:
            raise ValueError("고정 파일 조회 여부를 확인해주세요.")
        query = """WITH sources AS (
            SELECT id,data,json_extract(data,'$.conversationId') AS conversation_id,
                json_extract(data,'$.attachment.id') AS attachment_id,json_extract(data,'$.createdAt') AS created_at,
                0 AS source_kind,rowid AS source_row,0 AS source_part
            FROM workspace_objects WHERE kind='artifact'
            UNION ALL
            SELECT 'attachment:'||m.id||':'||json_extract(a.value,'$.id'),
                json_object('id','attachment:'||m.id||':'||json_extract(a.value,'$.id'),
                    'conversationId',json_extract(m.data,'$.conversationId'),'senderId',json_extract(m.data,'$.senderId'),
                    'attachment',json(a.value),'createdAt',json_extract(m.data,'$.createdAt')),
                json_extract(m.data,'$.conversationId'),json_extract(a.value,'$.id'),json_extract(m.data,'$.createdAt'),1,m.rowid,a.key
            FROM workspace_objects m,json_each(m.data,'$.attachments') a WHERE m.kind='message'
        ), ranked AS (
            SELECT s.*,p.id AS pin_id,json_extract(p.data,'$.updatedAt') AS pinned_at,
                row_number() OVER (ORDER BY (p.id IS NOT NULL) DESC,COALESCE(json_extract(p.data,'$.updatedAt'),0) DESC,
                    s.created_at DESC,s.source_kind,s.source_row,s.source_part) AS position
            FROM sources s LEFT JOIN workspace_objects p ON p.kind='library_pin' AND p.id=s.id
            WHERE (?=0 OR p.id IS NOT NULL) AND (? IS NULL OR s.conversation_id=? OR (?=1 AND EXISTS (
                SELECT 1 FROM workspace_objects f JOIN workspace_objects c ON c.kind='conversation' AND c.id=s.conversation_id
                WHERE f.kind='file_share' AND json_extract(f.data,'$.targetId')=? AND json_extract(f.data,'$.fileId')=s.id
                    AND json_extract(f.data,'$.conversationId')=s.conversation_id
                    AND json_extract(f.data,'$.attachmentId')=s.attachment_id AND json_extract(c.data,'$.archived')=0
            )))
        ) """
        values = [int(pinned_only), conversation_id, conversation_id, int(bool(chat and not chat["archived"])), conversation_id]
        return query, values

    def library_search(self, conversation_id, text):
        query, values = self.library_query(conversation_id)
        rows = self.db.execute(query + "SELECT id,conversation_id,json_extract(data,'$.attachment.name'),json_extract(data,'$.attachment.kind'),json_extract(data,'$.attachment.size') FROM ranked ORDER BY position", values)
        result = []
        try:
            for identity, chat_id, name, kind, size in rows:
                if text in name.casefold():
                    if len(result) == 20:
                        return {"files": result, "truncated": True}
                    result.append({"id": identity, "name": name, "kind": kind, "size": size, "readOnlyShared": chat_id != conversation_id})
        finally:
            rows.close()
        return {"files": result, "truncated": False}

    def library_page(self, params):
        conversation_id = params.get("conversationId")
        cursor = params.get("cursor")
        if cursor is not None and (not isinstance(cursor, dict) or set(cursor) != {"id", "kind", "row", "part"} or not isinstance(cursor["id"], str) or not 1 <= len(cursor["id"]) <= 600 or type(cursor["kind"]) is not int or cursor["kind"] not in {0, 1} or type(cursor["row"]) is not int or not 0 < cursor["row"] <= 2**63 - 1 or type(cursor["part"]) is not int or not 0 <= cursor["part"] <= 2**63 - 1):
            raise ValueError("보관함의 다음 조회 위치를 확인해주세요.")
        query, values = self.library_query(conversation_id, params.get("pinnedOnly", False))
        if cursor is None:
            boundary = "SELECT 0 AS position"
        else:
            boundary = "SELECT COALESCE((SELECT position FROM ranked WHERE id=? AND source_kind=? AND source_row=? AND source_part=?),-1) AS position"
            values.extend((cursor["id"], cursor["kind"], cursor["row"], cursor["part"]))
        rows = self.db.execute(query + ", boundary AS (" + boundary + ") SELECT r.data,r.pin_id,r.pinned_at,r.id,r.source_kind,r.source_row,r.source_part,b.position FROM boundary b LEFT JOIN ranked r ON b.position>=0 AND r.position>b.position ORDER BY r.position LIMIT 51", values).fetchall()
        if rows and rows[0][7] < 0:
            raise ValueError("보관함 목록이나 공유 범위가 바뀌었습니다. 새로고침 후 다시 조회해주세요.")
        rows = [row for row in rows if row[0] is not None]
        items = []
        for row in rows[:50]:
            item = json.loads(row[0])
            items.append({**item, "readOnlyShared": bool(conversation_id and item["conversationId"] != conversation_id), "pinned": row[1] is not None, "pinnedAt": row[2]})
        last = rows[49] if len(rows) > 50 else None
        return {"items": items, "nextCursor": {"id": last[3], "kind": last[4], "row": last[5], "part": last[6]} if last else None}

    def library(self, conversation_id=None):
        query, values = self.library_query(conversation_id)
        rows = self.db.execute(query + "SELECT data,pin_id,pinned_at FROM ranked ORDER BY position", values)
        result = []
        try:
            for data, pin_id, pinned_at in rows:
                item = json.loads(data)
                result.append({**item, "readOnlyShared": bool(conversation_id and item["conversationId"] != conversation_id), "pinned": pin_id is not None, "pinnedAt": pinned_at})
        finally:
            rows.close()
        return result

    def runtime_message(self, params):
        with self.db:
            if not self.db.in_transaction:
                self.db.execute("BEGIN IMMEDIATE")
            conversation = self.get("conversation", params.get("conversationId"))
            sender = params.get("senderId")
            if sender not in conversation["members"]:
                raise ValueError("현재 대화 참여자만 응답을 저장할 수 있습니다.")
            identity = self.text(params.get("id"), "메시지 ID", 240)
            row = self.db.execute("SELECT data FROM workspace_objects WHERE kind='message' AND id=?", (identity,)).fetchone()
            previous = json.loads(row[0]) if row else None
            if previous and (previous["conversationId"] != conversation["id"] or previous["senderId"] != sender):
                raise ValueError("다른 메시지를 덮어쓸 수 없습니다.")
            status = params.get("status", "running")
            if status not in {"running", "completed", "failed", "interrupted", "waiting"}:
                raise ValueError("응답 상태를 확인해주세요.")
            revision = previous.get("recordRevision", 0) if previous else 0
            if type(revision) is not int or not 0 <= revision < 9007199254740991:
                raise ValueError("실행 기록의 저장 버전을 확인할 수 없습니다.")
            write_id, expected = params.get("writeId"), params.get("expectedRevision")
            digest = None
            if write_id is not None or expected is not None:
                if not isinstance(write_id, str) or len(write_id) != 32 or any(char not in "0123456789abcdef" for char in write_id) or type(expected) is not int or not 0 <= expected <= 9007199254740991:
                    raise ValueError("실행 기록의 저장 요청 ID와 기준 버전을 확인해주세요.")
                payload = {key: params.get(key) for key in ("body", "status", "kind", "details")}
                encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True, allow_nan=False).encode("utf-8")
                if len(encoded) > 1024 * 1024:
                    raise ValueError("실행 기록 저장 요청이 너무 큽니다.")
                digest = hashlib.sha256(encoded).hexdigest()
                if previous and previous.get("lastWriteId") == write_id:
                    if previous.get("lastWriteDigest") != digest:
                        raise ValueError("같은 실행 기록 저장 요청의 내용을 바꿀 수 없습니다.")
                    return previous
                if expected != revision:
                    raise ValueError("실행 기록이 다른 저장으로 변경됐습니다. 오래된 본문으로 덮어쓰지 않습니다.")
            if previous and previous.get("status") in {"completed", "failed", "interrupted"} and previous["status"] != status:
                return previous
            item = previous or {"id": identity, "conversationId": conversation["id"], "senderId": sender, "createdAt": time.time(), "reactions": {}}
            item.update(body=self.text(params.get("body", ""), "응답", 200000, False), status=status,
                        kind=params.get("kind", "message"), updatedAt=time.time())
            if params.get("details") is not None:
                details = copy.deepcopy(params["details"])
                if not isinstance(details, dict) or len(json.dumps(details, ensure_ascii=False)) > 32000:
                    raise ValueError("실행 기록 크기를 확인해주세요.")
                item["details"] = details
            conversation["updatedAt"] = max(conversation["updatedAt"], item["updatedAt"])
            if not previous:
                conversation["unread"] += 1
            if item["kind"] == "tool":
                details = item.setdefault("details", {})
                pending = self.db.execute("SELECT json_extract(data,'$.id'),json_extract(data,'$.conversationId'),json_extract(data,'$.senderId'),json_type(data,'$.pending'),json_array_length(data,'$.pending'),json_type(data,'$.references'),json_array_length(data,'$.references') FROM workspace_objects WHERE kind='artifact_recovery' AND id=?", (identity,)).fetchone()
                if pending:
                    if pending[0] != identity or pending[1] != conversation["id"] or pending[2] != sender or pending[3] != "array" or type(pending[4]) is not int or pending[5] != "array" or type(pending[6]) is not int or not 0 <= pending[4] <= pending[6] <= 1000:
                        raise ValueError("보관 대기 목록과 실행 기록의 연결을 확인할 수 없습니다.")
                    details["pendingArtifactCount"] = pending[4]
                    details.pop("pendingArtifacts", None)
                    counts = details.setdefault("resultFiles", {})
                    if not isinstance(counts, dict) or any(type(counts.get(key, 0)) is not int or counts.get(key, 0) < 0 for key in ("saved", "failed")):
                        raise ValueError("산출물 보관 결과 개수를 확인할 수 없습니다.")
                    requested = counts.get("requested", pending[6])
                    if type(requested) is not int or requested < pending[6]:
                        raise ValueError("산출물 보관 시도 개수를 확인할 수 없습니다.")
                    counts["saved"] = max(min(requested, counts.get("saved", 0)), pending[6] - pending[4])
                    counts["failed"] = min(counts.get("failed", 0), requested - counts["saved"])
                manifest = self.db.execute("SELECT json_extract(data,'$.id'),json_extract(data,'$.conversationId'),json_extract(data,'$.senderId'),json_extract(data,'$.revision'),json_type(data,'$.files'),json_array_length(data,'$.files') FROM workspace_objects WHERE kind='tool_file_manifest' AND id=?", (identity,)).fetchone()
                if manifest:
                    if manifest[0] != identity or manifest[1] != conversation["id"] or manifest[2] != sender or details.get("type") != "fileChange" or not isinstance(manifest[3], str) or len(manifest[3]) != 64 or any(char not in "0123456789abcdef" for char in manifest[3]) or manifest[4] != "array" or type(manifest[5]) is not int or not 0 <= manifest[5] <= 10000:
                        raise ValueError("전체 파일 목록과 실행 기록의 연결을 확인할 수 없습니다.")
                    details.update(fileListAvailable=True, fileListRevision=manifest[3], fileListTotal=manifest[5])
                    details.pop("fileListError", None)
                if len(json.dumps(details, ensure_ascii=False)) > 32000:
                    raise ValueError("보관 정보가 합쳐진 실행 기록의 크기를 확인해주세요.")
            item["recordRevision"] = revision + 1
            if write_id is not None:
                item.update(lastWriteId=write_id, lastWriteDigest=digest)
            else:
                item.pop("lastWriteId", None)
                item.pop("lastWriteDigest", None)
            self.put("message", item)
            self.put("conversation", conversation)
        self.publish("message", item)
        if not previous or status != "running":
            self.publish("conversation", conversation)
        return item

    def runtime_handoff(self, params):
        with self.db:
            if not self.db.in_transaction:
                self.db.execute("BEGIN IMMEDIATE")
            item, created = self.handoff_locked(params)
        if created:
            self.publish("message", item)
        self.dispatch_queued(item)
        return item

    def dispatch_queued(self, item):
        if item.get("cancelledAt") or item.get("status") == "interrupted":
            return
        targets = [target for target in item.get("targets", []) if item.get("deliveries", {}).get(target, {}).get("status", "queued") == "queued"]
        if targets:
            message = copy.deepcopy(item)
            message["targets"] = targets
            self.emit({"type": "workspace.execute", "message": message})

    def handoff_locked(self, params):
        conversation = self.get("conversation", params.get("conversationId"))
        sender, target = params.get("senderId"), params.get("targetId")
        if conversation["archived"] or sender not in conversation["members"] or target not in conversation["members"] or sender == target:
            raise ValueError("현재 대화의 다른 참여자에게만 인계할 수 있습니다.")
        self.active_agent(sender)
        self.active_agent(target)
        root = self.get("message", params.get("rootId"))
        if root.get("cancelledAt") or root["status"] == "interrupted":
            raise ValueError("중단한 요청에는 새 작업을 인계할 수 없습니다.")
        if root["conversationId"] != conversation["id"] or root["senderId"] != "user":
            raise ValueError("사용자 요청에 연결된 인계가 아닙니다.")
        operation_id = self.text(params.get("operationId"), "인계 ID", 200)
        body = self.text(params.get("body"), "인계 메시지")
        source_id = params.get("sourceMessageId")
        completed_source = params.get("completedSource", False)
        if type(completed_source) is not bool or completed_source and source_id is None:
            raise ValueError("결과 반환의 출발 작업을 확인해주세요.")
        if source_id is not None:
            source_id = self.text(source_id, "인계 출발 메시지 ID", 240)
        operation = "handoff:v2:" + hashlib.sha256(json.dumps([conversation["id"], sender, root["id"], operation_id], ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
        previous = self.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", (operation,)).fetchone()
        if not previous:
            legacy = "handoff:" + conversation["id"] + ":" + sender + ":" + operation_id
            row = self.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", (legacy,)).fetchone()
            if row and self.get("message", row[0]).get("rootId") == root["id"]:
                previous = row
        if previous:
            item = self.get("message", previous[0])
            if item.get("conversationId") != conversation["id"] or item.get("senderId") != sender or item.get("rootId") != root["id"] or item.get("targets") != [target] or item.get("body") != body:
                raise ValueError("같은 인계 ID로 대상이나 내용을 바꿀 수 없습니다. 기존 기록은 유지합니다.")
            if item.get("sourceMessageId") is not None and (item["sourceMessageId"] != source_id or item.get("completedSource", False) != completed_source):
                raise ValueError("같은 인계 ID의 출발 작업을 바꿀 수 없습니다.")
            return item, False
        semantic_operation = None
        if source_id is not None:
            source = self.get("message", source_id)
            state = source.get("deliveries", {}).get(sender, {}).get("status")
            allowed = {"completed"} if completed_source else {"accepted", "running", "waiting"}
            if source["conversationId"] != conversation["id"] or (source.get("rootId") or source["id"]) != root["id"] or sender not in source.get("targets", []) or source.get("cancelledAt") or source.get("status") == "interrupted" or state not in allowed:
                raise ValueError("현재 담당 작업에서만 같은 사용자 요청의 후속 인계를 만들 수 있습니다.")
            if completed_source and target != conversation["resultOwnerId"]:
                raise ValueError("완료한 담당 작업의 결과는 현재 결과 책임자에게만 반환할 수 있습니다.")
            semantic_operation = "handoff:source:v1:" + hashlib.sha256(json.dumps([conversation["id"], sender, root["id"], source_id, completed_source, target, body], ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
            same = self.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", (semantic_operation,)).fetchone()
            if same:
                item = self.get("message", same[0])
                if item.get("conversationId") != conversation["id"] or item.get("senderId") != sender or item.get("rootId") != root["id"] or item.get("sourceMessageId") != source_id or item.get("completedSource", False) != completed_source or item.get("targets") != [target] or item.get("body") != body:
                    raise ValueError("기존 인계와 출발 작업 연결을 확인할 수 없습니다. 기존 기록은 유지합니다.")
                self.db.execute("INSERT INTO workspace_operations VALUES(?,?)", (operation, item["id"]))
                return item, False
        count = self.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='message' AND json_extract(data,'$.conversationId')=? AND json_extract(data,'$.rootId')=? AND json_extract(data,'$.senderId')!='user'", (conversation["id"], root["id"])).fetchone()[0]
        if count >= 24:
            raise ValueError("사용자 요청당 24회 인계 한도에 도달했습니다. 결과를 정리하세요.")
        item = {"id": uuid.uuid4().hex, "conversationId": conversation["id"], "senderId": sender,
                "body": body, "targets": [target], "rootId": root["id"],
                "kind": "handoff", "status": "queued", "reactions": {}, "createdAt": time.time()}
        if source_id is not None:
            item.update(sourceMessageId=source_id, completedSource=completed_source)
        self.put("message", item)
        self.db.execute("INSERT INTO workspace_operations VALUES(?,?)", (operation, item["id"]))
        if semantic_operation is not None:
            self.db.execute("INSERT INTO workspace_operations VALUES(?,?)", (semantic_operation, item["id"]))
        return item, True

    def agent_save(self, params):
        with self.db:
            if not self.db.in_transaction:
                self.db.execute("BEGIN IMMEDIATE")
            item = self.agent_save_locked(params)
        self.publish("agent", item)
        return item

    def agent_save_locked(self, params):
        existing = self.active_agent(params["id"]) if params.get("id") else None
        item = existing or {"id": uuid.uuid4().hex, "createdAt": time.time(), "pinned": False, "hidden": False}
        for key in ("pinned", "hidden"):
            if key in params and type(params[key]) is not bool:
                raise ValueError(key + " 값은 참/거짓이어야 합니다.")
        if params.get("canCommunicate") is False and any(chat["resultOwnerId"] == item["id"] and not chat["archived"] for chat in self.all("conversation")):
            raise ValueError("진행 가능한 대화의 결과 담당자는 사용자 소통 권한을 유지해야 합니다.")
        item.update(self.agent_settings(params, item), pinned=params.get("pinned", item["pinned"]), hidden=params.get("hidden", item["hidden"]), updatedAt=time.time())
        if "provider" in params and item.get("legacy"):
            item["legacy"].pop("providerUnconfirmed", None)
        self.put("agent", item)
        return item

    def agent_settings(self, params, existing=None):
        item = existing or {}
        for key in ("canCommunicate", "requestPermissions", "shellTools"):
            if key in params and type(params[key]) is not bool:
                raise ValueError(key + " 값은 참/거짓이어야 합니다.")
        provider = params.get("provider", item.get("provider", "codex"))
        if provider not in {"codex", "claude", "gemini"}:
            raise ValueError("지원하지 않는 제공자입니다.")
        if provider != "codex" and params.get("requestPermissions", item.get("requestPermissions", False)):
            raise ValueError("추가 권한 요청 도구는 Codex에서만 지원합니다.")
        return dict(name=self.text(params.get("name", item.get("name")), "이름", 80),
                    instructions=self.text(params.get("instructions", item.get("instructions", "")), "역할 지시", required=False),
                    provider=provider, model=self.text(params.get("model", item.get("model", "")), "모델", 200, False),
                    effort=self.text(params.get("effort", item.get("effort", "")), "추론 강도", 64, False),
                    projectRoot=self.text(params.get("projectRoot", item.get("projectRoot", "")), "프로젝트", 4096, False),
                    canCommunicate=params.get("canCommunicate", item.get("canCommunicate", True)),
                    requestPermissions=params.get("requestPermissions", item.get("requestPermissions", False)),
                    shellTools=params.get("shellTools", item.get("shellTools", True)))

    def active_agent(self, identity):
        agent = self.get("agent", identity)
        if agent.get("deletedAt"):
            raise ValueError("삭제한 에이전트입니다. 관리에서 다시 사용으로 복원해주세요.")
        return agent

    def conversation_create(self, params):
        with self.db:
            if not self.db.in_transaction:
                self.db.execute("BEGIN IMMEDIATE")
            item, created = self.conversation_create_locked(params)
        if created:
            self.publish("conversation", item)
        return item

    def conversation_create_locked(self, params):
        members = params.get("members")
        if not isinstance(members, list) or not 1 <= len(members) <= 6 or any(not isinstance(member, str) for member in members) or len(set(members)) != len(members):
            raise ValueError("대화에는 서로 다른 에이전트 1~6명이 필요합니다.")
        agents = [self.active_agent(member) for member in members]
        owner = params.get("resultOwnerId", members[0])
        if owner not in members or not next(agent for agent in agents if agent["id"] == owner)["canCommunicate"]:
            raise ValueError("결과 책임자는 사용자와 소통할 수 있는 대화 참여자여야 합니다.")
        if len(members) == 1:
            # 저장 시각이 같으면 마지막으로 복원하거나 읽은 대화를 우선한다.
            existing = next(iter(sorted([item for item in reversed(self.all("conversation")) if item["members"] == members and not item["archived"]], key=lambda item: item["updatedAt"], reverse=True)), None)
            if existing:
                return existing, False
        title = params.get("title") or ", ".join(agent["name"] for agent in agents)
        item = {"id": uuid.uuid4().hex, "title": self.text(title, "대화 이름", 200), "members": members,
                "resultOwnerId": owner, "kind": "direct" if len(members) == 1 else "group", "archived": False,
                "pinned": False, "unread": 0, "createdAt": time.time(), "updatedAt": time.time()}
        self.put("conversation", item)
        return item, True

    def conversation_update(self, params):
        with self.db:
            if not self.db.in_transaction:
                self.db.execute("BEGIN IMMEDIATE")
            item = self.conversation_update_locked(params)
        self.publish("conversation", item)
        return item

    def conversation_update_locked(self, params):
        item = self.get("conversation", params.get("id"))
        if params.get("archived") is False:
            for member in item["members"]:
                self.active_agent(member)
        if params.get("archived") is False and not self.get("agent", item["resultOwnerId"])["canCommunicate"]:
            raise ValueError("결과 담당자의 사용자 소통 권한을 켠 뒤 대화를 복원해주세요.")
        for key in ("archived", "pinned"):
            if key in params:
                if type(params[key]) is not bool:
                    raise ValueError(key + " 값은 참/거짓이어야 합니다.")
                item[key] = params[key]
        if "title" in params:
            item["title"] = self.text(params["title"], "대화 이름", 200)
        if params.get("markRead") is True:
            item["unread"] = 0
        item["updatedAt"] = time.time()
        self.put("conversation", item)
        return item

    def message_retry(self, params):
        source = self.get("message", params.get("id"))
        if source.get("verificationRequest"):
            raise ValueError("검증 재배정 메시지는 검증 상세에서 최신 시도와 원본 버전을 확인한 뒤 다시 배정해주세요.")
        if source["senderId"] != "user" or not source.get("targets"):
            raise ValueError("사용자가 보낸 요청만 다시 시도할 수 있습니다.")
        operation = self.text(params.get("clientOperationId"), "전송 ID", 160)
        previous = self.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", (operation,)).fetchone()
        if previous:
            item = self.get("message", previous[0])
            if item.get("retryOf") != source["id"]:
                raise ValueError("다른 요청에 사용한 재시도 ID입니다.")
            if not self.get("conversation", item["conversationId"])["archived"]:
                self.dispatch_queued(item)
            return item
        targets = [target for target in source["targets"] if source.get("deliveries", {}).get(target, {}).get("status") in {"failed", "interrupted"}]
        if not targets:
            raise ValueError("실패하거나 중단된 대상이 없습니다.")
        return self.message_send({"conversationId": source["conversationId"], "clientOperationId": operation,
                                  "body": source["body"], "targets": targets, "attachments": source.get("attachments", []),
                                  "skillIds": [skill["id"] for skill in source.get("skills", [])], "skillInputs": {skill["id"]: skill.get("inputValues", {}) for skill in source.get("skills", [])}, "replyTo": source.get("replyTo"), **({"demonstrationId": source["demonstrationId"]} if source.get("demonstrationId") else {})}, retry_of=source["id"])

    def message_receipt(self, params):
        conversation = self.get("conversation", params.get("conversationId"))
        operation = self.text(params.get("clientOperationId"), "전송 ID", 160)
        if type(params.get("resume", False)) is not bool:
            raise ValueError("대기 대상 재통지 여부를 확인해주세요.")
        row = self.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", (operation,)).fetchone()
        if not row:
            return None
        item = self.get("message", row[0])
        if item.get("conversationId") != conversation["id"] or item.get("senderId") != "user":
            raise ValueError("다른 대화에 사용한 전송 ID입니다.")
        if params.get("resume") and not conversation["archived"]:
            self.dispatch_queued(item)
        return item

    def message_send(self, params, retry_of=None):
        with self.db:
            if not self.db.in_transaction:
                self.db.execute("BEGIN IMMEDIATE")
            item, conversation, created = self.message_send_locked(params, retry_of)
        if created:
            self.publish("message", item)
            self.publish("conversation", conversation)
        self.dispatch_queued(item)
        return item

    def message_send_locked(self, params, retry_of=None):
        conversation = self.get("conversation", params.get("conversationId"))
        if conversation["archived"]:
            raise ValueError("보관된 대화에는 메시지를 보낼 수 없습니다.")
        operation = self.text(params.get("clientOperationId"), "전송 ID", 160)
        body = self.text(params.get("body", ""), "메시지", required=False)
        raw_attachments = params.get("attachments") or []
        if not isinstance(raw_attachments, list) or len(raw_attachments) > 16 or any(not isinstance(item, dict) for item in raw_attachments):
            raise ValueError("전송할 첨부 목록을 확인해주세요.")
        self.teams.uploads.require_registered_attachments(raw_attachments)
        attachment_keys = [{key: item[key] for key in ("id", "path", "name", "kind", "size", "characters") if key in item} for item in raw_attachments]
        request = {"conversationId": conversation["id"], "body": body, "targets": params.get("targets"), "replyTo": params.get("replyTo"), "attachments": attachment_keys, "skillIds": params.get("skillIds") or [], "skillInputs": params.get("skillInputs") or {}, "demonstrationId": params.get("demonstrationId"), "retryOf": retry_of}
        if request["targets"] is not None and (not isinstance(request["targets"], list) or any(not isinstance(target, str) for target in request["targets"])):
            raise ValueError("전송 대상 목록을 확인해주세요.")
        if not isinstance(request["skillIds"], list) or any(not isinstance(identity, str) for identity in request["skillIds"]) or not isinstance(request["skillInputs"], dict):
            raise ValueError("전송할 스킬과 입력값을 확인해주세요.")
        serialized = json.dumps(request, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        if len(serialized) > 200000:
            raise ValueError("전송 요청의 크기 한도를 확인해주세요.")
        fingerprint = hashlib.sha256(serialized.encode("utf-8")).hexdigest()
        previous = self.db.execute("SELECT message_id FROM workspace_operations WHERE id=?", (operation,)).fetchone()
        if previous:
            message = self.get("message", previous[0])
            if message["conversationId"] != conversation["id"] or message.get("senderId") != "user":
                raise ValueError("다른 대화에 사용한 전송 ID입니다.")
            if message.get("requestFingerprint") is not None:
                same = message["requestFingerprint"] == fingerprint
            else:
                stored_attachments = [{key: item[key] for key in ("id", "path", "name", "kind", "size", "characters") if key in item} for item in message.get("attachments", [])]
                same = message.get("body") == body and (params.get("targets") is None or message.get("targets") == list(dict.fromkeys(params["targets"]))) and message.get("replyTo") == params.get("replyTo") and message.get("retryOf") == retry_of and message.get("demonstrationId") == params.get("demonstrationId") and stored_attachments == attachment_keys and [skill["id"] for skill in message.get("skills", [])] == request["skillIds"] and {skill["id"]: skill.get("inputValues", {}) for skill in message.get("skills", []) if skill.get("inputValues")} == {key: value for key, value in request["skillInputs"].items() if value}
            if not same:
                raise ValueError("같은 전송 ID로 다른 내용을 보낼 수 없습니다. 기존 요청은 유지합니다.")
            return message, conversation, False
        targets = params.get("targets", [conversation["resultOwnerId"]])
        if not isinstance(targets, list) or not targets or any(target not in conversation["members"] for target in targets):
            raise ValueError("대화 참여자만 지정할 수 있습니다.")
        for target in targets:
            self.active_agent(target)
        reply = params.get("replyTo")
        if reply and self.get("message", reply)["conversationId"] != conversation["id"]:
            raise ValueError("같은 대화의 메시지에만 답할 수 있습니다.")
        attachments = validate_attachments(params.get("attachments"))
        skills = self.skills.resolve(params.get("skillIds"), targets, params.get("skillInputs"), require_inputs=True)
        item = {"id": uuid.uuid4().hex, "conversationId": conversation["id"], "senderId": "user",
                "body": self.text(body, "메시지", required=not attachments and not skills), "targets": list(dict.fromkeys(targets)), "attachments": attachments, "skills": skills, "requestFingerprint": fingerprint,
                "replyTo": reply, "status": "queued", "reactions": {}, "createdAt": time.time()}
        conversation["updatedAt"] = item["createdAt"]
        if "demonstrationId" in params:
            demonstration_id = self.text(params["demonstrationId"], "시연 자료 ID", 80)
            self.get("skill_demonstration", demonstration_id)
            item["demonstrationId"] = demonstration_id
        if retry_of:
            item["retryOf"] = retry_of
        self.put("message", item)
        self.put("conversation", conversation)
        self.db.execute("INSERT INTO workspace_operations VALUES(?,?)", (operation, item["id"]))
        return item, conversation, True

    def message_react(self, params):
        reaction = self.text(params.get("reaction"), "반응", 16)
        explicit = "selected" in params
        expected = params.get("expectedRevision")
        if explicit and type(params["selected"]) is not bool or expected is not None and (not explicit or type(expected) is not int or not 0 <= expected <= 9007199254740991):
            raise ValueError("반응의 선택 상태와 현재 버전을 확인해주세요.")
        with self.db:
            if not self.db.in_transaction:
                self.db.execute("BEGIN IMMEDIATE")
            item = self.get("message", params.get("id"))
            revision = item.get("reactionRevision", 0)
            members = item["reactions"].get(reaction, [])
            if type(revision) is not int or not 0 <= revision < 9007199254740991 or not isinstance(members, list) or any(not isinstance(member, str) for member in members):
                raise ValueError("저장된 반응 상태를 확인할 수 없습니다.")
            if explicit and ("user" in members) == params["selected"]:
                return item
            if expected is not None and expected != revision:
                raise ValueError("반응 상태가 변경됐습니다. 최신 표시를 확인한 뒤 다시 선택해주세요.")
            if explicit:
                remaining = [member for member in members if member != "user"]
                if params["selected"]:
                    remaining.append("user")
                if remaining:
                    item["reactions"][reaction] = remaining
                else:
                    item["reactions"].pop(reaction, None)
            elif reaction in item["reactions"]:
                item["reactions"].pop(reaction)
            else:
                item["reactions"][reaction] = ["user"]
            item["reactionRevision"] = revision + 1
            self.put("message", item)
        self.publish("message", item)
        return item

    def cancel_messages(self, conversation_id):
        changed, roots, interrupted, now = {}, set(), [], time.time()
        with self.db:
            if not self.db.in_transaction:
                self.db.execute("BEGIN IMMEDIATE")
            self.get("conversation", conversation_id)
            rows = self.db.execute("SELECT data FROM workspace_objects WHERE kind='message' AND json_extract(data,'$.conversationId')=? AND json_array_length(data,'$.targets')>0 ORDER BY rowid", (conversation_id,)).fetchall()
            for row in rows:
                item = json.loads(row[0])
                deliveries = item.setdefault("deliveries", {})
                active = [target for target in item["targets"] if deliveries.get(target, {}).get("status") not in {"completed", "failed", "interrupted"}]
                if not active:
                    continue
                for target in active:
                    deliveries[target] = {**deliveries.get(target, {}), "status": "interrupted", "endedAt": now, "error": "사용자가 작업을 중단했습니다."}
                states = [deliveries[target]["status"] for target in item["targets"]]
                item.update(status="failed" if "failed" in states else "interrupted", cancelledAt=now)
                changed[item["id"]] = item
                interrupted.append(item["id"])
                roots.add(item.get("rootId") or item["id"])
            for identity in roots:
                root = changed.get(identity) or self.get("message", identity)
                if root.get("conversationId") != conversation_id or root.get("senderId") != "user":
                    raise ValueError("중단할 원래 사용자 요청의 대화 연결을 확인해주세요. 기존 실행 상태는 유지합니다.")
                if not root.get("cancelledAt"):
                    root["cancelledAt"] = now
                    changed[identity] = root
            for item in changed.values():
                self.put("message", item)
        for item in changed.values():
            self.publish("message", item)
        return {"messageIds": interrupted}
