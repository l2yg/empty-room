from copy import deepcopy
from xml.etree import ElementTree as ET
from apps.domains.workspace_xlsx_archive import XML


A = "http://schemas.openxmlformats.org/drawingml/2006/main"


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
