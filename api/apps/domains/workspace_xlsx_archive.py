import io
import posixpath
import re
import zipfile
from xml.sax.saxutils import escape, quoteattr

try:
    from defusedxml import ElementTree as SafeXML
    from openpyxl.utils.cell import coordinate_to_tuple, range_boundaries, get_column_letter
    from openpyxl.formula import Tokenizer
    from openpyxl.formula.translate import Translator
except ImportError:
    SafeXML = None


MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
XML = "http://www.w3.org/XML/1998/namespace"


def parse_xml(raw, *, max_depth=None, max_elements=None):
    if SafeXML is None:
        raise ValueError("XML 보호 모듈을 사용할 수 없습니다.")
    if any(value is not None and (type(value) is not int or value < 1) for value in (max_depth, max_elements)):
        raise ValueError("XML 읽기 한도를 확인해주세요.")
    namespaces, depth, elements = {}, 0, 0
    limited = max_depth is not None or max_elements is not None
    parser = SafeXML.iterparse(io.BytesIO(raw), events=("start-ns", "start", "end") if limited else ("start-ns", "end"))
    for event, item in parser:
        if event == "start-ns":
            prefix, uri = item
            if prefix in namespaces and namespaces[prefix] != uri:
                raise ValueError("중첩된 XML 이름 공간 재정의를 처리할 수 없습니다. 원본은 유지합니다.")
            namespaces[prefix] = uri
        elif event == "start":
            depth += 1
            elements += 1
            if max_depth is not None and depth > max_depth or max_elements is not None and elements > max_elements:
                raise ValueError("XML 깊이/요소 한도를 넘었습니다.")
        elif limited:
            depth -= 1
    return parser.root, namespaces


def xml_bytes(root, namespaces):
    aliases = {XML: "xml"}
    for element in root.iter():
        for name in [element.tag, *element.attrib]:
            if isinstance(name, str) and name.startswith("{"):
                uri = name[1:].split("}", 1)[0]
                if uri not in aliases:
                    prefix = "er" + str(len(aliases))
                    while prefix in namespaces:
                        prefix += "x"
                    aliases[uri] = prefix

    def qualified(name):
        if name.startswith("{"):
            uri, local = name[1:].split("}", 1)
            return aliases[uri] + ":" + local
        return name

    def serialize(element, depth=0):
        if depth > 100 or not isinstance(element.tag, str):
            raise ValueError("지원하지 않는 XML 깊이/요소입니다.")
        tag = qualified(element.tag)
        attributes = "".join(" " + qualified(key) + "=" + quoteattr(value) for key, value in element.attrib.items())
        if depth == 0:
            declarations = {**namespaces, **{prefix: uri for uri, prefix in aliases.items() if prefix != "xml"}}
            attributes += "".join(" " + ("xmlns:" + prefix if prefix else "xmlns") + "=" + quoteattr(uri) for prefix, uri in declarations.items() if prefix != "xml")
        content = escape(element.text or "").replace("\r", "&#13;") + "".join(serialize(child, depth + 1) for child in element)
        return "<" + tag + attributes + ">" + content + "</" + tag + ">" + escape(element.tail or "").replace("\r", "&#13;")

    return ("<?xml version='1.0' encoding='utf-8'?>\n" + serialize(root)).encode("utf-8")


def expand_shared_formulas(cells, changes):
    formula_tag = "{" + MAIN + "}f"
    groups = {}
    for cell in cells:
        formula = cell.find(formula_tag)
        if formula is not None and formula.get("t") == "shared":
            groups.setdefault(formula.get("si"), []).append((cell, formula))
    changed = {item["coordinate"] for item in changes}
    reference = re.compile(r"(?:\$?[A-Za-z]{1,3}\$?[1-9][0-9]*(?::\$?[A-Za-z]{1,3}\$?[1-9][0-9]*)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?[1-9][0-9]*:\$?[1-9][0-9]*)\Z")
    for index, members in groups.items():
        if not any(cell.get("r") in changed for cell, _ in members):
            continue
        masters = [(cell, formula) for cell, formula in members if formula.text]
        if index is None or not index.isdecimal() or len(masters) != 1 or len(members) > 10000:
            raise ValueError("공유 수식의 기준 셀/그룹을 확인할 수 없습니다.")
        master, formula = masters[0]
        try:
            left, top, right, bottom = range_boundaries(formula.get("ref", ""))
            if None in (left, top, right, bottom) or not 1 <= left <= right <= 16384 or not 1 <= top <= bottom <= 1048576:
                raise ValueError()
            translator = Translator("=" + formula.text, origin=master.get("r"))
            for token in Tokenizer("=" + formula.text).items:
                if token.type == "OPERAND" and token.subtype == "RANGE":
                    if "[" in token.value or "]" in token.value or ("!" in token.value and ":" in token.value.rsplit("!", 1)[0]) or not reference.fullmatch(token.value.rsplit("!", 1)[-1]):
                        raise ValueError()
            translated = []
            for cell, member in members:
                row, column = coordinate_to_tuple(cell.get("r", ""))
                if not left <= column <= right or not top <= row <= bottom or set(member.attrib) - {"t", "si", "ref"} or (member is not formula and member.get("ref") is not None):
                    raise ValueError()
                text = "=" + formula.text if member is formula else translator.translate_formula(cell.get("r"))
                if not text.startswith("=") or len(text) > 10001:
                    raise ValueError()
                translated.append((cell, member, text[1:]))
        except Exception:
            raise ValueError("이 공유 수식은 개별 수식으로 안전하게 변환할 수 없습니다. A1 참조만 지원하며 이름/외부 참조는 원본을 유지합니다.") from None
        for cell, member, text in translated:
            member.attrib.clear()
            member.text = text
            cell.attrib.pop("t", None)
            for cache in cell.findall("{" + MAIN + "}v"):
                cell.remove(cache)


def worksheet_filename(workbook, relations, names, sheet):
    element = next((item for item in workbook.findall("{" + MAIN + "}sheets/{" + MAIN + "}sheet") if item.get("name") == sheet), None)
    if element is None:
        raise ValueError("원본 시트 연결을 찾지 못했습니다.")
    matches = [item for item in relations if item.get("Id") == element.get("{" + REL + "}id")]
    if len(matches) != 1 or matches[0].get("TargetMode", "Internal") != "Internal" or matches[0].get("Type") != REL + "/worksheet":
        raise ValueError("외부/미확인 시트 연결은 지원하지 않습니다.")
    target = matches[0].get("Target", "")
    filename = posixpath.normpath(target.lstrip("/") if target.startswith("/") else "xl/" + target)
    if not filename.startswith("xl/worksheets/") or filename not in names:
        raise ValueError("원본 워크시트 경로를 확인해주세요.")
    return filename


def worksheet_bounds(raw, sheet):
    if SafeXML is None:
        raise ValueError("XML 보호 모듈을 사용할 수 없습니다.")
    with zipfile.ZipFile(io.BytesIO(raw)) as source:
        workbook, _ = parse_xml(source.read("xl/workbook.xml"))
        relations, _ = parse_xml(source.read("xl/_rels/workbook.xml.rels"))
        filename = worksheet_filename(workbook, relations, set(source.namelist()), sheet)
        stack, row_number, column_number, max_row, max_column = [], 0, 0, 1, 1
        with source.open(filename) as handle:
            for event, item in SafeXML.iterparse(handle, events=("start", "end")):
                if event == "start":
                    parent = stack[-1].tag if stack else None
                    stack.append(item)
                    if len(stack) > 100 or len(stack) == 1 and item.tag != "{" + MAIN + "}worksheet":
                        raise ValueError("워크시트 XML 깊이/루트를 확인해주세요.")
                    if item.tag == "{" + MAIN + "}row" and parent == "{" + MAIN + "}sheetData":
                        next_row = int(item.get("r", row_number + 1))
                        if next_row <= row_number:
                            raise ValueError("중복되거나 순서가 뒤바뀐 워크시트 행은 지원하지 않습니다.")
                        row_number = next_row
                        column_number = 0
                        if not 1 <= row_number <= 1048576:
                            raise ValueError("워크시트 행 번호가 범위를 벗어났습니다.")
                        max_row = max(max_row, row_number)
                    elif item.tag == "{" + MAIN + "}c" and parent == "{" + MAIN + "}row":
                        cell_row, next_column = coordinate_to_tuple(item.get("r")) if item.get("r") else (row_number, column_number + 1)
                        if cell_row != row_number or not column_number < next_column <= 16384:
                            raise ValueError("워크시트 셀 좌표와 행의 연결을 확인해주세요.")
                        column_number = next_column
                        max_column = max(max_column, column_number)
                    elif item.tag == "{" + MAIN + "}mergeCell" and parent == "{" + MAIN + "}mergeCells":
                        left, top, right, bottom = range_boundaries(item.get("ref", ""))
                        if None in (left, top, right, bottom) or not 1 <= left <= right <= 16384 or not 1 <= top <= bottom <= 1048576:
                            raise ValueError("병합 범위 좌표를 확인해주세요.")
                        max_row, max_column = max(max_row, bottom), max(max_column, right)
                else:
                    stack.pop()
                    item.clear()
                    if stack:
                        stack[-1].remove(item)
        return max_row, max_column


def preserve_archive(raw, sheet, changes, bounds=None):
    with zipfile.ZipFile(io.BytesIO(raw)) as source:
        names = set(source.namelist())
        if any(name.lower().startswith("_xmlsignatures/") for name in names) or b"digital-signature" in source.read("[Content_Types].xml").lower():
            raise ValueError("전자 서명이 있는 XLSX는 보존 저장을 아직 지원하지 않습니다. 원본은 유지됩니다.")
        workbook, workbook_namespaces = parse_xml(source.read("xl/workbook.xml"))
        relations, relation_namespaces = parse_xml(source.read("xl/_rels/workbook.xml.rels"))
        content_types, content_namespaces = parse_xml(source.read("[Content_Types].xml"))
        chain_relations = [item for item in relations if item.get("Type") == REL + "/calcChain"]
        chain_types = [item for item in content_types if item.get("ContentType") == "application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"]
        removed = set()
        if chain_relations or chain_types or "xl/calcChain.xml" in names:
            if len(chain_relations) != 1 or len(chain_types) != 1:
                raise ValueError("계산 체인 연결/형식 선언이 일치하지 않습니다.")
            chain_relation, chain_type = chain_relations[0], chain_types[0]
            chain_target = chain_relation.get("Target", "")
            chain_name = posixpath.normpath(chain_target.lstrip("/") if chain_target.startswith("/") else "xl/" + chain_target)
            if chain_relation.get("TargetMode", "Internal") != "Internal" or not chain_name.startswith("xl/") or chain_name not in names or chain_type.get("PartName") != "/" + chain_name:
                raise ValueError("계산 체인 경로를 확인할 수 없습니다.")
            chain_links = posixpath.join(posixpath.dirname(chain_name), "_rels", posixpath.basename(chain_name) + ".rels")
            if chain_links in names or any(item is not chain_relation and item.get("Target") == chain_target for item in relations):
                raise ValueError("추가 연결이 있는 계산 체인은 보존 저장하지 않습니다.")
            chain_root, _ = parse_xml(source.read(chain_name))
            if chain_root.tag != "{" + MAIN + "}calcChain":
                raise ValueError("계산 체인 내용이 형식 선언과 일치하지 않습니다.")
            removed.add(chain_name)
            relations.remove(chain_relation)
            content_types.remove(chain_type)
        filename = worksheet_filename(workbook, relations, names, sheet)
        worksheet, worksheet_namespaces = parse_xml(source.read(filename))
        if bounds is not None:
            last_row, last_column = bounds
            if type(last_row) is not int or type(last_column) is not int or not 1 <= last_row <= 1048576 or not 1 <= last_column <= 16384:
                raise ValueError("보존 사본의 시트 범위를 확인해주세요.")
            dimension = worksheet.find("{" + MAIN + "}dimension")
            if dimension is None:
                dimension = SafeXML.fromstring('<dimension xmlns="' + MAIN + '"/>')
                worksheet.insert(1 if len(worksheet) and worksheet[0].tag == "{" + MAIN + "}sheetPr" else 0, dimension)
            dimension.set("ref", "A1:" + get_column_letter(last_column) + str(last_row))
        protection = worksheet.find("{" + MAIN + "}sheetProtection")
        if protection is not None and protection.get("sheet", "0") in {"1", "true"}:
            raise ValueError("보호된 시트는 보존 사본에서 편집하지 않습니다.")
        data = worksheet.find("{" + MAIN + "}sheetData")
        if data is None:
            raise ValueError("원본 셀 영역을 찾지 못했습니다.")
        rows = [row for row in data if row.tag == "{" + MAIN + "}row"]
        row_map = {int(row.get("r")): row for row in rows}
        cells = [cell for row in rows for cell in row if cell.tag == "{" + MAIN + "}c"]
        from_cells = {cell.get("r"): cell for cell in cells}
        if len(row_map) != len(rows) or len(from_cells) != len(cells):
            raise ValueError("중복 행/셀 좌표가 있는 원본은 보존 편집하지 않습니다.")
        expand_shared_formulas(cells, changes)
        merges = [item.get("ref", "") for item in worksheet.findall("{" + MAIN + "}mergeCells/{" + MAIN + "}mergeCell")]
        for change in changes:
            coordinate, r, c, value = change["coordinate"], change["row"], change["column"], change["value"]
            for bounds in merges:
                first, _, last = bounds.partition(":")
                left, top, right, bottom = range_boundaries(bounds)
                if first != last and coordinate != first and left <= c <= right and top <= r <= bottom:
                    raise ValueError("병합된 영역의 시작 셀만 편집할 수 있습니다.")
            row = row_map.get(r)
            if row is None:
                row = SafeXML.fromstring('<row xmlns="' + MAIN + '" r="' + str(r) + '"/>')
                index = next((i for i, old in enumerate(data) if int(old.get("r", 0)) > r), len(data))
                data.insert(index, row)
                row_map[r] = row
            cell = from_cells.get(coordinate)
            if cell is None:
                cell = SafeXML.fromstring('<c xmlns="' + MAIN + '" r="' + coordinate + '"/>')
                row.append(cell)
                cells = sorted([item for item in row if item.tag == "{" + MAIN + "}c"], key=lambda item: coordinate_to_tuple(item.get("r", "A1"))[1])
                row[:] = cells + [item for item in row if item.tag != "{" + MAIN + "}c"]
            formula = cell.find("{" + MAIN + "}f")
            original_type = cell.get("t")
            if formula is not None and formula.attrib:
                raise ValueError("공유/배열 수식 셀의 편집은 아직 지원하지 않습니다.")
            for child in list(cell):
                if child.tag in {"{" + MAIN + "}" + key for key in ("f", "v", "is")}:
                    cell.remove(child)
            cell.attrib.pop("t", None)
            if value is None:
                continue
            if "dateText" in change:
                child = SafeXML.fromstring('<v xmlns="' + MAIN + '"/>')
                if original_type == "d":
                    cell.set("t", "d")
                child.text = change["dateText"] if original_type == "d" else str(change["dateNumber"])
                cell.insert(0, child)
                continue
            if isinstance(value, str):
                if any(ord(char) < 32 and char not in "\t\r\n" for char in value):
                    raise ValueError("XML에 저장할 수 없는 셀 문자가 있습니다.")
                if formula is not None and value.startswith("="):
                    child = SafeXML.fromstring('<f xmlns="' + MAIN + '"/>')
                    child.text = value[1:]
                else:
                    cell.set("t", "inlineStr")
                    child = SafeXML.fromstring('<is xmlns="' + MAIN + '"><t xml:space="preserve"/></is>')
                    child[0].text = value
            else:
                if type(value) is bool:
                    cell.set("t", "b")
                child = SafeXML.fromstring('<v xmlns="' + MAIN + '"/>')
                child.text = ("1" if value else "0") if type(value) is bool else str(value)
            cell.insert(0, child)
        calculation = workbook.find("{" + MAIN + "}calcPr")
        if calculation is None:
            calculation = SafeXML.fromstring('<calcPr xmlns="' + MAIN + '"/>')
            later = {"oleSize", "customWorkbookViews", "pivotCaches", "smartTagPr", "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst"}
            index = next((i for i, item in enumerate(workbook) if item.tag.split("}")[-1] in later), len(workbook))
            workbook.insert(index, calculation)
        calculation.set("fullCalcOnLoad", "1")
        calculation.set("forceFullCalc", "1")
        calculation.set("calcCompleted", "0")
        replacements = {filename: xml_bytes(worksheet, worksheet_namespaces), "xl/workbook.xml": xml_bytes(workbook, workbook_namespaces)}
        if removed:
            replacements["xl/_rels/workbook.xml.rels"] = xml_bytes(relations, relation_namespaces)
            replacements["[Content_Types].xml"] = xml_bytes(content_types, content_namespaces)
        if any(len(value) > 16 * 1024 * 1024 for value in replacements.values()) or sum(len(replacements[entry.filename]) if entry.filename in replacements else entry.file_size for entry in source.infolist() if entry.filename not in removed) > 64 * 1024 * 1024:
            raise ValueError("보존 사본의 XML/압축 해제 크기 한도를 넘었습니다.")
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w") as target:
            target.comment = source.comment
            for entry in source.infolist():
                if entry.filename in removed:
                    continue
                target.writestr(entry, replacements.get(entry.filename) if entry.filename in replacements else source.read(entry.filename))
        return output.getvalue()
