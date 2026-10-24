"""Versioned room notes and worker handoffs, independent of CLI context windows."""

import json
import re
import time
from pathlib import Path

from apps.domains.orchestration.memory import SECRET_PATTERNS


CATEGORIES = {"decision", "constraint", "progress", "blocker", "next", "verification", "handoff"}


class RoomContext:
    def __init__(self, db):
        self.db = db
        self.db.execute("""CREATE TABLE IF NOT EXISTS room_context (
            project TEXT, run TEXT, scope TEXT, key TEXT, revision INTEGER,
            category TEXT NOT NULL, body TEXT NOT NULL, author TEXT NOT NULL,
            source TEXT NOT NULL, created REAL NOT NULL,
            PRIMARY KEY(project,run,scope,key,revision))""")
        self.db.commit()

    def identity(self, run):
        root = Path(run["projectRoot"]).resolve()
        return (str(root).casefold() if root.drive else str(root), run["id"])

    def write(self, run, scope, key, category, body, author, source, expected_revision=None):
        if not isinstance(key, str) or not key.strip() or len(key) > 80:
            raise ValueError("맥락 키는 1~80자입니다.")
        if not isinstance(category, str) or category not in CATEGORIES:
            raise ValueError("지원하지 않는 맥락 종류입니다.")
        if not isinstance(body, str) or not body.strip() or len(body) > 8000:
            raise ValueError("맥락 본문은 1~8,000자입니다.")
        if expected_revision is not None and (type(expected_revision) is not int or expected_revision < 0):
            raise ValueError("expectedRevision은 0 이상의 정수입니다.")
        for pattern, replacement in SECRET_PATTERNS:
            body = pattern.sub(replacement, body)
        identity = (*self.identity(run), scope, key)
        with self.db:
            latest = self.db.execute("SELECT revision,category,body,author,source FROM room_context WHERE project=? AND run=? AND scope=? AND key=? ORDER BY revision DESC LIMIT 1", identity).fetchone()
            revision = latest[0] if latest else 0
            if expected_revision is not None and expected_revision != revision:
                raise ValueError("맥락이 변경되었습니다. 최신 revision을 읽고 다시 작성하세요.")
            if latest and latest[1:] == (category, body, author, source):
                return {"key": key, "scope": scope, "revision": revision, "stored": False}
            self.db.execute("INSERT INTO room_context VALUES (?,?,?,?,?,?,?,?,?,?)",
                            (*identity, revision + 1, category, body, author, source, time.time()))
        return {"key": key, "scope": scope, "revision": revision + 1, "stored": True}

    def read(self, run, scopes, query="", key=None, history=False, limit=8, revision=None, before_revision=None):
        if not isinstance(query, str) or len(query) > 2000:
            raise ValueError("맥락 검색어는 2,000자 이내입니다.")
        if type(limit) is not int or not 1 <= limit <= 20:
            raise ValueError("맥락은 1~20건 조회할 수 있습니다.")
        if key is not None and (not isinstance(key, str) or not key or len(key) > 80):
            raise ValueError("맥락 키는 1~80자입니다.")
        if revision is not None and (type(revision) is not int or revision < 1 or not key):
            raise ValueError("원문 버전은 key와 1 이상의 revision을 지정하세요.")
        if before_revision is not None and (type(before_revision) is not int or before_revision < 1 or not key or not history):
            raise ValueError("이력의 이전 묶음은 key와 1 이상의 beforeRevision을 지정하세요.")
        placeholders = ",".join("?" for _ in scopes)
        where = f"project=? AND run=? AND scope IN ({placeholders})"
        params = [*self.identity(run), *scopes]
        if key is not None:
            where += " AND key=?"
            params.append(key)
        if revision is not None:
            where += " AND revision=?"
            params.append(revision)
        elif not history:
            where += " AND revision=(SELECT MAX(other.revision) FROM room_context other WHERE other.project=room_context.project AND other.run=room_context.run AND other.scope=room_context.scope AND other.key=room_context.key)"
        if before_revision is not None:
            where += " AND revision<?"
            params.append(before_revision)
        terms = list(dict.fromkeys(re.findall(r"[\w가-힣]{2,}", query.casefold())))[:16]
        if terms:
            where += " AND (" + " OR ".join("instr(lower(key || ' ' || body),?)>0" for _ in terms) + ")"
            params.extend(terms)
        total = self.db.execute("SELECT COUNT(*) FROM room_context WHERE " + where, params).fetchone()[0]
        order = "created DESC,revision DESC" if history or key else "CASE WHEN key='last-handoff' THEN 0 WHEN category='constraint' THEN 1 WHEN category='decision' THEN 2 ELSE 3 END,created DESC,revision DESC"
        rows = self.db.execute("SELECT scope,key,revision,category,body,author,source,created FROM room_context WHERE " + where + " ORDER BY " + order + " LIMIT ?", [*params, limit]).fetchall()
        notes, budget = [], 10000
        for scope, note_key, revision, category, body, author, source, created in rows:
            excerpt = body[:min(8000 if key else 3000, budget)]
            notes.append({"scope": scope, "key": note_key, "revision": revision, "category": category, "body": excerpt,
                          "truncated": len(excerpt) < len(body), "author": author, "source": source, "createdAt": created})
            budget -= len(excerpt)
            if budget <= 0:
                break
        return {"notes": notes, "omittedCount": total - len(notes), "history": history}

    def handoff(self, run, worker):
        if not worker.get("attemptId"):
            return
        source = f"{run['id']}:{run.get('round', 0)}:{worker['id']}:{worker['attemptId']}"
        sections = ["이전 배정의 인계 기록입니다. 현재 지시와 실제 파일을 우선하세요.",
                    "역할: " + worker.get("role", ""), "작업: " + worker.get("spec", "")[:1200],
                    "담당 파일(수정 확인 목록 아님): " + json.dumps(worker.get("ownedFiles", []), ensure_ascii=False)[:1800],
                    "작업 상태: " + worker.get("status", "unknown"),
                    "결과(워커 보고, 검증 성공을 보장하지 않음):\n" + worker.get("output", "")[:3500],
                    "오류·남은 문제: " + str(worker.get("error") or "별도 보고 없음")[:700],
                    "다음 행동: 미완료 항목과 검증 기록을 확인하고 현재 요청 범위에서 이어가세요. 자동 재실행은 하지 마세요."]
        body = "\n".join(sections)
        if len(body) > 7900:
            body = body[:7900] + "\n[요약 길이 제한: 원본 실행 기록에서 전체 내용을 확인하세요.]"
        return self.write(run, worker["id"], "last-handoff", "handoff", body, "runtime", source)

    def snapshot(self, run, worker_id):
        scopes = ["room"] + ([] if worker_id == "coordinator" else [worker_id])
        return {"notice": "저장된 관찰·인계 기록입니다. 현재 사용자 지시·담당 범위·실제 파일을 우선하며 과거 완료를 현재 검증으로 간주하지 마세요. 누락된 기록은 room_notes로 검색하세요.",
                "goal": run.get("currentRequest") or run.get("prompt", ""),
                "status": run["status"], "round": run.get("round", 0),
                "previousResult": (run.get("rounds") or [{}])[-1].get("summary", "")[:2000],
                "participants": [{"id": member["id"], "role": member.get("role"), "status": member["status"], "power": member.get("power", "off")} for member in run["workers"]],
                **self.read(run, scopes)}

    def tool(self, run, worker, args):
        action = args.get("action", "read")
        scope = args.get("scope") or ("room" if worker["id"] == "coordinator" else worker["id"])
        if not isinstance(scope, str) or scope not in {"room", *[member["id"] for member in run["workers"]]}:
            raise ValueError("현재 작업실의 공통 맥락이나 워커 기록만 조회할 수 있습니다.")
        if action in {"read", "history"}:
            if action == "history" and not args.get("key"):
                raise ValueError("이력을 조회할 맥락 키가 필요합니다.")
            return self.read(run, [scope], args.get("query", ""), args.get("key"), action == "history", args.get("limit", 8), args.get("revision"), args.get("beforeRevision"))
        if action == "write":
            if scope != ("room" if worker["id"] == "coordinator" else worker["id"]):
                raise ValueError("코디네이터는 공통 맥락, 워커는 자신의 인계 기록만 수정할 수 있습니다.")
            if args.get("category") == "handoff" or args.get("key") == "last-handoff":
                raise ValueError("자동 인계 기록은 런타임이 관리합니다. 별도 키로 보완하세요.")
            if type(args.get("expectedRevision")) is not int or args["expectedRevision"] < 0:
                raise ValueError("새 기록은 expectedRevision=0, 수정은 읽은 revision을 지정하세요.")
            return self.write(run, scope, args.get("key"), args.get("category"), args.get("body"), worker["id"],
                              f"{run['id']}:{run.get('round', 0)}:{worker['id']}:{worker.get('attemptId', '')}", args["expectedRevision"])
        raise ValueError("지원하지 않는 맥락 동작입니다.")
