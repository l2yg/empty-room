import hashlib
import json
import math
import re
import time


class WorkspaceSpeechDrafts:
    def __init__(self, workspace):
        self.workspace = workspace

    def key(self, params):
        conversation = self.workspace.get("conversation", params.get("conversationId"))
        fingerprint, culture = params.get("fingerprint"), params.get("culture")
        if not isinstance(fingerprint, str) or not re.fullmatch("[a-f0-9]{64}", fingerprint) or not isinstance(culture, str) or not re.fullmatch("[A-Za-z0-9-]{2,40}", culture):
            raise ValueError("전사 원본 해시와 언어를 확인해주세요.")
        identity = hashlib.sha256(json.dumps([conversation["id"], fingerprint, culture]).encode()).hexdigest()
        return conversation, identity

    def read(self, params):
        conversation, identity = self.key(params)
        row = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='speech_draft' AND id=?", (identity,)).fetchone()
        return json.loads(row[0]) if row else {"id": identity, "conversationId": conversation["id"], "fingerprint": params["fingerprint"], "culture": params["culture"], "revision": 0, "parts": []}

    def save(self, params):
        if set(params) != {"conversationId", "fingerprint", "culture", "expectedRevision", "duration", "name", "parts"}:
            raise ValueError("전사 구간과 보관 버전을 확인해주세요.")
        duration, parts, name, expected = params["duration"], params["parts"], params["name"], params["expectedRevision"]
        if type(duration) not in {int, float} or not math.isfinite(duration) or not 0 < duration <= 3600 or not isinstance(parts, list) or len(parts) > math.ceil(duration / 120) or any(not isinstance(part, str) for part in parts) or len("\n".join(parts)) > 20000 or not isinstance(name, str) or not 1 <= len(name) <= 500 or type(expected) is not int or not 0 <= expected < 9007199254740991:
            raise ValueError("전사 구간은 최대 1시간·20,000자이며 올바른 파일 이름과 보관 버전이 필요합니다.")
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            conversation, identity = self.key(params)
            if conversation["archived"]:
                raise ValueError("보관된 대화에는 전사 결과를 저장할 수 없습니다.")
            current = self.read(params)
            same = current.get("duration") == duration and current.get("name") == name and current["parts"] == parts and (parts or "reviewText" not in current)
            if same:
                return current
            if current["revision"] != expected:
                raise ValueError("보관 전사 결과가 다른 창에서 변경됐습니다. 현재 결과는 유지합니다.")
            if parts and not current["parts"] and w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='speech_draft' AND json_extract(data,'$.conversationId')=? AND json_array_length(data,'$.parts')>0", (conversation["id"],)).fetchone()[0] >= 20:
                raise ValueError("대화당 보관 전사는 최대 20개입니다. 보관 결과에서 불필요한 항목을 지워주세요.")
            if not current["revision"] and w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='speech_draft'").fetchone()[0] >= 1000:
                raise ValueError("전사 복구 기록의 전체 1,000개 한도에 도달했습니다. 기존 결과는 유지합니다.")
            item = {**current, "revision": current["revision"] + 1, "duration": duration, "name": name, "parts": parts, "updatedAt": time.time()}
            if not parts:
                item.pop("reviewText", None)
                item.pop("reviewUpdatedAt", None)
            w.put("speech_draft", item)
        return item

    def review(self, params):
        if set(params) != {"conversationId", "fingerprint", "culture", "expectedRevision", "text"}:
            raise ValueError("전사 편집본과 보관 버전만 지정해주세요.")
        text, expected = params["text"], params["expectedRevision"]
        if not isinstance(text, str) or len(text) > 20000 or type(expected) is not int or not 0 <= expected < 9007199254740991:
            raise ValueError("전사 편집본은 최대 20,000자이며 올바른 보관 버전이 필요합니다.")
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            conversation, _ = self.key(params)
            if conversation["archived"]:
                raise ValueError("보관된 대화에는 전사 편집본을 저장할 수 없습니다.")
            current = self.read(params)
            if not current["parts"]:
                raise ValueError("완료 구간이 보관된 전사 결과를 먼저 불러와주세요.")
            if current.get("reviewText") == text:
                return current
            if current["revision"] != expected:
                raise ValueError("보관 전사 결과가 다른 창에서 변경됐습니다. 현재 편집 내용은 유지합니다.")
            item = {**current, "revision": current["revision"] + 1, "reviewText": text, "reviewUpdatedAt": time.time(), "updatedAt": time.time()}
            w.put("speech_draft", item)
        return item

    def list(self, conversation_id):
        self.workspace.get("conversation", conversation_id)
        rows = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='speech_draft' AND json_extract(data,'$.conversationId')=? AND json_array_length(data,'$.parts')>0 ORDER BY json_extract(data,'$.updatedAt') DESC,rowid DESC LIMIT 20", (conversation_id,)).fetchall()
        return [json.loads(row[0]) for row in rows]

    def discard(self, params):
        if set(params) != {"conversationId", "fingerprint", "culture", "expectedRevision"}:
            raise ValueError("지울 전사 결과와 보관 버전만 지정해주세요.")
        current = self.read(params)
        if not current["revision"]:
            return current
        return self.save({**params, "duration": current["duration"], "name": current["name"], "parts": []})
