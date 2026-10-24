import json
import os
import queue
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.core.paths import project_identity
from apps.core.secrets import redact_secrets
from apps.domains.orchestration.context import RoomContext
from apps.domains.orchestration.memory import ProjectMemory


class NoteBoundaryTests(unittest.TestCase):
    def test_redaction_keeps_existing_patterns_order_and_ordinary_text(self):
        samples = {
            "일반 작업 기록\n경로: src/main.py": "일반 작업 기록\n경로: src/main.py",
            "Bearer abcdefghijklmnop": "Bearer [마스킹]",
            "api_key=example-value password:example-pass": "api_key=[마스킹] password:[마스킹]",
            "sk-" + "x" * 20: "[마스킹]",
            "ctx7sk-" + "x" * 16: "[마스킹]",
            "ghp_" + "x" * 24: "[마스킹]",
        }
        for original, expected in samples.items():
            with self.subTest(original=original):
                self.assertEqual(redact_secrets(original), expected)

    def test_both_note_stores_preserve_identity_and_persist_the_same_redaction(self):
        with tempfile.TemporaryDirectory() as directory, sqlite3.connect(":memory:") as db:
            memory, context = ProjectMemory(db), RoomContext(db)
            root = Path(directory) / "subfolder" / ".."
            canonical = str(root.resolve())
            expected = canonical.casefold() if root.drive else canonical
            self.assertEqual(project_identity(root), expected)
            self.assertEqual(memory.project(root), expected)
            run = {"projectRoot": str(root), "id": "run"}
            self.assertEqual(context.identity(run), (expected, "run"))
            body = "진행 기록 api_key=example-value"
            memory.remember(root, "key", body, "test")
            context.write(run, "room", "key", "progress", body, "coordinator", "test")
            self.assertEqual(memory.search(root)[0]["body"], "진행 기록 api_key=[마스킹]")
            self.assertEqual(context.read(run, ["room"])["notes"][0]["body"], "진행 기록 api_key=[마스킹]")

    def test_relative_project_keys_keep_each_stores_legacy_case_rules(self):
        root = Path("Relative-Project")
        resolved = str(root.resolve())
        with sqlite3.connect(":memory:") as db:
            memory, context = ProjectMemory(db), RoomContext(db)
            self.assertEqual(memory.project(root), resolved.casefold() if root.drive else resolved)
            self.assertEqual(context.identity({"projectRoot": str(root), "id": "run"}),
                             (resolved.casefold() if root.resolve().drive else resolved, "run"))


class StdioBoundaryTests(unittest.TestCase):
    def test_entrypoint_preserves_ready_request_error_and_shutdown_contract(self):
        with tempfile.TemporaryDirectory() as directory:
            env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
            child = subprocess.Popen(
                [sys.executable, "-u", "-m", "apps.main", "--data-dir", directory],
                cwd=Path(__file__).resolve().parents[1], env=env,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8",
            )
            output = queue.Queue()

            def collect():
                for line in child.stdout:
                    output.put(json.loads(line))

            reader = threading.Thread(target=collect, daemon=True)
            reader.start()
            try:
                self.assertEqual(output.get(timeout=10), {"event": {"type": "runtime.ready", "protocolVersion": 1}})
                child.stdin.write(json.dumps({"id": 1, "method": "runtime.handshake", "params": {}}) + "\n")
                child.stdin.flush()
                response = output.get(timeout=10)
                self.assertEqual(response["id"], 1)
                self.assertTrue(response["result"]["ready"])
                self.assertEqual(response["result"]["runs"], [])
                child.stdin.write(json.dumps({"id": 2, "method": "run.get", "params": []}) + "\n")
                child.stdin.flush()
                self.assertEqual(output.get(timeout=10), {"id": 2, "error": {"message": "요청 params는 객체여야 합니다."}})
                child.stdin.write(json.dumps({"id": 0, "method": "runtime.shutdown", "params": {}}) + "\n")
                child.stdin.flush()
                child.wait(timeout=10)
                self.assertEqual(child.returncode, 0)
                self.assertEqual(child.stderr.read(), "")
            finally:
                if child.poll() is None:
                    child.kill()
                child.wait(timeout=10)
                reader.join(timeout=2)
                child.stdin.close(); child.stdout.close(); child.stderr.close()


if __name__ == "__main__":
    unittest.main()
