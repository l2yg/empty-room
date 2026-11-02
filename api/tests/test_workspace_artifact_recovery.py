import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace
from apps.domains.workspace_artifact_recovery import WorkspaceArtifactRecovery


class WorkspaceArtifactRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        self.agent = self.w.agent_save({'name': '담당'})
        self.chat = self.w.conversation_create({'members': [self.agent['id']]})
        self.recovery = WorkspaceArtifactRecovery(self.w)
        self.params = {'id': 'missing-tool-record', 'conversationId': self.chat['id'], 'senderId': self.agent['id']}
        self.events.clear()

    def tearDown(self):
        self.db.close()

    def test_restore_checks_membership_under_write_transaction_and_publishes_after_commit(self):
        original = self.w.get

        def locked_get(kind, identity):
            if kind == 'conversation':
                self.assertTrue(self.db.in_transaction)
            return original(kind, identity)

        def committed_event(event):
            self.assertFalse(self.db.in_transaction)
            self.events.append(event)

        with patch.object(self.w, 'get', side_effect=locked_get), patch.object(self.w, 'emit', side_effect=committed_event):
            result = self.recovery.restore_record(self.params)
        self.assertFalse(self.db.in_transaction)
        self.assertEqual(result['status'], 'failed')
        self.assertEqual(result['details']['type'], 'artifactRecovery')
        self.assertEqual(len(self.events), 1)
        self.assertFalse(any(event['type'] == 'workspace.execute' for event in self.events))
        self.assertEqual(self.recovery.restore_record(self.params), result)
        self.assertEqual(len(self.events), 1)

    def test_removed_member_cannot_create_a_recovery_record(self):
        with self.db:
            self.w.put('conversation', {**self.chat, 'members': []})
        with self.assertRaisesRegex(ValueError, '참여자'):
            self.recovery.restore_record(self.params)
        self.assertIsNone(self.db.execute("SELECT 1 FROM workspace_objects WHERE kind='message' AND id=?", (self.params['id'],)).fetchone())
        self.assertFalse(self.events)

    def test_existing_record_with_another_scope_is_preserved(self):
        result = self.recovery.restore_record(self.params)
        second = self.w.conversation_create({'members': [self.agent['id']]})
        self.events.clear()
        with self.assertRaisesRegex(ValueError, '기존 실행 기록'):
            self.recovery.restore_record({**self.params, 'conversationId': second['id']})
        self.assertEqual(self.w.get('message', result['id']), result)
        self.assertFalse(self.events)

    def test_storage_failure_does_not_publish_a_recovery_message(self):
        with patch.object(self.w, 'put', side_effect=sqlite3.OperationalError('storage failure')):
            with self.assertRaises(sqlite3.OperationalError):
                self.recovery.restore_record(self.params)
        self.assertFalse(self.db.in_transaction)
        self.assertFalse(self.events)
        self.assertIsNone(self.db.execute("SELECT 1 FROM workspace_objects WHERE kind='message' AND id=?", (self.params['id'],)).fetchone())
