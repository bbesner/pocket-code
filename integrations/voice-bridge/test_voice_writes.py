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
