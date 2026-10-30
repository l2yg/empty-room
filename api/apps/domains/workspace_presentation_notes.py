import posixpath
from copy import deepcopy
from urllib.parse import unquote
from xml.etree import ElementTree as ET
from apps.domains.workspace_xlsx_archive import parse_xml, REL


P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"


def notes_part(source, slide_filename, required=True):
    relationship_file = posixpath.join(posixpath.dirname(slide_filename), "_rels", posixpath.basename(slide_filename) + ".rels")
    if relationship_file not in source.namelist():
        if required:
            raise ValueError("편집할 기존 발표자 노트가 없습니다.")
        return None
    package = "http://schemas.openxmlformats.org/package/2006/relationships"
    relations, _ = parse_xml(source.read(relationship_file))
    if relations.tag != "{" + package + "}Relationships":
        raise ValueError("발표자 노트 연결 형식을 확인해주세요.")
    links = [item for item in relations if item.tag == "{" + package + "}Relationship" and item.get("Type") == REL + "/notesSlide"]
    if not links and not required:
        return None
    if len(links) != 1 or links[0].get("TargetMode", "Internal") != "Internal":
        raise ValueError("기존 발표자 노트의 내부 연결을 확인해주세요.")
    target = unquote(links[0].get("Target", ""), errors="strict")
    filename = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join(posixpath.dirname(slide_filename), target))
    if not filename.startswith("ppt/notesSlides/") or any(char in target for char in "\\?#"):
        raise ValueError("발표자 노트 경로를 확인해주세요.")
    if filename not in source.namelist():
        raise ValueError("연결된 발표자 노트 파일이 없습니다.")
    return filename


def notes_owners(source, slides):
    owners = {}
    for index, slide in enumerate(slides, 1):
        filename = notes_part(source, slide, required=False)
        if filename is not None:
            owners.setdefault(filename, []).append(index)
    return owners


def editable_notes(source, slide_filename, create_indexes=None):
    filename = notes_part(source, slide_filename)
    root, namespaces = parse_xml(source.read(filename))
    if root.tag != "{" + P + "}notes":
        raise ValueError("발표자 노트 XML 형식을 확인해주세요.")
    parents, stack = {}, [(root, 1)]
    while stack:
        element, depth = stack.pop()
        if depth > 100:
            raise ValueError("발표자 노트 XML 깊이 한도를 넘었습니다.")
        for child in element:
            parents[child] = element
            stack.append((child, depth + 1))
    tree = root.find("{" + P + "}cSld/{" + P + "}spTree")
    nodes, fields, empty_paragraphs = [], [], []
    for shape in tree.iter("{" + P + "}sp") if tree is not None else []:
        placeholder = shape.find("{" + P + "}nvSpPr/{" + P + "}nvPr/{" + P + "}ph")
        if placeholder is not None and placeholder.get("type", "obj") != "body":
            continue
        body = shape.find("{" + P + "}txBody")
        if body is None:
            continue
        properties = shape.find("{" + P + "}nvSpPr/{" + P + "}cNvPr")
        label = (properties.get("name", "발표자 노트") if properties is not None else "발표자 노트")[:200]
        for node in body.iter("{" + A + "}t"):
            fields.append({"index": len(nodes), "text": node.text or "", "label": label, "readOnly": parents[node].tag != "{" + A + "}r"})
            nodes.append(node)
        for paragraph in body.findall("{" + A + "}p"):
            if len(empty_paragraphs) < 200 and all(child.tag in {"{" + A + "}pPr", "{" + A + "}endParaRPr"} for child in paragraph):
                empty_paragraphs.append((paragraph, label))
    # 기존 텍스트 인덱스를 보존하고 빈 문단 입력 위치는 마지막에 추가한다.
    for paragraph, label in empty_paragraphs[:max(0, 200 - len(nodes))]:
        index = len(nodes)
        run = ET.Element("{" + A + "}r")
        ending = paragraph.find("{" + A + "}endParaRPr")
        if ending is not None:
            properties = deepcopy(ending)
            properties.tag = "{" + A + "}rPr"
            run.append(properties)
        text = ET.SubElement(run, "{" + A + "}t")
        fields.append({"index": index, "text": "", "label": label, "readOnly": False, "emptyParagraph": True})
        nodes.append(text)
        if create_indexes is not None and index in create_indexes:
            paragraph.insert(list(paragraph).index(ending) if ending is not None else len(paragraph), run)
    if len(nodes) > 200 or sum(len(node.text or "") for node in nodes) > 200000 or any(len(node.text or "") > 10000 for node in nodes):
        raise ValueError("발표자 노트의 텍스트 편집 한도를 넘었습니다.")
    return filename, root, namespaces, nodes, fields


def read_notes(source, slide_filename):
    try:
        filename = notes_part(source, slide_filename, required=False)
        if filename is None:
            return {"available": False, "message": "발표자 노트가 없습니다."}
        root, _ = parse_xml(source.read(filename))
        if root.tag != "{" + P + "}notes":
            raise ValueError()
        stack = [(root, 1)]
        while stack:
            element, depth = stack.pop()
            if depth > 100:
                raise ValueError()
            stack.extend((child, depth + 1) for child in element)
        tree = root.find("{" + P + "}cSld/{" + P + "}spTree")
        blocks, length = [], 0
        for shape in tree.iter("{" + P + "}sp") if tree is not None else []:
            placeholder = shape.find("{" + P + "}nvSpPr/{" + P + "}nvPr/{" + P + "}ph")
            if placeholder is not None and placeholder.get("type", "obj") != "body":
                continue
            body = shape.find("{" + P + "}txBody")
            if body is None:
                continue
            paragraphs = []
            for paragraph in body.findall("{" + A + "}p"):
                parts = []
                for element in paragraph.iter():
                    if element.tag == "{" + A + "}t":
                        value = element.text or ""
                        if len(value) > 10000:
                            raise ValueError()
                        parts.append(value)
                    elif element.tag == "{" + A + "}br":
                        parts.append("\n")
                paragraphs.append("".join(parts))
            text = "\n".join(paragraphs)
            length += len(text)
            if length > 200000 or len(blocks) >= 200:
                raise ValueError()
            if text:
                properties = shape.find("{" + P + "}nvSpPr/{" + P + "}cNvPr")
                blocks.append({"label": (properties.get("name", "발표자 노트") if properties is not None else "발표자 노트")[:200], "text": text})
        return {"available": True, "blocks": blocks, "message": "발표자 노트 텍스트를 읽기 전용으로 표시합니다. 노트 마스터/서식/이미지는 포함하지 않습니다."}
    except Exception:
        return {"available": False, "unavailable": True, "message": "발표자 노트의 내부 연결·XML·크기 한도를 확인하지 못했습니다. 슬라이드 텍스트 편집은 계속할 수 있습니다."}
