import json
import hashlib
import sqlite3
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from apps.domains.workspace import AgentWorkspace


class WorkspaceTeamSecurityTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.events = []
        self.w = AgentWorkspace(self.db, self.events.append)
        self.agent = self.w.agent_save({"name": "담당", "projectRoot": "C:/private", "requestPermissions": True, "shellTools": False})
        self.chat = self.w.conversation_create({"members": [self.agent["id"]]})
        self.document = self.w.documents.save({"conversationId": self.chat["id"], "title": "기준 문서", "body": "원본"})
        self.team = self.w.teams.save({"name": "팀"})
        self.member, self.token = self.create_member("member")

    def tearDown(self):
        self.db.close()

    def create_member(self, role, team=None):
        team = team or self.team
        member = self.w.teams.member_save({"teamId": team["id"], "name": role, "role": role})
        issued = self.w.teams.issue({"id": member["id"], "expectedRevision": member["revision"]})
        return issued["member"], issued["token"]

    def share(self, kind="document", access="edit", identity=None, previous=None, **extra):
        return self.w.teams.share({"teamId": self.team["id"], "kind": kind, "resourceId": identity or self.document["id"], "access": access, "expectedRevision": previous["revision"] if previous else 0, **extra})

    def remote(self, action, params, token=None):
        return self.w.teams.remote({"token": token or self.token, "action": action, "params": params})

    def save_request(self, share, **changes):
        return {"shareId": share["id"], "title": "수정", "body": "수정 본문", "expectedRevision": 1, "operationId": uuid.uuid4().hex, **changes}

    def test_viewer_and_foreign_team_cannot_edit_or_cross_share_boundary(self):
        share = self.share()
        _, viewer = self.create_member("viewer")
        self.assertFalse(self.remote("read", {"shareId": share["id"]}, viewer)["canEdit"])
        with self.assertRaises(PermissionError):
            self.remote("document.save", self.save_request(share), viewer)
        foreign = self.w.teams.save({"name": "다른 팀"})
        _, foreign_token = self.create_member("admin", foreign)
        with self.assertRaises(PermissionError):
            self.remote("read", {"shareId": share["id"]}, foreign_token)
        self.assertEqual(self.w.documents.get(self.document["id"])["revision"], 1)

    def test_rotation_and_disable_do_not_revive_old_credentials(self):
        rotated = self.w.teams.issue({"id": self.member["id"], "expectedRevision": self.member["revision"]})
        with self.assertRaises(PermissionError):
            self.remote("session", {})
        member = self.w.teams.member_save({**rotated["member"], "expectedRevision": rotated["member"]["revision"], "enabled": False})
        self.w.teams.member_save({**member, "expectedRevision": member["revision"], "enabled": True})
        with self.assertRaises(PermissionError):
            self.remote("session", {}, rotated["token"])
        self.assertNotIn("tokenHash", member)

    def test_lost_save_response_can_be_rechecked_after_restart_without_new_revision(self):
        share = self.share()
        params = self.save_request(share)
        first = self.remote("document.save", params)
        self.w = AgentWorkspace(self.db, self.events.append)
        second = self.remote("document.save", params)
        self.assertEqual((first["revision"], second["revision"]), (2, 2))
        self.assertTrue(second["duplicate"])
        self.assertEqual(len(self.w.documents.history(self.document["id"])), 2)
        with self.assertRaises(ValueError):
            self.remote("document.save", {**params, "body": "바뀐 요청"})
        with self.assertRaises(ValueError):
            self.remote("document.save", self.save_request(share))
        entries = [item for item in self.w.teams.history(self.team["id"]) if item["action"] == "remote.document.save"]
        self.assertEqual({item["details"]["duplicate"] for item in entries}, {False, True})
        self.assertNotIn("수정 본문", json.dumps(entries, ensure_ascii=False))

    def test_audit_failure_rolls_back_document_revision_receipt_and_events(self):
        share = self.share()
        self.events.clear()
        with patch.object(self.w.teams, "audit", side_effect=RuntimeError("audit unavailable")):
            with self.assertRaises(RuntimeError):
                self.remote("document.save", self.save_request(share))
        self.assertEqual(self.w.documents.get(self.document["id"]), self.document)
        self.assertEqual(len(self.w.documents.history(self.document["id"])), 1)
        self.assertEqual(self.w.all("team_document_save"), [])
        self.assertEqual(self.events, [])

    def test_revocation_blocks_rechecking_an_already_committed_save(self):
        share = self.share()
        params = self.save_request(share)
        self.remote("document.save", params)
        self.share(access="none", previous=share)
        with self.assertRaises(PermissionError):
            self.remote("document.save", params)
        self.assertEqual(self.w.documents.get(self.document["id"])["revision"], 2)

    def test_file_preview_is_not_download_permission_and_new_registration_requires_reshare(self):
        source = {"id": "artifact:test", "conversationId": self.chat["id"], "senderId": self.agent["id"], "createdAt": 1,
                  "attachment": {"id": "registered-1", "path": "C:/private/file.bin", "name": "file.bin", "kind": "file", "size": 3}}
        with self.db:
            self.w.put("artifact", source)
        share = self.share("file", "read", source["id"])
        public = self.remote("read", {"shareId": share["id"]})
        self.assertFalse(public["canDownload"])
        self.assertNotIn("path", public)
        self.assertNotIn("C:/private", json.dumps(public))
        with self.assertRaises(PermissionError):
            self.remote("file.source", {"shareId": share["id"], "purpose": "download"})
        share = self.share("file", "download", source["id"], share)
        self.assertEqual(self.remote("file.source", {"shareId": share["id"], "purpose": "download"})["attachment"]["id"], "registered-1")
        source["attachment"]["id"] = "registered-2"
        with self.db:
            self.w.put("artifact", source)
        with self.assertRaises(PermissionError):
            self.remote("file.source", {"shareId": share["id"], "purpose": "download"})
        self.assertFalse(any(item["id"] == share["id"] for item in self.remote("list", {})))

    def test_shared_agent_export_preserves_shell_off_without_local_execution_context(self):
        share = self.share("agent", "read", self.agent["id"])
        _, viewer = self.create_member("viewer")
        bundle = self.remote("template.export", {"shareId": share["id"]}, viewer)
        settings = bundle["template"]["settings"]
        self.assertFalse(settings["shellTools"])
        self.assertFalse(set(settings) & {"projectRoot", "requestPermissions", "id", "threadId"})
        self.assertEqual(self.w.all("agent_template"), [])
        self.assertEqual(len(self.w.all("agent")), 1)

    def test_upload_preparation_requires_separate_permission_and_a_non_viewer(self):
        share = self.share("conversation", "use", self.chat["id"])
        params = {"shareId": share["id"], "operationId": uuid.uuid4().hex, "name": "file.bin", "size": 0, "sha256": hashlib.sha256(b"").hexdigest()}
        with self.assertRaises(PermissionError):
            self.remote("upload.prepare", params)
        self.assertEqual(self.w.all("team_upload"), [])
        self.share("conversation", "use", self.chat["id"], share, allowUploads=True)
        _, viewer = self.create_member("viewer")
        with self.assertRaises(PermissionError):
            self.remote("upload.prepare", params, viewer)
        first = self.remote("upload.prepare", params)
        self.w = AgentWorkspace(self.db, self.events.append)
        self.assertEqual(self.remote("upload.prepare", params), first)
        with self.assertRaises(ValueError):
            self.remote("upload.prepare", {**params, "name": "other.bin"})
        for name in ("../escape.bin", "nested/file", "..", ""):
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.remote("upload.prepare", {**params, "operationId": uuid.uuid4().hex, "name": name})

    def test_upload_commit_and_audit_are_atomic_and_do_not_start_a_model(self):
        share = self.share("conversation", "use", self.chat["id"], allowUploads=True)
        params = {"shareId": share["id"], "operationId": uuid.uuid4().hex, "name": "file.bin", "size": 3, "sha256": hashlib.sha256(b"abc").hexdigest()}
        prepared = self.remote("upload.prepare", params)
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "file.bin"
            file.write_bytes(b"abc")
            finish = {"shareId": share["id"], "operationId": params["operationId"], "attachment": {"id": prepared["id"], "name": "file.bin", "size": 3, "path": str(file), "kind": "file"}}
            self.events.clear()
            with patch.object(self.w.teams, "audit", side_effect=RuntimeError("audit unavailable")):
                with self.assertRaises(RuntimeError):
                    self.remote("upload.finish", finish)
            self.assertEqual(self.w.all("artifact"), [])
            self.assertEqual(self.w.get("team_upload", prepared["id"])["state"], "pending")
            self.assertEqual(self.events, [])
            first = self.remote("upload.finish", finish)
            self.assertEqual(first["state"], "ready")
            self.assertEqual(self.remote("upload.finish", finish), first)
            self.assertEqual(len(self.w.all("artifact")), 1)
            self.assertFalse(any(event["type"] == "workspace.execute" for event in self.events))
            with self.assertRaises(ValueError):
                self.remote("upload.cancel", {"shareId": share["id"], "operationId": params["operationId"]})
            self.assertEqual(self.w.teams.uploads.maintenance({"action": "claim"}), [])
            self.share("conversation", "use", self.chat["id"], share, allowUploads=False)
            with self.assertRaises(PermissionError):
                self.remote("upload.finish", finish)

    def test_upload_cancel_holds_quota_until_the_host_confirms_cleanup(self):
        share = self.share("conversation", "use", self.chat["id"], allowUploads=True)
        requests = [{"shareId": share["id"], "operationId": uuid.uuid4().hex, "name": "file.bin", "size": 67108864, "sha256": "a" * 64} for _ in range(4)]
        prepared = [self.remote("upload.prepare", params) for params in requests]
        self.share("conversation", "use", self.chat["id"], share, allowUploads=False)
        canceled = self.remote("upload.cancel", {"shareId": share["id"], "operationId": requests[0]["operationId"]})
        self.assertEqual(canceled["state"], "cleaning")
        self.assertEqual(self.w.get("team_upload", prepared[0]["id"])["size"], 67108864)
        # Re-enable this scope to test quota independently of the permission gate.
        current = self.w.get("team_share", share["id"])
        self.share("conversation", "use", self.chat["id"], current, allowUploads=True)
        extra = {**requests[0], "operationId": uuid.uuid4().hex, "size": 1}
        with self.assertRaises(ValueError):
            self.remote("upload.prepare", extra)
        claim = self.w.teams.uploads.maintenance({"action": "claim"})
        self.assertEqual([item["id"] for item in claim], [prepared[0]["id"]])
        done = self.w.teams.uploads.maintenance({"action": "complete", **claim[0]})
        self.assertEqual(done["state"], "canceled")
        self.assertEqual(self.w.teams.uploads.maintenance({"action": "complete", **claim[0]}), done)
        self.assertEqual(sum(item["action"] == "upload.cleanup.completed" for item in self.w.teams.history(self.team["id"])), 1)
        self.assertEqual(self.remote("upload.prepare", extra)["state"], "pending")
        with self.assertRaises(ValueError):
            self.remote("upload.prepare", requests[0])

    def test_pending_upload_cannot_be_attached_before_registration_is_committed(self):
        share = self.share("conversation", "use", self.chat["id"], allowUploads=True)
        params = {"shareId": share["id"], "operationId": uuid.uuid4().hex, "name": "file.bin", "size": 3, "sha256": hashlib.sha256(b"abc").hexdigest()}
        prepared = self.remote("upload.prepare", params)
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "file.bin"
            file.write_bytes(b"abc")
            attachment = {"id": prepared["id"], "name": "file.bin", "size": 3, "path": str(file), "kind": "file"}
            with self.assertRaises(ValueError):
                self.w.message_send({"conversationId": self.chat["id"], "body": "요청", "attachments": [attachment]})
            finished = self.remote("upload.finish", {"shareId": share["id"], "operationId": params["operationId"], "attachment": attachment})
            self.assertEqual(self.remote("upload.prepare", params)["artifactId"], finished["artifactId"])
            sent = self.w.message_send({"conversationId": self.chat["id"], "body": "요청", "attachments": [attachment]})
            self.assertEqual(sent["attachments"][0]["id"], prepared["id"])

    def test_referenced_upload_is_retained_and_rechecked_before_cleanup_completion(self):
        share = self.share("conversation", "use", self.chat["id"], allowUploads=True)
        params = {"shareId": share["id"], "operationId": uuid.uuid4().hex, "name": "file.bin", "size": 0, "sha256": hashlib.sha256(b"").hexdigest()}
        prepared = self.remote("upload.prepare", params)
        self.remote("upload.cancel", {"shareId": share["id"], "operationId": params["operationId"]})
        with self.db:
            self.w.put("artifact", {"id": "old-reference", "attachment": {"id": prepared["id"]}})
        self.assertEqual(self.w.teams.uploads.maintenance({"action": "claim"}), [])
        self.assertTrue(self.w.get("team_upload", prepared["id"])["cleanupBlockedByReference"])
        with self.db:
            self.db.execute("DELETE FROM workspace_objects WHERE kind='artifact' AND id='old-reference'")
        claim = self.w.teams.uploads.maintenance({"action": "claim"})[0]
        self.assertEqual(self.w.teams.uploads.maintenance({"action": "check", **claim})["state"], "cleaning")
        with self.db:
            self.w.put("message", {"id": "late-reference", "attachments": [{"id": prepared["id"]}]})
        for action in ("check", "complete"):
            with self.subTest(action=action), self.assertRaises(ValueError):
                self.w.teams.uploads.maintenance({"action": action, **claim})
        self.assertEqual(self.w.get("team_upload", prepared["id"])["state"], "cleaning")

    def test_expired_upload_and_old_cleanup_lease_cannot_be_finalized(self):
        share = self.share("conversation", "use", self.chat["id"], allowUploads=True)
        params = {"shareId": share["id"], "operationId": uuid.uuid4().hex, "name": "file.bin", "size": 0, "sha256": hashlib.sha256(b"").hexdigest()}
        prepared = self.remote("upload.prepare", params)
        stored = self.w.get("team_upload", prepared["id"])
        stored["expiresAt"] = 0
        with self.db:
            self.w.put("team_upload", stored)
        with self.assertRaises(PermissionError):
            self.remote("upload.prepare", params)
        first = self.w.teams.uploads.maintenance({"action": "claim"})[0]
        with self.assertRaises(PermissionError):
            self.remote("upload.finish", {"shareId": share["id"], "operationId": params["operationId"], "attachment": {}})
        stored = self.w.get("team_upload", prepared["id"])
        stored["cleanupLeaseUntil"] = 0
        with self.db:
            self.w.put("team_upload", stored)
        second = self.w.teams.uploads.maintenance({"action": "claim"})[0]
        self.assertNotEqual(first["cleanupToken"], second["cleanupToken"])
        with self.assertRaises(ValueError):
            self.w.teams.uploads.maintenance({"action": "complete", **first})
        self.assertEqual(self.w.teams.uploads.maintenance({"action": "complete", **second})["state"], "canceled")


if __name__ == "__main__":
    unittest.main()
