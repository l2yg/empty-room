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
from unittest.mock import patch
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace_office_edits import WorkspaceOfficeEdits, run_style
from apps.domains.workspace_office_text import W
from apps.domains.workspace_office_text import WorkspaceOfficeText, header_footer_parts
from apps.domains.workspace_office_drafts import WorkspaceOfficeDrafts
from apps.domains.workspace_office_styles import UNDERLINES, FONT_SCRIPTS, FONT_THEMES, ALIGNMENTS, HIGHLIGHTS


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

    def test_paragraph_spacing_changes_preserve_line_spacing_and_other_paragraphs(self):
        self.make('<w:p><w:pPr><w:spacing w:before="240" w:beforeLines="100" w:beforeAutospacing="1" w:after="120" w:line="276" w:lineRule="auto"/><w:ind w:left="240"/><w:jc w:val="right"/></w:pPr><w:r><w:t>원문</w:t></w:r><w:r><w:t>다음</w:t></w:r></w:p><w:p><w:r><w:t>다른 문단</w:t></w:r></w:p>')
        page = self.read()
        field = page['fields'][0]
        self.assertTrue(field['paragraphSpacingEditable'])
        self.assertEqual(field['paragraphSpacing']['spaceBefore'], 12)
        self.assertEqual(field['paragraphSpacing']['spaceAfter'], 6)
        for value in (0, 0.05, 12.35, 1584, None):
            result = self.export(page['revision'], [{'index': 1, 'original': '다음', 'text': '다음', 'spaceBefore': value, 'alignment': 'center'}])
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                root = ET.fromstring(archive.read('word/document.xml'))
                props = root.find('.//{' + W + '}pPr')
                spacing = props.find('{' + W + '}spacing')
                self.assertEqual(spacing.get('{' + W + '}after'), '120')
                self.assertEqual(spacing.get('{' + W + '}line'), '276')
                self.assertEqual(spacing.get('{' + W + '}lineRule'), 'auto')
                self.assertIsNone(spacing.get('{' + W + '}beforeLines'))
                self.assertEqual(spacing.get('{' + W + '}before'), None if value is None else str(round(value * 20)))
                self.assertEqual(spacing.get('{' + W + '}beforeAutospacing'), None if value is None else '0')
                self.assertEqual(props.find('{' + W + '}jc').get('{' + W + '}val'), 'center')
                self.assertEqual(props.find('{' + W + '}ind').get('{' + W + '}left'), '240')
                self.assertIsNone(root.findall('.//{' + W + '}p')[1].find('{' + W + '}pPr'))
                self.assertEqual(archive.read('word/styles.xml'), b'<fixture-preserved/>')

    def test_indentation_units_inheritance_and_first_line_hanging_replacement(self):
        self.make('<w:p><w:pPr><w:spacing w:after="120"/><w:ind w:left="240" w:leftChars="100" w:right="120" w:start="300" w:hanging="100" w:hangingChars="50"/><w:jc w:val="right"/></w:pPr><w:r><w:t>원문</w:t></w:r><w:r><w:t>다음</w:t></w:r></w:p>')
        page = self.read()
        self.assertTrue(page['fields'][0]['paragraphIndentationEditable'])
        self.assertEqual(page['fields'][0]['paragraphIndentation']['indentLeft'], 12)
        self.assertEqual(page['fields'][0]['paragraphIndentation']['indentStart'], 15)
        for value in (-1584, -0.05, 0, 12.35, 1584, None):
            result = self.export(page['revision'], [{'index': 1, 'original': '다음', 'text': '다음', 'indentLeft': value, 'indentFirstLine': 6}])
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                props = ET.fromstring(archive.read('word/document.xml')).find('.//{' + W + '}pPr')
                indent = props.find('{' + W + '}ind')
                self.assertEqual(indent.get('{' + W + '}left'), None if value is None else str(round(value * 20)))
                self.assertIsNone(indent.get('{' + W + '}leftChars'))
                self.assertEqual(indent.get('{' + W + '}right'), '120')
                self.assertEqual(indent.get('{' + W + '}start'), '300')
                self.assertEqual(indent.get('{' + W + '}firstLine'), '120')
                self.assertIsNone(indent.get('{' + W + '}hanging'))
                self.assertIsNone(indent.get('{' + W + '}hangingChars'))
                self.assertEqual(props.find('{' + W + '}spacing').get('{' + W + '}after'), '120')
                self.assertEqual(props.find('{' + W + '}jc').get('{' + W + '}val'), 'right')

    def test_indentation_conflicts_and_unsupported_shapes_are_isolated(self):
        page = self.read()
        edit = {'index': 0, 'original': '원문', 'text': '원문', 'indentFirstLine': 6}
        for change in ({'indentFirstLine': -0.05}, {'indentLeft': -1584.05}, {'indentRight': 0.01}, {'indentHanging': True}, {'indentFirstLine': 6, 'indentHanging': 3}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.export(page['revision'], [{**edit, **change}])
        with self.assertRaisesRegex(ValueError, '같은 DOCX 문단'):
            self.export(page['revision'], [edit, {'index': 1, 'original': '다음', 'text': '다음', 'indentFirstLine': 12}])
        for indentation in ('<w:ind/><w:ind/>', '<w:ind w:left="bad"/>', '<w:ind w:unknown="1"/>'):
            self.make('<w:p><w:pPr>' + indentation + '</w:pPr><w:r><w:t>원문</w:t></w:r></w:p>')
            page = self.read()
            self.assertFalse(page['fields'][0]['paragraphIndentationEditable'])
            self.assertTrue(page['fields'][0]['paragraphSpacingEditable'])
            with self.assertRaises(ValueError):
                self.export(page['revision'], [edit])
            self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '수정', 'spaceAfter': 6}])

    def test_line_spacing_rules_and_inheritance_preserve_paragraph_spacing(self):
        self.make('<w:p><w:pPr><w:spacing w:before="120" w:after="240" w:line="276" w:lineRule="auto"/></w:pPr><w:r><w:t>원문</w:t></w:r><w:r><w:t>다음</w:t></w:r></w:p>')
        page = self.read()
        self.assertTrue(page['fields'][0]['lineSpacingEditable'])
        self.assertEqual(page['fields'][0]['paragraphSpacing']['lineSpacing'], {'rule': 'auto', 'value': 276})
        for value in ({'rule': 'auto', 'value': 360}, {'rule': 'exact', 'value': 245}, {'rule': 'atLeast', 'value': 240}, {'rule': 'auto', 'value': 0}, {'rule': 'exact', 'value': 31680}, None):
            result = self.export(page['revision'], [{'index': 1, 'original': '다음', 'text': '다음', 'lineSpacing': value}])
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                spacing = ET.fromstring(archive.read('word/document.xml')).find('.//{' + W + '}spacing')
                self.assertEqual(spacing.get('{' + W + '}before'), '120')
                self.assertEqual(spacing.get('{' + W + '}after'), '240')
                self.assertEqual(spacing.get('{' + W + '}line'), None if value is None else str(value['value']))
                self.assertEqual(spacing.get('{' + W + '}lineRule'), None if value is None else value['rule'])

    def test_line_spacing_conflicts_and_malformed_values_do_not_block_independent_edits(self):
        page = self.read()
        edit = {'index': 0, 'original': '원문', 'text': '원문', 'lineSpacing': {'rule': 'auto', 'value': 240}}
        for value in ({}, {'rule': 'unknown', 'value': 240}, {'rule': 'auto', 'value': True}, {'rule': 'exact', 'value': 1.5}, {'rule': 'auto', 'value': -1}, {'rule': 'auto', 'value': 31681}, {'rule': 'auto', 'value': 240, 'extra': True}, 240):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.export(page['revision'], [{**edit, 'lineSpacing': value}])
        with self.assertRaisesRegex(ValueError, '같은 DOCX 문단'):
            self.export(page['revision'], [edit, {'index': 1, 'original': '다음', 'text': '다음', 'lineSpacing': None}])
        for attributes in ('w:line="bad"', 'w:line="-1"', 'w:line="240" w:lineRule="unknown"'):
            self.make('<w:p><w:pPr><w:spacing ' + attributes + ' w:before="120"/></w:pPr><w:r><w:t>원문</w:t></w:r></w:p>')
            page = self.read()
            self.assertFalse(page['fields'][0]['lineSpacingEditable'])
            self.assertTrue(page['fields'][0]['paragraphSpacingEditable'])
            self.export(page['revision'], [{key: value for key, value in edit.items() if key != 'lineSpacing'} | {'spaceBefore': 6}])
            with self.assertRaises(ValueError):
                self.export(page['revision'], [edit])
        self.make('<w:p><w:pPr><w:spacing w:line="276"/></w:pPr><w:r><w:t>원문</w:t></w:r></w:p>')
        self.assertEqual(self.read()['fields'][0]['paragraphSpacing']['lineSpacing'], {'rule': None, 'value': 276})

    def test_paragraph_spacing_conflicts_validation_and_unsupported_shape(self):
        page = self.read()
        edit = {'index': 0, 'original': '원문', 'text': '원문', 'spaceAfter': 6}
        for value in (-1, 1584.05, 0.01, True, '6'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.export(page['revision'], [{**edit, 'spaceAfter': value}])
        with self.assertRaisesRegex(ValueError, '같은 DOCX 문단'):
            self.export(page['revision'], [edit, {'index': 1, 'original': '다음', 'text': '다음', 'spaceAfter': 12}])
        for spacing in ('<w:spacing/><w:spacing/>', '<w:spacing w:before="invalid"/>', '<w:spacing w:unknown="1"/>'):
            self.make('<w:p><w:pPr>' + spacing + '</w:pPr><w:r><w:t>원문</w:t></w:r></w:p>')
            page = self.read()
            self.assertFalse(page['fields'][0]['paragraphSpacingEditable'])
            self.assertTrue(page['fields'][0]['paragraphStyleEditable'])
            with self.assertRaises(ValueError):
                self.export(page['revision'], [edit])
            self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '수정', 'alignment': 'left'}])

    def test_strike_and_vertical_position_direct_flags_and_inheritance_preserve_size(self):
        self.make('<w:p><w:r><w:rPr><w:strike/><w:sz w:val="24"/><w:vertAlign w:val="superscript"/></w:rPr><w:t>원문</w:t></w:r></w:p>')
        page = self.read()
        self.assertTrue(page['fields'][0]['style']['strike'])
        self.assertEqual(page['fields'][0]['style']['verticalAlignment'], 'superscript')
        for flags in ({'strike': False, 'doubleStrike': None}, {'strike': None, 'doubleStrike': True}, {'strike': None, 'doubleStrike': None}):
            for position in ('baseline', 'superscript', 'subscript', None):
                result = self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '원문', **flags, 'verticalAlignment': position}])
                with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                    props = ET.fromstring(archive.read('word/document.xml')).find('.//{' + W + '}rPr')
                    for name, tag in (('strike', 'strike'), ('doubleStrike', 'dstrike')):
                        node = props.find('{' + W + '}' + tag)
                        if flags[name] is None:
                            self.assertIsNone(node)
                        else:
                            self.assertEqual(node.get('{' + W + '}val'), '1' if flags[name] else '0')
                    self.assertEqual(props.find('{' + W + '}sz').get('{' + W + '}val'), '24')
                    vertical = props.find('{' + W + '}vertAlign')
                    if position is None:
                        self.assertIsNone(vertical)
                    else:
                        self.assertEqual(vertical.get('{' + W + '}val'), position)

    def test_strike_mutual_exclusion_and_unsupported_position_are_protected(self):
        page = self.read()
        edit = {'index': 0, 'original': '원문', 'text': '원문'}
        for changes in ({'strike': False, 'doubleStrike': False}, {'strike': True, 'doubleStrike': True}, {'strike': 'true'}, {'verticalAlignment': 'invalid'}, {'verticalAlignment': True}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.export(page['revision'], [{**edit, **changes}])
        for source in ('<w:strike/><w:dstrike w:val="0"/>', '<w:vertAlign/>', '<w:vertAlign w:val="unknown"/>'):
            self.make('<w:p><w:r><w:rPr>' + source + '</w:rPr><w:t>원문</w:t></w:r></w:p>')
            page = self.read()
            self.assertFalse(page['fields'][0]['styleEditable'])
            self.export(page['revision'], [{**edit, 'text': '수정'}])

    def test_highlight_colors_and_inheritance_preserve_shading_foreground_and_run_order(self):
        self.make('<w:p><w:r><w:rPr><w:color w:val="112233"/><w:sz w:val="22"/><w:szCs w:val="24"/><w:highlight w:val="yellow"/><w:u w:val="single"/><w:shd w:fill="ABCDEF"/></w:rPr><w:t>원문</w:t></w:r></w:p>')
        page = self.read()
        self.assertEqual(page['fields'][0]['style']['highlight'], 'yellow')
        for value in (*HIGHLIGHTS, None):
            result = self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '원문', 'highlight': value}])
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                props = ET.fromstring(archive.read('word/document.xml')).find('.//{' + W + '}rPr')
                highlight = props.find('{' + W + '}highlight')
                if value is None:
                    self.assertIsNone(highlight)
                else:
                    self.assertEqual(highlight.get('{' + W + '}val'), value)
                    self.assertLess(list(props).index(props.find('{' + W + '}szCs')), list(props).index(highlight))
                    self.assertLess(list(props).index(highlight), list(props).index(props.find('{' + W + '}u')))
                self.assertEqual(props.find('{' + W + '}shd').get('{' + W + '}fill'), 'ABCDEF')
                self.assertEqual(props.find('{' + W + '}color').get('{' + W + '}val'), '112233')

    def test_highlight_shared_run_conflicts_and_unsupported_source_remain_protected(self):
        self.make('<w:p><w:r><w:t>원문</w:t><w:t>다음</w:t></w:r></w:p>')
        page = self.read()
        edit = {'index': 0, 'original': '원문', 'text': '원문', 'highlight': 'none'}
        with self.assertRaisesRegex(ValueError, '같은 DOCX run'):
            self.export(page['revision'], [edit, {'index': 1, 'original': '다음', 'text': '다음', 'highlight': 'yellow'}])
        for value in ('#FFFF00', 'unknown', True, 0):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.export(page['revision'], [{**edit, 'highlight': value}])
        for source in ('<w:highlight w:val="invalid"/>', '<w:highlight/>', '<w:highlight w:val="yellow"/><w:highlight w:val="red"/>'):
            self.make('<w:p><w:r><w:rPr>' + source + '</w:rPr><w:t>원문</w:t></w:r></w:p>')
            page = self.read()
            self.assertFalse(page['fields'][0]['styleEditable'])
            self.assertTrue(page['fields'][0]['editable'])
            self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '수정'}])

    def test_direct_style_changes_preserve_fonts_and_complex_script_properties(self):
        self.make('<w:p><w:r><w:rPr><w:rFonts w:ascii="Fixture"/><w:b/><w:bCs/><w:iCs/></w:rPr><w:t>원문</w:t></w:r></w:p>')
        page = self.read()
        self.assertEqual(page['fields'][0]['style'], {'bold': True, 'italic': None, 'fontSize': None, 'underline': None, 'color': None, 'colorTheme': {}, 'fontFamily': None, 'fonts': {'ascii': 'Fixture'}, 'highlight': None, 'strike': None, 'doubleStrike': None, 'verticalAlignment': None})
        before = self.path.read_bytes()
        for changes in ({'bold': False, 'italic': True}, {'bold': None}, {}):
            result = self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '원문', **changes}])
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                props = ET.fromstring(archive.read('word/document.xml')).find('.//{' + W + '}rPr')
                self.assertEqual(props.find('{' + W + '}rFonts').get('{' + W + '}ascii'), 'Fixture')
                self.assertIsNotNone(props.find('{' + W + '}bCs'))
                self.assertIsNotNone(props.find('{' + W + '}iCs'))
                bold = props.find('{' + W + '}b')
                if changes.get('bold', True) is None:
                    self.assertIsNone(bold)
                elif 'bold' in changes:
                    self.assertEqual(bold.get('{' + W + '}val'), '0')
                else:
                    self.assertIsNotNone(bold)
                italic = props.find('{' + W + '}i')
                if 'italic' in changes:
                    self.assertEqual(italic.get('{' + W + '}val'), '1')
                else:
                    self.assertIsNone(italic)
        self.assertEqual(self.path.read_bytes(), before)

    def test_shared_run_style_conflicts_are_rejected_before_export(self):
        self.make('<w:p><w:r><w:t>첫째</w:t><w:t>둘째</w:t></w:r></w:p>')
        page = self.read()
        self.assertEqual([field['runFirstIndex'] for field in page['fields']], [0, 0])
        self.assertEqual([field['runTextCount'] for field in page['fields']], [2, 2])
        edits = [{'index': field['index'], 'original': field['text'], 'text': field['text'], 'bold': True} for field in page['fields']]
        self.export(page['revision'], edits)
        edits[1]['bold'] = False
        with self.assertRaisesRegex(ValueError, '같은 DOCX run'):
            self.export(page['revision'], edits)

    def test_shared_run_metadata_is_computed_once_per_run_and_per_request(self):
        self.make('<w:p><w:r><w:rPr><w:b/></w:rPr>' + ''.join('<w:t>구간' + str(index) + '</w:t>' for index in range(120)) + '</w:r><w:r><w:rPr><w:b/><w:b/></w:rPr><w:t>보호</w:t><w:t>구간</w:t></w:r></w:p>')
        with patch('apps.domains.workspace_office_edits.run_style', wraps=run_style) as styles:
            first = self.read()
            self.assertEqual(styles.call_count, 2)
            self.assertTrue(all(field['runFirstIndex'] == 0 and field['runTextCount'] == 120 for field in first['fields']))
            second = self.read(revision=first['revision'], offset=100)
            self.assertEqual(styles.call_count, 4)
            self.assertEqual([field['runFirstIndex'] for field in second['fields'][-2:]], [120, 120])
            self.assertFalse(any(field['styleEditable'] for field in second['fields'][-2:]))
        self.make('<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>교체</w:t></w:r></w:p>')
        self.assertEqual(self.read()['fields'][0]['style']['italic'], True)

    def test_field_and_character_limits_reject_before_excess_run_metadata(self):
        self.make('<w:p><w:r>' + '<w:t>x</w:t>' * 10000 + '</w:r><w:r><w:t>초과</w:t></w:r></w:p>')
        with patch('apps.domains.workspace_office_edits.run_style', wraps=run_style) as styles:
            with self.assertRaisesRegex(ValueError, '10,000구간'):
                self.read()
            self.assertEqual(styles.call_count, 1)
        self.make('<w:p><w:r><w:t>' + 'x' * 2000000 + '</w:t></w:r><w:r><w:t>초과</w:t></w:r></w:p>')
        with patch('apps.domains.workspace_office_edits.run_style', wraps=run_style) as styles:
            with self.assertRaisesRegex(ValueError, '2,000,000자'):
                self.read()
            self.assertEqual(styles.call_count, 1)

    def test_font_size_uses_half_points_and_preserves_complex_script_size(self):
        self.make('<w:p><w:r><w:rPr><w:color w:val="123456"/><w:sz w:val="23"/><w:szCs w:val="30"/></w:rPr><w:t>원문</w:t></w:r></w:p>')
        page = self.read()
        self.assertEqual(page['fields'][0]['style']['fontSize'], 11.5)
        edit = {'index': 0, 'original': '원문', 'text': '원문'}
        for value in (1, 12.5, 400, None):
            result = self.export(page['revision'], [{**edit, 'fontSize': value}])
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                props = ET.fromstring(archive.read('word/document.xml')).find('.//{' + W + '}rPr')
                self.assertEqual(props.find('{' + W + '}szCs').get('{' + W + '}val'), '30')
                self.assertEqual(props.find('{' + W + '}color').get('{' + W + '}val'), '123456')
                size = props.find('{' + W + '}sz')
                if value is None:
                    self.assertIsNone(size)
                else:
                    self.assertEqual(size.get('{' + W + '}val'), str(int(value * 2)))
        for value in (True, False, 0, 400.5, 12.25, '12', float('nan'), float('inf')):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.export(page['revision'], [{**edit, 'fontSize': value}])

    def test_unsupported_direct_style_remains_text_editable(self):
        self.make('<w:p><w:r><w:rPr><w:b/><w:b/></w:rPr><w:t>원문</w:t></w:r></w:p>')
        page = self.read()
        self.assertTrue(page['fields'][0]['editable'])
        self.assertFalse(page['fields'][0]['styleEditable'])
        edit = {'index': 0, 'original': '원문', 'text': '변경'}
        self.export(page['revision'], [edit])
        with self.assertRaises(ValueError):
            self.export(page['revision'], [{**edit, 'italic': True}])

    def test_underline_kinds_keep_existing_color_and_theme_except_on_inheritance(self):
        self.make('<w:p><w:r><w:rPr><w:sz w:val="24"/><w:u w:val="double" w:color="123456" w:themeColor="accent1" w:themeTint="80"/></w:rPr><w:t>원문</w:t></w:r></w:p>')
        page = self.read()
        self.assertEqual(page['fields'][0]['style']['underline'], 'double')
        edit = {'index': 0, 'original': '원문', 'text': '변경\n새 줄'}
        original = self.path.read_bytes()
        for kind in (*UNDERLINES, None):
            result = self.export(page['revision'], [{**edit, 'underline': kind}])
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                root = ET.fromstring(archive.read('word/document.xml'))
                underline = root.find('.//{' + W + '}u')
                if kind is None:
                    self.assertIsNone(underline)
                else:
                    self.assertEqual(underline.get('{' + W + '}val'), kind)
                    self.assertEqual(underline.get('{' + W + '}color'), '123456')
                    self.assertEqual(underline.get('{' + W + '}themeColor'), 'accent1')
                    self.assertEqual(underline.get('{' + W + '}themeTint'), '80')
                self.assertEqual(root.find('.//{' + W + '}sz').get('{' + W + '}val'), '24')
                self.assertEqual(len(root.findall('.//{' + W + '}br')), 1)
        self.assertEqual(self.path.read_bytes(), original)

    def test_underline_defaults_conflicts_and_unknown_original_are_protected(self):
        self.make('<w:p><w:r><w:rPr><w:u/></w:rPr><w:t>첫째</w:t><w:t>둘째</w:t></w:r></w:p>')
        page = self.read()
        self.assertEqual(page['fields'][0]['style']['underline'], 'single')
        edits = [{'index': field['index'], 'original': field['text'], 'text': field['text'], 'underline': kind} for field, kind in zip(page['fields'], ('none', None))]
        with self.assertRaisesRegex(ValueError, '같은 DOCX run'):
            self.export(page['revision'], edits)
        for value in (True, 0, '', 'unknown', [], {}):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.export(page['revision'], [{**edits[0], 'underline': value}])
        self.make('<w:p><w:r><w:rPr><w:u w:val="unknown"/></w:rPr><w:t>원문</w:t></w:r></w:p>')
        page = self.read()
        self.assertFalse(page['fields'][0]['styleEditable'])
        self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '수정'}])

    def test_explicit_color_removes_only_color_theme_and_inheritance_removes_the_element(self):
        self.make('<w:p><w:r><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/><w:color w:val="123456" w:themeColor="accent1" w:themeTint="80" w:themeShade="40"/><w:u w:val="single" w:color="654321"/></w:rPr><w:t>원문</w:t></w:r></w:p>')
        page = self.read()
        self.assertEqual(page['fields'][0]['style']['colorTheme'], {'themeColor': 'accent1', 'themeTint': '80', 'themeShade': '40'})
        edit = {'index': 0, 'original': '원문', 'text': '원문'}
        original = self.path.read_bytes()
        for changes in ({}, {'color': 'a1B2c3'}, {'color': 'auto'}, {'color': None}):
            result = self.export(page['revision'], [{**edit, **changes}])
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                props = ET.fromstring(archive.read('word/document.xml')).find('.//{' + W + '}rPr')
                color = props.find('{' + W + '}color')
                if 'color' not in changes:
                    self.assertEqual(color.get('{' + W + '}themeColor'), 'accent1')
                    self.assertEqual(color.get('{' + W + '}val'), '123456')
                elif changes['color'] is None:
                    self.assertIsNone(color)
                else:
                    self.assertEqual(color.attrib, {'{' + W + '}val': 'auto' if changes['color'] == 'auto' else 'A1B2C3'})
                self.assertEqual(props.find('{' + W + '}rFonts').get('{' + W + '}asciiTheme'), 'minorHAnsi')
                self.assertEqual(props.find('{' + W + '}u').get('{' + W + '}color'), '654321')
        self.assertEqual(self.path.read_bytes(), original)

    def test_color_shared_run_normalization_and_unsupported_original(self):
        self.make('<w:p><w:r><w:rPr><w:color w:themeColor="accent2"/></w:rPr><w:t>첫째</w:t><w:t>둘째</w:t></w:r></w:p>')
        page = self.read()
        self.assertIsNone(page['fields'][0]['style']['color'])
        self.assertEqual(page['fields'][0]['style']['colorTheme'], {'themeColor': 'accent2'})
        edits = [{'index': field['index'], 'original': field['text'], 'text': field['text'], 'color': color} for field, color in zip(page['fields'], ('aAbBcC', 'AABBCC'))]
        self.export(page['revision'], edits)
        with self.assertRaisesRegex(ValueError, '같은 DOCX run'):
            self.export(page['revision'], [edits[0], {**edits[1], 'color': 'auto'}])
        for value in (True, 0, '', '#AABBCC', 'ABC', 'AABBCCDD', 'zzzzzz', [], {}):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.export(page['revision'], [{**edits[0], 'color': value}])
        for markup in ('<w:color w:val="invalid"/>', '<w:color/><w:color/>', '<w:color w:themeColor="' + 'x' * 101 + '"/>'):
            self.make('<w:p><w:r><w:rPr>' + markup + '</w:rPr><w:t>원문</w:t></w:r></w:p>')
            page = self.read()
            self.assertFalse(page['fields'][0]['styleEditable'])
            self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '수정'}])

    def test_font_family_sets_all_scripts_and_removes_only_font_themes(self):
        self.make('<w:p><w:r><w:rPr><w:rFonts w:ascii="Latin" w:eastAsia="한글" w:cs="Arabic" w:asciiTheme="minorHAnsi" w:hAnsiTheme="majorHAnsi" w:eastAsiaTheme="minorEastAsia" w:cstheme="majorBidi" w:hint="eastAsia"/><w:color w:val="123456" w:themeColor="accent1"/></w:rPr><w:t>원문</w:t></w:r></w:p>')
        page = self.read()
        self.assertIsNone(page['fields'][0]['style']['fontFamily'])
        self.assertEqual(page['fields'][0]['style']['fonts']['eastAsia'], '한글')
        original = self.path.read_bytes()
        edit = {'index': 0, 'original': '원문', 'text': '수정\n추가'}
        for changes in ({}, {'fontFamily': '새 글꼴 & "이름"'}, {'fontFamily': None}):
            result = self.export(page['revision'], [{**edit, **changes}])
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                props = ET.fromstring(archive.read('word/document.xml')).find('.//{' + W + '}rPr')
                fonts = props.find('{' + W + '}rFonts')
                if 'fontFamily' not in changes:
                    self.assertEqual(fonts.get('{' + W + '}asciiTheme'), 'minorHAnsi')
                    self.assertEqual(fonts.get('{' + W + '}eastAsia'), '한글')
                elif changes['fontFamily'] is None:
                    self.assertIsNone(fonts)
                else:
                    self.assertEqual([fonts.get('{' + W + '}' + name) for name in FONT_SCRIPTS], [changes['fontFamily']] * 4)
                    self.assertTrue(all(fonts.get('{' + W + '}' + name) is None for name in FONT_THEMES))
                    self.assertEqual(fonts.get('{' + W + '}hint'), 'eastAsia')
                self.assertEqual(props.find('{' + W + '}color').get('{' + W + '}themeColor'), 'accent1')
        self.assertEqual(self.path.read_bytes(), original)

    def test_font_family_conflicts_and_invalid_values_do_not_export(self):
        self.make('<w:p><w:r><w:rPr><w:rFonts w:ascii="Same" w:hAnsi="Same" w:eastAsia="Same" w:cs="Same"/></w:rPr><w:t>첫째</w:t><w:t>둘째</w:t></w:r></w:p>')
        page = self.read()
        self.assertEqual(page['fields'][0]['style']['fontFamily'], 'Same')
        edits = [{'index': field['index'], 'original': field['text'], 'text': field['text'], 'fontFamily': name} for field, name in zip(page['fields'], ('New', 'Different'))]
        with self.assertRaisesRegex(ValueError, '같은 DOCX run'):
            self.export(page['revision'], edits)
        for name in ('', ' leading', 'trailing ', 'x' * 129, 'bad\tname', 'bad\x7fname', '\ud800', True, 1, []):
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.export(page['revision'], [{**edits[0], 'fontFamily': name}])
        self.make('<w:p><w:r><w:rPr><w:rFonts/><w:rFonts/></w:rPr><w:t>원문</w:t></w:r></w:p>')
        page = self.read()
        self.assertFalse(page['fields'][0]['styleEditable'])
        self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '수정'}])

    def test_paragraph_alignment_applies_across_runs_and_preserves_other_properties(self):
        self.make('<w:p><w:pPr><w:pStyle w:val="Body"/><w:spacing w:after="120"/><w:ind w:left="240"/><w:jc w:val="right"/><w:rPr><w:b/></w:rPr></w:pPr><w:r><w:t>첫째</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>둘째</w:t></w:r></w:p><w:p><w:r><w:t>다른 문단</w:t></w:r></w:p>')
        page = self.read()
        self.assertEqual([field['paragraphFirstIndex'] for field in page['fields']], [0, 0, 2])
        self.assertEqual([field['paragraphTextCount'] for field in page['fields']], [2, 2, 1])
        self.assertEqual(page['fields'][0]['paragraphStyle'], {'alignment': 'right'})
        original = self.path.read_bytes()
        for value in (*ALIGNMENTS, None):
            result = self.export(page['revision'], [{'index': 1, 'original': '둘째', 'text': '수정\n줄', 'alignment': value, 'bold': True}])
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
                root = ET.fromstring(archive.read('word/document.xml'))
                paragraphs = root.findall('.//{' + W + '}body/{' + W + '}p')
                props = paragraphs[0].find('{' + W + '}pPr')
                alignment = props.find('{' + W + '}jc')
                if value is None:
                    self.assertIsNone(alignment)
                else:
                    self.assertEqual(alignment.get('{' + W + '}val'), value)
                self.assertEqual(props.find('{' + W + '}ind').get('{' + W + '}left'), '240')
                self.assertEqual(props.find('{' + W + '}spacing').get('{' + W + '}after'), '120')
                self.assertIsNotNone(props.find('{' + W + '}rPr/{' + W + '}b'))
                self.assertIsNone(paragraphs[1].find('{' + W + '}pPr'))
        self.assertEqual(self.path.read_bytes(), original)

    def test_paragraph_alignment_conflicts_and_unsupported_properties_are_protected(self):
        self.make('<w:p><w:r><w:t>첫째</w:t></w:r><w:r><w:t>둘째</w:t></w:r></w:p>')
        page = self.read()
        edits = [{'index': field['index'], 'original': field['text'], 'text': field['text'], 'alignment': value} for field, value in zip(page['fields'], ('center', 'right'))]
        with self.assertRaisesRegex(ValueError, '같은 DOCX 문단'):
            self.export(page['revision'], edits)
        result = self.export(page['revision'], [edits[0], {**edits[1], 'alignment': 'center'}])
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as archive:
            paragraph = ET.fromstring(archive.read('word/document.xml')).find('.//{' + W + '}p')
            self.assertEqual(list(paragraph)[0].tag, '{' + W + '}pPr')
        for value in ('', 'unknown', True, 0, [], {}):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.export(page['revision'], [{**edits[0], 'alignment': value}])
        for markup in ('<w:jc w:val="unknown"/>', '<w:jc w:val="left"/><w:jc w:val="right"/>'):
            self.make('<w:p><w:pPr>' + markup + '</w:pPr><w:r><w:t>원문</w:t></w:r></w:p>')
            page = self.read()
            self.assertFalse(page['fields'][0]['paragraphStyleEditable'])
            self.assertTrue(page['fields'][0]['styleEditable'])
            self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '수정', 'bold': True}])
            with self.assertRaises(ValueError):
                self.export(page['revision'], [{'index': 0, 'original': '원문', 'text': '수정', 'alignment': 'center'}])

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
