import hashlib
import json
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace_verifications import WorkspaceVerifications


class WorkspaceVerificationFileTests(unittest.TestCase):
    def source(self, identity="a", size=256 * 1024 * 1024):
        return {"type": "project_file", "path": identity + ".bin", "identity": identity * 64, "sha256": "c" * 64, "size": size, "capturedAt": time.time()}

    def test_large_file_and_bundle_metadata_preserve_exact_size_and_hash_contract(self):
        files = [self.source("a"), self.source("b")]
        for item in files:
            WorkspaceVerifications.validate_files(item)
        identities = [item["identity"] for item in files]
        versions = [[item["identity"], item["sha256"], item["size"]] for item in files]
        bundle = {"type": "project_files", "path": "검증 묶음", "identity": hashlib.sha256(json.dumps(identities, separators=(",", ":")).encode()).hexdigest(), "sha256": hashlib.sha256(json.dumps(versions, separators=(",", ":")).encode()).hexdigest(), "size": sum(item["size"] for item in files), "capturedAt": time.time(), "files": files}
        WorkspaceVerifications.validate_files(bundle)
        with self.assertRaises(ValueError):
            WorkspaceVerifications.validate_files({**bundle, "size": bundle["size"] + 1})

    def test_file_size_must_be_a_nonnegative_exact_javascript_integer(self):
        WorkspaceVerifications.validate_files(self.source(size=9007199254740991))
        for size in (-1, True, 1.5, "1", 9007199254740992):
            with self.subTest(size=size), self.assertRaises(ValueError):
                WorkspaceVerifications.validate_files(self.source(size=size))

    def bundle(self, count):
        files = [{**self.source(), "identity": f"{index:064x}", "path": str(index) + ".bin", "size": 1} for index in range(count)]
        identity = hashlib.sha256(json.dumps([item["identity"] for item in files], separators=(",", ":")).encode()).hexdigest()
        sha256 = hashlib.sha256(json.dumps([[item["identity"], item["sha256"], item["size"]] for item in files], separators=(",", ":")).encode()).hexdigest()
        return {"type": "project_files", "path": "묶음", "identity": identity, "sha256": sha256, "size": count, "capturedAt": time.time(), "files": files}

    def test_one_hundred_files_and_documents_share_a_stable_mixed_bundle(self):
        files = self.bundle(100)
        WorkspaceVerifications.validate_files(files)
        with self.assertRaises(ValueError):
            WorkspaceVerifications.validate_files(self.bundle(101))
        verification = WorkspaceVerifications(None)
        identities = [str(index) for index in range(100)]

        def document(identity, conversation):
            return {"type": "document", "documentId": identity, "documentRevision": 1, "identity": hashlib.sha256(identity.encode()).hexdigest(), "sha256": "c" * 64, "size": 1, "capturedAt": time.time()}

        with patch.object(verification, "document_source", side_effect=document):
            first = verification.source_set(identities, "conversation", files)
            second = verification.source_set(list(reversed(identities)), "conversation", files)
            self.assertEqual(len(first["items"]), 200)
            self.assertEqual(first["size"], 200)
            self.assertEqual(first["identity"], second["identity"])
            self.assertEqual(first["sha256"], second["sha256"])
            for invalid in (identities + ["overflow"], ["same", "same"], []):
                with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                    verification.source_set(invalid, "conversation")
            with self.assertRaisesRegex(ValueError, "전체 크기"):
                verification.source_set(["one"], "conversation", self.source(size=9007199254740991))
