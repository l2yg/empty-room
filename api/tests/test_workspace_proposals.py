import asyncio
import sqlite3
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace


class WorkspaceProposalTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        self.agent = self.w.agent_save({"name": "담당"})
        self.chat = self.w.conversation_create({"members": [self.agent["id"]]})
        self.root = self.w.message_send({"conversationId": self.chat["id"], "body": "절차를 저장해", "clientOperationId": "root"})

    def tearDown(self):
        self.db.close()

    def draft(self, **values):
        return self.w.proposals.create({"conversationId": self.chat["id"], "agentId": self.agent["id"], "rootId": self.root["id"], "operationId": "draft", "kind": "skill", "payload": {"name": "절차", "instructions": "검증하고 반환하세요.", "enabled": True}, **values})

    def test_drafts_do_not_apply_and_acceptance_is_idempotent_with_reviewed_changes(self):
        draft = self.draft()
        self.assertEqual(self.draft()["id"], draft["id"])
        self.assertEqual(self.w.all("skill"), [])
        result = self.w.proposals.resolve({"id": draft["id"], "approved": True, "changes": {"name": "검토한 이름"}})
        self.assertEqual(result["status"], "accepted")
        self.assertEqual(result["appliedPayload"]["name"], "검토한 이름")
        self.assertEqual(self.w.all("skill")[0]["name"], "검토한 이름")
        self.assertEqual(self.w.all("skill")[0]["enabledAgentIds"], [])
        self.w.proposals.resolve({"id": draft["id"], "approved": True})
        self.assertEqual(len(self.w.all("skill")), 1)

    def test_skill_update_requires_review_preserves_users_and_rejects_stale_source(self):
        skill = self.w.skills.save({"name": "원본", "instructions": "이전 절차", "enabledAgentIds": [self.agent["id"]]})
        draft = self.draft(payload={"targetId": skill["id"], "name": "수정본", "instructions": "새 절차"})
        self.assertEqual(self.w.get("skill", skill["id"])["instructions"], "이전 절차")
        self.w.proposals.resolve({"id": draft["id"], "approved": True})
        result = self.w.get("skill", skill["id"])
        self.assertEqual(result["name"], "수정본")
        self.assertEqual(result["enabledAgentIds"], [self.agent["id"]])
        self.assertEqual(len(self.w.all("skill")), 1)
        second = self.draft(operationId="second", payload={"targetId": skill["id"], "name": "재수정", "instructions": "절차"})
        self.w.skills.save({"id": skill["id"], "description": "사용자 편집"})
        with self.assertRaisesRegex(ValueError, "변경됐습니다"):
            self.w.proposals.resolve({"id": second["id"], "approved": True})

    def test_update_recovery_recognizes_applied_proposal_without_reapplying(self):
        skill = self.w.skills.save({"name": "원본", "instructions": "이전", "enabledAgentIds": [self.agent["id"]]})
        draft = self.draft(payload={"targetId": skill["id"], "name": "수정", "instructions": "이후"})
        self.w.skills.save({"id": skill["id"], "name": "수정", "instructions": "이후"}, proposal_id=draft["id"])
        restarted = AgentWorkspace(self.db, self.events.append)
        result = restarted.proposals.list()[0]
        self.assertEqual(result["status"], "accepted")
        self.assertEqual(result["resultId"], skill["id"])
        self.assertEqual(len(restarted.all("skill")), 1)

    def test_routine_updates_keep_identity_and_pause_until_review_enables_schedule(self):
        routine = self.w.routines.save({"conversationId": self.chat["id"], "title": "예약", "instructions": "원본", "nextAt": time.time()+600, "enabled": True})
        draft = self.draft(kind="routine", payload={"targetId": routine["id"], "title": "수정 예약", "instructions": "수정", "nextAt": time.time()+900})
        self.w.proposals.resolve({"id": draft["id"], "approved": True})
        saved = self.w.get("routine", routine["id"])
        self.assertFalse(saved["enabled"])
        self.assertEqual(saved["title"], "수정 예약")
        self.assertEqual(len(self.w.all("routine")), 1)
        colleague = self.w.agent_save({"name": "동료"})
        other = self.w.conversation_create({"members": [self.agent["id"], colleague["id"]], "title": "다른 대화"})
        foreign = self.w.routines.save({"conversationId": other["id"], "title": "다른 예약", "instructions": "원본", "nextAt": time.time()+600})
        with self.assertRaisesRegex(ValueError, "다른 대화"):
            self.draft(operationId="foreign", kind="routine", payload={"targetId": foreign["id"], "title": "수정", "instructions": "변경"})

    def test_monthly_drafts_preserve_calendar_and_apply_review_without_auto_enabling(self):
        monthly = {"day": "last", "time": "09:30", "timeZone": "Asia/Seoul", "excludeDates": ["2026-12-31"]}
        draft = self.draft(kind="routine", payload={"title": "월말 초안", "instructions": "요약", "monthly": monthly})
        self.assertEqual(self.w.all("routine"), [])
        self.assertEqual(draft["payload"]["monthly"], monthly)
        restarted = AgentWorkspace(self.db, self.events.append)
        reviewed = {**monthly, "day": 15, "timeZone": "America/New_York"}
        accepted = restarted.proposals.resolve({"id": draft["id"], "approved": True, "changes": {"monthly": reviewed}})
        saved = restarted.get("routine", accepted["resultId"])
        self.assertEqual(saved["monthly"], reviewed)
        self.assertFalse(saved["enabled"])
        self.root = self.w.message_send({"conversationId": self.chat["id"], "body": "월간 예약을 수정해", "clientOperationId": "after-restart"})
        updated = self.draft(operationId="monthly-update", kind="routine", payload={"targetId": saved["id"], "title": "이름 변경", "instructions": "요약"})
        self.assertEqual(updated["payload"]["monthly"], reviewed)
        self.w.proposals.resolve({"id": updated["id"], "approved": True})
        self.assertEqual(self.w.get("routine", saved["id"])["monthly"], reviewed)
        for index, extra in enumerate(({"intervalSeconds": 300}, {"weekly": {"weekdays": [0], "time": "09:00", "timeZone": "Asia/Seoul"}})):
            with self.assertRaises(ValueError):
                self.draft(operationId="monthly-conflict"+str(index), kind="routine", payload={"targetId": saved["id"], "title": "충돌", "instructions": "요약", **extra})

    def test_weekly_routine_proposals_preserve_calendar_and_reject_interval_replacement(self):
        weekly = {"weekdays": [0, 2], "time": "09:30", "timeZone": "Asia/Seoul"}
        routine = self.w.routines.save({"conversationId": self.chat["id"], "title": "주간", "instructions": "원본", "weekly": weekly})
        draft = self.draft(kind="routine", payload={"targetId": routine["id"], "title": "주간 수정", "instructions": "수정"})
        self.assertEqual(draft["payload"]["weekly"], weekly)
        self.w.proposals.resolve({"id": draft["id"], "approved": True})
        saved = self.w.get("routine", routine["id"])
        self.assertEqual(saved["weekly"], weekly)
        self.assertEqual(saved["nextAt"], routine["nextAt"])
        with self.assertRaisesRegex(ValueError, "주간 일정"):
            self.draft(operationId="replace", kind="routine", payload={"targetId": routine["id"], "title": "간격", "instructions": "수정", "intervalSeconds": 300})

    def test_weekly_drafts_wait_for_review_and_apply_reviewed_calendar_without_enabling(self):
        weekly = {"weekdays": [0, 4], "time": "09:30", "timeZone": "Asia/Seoul"}
        draft = self.draft(kind="routine", payload={"title": "주간 초안", "instructions": "요약", "weekly": weekly})
        self.assertEqual(self.w.all("routine"), [])
        self.assertEqual(draft["payload"]["weekly"], weekly)
        reviewed = {**weekly, "weekdays": [2], "time": "15:00", "timeZone": "America/New_York"}
        accepted = self.w.proposals.resolve({"id": draft["id"], "approved": True, "changes": {"weekly": reviewed}})
        saved = self.w.get("routine", accepted["resultId"])
        self.assertFalse(saved["enabled"])
        self.assertEqual(saved["weekly"], reviewed)
        self.assertEqual(accepted["appliedPayload"]["nextAt"], saved["nextAt"])
        changed = self.draft(operationId="weekly-update", kind="routine", payload={"targetId": saved["id"], "title": "수정", "instructions": "요약", "weekly": weekly})
        self.w.proposals.resolve({"id": changed["id"], "approved": True})
        self.assertEqual(self.w.get("routine", saved["id"])["weekly"], weekly)

    def test_invalid_weekly_drafts_and_invalid_review_leave_sources_unchanged(self):
        weekly = {"weekdays": [0], "time": "09:30", "timeZone": "Asia/Seoul"}
        for index, extra in enumerate(({"weekly": {**weekly, "weekdays": []}}, {"weekly": weekly, "intervalSeconds": 300}, {"weekly": weekly, "nextAt": time.time()+600})):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                self.draft(operationId="invalid-"+str(index), kind="routine", payload={"title": "예약", "instructions": "요약", **extra})
        draft = self.draft(kind="routine", payload={"title": "주간", "instructions": "요약", "weekly": weekly})
        with self.assertRaises(ValueError):
            self.w.proposals.resolve({"id": draft["id"], "approved": True, "changes": {"weekly": {**weekly, "timeZone": "Missing/Zone"}}})
        self.assertEqual(self.w.all("routine"), [])
        self.assertEqual(self.w.get("proposal", draft["id"])["status"], "pending")

    def test_delete_requires_review_and_is_persisted_atomically_with_the_decision(self):
        skill = self.w.skills.save({"name": "삭제 검증", "instructions": "절차", "enabledAgentIds": [self.agent["id"]]})
        routine = self.w.routines.save({"conversationId": self.chat["id"], "title": "연결 예약", "instructions": "작업", "nextAt": time.time()+600, "enabled": True, "skillIds": [skill["id"]]})
        draft = self.draft(payload={"action": "delete", "targetId": skill["id"]})
        self.assertEqual(self.w.get("skill", skill["id"])["name"], "삭제 검증")
        self.w.proposals.resolve({"id": draft["id"], "approved": True})
        self.assertEqual(self.w.all("skill"), [])
        self.assertFalse(self.w.get("routine", routine["id"])["enabled"])
        restarted = AgentWorkspace(self.db, self.events.append)
        result = restarted.proposals.resolve({"id": draft["id"], "approved": True})
        self.assertEqual(result["status"], "accepted")
        self.assertEqual(result["resultId"], skill["id"])
        self.root = self.w.message_send({"conversationId": self.chat["id"], "body": "예약 삭제 검토", "clientOperationId": "after-restart"})
        deletion = self.draft(operationId="routine-delete", kind="routine", payload={"action": "delete", "targetId": routine["id"]})
        self.w.proposals.resolve({"id": deletion["id"], "approved": False})
        self.assertEqual(len(self.w.all("routine")), 1)

    def test_failed_delete_rolls_back_review_decision_with_the_target(self):
        skill = self.w.skills.save({"name": "삭제 실패", "instructions": "절차", "enabledAgentIds": [self.agent["id"]]})
        draft = self.draft(payload={"action": "delete", "targetId": skill["id"]})
        self.db.execute("CREATE TRIGGER prevent_skill_delete BEFORE DELETE ON workspace_objects WHEN OLD.kind='skill' BEGIN SELECT RAISE(ABORT, 'delete unavailable'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            self.w.proposals.resolve({"id": draft["id"], "approved": True})
        self.assertEqual(self.w.get("proposal", draft["id"])["status"], "pending")
        self.assertEqual(self.w.get("skill", skill["id"])["name"], "삭제 실패")

    def test_delete_cannot_change_parameters_or_bypass_source_conflicts(self):
        skill = self.w.skills.save({"name": "원본", "instructions": "절차", "enabledAgentIds": [self.agent["id"]]})
        draft = self.draft(payload={"action": "delete", "targetId": skill["id"]})
        with self.assertRaises(ValueError):
            self.w.proposals.resolve({"id": draft["id"], "approved": True, "changes": {"name": "바꿈"}})
        self.w.skills.save({"id": skill["id"], "description": "원본 변경"})
        with self.assertRaisesRegex(ValueError, "변경됐습니다"):
            self.w.proposals.resolve({"id": draft["id"], "approved": True})
        self.assertEqual(len(self.w.all("skill")), 1)

    def test_reject_and_malformed_approval_never_change_library(self):
        draft = self.draft()
        for value in ("true", 1, None):
            with self.assertRaises(ValueError):
                self.w.proposals.resolve({"id": draft["id"], "approved": value})
        result = self.w.proposals.resolve({"id": draft["id"], "approved": False})
        self.assertEqual(result["status"], "rejected")
        with self.assertRaises(ValueError):
            self.w.proposals.resolve({"id": draft["id"], "approved": True})
        self.assertEqual(self.w.all("skill"), [])

    def test_restart_reconciles_created_target_instead_of_duplicating_it(self):
        draft = self.draft()
        self.w.skills.save({"name": "절차", "instructions": "절차"}, create_id=draft["id"])
        restarted = AgentWorkspace(self.db, self.events.append)
        self.assertEqual(restarted.proposals.list()[0]["status"], "accepted")
        restarted.proposals.resolve({"id": draft["id"], "approved": True})
        self.assertEqual(len(restarted.all("skill")), 1)

    def test_routine_is_paused_unless_user_explicitly_enables_it(self):
        draft = self.draft(kind="routine", payload={"title": "예약", "instructions": "요약", "intervalSeconds": 300, "nextAt": time.time()+600, "enabled": True})
        self.w.proposals.resolve({"id": draft["id"], "approved": True})
        self.assertFalse(self.w.all("routine")[0]["enabled"])
        self.assertEqual(len(self.w.all("message")), 1)

    def test_scope_and_privilege_cannot_be_overridden(self):
        other = self.w.agent_save({"name": "동료"})
        other_chat = self.w.conversation_create({"members": [other["id"]]})
        with self.assertRaises(ValueError):
            self.draft(conversationId=other_chat["id"])
        draft = self.draft()
        with self.assertRaises(ValueError):
            self.w.proposals.resolve({"id": draft["id"], "approved": True, "changes": {"enabledAgentIds": [other["id"]]}})
        self.assertEqual(self.w.all("skill"), [])

    def test_history_pagination_stays_within_conversation_and_old_thread_ids_are_retained(self):
        for index in range(22):
            self.w.message_send({"conversationId": self.chat["id"], "body": str(index), "clientOperationId": "history"+str(index)})
        page = asyncio.run(self.w.call("workspace.runtime.history", {"conversationId": self.chat["id"]}))
        self.assertEqual(len(page["messages"]), 20)
        older = asyncio.run(self.w.call("workspace.runtime.history", {"conversationId": self.chat["id"], "beforeId": page["beforeId"]}))
        self.assertEqual(len(older["messages"]), 3)
        other = self.w.agent_save({"name": "다른 담당"})
        other_chat = self.w.conversation_create({"members": [other["id"]]})
        foreign = self.w.message_send({"conversationId": other_chat["id"], "body": "다른 대화", "clientOperationId": "foreign"})
        with self.assertRaises(ValueError):
            asyncio.run(self.w.call("workspace.runtime.history", {"conversationId": self.chat["id"], "beforeId": foreign["id"]}))
        for thread in ("old", "new"):
            asyncio.run(self.w.call("workspace.runtime.session", {"conversationId": self.chat["id"], "agentId": self.agent["id"], "threadId": thread, "toolVersion": 2}))
        self.assertEqual(self.w.get("conversation", self.chat["id"])["threadHistory"][self.agent["id"]], ["old"])

    def test_long_history_can_be_read_in_chunks_without_losing_the_tail(self):
        message = self.w.message_send({"conversationId": self.chat["id"], "body": "앞" * 4000 + "뒤쪽", "clientOperationId": "long"})
        message["skills"] = [{"id": "historical", "name": "이전 절차", "instructions": "당시 절차"}]
        with self.db:
            self.w.put("message", message)
        first = asyncio.run(self.w.call("workspace.runtime.history", {"conversationId": self.chat["id"], "messageId": message["id"]}))
        second = asyncio.run(self.w.call("workspace.runtime.history", {"conversationId": self.chat["id"], "messageId": message["id"], "offset": first["nextOffset"]}))
        self.assertEqual(second["body"], "뒤쪽")
        self.assertIsNone(second["nextOffset"])
        self.assertEqual(second["skills"][0]["instructions"], "당시 절차")
