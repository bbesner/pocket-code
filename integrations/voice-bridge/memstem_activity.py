"""Read dated activity from the local MemStem index through a private socket."""

import json
import os
import re
import sqlite3
import sys
from contextlib import closing
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

MAX_RESULTS = 10
DEFAULT_TIMEZONE = "UTC"
ONE_DAY = timedelta(days=1)


def local_day(day, zone, now):
    today = now.astimezone(zone).date()
    if day == "today":
        return today
    if day == "yesterday":
        return today - ONE_DAY
    if not isinstance(day, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", day):
        raise ValueError("Use today, yesterday, or a date in YYYY-MM-DD format.")
    return date.fromisoformat(day)


def day_activity(index, day, topic="", *, zone, now):
    """Select indexed creation or update times inside an actual local day."""
    if not isinstance(topic, str) or len(topic) > 180:
        raise ValueError("Invalid topic")
    terms = re.findall(r"[^\W_]+", topic, flags=re.UNICODE)
    if topic and not terms:
        raise ValueError("Use words for a dated topic lookup.")
    day = local_day(day, zone, now)
    after = datetime.combine(day, time.min, zone)
    before = datetime.combine(day + ONE_DAY, time.min, zone)
    # Index timestamps are normally UTC. An indexed wider pass also covers
    # imported timestamps with a numeric offset. Compare exact instants below.
    lower = (after.astimezone(timezone.utc) - ONE_DAY).date().isoformat()
    upper = ((before.astimezone(timezone.utc) + ONE_DAY).date() + ONE_DAY).isoformat()
    match_query = " AND ".join(f'"{term}"' for term in terms) if terms else None

    with closing(sqlite3.connect(index.resolve(strict=True).as_uri() + "?mode=ro", uri=True, timeout=3)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")  # Counts and excerpts come from the same SQLite snapshot.
        candidates = db.execute("""
            SELECT id, type, title, created, updated FROM memories
            WHERE deleted_at IS NULL AND deprecated_by IS NULL
              AND type IN ('session', 'daily', 'memory', 'decision')
              AND ((created >= :lower AND created < :upper)
                OR (updated >= :lower AND updated < :upper))
        """, {"lower": lower, "upper": upper})
        activity = []
        for row in candidates:
            created = to_local(row["created"], zone)
            updated = to_local(row["updated"], zone)
            if updated.date() == day:
                activity.append((updated, row))
            elif created.date() == day:
                activity.append((created, row))
        activity.sort(key=lambda item: (item[0].astimezone(timezone.utc), item[1]["id"]), reverse=True)
        snapshots = [item for item in activity if to_local(item[1]["updated"], zone).date() == day]

        if match_query and snapshots:
            # Match within the date-selected records. Bind the terms as
            # literals so a topic cannot provide FTS operators or SQL.
            matching = {row["memory_id"] for row in db.execute("""
                SELECT memory_id FROM memories_fts WHERE memories_fts MATCH ?
            """, (match_query,))}
            selected = [item for item in snapshots if item[1]["id"] in matching]
        elif match_query:
            selected = []
        else:
            selected = activity
        results = [preview(db, row, stamp, zone) for stamp, row in selected[:MAX_RESULTS]]

    return {
        "date": day.isoformat(),
        "timezone": zone.key,
        "start_inclusive": after.isoformat(),
        "end_exclusive": before.isoformat(),
        "indexed_records": len(activity),
        "records_without_day_excerpt": len(activity) - len(snapshots),
        "matching_records": len(selected),
        "results": results,
        "more_matches": len(selected) > len(results),
    }


def to_local(stamp, zone):
    timestamp = datetime.fromisoformat(stamp)
    if timestamp.tzinfo is None:
        timestamp = timestamp.replace(tzinfo=timezone.utc)
    return timestamp.astimezone(zone)


def preview(db, row, stamp, zone):
    updated = to_local(row["updated"], zone)
    # When a record was last updated outside this day, its current body is
    # not evidence of what it said on the day selected.
    excerpt = ""
    if updated.date() == stamp.date():
        text = db.execute("""
            SELECT CASE WHEN type='session' THEN substr(body, -650) ELSE substr(body, 1, 650) END
            FROM memories WHERE id=?
        """, (row["id"],)).fetchone()[0]
        excerpt = " ".join(text.split())
    return {
        # record_id matches search_memstem results; id stays for existing callers.
        "id": row["id"], "record_id": row["id"], "title": (row["title"] or "Untitled")[:180],
        "type": row["type"], "activity_at": stamp.isoformat(), "excerpt": excerpt,
    }


def main():
    try:
        raw = sys.stdin.buffer.read(4097)
        if len(raw) > 4096:
            raise ValueError("Request too large")
        params = json.loads(raw)
        result = day_activity(
            Path(os.environ["VOICE_MEMSTEM_INDEX"]), params["day"], params.get("topic", ""),
            zone=ZoneInfo(os.environ.get("VOICE_MEMSTEM_TIMEZONE", DEFAULT_TIMEZONE)),
            now=datetime.now(timezone.utc),
        )
        print(json.dumps({"result": result}))
    except (KeyError, TypeError, ValueError, OverflowError, OSError, sqlite3.Error, ZoneInfoNotFoundError):
        print(json.dumps({"error": "Dated MemStem lookup could not be completed."}))


if __name__ == "__main__":
    main()
