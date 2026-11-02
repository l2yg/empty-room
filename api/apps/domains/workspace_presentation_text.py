from copy import deepcopy
from xml.etree import ElementTree as ET
from apps.domains.workspace_xlsx_archive import XML


A = "http://schemas.openxmlformats.org/drawingml/2006/main"
UNDERLINE_VALUES = ("none", "words", "sng", "dbl", "heavy", "dotted", "dottedHeavy", "dash", "dashHeavy", "dashLong", "dashLongHeavy", "dotDash", "dotDashHeavy", "dotDotDash", "dotDotDashHeavy", "wavy", "wavyHeavy", "wavyDbl")
STRIKE_VALUES = ("noStrike", "sngStrike", "dblStrike")
CAPS_VALUES = ("none", "small", "all")
STYLE_ATTRIBUTES = {"bold": "b", "italic": "i", "fontSize": "sz", "underline": "u", "strike": "strike", "caps": "cap", "baseline": "baseline", "fontFamily": "fontFamily", "color": "color"}
FILL_TAGS = {"{" + A + "}" + kind for kind in ("noFill", "solidFill", "gradFill", "blipFill", "pattFill", "grpFill")}


def rgb_color(value):
    return isinstance(value, str) and len(value) == 7 and value[0] == "#" and all(char in "0123456789abcdefABCDEF" for char in value[1:])


def font_family_name(value, original=False):
    return isinstance(value, str) and len(value) <= 200 and (original or bool(value.strip()) and value == value.strip() and not value.startswith("+")) and not any(ord(char) < 32 or 0xD800 <= ord(char) <= 0xDFFF or ord(char) in (0xFFFE, 0xFFFF) for char in value)


def run_property(node, parents, attribute="b"):
    if attribute not in STYLE_ATTRIBUTES.values():
        raise ValueError("지원하지 않는 문자 속성입니다.")
    run = parents.get(node)
    paragraph = parents.get(run)
    if run is None or paragraph is None or run.tag != "{" + A + "}r" or paragraph.tag != "{" + A + "}p" or run.findall("{" + A + "}t") != [node] or len(run.findall("{" + A + "}rPr")) > 1 or any(child.tag not in {"{" + A + "}rPr", "{" + A + "}t"} for child in run):
        raise ValueError("이 텍스트 구간의 문자 서식 구조를 확인하지 못했습니다.")
    properties = run.find("{" + A + "}rPr")
    if attribute == "color":
        fills = [child for child in properties if child.tag in FILL_TAGS] if properties is not None else []
        if len(fills) > 1:
            raise ValueError("원본 문자 채우기가 중복됐습니다.")
        if not fills:
            return None
        fill = fills[0]
        kind = fill.tag.rsplit("}", 1)[-1]
        if kind != "solidFill":
            return {"kind": kind}
        if len(fill) != 1 or fill[0].tag not in {"{" + A + "}" + name for name in ("srgbClr", "schemeClr", "sysClr", "scrgbClr", "hslClr", "prstClr")}:
            raise ValueError("원본 문자 단색 구조를 확인할 수 없습니다.")
        color = fill[0]
        value = color.get("val")
        if value is not None and len(value) > 100:
            raise ValueError("원본 색상 값의 한도를 확인해주세요.")
        if color.tag == "{" + A + "}srgbClr":
            if not rgb_color("#" + (value or "")):
                raise ValueError("원본 RGB 색상을 확인할 수 없습니다.")
            if not len(color) and set(color.attrib) == {"val"}:
                return "#" + value.upper()
        return {"kind": kind, "type": color.tag.rsplit("}", 1)[-1], "value": value, "modified": bool(len(color))}
    if attribute == "fontFamily":
        fonts = {}
        for kind in ("latin", "ea", "cs"):
            children = properties.findall("{" + A + "}" + kind) if properties is not None else []
            if len(children) > 1 or any(len(child) or set(child.attrib) - {"typeface", "panose", "pitchFamily", "charset"} or not font_family_name(child.get("typeface"), original=True) for child in children):
                raise ValueError("원본 글꼴 연결 구조를 확인할 수 없습니다.")
            fonts[kind] = children[0].get("typeface") if children else None
        if all(value is None for value in fonts.values()):
            return None
        values = list(fonts.values())
        return values[0] if all(value == values[0] for value in values) and values[0] else fonts
    value = properties.get(attribute) if properties is not None else None
    if attribute == "baseline":
        if value is None:
            return None
        digits = value[1:] if value.startswith(("+", "-")) else value
        if not value.isascii() or not digits.isdigit() or not -2147483648 <= int(value) <= 2147483647:
            raise ValueError("원본 문자 기준선 속성을 확인할 수 없습니다.")
        return int(value)
    if attribute == "cap":
        if value is not None and value not in CAPS_VALUES:
            raise ValueError("원본 대문자 표시 속성을 확인할 수 없습니다.")
        return value
    if attribute == "strike":
        if value is not None and value not in STRIKE_VALUES:
            raise ValueError("원본 취소선 속성을 확인할 수 없습니다.")
        return value
    if attribute == "u":
        if value is not None and value not in UNDERLINE_VALUES:
            raise ValueError("원본 밑줄 속성을 확인할 수 없습니다.")
        return value
    if attribute == "sz":
        if value is None:
            return None
        if not value.isascii() or not value.isdigit() or not 100 <= int(value) <= 400000:
            raise ValueError("원본 글자 크기를 확인할 수 없습니다.")
        return int(value)
    if value not in (None, "0", "1", "false", "true"):
        raise ValueError("원본 텍스트의 굵기 속성을 확인할 수 없습니다.")
    return None if value is None else value in ("1", "true")


def run_bold(node, parents):
    return run_property(node, parents, "b")


def set_run_property(node, value, parents, attribute):
    if attribute == "baseline" and value is not None and (type(value) is not int or not -2147483648 <= value <= 2147483647):
        raise ValueError("문자 기준선은 32비트 정수 또는 상속 null이어야 합니다.")
    if value is not None and (attribute == "color" and not rgb_color(value) or attribute == "fontFamily" and not font_family_name(value) or attribute == "u" and value not in UNDERLINE_VALUES or attribute == "strike" and value not in STRIKE_VALUES or attribute == "cap" and value not in CAPS_VALUES or attribute == "sz" and (type(value) is not int or not 100 <= value <= 400000) or attribute not in ("sz", "u", "strike", "cap", "baseline", "fontFamily", "color") and type(value) is not bool):
        raise ValueError("문자 속성의 타입과 크기 범위를 확인해주세요.")
    run_property(node, parents, attribute)
    run = parents[node]
    properties = run.find("{" + A + "}rPr")
    if attribute == "color":
        if properties is None:
            if value is None:
                return
            properties = ET.Element("{" + A + "}rPr")
            run.insert(0, properties)
        fills = [child for child in properties if child.tag in FILL_TAGS]
        position = list(properties).index(fills[0]) if fills else (1 if len(properties) and properties[0].tag == "{" + A + "}ln" else 0)
        for fill in fills:
            properties.remove(fill)
        if value is not None:
            fill = ET.Element("{" + A + "}solidFill")
            ET.SubElement(fill, "{" + A + "}srgbClr", {"val": value[1:].upper()})
            properties.insert(position, fill)
        return
    if attribute == "fontFamily":
        if properties is None:
            if value is None:
                return
            properties = ET.Element("{" + A + "}rPr")
            run.insert(0, properties)
        fonts = [child for child in properties if child.tag in {"{" + A + "}" + kind for kind in ("latin", "ea", "cs")}]
        position = list(properties).index(fonts[0]) if fonts else next((index for index, child in enumerate(properties) if child.tag in {"{" + A + "}" + kind for kind in ("sym", "hlinkClick", "hlinkMouseOver", "rtl", "extLst")}), len(properties))
        for font in fonts:
            properties.remove(font)
        if value is not None:
            for offset, kind in enumerate(("latin", "ea", "cs")):
                properties.insert(position + offset, ET.Element("{" + A + "}" + kind, {"typeface": value}))
        return
    if value is None:
        if properties is not None:
            properties.attrib.pop(attribute, None)
    else:
        if properties is None:
            properties = ET.Element("{" + A + "}rPr")
            run.insert(0, properties)
        properties.set(attribute, str(value) if attribute in ("sz", "u", "strike", "cap", "baseline") else "1" if value else "0")


def set_run_bold(node, value, parents):
    set_run_property(node, value, parents, "b")


def replace_text(node, value, parents):
    lines = value.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    if len(lines) == 1:
        node.text = value
        node.set("{" + XML + "}space", "preserve")
        return
    run = parents.get(node)
    paragraph = parents.get(run)
    if run is None or paragraph is None or run.tag != "{" + A + "}r" or paragraph.tag != "{" + A + "}p" or run.findall("{" + A + "}t") != [node] or len(run.findall("{" + A + "}rPr")) > 1 or any(child.tag not in {"{" + A + "}rPr", "{" + A + "}t"} for child in run):
        raise ValueError("이 텍스트 구간의 줄바꿈 구조를 확인하지 못했습니다. 한 줄로 입력하거나 원본에서 문단을 나눠주세요.")
    template = deepcopy(run)
    properties = run.find("{" + A + "}rPr")
    tail = run.tail
    node.text = lines[0]
    node.set("{" + XML + "}space", "preserve")
    run.tail = None
    position = list(paragraph).index(run) + 1
    for line in lines[1:]:
        line_break = ET.Element("{" + A + "}br")
        if properties is not None:
            line_break.append(deepcopy(properties))
        following = deepcopy(template)
        following.tail = None
        text = following.find("{" + A + "}t")
        text.text = line
        text.set("{" + XML + "}space", "preserve")
        paragraph.insert(position, line_break)
        paragraph.insert(position + 1, following)
        position += 2
    following.tail = tail
