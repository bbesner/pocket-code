"""Daily topic entries, per-chat checkpoints, and the durable MemStem publication queue."""
import json
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated
from uuid import UUID, uuid4, uuid5, NAMESPACE_URL
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Topic = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]


class Fields(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Entry(Fields):
    topic: Topic
    update: Note
    recap: Note = Field(description="Current topic recap including prior decisions still in effect.")
    topic_revision: int = Field(ge=0, description="Latest revision from context, or zero for a new topic.")


class Checkpoint(Fields):
    chat_handle: UUID | None = None
    checkpoint_id: UUID | None = Field(default=None, description="One UUID per group of new notes. Reuse on retry.")
    previous: int = Field(default=0, ge=0)
    entries: list[Entry] = Field(max_length=8, description="New information since the confirmed chat checkpoint, or [] for no change.")


class JournalConflict(ValueError):
    pass


class Journal:
    def __init__(self, path, time_zone):
        self.zone = ZoneInfo(time_zone)
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.close(os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600))
        with closing(self.connect()) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS chats (
                    owner TEXT, source TEXT, handle TEXT, native TEXT, cursor INTEGER DEFAULT 0,
                    PRIMARY KEY(owner,source,handle), UNIQUE(owner,source,native));
                CREATE TABLE IF NOT EXISTS days (
                    owner TEXT, day TEXT, revision INTEGER, published INTEGER DEFAULT 0,
                    PRIMARY KEY(owner,day));
                CREATE TABLE IF NOT EXISTS entries (
                    seq INTEGER PRIMARY KEY, owner TEXT, day TEXT, topic_key TEXT, heading TEXT,
                    stamp TEXT, source TEXT, tool TEXT, note TEXT, recap TEXT, topic_revision INTEGER);
                CREATE INDEX IF NOT EXISTS by_topic ON entries(owner,day,topic_key,seq);
                CREATE TABLE IF NOT EXISTS checkpoints (
                    owner TEXT, source TEXT, handle TEXT, operation TEXT, payload TEXT, receipt TEXT,
                    PRIMARY KEY(owner,source,handle,operation));
            """)

    def connect(self):
        db = sqlite3.connect(self.path, timeout=8)
        db.row_factory = sqlite3.Row
        return db

    def apply(self, owner, connector, source, native, tool, checkpoint, *, context=False, now=None, offset=0):
        now = now or datetime.now(timezone.utc)
        day = now.astimezone(self.zone).date().isoformat()
        handle = str(checkpoint.chat_handle) if checkpoint.chat_handle else None
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = None
            if native:
                row = db.execute("SELECT * FROM chats WHERE owner=? AND source=? AND native=?",
                                 (owner, connector, native)).fetchone()
                if handle and (not row or row["handle"] != handle):
                    raise JournalConflict("Chat handle does not match this conversation.")
            elif handle:
                row = db.execute("SELECT * FROM chats WHERE owner=? AND source=? AND handle=? AND native IS NULL",
                                 (owner, connector, handle)).fetchone()
                if not row:
                    raise JournalConflict("Unknown chat handle. Open journal context for this chat.")
            elif not context:
                raise JournalConflict("Open journal_context first and pass its chat_handle.")
            if not row:
                handle = str(uuid4())
                db.execute("INSERT INTO chats(owner,source,handle,native) VALUES(?,?,?,?)",
                           (owner, connector, handle, native))
                cursor = 0
            else:
                handle, cursor = row["handle"], row["cursor"]
            receipt = {"day": day, "chat_handle": handle, "cursor": cursor}
            if context:
                topics = db.execute("""SELECT heading, recap, topic_revision, MAX(seq) FROM entries
                    WHERE owner=? AND day=? GROUP BY topic_key ORDER BY heading LIMIT 9 OFFSET ?""",
                                    (owner, day, offset)).fetchall()
                receipt["topics"] = [dict(topic=r[0], recap=r[1], revision=r[2]) for r in topics[:8]]
                receipt["next_offset"] = offset + 8 if len(topics) > 8 else None
                publication = db.execute("SELECT revision,published FROM days WHERE owner=? AND day=?",
                                         (owner, day)).fetchone()
                receipt["index_status"] = ("empty" if not publication else
                                           "indexed" if publication[0] == publication[1] else "queued")
                last = db.execute("""SELECT payload FROM checkpoints WHERE owner=? AND source=? AND handle=?
                    ORDER BY rowid DESC LIMIT 1""", (owner, connector, handle)).fetchone()
                receipt["last_chat_entries"] = [{"topic": item["topic"], "update": item["update"]}
                                                for item in json.loads(last[0])["entries"]] if last else []
                return receipt
            if not checkpoint.entries:
                return dict(receipt, status="no_change")
            if not checkpoint.checkpoint_id:
                raise JournalConflict("Supply a stable checkpoint_id for new entries.")
            key = (owner, connector, handle, str(checkpoint.checkpoint_id))
            payload = checkpoint.model_dump_json(exclude={"chat_handle"})
            prior = db.execute("""SELECT payload,receipt FROM checkpoints WHERE
                owner=? AND source=? AND handle=? AND operation=?""", key).fetchone()
            if prior:
                if prior[0] != payload:
                    raise JournalConflict("Checkpoint ID was already used for different content.")
                return json.loads(prior[1])
            if checkpoint.previous != cursor:
                raise JournalConflict("Chat changed. Read journal_context and reconcile new entries.")
            for entry in checkpoint.entries:
                heading = " ".join(entry.topic.split())
                topic_key = heading.casefold()
                current = db.execute("""SELECT heading, topic_revision FROM entries WHERE owner=?
                    AND day=? AND topic_key=? ORDER BY seq DESC LIMIT 1""", (owner, day, topic_key)).fetchone()
                revision = current[1] if current else 0
                if revision != entry.topic_revision:
                    raise JournalConflict("Topic changed. Read journal_context and reconcile its recap.")
                db.execute("""INSERT INTO entries(owner,day,topic_key,heading,stamp,source,tool,note,recap,topic_revision)
                    VALUES(?,?,?,?,?,?,?,?,?,?)""", (owner, day, topic_key, current[0] if current else heading,
                    now.isoformat(), source, tool, entry.update, entry.recap, revision + 1))
            db.execute("""INSERT INTO days(owner,day,revision) VALUES(?,?,1)
                ON CONFLICT(owner,day) DO UPDATE SET revision=revision+1""", (owner, day))
            receipt.update(cursor=cursor + 1, status="accepted", indexing_at_acceptance="queued", checkpoint_id=key[-1])
            db.execute("INSERT INTO checkpoints VALUES(?,?,?,?,?,?)", (*key, payload, json.dumps(receipt)))
            db.execute("UPDATE chats SET cursor=? WHERE owner=? AND source=? AND handle=?",
                       (cursor + 1, owner, connector, handle))
            return receipt

    async def publish(self, upsert):
        with closing(self.connect()) as db:
            for owner, day in db.execute(
                    "SELECT owner,day FROM days WHERE published<revision ORDER BY day").fetchall():
                # Read the day at one consistent revision, release the read lock before external I/O.
                db.execute("BEGIN")
                revision = db.execute("SELECT revision FROM days WHERE owner=? AND day=?", (owner, day)).fetchone()[0]
                rows = db.execute("SELECT * FROM entries WHERE owner=? AND day=? ORDER BY seq", (owner, day)).fetchall()
                db.commit()
                topics = {}
                for row in rows:
                    topics.setdefault(row["heading"], []).append(row)
                body = []
                for heading, notes in topics.items():
                    body.extend([f"## {heading}", "", notes[-1]["recap"], "", "### Entries", ""])
                    for note in notes:
                        stamp = datetime.fromisoformat(note["stamp"]).astimezone(self.zone).strftime("%H:%M %Z")
                        body.append(f'- {stamp} · {note["source"]} · {note["tool"]} — {note["note"]}')
                    body.append("")
                mid = str(uuid5(NAMESPACE_URL, f"memstem:pocket-voice-journal:{owner}:{day}"))
                await upsert({"path": f"daily/pocket-voice-journal/{mid}.md",
                              "frontmatter": {"id": mid, "type": "daily", "source": "pocket-voice-journal",
                              "title": f"Journal for {day}", "created": rows[0]["stamp"],
                              "updated": rows[-1]["stamp"], "tags": ["pocket-voice-journal", day]},
                              "body": "\n".join(body)})
                with db:
                    db.execute("UPDATE days SET published=? WHERE owner=? AND day=?", (revision, owner, day))
