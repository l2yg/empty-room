import hashlib
import json
import re
import time
from apps.domains.workspace_presentation_text import STYLE_ATTRIBUTES, UNDERLINE_VALUES, STRIKE_VALUES, CAPS_VALUES, font_family_name, rgb_color
from apps.domains.workspace_presentation_paragraph import EDIT_STYLE_KEYS, ALIGNMENT_VALUES, SPACING_TAGS, valid_spacing, PARAGRAPH_INTS, valid_paragraph_integer, valid_bullet, valid_tabs, PARAGRAPH_BOOLS


class WorkspacePresentationDrafts:
    def __init__(self, workspace):
        self.workspace = workspace

    @staticmethod
    def key(params):
        attachment, revision = params.get("attachmentId"), params.get("revision")
        if not isinstance(attachment, str) or not attachment or len(attachment) > 512 or not isinstance(revision, str) or not re.fullmatch("[a-f0-9]{64}", revision):
            raise ValueError("PPTX 초안의 첨부와 원본 버전을 확인해주세요.")
        return hashlib.sha256((attachment + ":" + revision).encode("utf-8")).hexdigest()

    @staticmethod
    def validate_order(order):
        if not isinstance(order, list) or len(order) > 200 or any(type(index) is not int for index in order) or sorted(order) != list(range(1, len(order) + 1)):
            raise ValueError("슬라이드 순서는 원본 번호를 빠짐없이 한 번씩 포함해야 합니다.")

    @staticmethod
    def validate_deleted(deleted, selected=None):
        if not isinstance(deleted, list) or len(deleted) > 199 or any(type(index) is not int or not 1 <= index <= 200 for index in deleted) or len(set(deleted)) != len(deleted) or selected in deleted:
            raise ValueError("삭제 슬라이드 번호의 중복·범위와 현재 선택을 확인해주세요.")

    @staticmethod
    def validate(edits, slide):
        if type(slide) is not int or not 1 <= slide <= 200 or not isinstance(edits, list) or len(edits) > 1000:
            raise ValueError("슬라이드 번호와 초안 편집 한도를 확인해주세요.")
        seen, size = set(), 0
        for item in edits:
            if not isinstance(item, dict) or not {"slideIndex", "textIndex", "text"} <= set(item) or set(item) - ({"slideIndex", "textIndex", "text", "target", "removeParagraph"} | set(EDIT_STYLE_KEYS)) or not isinstance(item.get("target", "slide"), str) or item.get("target", "slide") not in {"slide", "notes"} or type(item["slideIndex"]) is not int or not 1 <= item["slideIndex"] <= 200 or type(item["textIndex"]) is not int or not 0 <= item["textIndex"] < 200 or not isinstance(item["text"], str) or len(item["text"]) > 10000:
                raise ValueError("PPTX 초안의 텍스트 구간을 확인해주세요.")
            if "removeParagraph" in item and (item["removeParagraph"] is not True or item.get("target") != "notes" or item["text"] != ""):
                raise ValueError("문단 삭제는 노트의 원본 문단 시작 구간과 빈 텍스트로 지정해주세요.")
            if "bold" in item and item["bold"] is not None and type(item["bold"]) is not bool:
                raise ValueError("문자 굵기 편집은 true/false/null 값만 지원합니다.")
            for name in ("italic", "fontSize"):
                if name in item and item[name] is not None and (name == "italic" and type(item[name]) is not bool or name == "fontSize" and (type(item[name]) is not int or not 100 <= item[name] <= 400000)):
                    raise ValueError("본문 기울임·글자 크기의 타입과 범위를 확인해주세요.")
            if "underline" in item and item["underline"] is not None and item["underline"] not in UNDERLINE_VALUES:
                raise ValueError("지원하는 밑줄 종류 또는 상속 null을 지정해주세요.")
            if "strike" in item and item["strike"] is not None and item["strike"] not in STRIKE_VALUES:
                raise ValueError("취소선은 noStrike/sngStrike/dblStrike 또는 상속 null을 지정해주세요.")
            if "caps" in item and item["caps"] is not None and item["caps"] not in CAPS_VALUES:
                raise ValueError("대문자 표시는 none/small/all 또는 상속 null을 지정해주세요.")
            if "baseline" in item and item["baseline"] is not None and (type(item["baseline"]) is not int or not -2147483648 <= item["baseline"] <= 2147483647):
                raise ValueError("문자 기준선은 1/1000% 단위의 32비트 정수 또는 상속 null이어야 합니다.")
            if "fontFamily" in item and item["fontFamily"] is not None and not font_family_name(item["fontFamily"]):
                raise ValueError("직접 지정할 글꼴 이름 또는 상속 null을 확인해주세요.")
            if "color" in item and item["color"] is not None and not rgb_color(item["color"]):
                raise ValueError("문자 색상은 #RRGGBB 형식 또는 상속 null이어야 합니다.")
            if "alignment" in item and item["alignment"] is not None and item["alignment"] not in ALIGNMENT_VALUES:
                raise ValueError("지원하는 문단 정렬 또는 상속 null을 지정해주세요.")
            for name in SPACING_TAGS:
                if name in item and not valid_spacing(item[name]):
                    raise ValueError("줄/문단 간격의 pt/백분율 타입·범위 또는 상속 null을 확인해주세요.")
            for name in PARAGRAPH_INTS:
                if name in item and not valid_paragraph_integer(name, item[name]):
                    raise ValueError("문단 여백·들여쓰기·수준의 타입과 범위를 확인해주세요.")
            if "bullet" in item and not valid_bullet(item["bullet"]):
                raise ValueError("문단 글머리표·자동 번호의 형식과 값을 확인해주세요.")
            if "tabs" in item and not valid_tabs(item["tabs"]):
                raise ValueError("문단 탭 위치의 순서·정렬·개수·범위를 확인해주세요.")
            for name in PARAGRAPH_BOOLS:
                if name in item and item[name] is not None and type(item[name]) is not bool:
                    raise ValueError("문단 방향은 true/false 또는 상속 null이어야 합니다.")
            if item.get("removeParagraph") and any(name in item for name in EDIT_STYLE_KEYS):
                raise ValueError("문단 삭제와 문자 서식 변경을 함께 지정할 수 없습니다.")
            if any(ord(char) < 32 and char not in "\t\r\n" or 0xD800 <= ord(char) <= 0xDFFF or ord(char) in {0xFFFE, 0xFFFF} for char in item["text"]):
                raise ValueError("XML에 보관할 수 없는 초안 문자입니다.")
            key = (item.get("target", "slide"), item["slideIndex"], item["textIndex"])
            size += len(item["text"])
            if key in seen or size > 200000:
                raise ValueError("PPTX 초안의 중복 구간 또는 문자 한도를 확인해주세요.")
            seen.add(key)

    def read(self, params):
        identity = self.key(params)
        row = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='presentation_draft' AND id=?", (identity,)).fetchone()
        item = json.loads(row[0]) if row else None
        if item:
            if item.get("id") != identity or item.get("attachmentId") != params["attachmentId"] or item.get("baseRevision") != params["revision"] or type(item.get("draftRevision")) is not int or item["draftRevision"] < 1 or type(item.get("unsaved")) is not bool:
                raise ValueError("보관된 PPTX 초안 메타데이터를 확인할 수 없습니다. 기존 기록은 유지합니다.")
            self.validate(item.get("edits"), item.get("slideIndex"))
            self.validate_order(item.get("slideOrder", []))
            self.validate_deleted(item.get("deletedSlides", []), item.get("slideIndex"))
        return {"draft": item}

    def save(self, params):
        identity = self.key(params)
        expected = params.get("expectedRevision")
        if type(expected) is not int or not 0 <= expected < 9007199254740991 or type(params.get("unsaved")) is not bool:
            raise ValueError("PPTX 초안 저장 버전을 확인해주세요.")
        request_id = params.get("requestId")
        if request_id is not None and (not isinstance(request_id, str) or not re.fullmatch("[a-f0-9]{32}", request_id)):
            raise ValueError("PPTX 초안 저장 요청 ID를 확인해주세요.")
        self.validate(params.get("edits"), params.get("slideIndex"))
        self.validate_order(params.get("slideOrder", []))
        self.validate_deleted(params.get("deletedSlides", []), params.get("slideIndex"))
        payload = {"expectedRevision": expected, "edits": params["edits"], "slideIndex": params["slideIndex"], "slideOrder": params.get("slideOrder", []), "deletedSlides": params.get("deletedSlides", []), "unsaved": params["unsaved"]}
        digest = hashlib.sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")).encode("utf-8")).hexdigest() if request_id is not None else None
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='presentation_draft' AND id=?", (identity,)).fetchone()
            current = json.loads(row[0]) if row else None
            if request_id is not None and current and current.get("lastSaveId") == request_id:
                if current.get("lastSaveDigest") != digest:
                    raise ValueError("같은 PPTX 초안 저장 요청의 내용을 바꿀 수 없습니다.")
                return {"draftRevision": current["draftRevision"]}
            if (current["draftRevision"] if current else 0) != expected:
                raise ValueError("다른 미리보기에서 PPTX 초안이 변경됐습니다. 현재 편집과 기존 초안은 유지합니다.")
            item = {"id": identity, "attachmentId": params["attachmentId"], "baseRevision": params["revision"], "draftRevision": expected + 1, "edits": params["edits"], "slideIndex": params["slideIndex"], "slideOrder": params.get("slideOrder", []), "deletedSlides": params.get("deletedSlides", []), "unsaved": params["unsaved"], "updatedAt": time.time()}
            if request_id is not None:
                item.update(lastSaveId=request_id, lastSaveDigest=digest)
            w.put("presentation_draft", item)
        return {"draftRevision": item["draftRevision"]}

    def list_versions(self, params):
        self.key(params)
        cursor = params.get("cursor")
        if cursor is not None and (not isinstance(cursor, str) or not re.fullmatch("[0-9]{1,19}", cursor) or not 1 <= int(cursor) <= 9223372036854775807):
            raise ValueError("PPTX 초안 목록의 다음 위치를 확인해주세요.")
        before = int(cursor) if cursor else None
        rows = self.workspace.db.execute("SELECT rowid,json_extract(data,'$.baseRevision'),json_extract(data,'$.draftRevision'),json_array_length(json_extract(data,'$.edits')),json_extract(data,'$.updatedAt'),json_extract(data,'$.unsaved'),json_array_length(json_extract(data,'$.slideOrder')),json_array_length(json_extract(data,'$.deletedSlides')) FROM workspace_objects WHERE kind='presentation_draft' AND json_extract(data,'$.attachmentId')=? AND (json_array_length(json_extract(data,'$.edits'))>0 OR json_array_length(json_extract(data,'$.slideOrder'))>0 OR json_array_length(json_extract(data,'$.deletedSlides'))>0) AND (? IS NULL OR rowid<?) ORDER BY rowid DESC LIMIT 21", (params["attachmentId"], before, before)).fetchall()
        items = []
        for row in rows[:20]:
            if not isinstance(row[1], str) or not re.fullmatch("[a-f0-9]{64}", row[1]) or type(row[2]) is not int or row[2] < 1 or type(row[3]) is not int or not 0 <= row[3] <= 1000 or type(row[4]) not in {int, float} or row[5] not in {0, 1} or row[6] is not None and (type(row[6]) is not int or not 0 <= row[6] <= 200):
                raise ValueError("보관 PPTX 초안 목록의 메타데이터를 확인할 수 없습니다. 기존 기록은 유지합니다.")
            if row[7] is not None and (type(row[7]) is not int or not 0 <= row[7] <= 199):
                raise ValueError("보관 초안의 삭제 슬라이드 수를 확인할 수 없습니다.")
            items.append({"baseRevision": row[1], "draftRevision": row[2], "count": row[3], "updatedAt": row[4], "unsaved": bool(row[5]), "hasOrder": bool(row[6]), "deletedCount": row[7] or 0})
        return {"items": items, "nextCursor": str(rows[19][0]) if len(rows) > 20 else None}
