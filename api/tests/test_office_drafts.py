import json
import sqlite3
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace_office_drafts import WorkspaceOfficeDrafts


class OfficeDraftsTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.db.execute('CREATE TABLE workspace_objects (kind TEXT, id TEXT, data TEXT, PRIMARY KEY(kind,id))')
        self.workspace = SimpleNamespace(db=self.db, put=lambda kind, item: self.db.execute('INSERT OR REPLACE INTO workspace_objects VALUES (?,?,?)', (kind, item['id'], json.dumps(item))))
        self.drafts = WorkspaceOfficeDrafts(self.workspace)
        self.params = {'attachmentId': 'fixture', 'revision': 'a' * 64, 'expectedRevision': 0, 'requestId': '1' * 32, 'edits': [{'index': 0, 'original': '원문', 'text': '수정'}], 'offset': 0, 'unsaved': True}

    def tearDown(self):
        self.db.close()

    def test_restore_uses_attachment_and_source_revision_after_a_new_instance(self):
        self.assertEqual(self.drafts.save(self.params), {'draftRevision': 1})
        restored = WorkspaceOfficeDrafts(self.workspace).read(self.params)['draft']
        self.assertEqual(restored['edits'], self.params['edits'])
        self.assertTrue(restored['unsaved'])
        self.assertIsNone(self.drafts.read({**self.params, 'revision': 'b' * 64})['draft'])
        self.assertIsNone(self.drafts.read({**self.params, 'attachmentId': 'another'})['draft'])

    def test_same_request_replay_and_conflicting_updates_preserve_stored_content(self):
        first = self.drafts.save(self.params)
        self.assertEqual(self.drafts.save(self.params), first)
        for values in ({'edits': []}, {'requestId': '2' * 32}):
            with self.assertRaises(ValueError):
                self.drafts.save({**self.params, **values})
        self.assertEqual(self.drafts.read(self.params)['draft']['edits'], self.params['edits'])
        cleared = {**self.params, 'requestId': '3' * 32, 'expectedRevision': 1, 'edits': [], 'unsaved': False}
        self.assertEqual(self.drafts.save(cleared), {'draftRevision': 2})
        with self.assertRaises(ValueError):
            self.drafts.save(self.params)
        self.assertEqual(self.drafts.read(self.params)['draft']['edits'], [])

    def test_invalid_edits_and_metadata_never_create_a_draft(self):
        edit = self.params['edits'][0]
        for change in ({'offset': 1}, {'offset': True}, {'unsaved': 1}, {'expectedRevision': False}, {'requestId': 'bad'}, {'edits': [edit, edit]}, {'edits': [{**edit, 'index': True}]}, {'edits': [{**edit, 'text': '금지\x01문자'}]}, {'edits': [{**edit, 'original': '\ud800'}]}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.drafts.save({**self.params, **change})
        self.assertIsNone(self.drafts.read(self.params)['draft'])

    def test_newline_and_tab_text_round_trips_without_normalizing_the_draft(self):
        params = {**self.params, 'edits': [{'index': 0, 'original': '원문', 'text': '\n첫\t둘\r\n끝\r'}]}
        self.drafts.save(params)
        self.assertEqual(self.drafts.read(params)['draft']['edits'], params['edits'])

    def test_storage_failure_rolls_back_without_returning_a_success_revision(self):
        original = self.workspace.put

        def failed(kind, item):
            original(kind, item)
            raise sqlite3.OperationalError('storage failure')

        with patch.object(self.workspace, 'put', side_effect=failed):
            with self.assertRaises(sqlite3.OperationalError):
                self.drafts.save(self.params)
        self.assertFalse(self.db.in_transaction)
        self.assertIsNone(self.drafts.read(self.params)['draft'])

    def test_global_and_per_attachment_caps_keep_existing_records(self):
        for count, attachment in ((20, 'fixture'), (1000, 'other')):
            with self.db:
                self.db.execute('DELETE FROM workspace_objects')
                self.db.executemany('INSERT INTO workspace_objects VALUES (?,?,?)', [('office_draft', str(index), json.dumps({'attachmentId': attachment})) for index in range(count)])
            with self.assertRaisesRegex(ValueError, '한도'):
                self.drafts.save(self.params)
            self.assertEqual(self.db.execute('SELECT COUNT(*) FROM workspace_objects').fetchone()[0], count)

    def test_corrupt_stored_metadata_is_not_silently_replaced(self):
        self.drafts.save(self.params)
        identity = self.drafts.key(self.params)
        with self.db:
            self.db.execute("UPDATE workspace_objects SET data=json_set(data,'$.draftRevision',0) WHERE id=?", (identity,))
        with self.assertRaises(ValueError):
            self.drafts.read(self.params)
        with self.assertRaises(ValueError):
            self.drafts.save({**self.params, 'expectedRevision': 1, 'requestId': '2' * 32})

    def test_version_list_filters_attachments_and_uses_a_bounded_cursor(self):
        with self.db:
            for index in range(21):
                revision = format(index, '064x')
                item = {'id': self.drafts.key({**self.params, 'revision': revision}), 'attachmentId': 'fixture', 'baseRevision': revision, 'draftRevision': 1, 'edits': self.params['edits'], 'offset': 0, 'unsaved': True, 'updatedAt': 1}
                self.workspace.put('office_draft', item)
        page = self.drafts.list_versions(self.params)
        self.assertEqual(len(page['items']), 20)
        self.assertIsInstance(page['nextCursor'], str)
        last = self.drafts.list_versions({**self.params, 'cursor': page['nextCursor']})
        self.assertEqual(len(last['items']), 1)
        self.assertIsNone(last['nextCursor'])
        self.assertEqual(len({item['baseRevision'] for item in page['items'] + last['items']}), 21)
        self.assertEqual(self.drafts.list_versions({**self.params, 'attachmentId': 'other'}), {'items': [], 'nextCursor': None})
        for cursor in (False, '', '0', '-1', '9223372036854775808'):
            with self.assertRaises(ValueError):
                self.drafts.list_versions({**self.params, 'cursor': cursor})

    def test_discard_retains_a_revision_to_block_stale_saves_and_replays_safely(self):
        self.drafts.save(self.params)
        discard = {**self.params, 'expectedRevision': 1, 'requestId': '2' * 32}
        result = self.drafts.discard(discard)
        self.assertEqual(result, {'discarded': True, 'draftRevision': 2})
        self.assertEqual(self.drafts.discard(discard), result)
        self.assertEqual(self.drafts.list_versions(self.params)['items'], [])
        self.assertTrue(self.drafts.read(self.params)['draft']['discarded'])
        with self.assertRaises(ValueError):
            self.drafts.save(self.params)
        self.drafts.save({**self.params, 'expectedRevision': 2, 'requestId': '3' * 32})
        with self.assertRaises(ValueError):
            self.drafts.discard(discard)
        self.assertEqual(self.drafts.read(self.params)['draft']['edits'], self.params['edits'])
        self.assertEqual(len(self.drafts.list_versions(self.params)['items']), 1)

    def test_discard_checks_scope_and_revision_without_erasing_a_different_draft(self):
        self.drafts.save(self.params)
        for change in ({'expectedRevision': 0}, {'expectedRevision': 2}, {'attachmentId': 'other', 'expectedRevision': 1}, {'revision': 'b' * 64, 'expectedRevision': 1}):
            with self.assertRaises(ValueError):
                self.drafts.discard({**self.params, **change})
        self.assertEqual(self.drafts.read(self.params)['draft']['edits'], self.params['edits'])

    def test_reactivating_a_discarded_draft_rechecks_capacity(self):
        self.drafts.save(self.params)
        self.drafts.discard({**self.params, 'expectedRevision': 1, 'requestId': '2' * 32})
        for index in range(20):
            self.drafts.save({**self.params, 'revision': format(index, '064x')})
        with self.assertRaisesRegex(ValueError, '한도'):
            self.drafts.save({**self.params, 'expectedRevision': 2, 'requestId': '3' * 32})
        self.assertTrue(self.drafts.read(self.params)['draft']['discarded'])

    def test_discard_storage_failure_preserves_the_previous_content(self):
        self.drafts.save(self.params)
        original = self.workspace.put

        def failed(kind, item):
            original(kind, item)
            raise sqlite3.OperationalError('discard failure')

        with patch.object(self.workspace, 'put', side_effect=failed):
            with self.assertRaises(sqlite3.OperationalError):
                self.drafts.discard({**self.params, 'expectedRevision': 1, 'requestId': '2' * 32})
        record = self.drafts.read(self.params)['draft']
        self.assertEqual(record['draftRevision'], 1)
        self.assertEqual(record['edits'], self.params['edits'])
