import asyncio
import base64
import hashlib
import io
import json
import os
import posixpath
import stat
import time
import zipfile
from collections import OrderedDict
from pathlib import Path
from apps.domains.workspace_xlsx_archive import parse_xml, xml_bytes, REL
from apps.domains.workspace_presentation_layout import text_layout
from apps.domains.workspace_presentation_drafts import WorkspacePresentationDrafts
from apps.domains.workspace_presentation_notes import read_notes, editable_notes, notes_owners, notes_part
from apps.domains.workspace_presentation_notes_create import install_notes, notes_filename, copy_notes_relations
from apps.domains.workspace_presentation_removal import remove_slides, clean_show_range
from apps.domains.workspace_presentation_text import replace_text, run_bold, set_run_bold, run_property, set_run_property, STYLE_ATTRIBUTES
from apps.domains.workspace_presentation_paragraph import annotate_paragraphs, paragraph_alignment, set_paragraph_alignment, EDIT_STYLE_KEYS, SPACING_TAGS, paragraph_spacing, set_paragraph_spacing, PARAGRAPH_INTS, paragraph_integer, set_paragraph_integer, paragraph_bullet, set_paragraph_bullet, BULLET_SCHEMES, paragraph_tabs, set_paragraph_tabs, PARAGRAPH_BOOLS, paragraph_bool, set_paragraph_bool


P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"


class WorkspacePresentations:
    def __init__(self):
        self.job = None
        self.preview_cache = OrderedDict()

    async def call(self, action, params):
        if self.job is not None and not self.job.done():
            raise ValueError("다른 프레젠테이션을 처리 중입니다.")
        job = asyncio.create_task(asyncio.to_thread(self.process, action, params, self.preview_cache))
        self.job = job
        job.add_done_callback(self.finished)
        return await asyncio.shield(job)

    def finished(self, job):
        if not job.cancelled():
            job.exception()
        if self.job is job:
            self.job = None

    @staticmethod
    def snapshot(filename, expected):
        if not isinstance(filename, str) or not Path(filename).is_absolute() or Path(filename).suffix.lower() != ".pptx":
            raise ValueError("등록된 PPTX 첨부를 선택해주세요.")
        before = os.lstat(filename)
        if not stat.S_ISREG(before.st_mode) or stat.S_ISLNK(before.st_mode) or before.st_size > 20 * 1024 * 1024:
            raise ValueError("PPTX는 최대 20MiB의 일반 파일이어야 합니다.")
        with open(filename, "rb") as handle:
            opened = os.fstat(handle.fileno())
            if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
                raise ValueError("PPTX가 교체됐습니다. 미리보기를 다시 열어주세요.")
            raw = handle.read(20 * 1024 * 1024 + 1)
            after = os.fstat(handle.fileno())
            if len(raw) > 20 * 1024 * 1024 or len(raw) != opened.st_size or opened.st_size != after.st_size or opened.st_mtime_ns != after.st_mtime_ns:
                raise ValueError("읽는 동안 PPTX가 변경됐습니다.")
        revision = hashlib.sha256(raw).hexdigest()
        if expected is not None and revision != expected:
            raise ValueError("PPTX 원본이 변경됐습니다. 미리보기를 다시 열어주세요. 편집한 내용은 유지합니다.")
        return raw, revision

    @staticmethod
    def slides(source):
        entries = source.infolist()
        names = {entry.filename for entry in entries}
        if len(entries) > 2000 or len(names) != len(entries) or sum(entry.file_size for entry in entries) > 64 * 1024 * 1024 or any(entry.file_size > 16 * 1024 * 1024 or entry.flag_bits & 1 or entry.filename.lower().endswith("vbaproject.bin") for entry in entries):
            raise ValueError("PPTX의 압축/XML 한도 또는 매크로/암호화 제한을 확인해주세요.")
        presentation, _ = parse_xml(source.read("ppt/presentation.xml"))
        if presentation.tag != "{" + P + "}presentation":
            raise ValueError("지원하는 PPTX 구조가 아닙니다.")
        relations, _ = parse_xml(source.read("ppt/_rels/presentation.xml.rels"))
        result = []
        for slide in presentation.findall("{" + P + "}sldIdLst/{" + P + "}sldId"):
            matches = [item for item in relations if item.get("Id") == slide.get("{" + REL + "}id")]
            if len(matches) != 1 or matches[0].get("Type") != REL + "/slide" or matches[0].get("TargetMode", "Internal") != "Internal":
                raise ValueError("슬라이드의 내부 연결을 확인할 수 없습니다.")
            target = matches[0].get("Target", "")
            filename = posixpath.normpath(target.lstrip("/") if target.startswith("/") else "ppt/" + target)
            if not filename.startswith("ppt/slides/") or filename not in names or filename in result:
                raise ValueError("중복되거나 확인할 수 없는 슬라이드 경로입니다.")
            result.append(filename)
            if len(result) > 200:
                raise ValueError("슬라이드는 최대 200개까지 지원합니다.")
        reason = ""
        if any(name.lower().startswith("_xmlsignatures/") for name in names) or b"digital-signature" in source.read("[Content_Types].xml").lower():
            reason = "전자 서명이 있는 PPTX는 읽기 전용입니다."
        if presentation.find("{" + P + "}modifyVerifier") is not None:
            reason = "수정 보호가 있는 PPTX는 읽기 전용입니다."
        return result, reason

    @staticmethod
    def fields(raw):
        root, namespaces = parse_xml(raw)
        if root.tag != "{" + P + "}sld":
            raise ValueError("슬라이드 XML 루트를 확인해주세요.")
        parents, stack = {}, [(root, 1)]
        while stack:
            element, depth = stack.pop()
            if depth > 100:
                raise ValueError("슬라이드 XML 깊이 한도를 넘었습니다.")
            for child in element:
                parents[child] = element
                stack.append((child, depth + 1))
        tree = root.find("{" + P + "}cSld/{" + P + "}spTree")
        nodes = list(tree.iter("{" + A + "}t")) if tree is not None else []
        if len(nodes) > 200 or sum(len(item.text or "") for item in nodes) > 200000 or any(len(item.text or "") > 10000 for item in nodes):
            raise ValueError("한 슬라이드의 텍스트는 최대 200구간·200,000자이며 구간당 10,000자입니다.")
        fields = []
        for index, item in enumerate(nodes):
            name, cursor = "텍스트", parents.get(item)
            while cursor is not None and cursor is not tree:
                if cursor.tag in {"{" + P + "}" + kind for kind in ("sp", "graphicFrame", "grpSp")}:
                    properties = next((entry for child in cursor for entry in child if entry.tag == "{" + P + "}cNvPr"), None)
                    if properties is not None:
                        name = properties.get("name") or name
                    break
                cursor = parents.get(cursor)
            fields.append({"index": index, "text": item.text or "", "label": name[:200], "readOnly": parents[item].tag != "{" + A + "}r"})
            try:
                fields[-1].update(bold=run_bold(item, parents), boldEditable=True)
            except ValueError:
                fields[-1]["boldEditable"] = False
            for name, attribute in ((name, attribute) for name, attribute in STYLE_ATTRIBUTES.items() if name != "bold"):
                try:
                    fields[-1][name] = run_property(item, parents, attribute)
                    fields[-1][name + "Editable"] = True
                except ValueError:
                    fields[-1][name + "Editable"] = False
        annotate_paragraphs(nodes, fields, parents)
        return root, namespaces, nodes, fields

    @staticmethod
    def process(action, params, cache=None):
        if action not in {"read", "export", "review"}:
            raise ValueError("프레젠테이션 작업을 확인해주세요.")
        expected = params.get("revision")
        if expected is not None and (not isinstance(expected, str) or len(expected) != 64):
            raise ValueError("원본 PPTX 버전을 확인해주세요.")
        try:
            now = time.monotonic()
            if cache is not None:
                for key in list(cache):
                    if now - cache[key][0] >= 300:
                        del cache[key]
            raw, revision = WorkspacePresentations.snapshot(params.get("path"), expected)
            cache_key = None
            if action == "read":
                selected = params.get("slideIndex", 1)
                if type(selected) is not int or not 1 <= selected <= 200:
                    raise ValueError("표시할 슬라이드 번호를 확인해주세요.")
                cache_key = (os.path.normcase(os.path.abspath(params["path"])), revision, selected)
                if cache is not None:
                    for key in list(cache):
                        if key[0] == cache_key[0] and key[1] != revision:
                            del cache[key]
                    if cache_key in cache:
                        cache.move_to_end(cache_key)
                        return json.loads(cache[cache_key][1])
            with zipfile.ZipFile(io.BytesIO(raw)) as source:
                slides, reason = WorkspacePresentations.slides(source)
                if action == "read":
                    selected = params.get("slideIndex", 1)
                    if type(selected) is not int or not 1 <= selected <= len(slides):
                        raise ValueError("표시할 슬라이드가 없거나 선택한 번호가 범위를 벗어났습니다.")
                    root, _, nodes, fields = WorkspacePresentations.fields(source.read(slides[selected - 1]))
                    layout = text_layout(source, root, nodes, slides[selected - 1])
                    notes = read_notes(source, slides[selected - 1])
                    if not notes.get("available") and not notes.get("unavailable"):
                        try:
                            notes_owners(source, slides)
                            filename, note_root, note_namespaces, _, note_fields = editable_notes(source, slides[selected - 1])
                            install_notes(source, [(slides[selected - 1], filename)], {filename: xml_bytes(note_root, note_namespaces)}, set())
                            notes["fields"] = note_fields
                            notes.update(available=True, createdInCopy=True, blocks=[], message="사본에 새 발표자 노트를 만들 수 있습니다. 입력을 되돌리면 원본의 노트 없음 상태를 유지합니다.")
                        except Exception:
                            notes["message"] = "새 노트 연결을 확인하지 못했습니다. 원본에서 노트를 추가한 뒤 다시 열어주세요."
                    if notes.get("available") and not notes.get("createdInCopy"):
                        try:
                            note_file, note_root, note_namespaces, _, note_fields = editable_notes(source, slides[selected - 1])
                            if notes_owners(source, slides).get(note_file) != [selected]:
                                filename = notes_filename(source, slides[selected - 1])
                                preview = {filename: xml_bytes(note_root, note_namespaces)}
                                copy_notes_relations(source, note_file, filename, preview)
                                install_notes(source, [(slides[selected - 1], filename)], preview, set())
                                notes["fields"] = note_fields
                                notes["detachedInCopy"] = True
                                notes["message"] = "여러 슬라이드가 같은 노트를 공유합니다. 사본 저장 시 이 슬라이드의 노트를 분리하며 다른 슬라이드의 노트는 유지합니다."
                            else:
                                notes["fields"] = note_fields
                                notes["message"] = "기존 노트 텍스트와 빈 문단을 편집하고 문단을 추가·삭제할 수 있습니다. 확인한 일반 구간의 굵기·기울임·크기만 편집하며 마스터·전체 서식·이미지는 재현하지 않습니다."
                        except Exception:
                            notes["editUnavailable"] = True
                            notes["message"] = "노트 편집 위치나 전체 슬라이드의 노트 소유 관계를 확인하지 못했습니다. 기존 노트는 읽기 전용으로 표시합니다."
                    if isinstance(notes.get("fields"), list) and not notes.get("editUnavailable") and len(notes["fields"]) < 200 and note_root.find("{" + P + "}cSld/{" + P + "}spTree") is not None:
                        notes["appendIndex"] = len(notes["fields"])
                    result = {"revision": revision, "slideIndex": selected, "slideCount": len(slides), "fields": fields, "readOnlyReason": reason, "layout": layout, "notes": notes}
                    result["bulletSchemes"] = list(BULLET_SCHEMES)
                    if cache is not None:
                        serialized = json.dumps(result, ensure_ascii=False)
                        cache[cache_key] = (time.monotonic(), serialized, len(serialized.encode("utf-8")))
                        while len(cache) > 20 or sum(item[2] for item in cache.values()) > 8 * 1024 * 1024:
                            cache.popitem(last=False)
                    return result
                if expected is None or reason:
                    raise ValueError(reason or "사본 저장에 원본 버전이 필요합니다.")
                order = params.get("slideOrder", [])
                WorkspacePresentationDrafts.validate_order(order)
                if order and len(order) != len(slides):
                    raise ValueError("슬라이드 순서와 원본 슬라이드 수가 다릅니다.")
                deleted = params.get("deletedSlides", [])
                WorkspacePresentationDrafts.validate_deleted(deleted)
                if any(index > len(slides) for index in deleted) or len(deleted) >= len(slides):
                    raise ValueError("삭제할 슬라이드가 범위를 벗어났거나 남는 슬라이드가 없습니다.")
                edits = params.get("edits")
                if not isinstance(edits, list) or len(edits) > 1000:
                    raise ValueError("누적 텍스트 편집은 최대 1,000구간입니다.")
                WorkspacePresentationDrafts.validate(edits, 1)
                groups, seen, length = {}, set(), 0
                for item in edits:
                    if not 1 <= item["slideIndex"] <= len(slides):
                        raise ValueError("편집할 슬라이드·텍스트 위치·문자 형식을 확인해주세요.")
                    key = (item.get("target", "slide"), item["slideIndex"], item["textIndex"])
                    if any(0xD800 <= ord(char) <= 0xDFFF or ord(char) in {0xFFFE, 0xFFFF} for char in item["text"]):
                        raise ValueError("XML에 저장할 수 없는 문자가 포함되어 있습니다. 현재 편집과 원본은 유지합니다.")
                    length += len(item["text"])
                    if key in seen or length > 200000:
                        raise ValueError("누적 텍스트의 중복 위치 또는 200,000자 한도를 확인해주세요.")
                    seen.add(key)
                    groups.setdefault((item.get("target", "slide"), item["slideIndex"]), []).append(item)
                replacements = {}
                new_notes = []
                reviewed = []
                edited_parts = set()
                note_owners = notes_owners(source, slides) if any(target == "notes" for target, _ in groups) else {}
                for (target_kind, slide_index), changes in groups.items():
                    filename = slides[slide_index - 1]
                    if target_kind == "notes":
                        original_slide = filename
                        creating = notes_part(source, original_slide, required=False) is None
                        if creating and any(item.get("removeParagraph") for item in changes):
                            raise ValueError("원본 노트가 없는 슬라이드에서는 문단 삭제를 지정할 수 없습니다.")
                        filename, root, namespaces, nodes, fields = editable_notes(source, filename, {item["textIndex"] for item in changes if item["text"] or item.get("removeParagraph") or any(name in item for name in EDIT_STYLE_KEYS)})
                        if not creating and note_owners.get(filename) != [slide_index]:
                            if slide_index not in note_owners.get(filename, []):
                                raise ValueError("노트와 원본 슬라이드의 연결을 확인할 수 없습니다.")
                            original_notes = filename
                            filename = notes_filename(source, original_slide)
                            copy_notes_relations(source, original_notes, filename, replacements)
                            creating = True
                        if creating:
                            new_notes.append((original_slide, filename))
                    else:
                        root, namespaces, nodes, fields = WorkspacePresentations.fields(source.read(filename))
                    if filename in edited_parts:
                        raise ValueError("여러 슬라이드가 같은 노트 파일을 공유합니다. 중복 편집하지 않습니다.")
                    edited_parts.add(filename)
                    parents = {child: element for element in root.iter() for child in element}
                    output_count = sum(node in parents for node in nodes)
                    text_length = sum(len(node.text or "") for node in nodes)
                    for item in changes:
                        if not item.get("removeParagraph"):
                            continue
                        index = item["textIndex"]
                        if index >= len(fields) or not fields[index].get("paragraphEditable") or fields[index].get("paragraphStart") != index:
                            raise ValueError("삭제할 원본 노트 문단의 시작 위치와 편집 가능 여부를 확인해주세요.")
                        members = [field for field in fields if field.get("paragraphStart") == index]
                        if any(other is not item and other["textIndex"] in {field["index"] for field in members} for other in changes):
                            raise ValueError("같은 노트 문단을 삭제하면서 텍스트를 변경할 수 없습니다.")
                        paragraph = parents.get(parents.get(nodes[index]))
                        owner = parents.get(paragraph)
                        if owner is None or paragraph not in list(owner):
                            raise ValueError("삭제할 노트 문단의 원본 구조를 확인할 수 없습니다.")
                        before = "".join((element.text or "") if element.tag == "{" + A + "}t" else "\n" if element.tag == "{" + A + "}br" else "" for element in paragraph.iter())
                        reviewed.append({**item, "before": before, "label": fields[index]["label"]})
                        text_length -= sum(len(nodes[field["index"]].text or "") for field in members)
                        output_count -= sum(nodes[field["index"]] in parents for field in members)
                        if len(owner.findall("{" + A + "}p")) == 1:
                            for child in list(paragraph):
                                if child.tag not in {"{" + A + "}pPr", "{" + A + "}endParaRPr"}:
                                    paragraph.remove(child)
                        else:
                            owner.remove(paragraph)
                    for item in changes:
                        if item.get("removeParagraph"):
                            continue
                        index = item["textIndex"]
                        if index >= len(nodes) or fields[index]["readOnly"]:
                            raise ValueError("자동 필드/미확인 텍스트 구간은 편집하지 않습니다.")
                        output_count += item["text"].replace("\r\n", "\n").replace("\r", "\n").count("\n")
                        if output_count > 200:
                            raise ValueError("줄바꿈을 포함한 저장 결과가 슬라이드/노트당 200개 텍스트 구간 한도를 넘습니다. 입력을 줄이거나 원본에서 구간을 나눠주세요.")
                        text_length += len(item["text"]) - len(nodes[index].text or "")
                        reviewed.append({**item, "before": nodes[index].text or "", "label": fields[index]["label"], **({"beforeBold": run_bold(nodes[index], parents)} if "bold" in item else {})})
                        if "alignment" in item:
                            if not fields[index].get("alignmentEditable") or fields[index].get("alignmentStart") != index:
                                raise ValueError("문단 정렬은 편집 가능한 문단의 첫 텍스트 구간에서만 지정해주세요.")
                            reviewed[-1]["beforeAlignment"] = paragraph_alignment(nodes[index], parents)
                            set_paragraph_alignment(nodes[index], item["alignment"], parents)
                        if "bullet" in item:
                            if not fields[index].get("bulletEditable") or fields[index].get("alignmentStart") != index:
                                raise ValueError("글머리표는 편집 가능한 문단의 첫 텍스트 구간에서만 지정해주세요.")
                            reviewed[-1]["beforeBullet"] = paragraph_bullet(nodes[index], parents)
                            set_paragraph_bullet(nodes[index], item["bullet"], parents)
                        if "tabs" in item:
                            if not fields[index].get("tabsEditable") or fields[index].get("alignmentStart") != index:
                                raise ValueError("탭 목록은 편집 가능한 문단 첫 구간에서만 지정해주세요.")
                            reviewed[-1]["beforeTabs"] = paragraph_tabs(nodes[index], parents)
                            set_paragraph_tabs(nodes[index], item["tabs"], parents)
                        for name in PARAGRAPH_BOOLS:
                            if name in item:
                                if not fields[index].get(name + "Editable") or fields[index].get("alignmentStart") != index:
                                    raise ValueError("문단 방향은 편집 가능한 첫 텍스트 구간에서만 지정해주세요.")
                                reviewed[-1]["before" + name[0].upper() + name[1:]] = paragraph_bool(nodes[index], parents, name)
                                set_paragraph_bool(nodes[index], item[name], parents, name)
                        for name in SPACING_TAGS:
                            if name in item:
                                if not fields[index].get(name + "Editable") or fields[index].get("alignmentStart") != index:
                                    raise ValueError("문단 간격은 편집 가능한 문단의 첫 텍스트 구간에서만 지정해주세요.")
                                reviewed[-1]["before" + name[0].upper() + name[1:]] = paragraph_spacing(nodes[index], parents, name)
                                set_paragraph_spacing(nodes[index], item[name], parents, name)
                        for name in PARAGRAPH_INTS:
                            if name in item:
                                if not fields[index].get(name + "Editable") or fields[index].get("alignmentStart") != index:
                                    raise ValueError("문단 여백·들여쓰기·수준은 편집 가능한 문단 첫 구간에서만 지정해주세요.")
                                reviewed[-1]["before" + name[0].upper() + name[1:]] = paragraph_integer(nodes[index], parents, name)
                                set_paragraph_integer(nodes[index], item[name], parents, name)
                        if "bold" in item:
                            set_run_bold(nodes[index], item["bold"], parents)
                        for name, attribute in ((name, attribute) for name, attribute in STYLE_ATTRIBUTES.items() if name != "bold"):
                            if name in item:
                                reviewed[-1]["before" + name[0].upper() + name[1:]] = run_property(nodes[index], parents, attribute)
                                set_run_property(nodes[index], item[name], parents, attribute)
                        replace_text(nodes[index], item["text"], parents)
                    if text_length > 200000:
                        raise ValueError("편집 후 한 슬라이드의 텍스트가 200,000자를 넘습니다.")
                    if action in {"export", "review"}:
                        replacements[filename] = xml_bytes(root, namespaces)
                if order and order != list(range(1, len(slides) + 1)):
                    presentation, namespaces = parse_xml(source.read("ppt/presentation.xml"))
                    slide_list = presentation.find("{" + P + "}sldIdLst")
                    entries = list(slide_list)
                    if len(entries) != len(slides) or any(entry.tag != "{" + P + "}sldId" for entry in entries):
                        raise ValueError("슬라이드 순서 목록에 지원하지 않는 항목이 있습니다.")
                    for entry in entries:
                        slide_list.remove(entry)
                    for index in order:
                        slide_list.append(entries[index - 1])
                    replacements["ppt/presentation.xml"] = xml_bytes(presentation, namespaces)
                skipped = remove_slides(source, slides, deleted, replacements) if deleted else set()
                if order and not deleted and order != list(range(1, len(slides) + 1)):
                    original, _ = parse_xml(source.read("ppt/presentation.xml"))
                    clean_show_range(source, original, presentation, [], replacements)
                for slide, filename in new_notes:
                    if slide in skipped:
                        replacements.pop(filename, None)
                        replacements.pop(posixpath.join(posixpath.dirname(filename), "_rels", posixpath.basename(filename) + ".rels"), None)
                install_notes(source, [(slide, filename) for slide, filename in new_notes if slide not in skipped], replacements, skipped)
                for filename in skipped:
                    replacements.pop(filename, None)
                new_parts = set(replacements) - set(source.namelist())
                if len((set(source.namelist()) - skipped) | new_parts) > 2000 or any(len(value) > 16 * 1024 * 1024 for value in replacements.values()) or sum(len(replacements.get(entry.filename, b"")) if entry.filename in replacements else entry.file_size for entry in source.infolist() if entry.filename not in skipped) + sum(len(replacements[name]) for name in new_parts) > 64 * 1024 * 1024:
                    raise ValueError("PPTX 사본의 XML/압축 해제 크기 한도를 넘었습니다.")
                if action == "review":
                    WorkspacePresentations.snapshot(params["path"], revision)
                    return {"revision": revision, "edits": reviewed, "slideOrder": order, "deletedSlides": deleted}
                output = io.BytesIO()
                with zipfile.ZipFile(output, "w") as target:
                    target.comment = source.comment
                    for entry in source.infolist():
                        if entry.filename in skipped:
                            continue
                        target.writestr(entry, replacements[entry.filename] if entry.filename in replacements else source.read(entry.filename))
                    for filename in sorted(new_parts):
                        target.writestr(filename, replacements[filename], compress_type=zipfile.ZIP_DEFLATED)
                result = output.getvalue()
                if len(result) > 20 * 1024 * 1024:
                    raise ValueError("PPTX 사본이 20MiB 한도를 넘었습니다.")
                WorkspacePresentations.snapshot(params["path"], revision)
                return {"data": base64.b64encode(result).decode("ascii"), "revision": revision}
        except ValueError:
            raise
        except Exception:
            raise ValueError("PPTX를 처리하지 못했습니다. 파일 형식·손상·암호화·읽기 권한을 확인해주세요. 원본과 현재 편집은 유지합니다.") from None
