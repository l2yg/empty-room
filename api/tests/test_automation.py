import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.core.storage import Storage
from apps.domains.orchestration.automation import load_config, route_workers, workflow_for
from apps.domains.orchestration.memory import ProjectMemory


class AutomationTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.storage = Storage(self.root / "runtime")
        self.addCleanup(self.storage.close)
        self.memory = ProjectMemory(self.storage.db)

    def test_project_isolation_and_reopen(self):
        self.memory.remember(self.root, "decision", "로그인 세션 재개", "run-1")
        self.assertEqual(self.memory.search(self.root / "other", "로그인"), [])
        storage = Storage(self.root / "runtime")
        try:
            memories = ProjectMemory(storage.db).search(self.root, "로그인")
            self.assertEqual(memories[0]["source"], "run-1")
            self.assertTrue(self.memory.forget(self.root, "decision")["deleted"])
            self.assertEqual(self.memory.search(self.root, "로그인"), [])
        finally:
            storage.close()

    def test_memory_excerpt_budget(self):
        for index in range(10):
            self.memory.remember(self.root, str(index), "공통 자료 " + "가" * 7900, "run")
        hits = self.memory.search(self.root, "공통", 10)
        self.assertLessEqual(sum(len(item["body"]) for item in hits), 12000)
        self.assertTrue(all(item["truncated"] for item in hits))

    def test_common_credentials_are_masked_before_storage(self):
        self.memory.remember(self.root, "credentials", "Authorization: Bearer example-secret-token\npassword=example-password", "run")
        body = self.memory.search(self.root)[0]["body"]
        self.assertNotIn("example-secret-token", body)
        self.assertNotIn("example-password", body)
        self.assertIn("[마스킹]", body)

    def test_auto_routing_preserves_configured_providers_and_manual_choice(self):
        specs = [{"role": "구현", "spec": "기능 구현", "kind": "implementation"}] * 3
        configs = [{"mode": "auto", "provider": "codex"}, {"mode": "auto", "provider": "codex"}, {"mode": "manual", "provider": "claude", "model": "chosen"}]
        routed = route_workers(specs, configs, ["codex", "claude"], {}, self.memory, self.root)
        self.assertEqual(routed[0]["provider"], "codex")
        self.assertEqual(routed[1]["provider"], "codex")
        self.assertEqual(routed[2], configs[2])
        self.assertNotIn("routing", configs[0])

    def test_feedback_is_idempotent_and_scoped_to_project(self):
        run = {"id": "run", "projectRoot": str(self.root), "status": "completed", "prompt": "구현", "summary": "완료", "workers": [{"id": "one", "attemptId": "attempt", "routing": {"profile": "implementation"}, "provider": "claude", "status": "completed", "startedAt": 10, "finishedAt": 20}]}
        self.memory.finish(run)
        self.memory.finish(run)
        self.assertEqual(self.memory.scores(self.root, "implementation")["claude"]["samples"], 1)
        self.assertEqual(self.memory.scores(self.root / "other", "implementation"), {})
        routed = route_workers([{"spec": "기능 구현"}], [{"mode": "auto", "provider": "codex"}], ["codex", "claude"], {}, self.memory, self.root)
        self.assertEqual(routed[0]["provider"], "codex")

    def test_config_and_workflow_validation(self):
        self.assertTrue(load_config(self.root)["memory"])
        self.assertEqual(workflow_for("버그 원인 수정"), "debug")
        (self.root / ".empty-room.json").write_text(json.dumps({"automation": {"perProviderLimit": 0}}), encoding="utf-8")
        with self.assertRaises(ValueError):
            load_config(self.root)
