import sys
import io
import zipfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from apps.domains.workspace_presentation_text import A
from apps.domains.workspace_presentation_paragraph import ALIGNMENT_VALUES, annotate_paragraphs, paragraph_alignment, set_paragraph_alignment, paragraph_spacing, set_paragraph_spacing, PARAGRAPH_INTS, paragraph_integer, set_paragraph_integer, BULLET_SCHEMES, paragraph_bullet, set_paragraph_bullet, paragraph_tabs, set_paragraph_tabs
from apps.domains.workspace_presentation_drafts import WorkspacePresentationDrafts
from apps.domains.workspace_presentation_paragraph import paragraph_bool, set_paragraph_bool
from apps.domains.workspace_presentation_notes import editable_notes


class PresentationParagraphTests(unittest.TestCase):
    def test_created_empty_notes_serialize_direction_and_tabs_without_touching_source(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, 'w'):
            pass
        original = buffer.getvalue()
        with zipfile.ZipFile(io.BytesIO(original)) as source:
            _, root, _, nodes, fields = editable_notes(source, 'ppt/slides/slide1.xml', {0, 1})
            parents = {child: parent for parent in root.iter() for child in parent}
            for index, direction in enumerate((True, False)):
                self.assertTrue(fields[index]['rightToLeftEditable'])
                self.assertTrue(fields[index]['defaultTabSizeEditable'])
                set_paragraph_integer(nodes[index], 457201 + index, parents, 'defaultTabSize')
                set_paragraph_bool(nodes[index], direction, parents, 'rightToLeft')
                set_paragraph_tabs(nodes[index], [{'position': 914400, 'alignment': 'dec'}], parents)
            restored = ET.fromstring(ET.tostring(root, encoding='utf-8'))
            restored_parents = {child: parent for parent in restored.iter() for child in parent}
            restored_nodes = list(restored.iter('{' + A + '}t'))
            for index, direction in enumerate((True, False)):
                self.assertEqual(restored_nodes[index].text or '', '')
                self.assertIs(paragraph_bool(restored_nodes[index], restored_parents, 'rightToLeft'), direction)
                self.assertEqual(paragraph_integer(restored_nodes[index], restored_parents, 'defaultTabSize'), 457201 + index)
                self.assertEqual(paragraph_tabs(restored_nodes[index], restored_parents), [{'position': 914400, 'alignment': 'dec'}])
        self.assertEqual(buffer.getvalue(), original)

    def test_direction_and_default_tabs_preserve_independent_paragraph_properties(self):
        body, parents, nodes, fields = self.fixture('<a:p><a:pPr algn="r" rtl="true" defTabSz="1"><a:tabLst><a:tab pos="12700" algn="l"/></a:tabLst></a:pPr><a:r><a:t>본문</a:t></a:r><a:r><a:t>뒤</a:t></a:r></a:p>')
        annotate_paragraphs(nodes, fields, parents)
        self.assertTrue(fields[0]['rightToLeftEditable'])
        self.assertFalse(fields[1]['rightToLeftEditable'])
        self.assertEqual(paragraph_integer(nodes[0], parents, 'defaultTabSize'), 1)
        for value in (True, False, None):
            set_paragraph_bool(nodes[0], value, parents, 'rightToLeft')
            self.assertIs(paragraph_bool(nodes[0], parents, 'rightToLeft'), value)
            self.assertEqual(paragraph_tabs(nodes[0], parents), [{'position': 12700, 'alignment': 'l'}])
            self.assertEqual(paragraph_alignment(nodes[0], parents), 'r')
        for value in (-2147483648, 0, 2147483647, None):
            set_paragraph_integer(nodes[0], value, parents, 'defaultTabSize')
            self.assertEqual(paragraph_integer(nodes[0], parents, 'defaultTabSize'), value)

    def test_direction_rejects_coercion_and_invalid_original(self):
        _, parents, nodes, _ = self.fixture('<a:p><a:r><a:t>본문</a:t></a:r></a:p>')
        for value in (0, 1, 'true', [], {}):
            with self.assertRaises(ValueError):
                set_paragraph_bool(nodes[0], value, parents, 'rightToLeft')
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{'slideIndex': 1, 'textIndex': 0, 'text': '본문', 'rightToLeft': value}], 1)
        _, parents, nodes, fields = self.fixture('<a:p><a:pPr rtl="yes"/><a:r><a:t>본문</a:t></a:r></a:p>')
        annotate_paragraphs(nodes, fields, parents)
        self.assertFalse(fields[0]['rightToLeftEditable'])
        with self.assertRaises(ValueError):
            set_paragraph_bool(nodes[0], None, parents, 'rightToLeft')

    def fixture(self, content):
        body = ET.fromstring('<a:txBody xmlns:a="' + A + '">' + content + '</a:txBody>')
        parents = {child: parent for parent in body.iter() for child in parent}
        nodes = list(body.iter('{' + A + '}t'))
        fields = [{'index': index, 'text': node.text or '', 'readOnly': parents[node].tag != '{' + A + '}r'} for index, node in enumerate(nodes)]
        return body, parents, nodes, fields

    def test_only_first_run_edits_whole_paragraph_and_other_properties_remain(self):
        body, parents, nodes, fields = self.fixture('<a:p><a:pPr algn="r" marL="100"><a:spcBef><a:spcPts val="100"/></a:spcBef></a:pPr><a:r><a:rPr b="1"/><a:t>첫 구간</a:t></a:r><a:r><a:t>다음 구간</a:t></a:r></a:p>')
        annotate_paragraphs(nodes, fields, parents)
        self.assertEqual([field['alignmentStart'] for field in fields], [0, 0])
        self.assertTrue(fields[0]['alignmentEditable'])
        self.assertFalse(fields[1]['alignmentEditable'])
        for value in (*ALIGNMENT_VALUES, None):
            set_paragraph_alignment(nodes[0], value, parents)
            self.assertEqual(paragraph_alignment(nodes[1], parents), value)
            properties = body.find('{' + A + '}p/{' + A + '}pPr')
            self.assertEqual(properties.get('marL'), '100')
            self.assertEqual(properties.find('{' + A + '}spcBef/{' + A + '}spcPts').get('val'), '100')
            self.assertEqual(body.find('.//{' + A + '}rPr').get('b'), '1')
        self.assertEqual([node.text for node in nodes], ['첫 구간', '다음 구간'])

    def test_new_properties_are_inserted_first_and_unsupported_paragraphs_fail(self):
        body, parents, nodes, _ = self.fixture('<a:p><a:r><a:t>본문</a:t></a:r></a:p>')
        set_paragraph_alignment(nodes[0], 'ctr', parents)
        self.assertEqual(body[0][0].tag, '{' + A + '}pPr')
        for content in ('<a:p><a:pPr/><a:pPr/><a:r><a:t>중복</a:t></a:r></a:p>', '<a:p><a:fld><a:t>자동 필드</a:t></a:fld><a:r><a:t>일반</a:t></a:r></a:p>', '<a:p><a:pPr algn="unknown"/><a:r><a:t>잘못된 정렬</a:t></a:r></a:p>'):
            _, parents, nodes, fields = self.fixture(content)
            annotate_paragraphs(nodes, fields, parents)
            self.assertTrue(all(not field['alignmentEditable'] for field in fields))
            with self.assertRaises(ValueError):
                set_paragraph_alignment(nodes[0], 'ctr', parents)

    def test_draft_alignment_values_and_removal_conflict(self):
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '본문'}
        for value in (*ALIGNMENT_VALUES, None):
            WorkspacePresentationDrafts.validate([{**base, 'alignment': value}], 1)
        for value in ('center', '', True, 0, {}):
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{**base, 'alignment': value}], 1)
        with self.assertRaises(ValueError):
            WorkspacePresentationDrafts.validate([{**base, 'target': 'notes', 'text': '', 'removeParagraph': True, 'alignment': None}], 1)

    def test_relative_spacing_remains_unchanged_until_pt_override_and_other_properties_survive(self):
        body, parents, nodes, fields = self.fixture('<a:p><a:pPr algn="r" marL="100"><a:lnSpc><a:spcPct val="100000"/></a:lnSpc><a:spcBef><a:spcPct val="50000"/></a:spcBef><a:buChar char="•"/></a:pPr><a:r><a:t>본문</a:t></a:r></a:p>')
        original = ET.tostring(body)
        annotate_paragraphs(nodes, fields, parents)
        self.assertEqual(fields[0]['spaceBefore'], {'unit': 'percent', 'value': 50000})
        self.assertTrue(fields[0]['spaceBeforeEditable'])
        self.assertEqual(ET.tostring(body), original)
        set_paragraph_spacing(nodes[0], 1250, parents, 'spaceBefore')
        set_paragraph_spacing(nodes[0], 600, parents, 'spaceAfter')
        self.assertEqual(paragraph_spacing(nodes[0], parents, 'spaceBefore'), 1250)
        properties = body.find('{' + A + '}p/{' + A + '}pPr')
        self.assertEqual([child.tag.rsplit('}', 1)[-1] for child in properties], ['lnSpc', 'spcBef', 'spcAft', 'buChar'])
        self.assertEqual(properties.get('marL'), '100')
        self.assertEqual(properties.get('algn'), 'r')
        self.assertEqual(properties[0][0].get('val'), '100000')
        self.assertEqual(properties[-1].get('char'), '•')
        set_paragraph_spacing(nodes[0], None, parents, 'spaceBefore')
        self.assertIsNone(paragraph_spacing(nodes[0], parents, 'spaceBefore'))
        self.assertEqual(paragraph_spacing(nodes[0], parents, 'spaceAfter'), 600)

    def test_spacing_boundaries_invalid_sources_and_draft_values(self):
        _, parents, nodes, _ = self.fixture('<a:p><a:r><a:t>본문</a:t></a:r></a:p>')
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '본문'}
        for name in ('spaceBefore', 'spaceAfter'):
            for value in (0, 158400, None):
                set_paragraph_spacing(nodes[0], value, parents, name)
                self.assertEqual(paragraph_spacing(nodes[0], parents, name), value)
                WorkspacePresentationDrafts.validate([{**base, name: value}], 1)
            for value in (-1, 158401, 12.5, True, '1200', {}):
                with self.assertRaises(ValueError):
                    WorkspacePresentationDrafts.validate([{**base, name: value}], 1)
                with self.assertRaises(ValueError):
                    set_paragraph_spacing(nodes[0], value, parents, name)
        for spacing in ('<a:spcBef/><a:spcBef/>', '<a:spcBef><a:spcPts val="bad"/></a:spcBef>', '<a:spcBef><a:spcPts val="158401"/></a:spcBef>', '<a:spcBef><a:spcPct val="13200001"/></a:spcBef>'):
            _, parents, nodes, fields = self.fixture('<a:p><a:pPr>' + spacing + '</a:pPr><a:r><a:t>본문</a:t></a:r></a:p>')
            annotate_paragraphs(nodes, fields, parents)
            self.assertFalse(fields[0]['spaceBeforeEditable'])
            with self.assertRaises(ValueError):
                set_paragraph_spacing(nodes[0], 0, parents, 'spaceBefore')

    def test_line_and_paragraph_spacing_round_trip_percent_and_points_without_touching_other_slots(self):
        body, parents, nodes, fields = self.fixture('<a:p><a:pPr algn="ctr"><a:buChar char="•"/></a:pPr><a:r><a:t>본문</a:t></a:r></a:p>')
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '본문'}
        for name, value in [('spaceAfter', {'unit': 'percent', 'value': 50000}), ('spaceBefore', 600), ('lineSpacing', {'unit': 'percent', 'value': 120500})]:
            set_paragraph_spacing(nodes[0], value, parents, name)
            self.assertEqual(paragraph_spacing(nodes[0], parents, name), value)
            WorkspacePresentationDrafts.validate([{**base, name: value}], 1)
        properties = body.find('{' + A + '}p/{' + A + '}pPr')
        self.assertEqual([child.tag.rsplit('}', 1)[-1] for child in properties], ['lnSpc', 'spcBef', 'spcAft', 'buChar'])
        self.assertEqual(properties.get('algn'), 'ctr')
        set_paragraph_spacing(nodes[0], 1800, parents, 'lineSpacing')
        self.assertEqual(paragraph_spacing(nodes[0], parents, 'spaceBefore'), 600)
        self.assertEqual(paragraph_spacing(nodes[0], parents, 'spaceAfter'), {'unit': 'percent', 'value': 50000})
        annotate_paragraphs(nodes, fields, parents)
        self.assertTrue(fields[0]['lineSpacingEditable'])
        self.assertEqual(fields[0]['lineSpacing'], 1800)
        for value in ({'unit': 'percent', 'value': 0}, {'value': 13200000, 'unit': 'percent'}, None):
            set_paragraph_spacing(nodes[0], value, parents, 'lineSpacing')
            self.assertEqual(paragraph_spacing(nodes[0], parents, 'lineSpacing'), value)
        for value in ({'unit': 'percent', 'value': -1}, {'unit': 'percent', 'value': 13200001}, {'unit': 'percent', 'value': True}, {'unit': 'percent', 'value': 120.5}, {'unit': 'percent', 'value': 120000, 'extra': True}, {'unit': 'pt', 'value': 1200}):
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{**base, 'lineSpacing': value}], 1)
            with self.assertRaises(ValueError):
                set_paragraph_spacing(nodes[0], value, parents, 'lineSpacing')

    def test_margins_hanging_indent_and_level_preserve_other_paragraph_properties(self):
        body, parents, nodes, fields = self.fixture('<a:p><a:pPr algn="ctr" marL="12700" marR="25400" indent="-6350" lvl="2"><a:spcAft><a:spcPts val="600"/></a:spcAft><a:buChar char="•"/></a:pPr><a:r><a:t>첫 구간</a:t></a:r><a:r><a:t>다음 구간</a:t></a:r></a:p>')
        annotate_paragraphs(nodes, fields, parents)
        for name, expected in (('leftMargin', 12700), ('rightMargin', 25400), ('indent', -6350), ('level', 2)):
            self.assertEqual(fields[0][name], expected)
            self.assertTrue(fields[0][name + 'Editable'])
            self.assertFalse(fields[1][name + 'Editable'])
        set_paragraph_integer(nodes[0], -12700, parents, 'indent')
        set_paragraph_integer(nodes[0], 8, parents, 'level')
        set_paragraph_integer(nodes[0], None, parents, 'rightMargin')
        self.assertEqual(paragraph_integer(nodes[0], parents, 'indent'), -12700)
        self.assertEqual(paragraph_integer(nodes[0], parents, 'level'), 8)
        self.assertIsNone(paragraph_integer(nodes[0], parents, 'rightMargin'))
        properties = body.find('{' + A + '}p/{' + A + '}pPr')
        self.assertEqual(properties.get('marL'), '12700')
        self.assertEqual(properties.get('algn'), 'ctr')
        self.assertEqual(properties.find('{' + A + '}buChar').get('char'), '•')
        self.assertEqual(paragraph_spacing(nodes[0], parents, 'spaceAfter'), 600)

    def test_integer_paragraph_bounds_inheritance_and_invalid_originals(self):
        _, parents, nodes, _ = self.fixture('<a:p><a:r><a:t>본문</a:t></a:r></a:p>')
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '본문'}
        for name, (_, minimum, maximum) in PARAGRAPH_INTS.items():
            for value in (minimum, maximum, None):
                set_paragraph_integer(nodes[0], value, parents, name)
                self.assertEqual(paragraph_integer(nodes[0], parents, name), value)
                WorkspacePresentationDrafts.validate([{**base, name: value}], 1)
            for value in (minimum - 1, maximum + 1, True, 0.5, '0', {}):
                with self.assertRaises(ValueError):
                    set_paragraph_integer(nodes[0], value, parents, name)
                with self.assertRaises(ValueError):
                    WorkspacePresentationDrafts.validate([{**base, name: value}], 1)
        for attributes, name in (('marL="-1"', 'leftMargin'), ('indent="51206401"', 'indent'), ('lvl="9"', 'level'), ('marR="bad"', 'rightMargin')):
            _, parents, nodes, fields = self.fixture('<a:p><a:pPr ' + attributes + '/><a:r><a:t>본문</a:t></a:r></a:p>')
            annotate_paragraphs(nodes, fields, parents)
            self.assertFalse(fields[0][name + 'Editable'])
            with self.assertRaises(ValueError):
                set_paragraph_integer(nodes[0], None, parents, name)

    def test_bullet_kinds_and_numbering_preserve_font_size_color_and_paragraph_settings(self):
        body, parents, nodes, fields = self.fixture('<a:p><a:pPr marL="12700" indent="-6350"><a:spcAft><a:spcPts val="600"/></a:spcAft><a:buClrTx/><a:buSzPct val="100000"/><a:buFont typeface="Symbol"/><a:buBlip/><a:tabLst/><a:defRPr b="1"/></a:pPr><a:r><a:t>본문</a:t></a:r></a:p>')
        original = ET.tostring(body)
        self.assertEqual(paragraph_bullet(nodes[0], parents), {'kind': 'picture'})
        self.assertEqual(ET.tostring(body), original)
        for value in ({'kind': 'char', 'char': '•'}, {'kind': 'char', 'char': '😀'}, {'kind': 'none'}, {'kind': 'auto', 'scheme': 'arabicPeriod'}, {'kind': 'auto', 'scheme': 'romanUcPeriod', 'startAt': 32767}, None):
            set_paragraph_bullet(nodes[0], value, parents)
            self.assertEqual(paragraph_bullet(nodes[0], parents), value)
            properties = body.find('{' + A + '}p/{' + A + '}pPr')
            self.assertEqual(properties.get('marL'), '12700')
            self.assertEqual(properties.get('indent'), '-6350')
            self.assertEqual(properties.find('{' + A + '}buFont').get('typeface'), 'Symbol')
            self.assertIsNotNone(properties.find('{' + A + '}buClrTx'))
            self.assertEqual(properties.find('{' + A + '}buSzPct').get('val'), '100000')
            self.assertEqual(properties.find('{' + A + '}defRPr').get('b'), '1')
        for scheme in BULLET_SCHEMES:
            set_paragraph_bullet(nodes[0], {'kind': 'auto', 'scheme': scheme}, parents)
            self.assertEqual(paragraph_bullet(nodes[0], parents), {'kind': 'auto', 'scheme': scheme})
        annotate_paragraphs(nodes, fields, parents)
        self.assertTrue(fields[0]['bulletEditable'])
        children = [child.tag.rsplit('}', 1)[-1] for child in body.find('{' + A + '}p/{' + A + '}pPr')]
        self.assertLess(children.index('buAutoNum'), children.index('tabLst'))

    def test_invalid_bullets_and_number_start_values_fail_closed(self):
        _, parents, nodes, _ = self.fixture('<a:p><a:r><a:t>본문</a:t></a:r></a:p>')
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '본문'}
        invalid = [True, {}, {'kind': 'picture'}, {'kind': 'none', 'extra': True}, {'kind': 'char', 'char': ''}, {'kind': 'char', 'char': 'ab'}, {'kind': 'char', 'char': '\n'}, {'kind': 'auto', 'scheme': 'bad'}, {'kind': 'auto', 'scheme': 'arabicPeriod', 'startAt': 0}, {'kind': 'auto', 'scheme': 'arabicPeriod', 'startAt': 32768}, {'kind': 'auto', 'scheme': 'arabicPeriod', 'startAt': True}]
        for value in invalid:
            with self.assertRaises(ValueError):
                set_paragraph_bullet(nodes[0], value, parents)
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{**base, 'bullet': value}], 1)
        for bullets in ('<a:buNone/><a:buChar char="•"/>', '<a:buAutoNum type="bad"/>', '<a:buAutoNum type="arabicPeriod" startAt="0"/>'):
            _, parents, nodes, fields = self.fixture('<a:p><a:pPr>' + bullets + '</a:pPr><a:r><a:t>본문</a:t></a:r></a:p>')
            annotate_paragraphs(nodes, fields, parents)
            self.assertFalse(fields[0]['bulletEditable'])
            with self.assertRaises(ValueError):
                set_paragraph_bullet(nodes[0], None, parents)

    def test_tab_round_trip_order_empty_and_inheritance_preserve_other_settings(self):
        body, parents, nodes, fields = self.fixture('<a:p><a:pPr marL="12700"><a:buChar char="•"/><a:tabLst><a:tab pos="12701" algn="dec"/></a:tabLst><a:defRPr b="1"/></a:pPr><a:r><a:t>본문</a:t></a:r></a:p>')
        self.assertEqual(paragraph_tabs(nodes[0], parents), [{'position': 12701, 'alignment': 'dec'}])
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '본문'}
        values = [[{'position': -2147483648, 'alignment': 'l'}, {'position': 0, 'alignment': 'ctr'}, {'position': 12700, 'alignment': 'r'}, {'position': 2147483647, 'alignment': 'dec'}], [], None]
        for value in values:
            set_paragraph_tabs(nodes[0], value, parents)
            self.assertEqual(paragraph_tabs(nodes[0], parents), value)
            WorkspacePresentationDrafts.validate([{**base, 'tabs': value}], 1)
            properties = body.find('{' + A + '}p/{' + A + '}pPr')
            self.assertEqual(properties.get('marL'), '12700')
            self.assertEqual(properties.find('{' + A + '}buChar').get('char'), '•')
            self.assertEqual(properties.find('{' + A + '}defRPr').get('b'), '1')
            if value is not None:
                self.assertLess(list(properties).index(properties.find('{' + A + '}tabLst')), list(properties).index(properties.find('{' + A + '}defRPr')))
        annotate_paragraphs(nodes, fields, parents)
        self.assertTrue(fields[0]['tabsEditable'])

    def test_invalid_or_implicit_tabs_fail_closed_without_guessing_application_defaults(self):
        _, parents, nodes, _ = self.fixture('<a:p><a:r><a:t>본문</a:t></a:r></a:p>')
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '본문'}
        valid = {'position': 12700, 'alignment': 'l'}
        invalid = [True, {}, [valid] * 2, [{'position': 2, 'alignment': 'l'}, {'position': 1, 'alignment': 'r'}], [{'position': True, 'alignment': 'l'}], [{'position': 2147483648, 'alignment': 'l'}], [{'position': 1, 'alignment': 'bad'}], [{'position': 1}], [{**valid, 'extra': True}], [{'position': index, 'alignment': 'l'} for index in range(33)]]
        for value in invalid:
            with self.assertRaises(ValueError):
                set_paragraph_tabs(nodes[0], value, parents)
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{**base, 'tabs': value}], 1)
        for tabs in ('<a:tabLst/><a:tabLst/>', '<a:tabLst><a:tab pos="1"/></a:tabLst>', '<a:tabLst><a:tab algn="l"/></a:tabLst>', '<a:tabLst><a:tab pos="1" algn="bad"/></a:tabLst>'):
            _, parents, nodes, fields = self.fixture('<a:p><a:pPr>' + tabs + '</a:pPr><a:r><a:t>본문</a:t></a:r></a:p>')
            annotate_paragraphs(nodes, fields, parents)
            self.assertFalse(fields[0]['tabsEditable'])
            with self.assertRaises(ValueError):
                set_paragraph_tabs(nodes[0], None, parents)
