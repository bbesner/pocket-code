"""Durable, connector-scoped delivery of explicit voice actions."""

import hashlib
import json
import logging
import os
import re
import sqlite3
import socket
import threading
import time
from contextlib import closing, contextmanager
from uuid import UUID, uuid4

import httpx2

DEDUP_SECONDS = 30 * 60
DELIVERY_SECONDS = 5 * 60
RECEIPT_SECONDS = 24 * 60 * 60
LOG = logging.getLogger(__name__)
PUBLIC_FAILURE = "Delivery could not be confirmed. Check Pocket or MemStem before submitting again."
MEMSTEM_ACTION = "save_memstem_summary"
POCKET_ACTIONS = ("start_pocket_session", "send_pocket_message", "answer_pocket_question")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


class WriteRejected(Exception):
    """An operation that is known not to have been applied."""

    def __init__(self, message, details=None):
        super().__init__(message)
        # Pocket's own explanation (its error code and any link), when it gave one.
        self.details = details if isinstance(details, dict) else {}


class WriteQueue:
    def __init__(self, path, grants, clock=time.time, *, full_access=False):
        self.path = path
        self.now = clock
        self.grants = grants
        self.full_access = full_access
        if any(not re.fullmatch(r"[a-f0-9]{64}", owner)
               for owners in grants.values() for owner in owners):
            raise ValueError("Invalid voice connector fingerprint")
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.close(os.open(path, os.O_CREAT | os.O_RDWR, 0o600))
        with self.transaction() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS requests (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, chat TEXT, fingerprint TEXT NOT NULL,
                action TEXT NOT NULL, payload TEXT, state TEXT NOT NULL,
                created INTEGER NOT NULL, expires INTEGER NOT NULL, result TEXT
            )""")
            db.execute("""CREATE TABLE IF NOT EXISTS journal_actions (
                owner TEXT, handle TEXT, action_id TEXT, fingerprint TEXT, request TEXT,
                PRIMARY KEY(owner, handle, action_id))""")
            db.execute("CREATE INDEX IF NOT EXISTS journal_actions_owner_request ON journal_actions(owner, request)")
            db.execute("CREATE INDEX IF NOT EXISTS requests_owner_chat ON requests(owner, chat, created)")
            db.execute("UPDATE requests SET state='uncertain', payload=NULL WHERE state='running'")
            queued = db.execute("SELECT id, owner, action FROM requests WHERE state='queued'").fetchall()
            for row in queued:
                if not self.allowed(row["owner"], row["action"]):
                    db.execute("UPDATE requests SET state='revoked', payload=NULL WHERE id=?", (row["id"],))

    def allowed(self, owner, action):
        return owner in self.grants.get(action, ())

    @contextmanager
    def transaction(self):
        with closing(sqlite3.connect(self.path, timeout=5, isolation_level=None)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA secure_delete=ON")
            db.execute("BEGIN IMMEDIATE")
            with db:
                yield db

    def expire(self, db, now):
        db.execute("""UPDATE requests SET state='expired', payload=NULL
                      WHERE state='queued' AND expires<=?""", (now,))
        db.execute("DELETE FROM requests WHERE created<? AND state!='running'", (now - RECEIPT_SECONDS,))

    def submit(self, owner, chat, action, payload, *, journal_action=None):
        if not self.allowed(owner, action):
            raise WriteRejected("This OAuth connection is not enabled for that action.")
        now = int(self.now())
        fingerprint = digest([action, payload])
        with self.transaction() as db:
            self.expire(db, now)
            if journal_action:
                old = db.execute("""SELECT fingerprint,request FROM journal_actions
                                    WHERE owner=? AND handle=? AND action_id=?""",
                                 (owner, *journal_action)).fetchone()
                if old:
                    if old["fingerprint"] != fingerprint:
                        raise WriteRejected("Action ID reused with different arguments.")
                    row = db.execute("SELECT * FROM requests WHERE id=?", (old["request"],)).fetchone()
                    return self.result(row) if row else {"state": "receipt_expired", "request_id": old["request"]}
                # Deduplicate against an older client that lacked the action ID.
                # Identical requests with distinct explicit IDs are independent.
            row = db.execute("""SELECT * FROM requests WHERE owner=? AND chat IS ? AND fingerprint=?
                                 AND created>? AND state IN ('queued','running','done','uncertain')
                                 AND (? = 0 OR NOT EXISTS (
                                     SELECT 1 FROM journal_actions
                                     WHERE owner=? AND request=requests.id
                                 ))
                                 ORDER BY created DESC LIMIT 1""",
                             (owner, chat, fingerprint, now - DEDUP_SECONDS, bool(journal_action), owner)).fetchone()
            if row:
                if journal_action:
                    db.execute("INSERT INTO journal_actions VALUES(?,?,?,?,?)",
                               (owner, *journal_action, fingerprint, row["id"]))
                return self.result(row)
            count = db.execute("SELECT count(*) FROM requests WHERE owner=? AND created>?",
                               (owner, now - 60)).fetchone()[0]
            if count >= 15:
                raise WriteRejected("Too many voice writes. Try again in one minute.")
            request_id = uuid4().hex
            db.execute("""INSERT INTO requests (id, owner, chat, fingerprint, action, payload, state, created, expires)
                          VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)""",
                       (request_id, owner, chat, fingerprint, action, json.dumps(payload), now, now + DELIVERY_SECONDS))
            if journal_action:
                db.execute("INSERT INTO journal_actions VALUES(?,?,?,?,?)",
                           (owner, *journal_action, fingerprint, request_id))
            return {"request_id": request_id, "state": "queued"}

    def status(self, owner, chat, request_id):
        with self.transaction() as db:
            self.expire(db, int(self.now()))
            row = db.execute("SELECT * FROM requests WHERE id=? AND owner=? AND chat IS ?",
                             (request_id, owner, chat)).fetchone()
            return self.result(row) if row else {"state": "not_found"}

    @staticmethod
    def result(row):
        result = {"request_id": row["id"], "state": row["state"]}
        if row["result"]:
            result["result"] = json.loads(row["result"])
        if row["state"] == "uncertain":
            result["message"] = PUBLIC_FAILURE
        return result

    def claim(self):
        with self.transaction() as db:
            self.expire(db, int(self.now()))
            row = db.execute("SELECT * FROM requests WHERE state='queued' ORDER BY created, rowid LIMIT 1").fetchone()
            if row:
                db.execute("UPDATE requests SET state='running' WHERE id=?", (row["id"],))
            return row

    def finish(self, request_id, state, result=None):
        with self.transaction() as db:
            db.execute("UPDATE requests SET state=?, result=?, payload=NULL WHERE id=? AND state='running'",
                       (state, json.dumps(result) if result is not None else None, request_id))


class WriteWorker:
    def __init__(self, store, dispatch):
        self.store = store
        self.dispatch = dispatch
        self.stop = threading.Event()

    def run(self):
        while not self.stop.is_set():
            try:
                if not self.step():
                    self.stop.wait(0.5)
            except (RuntimeError, OSError, sqlite3.Error):
                LOG.warning("Voice write worker could not complete a step")
                self.stop.wait(3)

    def step(self):
        row = self.store.claim()
        if not row:
            return False
        try:
            payload = json.loads(row["payload"])
            if payload.get("full_access") and not self.store.full_access:
                raise WriteRejected("Full access was turned off before this request ran.")
            # The connector that asked rides along, so Pocket can tell whose write this is.
            result = self.dispatch(row["action"], payload, row["id"], row["owner"])
        except WriteRejected as exc:
            code = exc.details.get("code")
            self.store.finish(row["id"], "rejected", {"message": str(exc), **({"code": code} if isinstance(code, str) else {})})
        except Exception:
            self.store.finish(row["id"], "uncertain")
            LOG.warning("Voice write outcome could not be confirmed")
        else:
            self.store.finish(row["id"], "done", result)
        return True


class WriteTargets:
    def __init__(self, pocket_origin, pocket_key, memory_socket, pocket_public_origin):
        self.pocket_origin = pocket_origin
        self.pocket_key = pocket_key
        self.memory_socket = memory_socket
        self.pocket_public_origin = pocket_public_origin

    def pocket(self, op, payload=None, *, timeout=140, params=None, actor=None):
        headers = {"Authorization": f"Bearer {self.pocket_key}"}
        if actor:
            # The signed-in connector this call is for. The key proves the bridge; this names who asked.
            headers["X-Pocket-Voice-Actor"] = actor
        with httpx2.Client(trust_env=False, timeout=timeout) as client:
            response = client.request("GET" if payload is None else "POST",
                                      f"{self.pocket_origin}/api/voice/{op}",
                                      headers=headers, json=payload,
                                      params=params)
            if response.status_code in {400, 403, 404, 409, 422, 429}:
                try:
                    details = response.json()
                except ValueError:
                    details = {}
                if not isinstance(details, dict):
                    details = {}
                if details.get("code") == "delivery_uncertain":
                    raise RuntimeError(PUBLIC_FAILURE)
                raise WriteRejected(details.get("error") or "Pocket Code refused the request.", details)
            response.raise_for_status()
            return response.json()

    def dispatch(self, action, payload, request_id, actor=None):
        full_access = payload.pop("full_access", False) is True
        fence = payload.pop("supervision", None)
        if action == "save_memstem_summary":
            return self.save_summary(payload, request_id)
        op = {"start_pocket_session": "start", "send_pocket_message": "message",
              "answer_pocket_question": "answer"}[action]
        if op in {"start", "message"}:
            # Pocket also checks its own opt-in and never elevates a Review actions session.
            payload["approvalMode"] = "full" if full_access else "review"
        body = {**payload, "clientMessageId": str(UUID(request_id))}
        if fence:
            # A supervised write: the grant and ownership version it was read under, the exact state it
            # answers, and one action id per queued request so a retry returns the same receipt.
            body["supervision"] = {"delegation": fence["delegation"], "version": fence["version"],
                                   "action": str(UUID(request_id))}
            if op == "message":
                body["supervision"].update(revision=fence.get("revision") or "", decisionAt=fence.get("decision_at"))
        result = self.pocket(op, body, **({"actor": actor} if actor else {}))
        session_id = result.get("id") or payload.get("id")
        if session_id:
            result["id"] = session_id
            result["link"] = f"{self.pocket_public_origin}/#/chat/{session_id}"
        return result

    def save_summary(self, payload, request_id):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(55)
            client.connect(self.memory_socket)
            client.sendall(json.dumps({**payload, "id": str(UUID(request_id))},
                                      ensure_ascii=False).encode())
            client.shutdown(socket.SHUT_WR)
            with client.makefile("rb") as stream:
                raw = stream.read(16385)
        if len(raw) > 16384:
            raise ValueError("Invalid MemStem response")
        return json.loads(raw)["result"]
