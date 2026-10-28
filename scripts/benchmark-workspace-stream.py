"""Measure app response persistence locally; no model or network calls."""
import argparse
import json
import sqlite3
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

from apps.domains.workspace import AgentWorkspace


def measure(history, updates):
    db = sqlite3.connect(":memory:")
    try:
        workspace = AgentWorkspace(db, lambda event: None)
        agent = workspace.agent_save({"name": "측정"})
        chat = workspace.conversation_create({"members": [agent["id"]]})
        with db:
            for index in range(history):
                workspace.put("message", {"id": "history:" + str(index), "conversationId": chat["id"], "senderId": agent["id"], "body": "과거 응답 " * 80, "status": "completed", "createdAt": index})
        params = {"id": "stream", "conversationId": chat["id"], "senderId": agent["id"], "body": "", "status": "running"}
        workspace.runtime_message(params)
        samples = []
        for index in range(updates):
            params["body"] += "응답 조각 "
            started = time.perf_counter()
            workspace.runtime_message(params)
            samples.append((time.perf_counter() - started) * 1000)
        samples.sort()
        return {"history": history, "updates": updates, "medianMs": round(statistics.median(samples), 4), "p95Ms": round(samples[min(len(samples)-1, int(len(samples)*.95))], 4)}
    finally:
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--history", type=int, nargs="+", default=[0, 1000, 5000])
    parser.add_argument("--updates", type=int, default=100)
    args = parser.parse_args()
    if not 1 <= args.updates <= 10000 or any(not 0 <= count <= 100000 for count in args.history):
        parser.error("history must be 0..100000 and updates 1..10000")
    print(json.dumps({"scope": "in-memory SQLite response persistence, not end-to-end or MCP comparison", "results": [measure(count, args.updates) for count in args.history]}))
