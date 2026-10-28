import re
import time

from apps.core.paths import project_identity
from apps.core.secrets import redact_secrets


class ProjectMemory:
    def __init__(self, db):
        self.db = db
        self.db.execute("CREATE TABLE IF NOT EXISTS memories (project TEXT, key TEXT, body TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, updated REAL NOT NULL, PRIMARY KEY(project,key))")
        self.db.execute("CREATE TABLE IF NOT EXISTS routing_outcomes (project TEXT, run TEXT, round INTEGER, worker TEXT, attempt TEXT, profile TEXT, provider TEXT, success INTEGER, seconds REAL, PRIMARY KEY(project,run,round,worker,attempt))")
        self.db.commit()

    def project(self, root):
        return project_identity(root)

    def remember(self, root, key, body, source, kind="note"):
        if not isinstance(key, str) or not key.strip() or len(key) > 160:
            raise ValueError("메모리 키는 1~160자입니다.")
        if not isinstance(body, str) or not body.strip() or len(body) > 8000:
            raise ValueError("메모리는 1~8,000자입니다.")
        if kind not in {"note", "accepted", "failure"}:
            raise ValueError("지원하지 않는 메모리 종류입니다.")
        body = redact_secrets(body)
        with self.db:
            self.db.execute("INSERT INTO memories VALUES (?,?,?,?,?,?) ON CONFLICT(project,key) DO UPDATE SET body=excluded.body,kind=excluded.kind,source=excluded.source,updated=excluded.updated",
                            (self.project(root), key, body, kind, source, time.time()))
        return {"key": key, "stored": True}

    def search(self, root, query="", limit=5):
        if not isinstance(query, str) or len(query) > 24000:
            raise ValueError("메모리 검색어는 24,000자 이내입니다.")
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 10:
            raise ValueError("메모리는 1~10건 조회할 수 있습니다.")
        terms = list(dict.fromkeys(re.findall(r"[\w가-힣]{2,}", query.casefold())))[:24]
        parameters = [self.project(root)]
        where = "project=?"
        if terms:
            where += " AND (" + " OR ".join("(lower(key) LIKE ? ESCAPE '\\' OR lower(body) LIKE ? ESCAPE '\\')" for _ in terms) + ")"
            for term in terms:
                pattern = "%" + term.replace("\\", "\\\\").replace("_", "\\_").replace("%", "\\%") + "%"
                parameters.extend([pattern, pattern])
        rows = self.db.execute("SELECT key,body,kind,source,updated FROM memories WHERE " + where + " ORDER BY updated DESC LIMIT 100", parameters).fetchall()
        rows.sort(key=lambda row: (sum(term in (row[0] + " " + row[1]).casefold() for term in terms), row[4]), reverse=True)
        result, budget = [], 12000
        for key, body, kind, source, updated in rows[:limit]:
            excerpt = body[:min(3000, budget)]
            result.append({"key": key, "body": excerpt, "truncated": len(excerpt) < len(body), "kind": kind, "source": source, "updatedAt": updated})
            budget -= len(excerpt)
            if budget <= 0:
                break
        return result

    def read(self, root, key):
        if not isinstance(key, str) or not key.strip() or len(key) > 160:
            raise ValueError("읽을 메모리 키를 확인해주세요.")
        row = self.db.execute("SELECT key,body,kind,source,updated FROM memories WHERE project=? AND key=?", (self.project(root), key)).fetchone()
        if not row:
            raise ValueError("메모를 찾을 수 없습니다.")
        return {"key": row[0], "body": redact_secrets(row[1]), "kind": row[2], "source": row[3], "updatedAt": row[4], "truncated": False}

    def forget(self, root, key):
        if not isinstance(key, str) or not key:
            raise ValueError("삭제할 메모리 키가 필요합니다.")
        with self.db:
            cursor = self.db.execute("DELETE FROM memories WHERE project=? AND key=?", (self.project(root), key))
        return {"key": key, "deleted": cursor.rowcount > 0}

    def scores(self, root, profile):
        rows = self.db.execute("SELECT provider,COUNT(*),SUM(success),AVG(seconds) FROM routing_outcomes WHERE project=? AND profile=? GROUP BY provider", (self.project(root), profile)).fetchall()
        return {provider: {"samples": count, "successRate": (success + 1) / (count + 2), "seconds": seconds} for provider, count, success, seconds in rows}

    def finish(self, run):
        if run.get("demo") or not run.get("automation", {}).get("memory", True):
            return
        if run["status"] not in {"completed", "failed"}:
            return
        source = run["id"] + ":" + str(run.get("round", 0))
        summary = run.get("summary") or run.get("error")
        if summary:
            body = "요청: " + (run.get("currentRequest") or run["prompt"])[:2000] + "\n결과: " + summary[:5500]
            self.remember(run["projectRoot"], "run:" + source, body, source, "accepted" if run["status"] == "completed" else "failure")
        with self.db:
            for worker in run.get("workers", []):
                route = worker.get("routing")
                if not route or worker.get("power", "on") != "on" or not worker.get("attemptId") or worker.get("status") not in {"completed", "failed", "blocked"}:
                    continue
                seconds = max(0, worker.get("finishedAt", time.time()) - worker.get("startedAt", time.time()))
                success = int(run["status"] == "completed" and worker["status"] == "completed")
                self.db.execute("INSERT OR IGNORE INTO routing_outcomes VALUES (?,?,?,?,?,?,?,?,?)", (self.project(run["projectRoot"]), run["id"], run.get("round", 0), worker["id"], worker["attemptId"], route["profile"], worker["provider"], success, seconds))
