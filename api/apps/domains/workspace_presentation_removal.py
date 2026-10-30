import posixpath
from urllib.parse import unquote
from apps.domains.workspace_xlsx_archive import parse_xml, xml_bytes, REL


P = "http://schemas.openxmlformats.org/presentationml/2006/main"
PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships"
P14 = "http://schemas.microsoft.com/office/powerpoint/2010/main"


def target_part(owner, target):
    target = unquote(target, errors="strict")
    if not target or any(char in target for char in "\\?#"):
        raise ValueError("슬라이드 삭제에 필요한 내부 관계 경로를 확인할 수 없습니다.")
    result = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join(posixpath.dirname(owner), target))
    if result.startswith("../") or result == "..":
        raise ValueError("프레젠테이션 내부 관계가 패키지 범위를 벗어났습니다.")
    return result


def clean_groups(presentation, original, deleted):
    entries = original.findall("{" + P + "}sldIdLst/{" + P + "}sldId")
    numeric_ids = [entry.get("id", "") for entry in entries]
    relationship_ids = [entry.get("{" + REL + "}id", "") for entry in entries]
    if any(not identity.isascii() or not identity.isdecimal() or len(identity) > 10 for identity in numeric_ids) or len(set(numeric_ids)) != len(numeric_ids) or len(set(relationship_ids)) != len(relationship_ids) or any(not value for value in relationship_ids):
        raise ValueError("구역/쇼 정리에 필요한 원본 슬라이드 ID를 확인할 수 없습니다.")
    removed_ids = {numeric_ids[index - 1] for index in deleted}
    removed_relations = {relationship_ids[index - 1] for index in deleted}
    section_seen, show_seen = set(), set()
    for element in presentation.iter():
        local = element.tag.rsplit("}", 1)[-1]
        if local == "sectionPr" or local == "sectionLst" and element.tag != "{" + P14 + "}sectionLst" or local == "custShowLst" and element.tag != "{" + P + "}custShowLst":
            raise ValueError("지원하지 않는 구역/쇼 확장 형식입니다. 삭제 사본을 저장하지 않습니다.")
        if element.tag == "{" + P14 + "}sectionLst":
            for section in element:
                lists = section.findall("{" + P14 + "}sldIdLst")
                if section.tag != "{" + P14 + "}section" or len(lists) != 1:
                    raise ValueError("구역의 슬라이드 목록 형식을 확인해주세요.")
                for entry in list(lists[0]):
                    identity = entry.get("id")
                    if entry.tag != "{" + P14 + "}sldId" or identity not in numeric_ids or identity in section_seen:
                        raise ValueError("구역의 슬라이드 ID가 없거나 중복됐습니다.")
                    section_seen.add(identity)
                    if identity in removed_ids:
                        lists[0].remove(entry)
        elif element.tag == "{" + P + "}custShowLst":
            for show in element:
                lists = show.findall("{" + P + "}sldLst")
                if show.tag != "{" + P + "}custShow" or len(lists) != 1 or not show.get("id") or show.get("id") in show_seen:
                    raise ValueError("사용자 지정 쇼의 ID/슬라이드 목록을 확인해주세요.")
                show_seen.add(show.get("id"))
                for entry in list(lists[0]):
                    identity = entry.get("{" + REL + "}id")
                    if entry.tag != "{" + P + "}sld" or identity not in relationship_ids:
                        raise ValueError("사용자 지정 쇼의 슬라이드 연결을 확인할 수 없습니다.")
                    if identity in removed_relations:
                        lists[0].remove(entry)


def clean_show_range(source, original, presentation, deleted, replacements):
    filename = "ppt/presProps.xml"
    if filename not in source.namelist():
        return
    properties, namespaces = parse_xml(replacements.get(filename, source.read(filename)))
    ranges = list(properties.iter("{" + P + "}sldRg"))
    if not ranges:
        return
    source_ids = [entry.get("id") for entry in original.findall("{" + P + "}sldIdLst/{" + P + "}sldId")]
    removed = {source_ids[index - 1] for index in deleted}
    for selected in ranges:
        start, end = selected.get("st", ""), selected.get("end", "")
        if not start.isascii() or not end.isascii() or not start.isdecimal() or not end.isdecimal() or len(start) > 10 or len(end) > 10 or not 1 <= int(start) <= int(end) <= len(source_ids):
            raise ValueError("슬라이드 쇼 재생 범위를 확인할 수 없습니다.")
        kept = [identity for identity in source_ids[int(start) - 1:int(end)] if identity not in removed]
        final_ids = [entry.get("id") for entry in presentation.findall("{" + P + "}sldIdLst/{" + P + "}sldId") if entry.get("id") not in removed]
        positions = {identity: index for index, identity in enumerate(final_ids, 1)}
        ordered = sorted(positions[identity] for identity in kept)
        if not ordered or ordered != list(range(ordered[0], ordered[-1] + 1)):
            raise ValueError("삭제/순서 변경 후 기존 쇼 재생 범위를 유지할 수 없습니다. 원본의 쇼 범위를 정리한 뒤 다시 시도해주세요.")
        selected.set("st", str(ordered[0]))
        selected.set("end", str(ordered[-1]))
    replacements[filename] = xml_bytes(properties, namespaces)


def remove_slides(source, slides, deleted, replacements):
    original, _ = parse_xml(source.read("ppt/presentation.xml"))
    presentation, namespaces = parse_xml(replacements.get("ppt/presentation.xml", source.read("ppt/presentation.xml")))
    clean_groups(presentation, original, deleted)
    clean_show_range(source, original, presentation, deleted, replacements)
    replacements["ppt/presentation.xml"] = xml_bytes(presentation, namespaces)
    removed = {slides[index - 1] for index in deleted}
    relations = {}
    for name in source.namelist():
        if not name.endswith(".rels") or "/_rels/" not in name and name != "_rels/.rels":
            continue
        if name == "_rels/.rels":
            owner = ""
        else:
            parent, base = name.rsplit("/_rels/", 1)
            owner = parent + "/" + base[:-5]
        root, namespaces = parse_xml(source.read(name))
        if root.tag != "{" + PACKAGE + "}Relationships":
            raise ValueError("슬라이드 삭제 전에 패키지 관계 형식을 확인해주세요.")
        if any(item.tag != "{" + PACKAGE + "}Relationship" or not item.get("Id") for item in root) or len({item.get("Id") for item in root}) != len(root):
            raise ValueError("패키지 관계 ID의 형식과 중복을 확인해주세요.")
        relations[owner] = (name, root, namespaces)
    removed_notes, kept_notes, note_owners = set(), set(), {}
    for slide in slides:
        if slide not in relations:
            continue
        for relation in relations[slide][1]:
            if relation.get("Type") == REL + "/notesSlide" and relation.get("TargetMode", "Internal") == "Internal":
                note = target_part(slide, relation.get("Target", ""))
                if not note.startswith("ppt/notesSlides/") or note not in source.namelist():
                    raise ValueError("삭제 대상 노트의 내부 경로를 확인할 수 없습니다.")
                note_root, _ = parse_xml(source.read(note))
                if note_root.tag != "{" + P + "}notes":
                    raise ValueError("삭제 대상 노트의 XML 형식을 확인할 수 없습니다.")
                (removed_notes if slide in removed else kept_notes).add(note)
                note_owners.setdefault(note, []).append(slide)
    for note in removed_notes & kept_notes:
        if note not in relations:
            raise ValueError("공유 노트를 보존할 역방향 슬라이드 관계가 없습니다.")
        name, root, namespaces = relations[note]
        links = [item for item in root if item.get("Type") == REL + "/slide"]
        if len(links) != 1 or links[0].get("TargetMode", "Internal") != "Internal":
            raise ValueError("공유 노트의 역방향 슬라이드 관계를 확인해주세요.")
        target = target_part(note, links[0].get("Target", ""))
        if target not in note_owners[note]:
            raise ValueError("공유 노트가 소유 슬라이드와 다른 슬라이드를 참조합니다.")
        if target in removed:
            kept = next(slide for slide in note_owners[note] if slide not in removed)
            links[0].set("Target", posixpath.relpath(kept, posixpath.dirname(note)))
            replacements[name] = xml_bytes(root, namespaces)
    removed.update(removed_notes - kept_notes)
    skipped = set(removed)
    skipped.update(relations[part][0] for part in removed if part in relations)
    for owner, (name, root, namespaces) in relations.items():
        if owner in removed:
            continue
        dropped = set()
        for relation in list(root):
            if relation.get("TargetMode", "Internal") != "Internal":
                continue
            if target_part(owner, relation.get("Target", "")) in removed:
                dropped.add(relation.get("Id"))
                root.remove(relation)
        if not dropped:
            continue
        replacements[name] = xml_bytes(root, namespaces)
        if not owner:
            continue
        if owner not in source.namelist():
            raise ValueError("삭제 대상에 연결된 원본 XML을 찾을 수 없습니다.")
        document, document_namespaces = parse_xml(replacements.get(owner, source.read(owner)))
        if any(key.startswith("{" + REL + "}") and value in dropped for key, value in document.attrib.items()):
            raise ValueError("패키지 XML 루트가 삭제할 슬라이드를 참조합니다. 안전하게 정리할 수 없습니다.")
        stack = [(document, 1)]
        while stack:
            parent, depth = stack.pop()
            if depth > 100:
                raise ValueError("슬라이드 삭제의 연결 XML 깊이 한도를 넘었습니다.")
            for child in list(parent):
                if any(key.startswith("{" + REL + "}") and value in dropped for key, value in child.attrib.items()):
                    if child.get("{" + REL + "}id") not in dropped:
                        raise ValueError("지원하지 않는 관계 속성에서 삭제할 슬라이드를 참조합니다.")
                    if child.tag not in {"{" + P + "}sldId", "{" + P + "}sld", "{http://schemas.openxmlformats.org/drawingml/2006/main}hlinkClick", "{http://schemas.openxmlformats.org/drawingml/2006/main}hlinkMouseOver"}:
                        raise ValueError("삭제 슬라이드를 참조하는 지원하지 않는 객체가 있습니다. 기존 편집과 원본은 유지합니다.")
                    parent.remove(child)
                else:
                    stack.append((child, depth + 1))
        replacements[owner] = xml_bytes(document, document_namespaces)
    if "" not in relations:
        raise ValueError("슬라이드 삭제에 필요한 패키지 루트 관계가 없습니다.")
    reachable, pending = {"[Content_Types].xml"}, [""]
    visited = set()
    names = set(source.namelist())
    while pending:
        owner = pending.pop()
        if owner in visited:
            continue
        visited.add(owner)
        if owner not in relations:
            continue
        name, original, _ = relations[owner]
        if name in skipped:
            continue
        reachable.add(name)
        root = parse_xml(replacements[name])[0] if name in replacements else original
        for relation in root:
            if relation.get("TargetMode", "Internal") != "Internal":
                continue
            part = target_part(owner, relation.get("Target", ""))
            if part not in names or part in skipped:
                raise ValueError("슬라이드 삭제 후 남는 패키지의 내부 연결을 확인할 수 없습니다.")
            reachable.add(part)
            pending.append(part)
    skipped.update(names - reachable)
    content, namespaces = parse_xml(source.read("[Content_Types].xml"))
    for entry in list(content):
        if entry.get("PartName", "").lstrip("/") in skipped:
            content.remove(entry)
    replacements["[Content_Types].xml"] = xml_bytes(content, namespaces)
    if "docProps/app.xml" in source.namelist():
        properties, namespaces = parse_xml(source.read("docProps/app.xml"))
        for element in properties:
            if element.tag == "{http://schemas.openxmlformats.org/officeDocument/2006/extended-properties}Slides":
                element.text = str(len(slides) - len(deleted))
        replacements["docProps/app.xml"] = xml_bytes(properties, namespaces)
    return skipped
