"""Private socket for journal capture and timer-driven MemStem indexing."""
import asyncio
import fcntl
import json
import os
import sys
from pathlib import Path

from daily_journal import Checkpoint, Journal, JournalConflict
from memstem_writer import native_upsert


def serve(store):
    raw = sys.stdin.buffer.read(262145)
    if len(raw) > 262144:
        raise ValueError("oversize")
    req = json.loads(raw)
    try:
        return store.apply(req["owner"], req["connector"], req["source"], req["native"], req["tool"],
                           Checkpoint.model_validate(req["checkpoint"]), context=req["context"],
                           offset=req["offset"])
    except JournalConflict as exc:
        return {"conflict": str(exc)}


def main():
    state = Path(os.environ["STATE_DIRECTORY"])
    store = Journal(state / "journal.sqlite3", os.environ["VOICE_MEMSTEM_TIMEZONE"])
    if sys.argv[1:] == ["publish"]:
        vault = Path(os.environ["VOICE_MEMSTEM_VAULT"]).resolve(strict=True)
        cli = os.environ["VOICE_MEMSTEM_CLI"]
        with (state / "publish.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            asyncio.run(store.publish(lambda arguments: native_upsert(vault, cli, arguments)))
        return
    try:
        print(json.dumps({"result": serve(store)}, ensure_ascii=False))
    except Exception:
        print(json.dumps({"error": "Journal request failed."}))


if __name__ == "__main__":
    main()
