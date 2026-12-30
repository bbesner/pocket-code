"""The Pocket start link in each delivery (1.81): before Pocket knows its public address `pocket-start` prints a Pocket
path (/#/start/<id>). The Inbox keeps it (it opens inside Pocket); Telegram and email, which need an address, leave the
button out. A fake pocket-start and fake channels; no Pocket, network or mailbox. Needs `node` on the path.

    python3 tests/test_delivery.py
"""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from inbox_monitor import delivery as D  # noqa: E402

ALERT = {"subject": "Invoice due", "text": "Pat sent invoice 42.", "priority": "normal", "thread_id": "18f0aa01b2c3d4e5"}
PATH_LINK, WEB_LINK = "/#/start/0123456789ab", "https://pocket.example.com/#/start/0123456789ab"


def fake_pocket(printed):
    root = Path(tempfile.mkdtemp())
    (root / "scripts").mkdir()
    (root / "scripts" / "pocket-start.mjs").write_text(f"console.log({printed!r});\n")
    return {"root": str(root)}


def test_start_link_keeps_a_pocket_path_and_a_web_address():
    assert D.start_link(fake_pocket(PATH_LINK), "brief", "Title", print) == PATH_LINK
    assert D.start_link(fake_pocket(WEB_LINK), "brief", "Title", print) == WEB_LINK
    assert D.start_link(fake_pocket("nonsense"), "brief", "Title", print) is None


def test_absolute_link_only_passes_web_addresses():
    assert D.absolute_link(WEB_LINK) == WEB_LINK
    assert D.absolute_link("http://127.0.0.1:3610/#/start/x") == "http://127.0.0.1:3610/#/start/x"
    assert D.absolute_link(PATH_LINK) is None and D.absolute_link(None) is None and D.absolute_link("") is None


def test_telegram_button_needs_an_address():
    t = D.Telegram({"chat_id": "1", "token": "x"}, print)
    seen = []
    t._send = lambda text, buttons: seen.append(buttons) or "1"
    t.send_alert(ALERT, pocket_url=PATH_LINK)
    assert [b["text"] for b in seen[-1]] == ["Open in Gmail"], seen[-1]
    t.send_alert(ALERT, pocket_url=WEB_LINK)
    assert [b["text"] for b in seen[-1]] == ["Open in Pocket Code", "Open in Gmail"], seen[-1]


def test_email_link_needs_an_address():
    e = D.Email({"smtp_url": "smtp://u:p@mail.example.com:587", "to": "alex@example.com"}, print)
    sent = []
    e._send = lambda subject, text, html: sent.append((text, html)) or subject
    e.send_alert(ALERT, pocket_url=PATH_LINK)
    assert "/#/start/" not in sent[-1][0] and "/#/start/" not in sent[-1][1], sent[-1]
    e.send_alert(ALERT, pocket_url=WEB_LINK)
    assert WEB_LINK in sent[-1][0] and "Open in Pocket Code" in sent[-1][1], sent[-1]


def test_inbox_entry_keeps_the_pocket_path():
    p = D.PocketPush({"root": tempfile.mkdtemp()}, print)
    p.inbox = True
    calls = []
    p._node = lambda script, args, stdin=None: calls.append(args) or type("R", (), {"returncode": 0, "stdout": '{"entry": {"id": "e1"}}', "stderr": ""})()
    p.send_alert(ALERT, pocket_url=PATH_LINK)
    assert calls[-1][calls[-1].index("--url") + 1] == PATH_LINK, calls[-1]


def test_an_alert_sent_again_carries_the_same_dedupe_key():
    # 1.124.1: a run killed after Pocket took an alert and before it was recorded sends it again at the next run; Pocket
    # answers a key it already has as a duplicate (no second entry, push or email), so the key must be the alert's own.
    p = D.PocketPush({"root": tempfile.mkdtemp()}, print)
    p.inbox = True
    calls = []
    p._node = lambda script, args, stdin=None: calls.append(args) or type("R", (), {"returncode": 0, "stdout": '{"entry": {"id": "e1"}, "duplicate": true}', "stderr": ""})()
    alert = {**ALERT, "dedupe_key": "harbor-gate|3901fb24cd", "issue_key": "harbor-gate"}
    assert p.send_alert(alert, pocket_url=None).startswith("inbox=e1") and p.send_alert(alert, pocket_url=None).startswith("inbox=e1")
    keys = [c[c.index("--dedupe") + 1] for c in calls]
    assert keys == ["harbor-gate|3901fb24cd"] * 2, calls


def test_a_refused_card_does_not_cost_the_digest():
    p = D.PocketPush({"root": tempfile.mkdtemp()}, lambda *a: None)
    p.inbox = True
    p._keep = lambda *a: "doc1"
    calls = []

    def node(script, args, stdin=None):
        calls.append(args)
        bad = "--items" in args
        return type("R", (), {"returncode": 1 if bad else 0, "stdout": "" if bad else '{"entry": {"id": "e1"}}', "stderr": "Item 3: a title is required" if bad else ""})()
    p._node = node
    assert p.send_digest("Digest", "text", items=[{"ref": "a1"}]).startswith("inbox=e1")
    assert len(calls) == 2 and "--items" not in calls[1], calls


def test_a_look_ahead_carries_its_cards_and_a_refused_card_does_not_cost_it():
    p = D.PocketPush({"root": tempfile.mkdtemp()}, lambda *a: None)
    p.inbox = True
    p._keep = lambda *a: "doc1"
    calls = []
    refuse = [True]

    def node(script, args, stdin=None):
        calls.append(args)
        bad = refuse[0] and "--items" in args
        return type("R", (), {"returncode": 1 if bad else 0, "stdout": "" if bad else '{"entry": {"id": "e1"}}', "stderr": "Item 3: a title is required" if bad else ""})()
    p._node = node
    alert = {**ALERT, "subject": "Look-ahead", "dedupe_key": "checkin|x"}
    assert p.send_lookahead(alert, pocket_url=None, items=[{"ref": "c1.1"}]).startswith("inbox=e1")
    assert len(calls) == 2 and "--items" in calls[0] and "--items" not in calls[1], calls
    refuse[0] = False
    calls.clear()
    p.send_lookahead(alert, pocket_url=None, items=[{"ref": "c1.1"}])
    assert len(calls) == 1 and "--items" in calls[0], calls


def test_a_pocket_outage_is_not_mistaken_for_a_refused_card():
    p = D.PocketPush({"root": tempfile.mkdtemp()}, lambda *a: None)
    p.inbox = True
    p._keep = lambda *a: "doc1"
    calls = []
    p._node = lambda script, args, stdin=None: calls.append(args) or type("R", (), {"returncode": 1, "stdout": "", "stderr": "Pocket is not answering"})()
    try:
        p.send_digest("Digest", "text", items=[{"ref": "a1"}])
        raise AssertionError("the failure goes up, so the digest is retried with its cards")
    except RuntimeError as ex:
        assert "not answering" in str(ex)
    assert len(calls) == 1, calls


def test_an_ack_names_the_decision_it_read():
    # Review 2026-11-23 (inbox-05): the ack carried the entry's id only, so a decision the owner made between the watcher
    # reading feedback and acking it (Undo, or Not useful right after Resolved) was acked unapplied. It now carries the
    # decision's time, and Pocket acks only that decision.
    p = D.PocketPush({"root": tempfile.mkdtemp()}, print)
    p.inbox = True
    calls = []
    read = '[{"id": "e1", "action": "resolved", "at": "2026-11-23T10:00:00Z"}, {"id": "e2/a1", "action": "alert", "at": "2026-11-23T10:00:01Z"}]'
    p._node = lambda script, args, stdin=None: calls.append(args) or type("R", (), {"returncode": 0, "stdout": read if args[0] == "feedback" else '{"acked": 2}', "stderr": ""})()
    assert [f["id"] for f in p.feedback()] == ["e1", "e2/a1"]
    p.ack(["e1", "e2/a1", "e3"])
    assert calls[-1] == ["ack", "e1@2026-11-23T10:00:00Z", "e2/a1@2026-11-23T10:00:01Z", "e3"], calls[-1]


def test_an_alert_carries_its_ask_next_step_and_deadline():
    # 1.190: Pocket's Inbox row and sheet lead with what the mail asks, then the suggested next step; the story's deadline is a
    # flag on the row. An alert without them sends none of the three options, so an older entry and an older Pocket are as before.
    p = D.PocketPush({"root": tempfile.mkdtemp()}, print)
    p.inbox = True
    calls = []
    p._node = lambda script, args, stdin=None: calls.append(args) or type("R", (), {"returncode": 0, "stdout": '{"entry": {"id": "e1"}}', "stderr": ""})()
    full = {**ALERT, "ask": "Pat asks for payment of invoice 42 ($1,240) by Friday.", "next_step": "Check whether\n invoice 42 is already paid.",
            "due": "2026-03-27T17:00:00-04:00"}
    p.send_alert(full, pocket_url=PATH_LINK)
    a = calls[-1]
    assert a[a.index("--ask") + 1] == full["ask"], a
    assert a[a.index("--next") + 1] == "Check whether invoice 42 is already paid.", a
    assert a[a.index("--due") + 1] == full["due"], a
    p.send_alert(ALERT, pocket_url=PATH_LINK)
    assert not {"--ask", "--next", "--due"} & set(calls[-1]), calls[-1]


if __name__ == "__main__":
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    for n, f in tests:
        f()
        print(f"ok  {n}")
    print(f"{len(tests)} passed")
