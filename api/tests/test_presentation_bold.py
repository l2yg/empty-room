import sys
import unittest
import io
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from apps.domains.workspace_presentation_text import A, run_bold, set_run_bold, replace_text, run_property, set_run_property, UNDERLINE_VALUES
from apps.domains.workspace_presentation_drafts import WorkspacePresentationDrafts
from apps.domains.workspace_presentation_notes import editable_notes


class PresentationBoldTests(unittest.TestCase):
    def fixture(self, properties=''):
        paragraph = ET.fromstring('<a:p xmlns:a="' + A + '"><a:r>' + properties + '<a:t>원문</a:t></a:r></a:p>')
        parents = {child: parent for parent in paragraph.iter() for child in parent}
        return paragraph, paragraph.find('.//{' + A + '}t'), parents

    def test_bold_preserves_other_run_properties_and_inheritance(self):
        paragraph, text, parents = self.fixture('<a:rPr sz="1800" lang="ko-KR"><a:hlinkClick tooltip="keep"/></a:rPr>')
        self.assertIsNone(run_bold(text, parents))
        for value in (True, False, None):
            set_run_bold(text, value, parents)
            self.assertIs(run_bold(text, parents), value)
            properties = paragraph.find('.//{' + A + '}rPr')
            self.assertEqual(properties.get('sz'), '1800')
            self.assertEqual(properties.find('{' + A + '}hlinkClick').get('tooltip'), 'keep')

    def test_new_run_properties_are_first_and_multiline_clones_keep_bold(self):
        paragraph, text, parents = self.fixture()
        set_run_bold(text, True, parents)
        replace_text(text, '첫 줄\n다음 줄', parents)
        for run in paragraph.findall('{' + A + '}r'):
            self.assertEqual(run[0].tag, '{' + A + '}rPr')
            self.assertEqual(run[0].get('b'), '1')
        self.assertEqual(paragraph.find('{' + A + '}br/{' + A + '}rPr').get('b'), '1')

    def test_unknown_run_structure_and_non_boolean_draft_values_fail(self):
        for properties in ('<a:rPr b="unknown"/>', '<a:rPr/><a:rPr/>'):
            _, text, parents = self.fixture(properties)
            with self.assertRaises(ValueError):
                set_run_bold(text, True, parents)
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '원문'}
        for value in (True, False, None):
            WorkspacePresentationDrafts.validate([{**base, 'bold': value}], 1)
        for edit in ({**base, 'bold': 1}, {**base, 'bold': 'true'}, {**base, 'target': 'notes', 'text': '', 'removeParagraph': True, 'bold': True}):
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([edit], 1)

    def test_italic_and_font_size_preserve_other_attributes_and_multiline_runs(self):
        paragraph, text, parents = self.fixture('<a:rPr b="1" i="false" sz="1850" lang="ko-KR"/>')
        self.assertFalse(run_property(text, parents, 'i'))
        self.assertEqual(run_property(text, parents, 'sz'), 1850)
        set_run_property(text, True, parents, 'i')
        set_run_property(text, 2375, parents, 'sz')
        replace_text(text, '첫 줄\n다음 줄', parents)
        for properties in paragraph.iter('{' + A + '}rPr'):
            self.assertEqual(properties.get('b'), '1')
            self.assertEqual(properties.get('i'), '1')
            self.assertEqual(properties.get('sz'), '2375')
            self.assertEqual(properties.get('lang'), 'ko-KR')

    def test_size_boundaries_inheritance_and_draft_rejection(self):
        _, text, parents = self.fixture('<a:rPr b="1" sz="1800"/>')
        for value in (100, 400000, None):
            set_run_property(text, value, parents, 'sz')
            self.assertEqual(run_property(text, parents, 'sz'), value)
            self.assertTrue(run_bold(text, parents))
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '원문'}
        for edit in ({**base, 'italic': False, 'fontSize': 2375}, {**base, 'italic': None, 'fontSize': None}):
            WorkspacePresentationDrafts.validate([edit], 1)
        for value in (99, 400001, 18.5, True, '1800'):
            with self.assertRaises(ValueError):
                set_run_property(text, value, parents, 'sz')
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{**base, 'fontSize': value}], 1)
        for name in ('italic', 'fontSize'):
            WorkspacePresentationDrafts.validate([{**base, 'target': 'notes', name: None}], 1)
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{**base, 'target': 'notes', 'text': '', 'removeParagraph': True, name: None}], 1)

    def test_existing_note_run_style_metadata_and_new_paragraph_creation(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, 'w') as archive:
            archive.writestr('ppt/slides/_rels/slide1.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>')
            archive.writestr('ppt/notesSlides/notesSlide1.xml', '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="' + A + '"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="노트"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr b="1" i="0" sz="1850"/><a:t>원문</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>')
        original = buffer.getvalue()
        with zipfile.ZipFile(io.BytesIO(original)) as source:
            _, root, _, nodes, fields = editable_notes(source, 'ppt/slides/slide1.xml', {1})
            self.assertTrue(fields[0]['bold'])
            self.assertFalse(fields[0]['italic'])
            self.assertEqual(fields[0]['fontSize'], 1850)
            self.assertTrue(all(fields[0][name + 'Editable'] for name in ('bold', 'italic', 'fontSize')))
            self.assertTrue(fields[1]['newParagraph'])
            self.assertTrue(all(fields[1][name + 'Editable'] for name in ('bold', 'italic', 'fontSize')))
            parents = {child: parent for parent in root.iter() for child in parent}
            set_run_property(nodes[0], 2400, parents, 'sz')
            self.assertEqual(run_property(nodes[0], parents, 'sz'), 2400)
        self.assertEqual(buffer.getvalue(), original)

    def test_new_notes_and_style_only_empty_paragraphs_accept_valid_properties(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, 'w'):
            pass
        with zipfile.ZipFile(io.BytesIO(buffer.getvalue())) as source:
            _, root, _, nodes, fields = editable_notes(source, 'ppt/slides/slide1.xml', {0, 1})
            parents = {child: parent for parent in root.iter() for child in parent}
            self.assertGreaterEqual(len(fields), 2)
            for index in (0, 1):
                self.assertTrue(all(fields[index][name + 'Editable'] for name in ('bold', 'italic', 'fontSize', 'strike', 'caps', 'baseline')))
                self.assertEqual(nodes[index].text or '', '')
                self.assertIn(nodes[index], parents)
                set_run_bold(nodes[index], True, parents)
                set_run_property(nodes[index], False, parents, 'i')
                set_run_property(nodes[index], 2400, parents, 'sz')
                self.assertTrue(run_bold(nodes[index], parents))
                self.assertFalse(run_property(nodes[index], parents, 'i'))
                self.assertEqual(run_property(nodes[index], parents, 'sz'), 2400)
                set_run_property(nodes[index], 'dblStrike', parents, 'strike')
                set_run_property(nodes[index], 'small', parents, 'cap')
                self.assertEqual(run_property(nodes[index], parents, 'strike'), 'dblStrike')
                self.assertEqual(run_property(nodes[index], parents, 'cap'), 'small')
                self.assertIsNone(fields[index]['baseline'])
                set_run_property(nodes[index], -25000, parents, 'baseline')
                self.assertEqual(run_property(nodes[index], parents, 'baseline'), -25000)
                self.assertEqual(run_property(nodes[index], parents, 'sz'), 2400)

    def test_baseline_omission_and_explicit_zero_have_different_xml_contracts(self):
        paragraph, text, parents = self.fixture('<a:rPr baseline="+30000" sz="1850"/>')
        set_run_bold(text, False, parents)
        properties = paragraph.find('.//{' + A + '}rPr')
        self.assertEqual(properties.get('baseline'), '+30000')
        set_run_property(text, 0, parents, 'baseline')
        self.assertEqual(properties.get('baseline'), '0')
        set_run_property(text, None, parents, 'baseline')
        self.assertNotIn('baseline', properties.attrib)
        self.assertEqual(properties.get('sz'), '1850')
        self.assertEqual(properties.get('b'), '0')

    def test_baseline_preserves_text_size_links_and_multiline_properties(self):
        paragraph, text, parents = self.fixture('<a:rPr b="1" sz="1850" baseline="+30000"><a:hlinkClick tooltip="keep"/></a:rPr>')
        self.assertEqual(run_property(text, parents, 'baseline'), 30000)
        for value in (-2147483648, -25000, 0, 30000, 2147483647, None):
            with self.subTest(value=value):
                set_run_property(text, value, parents, 'baseline')
                self.assertEqual(run_property(text, parents, 'baseline'), value)
                properties = parents[text].find('{' + A + '}rPr')
                self.assertEqual(properties.get('sz'), '1850')
                self.assertEqual(properties.find('{' + A + '}hlinkClick').get('tooltip'), 'keep')
                self.assertEqual(text.text, '원문')
                for target in ('slide', 'notes'):
                    WorkspacePresentationDrafts.validate([{'slideIndex': 1, 'textIndex': 0, 'text': '원문', 'target': target, 'baseline': value}], 1)
        set_run_property(text, -25000, parents, 'baseline')
        replace_text(text, '첫 줄\n두 번째 줄', parents)
        reopened = ET.fromstring(ET.tostring(paragraph))
        self.assertEqual([node.text for node in reopened.iter('{' + A + '}t')], ['첫 줄', '두 번째 줄'])
        self.assertTrue(all(properties.get('baseline') == '-25000' for properties in reopened.iter('{' + A + '}rPr')))

    def test_baseline_rejects_bad_values_originals_and_paragraph_removal(self):
        paragraph, text, parents = self.fixture('<a:rPr baseline="30000" sz="1850"/>')
        original = ET.tostring(paragraph)
        for value in (True, False, 1.5, '30000', -2147483649, 2147483648):
            with self.subTest(value=value), self.assertRaises(ValueError):
                set_run_property(text, value, parents, 'baseline')
            self.assertEqual(ET.tostring(paragraph), original)
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{'slideIndex': 1, 'textIndex': 0, 'text': '원문', 'baseline': value}], 1)
        for value in ('--1', '+', '1.5', '2147483648', '-2147483649'):
            _, node, mapping = self.fixture('<a:rPr baseline="' + value + '"/>')
            with self.subTest(original=value), self.assertRaises(ValueError):
                run_property(node, mapping, 'baseline')
        with self.assertRaises(ValueError):
            WorkspacePresentationDrafts.validate([{'slideIndex': 1, 'textIndex': 0, 'text': '', 'target': 'notes', 'removeParagraph': True, 'baseline': 0}], 1)

    def test_strike_and_caps_preserve_text_other_styles_and_multiline_xml(self):
        paragraph, text, parents = self.fixture('<a:rPr b="1" i="0" u="wavy" sz="1850" lang="ko-KR"><a:latin typeface="Arial"/><a:hlinkClick tooltip="keep"/></a:rPr>')
        base = {'slideIndex': 1, 'textIndex': 0, 'text': 'Mixed Case 원문'}
        for name, attribute, values in (('strike', 'strike', ('noStrike', 'sngStrike', 'dblStrike')), ('caps', 'cap', ('none', 'small', 'all'))):
            for value in (*values, None):
                with self.subTest(name=name, value=value):
                    set_run_property(text, value, parents, attribute)
                    self.assertEqual(run_property(text, parents, attribute), value)
                    self.assertEqual(text.text, '원문')
                    properties = parents[text].find('{' + A + '}rPr')
                    self.assertEqual(properties.get('u'), 'wavy')
                    self.assertEqual(properties.get('sz'), '1850')
                    self.assertEqual(properties.find('{' + A + '}latin').get('typeface'), 'Arial')
                    self.assertEqual(properties.find('{' + A + '}hlinkClick').get('tooltip'), 'keep')
                    if value is None:
                        self.assertNotIn(attribute, properties.attrib)
                    else:
                        self.assertEqual(properties.get(attribute), value)
                    for target in ('slide', 'notes'):
                        WorkspacePresentationDrafts.validate([{**base, 'target': target, name: value}], 1)
        set_run_property(text, 'dblStrike', parents, 'strike')
        set_run_property(text, 'small', parents, 'cap')
        replace_text(text, 'Mixed Case\r\n두 번째 줄', parents)
        reopened = ET.fromstring(ET.tostring(paragraph))
        self.assertEqual([item.text for item in reopened.iter('{' + A + '}t')], ['Mixed Case', '두 번째 줄'])
        self.assertEqual(len(reopened.findall('{' + A + '}br')), 1)
        for properties in reopened.iter('{' + A + '}rPr'):
            self.assertEqual(properties.get('strike'), 'dblStrike')
            self.assertEqual(properties.get('cap'), 'small')
            self.assertEqual(properties.get('lang'), 'ko-KR')
            self.assertEqual(properties.get('b'), '1')

    def test_strike_and_caps_reject_bad_values_originals_and_paragraph_removal(self):
        base = {'slideIndex': 1, 'textIndex': 0, 'target': 'notes', 'text': '원문'}
        for name, attribute, valid in (('strike', 'strike', 'sngStrike'), ('caps', 'cap', 'all')):
            paragraph, text, parents = self.fixture('<a:rPr b="1"/>')
            original = ET.tostring(paragraph)
            for value in ('unknown', '', True, 1, 1.5, [], {}):
                with self.subTest(name=name, value=value):
                    with self.assertRaises(ValueError):
                        set_run_property(text, value, parents, attribute)
                    self.assertEqual(ET.tostring(paragraph), original)
                    with self.assertRaises(ValueError):
                        WorkspacePresentationDrafts.validate([{**base, name: value}], 1)
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{**base, 'text': '', 'removeParagraph': True, name: None}], 1)
            _, invalid_text, invalid_parents = self.fixture('<a:rPr ' + attribute + '="unknown"/>')
            with self.assertRaises(ValueError):
                set_run_property(invalid_text, valid, invalid_parents, attribute)

    def test_all_underline_values_none_and_inheritance_preserve_other_properties(self):
        paragraph, text, parents = self.fixture('<a:rPr b="1" i="true" sz="1850" lang="ko-KR"/>')
        base = {'slideIndex': 1, 'textIndex': 0, 'target': 'notes', 'text': '원문'}
        for value in (*UNDERLINE_VALUES, None):
            set_run_property(text, value, parents, 'u')
            self.assertEqual(run_property(text, parents, 'u'), value)
            self.assertTrue(run_bold(text, parents))
            self.assertEqual(run_property(text, parents, 'sz'), 1850)
            WorkspacePresentationDrafts.validate([{**base, 'underline': value}], 1)
        set_run_property(text, 'wavyDbl', parents, 'u')
        replace_text(text, '첫 줄\n다음 줄', parents)
        self.assertTrue(all(properties.get('u') == 'wavyDbl' for properties in paragraph.iter('{' + A + '}rPr')))
        for value in ('single', '', True, 1, [], {}):
            with self.assertRaises(ValueError):
                set_run_property(text, value, parents, 'u')
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{**base, 'underline': value}], 1)
        with self.assertRaises(ValueError):
            WorkspacePresentationDrafts.validate([{**base, 'text': '', 'removeParagraph': True, 'underline': None}], 1)

    def test_font_family_preserves_mixed_sources_until_explicit_override_and_keeps_symbol_links(self):
        paragraph, text, parents = self.fixture('<a:rPr b="1"><a:latin typeface="Arial" panose="00000000000000000000"/><a:ea typeface="맑은 고딕"/><a:sym typeface="Symbol"/><a:hlinkClick tooltip="keep"/></a:rPr>')
        self.assertEqual(run_property(text, parents, 'fontFamily'), {'latin': 'Arial', 'ea': '맑은 고딕', 'cs': None})
        set_run_property(text, 'Noto Sans', parents, 'fontFamily')
        self.assertEqual(run_property(text, parents, 'fontFamily'), 'Noto Sans')
        properties = paragraph.find('.//{' + A + '}rPr')
        self.assertEqual([child.tag.rsplit('}', 1)[-1] for child in properties], ['latin', 'ea', 'cs', 'sym', 'hlinkClick'])
        self.assertNotIn('panose', properties[0].attrib)
        self.assertEqual(properties.find('{' + A + '}sym').get('typeface'), 'Symbol')
        self.assertEqual(properties.find('{' + A + '}hlinkClick').get('tooltip'), 'keep')
        set_run_property(text, None, parents, 'fontFamily')
        self.assertIsNone(run_property(text, parents, 'fontFamily'))
        self.assertTrue(run_bold(text, parents))
        self.assertIsNotNone(properties.find('{' + A + '}sym'))

    def test_font_family_clones_across_line_breaks_and_rejects_invalid_draft_names(self):
        paragraph, text, parents = self.fixture()
        set_run_property(text, '맑은 고딕', parents, 'fontFamily')
        replace_text(text, '첫 줄\n다음 줄', parents)
        for properties in paragraph.iter('{' + A + '}rPr'):
            for kind in ('latin', 'ea', 'cs'):
                self.assertEqual(properties.find('{' + A + '}' + kind).get('typeface'), '맑은 고딕')
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '원문'}
        for value in ('', ' ', ' Arial', '+mn-lt', 'bad\nfont', '\ud800', 'x' * 201, True, {}):
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{**base, 'fontFamily': value}], 1)
        WorkspacePresentationDrafts.validate([{**base, 'target': 'notes', 'fontFamily': None}], 1)

    def test_theme_color_is_preserved_until_explicit_rgb_override_and_inheritance(self):
        paragraph, text, parents = self.fixture('<a:rPr b="1"><a:ln/><a:solidFill><a:schemeClr val="accent1"><a:alpha val="50000"/></a:schemeClr></a:solidFill><a:latin typeface="Arial"/><a:hlinkClick tooltip="keep"/></a:rPr>')
        original = ET.tostring(paragraph)
        self.assertEqual(run_property(text, parents, 'color'), {'kind': 'solidFill', 'type': 'schemeClr', 'value': 'accent1', 'modified': True})
        self.assertEqual(ET.tostring(paragraph), original)
        set_run_property(text, '#aB12cD', parents, 'color')
        self.assertEqual(run_property(text, parents, 'color'), '#AB12CD')
        properties = paragraph.find('.//{' + A + '}rPr')
        self.assertEqual([child.tag.rsplit('}', 1)[-1] for child in properties], ['ln', 'solidFill', 'latin', 'hlinkClick'])
        self.assertEqual(properties.find('{' + A + '}latin').get('typeface'), 'Arial')
        self.assertIsNone(properties.find('.//{' + A + '}alpha'))
        self.assertEqual(properties.find('{' + A + '}hlinkClick').get('tooltip'), 'keep')
        set_run_property(text, None, parents, 'color')
        self.assertIsNone(run_property(text, parents, 'color'))
        self.assertTrue(run_bold(text, parents))

    def test_color_fills_cloning_and_invalid_values(self):
        for fill in ('noFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill'):
            _, text, parents = self.fixture('<a:rPr><a:' + fill + '/></a:rPr>')
            self.assertEqual(run_property(text, parents, 'color'), {'kind': fill})
            set_run_property(text, '#000000', parents, 'color')
            self.assertEqual(run_property(text, parents, 'color'), '#000000')
        paragraph, text, parents = self.fixture()
        set_run_property(text, '#FFFFFF', parents, 'color')
        replace_text(text, '첫 줄\n다음 줄', parents)
        for properties in paragraph.iter('{' + A + '}rPr'):
            self.assertEqual(properties.find('{' + A + '}solidFill/{' + A + '}srgbClr').get('val'), 'FFFFFF')
        base = {'slideIndex': 1, 'textIndex': 0, 'text': '원문'}
        for value in ('red', '#FFF', '#11223344', '#GG0000', ' #112233', True, {}):
            with self.assertRaises(ValueError):
                WorkspacePresentationDrafts.validate([{**base, 'color': value}], 1)
        for properties in ('<a:rPr><a:noFill/><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr>', '<a:rPr><a:solidFill><a:srgbClr val="bad"/></a:solidFill></a:rPr>'):
            _, text, parents = self.fixture(properties)
            with self.assertRaises(ValueError):
                set_run_property(text, '#112233', parents, 'color')
