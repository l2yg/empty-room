import asyncio
import base64
import hashlib
import io
import os
import posixpath
import re
import stat
import zipfile
from copy import deepcopy
from pathlib import Path
from urllib.parse import unquote
from xml.etree import ElementTree as ET

from apps.domains.workspace_office_text import W, document_part, note_id, header_footer_parts
from apps.domains.workspace_xlsx_archive import REL, XML, parse_xml, xml_bytes
from apps.domains.workspace_office_styles import UNDERLINES, STYLE_NAMES, FONT_SCRIPTS, FONT_THEMES, INDENTS, valid_style


def run_style(run):
    if run is None or run.tag != '{' + W + '}r':
        return None
    properties = run.findall('{' + W + '}rPr')
    if len(properties) > 1 or properties and list(run)[0] is not properties[0]:
        return None
    result = {}
    for name, tag in (('bold', 'b'), ('italic', 'i')):
        nodes = properties[0].findall('{' + W + '}' + tag) if properties else []
        if len(nodes) > 1 or nodes and (len(nodes[0]) or set(nodes[0].attrib) - {'{' + W + '}val'}):
            return None
        value = nodes[0].get('{' + W + '}val', 'true') if nodes else None
        if value not in (None, 'true', 'false', '1', '0', 'on', 'off'):
            return None
        result[name] = None if value is None else value in ('true', '1', 'on')
    sizes = properties[0].findall('{' + W + '}sz') if properties else []
    if len(sizes) > 1 or sizes and (len(sizes[0]) or set(sizes[0].attrib) != {'{' + W + '}val'}):
        return None
    value = sizes[0].get('{' + W + '}val') if sizes else None
    if value is not None and (not re.fullmatch('[0-9]{1,8}', value) or int(value) < 1):
        return None
    result['fontSize'] = int(value) / 2 if value is not None else None
    underlines = properties[0].findall('{' + W + '}u') if properties else []
    underline_attributes = {'{' + W + '}' + key for key in ('val', 'color', 'themeColor', 'themeTint', 'themeShade')}
    if len(underlines) > 1 or underlines and (len(underlines[0]) or set(underlines[0].attrib) - underline_attributes):
        return None
    value = underlines[0].get('{' + W + '}val', 'single') if underlines else None
    if value is not None and value not in UNDERLINES:
        return None
    result['underline'] = value
    colors = properties[0].findall('{' + W + '}color') if properties else []
    color_attributes = {'{' + W + '}' + key for key in ('val', 'themeColor', 'themeTint', 'themeShade')}
    if len(colors) > 1 or colors and (len(colors[0]) or set(colors[0].attrib) - color_attributes or any(len(attribute) > 100 for attribute in colors[0].attrib.values())):
        return None
    color = colors[0] if colors else None
    value = color.get('{' + W + '}val') if color is not None else None
    if value is not None and not valid_style('color', value):
        return None
    result['color'] = value
    result['colorTheme'] = {key: color.get('{' + W + '}' + key) for key in ('themeColor', 'themeTint', 'themeShade') if color is not None and color.get('{' + W + '}' + key) is not None}
    fonts = properties[0].findall('{' + W + '}rFonts') if properties else []
    font_attributes = {'{' + W + '}' + key for key in (*FONT_SCRIPTS, *FONT_THEMES, 'hint')}
    if len(fonts) > 1 or fonts and (len(fonts[0]) or set(fonts[0].attrib) - font_attributes or any(len(attribute) > 128 for attribute in fonts[0].attrib.values())):
        return None
    font = fonts[0] if fonts else None
    result['fonts'] = {key: font.get('{' + W + '}' + key) for key in (*FONT_SCRIPTS, *FONT_THEMES, 'hint') if font is not None and font.get('{' + W + '}' + key) is not None}
    direct = [result['fonts'].get(key) for key in FONT_SCRIPTS]
    result['fontFamily'] = direct[0] if direct[0] and len(set(direct)) == 1 and not any(key in result['fonts'] for key in FONT_THEMES) else None
    highlights = properties[0].findall('{' + W + '}highlight') if properties else []
    if len(highlights) > 1 or highlights and (len(highlights[0]) or set(highlights[0].attrib) != {'{' + W + '}val'}):
        return None
    value = highlights[0].get('{' + W + '}val') if highlights else None
    if not valid_style('highlight', value):
        return None
    result['highlight'] = value
    for name, tag in (('strike', 'strike'), ('doubleStrike', 'dstrike')):
        nodes = properties[0].findall('{' + W + '}' + tag) if properties else []
        if len(nodes) > 1 or nodes and (len(nodes[0]) or set(nodes[0].attrib) - {'{' + W + '}val'}):
            return None
        value = nodes[0].get('{' + W + '}val', 'true') if nodes else None
        if value not in (None, 'true', 'false', '1', '0', 'on', 'off'):
            return None
        result[name] = None if value is None else value in ('true', '1', 'on')
    if result['strike'] is not None and result['doubleStrike'] is not None:
        return None
    positions = properties[0].findall('{' + W + '}vertAlign') if properties else []
    if len(positions) > 1 or positions and (len(positions[0]) or set(positions[0].attrib) != {'{' + W + '}val'}):
        return None
    value = positions[0].get('{' + W + '}val') if positions else None
    if not valid_style('verticalAlignment', value):
        return None
    result['verticalAlignment'] = value
    return result


def apply_run_style(run, changes):
    properties = run.find('{' + W + '}rPr')
    present = [changes[name] is not None if name in changes else properties is not None and properties.find('{' + W + '}' + tag) is not None for name, tag in (('strike', 'strike'), ('doubleStrike', 'dstrike'))]
    if all(present):
        raise ValueError('단일·이중 취소선은 하나의 직접 속성만 남겨주세요. 다른 쪽은 상속으로 바꿔주세요.')
    if properties is None:
        properties = ET.Element('{' + W + '}rPr')
        run.insert(0, properties)
    for name, tag in (('fontFamily', 'rFonts'), ('bold', 'b'), ('italic', 'i'), ('strike', 'strike'), ('doubleStrike', 'dstrike'), ('color', 'color'), ('fontSize', 'sz'), ('highlight', 'highlight'), ('underline', 'u'), ('verticalAlignment', 'vertAlign')):
        if name not in changes:
            continue
        existing = properties.find('{' + W + '}' + tag)
        if changes[name] is None:
            if existing is not None:
                properties.remove(existing)
            continue
        if existing is None:
            existing = ET.Element('{' + W + '}' + tag)
            leading = {'rStyle', 'rFonts'} | ({'b', 'bCs'} if tag == 'i' else set())
            if tag == 'rFonts':
                leading = {'rStyle'}
            if tag in ('strike', 'dstrike'):
                leading.update(('b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps'))
                if tag == 'dstrike':
                    leading.add('strike')
            if tag in ('sz', 'highlight', 'u'):
                leading.update(('b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position'))
            if tag == 'color':
                leading.update(('b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden'))
            if tag == 'u':
                leading.update(('sz', 'szCs', 'highlight'))
            if tag == 'highlight':
                leading.update(('sz', 'szCs'))
            if tag == 'vertAlign':
                leading.update(('b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText'))
            position = 0
            while position < len(properties) and properties[position].tag in {'{' + W + '}' + value for value in leading}:
                position += 1
            properties.insert(position, existing)
        if name == 'fontFamily':
            for attribute in FONT_THEMES:
                existing.attrib.pop('{' + W + '}' + attribute, None)
            for attribute in FONT_SCRIPTS:
                existing.set('{' + W + '}' + attribute, changes[name])
            continue
        value = changes[name] if name in ('underline', 'color', 'highlight', 'verticalAlignment') else str(int(changes[name] * 2)) if name == 'fontSize' else '1' if changes[name] else '0'
        if name == 'color':
            for attribute in ('themeColor', 'themeTint', 'themeShade'):
                existing.attrib.pop('{' + W + '}' + attribute, None)
            value = value if value == 'auto' else value.upper()
        existing.set('{' + W + '}val', value)


def paragraph_style(paragraph):
    if paragraph is None:
        return None
    properties = paragraph.findall('{' + W + '}pPr')
    if len(properties) > 1 or properties and list(paragraph)[0] is not properties[0]:
        return None
    nodes = properties[0].findall('{' + W + '}jc') if properties else []
    if len(nodes) > 1 or nodes and (len(nodes[0]) or set(nodes[0].attrib) != {'{' + W + '}val'}):
        return None
    value = nodes[0].get('{' + W + '}val') if nodes else None
    return {'alignment': value} if valid_style('alignment', value) else None


def apply_paragraph_alignment(paragraph, value):
    properties = paragraph.find('{' + W + '}pPr')
    if properties is None:
        if value is None:
            return
        properties = ET.Element('{' + W + '}pPr')
        paragraph.insert(0, properties)
    alignment = properties.find('{' + W + '}jc')
    if value is None:
        if alignment is not None:
            properties.remove(alignment)
        return
    if alignment is None:
        alignment = ET.Element('{' + W + '}jc')
        leading = {'{' + W + '}' + name for name in ('pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap')}
        position = 0
        while position < len(properties) and properties[position].tag in leading:
            position += 1
        properties.insert(position, alignment)
    alignment.set('{' + W + '}val', value)


def paragraph_spacing(paragraph):
    if paragraph is None:
        return None
    properties = paragraph.findall('{' + W + '}pPr')
    if len(properties) > 1 or properties and list(paragraph)[0] is not properties[0]:
        return None
    nodes = properties[0].findall('{' + W + '}spacing') if properties else []
    names = ('before', 'after', 'beforeLines', 'afterLines', 'beforeAutospacing', 'afterAutospacing', 'line', 'lineRule')
    if len(nodes) > 1 or nodes and (len(nodes[0]) or set(nodes[0].attrib) - {'{' + W + '}' + name for name in names}):
        return None
    attributes = {name: nodes[0].get('{' + W + '}' + name) for name in names if nodes and nodes[0].get('{' + W + '}' + name) is not None}
    if any(not re.fullmatch('[0-9]{1,8}', value) for name, value in attributes.items() if name in ('before', 'after', 'beforeLines', 'afterLines')) or any(value not in ('true', 'false', '1', '0', 'on', 'off') for name, value in attributes.items() if name.endswith('Autospacing')):
        return None
    return {'spaceBefore': int(attributes['before']) / 20 if 'before' in attributes else None, 'spaceAfter': int(attributes['after']) / 20 if 'after' in attributes else None, 'lineSpacing': {'rule': attributes.get('lineRule'), 'value': int(attributes['line'])} if 'line' in attributes and re.fullmatch('[0-9]{1,8}', attributes['line']) else None, 'attributes': attributes}


def apply_paragraph_spacing(paragraph, changes):
    properties = paragraph.find('{' + W + '}pPr')
    if properties is None:
        if all(value is None for value in changes.values()):
            return
        properties = ET.Element('{' + W + '}pPr')
        paragraph.insert(0, properties)
    spacing = properties.find('{' + W + '}spacing')
    if spacing is None:
        if all(value is None for value in changes.values()):
            return
        spacing = ET.Element('{' + W + '}spacing')
        leading = {'{' + W + '}' + name for name in ('pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid')}
        position = 0
        while position < len(properties) and properties[position].tag in leading:
            position += 1
        properties.insert(position, spacing)
    for name, value in changes.items():
        if name == 'lineSpacing':
            for attribute in ('line', 'lineRule'):
                spacing.attrib.pop('{' + W + '}' + attribute, None)
            if value is not None:
                spacing.set('{' + W + '}line', str(value['value']))
                spacing.set('{' + W + '}lineRule', value['rule'])
            continue
        side = 'before' if name == 'spaceBefore' else 'after'
        for attribute in (side, side + 'Lines', side + 'Autospacing'):
            spacing.attrib.pop('{' + W + '}' + attribute, None)
        if value is not None:
            spacing.set('{' + W + '}' + side, str(round(value * 20)))
            spacing.set('{' + W + '}' + side + 'Autospacing', '0')
    if not spacing.attrib:
        properties.remove(spacing)


def paragraph_indentation(paragraph):
    if paragraph is None:
        return None
    properties = paragraph.findall('{' + W + '}pPr')
    if len(properties) > 1 or properties and list(paragraph)[0] is not properties[0]:
        return None
    nodes = properties[0].findall('{' + W + '}ind') if properties else []
    names = tuple(INDENTS.values()) + tuple(name + 'Chars' for name in INDENTS.values())
    if len(nodes) > 1 or nodes and (len(nodes[0]) or set(nodes[0].attrib) - {'{' + W + '}' + name for name in names}):
        return None
    attributes = {name: nodes[0].get('{' + W + '}' + name) for name in names if nodes and nodes[0].get('{' + W + '}' + name) is not None}
    if any(not re.fullmatch('-?[0-9]{1,8}' if name in ('left', 'right', 'start', 'end') else '[0-9]{1,8}', value) for name, value in attributes.items()):
        return None
    return {**{name: int(attributes[tag]) / 20 if tag in attributes else None for name, tag in INDENTS.items()}, 'attributes': attributes}


def apply_paragraph_indentation(paragraph, changes):
    if changes.get('indentFirstLine') is not None and changes.get('indentHanging') is not None:
        raise ValueError('첫 줄 들여쓰기와 내어쓰기를 동시에 직접 지정할 수 없습니다.')
    properties = paragraph.find('{' + W + '}pPr')
    if properties is None:
        if all(value is None for value in changes.values()):
            return
        properties = ET.Element('{' + W + '}pPr')
        paragraph.insert(0, properties)
    indent = properties.find('{' + W + '}ind')
    if indent is None:
        if all(value is None for value in changes.values()):
            return
        indent = ET.Element('{' + W + '}ind')
        leading = {'{' + W + '}' + name for name in ('pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing')}
        position = 0
        while position < len(properties) and properties[position].tag in leading:
            position += 1
        properties.insert(position, indent)
    for name, value in changes.items():
        tag = INDENTS[name]
        for attribute in (tag, tag + 'Chars'):
            indent.attrib.pop('{' + W + '}' + attribute, None)
        if value is not None:
            if tag in ('firstLine', 'hanging'):
                opposite = 'hanging' if tag == 'firstLine' else 'firstLine'
                for attribute in (opposite, opposite + 'Chars'):
                    indent.attrib.pop('{' + W + '}' + attribute, None)
            indent.set('{' + W + '}' + tag, str(round(value * 20)))
    if not indent.attrib:
        properties.remove(indent)


def snapshot(filename, expected=None):
    if not isinstance(filename, str) or not Path(filename).is_absolute() or Path(filename).suffix.lower() != '.docx':
        raise ValueError('등록된 DOCX를 선택해주세요.')
    if expected is not None and (not isinstance(expected, str) or not re.fullmatch('[a-f0-9]{64}', expected)):
        raise ValueError('DOCX 원본 버전을 확인해주세요.')
    def identity(info):
        return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns
    before = os.lstat(filename)
    if not stat.S_ISREG(before.st_mode) or before.st_size > 20 * 1024 * 1024:
        raise ValueError('DOCX 편집은 최대 20MiB의 일반 파일을 지원합니다.')
    with open(filename, 'rb') as handle:
        opened = os.fstat(handle.fileno())
        if identity(opened) != identity(before):
            raise ValueError('DOCX가 교체됐습니다. 원본을 다시 확인해주세요.')
        raw = handle.read(20 * 1024 * 1024 + 1)
        if len(raw) != opened.st_size or identity(os.fstat(handle.fileno())) != identity(opened) or identity(os.lstat(filename)) != identity(opened):
            raise ValueError('DOCX를 읽는 동안 원본이 변경됐습니다.')
    revision = hashlib.sha256(raw).hexdigest()
    if expected is not None and revision != expected:
        raise ValueError('DOCX 원본 버전이 변경됐습니다. 현재 편집을 유지하고 원본을 다시 확인해주세요.')
    return raw, revision


def body_fields(archive):
    entries = archive.infolist()
    names = [item.filename for item in entries]
    if len(entries) > 2000 or len(set(names)) != len(names) or sum(item.file_size for item in entries) > 64 * 1024 * 1024 or any(item.file_size > 16 * 1024 * 1024 or item.flag_bits & 1 or item.filename.lower().endswith('vbaproject.bin') or item.filename.lower().startswith('_xmlsignatures/') for item in entries):
        raise ValueError('DOCX의 크기·매크로·암호화·전자 서명 제한을 확인해주세요.')
    types, _ = parse_xml(archive.read('[Content_Types].xml'), max_depth=100, max_elements=200000)
    content = 'http://schemas.openxmlformats.org/package/2006/content-types'
    if types.tag != '{' + content + '}Types' or any('digital-signature' in item.get('ContentType', '').lower() for item in types):
        raise ValueError('DOCX 콘텐츠 형식 또는 전자 서명을 확인해주세요.')
    main = [item for item in types if item.tag == '{' + content + '}Override' and item.get('PartName') == '/word/document.xml']
    if len(main) != 1 or main[0].get('ContentType') != 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml':
        raise ValueError('일반 DOCX 본문 콘텐츠 형식만 편집할 수 있습니다.')
    links = None
    if 'word/_rels/document.xml.rels' in names:
        links, _ = parse_xml(archive.read('word/_rels/document.xml.rels'), max_depth=100, max_elements=200000)
        if links.tag != '{http://schemas.openxmlformats.org/package/2006/relationships}Relationships':
            raise ValueError('DOCX 설정 관계 형식을 확인해주세요.')
        settings = [item for item in links if item.get('Type') == REL + '/settings']
        if len(settings) > 1:
            raise ValueError('DOCX 설정 연결이 중복됐습니다.')
        for item in settings:
            target = unquote(item.get('Target', ''), errors='strict')
            filename = posixpath.normpath(target.lstrip('/') if target.startswith('/') else 'word/' + target)
            if item.get('TargetMode', 'Internal') != 'Internal' or not filename.startswith('word/') or any(char in target for char in '\\?#'):
                raise ValueError('DOCX 내부 설정 연결을 확인해주세요.')
            config, _ = parse_xml(archive.read(filename), max_depth=100, max_elements=200000)
            if config.tag != '{' + W + '}settings' or any(element.tag in {'{' + W + '}documentProtection', '{' + W + '}writeProtection', '{' + W + '}trackRevisions'} for element in config.iter()):
                raise ValueError('보호 또는 변경 내용 추적 설정이 있는 DOCX는 편집하지 않습니다.')
    root, namespaces = parse_xml(archive.read('word/document.xml'), max_depth=100, max_elements=200000)
    bodies = root.findall('{' + W + '}body')
    if root.tag != '{' + W + '}document' or len(bodies) != 1:
        raise ValueError('DOCX 본문 구조를 확인해주세요.')
    body = bodies[0]
    scopes = [('word/document.xml', root, namespaces, body, 'body')]
    for kind in ('footnotes', 'endnotes'):
        if document_part(archive, kind, body) is None:
            continue
        link = next(item for item in links if item.get('Type') == REL + '/' + kind)
        target = unquote(link.get('Target', ''), errors='strict')
        filename = posixpath.normpath(target.lstrip('/') if target.startswith('/') else 'word/' + target)
        note_types = [item for item in types if item.tag == '{' + content + '}Override' and item.get('PartName') == '/' + filename]
        if len(note_types) != 1 or note_types[0].get('ContentType') != 'application/vnd.openxmlformats-officedocument.wordprocessingml.' + kind + '+xml':
            raise ValueError('DOCX 각주/미주 콘텐츠 형식을 확인해주세요.')
        notes, note_namespaces = parse_xml(archive.read(filename), max_depth=100, max_elements=200000)
        scopes.append((filename, notes, note_namespaces, notes, kind))
    section_labels = {}
    for kind in ('headers', 'footers'):
        grouped = header_footer_parts(archive, body, kind, include_sources=True)
        if grouped is None:
            continue
        for wrapper in grouped:
            filename = wrapper.get('source')
            part_types = [item for item in types if item.tag == '{' + content + '}Override' and item.get('PartName') == '/' + filename]
            expected_type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.' + ('header' if kind == 'headers' else 'footer') + '+xml'
            if len(part_types) != 1 or part_types[0].get('ContentType') != expected_type:
                raise ValueError('DOCX 머리말/꼬리말 콘텐츠 형식을 확인해주세요.')
            part_root, part_namespaces = parse_xml(archive.read(filename), max_depth=100, max_elements=200000)
            section_labels[filename] = {'sectionLabel': wrapper.get('label', '')[:500], 'referenceCount': int(wrapper.get('referenceCount'))}
            scopes.append((filename, part_root, part_namespaces, part_root, kind))
    if document_part(archive, 'comments', body) is not None:
        link = next(item for item in links if item.get('Type') == REL + '/comments')
        target = unquote(link.get('Target', ''), errors='strict')
        filename = posixpath.normpath(target.lstrip('/') if target.startswith('/') else 'word/' + target)
        comment_types = [item for item in types if item.tag == '{' + content + '}Override' and item.get('PartName') == '/' + filename]
        if len(comment_types) != 1 or comment_types[0].get('ContentType') != 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml':
            raise ValueError('DOCX 댓글 콘텐츠 형식을 확인해주세요.')
        comments, comment_namespaces = parse_xml(archive.read(filename), max_depth=100, max_elements=200000)
        scopes.append((filename, comments, comment_namespaces, comments, 'comments'))
    excluded = {'{' + W + '}' + name for name in ('ins', 'del', 'moveFrom', 'moveTo', 'fldChar', 'instrText', 'fldSimple', 'sdt', 'smartTag')}
    excluded.add('{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent')
    nodes, fields, locations, reasons, run_metadata = [], [], {}, [], {}
    paragraph_metadata = {}
    character_count = 0
    containers = {'{' + W + '}' + name for name in ('body', 'p', 'r', 'hyperlink', 'tbl', 'tr', 'tc', 'footnote', 'endnote', 'footnotes', 'endnotes', 'hdr', 'ftr', 'comment', 'comments')}
    labels = {'body': '본문', 'footnotes': '각주', 'endnotes': '미주', 'headers': '머리말', 'footers': '꼬리말', 'comments': '댓글'}
    for filename, part_root, part_namespaces, scope, kind in scopes:
        blocked = any(element.tag in excluded or element.tag.startswith('{' + W + '}') and element.tag.endswith('PrChange') for element in scope.iter())
        if blocked:
            reasons.append(labels[kind] + ': 변경 기록·필드·콘텐츠 컨트롤·대체 콘텐츠가 있어 읽기 전용입니다.')
        parents = {child: parent for parent in scope.iter() for child in parent}
        for element in scope.iter('{' + W + '}t'):
            index = len(nodes)
            value = element.text or ''
            character_count += len(value)
            if index >= 10000 or character_count > 2000000:
                raise ValueError('DOCX 편집의 10,000구간·2,000,000자 한도를 넘었습니다.')
            nodes.append(element)
            locations[element] = filename
            current, safe, note, paragraph = element, not bool(len(element)), None, None
            while current is not scope:
                current = parents.get(current)
                if current is None:
                    safe = False
                    break
                safe = safe and current.tag in containers
                if current.tag == '{' + W + '}p' and paragraph is None:
                    paragraph = current
                if current is not None and current.tag in {'{' + W + '}footnote', '{' + W + '}endnote', '{' + W + '}comment'}:
                    note = current
            run = parents.get(element)
            safe = safe and run is not None and run.tag == '{' + W + '}r'
            if run not in run_metadata:
                run_metadata[run] = (run_style(run), index, len(run.findall('{' + W + '}t')) if run is not None else 0)
            style, run_first_index, run_text_count = run_metadata[run]
            fields.append({'index': index, 'part': kind, 'noteId': note_id(note) if note is not None else None, 'noteType': note.get('{' + W + '}type', 'normal') if note is not None else None, 'text': value[:10000], 'editable': safe and not blocked and len(value) <= 10000 and (note is None or note.get('{' + W + '}type', 'normal') == 'normal'), 'truncated': len(value) > 10000, **section_labels.get(filename, {})})
            if kind == 'comments':
                fields[-1]['commentId'] = note_id(note) if note is not None else None
            fields[-1].update(style=style, styleEditable=fields[-1]['editable'] and style is not None, runFirstIndex=run_first_index, runTextCount=run_text_count)
            if paragraph not in paragraph_metadata:
                paragraph_metadata[paragraph] = (paragraph_style(paragraph), index, sum(1 for _ in paragraph.iter('{' + W + '}t')) if paragraph is not None else 0, paragraph_spacing(paragraph), paragraph_indentation(paragraph))
            p_style, first_index, count, spacing, indentation = paragraph_metadata[paragraph]
            fields[-1].update(paragraphStyle=p_style, paragraphStyleEditable=fields[-1]['editable'] and p_style is not None, paragraphFirstIndex=first_index, paragraphTextCount=count)
            fields[-1].update(paragraphSpacing=spacing, paragraphSpacingEditable=fields[-1]['editable'] and spacing is not None)
            fields[-1].update(paragraphIndentation=indentation, paragraphIndentationEditable=fields[-1]['editable'] and indentation is not None)
            fields[-1]['lineSpacingEditable'] = fields[-1]['editable'] and spacing is not None and ('line' not in spacing['attributes'] or re.fullmatch('[0-9]{1,8}', spacing['attributes']['line']) is not None) and spacing['attributes'].get('lineRule') in (None, 'auto', 'exact', 'atLeast')
    if len(nodes) > 10000 or sum(len(element.text or '') for element in nodes) > 2000000 or sum(1 for _, part_root, _, _, _ in scopes for _ in part_root.iter()) > 200000:
        raise ValueError('DOCX 편집의 10,000구간·2,000,000자 한도를 넘었습니다.')
    return [(filename, part_root, part_namespaces) for filename, part_root, part_namespaces, _, _ in scopes], nodes, fields, ' '.join(reasons) or None, locations


class WorkspaceOfficeEdits:
    def __init__(self):
        self.job = None

    async def call(self, action, params):
        if self.job is not None and not self.job.done():
            raise ValueError('다른 DOCX 편집 요청을 처리 중입니다.')
        job = asyncio.create_task(asyncio.to_thread(self.process, action, params))
        self.job = job
        job.add_done_callback(self.finished)
        return await asyncio.shield(job)

    def finished(self, job):
        if not job.cancelled():
            job.exception()
        if self.job is job:
            self.job = None

    @staticmethod
    def process(action, params):
        if action not in {'read', 'export', 'review'} or not isinstance(params, dict) or set(params) - ({'path', 'revision', 'offset'} if action == 'read' else {'path', 'revision', 'edits'}):
            raise ValueError('DOCX 편집 요청을 확인해주세요.')
        try:
            raw, revision = snapshot(params.get('path'), params.get('revision'))
            with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                parts, nodes, fields, reason, locations = body_fields(archive)
                if action == 'read':
                    offset = params.get('offset', 0)
                    if type(offset) is not int or not 0 <= offset <= len(fields) or offset > 0 and params.get('revision') is None:
                        raise ValueError('DOCX 편집 구간 위치와 원본 버전을 확인해주세요.')
                    end = min(offset + 50, len(fields))
                    return {'revision': revision, 'fields': fields[offset:end], 'offset': offset, 'nextOffset': end if end < len(fields) else None, 'totalFields': len(fields), 'readOnlyReason': reason}
                edits = params.get('edits')
                if params.get('revision') is None or not isinstance(edits, list) or not 1 <= len(edits) <= 1000:
                    raise ValueError('원본 버전과 1~1,000개 텍스트 편집을 지정해주세요.')
                seen, length, changed_parts, run_changes, paragraph_changes = set(), 0, set(), {}, {}
                parents = {child: parent for _, root, _ in parts for parent in root.iter() for child in parent}
                text_count, element_count = sum(1 for _, root, _ in parts for _ in root.iter('{' + W + '}t')), sum(1 for _, root, _ in parts for _ in root.iter())
                for edit in edits:
                    if not isinstance(edit, dict) or not {'index', 'original', 'text'} <= set(edit) or set(edit) - ({'index', 'original', 'text'} | set(STYLE_NAMES)) or not isinstance(edit['original'], str):
                        raise ValueError('DOCX 편집 구간·원문·새 텍스트를 확인해주세요.')
                    index, text = edit['index'], edit['text']
                    if type(index) is not int or not 0 <= index < len(fields) or index in seen or not fields[index]['editable'] or edit['original'] != nodes[index].text and not (edit['original'] == '' and nodes[index].text is None):
                        raise ValueError('DOCX 편집 대상이 중복됐거나 원문/편집 가능 상태가 바뀌었습니다.')
                    if not isinstance(text, str) or len(text) > 10000 or any(ord(char) < 32 and char not in '\t\r\n' or 0xD800 <= ord(char) <= 0xDFFF or ord(char) in (0xFFFE, 0xFFFF) for char in text):
                        raise ValueError('DOCX 구간은 줄바꿈·탭 외 제어 문자 없는 최대 10,000자 텍스트로 편집해주세요.')
                    seen.add(index)
                    length += len(text)
                    if length > 200000:
                        raise ValueError('DOCX 변경 텍스트는 최대 200,000자입니다.')
                    element = nodes[index]
                    changed_parts.add(locations[element])
                    run = parents[element]
                    for name in STYLE_NAMES:
                        if name not in edit:
                            continue
                        value = edit[name]
                        if name in ('alignment', 'spaceBefore', 'spaceAfter', 'lineSpacing') or name in INDENTS:
                            editable = fields[index]['paragraphIndentationEditable' if name in INDENTS else 'paragraphStyleEditable' if name == 'alignment' else 'lineSpacingEditable' if name == 'lineSpacing' else 'paragraphSpacingEditable']
                            if not valid_style(name, value) or not editable:
                                raise ValueError('DOCX 문단 정렬·간격 값과 수정 가능한 문단을 확인해주세요.')
                            paragraph = run
                            while paragraph is not None and paragraph.tag != '{' + W + '}p':
                                paragraph = parents.get(paragraph)
                            if paragraph is None:
                                raise ValueError('DOCX 정렬 대상 문단을 확인하지 못했습니다.')
                            changes = paragraph_changes.setdefault(paragraph, {})
                            if name in changes and changes[name] != value:
                                raise ValueError('같은 DOCX 문단에 서로 다른 정렬·간격을 지정할 수 없습니다.')
                            changes[name] = value
                            continue
                        if not valid_style(name, value) or not fields[index]['styleEditable']:
                            raise ValueError('DOCX 문자 서식의 굵기·기울임·크기·밑줄·글자 색 값과 수정 가능한 run을 확인해주세요. null은 상속입니다.')
                        normalized = value.upper() if name == 'color' and value is not None and value != 'auto' else value
                        changes = run_changes.setdefault(run, {})
                        if name in changes and changes[name] != normalized:
                            raise ValueError('같은 DOCX run의 여러 구간에 서로 다른 문자 서식을 지정할 수 없습니다.')
                        changes[name] = normalized
                    position, tail = list(run).index(element), element.tail
                    segments = re.split('([\n\t])', text.replace('\r\n', '\n').replace('\r', '\n'))
                    text_count += len(segments) // 2
                    element_count += len(segments) // 2 * 2
                    if text_count > 10000 or element_count > 200000:
                        raise ValueError('DOCX 줄바꿈·탭 확장 후 구간/XML 요소 한도를 넘었습니다.')
                    element.text = segments[0]
                    element.tail = None
                    element.set('{' + XML + '}space', 'preserve')
                    additions = []
                    for offset in range(1, len(segments), 2):
                        additions.append(ET.Element('{' + W + '}' + ('br' if segments[offset] == '\n' else 'tab')))
                        following = deepcopy(element)
                        following.text = segments[offset + 1]
                        additions.append(following)
                    for offset, addition in enumerate(additions, 1):
                        run.insert(position + offset, addition)
                    (additions[-1] if additions else element).tail = tail
                for run, changes in run_changes.items():
                    apply_run_style(run, changes)
                for paragraph, changes in paragraph_changes.items():
                    if 'alignment' in changes:
                        apply_paragraph_alignment(paragraph, changes['alignment'])
                    spacing_changes = {name: value for name, value in changes.items() if name in ('spaceBefore', 'spaceAfter', 'lineSpacing')}
                    if spacing_changes:
                        apply_paragraph_spacing(paragraph, spacing_changes)
                    indentation_changes = {name: value for name, value in changes.items() if name in INDENTS}
                    if indentation_changes:
                        apply_paragraph_indentation(paragraph, indentation_changes)
                rendered_nodes = [element for _, root, _ in parts for element in root.iter('{' + W + '}t')]
                if len(rendered_nodes) > 10000 or sum(len(element.text or '') for element in rendered_nodes) > 2000000 or sum(1 for _, root, _ in parts for _ in root.iter()) > 200000:
                    raise ValueError('DOCX 편집 후 텍스트 구간·문자·XML 요소 한도를 넘었습니다.')
                if action == 'review':
                    snapshot(params['path'], revision)
                    return {'revision': revision, 'edits': [dict(edit) for edit in edits]}
                replacements = {filename: xml_bytes(root, namespaces) for filename, root, namespaces in parts if filename in changed_parts}
                if any(len(value) > 16 * 1024 * 1024 for value in replacements.values()):
                    raise ValueError('DOCX 편집 XML 크기 한도를 넘었습니다.')
                output = io.BytesIO()
                with zipfile.ZipFile(output, 'w') as target:
                    target.comment = archive.comment
                    for entry in archive.infolist():
                        target.writestr(entry, replacements[entry.filename] if entry.filename in replacements else archive.read(entry.filename))
                        if output.tell() > 20 * 1024 * 1024:
                            raise ValueError('DOCX 사본은 최대 20MiB입니다.')
            data = output.getvalue()
            if len(data) > 20 * 1024 * 1024:
                raise ValueError('DOCX 사본은 최대 20MiB입니다.')
            snapshot(params['path'], revision)
            return {'revision': revision, 'data': base64.b64encode(data).decode('ascii'), 'changedFields': len(seen)}
        except ValueError:
            raise
        except Exception:
            raise ValueError('DOCX 편집 사본을 준비하지 못했습니다. 원본 형식·손상·접근 권한을 확인해주세요.') from None
