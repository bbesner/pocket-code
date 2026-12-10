"""Supervision and complete-output reads through the bridge, against a real Pocket server.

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
from urllib.parse import quote
from unittest.mock import patch

import httpx2

import pilot
import pocket_supervision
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
class SupervisionWireTest(unittest.TestCase):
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
            "POCKET_VOICE_SUPERVISION": "replies", "POCKET_VOICE_SUPERVISORS": json.dumps({DOT: "Dot"}),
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
        stack.enter_context(patch.dict(os.environ, {"VOICE_SUPERVISION": "1", "VOICE_POCKET_OUTPUT": "1"}))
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

    def status(self, session, identity="claude"):
        return self.ok("pocket_session_status", {"query": session}, identity)

    def terms(self, **over):
        return {"goal": "Ship the fix", "finish_line": "PR merged", "evidence": "CI green on main",
                "permitted_decisions": ["Merge it"], "idle_text": "Continue.", "model": MODEL, "effort": EFFORT, **over}

    # ---- the whole path
    def test_begin_owner_allow_fenced_writes_take_back_and_output(self):
        tools = {t["name"]: t for t in self.rpc("tools/list", identity="claude").json()["result"]["tools"]}
        for name in ("supervise_pocket_session", "read_pocket_session_output", "pocket_session_status"):
            self.assertIn(name, tools)
        self.assertTrue(tools["read_pocket_session_output"]["annotations"]["readOnlyHint"])
        self.assertFalse(tools["supervise_pocket_session"]["annotations"]["readOnlyHint"])
        for name in ("send_pocket_message", "answer_pocket_question"):
            self.assertIn("supervision", tools[name]["inputSchema"]["properties"])
            self.assertNotIn("supervision", tools[name]["inputSchema"].get("required", []))

        # The connector starts a conversation that stops on a question, through the ordinary queued write.
        question = "__CXREQ__ " + json.dumps({"method": "item/tool/requestUserInput", "params": {"questions": [
            {"id": "q", "question": "What now?", "options": [{"label": "Merge it", "description": ""}, {"label": "Wait", "description": ""}]}]}})
        start = self.ok("start_pocket_session", {"workspace": "test", "provider": "codex", "model": MODEL, "effort": EFFORT, "briefing": question})
        self.deliver()
        started = self.ok("voice_write_status", {"request_id": start["request_id"]})
        self.assertEqual(started["state"], "done", started)
        session = started["result"]["id"]
        request = self.until(lambda: (self.owner("/cli/session/" + session).get("questions") or [{}])[0].get("id"), "the question")

        # A connection that is not enrolled for Pocket actions cannot ask; a start that is not this conversation's cannot bind.
        self.assertTrue(self.call("supervise_pocket_session", {"action": "begin", "session_id": session, "request_key": "k" * 16, **self.terms()}, "owner")["isError"])
        other = self.ok("supervise_pocket_session", {"action": "begin", "session_id": str(uuid.uuid4()), "request_key": "k" * 16,
                                                     "start_request_id": start["request_id"], **self.terms()})
        self.assertEqual([other["status"], other["code"], other["owner_in_control"]], ["refused", "bind_failed", True])
        unknown = self.ok("supervise_pocket_session", {"action": "begin", "session_id": str(uuid.uuid4()), "request_key": "k" * 16, **self.terms()})
        self.assertEqual([unknown["status"], unknown["code"], unknown["message"]], ["refused", "unavailable", "Pocket conversation unavailable."])

        # begin: pending until the owner allows it; a retry with the same key is the same request.
        key = "release-2-4-1-first"
        asked = self.ok("supervise_pocket_session", {"action": "begin", "session_id": session, "request_key": key,
                                                     "start_request_id": start["request_id"], **self.terms()})
        self.assertEqual([asked["status"], asked["owner_in_control"]], ["pending", True], asked)
        self.assertEqual(asked["link"], "https://pocket.example.org/#/chat/" + quote(session, safe=""))
        again = self.ok("supervise_pocket_session", {"action": "begin", "session_id": session, "request_key": key,
                                                     "start_request_id": start["request_id"], **self.terms()})
        self.assertEqual(again["delegation_id"], asked["delegation_id"])
        grant = asked["delegation_id"]

        # Status is additive: the broker is down in this fixture, so only the supervision block comes back.
        block = self.status(session)["supervision"]
        self.assertEqual(block["status"], "pending")
        self.assertNotIn("fence", block)
        self.assertNotIn("supervision", self.ok("pocket_voice_options", {}))
        self.assertTrue(self.call("pocket_session_status", {"query": session}, "owner")["isError"], "another connector sees no grant")

        # A scheduled run (or anyone) writing before the owner's Allow: refused, and the agent hears nothing.
        early = self.ok("answer_pocket_question", {"session_id": session, "question_request_id": request, "answers": {"q": ["Merge it"]},
                                                   "supervision": {"delegation": grant, "version": asked["ownership_version"]}})
        self.deliver()
        refused = self.ok("voice_write_status", {"request_id": early["request_id"]})
        self.assertEqual([refused["state"], refused["result"]["code"]], ["rejected", "supervision_ended"], refused)
        self.assertEqual(self.lines("calls.cxapprovals"), [])

        # Only the signed-in owner, in Pocket, starts it.
        self.owner(f"/session/{session}/supervision/{grant}/decision", {"decision": "allow"})
        block = self.status(session)["supervision"]
        self.assertEqual([block["status"], block["owner_in_control"]], ["active", False])
        asking = block["question_requests"][0]
        self.assertEqual([asking["request_id"], asking["actionable"], asking["questions"][0]["permitted"]], [request, True, ["Merge it"]])
        self.assertEqual(block["fence"]["delegation"], grant)
        self.assertEqual(set(block["flags"]), {"incomplete", "sensitive", "owner_only", "interrupted"})

        # An option that was not delegated is refused; the permitted one is answered once.
        wrong = self.ok("answer_pocket_question", {"session_id": session, "question_request_id": request, "answers": {"q": ["Wait"]}, "supervision": block["fence"]})
        self.deliver()
        self.assertEqual(self.ok("voice_write_status", {"request_id": wrong["request_id"]})["result"]["code"], "not_delegated")
        answer = {"session_id": session, "question_request_id": request, "answers": {"q": ["Merge it"]}, "supervision": block["fence"]}
        sent = self.ok("answer_pocket_question", answer)
        self.deliver()
        self.assertEqual(self.ok("voice_write_status", {"request_id": sent["request_id"]})["state"], "done")
        self.assertEqual(self.ok("answer_pocket_question", answer)["request_id"], sent["request_id"], "an identical retry is the same request")
        self.until(lambda: self.idle(session), "the reply to finish")
        self.assertEqual(len(self.lines("calls.cxapprovals")), 1, "the agent heard one answer")

        # Idle: the exact idle text, against the revision that was read. Anything else is refused.
        block = self.status(session)["supervision"]
        self.assertEqual([block["idle"]["may_continue"], block["idle"]["text"]], [True, "Continue."], block)
        prompts = len(self.lines("calls.codex"))
        off_script = self.ok("send_pocket_message", {"session_id": session, "message": "Deploy to production", "model": MODEL, "effort": EFFORT, "supervision": block["fence"]})
        self.deliver()
        self.assertEqual(self.ok("voice_write_status", {"request_id": off_script["request_id"]})["result"]["code"], "not_delegated")
        go = self.ok("send_pocket_message", {"session_id": session, "message": "Continue.", "model": MODEL, "effort": EFFORT, "supervision": block["fence"]})
        self.deliver()
        self.assertEqual(self.ok("voice_write_status", {"request_id": go["request_id"]})["state"], "done")
        self.until(lambda: len(self.lines("calls.codex")) == prompts + 1 and self.idle(session), "the supervised reply")
        stale = self.ok("send_pocket_message", {"session_id": session, "message": "Continue.", "model": MODEL, "effort": EFFORT,
                                                "supervision": {**block["fence"], "revision": "0" * 16}})
        self.deliver()
        self.assertIn(self.ok("voice_write_status", {"request_id": stale["request_id"]})["result"]["code"], ("stale", "already_answered"))
        self.assertEqual(len(self.lines("calls.codex")), prompts + 1)
        # A write with no fence into a supervised conversation is refused too.
        plain = self.ok("send_pocket_message", {"session_id": session, "message": "By voice", "model": MODEL, "effort": EFFORT})
        self.deliver()
        self.assertEqual(self.ok("voice_write_status", {"request_id": plain["request_id"]})["result"]["code"], "supervised")

        # The owner takes it back: a supervised write already queued never reaches the agent.
        fresh = self.status(session)["supervision"]
        queued = self.ok("send_pocket_message", {"session_id": session, "message": "Continue.", "model": MODEL, "effort": EFFORT, "supervision": fresh["fence"]})
        self.assertEqual(self.owner(f"/session/{session}/supervision/take-back", {})["took"], True)
        self.deliver()
        late = self.ok("voice_write_status", {"request_id": queued["request_id"]})
        self.assertEqual([late["state"], late["result"]["code"]], ["rejected", "supervision_ended"], late)
        self.assertEqual(len(self.lines("calls.codex")), prompts + 1, "nothing reached the agent after take-back")
        ended = self.status(session)["supervision"]
        self.assertEqual([ended["status"], ended["ended"]["reason"], ended["owner_in_control"]], ["ended", "taken_back", True])
        self.assertNotIn("fence", ended)
        # The same request key never revives it; a new one is a new request the owner must allow again.
        same = self.ok("supervise_pocket_session", {"action": "begin", "session_id": session, "request_key": key,
                                                    "start_request_id": start["request_id"], **self.terms()})
        self.assertNotEqual(same.get("status"), "active")
        done = self.ok("supervise_pocket_session", {"action": "end", "session_id": session, "delegation_id": grant, "end_reason": "withdrawn"})
        self.assertEqual(done["status"], "ended")

    def test_complete_output_reads_whole_replies_and_refuses_alike(self):
        session = str(uuid.uuid4())
        long_reply = "é☕" * 30000  # well over one 32 KiB page
        claude_transcript(self.pocket_dir / "sessions", session, str(REPO),
                          [("What is the plan?", PLAN), ("Write it long", long_reply)])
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
        # One refusal for a stranger, an unknown id, and a grant that does not exist.
        refusals = [self.call("read_pocket_session_output", {"session_id": session}, "owner"),
                    self.call("read_pocket_session_output", {"session_id": str(uuid.uuid4())}),
                    self.call("read_pocket_session_output", {"session_id": session, "delegation_id": str(uuid.uuid4())})]
        self.assertTrue(all(r["isError"] for r in refusals))
        self.assertEqual(len({r["content"][0]["text"] for r in refusals}), 1, refusals)
        bad = self.call("read_pocket_session_output", {"session_id": session, "cursor": "not-a-cursor"})
        self.assertTrue(bad["isError"])
        self.assertIn("Start again without a cursor", bad["content"][0]["text"])
        self.assertTrue(self.call("read_pocket_session_output", {"session_id": "a title, not an id"})["isError"])
        self.assertIsNone(self.writes.claim(), "reading queued nothing")

        # A supervisor's poll names its grant: readable only while that grant is active.
        asked = self.ok("supervise_pocket_session", {"action": "begin", "session_id": session, "request_key": "read-only-grant-1",
                                                     "goal": "Read the plan", "finish_line": "Plan read", "evidence": "The plan text"})
        grant = asked["delegation_id"]
        held = {"session_id": session, "delegation_id": grant, "mode": "history", "limit": 2}
        self.assertTrue(self.call("read_pocket_session_output", held)["isError"], "pending is not active")
        self.owner(f"/session/{session}/supervision/{grant}/decision", {"decision": "allow"})
        self.assertEqual(self.ok("read_pocket_session_output", held)["items"][1]["text"], PLAN)
        self.owner(f"/session/{session}/supervision/take-back", {})
        after = self.call("read_pocket_session_output", held)
        self.assertTrue(after["isError"])
        self.assertEqual(after["content"][0]["text"], refusals[0]["content"][0]["text"], "the same refusal as any other")


class SupervisionSettingTest(unittest.TestCase):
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
            return {tool.name: tool for tool in asyncio.run(server.list_tools())}

    def test_off_unless_enabled(self):
        for settings in ({}, {"VOICE_SUPERVISION": "0", "VOICE_POCKET_OUTPUT": "0"}):
            tools = self.build(settings)
            self.assertNotIn("supervise_pocket_session", tools)
            self.assertNotIn("read_pocket_session_output", tools)
        self.assertIn("supervise_pocket_session", self.build({"VOICE_SUPERVISION": "1"}))
        only_output = self.build({"VOICE_POCKET_OUTPUT": "1"})
        self.assertIn("read_pocket_session_output", only_output)
        self.assertNotIn("supervise_pocket_session", only_output)

    def test_invalid_or_incomplete_settings_fail_at_startup(self):
        for name in ("VOICE_SUPERVISION", "VOICE_POCKET_OUTPUT"):
            for value in ("yes", "true", " 1"):
                with self.assertRaisesRegex(ValueError, "must be 0 or 1"):
                    self.build({name: value})
        with self.assertRaisesRegex(ValueError, "VOICE_POCKET_WRITE_CONNECTORS"):
            self.build({"VOICE_SUPERVISION": "1"}, writes=False)
        with self.assertRaisesRegex(ValueError, "Pocket voice key"):
            self.build({"VOICE_POCKET_OUTPUT": "1"}, writes=False)


class FencedDispatchTest(unittest.TestCase):
    def setUp(self):
        self.targets = WriteTargets("http://127.0.0.1:3610", "f" * 64, None, "https://pocket.example.org")
        self.request = uuid.uuid4().hex
        self.fence = {"delegation": str(uuid.uuid4()), "version": 7, "revision": "abc", "decision_at": 1700}

    def test_the_actor_and_the_fence_reach_pocket(self):
        with patch.object(self.targets, "pocket", return_value={}) as pocket:
            self.targets.dispatch(POCKET_ACTIONS[1], {"id": "s", "text": "Continue.", "supervision": dict(self.fence)}, self.request, "a" * 64)
            self.targets.dispatch(POCKET_ACTIONS[2], {"id": "s", "request": "q", "answers": {}, "supervision": dict(self.fence)}, self.request, "a" * 64)
        action = str(uuid.UUID(self.request))
        message, answer = (call.args[1] for call in pocket.call_args_list)
        self.assertEqual(message["supervision"], {"delegation": self.fence["delegation"], "version": 7, "action": action, "revision": "abc", "decisionAt": 1700})
        self.assertEqual(answer["supervision"], {"delegation": self.fence["delegation"], "version": 7, "action": action})
        self.assertTrue(all(call.kwargs == {"actor": "a" * 64} for call in pocket.call_args_list))

    def test_the_worker_names_the_connector_and_keeps_pockets_reason(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner = "a" * 64
            queue = WriteQueue(Path(tmp) / "q.sqlite3", {action: {owner} for action in POCKET_ACTIONS})
            seen = []

            def dispatch(action, payload, request_id, actor):
                seen.append(actor)
                raise WriteRejected("The owner took this conversation back.", {"code": "supervision_ended"})

            request = queue.submit(owner, "chat", POCKET_ACTIONS[1], {"id": "s", "text": "Continue."})["request_id"]
            self.assertTrue(WriteWorker(queue, dispatch).step())
            self.assertEqual(seen, [owner])
            self.assertEqual(queue.status(owner, "chat", request),
                             {"request_id": request, "state": "rejected",
                              "result": {"message": "The owner took this conversation back.", "code": "supervision_ended"}})

    def test_a_refusal_keeps_the_owner_in_control_and_pins_the_link(self):
        refused = pocket_supervision.refusal(WriteRejected("no", {"code": "owner_in_control", "link": "https://evil.example/#/chat/x"}), self.targets, "abc")
        self.assertEqual(refused, {"status": "refused", "code": "owner_in_control", "message": "no", "owner_in_control": True,
                                   "link": "https://pocket.example.org/#/chat/abc"})


if __name__ == "__main__":
    unittest.main()
