from xml.etree import ElementTree as ET
from apps.domains.workspace_presentation_text import A, STYLE_ATTRIBUTES, run_property

ALIGNMENT_VALUES = ("l", "ctr", "r", "just", "justLow", "dist", "thaiDist")
SPACING_TAGS = {"lineSpacing": "lnSpc", "spaceBefore": "spcBef", "spaceAfter": "spcAft"}
PARAGRAPH_INTS = {"leftMargin": ("marL", 0, 51206400), "rightMargin": ("marR", 0, 51206400), "indent": ("indent", -51206400, 51206400), "level": ("lvl", 0, 8), "defaultTabSize": ("defTabSz", -2147483648, 2147483647)}
PARAGRAPH_BOOLS = {"rightToLeft": "rtl"}
BULLET_SCHEMES = tuple("""alphaLcParenBoth alphaUcParenBoth alphaLcParenR alphaUcParenR alphaLcPeriod alphaUcPeriod arabicParenBoth arabicParenR arabicPeriod arabicPlain romanLcParenBoth romanUcParenBoth romanLcParenR romanUcParenR romanLcPeriod romanUcPeriod circleNumDbPlain circleNumWdBlackPlain circleNumWdWhitePlain arabicDbPeriod arabicDbPlain ea1ChsPeriod ea1ChsPlain ea1ChtPeriod ea1ChtPlain ea1JpnChsDbPeriod ea1JpnKorPlain ea1JpnKorPeriod arabic1Minus arabic2Minus hebrew2Minus thaiAlphaPeriod thaiAlphaParenR thaiAlphaParenBoth thaiNumPeriod thaiNumParenR thaiNumParenBoth hindiAlphaPeriod hindiNumPeriod hindiNumParenR hindiAlpha1Period""".split())
BULLET_TAGS = {"{" + A + "}" + name for name in ("buNone", "buChar", "buAutoNum", "buBlip")}
TAB_ALIGNMENTS = ("l", "ctr", "r", "dec")
EDIT_STYLE_KEYS = (*STYLE_ATTRIBUTES, "alignment", *SPACING_TAGS, *PARAGRAPH_INTS, *PARAGRAPH_BOOLS, "bullet", "tabs")


def paragraph_for(node, parents):
    run_property(node, parents, "b")
    paragraph = parents.get(parents.get(node))
    owner = parents.get(paragraph)
    if owner is None or owner.tag not in ("{" + A + "}txBody", "{http://schemas.openxmlformats.org/presentationml/2006/main}txBody") or any(child.tag not in {"{" + A + "}" + name for name in ("pPr", "r", "br", "endParaRPr")} for child in paragraph) or len(paragraph.findall("{" + A + "}pPr")) > 1:
        raise ValueError("이 문단의 정렬 편집 구조를 확인할 수 없습니다.")
    for run in paragraph.findall("{" + A + "}r"):
        if any(child.tag not in {"{" + A + "}rPr", "{" + A + "}t"} for child in run):
            raise ValueError("미지원 텍스트가 포함된 문단의 정렬은 변경하지 않습니다.")
    return paragraph


def paragraph_alignment(node, parents):
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    value = properties.get("algn") if properties is not None else None
    if value is not None and value not in ALIGNMENT_VALUES:
        raise ValueError("원본 문단 정렬을 확인할 수 없습니다.")
    return value


def set_paragraph_alignment(node, value, parents):
    if value is not None and value not in ALIGNMENT_VALUES:
        raise ValueError("지원하는 문단 정렬 또는 상속 null을 지정해주세요.")
    paragraph_alignment(node, parents)
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    if value is None:
        if properties is not None:
            properties.attrib.pop("algn", None)
    else:
        if properties is None:
            properties = ET.Element("{" + A + "}pPr")
            paragraph.insert(0, properties)
        properties.set("algn", value)


def paragraph_spacing(node, parents, name):
    if name not in SPACING_TAGS:
        raise ValueError("지원하지 않는 문단 간격입니다.")
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    entries = properties.findall("{" + A + "}" + SPACING_TAGS[name]) if properties is not None else []
    if len(entries) > 1:
        raise ValueError("문단 간격이 중복됐습니다.")
    if not entries:
        return None
    spacing = entries[0]
    if len(spacing) != 1 or spacing[0].tag not in ("{" + A + "}spcPts", "{" + A + "}spcPct") or len(spacing[0]) or set(spacing[0].attrib) != {"val"}:
        raise ValueError("원본 문단 간격을 확인할 수 없습니다.")
    value = spacing[0].get("val", "")
    if not value.isascii() or not value.isdigit() or len(value) > 10:
        raise ValueError("원본 문단 간격 값이 올바르지 않습니다.")
    value = int(value)
    if spacing[0].tag == "{" + A + "}spcPct":
        if value > 13200000:
            raise ValueError("원본 상대 문단 간격의 한도를 넘었습니다.")
        return {"unit": "percent", "value": value}
    if value > 158400:
        raise ValueError("원본 절대 문단 간격의 한도를 넘었습니다.")
    return value


def valid_spacing(value):
    return value is None or type(value) is int and 0 <= value <= 158400 or isinstance(value, dict) and set(value) == {"unit", "value"} and value["unit"] == "percent" and type(value["value"]) is int and 0 <= value["value"] <= 13200000


def set_paragraph_spacing(node, value, parents, name):
    if not valid_spacing(value):
        raise ValueError("문단 간격의 pt/백분율 타입·범위 또는 상속 null을 확인해주세요.")
    paragraph_spacing(node, parents, name)
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    if properties is None:
        if value is None:
            return
        properties = ET.Element("{" + A + "}pPr")
        paragraph.insert(0, properties)
    tag = "{" + A + "}" + SPACING_TAGS[name]
    for child in list(properties):
        if child.tag == tag:
            properties.remove(child)
    if value is not None:
        preceding = ({"{" + A + "}lnSpc"} if name != "lineSpacing" else set()) | ({"{" + A + "}spcBef"} if name == "spaceAfter" else set())
        position = next((index for index, child in enumerate(properties) if child.tag not in preceding), len(properties))
        spacing = ET.Element(tag)
        ET.SubElement(spacing, "{" + A + "}" + ("spcPct" if isinstance(value, dict) else "spcPts"), {"val": str(value["value"] if isinstance(value, dict) else value)})
        properties.insert(position, spacing)


def valid_paragraph_integer(name, value):
    return name in PARAGRAPH_INTS and (value is None or type(value) is int and PARAGRAPH_INTS[name][1] <= value <= PARAGRAPH_INTS[name][2])


def paragraph_integer(node, parents, name):
    if name not in PARAGRAPH_INTS:
        raise ValueError("지원하지 않는 문단 속성입니다.")
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    value = properties.get(PARAGRAPH_INTS[name][0]) if properties is not None else None
    if value is None:
        return None
    digits = value[1:] if value.startswith(("-", "+")) else value
    if len(value) > 12 or not digits or not digits.isascii() or not digits.isdigit() or not valid_paragraph_integer(name, int(value)):
        raise ValueError("원본 문단의 여백·들여쓰기·수준을 확인할 수 없습니다.")
    return int(value)


def set_paragraph_integer(node, value, parents, name):
    if not valid_paragraph_integer(name, value):
        raise ValueError("문단의 여백·들여쓰기·수준 타입과 범위를 확인해주세요.")
    paragraph_integer(node, parents, name)
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    if properties is None:
        if value is None:
            return
        properties = ET.Element("{" + A + "}pPr")
        paragraph.insert(0, properties)
    if value is None:
        properties.attrib.pop(PARAGRAPH_INTS[name][0], None)
    else:
        properties.set(PARAGRAPH_INTS[name][0], str(value))


def valid_bullet(value):
    if value is None:
        return True
    if not isinstance(value, dict):
        return False
    kind = value.get("kind")
    if kind == "none":
        return set(value) == {"kind"}
    if kind == "char":
        char = value.get("char")
        return set(value) == {"kind", "char"} and isinstance(char, str) and len(char) == 1 and ord(char) >= 32 and not 0xD800 <= ord(char) <= 0xDFFF and ord(char) not in (0xFFFE, 0xFFFF)
    if kind == "auto":
        return {"kind", "scheme"} <= set(value) <= {"kind", "scheme", "startAt"} and value["scheme"] in BULLET_SCHEMES and ("startAt" not in value or type(value["startAt"]) is int and 1 <= value["startAt"] <= 32767)
    return False


def paragraph_bullet(node, parents):
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    bullets = [child for child in properties if child.tag in BULLET_TAGS] if properties is not None else []
    if not bullets:
        return None
    if len(bullets) > 1:
        raise ValueError("문단 글머리표가 중복됐습니다.")
    bullet = bullets[0]
    if bullet.tag == "{" + A + "}buBlip":
        return {"kind": "picture"}
    if len(bullet):
        raise ValueError("원본 글머리표 구조를 확인할 수 없습니다.")
    if bullet.tag == "{" + A + "}buNone" and not bullet.attrib:
        return {"kind": "none"}
    if bullet.tag == "{" + A + "}buChar" and set(bullet.attrib) == {"char"}:
        value = {"kind": "char", "char": bullet.get("char")}
    elif bullet.tag == "{" + A + "}buAutoNum" and {"type"} <= set(bullet.attrib) <= {"type", "startAt"}:
        value = {"kind": "auto", "scheme": bullet.get("type")}
        if "startAt" in bullet.attrib:
            start = bullet.get("startAt")
            if not start.isascii() or not start.isdigit() or len(start) > 5:
                raise ValueError("원본 번호 시작 값을 확인할 수 없습니다.")
            value["startAt"] = int(start)
    else:
        raise ValueError("원본 글머리표 형식을 확인할 수 없습니다.")
    if not valid_bullet(value):
        raise ValueError("원본 글머리표 값이 올바르지 않습니다.")
    return value


def set_paragraph_bullet(node, value, parents):
    if not valid_bullet(value):
        raise ValueError("글머리표 종류·문자·자동 번호와 시작 값을 확인해주세요.")
    paragraph_bullet(node, parents)
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    if properties is None:
        if value is None:
            return
        properties = ET.Element("{" + A + "}pPr")
        paragraph.insert(0, properties)
    bullets = [child for child in properties if child.tag in BULLET_TAGS]
    position = list(properties).index(bullets[0]) if bullets else next((index for index, child in enumerate(properties) if child.tag in {"{" + A + "}" + name for name in ("tabLst", "defRPr", "extLst")}), len(properties))
    for bullet in bullets:
        properties.remove(bullet)
    if value is not None:
        if value["kind"] == "none":
            bullet = ET.Element("{" + A + "}buNone")
        elif value["kind"] == "char":
            bullet = ET.Element("{" + A + "}buChar", {"char": value["char"]})
        else:
            bullet = ET.Element("{" + A + "}buAutoNum", {"type": value["scheme"], **({"startAt": str(value["startAt"])} if "startAt" in value else {})})
        properties.insert(position, bullet)


def valid_tabs(value):
    if value is None:
        return True
    return isinstance(value, list) and len(value) <= 32 and all(isinstance(tab, dict) and set(tab) == {"position", "alignment"} and type(tab["position"]) is int and -2147483648 <= tab["position"] <= 2147483647 and tab["alignment"] in TAB_ALIGNMENTS for tab in value) and all(value[index - 1]["position"] < value[index]["position"] for index in range(1, len(value)))


def paragraph_tabs(node, parents):
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    lists = properties.findall("{" + A + "}tabLst") if properties is not None else []
    if len(lists) > 1:
        raise ValueError("원본 문단 탭 목록이 중복됐습니다.")
    if not lists:
        return None
    if lists[0].attrib or len(lists[0]) > 32:
        raise ValueError("원본 탭 목록의 형식과 한도를 확인해주세요.")
    tabs = []
    for tab in lists[0]:
        if tab.tag != "{" + A + "}tab" or len(tab) or set(tab.attrib) != {"pos", "algn"}:
            raise ValueError("위치·정렬을 명시한 탭만 편집할 수 있습니다.")
        raw = tab.get("pos", "")
        digits = raw[1:] if raw.startswith(("-", "+")) else raw
        if len(raw) > 12 or not digits or not digits.isascii() or not digits.isdigit():
            raise ValueError("원본 탭 위치를 확인할 수 없습니다.")
        tabs.append({"position": int(raw), "alignment": tab.get("algn")})
    if not valid_tabs(tabs):
        raise ValueError("원본 탭의 위치 순서·정렬·범위를 확인해주세요.")
    return tabs


def set_paragraph_tabs(node, value, parents):
    if not valid_tabs(value):
        raise ValueError("탭은 위치가 증가하는 순서로 중복 없이 최대 32개 지정해주세요.")
    paragraph_tabs(node, parents)
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    if properties is None:
        if value is None:
            return
        properties = ET.Element("{" + A + "}pPr")
        paragraph.insert(0, properties)
    old = properties.find("{" + A + "}tabLst")
    position = list(properties).index(old) if old is not None else next((index for index, child in enumerate(properties) if child.tag in ("{" + A + "}defRPr", "{" + A + "}extLst")), len(properties))
    if old is not None:
        properties.remove(old)
    if value is not None:
        tabs = ET.Element("{" + A + "}tabLst")
        for item in value:
            ET.SubElement(tabs, "{" + A + "}tab", {"pos": str(item["position"]), "algn": item["alignment"]})
        properties.insert(position, tabs)


def paragraph_bool(node, parents, name):
    if name not in PARAGRAPH_BOOLS:
        raise ValueError("지원하지 않는 문단 방향 속성입니다.")
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    value = properties.get(PARAGRAPH_BOOLS[name]) if properties is not None else None
    if value not in (None, "0", "1", "false", "true"):
        raise ValueError("원본 문단 방향을 확인할 수 없습니다.")
    return None if value is None else value in ("1", "true")


def set_paragraph_bool(node, value, parents, name):
    if value is not None and type(value) is not bool:
        raise ValueError("문단 방향은 true/false 또는 상속 null이어야 합니다.")
    paragraph_bool(node, parents, name)
    paragraph = paragraph_for(node, parents)
    properties = paragraph.find("{" + A + "}pPr")
    if properties is None:
        if value is None:
            return
        properties = ET.Element("{" + A + "}pPr")
        paragraph.insert(0, properties)
    if value is None:
        properties.attrib.pop(PARAGRAPH_BOOLS[name], None)
    else:
        properties.set(PARAGRAPH_BOOLS[name], "1" if value else "0")


def annotate_paragraphs(nodes, fields, parents):
    groups = {}
    for node, field in zip(nodes, fields):
        paragraph = parents.get(parents.get(node))
        if paragraph is not None and paragraph.tag == "{" + A + "}p":
            groups.setdefault(paragraph, []).append((node, field))
    for members in groups.values():
        first = members[0][1]["index"]
        try:
            value = paragraph_alignment(members[0][0], parents)
            editable = all(not field["readOnly"] for _, field in members)
        except ValueError:
            value, editable = None, False
        for _, field in members:
            field.update(alignmentStart=first, alignment=value, alignmentEditable=editable and field["index"] == first)
        try:
            bullet = paragraph_bullet(members[0][0], parents)
            available = editable
        except ValueError:
            bullet, available = None, False
        for _, field in members:
            field.update(bullet=bullet, bulletEditable=available and field["index"] == first)
        try:
            tabs = paragraph_tabs(members[0][0], parents)
            available = editable
        except ValueError:
            tabs, available = None, False
        for _, field in members:
            field.update(tabs=tabs, tabsEditable=available and field["index"] == first)
        for name in PARAGRAPH_BOOLS:
            try:
                value = paragraph_bool(members[0][0], parents, name)
                available = editable
            except ValueError:
                value, available = None, False
            for _, field in members:
                field[name] = value
                field[name + "Editable"] = available and field["index"] == first
        for name in SPACING_TAGS:
            try:
                spacing = paragraph_spacing(members[0][0], parents, name)
                available = editable
            except ValueError:
                spacing, available = None, False
            for _, field in members:
                field[name] = spacing
                field[name + "Editable"] = available and field["index"] == first
        for name in PARAGRAPH_INTS:
            try:
                value = paragraph_integer(members[0][0], parents, name)
                available = editable
            except ValueError:
                value, available = None, False
            for _, field in members:
                field[name] = value
                field[name + "Editable"] = available and field["index"] == first
