import hashlib
import json
import re
import time
from apps.domains.workspace_spreadsheets import WorkspaceSpreadsheets


class WorkspaceSpreadsheetDrafts:
    def __init__(self, workspace):
        self.workspace = workspace

    def key(self, params):
        attachment, revision = params.get("attachmentId"), params.get("revision")
        if not isinstance(attachment, str) or not attachment or len(attachment) > 512 or not isinstance(revision, str) or not re.fullmatch("[a-f0-9]{64}", revision):
            raise ValueError("초안의 첨부와 원본 버전을 확인해주세요.")
        return hashlib.sha256((attachment + ":" + revision).encode("utf-8")).hexdigest()

    def read(self, params):
        identity = self.key(params)
        row = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='spreadsheet_draft' AND id=?", (identity,)).fetchone()
        item = json.loads(row[0]) if row else None
        if item:
            if item.get("id") != identity or item.get("attachmentId") != params["attachmentId"] or item.get("baseRevision") != params["revision"] or type(item.get("draftRevision")) is not int or item["draftRevision"] < 1 or type(item.get("unsaved")) is not bool or not isinstance(item.get("view"), dict):
                raise ValueError("보관된 초안 메타데이터를 확인할 수 없습니다. 기존 기록은 유지합니다.")
            WorkspaceSpreadsheets.draft_groups(item["edits"])
        others = self.workspace.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='spreadsheet_draft' AND json_extract(data,'$.attachmentId')=? AND id<>? AND json_array_length(json_extract(data,'$.edits'))>0", (params["attachmentId"], identity)).fetchone()[0]
        return {"draft": item, "otherVersions": others}

    def save(self, params):
        identity = self.key(params)
        expected = params.get("expectedRevision")
        if type(expected) is not int or expected < 0 or type(params.get("unsaved")) is not bool:
            raise ValueError("초안 저장 버전을 확인해주세요.")
        WorkspaceSpreadsheets.draft_groups(params.get("edits"))
        view = params.get("view")
        if not isinstance(view, dict) or set(view) != {"sheet", "startRow", "startColumn"} or not isinstance(view["sheet"], str) or not view["sheet"] or len(view["sheet"]) > 200 or type(view["startRow"]) is not int or not 1 <= view["startRow"] <= 1048576 or type(view["startColumn"]) is not int or not 1 <= view["startColumn"] <= 16384:
            raise ValueError("초안의 표시 구간을 확인해주세요.")
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='spreadsheet_draft' AND id=?", (identity,)).fetchone()
            current = json.loads(row[0]) if row else None
            if (current["draftRevision"] if current else 0) != expected:
                raise ValueError("다른 미리보기에서 초안이 변경됐습니다. 현재 편집을 유지합니다. 미리보기를 다시 열어 저장된 초안을 확인해주세요.")
            item = {"id": identity, "attachmentId": params["attachmentId"], "baseRevision": params["revision"], "draftRevision": expected + 1, "edits": params["edits"], "unsaved": params["unsaved"], "view": view, "updatedAt": time.time()}
            w.put("spreadsheet_draft", item)
        return {"draftRevision": item["draftRevision"]}

    def list_versions(self, params):
        self.key(params)
        cursor = params.get("cursor")
        if cursor is not None and (not isinstance(cursor, str) or not re.fullmatch("[0-9]{1,19}", cursor) or not 1 <= int(cursor) <= 9223372036854775807):
            raise ValueError("초안 목록의 다음 위치를 확인해주세요.")
        before = int(cursor) if cursor else None
        rows = self.workspace.db.execute("SELECT rowid,json_extract(data,'$.baseRevision'),json_extract(data,'$.draftRevision'),json_array_length(json_extract(data,'$.edits')),json_extract(data,'$.updatedAt'),json_extract(data,'$.unsaved') FROM workspace_objects WHERE kind='spreadsheet_draft' AND json_extract(data,'$.attachmentId')=? AND json_array_length(json_extract(data,'$.edits'))>0 AND (? IS NULL OR rowid<?) ORDER BY rowid DESC LIMIT 21", (params["attachmentId"], before, before)).fetchall()
        items = []
        for row in rows[:20]:
            if not isinstance(row[1], str) or not re.fullmatch("[a-f0-9]{64}", row[1]) or type(row[2]) is not int or row[2] < 1 or type(row[3]) is not int or not 1 <= row[3] <= 5000:
                raise ValueError("보관 초안 목록의 메타데이터를 확인할 수 없습니다. 기존 기록은 유지합니다.")
            items.append({"baseRevision": row[1], "draftRevision": row[2], "count": row[3], "updatedAt": row[4], "unsaved": bool(row[5])})
        return {"items": items, "nextCursor": str(rows[19][0]) if len(rows) > 20 else None}
