import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import UUID

from voice_writes import MEMSTEM_ACTION, POCKET_ACTIONS, WriteQueue, WriteTargets, WriteWorker


class DeliveryTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "queue.sqlite3"
        self.owner = "a" * 64
        self.chat = "fixture"
        self.grants = {action: {self.owner} for action in (MEMSTEM_ACTION, *POCKET_ACTIONS)}
        self.queue = WriteQueue(self.path, self.grants)

    def submit(self, action=MEMSTEM_ACTION):
        return self.queue.submit(self.owner, self.chat, action, {"title": "Fixture"})["request_id"]

    def test_queued_actions_resume_once_and_revoked_work_stays_revoked(self):
        memory = self.submit()
        launch = self.submit(POCKET_ACTIONS[0])
        resumed = WriteQueue(self.path, {MEMSTEM_ACTION: {self.owner}})
        calls = []
        worker = WriteWorker(resumed, lambda *args: calls.append(args) or {"confirmed": True})
        self.assertTrue(worker.step())
        self.assertFalse(worker.step())
        self.assertEqual([call[2] for call in calls], [memory])
        self.assertEqual(resumed.status(self.owner, self.chat, memory)["state"], "done")
        restored = WriteQueue(self.path, self.grants)
        self.assertEqual(restored.status(self.owner, self.chat, launch)["state"], "revoked")
        self.assertIsNone(restored.claim())

    def test_unknown_delivery_is_never_replayed_on_restart(self):
        receipt = self.submit()
        self.queue.claim()
        recovered = WriteQueue(self.path, self.grants)
        self.assertEqual(recovered.status(self.owner, self.chat, receipt)["state"], "uncertain")
        self.assertEqual(recovered.submit(self.owner, self.chat, MEMSTEM_ACTION, {"title": "Fixture"})["request_id"], receipt)
        self.assertIsNone(recovered.claim())

    def test_new_pocket_turn_keeps_review_actions_and_the_receipt(self):
        request_id = self.submit(POCKET_ACTIONS[0])
        targets = WriteTargets("http://127.0.0.1:3610", None, None, "https://pocket.example.org")
        with patch.object(targets, "pocket", return_value={"id": "fixture"}) as pocket:
            result = targets.dispatch(POCKET_ACTIONS[0], {"text": "Check status"}, request_id)
        pocket.assert_called_once_with("start", {"text": "Check status", "approvalMode": "review",
                                                "clientMessageId": str(UUID(request_id))})
        self.assertEqual(result["link"], "https://pocket.example.org/#/chat/fixture")

    def test_full_access_is_sent_only_for_new_turns_and_follow_ups(self):
        targets = WriteTargets("http://127.0.0.1:3610", None, None, "https://pocket.example.org")
        request_id = self.submit(POCKET_ACTIONS[0])
        with patch.object(targets, "pocket", return_value={"id": "fixture"}) as pocket:
            targets.dispatch(POCKET_ACTIONS[0], {"text": "Run tests", "full_access": True}, request_id)
            targets.dispatch(POCKET_ACTIONS[1], {"id": "fixture", "text": "Next", "full_access": True}, request_id)
            targets.dispatch(POCKET_ACTIONS[2], {"id": "fixture", "request": "q", "answers": {}, "full_access": True}, request_id)
        sent = [call.args for call in pocket.call_args_list]
        self.assertEqual([body.get("approvalMode") for _, body in sent], ["full", "full", None])
        self.assertTrue(all("full_access" not in body for _, body in sent))

    def test_queued_full_access_request_is_rejected_after_full_access_is_turned_off(self):
        full = WriteQueue(self.path, self.grants, full_access=True)
        request_id = full.submit(self.owner, self.chat, POCKET_ACTIONS[0], {"text": "Run", "full_access": True})["request_id"]
        review = WriteQueue(self.path, self.grants)
        calls = []
        self.assertTrue(WriteWorker(review, lambda *args: calls.append(args)).step())
        self.assertEqual(calls, [])
        self.assertEqual(review.status(self.owner, self.chat, request_id)["state"], "rejected")

    def test_a_review_receipt_is_not_reused_for_a_full_access_request(self):
        review = self.queue.submit(self.owner, self.chat, POCKET_ACTIONS[0], {"text": "Run"})["request_id"]
        full = self.queue.submit(self.owner, self.chat, POCKET_ACTIONS[0], {"text": "Run", "full_access": True})["request_id"]
        self.assertNotEqual(review, full)


class FullAccessConfigTest(unittest.TestCase):
    def configure(self, **env):
        from voice_tools import configured_writes
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        Path(directory.name, "pocket-voice-key").write_text("b" * 64)
        settings = {"CREDENTIALS_DIRECTORY": directory.name,
                    "VOICE_POCKET_PUBLIC_ORIGIN": "https://pocket.example.org", **env}
        with patch.dict(os.environ, settings, clear=True):
            return configured_writes(Path(directory.name) / "state")

    def test_full_access_is_off_unless_explicitly_enabled(self):
        store, _, _ = self.configure(VOICE_POCKET_WRITE_CONNECTORS="a" * 64)
        self.assertFalse(store.full_access)
        store, _, _ = self.configure(VOICE_POCKET_WRITE_CONNECTORS="a" * 64, VOICE_POCKET_FULL_ACCESS="1")
        self.assertTrue(store.full_access)

    def test_full_access_needs_pocket_writes_and_a_clear_value(self):
        with self.assertRaises(ValueError):
            self.configure(VOICE_POCKET_FULL_ACCESS="1")
        with self.assertRaises(ValueError):
            self.configure(VOICE_POCKET_WRITE_CONNECTORS="a" * 64, VOICE_POCKET_FULL_ACCESS="yes")
