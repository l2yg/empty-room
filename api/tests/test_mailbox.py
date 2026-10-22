import asyncio
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.orchestration import mailbox
from apps.domains.orchestration.service import Room


def sample_run():
    return {"id": "room", "round": 0, "sequence": 0, "messages": [], "status": "running", "workers": [
        {"id": "worker-1", "status": "pending", "power": "on", "dependencies": []},
        {"id": "worker-2", "status": "pending", "power": "on", "dependencies": []}]}


class MailboxTests(unittest.TestCase):
    def test_read_and_ack_are_distinct_from_resolving_question(self):
        run = sample_run()
        question = mailbox.send(run, "worker-1", "worker-2", "인터페이스 확인", operation="question-1")
        self.assertEqual(mailbox.inbox(run, "worker-2")[0]["queueState"], "delivered")
        mailbox.acknowledge(run, "worker-2", [question["id"]])
        self.assertEqual(question["requestState"], "open")
        answer = mailbox.send(run, "worker-2", "worker-1", "인터페이스 응답", "answer", question["id"])
        self.assertEqual(question["resolvedBy"], answer["id"])

    def test_idempotency_conflict_and_target_ownership(self):
        run = sample_run()
        question = mailbox.send(run, "worker-1", "worker-2", "질문", operation="one")
        self.assertIs(question, mailbox.send(run, "worker-1", "worker-2", "질문", operation="one"))
        with self.assertRaises(mailbox.MailError):
            mailbox.send(run, "worker-1", "worker-2", "다른 질문", operation="one")
        with self.assertRaises(mailbox.MailError):
            mailbox.acknowledge(run, "worker-1", [question["id"]])
        with self.assertRaises(mailbox.MailError):
            mailbox.send(run, "worker-1", "coordinator", "위조 답변", "answer", question["id"])

    def test_status_coalesces_but_questions_do_not(self):
        run = sample_run()
        old = mailbox.send(run, "worker-1", "worker-2", "처음", "status")
        new = mailbox.send(run, "worker-1", "worker-2", "최근", "status")
        question = mailbox.send(run, "worker-1", "worker-2", "질문")
        self.assertEqual(old["queueState"], "superseded")
        self.assertEqual(mailbox.inbox(run, "worker-2", 1), [new])
        self.assertIn(question, mailbox.pending(run, "worker-2"))

    def test_question_limit_reserves_answers_and_off_rejects_new_requests(self):
        run = sample_run()
        questions = [mailbox.send(run, "worker-1", "worker-2", str(index)) for index in range(8)]
        with self.assertRaises(mailbox.MailError) as error:
            mailbox.send(run, "worker-1", "worker-2", "아홉 번째")
        self.assertEqual(error.exception.code, "question_limit")
        mailbox.send(run, "worker-2", "worker-1", "답변", "answer", questions[0]["id"])
        run["workers"][1]["power"] = "off"
        with self.assertRaises(mailbox.MailError) as error:
            mailbox.send(run, "worker-1", "worker-2", "새 질문")
        self.assertEqual(error.exception.code, "target_unavailable")

    def test_previous_round_is_not_replayed(self):
        run = sample_run()
        mailbox.send(run, "worker-1", "worker-2", "지난 질문")
        run["round"] = 1
        self.assertFalse(mailbox.inbox(run, "worker-2"))
        self.assertFalse(mailbox.unresolved(run))

    def test_byte_limit_rejects_new_work_without_dropping_question(self):
        run = sample_run()
        question = mailbox.send(run, "worker-1", "worker-2", "질문")
        for index in range(10):
            mailbox.send(run, "worker-1", "coordinator", "가" * 15000 + str(index), "handoff")
        with self.assertRaises(mailbox.MailError) as error:
            for index in range(10):
                mailbox.send(run, "worker-2", "coordinator", "나" * 15000 + str(index), "handoff")
        self.assertEqual(error.exception.code, "queue_full")
        answer = mailbox.send(run, "worker-2", "worker-1", "답변", "answer", question["id"])
        self.assertEqual(answer["queueState"], "queued")
        self.assertIn(question, run["messages"])


class SchedulerTests(unittest.IsolatedAsyncioTestCase):
    def test_runtime_dispatch_is_inbox_mail_and_broadcast_is_history(self):
        room = object.__new__(Room)
        room.publish = lambda run: None
        room.mail_events = {}
        run = sample_run()
        dispatch = room.message(run, 'coordinator', 'worker-1', '인사하세요', 'dispatch')
        self.assertTrue(dispatch['ackRequired'])
        self.assertEqual(mailbox.inbox(run, 'worker-1'), [dispatch])
        mailbox.acknowledge(run, 'worker-1', [dispatch['id']])
        self.assertEqual(dispatch['queueState'], 'acknowledged')
        record = room.message(run, 'coordinator', 'all', '배정 기록', 'status')
        self.assertFalse(record['ackRequired'])
        self.assertNotIn(record, mailbox.pending(run))

    async def test_coordinator_answers_before_independent_worker_finishes(self):
        answered = asyncio.Event()

        class CommunicatingRoom(Room):
            async def work(self, run, worker, followup=None):
                worker["status"] = "running"
                if worker["id"] == "worker-2":
                    await asyncio.wait_for(answered.wait(), 2)
                    worker["status"] = "completed"
                    return
                if not followup:
                    question = self.queue_message(run, worker["id"], "coordinator", "작업 방향 질문")
                    worker.update(waitingFor=[question["id"]], status="waiting")
                else:
                    messages = mailbox.inbox(run, worker["id"])
                    mailbox.acknowledge(run, worker["id"], [message["id"] for message in messages])
                    worker["status"] = "completed"

            async def coordinate(self, run, coordinator):
                messages = mailbox.inbox(run, "coordinator")
                for message in messages:
                    self.queue_message(run, "coordinator", message["from"], "이 방향으로 진행", "answer", message["id"])
                mailbox.acknowledge(run, "coordinator", [message["id"] for message in messages])
                answered.set()

        with tempfile.TemporaryDirectory() as directory:
            room = CommunicatingRoom(Path(directory), lambda event: None)
            run = sample_run()
            try:
                await asyncio.wait_for(room.run_workers(run, {"id": "coordinator"}), 3)
                self.assertTrue(answered.is_set())
                self.assertTrue(all(worker["status"] == "completed" for worker in run["workers"]))
                self.assertFalse(mailbox.unresolved(run))
                self.assertFalse(mailbox.pending(run))
            finally:
                room.storage.close()
