"""Conversations a voice assistant started, and complete-output reads, through the bridge against a real Pocket server.

The Pocket server is this repository's own, started on a free port with temporary
data, files and session folders and the fake agent programs. Only Google's identity
is simulated (as in test_pilot). The write queue is stepped by hand, so each
delivery happens exactly when the test says.
"""

import asyncio
import hashlib
import hmac
import json
import os
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

import httpx2

import pilot
import pocket_agent_sessions
import test_pilot
from voice_tools import connector_principal
from voice_writes import POCKET_ACTIONS, WriteQueue, WriteRejected, WriteTargets, WriteWorker

REPO = Path(__file__).resolve().parents[2]
MODEL, EFFORT = "gpt-6-astra", "high"
DOT = connector_principal("claude-install", test_pilot.OWNER)
PLAN = "## Proposed v1\n\n| Step | Owner |\n|---|---|\n| Fence | Pocket |\n\n```js\nconst grant = { version: 3 };\n```\n\nnaïve café ☕"


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def claude_transcript(root, session, folder, turns):
    """A Claude transcript in the shape the CLI writes (message ids and stop reasons)."""
    lines, clock = [], [0]

    def at():
        clock[0] += 1
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(1796119200 + clock[0]))

    for user, reply in turns:
        lines.append({"type": "user", "uuid": str(uuid.uuid4()), "sessionId": session, "cwd": folder,
                      "timestamp": at(), "message": {"role": "user", "content": user}})
        lines.append({"type": "assistant", "uuid": str(uuid.uuid4()), "sessionId": session, "cwd": folder,
                      "timestamp": at(), "message": {"id": "msg_" + uuid.uuid4().hex[:8], "role": "assistant",
                                                     "stop_reason": "end_turn",
                                                     "content": [{"type": "text", "text": reply}]}})
    folder_dir = Path(root) / "test-workspace"
    folder_dir.mkdir(parents=True, exist_ok=True)
    (folder_dir / f"{session}.jsonl").write_text("".join(json.dumps(line) + "\n" for line in lines))


@unittest.skipUnless(shutil.which("node") and (REPO / "node_modules" / "express").exists(),
                     "needs node and this repository's installed packages")
class AgentSessionWireTest(unittest.TestCase):
    enable_writes = True
    setUpClass = classmethod(test_pilot.PilotWireTest.setUpClass.__func__)
    rpc = test_pilot.PilotWireTest.rpc

    @classmethod
    def build_targets(cls, stack):
        tmp = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        cls.pocket_dir, cls.secret, cls.key = tmp, secrets.token_hex(16), secrets.token_hex(32)
        port = free_port()
        cls.pocket = f"http://127.0.0.1:{port}"
        (tmp / "sessions").mkdir()
        env = {k: v for k, v in os.environ.items() if not k.startswith(("POCKET_", "VAPID_", "CODEX_", "VOICE_"))}
        env.update({
            "PORT": str(port), "POCKET_SKILLS": "0", "POCKET_ENV_FILE": "", "POCKET_AUTO_TITLES": "0",
            "POCKET_PASSWORD": "test-only", "POCKET_SECRET": cls.secret, "POCKET_UPDATE_CHECK": "0",
            "POCKET_SESSION_ROOT": str(tmp / "sessions"), "POCKET_DATA_DIR": str(tmp / "data"),
            "POCKET_DOCUMENTS_DIR": str(tmp / "files"), "POCKET_TEST_CALLS": str(tmp / "calls"),
            "CLAUDE_BIN": str(REPO / "test/fake-claude.mjs"), "CODEX_BIN": str(REPO / "test/fake-codex.mjs"),
            "FAKE_CODEX_MODELS": json.dumps([{"id": MODEL, "supportedReasoningEfforts": [{"reasoningEffort": EFFORT}]}]),
            "POCKET_VOICE_KEY_SHA256": hashlib.sha256(cls.key.encode()).hexdigest(),
            "POCKET_VOICE_WORKSPACES": json.dumps({"test": str(REPO)}),
            "POCKET_VOICE_AGENT_SESSIONS": "1", "POCKET_VOICE_AGENTS": json.dumps({DOT: "Dot"}),
            "POCKET_VOICE_SESSION_OUTPUT": "1",
        })
        server = subprocess.Popen(["node", "server.mjs"], cwd=REPO, env=env,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        stack.callback(server.wait, 10)
        stack.callback(server.kill)
        for _ in range(300):
            try:
                if httpx2.get(cls.pocket + "/api/health", trust_env=False, timeout=2).status_code == 200:
                    break
            except httpx2.HTTPError:
                time.sleep(.05)
        else:
            raise RuntimeError("The test Pocket server did not start")
        stack.enter_context(patch.dict(os.environ, {"VOICE_AGENT_SESSIONS": "1", "VOICE_POCKET_OUTPUT": "1"}))
        # The live-status broker is not part of this fixture: it answers with nothing, and the control block is added.
        stack.enter_context(patch("pilot.read_broker", return_value={"sessions": []}))
        cls.targets = WriteTargets(cls.pocket, cls.key, None, "https://pocket.example.org")
        return cls.targets

    # ---- helpers
    def call(self, name, arguments, identity="claude"):
        return self.rpc("tools/call", {"name": name, "arguments": arguments}, identity).json()["result"]

    def ok(self, name, arguments, identity="claude"):
        result = self.call(name, arguments, identity)
        self.assertFalse(result.get("isError"), result)
        return result["structuredContent"]

    def deliver(self):
        """Run the queued write, as the bridge's worker would."""
        self.assertTrue(WriteWorker(self.writes, self.targets.dispatch).step())

    def written(self, request):
        """Deliver one queued write and return its final state."""
        self.deliver()
        return self.ok("voice_write_status", {"request_id": request["request_id"]})

    def owner(self, route, body=None):
        expires = str(int(time.time() * 1000) + 3_600_000)
        cookie = expires + "." + hmac.new(self.secret.encode(), expires.encode(), hashlib.sha256).hexdigest()
        response = httpx2.request("POST" if body is not None else "GET", self.pocket + "/api" + route, json=body,
                                  headers={"cookie": "pc_auth=" + cookie, "origin": self.pocket}, trust_env=False, timeout=30)
        self.assertLess(response.status_code, 300, response.text)
        return response.json()

    def lines(self, name):
        path = self.pocket_dir / name
        return [json.loads(line) for line in path.read_text().splitlines() if line] if path.exists() else []

    def until(self, check, what, seconds=10):
        end = time.time() + seconds
        while time.time() < end:
            value = check()
            if value:
                return value
            time.sleep(.05)
        self.fail("Timed out waiting for " + what)

    def idle(self, session):
        return not self.owner("/session/" + session).get("active")

    def settled(self, session, prompts):
        self.until(lambda: len(self.lines("calls.codex")) == prompts and self.idle(session), f"reply {prompts}")

    def control(self, session, identity="claude"):
        return self.ok("pocket_session_status", {"query": session}, identity).get("control")

    def say(self, session, text="Go on."):
        return self.ok("send_pocket_message", {"session_id": session, "message": text, "model": MODEL, "effort": EFFORT})

    # ---- the whole path
    def test_started_by_the_assistant_continued_read_only_elsewhere_and_taken_back(self):
        tools = {t["name"]: t for t in self.rpc("tools/list", identity="claude").json()["result"]["tools"]}
        self.assertNotIn("supervise_pocket_session", tools)
        for name in ("send_pocket_message", "answer_pocket_question"):
            self.assertNotIn("supervision", tools[name]["inputSchema"]["properties"])
        self.assertIn("control", tools["pocket_session_status"]["description"])

        # The assistant starts a conversation through the ordinary queued write. Nothing is approved in Pocket first.
        start = self.ok("start_pocket_session", {"workspace": "test", "provider": "codex", "model": MODEL, "effort": EFFORT, "briefing": "First task"})
        started = self.written(start)
        self.assertEqual(started["state"], "done", started)
        session = started["result"]["id"]
        self.settled(session, 1)
        # Pocket shows it to the owner as the assistant's agent conversation, and tells the assistant it may go on.
        self.assertEqual(self.owner("/session/" + session)["voiceAgent"]["label"], "Dot")
        block = self.control(session)
        self.assertEqual([block["started_by_this_assistant"], block["may_continue"], block["taken_back"]], [True, True, False])
        self.assertEqual(self.written(self.say(session, "Second task"))["state"], "done")
        self.settled(session, 2)
        self.assertIn("Second task", self.lines("calls.codex")[-1]["text"])

        # A conversation the owner started is read-only: the write is refused by Pocket, with its reason kept.
        mine = self.owner("/new", {"provider": "codex", "cwd": str(REPO), "text": "The owner's own work", "clientMessageId": str(uuid.uuid4())})["id"]
        self.settled(mine, 3)
        block = self.control(mine)
        self.assertEqual([block["started_by_this_assistant"], block["may_continue"], block["taken_back"]], [False, False, False])
        refused = self.written(self.say(mine, "Steer it"))
        self.assertEqual([refused["state"], refused["result"]["code"]], ["rejected", "read_only"], refused)
        unknown = self.written(self.say(str(uuid.uuid4()), "Anyone there"))
        self.assertEqual(unknown["result"], refused["result"], "a conversation that does not exist reads the same as the owner's")
        self.assertEqual(self.control(str(uuid.uuid4())), {**block})
        self.assertEqual(len(self.lines("calls.codex")), 3, "nothing reached the agent")

        # The owner takes it back in Pocket: a write the assistant had already queued never reaches the agent.
        queued = self.say(session, "Third task")
        self.assertEqual(self.owner(f"/session/{session}/voice-agent/take-back", {})["took"], True)
        late = self.written(queued)
        self.assertEqual([late["state"], late["result"]["code"]], ["rejected", "taken_back"], late)
        block = self.control(session)
        self.assertEqual([block["started_by_this_assistant"], block["may_continue"], block["taken_back"]], [True, False, True])
        self.assertIn("taken_back_at", block)
        self.assertNotIn("voiceAgent", self.owner("/session/" + session))
        time.sleep(.4)
        self.assertEqual(len(self.lines("calls.codex")), 3, "nothing reached the agent after Take back")
        # It can still start a new conversation of its own.
        again = self.written(self.ok("start_pocket_session", {"workspace": "test", "provider": "codex", "model": MODEL, "effort": EFFORT, "briefing": "A new one"}))
        self.assertEqual(again["state"], "done", again)
        self.settled(again["result"]["id"], 4)
        self.assertTrue(self.control(again["result"]["id"])["may_continue"])

        # Pocket 1.189: the owner switches on taking over. The owner's conversation may now be taken over when asked.
        self.assertNotIn("may_take_over", self.control(mine))
        self.assertEqual(self.owner("/voice-agents/takeover", {"on": True})["takeover"], True)
        block = self.control(mine)
        self.assertEqual([block["may_continue"], block["may_take_over"]], [False, True])
        self.assertIn("if the owner asks you", block["message"])
        took = self.written(self.say(mine, "Carry on from here"))
        self.assertEqual(took["state"], "done", took)
        self.settled(mine, 5)
        self.assertIn("Carry on from here", self.lines("calls.codex")[-1]["text"])
        mark = self.owner("/session/" + mine)["voiceAgent"]
        self.assertEqual([mark["label"], mark["tookOver"]], ["Dot", True])
        block = self.control(mine)
        self.assertEqual([block["started_by_this_assistant"], block["may_continue"], block["took_over"]], [False, True, True])
        # Taken back: a write already queued in the bridge does not take it over again.
        queued = self.say(mine, "One more")
        self.assertEqual(self.owner(f"/session/{mine}/voice-agent/take-back", {})["again"], True)
        late = self.written(queued)
        self.assertEqual([late["state"], late["result"]["code"]], ["rejected", "taken_back"], late)
        self.assertNotIn("voiceAgent", self.owner("/session/" + mine))
        self.assertEqual(len(self.lines("calls.codex")), 5, "nothing reached the agent after Take back")

    def test_complete_output_reads_whole_replies_and_refuses_alike(self):
        session = str(uuid.uuid4())
        long_reply = "é☕" * 30000  # well over one 32 KiB page
        claude_transcript(self.pocket_dir / "sessions", session, str(REPO),
                          [("What is the plan?", PLAN), ("Write it long", long_reply)])
        tools = {t["name"]: t for t in self.rpc("tools/list", identity="claude").json()["result"]["tools"]}
        self.assertTrue(tools["read_pocket_session_output"]["annotations"]["readOnlyHint"])
        self.assertNotIn("delegation_id", tools["read_pocket_session_output"]["inputSchema"]["properties"])
        first = self.ok("read_pocket_session_output", {"session_id": session})
        self.assertEqual([first["status"], first["mode"]], ["ok", "latest_final"])
        self.assertLessEqual(len(json.dumps(first, ensure_ascii=False).encode()), 33000, "one page stays near 32 KiB")
        text, page = "", first
        for _ in range(40):
            text += "".join(item["text"] for item in page["items"])
            if not page["truncated"]:
                break
            page = self.ok("read_pocket_session_output", {"session_id": session, "cursor": page["next_cursor"]})
        self.assertEqual(text, long_reply, "the long reply reassembles byte for byte")
        history = self.ok("read_pocket_session_output", {"session_id": session, "mode": "history", "limit": 3})
        self.assertEqual([item["text"] for item in history["items"][:2]], ["What is the plan?", PLAN])
        # The owner started this one, so the assistant reads it and cannot write to it.
        self.assertFalse(self.control(session)["may_continue"])
        # One refusal for a connector Pocket has not enrolled and for an unknown id.
        refusals = [self.call("read_pocket_session_output", {"session_id": session}, "owner"),
                    self.call("read_pocket_session_output", {"session_id": str(uuid.uuid4())})]
        self.assertTrue(all(r["isError"] for r in refusals))
        self.assertEqual(len({r["content"][0]["text"] for r in refusals}), 1, refusals)
        bad = self.call("read_pocket_session_output", {"session_id": session, "cursor": "not-a-cursor"})
        self.assertTrue(bad["isError"])
        self.assertIn("Start again without a cursor", bad["content"][0]["text"])
        self.assertTrue(self.call("read_pocket_session_output", {"session_id": "a title, not an id"})["isError"])
        self.assertIsNone(self.writes.claim(), "reading queued nothing")


class AgentSessionSettingTest(unittest.TestCase):
    def build(self, settings, writes=True):
        from fastmcp.server.auth import StaticTokenVerifier

        env = {"VOICE_STATUS_SOCKET": "/run/fixture.sock", **settings}
        with patch.dict(os.environ, env, clear=True), tempfile.TemporaryDirectory() as tmp:
            queue = targets = None
            if writes:
                grants = {action: frozenset({"a" * 64}) for action in POCKET_ACTIONS}
                queue = WriteQueue(Path(tmp) / "writes.sqlite3", grants)
                targets = WriteTargets("http://127.0.0.1:3610", "f" * 64, None, "https://pocket.example.org")
            server = pilot.make_server(StaticTokenVerifier(tokens={}), Path(tmp) / "receipts.sqlite3",
                                       (queue, targets, None))
            return {tool.name: tool for tool in asyncio.run(server.list_tools())}, server.instructions or ""

    def test_off_unless_enabled(self):
        plain, plain_instructions = self.build({})
        for settings in ({}, {"VOICE_AGENT_SESSIONS": "0", "VOICE_POCKET_OUTPUT": "0"}):
            tools, instructions = self.build(settings)
            self.assertNotIn("read_pocket_session_output", tools)
            self.assertNotIn("control", tools["pocket_session_status"].description)
            self.assertNotIn("Take back", instructions)
        on, instructions = self.build({"VOICE_AGENT_SESSIONS": "1"})
        self.assertEqual(set(on), set(plain), "the setting adds no tool")
        self.assertIn("control", on["pocket_session_status"].description)
        self.assertIn("Take back", instructions)
        self.assertEqual(instructions.replace(pocket_agent_sessions.INSTRUCTIONS, "").strip(), plain_instructions.strip())
        for name in on:
            if name != "pocket_session_status":
                self.assertEqual(on[name].description, plain[name].description, name)
                self.assertEqual(on[name].parameters, plain[name].parameters, name)
        only_output, instructions = self.build({"VOICE_POCKET_OUTPUT": "1"})
        self.assertEqual(set(only_output) - set(plain), {"read_pocket_session_output"})
        self.assertNotIn("Take back", instructions)

    def test_invalid_or_incomplete_settings_fail_at_startup(self):
        for name in ("VOICE_AGENT_SESSIONS", "VOICE_POCKET_OUTPUT"):
            for value in ("yes", "true", " 1"):
                with self.assertRaisesRegex(ValueError, "must be 0 or 1"):
                    self.build({name: value})
        with self.assertRaisesRegex(ValueError, "VOICE_POCKET_WRITE_CONNECTORS"):
            self.build({"VOICE_AGENT_SESSIONS": "1"}, writes=False)
        with self.assertRaisesRegex(ValueError, "Pocket voice key"):
            self.build({"VOICE_POCKET_OUTPUT": "1"}, writes=False)


class ActorDispatchTest(unittest.TestCase):
    def setUp(self):
        self.targets = WriteTargets("http://127.0.0.1:3610", "f" * 64, None, "https://pocket.example.org")
        self.request = uuid.uuid4().hex

    def test_every_session_write_names_the_connector_and_nothing_else_is_added(self):
        with patch.object(self.targets, "pocket", return_value={}) as pocket:
            self.targets.dispatch(POCKET_ACTIONS[0], {"workspace": "w", "provider": "codex", "model": "m", "effort": "high", "text": "Go"}, self.request, "a" * 64)
            self.targets.dispatch(POCKET_ACTIONS[1], {"id": "s", "text": "Continue."}, self.request, "a" * 64)
            self.targets.dispatch(POCKET_ACTIONS[2], {"id": "s", "request": "q", "answers": {}}, self.request, "a" * 64)
        start, message, answer = (call.args[1] for call in pocket.call_args_list)
        key = str(uuid.UUID(self.request))
        self.assertEqual(message, {"id": "s", "text": "Continue.", "approvalMode": "review", "clientMessageId": key})
        self.assertEqual(answer, {"id": "s", "request": "q", "answers": {}, "clientMessageId": key})
        self.assertEqual(start["clientMessageId"], key)
        self.assertTrue(all(call.kwargs == {"actor": "a" * 64} for call in pocket.call_args_list))

    def test_the_header_is_the_connector_and_only_with_the_bridge_key(self):
        sent = {}

        class Reply:
            status_code = 200

            def json(self):
                return {}

            def raise_for_status(self):
                pass

        class Client:
            def __init__(self, **_):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def request(self, method, url, headers=None, **_):
                sent.update(headers)
                return Reply()

        with patch("voice_writes.httpx2.Client", Client):
            self.targets.pocket("message", {"id": "s"}, actor="a" * 64)
            self.assertEqual(sent, {"Authorization": "Bearer " + "f" * 64, "X-Pocket-Voice-Actor": "a" * 64})
            sent.clear()
            self.targets.pocket("options")
            self.assertEqual(sent, {"Authorization": "Bearer " + "f" * 64})

    def test_the_worker_names_the_connector_and_keeps_pockets_reason(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner = "a" * 64
            queue = WriteQueue(Path(tmp) / "q.sqlite3", {action: {owner} for action in POCKET_ACTIONS})
            seen = []

            def dispatch(action, payload, request_id, actor):
                seen.append(actor)
                raise WriteRejected("The owner took this conversation back in Pocket Code.", {"code": "taken_back"})

            request = queue.submit(owner, "chat", POCKET_ACTIONS[1], {"id": "s", "text": "Continue."})["request_id"]
            self.assertTrue(WriteWorker(queue, dispatch).step())
            self.assertEqual(seen, [owner])
            self.assertEqual(queue.status(owner, "chat", request),
                             {"request_id": request, "state": "rejected",
                              "result": {"message": "The owner took this conversation back in Pocket Code.", "code": "taken_back"}})

    def test_the_control_block_says_only_what_pocket_said(self):
        with patch.object(self.targets, "pocket", return_value={"id": "x", "started_by_this_assistant": True, "may_continue": False,
                                                                "taken_back": True, "taken_back_at": "2026-12-10T15:00:00.000Z", "extra": "ignored"}):
            block = pocket_agent_sessions.control_block(self.targets, "a" * 64, str(uuid.uuid4()))
        self.assertEqual({k: block[k] for k in ("started_by_this_assistant", "may_continue", "taken_back", "taken_back_at")},
                         {"started_by_this_assistant": True, "may_continue": False, "taken_back": True, "taken_back_at": "2026-12-10T15:00:00.000Z"})
        self.assertNotIn("extra", block)
        with patch.object(self.targets, "pocket", side_effect=WriteRejected("Pocket conversation unavailable.")) as pocket:
            self.assertIsNone(pocket_agent_sessions.control_block(self.targets, "a" * 64, str(uuid.uuid4())))
            self.assertIsNone(pocket_agent_sessions.control_block(self.targets, "a" * 64, "a title, not an id"))
            self.assertEqual(pocket.call_count, 1, "a title is never sent to Pocket as an id")

    def test_the_control_block_passes_on_what_pocket_says_about_taking_over(self):
        def block(**told):
            base = {"id": "x", "started_by_this_assistant": False, "may_continue": False, "taken_back": False}
            with patch.object(self.targets, "pocket", return_value={**base, **told}):
                return pocket_agent_sessions.control_block(self.targets, "a" * 64, str(uuid.uuid4()))
        # an older Pocket, or the owner's switch off: nothing about taking over, read-only as before
        plain = block()
        self.assertNotIn("may_take_over", plain)
        self.assertNotIn("took_over", plain)
        self.assertIn("you did not start", plain["message"])
        # the owner lets the assistant take it over when asked
        free = block(may_take_over=True)
        self.assertIs(free["may_take_over"], True)
        self.assertIn("if the owner asks you", free["message"])
        # another assistant holds it
        held = block(may_take_over=False)
        self.assertIs(held["may_take_over"], False)
        self.assertIn("another assistant", held["message"])
        # taken over, and its own to continue
        mine = block(may_continue=True, took_over=True, may_take_over=False)
        self.assertEqual([mine["may_continue"], mine["took_over"]], [True, True])
        self.assertIn("took this conversation over", mine["message"])
        # taken back: again only when the owner asks again
        back = block(taken_back=True, may_take_over=True)
        self.assertIn("only if the owner asks", back["message"])
        self.assertIn("read-only to you from now on", block(taken_back=True)["message"])
        # just taken back (Pocket refuses for two minutes): read-only for now, and only on a new request after this
        just = block(taken_back=True, may_take_over=False)
        self.assertIn("for now", just["message"])
        self.assertNotIn("from now on", just["message"])
        # only a boolean from Pocket counts
        self.assertNotIn("may_take_over", block(may_take_over="true"))
        self.assertIn("Never take a conversation over on your own initiative", pocket_agent_sessions.INSTRUCTIONS)


if __name__ == "__main__":
    unittest.main()
