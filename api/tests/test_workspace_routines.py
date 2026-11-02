import asyncio
import sqlite3
import sys
import time
import unittest
from pathlib import Path
from datetime import datetime, timedelta

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace
from apps.domains.workspace_routines import next_monthly, monthly_schedule, next_weekly, weekly_schedule


class WorkspaceRoutineTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.events = []
        self.workspace = AgentWorkspace(self.db, self.events.append)
        self.agent = self.workspace.agent_save({"name": "담당"})
        self.chat = self.workspace.conversation_create({"members": [self.agent["id"]]})

    def tearDown(self):
        self.db.close()

    def routine(self, **values):
        return self.workspace.routines.save({"title": "정기 확인", "instructions": "변경 없이 현재 상태만 요약하세요.", "conversationId": self.chat["id"], "nextAt": 2000, "enabled": True, **values}, now=1000)

    def test_webhook_receipt_scope_does_not_treat_routine_ids_as_sql_patterns(self):
        original = self.routine()
        identity = "legacy_%"
        own = {"id": identity + ":own", "routineId": identity, "status": "skipped", "createdAt": 1}
        foreign = []
        with self.db:
            self.workspace.put("routine", {**original, "id": identity})
            self.workspace.put("webhook_receipt", own)
            for index in range(55):
                item = {"id": "legacy_X:foreign-" + str(index), "routineId": "legacy_X", "status": "skipped", "createdAt": 2}
                self.workspace.put("webhook_receipt", item)
                foreign.append(item["id"])
            nested = {"id": identity + ":nested:receipt", "routineId": identity + ":nested", "status": "skipped", "createdAt": 3}
            self.workspace.put("webhook_receipt", nested)
            self.workspace.put("webhook_receipt", {"id": identity + ":unknown", "status": "skipped", "createdAt": 4})
        receipts = self.workspace.routines.events.receipts(identity)
        self.assertEqual(len(receipts), 1)
        self.assertEqual(receipts[0]["createdAt"], 1)
        self.workspace.routines.delete(identity)
        self.assertIsNone(self.db.execute("SELECT 1 FROM workspace_objects WHERE kind='webhook_receipt' AND id=?", (own["id"],)).fetchone())
        for receipt_id in [*foreign, nested["id"], identity + ":unknown"]:
            self.assertIsNotNone(self.db.execute("SELECT 1 FROM workspace_objects WHERE kind='webhook_receipt' AND id=?", (receipt_id,)).fetchone())

    def test_calendar_exclusions_follow_local_dates_and_keep_dst_behavior(self):
        stamp = lambda value: datetime.fromisoformat(value).timestamp()
        weekly = weekly_schedule({"weekdays": [6], "time": "09:00", "timeZone": "America/New_York", "excludeDates": ["2026-03-08"]})
        self.assertEqual(next_weekly(weekly, stamp("2026-03-02T00:00:00+00:00")), stamp("2026-03-15T13:00:00+00:00"))
        monthly = monthly_schedule({"day": 31, "time": "09:00", "timeZone": "Asia/Seoul", "excludeDates": ["2026-10-31"]})
        self.assertEqual(next_monthly(monthly, stamp("2026-10-01T00:00:00+00:00")), stamp("2026-12-31T00:00:00+00:00"))
        first = datetime.fromisoformat("2026-10-26")
        dates = [(first + timedelta(weeks=index)).date().isoformat() for index in range(366)]
        schedule = weekly_schedule({"weekdays": [0], "time": "09:00", "timeZone": "UTC", "excludeDates": dates})
        self.assertEqual(next_weekly(schedule, stamp("2026-10-26T00:00:00+00:00")), (first + timedelta(weeks=366, hours=9)).replace(tzinfo=datetime.fromisoformat("2026-01-01T00:00:00+00:00").tzinfo).timestamp())

    def test_exclusion_ranges_include_endpoints_and_combine_with_individual_dates(self):
        stamp = lambda value: datetime.fromisoformat(value).timestamp()
        schedule = weekly_schedule({"weekdays": list(range(7)), "time": "09:00", "timeZone": "UTC", "excludeRanges": [{"start": "2026-10-26", "end": "2026-10-28"}], "excludeDates": ["2026-10-29"]})
        self.assertEqual(next_weekly(schedule, stamp("2026-10-26T00:00:00+00:00")), stamp("2026-10-30T09:00:00+00:00"))
        monthly = monthly_schedule({"day": "last", "time": "09:00", "timeZone": "UTC", "excludeRanges": [{"start": "2026-10-01", "end": "2026-11-30"}]})
        self.assertEqual(next_monthly(monthly, stamp("2026-10-01T00:00:00+00:00")), stamp("2026-12-31T09:00:00+00:00"))
        overlap = weekly_schedule({**schedule, "excludeRanges": [{"start": "2026-10-26", "end": "2026-10-28"}, {"start": "2026-10-27", "end": "2026-10-29"}]})
        self.assertEqual(next_weekly(overlap, stamp("2026-10-26T00:00:00+00:00")), stamp("2026-10-30T09:00:00+00:00"))

    def test_invalid_ranges_and_combined_exclusion_limits_fail_closed(self):
        invalid = [None, {}, [{"start": "2026-02-30", "end": "2026-03-01"}], [{"start": "2026-10-28", "end": "2026-10-26"}], [{"start": "2026-01-01", "end": "2027-01-02"}], [{"start": "2026-01-01", "end": "2026-01-01", "extra": True}], [{"start": "2026-01-01", "end": "2026-01-01"}] * 2]
        for ranges in invalid:
            for normalize, base in ((weekly_schedule, {"weekdays": [0]}), (monthly_schedule, {"day": 1})):
                with self.subTest(ranges=ranges), self.assertRaises(ValueError):
                    normalize({**base, "time": "09:00", "timeZone": "UTC", "excludeRanges": ranges})
        base = {"weekdays": [0], "time": "09:00", "timeZone": "UTC", "excludeRanges": [{"start": "2026-01-01", "end": "2027-01-01"}]}
        self.assertEqual(len(weekly_schedule(base)["excludeRanges"]), 1)
        with self.assertRaises(ValueError):
            weekly_schedule({**base, "excludeDates": ["2027-01-02"]})

    def test_invalid_or_duplicate_exclusion_dates_are_rejected(self):
        for dates in (None, "2026-01-01", [True], ["2026-01-01"] * 2, ["2026-02-30"], ["20260101"], ["2026-1-01"], ["2026-01-01T00:00"], [str(index) for index in range(367)]):
            for normalize, base in ((weekly_schedule, {"weekdays": [0]}), (monthly_schedule, {"day": 1})):
                with self.subTest(dates=dates), self.assertRaises(ValueError):
                    normalize({**base, "time": "09:00", "timeZone": "UTC", "excludeDates": dates})

    def test_excluded_catchup_day_is_skipped_once_while_manual_run_remains_explicit(self):
        stamp = lambda value: datetime.fromisoformat(value).timestamp()
        start = stamp("2026-10-26T00:00:00+00:00")
        now = stamp("2026-10-27T02:00:00+00:00")
        schedule = {"weekdays": list(range(7)), "time": "10:00", "timeZone": "Asia/Seoul", "excludeDates": ["2026-10-27"]}
        routine = self.workspace.routines.save({"title": "예외 일정", "instructions": "요약", "conversationId": self.chat["id"], "weekly": schedule, "enabled": True}, now=start)
        self.workspace.routines.tick(now)
        self.workspace.routines.tick(now)
        history = self.workspace.routines.list()[0]["history"]
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["status"], "skipped")
        self.assertEqual(self.workspace.all("message"), [])
        saved = self.workspace.get("routine", routine["id"])
        self.assertEqual(saved["nextAt"], stamp("2026-10-28T01:00:00+00:00"))
        restarted = AgentWorkspace(self.db, self.events.append)
        self.assertEqual(restarted.get("routine", routine["id"])["weekly"], schedule)
        manual = restarted.routines.run(routine["id"], "explicit-manual", now=now)
        self.assertIn("messageId", manual)

    def test_changing_exclusions_recalculates_next_slot(self):
        now = datetime.fromisoformat("2026-10-26T00:00:00+00:00").timestamp()
        routine = self.workspace.routines.save({"title": "달력", "instructions": "요약", "conversationId": self.chat["id"], "monthly": {"day": "last", "time": "09:00", "timeZone": "UTC"}}, now=now)
        updated = self.workspace.routines.save({"id": routine["id"], "monthly": {**routine["monthly"], "excludeDates": ["2026-10-31"]}}, now=now)
        self.assertEqual(updated["nextAt"], datetime.fromisoformat("2026-11-30T09:00:00+00:00").timestamp())

    def test_review_can_keep_an_overdue_paused_schedule_without_rewriting_its_time(self):
        routine = self.routine(enabled=False)
        saved = self.workspace.routines.save({"id": routine["id"], "title": "제목만 수정", "nextAt": 2000, "enabled": False}, now=4000)
        self.assertEqual(saved["nextAt"], 2000)
        self.assertFalse(saved["enabled"])
        with self.assertRaises(ValueError):
            self.workspace.routines.save({"id": routine["id"], "nextAt": 2100}, now=4000)
        resumed = self.workspace.routines.save({"id": routine["id"], "nextAt": 2000, "enabled": True}, now=4000)
        self.assertEqual(resumed["nextAt"], 4000)

    def test_weekly_schedule_keeps_local_time_across_dst_and_skips_nonexistent_time(self):
        stamp = lambda value: datetime.fromisoformat(value).timestamp()
        schedule = weekly_schedule({"weekdays": [6], "time": "09:00", "timeZone": "America/New_York"})
        self.assertEqual(next_weekly(schedule, stamp("2026-03-01T14:00:00+00:00")), stamp("2026-03-08T13:00:00+00:00"))
        missing = {**schedule, "time": "02:30"}
        self.assertEqual(next_weekly(missing, stamp("2026-03-02T00:00:00+00:00")), stamp("2026-03-15T06:30:00+00:00"))
        repeated = {**schedule, "time": "01:30"}
        self.assertEqual(next_weekly(repeated, stamp("2026-10-31T00:00:00+00:00")), stamp("2026-11-01T05:30:00+00:00"))
        self.assertEqual(next_weekly(repeated, stamp("2026-11-01T05:30:00+00:00")), stamp("2026-11-08T06:30:00+00:00"))

    def test_weekly_restart_coalesces_missed_slots_and_resume_uses_next_calendar_slot(self):
        stamp = lambda value: datetime.fromisoformat(value).timestamp()
        now = stamp("2026-10-26T00:00:00+00:00")
        routine = self.workspace.routines.save({"title": "평일 확인", "instructions": "요약", "conversationId": self.chat["id"], "weekly": {"weekdays": [4, 0], "time": "10:00", "timeZone": "Asia/Seoul"}, "enabled": True}, now=now)
        self.assertEqual(routine["weekly"]["weekdays"], [0, 4])
        self.assertEqual(routine["nextAt"], stamp("2026-10-26T01:00:00+00:00"))
        restarted = AgentWorkspace(self.db, self.events.append)
        restarted.routines.tick(stamp("2026-11-03T00:00:00+00:00"))
        self.assertEqual(len(restarted.all("message")), 1)
        saved = restarted.get("routine", routine["id"])
        self.assertTrue(saved["enabled"])
        self.assertEqual(saved["nextAt"], stamp("2026-11-06T01:00:00+00:00"))
        restarted.routines.save({"id": routine["id"], "enabled": False}, now=stamp("2026-11-04T00:00:00+00:00"))
        resumed = restarted.routines.save({"id": routine["id"], "enabled": True}, now=stamp("2026-11-07T00:00:00+00:00"))
        self.assertEqual(resumed["nextAt"], stamp("2026-11-09T01:00:00+00:00"))

    def test_invalid_weekly_values_do_not_save_and_switching_modes_is_explicit(self):
        valid = {"weekdays": [0], "time": "09:00", "timeZone": "Asia/Seoul"}
        for change in ({"weekdays": []}, {"weekdays": [True]}, {"weekdays": [0, 0]}, {"weekdays": [7]}, {"time": "24:00"}, {"time": "9:00"}, {"timeZone": "Missing/Zone"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.workspace.routines.save({"title": "주간", "instructions": "확인", "conversationId": self.chat["id"], "weekly": {**valid, **change}}, now=1000)
        routine = self.workspace.routines.save({"title": "주간", "instructions": "확인", "conversationId": self.chat["id"], "weekly": valid}, now=1000)
        with self.assertRaises(ValueError):
            self.workspace.routines.save({"id": routine["id"], "intervalSeconds": 300}, now=1000)
        saved = self.workspace.routines.save({"id": routine["id"], "weekly": None, "intervalSeconds": 300, "nextAt": 2000}, now=1000)
        self.assertIsNone(saved["weekly"])
        self.assertEqual(saved["intervalSeconds"], 300)

    def test_monthly_dates_skip_missing_days_and_last_day_follows_leap_year(self):
        stamp = lambda value: datetime.fromisoformat(value).timestamp()
        schedule = monthly_schedule({"day": 31, "time": "09:00", "timeZone": "Asia/Seoul"})
        self.assertEqual(next_monthly(schedule, stamp("2026-01-31T00:00:00+00:00")), stamp("2026-03-31T00:00:00+00:00"))
        last = {**schedule, "day": "last"}
        self.assertEqual(next_monthly(last, stamp("2028-02-01T00:00:00+00:00")), stamp("2028-02-29T00:00:00+00:00"))
        self.assertEqual(next_monthly(last, stamp("2027-02-01T00:00:00+00:00")), stamp("2027-02-28T00:00:00+00:00"))
        missing = {"day": 8, "time": "02:30", "timeZone": "America/New_York"}
        self.assertEqual(next_monthly(missing, stamp("2026-03-01T00:00:00+00:00")), stamp("2026-04-08T06:30:00+00:00"))
        repeated = {"day": 1, "time": "01:30", "timeZone": "America/New_York"}
        self.assertEqual(next_monthly(repeated, stamp("2026-11-01T05:30:00+00:00")), stamp("2026-12-01T06:30:00+00:00"))

    def test_monthly_persists_coalesces_and_requires_explicit_mode_switch(self):
        stamp = lambda value: datetime.fromisoformat(value).timestamp()
        now = stamp("2026-01-01T00:00:00+00:00")
        routine = self.workspace.routines.save({"title": "월말", "instructions": "요약", "conversationId": self.chat["id"], "monthly": {"day": "last", "time": "09:00", "timeZone": "Asia/Seoul"}, "enabled": True}, now=now)
        restarted = AgentWorkspace(self.db, self.events.append)
        restarted.routines.tick(stamp("2026-04-15T00:00:00+00:00"))
        restarted.routines.tick(stamp("2026-04-15T00:00:01+00:00"))
        saved = restarted.get("routine", routine["id"])
        self.assertEqual(saved["monthly"], routine["monthly"])
        self.assertEqual(saved["nextAt"], stamp("2026-04-30T00:00:00+00:00"))
        self.assertEqual(len(restarted.all("message")), 1)
        restarted.routines.save({"id": routine["id"], "enabled": False}, now=now)
        resumed = restarted.routines.save({"id": routine["id"], "enabled": True}, now=stamp("2026-05-10T00:00:00+00:00"))
        self.assertEqual(resumed["nextAt"], stamp("2026-05-31T00:00:00+00:00"))
        for change in ({"intervalSeconds": 300}, {"weekly": {"weekdays": [0], "time": "09:00", "timeZone": "Asia/Seoul"}}):
            with self.assertRaises(ValueError):
                restarted.routines.save({"id": routine["id"], **change}, now=now)
        for day in (0, 32, True, "31", None):
            with self.subTest(day=day), self.assertRaises(ValueError):
                monthly_schedule({"day": day, "time": "09:00", "timeZone": "Asia/Seoul"})
        changed = restarted.routines.save({"id": routine["id"], "monthly": None, "intervalSeconds": 300, "nextAt": now + 300}, now=now)
        self.assertIsNone(changed["monthly"])

    def test_due_once_is_dispatched_once_with_a_durable_history(self):
        routine = self.routine()
        self.workspace.routines.tick(1999)
        self.assertEqual(self.workspace.all("message"), [])
        self.workspace.routines.tick(2000)
        self.workspace.routines.tick(2001)
        self.assertEqual(len(self.workspace.all("message")), 1)
        self.assertFalse(self.workspace.get("routine", routine["id"])["enabled"])
        self.assertEqual(self.workspace.routines.list()[0]["history"][0]["status"], "queued")
        restarted = AgentWorkspace(self.db, self.events.append)
        self.assertEqual(restarted.routines.list()[0]["history"][0]["status"], "interrupted")
        restarted.routines.tick(3000)
        self.assertEqual(len(restarted.all("message")), 1)

    def test_overdue_repeat_coalesces_missed_slots_without_a_catchup_storm(self):
        routine = self.routine(intervalSeconds=300)
        self.workspace.routines.tick(5000)
        self.assertEqual(len(self.workspace.all("message")), 1)
        self.assertEqual(self.workspace.get("routine", routine["id"])["nextAt"], 5300)
        self.workspace.routines.tick(5000)
        self.assertEqual(len(self.workspace.all("message")), 1)

    def test_active_agent_skips_schedule_and_blocks_manual_overlap(self):
        routine = self.routine(intervalSeconds=300)
        self.workspace.message_send({"conversationId": self.chat["id"], "body": "기존 작업", "clientOperationId": "existing"})
        self.workspace.routines.tick(2000)
        history = self.workspace.routines.list()[0]["history"]
        self.assertEqual(history[0]["status"], "skipped")
        with self.assertRaisesRegex(ValueError, "작업 중"):
            self.workspace.routines.run(routine["id"], "manual", 2100)
        self.assertEqual(len(self.workspace.all("message")), 1)

    def test_manual_runs_are_idempotent_even_after_completion(self):
        routine = self.routine(enabled=False)
        first = self.workspace.routines.run(routine["id"], "manual", 2100)
        self.assertEqual(self.workspace.routines.run(routine["id"], "manual", 2200), first)
        asyncio.run(self.workspace.call("workspace.runtime.delivery", {"id": first["messageId"], "agentId": self.agent["id"], "status": "completed"}))
        self.assertEqual(self.workspace.routines.list()[0]["history"][0]["status"], "completed")
        self.assertEqual(len([event for event in self.events if event["type"] == "workspace.execute"]), 1)

    def test_same_owner_busy_in_another_conversation_also_blocks_overlap(self):
        self.routine()
        other = self.workspace.agent_save({"name": "동료"})
        group = self.workspace.conversation_create({"members": [self.agent["id"], other["id"]]})
        self.workspace.message_send({"conversationId": group["id"], "body": "그룹 작업", "targets": [self.agent["id"]], "clientOperationId": "group-busy"})
        self.workspace.routines.tick(2000)
        self.assertEqual(self.workspace.routines.list()[0]["history"][0]["status"], "skipped")
        self.assertEqual(len(self.workspace.all("message")), 1)

    def test_pause_delete_and_archived_destination(self):
        routine = self.routine(intervalSeconds=300)
        self.workspace.routines.save({"id": routine["id"], "enabled": False}, now=1500)
        self.workspace.routines.tick(2000)
        self.assertEqual(self.workspace.all("message"), [])
        self.workspace.conversation_update({"id": self.chat["id"], "archived": True})
        result = self.workspace.routines.run(routine["id"], "archived", 2100)
        self.assertEqual(result["status"], "failed")
        self.assertIn("보관", result["error"])
        self.workspace.routines.delete(routine["id"])
        self.assertEqual(self.workspace.routines.list(), [])
        self.assertEqual(self.workspace.all("routine_run"), [])

    def test_invalid_intervals_dates_and_booleans_are_rejected(self):
        for values in ({"intervalSeconds": 299}, {"intervalSeconds": True}, {"nextAt": float("nan")}, {"nextAt": 500}, {"enabled": "true"}):
            with self.subTest(values=values), self.assertRaises(ValueError):
                self.routine(**values)
        self.assertEqual(self.workspace.all("routine"), [])

    def test_owner_limit_and_instruction_limit_do_not_partially_save(self):
        for index in range(50):
            self.routine(title="루틴 " + str(index), enabled=False)
        with self.assertRaisesRegex(ValueError, "최대 50개"):
            self.routine()
        self.assertEqual(len(self.workspace.all("routine")), 50)
        first = self.workspace.all("routine")[0]
        with self.assertRaises(ValueError):
            self.workspace.routines.save({"id": first["id"], "instructions": "x" * 15001}, now=1500)
        self.assertEqual(self.workspace.get("routine", first["id"])["instructions"], first["instructions"])

    def test_history_is_bounded_and_orphaned_dispatch_is_not_reexecuted(self):
        routine = self.routine(intervalSeconds=300)
        self.workspace.message_send({"conversationId": self.chat["id"], "body": "진행", "clientOperationId": "busy"})
        for index in range(25):
            self.workspace.routines.tick(2000 + index * 300)
        self.assertEqual(len(self.workspace.all("routine_run")), 20)
        orphan = {"id": "orphan", "routineId": routine["id"], "status": "dispatching", "createdAt": 10000}
        with self.db:
            self.workspace.put("routine_run", orphan)
        self.assertEqual(self.workspace.routines.list()[0]["history"][0]["status"], "interrupted")

    def test_history_page_keeps_the_callers_pending_changes_and_rollback(self):
        routine = self.routine()
        with self.db:
            self.workspace.put('routine_run', {'id': 'pending-history', 'routineId': routine['id'], 'status': 'failed', 'createdAt': 1001})
        self.db.execute('CREATE TABLE routine_pending (value TEXT)')
        self.db.execute('INSERT INTO routine_pending VALUES (?)', ('keep pending',))
        self.workspace.put('routine_run', {'id': 'pending-history', 'routineId': routine['id'], 'status': 'interrupted', 'createdAt': 1001})
        self.events.clear()
        result = self.workspace.routines.history_page({'id': routine['id']})
        self.assertEqual(result['items'][0]['status'], 'interrupted')
        self.assertTrue(self.db.in_transaction)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM routine_pending').fetchone()[0], 1)
        self.assertEqual(self.events, [])
        self.db.rollback()
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM routine_pending').fetchone()[0], 0)
        self.assertEqual(self.workspace.get('routine_run', 'pending-history')['status'], 'failed')

    def test_failed_history_page_does_not_rollback_the_callers_changes(self):
        routine = self.routine()
        self.db.execute('CREATE TABLE routine_pending (value TEXT)')
        self.db.execute('INSERT INTO routine_pending VALUES (?)', ('keep pending',))
        with self.assertRaisesRegex(ValueError, '이력이 변경'):
            self.workspace.routines.history_page({'id': routine['id'], 'cursor': {'id': 'missing', 'at': 1000, 'row': 1}})
        self.assertTrue(self.db.in_transaction)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM routine_pending').fetchone()[0], 1)
        self.db.rollback()

    def test_independent_history_page_closes_its_read_transaction_on_success_and_error(self):
        routine = self.routine()
        self.assertEqual(self.workspace.routines.history_page({'id': routine['id']}), {'items': [], 'nextCursor': None})
        self.assertFalse(self.db.in_transaction)
        with self.assertRaisesRegex(ValueError, '이력이 변경'):
            self.workspace.routines.history_page({'id': routine['id'], 'cursor': {'id': 'missing', 'at': 1000, 'row': 1}})
        self.assertFalse(self.db.in_transaction)


class WorkspaceRoutineLoopTests(unittest.IsolatedAsyncioTestCase):
    async def test_scheduler_wakes_on_a_saved_deadline_and_cancels_cleanly(self):
        db = sqlite3.connect(":memory:")
        delivered = asyncio.Event()
        workspace = AgentWorkspace(db, lambda event: delivered.set() if event["type"] == "workspace.execute" else None)
        agent = workspace.agent_save({"name": "예약 담당"})
        chat = workspace.conversation_create({"members": [agent["id"]]})
        task = asyncio.create_task(workspace.routines.loop())
        try:
            await asyncio.sleep(0)
            workspace.routines.save({"title": "깨우기", "instructions": "연결 검증", "conversationId": chat["id"], "enabled": True, "nextAt": time.time() + .02})
            await asyncio.wait_for(delivered.wait(), 2)
            self.assertEqual(len(workspace.all("message")), 1)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            db.close()
