import posixpath
from copy import deepcopy
from urllib.parse import unquote
from apps.domains.workspace_xlsx_archive import parse_xml, REL


P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"


def inherited_transform(local, parent):
    if parent is None:
        return local, set()
    if local is None:
        return parent, {name for name in ("off", "ext") if len(parent.findall("{" + A + "}" + name)) == 1}
    missing = [name for name in ("off", "ext") if not local.findall("{" + A + "}" + name) and len(parent.findall("{" + A + "}" + name)) == 1]
    if not missing:
        return local, set()
    resolved = deepcopy(local)
    for name in missing:
        child = deepcopy(parent.find("{" + A + "}" + name))
        if name == "off":
            resolved.insert(0, child)
        else:
            resolved.append(child)
    return resolved, set(missing)


def related_part(source, owner, kind, directory, tag):
    relationship_file = posixpath.join(posixpath.dirname(owner), "_rels", posixpath.basename(owner) + ".rels")
    if relationship_file not in source.namelist():
        return None
    relationships, _ = parse_xml(source.read(relationship_file))
    package = "http://schemas.openxmlformats.org/package/2006/relationships"
    if relationships.tag != "{" + package + "}Relationships":
        raise ValueError("슬라이드 레이아웃 연결을 확인할 수 없습니다.")
    links = [item for item in relationships if item.tag == "{" + package + "}Relationship" and item.get("Type") == REL + "/" + kind]
    if not links:
        return None
    if len(links) != 1 or links[0].get("TargetMode", "Internal") != "Internal":
        raise ValueError("슬라이드 레이아웃 연결이 중복되거나 외부 연결입니다.")
    target = unquote(links[0].get("Target", ""), errors="strict")
    filename = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join(posixpath.dirname(owner), target))
    if not filename.startswith(directory) or "\\" in target or "?" in target or "#" in target:
        raise ValueError("패키지 내부 슬라이드 레이아웃만 지원합니다.")
    layout, _ = parse_xml(source.read(filename))
    if layout.tag != "{" + P + "}" + tag:
        raise ValueError("레이아웃 XML 형식을 확인할 수 없습니다.")
    return filename, layout


def layout_placeholders(source, slide_filename):
    linked = related_part(source, slide_filename, "slideLayout", "ppt/slideLayouts/", "sldLayout")
    if linked is None:
        return {}, []
    filename, layout = linked
    masters, warnings = {}, []
    try:
        linked_master = related_part(source, filename, "slideMaster", "ppt/slideMasters/", "sldMaster")
        if linked_master is not None:
            for shape in linked_master[1].findall("{" + P + "}cSld/{" + P + "}spTree/{" + P + "}sp"):
                placeholder = shape.find("{" + P + "}nvSpPr/{" + P + "}nvPr/{" + P + "}ph")
                if placeholder is not None:
                    kind = placeholder.get("type", "obj")
                    transform = shape.find("{" + P + "}spPr/{" + A + "}xfrm")
                    masters[kind] = None if kind in masters else transform
    except Exception:
        masters = {}
        warnings.append("마스터 연결을 확인하지 못해 직접 좌표와 레이아웃 좌표만 표시합니다.")
    result = {}
    for shape in layout.findall("{" + P + "}cSld/{" + P + "}spTree/{" + P + "}sp"):
        placeholder = shape.find("{" + P + "}nvSpPr/{" + P + "}nvPr/{" + P + "}ph")
        if placeholder is None:
            continue
        index = int(placeholder.get("idx", "0"))
        if not 0 <= index <= 4294967295:
            raise ValueError("자리표시자 인덱스가 범위를 벗어났습니다.")
        transform = shape.find("{" + P + "}spPr/{" + A + "}xfrm")
        transform, master_parts = inherited_transform(transform, masters.get(placeholder.get("type", "obj")))
        result[index] = None if index in result else (transform, master_parts)
    return result, warnings


def text_layout(source, root, text_nodes, slide_filename):
    presentation, _ = parse_xml(source.read("ppt/presentation.xml"))
    size = presentation.find("{" + P + "}sldSz")
    if size is None:
        return {"available": False, "reason": "슬라이드 크기가 없어 텍스트 배치도를 표시하지 않습니다."}
    try:
        width, height = int(size.get("cx", "0")), int(size.get("cy", "0"))
        if not 1 <= width <= 100000000 or not 1 <= height <= 100000000:
            raise ValueError()
    except (ValueError, TypeError):
        return {"available": False, "reason": "슬라이드 크기를 확인할 수 없어 텍스트 배치도를 표시하지 않습니다."}
    tree = root.find("{" + P + "}cSld/{" + P + "}spTree")
    indexes = {node: index for index, node in enumerate(text_nodes)}
    shapes, omitted, inherited, master_inherited, warnings = [], 0, 0, 0, []
    try:
        placeholders, warnings = layout_placeholders(source, slide_filename)
    except Exception:
        placeholders = {}
        warnings.append("슬라이드 레이아웃 연결을 확인하지 못해 직접 위치가 있는 도형만 표시합니다.")
    for shape in tree if tree is not None else []:
        if shape.tag in {"{" + P + "}nvGrpSpPr", "{" + P + "}grpSpPr", "{" + P + "}extLst"}:
            continue
        transform = shape.find("{" + P + "}spPr/{" + A + "}xfrm")
        from_layout = False
        from_master = False
        if shape.tag == "{" + P + "}sp":
            placeholder = shape.find("{" + P + "}nvSpPr/{" + P + "}nvPr/{" + P + "}ph")
            if placeholder is not None:
                try:
                    parent_entry = placeholders.get(int(placeholder.get("idx", "0")))
                    if parent_entry is not None:
                        parent, master_parts = parent_entry
                        transform, used_parts = inherited_transform(transform, parent)
                        from_layout = bool(used_parts)
                        from_master = bool(used_parts & master_parts)
                except (ValueError, TypeError):
                    pass
        body = shape.find("{" + P + "}txBody")
        if shape.tag != "{" + P + "}sp" or transform is None or body is None:
            omitted += 1
            continue
        offset, extent = transform.find("{" + A + "}off"), transform.find("{" + A + "}ext")
        try:
            if offset is None or extent is None or len(transform.findall("{" + A + "}off")) != 1 or len(transform.findall("{" + A + "}ext")) != 1:
                raise ValueError()
            x, y = int(offset.get("x")), int(offset.get("y"))
            cx, cy = int(extent.get("cx")), int(extent.get("cy"))
            rotation = int(transform.get("rot", "0"))
            if max(abs(x), abs(y), cx, cy) > 1000000000 or cx <= 0 or cy <= 0 or abs(rotation) > 21600000 or transform.get("flipH", "0") not in {"0", "false"} or transform.get("flipV", "0") not in {"0", "false"}:
                raise ValueError()
        except (ValueError, TypeError):
            omitted += 1
            continue
        paragraphs = []
        for paragraph in body.findall("{" + A + "}p"):
            segments = []
            for run in paragraph:
                if run.tag == "{" + A + "}br":
                    segments.append({"break": True})
                else:
                    for node in run.iter("{" + A + "}t"):
                        if node in indexes:
                            segments.append({"index": indexes[node]})
            paragraphs.append(segments)
        if not any(segment for paragraph in paragraphs for segment in paragraph):
            continue
        properties = shape.find("{" + P + "}nvSpPr/{" + P + "}cNvPr")
        shapes.append({"label": (properties.get("name", "텍스트") if properties is not None else "텍스트")[:200], "x": x, "y": y, "width": cx, "height": cy, "rotation": rotation / 60000, "paragraphs": paragraphs, "inherited": from_layout})
        inherited += int(from_layout)
        master_inherited += int(from_master)
        if len(shapes) >= 200:
            break
    if master_inherited:
        warnings.append("마스터의 같은 유형 자리표시자에서 위치를 이어받은 도형이 " + str(master_inherited) + "개 있습니다.")
    return {"available": True, "width": width, "height": height, "shapes": shapes, "omitted": omitted, "inherited": inherited, "masterInherited": master_inherited, "warnings": warnings}
