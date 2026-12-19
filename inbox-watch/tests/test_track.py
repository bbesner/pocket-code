"""The open tracker's side in the watcher (Pocket "Track emails I send"): the clean Sent copy without Pocket's tracking
picture, and the other side's replies, against a fake mailbox and a fake Pocket. No Gmail, model or network.

    python3 tests/test_track.py
"""
import base64
import datetime as dt
import json
import subprocess
import sys
import tempfile
from email import message_from_bytes
from email.message import EmailMessage
from email.mime.application import MIMEApplication
from email.mime.message import MIMEMessage
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from inbox_monitor import config as cfgmod  # noqa: E402
from inbox_monitor import delivery as D  # noqa: E402
from inbox_monitor import engine as E  # noqa: E402
from inbox_monitor import mail_gmail as G  # noqa: E402

BASE = "https://pocket.example.invalid/o/"
TOK = "AbCdEfGhIjKlMnOpQrStUv"  # 22 characters of base64url, as Pocket makes them
TOK2 = "ZyXwVuTsRqPoNmLkJiHgFe"
OTHER = "Q1w2E3r4T5y6U7i8O9p0A_"
T1, T2 = "18f0aa01b2c3d4e5", "18f0aa01b2c3d4e6"  # Gmail thread ids are hex
MAILBOX = "alex@example.com"


def pic(token=TOK, base=BASE, quote='"'):
    return f'<img src={quote}{base}{token}.gif{quote} width="1" height="1" alt="" style="display:none">'


def stamp(seconds_ago=0):
    return (dt.datetime.now(dt.timezone.utc) - dt.timedelta(seconds=seconds_ago)).isoformat(timespec="seconds")


def email(html, cte="quoted-printable", eol=b"\r\n", msgid="<abc123@mail.example.com>", attach=False, charset="utf-8"):
    m = EmailMessage()
    m["From"] = f"Alex <{MAILBOX}>"
    m["To"] = "Pat <pat@vendor.example>"
    m["Subject"] = "Quote for the gate cameras, with a long subject line " + "x" * 60
    m["Message-ID"] = msgid
    m["Date"] = "Fri, 18 Dec 2026 15:00:00 +0000"
    m.set_content("Hello Pat, the plain part.")
    m.add_alternative(html, subtype="html", cte=cte, charset=charset)
    if attach:
        m.add_attachment(b"%PDF-1.4 not really a pdf " * 40, maintype="application", subtype="pdf", filename="quote.pdf")
    raw = m.as_bytes()
    return raw.replace(b"\r\n", b"\n").replace(b"\n", eol)


def html_of(raw):
    return [p for p in message_from_bytes(raw).walk() if p.get_content_type() == "text/html"]


def stored_html(raw):
    """The stored (encoded) bytes of the first HTML part, exactly as they sit in the email."""
    return html_of(raw)[0]._payload.encode("ascii", "surrogateescape")


# ---------------------------------------------------------------- strip_pixel
def test_strip_in_every_encoding_and_line_ending():
    body = '<div dir="ltr">Hello = there, caf\u00e9 ' + "word " * 40 + pic() + " and the end.</div>"
    for cte in ("quoted-printable", "base64", "8bit"):
        for eol in (b"\n", b"\r\n"):
            raw = email(body, cte=cte, eol=eol, attach=True)
            out, n = E.strip_pixel(raw, BASE, {TOK})
            assert n == 1, (cte, eol)
            before, after = html_of(raw)[0].get_payload(decode=True), html_of(out)[0].get_payload(decode=True)
            assert after.replace(b"\r\n", b"\n") == before.replace(pic().encode(), b"").replace(b"\r\n", b"\n"), (cte, eol)
            assert TOK.encode() not in after and E.track_tokens_in(out, BASE) == set()
            # everything outside the HTML part's body is byte for byte the same: headers, the plain part, the attachment
            sb = stored_html(raw)
            i = raw.index(sb)
            tail = raw[i + len(sb):]
            assert out[:i] == raw[:i] and out.endswith(tail), (cte, eol)
            assert raw.split(eol + eol, 1)[0] == out.split(eol + eol, 1)[0]
            pa = [p for p in message_from_bytes(raw).walk() if p.get_content_type() in ("text/plain", "application/pdf")]
            pb = [p for p in message_from_bytes(out).walk() if p.get_content_type() in ("text/plain", "application/pdf")]
            assert [p._payload for p in pa] == [p._payload for p in pb]
            assert (b"\r\n" in out) == (eol == b"\r\n") and (b"\r\n" not in out or b"\n" not in out.replace(b"\r\n", b"")), "line endings kept"


def test_strip_8bit_in_another_charset():
    raw = email("<p>Ol\u00e1, ma\u00f1ana " + pic() + "</p>", cte="8bit", charset="iso-8859-1")
    out, n = E.strip_pixel(raw, BASE, {TOK})
    assert n == 1 and "Ol\u00e1".encode("latin-1") in out and TOK.encode() not in out


def test_strip_quote_styles():
    for q in ('"', "'", ""):
        raw = email("<p>Hi</p>" + pic(quote=q).replace(' width="1"', ' width="1"'), cte="7bit")
        out, n = E.strip_pixel(raw, BASE, {TOK})
        assert n == 1 and TOK.encode() not in out, repr(q)
    raw = email('<p>Hi</p><IMG SRC="' + BASE + TOK + '.gif">', cte="7bit")
    assert E.strip_pixel(raw, BASE, {TOK})[1] == 1, "tag and attribute names in any case"


def test_someone_elses_picture_and_tokens_not_asked_for_are_left_alone():
    other_site = pic(base="https://tracker.other.example/o/")
    raw = email("<p>Hi</p>" + other_site + pic(OTHER) + pic(TOK), attach=True)
    out, n = E.strip_pixel(raw, BASE, {TOK})
    assert n == 1
    after = html_of(out)[0].get_payload(decode=True)
    # the other site's picture even carries the same token: only Pocket's address counts
    assert other_site.encode() in after and pic(OTHER).encode() in after and (BASE + TOK).encode() not in after
    assert E.strip_pixel(raw, BASE, {TOK2}) == (raw, 0), "a token nobody asked about: the email is not touched"
    assert E.strip_pixel(raw, BASE, set()) == (raw, 0)
    # the token is matched exactly, case included
    assert E.strip_pixel(raw, BASE, {TOK.lower()}) == (raw, 0)
    # same host, another path: not Pocket's picture
    raw2 = email("<p>Hi</p>" + pic(base="https://pocket.example.invalid/x/"))
    assert E.strip_pixel(raw2, BASE, {TOK}) == (raw2, 0)


def test_picture_in_two_html_parts():
    outer = MIMEMultipart("mixed")
    for k, h in enumerate((MIMEText("<p>first %s</p>" % pic(), "html"),  # us-ascii: 7bit
                           MIMEText("<p>second part, caf\u00e9 %s</p>" % pic(), "html", "utf-8"))):  # utf-8: base64
        alt = MIMEMultipart("alternative")
        alt.attach(MIMEText("plain %d" % k, "plain"))
        alt.attach(h)
        outer.attach(alt)
    assert [p["Content-Transfer-Encoding"] for p in html_of(outer.as_bytes())] == ["7bit", "base64"]
    outer["Message-ID"] = "<two@mail.example.com>"
    raw = outer.as_bytes()
    out, n = E.strip_pixel(raw, BASE, {TOK})
    assert n == 2 and E.track_tokens_in(out, BASE) == set() and E.track_tokens_in(raw, BASE) == {TOK}


def test_no_html_part_and_attached_emails():
    m = EmailMessage()
    m["Message-ID"] = "<plain@x>"
    m.set_content("Only text " + BASE + TOK + ".gif")
    raw = m.as_bytes()
    assert E.strip_pixel(raw, BASE, {TOK}) == (raw, 0) and E.track_tokens_in(raw, BASE) == set(), "no HTML part: nothing to take out"
    # a tracked email forwarded as an attachment is someone's mail as it was: left alone
    inner = message_from_bytes(email("<p>old</p>" + pic()))
    outer = MIMEMultipart("mixed")
    outer.attach(MIMEText("see attached", "plain"))
    outer.attach(MIMEMessage(inner))
    raw = outer.as_bytes()
    assert E.strip_pixel(raw, BASE, {TOK}) == (raw, 0) and E.track_tokens_in(raw, BASE) == set()
    # an HTML file attached is not the body either
    outer = MIMEMultipart("mixed")
    outer.attach(MIMEText("<p>body</p>", "html"))
    att = MIMEText("<p>page</p>" + pic(), "html")
    att.add_header("Content-Disposition", "attachment", filename="page.html")
    outer.attach(att)
    raw = outer.as_bytes()
    assert E.strip_pixel(raw, BASE, {TOK}) == (raw, 0)


def test_unusual_base64_is_left_alone():
    raw = email("<p>Hi " + pic() + "</p>", cte="base64", eol=b"\n")
    sb = stored_html(raw)
    # a stray character the lenient decoder skips: re-encoding would quietly change more than the picture
    odd = sb[:10] + b"!" + sb[10:]
    raw2 = raw.replace(sb, odd)
    assert E.track_tokens_in(raw2, BASE) == {TOK}, "it still reads as holding the picture"
    assert E.strip_pixel(raw2, BASE, {TOK}) == (raw2, 0), "left alone; the swap then reports it could not be taken out safely"
    # one long line is valid base64 with nothing hidden: it is rewritten in lines of 76, and the content is exact
    flat = raw.replace(sb, b"".join(sb.split()) + b"\n")
    out, n = E.strip_pixel(flat, BASE, {TOK})
    assert n == 1 and E.track_tokens_in(out, BASE) == set()
    assert html_of(out)[0].get_payload(decode=True) == html_of(flat)[0].get_payload(decode=True).replace(pic().encode(), b"")


def test_tokens_in_a_gmail_full_message():
    raw = email("<p>Hi " + pic() + "</p>", cte="base64")
    full = FakeGmail.full_of("m1", raw, T1, 0)
    assert E.track_tokens_in_full(full, BASE) == ({TOK}, False)
    full["payload"]["parts"][1]["body"] = {"attachmentId": "A1", "size": 900000}
    assert E.track_tokens_in_full(full, BASE) == (set(), True), "a long HTML part comes as an attachment id: read the stored email"


# ---------------------------------------------------------------- a fake mailbox
class HttpErr(Exception):
    def __init__(self, status, msg="error"):
        super().__init__(msg)
        self.resp = type("R", (), {"status": status})()


class FakeGmail:
    """The Gmail methods the tracker uses, over a dict of messages. `fail` maps a method name to an exception raised once
    (or always, with `fail_always`); `tamper` changes what insert_copy stores."""

    def __init__(self, writable=True):
        self.msgs = {}
        self.calls = []
        self.fail, self.fail_always, self.tamper = {}, set(), None
        self.writable = writable
        self.n = 0

    # helpers
    @staticmethod
    def full_of(mid, raw, thread, date, labels=("SENT",)):
        def part(p):
            ct = p.get_content_type()
            if p.is_multipart() and p.get_content_maintype() != "message":
                return {"mimeType": ct, "filename": "", "parts": [part(s) for s in p.get_payload()]}
            if p.get_content_maintype() == "message":
                return {"mimeType": ct, "filename": "", "parts": [part(s) for s in p.get_payload()]}
            data = p.get_payload(decode=True) or b""
            return {"mimeType": ct, "filename": p.get_filename() or "", "body": {"data": base64.urlsafe_b64encode(data).decode().rstrip("="), "size": len(data)}}
        return {"id": mid, "threadId": thread, "labelIds": list(labels), "sizeEstimate": len(raw), "internalDate": str(date),
                "payload": part(message_from_bytes(raw))}

    def add(self, raw, thread=T1, labels=("SENT",), date=None, mid=None):
        self.n += 1
        mid = mid or f"m{self.n:02d}"
        self.msgs[mid] = {"raw": raw, "thread": thread, "labels": set(labels), "date": date or int(dt.datetime.now(dt.timezone.utc).timestamp() * 1000)}
        return mid

    def _call(self, name, *args):
        self.calls.append((name,) + args)
        if name in self.fail:
            ex = self.fail[name] if name in self.fail_always else self.fail.pop(name)
            raise ex

    def names(self):
        return [c[0] for c in self.calls]

    # the label feature's access check (label_status)
    def label_access(self):
        self._call("label_access")
        return None if self.writable else "the Gmail sign-in is read-only"

    def label_thread(self, *a, **k):
        raise AssertionError("the tracker never labels")

    # what the tracker calls
    def sent_since(self, after_epoch, cap=50):
        self._call("sent_since", after_epoch)
        ids = [i for i, m in self.msgs.items() if "SENT" in m["labels"] and "TRASH" not in m["labels"] and m["date"] / 1000 > after_epoch]
        return sorted(ids, key=lambda i: -self.msgs[i]["date"])[:cap]

    def fetch_messages(self, ids):
        self._call("fetch_messages", tuple(ids))
        return [self.full_of(i, self.msgs[i]["raw"], self.msgs[i]["thread"], self.msgs[i]["date"], sorted(self.msgs[i]["labels"])) for i in ids if i in self.msgs]

    def raw_message(self, mid):
        self._call("raw_message", mid)
        if mid not in self.msgs:
            raise HttpErr(404, "not found")
        m = self.msgs[mid]
        return m["raw"], {"id": mid, "threadId": m["thread"], "labelIds": sorted(m["labels"]), "sizeEstimate": len(m["raw"]), "internalDate": str(m["date"])}

    def message_labels(self, mid):
        self._call("message_labels", mid)
        if mid not in self.msgs:
            raise HttpErr(404, "not found")
        return set(self.msgs[mid]["labels"])

    def thread_headers(self, tid, names):
        self._call("thread_headers", tid)
        out = []
        for i, m in sorted(self.msgs.items(), key=lambda kv: kv[1]["date"]):
            if m["thread"] != tid:
                continue
            h = message_from_bytes(m["raw"])
            out.append({"id": i, "labels": set(m["labels"]), "date": m["date"],
                        "headers": {n.lower(): str(h.get(n)) for n in names if h.get(n) is not None}})
        if not out:
            raise HttpErr(404, "not found")
        return out

    def insert_copy(self, raw, label_ids, thread_id):
        self._call("insert_copy", thread_id, tuple(sorted(label_ids)))
        labels, thread, stored = set(label_ids), thread_id, raw
        if self.tamper:
            labels, thread, stored = self.tamper(labels, thread, stored)
        date = self.msgs[next(i for i, m in self.msgs.items() if m["thread"] == thread_id)]["date"] if any(m["thread"] == thread_id for m in self.msgs.values()) else 0
        mid = self.add(stored, thread, labels, date)
        return {"id": mid, "threadId": thread}

    def trash_message(self, mid):
        self._call("trash_message", mid)
        self.msgs[mid]["labels"].add("TRASH")


class Connector:
    """A mail source without the Gmail API (the agent's connector): reads only."""
    def __init__(self):
        self.calls = []

    def __getattr__(self, name):
        if name in ("insert_copy", "thread_headers"):
            raise AttributeError(name)
        return lambda *a, **k: self.calls.append(name)


class Untouchable:
    """Records any use at all (and offers nothing): with nothing in Pocket's answer the tracker must not ask Gmail anything.
    It records rather than raises, because the tracker never lets an error fail the check and would swallow it."""
    def __init__(self):
        self.used = []

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        self.used.append(name)
        raise AttributeError(name)


def setup():
    d = Path(tempfile.mkdtemp())
    (d / "config.toml").write_text(f'[owner]\nname = "Alex"\nemail = "{MAILBOX}"\ntimezone = "UTC"\n\n[judge]\nkind = "claude"\nmodel = "sonnet"\n')
    E.configure(cfgmod.load(d / "config.toml"))
    E.DELIVERIES = []
    E.TRACK_BASE, E.TRACK_REQUESTS, E.TRACK_THREADS = BASE, [], []
    return E.Store(d / "state" / "m.sqlite")


def request(token=TOK, ago=20):
    return {"token": token, "at": stamp(ago)}


def tracked(g, token=TOK, thread=T1, labels=("SENT", "STARRED", "IMPORTANT", "Label_5"), cte="quoted-printable", ago=20, msgid="<abc123@mail.example.com>"):
    raw = email('<div dir="ltr">The quote is attached.' + pic(token) + "</div>", cte=cte, attach=True, msgid=msgid)
    return g.add(raw, thread, labels, int((dt.datetime.now(dt.timezone.utc).timestamp() - ago + 2) * 1000))


# ---------------------------------------------------------------- the swap
def test_swap_order_labels_and_status():
    store = setup()
    g = FakeGmail()
    # the email also quotes a Pocket picture nobody asked about (someone else's tracked email): that one stays
    raw = email('<div dir="ltr">The quote is attached.' + pic(TOK) + "<blockquote>" + pic(OTHER) + "</blockquote></div>", attach=True)
    orig = g.add(raw, T1, ("SENT", "STARRED", "IMPORTANT", "Label_5"), int((dt.datetime.now(dt.timezone.utc).timestamp() - 18) * 1000))
    other = g.add(email("<p>An email without tracking.</p>"), T2, ("SENT",))
    E.TRACK_REQUESTS = [request()]
    assert E.track_requests_due(store)
    res = E.take_track_requests(store, g, dry_run=False)
    assert len(res) == 1 and res[0]["ok"] is True, res
    copy = res[0]["message"]
    assert copy not in (orig, other) and res[0]["thread"] == T1 and res[0]["why"] is None and res[0]["token"] == TOK
    # insert first, then read the copy back, then the original to Trash; nothing else is written
    writes = [c for c in g.calls if c[0] in ("insert_copy", "trash_message")]
    assert writes == [("insert_copy", T1, ("IMPORTANT", "Label_5", "SENT", "STARRED")), ("trash_message", orig)], writes
    i_ins, i_check, i_trash = g.names().index("insert_copy"), g.calls.index(("raw_message", copy)), g.names().index("trash_message")
    assert i_ins < i_check < i_trash
    assert g.msgs[copy]["labels"] == {"SENT", "STARRED", "IMPORTANT", "Label_5"}, "labels carried over"
    assert g.msgs[copy]["thread"] == T1 and E.track_tokens_in(g.msgs[copy]["raw"], BASE) == {OTHER}, "only the picture asked about came out"
    assert "TRASH" in g.msgs[orig]["labels"] and g.msgs[orig]["raw"] and orig in g.msgs, "the original is in Trash, never deleted"
    assert "TRASH" not in g.msgs[other]["labels"], "an untracked email is not touched"
    # the Message-ID and the rest of the email are the original's
    assert E._message_id(g.msgs[copy]["raw"]) == E._message_id(g.msgs[orig]["raw"])
    # the status for Pocket: tracks, newest first, with exactly these keys
    tr = E.tracks_done(store)
    assert tr == res and set(tr[0]) == {"token", "at", "ok", "thread", "message", "why"}
    assert not E.track_requests_pending(store) and not E.track_requests_due(store)
    prof = profile_status(store)
    assert prof["tracks"] == tr and prof["trackReplies"] == []


def profile_status(store):
    class J:
        def describe(self):
            return "judge"
    saved = E.JUDGE, E.LOOKAHEAD_JUDGE
    E.JUDGE = E.LOOKAHEAD_JUDGE = J()
    if not store.get("label_names"):  # the label picker's cache, so the profile does not try to reach Gmail
        store.set("label_names", json.dumps({"at": E.iso(), "names": []}))
    try:
        return E.profile(store)["status"]
    finally:
        E.JUDGE, E.LOOKAHEAD_JUDGE = saved


def test_every_encoding_through_the_swap():
    for cte in ("quoted-printable", "base64", "8bit"):
        store = setup()
        g = FakeGmail()
        orig = tracked(g, cte=cte)
        E.TRACK_REQUESTS = [request()]
        res = E.take_track_requests(store, g, dry_run=False)
        assert res[0]["ok"] is True and "TRASH" in g.msgs[orig]["labels"], (cte, res)


def test_a_second_run_makes_no_second_copy():
    store = setup()
    g = FakeGmail()
    tracked(g)
    E.TRACK_REQUESTS = [request()]
    E.take_track_requests(store, g, dry_run=False)
    g.calls.clear()
    assert E.take_track_requests(store, g, dry_run=False) == [] and g.calls == [], "handled once: Gmail is not asked again"
    assert len(E.tracks_done(store)) == 1
    # Pocket asks again (its report was lost): still handled, still one result
    assert E.take_track_requests(store, g, dry_run=False) == [] and len([m for m in g.msgs.values() if "TRASH" not in m["labels"]]) == 1


def test_a_run_that_stopped_after_the_copy_went_in():
    """The copy is in the conversation but the original was never moved (the run died): the next run does not insert a
    second copy; it finds the clean copy by its Message-ID, checks it, and moves the original."""
    store = setup()
    g = FakeGmail()
    orig = tracked(g)
    clean, _ = E.strip_pixel(g.msgs[orig]["raw"], BASE, {TOK})
    copy = g.add(clean, T1, g.msgs[orig]["labels"], g.msgs[orig]["date"])
    E.TRACK_REQUESTS = [request()]
    res = E.take_track_requests(store, g, dry_run=False)
    assert "insert_copy" not in g.names() and res[0]["ok"] is True and res[0]["message"] == copy, res
    assert "TRASH" in g.msgs[orig]["labels"] and "TRASH" not in g.msgs[copy]["labels"]
    # and a same-Message-ID message that still holds the picture is not mistaken for the clean copy
    store = setup()
    g = FakeGmail()
    orig = tracked(g)
    twin = g.add(g.msgs[orig]["raw"], T1, ("INBOX",), g.msgs[orig]["date"])
    E.TRACK_REQUESTS = [request()]
    res = E.take_track_requests(store, g, dry_run=False)
    assert "insert_copy" in g.names() and res[0]["ok"] is True and "TRASH" not in g.msgs[twin]["labels"]


def test_a_run_that_stopped_after_the_original_went_to_trash():
    store = setup()
    g = FakeGmail()
    tracked(g)
    E.TRACK_REQUESTS = [request()]
    real_trash = g.trash_message

    def trash_then_die(mid):  # the process dies right after the original goes to Trash, before the result is kept
        real_trash(mid)
        raise KeyboardInterrupt
    g.trash_message = trash_then_die
    try:
        E.take_track_requests(store, g, dry_run=False)
    except KeyboardInterrupt:
        pass
    g.trash_message = real_trash
    assert not E.tracks_done(store)
    res = E.take_track_requests(store, g, dry_run=False)
    assert res and res[0]["ok"] is True and g.names().count("insert_copy") == 1, (res, g.names())


def failing(store, g, **kw):
    orig = tracked(g, **kw)
    before = dict(g.msgs[orig], labels=set(g.msgs[orig]["labels"]))
    E.TRACK_REQUESTS = [request()]
    return orig, before, E.take_track_requests(store, g, dry_run=False)


def untouched(g, orig, before):
    assert g.msgs[orig]["labels"] == before["labels"] and g.msgs[orig]["raw"] == before["raw"], "the original is as it was"
    assert ("trash_message", orig) not in g.calls


def test_insert_refused():
    store = setup()
    g = FakeGmail()
    g.fail["insert_copy"] = HttpErr(403, "Insufficient Permission")
    orig, before, res = failing(store, g)
    assert res[0]["ok"] is False and res[0]["why"] == "no write access" and res[0]["message"] == orig
    untouched(g, orig, before)
    store = setup()
    g = FakeGmail()
    g.fail["insert_copy"] = HttpErr(400, "Invalid")
    orig, before, res = failing(store, g)
    assert res[0]["ok"] is False and res[0]["why"] == "Gmail did not take the copy"
    untouched(g, orig, before)
    assert len(g.msgs) == 1, "no copy was made"


def test_gmail_busy_is_tried_again_at_the_next_check():
    store = setup()
    g = FakeGmail()
    g.fail["insert_copy"] = HttpErr(503, "backend error")
    orig, before, res = failing(store, g)
    assert res == [] and not E.tracks_done(store), "nothing to report yet"
    untouched(g, orig, before)
    assert E.track_requests_pending(store) and not E.track_requests_due(store), "pending, after a pause"
    res = E.take_track_requests(store, g, dry_run=False)
    assert res[0]["ok"] is True and g.names().count("insert_copy") == 2


def test_a_copy_that_does_not_check_out_goes_to_trash_and_the_original_stays():
    cases = {
        "its labels differ": lambda ls, t, r: (ls - {"STARRED"}, t, r),
        "it went into another conversation": lambda ls, t, r: (ls, T2, r),
        "the picture is still in it": lambda ls, t, r: (ls, t, email('<div dir="ltr">x' + pic() + "</div>")),
        "its Message-ID differs": lambda ls, t, r: (ls, t, r.replace(b"abc123@", b"zzz999@")),
    }
    for why, tamper in cases.items():
        store = setup()
        g = FakeGmail()
        g.tamper = tamper
        orig, before, res = failing(store, g)
        assert res[0]["ok"] is False and why in res[0]["why"], (why, res)
        untouched(g, orig, before)
        copy = [i for i in g.msgs if i != orig][0]
        assert "TRASH" in g.msgs[copy]["labels"], "the copy that failed went to Trash"
    # Gmail adding or dropping only its own IMPORTANT / category labels is not a failure
    store = setup()
    g = FakeGmail()
    g.tamper = lambda ls, t, r: ((ls - {"IMPORTANT"}) | {"CATEGORY_PERSONAL"}, t, r)
    orig, before, res = failing(store, g)
    assert res[0]["ok"] is True


def test_original_refused_by_trash():
    store = setup()
    g = FakeGmail()
    g.fail["trash_message"] = HttpErr(403, "Insufficient Permission")
    orig, before, res = failing(store, g)
    assert res[0]["ok"] is False and res[0]["why"] == "no write access"
    copy = [i for i in g.msgs if i != orig][0]
    assert g.msgs[orig]["labels"] == before["labels"] and "TRASH" in g.msgs[copy]["labels"], "the copy is taken back, the original stays"
    # Gmail busy at the Trash: the next check finds the copy and finishes without a second insert
    store = setup()
    g = FakeGmail()
    g.fail["trash_message"] = HttpErr(503)
    orig, before, res = failing(store, g)
    assert res == [] and g.msgs[orig]["labels"] == before["labels"]
    res = E.take_track_requests(store, g, dry_run=False)
    assert res[0]["ok"] is True and g.names().count("insert_copy") == 1 and "TRASH" in g.msgs[orig]["labels"]


def test_failures_before_any_write():
    # read-only sign-in
    store = setup()
    g = FakeGmail(writable=False)
    orig, before, res = failing(store, g)
    assert res[0] == {**res[0], "ok": False, "why": "no write access"} and "insert_copy" not in g.names() and "sent_since" not in g.names()
    untouched(g, orig, before)
    # too large: never read as a whole
    store = setup()
    g = FakeGmail()
    real = g.fetch_messages
    g.fetch_messages = lambda ids: [dict(m, sizeEstimate=E.TRACK_MAX_BYTES + 1) for m in real(ids)]
    orig, before, res = failing(store, g)
    assert res[0]["ok"] is False and res[0]["why"] == "too large to copy" and ("raw_message", orig) not in g.calls
    untouched(g, orig, before)
    # no Message-ID: a copy could not be told from the original
    store = setup()
    g = FakeGmail()
    raw = email('<div dir="ltr">x' + pic() + "</div>").replace(b"Message-ID: <abc123@mail.example.com>\r\n", b"")
    assert b"Message-ID" not in raw
    orig = g.add(raw, T1, ("SENT",), int((dt.datetime.now(dt.timezone.utc).timestamp() - 18) * 1000))
    E.TRACK_REQUESTS = [request()]
    res = E.take_track_requests(store, g, dry_run=False)
    assert res[0]["why"] == "no Message-ID" and "insert_copy" not in g.names()
    # the picture cannot be placed with certainty (an encoding the watcher does not rewrite)
    store = setup()
    g = FakeGmail()
    raw = email('<div dir="ltr">x' + pic() + "</div>", cte="7bit").replace(b"Content-Transfer-Encoding: 7bit", b"Content-Transfer-Encoding: x-weird")
    orig = g.add(raw, T1, ("SENT",), int((dt.datetime.now(dt.timezone.utc).timestamp() - 18) * 1000))
    E.TRACK_REQUESTS = [request()]
    res = E.take_track_requests(store, g, dry_run=False)
    assert res[0]["why"] == "the picture could not be taken out safely" and "insert_copy" not in g.names()
    assert "TRASH" not in g.msgs[orig]["labels"]


def test_not_found_yet_waits_and_other_tokens_are_left_alone():
    store = setup()
    g = FakeGmail()
    mine = tracked(g, token=OTHER)  # another tracked email of the owner's, not asked about
    E.TRACK_REQUESTS = [request(TOK)]
    assert E.take_track_requests(store, g, dry_run=False) == []
    assert "insert_copy" not in g.names() and "TRASH" not in g.msgs[mine]["labels"]
    assert E.track_requests_pending(store), "looked for again at the next check"
    # each sent message is read once: the next look reads only what is new
    g.calls.clear()
    store.set("track_tried", "{}")
    orig = tracked(g, token=TOK, thread=T2, msgid="<second@mail.example.com>")
    res = E.take_track_requests(store, g, dry_run=False)
    assert ("fetch_messages", (orig,)) in g.calls, g.calls
    assert res[0]["ok"] is True and res[0]["thread"] == T2 and "TRASH" not in g.msgs[mine]["labels"]


def test_the_owners_later_reply_quoting_the_email_is_not_taken_for_it():
    store = setup()
    g = FakeGmail()
    orig = tracked(g, ago=600)
    later = g.add(email('<p>Following up.</p><blockquote>' + pic(TOK2) + pic(TOK) + "</blockquote>", msgid="<later@mail.example.com>"),
                  T1, ("SENT",), int((dt.datetime.now(dt.timezone.utc).timestamp() - 30) * 1000))
    E.TRACK_REQUESTS = [request(TOK, 600), request(TOK2, 30)]
    res = {r["token"]: r for r in E.take_track_requests(store, g, dry_run=False)}
    assert res[TOK]["ok"] and res[TOK2]["ok"], res
    assert "TRASH" in g.msgs[orig]["labels"] and "TRASH" in g.msgs[later]["labels"]
    live = [m for m in g.msgs.values() if "TRASH" not in m["labels"]]
    assert len(live) == 2 and all(E.track_tokens_in(m["raw"], BASE) == set() for m in live), "both copies clean, the quoted picture too"


def test_requests_of_the_wrong_shape_or_too_old():
    store = setup()
    E.TRACK_REQUESTS = [{"token": "short", "at": stamp(5)}, {"token": TOK + "x", "at": stamp(5)}, {"token": TOK, "at": "yesterday"},
                        {"token": TOK2, "at": stamp(E.TRACK_REQUEST_MAX_AGE_S + 60)}, "nope", {"token": 7, "at": stamp()},
                        {"token": OTHER, "at": stamp(5)}, {"token": OTHER, "at": stamp(4)}]
    assert [r["token"] for r in E.track_requests_pending(store)] == [OTHER]
    E.TRACK_REQUESTS = [request(TOK, 40 * 60)]
    assert E.track_requests_pending(store) and not E.track_requests_due(store), "older than 15 minutes: the regular checks find it"
    E.TRACK_BASE = "javascript:alert(1)//o/"
    assert E.track_base() == ""
    g = FakeGmail()
    res = E.take_track_requests(store, g, dry_run=False)
    assert res[0]["why"] == "no tracking address" and g.calls == []
    for good in ("https://pocket.example.com/o/", "https://pocket.example.com:8443/o/"):
        E.TRACK_BASE = good
        assert E.track_base() == good
    for bad in ("https://pocket.example.com/o", "https://pocket.example.com/x/o/", "https://user@pocket.example.com/o/", 7):
        E.TRACK_BASE = bad
        assert E.track_base() == "", bad


def test_the_connector_says_not_supported():
    store = setup()
    E.TRACK_REQUESTS = [request()]
    E.TRACK_THREADS = [T1]
    c = Connector()
    res = E.take_track_requests(store, c, dry_run=False)
    assert res[0]["ok"] is False and res[0]["why"] == "not supported for this mailbox" and c.calls == []
    assert E.track_replies(store, c, {T1}, dry_run=False) == [] and c.calls == []


def test_dry_run_changes_nothing():
    store = setup()
    g = FakeGmail()
    orig, before = None, None
    orig = tracked(g)
    before = set(g.msgs[orig]["labels"])
    E.TRACK_REQUESTS = [request()]
    res = E.take_track_requests(store, g, dry_run=True)
    assert res and res[0]["ok"] is None and res[0]["why"] == "dry run" and res[0]["message"] == orig
    assert "insert_copy" not in g.names() and "trash_message" not in g.names() and g.msgs[orig]["labels"] == before
    assert not E.tracks_done(store) and E.track_requests_pending(store) and E.track_requests_due(store), "not even the watcher's own records"
    for k in ("tracks", "track_done", "track_tried", "track_seen", "track_inflight", "tracks_rev"):
        assert store.get(k) is None, k


def test_nothing_in_the_payload_means_no_gmail_call():
    store = setup()
    E.TRACK_BASE, E.TRACK_REQUESTS, E.TRACK_THREADS = "", [], []
    u = Untouchable()
    assert E.take_track_requests(store, u, dry_run=False) == []
    assert E.track_replies(store, u, {T1, T2}, dry_run=False) == []
    assert u.used == [], u.used
    assert not E.track_requests_due(store)
    st = profile_status(store)
    assert st["tracks"] == [] and st["trackReplies"] == []
    assert E.reported_marks(store) == [None, None, None], "an existing watcher's report marks are unchanged"
    for k in ("tracks", "track_done", "track_replies", "track_looked", "tracks_rev"):
        assert store.get(k) is None, k
    # a base alone (tracking on, nothing sent yet) asks nothing either
    E.TRACK_BASE = BASE
    assert E.take_track_requests(store, u, dry_run=False) == [] and E.track_replies(store, u, set(), dry_run=False) == []
    assert u.used == [], u.used
    # requests already handled, and threads already reported: nothing to ask either
    store.set("track_done", json.dumps({TOK: stamp()}))
    store.set("track_replies", json.dumps([{"thread": T1, "at": stamp()}]))
    store.set("track_looked", json.dumps({}))
    E.TRACK_REQUESTS, E.TRACK_THREADS = [request()], [T1]
    assert E.take_track_requests(store, u, dry_run=False) == [] and u.used == [], u.used


def test_load_settings_reads_the_payload():
    store = setup()

    class P:
        kind = "pocket"

        def __init__(self, w):
            self.w = w

        def watch(self):
            return self.w
    saved = E.MODE.replay
    try:
        E.DELIVERIES = [P({"settings": None, "trackBase": BASE, "trackRequests": [request()], "trackThreads": [T1]})]
        E.load_settings()
        assert E.TRACK_BASE == BASE and E.TRACK_REQUESTS[0]["token"] == TOK and E.TRACK_THREADS == [T1]
        E.DELIVERIES = [P({"settings": None})]
        E.load_settings()
        assert (E.TRACK_BASE, E.TRACK_REQUESTS, E.TRACK_THREADS) == ("", [], []), "Pocket stopped asking: nothing left over"
        E.DELIVERIES = [P({"settings": None, "trackBase": 5, "trackRequests": {"a": 1}, "trackThreads": "x"})]
        E.load_settings()
        assert (E.TRACK_BASE, E.TRACK_REQUESTS, E.TRACK_THREADS) == ("", [], [])
    finally:
        E.MODE.replay = saved
    store.db.close()


def test_the_pocket_delivery_passes_the_fields_through():
    d = D.PocketPush.__new__(D.PocketPush)
    d.inbox, d.source = True, "inbox-monitor"
    payload = {"settings": None, "revision": 0, "trackBase": BASE, "trackRequests": [{"token": TOK, "at": "2026-12-19T10:00:00Z"}], "trackThreads": [T1]}
    d._node = lambda script, args, stdin=None: subprocess.CompletedProcess(args, 0, json.dumps(payload), "")
    w = d.watch()
    assert w["trackBase"] == BASE and w["trackRequests"] == payload["trackRequests"] and w["trackThreads"] == [T1]
    d._node = lambda script, args, stdin=None: subprocess.CompletedProcess(args, 0, json.dumps({"settings": None}), "")
    w = d.watch()
    assert w["trackBase"] == "" and w["trackRequests"] == [] and w["trackThreads"] == []


# ---------------------------------------------------------------- replies
def thread_with(g, tid, *items):
    """items: (from, labels, seconds ago, extra headers)."""
    for frm, labels, ago, extra in items:
        m = EmailMessage()
        m["From"] = frm
        m["To"] = "x@example.org"
        m["Message-ID"] = f"<{tid}-{ago}@x>"
        for k, v in (extra or {}).items():
            m[k] = v
        m.set_content("text")
        g.add(m.as_bytes(), tid, labels, int((dt.datetime.now(dt.timezone.utc).timestamp() - ago) * 1000))


def test_replies():
    store = setup()
    g = FakeGmail()
    T3, T4, T5, T6 = "18f0aa01b2c3d4e7", "18f0aa01b2c3d4e8", "18f0aa01b2c3d4e9", "18f0aa01b2c3d4ea"
    thread_with(g, T1, (f"Alex <{MAILBOX}>", ("SENT",), 600, None), ("Pat <pat@vendor.example>", ("INBOX", "UNREAD"), 300, None))
    thread_with(g, T2, (f"Alex <{MAILBOX}>", ("SENT",), 600, None), ("Alex <alex@alias.example>", ("SENT",), 300, None))  # only the owner
    thread_with(g, T3, (f"Alex <{MAILBOX}>", ("SENT",), 600, None),
                ("Pat <pat@vendor.example>", ("INBOX",), 300, {"Auto-Submitted": "auto-replied"}),  # an out-of-office answer
                ("Mail Delivery Subsystem <mailer-daemon@googlemail.com>", ("INBOX",), 200, None))  # a bounce
    thread_with(g, T4, ("Pat <pat@vendor.example>", ("INBOX",), 900, None), (f"Alex <{MAILBOX}>", ("SENT",), 600, None))  # they wrote first
    thread_with(g, T5, (f"Alex <alex@alias.example>", ("SENT",), 600, None), ("Alex <alex@alias.example>", ("INBOX",), 300, None),
                ("Sam <sam@vendor.example>", ("SPAM",), 100, None))  # the owner's alias writing to them; spam
    E.TRACK_THREADS = [T1, T2, T3, T4, T5, T6, "not-a-thread", T1]
    got = E.track_replies(store, g, None, dry_run=False)
    assert [r["thread"] for r in got] == [T1], got
    at = E._track_time(got[0]["at"])
    assert abs(at.timestamp() - (dt.datetime.now(dt.timezone.utc).timestamp() - 300)) < 5
    assert E.track_replies_done(store) == got and profile_status(store)["trackReplies"] == got
    assert ("thread_headers", T6) in g.calls, "a thread Gmail does not know is looked at once, and does not fail the rest"
    # reported once
    g.calls.clear()
    E.track_replies(store, g, {T1}, dry_run=False)
    assert ("thread_headers", T1) not in g.calls
    # with the sync's changed set: only changed conversations, plus ones not looked at for a day
    g.calls.clear()
    assert E.track_replies(store, g, set(), dry_run=False) == [] and g.calls == [], "nothing changed, everything looked at today"
    thread_with(g, T2, ("Pat <pat@vendor.example>", ("INBOX",), 10, None))
    got = E.track_replies(store, g, {T2}, dry_run=False)
    assert [r["thread"] for r in got] == [T2] and [c[1] for c in g.calls] == [T2]
    assert [r["thread"] for r in E.track_replies_done(store)] == [T2, T1], "newest first"
    looked = json.loads(store.get("track_looked"))
    looked[T3] = stamp(E.TRACK_REPLY_SWEEP_S + 60)
    store.set("track_looked", json.dumps(looked))
    g.calls.clear()
    E.track_replies(store, g, set(), dry_run=False)
    assert [c[1] for c in g.calls] == [T3], g.calls


def test_replies_cap_and_dry_run():
    store = setup()
    g = FakeGmail()
    tids = [f"18f0aa01b2c3{i:04x}" for i in range(30)]
    for t in tids:
        thread_with(g, t, (f"Alex <{MAILBOX}>", ("SENT",), 600, None), ("Pat <pat@vendor.example>", ("INBOX",), 300, None))
    E.TRACK_THREADS = tids
    got = E.track_replies(store, g, None, dry_run=True)
    assert len(got) == E.TRACK_REPLY_LOOKS and store.get("track_replies") is None and store.get("track_looked") is None
    got = E.track_replies(store, g, None, dry_run=False)
    assert len(got) == 20 and len(E.track_replies_done(store)) == 20
    got = E.track_replies(store, g, None, dry_run=False)
    assert len(got) == 10, "the rest at the next check"


# ---------------------------------------------------------------- the tick and the report
def test_a_tracked_email_gets_a_check_of_its_own():
    setup()
    saved = E.load_settings, E.run, E.SETTINGS, E.LABEL_REQUESTS, E.MUTE_REQUESTS, E.CHECK_REQUEST
    calls = []
    E.load_settings = lambda fetch=True: None
    E.run = lambda dry_run, baseline_only, why="", request=None: calls.append((why, request)) or 0
    E.SETTINGS = {**E.SETTINGS, "paused": True}
    E.CHECK_REQUEST, E.LABEL_REQUESTS, E.MUTE_REQUESTS = None, [], []
    try:
        E.TRACK_REQUESTS = [request(TOK, 5)]
        E.tick(False)
        assert calls == [("Tracked email sent", None)], calls
        store = E.Store(E.DB_PATH)
        store.set("track_tried", json.dumps({TOK: stamp(30)}))
        store.commit()
        store.db.close()
        E.tick(False)
        assert len(calls) == 1, "looked for 30 seconds ago: not yet"
        store = E.Store(E.DB_PATH)
        store.set("track_tried", json.dumps({TOK: stamp(E.TRACK_RETRY_S + 5)}))
        store.commit()
        store.db.close()
        E.tick(False)
        assert len(calls) == 2, "and again after two minutes"
        store = E.Store(E.DB_PATH)
        store.set("track_done", json.dumps({TOK: stamp()}))
        store.commit()
        store.db.close()
        E.tick(False)
        assert len(calls) == 2, "handled: not again"
    finally:
        E.load_settings, E.run, E.SETTINGS, E.LABEL_REQUESTS, E.MUTE_REQUESTS, E.CHECK_REQUEST = saved


def test_a_new_result_is_reported_even_after_a_failed_report():
    store = setup()
    before = E.reported_marks(store)
    g = FakeGmail()
    tracked(g)
    E.TRACK_REQUESTS = [request()]
    E.take_track_requests(store, g, dry_run=False)
    after = E.reported_marks(store)
    assert after != before and len(after) == 4
    E.TRACK_THREADS = [T2]
    thread_with(g, T2, (f"Alex <{MAILBOX}>", ("SENT",), 600, None), ("Pat <pat@vendor.example>", ("INBOX",), 300, None))
    E.track_replies(store, g, {T2}, dry_run=False)
    assert E.reported_marks(store) != after


def test_results_kept_are_the_last_fifty_newest_first():
    store = setup()
    rows = [{"token": f"{i:022d}", "at": stamp(100 - i), "ok": True, "thread": T1, "message": f"m{i}", "why": None} for i in range(60)]
    store.set("tracks", json.dumps(rows[::-1]))
    g = FakeGmail()
    tracked(g)
    E.TRACK_REQUESTS = [request()]
    E.take_track_requests(store, g, dry_run=False)
    tr = E.tracks_done(store)
    assert len(tr) == 50 and tr[0]["token"] == TOK and tr[1]["token"] == f"{59:022d}"


# ---------------------------------------------------------------- the Gmail calls themselves
class Rec:
    """Records a googleapiclient-style chain: users().messages().insert(**kw).execute()."""
    def __init__(self, log, path=(), answer=None):
        self.log, self.path, self.answer = log, path, answer or {}

    def __getattr__(self, name):
        def call(*a, **kw):
            if kw or a:
                self.log.append((".".join(self.path + (name,)), kw))
            return Rec(self.log, self.path + (name,), self.answer)
        return call

    def execute(self):
        return self.answer.get(self.path[-1], {}) if self.path else {}


def test_gmail_methods_make_the_proven_calls():
    log = []
    g = G.Gmail.__new__(G.Gmail)
    raw = email("<p>x</p>")
    g.u = Rec(log, answer={"get": {"raw": base64.urlsafe_b64encode(raw).decode().rstrip("="), "id": "m1", "threadId": T1, "labelIds": ["SENT"]}})
    g._writer = Rec(log, answer={"insert": {"id": "m2", "threadId": T1}})
    assert g.insert_copy(raw, ["SENT", "STARRED"], T1) == {"id": "m2", "threadId": T1}
    name, kw = log[-1]
    assert name == "messages.insert" and kw["internalDateSource"] == "dateHeader" and kw["userId"] == "me"
    assert kw["body"]["threadId"] == T1 and kw["body"]["labelIds"] == ["SENT", "STARRED"]
    assert base64.urlsafe_b64decode(kw["body"]["raw"]) == raw
    big = raw + b"x" * (G.Gmail.RAW_INLINE_MAX + 1)
    g.insert_copy(big, ["SENT"], T1)
    name, kw = log[-1]
    assert "raw" not in kw["body"] and kw["media_body"] is not None and kw["internalDateSource"] == "dateHeader", "a big copy goes up as media"
    g.trash_message("m1")
    assert log[-1] == ("messages.trash", {"userId": "me", "id": "m1"}), "Trash, never delete; with the writer"
    got, meta = g.raw_message("m1")
    assert got == raw and meta["threadId"] == T1 and log[-1][1]["format"] == "raw"
    g.search_ids = lambda q, cap: [q, cap]
    assert g.sent_since(1766000000, 50) == ["in:sent after:1766000000", 50]
    assert not any(n.endswith(".delete") for n, _ in log)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
