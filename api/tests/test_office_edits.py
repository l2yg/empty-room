import base64
import io
import json
import sqlite3
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace_office_edits import WorkspaceOfficeEdits
from apps.domains.workspace_office_text import W
from apps.domains.workspace_office_text import WorkspaceOfficeText, header_footer_parts
from apps.domains.workspace_office_drafts import WorkspaceOfficeDrafts


class OfficeEditsTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / 'source.docx'
        self.make('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>원문</w:t></w:r><w:r><w:t>다음</w:t></w:r></w:p>')

    def tearDown(self):
        self.directory.cleanup()

    def make(self, body, settings=None, extra=None):
        with zipfile.ZipFile(self.path, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            archive.comment = b'fixture'
            archive.writestr('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
            archive.writestr('word/document.xml', '<w:document xmlns:w="' + W + '"><w:body>' + body + '</w:body></w:document>')
            archive.writestr('word/styles.xml', '<fixture-preserved/>')
            archive.writestr('word/media/fixture.bin', b'unchanged image bytes')
            if settings is not None:
                archive.writestr('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="custom-settings.xml"/></Relationships>')
                archive.writestr('word/custom-settings.xml', '<w:settings xmlns:w="' + W + '">' + settings + '</w:settings>')
            for name, data in (extra or {}).items():
                archive.writestr(name, data)

    def read(self, **values):
        return WorkspaceOfficeEdits.process('read', {'path': str(self.path), **values})

    def export(self, revision, edits):
        return WorkspaceOfficeEdits.process('export', {'path': str(self.path), 'revision': revision, 'edits': edits})

    def add_notes(self, footnotes=None, endnotes=None, comments=None):
        with zipfile.ZipFile(self.path) as archive:
            files = {name: archive.read(name) for name in archive.namelist()}
        content = 'http://schemas.openxmlformats.org/package/2006/content-types'
        package = 'http://schemas.openxmlformats.org/package/2006/relationships'
        types = ET.fromstring(files['[Content_Types].xml'])
        links = ET.Element('{' + package + '}Relationships')
        for kind, markup in (('footnotes', footnotes), ('endnotes', endnotes), ('comments', comments)):
            if markup is None:
                continue
            filename = 'word/custom-' + kind + '.xml'
            ET.SubElement(types, '{' + content + '}Override', {'PartName': '/' + filename, 'ContentType': 'application/vnd.openxmlformats-officedocument.wordprocessingml.' + kind + '+xml'})
            ET.SubElement(links, '{' + package + '}Relationship', {'Id': kind, 'Type': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/' + kind, 'Target': 'custom-' + kind + '.xml'})
            files[filename] = ('<w:' + kind + ' xmlns:w="' + W + '">' + markup + '</w:' + kind + '>').encode()
        files['[Content_Types].xml'] = ET.tostring(types)
        files['word/_rels/document.xml.rels'] = ET.tostring(links)
        with zipfile.ZipFile(self.path, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for filename, raw in files.items():
                archive.writestr(filename, raw)

    def test_footnotes_and_endnotes_keep_body_indices_and_expose_internal_ids(self):
        self.add_notes('<w:footnote w:id="-1" w:type="separator"><w:p><w:r><w:t>구분선</w:t></w:r></w:p></w:footnote><w:footnote w:id="5"><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>각주 원문</w:t></w:r></w:p></w:footnote>', '<w:endnote w:id="7"><w:p><w:r><w:t>미주 원문</w:t></w:r></w:p></w:endnote>')
        page = self.read()
        self.assertEqual([(field['index'], field['part'], field['text']) for field in page['fields'][:2]], [(0, 'body', '원문'), (1, 'body', '다음')])
        separator, footnote, endnote = page['fields'][2:]
        self.assertFalse(separator['editable'])
        self.assertEqual(separator['noteType'], 'separator')
        self.assertEqual((footnote['part'], footnote['noteId'], footnote['editable']), ('footnotes', '5', True))
        self.assertEqual((endnote['part'], endnote['noteId'], endnote['editable']), ('endnotes', '7', True))
        before = self.path.read_bytes()
        result = self.export(page['revision'], [{'index': footnote['index'], 'original': footnote['text'], 'text': '각주 변경\n추가 줄'}])
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as copy, zipfile.ZipFile(self.path) as source:
            for name in source.namelist():
                if name != 'word/custom-footnotes.xml':
                    self.assertEqual(copy.read(name), source.read(name))
            root = ET.fromstring(copy.read('word/custom-footnotes.xml'))
            self.assertEqual(root.find('{' + W + '}footnote[@{' + W + '}id="5"]').get('{' + W + '}id'), '5')
            self.assertIsNotNone(root.find('.//{' + W + '}b'))
            self.assertIsNotNone(root.find('.//{' + W + '}br'))
        self.assertEqual(self.path.read_bytes(), before)
        with self.assertRaises(ValueError):
            self.export(page['revision'], [{'index': separator['index'], 'original': separator['text'], 'text': '금지'}])

    def test_a_readonly_body_does_not_make_an_independent_normal_note_readonly(self):
        self.make('<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:t>필드 본문</w:t></w:r></w:p>')
        self.add_notes('<w:footnote w:id="5"><w:p><w:r><w:t>일반 각주</w:t></w:r></w:p></w:footnote>')
        page = self.read()
        self.assertFalse(page['fields'][0]['editable'])
        note = page['fields'][1]
        self.assertTrue(note['editable'])
        result = self.export(page['revision'], [{'index': note['index'], 'original': note['text'], 'text': '수정 각주'}])
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as copy, zipfile.ZipFile(self.path) as source:
            self.assertEqual(copy.read('word/document.xml'), source.read('word/document.xml'))

    def test_missing_note_references_and_wrong_note_content_types_are_rejected(self):
        self.make('<w:p><w:r><w:t>본문</w:t><w:footnoteReference w:id="8"/></w:r></w:p>')
        self.add_notes('<w:footnote w:id="5"><w:p><w:r><w:t>각주</w:t></w:r></w:p></w:footnote>')
        with self.assertRaises(ValueError):
            self.read()
        self.make('<w:p><w:r><w:t>본문</w:t></w:r></w:p>')
        self.add_notes('<w:footnote w:id="5"><w:p><w:r><w:t>각주</w:t></w:r></w:p></w:footnote>')
        with zipfile.ZipFile(self.path) as archive:
            files = {name: archive.read(name) for name in archive.namelist()}
        files['[Content_Types].xml'] = files['[Content_Types].xml'].replace(b'wordprocessingml.footnotes+xml', b'wordprocessingml.endnotes+xml')
        with zipfile.ZipFile(self.path, 'w') as archive:
            for filename, raw in files.items():
                archive.writestr(filename, raw)
        with self.assertRaisesRegex(ValueError, '콘텐츠 형식'):
            self.read()

    def add_headers(self, header, footer, external=False):
        with zipfile.ZipFile(self.path) as archive:
            files = {name: archive.read(name) for name in archive.namelist()}
        content = 'http://schemas.openxmlformats.org/package/2006/content-types'
        package = 'http://schemas.openxmlformats.org/package/2006/relationships'
        types = ET.fromstring(files['[Content_Types].xml'])
        links = ET.fromstring(files['word/_rels/document.xml.rels']) if 'word/_rels/document.xml.rels' in files else ET.Element('{' + package + '}Relationships')
        for kind, markup, identities in (('header', header, ['header-1', 'header-2']), ('footer', footer, ['footer-1'])):
            if markup is None:
                continue
            filename = 'word/shared-' + kind + '.xml'
            ET.SubElement(types, '{' + content + '}Override', {'PartName': '/' + filename, 'ContentType': 'application/vnd.openxmlformats-officedocument.wordprocessingml.' + kind + '+xml'})
            for identity in identities:
                ET.SubElement(links, '{' + package + '}Relationship', {'Id': identity, 'Type': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/' + kind, 'Target': 'shared-' + kind + '.xml', **({'TargetMode': 'External'} if external else {})})
            tag = 'hdr' if kind == 'header' else 'ftr'
            files[filename] = ('<w:' + tag + ' xmlns:w="' + W + '">' + markup + '</w:' + tag + '>').encode()
        files['[Content_Types].xml'] = ET.tostring(types)
        files['word/_rels/document.xml.rels'] = ET.tostring(links)
        with zipfile.ZipFile(self.path, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for filename, raw in files.items():
                archive.writestr(filename, raw)

    def test_shared_headers_are_deduplicated_and_only_the_edited_part_changes(self):
        relation = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
        self.make('<w:p><w:pPr><w:sectPr xmlns:r="' + relation + '"><w:headerReference w:type="default" r:id="header-1"/></w:sectPr></w:pPr><w:r><w:t>본문</w:t></w:r></w:p><w:sectPr xmlns:r="' + relation + '"><w:headerReference w:type="default" r:id="header-2"/><w:footerReference w:type="default" r:id="footer-1"/></w:sectPr>')
        self.add_headers('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>공유 머리말</w:t></w:r></w:p>', '<w:p><w:r><w:t>꼬리말</w:t></w:r></w:p>')
        page = self.read()
        self.assertEqual([field['part'] for field in page['fields']], ['body', 'headers', 'footers'])
        header = page['fields'][1]
        self.assertEqual(header['referenceCount'], 2)
        self.assertIn('1구역', header['sectionLabel'])
        self.assertIn('2구역', header['sectionLabel'])
        self.assertTrue(header['editable'])
        with zipfile.ZipFile(self.path) as archive:
            body = ET.fromstring(archive.read('word/document.xml')).find('{' + W + '}body')
            plain = header_footer_parts(archive, body, 'headers')
            self.assertNotIn('source', plain[0].attrib)
            self.assertNotIn('referenceCount', plain[0].attrib)
        result = self.export(page['revision'], [{'index': header['index'], 'original': header['text'], 'text': '새 공유 머리말'}])
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as copy, zipfile.ZipFile(self.path) as source:
            for filename in source.namelist():
                if filename != 'word/shared-header.xml':
                    self.assertEqual(copy.read(filename), source.read(filename))
            root = ET.fromstring(copy.read('word/shared-header.xml'))
            self.assertEqual(next(root.iter('{' + W + '}t')).text, '새 공유 머리말')
            self.assertIsNotNone(root.find('.//{' + W + '}b'))

    def test_header_fields_stay_readonly_and_external_header_relations_are_rejected(self):
        relation = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
        body = '<w:p><w:r><w:t>본문</w:t></w:r></w:p><w:sectPr xmlns:r="' + relation + '"><w:headerReference w:type="first" r:id="header-1"/><w:footerReference w:type="even" r:id="footer-1"/></w:sectPr>'
        self.make(body)
        self.add_headers('<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:t>필드 표시</w:t></w:r></w:p>', '<w:p><w:r><w:t>일반 꼬리말</w:t></w:r></w:p>')
        page = self.read()
        self.assertFalse(page['fields'][1]['editable'])
        footer = page['fields'][2]
        self.assertTrue(footer['editable'])
        self.assertIn('짝수 페이지', footer['sectionLabel'])
        self.export(page['revision'], [{'index': footer['index'], 'original': footer['text'], 'text': '꼬리말 수정'}])
        self.make(body)
        self.add_headers('<w:p/>', '<w:p/>', external=True)
        with self.assertRaisesRegex(ValueError, '내부 연결'):
            self.read()

    def test_comment_edits_preserve_author_time_body_range_and_previous_field_indices(self):
        relation = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
        self.make('<w:p><w:commentRangeStart w:id="42"/><w:r><w:t>본문 범위</w:t></w:r><w:commentRangeEnd w:id="42"/><w:r><w:commentReference w:id="42"/></w:r></w:p><w:sectPr xmlns:r="' + relation + '"><w:headerReference w:type="default" r:id="header-1"/></w:sectPr>', extra={'word/commentsExtended.xml': '<preserved-fixture/>'})
        self.add_notes('<w:footnote w:id="5"><w:p><w:r><w:t>각주</w:t></w:r></w:p></w:footnote>', comments='<w:comment w:id="42" w:author="원작성자" w:initials="AB" w:date="2026-10-01T12:00:00Z"><w:p><w:r><w:rPr><w:i/></w:rPr><w:t>댓글 원문</w:t></w:r></w:p></w:comment>')
        self.add_headers('<w:p><w:r><w:t>머리말</w:t></w:r></w:p>', None)
        page = self.read()
        self.assertEqual([(field['index'], field['part']) for field in page['fields']], [(0, 'body'), (1, 'footnotes'), (2, 'headers'), (3, 'comments')])
        comment = page['fields'][3]
        self.assertEqual(comment['commentId'], '42')
        self.assertTrue(comment['editable'])
        before = self.path.read_bytes()
        result = self.export(page['revision'], [{'index': comment['index'], 'original': comment['text'], 'text': '수정 댓글\n둘째 줄'}])
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as copy, zipfile.ZipFile(self.path) as source:
            for filename in source.namelist():
                if filename != 'word/custom-comments.xml':
                    self.assertEqual(copy.read(filename), source.read(filename))
            root = ET.fromstring(copy.read('word/custom-comments.xml'))
            saved = root.find('{' + W + '}comment')
            self.assertEqual(saved.attrib, {'{' + W + '}id': '42', '{' + W + '}author': '원작성자', '{' + W + '}initials': 'AB', '{' + W + '}date': '2026-10-01T12:00:00Z'})
            self.assertEqual([element.text for element in saved.iter('{' + W + '}t')], ['수정 댓글', '둘째 줄'])
            self.assertIsNotNone(saved.find('.//{' + W + '}i'))
        self.assertEqual(self.path.read_bytes(), before)

    def test_missing_or_duplicate_comment_ids_cannot_be_edited(self):
        self.make('<w:p><w:r><w:t>본문</w:t><w:commentReference w:id="99"/></w:r></w:p>')
        comment = '<w:comment w:id="42"><w:p><w:r><w:t>댓글</w:t></w:r></w:p></w:comment>'
        self.add_notes(comments=comment)
        with self.assertRaises(ValueError):
            self.read()
        self.make('<w:p><w:r><w:t>본문</w:t></w:r></w:p>')
        self.add_notes(comments=comment + comment)
        with self.assertRaisesRegex(ValueError, '중복'):
            self.read()

    def test_text_edit_preserves_run_style_other_parts_and_source(self):
        original = self.path.read_bytes()
        page = self.read()
        self.assertTrue(all(field['editable'] for field in page['fields']))
        result = self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': ' 새 <본문> & '}])
        self.assertEqual(self.path.read_bytes(), original)
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as copy, zipfile.ZipFile(self.path) as source:
            self.assertEqual(copy.comment, b'fixture')
            for name in source.namelist():
                if name != 'word/document.xml':
                    self.assertEqual(copy.read(name), source.read(name))
            root = ET.fromstring(copy.read('word/document.xml'))
            self.assertEqual([node.text for node in root.iter('{' + W + '}t')], [' 새 <본문> & ', '다음'])
            self.assertIsNotNone(root.find('.//{' + W + '}b'))
            self.assertEqual(next(root.iter('{' + W + '}t')).get('{http://www.w3.org/XML/1998/namespace}space'), 'preserve')

    def test_paging_requires_revision_and_has_stable_indices(self):
        self.make(''.join('<w:p><w:r><w:t>' + str(index) + '</w:t></w:r></w:p>' for index in range(51)))
        page = self.read()
        self.assertEqual(page['nextOffset'], 50)
        with self.assertRaises(ValueError):
            self.read(offset=50)
        last = self.read(offset=50, revision=page['revision'])
        self.assertEqual(last['fields'][0]['index'], 50)
        self.assertIsNone(last['nextOffset'])

    def test_newlines_and_tabs_use_word_elements_in_the_original_run(self):
        page = self.read()
        result = self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '\n첫\t둘\r\n셋\r끝\n'}])
        copy_path = Path(self.directory.name) / 'copy.docx'
        copy_path.write_bytes(base64.b64decode(result['data']))
        with zipfile.ZipFile(copy_path) as archive:
            root = ET.fromstring(archive.read('word/document.xml'))
            runs = list(root.iter('{' + W + '}r'))
            self.assertEqual(len(runs), 2)
            self.assertEqual(len(list(runs[0].iter('{' + W + '}br'))), 4)
            self.assertEqual(len(list(runs[0].iter('{' + W + '}tab'))), 1)
            self.assertIsNotNone(runs[0].find('{' + W + '}rPr/{' + W + '}b'))
            self.assertEqual(runs[1].find('{' + W + '}t').text, '다음')
            self.assertTrue(all(element.get('{http://www.w3.org/XML/1998/namespace}space') == 'preserve' for element in runs[0].iter('{' + W + '}t')))
        text = WorkspaceOfficeText.process({'path': str(copy_path)})['text']
        self.assertEqual(text, '\n첫\t둘\n셋\n끝\n다음')

    def test_multiple_edited_text_nodes_keep_existing_breaks_tabs_and_run_properties(self):
        self.make('<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>하나</w:t><w:br w:type="page"/><w:t>둘</w:t><w:tab/></w:r></w:p>')
        page = self.read()
        result = self.export(page['revision'], [{'index': 0, 'original': '하나', 'text': '앞\n뒤'}, {'index': 1, 'original': '둘', 'text': '\t끝'}])
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
            root = ET.fromstring(archive.read('word/document.xml'))
            run = root.find('.//{' + W + '}r')
            self.assertIsNotNone(run.find('{' + W + '}rPr/{' + W + '}i'))
            self.assertEqual([element.get('{' + W + '}type') for element in run.iter('{' + W + '}br')], [None, 'page'])
            self.assertEqual(len(list(run.iter('{' + W + '}tab'))), 2)
            self.assertEqual([element.text or '' for element in run.iter('{' + W + '}t')], ['앞', '뒤', '', '끝'])

    def test_line_expansion_cannot_exceed_the_exported_text_field_limit(self):
        self.make('<w:p><w:r><w:t>하나</w:t><w:t>둘</w:t></w:r></w:p>')
        page = self.read()
        with self.assertRaisesRegex(ValueError, '한도'):
            self.export(page['revision'], [{'index': 0, 'original': '하나', 'text': '\n' * 5000}, {'index': 1, 'original': '둘', 'text': '\t' * 5000}])

    def test_old_text_can_be_explicitly_retargeted_after_current_original_review(self):
        previous = self.read()
        old_edit = {'index': 0, 'original': '원문', 'text': '이전 편집\n두 줄'}
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.execute('CREATE TABLE workspace_objects (kind TEXT, id TEXT, data TEXT, PRIMARY KEY(kind,id))')
        workspace = SimpleNamespace(db=db, put=lambda kind, item: db.execute('INSERT OR REPLACE INTO workspace_objects VALUES (?,?,?)', (kind, item['id'], json.dumps(item))))
        drafts = WorkspaceOfficeDrafts(workspace)
        scope = {'attachmentId': 'fixture', 'revision': previous['revision']}
        drafts.save({**scope, 'expectedRevision': 0, 'requestId': '1' * 32, 'edits': [old_edit], 'offset': 0, 'unsaved': True})
        self.make('<w:p><w:r><w:t>새 첫 구간</w:t></w:r><w:r><w:t>선택할 현재 구간</w:t></w:r></w:p>')
        current = self.read()
        original = self.path.read_bytes()
        mapped = {'index': 1, 'original': '선택할 현재 구간', 'text': old_edit['text']}
        edits = [{'index': 0, 'original': '새 첫 구간', 'text': '현재 편집 유지'}, mapped]
        reviewed = WorkspaceOfficeEdits.process('review', {'path': str(self.path), 'revision': current['revision'], 'edits': edits})
        drafts.save({'attachmentId': 'fixture', 'revision': current['revision'], 'expectedRevision': 0, 'requestId': '2' * 32, 'edits': reviewed['edits'], 'offset': 0, 'unsaved': True})
        self.assertEqual(drafts.read(scope)['draft']['edits'], [old_edit])
        self.assertEqual(drafts.read({'attachmentId': 'fixture', 'revision': current['revision']})['draft']['edits'], edits)
        self.assertEqual(self.path.read_bytes(), original)
        with self.assertRaises(ValueError):
            WorkspaceOfficeEdits.process('review', {'path': str(self.path), 'revision': current['revision'], 'edits': [old_edit]})
        with self.assertRaises(ValueError):
            WorkspaceOfficeEdits.process('review', {'path': str(self.path), 'revision': previous['revision'], 'edits': [mapped]})

    def test_stale_source_original_duplicate_and_illegal_text_are_rejected(self):
        page = self.read()
        good = {'index': 0, 'original': '원문', 'text': '변경'}
        for edits in ([{**good, 'original': '다른 원문'}], [good, good], [{**good, 'index': True}], [{**good, 'text': '금지\x01문자'}], [{**good, 'text': '\ud800'}], [{**good, 'original': None}]):
            with self.assertRaises(ValueError):
                self.export(page['revision'], edits)
        self.make('<w:p><w:r><w:t>새 원본</w:t></w:r></w:p>')
        with self.assertRaisesRegex(ValueError, '버전'):
            self.export(page['revision'], [good])

    def test_complex_body_and_protection_are_not_silently_rewritten(self):
        for markup in ('<w:fldChar w:fldCharType="begin"/>', '<w:ins/>', '<w:sdt/>'):
            self.make('<w:p><w:r><w:t>원문</w:t>' + markup + '</w:r></w:p>')
            page = self.read()
            self.assertFalse(page['fields'][0]['editable'])
            with self.assertRaises(ValueError):
                self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '변경'}])
        for settings in ('<w:documentProtection/>', '<w:writeProtection/>', '<w:trackRevisions/>'):
            self.make('<w:p/>', settings=settings)
            with self.assertRaises(ValueError):
                self.read()

    def test_signed_packages_and_large_fields_are_not_editable(self):
        self.make('<w:p/>', extra={'_xmlsignatures/sig1.xml': '<signature/>'})
        with self.assertRaises(ValueError):
            self.read()
        self.make('<w:p><w:r><w:t>' + 'x' * 10001 + '</w:t></w:r></w:p>')
        field = self.read()['fields'][0]
        self.assertTrue(field['truncated'])
        self.assertFalse(field['editable'])
