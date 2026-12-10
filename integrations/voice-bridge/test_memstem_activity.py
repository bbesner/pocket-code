import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from memstem_activity import MAX_RESULTS, day_activity

EASTERN = ZoneInfo("America/New_York")
TEST_TIME = datetime(2026, 12, 6, 3, 20, tzinfo=timezone.utc)


class ActivityTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.index = Path(tmp.name) / "index.db"
        self.db = sqlite3.connect(self.index)
        self.addCleanup(self.db.close)
        self.db.executescript("""
            CREATE TABLE memories (id TEXT, type TEXT, title TEXT, body TEXT,
                created TEXT, updated TEXT, deleted_at TEXT, deprecated_by TEXT);
            CREATE INDEX idx_created ON memories(created);
            CREATE INDEX idx_updated ON memories(updated);
            CREATE VIRTUAL TABLE memories_fts USING fts5(memory_id UNINDEXED, title,
                body, tokenize='porter unicode61');
        """)

    def add_record(self, key, created, updated=None, *, kind="session", text="Bridge test", deleted=None):
        with self.db:
            self.db.execute("INSERT INTO memories VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
                            (key, kind, key, text, created, updated or created, deleted))
            self.db.execute("INSERT INTO memories_fts VALUES (?, ?, ?)", (key, key, text))

    def activity(self, day="today", topic="", now=TEST_TIME):
        return day_activity(self.index, day, topic, zone=EASTERN, now=now)

    def test_today_at_utc_rollover_and_exact_boundaries(self):
        self.add_record("prior", "2026-12-05T04:59:59.999999+00:00")
        self.add_record("first", "2026-12-05T05:00:00+00:00")
        self.add_record("last", "2026-12-06T04:59:59.999999+00:00")
        self.add_record("next", "2026-12-06T05:00:00+00:00")
        self.add_record("continued", "2026-12-03T15:00:00Z", "2026-12-05T11:00:00-05:00")
        self.add_record("distillation", "2026-12-05T18:00:00Z", kind="distillation")
        self.add_record("removed", "2026-12-05T18:00:00Z", deleted="2026-12-05T22:00:00Z")
        result = self.activity()
        self.assertEqual(result["date"], "2026-12-05")
        self.assertEqual(result["indexed_records"], 3)
        self.assertEqual([item["id"] for item in result["results"]], ["last", "continued", "first"])
        self.assertTrue(all(item["record_id"] == item["id"] for item in result["results"]))
        self.assertEqual(self.activity("yesterday")["results"][0]["id"], "prior")

    def test_topic_matches_inside_the_date_and_distinguishes_empty_results(self):
        self.add_record("old", "2026-11-16T18:00:00Z", text="Claude connector")
        self.add_record("new", "2026-12-05T18:00:00Z", text="The Claude voice connectors worked")
        self.add_record("other", "2026-12-05T19:00:00Z", text="Reviewed bills")
        result = self.activity("2026-12-05", "Claude connector")
        self.assertEqual((result["indexed_records"], result["matching_records"]), (2, 1))
        self.assertEqual(result["results"][0]["id"], "new")
        self.assertEqual(self.activity(topic="missing")["matching_records"], 0)
        self.assertEqual(self.activity(topic='Claude" OR "bills')['matching_records'], 0)
        self.assertEqual(self.activity("2026-12-04")["indexed_records"], 0)

    def test_bounds_follow_dst_and_truncated_samples_keep_counts(self):
        day = "2026-03-08"
        for number in range(MAX_RESULTS + 1):
            self.add_record(str(number), f"{day}T18:00:00Z")
        result = self.activity(day)
        self.assertEqual(result["start_inclusive"], f"{day}T00:00:00-05:00")
        self.assertEqual(result["end_exclusive"], "2026-03-09T00:00:00-04:00")
        self.assertEqual(result["matching_records"], MAX_RESULTS + 1)
        self.assertEqual(len(result["results"]), MAX_RESULTS)
        self.assertTrue(result["more_matches"])

    def test_old_record_has_no_preview_of_later_edits(self):
        self.add_record("edited", "2026-12-05T18:00:00Z", "2026-12-06T18:00:00Z", text="Later text")
        self.assertEqual(self.activity()["results"][0]["excerpt"], "")
        result = self.activity(topic="later")
        self.assertEqual(result["matching_records"], 0)
        self.assertEqual(result["records_without_day_excerpt"], 1)

    def test_repeated_hour_is_sorted_by_instant(self):
        self.add_record("before rollback", "2026-11-01T01:45:00-04:00")
        self.add_record("after rollback", "2026-11-01T01:15:00-05:00")
        result = self.activity("2026-11-01")
        self.assertEqual([item["id"] for item in result["results"]], ["after rollback", "before rollback"])


if __name__ == "__main__":
    unittest.main()
