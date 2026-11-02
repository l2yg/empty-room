import asyncio
import copy
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace
from apps.domains.workspace_office_drafts import WorkspaceOfficeDrafts
from apps.domains.workspace_office_proposals import WorkspaceOfficeProposals


class OfficeProposalsTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        self.agent = self.w.agent_save({'name': '편집', 'canCommunicate': True})
        self.chat = self.w.conversation_create({'members': [self.agent['id']]})
        self.message = self.w.message_send({'conversationId': self.chat['id'], 'targets': [self.agent['id']], 'body': '본문 수정 제안', 'clientOperationId': 'office-proposal'})
        asyncio.run(self.w.call('workspace.runtime.delivery', {'id': self.message['id'], 'agentId': self.agent['id'], 'status': 'running'}))
        self.params = {'conversationId': self.chat['id'], 'agentId': self.agent['id'], 'rootId': self.message['id'], 'sourceMessageId': self.message['id'], 'fileId': 'file', 'revision': 'a' * 64, 'title': '문구 수정', 'edits': [{'index': 0, 'original': '원문', 'text': '변경'}], 'operationId': 'operation'}
        self.source = {'id': 'file', 'attachment': {'id': 'attachment', 'path': '/fixture/source.docx', 'name': 'source.docx'}}

        async def checked(action, params):
            return {'revision': params['revision'], 'edits': copy.deepcopy(params['edits'])} if action == 'review' else {'revision': 'a' * 64, 'fields': [{'index': 0, 'text': '원문', 'editable': True}], 'nextOffset': None}

        self.sources = patch.object(self.w.file_shares, 'runtime', side_effect=lambda params: copy.deepcopy(self.source))
        self.reviews = patch.object(self.w.office_edits, 'call', new=AsyncMock(side_effect=checked))
        self.sources.start()
        self.reviews.start()
        self.proposals = WorkspaceOfficeProposals(self.w)
        self.events.clear()

    def tearDown(self):
        self.reviews.stop()
        self.sources.stop()
        self.db.close()

    def test_create_replay_and_changed_operation_never_apply_to_the_draft(self):
        result = asyncio.run(self.proposals.create(self.params))
        self.assertEqual(result['status'], 'pending')
        self.assertEqual(self.proposals.get({'attachmentId': 'attachment', 'revision': 'a' * 64, 'proposalId': result['id']})['edits'], self.params['edits'])
        self.assertIsNone(WorkspaceOfficeDrafts(self.w).read({'attachmentId': 'attachment', 'revision': 'a' * 64})['draft'])
        count = len(self.events)
        replay = asyncio.run(self.proposals.create(self.params))
        self.assertEqual(replay['id'], result['id'])
        self.assertEqual(len(self.events), count)
        with self.assertRaises(ValueError):
            asyncio.run(self.proposals.create({**self.params, 'title': '다른 제안'}))

    def test_scope_is_rechecked_after_review_before_a_proposal_is_stored(self):
        async def revoked(action, params):
            self.w.agent_save({'id': self.agent['id'], 'canCommunicate': False})
            return {'revision': params['revision'], 'edits': params['edits']}

        self.w.office_edits.call.side_effect = revoked
        with self.assertRaises(ValueError):
            asyncio.run(self.proposals.create(self.params))
        self.assertEqual(self.w.all('office_proposal'), [])
        self.assertFalse(any(event.get('kind') == 'office_proposal' for event in self.events))

    def test_changed_attachment_after_review_is_not_registered(self):
        async def replaced(action, params):
            self.source['attachment']['path'] = '/fixture/replaced.docx'
            return {'revision': params['revision'], 'edits': params['edits']}

        self.w.office_edits.call.side_effect = replaced
        with self.assertRaisesRegex(ValueError, '연결'):
            asyncio.run(self.proposals.create(self.params))
        self.assertEqual(self.w.all('office_proposal'), [])

    def test_accept_requires_the_exact_proposal_content_in_the_expected_draft(self):
        result = asyncio.run(self.proposals.create(self.params))
        scope = {'attachmentId': 'attachment', 'revision': 'a' * 64, 'proposalId': result['id']}
        with self.assertRaises(ValueError):
            self.proposals.resolve({**scope, 'approved': True, 'expectedRevision': 1})
        WorkspaceOfficeDrafts(self.w).save({**scope, 'expectedRevision': 0, 'requestId': '1' * 32, 'edits': self.params['edits'], 'offset': 0, 'unsaved': True})
        with self.assertRaises(ValueError):
            self.proposals.resolve({**scope, 'approved': True, 'expectedRevision': 2})
        self.assertEqual(self.proposals.resolve({**scope, 'approved': True, 'expectedRevision': 1}), {'status': 'accepted'})
        self.assertEqual(self.proposals.resolve({**scope, 'approved': True, 'expectedRevision': 1}), {'status': 'accepted'})
        with self.assertRaises(ValueError):
            self.proposals.resolve({**scope, 'approved': False})
        self.assertEqual(self.proposals.list(scope), {'items': []})

    def test_rejection_does_not_need_a_draft_and_cross_attachment_get_is_rejected(self):
        result = asyncio.run(self.proposals.create(self.params))
        scope = {'attachmentId': 'attachment', 'revision': 'a' * 64, 'proposalId': result['id']}
        with self.assertRaises(ValueError):
            self.proposals.get({**scope, 'attachmentId': 'another'})
        self.assertEqual(self.proposals.resolve({**scope, 'approved': False}), {'status': 'rejected'})

    def test_style_only_proposal_requires_exact_false_null_and_omitted_properties(self):
        edit = {**self.params['edits'][0], 'text': '원문', 'bold': False, 'italic': None, 'strike': False, 'doubleStrike': None, 'verticalAlignment': 'baseline', 'fontSize': 12.5, 'underline': 'none', 'color': '123ABC', 'fontFamily': '글꼴', 'highlight': 'none', 'alignment': 'center', 'spaceBefore': 0, 'spaceAfter': None, 'lineSpacing': {'rule': 'auto', 'value': 276}, 'indentLeft': -12, 'indentFirstLine': 0}
        result = asyncio.run(self.proposals.create({**self.params, 'edits': [edit]}))
        scope = {'attachmentId': 'attachment', 'revision': 'a' * 64, 'proposalId': result['id']}
        drafts = WorkspaceOfficeDrafts(self.w)
        variants = [{key: value for key, value in edit.items() if key != 'bold'}, {**edit, 'bold': None}, {key: value for key, value in edit.items() if key != 'italic'}, {**edit, 'italic': False}, {key: value for key, value in edit.items() if key != 'fontSize'}, {**edit, 'fontSize': None}]
        variants.extend([{key: value for key, value in edit.items() if key != 'underline'}, {**edit, 'underline': None}])
        variants.extend([{key: value for key, value in edit.items() if key != 'color'}, {**edit, 'color': None}, {**edit, 'color': 'auto'}])
        variants.extend([{key: value for key, value in edit.items() if key != 'fontFamily'}, {**edit, 'fontFamily': None}])
        variants.extend([{key: value for key, value in edit.items() if key != 'alignment'}, {**edit, 'alignment': None}])
        variants.extend([{key: value for key, value in edit.items() if key != 'spaceBefore'}, {**edit, 'spaceBefore': None}, {key: value for key, value in edit.items() if key != 'spaceAfter'}, {**edit, 'spaceAfter': 0}])
        variants.extend([{key: value for key, value in edit.items() if key != 'lineSpacing'}, {**edit, 'lineSpacing': None}, {**edit, 'lineSpacing': {'rule': 'exact', 'value': 276}}, {**edit, 'lineSpacing': {'rule': 'auto', 'value': 240}}])
        variants.extend([{key: value for key, value in edit.items() if key != 'indentLeft'}, {**edit, 'indentLeft': None}, {**edit, 'indentFirstLine': None}])
        variants.extend([{key: value for key, value in edit.items() if key != 'highlight'}, {**edit, 'highlight': None}, {**edit, 'highlight': 'yellow'}])
        variants.extend([{key: value for key, value in edit.items() if key != 'strike'}, {**edit, 'strike': None}, {key: value for key, value in edit.items() if key != 'verticalAlignment'}, {**edit, 'verticalAlignment': None}, {**edit, 'verticalAlignment': 'superscript'}])
        for version, changed in enumerate(variants, 1):
            drafts.save({**scope, 'expectedRevision': version - 1, 'requestId': format(version, '032x'), 'edits': [changed], 'offset': 0, 'unsaved': True})
            with self.subTest(changed=changed), self.assertRaisesRegex(ValueError, '보관되지'):
                self.proposals.resolve({**scope, 'approved': True, 'expectedRevision': version})
            self.assertEqual(self.proposals.get(scope)['status'], 'pending')
        drafts.save({**scope, 'expectedRevision': len(variants), 'requestId': 'f' * 32, 'edits': [edit], 'offset': 0, 'unsaved': True})
        self.assertEqual(self.proposals.resolve({**scope, 'approved': True, 'expectedRevision': len(variants) + 1}), {'status': 'accepted'})
        self.assertEqual(drafts.read(scope)['draft']['edits'], [edit])

    def test_partial_accept_requires_only_selected_edits_and_replay_preserves_the_selection(self):
        first = self.params['edits'][0]
        second = {'index': 1, 'original': '다음 원문', 'text': '다음 변경'}
        result = asyncio.run(self.proposals.create({**self.params, 'edits': [first, second]}))
        scope = {'attachmentId': 'attachment', 'revision': 'a' * 64, 'proposalId': result['id']}
        WorkspaceOfficeDrafts(self.w).save({**scope, 'expectedRevision': 0, 'requestId': '1' * 32, 'edits': [second], 'offset': 0, 'unsaved': True})
        for selected in ([], [True], [2], [1, 1], [0, 1]):
            with self.subTest(selected=selected), self.assertRaises(ValueError):
                self.proposals.resolve({**scope, 'approved': True, 'expectedRevision': 1, 'selectedIndexes': selected})
        accepted = {**scope, 'approved': True, 'expectedRevision': 1, 'selectedIndexes': [1]}
        self.assertEqual(self.proposals.resolve(accepted), {'status': 'accepted'})
        self.assertEqual(self.proposals.get(scope)['selectedIndexes'], [1])
        self.assertEqual(self.proposals.resolve(accepted), {'status': 'accepted'})
        with self.assertRaises(ValueError):
            self.proposals.resolve({**accepted, 'selectedIndexes': [0]})
        self.assertEqual(WorkspaceOfficeDrafts(self.w).read(scope)['draft']['edits'], [second])

    def test_exact_selected_original_is_required_even_when_new_text_matches(self):
        result = asyncio.run(self.proposals.create(self.params))
        scope = {'attachmentId': 'attachment', 'revision': 'a' * 64, 'proposalId': result['id']}
        altered = {**self.params['edits'][0], 'original': '다른 원문'}
        WorkspaceOfficeDrafts(self.w).save({**scope, 'expectedRevision': 0, 'requestId': '1' * 32, 'edits': [altered], 'offset': 0, 'unsaved': True})
        with self.assertRaisesRegex(ValueError, '보관되지'):
            self.proposals.resolve({**scope, 'approved': True, 'expectedRevision': 1, 'selectedIndexes': [0]})
        self.assertEqual(self.proposals.get(scope)['status'], 'pending')
