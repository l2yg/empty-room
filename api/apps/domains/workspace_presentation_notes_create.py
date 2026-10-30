import hashlib
import posixpath
from urllib.parse import unquote
from xml.etree import ElementTree as ET
from apps.domains.workspace_xlsx_archive import parse_xml, xml_bytes, REL


P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships"
CONTENT = "http://schemas.openxmlformats.org/package/2006/content-types"


def notes_filename(source, slide):
    prefix = "ppt/notesSlides/notesSlideNew" + hashlib.sha256(slide.encode("utf-8")).hexdigest()[:16]
    for index in range(201):
        name = prefix + str(index) + ".xml"
        if name not in source.namelist():
            return name
    raise ValueError("새 노트 파일의 독립 경로를 만들 수 없습니다.")


def notes_document():
    return parse_xml(('''<p:notes xmlns:p="''' + P + '''" xmlns:a="''' + A + '''"><p:cSld><p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="발표자 노트"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="685800" y="3657600"/><a:ext cx="5486400" cy="4114800"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR" sz="1200"/><a:t/></a:r></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>''').encode("utf-8"))


def notes_theme():
    root = ET.Element("{" + A + "}theme", {"name": "기본 발표자 노트"})
    elements = ET.SubElement(root, "{" + A + "}themeElements")
    colors = ET.SubElement(elements, "{" + A + "}clrScheme", {"name": "기본 노트 색상"})
    values = {"dk1": "000000", "lt1": "FFFFFF", "dk2": "333333", "lt2": "EEEEEE", "accent1": "444444", "accent2": "666666", "accent3": "888888", "accent4": "AAAAAA", "accent5": "CCCCCC", "accent6": "222222", "hlink": "333333", "folHlink": "666666"}
    for name, value in values.items():
        ET.SubElement(ET.SubElement(colors, "{" + A + "}" + name), "{" + A + "}srgbClr", {"val": value})
    fonts = ET.SubElement(elements, "{" + A + "}fontScheme", {"name": "기본 노트 글꼴"})
    for kind in ("majorFont", "minorFont"):
        font = ET.SubElement(fonts, "{" + A + "}" + kind)
        for tag, typeface in (("latin", "Arial"), ("ea", ""), ("cs", "")):
            ET.SubElement(font, "{" + A + "}" + tag, {"typeface": typeface})
    styles = ET.SubElement(elements, "{" + A + "}fmtScheme", {"name": "기본 노트 서식"})
    for kind in ("fillStyleLst", "lnStyleLst", "effectStyleLst", "bgFillStyleLst"):
        listing = ET.SubElement(styles, "{" + A + "}" + kind)
        for index in range(3):
            if kind == "effectStyleLst":
                ET.SubElement(ET.SubElement(listing, "{" + A + "}effectStyle"), "{" + A + "}effectLst")
                continue
            owner = ET.SubElement(listing, "{" + A + "}ln", {"w": str(12700 * (index + 1)), "cap": "flat", "cmpd": "sng", "algn": "ctr"}) if kind == "lnStyleLst" else listing
            ET.SubElement(ET.SubElement(owner, "{" + A + "}solidFill"), "{" + A + "}schemeClr", {"val": "phClr"})
            if kind == "lnStyleLst":
                ET.SubElement(owner, "{" + A + "}prstDash", {"val": "solid"})
    return xml_bytes(root, {"a": A})


def copy_notes_relations(source, original, filename, replacements):
    original_relations = posixpath.join(posixpath.dirname(original), "_rels", posixpath.basename(original) + ".rels")
    if original_relations in source.namelist():
        destination = posixpath.join(posixpath.dirname(filename), "_rels", posixpath.basename(filename) + ".rels")
        replacements[destination] = source.read(original_relations)


def install_notes(source, additions, replacements, skipped):
    if not additions:
        return
    names = set(source.namelist()) | set(replacements)

    def fresh(prefix):
        for index in range(1, 1001):
            name = prefix + str(index) + ".xml"
            if name not in names:
                names.add(name)
                return name
        raise ValueError("새 노트 리소스의 파일명 한도를 넘었습니다.")

    def read(name):
        return parse_xml(replacements[name] if name in replacements else source.read(name))

    def relation_file(owner):
        return posixpath.join(posixpath.dirname(owner), "_rels", posixpath.basename(owner) + ".rels")

    def relations(owner):
        name = relation_file(owner)
        if name in names:
            root, namespaces = read(name)
            if root.tag != "{" + PACKAGE + "}Relationships":
                raise ValueError("새 노트의 원본 관계 형식을 확인할 수 없습니다.")
        else:
            root, namespaces = ET.Element("{" + PACKAGE + "}Relationships"), {"": PACKAGE}
            names.add(name)
        identities = [item.get("Id") for item in root]
        if any(not identity for identity in identities) or len(set(identities)) != len(identities):
            raise ValueError("새 노트를 연결할 관계 ID가 중복됐습니다.")
        return name, root, namespaces

    def link(owner, kind, target):
        name, root, namespaces = relations(owner)
        existing = [item for item in root if item.get("Type") == REL + "/" + kind]
        if len(existing) > 1 or existing and existing[0].get("TargetMode", "Internal") != "Internal":
            raise ValueError("새 노트의 기존 관계가 중복되거나 외부 연결입니다.")
        if existing:
            existing[0].set("Target", posixpath.relpath(target, posixpath.dirname(owner)))
            replacements[name] = xml_bytes(root, namespaces)
            return existing[0].get("Id")
        used = {item.get("Id") for item in root}
        identity = next(("rIdNotesNew" + str(index) for index in range(1, 2001) if "rIdNotesNew" + str(index) not in used), None)
        if identity is None:
            raise ValueError("새 노트 관계 ID 한도를 넘었습니다.")
        ET.SubElement(root, "{" + PACKAGE + "}Relationship", {"Id": identity, "Type": REL + "/" + kind, "Target": posixpath.relpath(target, posixpath.dirname(owner))})
        replacements[name] = xml_bytes(root, namespaces)
        return identity

    content, content_namespaces = read("[Content_Types].xml")
    if content.tag != "{" + CONTENT + "}Types":
        raise ValueError("새 노트를 위한 콘텐츠 형식을 확인할 수 없습니다.")

    def override(filename, kind):
        if any(item.get("PartName") == "/" + filename for item in content):
            raise ValueError("새 노트 콘텐츠 형식의 경로가 이미 사용 중입니다.")
        ET.SubElement(content, "{" + CONTENT + "}Override", {"PartName": "/" + filename, "ContentType": "application/vnd.openxmlformats-officedocument." + kind + "+xml"})

    _, presentation_relations, _ = relations("ppt/presentation.xml")
    masters = [item for item in presentation_relations if item.get("Type") == REL + "/notesMaster"]
    if len(masters) > 1:
        raise ValueError("노트 마스터 연결이 여러 개라 새 노트를 만들지 않습니다.")
    if masters:
        item = masters[0]
        presentation, _ = read("ppt/presentation.xml")
        entries = presentation.findall("{" + P + "}notesMasterIdLst/{" + P + "}notesMasterId")
        if len(entries) != 1 or entries[0].get("{" + REL + "}id") != item.get("Id"):
            raise ValueError("기존 노트 마스터 목록과 관계가 일치하지 않습니다.")
        target = unquote(item.get("Target", ""), errors="strict")
        if item.get("TargetMode", "Internal") != "Internal" or not target or any(char in target for char in "\\?#"):
            raise ValueError("기존 노트 마스터의 내부 경로를 확인해주세요.")
        master = posixpath.normpath(target.lstrip("/") if target.startswith("/") else "ppt/" + target)
        if not master.startswith("ppt/notesMasters/") or master in skipped or read(master)[0].tag != "{" + P + "}notesMaster":
            raise ValueError("기존 노트 마스터 파일을 확인해주세요.")
    else:
        master = fresh("ppt/notesMasters/notesMasterNew")
        root, namespaces = notes_document()
        root.tag = "{" + P + "}notesMaster"
        root.remove(root.find("{" + P + "}clrMapOvr"))
        ET.SubElement(root, "{" + P + "}clrMap", {"bg1": "lt1", "tx1": "dk1", "bg2": "lt2", "tx2": "dk2", **{"accent" + str(index): "accent" + str(index) for index in range(1, 7)}, "hlink": "hlink", "folHlink": "folHlink"})
        replacements[master] = xml_bytes(root, namespaces)
        override(master, "presentationml.notesMaster")
        themes = [name for name in sorted(names) if name.startswith("ppt/theme/") and name.endswith(".xml") and name not in skipped]
        theme = next((name for name in themes if read(name)[0].tag == "{" + A + "}theme"), None)
        if theme is None:
            theme = fresh("ppt/theme/themeNotesNew")
            replacements[theme] = notes_theme()
            override(theme, "theme")
        link(master, "theme", theme)
        identity = link("ppt/presentation.xml", "notesMaster", master)
        presentation, namespaces = read("ppt/presentation.xml")
        lists = presentation.findall("{" + P + "}notesMasterIdLst")
        if len(lists) > 1 or lists and len(lists[0]):
            raise ValueError("기존 노트 마스터 목록과 관계가 일치하지 않습니다.")
        listing = lists[0] if lists else ET.Element("{" + P + "}notesMasterIdLst")
        if not lists:
            position = next((index for index, child in enumerate(presentation) if child.tag not in {"{" + P + "}sldMasterIdLst"}), len(presentation))
            presentation.insert(position, listing)
        ET.SubElement(listing, "{" + P + "}notesMasterId", {"{" + REL + "}id": identity})
        replacements["ppt/presentation.xml"] = xml_bytes(presentation, namespaces)
    for slide, filename in additions:
        link(slide, "notesSlide", filename)
        link(filename, "slide", slide)
        link(filename, "notesMaster", master)
        override(filename, "presentationml.notesSlide")
    replacements["[Content_Types].xml"] = xml_bytes(content, content_namespaces)
