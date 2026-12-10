"""MCP tool definitions and deployment wiring for voice writes."""

import hashlib
import json
import os
import re
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Literal

from fastmcp import Context
from fastmcp.exceptions import ToolError
from fastmcp.server.dependencies import get_access_token
from pydantic import StringConstraints

from journal_tools import ACTION_ID
from voice_writes import MEMSTEM_ACTION, POCKET_ACTIONS, WriteQueue, WriteRejected, WriteTargets, WriteWorker, digest

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=12000)]
Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=180)]
Workspace = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4096)]
RequestId = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{32}$")]
Provider = Literal["claude", "codex"]
Effort = Literal["minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
FULL_ACCESS_ACTIONS = ("start_pocket_session", "send_pocket_message")
MUTATION = {"readOnlyHint": False, "destructiveHint": True, "openWorldHint": True}
READ = {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False}


def connector_principal(client_id, email):
    return digest(["pocket-voice-connector", client_id, email.casefold()])


def caller(ctx):
    identity = get_access_token()
    claims = identity.claims if identity else {}
    connector = claims.get("voice_connector_id")
    if not connector or not claims.get("email"):
        raise ToolError("A signed-in owner is required for voice writes.")
    owner = connector_principal(connector, claims["email"])
    # Only use the ChatGPT conversation identifier from transport metadata.
    meta = (ctx.request_context.meta or {}) if ctx.request_context else {}
    raw = meta.get("openai/session")
    chat = hashlib.sha256(raw.encode()).hexdigest() if isinstance(raw, str) and 1 <= len(raw) <= 512 else None
    return owner, chat


def register(server, queue, targets, supervised=False):
    from pocket_supervision import Fence  # imported here: that module imports this one

    def fenced(payload, supervision):
        if supervision is None:
            return payload
        if not supervised:
            raise ToolError("Supervised writes are not enabled on this bridge.")
        return {**payload, "supervision": supervision.model_dump()}

    def submit(ctx, action, **payload):
        # The mode is part of the request, so a Review actions receipt is never reused for Full access.
        if queue.full_access and action in FULL_ACCESS_ACTIONS:
            payload["full_access"] = True
        try:
            return queue.submit(*caller(ctx), action, payload, journal_action=ACTION_ID.get())
        except WriteRejected as exc:
            raise ToolError(str(exc)) from exc

    @server.tool(annotations=READ)
    def pocket_voice_options(ctx: Context) -> dict:
        """List enabled workspaces and current Pocket Code models and reasoning efforts.
        Before launching or starting a new reply, ask the user which model and effort
        they want if either was not stated. Wait for a choice of both. The connector
        access field shows the signed-in connection's current write access."""
        options = {}
        if targets.pocket_key:
            try:
                options = targets.pocket("options")
            except WriteRejected as exc:
                raise ToolError(str(exc)) from exc
        owner, _ = caller(ctx)
        full = queue is not None and queue.full_access and options.get("approvalMode") == "full"
        return {**options, "connector_fingerprint": owner,
                "pocket_session_access": "full" if full else "review",
                "pocket_actions_enabled": queue is not None and queue.allowed(owner, POCKET_ACTIONS[0]),
                "memstem_save_enabled": queue is not None and queue.allowed(owner, MEMSTEM_ACTION)}

    def save_memstem_summary(title: Short, summary: Text, ctx: Context) -> dict:
        """Save an explicitly requested summary as a new MemStem memory. Use the
        user's intended wording and scope.
        Report saved only after voice_write_status confirms the write."""
        return submit(ctx, "save_memstem_summary", title=title, summary=summary)

    def start_pocket_session(workspace: Workspace, provider: Provider, model: Short, effort: Effort, briefing: Text, ctx: Context) -> dict:
        """Start a Pocket Code session after the user asks. Ask them for the model
        and reasoning effort unless they already picked both for this run. Use
        pocket_voice_options to find workspace paths or aliases and valid model
        choices. Send only a concise briefing. Sessions run in the access level
        pocket_voice_options reports as pocket_session_access.
        Check voice_write_status for the resulting conversation link."""
        return submit(ctx, "start_pocket_session", workspace=workspace, provider=provider,
                      model=model, effort=effort, text=briefing)

    def send_pocket_message(session_id: Short, message: Text, model: Short, effort: Effort, ctx: Context,
                            supervision: Fence | None = None) -> dict:
        """Start a new reply in an idle Pocket conversation. Ask what model and
        effort to use unless the owner has picked both for this reply. Use the
        exact session id returned by Pocket status. If it has a live question,
        use answer_pocket_question instead.
        While supervising a conversation, pass the status block's fence unchanged
        as supervision, with one permitted decision or the exact idle text as the
        message and the model and effort from the grant's terms. A refusal means
        the conversation changed or the owner took it back: read the status again
        and never resend."""
        return submit(ctx, "send_pocket_message", **fenced(
            dict(id=session_id, text=message, model=model, effort=effort), supervision))

    def answer_pocket_question(session_id: Short, question_request_id: Short, answers: dict[str, list[str]], ctx: Context,
                               supervision: Fence | None = None) -> dict:
        """Deliver the user's answer to an exact live question request. Use
        question and request ids from Pocket status. Map every question id to
        the answer text or selected choices. An existing turn keeps its model.
        While supervising, pass the status block's fence unchanged as supervision
        and answer only a request marked actionable, with its permitted options.
        If the request is no longer live, never send the answer as a message."""
        if not 1 <= len(answers) <= 10 or any(not re.fullmatch(r".{1,180}", key) or
                not 1 <= len(values) <= 30 or any(not v.strip() or len(v) > 10000 for v in values)
                for key, values in answers.items()) or len(json.dumps(answers)) > 20000:
            raise ToolError("Provide the requested answer for each question.")
        return submit(ctx, "answer_pocket_question", **fenced(
            dict(id=session_id, request=question_request_id, answers=answers), supervision))

    def voice_write_status(request_id: RequestId, ctx: Context) -> dict:
        """Check a write request's delivery state. Use
        the request id returned by the original tool. Report success only for
        the done state. Return the Pocket link or MemStem memory id when present."""
        return queue.status(*caller(ctx), request_id)

    if queue is not None:
        server.tool(voice_write_status, annotations=READ)
        if MEMSTEM_ACTION in queue.grants:
            server.tool(save_memstem_summary, annotations={**MUTATION, "destructiveHint": False})
        if POCKET_ACTIONS[0] in queue.grants:
            for tool in (start_pocket_session, send_pocket_message, answer_pocket_question):
                server.tool(tool, annotations=MUTATION)


def configured_writes(state):
    credentials_dir = os.environ.get("CREDENTIALS_DIRECTORY")
    key_file = Path(credentials_dir) / "pocket-voice-key" if credentials_dir else None
    key = key_file.read_text().strip() if key_file and key_file.exists() else None
    if key is not None and not re.fullmatch(r"[a-f0-9]{64}", key):
        raise ValueError("Invalid Pocket voice write configuration")
    memory_socket = os.environ.get("VOICE_MEMORY_SOCKET")
    pocket_origin = os.environ.get("VOICE_POCKET_ORIGIN", "http://127.0.0.1:3610")
    if not re.fullmatch(r"http://127[.]0[.]0[.]1:[0-9]{1,5}", pocket_origin):
        raise ValueError("VOICE_POCKET_ORIGIN must be an HTTP origin on loopback")
    pocket_public_origin = os.environ.get("VOICE_POCKET_PUBLIC_ORIGIN", "").rstrip("/")
    if key and not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?", pocket_public_origin):
        raise ValueError("VOICE_POCKET_PUBLIC_ORIGIN must be an HTTPS origin")
    pocket = frozenset(os.environ.get("VOICE_POCKET_WRITE_CONNECTORS", "").split())
    memory = frozenset(os.environ.get("VOICE_MEMSTEM_WRITE_CONNECTORS", "").split())
    if (pocket and not key) or (memory and not memory_socket):
        raise ValueError("Write grants require the corresponding backend configuration")
    grants = {name: pocket for name in POCKET_ACTIONS} if key else {}
    if memory_socket:
        grants[MEMSTEM_ACTION] = memory
    targets = WriteTargets(pocket_origin, key, memory_socket, pocket_public_origin)
    if not grants:
        return None, targets, None
    full_access = os.environ.get("VOICE_POCKET_FULL_ACCESS", "0")
    if full_access not in ("0", "1") or (full_access == "1" and not pocket):
        raise ValueError("VOICE_POCKET_FULL_ACCESS=1 requires Pocket write connectors")
    store = WriteQueue(state / "voice-writes.sqlite3", grants, full_access=full_access == "1")
    return store, targets, WriteWorker(store, targets.dispatch)


def lifespan_for(worker):
    @asynccontextmanager
    async def lifespan(_server):
        loop = threading.Thread(target=worker.run, daemon=True, name="voice-write-worker")
        loop.start()
        try:
            yield {}
        finally:
            worker.stop.set()
    return lifespan
