"""The Pocket Inbox label kept in step with the Inbox, both ways, and Check now (1.75), against a fake mailbox and a fake
Pocket. No Gmail, model or network.

    python3 tests/test_label.py
"""
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from inbox_monitor import config as cfgmod  # noqa: E402
from inbox_monitor import engine as E  # noqa: E402

RUN = E.run  # test_check_now_runs_once stands in for it
A, B, Z = "18f0aa01b2c3d4e5", "18f0aa01b2c3d4e6", "18f0aa01b2c3d4e7"  # Gmail thread ids are hex


class FakeGmail:
    def __init__(self, writable=True):
        self.labels: dict[str, set[str]] = {}  # thread -> label ids
        self.made = []
        self.writable = writable

    def label_access(self):
        return None if self.writable else "the Gmail sign-in is read-only"

    def label_id(self, name, create=True):
        if "L1" in self.made:
            return "L1"
        if not create:
            return None
        self.made.append("L1")
        return "L1"

    def labelled_threads(self, label_id, cap):
        return {t for t, ls in self.labels.items() if label_id in ls}

    def label_thread(self, tid, add=(), remove=()):
        ls = self.labels.setdefault(tid, set())
        ls |= set(add)
        ls -= set(remove)

    def label_threads(self, changes):
        for tid, add, remove in changes:
            self.label_thread(tid, add, remove)
        return {c[0] for c in changes}

    def thread_label_ids(self, tid):
        self.read = getattr(self, "read", []) + [tid]
        return set(self.labels.get(tid, set()))


class FakePocket:
    inbox = True
    kind = "pocket"

    def __init__(self):
        self.entries = []  # open entries: {id, gmail}
        self.acted = []

    def inbox_open(self):
        return list(self.entries)

    def act(self, eid, action, note):
        self.acted.append((eid, action))
        self.entries = [e for e in self.entries if e["id"] != eid]

    def entry(self, eid, tid):
        self.entries.append({"id": eid, "gmail": f"https://mail.google.com/mail/u/0/#all/{tid}"})


def setup():
    d = Path(tempfile.mkdtemp())
    (d / "config.toml").write_text('[owner]\nname = "Alex"\nemail = "alex@example.com"\ntimezone = "UTC"\n\n[judge]\nkind = "claude"\nmodel = "sonnet"\n')
    E.configure(cfgmod.load(d / "config.toml"))
    pocket = FakePocket()
    E.DELIVERIES = [pocket]
    return E.Store(d / "state" / "m.sqlite"), FakeGmail(), pocket


def states(store):
    return dict(store.db.execute("select thread_id, state from label_sync").fetchall())


def test_both_ways():
    store, g, p = setup()
    assert E.DEFAULTS["gmailLabel"] == {"enabled": True}, "on by default"
    p.entry("e1", A)
    g.labels[Z] = {"L1"}  # labelled before the sync began
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == set(), "the first sync brings nothing in"
    assert g.labels[A] == {"L1"} and states(store) == {A: "synced", Z: "judged"}, states(store)
    # the owner labels B in Gmail (with Move to: it left the inbox): it comes in, back in INBOX too
    g.labels[B] = {"L1"}
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == {B}
    assert g.labels[B] == {"L1", "INBOX"} and states(store)[B] == "incoming"
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == set(), "taken up once"
    bundle = {"thread_id": B, "subject": "Quote request", "messages": [{"message_id": "m1", "from": "Pat <pat@vendor.example>", "body": "", "from_owner": False}]}
    E.mark_added(store, [bundle])
    assert bundle.get("added_in_gmail") and not E.firstpass_eligible(store, bundle, [], set())
    dec = E.validate_story_fields({"thread_id": B, "action": "ignore", "issue_key": "b", "confidence": 0.1, "priority": "low", "status": "resolved"}, set())
    E.added_decision(dec, bundle)
    assert dec["action"] == "notify" and dec["priority"] == "normal" and dec["status"] == "open" and dec["evidence"][0]["message_id"] == "m1"
    assert "Quote request" in dec["user_message"]
    # its alert reaches Pocket: in step
    p.entry("e2", B)
    E.label_sync(store, g, bring_in=False, dry_run=False)
    assert states(store)[B] == "synced"
    # resolved in Pocket: the label comes off in Gmail
    p.entries = [e for e in p.entries if e["id"] != "e1"]
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert "L1" not in g.labels[A] and A not in states(store)
    # the owner takes the label off B in Gmail: the entry leaves the list (dismissed)
    g.labels[B].discard("L1")
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert p.acted == [("e2", "dismiss")] and B not in states(store)
    # restored in Pocket: labelled again
    p.entry("e2", B)
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert "L1" in g.labels[B]
    assert Z in states(store) and "L1" in g.labels[Z], "the label the owner had before is never touched"


def test_folded_thread_follows_its_entry():
    # 2026-10-28: the owner labelled two copies of a contact's reply (his and the "Sent to the assistant only" one); the judge folded the second
    # into the first's alert, the entry linked only the first, and when it was finished the second kept the label for good,
    # never on the list.
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)
    g.labels[A], g.labels[B] = {"L1"}, {"L1"}
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == {A, B}
    aid = store.queue_alert("k|added|m1|1", issue_key="k", thread_id=A, kind="notify", priority="normal", text="t", next_step=None,
                            subject="s", sender="x", status="queued")
    E.mark_label(store, A, "judged")
    E.mark_label(store, B, f"with:{aid}")
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert states(store)[B] == f"with:{aid}" and "L1" in g.labels[B], "waits while the alert has not gone out"
    store.mark_sent(aid, None, None)
    p.entry("e1", A)
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert states(store) == {A: "synced", B: f"with:{aid}"} and "L1" in g.labels[B], "in step with the entry it joined"
    p.entries = []  # finished in Pocket
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert "L1" not in g.labels[A] and "L1" not in g.labels[B] and states(store) == {}, (g.labels, states(store))
    # labelled again later: brought in afresh
    g.labels[B].add("L1")
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == {B}
    # an alert that never reached the list (failed): the thread is judged again rather than kept waiting
    aid2 = store.queue_alert("k|added|m2|2", issue_key="k", thread_id=A, kind="notify", priority="normal", text="t", next_step=None,
                             subject="s", sender="x", status="queued")
    E.mark_label(store, B, f"with:{aid2}")
    store.mark_sent(aid2, None, None, "failed")
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == set() and B not in states(store)
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == {B}


def test_new_alert_gets_label_and_dry_run():
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)
    p.entry("e9", A)
    E.label_sync(store, g, bring_in=False, dry_run=True)
    assert A not in g.labels, "dry run changes nothing"
    E.label_sync(store, g, bring_in=False, dry_run=False)
    assert g.labels[A] == {"L1"}


def test_label_brings_into_inbox_when_asked():
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)
    p.entry("e9", A)
    E.label_sync(store, g, bring_in=False, dry_run=False)
    assert g.labels[A] == {"L1"}, "off by default: the label only"
    E.CFG.gmail_label["inbox"] = True
    try:
        p.entry("e8", B)  # a thread a filter kept out of the inbox
        E.label_sync(store, g, bring_in=False, dry_run=False)
        assert g.labels[B] == {"L1", "INBOX"}, g.labels[B]
        g.labels[B].discard("INBOX")  # the owner archives it later: left archived
        E.label_sync(store, g, bring_in=True, dry_run=False)
        assert g.labels[B] == {"L1"}, "put in INBOX once, when the label goes on"
    finally:
        E.CFG.gmail_label.pop("inbox", None)


def test_off_unavailable_and_no_inbox():
    store, g, p = setup()
    p.entry("e1", A)
    E.label_sync(store, g, bring_in=True, dry_run=False)
    E.SETTINGS = {**E.SETTINGS, "gmailLabel": {"enabled": False}}
    g.labels[B] = {"L1"}
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == set() and states(store) == {} and not store.get("label_baseline"), "off clears the ledger"
    E.SETTINGS = {**E.SETTINGS, "gmailLabel": {"enabled": True}}
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == set(), "on again: a fresh first sync, nothing flooded in"
    store2, g2, p2 = setup()
    g2.writable = False
    p2.entry("e1", A)
    assert E.label_sync(store2, g2, bring_in=True, dry_run=False) == set() and A not in g2.labels
    assert E.label_status(store2)["available"] is False and "read-only" in E.label_status(store2)["reason"]
    store3, _g, p3 = setup()
    st = E.label_status(store3, object())
    assert st["available"] is False and "connector" in st["reason"], "a mail source without label writes"
    store4, g4, p4 = setup()
    p4.inbox = False
    g4.labels[A] = {"L1"}
    store4.db.execute("insert into label_sync values(?, 'synced', '')", (A,))
    store4.set("label_baseline", "x")
    E.label_sync(store4, g4, bring_in=True, dry_run=False)
    assert g4.labels[A] == {"L1"}, "Pocket's Inbox off: an empty list is not 'everything finished'"


def test_connector_syncs_are_spaced():
    store, g, p = setup()
    g.label_sync_min_s = 600
    searches = []
    real = g.labelled_threads
    g.labelled_threads = lambda lid, cap: searches.append(1) or real(lid, cap)
    E.label_sync(store, g, bring_in=True, dry_run=False)
    g.labels[B] = {"L1"}
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == set() and len(searches) == 1, "too soon: no search"
    assert E.label_sync(store, g, bring_in=False, dry_run=False) == set() and len(searches) == 1, "the end-of-run pass needs a first pass"
    assert E.label_sync(store, g, bring_in=True, dry_run=False, force=True) == {B} and len(searches) == 2, "Check now forces one"


def test_read_only_grant_shows_in_settings():
    store, g, p = setup()
    from inbox_monitor.mail_connector import MailError
    def refuse(changes):
        raise MailError(403, "Gmail let this Claude Code connector read mail but not change labels; reconnect Gmail")
    g.label_threads = refuse
    p.entry("e1", A)
    E.label_sync(store, g, bring_in=True, dry_run=False)
    st = E.label_status(store)
    assert st["available"] is False and "reconnect Gmail" in st["reason"], st
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == set(), "refused: no further tries until the answer is 30 minutes old"


def test_check_now_runs_once():
    setup()
    calls = []
    E.load_settings = lambda fetch=True: None
    E.run = lambda dry_run, baseline_only, why="", request=None: calls.append((why, request)) or 0
    E.SETTINGS = {**E.SETTINGS, "paused": True}
    E.CHECK_REQUEST = "2026-10-21T18:00:00Z"
    E.tick(False)
    assert calls == [("Check now in Pocket", "2026-10-21T18:00:00Z")], "runs even when paused or not due"
    store = E.Store(E.DB_PATH)
    store.set("check_request_done", "2026-10-21T18:00:00Z")
    store.commit()
    E.tick(False)
    assert len(calls) == 1, "done: not again"


def test_check_now_done_is_reported_after_a_failed_report():
    """1.124.5 (a-16): a Check now whose last report failed (Pocket restarting) is reported by the next minute's tick, not
    after the half-hour heartbeat; Pocket's chip read Checking… until then."""
    _, _, p = setup()
    reports, down = [], [False]

    def seen(prof):
        if down[0]:
            raise OSError("connection refused")
        reports.append(prof["status"]["checkRequestDone"])
    p.seen = seen
    saved = E.load_settings, E.run, E.profile, E.SETTINGS, E.CHECK_REQUEST
    runs = []
    E.load_settings = lambda fetch=True: None
    E.run = lambda dry_run, baseline_only, why="", request=None: runs.append(why) or 0
    E.profile = lambda store: {"status": {"checkRequestDone": store.get("check_request_done")}}
    E.SETTINGS = {**E.SETTINGS, "paused": True}  # no scheduled check is due
    try:
        store = E.Store(E.DB_PATH)
        E.heartbeat(store)  # a recent report, at this revision
        assert reports == [None]
        E.CHECK_REQUEST = "2026-11-23T17:00:00Z"
        store.set("check_request_done", E.CHECK_REQUEST)  # the run took it and finished while Pocket was down
        store.commit()
        down[0] = True
        E.heartbeat(store)  # the run's own report fails
        down[0] = False
        store.db.close()
        E.tick(False)
        assert reports == [None, "2026-11-23T17:00:00Z"], f"the next tick reports it: {reports}"
        E.tick(False)
        assert len(reports) == 2, "once"
        assert runs == [], "no check is run for it again"
    finally:
        E.load_settings, E.run, E.profile, E.SETTINGS, E.CHECK_REQUEST = saved


def test_check_now_skips_quiet_hours():
    _, _, p = setup()
    store = E.Store(E.DB_PATH)  # the run's own store
    sent = []
    p.send_alert = lambda a, pocket_url=None, held_note=False: sent.append((a["subject"], held_note)) or "e"
    for i, prio in enumerate(("high", "normal", "low")):
        store.queue_alert(f"k{i}", issue_key=f"s{i}", thread_id=A, kind="notify", priority=prio, text="t", next_step=None,
                          subject=f"held {prio}", sender="x@example.com", status="held")
    store.commit()
    seen = {}
    saved = {k: getattr(E, k) for k in ("apply_feedback", "gmail_client", "label_sync", "process", "scheduled", "tidy_due", "sync_memory", "heartbeat")}

    class G:
        cursor_ok = staticmethod(lambda c: True)
        profile_history_id = staticmethod(lambda: "2")
        changed_threads = staticmethod(lambda c: ([], "2", False))
        baseline_threads = staticmethod(lambda q=None: [])
    try:
        E.apply_feedback = E.sync_memory = E.heartbeat = lambda s, *a: None
        E.gmail_client = lambda: G()
        E.label_sync = lambda *a, **k: set()
        E.process = lambda *a, **k: seen.update(k) or (0, 0, None)
        E.scheduled = lambda *a: None
        E.tidy_due = lambda s: False
        RUN(False, False, why="Check now in Pocket", request="2026-10-22T10:31:37Z")
    finally:
        for k, v in saved.items():
            setattr(E, k, v)
    assert seen.get("awake") is True, "the check's own decisions are not held"
    assert sorted(sent) == [("held high", True), ("held low", True), ("held normal", True)], sent
    assert not E.Store(E.DB_PATH).pending(("notify",), ("held",)), "nothing left waiting for the digest hour"



def test_finished_entry_archives_its_thread():
    """1.77.9: finishing an entry in Pocket takes the label off and archives the thread (2026-10-24: dismissed
    alerts sat unread in the owner's Gmail inbox), except where mail came in after the label went on."""
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)
    for eid, tid in (("e1", A), ("e2", B), ("e3", Z)):
        p.entry(eid, tid)
        g.labels[tid] = {"INBOX"}
    E.label_sync(store, g, bring_in=False, dry_run=False)
    assert all(g.labels[t] == {"INBOX", "L1"} for t in (A, B, Z)) and set(states(store)) == {A, B, Z}
    later = E.iso(E.now_utc() + E.dt.timedelta(minutes=5))
    store.record_decision(1, B, {"issue_key": "b", "action": "ignore"})  # a reply to B, judged after its label went on
    store.db.execute("update decisions set created_at=? where thread_id=?", (later, B))
    store.commit()
    p.entries = []  # all three dismissed in Pocket
    E.label_sync(store, g, bring_in=True, dry_run=False, fresh={Z})  # and Z has a reply this very check found
    assert g.labels[A] == set(), f"archived: {g.labels[A]}"
    assert g.labels[B] == {"INBOX"}, "newer mail: the label comes off, the thread stays in the inbox"
    assert g.labels[Z] == {"INBOX"}, "a reply found by this check: stays in the inbox"
    assert states(store) == {}


class Finishing(FakePocket):
    """A Pocket that also says when each entry was finished (1.175.4)."""

    def __init__(self):
        super().__init__()
        self.finished = []

    def inbox_finished(self):
        return list(self.finished)

    def finish(self, eid, minutes_ago, state="resolved", **more):
        e = next(x for x in self.entries if x["id"] == eid)
        self.entries = [x for x in self.entries if x["id"] != eid]
        self.finished.append({**e, "state": state, "actedAt": ago(minutes_ago).replace("+00:00", ".412Z"), **more})


def ago(minutes):
    return E.iso(E.now_utc() - E.dt.timedelta(minutes=minutes))


def read(store, tid, minutes_ago, started=None, action="ignore"):
    """A check that read the thread: it started `started` minutes ago and recorded its decision `minutes_ago` ago."""
    run = store.db.execute("insert into runs(started_at) values(?)", (ago(minutes_ago + 1 if started is None else started),)).lastrowid
    store.record_decision(run, tid, {"issue_key": tid, "action": action})
    store.db.execute("update decisions set created_at=? where run_id=?", (ago(minutes_ago), run))
    store.commit()


def mail(archive, tid, minutes_ago, owner=False):
    n = archive.db.execute("select count(*) from mail").fetchone()[0]
    archive.add([{"message_id": f"m{n}", "thread_id": tid, "ts": int(E.now_utc().timestamp()) - minutes_ago * 60, "date": "", "sender": "alex@example.com" if owner else "pat@vendor.example",
                  "recipients": "", "subject": "Quote", "labels": "[]", "from_owner": int(owner), "body": "", "addressed": "to"}])
    archive.db.commit()


def finishing(threads):
    """Entries on the list 60 minutes ago, each from a message someone sent and a check read then, and labelled since."""
    store, g, _ = setup()
    p = Finishing()
    E.DELIVERIES = [p]
    archive = E.Archive(Path(E.DB_PATH).parent / "mail.sqlite")
    E.label_sync(store, g, bring_in=True, dry_run=False)
    for i, tid in enumerate(threads):
        mail(archive, tid, 62)
        read(store, tid, 60, action="notify")
        p.entry(f"e{i + 1}", tid)
        g.labels[tid] = {"INBOX"}
    E.label_sync(store, g, bring_in=False, dry_run=False)
    store.db.execute("update label_sync set at=?", (ago(59),))
    store.commit()
    assert all(g.labels[t] == {"INBOX", "L1"} for t in threads)
    return store, g, p, archive


def test_own_replies_and_mail_read_before_finishing_do_not_keep_a_thread():
    """1.175.4 (2026-12-21, a colleague's install: 18 of 26 finished entries stayed in his Gmail inbox, 11 of them only
    because he had answered). New mail is counted from when the owner finished the entry, and never their own."""
    store, g, p, archive = finishing((A, B, Z))
    mail(archive, A, 30, owner=True)  # A: they answered, resolved, and the check read the answer afterwards
    p.finish("e1", 25)
    read(store, A, 20)
    mail(archive, B, 30)  # B: a reply came in, a check read it (the entry was before them), then they resolved
    read(store, B, 28, action="update")
    p.finish("e2", 20)
    mail(archive, Z, 30)  # Z: a reply came in before they resolved, but no check had read it yet
    p.finish("e3", 25)
    read(store, Z, 20)
    E.label_sync(store, g, bring_in=True, dry_run=False, archive=archive)
    assert g.labels[A] == set(), f"only their own reply since: archived: {g.labels[A]}"
    assert g.labels[B] == set(), f"the reply was read before they finished: archived: {g.labels[B]}"
    assert g.labels[Z] == {"INBOX"}, f"a reply nobody had read when they finished: stays in the inbox: {g.labels[Z]}"
    assert states(store) == {}


def test_what_cannot_be_told_keeps_the_thread_in_the_inbox():
    """1.175.4: the reading of the mail is only trusted when it is complete."""
    store, g, p, archive = finishing((A, B, Z))
    mail(archive, A, 10, owner=True)
    for eid in ("e1", "e2", "e3"):
        p.finish(eid, 25)
    read(store, A, 8)
    read(store, B, 8)  # read after they finished, and the archive holds no mail to say whose it was
    store.queue_alert("z|held", issue_key="z", thread_id=Z, kind="notify", priority="normal", text="News", subject="Quote",
                      sender="pat@vendor.example", status="held")  # an alert on Z waits for the morning
    store.commit()
    E.label_sync(store, g, bring_in=True, dry_run=False, archive=archive)
    assert g.labels[A] == set(), g.labels[A]
    assert g.labels[B] == {"INBOX"}, "a later read nothing explains: stays"
    assert g.labels[Z] == {"INBOX"}, "an alert that has not reached them: stays"
    store, g, p, archive = finishing((A,))
    mail(archive, A, 10, owner=True)
    p.finish("e1", 25)
    read(store, A, 8)
    E.label_sync(store, g, bring_in=True, dry_run=False)  # no mail archive to ask: the later read counts as mail
    assert g.labels[A] == {"INBOX"}, g.labels[A]
    # Pocket cannot say when: the bar is where the label went on, as before, and their own reply still does not count
    store, g, p, archive = finishing((A, B))
    mail(archive, A, 30, owner=True)
    read(store, A, 28)
    mail(archive, B, 30)
    read(store, B, 28)
    p.finish("e1", 20)
    p.finish("e2", 20)
    p.inbox_finished = lambda: (_ for _ in ()).throw(RuntimeError("Pocket did not answer"))
    E.label_sync(store, g, bring_in=True, dry_run=False, archive=archive)
    assert g.labels[A] == set() and g.labels[B] == {"INBOX"}, (g.labels[A], g.labels[B])


def test_a_finished_thread_with_unread_mail_waits_for_the_check_to_read_it():
    """1.175.4: answer, then press Resolved, and the next check finds the thread changed before it has read whose mail
    that is. The label waits; the end-of-run pass decides once the mail is read. With the judge down it waits 30 minutes."""
    store, g, p, archive = finishing((A, B, Z))
    mail(archive, A, 3, owner=True)
    mail(archive, B, 3)
    for eid in ("e1", "e2", "e3"):
        p.finish(eid, 2)
    for t in (A, B):
        store.db.execute("insert into backlog(thread_id,added_at) values(?,?)", (t, E.iso()))
    store.db.execute("insert into backlog(thread_id,added_at) values(?,?)", (Z, ago(45)))  # unread for 45 minutes: the judge is down
    store.commit()
    E.label_sync(store, g, bring_in=True, dry_run=False, fresh={A, B}, archive=archive)
    assert g.labels[A] == g.labels[B] == {"INBOX", "L1"} and E.LABEL_DEFERRED == {A, B}, (g.labels, E.LABEL_DEFERRED)
    assert g.labels[Z] == {"INBOX"}, "waited long enough: the label comes off and the thread stays"
    E.label_sync(store, g, bring_in=False, dry_run=False, archive=archive)  # the judge did not get to them
    assert g.labels[A] == g.labels[B] == {"INBOX", "L1"} and E.LABEL_DEFERRED == {A, B}
    for t in (A, B):  # the check reads both
        read(store, t, 0, started=1)
    store.db.execute("delete from backlog")
    store.commit()
    E.label_sync(store, g, bring_in=False, dry_run=False, archive=archive)
    assert g.labels[A] == set(), f"it was their own reply: archived: {g.labels[A]}"
    assert g.labels[B] == {"INBOX"}, f"someone else's reply: label off, stays in the inbox: {g.labels[B]}"
    assert states(store) == {} and E.LABEL_DEFERRED == set()
    # archive = false: nothing to decide, so nothing waits
    store, g, p, archive = finishing((A,))
    E.CFG.gmail_label["archive"] = False
    p.finish("e1", 2)
    E.label_sync(store, g, bring_in=True, dry_run=False, fresh={A}, archive=archive)
    assert g.labels[A] == {"INBOX"} and E.LABEL_DEFERRED == set()
    E.CFG.gmail_label.pop("archive")
    # a thread this check found changed but will not read (a baseline run keeps no backlog) does not wait: it stays
    store, g, p, archive = finishing((A,))
    p.finish("e1", 2)
    E.label_sync(store, g, bring_in=True, dry_run=False, fresh={A}, archive=archive)
    assert g.labels[A] == {"INBOX"} and E.LABEL_DEFERRED == set()


def test_the_tidys_finish_does_not_move_the_bar():
    """1.175.4: mail counts as seen when the owner finished the entry with it before them. When the tidy took the entry off,
    nobody was looking: the bar stays where the label went on. Their own reply still never counts."""
    store, g, p, archive = finishing((A, B))
    mail(archive, A, 30)  # a reply, read, and then the tidy resolved the entry
    read(store, A, 28, action="update")
    mail(archive, B, 30, owner=True)
    read(store, B, 28, action="update")
    for eid in ("e1", "e2"):
        p.finish(eid, 20, id=eid)
        store.db.execute("insert into tidy_log(at,entry_id,issue_key,title,verdict,reason,evidence,acted) values(?,?,?,?,?,?,?,1)",
                         (ago(20), eid, eid, "Quote", "resolved", "answered", "[]"))
    store.commit()
    assert E.finish_times(store, p) == {}
    E.label_sync(store, g, bring_in=True, dry_run=False, archive=archive)
    assert g.labels[A] == {"INBOX"}, f"a reply the owner never pressed anything on: stays: {g.labels[A]}"
    assert g.labels[B] == set(), f"only their own reply: archived: {g.labels[B]}"
    # the owner restores e1 and resolves it themselves later: that finish is theirs
    p.finished[0]["actedAt"] = ago(5)
    assert E.finish_times(store, p) == {A: E._iso_utc(ago(5))}
    # an entry merged into another follows the entry it went into
    p.finished = [{"id": "e1", "gmail": f"https://mail.google.com/mail/u/0/#all/{A}", "state": "dismissed", "actedAt": ago(40), "mergedInto": "e9"},
                  {"id": "e9", "gmail": f"https://mail.google.com/mail/u/0/#all/{Z}", "state": "resolved", "actedAt": ago(10)}]
    assert E.finish_times(store, p) == {A: E._iso_utc(ago(10)), Z: E._iso_utc(ago(10))}


def test_a_label_the_first_pass_added_is_not_read_as_taken_off():
    """1.175.4: the end-of-run pass reads the first pass's search as Gmail's side. An entry the first pass labelled (one
    restored in Pocket) was missing from it, read as "the owner took the label off", and was dismissed whenever the same
    check also sent an alert. A label the first pass took off is not there either."""
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)
    p.entry("e1", A)
    p.entry("e2", B)
    g.labels[A], g.labels[B] = {"INBOX"}, {"INBOX"}
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert g.labels[A] == {"INBOX", "L1"} and E.LABEL_SEEN == {A, B}
    E.label_sync(store, g, bring_in=False, dry_run=False)  # this check sent an alert: the end-of-run pass
    assert p.acted == [] and states(store) == {A: "synced", B: "synced"}, (p.acted, states(store))
    p.entries = [e for e in p.entries if e["id"] != "e2"]  # e2 finished: the next check's first pass takes its label off
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert E.LABEL_SEEN == {A} and "L1" not in g.labels[B]


def test_finished_starred_thread_stays_in_the_inbox():
    """1.110.2: a starred thread loses the label but is not archived (2026-11-17: a starred email archived on Dismiss
    vanished from the owner's Gmail section for starred mail in the inbox). The star is read only for threads that would
    be archived, and a mail source that cannot read stars, or a failed read, leaves the thread where it is."""
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)
    for eid, tid in (("e1", A), ("e2", B)):
        p.entry(eid, tid)
        g.labels[tid] = {"INBOX"}
    E.label_sync(store, g, bring_in=False, dry_run=False)
    g.labels[A].add("STARRED")
    g.read = []
    p.entries = []
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert g.labels[A] == {"INBOX", "STARRED"}, f"starred: label off, stays in the inbox: {g.labels[A]}"
    assert g.labels[B] == set(), f"not starred: archived as before: {g.labels[B]}"
    assert sorted(g.read) == sorted([A, B]) and states(store) == {}

    class Blind(FakeGmail):  # a source with no star read, then one whose read fails
        thread_label_ids = None
    class Broken(FakeGmail):
        def thread_label_ids(self, tid):
            raise RuntimeError("thread read failed")
    for cls in (Blind, Broken):
        store, g, p = setup()
        g.__class__ = cls
        E.label_sync(store, g, bring_in=True, dry_run=False)
        p.entry("e1", A)
        g.labels[A] = {"INBOX"}
        E.label_sync(store, g, bring_in=False, dry_run=False)
        p.entries = []
        E.label_sync(store, g, bring_in=True, dry_run=False)
        assert g.labels[A] == {"INBOX"}, f"{cls.__name__}: unknown star keeps the thread in the inbox"


def test_a_thread_taken_in_by_another_entry_loses_the_label_and_stays():
    """1.113 (owner request, 2026-11-19): one thread per story carries the label. When an entry takes in another thread (an update on
    its story, or a duplicate merged into it), that thread loses the label and stays in the inbox. A thread the owner labels
    by hand is judged as before, even when an entry took it in."""
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)
    for eid, tid in (("e1", A), ("e2", B)):
        p.entry(eid, tid)
        g.labels[tid] = {"INBOX"}
    E.label_sync(store, g, bring_in=False, dry_run=False)
    assert g.labels[A] == g.labels[B] == {"INBOX", "L1"}
    # e2 merged into e1: e1 lists B among the threads it took in
    p.entries = [{"id": "e1", "gmail": f"https://mail.google.com/mail/u/0/#all/{A}", "merged": [{"id": "e2", "gmail": f"https://mail.google.com/mail/u/0/#all/{B}"}]}]
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert g.labels[A] == {"INBOX", "L1"}, g.labels[A]
    assert g.labels[B] == {"INBOX"}, f"label off, not archived: {g.labels[B]}"
    assert states(store) == {A: "synced"} and p.acted == []
    # the owner labels B again by hand: it comes in to be judged, the label stays
    g.labels[B].add("L1")
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == {B}
    assert "L1" in g.labels[B] and states(store)[B] == "incoming"


def test_a_merged_entry_joins_its_story():
    """1.113: feedback for an entry merged in Pocket links its threads to the story it went into and closes its own story."""
    store, g, p = setup()
    for key, tid in (("bellwood-outage", A), ("bellwood-storm", B)):
        store.db.execute("insert into issues(issue_key,status,priority,title) values(?, 'open', 'high', ?)", (key, key))
        store.link(key, tid)
    p.feedback = lambda: [{"id": "e2", "action": "dismissed", "story": "bellwood-storm", "title": "Bellwood Estates storm outage",
                           "mergedInto": "e1", "intoStory": "bellwood-outage", "at": E.iso()}]
    acked = []
    p.ack = acked.extend
    E.apply_feedback(store)
    assert acked == ["e2"]
    assert store.keys_for_threads([B]) == {"bellwood-outage", "bellwood-storm"}
    assert store.story("bellwood-storm")["status"] == "resolved" and store.story("bellwood-outage")["status"] == "open"
    assert any("Merged in Pocket" in e["fact"] for e in store.events("bellwood-outage"))


def test_a_split_entry_gets_a_story_of_its_own():
    """1.115: the owner split a mail off a story as a separate subject. Its thread leaves that story for a new one under the
    key Pocket gave the entry, the alert follows it, and both stories say so. A merged entry that is split back out reopens
    its own story. A thread the old story began on stays linked there as well."""
    store, g, p = setup()
    store.db.execute("insert into issues(issue_key,thread_id,status,priority,title) values('harbor-gate', ?, 'open', 'high', 'Harbor gate down')", (A,))
    store.link("harbor-gate", A)
    store.link("harbor-gate", B)  # a second thread the judge filed under the same story
    for tid, dk in ((A, "a1"), (B, "b1")):
        store.db.execute("insert into alerts(dedupe_key,issue_key,thread_id,kind,status,text) values(?, 'harbor-gate', ?, 'alert', 'sent', 'x')", (dk, tid))
    gmail = lambda t: f"https://mail.google.com/mail/u/0/#all/{t}"
    p.feedback = lambda: [{"id": "e9:split", "entry": "e9", "action": "split", "story": "harbor-pool-quote-1a2b", "fromStory": "harbor-gate",
                           "from": "e1", "title": "Harbor pool camera quote", "gmail": gmail(B), "at": E.iso()}]
    acked = []
    p.ack = acked.extend
    E.apply_feedback(store)
    assert acked == ["e9:split"]
    assert store.keys_for_threads([B]) == {"harbor-pool-quote-1a2b"} and store.keys_for_threads([A]) == {"harbor-gate"}
    new = store.story("harbor-pool-quote-1a2b")
    assert (new["status"], new["priority"], new["title"], new["thread_id"]) == ("open", "high", "Harbor pool camera quote", B)
    assert dict(store.db.execute("select thread_id, issue_key from alerts").fetchall()) == {A: "harbor-gate", B: "harbor-pool-quote-1a2b"}
    assert any("separate subject" in e["fact"] and "harbor-pool-quote-1a2b" in e["fact"] for e in store.events("harbor-gate"))
    assert any("belongs here" in e["fact"] for e in store.events("harbor-pool-quote-1a2b"))
    # the story's own thread carrying a second subject: linked to both, only the newest alert moves
    store.db.execute("insert into alerts(dedupe_key,issue_key,thread_id,kind,status,text) values('a2', 'harbor-gate', ?, 'alert', 'sent', 'y')", (A,))
    p.feedback = lambda: [{"id": "e10:split", "action": "split", "story": "harbor-invoice-3c4d", "fromStory": "harbor-gate", "title": "Harbor invoice",
                           "gmail": gmail(A), "at": E.iso()}]
    E.apply_feedback(store)
    assert store.keys_for_threads([A]) == {"harbor-gate", "harbor-invoice-3c4d"}
    assert [r[0] for r in store.db.execute("select issue_key from alerts where thread_id=? order by id", (A,))] == ["harbor-gate", "harbor-invoice-3c4d"]
    # a merged entry split back out: its closed story reopens and takes its thread back
    store.db.execute("insert into issues(issue_key,status,priority,title) values('harbor-storm', 'open', 'normal', 'Harbor storm')")
    store.link("harbor-storm", Z)
    p.feedback = lambda: [{"id": "e3", "action": "dismissed", "story": "harbor-storm", "title": "Harbor storm", "mergedInto": "e1", "intoStory": "harbor-gate", "at": E.iso()}]
    E.apply_feedback(store)
    assert store.story("harbor-storm")["status"] == "resolved" and "harbor-gate" in store.keys_for_threads([Z])
    p.feedback = lambda: [{"id": "e3:split", "action": "split", "story": "harbor-storm", "fromStory": "harbor-gate", "title": "Harbor storm", "gmail": gmail(Z), "at": E.iso()}]
    E.apply_feedback(store)
    assert store.story("harbor-storm")["status"] == "open" and store.keys_for_threads([Z]) == {"harbor-storm"}
    assert store.story("harbor-gate")["status"] == "open"


def test_the_briefing_asks_for_the_opening_check():
    store, g, p = setup()
    store.queue_alert("k1", issue_key="s", thread_id=A, kind="notify", priority="normal", text="Pat asked for a quote.",
                      subject="Quote", sender="Pat <pat@example.com>", status="queued")
    a = store.db.execute("select * from alerts").fetchone()
    text = E.briefing_for(store, a, None)
    assert "opening check" in text and "pocket-inbox merge" in text and "--session" in text
    # 1.113.2 (owner request, 2026-11-20): the check feeds the opening reply; the reply leads with the email itself
    said, added, stands = (text.index("What the email says, first"), text.index("What the check added"),
                           text.index("Where it stands"))
    assert said < added < stands
    assert text.index("open your reply with the email itself") < said


def test_archive_can_be_turned_off():
    store, g, p = setup()
    E.CFG.gmail_label["archive"] = False
    E.label_sync(store, g, bring_in=True, dry_run=False)
    p.entry("e1", A)
    g.labels[A] = {"INBOX"}
    E.label_sync(store, g, bring_in=False, dry_run=False)
    p.entries = []
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert g.labels[A] == {"INBOX"}, "archive = false: the label alone comes off, as before 1.77.9"


class GmailWithIds(FakeGmail):
    """Real Gmail user-label ids look like Label_51; only those are remembered as a filter's."""
    def label_id(self, name, create=True):
        return "Label_9"

    def labelled_threads(self, label_id, cap):
        return {t for t, ls in self.labels.items() if "Label_9" in ls}


def test_filter_label_is_not_the_owners():
    store, _, p = setup()
    g = GmailWithIds()
    E.label_sync(store, g, bring_in=True, dry_run=False)  # first sync
    # A arrives already carrying the label (a Gmail filter); B is labelled by hand after it arrived
    g.arrived_labels = {A: {"INBOX", "UNREAD", "Label_9", "Label_48"}, B: {"INBOX", "UNREAD"}}
    E.note_arrived(store, g)
    g.labels[A], g.labels[B] = {"Label_9", "INBOX"}, {"Label_9"}
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == {A, B}
    assert states(store) == {A: "incoming-filter", B: "incoming"}, states(store)
    msg = lambda t: {"thread_id": t, "subject": f"Subject {t[-1]}", "messages": [{"message_id": "m" + t[-1], "from": "Sam <sam@example.com>",
                                                                                "body": "Please add the new project.", "from_owner": False}]}
    ba, bb = msg(A), msg(B)
    E.mark_added(store, [ba, bb])
    assert ba["added_by"] == "filter" and bb["added_by"] == "owner" and ba["added_in_gmail"] and bb["added_in_gmail"]
    da = E.validate_story_fields({"thread_id": A, "action": "ignore", "issue_key": "a", "confidence": 0.1}, set())
    E.added_decision(da, ba)
    assert da["user_message"].startswith("Your Gmail filter put this on your list") and "filter" in da["new_fact"], da
    db = E.validate_story_fields({"thread_id": B, "action": "ignore", "issue_key": "b", "confidence": 0.1}, set())
    E.added_decision(db, bb)
    assert db["user_message"].startswith("You added this"), db
    # only the hand label is a lesson, recorded once however often the check retries
    E.mark_added(store, [ba, bb])
    rows = store.db.execute("select kind, thread_id, before from lessons").fetchall()
    assert [(r["kind"], r["thread_id"], r["before"]) for r in rows] == [("added", B, "not looked at yet")], [tuple(r) for r in rows]
    assert store.db.execute("select count(*) from label_filed").fetchone()[0] == 0, "taken up when brought in"


class PromoArchive:
    """The mail archive for process(): every thread is one message in Gmail's Promotions tab."""

    def thread(self, tid, until):
        return [{"thread_id": tid, "message_id": "m" + tid[-1], "subject": "Keeping your data secure", "sender": "Ads <ads@example.com>",
                 "recipients": "assistant@example.com", "labels": json.dumps(["CATEGORY_PROMOTIONS", "INBOX", "L1"]), "from_owner": 0,
                 "body": "A webinar.", "ts": 0, "addressed": None}]

    def related(self, *a, **k):
        return []


def test_promotional_mail_labelled_in_gmail():
    # 2026-11-19: a Gmail filter labels mail sent only to the assistant; promotional mail it caught was dropped before the judge and
    # kept the Pocket Inbox label for weeks, never on the list. A hand label now outranks Promotions; a filter's comes off.
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)  # first sync
    g.labels[A], g.labels[B] = {"L1", "INBOX"}, {"L1", "INBOX"}
    E.mark_label(store, A, "incoming-filter")
    E.mark_label(store, B, "incoming")
    judged = []
    real = E._process_batch
    E._process_batch = lambda store, archive, gmail, run_id, batch, *a, **k: judged.extend(b["thread_id"] for b in batch)
    E.SETTINGS = {**E.DEFAULTS, "firstPass": {"enabled": False}}
    try:
        E.process(store, PromoArchive(), g, 1, [A, B], 10**10, False, fetch_live=False)
    finally:
        E._process_batch = real
    assert judged == [B], "the owner's own label is judged; the filter's promotional mail is not"
    assert states(store) == {A: "dropped", B: "incoming"}, states(store)
    E.label_sync(store, g, bring_in=True, dry_run=False)
    assert g.labels[A] == {"INBOX"} and A not in states(store), "the label comes off and the thread stays in the inbox"


def test_unjudged_hand_label_is_tried_again():
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)  # first sync
    g.labels[B] = {"L1"}
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == {B}
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == set(), "not again while it is fresh"
    store.db.execute("update label_sync set at=? where thread_id=?", (E.iso(E.now_utc() - E.dt.timedelta(hours=1)), B))
    store.db.execute("insert into backlog(thread_id,added_at) values(?,?)", (B, E.iso()))
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == set(), "not while it waits in the backlog"
    store.db.execute("delete from backlog")
    assert E.label_sync(store, g, bring_in=True, dry_run=False) == {B}, "left the backlog unjudged: brought in again"
    assert states(store)[B] == "incoming"


def test_hand_label_after_a_judgement_says_what_the_watcher_missed():
    store, g, p = setup()
    store.record_decision(1, A, {"issue_key": "a", "action": "digest", "confidence": 0.7, "new_fact": "Vendor asked for a quote."})
    assert E.watcher_before(store, A) == "digest: Vendor asked for a quote."
    store.db.execute("insert into firstpass_log(run_id,at,thread_id,skipped) values(1,?,?,1)", (E.iso(), B))
    assert E.watcher_before(store, B) == "skipped as routine by the first pass"


def test_learn_rewrites_the_learned_section():
    store, g, p = setup()
    E.PREFS_FILE.parent.mkdir(parents=True, exist_ok=True)
    E.PREFS_FILE.write_text("# Alex's rules\n\n## Always\n- Money problems.\n\n## From Inbox in Pocket\n- Not useful (Wed): \"Boat inquiry\". "
                            "Do not alert.\n- Not useful (Wed): \"Boat inquiry\". Do not alert.\n")
    E.add_lesson(store, "added:x:1", "added", A, None, "Website photos", "Sam <sam@paving.example>", "Website photos", "Add the job.",
                 "skipped as routine by the first pass")
    E.add_lesson(store, "added:x:1", "added", A, None, "Website photos", "", "", "", "")  # the same lesson again: ignored
    seen = {}

    def fake_judge(message, **kw):
        seen["message"], seen["purpose"] = message, kw.get("purpose")
        return {"rules": ["Alert on website-content requests from Sam at the paving company (you added 1, Oct 31).",
                          "A digest line at most for boat inquiries (Not useful, Oct 28)."], "changes": ["added: Sam's website requests"]}

    real = E.call_judge
    E.call_judge = fake_judge
    try:
        assert E.learn(store) == 1
        assert E.learn(store) == 0, "nothing new: no judge call"
    finally:
        E.call_judge = real
    assert seen["purpose"] == "learn" and '"new_lessons"' in seen["message"] and "Boat inquiry" in seen["message"]
    text = E.PREFS_FILE.read_text()
    assert text.count("## ") == 2 and "## Always" in text and "From Inbox in Pocket" not in text, text
    assert "## Learned from Alex's choices" in text and "- Alert on website-content requests from Sam" in text, text
    assert text.index("## Always") < text.index("## Learned"), "the owner's own rules stay first"
    assert list((E.STATE / "preferences-backups").glob("preferences-*.md")), "the old file is kept"
    # a bad answer never wipes the learned rules: the lessons are set aside instead
    E.add_lesson(store, "not_useful:e9", "not_useful", None, None, "Newsletter", "", "Newsletter", "", "alerted")
    E.call_judge = lambda message, **kw: {"rules": []}
    try:
        assert E.learn(store) == 0
    finally:
        E.call_judge = real
    assert "Alert on website-content requests" in E.PREFS_FILE.read_text()
    assert store.db.execute("select learned_at from lessons where ref='not_useful:e9'").fetchone()[0] == "failed"


def test_a_long_learned_rule_goes_back_once_instead_of_being_cut():
    store, g, p = setup()
    E.PREFS_FILE.parent.mkdir(parents=True, exist_ok=True)
    E.PREFS_FILE.write_text("# rules\n")
    E.add_lesson(store, "added:x:2", "added", A, None, "Site maps", "Bo <bo@example.com>", "Site maps", "Build the map.", "digest")
    senders = ", ".join(f"Sender {i} about topic {i}" for i in range(20))
    long_rule = f"Notify: {senders} (you added 9, Nov 13)."
    calls = []

    def judge(message, **kw):
        calls.append(message)
        if len(calls) == 1:
            return {"rules": [long_rule], "changes": ["merged"]}
        return {"rules": [f"Notify: {', '.join(f'Sender {i} about topic {i}' for i in range(10))} (you added 5, Nov 13).",
                          f"Notify: {', '.join(f'Sender {i} about topic {i}' for i in range(10, 20))} (you added 4, Nov 13)."],
                "changes": ["split"]}

    real = E.call_judge
    E.call_judge = judge
    try:
        assert E.learn(store) == 1
    finally:
        E.call_judge = real
    assert len(calls) == 2 and "It does not fit: rule 1 has" in calls[1], calls[-1][-400:]
    text = E.PREFS_FILE.read_text()
    assert "Sender 19 about topic 19 (you added 4, Nov 13)." in text and "…" not in text, text
    # still too long after the second turn: cut at the backstop, and the cut is logged
    E.add_lesson(store, "added:x:3", "added", A, None, "More maps", "", "", "", "")
    logged = []
    real_log = E.log
    E.call_judge, E.log = (lambda message, **kw: {"rules": [long_rule]}), logged.append
    try:
        assert E.learn(store) == 1
    finally:
        E.call_judge, E.log = real, real_log
    line = [x for x in E.PREFS_FILE.read_text().splitlines() if x.startswith("- ")][0]
    assert len(line) - 2 <= E.LEARN_RULE_MAX and line.endswith("…"), line
    assert any("1 rule(s) cut" in m for m in logged), logged


def test_learn_rebuild_folds_in_every_lesson_again():
    store, g, p = setup()
    E.PREFS_FILE.parent.mkdir(parents=True, exist_ok=True)
    E.PREFS_FILE.write_text("# Alex's rules\n- Money problems.\n\n## Learned from Alex's choices\n- Alert on Sam's website requests (you added 1, Oct 31).\n")
    for i in range(30):
        E.add_lesson(store, f"added:r:{i}", "added", A, None, f"Topic {i}", f"Sender {i}", f"Topic {i}", "", "digest")
    store.db.execute("update lessons set learned_at=?", (E.iso(),))
    store.db.execute("update lessons set learned_at='failed' where ref='added:r:3'")
    store.commit()
    seen = []
    real = E.call_judge
    E.call_judge = lambda message, **kw: (seen.append(message), {"rules": ["Alert on Sam's website requests (you added 1, Oct 31).",
                                                                           "Alert on mail from Sender 29 about Topic 29 (you added 1, Nov 14)."],
                                                                 "changes": ["brought back Sender 29"]})[1]
    try:
        assert E.learn(store) == 0, "nothing new: an ordinary learn makes no call"
        assert E.learn(store, rebuild=True) == 30
    finally:
        E.call_judge = real
    assert len(seen) == 1 and "## One-time rebuild" in seen[0] and "Alex taught it" in seen[0], seen[0][:400]
    material = json.loads(seen[0].split("```json\n")[-1].split("\n```")[0])
    assert len(material["new_lessons"]) == 30 and material["earlier_lessons"] == [], "every lesson, oldest first"
    assert material["new_lessons"][0]["subject"] == "Topic 0"
    assert "{learn_chars}" not in seen[0] and "at most 30 rules" in seen[0], "the limits are filled in"
    assert "at most 4,800 characters in all" in seen[0], "short owner rules: the full room less the margin"
    text = E.PREFS_FILE.read_text()
    assert "Sender 29" in text and text.startswith("# Alex's rules\n- Money problems."), text
    assert store.db.execute("select count(*) from lessons where learned_at='failed'").fetchone()[0] == 0
    # a bad rebuild answer leaves everything as it was
    E.call_judge = lambda message, **kw: {"rules": []}
    try:
        assert E.learn(store, rebuild=True) == 0
    finally:
        E.call_judge = real
    assert E.PREFS_FILE.read_text() == text


def test_not_useful_becomes_a_lesson():
    store, g, p = setup()
    E.PREFS_FILE.parent.mkdir(parents=True, exist_ok=True)
    E.PREFS_FILE.write_text("# rules\n")
    store.db.execute("insert into issues(issue_key,status,priority) values('boat','open','normal')")
    store.queue_alert("k1", issue_key="boat", thread_id=A, kind="alert", priority="normal", text="A boat buyer asked about file 165.",
                      subject="Vessel inquiry", sender="Jo <jo@example.com>", status="sent")
    p.feedback = lambda: [{"id": "e7", "action": "not useful", "story": "boat", "title": "Vessel inquiry", "note": "brokers handle these",
                           "at": E.iso()}]
    acked = []
    p.ack = acked.extend
    E.apply_feedback(store)
    r = store.db.execute("select * from lessons").fetchone()
    assert (r["kind"], r["thread_id"], r["note"], r["sender"]) == ("not_useful", A, "brokers handle these", "Jo <jo@example.com>"), dict(r)
    assert r["before"].startswith("alerted: A boat buyer") and acked == ["e7"]
    assert E.PREFS_FILE.read_text() == "# rules\n", "the rule is written by learn(), not appended here"
    assert store.story("boat")["priority"] == "low"


def stamp(seconds_ago=0):
    """A time as Pocket writes it."""
    return (E.now_utc() - E.dt.timedelta(seconds=seconds_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


def test_sent_from_gmail_comes_in_as_labelled_by_hand():
    """1.165: Add to Pocket Inbox in Gmail (Pocket for Chrome). Pocket hands over the thread; the watcher labels it and the sync
    that follows reads it as the owner's own label."""
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)  # the first sync
    saved = E.LABEL_REQUESTS
    try:
        E.LABEL_REQUESTS = [{"thread": A, "at": stamp(20)}, {"thread": B, "at": stamp(10)}]
        assert E.label_requests_due(store)
        assert E.take_label_requests(store, g, dry_run=True) == set() and A not in g.labels, "a dry run labels nothing"
        sent = E.take_label_requests(store, g, dry_run=False)
        assert sent == {A, B} and g.labels[A] == {"L1"}
        assert store.get("label_requests_done") == E.LABEL_REQUESTS[1]["at"] and not E.label_requests_pending(store)
        g.labelled_threads = lambda label_id, cap: set()  # Gmail's search has not caught up with the label yet
        assert E.label_sync(store, g, bring_in=True, dry_run=False, force=True, sent=sent) == {A, B}
        assert states(store) == {A: "incoming", B: "incoming"} and "INBOX" in g.labels[A], "judged at this check, and in the inbox"
        assert E.take_label_requests(store, g, dry_run=False) == set(), "taken up once"
        bundle = {"thread_id": A, "subject": "Quote request", "messages": [{"message_id": "m1", "from": "Pat <pat@vendor.example>", "body": "", "from_owner": False}]}
        E.mark_added(store, [bundle])
        assert bundle["added_by"] == "owner", "a lesson, and on the list whatever the judge chose"
        # a later request arrives while those are still listed by Pocket: only the new one is taken
        E.LABEL_REQUESTS = E.LABEL_REQUESTS + [{"thread": Z, "at": stamp(0)}]
        assert [r["thread"] for r in E.label_requests_pending(store)] == [Z]
    finally:
        E.LABEL_REQUESTS = saved


def test_sent_from_gmail_again_is_judged_again_and_counts_on_the_first_sync():
    store, g, p = setup()
    saved = E.LABEL_REQUESTS
    try:
        g.labels[Z] = {"L1"}  # labelled before the sync began
        E.LABEL_REQUESTS = [{"thread": A, "at": stamp(5)}]
        sent = E.take_label_requests(store, g, dry_run=False)
        assert E.label_sync(store, g, bring_in=True, dry_run=False, sent=sent) == {A}, "sent a moment ago: the owner's, even on the first sync"
        assert states(store) == {A: "incoming", Z: "judged"}
        E.mark_label(store, A, "dropped")
        E.LABEL_REQUESTS = [{"thread": A, "at": stamp(0)}, {"thread": Z, "at": stamp(-1)}]
        sent = E.take_label_requests(store, g, dry_run=False)
        assert sent == {A, Z} and states(store) == {}, "sending it again asks again"
        assert E.label_sync(store, g, bring_in=True, dry_run=False, sent=sent) == {A, Z}
    finally:
        E.LABEL_REQUESTS = saved


def test_sent_from_gmail_when_gmail_refuses():
    store, g, p = setup()
    E.label_sync(store, g, bring_in=True, dry_run=False)
    saved = E.LABEL_REQUESTS

    class Refused(Exception):
        def __init__(self, status):
            super().__init__(f"HTTP {status}")
            self.resp = type("R", (), {"status": status})()

    fail = {}
    real = g.label_thread

    def label_thread(tid, add=(), remove=()):
        if tid in fail:
            raise Refused(fail[tid])
        real(tid, add, remove)
    g.label_thread = label_thread
    try:
        # another mailbox's conversation: Gmail does not know it, so it is let go and the ones after it still go through
        first, second, third = stamp(30), stamp(20), stamp(10)
        E.LABEL_REQUESTS = [{"thread": A, "at": first}, {"thread": B, "at": second}]
        fail[A] = 404
        assert E.take_label_requests(store, g, dry_run=False) == {B} and store.get("label_requests_done") == second
        # Gmail is having a bad minute: the request waits, and is tried again
        E.LABEL_REQUESTS = [{"thread": Z, "at": third}]
        fail[Z] = 503
        assert E.take_label_requests(store, g, dry_run=False) == set() and store.get("label_requests_done") == second
        assert E.label_requests_due(store)
        del fail[Z]
        assert E.take_label_requests(store, g, dry_run=False) == {Z} and store.get("label_requests_done") == third
        # one that has failed for a quarter of an hour is let go, not tried every minute for a day
        old = stamp(-5)  # newer than the last one taken, but aged below
        E.LABEL_REQUESTS = [{"thread": A, "at": old}]
        fail[A] = 503
        age = E.label_request_age
        E.label_request_age = lambda r: E.LABEL_REQUEST_RUSH_S + 1
        try:
            assert not E.label_requests_due(store), "no check of its own any more"
            assert E.take_label_requests(store, g, dry_run=False) == set() and store.get("label_requests_done") == old
        finally:
            E.label_request_age = age
        # the label is off: nothing to do with them
        newest = stamp(-10)
        E.LABEL_REQUESTS = [{"thread": B, "at": newest}]
        E.SETTINGS = {**E.SETTINGS, "gmailLabel": {"enabled": False}}
        assert E.take_label_requests(store, g, dry_run=False) == set() and store.get("label_requests_done") == newest
    finally:
        E.LABEL_REQUESTS = saved


def test_sent_from_gmail_gets_a_check_of_its_own():
    setup()
    saved = E.load_settings, E.run, E.SETTINGS, E.LABEL_REQUESTS, E.CHECK_REQUEST
    calls = []
    E.load_settings = lambda fetch=True: None
    E.run = lambda dry_run, baseline_only, why="", request=None: calls.append((why, request)) or 0
    E.SETTINGS = {**E.SETTINGS, "paused": True}
    E.CHECK_REQUEST = None
    try:
        E.LABEL_REQUESTS = [{"thread": A, "at": stamp(5)}]
        E.tick(False)
        assert calls == [("Added from Gmail", None)], calls
        store = E.Store(E.DB_PATH)
        store.set("label_requests_done", E.LABEL_REQUESTS[0]["at"])
        store.commit()
        store.db.close()
        E.tick(False)
        assert len(calls) == 1, "taken up: not again"
        E.LABEL_REQUESTS = [{"thread": B, "at": "2099-01-01T00:00:00Z"}, {"thread": "not-a-thread", "at": 5}]
        age = E.label_request_age
        E.label_request_age = lambda r: E.LABEL_REQUEST_RUSH_S + 1
        try:
            E.tick(False)
        finally:
            E.label_request_age = age
        assert len(calls) == 1, "an old request waits for the next scheduled check"
    finally:
        E.load_settings, E.run, E.SETTINGS, E.LABEL_REQUESTS, E.CHECK_REQUEST = saved


class FilterGmail(FakeGmail):
    """A mailbox that can take a filter: who sent what, the filters it has, and what was filed."""

    def __init__(self, senders, filters=None, inbox=None, can=True, own=("alex@example.com",)):
        super().__init__()
        self.senders, self.filters, self.inbox, self.can = senders, list(filters or []), dict(inbox or {}), can
        self.filed, self.skip_ids, self.names, self.own = [], set(), {"Pocket Inbox": "L1"}, set(own)

    def own_addresses(self):
        return set(self.own)

    def label_id(self, name, create=True):
        if name not in self.names and create:
            self.names[name] = f"L{len(self.names) + 2}"
        return self.names.get(name)

    def filter_access(self):
        return None if self.can else "the Gmail sign-in cannot change filters"

    def thread_senders(self, tid):
        if tid not in self.senders:
            err = Exception("Requested entity was not found.")
            err.resp = type("R", (), {"status": 404})()
            raise err
        return set(self.senders[tid])

    def sender_filter(self, addr, label_id):
        for f in self.filters:
            if f["from"] == addr:
                return f["id"], False
        self.filters.append({"id": f"F{len(self.filters) + 1}", "from": addr, "label": label_id})
        return self.filters[-1]["id"], True

    def file_sender(self, addr, label_id, keep_label_id=None, cap=500):
        self.filed.append((addr, label_id, keep_label_id))
        return self.inbox.get(addr, 0)


def test_stop_showing_makes_one_filter_for_a_sender_of_that_conversation():
    """1.166: "Stop showing me these" in Gmail (Pocket for Chrome). The watcher checks the address against the conversation,
    makes the filter, files what is in the inbox, and from then on does not read mail filed under that label."""
    store, _, p = setup()
    g = FilterGmail({A: {"news@shop.example", "alex@example.com"}, B: {"pat@vendor.example"}}, inbox={"news@shop.example": 14})
    saved = E.MUTE_REQUESTS, E.MAILBOX
    try:
        E.MAILBOX = "alex@example.com"
        E.MUTE_REQUESTS = [{"thread": A, "from": "News@Shop.example", "at": stamp(30)},  # a sender of A: taken
                           {"thread": B, "from": "boss@work.example", "at": stamp(20)},   # not a sender of B: refused
                           {"thread": A, "from": "alex@example.com", "at": stamp(10)},    # the owner's own address: refused
                           {"thread": "nope", "from": "x@y.example", "at": stamp(5)}, {"thread": B, "from": 7, "at": stamp(4)}]  # not requests
        assert len(E.mute_requests_pending(store)) == 3 and E.mute_requests_due(store)
        assert E.take_mute_requests(store, g, dry_run=True) == 0 and not g.filters, "a dry run changes nothing"
        assert E.take_mute_requests(store, g, dry_run=False) == 1
        label = g.names[E.FILTER_LABEL]
        assert g.filters == [{"id": "F1", "from": "news@shop.example", "label": label}], g.filters
        assert g.filed == [("news@shop.example", label, "L1")], "a conversation under the Pocket Inbox label stays where it is"
        assert g.skip_ids == {label} and json.loads(store.get("filter_label"))["id"] == label, "mail filed by the filter is not read from now on"
        assert store.get("mute_requests_done") == E.MUTE_REQUESTS[2]["at"] and not E.mute_requests_pending(store)
        done = E.mutes_done(store)
        assert [(r["from"], r["ok"], r["moved"]) for r in done] == [("news@shop.example", True, 14), ("boss@work.example", False, 0), ("alex@example.com", False, 0)], done
        assert "sent no mail" in done[1]["why"] and "own address" in done[2]["why"]
        assert E.take_mute_requests(store, g, dry_run=False) == 0 and len(g.filters) == 1, "taken up once"
        prof = E.profile(store)
        assert prof["options"]["gmailFilter"] == {"label": "Pocket Filtered", "available": True, "reason": None}
        assert prof["status"]["muteRequestsDone"] == E.MUTE_REQUESTS[2]["at"] and len(prof["status"]["mutes"]) == 3
        # the same sender again later: the filter that is there is used, and the result says so
        E.MUTE_REQUESTS = [{"thread": A, "from": "news@shop.example", "at": stamp(0)}]
        assert E.take_mute_requests(store, g, dry_run=False) == 1 and len(g.filters) == 1
        assert "there already" in E.mutes_done(store)[-1]["why"]
        # a new run of the watcher starts with the label already skipped
        fresh = FilterGmail({})
        E.skip_filtered(store, fresh)
        assert fresh.skip_ids == {label}
        # the same state read for another mailbox: that label's id means nothing there, and whether it may is asked again
        E.MAILBOX = "someone.else@example.com"
        other = FilterGmail({})
        E.skip_filtered(store, other)
        assert other.skip_ids == set(), "a label id is not carried to another mailbox"
        assert E.filter_status(store)["available"] is None, "nor is the answer to whether filters can be made"
    finally:
        E.MUTE_REQUESTS, E.MAILBOX = saved


def test_stop_showing_never_filters_an_address_the_owner_sends_as():
    """The owner's replies in a conversation may come from another address of theirs (Gmail's send-as list). Mail from any
    of them is the owner's own."""
    store, _, p = setup()
    g = FilterGmail({A: {"news@shop.example", "sales@alias.example"}}, own=("alex@example.com", "Sales@Alias.example".lower()))
    saved = E.MUTE_REQUESTS
    try:
        E.MUTE_REQUESTS = [{"thread": A, "from": "sales@alias.example", "at": stamp(10)}]
        assert E.take_mute_requests(store, g, dry_run=False) == 0 and not g.filters and not g.filed
        done = E.mutes_done(store)
        assert done[-1]["ok"] is False and "own address" in done[-1]["why"], done
        assert not E.mute_requests_pending(store)
    finally:
        E.MUTE_REQUESTS = saved


def test_stop_showing_says_what_happened_when_only_half_of_it_worked():
    """The filter is made and then the sender's mail in the inbox cannot be moved: the filter stands, the result says so,
    and it is not tried again. When Gmail's filters cannot be reached at all, a new request waits (with a pause between
    tries) and an old one is let go and said."""
    store, _, p = setup()
    g = FilterGmail({A: {"news@shop.example"}})

    def broke(addr, label_id, keep_label_id=None, cap=500):
        raise Exception("backend error")
    g.file_sender = broke
    saved = E.MUTE_REQUESTS
    try:
        E.MUTE_REQUESTS = [{"thread": A, "from": "news@shop.example", "at": stamp(10)}]
        assert E.take_mute_requests(store, g, dry_run=False) == 1 and len(g.filters) == 1
        done = E.mutes_done(store)
        assert done[-1]["ok"] is True and done[-1]["moved"] == 0 and "could not be moved" in done[-1]["why"], done
        assert "there already" not in done[-1]["why"] and not E.mute_requests_pending(store), "said once, as it is"

        store, _, p = setup()
        g = FilterGmail({A: {"news@shop.example"}})

        def down():
            raise Exception("backend error")
        g.own_addresses = down
        E.MUTE_REQUESTS = [{"thread": A, "from": "news@shop.example", "at": stamp(30 * 60)}, {"thread": A, "from": "news@shop.example", "at": stamp(10)}]
        assert E.take_mute_requests(store, g, dry_run=False) == 0 and not g.filters, "who the owner is could not be read: nothing is filtered"
        done = E.mutes_done(store)
        assert len(done) == 1 and done[0]["ok"] is False and "could not reach" in done[0]["why"], "the old request is let go and said"
        assert store.get("mute_requests_done") == E.MUTE_REQUESTS[0]["at"] and len(E.mute_requests_pending(store)) == 1, "the new one waits"
        assert not E.mute_requests_due(store), "a pause before the next check of its own"
        store.set("mute_failed_at", stamp(E.MUTE_RETRY_S + 5))
        assert E.mute_requests_due(store)
        del g.own_addresses
        assert E.take_mute_requests(store, g, dry_run=False) == 1 and store.get("mute_failed_at") == ""
    finally:
        E.MUTE_REQUESTS = saved


def test_stop_showing_takes_one_plain_address_only():
    """The address goes into a Gmail filter and a Gmail search, so one that is more than a plain address is refused even
    when the conversation really came from it."""
    store, _, p = setup()
    odd = ["*@shop.example", "{a b}@shop.example", "a@shop.example OR is:starred", '"x"@shop.example', "-in:inbox@shop.example"]
    g = FilterGmail({A: set(odd) | {"news@shop.example"}})
    saved = E.MUTE_REQUESTS
    try:
        E.MUTE_REQUESTS = [{"thread": A, "from": addr, "at": stamp(60 - i)} for i, addr in enumerate(odd)]
        assert E.take_mute_requests(store, g, dry_run=False) == 0 and not g.filters and not g.filed
        done = E.mutes_done(store)
        assert len(done) == len(odd) and all(r["ok"] is False and "cannot be used" in r["why"] for r in done), done
        assert not E.mute_requests_pending(store), "refused once, not asked again"
    finally:
        E.MUTE_REQUESTS = saved


def test_stop_showing_is_let_go_where_filters_cannot_be_made():
    """A mail source that cannot make a filter (the connector, a sign-in without the permission) says so and lets the
    request go; a thread Gmail does not know is let go; a passing failure waits for the next check."""
    store, plain, p = setup()
    saved = E.MUTE_REQUESTS
    try:
        E.MUTE_REQUESTS = [{"thread": A, "from": "news@shop.example", "at": stamp(10)}]
        assert E.take_mute_requests(store, plain, dry_run=False) == 0, "the connector: no filter"
        assert E.filter_status(store)["available"] is False and "connector" in E.filter_status(store)["reason"]
        assert store.get("mute_requests_done") == E.MUTE_REQUESTS[0]["at"] and E.mutes_done(store)[-1]["ok"] is False

        store, _, p = setup()
        g = FilterGmail({A: {"news@shop.example"}}, can=False)
        assert E.take_mute_requests(store, g, dry_run=False) == 0 and not g.filters
        assert "cannot change filters" in E.filter_status(store)["reason"]

        store, _, p = setup()
        g = FilterGmail({A: {"news@shop.example"}})
        E.MUTE_REQUESTS = [{"thread": Z, "from": "news@shop.example", "at": stamp(20)}, {"thread": A, "from": "news@shop.example", "at": stamp(10)}]
        assert E.take_mute_requests(store, g, dry_run=False) == 1, "the unknown thread is let go, the next one is taken"
        assert [r["ok"] for r in E.mutes_done(store)] == [False, True]

        store, _, p = setup()
        g = FilterGmail({A: {"news@shop.example"}})

        def busy(addr, label_id):
            err = Exception("backend error")
            err.resp = type("R", (), {"status": 503})()
            raise err
        g.sender_filter = busy
        E.MUTE_REQUESTS = [{"thread": A, "from": "news@shop.example", "at": stamp(10)}]
        assert E.take_mute_requests(store, g, dry_run=False) == 0 and store.get("mute_requests_done") is None, "tried again at the next check"
        assert not E.mutes_done(store) and not E.mute_requests_due(store), "after a pause"
        store.set("mute_failed_at", stamp(E.MUTE_RETRY_S + 5))
        assert E.mute_requests_due(store)
    finally:
        E.MUTE_REQUESTS = saved


def test_stop_showing_gets_a_check_of_its_own():
    setup()
    saved = E.load_settings, E.run, E.SETTINGS, E.LABEL_REQUESTS, E.MUTE_REQUESTS, E.CHECK_REQUEST
    calls = []
    E.load_settings = lambda fetch=True: None
    E.run = lambda dry_run, baseline_only, why="", request=None: calls.append((why, request)) or 0
    E.SETTINGS = {**E.SETTINGS, "paused": True}
    E.CHECK_REQUEST, E.LABEL_REQUESTS = None, []
    try:
        E.MUTE_REQUESTS = [{"thread": A, "from": "news@shop.example", "at": stamp(5)}]
        E.tick(False)
        assert calls == [("Asked in Gmail", None)], calls
        store = E.Store(E.DB_PATH)
        store.set("mute_requests_done", E.MUTE_REQUESTS[0]["at"])
        store.commit()
        store.db.close()
        E.tick(False)
        assert len(calls) == 1, "taken up: not again"
    finally:
        E.load_settings, E.run, E.SETTINGS, E.LABEL_REQUESTS, E.MUTE_REQUESTS, E.CHECK_REQUEST = saved


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
