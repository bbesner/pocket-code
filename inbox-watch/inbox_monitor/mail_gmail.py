"""Gmail access for one mailbox: history sync, thread and message reads, searches. Read-only, except for one label: with
the Pocket Inbox label on (Pocket 1.75), the watcher creates that label and adds or removes it (and INBOX: put back for a thread the
owner labelled, taken off when an entry finished in Pocket archives its thread) on threads, with the gmail.modify scope.
And one kind of filter (Pocket 1.166, "Stop showing me these"): for a sender the owner chose in Gmail, a filter that keeps
that sender's mail out of the inbox, marked read and under a label of its own, with the gmail.settings.basic scope; the
sender's mail already in the inbox is filed the same way. No filter is ever changed or deleted, and no mail is deleted.
And one kind of copy (Pocket's open tracker, "Track emails I send"): for an email the owner sent with Pocket's tracking
picture in it, a copy without the picture goes into the same conversation with the same labels, and only once it checks
out does the original move to Trash (gmail.modify, the label's scope). Only the owner's own Sent mail is touched this way.

Two ways in:
  auth = "service_account": a Google Workspace service account with domain-wide delegation impersonates the owner
      (service_account_file, scope gmail.readonly). Works for every mailbox in a domain the admin controls.
  auth = "oauth": the owner's own consent. `inbox-monitor gmail-auth` runs the browser flow once with
      oauth_client_file (an OAuth client of type "Desktop app") and keeps the refresh token in oauth_token_file.
"""
from __future__ import annotations

import os
import time
import json
from pathlib import Path

from googleapiclient.discovery import build
from googleapiclient.errors import HttpError  # noqa: F401  (re-exported for the engine)

GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"]
LABEL_SCOPES = ["https://www.googleapis.com/auth/gmail.modify"]  # the Pocket Inbox label: create it, add and remove it on threads
WRITE_GRANTS = {"https://www.googleapis.com/auth/gmail.modify", "https://mail.google.com/"}
FILTER_SCOPES = ["https://www.googleapis.com/auth/gmail.settings.basic"]  # "Stop showing me these": list filters, create one


def write_private(path: Path, text: str) -> None:
    """Write the Gmail token so it is 0600 from the moment it exists, never briefly readable under the umask. A file that is
    already there is put back to 0600 too."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        os.fchmod(fd, 0o600)
        f.write(text)


def credentials(mail: dict, owner_email: str, scopes: list[str] | None = None):
    auth = mail.get("auth", "service_account")
    if auth == "service_account":
        from google.oauth2 import service_account
        return service_account.Credentials.from_service_account_file(mail["service_account_file"], scopes=scopes or GMAIL_SCOPES).with_subject(owner_email)
    if auth == "oauth":
        from google.oauth2.credentials import Credentials
        token = Path(mail["oauth_token_file"])
        if not token.exists():
            raise RuntimeError(f"no Gmail token at {token}; run `inbox-monitor gmail-auth` once")
        # Renew with the scopes the sign-in was granted: a token reused from another app (granted gmail.modify, say) cannot be
        # refreshed for gmail.readonly ("invalid_scope"). Only reads are ever made either way.
        try:
            granted = json.loads(token.read_text()).get("scopes") or GMAIL_SCOPES
        except ValueError:
            granted = GMAIL_SCOPES
        if scopes and set(scopes) & set(FILTER_SCOPES):
            if not set(FILTER_SCOPES) & set(granted):
                raise PermissionError("the Gmail sign-in cannot change filters; run `inbox-monitor gmail-auth --filters` to allow it")
        elif scopes and not WRITE_GRANTS & set(granted):
            raise PermissionError("the Gmail sign-in is read-only; run `inbox-monitor gmail-auth` again to allow the Pocket Inbox label")
        creds = Credentials.from_authorized_user_file(str(token), granted)
        if not creds.valid:
            from google.auth.transport.requests import Request
            creds.refresh(Request())
            write_private(token, creds.to_json())
        return creds
    raise ValueError(f"mail.auth must be service_account or oauth, not {auth!r}")


def oauth_consent(mail: dict, label: bool = True, filters: bool = False) -> Path:
    """One-time browser consent for auth = "oauth"; writes the token file. With the Pocket Inbox label on it asks for
    gmail.modify too (reads stay reads; the only change ever made is that one label). With filters (asked for by name:
    `gmail-auth --filters`) it also asks for gmail.settings.basic, for "Stop showing me these"."""
    from google_auth_oauthlib.flow import InstalledAppFlow
    flow = InstalledAppFlow.from_client_secrets_file(mail["oauth_client_file"], GMAIL_SCOPES + (LABEL_SCOPES if label else []) + (FILTER_SCOPES if filters else []))
    creds = flow.run_local_server(port=0, open_browser=False)
    token = Path(mail["oauth_token_file"])
    token.parent.mkdir(parents=True, exist_ok=True)
    write_private(token, creds.to_json())
    return token


from .addresses import self_addressed  # noqa: E402
from .schedule import scope_query  # noqa: E402

SKIP_LABELS = {"SPAM", "TRASH", "DRAFT", "CHAT", "CATEGORY_PROMOTIONS"}


class Gmail:
    skip_ids: frozenset | set = frozenset()  # 1.166: label ids whose mail is never read (set per run, from the label Stop showing me these files under)
    _filters = None

    def __init__(self, mail: dict, owner_email: str, baseline_query: str, archive_query: str):
        self.svc = build("gmail", "v1", credentials=credentials(mail, owner_email), cache_discovery=False)
        self.u = self.svc.users()
        self.mail, self.owner_email, self._writer, self._filters = mail, owner_email, None, None
        self.skip_ids = set()
        self.arrived_labels: dict[str, set[str]] = {}  # thread -> labels its new mail arrived with (a filter's, never the owner's hand)
        self.baseline_query = baseline_query
        self.archive_query = archive_query
        self.scope = mail.get("scope") or {}  # 1.100: {mode, labels}; history reads are filtered by label, searches by scope_query
        self._scope_ids: set[str] | None = None

    def scope_label_ids(self) -> set[str] | None:
        """The label ids a message must carry to be inside the scope; None when everything is read."""
        mode = self.scope.get("mode", "all")
        if mode not in ("inbox", "inbox_labels"):
            return None
        if self._scope_ids is None:
            ids = {"INBOX"}
            if mode == "inbox_labels" and self.scope.get("labels"):
                want = {n.lower() for n in self.scope["labels"]}
                ids |= {lab["id"] for lab in self.u.labels().list(userId="me").execute().get("labels", []) if str(lab.get("name", "")).lower() in want}
            self._scope_ids = ids
        return self._scope_ids

    def is_reply(self, thread_id: str | None) -> bool:
        """Whether a sent message answers a thread rather than starting one. A 404 stays here: in changed_threads it means an expired cursor."""
        if not thread_id:
            return False
        try:
            thread = self.u.threads().get(userId="me", id=thread_id, format="minimal", fields="messages/id").execute()
        except HttpError as e:
            if e.resp.status == 404:
                return False
            raise
        return len(thread.get("messages", [])) > 1

    def sent_to_owner(self, message_id: str | None) -> bool:
        """Whether a sent message is a notice another address of this mailbox sent to the owner (addresses.py)."""
        if not message_id:
            return False
        try:
            m = self.u.messages().get(userId="me", id=message_id, format="metadata", metadataHeaders=["From", "To", "Cc"]).execute()
        except HttpError as e:
            if e.resp.status == 404:
                return False
            raise
        heads = {h.get("name", "").lower(): h.get("value", "") for h in (m.get("payload") or {}).get("headers") or []}
        return self_addressed(m.get("labelIds"), heads.get("from"), heads.get("to"), heads.get("cc"), self.owner_email)

    def label_map(self) -> dict[str, str]:
        rows = self.u.labels().list(userId="me").execute().get("labels", [])
        return {row["id"]: row["name"] for row in rows if row.get("id") and row.get("name")}

    def list_labels(self) -> list[str]:
        """The owner's own Gmail labels, for the scope setting's picker."""
        labs = self.u.labels().list(userId="me").execute().get("labels", [])
        return sorted({lab["name"] for lab in labs if lab.get("type") == "user" and lab.get("name")}, key=str.lower)

    @staticmethod
    def cursor_ok(cursor: str) -> bool:
        return str(cursor).isdigit()

    def profile_history_id(self) -> str:
        return str(self.u.getProfile(userId="me").execute()["historyId"])

    def changed_threads(self, cursor: str) -> tuple[set[str], str, bool]:
        """Thread ids with messages added since cursor, the new cursor, and whether a rebaseline is needed."""
        threads: set[str] = set()
        self.arrived_labels = {}
        page = None
        try:
            while True:
                resp = self.u.history().list(userId="me", startHistoryId=cursor, historyTypes=["messageAdded"], maxResults=500, pageToken=page).execute()
                for h in resp.get("history", []):
                    for item in h.get("messagesAdded", []):
                        m = item.get("message", {})
                        if (SKIP_LABELS | self.skip_ids) & set(m.get("labelIds", [])):
                            continue  # spam, trash, promotions; and mail a "Stop showing me these" filter filed as it arrived
                        want, labels = self.scope_label_ids(), set(m.get("labelIds", []))
                        if want is not None and not (want & labels) and not ("SENT" in labels and (self.is_reply(m.get("threadId"))
                                                                                                    or self.sent_to_owner(m.get("id")))):
                            continue  # outside the scope (1.100): not in the inbox nor under a chosen label, not the owner's reply,
                            # and not a notice another system sent to the owner as their own mailbox (1.160.2, addresses.py)
                        if m.get("threadId"):
                            threads.add(m["threadId"])
                            # a label a message carries as it is added was put on by a Gmail filter; one the owner adds by
                            # hand is a later labelsAdded record, never part of messagesAdded
                            self.arrived_labels.setdefault(m["threadId"], set()).update(m.get("labelIds", []))
                page = resp.get("nextPageToken")
                new_cursor = str(resp.get("historyId", cursor))
                if not page:
                    return threads, new_cursor, False
        except HttpError as e:
            if e.resp.status == 404:
                return set(), cursor, True  # cursor expired: rebaseline
            raise

    def search_ids(self, query: str, cap: int) -> list[str]:
        ids: list[str] = []
        page = None
        while len(ids) < cap:
            resp = self.u.messages().list(userId="me", q=query, maxResults=min(500, cap - len(ids)), pageToken=page).execute()
            ids += [m["id"] for m in resp.get("messages", [])]
            page = resp.get("nextPageToken")
            if not page:
                break
        return ids[:cap]

    # ---- the Pocket Inbox label (1.75): the one thing the watcher may change
    def label_access(self) -> str | None:
        """None when the label can be written, else why not (a read-only sign-in, a scope the admin has not allowed)."""
        try:
            self._labels()
            return None
        except Exception as ex:  # noqa: BLE001
            return str(ex)[:200]

    def _labels(self):
        if self._writer is None:
            creds = credentials(self.mail, self.owner_email, LABEL_SCOPES)
            if not getattr(creds, "valid", False):
                from google.auth.transport.requests import Request
                creds.refresh(Request())
            self._writer = build("gmail", "v1", credentials=creds, cache_discovery=False).users()
        return self._writer

    def label_id(self, name: str, create: bool = True) -> str | None:
        """The id of the user label called name (any case), created when missing and create is set."""
        for lab in self.u.labels().list(userId="me").execute().get("labels", []):
            if lab.get("type") == "user" and lab.get("name", "").lower() == name.lower():
                return lab["id"]
        if not create:
            return None
        body = {"name": name, "labelListVisibility": "labelShow", "messageListVisibility": "show"}
        return self._labels().labels().create(userId="me", body=body).execute()["id"]

    def labelled_threads(self, label_id: str, cap: int) -> set[str]:
        threads: set[str] = set()
        page = None
        while len(threads) < cap:
            resp = self.u.threads().list(userId="me", labelIds=[label_id], maxResults=min(100, cap - len(threads)), pageToken=page).execute()
            threads |= {t["id"] for t in resp.get("threads", [])}
            page = resp.get("nextPageToken")
            if not page:
                break
        return threads

    def label_thread(self, thread_id: str, add: list[str] = (), remove: list[str] = ()) -> None:
        self._labels().threads().modify(userId="me", id=thread_id, body={"addLabelIds": list(add), "removeLabelIds": list(remove)}).execute()

    def label_threads(self, changes: list[tuple[str, list[str], list[str]]]) -> set[str]:
        """Apply [(thread id, add ids, remove ids)]; the thread ids that took the change (one failure leaves only that one)."""
        ok: set[str] = set()
        for tid, add, remove in changes:
            try:
                self.label_thread(tid, add, remove)
                ok.add(tid)
            except HttpError:
                continue
        return ok

    # ---- "Stop showing me these" (1.166): one Gmail filter per sender the owner chose
    def filter_access(self) -> str | None:
        """None when filters can be listed and made, else why not."""
        try:
            self._settings().settings().filters().list(userId="me").execute()
            return None
        except Exception as ex:  # noqa: BLE001
            return str(ex)[:200]

    def _settings(self):
        if self._filters is None:
            creds = credentials(self.mail, self.owner_email, FILTER_SCOPES)
            if not getattr(creds, "valid", False):
                from google.auth.transport.requests import Request
                creds.refresh(Request())
            self._filters = build("gmail", "v1", credentials=creds, cache_discovery=False).users()
        return self._filters

    def thread_senders(self, thread_id: str) -> set[str]:
        """The addresses that sent a message in the thread (From), lower case."""
        from email.utils import parseaddr
        msgs = self.u.threads().get(userId="me", id=thread_id, format="metadata", metadataHeaders=["From"]).execute().get("messages", [])
        out: set[str] = set()
        for m in msgs:
            for h in (m.get("payload") or {}).get("headers") or []:
                if h.get("name", "").lower() == "from":
                    addr = parseaddr(h.get("value", ""))[1].strip().lower()
                    if addr:
                        out.add(addr)
        return out

    def own_addresses(self) -> set[str]:
        """Every address the owner sends as (Gmail's send-as list, which includes the mailbox's own), lower case."""
        rows = self._settings().settings().sendAs().list(userId="me").execute().get("sendAs", [])
        return {str(r.get("sendAsEmail") or "").strip().lower() for r in rows} - {""}

    def sender_filter(self, addr: str, label_id: str | None) -> tuple[str, bool]:
        """A filter that keeps mail from addr out of the inbox: (its id, whether it was made now). One the owner already
        has for exactly that sender (from only, skipping the inbox) is used as it is."""
        for f in self._settings().settings().filters().list(userId="me").execute().get("filter", []):
            crit, act = f.get("criteria") or {}, f.get("action") or {}
            if set(crit) == {"from"} and str(crit["from"]).strip().lower() == addr and "INBOX" in (act.get("removeLabelIds") or []):
                return f["id"], False
        body = {"criteria": {"from": addr}, "action": {"removeLabelIds": ["INBOX", "UNREAD"], **({"addLabelIds": [label_id]} if label_id else {})}}
        return self._settings().settings().filters().create(userId="me", body=body).execute()["id"], True

    def file_sender(self, addr: str, label_id: str | None, keep_label_id: str | None = None, cap: int = 500) -> int:
        """What the new filter would have done to the sender's mail that is in the inbox now: out of the inbox, read, under
        the label. A conversation with a star, or with keep_label_id (the Pocket Inbox label), on any of its messages stays
        whole: the owner is keeping it in view. Only a message whose From is exactly addr moves (Gmail's from: search
        also finds near addresses). Returns how many messages moved."""
        from email.utils import parseaddr
        found: list[tuple[str, str]] = []
        page = None
        while len(found) < cap:
            resp = self.u.messages().list(userId="me", q=f"from:{addr} in:inbox", maxResults=min(500, cap - len(found)), pageToken=page).execute()
            found += [(m["id"], m.get("threadId") or m["id"]) for m in resp.get("messages", [])]
            page = resp.get("nextPageToken")
            if not page:
                break
        stays: dict[str, bool] = {}
        sender: dict[str, str] = {}
        ids: list[str] = []
        for mid, tid in found[:cap]:
            if tid not in stays:
                msgs = self.u.threads().get(userId="me", id=tid, format="metadata", metadataHeaders=["From"]).execute().get("messages", [])
                labels = {lab for m in msgs for lab in m.get("labelIds", [])}
                stays[tid] = "STARRED" in labels or bool(keep_label_id and keep_label_id in labels)
                for m in msgs:
                    for h in (m.get("payload") or {}).get("headers") or []:
                        if h.get("name", "").lower() == "from":
                            sender[m["id"]] = parseaddr(h.get("value", ""))[1].strip().lower()
            if not stays[tid] and sender.get(mid) == addr:
                ids.append(mid)
        for i in range(0, len(ids), 500):
            self._labels().messages().batchModify(userId="me", body={"ids": ids[i:i + 500], "removeLabelIds": ["INBOX", "UNREAD"],
                                                                  **({"addLabelIds": [label_id]} if label_id else {})}).execute()
        return len(ids)

    # ---- the open tracker's clean Sent copy (Pocket "Track emails I send"): reads with the reader, writes with the label's writer
    RAW_INLINE_MAX = 3_000_000  # above this the copy goes up as a media upload: a JSON body is capped near 5 MB once base64 grows it

    def sent_since(self, after_epoch: int, cap: int = 50) -> list[str]:
        """Ids of the owner's sent messages after a moment (Unix seconds), newest first."""
        return self.search_ids(f"in:sent after:{int(after_epoch)}", cap)

    def raw_message(self, message_id: str) -> tuple[bytes, dict]:
        """(the stored email as bytes, {id, threadId, labelIds, sizeEstimate, internalDate})."""
        import base64
        m = self.u.messages().get(userId="me", id=message_id, format="raw").execute()
        raw = base64.urlsafe_b64decode(m.get("raw", "") + "=" * (-len(m.get("raw", "")) % 4))
        return raw, {k: m.get(k) for k in ("id", "threadId", "labelIds", "sizeEstimate", "internalDate")}

    def message_labels(self, message_id: str) -> set[str]:
        m = self.u.messages().get(userId="me", id=message_id, format="minimal", fields="labelIds").execute()
        return set(m.get("labelIds") or [])

    def thread_headers(self, thread_id: str, names: list[str]) -> list[dict]:
        """[{id, labels, date (ms), headers {lower name: value}}] for every message of the thread, oldest first."""
        t = self.u.threads().get(userId="me", id=thread_id, format="metadata", metadataHeaders=list(names),
                                 fields="messages(id,labelIds,internalDate,payload/headers)").execute()
        out = []
        for m in t.get("messages", []):
            heads = {h.get("name", "").lower(): h.get("value", "") for h in (m.get("payload") or {}).get("headers") or []}
            out.append({"id": m.get("id"), "labels": set(m.get("labelIds") or []), "date": int(m.get("internalDate") or 0), "headers": heads})
        return out

    def insert_copy(self, raw: bytes, label_ids: list[str], thread_id: str) -> dict:
        """Put an email into the mailbox as it is (nothing is sent), in thread_id with label_ids, dated by its Date header so
        it keeps its place in the conversation and in Sent. Returns {id, threadId}."""
        import base64
        body = {"labelIds": list(label_ids), "threadId": thread_id}
        ins = self._labels().messages().insert
        if len(raw) <= self.RAW_INLINE_MAX:
            r = ins(userId="me", internalDateSource="dateHeader", body={**body, "raw": base64.urlsafe_b64encode(raw).decode()}).execute()
        else:
            import io
            from googleapiclient.http import MediaIoBaseUpload
            media = MediaIoBaseUpload(io.BytesIO(raw), mimetype="message/rfc822", resumable=True)
            r = ins(userId="me", internalDateSource="dateHeader", body=body, media_body=media).execute()
        return {"id": r.get("id"), "threadId": r.get("threadId")}

    def trash_message(self, message_id: str) -> None:
        """Move one message to Trash (Gmail empties Trash after 30 days; the owner can take it back until then). Never a delete."""
        self._labels().messages().trash(userId="me", id=message_id).execute()

    def baseline_threads(self, query: str | None = None, cap: int = 60) -> set[str]:
        threads: set[str] = set()
        page = None
        while len(threads) < cap:
            resp = self.u.messages().list(userId="me", q=f"{query or self.baseline_query} {scope_query(self.scope)}".strip(), maxResults=100, pageToken=page).execute()
            for m in resp.get("messages", []):
                threads.add(m["threadId"])
            page = resp.get("nextPageToken")
            if not page:
                break
        return threads

    def fetch_messages(self, ids: list[str]) -> list[dict]:
        """messages.get(format=full) in batches of 40, retrying rate-limit and server errors."""
        out: list[dict] = []
        ids = list(ids)
        for i in range(0, len(ids), 40):
            pending, tries = ids[i:i + 40], 0
            while pending and tries < 6:
                retry: list[str] = []

                def cb(rid, resp, exc, retry=retry):
                    if exc is None:
                        out.append(resp)
                    elif isinstance(exc, HttpError) and exc.resp.status in (429, 500, 502, 503):
                        retry.append(rid)

                batch = self.svc.new_batch_http_request()
                for mid in pending:
                    batch.add(self.u.messages().get(userId="me", id=mid, format="full"), request_id=mid, callback=cb)
                batch.execute()
                pending = retry
                if pending:
                    time.sleep(2 ** tries)
                    tries += 1
            time.sleep(0.4)
        return out

    def thread_label_ids(self, thread_id: str) -> set[str]:
        """Every label on any message of the thread (1.110.2: a finished entry's starred thread is not archived)."""
        msgs = self.u.threads().get(userId="me", id=thread_id, format="minimal").execute().get("messages", [])
        return {lab for m in msgs for lab in m.get("labelIds") or []}

    def thread_raw(self, thread_id: str) -> list[dict]:
        return self.u.threads().get(userId="me", id=thread_id, format="full").execute().get("messages", [])
