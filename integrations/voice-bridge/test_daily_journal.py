import asyncio
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

import test_pilot
from daily_journal import Checkpoint, Entry, Journal, JournalConflict
from voice_tools import connector_principal


def change(text="Use the shared journal.", **kwargs):
    return Checkpoint(checkpoint_id=uuid4(), entries=[
        Entry(topic="Journal", update=text, recap=text, topic_revision=0)], **kwargs)


class JournalStoreTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Journal(Path(tmp.name) / "journal.db", "America/Chicago")

    def write(self, checkpoint, **kwargs):
        return self.store.apply("owner", "connector", "Claude", "chat", "search", checkpoint, **kwargs)

    def test_race_rollover_retry_and_other_owner(self):
        before = datetime(2026, 3, 8, 5, 30, tzinfo=timezone.utc)
        after = datetime(2026, 3, 8, 7, 1, tzinfo=timezone.utc)
        note = change()
        with ThreadPoolExecutor(2) as pool:
            a, b = pool.map(lambda _: self.write(note, now=before), range(2))
        self.assertEqual(a, b)
        self.assertEqual(a["day"], "2026-03-07")
        self.assertEqual(self.write(note, now=after), a)
        empty = Checkpoint(entries=[])
        ctx = self.write(empty, now=after, context=True)
        self.assertEqual((ctx["cursor"], ctx["day"], ctx["topics"]), (1, "2026-03-08", []))
        with self.assertRaises(JournalConflict):
            self.write(change(), now=after)
        self.assertEqual(self.write(change(previous=1), now=after)["cursor"], 2)
        other = self.store.apply("other", "connector", "Claude", "chat", "context", empty, context=True, now=after)
        self.assertEqual(other["topics"], [])
        self.assertEqual(other["cursor"], 0)

    def test_concurrent_apps_correction_reindex_after_failure(self):
        first, second = change(), change("The decision changed.")
        def capture(index):
            try:
                return self.store.apply("owner", str(index), str(index), "native", "tool", [first,second][index])
            except JournalConflict:
                return None
        with ThreadPoolExecutor(2) as pool:
            receipts = list(pool.map(capture, range(2)))
        self.assertEqual(sum(bool(r) for r in receipts), 1)
        missing = receipts.index(None)
        next_note = [first,second][missing]
        next_note.entries[0].topic = " JOURNAL "
        next_note.entries[0].topic_revision = 1
        self.assertTrue(capture(missing))
        failing = AsyncMock(side_effect=OSError("offline"))
        with self.assertRaises(OSError):
            asyncio.run(self.store.publish(failing))
        sink = AsyncMock()
        asyncio.run(self.store.publish(sink))
        asyncio.run(self.store.publish(sink))
        self.assertEqual(sink.await_count, 1)
        document = sink.await_args.args[0]
        self.assertEqual(document["frontmatter"]["type"], "daily")
        self.assertEqual(document["body"].count("## Journal\n"), 1)
        self.assertIn("The decision changed.", document["body"])

    def test_multi_topic_append_is_atomic(self):
        note = change()
        note.entries.append(Entry(topic="Quote", update="Hold", recap="On hold", topic_revision=2))
        with self.assertRaises(JournalConflict):
            self.write(note)
        context = self.write(Checkpoint(entries=[]), context=True)
        self.assertEqual((context["cursor"], context["topics"]), (0, []))


class JournalWireTest(unittest.TestCase):
    enable_writes = True
    journal_sources = {connector_principal(key, test_pilot.OWNER): name
                       for key, name in [("chatgpt-install", "ChatGPT"), ("claude-install", "Claude")]}
    @classmethod
    def setUpClass(cls):
        cls.journal_broker = Mock()
        with patch("pilot.read_broker", cls.journal_broker):
            test_pilot.PilotWireTest.setUpClass.__func__(cls)

    rpc = test_pilot.PilotWireTest.rpc
    call = test_pilot.WriteWireTest.call

    def test_normal_calls_share_day_respect_permissions_and_retry_actions(self):
        with tempfile.TemporaryDirectory() as temp:
            journal = Journal(Path(temp) / "db", "America/Chicago")
            def broker(_path, req, _timeout):
                try:
                    return journal.apply(req["owner"], req["connector"], req["source"], req["native"],
                                         req["tool"], Checkpoint.model_validate(req["checkpoint"]),
                                         context=req["context"], offset=req["offset"])
                except JournalConflict as exc:
                    return {"conflict": str(exc)}
            self.journal_broker.side_effect = broker
            tools = self.rpc("tools/list").json()["result"]["tools"]
            self.assertEqual(len(tools), 11)
            for tool in tools:
                if tool["name"] != "journal_context":
                    self.assertIn("journal", tool["inputSchema"]["required"])
                    self.assertFalse(tool["annotations"]["readOnlyHint"])
            self.assertTrue(self.call("search_memstem", {"query": "test"}, "native")["isError"])
            ctx = self.call("journal_context", {}, "native")
            self.assertEqual(ctx["topics"], [])
            note = change().model_dump(mode="json")
            search = self.call("search_memstem", {"query": "test", "journal": note}, "native")
            self.assertEqual(search["journal"]["cursor"], 1)
            self.assertIn("receipt", search)
            fresh = self.call("journal_context", {}, identity="claude")
            self.assertEqual(fresh["cursor"], 0)
            self.assertEqual(fresh["topics"][0]["topic"], "Journal")
            self.assertTrue(self.call("journal_context", {}, identity="other-connector")["isError"])
            self.assertTrue(self.call("update_journal", {"journal": note}, identity="other-connector")["isError"])
            empty = {"entries": []}
            readonly = self.call("search_memstem", {"query":"test", "journal":empty}, identity="other-connector")
            self.assertNotIn("journal", readonly)
            empty["chat_handle"] = fresh["chat_handle"]
            self.assertEqual(self.call("update_journal", {"journal": empty}, identity="claude")["journal"]["status"],
                             "no_change")
            final = change("Both clients share a day.", chat_handle=fresh["chat_handle"])
            final.entries[0].topic_revision = 1
            final_args = {"journal": final.model_dump(mode="json")}
            saved = self.call("update_journal", final_args, identity="claude")
            self.assertEqual(saved["journal"]["status"], "accepted")
            self.assertEqual(saved, self.call("update_journal", final_args, identity="claude"))
            self.assertEqual(self.call("journal_context", {}, "native")["topics"][0]["revision"], 2)
            task = {"workspace":"test", "provider":"codex", "model":"fixture", "effort":"medium",
                    "briefing":"Fixture only", "journal":empty, "action_id":str(uuid4())}
            self.assertTrue(self.call("start_pocket_session", {**task, "journal":{"entries":[]}}, "native")["isError"])
            summary = {"title":"Fixture", "summary":"Fixture only",
                       "journal":empty, "action_id":str(uuid4())}
            self.assertTrue(self.call("save_memstem_summary", summary, identity="claude")["isError"])
            first = self.call("start_pocket_session", task, identity="claude")
            self.assertEqual(first["state"], "queued")
            self.assertEqual(self.call("start_pocket_session", task, identity="claude"), first)
            different = self.call("start_pocket_session", dict(task, action_id=str(uuid4())), identity="claude")
            self.assertNotEqual(first["request_id"], different["request_id"])
            self.assertTrue(self.call("start_pocket_session", dict(task, briefing="Other"), identity="claude")["isError"])
            self.assertTrue(self.call("update_journal", {"journal":empty}, identity="owner")["isError"])
