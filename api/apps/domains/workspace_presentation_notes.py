import posixpath
from apps.domains.workspace_xlsx_archive import parse_xml, REL


P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"


def read_notes(source, slide_filename):
    try:
        relationship_file = posixpath.join(posixpath.dirname(slide_filename), "_rels", posixpath.basename(slide_filename) + ".rels")
        if relationship_file not in source.namelist():
            return {"available": False, "message": "발표자 노트가 없습니다."}
        package = "http://schemas.openxmlformats.org/package/2006/relationships"
        relations, _ = parse_xml(source.read(relationship_file))
        if relations.tag != "{" + package + "}Relationships":
            raise ValueError()
        links = [item for item in relations if item.tag == "{" + package + "}Relationship" and item.get("Type") == REL + "/notesSlide"]
        if not links:
            return {"available": False, "message": "발표자 노트가 없습니다."}
        if len(links) != 1 or links[0].get("TargetMode", "Internal") != "Internal":
            raise ValueError()
        target = links[0].get("Target", "")
        filename = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join(posixpath.dirname(slide_filename), target))
        if not filename.startswith("ppt/notesSlides/") or any(char in target for char in "\\?#"):
            raise ValueError()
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
