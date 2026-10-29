import posixpath
from apps.domains.workspace_xlsx_archive import parse_xml, REL


P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"


def layout_placeholders(source, slide_filename):
    relationship_file = posixpath.join(posixpath.dirname(slide_filename), "_rels", posixpath.basename(slide_filename) + ".rels")
    if relationship_file not in source.namelist():
        return {}
    relationships, _ = parse_xml(source.read(relationship_file))
    package = "http://schemas.openxmlformats.org/package/2006/relationships"
    if relationships.tag != "{" + package + "}Relationships":
        raise ValueError("슬라이드 레이아웃 연결을 확인할 수 없습니다.")
    links = [item for item in relationships if item.tag == "{" + package + "}Relationship" and item.get("Type") == REL + "/slideLayout"]
    if not links:
        return {}
    if len(links) != 1 or links[0].get("TargetMode", "Internal") != "Internal":
        raise ValueError("슬라이드 레이아웃 연결이 중복되거나 외부 연결입니다.")
    target = links[0].get("Target", "")
    filename = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join(posixpath.dirname(slide_filename), target))
    if not filename.startswith("ppt/slideLayouts/") or "\\" in target or "?" in target or "#" in target:
        raise ValueError("패키지 내부 슬라이드 레이아웃만 지원합니다.")
    layout, _ = parse_xml(source.read(filename))
    if layout.tag != "{" + P + "}sldLayout":
        raise ValueError("레이아웃 XML 형식을 확인할 수 없습니다.")
    result = {}
    for shape in layout.findall("{" + P + "}cSld/{" + P + "}spTree/{" + P + "}sp"):
        placeholder = shape.find("{" + P + "}nvSpPr/{" + P + "}nvPr/{" + P + "}ph")
        if placeholder is None:
            continue
        index = int(placeholder.get("idx", "0"))
        if not 0 <= index <= 4294967295:
            raise ValueError("자리표시자 인덱스가 범위를 벗어났습니다.")
        transform = shape.find("{" + P + "}spPr/{" + A + "}xfrm")
        result[index] = None if index in result else transform
    return result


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
    shapes, omitted, inherited, warnings = [], 0, 0, []
    try:
        placeholders = layout_placeholders(source, slide_filename)
    except Exception:
        placeholders = {}
        warnings.append("슬라이드 레이아웃 연결을 확인하지 못해 직접 위치가 있는 도형만 표시합니다.")
    for shape in tree if tree is not None else []:
        if shape.tag in {"{" + P + "}nvGrpSpPr", "{" + P + "}grpSpPr", "{" + P + "}extLst"}:
            continue
        transform = shape.find("{" + P + "}spPr/{" + A + "}xfrm")
        from_layout = False
        if transform is None and shape.tag == "{" + P + "}sp":
            placeholder = shape.find("{" + P + "}nvSpPr/{" + P + "}nvPr/{" + P + "}ph")
            if placeholder is not None:
                try:
                    transform = placeholders.get(int(placeholder.get("idx", "0")))
                    from_layout = transform is not None
                except (ValueError, TypeError):
                    pass
        body = shape.find("{" + P + "}txBody")
        if shape.tag != "{" + P + "}sp" or transform is None or body is None:
            omitted += 1
            continue
        offset, extent = transform.find("{" + A + "}off"), transform.find("{" + A + "}ext")
        try:
            if offset is None or extent is None:
                raise ValueError()
            x, y = int(offset.get("x", "0")), int(offset.get("y", "0"))
            cx, cy = int(extent.get("cx", "0")), int(extent.get("cy", "0"))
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
        if len(shapes) >= 200:
            break
    return {"available": True, "width": width, "height": height, "shapes": shapes, "omitted": omitted, "inherited": inherited, "warnings": warnings}
