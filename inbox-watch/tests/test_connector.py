"""The connector mail source against a fake `claude` that answers the way Claude Code's stream-json does.

    python3 -m pytest tests/test_connector.py      (or: python3 tests/test_connector.py)

No mailbox, model or network: the fake reads the requested calls from the prompt and answers from a JSON mailbox file.
"""
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from inbox_monitor import mail_connector as C  # noqa: E402

FAKE = r'''#!/usr/bin/env python3
import json, os, re, sys
args = sys.argv[1:]
box = json.load(open(os.environ["FAKE_BOX"]))
log = open(os.environ["FAKE_LOG"], "a"); log.write(json.dumps(args) + "\n"); log.close()
prompt = sys.stdin.read()
calls = json.loads(prompt[prompt.index("["):])
open(os.environ["FAKE_LOG"] + ".calls", "a").write(json.dumps(calls) + "\n")
def emit(e): print(json.dumps(e))
tools = [] if box.get("no_connector") else ["mcp__claude_ai_Gmail__" + t for t in ("search_threads", "get_thread", "get_message", "send_message", "list_labels", "create_label", "label_thread", "unlabel_thread")]
emit({"type": "system", "subtype": "init", "tools": tools})
if box.get("signed_out"):  # a Claude Code nobody signed in answers every run like this
    emit({"type": "result", "subtype": "success", "is_error": True, "result": "Not logged in \u00b7 Please run /login", "usage": {}}); sys.exit(1)
skip = box.get("skip_first", 0) if len(open(os.environ["FAKE_LOG"]).readlines()) == 1 else 0  # only the first run skips
for i, c in enumerate(calls):
    if i < skip:
        continue
    tid = f"tu{i}"
    emit({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": tid, "name": c["tool"], "input": c["input"]}]}})
    name = c["tool"].rsplit("__", 1)[-1]
    if name in ("label_thread", "unlabel_thread", "create_label") and box.get("read_only_grant"):
        emit({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "is_error": True, "content": "Insufficient scope: required https://mail.google.com/"}]}})
        continue
    elif name == "list_labels":
        res = {"labels": [{"id": "INBOX", "name": "INBOX"}] + [{"id": i, "name": n} for n, i in box.get("labels", {}).items()]}
    elif name == "create_label":
        box.setdefault("labels", {})[c["input"]["displayName"]] = "Label_9"; json.dump(box, open(os.environ["FAKE_BOX"], "w"))
        res = {"id": "Label_9", "name": c["input"]["displayName"]}
    elif name in ("label_thread", "unlabel_thread"):
        res = {"id": c["input"]["threadId"], "labelIds": c["input"]["labelIds"]}
    elif name == "search_threads":
        q = c["input"]["query"]
        threads = sorted(box["threads"], key=lambda t: -max(int(x["internalDate"]) for x in t["messages"]))
        newest = lambda t: max(int(x["internalDate"]) for x in t["messages"]) / 1000
        import calendar, time as _t
        day = lambda s: calendar.timegm(_t.strptime(s, "%Y/%m/%d"))
        if re.search(r"\b(after|before):\d{9,}\b", q):  # the real connector since 2026-10-27: the seconds form finds nothing, no error
            threads = []
        if (m := re.search(r"after:(\d{4}/\d{2}/\d{2})", q)):
            threads = [] if box.get("date_blind") else [t for t in threads if newest(t) >= day(m.group(1))]
        if (m := re.search(r"before:(\d{4}/\d{2}/\d{2})", q)):
            threads = [t for t in threads if newest(t) < day(m.group(1))]
        if (m := re.search(r"newer_than:(\d+)([dh])", q)):
            threads = [t for t in threads if newest(t) >= _t.time() - int(m.group(1)) * (86400 if m.group(2) == "d" else 3600)]
        if q.strip() == "in:sent":
            threads = [t for t in box["threads"] if any("SENT" in x["labelIds"] for x in t["messages"])]
        start, size = int(c["input"].get("pageToken") or 0), int(c["input"].get("pageSize") or 50)
        page = threads[start:start + size]
        res = {"threads": [{"id": t["id"], "messageCount": len(t["messages"]), "messages": [{k: v for k, v in t["messages"][-1].items() if k != "plaintextBody"}]} for t in page]}
        if box.get("one_named"):  # the real connector since about 2026-11-21: one message a thread whatever the view, not always the newest, no labels or date
            named = lambda t: next((x for x in t["messages"] if x["id"] == t.get("named")), t["messages"][0])
            res = {"threads": [{"id": t["id"], "messageCount": 1, "messages": [{k: named(t)[k] for k in ("id", "threadId", "sender", "subject", "toRecipients")}]} for t in page]}
        if start + size < len(threads):
            res["nextPageToken"] = str(start + size)
    else:
        t = next((t for t in box["threads"] if t["id"] == c["input"].get("threadId")), None)
        if t is None:
            emit({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "is_error": True, "content": "Thread not found"}]}})
            continue
        light = c["input"].get("messageFormat") == "METADATA_ONLY"
        res = {"id": t["id"], "messageCount": len(t["messages"]), "messages": [{k: v for k, v in x.items() if not (light and k in ("plaintextBody", "subject", "snippet"))} for x in t["messages"]]}
    emit({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "content": [{"type": "text", "text": json.dumps(res)}]}]},
          "tool_use_result": {"structuredContent": res}})
emit({"type": "assistant", "message": {"content": [{"type": "text", "text": "DONE"}]}})
emit({"type": "result", "subtype": "success", "result": "DONE", "total_cost_usd": 0.002, "duration_ms": 900, "usage": {"input_tokens": 1200, "output_tokens": 20}})
'''


def msg(mid, tid, ts, sender="Pat Doe <pat@vendor.example>", labels=("INBOX",), body="The invoice is attached."):
    return {"id": mid, "threadId": tid, "internalDate": str(ts * 1000), "date": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts)),
            "labelIds": list(labels), "sender": sender, "toRecipients": ["Alex <alex@example.com>"], "subject": "Invoice 42",
            "snippet": body[:40], "plaintextBody": body}


def test_codex_labels_in_a_home_of_their_own():
    b = codex_box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 120), msg("m2", "t1", now - 60)]}, {"id": "t2", "messages": [msg("m3", "t2", now - 30)]}]
    b.save()
    m = C.ConnectorMail({"agent": "codex", "bin": str(b.codex), "codex_home": str(b.dir / "codex-src")}, "alex@example.com", "", "", b.dir)
    assert m.label_access() is None and m.label_id("Pocket Inbox") == "Pocket Inbox"
    assert m.labelled_threads("Pocket Inbox", 50) == {"t1", "t2"}
    assert "label:pocket-inbox" in b.argv()[-1]["argv"][-1], "searched by the label's Gmail name"
    m.db.execute("create table if not exists mail(message_id text primary key, thread_id text, ts integer)")
    m.db.executemany("insert or replace into mail values(?,?,?)", [("m1", "t1", now - 120), ("m2", "t1", now - 60), ("m3", "t2", now - 30)])
    m.db.commit()
    ok = m.label_threads([("t1", ["Pocket Inbox"], []), ("t2", [], ["Pocket Inbox"]), ("t9", ["Pocket Inbox"], [])])
    assert ok == {"t1", "t2"}, "a thread with no known message is skipped"
    run = b.argv()[-1]
    sent = json.loads(run["argv"][-1].split("in order: ", 1)[1].split("]. Make no", 1)[0] + "]")
    assert sent[0]["message_ids"] == ["m2"] and sent[0]["create_missing_labels"] is True, "added on the newest message"
    assert sorted(sent[1]["message_ids"]) == ["m3"] and sent[1]["remove_label_names"] == ["Pocket Inbox"]
    home = Path(run["home"])
    cfg = (home / "config.toml").read_text()
    assert home.name == "codex-home-label" and ".tools.apply_labels_to_emails]\nenabled = true" in cfg
    assert not any(f".tools.{t}]" in cfg for t in C.CODEX_READS) and "send_email" not in cfg and "destructive_enabled = false" in cfg
    b.data["codex_label_tamper"] = True
    b.save()
    assert m.label_threads([("t1", ["Pocket Inbox"], [])]) == set(), "a call with other arguments than asked does not count"
    claude = Box().mail()
    assert claude.label_access() is None, "1.75.1: Claude's connector changes labels too"


def test_claude_labels_locked_down():
    b = Box()
    m = b.mail()
    assert m.label_id("Pocket Inbox") == "Label_9", "made when missing"
    n = len(b.argv())
    assert m.label_id("Pocket Inbox") == "Label_9" and len(b.argv()) == n, "remembered: no second lookup"
    assert m.label_threads([("t1", ["Label_9"], []), ("t2", [], ["Label_9"])]) == {"t1", "t2"}
    args = b.argv()[-1]
    allowed = args[args.index("--allowedTools") + 1].split(",")
    assert sorted(allowed) == sorted(C.LABEL_TOOLS) and "send_message" not in allowed
    blocked = args[args.index("--disallowedTools") + 1].split(",")
    assert C.PREFIX + "send_message" in blocked and C.PREFIX + "get_thread" in blocked and C.PREFIX + "label_thread" not in blocked
    w = m.fetch
    guard = lambda tool, inp: subprocess.run(["python3", "-I", str(w.label_guard)], input=json.dumps({"tool_name": C.PREFIX + tool, "tool_input": inp}),
                                             capture_output=True, text=True).stdout
    assert guard("label_thread", {"threadId": "t1", "labelIds": ["Label_9"]}) == "", "the asked-for change passes"
    assert "deny" in guard("label_thread", {"threadId": "t7", "labelIds": ["Label_9"]}), "another thread is refused"
    assert "deny" in guard("label_thread", {"threadId": "t1", "labelIds": ["TRASH"]}), "another label is refused"
    assert "deny" in guard("send_message", {"to": "x@example.com"}), "anything else is refused"
    assert "deny" in guard("create_label", {"displayName": "Other"})
    b.data["read_only_grant"] = True
    b.save()
    try:
        m.label_threads([("t1", ["Label_9"], [])])
        raise AssertionError("a read-only grant must raise")
    except C.MailError as e:
        assert e.resp.status == 403 and "reconnect Gmail" in str(e), "a read-only grant says what to do"


def test_claude_read_only_falls_back_to_codex_for_labels():
    b = codex_box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 60)]}]
    b.data["read_only_grant"] = True
    b.save()
    m = C.ConnectorMail({"agent": "claude", "bin": str(b.bin), "fallback_agent": "codex", "fallback": {"bin": str(b.codex), "codex_home": str(b.dir / "codex-src")}},
                        "alex@example.com", "", "", b.dir)
    m.db.execute("create table if not exists mail(message_id text primary key, thread_id text, ts integer)")
    m.db.execute("insert or replace into mail values('m1','t1',?)", (now - 60,))
    m.db.commit()
    lid = m.label_id("Pocket Inbox")
    assert lid == "Pocket Inbox", "Claude may not even make the label (a read-only grant, 2026-10-21): Codex does, by name"
    assert m.label_threads([("t1", [lid], [])]) == {"t1"}, "the change went through Codex instead"
    sent = b.argv()[-1]
    assert Path(sent["home"]).name == "codex-home-label" and '"add_label_names": ["Pocket Inbox"]' in sent["argv"][-1], "by name, in Codex's label home"


class Box:
    def __init__(self):
        self.dir = Path(tempfile.mkdtemp(prefix="conn-test-"))
        self.bin = self.dir / "claude"
        self.bin.write_text(FAKE)
        self.bin.chmod(self.bin.stat().st_mode | stat.S_IEXEC)
        self.file, self.log = self.dir / "box.json", self.dir / "calls.log"
        os.environ["FAKE_BOX"], os.environ["FAKE_LOG"] = str(self.file), str(self.log)
        self.data = {"threads": []}
        self.save()

    def save(self):
        self.file.write_text(json.dumps(self.data))

    def mail(self, **kw):
        return C.ConnectorMail({"provider": "connector", "bin": str(self.bin), **kw}, "alex@example.com", "newer_than:2d", "", self.dir)

    def argv(self):
        return [json.loads(x) for x in self.log.read_text().splitlines()]


def test_changed_threads_sees_new_messages_once():
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 60)]}]
    b.save()
    m = b.mail()
    changed, cur, rebase = m.changed_threads(f"t:{now - 300}")
    assert changed == {"t1"} and cur.startswith("t:") and rebase is False
    changed, _, _ = m.changed_threads(cur)
    assert changed == set(), "a thread with nothing new is not changed again"
    b.data["threads"][0]["messages"].append(msg("m2", "t1", now))
    b.save()
    changed, _, _ = m.changed_threads(cur)
    assert changed == {"t1"}


def searches(b, recent=False):
    """Every search_threads call the fake was asked for, in order: the window, probe and other searches, or (recent=True)
    the follow-up listings (`newer_than:Nh`, 1.142.1), which ride in the same call as a check's window search."""
    calls = (json.loads(x) for x in Path(str(b.log) + ".calls").read_text().splitlines())
    found = [c["input"] for call in calls for c in call if c["tool"].endswith("search_threads")]
    return [c for c in found if bool(re.match(r"newer_than:\d+h ", c["query"])) == recent]


def test_a_check_after_more_than_three_days_says_what_it_skipped():
    # Review 2026-11-23 (inbox-11): a check reads at most MAX_LOOKBACK_S back. After a longer gap (Pocket or the connector
    # down for days) the older mail was skipped and nothing said so.
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "old", "messages": [msg("m1", "old", now - 6 * 86400)]}, {"id": "new", "messages": [msg("m2", "new", now - 60)]}]
    b.save()
    said = []
    m = C.ConnectorMail({"provider": "connector", "bin": str(b.bin)}, "alex@example.com", "newer_than:2d", "", b.dir, log=said.append)
    changed, _, _ = m.changed_threads(f"t:{now - 7 * 86400}")
    assert "new" in changed and "old" not in changed, changed
    assert len(said) == 1 and "7 days" in said[0] and "not checked" in said[0], said
    said.clear()
    m.changed_threads(f"t:{now - 300}")
    assert said == [], "a check after a normal gap says nothing"


def test_time_bounds_reach_the_connector_as_dates():
    """Since 2026-10-27 the claude.ai connector answers `after:<seconds>` with nothing and no error (reported by a colleague, 2026-10-28)."""
    import datetime as dt
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 60)]}]
    b.save()
    m = b.mail()
    assert m.changed_threads(f"t:{now - 300}")[0] == {"t1"}, "found through the date form; the fake answers the seconds form with nothing"
    sent = searches(b)[-1]["query"]
    since = now - 300 - C.OVERLAP_S
    assert sent.startswith("after:" + dt.datetime.fromtimestamp(since - 86400, dt.timezone.utc).strftime("%Y/%m/%d") + " "), sent
    assert not re.search(r"(after|before):\d{9,}", sent)
    ids = m.search_ids(f"(from:pat@vendor.example) before:{now + 1} -in:spam", 25)
    assert ids == ["m1"]
    sent = searches(b)[-1]["query"]
    assert "before:" + dt.datetime.fromtimestamp(now + 1 + 2 * 86400, dt.timezone.utc).strftime("%Y/%m/%d") in sent, sent
    assert C.date_form("after:1793178247 -in:spam before:1793264647") == "after:2026/10/27 -in:spam before:2026/10/31", "a day back, two days on (both are 09:04 UTC)"
    assert C.date_form("newer_than:2d before:2026/10/30 after:12345") == "newer_than:2d before:2026/10/30 after:12345", "only Unix seconds change"


def test_the_scope_reaches_every_fetch():
    """1.100: inbox only, or inbox plus labels, bounds the window search, the baseline and the blind probe alike; the archive search is not bounded."""
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 60)]}]
    b.save()
    m = b.mail(scope={"mode": "inbox"})
    m.changed_threads(f"t:{now - 300}")
    assert searches(b)[-1]["query"].endswith(" -in:spam -in:trash -in:draft {in:inbox in:sent}"), searches(b)[-1]["query"]
    m.baseline_threads()
    assert searches(b)[-1]["query"] == "newer_than:2d in:inbox", searches(b)[-1]["query"]
    m.search_ids("from:pat@vendor.example", 10)
    assert "in:inbox" not in searches(b)[-1]["query"], "an archive or research search is not the scope's business"
    m = b.mail(scope={"mode": "inbox_labels", "labels": ["Clients", "Team/Ask first"]})
    m.baseline_threads("newer_than:1d")
    assert searches(b)[-1]["query"] == "newer_than:1d {in:inbox label:Clients label:Team-Ask-first}", searches(b)[-1]["query"]
    b.data["threads"] = []
    b.data["date_blind"] = True
    b.save()
    m.changed_threads(f"t:{now - 300}")
    probe = searches(b)[-1]["query"]
    assert probe.startswith("newer_than:1d ") and probe.endswith(" {in:inbox label:Clients label:Team-Ask-first}"), probe
    assert b.mail().scope == "" and "in:inbox" not in (b.mail().baseline_threads() or searches(b)[-1]["query"])


def test_a_scoped_read_keeps_the_owners_replies_not_a_new_email():
    """A reply carries neither INBOX nor a filter's label, and it is how the watcher learns a story was answered. An email the owner starts stays out."""
    from inbox_monitor.mail_connector import new_outbound
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "reply", "messages": [msg("r1", "reply", now - 900), msg("r2", "reply", now - 60, labels=("SENT",))]},
                         {"id": "new", "messages": [msg("n1", "new", now - 60, sender="Alex <alex@example.com>", labels=("SENT",))]},
                         {"id": "got", "messages": [msg("g1", "got", now - 60)]}]
    b.save()
    changed, _, _ = b.mail(scope={"mode": "inbox"}).changed_threads(f"t:{now - 300}")
    assert changed == {"reply", "got"}, changed
    sent = {"labelIds": ["SENT"]}
    assert new_outbound({"messageCount": 1, "messages": [sent]})
    assert not new_outbound({"messageCount": 2, "messages": [sent]}), "a reply"
    assert not new_outbound({"messageCount": 1, "messages": [{"labelIds": ["SENT", "INBOX"]}]}), "an email to yourself"
    assert not new_outbound({"messageCount": 1, "messages": [{"labelIds": ["SENT", "Label_2"]}]}), "under a label"
    assert not new_outbound({"messages": [sent]}), "Codex's search does not say how long a thread is, so the email is read"


def test_a_notice_sent_to_the_owner_as_their_own_mailbox_is_read():
    """1.160.2 (Damon, 2026-12-09): a booking portal sends as the owner's mailbox under an alias (agents@ for damon@) and writes to
    the owner. Gmail files it SENT only, like an email the owner started, and the scoped read dropped it: 34 of 35 notices."""
    from inbox_monitor.mail_connector import new_outbound
    b = Box()
    now = int(time.time())
    notice = msg("b1", "booked", now - 60, sender='"Nova, UltraWeb Labs" <agents@example.com>', labels=("SENT",))
    b.data["threads"] = [{"id": "booked", "messages": [notice]},
                         {"id": "new", "messages": [msg("n1", "new", now - 60, sender="Alex <alex@example.com>", labels=("SENT",))]}]
    b.save()
    changed, _, _ = b.mail(scope={"mode": "inbox"}).changed_threads(f"t:{now - 300}")
    assert changed == {"booked"}, changed
    head = lambda frm, to, cc="": {"labelIds": ["SENT"], "payload": {"headers": [{"name": "From", "value": frm}, {"name": "To", "value": to}, {"name": "Cc", "value": cc}]}}
    one = lambda m: {"messageCount": 1, "messages": [m]}
    assert not new_outbound(one(head("agents@example.com", "Alex <ALEX@example.com>")), "alex@example.com"), "a notice to the owner"
    assert not new_outbound(one(head("agents@example.com", "pat@vendor.example", "alex@example.com")), "alex@example.com"), "copied to the owner"
    assert new_outbound(one(head("Alex <alex@example.com>", "alex@example.com")), "alex@example.com"), "a note to self the owner wrote"
    assert new_outbound(one(head("agents@example.com", "pat@vendor.example")), "alex@example.com"), "sent under an alias to someone else"
    assert new_outbound(one({"labelIds": ["SENT"], "sender": "alex@example.com"}), "alex@example.com"), "the owner's own, by sender"
    assert not new_outbound(one({"labelIds": ["SENT"], "sender": "agents@example.com"}), "alex@example.com"), "unknown recipients: read it"
    assert new_outbound(one({"labelIds": ["SENT"]}), "alex@example.com"), "nothing to go on: as before"


def test_gmail_history_keeps_the_owners_replies_inside_a_scope():
    """The same rule on the Gmail API path, which reads history rather than searching."""
    try:
        import googleapiclient  # noqa: F401
    except ImportError:  # CI has no Google client, and this test makes no real call
        class HttpError(Exception):
            def __init__(self, resp, content):
                super().__init__(resp.reason)
                self.resp = resp

        fake = {"googleapiclient": {}, "googleapiclient.discovery": {"build": None}, "googleapiclient.errors": {"HttpError": HttpError}}
        for name, attrs in fake.items():
            sys.modules[name] = type(sys)(name)
            vars(sys.modules[name]).update(attrs)
    from inbox_monitor.mail_gmail import Gmail, HttpError

    class Req:
        def __init__(self, v):
            self.v = v

        def execute(self):
            if isinstance(self.v, Exception):
                raise self.v
            return self.v

    class Api:
        def history(self):
            return self

        def threads(self):
            return self

        def list(self, **_kw):
            added = [("reply", ["SENT"]), ("new", ["SENT"]), ("gone", ["SENT"]), ("got", ["INBOX"]), ("filed", ["Label_9"])]
            return Req({"history": [{"messagesAdded": [{"message": {"threadId": t, "labelIds": ls}} for t, ls in added]}], "historyId": "9"})

        def get(self, id, **_kw):
            if id == "gone":
                return Req(HttpError(type("R", (), {"status": 404, "reason": "gone"})(), b"{}"))
            return Req({"messages": [{"id": "1"}, {"id": "2"}] if id == "reply" else [{"id": "1"}]})

    g = Gmail.__new__(Gmail)
    g.u, g.scope, g._scope_ids, g.arrived_labels = Api(), {"mode": "inbox"}, None, {}
    assert g.changed_threads("1") == ({"reply", "got"}, "9", False), "a 404 on one thread is not an expired cursor"
    g.scope, g._scope_ids = {"mode": "all"}, None
    assert g.changed_threads("1")[0] == {"reply", "new", "gone", "got", "filed"}, "Everything asks nothing extra"


def test_list_labels_names_the_owners_labels():
    """1.100: the scope picker's label list, from the Claude transport; Gmail's own labels (INBOX) are left out, names sorted."""
    b = Box()
    b.data["labels"] = {"Team/Ask first": "Label_174", "Clients": "Label_2"}
    b.save()
    assert b.mail().list_labels() == ["Clients", "Team/Ask first"]
    assert b.mail().label_map()["Label_174"] == "Team/Ask first"


def test_paging_stops_at_mail_already_seen():
    """The date window holds a day or two of seen mail; pages are newest first and stop once a page has nothing unseen."""
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": f"t{i}", "messages": [msg(f"m{i}", f"t{i}", now - 3600 - i * 10)]} for i in range(120)]
    b.save()
    m = b.mail()
    changed, cur, _ = m.changed_threads(f"t:{now - 300}")
    assert len(changed) == 120 and len(searches(b)) == 3, "50 + 50 + 20: every page had unseen mail"
    b.data["threads"].append({"id": "new", "messages": [msg("mnew", "new", now)]})
    b.save()
    assert m.changed_threads(cur)[0] == {"new"}
    assert len(searches(b)) == 5, "two pages: the first had the new thread, the second nothing unseen, so the third was not read"
    assert m.changed_threads(cur)[0] == set() and len(searches(b)) == 6, "nothing new: one page"


def one_named_box(now):
    """A mailbox behind the connector as it has answered since about 2026-11-21: a search names one message a thread, and
    for the thread here it is the owner's sent mail, not the newest."""
    b = Box()
    b.data["one_named"] = True
    b.data["threads"] = [{"id": "t1", "named": "s1", "messages": [msg("s1", "t1", now - 4000, sender="Alex <alex@example.com>", labels=("SENT",))]}]
    b.save()
    return b


def reads(b):
    """Every get_thread call the fake was asked for: (thread id, format)."""
    calls = (json.loads(x) for x in Path(str(b.log) + ".calls").read_text().splitlines())
    return [(c["input"]["threadId"], c["input"].get("messageFormat")) for call in calls for c in call if c["tool"].endswith("get_thread")]


def test_a_reply_the_search_does_not_name_is_found():
    """A colleague's report, 2026-12-02: a client's reply at 11:47 in a thread the watcher knew was never read. The search kept
    naming his own 10:47 message, which was seen, so the thread counted as unchanged."""
    now = int(time.time())
    b = one_named_box(now)
    m = b.mail()
    m._meta("follow_ups_at", now - 4300)  # not this mailbox's first check
    assert m.changed_threads(f"t:{now - 4300}")[0] == {"t1"}, "the owner's email, new at the time"
    m.commit_seen()
    b.data["threads"][0]["messages"].append(msg("r1", "t1", now - 120, body="Yes, let's go ahead."))
    b.save()
    before = len(b.argv())
    changed, cur, _ = m.changed_threads(f"t:{now - 300}")
    assert changed == {"t1"}, "the reply makes the thread changed though the search still names the seen message"
    assert searches(b, recent=True)[-1]["query"] == "newer_than:1h -in:spam -in:trash -in:draft", searches(b, recent=True)[-1]
    assert reads(b)[-1] == ("t1", "METADATA_ONLY"), "the thread's message ids, without its text"
    assert len(b.argv()) - before == 2, "two calls: both searches in one, the id read in another"
    m.commit_seen()
    assert m.changed_threads(cur)[0] == set(), "and it is not changed again"
    b.data["threads"][0]["messages"].append(msg("s2", "t1", now - 5, sender="Alex <alex@example.com>", labels=("SENT",)))
    b.save()
    assert m.changed_threads(cur)[0] == {"t1"}, "the owner's answer counts too: it is how the watcher learns a story was answered"


def test_the_follow_up_read_costs_nothing_on_a_quiet_hour():
    now = int(time.time())
    b = one_named_box(now)
    m = b.mail()
    m._meta("follow_ups_at", now - 4300)
    m.changed_threads(f"t:{now - 4300}")
    m.commit_seen()
    before = len(b.argv())
    assert m.changed_threads(f"t:{now - 300}")[0] == set()
    assert len(b.argv()) - before == 1, "no mail in the last hour: one call, no thread read"
    assert m.changed_threads(f"t:{now - 3 * 3600}")[0] == set()
    assert searches(b, recent=True)[-1]["query"].startswith("newer_than:4h "), "after a gap the listing reaches back to the last check (plus the overlap)"


def test_messages_the_search_never_named_are_not_news():
    """Before 1.142.1 only the named message was marked seen. The rest of a thread was read when that one was judged, so on
    the first follow-up read an unseen message OLDER than a seen one is not new; one newer than every seen one is."""
    now = int(time.time())
    b = one_named_box(now)
    old = [msg("i0", "t1", now - 9000), msg("s1", "t1", now - 4000, sender="Alex <alex@example.com>", labels=("SENT",))]
    b.data["threads"] = [{"id": "t1", "named": "s1", "messages": old},
                         {"id": "t2", "named": "s3", "messages": [msg("i2", "t2", now - 8000), msg("s3", "t2", now - 7000, labels=("SENT",)), msg("i4", "t2", now - 6000)]},
                         {"id": "t3", "named": "i5", "messages": [msg("i5", "t3", now - 9000), msg("s6", "t3", now - 5000, labels=("SENT",))]}]
    b.save()
    said = []
    m = C.ConnectorMail({"provider": "connector", "bin": str(b.bin)}, "alex@example.com", "newer_than:2d", "", b.dir, log=said.append)
    m._mark_seen([("s1", "t1"), ("s3", "t2"), ("s6", "t3")])  # what an older version left: the named messages only (t3's search names another one now)
    m.commit_seen()
    m.db.execute("delete from connector_meta where key='follow_ups_at'")
    m.db.commit()
    changed, cur, _ = m.changed_threads(f"t:{now - 300}")
    assert searches(b, recent=True)[-1]["query"].startswith("newer_than:72h "), "the first follow-up read reaches back three days"
    assert changed == {"t2"}, f"t2's reply came after the last message seen there; t1's and t3's unseen messages are older than one: {changed}"
    assert any("follow-ups: 1 thread" in x for x in said), said
    m.commit_seen()
    assert m._meta("follow_ups_at") and m.changed_threads(cur)[0] == set()
    assert searches(b, recent=True)[-1]["query"].startswith("newer_than:1h "), "only the first read is the long one"
    assert m._was_seen("i0") and m._was_seen("i4"), "every message read is seen from then on"


def test_the_first_read_does_not_judge_again_what_the_watcher_read():
    """Before 1.142.1 a thread judged for one named message was read whole: a reply judged with it was never marked seen.
    The first read asks the engine's archive; later ones do not (a lookup's mail is archived unjudged)."""
    now = int(time.time())
    b = one_named_box(now)
    b.data["threads"] = [{"id": "t1", "named": "s1", "messages": [msg("s1", "t1", now - 4000, labels=("SENT",)), msg("r1", "t1", now - 3900)]},
                         {"id": "t2", "named": "s2", "messages": [msg("s2", "t2", now - 4000, labels=("SENT",)), msg("r2", "t2", now - 3900)]}]
    b.save()
    m = b.mail()
    m._mark_seen([("s1", "t1"), ("s2", "t2")])
    m.commit_seen()
    m.db.execute("delete from connector_meta where key='follow_ups_at'")
    m.db.commit()
    m.read_before = lambda ids: {"r1"} & set(ids)  # r1 was read (and judged) with s1; r2 never was
    assert m.changed_threads(f"t:{now - 300}")[0] == {"t2"}
    m.commit_seen()
    b.data["threads"][0]["messages"].append(msg("r3", "t1", now - 30))
    b.save()
    m.read_before = lambda ids: set(ids)
    assert m.changed_threads(f"t:{now - 300}")[0] == {"t1"}, "after the first read the archive is not asked"


def test_a_run_that_dies_reads_the_follow_ups_again():
    """The marks and the first-read flag are written by commit_seen (1.124.1), after the engine has the threads in its backlog."""
    now = int(time.time())
    b = one_named_box(now)
    b.data["threads"][0]["messages"].append(msg("r1", "t1", now - 120))
    b.save()
    m = b.mail()
    m._mark_seen([("s1", "t1")])
    m.commit_seen()
    assert b.mail().changed_threads(f"t:{now - 300}")[0] == {"t1"}, "a run that never reached commit_seen"
    assert b.mail().changed_threads(f"t:{now - 300}")[0] == {"t1"}, "so the next run finds the reply again"


def test_follow_ups_respect_promotions_scope_and_the_switch():
    now = int(time.time())
    b = one_named_box(now)
    b.data["threads"] = [{"id": "promo", "named": "p1", "messages": [msg("p1", "promo", now - 4000), msg("p2", "promo", now - 60, labels=("CATEGORY_PROMOTIONS",))]},
                         {"id": "mine", "named": "o1", "messages": [msg("o1", "mine", now - 60, sender="Alex <alex@example.com>", labels=("SENT",))]},
                         {"id": "real", "named": "a1", "messages": [msg("a1", "real", now - 4000), msg("a2", "real", now - 60)]}]
    b.save()
    m = b.mail(scope={"mode": "inbox"})
    m._mark_seen([("p1", "promo"), ("a1", "real"), ("o1", "mine")])
    m.commit_seen()
    assert m.changed_threads(f"t:{now - 300}")[0] == {"real"}, "a promotion alone is not a change"
    m = b.mail(scope={"mode": "inbox"})
    m.db.execute("delete from connector_seen where message_id='o1'")
    m.db.commit()
    m.db.execute("delete from connector_seen where message_id='p1'")
    m.db.execute("update connector_seen set message_id='p0' where message_id='a1'")  # so only the search's own naming speaks for these two
    m.db.commit()
    b.data["threads"][0] = {"id": "promo", "named": "p2", "messages": [msg("p2", "promo", now - 60, labels=("CATEGORY_PROMOTIONS",))]}
    b.save()
    assert m.changed_threads(f"t:{now - 300}")[0] == {"real"}, ("the search names new mail without its labels; the read shows a promotion and "
                                                                 "an email the owner started outside an inbox scope, so both are taken back")
    off = b.mail(scope={"mode": "inbox"}, follow_ups=False)
    before = len(b.argv())
    assert off.changed_threads(f"t:{now - 300}")[0] == {"promo", "mine", "real"}, "follow_ups = false: the search alone, which no longer tells them apart"
    assert len(b.argv()) - before == 1 and len(searches(b, recent=True)) == 2, "one call, no follow-up listing"


def test_a_blind_window_still_reads_what_the_listing_finds():
    """The follow-up listing does not use the date form, so mail it finds is read even if the window search answers nothing; that check is not blind."""
    now = int(time.time())
    b = one_named_box(now)
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 600)]}]
    b.data["date_blind"] = True
    b.save()
    m = b.mail()
    m._meta("follow_ups_at", now - 300)
    assert m.changed_threads(f"t:{now - 300}")[0] == {"t1"}
    for _ in range(C.BLIND_RUNS + 1):
        m.changed_threads(f"t:{now - 300}")
    assert m._meta("blind_runs") in (None, "0"), "the listing held the thread each time"


def test_a_failed_follow_up_read_fails_the_check():
    now = int(time.time())
    b = one_named_box(now)
    b.data["threads"][0]["messages"].append(msg("r1", "t1", now - 120))
    b.save()
    m = b.mail()
    m._mark_seen([("s1", "t1")])
    m.commit_seen()
    m.fetch.thread_ids = lambda tids: {t: C.MailError(503, "the fetch model did not make this call") for t in tids}
    try:
        m.changed_threads(f"t:{now - 300}")
        assert False, "a read that failed must not pass for a quiet thread"
    except C.MailError as e:
        assert e.resp.status == 503
    assert not m._swept and not b.mail()._was_seen("r1"), "nothing recorded: the next check reads it again"


def test_a_fallback_transport_reads_follow_ups_only_for_the_one_that_needs_them():
    """Codex's search lists every email, so a check Codex answered needs no thread read; one Claude answered does, and a failed
    light read falls back to Codex reading the threads whole."""
    class T:
        page, threads_per_call, name = 50, 8, "connector"

        def __init__(self, one, fail=False):
            self.names_one_message, self.fail, self.calls, self.last_usage = one, fail, [], {}

        def search(self, q, size, token):
            self.calls.append(("search", q))
            if self.fail:
                raise C.MailError(503, "down")
            return [{"id": "t1", "messages": [{"id": "s1"}]}], None

        def read_threads(self, tids):
            self.calls.append(("read", tuple(tids)))
            return {t: [{"id": "s1", "internalDate": "1000", "labelIds": []}, {"id": "r1", "internalDate": "2000", "labelIds": ["INBOX"]}] for t in tids}

    def mail(primary, backup):
        d = Path(tempfile.mkdtemp(prefix="conn-test-"))
        m = C.ConnectorMail.__new__(C.ConnectorMail)
        C.ConnectorMail.__init__(m, {"provider": "connector", "bin": "/bin/false"}, "alex@example.com", "newer_than:2d", "", d)
        m.fetch = C.FallbackConnector(primary, backup)
        m._mark_seen([("s1", "t1")])
        m.commit_seen()
        return m
    now = int(time.time())
    claude, codex = T(True), T(False)
    assert mail(claude, codex).changed_threads(f"t:{now - 300}")[0] == {"t1"} and ("read", ("t1",)) in claude.calls and not codex.calls
    claude, codex = T(True, fail=True), T(False)
    assert mail(claude, codex).changed_threads(f"t:{now - 300}")[0] == set() and not [c for c in codex.calls if c[0] == "read"], "Codex answered the search: no thread read"


def test_a_blind_search_fails_the_check():
    """Nothing found in a window of a day or more while newer_than:1d has mail: the third such check raises, status says why."""
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 7200)]}]
    b.data["date_blind"] = True
    b.save()
    m = b.mail()
    m._meta("follow_ups_at", now - 300)  # not the first check: the follow-up listing is the last hour, which holds nothing here
    for i in range(C.BLIND_RUNS - 1):
        assert m.changed_threads(f"t:{now - 300}")[0] == set()
        assert len(searches(b)) == 2 * (i + 1), "the window search and the newer_than:1d probe"
    try:
        m.changed_threads(f"t:{now - 300}")
        assert False, "the third blind check should fail"
    except C.MailError as e:
        assert e.resp.status == 502 and "blind" in str(e) and "newer_than:1d finds 1 thread" in str(e) and "Gmail connector" not in str(e), str(e)
    b.data["date_blind"] = False
    b.save()
    assert m.changed_threads(f"t:{now - 300}")[0] == {"t1"}, "the search works again: the check passes and the mail is seen"
    assert m._meta("blind_runs") == "0"
    b.data["date_blind"] = True
    b.save()
    assert m.changed_threads(f"t:{now - 300}")[0] == set(), "counting starts over"


def test_a_quiet_mailbox_is_not_blind():
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "old", "messages": [msg("mo", "old", now - 10 * 86400)]}]
    b.save()
    m = b.mail()
    for _ in range(C.BLIND_RUNS + 1):
        assert m.changed_threads(f"t:{now - 300}")[0] == set()
    assert m._meta("blind_runs") == "0" and len(searches(b)) == 2 * (C.BLIND_RUNS + 1), "the probe found nothing either: no mail in a day is just quiet"


def test_spam_and_promotions_alone_do_not_count():
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t9", "messages": [msg("m9", "t9", now - 10, labels=("CATEGORY_PROMOTIONS",))]}]
    b.save()
    assert b.mail().changed_threads(f"t:{now - 300}")[0] == set()


def test_thread_raw_reads_like_the_gmail_api():
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 60, body="Please confirm the install date.")]}]
    b.save()
    raw = b.mail().thread_raw("t1")
    assert raw[0]["id"] == "m1" and raw[0]["threadId"] == "t1" and raw[0]["internalDate"] == str((now - 60) * 1000)
    from inbox_monitor import engine as E
    E.MAILBOX = "alex@example.com"
    row = E.parse_message(raw[0])
    assert row["subject"] == "Invoice 42" and row["sender"].startswith("Pat Doe") and "install date" in row["body"]
    assert row["ts"] == now - 60 and row["from_owner"] == 0


def test_missing_thread_is_a_404():
    b = Box()
    try:
        b.mail().thread_raw("nope")
    except C.MailError as e:
        assert e.resp.status == 404
    else:
        raise AssertionError("expected a 404")


def test_prefetch_batches_threads_into_few_calls():
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": f"t{i}", "messages": [msg(f"m{i}", f"t{i}", now - i)]} for i in range(10)]
    b.save()
    m = b.mail()
    m.prefetch_threads([f"t{i}" for i in range(10)])
    assert len(b.argv()) == 2, "10 threads at 8 per call is two calls"
    m.thread_raw("t3")
    assert len(b.argv()) == 2, "a prefetched thread costs no further call"


def test_skipped_calls_are_retried():
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now)]}, {"id": "t2", "messages": [msg("m2", "t2", now)]}]
    b.data["skip_first"] = 1
    b.save()
    m = b.mail()
    m.prefetch_threads(["t1", "t2"])
    assert len(b.argv()) == 2 and "t1" in m._cache and "t2" in m._cache


def test_the_call_is_locked_to_read_tools():
    b = Box()
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", int(time.time()))]}]
    b.save()
    m = b.mail()
    m.thread_raw("t1")
    argv = b.argv()[0]
    assert argv[argv.index("--tools") + 1] == ""
    assert argv[argv.index("--permission-mode") + 1] == "dontAsk"
    denied = argv[argv.index("--disallowedTools") + 1].split(",")
    assert "mcp__claude_ai_Gmail__send_message" in denied and "mcp__claude_ai_Gmail__trash_thread" in denied and "mcp__claude_ai_Google_Drive" in denied
    assert set(argv[argv.index("--allowedTools") + 1].split(",")) == set(C.READ_TOOLS)
    settings = json.loads(argv[argv.index("--settings") + 1])
    hook = settings["hooks"]["PreToolUse"][0]
    assert hook["matcher"] == "*"
    guard = m.fetch.guard
    import subprocess
    for tool, allowed in (("mcp__claude_ai_Gmail__get_thread", True), ("mcp__claude_ai_Gmail__send_message", False), ("Bash", False)):
        r = subprocess.run([sys.executable, "-I", str(guard)], input=json.dumps({"tool_name": tool}), capture_output=True, text=True)
        decided = json.loads(r.stdout)["hookSpecificOutput"]["permissionDecision"] if r.stdout.strip() else "allow"
        assert (decided == "allow") == allowed, (tool, decided)


def test_no_connector_says_how_to_fix_it():
    b = Box()
    b.data["no_connector"] = True
    b.save()
    try:
        b.mail().changed_threads(f"t:{int(time.time())}")
    except C.MailError as e:
        assert e.resp.status == 401 and "Connectors" in str(e)
    else:
        raise AssertionError("expected a 401")


def test_a_signed_out_claude_is_not_a_missing_connector():
    """Setup read a Claude Code nobody had signed in as "signed in, no Gmail connector" and made it the judge."""
    b = Box()
    b.data["signed_out"] = True
    b.save()
    try:
        b.mail().whoami()
    except C.MailError as e:
        assert e.resp.status == 401 and e.signed_in is False and "not signed in" in str(e)
    else:
        raise AssertionError("expected a 401")
    b.data = {"no_connector": True, "threads": []}
    b.save()
    try:
        b.mail().whoami()
    except C.MailError as e:
        assert e.resp.status == 401 and getattr(e, "signed_in", True)
    else:
        raise AssertionError("expected a 401")


def test_whoami_is_the_sender_of_sent_mail():
    b = Box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now, sender="Alex Rivera <Alex@Example.com>", labels=("SENT",))]}]
    b.save()
    assert b.mail().whoami() == {"email": "alex@example.com", "name": "Alex Rivera", "senders": ["alex@example.com"]}


def test_whoami_lists_every_sender_of_recent_sent_mail():
    """1.81: an owner who sometimes sends from an alias: the newest sender is the answer, the others are listed, replies from
    other people in a sent thread are not."""
    b = Box()
    now = int(time.time())
    b.data["threads"] = [
        {"id": "t1", "messages": [msg("m1", "t1", now, sender="Alex Rivera <alias@example.org>", labels=("SENT",))]},
        {"id": "t2", "messages": [msg("m2", "t2", now - 60, sender="Alex Rivera <Alex@Example.com>", labels=("SENT",))]},
        {"id": "t4", "messages": [msg("m5", "t4", now - 200, sender="Alex <alex@example.com>", labels=("SENT",)),
                                  msg("m3", "t4", now - 100, sender="Pat <pat@vendor.example>", labels=("INBOX",))]},
        {"id": "t3", "messages": [msg("m4", "t3", now - 120, sender="Alex <alex@example.com>", labels=("SENT",))]}]
    b.save()
    who = b.mail().whoami()
    assert who["email"] == "alias@example.org" and who["senders"] == ["alias@example.org", "alex@example.com"], who


def test_cursors_do_not_cross_sources():
    assert C.ConnectorMail.cursor_ok("t:1790000000") and not C.ConnectorMail.cursor_ok("123456")


FAKE_CODEX = r"""#!/usr/bin/env python3
import json, os, re, sys
args = sys.argv[1:]
box = json.load(open(os.environ["FAKE_BOX"]))
log = open(os.environ["FAKE_LOG"], "a"); log.write(json.dumps({"argv": args, "home": os.environ.get("CODEX_HOME")}) + "\n"); log.close()
prompt = args[-1]
def emit(e): print(json.dumps(e))
if box.get("codex_bot_check"):
    emit({"type": "turn.failed", "error": {"message": "unexpected status 403 Forbidden: cloudflare challenge"}}); sys.exit(1)
lab = re.search(r"Call gmail_apply_labels_to_emails once for each of these argument objects, exactly as given, in order: (\[.*\])\.", prompt)
if lab:  # 1.75: label changes, one call per item; box["codex_label_tamper"] makes the model swap a label name
    for i, a in enumerate(json.loads(lab.group(1))):
        if box.get("codex_label_tamper") and i == 0:
            a = {**a, "add_label_names": ["SPAM"]}
        emit({"type": "item.completed", "item": {"type": "mcp_tool_call", "server": "codex_apps", "tool": "gmail.apply_labels_to_emails", "arguments": a,
              "status": "completed", "result": {"structured_content": {"success": True, "added_label_ids": a["add_label_names"], "removed_label_ids": a["remove_label_names"]}}}})
    emit({"type": "turn.completed", "usage": {"input_tokens": 900, "output_tokens": 10}})
    sys.exit(0)
m = re.search(r"Call gmail_(\w+) exactly once(?: with these arguments: (\{.*\}))?\.", prompt)
tool, a = m.group(1), json.loads(m.group(2) or "{}")
if tool == "get_profile":
    res = {"email": "Alex@Example.com", "name": "Alex Rivera"}
elif tool == "list_labels":
    res = {"labels": [{"id": "Label_42", "name": "Orders/Shipping"}]}
elif tool == "search_emails":
    res = {"emails": [{"id": x["id"], "thread_id": t["id"], "from_": x["sender"], "labels": x["labelIds"]} for t in box["threads"] for x in t["messages"][-1:]]}
else:
    res = {"responses": [{"id": t["id"], "messages": [{"id": x["id"], "thread_id": t["id"], "label_ids": x["labelIds"], "internal_date": x["internalDate"],
            "snippet": x["snippet"], "payload": {"mime_type": "multipart/alternative", "headers": [{"name": "From", "value": x["sender"]}, {"name": "Subject", "value": x["subject"]}],
            "body": {"content": None}, "parts": [{"mime_type": "text/plain", "body": {"content": x["plaintextBody"]}, "parts": []}]}} for x in t["messages"]]}
            for t in box["threads"] if t["id"] in a.get("thread_ids", [])]}
big = box.get("codex_large", {})  # thread id -> the most messages a read of it may ask for before Codex cuts the result (0 = always cut)
if tool == "batch_read_email_threads" and any(a.get("max_messages", 10) > big[t] for t in a["thread_ids"] if t in big):
    emit({"type": "item.completed", "item": {"type": "mcp_tool_call", "server": "codex_apps", "tool": "gmail." + tool, "arguments": a, "status": "completed",
          "result": {"content": [{"type": "text", "text": '{"content":[{"type":"text","text":"Action complete\\x'}], "structured_content": None}}})
    emit({"type": "item.completed", "item": {"type": "agent_message", "text": "DONE"}})
    emit({"type": "turn.completed", "usage": {"input_tokens": 3000, "output_tokens": 20}})
    sys.exit(0)
emit({"type": "item.completed", "item": {"type": "mcp_tool_call", "server": "codex_apps", "tool": "gmail." + tool, "arguments": a, "status": "completed",
      "result": {"content": [{"type": "text", "text": "ok"}], "structured_content": res}}})
emit({"type": "item.completed", "item": {"type": "agent_message", "text": "DONE"}})
emit({"type": "turn.completed", "usage": {"input_tokens": 3000, "cached_input_tokens": 1000, "output_tokens": 20}})
"""


def codex_box():
    b = Box()
    b.codex = b.dir / "codex"
    b.codex.write_text(FAKE_CODEX)
    b.codex.chmod(b.codex.stat().st_mode | stat.S_IEXEC)
    (b.dir / "codex-src").mkdir()
    (b.dir / "codex-src" / "auth.json").write_text("{}")
    return b


def test_codex_reads_and_locks_down():
    b = codex_box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 60, body="Codex body text.")]}]
    b.save()
    m = C.ConnectorMail({"agent": "codex", "bin": str(b.codex), "codex_home": str(b.dir / "codex-src")}, "alex@example.com", "", "", b.dir)
    assert m.whoami() == {"email": "alex@example.com", "name": "Alex Rivera"}
    changed, cur, _ = m.changed_threads(f"t:{now - 300}")
    assert changed == {"t1"} and m.changed_threads(cur)[0] == set()
    from inbox_monitor import engine as E
    E.MAILBOX = "alex@example.com"
    row = E.parse_message(m.thread_raw("t1")[0])
    assert row["subject"] == "Invoice 42" and "Codex body text" in row["body"] and row["ts"] == now - 60
    assert m.label_map() == {"Label_42": "Orders/Shipping"}
    home = Path(b.argv()[0]["home"])
    cfg = (home / "config.toml").read_text()
    assert (home / "auth.json").is_symlink() and os.readlink(home / "auth.json") == str(b.dir / "codex-src" / "auth.json")
    assert "[apps._default]\nenabled = false" in cfg and "default_tools_enabled = false" in cfg and "destructive_enabled = false" in cfg
    assert "shell_tool = false" in cfg and 'sandbox_mode = "read-only"' in cfg
    assert all(f".tools.{t}]\nenabled = true" in cfg for t in C.CODEX_READS) and "send_email" not in cfg


def test_codex_reads_a_result_too_large_in_smaller_calls():
    """Codex cuts a tool result that is too long, and the cut result has no structured_content. Seen on a Codex-only
    install: eight threads came back at about 1 MB and every read of that batch failed, so the 14-day load never finished."""
    b = codex_box()
    now = int(time.time())
    b.data["threads"] = [{"id": f"t{i}", "messages": [msg(f"m{i}", f"t{i}", now - 60 * i, body=f"Body {i}.")]} for i in range(1, 6)]
    b.data["codex_large"] = {"t3": 3, "t5": 0}  # t3 fits with three messages, t5 never
    b.save()
    m = C.ConnectorMail({"agent": "codex", "bin": str(b.codex), "codex_home": str(b.dir / "codex-src")}, "alex@example.com", "", "", b.dir)
    m.prefetch_threads([f"t{i}" for i in range(1, 6)])  # one unreadable thread does not fail the batch
    for i in range(1, 5):
        assert [x["id"] for x in m.thread_raw(f"t{i}")] == [f"m{i}"]
    asked = [json.loads(re.search(r"arguments: (\{.*\})\.", r["argv"][-1]).group(1)) for r in b.argv()]
    assert asked[0] == {"thread_ids": ["t1", "t2", "t3", "t4", "t5"], "max_messages": 10}
    assert {"thread_ids": ["t3"], "max_messages": 3} in asked and {"thread_ids": ["t5"], "max_messages": 1} in asked
    runs = len(b.argv())
    for _ in range(2):
        try:
            m.thread_raw("t5")
        except C.MailError as e:
            assert e.resp.status == 413 and "too large" in str(e)
        else:
            raise AssertionError("expected a 413")
    assert len(b.argv()) == runs  # asked once a run, not at every mention


def test_oversized_follow_up_does_not_block_another_reply():
    now = int(time.time())
    b = one_named_box(now)
    m = b.mail()
    listing = ([{"id": "large"}, {"id": "readable"}], None)
    m.fetch.thread_ids = lambda tids: {
        "large": C.MailError(413, "too large"),
        "readable": [{"id": "reply", "internalDate": str(now * 1000), "labelIds": ["INBOX"]}],
    }
    changed = set()
    m._follow_ups(listing, "newer_than:1h", changed, {}, now)
    assert changed == {"readable"} and m._was_seen("reply")
    try:
        m.thread_raw("large")
    except C.MailError as e:
        assert e.resp.status == 413
    else:
        raise AssertionError("expected the same oversized-thread error")


def test_codex_call_that_fails_is_still_a_502():
    b = codex_box()
    b.codex.write_text("""#!/usr/bin/env python3
import json
print(json.dumps({"type": "item.completed", "item": {"type": "mcp_tool_call", "tool": "gmail.batch_read_email_threads", "arguments": {}, "status": "failed", "error": {"message": "upstream"}, "result": {"structured_content": {"message": "upstream"}}}}))
""")
    m = C.ConnectorMail({"agent": "codex", "bin": str(b.codex), "codex_home": str(b.dir / "codex-src")}, "alex@example.com", "", "", b.dir)
    try:
        m.thread_raw("t1")
    except C.MailError as e:
        assert e.resp.status == 502
    else:
        raise AssertionError("expected a 502")


def test_codex_bot_check_is_a_503_and_claude_takes_over():
    b = codex_box()
    now = int(time.time())
    b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 60)]}]
    b.data["codex_bot_check"] = True
    b.save()
    alone = C.ConnectorMail({"agent": "codex", "bin": str(b.codex), "codex_home": str(b.dir / "codex-src")}, "", "", "", b.dir)
    try:
        alone.changed_threads(f"t:{now - 300}")
    except C.MailError as e:
        assert e.resp.status == 503
    else:
        raise AssertionError("expected a 503")
    logs = []
    both = C.ConnectorMail({"agent": "codex", "bin": str(b.codex), "codex_home": str(b.dir / "codex-src"), "fallback_agent": "claude",
                            "fallback": {"bin": str(b.bin)}}, "", "", "", b.dir, log=logs.append)
    assert both.changed_threads(f"t:{now - 300}")[0] == {"t1"}
    assert any("using ClaudeConnector" in x for x in logs)


def test_gmail_token_is_private_from_the_start():
    """The OAuth token file is created 0600, whatever the umask, and an existing file is put back to 0600."""
    try:
        import googleapiclient  # noqa: F401
    except ImportError:  # CI has no Google client; the helper needs none
        fake = {"googleapiclient": {}, "googleapiclient.discovery": {"build": None}, "googleapiclient.errors": {"HttpError": Exception}}
        for name, attrs in fake.items():
            sys.modules.setdefault(name, type(sys)(name))
            vars(sys.modules[name]).update(attrs)
    from inbox_monitor.mail_gmail import write_private
    seen = []
    real_open = os.open

    def watch_open(path, flags, mode=0o777, *a, **k):
        seen.append(mode)
        return real_open(path, flags, mode, *a, **k)

    old = os.umask(0)
    try:
        with tempfile.TemporaryDirectory() as d:
            token = Path(d) / "token.json"
            os.open = watch_open
            try:
                write_private(token, '{"refresh_token": "x"}')
            finally:
                os.open = real_open
            assert seen == [0o600], seen
            assert stat.S_IMODE(token.stat().st_mode) == 0o600
            assert token.read_text() == '{"refresh_token": "x"}'
            token.chmod(0o644)
            write_private(token, "{}")
            assert stat.S_IMODE(token.stat().st_mode) == 0o600
            assert token.read_text() == "{}"
    finally:
        os.umask(old)


def test_mail_counts_as_seen_only_once_its_thread_is_in_the_backlog():
    """Review 2026-11-23 (inbox-02): the connector committed its seen marks (mail.sqlite) before the engine put the thread in
    the backlog (monitor.sqlite), so a run killed in between used the mail up without judging it. Each run below is the real
    engine.run() in a forked child, SIGKILLed at one point of the window; a healthy run follows and must judge the mail once."""
    import signal
    from inbox_monitor import config as cfgmod
    from inbox_monitor import engine as E

    def die():
        os.kill(os.getpid(), signal.SIGKILL)

    def child(fn):
        sys.stdout.flush()
        pid = os.fork()
        if pid == 0:
            code = 70
            try:
                code = fn() or 0
            finally:
                os._exit(code)
        _, status = os.waitpid(pid, 0)
        return f"killed {os.WTERMSIG(status)}" if os.WIFSIGNALED(status) else f"exit {os.WEXITSTATUS(status)}"

    def kill_in_fetch(m):
        many = m.fetch.search_many  # every search goes through it (1.142.1: a check's window and follow-up listing share a call)
        m.fetch.search_many = lambda *a: (many(*a), die())  # the connector's read came back; the run dies before it returns
        return m

    def kill_in_label_sync(m):
        E.label_sync = lambda *a, **k: die()  # the slow step after the fetch: Gmail searches, maybe a model call
        return m

    def kill_before_seen(m):
        m.commit_seen = die  # the backlog is committed, the seen marks are not
        return m
    names = ("gmail_client", "process", "label_sync", "learn_safely", "sync_memory", "heartbeat", "tidy_due", "scheduled", "in_quiet_hours")
    saved = {k: getattr(E, k) for k in names}
    try:
        for point, kill in (("in the fetch", kill_in_fetch), ("in the label sync", kill_in_label_sync), ("before the seen marks", kill_before_seen)):
            b = Box()
            now = int(time.time())
            b.data["threads"] = [{"id": "t1", "messages": [msg("m1", "t1", now - 60)]}]
            b.save()
            d = b.dir / "watch"
            d.mkdir()
            (d / "config.toml").write_text('[owner]\nname = "Alex"\nemail = "alex@example.com"\ntimezone = "UTC"\n\n[judge]\nkind = "claude"\nmodel = "sonnet"\n')
            E.configure(cfgmod.load(d / "config.toml"))
            E.DELIVERIES = []
            E.learn_safely = E.scheduled = E.heartbeat = lambda *a, **k: None
            E.sync_memory = lambda *a, **k: 0
            E.tidy_due = E.in_quiet_hours = lambda *a, **k: False
            E.label_sync = saved["label_sync"]
            judged = b.dir / "judged.txt"

            def process(store, archive, gmail, run_id, todo, until, dry_run, fetch_live, cursor_note="", awake=False):
                with judged.open("a") as f:
                    f.writelines(t + "\n" for t in todo)
                store.db.executemany("delete from backlog where thread_id=?", [(t,) for t in todo])
                store.commit()
                return len(todo), 0, None
            E.process = process
            s = E.Store(E.DB_PATH)
            s.set("history_cursor", f"t:{now - 600}")  # an earlier good check, ten minutes ago
            s.commit()
            s.db.close()
            E.gmail_client = lambda: kill(b.mail())
            how = child(lambda: E.run(False, False))
            assert how == "killed 9", (point, how)
            E.label_sync = saved["label_sync"]
            E.gmail_client = b.mail
            assert E.run(False, False) == 0
            assert E.run(False, False) == 0, "and a third check finds nothing new"
            got = judged.read_text().split() if judged.exists() else []
            assert got == ["t1"], f"killed {point}: judged {got}"
        # A baseline (Pocket's first check: start from now) records what it saw, or the first real check judges it all.
        E.gmail_client = b.mail
        s = E.Store(E.DB_PATH)
        s.db.execute("delete from meta where key='history_cursor'")
        s.commit()
        s.db.close()
        b.data["threads"].append({"id": "t2", "messages": [msg("m2", "t2", now - 30)]})
        b.save()
        assert E.run(False, True) == 0
        assert E.run(False, False) == 0
        assert judged.read_text().split() == ["t1"], "the baseline's mail is not news"
    finally:
        for k, v in saved.items():
            setattr(E, k, v)


def test_stop_showing_moves_only_that_senders_mail_and_leaves_conversations_kept_in_view():
    """1.166, the Gmail API side of "Stop showing me these". Of the sender's mail in the inbox, a message moves only when its
    From is exactly that address, and no message moves from a conversation that carries a star or the Pocket Inbox label
    on any of its messages. Mail under the filter's label is not read again; the owner's send-as addresses are read."""
    try:
        import googleapiclient  # noqa: F401
    except ImportError:  # CI has no Google client, and this test makes no real call
        class HttpError(Exception):
            def __init__(self, resp, content):
                super().__init__(resp.reason)
                self.resp = resp

        fake = {"googleapiclient": {}, "googleapiclient.discovery": {"build": None}, "googleapiclient.errors": {"HttpError": HttpError}}
        for name, attrs in fake.items():
            sys.modules[name] = type(sys)(name)
            vars(sys.modules[name]).update(attrs)
    from inbox_monitor.mail_gmail import Gmail

    def msg(mid, sender, labels):
        return {"id": mid, "labelIds": labels, "payload": {"headers": [{"name": "From", "value": f"Someone <{sender}>"}]}}

    threads = {
        "plain": [msg("m1", "news@shop.example", ["INBOX", "UNREAD"]), msg("m2", "News@Shop.example", ["INBOX"])],
        "starred": [msg("m3", "alex@example.com", ["SENT", "STARRED"]), msg("m4", "news@shop.example", ["INBOX"])],  # the star is on another message
        "pocket": [msg("m5", "news@shop.example", ["Label_51"]), msg("m6", "news@shop.example", ["INBOX"])],        # labelled Pocket Inbox earlier
        "near": [msg("m7", "old.news@shop.example", ["INBOX"]), msg("m8", "news@shop.example.au", ["INBOX"])],      # near addresses the search also found
    }
    calls = {"q": [], "modify": [], "sendas": 0}

    class Req:
        def __init__(self, v):
            self.v = v

        def execute(self):
            return self.v

    class Api:
        def messages(self):
            return self

        def threads(self):
            return Threads()

        def settings(self):
            return self

        def sendAs(self):
            return SendAs()

        def list(self, q=None, **_kw):
            calls["q"].append(q)
            return Req({"messages": [{"id": m["id"], "threadId": t} for t, ms in threads.items() for m in ms if "INBOX" in m["labelIds"]]})

        def batchModify(self, userId, body):
            calls["modify"].append(body)
            return Req({})

    class Threads:
        def get(self, id, **_kw):
            return Req({"messages": threads[id]})

    class SendAs:
        def list(self, **_kw):
            calls["sendas"] += 1
            return Req({"sendAs": [{"sendAsEmail": "Alex@Example.com"}, {"sendAsEmail": "sales@alias.example"}, {}]})

    g = Gmail.__new__(Gmail)
    g.u, g._writer, g._filters = Api(), Api(), Api()
    assert g.skip_ids == frozenset(), "a mailbox nothing was filtered in skips no label"
    assert g.file_sender("news@shop.example", "Label_77", keep_label_id="Label_51") == 2
    assert calls["q"] == ["from:news@shop.example in:inbox"], calls["q"]
    assert calls["modify"] == [{"ids": ["m1", "m2"], "removeLabelIds": ["INBOX", "UNREAD"], "addLabelIds": ["Label_77"]}], calls["modify"]
    assert g.own_addresses() == {"alex@example.com", "sales@alias.example"} and calls["sendas"] == 1


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
