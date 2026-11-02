import asyncio
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace


class WorkspaceOwnershipTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.db = sqlite3.connect(":memory:")
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        self.a = self.w.agent_save({"name": "구현", "projectRoot": self.directory.name})
        self.b = self.w.agent_save({"name": "동료", "projectRoot": self.directory.name})
        self.chat = self.w.conversation_create({"members": [self.a["id"], self.b["id"]]})
        self.message = self.w.message_send({"conversationId": self.chat["id"], "targets": [self.a["id"], self.b["id"]], "body": "분담", "clientOperationId": "root"})
        for agent in (self.a, self.b):
            asyncio.run(self.w.call("workspace.runtime.delivery", {"id": self.message["id"], "agentId": agent["id"], "status": "running"}))

    def tearDown(self):
        self.db.close()
        self.directory.cleanup()

    def scope(self, agent=None, **values):
        return {"conversationId": self.chat["id"], "agentId": (agent or self.a)["id"], "messageId": self.message["id"], "expectedProjectRoot": self.directory.name, **values}

    def test_permission_check_covers_two_hundred_files_in_one_write_transaction(self):
        files = ['owned-' + str(index) + '.py' for index in range(200)]
        self.w.ownership.claim(self.scope(files=files[:100]))
        self.w.ownership.claim(self.scope(files=files[100:]))
        original = self.w.all

        def locked_owners(kind):
            if kind == 'file_owner':
                self.assertTrue(self.db.in_transaction)
            return original(kind)

        with patch.object(self.w, 'all', side_effect=locked_owners):
            self.assertTrue(self.w.ownership.check(self.scope(files=files, messageIds=[self.message['id']]))['allowed'])
        self.assertFalse(self.db.in_transaction)
        with self.assertRaises(ValueError):
            self.w.ownership.check(self.scope(files=files + ['overflow.py'], messageIds=[self.message['id']]))
        with self.assertRaises(ValueError):
            self.w.ownership.claim(self.scope(files=files[:101]))
        self.assertEqual(len(self.w.ownership.list(self.scope())), 200)

    def test_check_does_not_commit_or_rollback_a_callers_transaction(self):
        self.w.ownership.claim(self.scope(files=['owned.py']))
        self.db.execute('CREATE TABLE ownership_pending (value TEXT)')
        for permitted in (True, False):
            self.db.execute('INSERT INTO ownership_pending VALUES (?)', ('pending',))
            if permitted:
                result = self.w.ownership.check(self.scope(files=['owned.py'], messageIds=[self.message['id']]))
                self.assertEqual(result, {'allowed': True})
            else:
                with self.assertRaisesRegex(ValueError, '미배정'):
                    self.w.ownership.check(self.scope(files=['unowned.py'], messageIds=[self.message['id']]))
            self.assertTrue(self.db.in_transaction)
            self.assertEqual(self.db.execute('SELECT COUNT(*) FROM ownership_pending').fetchone()[0], 1)
            self.db.rollback()
            self.assertEqual(self.db.execute('SELECT COUNT(*) FROM ownership_pending').fetchone()[0], 0)

    def test_standalone_failed_check_closes_its_transaction(self):
        with self.assertRaisesRegex(ValueError, '미배정'):
            self.w.ownership.check(self.scope(files=['unowned.py'], messageIds=[self.message['id']]))
        self.assertFalse(self.db.in_transaction)

    def test_claim_conflicts_are_atomic_and_project_scoped(self):
        self.w.ownership.claim(self.scope(files=["src/a.py"]))
        with self.assertRaisesRegex(ValueError, "소유한 파일"):
            self.w.ownership.claim(self.scope(self.b, files=["src/b.py", "src/A.py"]))
        self.assertEqual([item["path"] for item in self.w.ownership.list(self.scope())], ["src/a.py"])
        self.w.ownership.claim(self.scope(self.b, files=["src/b.py"]))
        self.assertEqual(len(self.w.ownership.list(self.scope())), 2)
        with self.assertRaisesRegex(ValueError, "새 에이전트"):
            self.w.ownership.check_legacy(self.directory.name, {"workers": [{"ownedFiles": ["src/A.py"]}]})
        self.w.ownership.check_legacy(self.directory.name, {"workers": [{"ownedFiles": ["other.py"]}]})
        self.assertEqual(self.w.ownership.release(self.scope(messageIds=["old-message"]))["released"], 0)
        self.assertEqual(self.w.ownership.release(self.scope(messageIds=[self.message["id"]]))["released"], 1)
        self.w.ownership.claim(self.scope(self.b, files=["src/a.py"]))

    def test_legacy_check_rejects_file_creation_or_replacement_during_lookup(self):
        target = Path(self.directory.name) / 'legacy.py'
        replacement = Path(self.directory.name) / 'replacement.py'
        original = self.w.all
        for existing in (False, True):
            with self.subTest(existing=existing):
                if target.exists():
                    target.unlink()
                if existing:
                    target.write_text('original', encoding='utf-8')
                replacement.write_text('replacement', encoding='utf-8')

                def changed(kind):
                    result = original(kind)
                    if kind == 'file_owner':
                        replacement.replace(target)
                    return result

                self.events.clear()
                with patch.object(self.w, 'all', side_effect=changed):
                    with self.assertRaisesRegex(ValueError, 'CLI 배정 확인 중'):
                        self.w.ownership.check_legacy(self.directory.name, {'workers': [{'ownedFiles': ['legacy.py']}]})
                self.assertEqual(self.events, [])
                self.assertEqual(original('file_owner'), [])

    def test_legacy_check_rejects_plan_mutation_after_conflict_lookup(self):
        plan = {'workers': [{'ownedFiles': ['original.py']}]}

        def changed():
            plan['workers'][0]['ownedFiles'] = ['changed.py']
            return iter(())

        with patch.object(self.w.ownership, 'legacy_runs', side_effect=changed):
            with self.assertRaisesRegex(ValueError, '소유 파일 계획'):
                self.w.ownership.check_legacy(self.directory.name, plan)

    def test_legacy_check_rechecks_earlier_file_after_later_owner_scan(self):
        first = Path(self.directory.name) / 'first.py'
        replacement = Path(self.directory.name) / 'next.py'
        first.write_text('original', encoding='utf-8')
        replacement.write_text('replacement', encoding='utf-8')

        def changed():
            replacement.replace(first)
            return iter(())

        with patch.object(self.w.ownership, 'legacy_runs', side_effect=changed):
            with self.assertRaisesRegex(ValueError, 'CLI 배정 확인 중'):
                self.w.ownership.check_legacy(self.directory.name, {'workers': [{'ownedFiles': ['first.py', 'second.py']}]})

    def test_claim_rechecks_original_paths_after_conflict_lookup(self):
        original = self.w.all
        changed = False

        def owners(kind):
            nonlocal changed
            result = original(kind)
            if kind == 'file_owner':
                changed = True
            return result

        def canonical(root, value):
            return 'changed.py' if changed and value == 'requested.py' else value

        self.events.clear()
        with patch.object(self.w, 'all', side_effect=owners), patch('apps.domains.workspace_ownership.canonical_file', side_effect=canonical):
            with self.assertRaisesRegex(ValueError, '배정 확인 중 파일'):
                self.w.ownership.claim(self.scope(files=['requested.py']))
        self.assertEqual(self.w.ownership.list(self.scope()), [])
        self.assertFalse(self.events)
        self.assertFalse(self.db.in_transaction)

    def test_claim_rejects_file_creation_or_replacement_during_owner_lookup(self):
        original = self.w.all
        target = Path(self.directory.name) / 'requested.py'
        for existed in (False, True):
            if existed:
                target.write_text('before', encoding='utf-8')
            replacement = Path(self.directory.name) / 'replacement.py'
            replacement.write_text('after', encoding='utf-8')

            def owners(kind):
                result = original(kind)
                if kind == 'file_owner':
                    replacement.replace(target)
                return result

            self.events.clear()
            with patch.object(self.w, 'all', side_effect=owners):
                with self.assertRaisesRegex(ValueError, '배정 확인 중 파일'):
                    self.w.ownership.claim(self.scope(files=['requested.py']))
            self.assertEqual(self.w.ownership.list(self.scope()), [])
            self.assertFalse(self.events)
            self.assertFalse(self.db.in_transaction)
            target.unlink()

    def test_claim_write_failure_rolls_back_every_assignment_without_publishing(self):
        original = self.w.put

        def put(kind, item):
            if kind == 'file_owner' and item['path'] == 'second.py':
                raise sqlite3.OperationalError('storage failure')
            return original(kind, item)

        self.events.clear()
        with patch.object(self.w, 'put', side_effect=put):
            with self.assertRaises(sqlite3.OperationalError):
                self.w.ownership.claim(self.scope(files=['first.py', 'second.py']))
        self.assertEqual(self.w.ownership.list(self.scope()), [])
        self.assertFalse(self.events)
        self.assertFalse(self.db.in_transaction)

    def test_claim_and_release_publish_only_after_transaction_completion(self):
        events = []

        def committed(event):
            self.assertFalse(self.db.in_transaction)
            events.append(event)

        with patch.object(self.w, 'emit', side_effect=committed):
            self.w.ownership.claim(self.scope(files=['owned.py']))
            result = self.w.ownership.release(self.scope(messageIds=[self.message['id']]))
        self.assertEqual(result, {'released': 1})
        self.assertEqual([event['type'] for event in events], ['workspace.updated', 'workspace.file_owner.released'])

    def test_release_failure_rolls_back_all_deletions_without_publishing(self):
        self.w.ownership.claim(self.scope(files=['first.py', 'second.py']))
        self.db.execute("CREATE TRIGGER reject_release BEFORE DELETE ON workspace_objects WHEN OLD.kind='file_owner' AND json_extract(OLD.data,'$.path')='second.py' BEGIN SELECT RAISE(ABORT,'release failure'); END")
        self.events.clear()
        with self.assertRaises(sqlite3.IntegrityError):
            self.w.ownership.release(self.scope(messageIds=[self.message['id']]))
        self.assertEqual([item['path'] for item in self.w.ownership.list(self.scope())], ['first.py', 'second.py'])
        self.assertFalse(self.events)
        self.assertFalse(self.db.in_transaction)

    def test_late_release_of_previous_message_preserves_a_new_assignment(self):
        self.w.ownership.claim(self.scope(files=['owned.py']))
        newer = self.w.message_send({'conversationId': self.chat['id'], 'targets': [self.a['id']], 'body': '다음 작업', 'clientOperationId': 'new-assignment'})
        asyncio.run(self.w.call('workspace.runtime.delivery', {'id': newer['id'], 'agentId': self.a['id'], 'status': 'running'}))
        self.w.ownership.claim(self.scope(files=['owned.py'], messageId=newer['id']))
        self.events.clear()
        self.assertEqual(self.w.ownership.release(self.scope(messageIds=[self.message['id']])), {'released': 0})
        self.assertEqual(self.w.ownership.list(self.scope())[0]['messageId'], newer['id'])
        self.assertFalse(self.events)
        self.assertEqual(self.w.ownership.check(self.scope(files=['owned.py'], messageIds=[newer['id']])), {'allowed': True})

    def test_paths_permissions_cancel_and_restart_do_not_leave_stale_claims(self):
        for files in (["../outside.py"], ["C:/outside.py"], ["src/a.py", "src/A.py"], ["."]):
            with self.assertRaises(ValueError):
                self.w.ownership.claim(self.scope(files=files))
        self.w.ownership.claim(self.scope(files=["new.py"]))
        self.w.cancel_messages(self.chat["id"])
        with self.assertRaisesRegex(ValueError, "진행 중"):
            self.w.ownership.claim(self.scope(files=["another.py"]))
        restarted = AgentWorkspace(self.db, self.events.append)
        self.assertEqual(restarted.ownership.list(self.scope()), [])

    def test_another_conversation_and_project_change_cannot_reuse_ownership(self):
        other = self.w.conversation_create({"members": [self.a["id"]]})
        with self.assertRaises(ValueError):
            self.w.ownership.claim(self.scope(conversationId=other["id"], files=["a.py"]))
        with self.assertRaisesRegex(ValueError, "프로젝트가 변경"):
            self.w.ownership.claim(self.scope(expectedProjectRoot=str(Path(self.directory.name).parent), files=["a.py"]))

    def test_active_legacy_cli_assignments_block_new_claims(self):
        self.db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, data TEXT NOT NULL)")
        run = {"projectRoot": self.directory.name, "status": "running", "workers": [{"ownedFiles": ["src/a.py"]}]}
        self.db.execute("INSERT INTO runs VALUES (?,?)", ("legacy", json.dumps(run)))
        with self.assertRaisesRegex(ValueError, "기존 CLI"):
            self.w.ownership.claim(self.scope(files=["src/a.py"]))
        run["status"] = "completed"
        self.db.execute("UPDATE runs SET data=?", (json.dumps(run),))
        self.w.ownership.claim(self.scope(files=["src/a.py"]))

    def test_change_checks_accept_only_owned_relative_or_absolute_project_files(self):
        self.w.ownership.claim(self.scope(files=["src/a.py"]))
        self.assertTrue(self.w.ownership.check(self.scope(files=[str(Path(self.directory.name) / "src/a.py")]))["allowed"])
        for params in (self.scope(files=["unowned.py"]), self.scope(self.b, files=["src/a.py"]), self.scope(files=[str(Path(self.directory.name).parent / "outside.py")])):
            with self.assertRaises(ValueError):
                self.w.ownership.check(params)

    def test_invalid_or_cancelled_check_does_not_inspect_other_file_owners(self):
        def no_owner_scan(kind):
            raise AssertionError("거절할 요청에서 전체 소유권을 조회했습니다.")

        original = self.w.all
        self.w.all = no_owner_scan
        try:
            for values in ({"files": [None]}, {"files": ["../outside.py"]}, {"files": [str(Path(self.directory.name).parent / "outside.py")]}, {"files": ["."]}, {"files": ["owned.py"], "messageIds": []}, {"files": ["owned.py"], "messageIds": [False]}):
                with self.subTest(values=values), self.assertRaises(ValueError):
                    self.w.ownership.check(self.scope(**values))
        finally:
            self.w.all = original
        self.w.cancel_messages(self.chat["id"])
        self.w.all = no_owner_scan
        try:
            with self.assertRaisesRegex(ValueError, "중단"):
                self.w.ownership.check(self.scope(files=["owned.py"], messageIds=[self.message["id"]]))
        finally:
            self.w.all = original

    def test_path_target_change_during_other_owner_lookup_is_rejected(self):
        changed = False
        original = self.w.all

        def owners(kind):
            nonlocal changed
            result = original(kind)
            if kind == 'file_owner':
                changed = True
            return result

        with patch.object(self.w, 'all', side_effect=owners), patch.object(self.w.ownership, 'physical_path', return_value='fixture-path'), patch("apps.domains.workspace_ownership.canonical_file", side_effect=lambda root, value: 'changed.py' if changed else 'owned.py') as canonical:
            with self.assertRaisesRegex(ValueError, "확인 중 파일 경로"):
                self.w.ownership.check(self.scope(files=["link.py"], messageIds=[self.message["id"]]))
        self.assertEqual(canonical.call_count, 2)

    def test_check_rejects_file_creation_or_replacement_during_owner_lookup(self):
        target = Path(self.directory.name) / 'owned.py'
        self.w.ownership.claim(self.scope(files=['owned.py']))
        original = self.w.all
        for existed in (False, True):
            if existed:
                target.write_text('before', encoding='utf-8')
            replacement = Path(self.directory.name) / 'replacement.py'
            replacement.write_text('after', encoding='utf-8')

            def owners(kind):
                result = original(kind)
                if kind == 'file_owner':
                    replacement.replace(target)
                return result

            with patch.object(self.w, 'all', side_effect=owners):
                with self.assertRaisesRegex(ValueError, '확인 중 파일 경로나 실제 파일'):
                    self.w.ownership.check(self.scope(files=['owned.py'], messageIds=[self.message['id']]))
            self.assertFalse(self.db.in_transaction)
            self.assertEqual(len(self.w.ownership.list(self.scope())), 1)
            target.unlink()

    def test_check_rechecks_earlier_files_after_later_owner_validation(self):
        first = Path(self.directory.name) / 'first.py'
        second = Path(self.directory.name) / 'second.py'
        first.write_text('first', encoding='utf-8')
        second.write_text('second', encoding='utf-8')
        self.w.ownership.claim(self.scope(files=['first.py', 'second.py']))
        replacement = Path(self.directory.name) / 'replacement.py'
        replacement.write_text('replacement', encoding='utf-8')
        original = self.w.ownership.owner_path
        second_visits = 0

        def owner_path(item):
            nonlocal second_visits
            result = original(item)
            if item['path'] == 'second.py':
                second_visits += 1
                if second_visits == 2:
                    replacement.replace(first)
            return result

        with patch.object(self.w.ownership, 'owner_path', side_effect=owner_path):
            with self.assertRaisesRegex(ValueError, '확인 중 파일 경로나 실제 파일'):
                self.w.ownership.check(self.scope(files=['first.py', 'second.py'], messageIds=[self.message['id']]))
        self.assertEqual(second_visits, 2)
        self.assertFalse(self.db.in_transaction)

    def test_check_rechecks_the_original_absolute_alias(self):
        self.w.ownership.claim(self.scope(files=['owned.py']))
        entry = Path(self.directory.name) / 'alias.py'
        original_resolve = Path.resolve
        changed = False

        def resolve(path, *args, **kwargs):
            if path == entry:
                return Path(self.directory.name) / ('different.py' if changed else 'owned.py')
            return original_resolve(path, *args, **kwargs)

        def legacy():
            nonlocal changed
            changed = True
            return iter(())

        with patch.object(Path, 'resolve', resolve), patch.object(self.w.ownership, 'legacy_runs', side_effect=legacy):
            with self.assertRaisesRegex(ValueError, '확인 중 파일 경로나 실제 파일'):
                self.w.ownership.check(self.scope(files=[str(entry)], messageIds=[self.message['id']]))

    def test_check_revalidates_active_delivery_before_returning_permission(self):
        self.w.ownership.claim(self.scope(files=['owned.py']))
        original = self.w.ownership.active_message
        count = 0

        def active(*args):
            nonlocal count
            count += 1
            if count == 2:
                raise ValueError('중단된 담당 작업')
            return original(*args)

        with patch.object(self.w.ownership, 'active_message', side_effect=active):
            with self.assertRaisesRegex(ValueError, '중단된 담당 작업'):
                self.w.ownership.check(self.scope(files=['owned.py'], messageIds=[self.message['id']]))
        self.assertEqual(count, 2)
        self.assertFalse(self.db.in_transaction)

    def test_preapproval_checks_require_current_delivery_and_current_message_ownership(self):
        self.w.ownership.claim(self.scope(files=["owned.py"]))
        self.assertTrue(self.w.ownership.check(self.scope(files=["owned.py"], messageIds=[self.message["id"]]))["allowed"])
        newer = self.w.message_send({"conversationId": self.chat["id"], "targets": [self.a["id"]], "body": "새 작업", "clientOperationId": "new-task"})
        with self.assertRaises(ValueError):
            self.w.ownership.check(self.scope(files=["owned.py"], messageIds=[newer["id"]]))
        self.w.cancel_messages(self.chat["id"])
        with self.assertRaisesRegex(ValueError, "중단"):
            self.w.ownership.check(self.scope(files=["owned.py"], messageIds=[self.message["id"]]))
