"""The judge's decisions through the real process(): quiet hours hold an alert, Check now sends it, and a batch that fails
part-way leaves nothing behind (1.77.1); a judge reply that does not parse is asked for again (1.77.6); `notify --dry-run` keeps nothing (1.77.8); resolving an entry in Pocket closes its story (1.77.10).
A run killed outright (SIGKILL) or left with a closed output pipe still gets its alerts out exactly once (1.124.1): those
runs go through the real run() in a forked child. An alert Pocket could not take is tried again at the next runs, a few
times (1.124.2). A fake archive, judge and Pocket; no Gmail, model or network.

    python3 tests/test_process.py
"""
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from inbox_monitor import config as cfgmod  # noqa: E402
from inbox_monitor import engine as E  # noqa: E402

A, B = "18f0aa01b2c3d4e5", "18f0aa01b2c3d4e6"  # Gmail thread ids are hex
NOW = time.time()


class FakeArchive:
    def thread(self, tid, until):
        return [{"thread_id": tid, "message_id": f"m-{tid}", "subject": f"Subject {tid[-2:]}", "labels": "[]", "ts": NOW - 60,
                 "sender": "billing@example.com", "recipients": "alex@example.com", "from_owner": 0, "body": "A payment posted."}]

    def related(self, *a, **k):
        return []


class FakePocket:
    kind = "pocket"

    def __init__(self):
        self.sent = []

    def send_alert(self, a, pocket_url=None, held_note=False):
        self.sent.append(a["subject"])
        return "e"


def notify(tid):
    return E.validate_story_fields({"thread_id": tid, "action": "notify", "issue_key": f"story-{tid[-2:]}", "title": f"Story {tid[-2:]}",
                                    "status": "open", "priority": "normal", "confidence": 0.9, "new_fact": f"Payment {tid[-2:]} posted.",
                                    "user_message": f"Payment {tid[-2:]} posted.", "evidence": [{"message_id": f"m-{tid}"}]}, {f"m-{tid}"})


def setup():
    d = Path(tempfile.mkdtemp())
    (d / "config.toml").write_text('[owner]\nname = "Alex"\nemail = "alex@example.com"\ntimezone = "UTC"\n\n[judge]\nkind = "claude"\nmodel = "sonnet"\n')
    E.configure(cfgmod.load(d / "config.toml"))
    pocket = FakePocket()
    E.DELIVERIES = [pocket]
    store = E.Store(d / "state" / "m.sqlite")
    for tid in (A, B):
        store.db.execute("insert or ignore into backlog(thread_id,added_at) values(?,?)", (tid, E.iso()))
    store.commit()
    return store, pocket


def run(store, quiet, awake=False):
    """process() over threads A and B, one batch each, with the judge choosing notify for both. `quiet` answers
    in_quiet_hours() call by call (an exception is raised)."""
    saved = {k: getattr(E, k) for k in ("decide", "in_quiet_hours", "group_bundles")}
    answers = list(quiet)

    def in_quiet_hours(*a):
        x = answers.pop(0)
        if isinstance(x, Exception):
            raise x
        return x
    try:
        E.decide = lambda store, archive, gmail, batch, until, related=None: [notify(b["thread_id"]) for b in batch]
        E.in_quiet_hours = in_quiet_hours
        E.group_bundles = lambda bundles, related: [[b] for b in bundles]
        return E.process(store, FakeArchive(), None, 1, [A, B], int(NOW) + 60, False, fetch_live=False, awake=awake)
    finally:
        for k, v in saved.items():
            setattr(E, k, v)


def statuses(store):
    return dict(store.db.execute("select issue_key, status from alerts").fetchall())


def test_quiet_hours_hold_the_alert():
    # 2026-10-23: 1.75.3 named `awake` in this check without passing it in; every non-critical notify between 10 PM and
    # 6 AM ended the run with a NameError.
    store, pocket = setup()
    evaluated, notified, error = run(store, [True, True])
    assert (evaluated, notified, error) == (2, 0, None), (evaluated, notified, error)
    assert statuses(store) == {"story-e5": "held", "story-e6": "held"}, statuses(store)
    assert pocket.sent == []


def test_check_now_sends_in_quiet_hours():
    store, pocket = setup()
    evaluated, notified, error = run(store, [True, True], awake=True)
    assert (notified, error) == (2, None), (notified, error)
    assert statuses(store) == {"story-e5": "sent", "story-e6": "sent"}, statuses(store)
    assert sorted(pocket.sent) == ["Story e5", "Story e6"], pocket.sent


def test_a_failed_batch_leaves_nothing_behind():
    store, pocket = setup()
    try:
        run(store, [False, RuntimeError("boom")])
    except RuntimeError:
        pass
    else:
        raise AssertionError("the failure is not swallowed (systemd's OnFailure reports it)")
    db = store.db
    # batch 1 went through and its alert still went out at the end of the run
    assert pocket.sent == ["Story e5"], pocket.sent
    assert statuses(store) == {"story-e5": "sent"}, statuses(store)
    assert not db.execute("select 1 from backlog where thread_id=?", (A,)).fetchone()
    # batch 2: no decision, story, event or alert to read as "already alerted"; the thread waits for the next run
    assert not db.execute("select 1 from decisions where thread_id=?", (B,)).fetchone(), "the failed batch's decision was kept"
    assert not db.execute("select 1 from issues where issue_key='story-e6'").fetchone(), "the failed batch's story was kept"
    assert not db.execute("select 1 from issue_events where issue_key='story-e6'").fetchone(), "the failed batch's event was kept"
    assert db.execute("select 1 from backlog where thread_id=?", (B,)).fetchone(), "the failed thread left the backlog"
    # and the next run alerts on it
    evaluated, notified, error = run(store, [False, False])
    assert pocket.sent == ["Story e5", "Story e6"], pocket.sent


class FakeJudge:
    def __init__(self, replies):
        self.replies, self.asked = list(replies), 0

    def ask(self, message, tag="", day=""):
        self.asked += 1
        return self.replies.pop(0)


def ask_judge(replies):
    setup()
    judge, saved = FakeJudge(replies), (E.JUDGE, E.USAGE_DB)
    E.JUDGE, E.USAGE_DB = judge, None
    try:
        return E.call_judge("bundle"), judge.asked
    finally:
        E.JUDGE, E.USAGE_DB = saved


def test_a_reply_that_does_not_parse_is_asked_again():
    # 2026-10-23 11 PM: one Sonnet reply would not parse and the whole check failed; the same threads judged fine 30 min later.
    good = '{"decisions": []}'
    assert ask_judge([good]) == ({"decisions": []}, 1), "a good reply is asked for once"
    assert ask_judge(['{"decisions":[{"title":"Contoso "past due""}]}', good]) == ({"decisions": []}, 2)
    assert ask_judge(['{"decisions":[{"title":"cut off', good]) == ({"decisions": []}, 2)
    try:
        ask_judge(["no json here", '{"decisions": [}'])
    except RuntimeError as e:
        assert "returned no JSON" in str(e), e
    else:
        raise AssertionError("two replies that do not parse still fail the check")


def test_notify_dry_run_keeps_nothing():
    # 2026-10-24: `monitor.py notify --dry-run` left its alert row, and the real send with the same key was refused as a duplicate.
    import argparse
    _, pocket = setup()
    saved = E.in_quiet_hours
    E.in_quiet_hours = lambda *a: False

    def notify_cli(dry_run):
        return E.notify_cli(argparse.Namespace(subject="Backups missed", text="Five devices missed backups.", next_step=None, sender=None,
                                               thread_id=A, priority="high", key="backups|resend", dry_run=dry_run))
    try:
        assert notify_cli(True) == 0
        db = E.Store(E.DB_PATH).db
        assert not db.execute("select 1 from alerts where dedupe_key='ext|backups|resend'").fetchone(), "the dry run kept its alert"
        assert pocket.sent == []
        assert notify_cli(False) == 0
        assert pocket.sent == ["Backups missed"], pocket.sent
        assert notify_cli(True) == 0 and notify_cli(False) == 0, "a dry run after the send"
        assert pocket.sent == ["Backups missed"], "the same key still sends once"
    finally:
        E.in_quiet_hours = saved


def test_resolving_in_pocket_closes_the_story():
    # 2026-10-25: Pocket's feedback reports the entry's state ("resolved"), and apply_feedback only closed a story on "resolve",
    # so none of the owner's 58 resolves since 2026-10-19 closed one. The items below are the shape inbox.mjs feedback() returns.
    store, pocket = setup()
    for k in ("story-a", "story-b", "story-c"):
        store.upsert_story({"issue_key": k, "status": "open", "priority": "normal", "new_fact": f"{k} opened."}, None)
    store.commit()
    acked = []
    pocket.feedback = lambda: [
        {"id": "e1", "action": "resolved", "at": "2026-10-25T12:00:03Z", "note": "Sam made this purchase", "title": "Charge", "story": "story-a", "source": "inbox-monitor", "kind": "alert"},
        {"id": "e2", "action": "dismissed", "at": "2026-10-25T12:00:04Z", "note": "", "title": "Dismissed", "story": "story-b", "source": "inbox-monitor", "kind": "alert"},
        {"id": "e3", "action": "resolved", "at": "2026-10-25T12:00:05Z", "note": "", "title": "Later restored", "story": "story-c", "source": "inbox-monitor", "kind": "alert"},
    ]
    pocket.ack = acked.extend
    E.apply_feedback(store)
    status = lambda k: store.story(k)["status"]
    assert [status(k) for k in ("story-a", "story-b", "story-c")] == ["resolved", "open", "resolved"]
    assert any("marked this resolved" in r["fact"] for r in store.events("story-a")), "no feedback event on the story"
    assert acked == ["e1", "e2", "e3"], acked
    pocket.feedback = lambda: [{"id": "e3", "action": "restore", "at": "2026-10-25T12:01:00Z", "note": "", "title": "Later restored", "story": "story-c", "source": "inbox-monitor", "kind": "alert"}]
    E.apply_feedback(store)
    assert status("story-c") == "open", "restore reopens"


def test_the_owner_s_decisions_on_an_entry_the_tidy_took_off_are_applied():
    # Review 2026-11-23 (inbox-04): apply_feedback acked every decision on an entry the tidy pass had once acted on as the
    # tidy's own, so Restore, Not useful and a merge on it were never applied. Only the tidy's own act is skipped now.
    store, pocket = setup()
    for k in ("inv-42", "inv-43", "inv-44", "inv-45"):
        store.upsert_story({"issue_key": k, "status": "open", "priority": "normal", "new_fact": f"{k} opened."}, None)
    store.link("inv-43", B)
    tidied = E.now_utc() - E.dt.timedelta(minutes=10)
    at = lambda minutes: (tidied + E.dt.timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731 - Pocket's form
    for eid, key, verdict in (("e1", "inv-42", "resolved"), ("e3", "inv-43", "handled"), ("e4", "inv-45", "resolved")):
        if verdict == "resolved":  # what tidy() does after Pocket took the entry off
            store.db.execute("update issues set status='resolved' where issue_key=?", (key,))
        store.db.execute("insert into tidy_log(at,entry_id,issue_key,title,verdict,reason,evidence,acted) values(?,?,?,?,?,?,?,?)",
                         (E.iso(tidied), eid, key, f"Invoice {key[-2:]}", verdict, "paid", "[]", 1))
    store.commit()
    acked = []
    pocket.ack = acked.extend
    item = lambda eid, key, action, minutes, **kw: {"id": eid, "action": action, "at": at(minutes), "note": "", "title": f"Invoice {key[-2:]}",  # noqa: E731
                                                     "story": key, "source": "inbox-monitor", "kind": "alert", **kw}
    owner_said = lambda key: [r["fact"] for r in store.events(key) if r["kind"] == "feedback"]  # noqa: E731
    # the tidy's own act, read back on the next run: acked, and not told to the story as the owner's
    pocket.feedback = lambda: [item("e1", "inv-42", "resolved", 0), item("e3", "inv-43", "dismissed", 0)]
    E.apply_feedback(store)
    assert acked == ["e1", "e3"] and owner_said("inv-42") == [], (acked, owner_said("inv-42"))
    # the owner restores e1, then marks it Not useful
    pocket.feedback = lambda: [item("e1", "inv-42", "restore", 2)]
    E.apply_feedback(store)
    assert store.story("inv-42")["status"] == "open", "Restore on a tidied entry reopens its story"
    pocket.feedback = lambda: [item("e1", "inv-42", "not_useful", 3)]
    E.apply_feedback(store)
    assert store.story("inv-42")["not_useful_at"], "Not useful on a tidied entry keeps its story off the list"
    assert store.db.execute("select count(*) from lessons where ref='not_useful:e1'").fetchone()[0] == 1, "no lesson learned"
    # e3, handled by the tidy, restored and then merged into another entry: its story joins that one
    pocket.feedback = lambda: [item("e3", "inv-43", "dismissed", 4, mergedInto="e9", intoStory="inv-44")]
    E.apply_feedback(store)
    joined = store.db.execute("select 1 from story_threads where issue_key='inv-44' and thread_id=?", (B,)).fetchone()
    assert store.story("inv-43")["status"] == "resolved" and joined, "the merge was not applied"
    # e4, resolved by the tidy, restored and resolved again by the owner: the same action, later, is the owner's
    pocket.feedback = lambda: [item("e4", "inv-45", "resolved", 5)]
    E.apply_feedback(store)
    assert any("marked this resolved" in f for f in owner_said("inv-45")), owner_said("inv-45")
    assert acked == ["e1", "e3", "e1", "e1", "e3", "e4"], acked


def test_two_labelled_copies_share_one_entry():
    # 2026-10-28: both copies of a reply labelled in Gmail, folded into one alert; the second follows the first's entry.
    store, pocket = setup()
    for tid in (A, B):
        E.mark_label(store, tid, "incoming")
    store.commit()
    saved = {k: getattr(E, k) for k in ("decide", "in_quiet_hours")}
    try:
        E.decide = lambda store, archive, gmail, batch, until, related=None: [{**notify(b["thread_id"]), "issue_key": "reply"} for b in batch]
        E.in_quiet_hours = lambda *a: False
        _, notified, err = E.process(store, FakeArchive(), None, 7, [A, B], int(NOW) + 60, False, fetch_live=False)
    finally:
        for k, v in saved.items():
            setattr(E, k, v)
    assert err is None and notified == 1, (notified, err)
    rows = store.db.execute("select id, thread_id, status, dedupe_key from alerts order by id").fetchall()
    assert [r["status"] for r in rows] == ["sent", "merged"] and rows[0]["dedupe_key"].endswith("|7"), [tuple(r) for r in rows]
    st = dict(store.db.execute("select thread_id, state from label_sync").fetchall())
    assert st == {rows[0]["thread_id"]: "judged", rows[1]["thread_id"]: f"with:{rows[0]['id']}"}, st


def test_tidy_leaves_a_restored_entry_alone():
    # Restore in Pocket undoes a tidy; the next tidy must not take the entry off again.
    store, _ = setup()

    class Inbox:
        inbox = True
        acted = []

        def inbox_open(self):
            old = "2026-10-01T12:00:00Z"
            return [{"id": "aaaaaaaaaaaa", "kind": "alert", "at": old, "title": "Restored", "story": None, "text": "x"},
                    {"id": "bbbbbbbbbbbb", "kind": "alert", "at": old, "title": "Fresh", "story": None, "text": "y"}]

        def act(self, eid, action, note):
            self.acted.append(eid)
    box = Inbox()
    store.db.execute("insert into tidy_log(at,entry_id,issue_key,title,verdict,reason,evidence,acted) values(?,?,?,?,?,?,?,?)",
                     (E.iso(), "aaaaaaaaaaaa", None, "Restored", "handled", "done", "[]", 1))
    store.commit()
    seen = []
    saved = {k: getattr(E, k) for k in ("pocket_inbox", "call_judge", "tidy_memory")}
    try:
        E.pocket_inbox = lambda: box
        E.tidy_memory = lambda e: []
        E.call_judge = lambda msg, **k: seen.append(msg) or {"entries": [{"id": "bbbbbbbbbbbb", "verdict": "resolved", "reason": "over"}]}
        out = E.tidy(store, FakeTidyArchive())
    finally:
        for k, v in saved.items():
            setattr(E, k, v)
    assert out["restored"] == 1 and box.acted == ["bbbbbbbbbbbb"], (out, box.acted)
    assert "aaaaaaaaaaaa" not in seen[0], "the restored entry was sent to the tidy judge"


class FakeTidyArchive:
    class db:
        @staticmethod
        def execute(*a):
            return []


def test_a_decision_turn_carries_the_newest_alerts_and_the_related_ones():
    alerts = [{"issue_key": f"story-{i}", "title": f"Topic {i}"} for i in range(12)]
    alerts.append({"issue_key": "harbor-hoa-gate-outage", "title": "Harbor HOA gate cameras down"})
    alerts.append({"issue_key": None, "title": "Daily report"})
    batch = set(E.tokens("Re: Harbor gate still offline")) | {"jordan"}
    kept = E.relevant_alerts(alerts, batch, common=set())
    assert [a["issue_key"] for a in kept] == [f"story-{i}" for i in range(E.RECENT_ALERTS_ALWAYS)] + ["harbor-hoa-gate-outage"], kept
    # a word every story shares does not make an alert related
    assert E.relevant_alerts(alerts, batch, common={"harbor", "gate"})[-1]["issue_key"] == f"story-{E.RECENT_ALERTS_ALWAYS - 1}"


# ---------------------------------------------------------------- runs that end badly (1.124.1)
GATE, INVOICE, GATE2 = "18f0aa01b2c3d4f1", "18f0aa01b2c3d4f2", "18f0aa01b2c3d4f3"
MAIL = {GATE: ("Gate down", "The gate is down."), INVOICE: ("Invoice 7", "Invoice 7 attached."),
        GATE2: ("Gate still down", "Gate still down, residents locked out.")}


def die():
    """The process ends here with no finally and no commit: the runner's 30-minute SIGKILL, or the machine going down."""
    os.kill(os.getpid(), signal.SIGKILL)


class LedgerPocket:
    """Pocket as it looks from more than one process: entries kept in a file, and an alert whose dedupe key Pocket already
    has comes back as a duplicate and adds nothing (POST /api/inbox, inbox.mjs add). `die_after_send` ends the process
    once the entry is in, before the watcher can record that it went."""
    kind = "pocket"

    def __init__(self, path, die_after_send=False):
        self.path, self.die_after_send = Path(path), die_after_send
        self.down = self.slow = False  # not answering at all; or (1.124.2) storing the entry and answering too late
        self.tries = 0

    def entries(self):
        return [json.loads(x) for x in self.path.read_text().splitlines()] if self.path.exists() else []

    def send_alert(self, a, pocket_url=None, held_note=False):
        self.tries += 1
        if self.down:
            raise RuntimeError("pocket-inbox add: Pocket is not answering")
        if any(e["dedupe"] == a["dedupe_key"] for e in self.entries()):
            return "duplicate"
        with self.path.open("a") as f:
            f.write(json.dumps({"title": a["subject"], "dedupe": a["dedupe_key"]}) + "\n")
        if self.die_after_send:
            die()
        if self.slow:
            raise subprocess.TimeoutExpired(["node", "pocket-inbox.mjs", "add"], 30)  # delivery.py's _node
        return "e"


class LedgerArchive(FakeArchive):
    def thread(self, tid, until):
        subject, body = MAIL[tid]
        return [{"thread_id": tid, "message_id": f"m-{tid}", "subject": subject, "labels": "[]", "ts": NOW - 60,
                 "sender": "site@example.com", "recipients": "alex@example.com", "from_owner": 0, "body": body}]


def gate_decision(tid):
    key, fact = ("inv-7", "Invoice 7 is due.") if tid == INVOICE else ("gate", "Residents are locked out." if tid == GATE2 else "The gate is down.")
    return E.validate_story_fields({"thread_id": tid, "action": "notify", "issue_key": key, "title": MAIL[tid][0], "status": "open",
                                    "priority": "high", "confidence": 0.9, "new_fact": fact, "user_message": fact,
                                    "evidence": [{"message_id": f"m-{tid}"}]}, {f"m-{tid}"})


def run_setup(die_after_send=False):
    """A state directory and the fakes run() needs: a mail source that reports what `MAILED` holds, the judge above, a
    Pocket in a file, and nothing that would call a model or Pocket's own commands."""
    store, _ = setup()
    store.db.execute("delete from backlog")
    store.commit()
    store.db.close()
    pocket = LedgerPocket(E.STATE / "pocket.jsonl", die_after_send)
    E.DELIVERIES = [pocket]
    mailed = []

    class Mail:
        def cursor_ok(self, c):
            return True

        def profile_history_id(self):
            return "t:2"

        def changed_threads(self, cursor):
            got = set(mailed)
            mailed.clear()
            return got, "t:2", False

    real_process = E.process

    def process(store, archive, gmail, run_id, todo, until, dry_run, fetch_live, cursor_note="", awake=False):
        return real_process(store, LedgerArchive(), gmail, run_id, todo, until, dry_run, False, cursor_note, awake)
    E.gmail_client, E.process = Mail, process
    E.decide = lambda store, archive, gmail, batch, until, related=None: [gate_decision(b["thread_id"]) for b in batch]
    E.group_bundles = lambda bundles, related: [[b] for b in bundles]
    E.in_quiet_hours = lambda *a: False
    E.learn_safely = lambda *a, **k: None
    E.sync_memory = lambda *a, **k: 0
    E.heartbeat = lambda *a, **k: None
    E.tidy_due = lambda *a, **k: False
    E.scheduled = lambda *a, **k: None
    s = E.Store(E.DB_PATH)
    s.set("history_cursor", "t:1")
    s.commit()
    s.db.close()
    return pocket, mailed


RUN_FAKES = ("process", "gmail_client", "decide", "group_bundles", "in_quiet_hours", "learn_safely", "sync_memory", "heartbeat", "tidy_due", "scheduled")


def with_run_fakes(fn):
    saved = {k: getattr(E, k) for k in RUN_FAKES}
    try:
        return fn()
    finally:
        for k, v in saved.items():
            setattr(E, k, v)


def in_child(fn):
    """fn() in a forked child, the way Pocket's runner starts the watcher: how it ended ("exit <code>" or "killed <signal>"),
    and the traceback if it raised (written to a file, since its output may be the thing that is gone)."""
    err = E.STATE / "child-error.txt"
    sys.stdout.flush()  # or the child prints what the parent had not written yet
    sys.stderr.flush()
    pid = os.fork()
    if pid == 0:
        code = 70
        try:
            code = fn() or 0
        except BaseException:  # noqa: BLE001
            err.write_text(traceback.format_exc())
        os._exit(code)
    _, status = os.waitpid(pid, 0)
    how = f"killed {os.WTERMSIG(status)}" if os.WIFSIGNALED(status) else f"exit {os.WEXITSTATUS(status)}"
    return how, err.read_text() if err.exists() else ""


def alerts_now():
    s = E.Store(E.DB_PATH)
    try:
        return {r["dedupe_key"].split("|")[0] + ("" if r["status"] != "merged" else "+"): r["status"] for r in s.db.execute("select dedupe_key, status from alerts")}
    finally:
        s.db.close()


def test_an_alert_left_queued_by_a_killed_run_goes_out_at_the_next_run():
    # Review 2026-11-23 (inbox-01): batch 1's alert is committed 'queued' and goes out only at the end of the run. A run killed
    # in between (here while batch 2 is judged) left it queued for good, and every later alert on the story folded into it.
    def check():
        pocket, mailed = run_setup()
        s = E.Store(E.DB_PATH)  # two threads an earlier check found, the gate first
        s.db.executemany("insert into backlog(thread_id,added_at) values(?,?)", [(GATE, "2026-11-23T10:00:00Z"), (INVOICE, "2026-11-23T10:00:01Z")])
        s.commit()
        s.db.close()
        judge = E.decide

        def decide(store, archive, gmail, batch, until, related=None):
            if batch[0]["thread_id"] == INVOICE:
                die()
            return judge(store, archive, gmail, batch, until, related)
        E.decide = decide
        how, err = in_child(lambda: E.run(False, False))
        mailed.clear()  # the child reported it; a fork does not share the list back
        assert how == "killed 9", (how, err)
        assert alerts_now() == {"gate": "queued"} and pocket.entries() == [], (alerts_now(), pocket.entries())
        E.decide = judge
        assert E.run(False, False) == 0  # the next check, with no new mail of its own
        assert [e["title"] for e in pocket.entries()] == ["Gate down", "Invoice 7"], pocket.entries()
        assert alerts_now() == {"gate": "sent", "inv-7": "sent"}, alerts_now()
        mailed.append(GATE2)  # later mail on the story is a new alert, not folded into one that never left
        assert E.run(False, False) == 0
        assert [e["title"] for e in pocket.entries()] == ["Gate down", "Invoice 7", "Gate still down"], pocket.entries()
    with_run_fakes(check)


def test_an_alert_sent_just_before_the_run_was_killed_is_not_sent_again():
    # The kill lands after Pocket took the entry and before the watcher recorded it: the next run sends it again with the
    # same dedupe key, and Pocket answers that it already has it.
    def check():
        pocket, mailed = run_setup(die_after_send=True)
        mailed.append(GATE)
        how, err = in_child(lambda: E.run(False, False))
        mailed.clear()  # the child reported it; a fork does not share the list back
        assert how == "killed 9", (how, err)
        assert alerts_now() == {"gate": "queued"} and len(pocket.entries()) == 1, (alerts_now(), pocket.entries())
        pocket.die_after_send = False
        assert E.run(False, False) == 0
        assert alerts_now() == {"gate": "sent"}, alerts_now()
        assert [e["title"] for e in pocket.entries()] == ["Gate down"], pocket.entries()
    with_run_fakes(check)


def test_an_alert_pocket_could_not_take_is_sent_again_at_the_next_run():
    # 1.124.2: an alert whose delivery failed (Pocket not answering, as during its own restart) was marked 'failed' and
    # never tried again, so it reached only the watcher's own store.
    def check():
        pocket, mailed = run_setup()
        pocket.down = True
        mailed.append(GATE)
        assert E.run(False, False) == 0
        assert alerts_now() == {"gate": "failed"} and pocket.entries() == [], (alerts_now(), pocket.entries())
        pocket.down = False
        assert E.run(False, False) == 0  # the next check, with no new mail of its own
        assert alerts_now() == {"gate": "sent"} and [e["title"] for e in pocket.entries()] == ["Gate down"], (alerts_now(), pocket.entries())
        tries = pocket.tries
        assert E.run(False, False) == 0 and pocket.tries == tries, "a sent alert is not sent again"
    with_run_fakes(check)


def test_an_alert_pocket_took_but_answered_too_late_for_is_not_listed_twice():
    # Review 2026-11-23 (inbox-06): Pocket stores the entry, then waits on the push and the email before it answers; past the
    # command's 30 seconds the watcher recorded the alert as failed. The next run sends it again under the same key, Pocket
    # answers that it already has it, and the watcher records it as sent.
    def check():
        pocket, mailed = run_setup()
        pocket.slow = True
        mailed.append(GATE)
        assert E.run(False, False) == 0
        assert alerts_now() == {"gate": "failed"} and len(pocket.entries()) == 1, (alerts_now(), pocket.entries())
        pocket.slow = False
        assert E.run(False, False) == 0
        assert alerts_now() == {"gate": "sent"} and len(pocket.entries()) == 1, (alerts_now(), pocket.entries())
    with_run_fakes(check)


def test_an_alert_pocket_keeps_refusing_is_tried_a_few_times_then_left():
    def check():
        pocket, mailed = run_setup()
        pocket.down = True
        mailed.append(GATE)
        for _ in range(E.FAILED_TRIES + 2):
            assert E.run(False, False) == 0
        assert pocket.tries == E.FAILED_TRIES, f"{pocket.tries} tries"
        assert alerts_now() == {"gate": "failed"}, alerts_now()
        assert f"after {E.FAILED_TRIES} tries" in E.LOG_PATH.read_text()
        # a failure older than the retries (before 1.124.2) or one past Pocket's day of duplicate keys is left alone too
        s = E.Store(E.DB_PATH)
        s.queue_alert("inv-7|old", issue_key="inv-7", thread_id=INVOICE, kind="notify", priority="high", text="Invoice 7.", subject="Invoice 7",
                      sender="site@example.com", status="failed")
        s.queue_alert("inv-8|late", issue_key="inv-8", thread_id=INVOICE, kind="notify", priority="high", text="Invoice 8.", subject="Invoice 8",
                      sender="site@example.com", status="failed")
        s.db.execute("update alerts set tries=1, created_at=? where dedupe_key='inv-8|late'", (E.iso(E.now_utc() - E.dt.timedelta(hours=23)),))
        s.commit()
        s.db.close()
        pocket.down = False
        tries = pocket.tries
        assert E.run(False, False) == 0 and pocket.tries == tries and pocket.entries() == [], (pocket.tries, pocket.entries())
    with_run_fakes(check)


def test_an_alert_another_channel_took_is_still_sent_to_pocket():
    # 1.124.3: with Telegram (or email) beside Pocket, an alert Pocket refused but Telegram took was recorded as sent, so it
    # was never tried again and never reached the Inbox. Pocket alone is tried again (it knows the alert by its key);
    # Telegram is not sent twice.
    def check():
        pocket, mailed = run_setup()
        tg = FakePocket()
        tg.kind = "telegram"
        E.DELIVERIES = [pocket, tg]
        pocket.down = True
        mailed.append(GATE)
        assert E.run(False, False) == 0
        assert pocket.entries() == [] and tg.sent == ["Gate down"], (pocket.entries(), tg.sent)
        pocket.down = False
        E.in_quiet_hours = lambda *a: True  # quiet hours: it waits, and is not held for the morning's send on every channel
        assert E.run(False, False) == 0
        assert alerts_now() == {"gate": "sent"} and pocket.entries() == [], (alerts_now(), pocket.entries())
        E.in_quiet_hours = lambda *a: False
        assert E.run(False, False) == 0
        assert [e["title"] for e in pocket.entries()] == ["Gate down"] and tg.sent == ["Gate down"], (pocket.entries(), tg.sent)
        assert alerts_now() == {"gate": "sent"}, alerts_now()
        tries = pocket.tries
        assert E.run(False, False) == 0 and pocket.tries == tries, "once in, it is not sent again"
    with_run_fakes(check)


def test_a_look_ahead_pocket_could_not_take_is_sent_again():
    # 1.124.3: the retries of 1.124.2 covered alerts only. A look-ahead whose delivery failed (or that a killed run left
    # queued) was never sent: the next look-ahead run finds its key taken and makes none.
    store, _ = setup()

    class LookaheadPocket(FakePocket):
        down = True

        def send_lookahead(self, a, pocket_url=None, items=None):
            if self.down:
                raise RuntimeError("pocket-inbox add: Pocket is not answering")
            self.sent.append(a["subject"])
            return "e"
    pocket = LookaheadPocket()
    E.DELIVERIES = [pocket]
    failed = store.queue_alert("checkin|2026-11-23|morning", issue_key=None, thread_id="", kind="checkin", priority="high", text="Invoice 7 is due Friday.",
                               subject="Look-ahead · Mon 8 AM", sender="Assistant (inv-7)", status="queued")
    assert not E.deliver(store, failed, None, False)
    store.queue_alert("checkin|2026-11-23|evening", issue_key=None, thread_id="", kind="checkin", priority="high", text="The gate visit is tomorrow.",
                      subject="Look-ahead · Mon 5 PM", sender="Assistant (gate)", status="queued")  # a run killed before it went
    store.commit()
    saved = E.in_quiet_hours
    try:
        E.in_quiet_hours = lambda *a: True  # in quiet hours it waits, and is not held among the alerts
        assert E.deliver_left_queued(store, False) == 0
        st = [r[0] for r in store.db.execute("select status from alerts order by id")]
        assert st == ["failed", "queued"], st
        E.in_quiet_hours = lambda *a: False
        pocket.down = False
        assert E.deliver_left_queued(store, False) == 2
    finally:
        E.in_quiet_hours = saved
    assert sorted(pocket.sent) == ["Look-ahead · Mon 5 PM", "Look-ahead · Mon 8 AM"], pocket.sent
    assert all(r["status"] == "sent" for r in store.db.execute("select status from alerts"))


def test_a_new_fact_folded_into_an_alert_that_never_left_takes_it_out():
    # process() on its own (no start-of-run recovery): the stuck alert goes out with the new fact instead of absorbing it.
    store, pocket = setup()
    store.queue_alert("gate|old", issue_key="gate", thread_id=GATE, kind="notify", priority="high", text="The gate is down.", subject="Gate down",
                      sender="site@example.com", status="queued")
    store.commit()
    saved = {k: getattr(E, k) for k in ("decide", "in_quiet_hours", "group_bundles")}
    try:
        E.decide = lambda store, archive, gmail, batch, until, related=None: [gate_decision(b["thread_id"]) for b in batch]
        E.in_quiet_hours = lambda *a: False
        _, notified, err = E.process(store, LedgerArchive(), None, 2, [GATE2], int(NOW) + 60, False, fetch_live=False)
    finally:
        for k, v in saved.items():
            setattr(E, k, v)
    assert (notified, err) == (1, None) and pocket.sent == ["Gate still down"], (notified, err, pocket.sent)
    assert sorted(r["status"] for r in store.db.execute("select status from alerts")) == ["merged", "sent"]


def test_a_late_alert_waits_out_quiet_hours_and_one_on_a_resolved_story_is_dropped():
    store, pocket = setup()
    for key, prio in (("gate", "high"), ("fire", "critical"), ("inv-7", "normal")):
        store.queue_alert(f"{key}|f1", issue_key=key, thread_id=A, kind="notify", priority=prio, text=f"{key}.", subject=key, sender="x@example.com", status="queued")
    store.upsert_story({"issue_key": "inv-7", "status": "resolved", "priority": "normal", "new_fact": "Paid."}, None)
    store.db.execute("update issues set updated_at=? where issue_key='inv-7'", (E.iso(E.now_utc() + E.dt.timedelta(seconds=5)),))
    store.commit()
    saved = E.in_quiet_hours
    E.in_quiet_hours = lambda *a: True
    try:
        assert E.deliver_left_queued(store, False) == 1
    finally:
        E.in_quiet_hours = saved
    assert statuses(store) == {"gate": "held", "fire": "sent", "inv-7": "superseded"}, statuses(store)
    assert pocket.sent == ["fire"], pocket.sent


def test_a_dry_run_leaves_an_unsent_alert_for_the_next_real_check():
    # 1.124.3: deliver_left_queued sent a queued alert through deliver(dry_run=True), which marks it 'dry-run', so the
    # real check after a dry run never sent it.
    store, pocket = setup()
    store.queue_alert("gate|f1", issue_key="gate", thread_id=A, kind="notify", priority="high", text="The gate is down.", subject="Gate down",
                      sender="site@example.com", status="queued")
    store.commit()
    saved = E.in_quiet_hours
    E.in_quiet_hours = lambda *a: False
    try:
        n = E.deliver_left_queued(store, True)
        assert n == 0 and statuses(store) == {"gate": "queued"} and pocket.sent == [], (n, statuses(store), pocket.sent)
        assert E.deliver_left_queued(store, False) == 1
    finally:
        E.in_quiet_hours = saved
    assert statuses(store) == {"gate": "sent"} and pocket.sent == ["Gate down"], (statuses(store), pocket.sent)


def test_a_closed_output_pipe_does_not_end_the_run():
    # Review 2026-11-23 (inbox-03): a Pocket restart during a check leaves the watcher running with nobody reading its
    # stdout and stderr. Its next log line raised BrokenPipeError and the run stopped wherever it was.
    def check():
        pocket, mailed = run_setup()
        mailed.append(GATE)

        def orphaned():
            r, w = os.pipe()
            os.close(r)  # the daemon that read the pipe is gone
            os.dup2(w, 1)
            os.dup2(w, 2)
            return E.run(False, False)
        how, err = in_child(orphaned)
        assert how == "exit 0", (how, err)
        assert alerts_now() == {"gate": "sent"} and [e["title"] for e in pocket.entries()] == ["Gate down"], (alerts_now(), pocket.entries())
        logged = E.LOG_PATH.read_text()
        assert "changed threads: 1" in logged and "run 1 done" in logged, logged
    with_run_fakes(check)


# 1.131: email triggers. The watcher forwards new mail to Pocket, which matches it against the owner's rules.
def raw_message(mid, tid, age_s=60, labels=("INBOX",), filename=None):
    payload = {"mimeType": "text/plain", "headers": [{"name": "From", "value": "Billing <billing@example.com>"},
               {"name": "To", "value": "alex@example.com"}, {"name": "Subject", "value": f"Invoice {mid}"}],
               "body": {"data": "SW52b2ljZSBhdHRhY2hlZC4="}}  # "Invoice attached."
    if filename:
        payload = {"mimeType": "multipart/mixed", "headers": payload["headers"], "parts": [
            {"mimeType": "text/plain", "body": {"data": "SW52b2ljZSBhdHRhY2hlZC4="}},
            {"mimeType": "application/pdf", "filename": filename, "body": {"attachmentId": "x"}}]}
    return {"id": mid, "threadId": tid, "internalDate": str(int((NOW - age_s) * 1000)), "labelIds": list(labels), "payload": payload}


class MailGmail:
    def __init__(self, threads):
        self.threads = threads

    def thread_raw(self, tid):
        return self.threads[tid]


class MailArchive(FakeArchive):
    def __init__(self, known=()):
        self.ids = set(known)

    def known(self, ids):
        return {i for i in ids if i in self.ids}

    def add(self, rows):
        self.ids |= {r["message_id"] for r in rows}


class MailPocket(FakePocket):
    def __init__(self, rules=1, fail=False):
        super().__init__()
        self.rules, self.fail, self.forwarded = rules, fail, []

    def inbox_open(self):
        return []

    def mail_rules(self):
        return self.rules

    def forward_mail(self, messages):
        if self.fail:
            raise RuntimeError("Pocket is restarting")
        self.forwarded.append(messages)
        return len(messages)


def mail_run(store, gmail, archive):
    saved = {k: getattr(E, k) for k in ("decide", "in_quiet_hours", "group_bundles")}
    try:
        E.decide = lambda store, archive, gmail, batch, until, related=None: []
        E.in_quiet_hours = lambda *a: False
        E.group_bundles = lambda bundles, related: [[b] for b in bundles]
        return E.process(store, archive, gmail, 1, list(gmail.threads), int(NOW) + 60, False, fetch_live=True)
    finally:
        for k, v in saved.items():
            setattr(E, k, v)


def test_new_mail_goes_to_pocket_once_and_waits_when_pocket_cannot_take_it():
    store, _ = setup()
    gmail = MailGmail({A: [raw_message("old", A, age_s=3 * 86400), raw_message("seen", A), raw_message("new", A, filename="inv-7.pdf")],
                       B: [raw_message("junk", B, labels=("SPAM",))]})
    pocket = MailPocket(fail=True)
    E.DELIVERIES = [pocket]
    mail_run(store, gmail, MailArchive(known={"seen"}))
    pending = [json.loads(row[0]) for row in store.db.execute("select event from mail_outbox")]
    assert [m["id"] for m in pending] == ["new"], pending
    m = pending[0]
    assert m["from"] == "Billing <billing@example.com>" and m["subject"] == "Invoice new" and m["attachments"] == ["inv-7.pdf"], m
    assert "Invoice attached." in m["body"] and not m["fromOwner"] and m["gmail"].endswith(A), m

    # Pocket is back and the owner has since removed every rule: the kept message still goes, once.
    pocket.fail, pocket.rules = False, 0
    mail_run(store, MailGmail({}), MailArchive())
    assert [[x["id"] for x in batch] for batch in pocket.forwarded] == [["new"]], pocket.forwarded
    assert store.db.execute("select count(*) from mail_outbox").fetchone()[0] == 0
    mail_run(store, gmail, MailArchive(known={"old", "seen", "new", "junk"}))
    assert len(pocket.forwarded) == 1, pocket.forwarded


def test_no_rules_means_no_mail_leaves_the_watcher():
    store, _ = setup()
    pocket = MailPocket(rules=0)
    E.DELIVERIES = [pocket]
    mail_run(store, MailGmail({A: [raw_message("new", A)]}), MailArchive())
    assert pocket.forwarded == [] and store.get("mail_forward_pending", "[]") == "[]"

def test_rule_lookup_outage_and_archive_crash_keep_mail():
    store, _ = setup()
    class Offline(MailPocket):
        def mail_rules(self):
            raise RuntimeError("offline")
    E.DELIVERIES = [Offline()]
    archive = MailArchive()
    gmail = MailGmail({A: [raw_message("saved", A, labels=("Label_27",))]})
    mail_run(store, gmail, archive)
    assert archive.known(["saved"])
    pocket = MailPocket()
    E.DELIVERIES = [pocket]
    gmail.label_map = lambda: {"Label_27": "Billing"}
    mail_run(store, gmail, archive)
    assert [m["labels"] for batch in pocket.forwarded for m in batch] == [["Label_27", "Billing"]]
    class Broken(MailArchive):
        def add(self, rows):
            raise RuntimeError("archive unavailable")
    try:
        mail_run(store, MailGmail({A: [raw_message("crash", A)]}), Broken())
    except RuntimeError:
        pass
    assert store.db.execute("select id from mail_outbox").fetchone()[0] == "crash"


def test_previous_pending_mail_migrates_once_with_bounded_headers():
    store, _ = setup()
    dbfile = store.db.execute("pragma database_list").fetchone()[2]
    store.set("mail_forward_pending", json.dumps([{"id": "old", "subject": "S" * 9999}]))
    store.commit()
    store.db.close()
    for _ in range(2):
        reopened = E.Store(Path(dbfile))
        rows = reopened.db.execute("select event from mail_outbox").fetchall()
        assert len(rows) == 1 and len(json.loads(rows[0][0])["subject"]) == 300
        assert reopened.get("mail_forward_pending") == "[]"
        reopened.db.close()


def test_bounded_mail_batches_resume_after_partial_success():
    store, _ = setup()
    messages = [{"id": str(i), "body": "é" * 4000} for i in range(510)]
    E.stage_mail(store, messages)
    accepted = []
    class Receiver(MailPocket):
        def forward_mail(self, batch):
            assert len(batch) <= 500 and len(json.dumps({"messages": batch}).encode()) <= 2 * 1024 * 1024
            if accepted and self.fail:
                raise RuntimeError("retry")
            accepted.extend(m["id"] for m in batch)
            return len(batch)
    pocket = Receiver(fail=True)
    E.DELIVERIES = [pocket]
    E.forward_mail(store, None, True)
    assert 0 < len(accepted) < len(messages)
    pocket.fail = False
    E.forward_mail(store, None, True)
    assert accepted == [m["id"] for m in messages]


def test_answer_then_resolve_is_archived_by_the_check_that_reads_the_answer():
    """1.175.4, through run(): the owner answers a thread and presses Resolved; the next check finds the thread changed. Its
    first label pass cannot tell whose mail that is and leaves the label; the check reads the mail; its end-of-run pass
    archives the thread they answered and leaves in the inbox the one where someone else wrote."""
    def check():
        pocket, mailed = run_setup()
        ago = lambda m: E.iso(E.now_utc() - E.dt.timedelta(minutes=m))  # noqa: E731
        link = "https://mail.google.com/mail/u/0/#all/"
        labels = {GATE: {"L1", "INBOX"}, INVOICE: {"L1", "INBOX"}}

        class LabelMail(E.gmail_client):
            def label_access(self):
                return None

            def label_id(self, name, create=True):
                return "L1"

            def labelled_threads(self, label_id, cap):
                return {t for t, ls in labels.items() if label_id in ls}

            def label_thread(self, tid, add=(), remove=()):
                labels[tid] = (labels.get(tid, set()) | set(add)) - set(remove)

            def label_threads(self, changes):
                for tid, add, remove in changes:
                    self.label_thread(tid, add, remove)
                return {c[0] for c in changes}

            def thread_label_ids(self, tid):
                return set(labels.get(tid, set()))
        E.gmail_client = LabelMail
        E.decide = lambda store, archive, gmail, batch, until, related=None: [E.validate_story_fields(
            {"thread_id": b["thread_id"], "action": "ignore", "issue_key": "gate" if b["thread_id"] == GATE else "inv-7", "confidence": 0.9}, set()) for b in batch]
        pocket.inbox_open = lambda: []  # both entries were finished two minutes ago
        pocket.inbox_finished = lambda: [{"id": f"e{i}", "gmail": link + t, "state": "resolved", "actedAt": ago(2)} for i, t in enumerate((GATE, INVOICE))]
        s = E.Store(E.DB_PATH)
        s.set("label_baseline", ago(600))
        run = s.db.execute("insert into runs(started_at) values(?)", (ago(61),)).lastrowid  # the check that put them on the list
        for t in (GATE, INVOICE):
            s.record_decision(run, t, {"issue_key": t, "action": "notify"})
            s.db.execute("insert into label_sync(thread_id,state,at) values(?,?,?)", (t, "synced", ago(59)))
        s.db.execute("update decisions set created_at=?", (ago(60),))
        s.commit()
        s.db.close()
        a = E.Archive()  # what reading the threads puts in the mail archive: the owner answered one, the sender wrote on the other
        a.add([{"message_id": f"r-{t}", "thread_id": t, "ts": int(NOW) - 180, "date": "", "sender": "x", "recipients": "", "subject": MAIL[t][0],
                "labels": "[]", "from_owner": int(t == GATE), "body": "", "addressed": "to"} for t in (GATE, INVOICE)])
        a.db.commit()
        a.db.close()
        mailed.extend([GATE, INVOICE])
        assert E.run(False, False) == 0
        assert labels[GATE] == set(), f"answered and resolved: archived by the same check: {labels[GATE]}"
        assert labels[INVOICE] == {"INBOX"}, f"someone else wrote: the label comes off, the thread stays: {labels[INVOICE]}"
        assert pocket.entries() == [], "nothing new went on the list"
    with_run_fakes(check)


def test_the_judges_ask_and_the_storys_deadline_reach_the_delivery():
    # 1.190: `ask` is the judge's own summary line. It is kept with the alert as plain text on one line (a citation becomes its
    # label) and handed to the delivery with the alert's next step and the open story's deadline.
    assert E.clean_ask("  Pat asks for payment\n of [invoice 42](msg:18f0aa01b2c3d4e5) by Friday. ") == "Pat asks for payment of invoice 42 by Friday."
    assert E.clean_ask(None) is None and E.clean_ask("   ") is None and E.clean_ask(7) is None
    assert len(E.clean_ask("x" * 900)) == 400
    store, pocket = setup()
    seen = []
    pocket.send_alert = lambda a, pocket_url=None, held_note=False: seen.append(dict(a)) or "e"
    saved = {k: getattr(E, k) for k in ("decide", "in_quiet_hours", "group_bundles")}

    def decide(store, archive, gmail, batch, until, related=None):
        out = []
        for b in batch:
            d = notify(b["thread_id"])
            if b["thread_id"] == A:
                d.update(E.validate_story_fields({**d, "ask": "Pat asks for payment of [invoice 42](msg:18f0aa01b2c3d4e5) by Friday.", "next_step": "Check whether invoice 42 is paid.",
                                                  "deadline": "2026-03-27T17:00:00-04:00"}, {f"m-{A}"}))
            out.append(d)
        return out
    try:
        E.decide, E.in_quiet_hours, E.group_bundles = decide, (lambda *a: False), (lambda bundles, related: [[b] for b in bundles])
        evaluated, notified, error = E.process(store, FakeArchive(), None, 1, [A, B], int(NOW) + 60, False, fetch_live=False)
    finally:
        for k, v in saved.items():
            setattr(E, k, v)
    assert (evaluated, notified, error) == (2, 2, None), (evaluated, notified, error)
    by = {a["issue_key"]: a for a in seen}
    assert by["story-e5"]["ask"] == "Pat asks for payment of invoice 42 by Friday.", by["story-e5"]
    assert by["story-e5"]["next_step"] == "Check whether invoice 42 is paid." and by["story-e5"]["due"] == "2026-03-27T17:00:00-04:00", by["story-e5"]
    assert by["story-e6"]["ask"] is None and by["story-e6"]["due"] is None, by["story-e6"]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
