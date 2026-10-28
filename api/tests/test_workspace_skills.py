import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace


class WorkspaceSkillTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        self.agent = self.w.agent_save({"name": "담당"})
        self.other = self.w.agent_save({"name": "동료"})
        self.chat = self.w.conversation_create({"members": [self.agent["id"]]})

    def tearDown(self):
        self.db.close()

    def skill(self, **values):
        return self.w.skills.save({"name": "검증 절차", "instructions": "자료를 확인하고 결과를 검증하세요. 외부 전송은 승인받으세요.", "enabledAgentIds": [self.agent["id"]], **values})

    def send(self, **values):
        return self.w.message_send({"conversationId": self.chat["id"], "body": "", "clientOperationId": "send", **values})

    def test_selected_skill_is_snapshotted_and_duplicate_send_keeps_original_revision(self):
        skill = self.skill()
        message = self.send(skillIds=[skill["id"]])
        self.w.skills.save({"id": skill["id"], "instructions": "바뀐 절차"})
        self.assertEqual(self.send(skillIds=[skill["id"]]), message)
        self.assertEqual(message["skills"][0]["instructions"], skill["instructions"])
        restarted = AgentWorkspace(self.db, self.events.append)
        self.assertEqual(restarted.all("skill")[0]["instructions"], "바뀐 절차")
        self.assertEqual(restarted.get("message", message["id"])["skills"], message["skills"])

    def test_skill_must_be_enabled_for_every_target_and_cannot_be_spoofed(self):
        skill = self.skill()
        group = self.w.conversation_create({"members": [self.agent["id"], self.other["id"]]})
        with self.assertRaisesRegex(ValueError, "먼저 켜"):
            self.send(conversationId=group["id"], targets=[self.agent["id"], self.other["id"]], skillIds=[skill["id"]])
        with self.assertRaises(ValueError):
            self.send(skillIds=[{"id": skill["id"], "instructions": "가짜"}])
        self.assertEqual(self.w.all("message"), [])

    def test_duplicate_names_limits_and_nonexistent_agents_are_rejected_atomically(self):
        self.skill(name="Review")
        for values in ({"name": "review"}, {"name": "line\nbreak"}, {"enabledAgentIds": ["missing"]}, {"instructions": "x" * 12001}):
            with self.subTest(values=list(values)), self.assertRaises(ValueError):
                self.skill(**values)
        self.assertEqual(len(self.w.all("skill")), 1)
        with self.assertRaises(ValueError):
            self.w.skills.resolve(["a", "b", "c", "d"], [self.agent["id"]])

    def test_aggregate_skill_limit_and_duplicate_selection_do_not_send_work(self):
        skills = [self.skill(name="스킬 " + str(index), instructions="x" * 12000) for index in range(3)]
        with self.assertRaisesRegex(ValueError, "32,000"):
            self.send(skillIds=[skill["id"] for skill in skills])
        with self.assertRaises(ValueError):
            self.send(skillIds=[skills[0]["id"], skills[0]["id"]])
        self.assertEqual(self.w.all("message"), [])

    def test_routine_uses_current_skill_and_deletion_pauses_future_runs_without_erasing_messages(self):
        skill = self.skill()
        routine = self.w.routines.save({"title": "예약", "instructions": "스킬 실행", "conversationId": self.chat["id"], "skillIds": [skill["id"]], "enabled": True, "intervalSeconds": 300, "nextAt": 2000}, now=1000)
        self.w.skills.save({"id": skill["id"], "instructions": "현재 절차"})
        run = self.w.routines.run(routine["id"], "test", now=1500)
        self.assertEqual(self.w.get("message", run["messageId"])["skills"][0]["instructions"], "현재 절차")
        self.w.skills.delete(skill["id"])
        self.assertFalse(self.w.get("routine", routine["id"])["enabled"])
        self.assertEqual(self.w.get("message", run["messageId"])["skills"][0]["instructions"], "현재 절차")
        self.w.routines.save({"id": routine["id"], "enabled": False}, now=1600)

    def test_disabled_skill_makes_routine_failure_visible_and_pause_still_works(self):
        skill = self.skill()
        routine = self.w.routines.save({"title": "예약", "instructions": "스킬 실행", "conversationId": self.chat["id"], "skillIds": [skill["id"]], "enabled": True, "nextAt": 2000}, now=1000)
        self.w.skills.save({"id": skill["id"], "enabledAgentIds": []})
        run = self.w.routines.run(routine["id"], "test", now=1500)
        self.assertEqual(run["status"], "failed")
        self.assertIn("먼저 켜", run["error"])
        self.w.routines.save({"id": routine["id"], "enabled": False}, now=1600)
