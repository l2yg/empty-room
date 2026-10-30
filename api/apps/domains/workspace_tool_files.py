import hashlib
import json
import re
import time


class WorkspaceToolFiles:
    def __init__(self, workspace):
        self.workspace = workspace

    def record(self, params):
        w = self.workspace
        item = w.get("message", w.text(params.get("id"), "실행 기록 ID", 240))
        w.get("conversation", item["conversationId"])
        if item.get("kind") != "tool" or item.get("details", {}).get("type") != "fileChange":
            raise ValueError("파일 변경 실행 기록을 선택해주세요.")
        return item

    def save(self, params):
        w = self.workspace
        files = params.get("files")
        if not isinstance(files, list) or len(files) > 10000 or any(not isinstance(file, dict) or set(file) != {"path", "kind"} or not isinstance(file["path"], str) or not 1 <= len(file["path"]) <= 4096 or not isinstance(file["kind"], str) or not 1 <= len(file["kind"]) <= 40 for file in files):
            raise ValueError("전체 파일 목록의 형식·경로·개수 한도를 확인해주세요.")
        serialized = json.dumps(files, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(serialized) > 16 * 1024 * 1024:
            raise ValueError("전체 파일 목록 보관은 16MiB까지 지원합니다.")
        revision = hashlib.sha256(serialized).hexdigest()
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            source = self.record(params)
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='tool_file_manifest' AND id=?", (source["id"],)).fetchone()
            if row:
                existing = json.loads(row[0])
                if existing.get("conversationId") != source["conversationId"] or existing.get("senderId") != source["senderId"] or existing.get("revision") != revision or existing.get("files") != files:
                    raise ValueError("기존 실행 기록의 전체 파일 목록은 다른 내용으로 덮어쓰지 않습니다.")
            else:
                item = {"id": source["id"], "conversationId": source["conversationId"], "senderId": source["senderId"], "revision": revision, "files": files, "createdAt": time.time()}
                w.put("tool_file_manifest", item)
            details = source["details"]
            details.update(fileListAvailable=True, fileListRevision=revision, fileListTotal=len(files))
            details.pop("fileListError", None)
            if len(json.dumps(details, ensure_ascii=False)) > 32000:
                raise ValueError("전체 파일 목록 표시가 합쳐진 실행 기록의 크기를 확인해주세요.")
            w.put("message", source)
        w.publish("message", source)
        return {"revision": revision, "count": len(files)}

    def read(self, params):
        w = self.workspace
        source = self.record(params)
        header = w.db.execute("SELECT json_extract(data,'$.id'),json_extract(data,'$.conversationId'),json_extract(data,'$.senderId'),json_extract(data,'$.revision'),json_type(data,'$.files'),json_array_length(data,'$.files'),length(CAST(data AS BLOB)) FROM workspace_objects WHERE kind='tool_file_manifest' AND id=?", (source["id"],)).fetchone()
        if not header or header[0] != source["id"] or header[1] != source["conversationId"] or header[2] != source["senderId"] or not isinstance(header[3], str) or not re.fullmatch("[a-f0-9]{64}", header[3]) or header[4] != "array" or type(header[5]) is not int or not 0 <= header[5] <= 10000 or header[6] > 18 * 1024 * 1024 or params.get("revision", header[3]) != header[3]:
            raise ValueError("전체 파일 목록의 연결과 버전을 다시 확인해주세요.")
        offset = params.get("offset", 0)
        if type(offset) is not int or not 0 <= offset <= header[5]:
            raise ValueError("전체 파일 목록의 조회 위치를 확인해주세요.")
        end = min(offset + 50, header[5])
        rows = w.db.execute("SELECT entry.key,entry.type,entry.value FROM workspace_objects AS source,json_each(source.data,'$.files') AS entry WHERE source.kind='tool_file_manifest' AND source.id=? AND json_extract(source.data,'$.revision')=? AND json_extract(source.data,'$.conversationId')=? AND json_extract(source.data,'$.senderId')=? AND entry.key>=? AND entry.key<? ORDER BY entry.key LIMIT 50", (source["id"], header[3], source["conversationId"], source["senderId"], offset, end)).fetchall()
        if len(rows) != end - offset:
            raise ValueError("조회 중 전체 파일 목록이 변경됐거나 손상됐습니다. 다시 열어주세요.")
        files = []
        for position, row in enumerate(rows, offset):
            if row[0] != position or row[1] != "object":
                raise ValueError("전체 파일 목록의 항목 순서를 확인할 수 없습니다.")
            file = json.loads(row[2])
            if set(file) != {"path", "kind"} or not isinstance(file["path"], str) or not 1 <= len(file["path"]) <= 4096 or not isinstance(file["kind"], str) or not 1 <= len(file["kind"]) <= 40:
                raise ValueError("보관된 파일 목록 항목의 형식을 확인할 수 없습니다.")
            files.append(file)
        return {"id": source["id"], "revision": header[3], "files": files, "total": header[5], "nextOffset": end if end < header[5] else None}
