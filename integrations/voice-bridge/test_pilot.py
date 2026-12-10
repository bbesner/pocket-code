"""Exercise the HTTP MCP entry point. Only Google's identity and the fixture vault are simulated."""

import asyncio
import base64
import hashlib
import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import httpx2
import uvicorn
from fastmcp.server.auth.auth import AccessToken
from fastmcp.server.auth.oauth_proxy.models import JTIMapping, UpstreamTokenSet
from fastmcp.server.auth.providers.google import GoogleTokenVerifier

import pilot
from voice_tools import connector_principal
from voice_writes import MEMSTEM_ACTION, POCKET_ACTIONS, WriteQueue, WriteTargets

OWNER = "owner@example.org"


class SearchFixture(BaseHTTPRequestHandler):
    calls = []

    def do_POST(self):
        params = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.calls.append((self.path, params))
        if params["query"] == "offline":
            self.send_error(503)
            return
        payload = [] if params["query"] == "no results" else [{
            "id": "5d0c3c2e-4f1a-4d5e-9a8b-0c1d2e3f4a5b", "type": "memory",
            "title": "Recorded decision", "snippet": "The pilot uses read-only search.",
            "path": "/private/source", "frontmatter": {"internal": "private"}
        }]
        if params["query"] == "prior decision":
            payload[0].update(type="distillation", id="be45640e-d628-44df-bad6-47d6cf86109a")
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(payload).encode())

    def do_GET(self):
        self.calls.append((self.path, None))
        if self.path !="/memory/be45640e-d628-44df-bad6-47d6cf86109a":
            self.send_error(404)
            return
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({"id": "be45640e-d628-44df-bad6-47d6cf86109a", "type": "distillation",
                                     "body": "## Summary\n\nReal decision text.\n## Work log\nOther details."}).encode())

    def log_message(self, *args):
        pass


async def upstream_identity(_provider, token):
    # Google's verifier returns the same user subject for both connectors.
    subject = "other-google-user" if token == "other" else "shared-google-subject"
    scopes = ["openid", "https://www.googleapis.com/auth/userinfo.email"]
    return AccessToken(token=token, client_id=subject, scopes=scopes, subject=subject,
                       claims={"email": OWNER if token != "other" else "other@example.org",
                               "email_verified": token != "unverified"})


async def proxy_tokens(auth):
    tokens = {}
    now = time.time()
    scopes = ["openid", "https://www.googleapis.com/auth/userinfo.email"]
    for label, connector in (
        ("owner", "chatgpt-install"),
        ("claude", "claude-install"),
        ("other-connector", "unapproved-install"),
        ("other", "chatgpt-install"),
        ("unverified", "chatgpt-install"),
    ):
        upstream = UpstreamTokenSet(
            upstream_token_id=label, access_token=label, refresh_token=None,
            refresh_token_expires_at=None, expires_at=now + 600, token_type="Bearer",
            scope=" ".join(scopes), client_id=connector, created_at=now,
        )
        await auth._upstream_token_store.put(key=label, value=upstream)
        await auth._jti_mapping_store.put(
            key=label, value=JTIMapping(jti=label, upstream_token_id=label, created_at=now)
        )
        tokens[label] = auth.jwt_issuer.issue_access_token(
            client_id=connector, scopes=scopes, jti=label, expires_in=600
        )
    return tokens


class PilotWireTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        stack = ExitStack()
        cls.addClassCleanup(stack.close)
        tmp = stack.enter_context(tempfile.TemporaryDirectory())
        sources = getattr(cls, "journal_sources", {})
        if sources:
            stack.enter_context(patch.dict(os.environ, {
                "VOICE_JOURNAL_SOURCES": json.dumps(sources),
                "VOICE_JOURNAL_SOCKET": "/nonexistent/test-journal.sock",
            }))
        if getattr(cls, "enable_writes", False):
            chatgpt = connector_principal("chatgpt-install", OWNER)
            claude = connector_principal("claude-install", OWNER)
            grants = {action: frozenset({claude}) for action in POCKET_ACTIONS}
            grants[MEMSTEM_ACTION] = frozenset({chatgpt})
            cls.writes = WriteQueue(Path(tmp) / "test-writes.sqlite3", grants)
            targets = WriteTargets(None, None, None, None)
            if build_targets := getattr(cls, "build_targets", None):
                targets = build_targets(stack)
            stack.enter_context(patch("pilot.configured_writes", return_value=(cls.writes, targets, None)))
        stack.enter_context(patch.dict(os.environ, {
            "VOICE_OWNER_EMAIL": OWNER,
            "VOICE_STATUS_SOCKET": "/nonexistent/test-pocket.sock",
            "VOICE_ACTIVITY_SOCKET": "/nonexistent/test-activity.sock",
            "VOICE_PUBLIC_ORIGIN": "https://pilot.example.org",
            "VOICE_GOOGLE_CLIENT_ID": "fixture-client",
            "VOICE_GOOGLE_CLIENT_SECRET": "local-test-fixture-only",
            "XDG_STATE_HOME": tmp,
        }))
        from fastmcp import settings
        stack.enter_context(patch.object(settings, "home", Path(tmp)))
        search = ThreadingHTTPServer(("127.0.0.1", 0), SearchFixture)
        threading.Thread(target=search.serve_forever, daemon=True).start()
        stack.callback(search.server_close)
        stack.callback(search.shutdown)
        cls.fixture_url = f"http://127.0.0.1:{search.server_port}"
        stack.enter_context(patch.dict(os.environ, {"VOICE_MEMSTEM_ORIGIN": cls.fixture_url}))
        stack.enter_context(patch.object(GoogleTokenVerifier, "verify_token", upstream_identity))
        with patch("pilot.make_server", wraps=pilot.make_server) as factory:
            app = pilot.make_app()
        cls.tokens = asyncio.run(proxy_tokens(factory.call_args.args[0]))
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        stack.callback(sock.close)
        cls.url = f"http://127.0.0.1:{sock.getsockname()[1]}"
        server = uvicorn.Server(uvicorn.Config(app, log_level="critical", access_log=False))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        stack.callback(thread.join, 5)
        stack.callback(setattr, server, "should_exit", True)
        for _ in range(200):
            if server.started:
                break
            time.sleep(.02)
        else:
            raise RuntimeError("Test MCP listener did not start")
        cls.http = stack.enter_context(httpx2.Client(base_url=cls.url, trust_env=False, timeout=60))

    def rpc(self, method, params=None, identity="owner"):
        headers = {"Accept": "application/json, text/event-stream"}
        if identity:
            headers["Authorization"] = "Bearer " + self.tokens.get(identity, identity)
        return self.http.post("/mcp", headers=headers, json={
            "jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}})

    def lookup(self, query):
        return self.rpc("tools/call", {"name": "search_memstem",
                                      "arguments": {"query": query}}).json()["result"]

    def test_discovery_and_access(self):
        resource = self.http.get("/.well-known/oauth-protected-resource/mcp").json()
        self.assertEqual(resource["resource"], "https://pilot.example.org/mcp")
        discovery = self.http.get("/.well-known/oauth-authorization-server").json()
        self.assertIn("S256", discovery["code_challenge_methods_supported"])
        calls_before = len(SearchFixture.calls)
        for identity in [None, "unknown", "other", "unverified"]:
            self.assertEqual(self.rpc("tools/call", {"name": "search_memstem",
                "arguments": {"query": "secret"}}, identity).status_code, 401)
        self.assertEqual(len(SearchFixture.calls), calls_before)
        init = self.rpc("initialize", {"protocolVersion":"2025-03-26", "capabilities":{},
                         "clientInfo":{"name":"voice-test","version":"1"}}).json()
        self.assertEqual(init["result"]["serverInfo"]["name"], "Pocket Voice Bridge")
        tools = self.rpc("tools/list").json()["result"]["tools"]
        self.assertEqual({tool["name"] for tool in tools}, {
            "search_memstem", "memstem_activity", "pocket_session_status", "pocket_voice_options",
        })
        self.assertTrue(all(tool["annotations"]["readOnlyHint"] for tool in tools))
        for identity in [None, "unknown", "other", "unverified"]:
            self.assertEqual(self.rpc("tools/call", {"name": "pocket_session_status",
                "arguments": {}}, identity).status_code, 401)

    def register_client(self, redirect):
        return self.http.post("/register", json={
            "client_name": "Voice pilot test", "redirect_uris": [redirect],
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
        })

    def test_dynamic_registration_and_consent(self):
        for redirect in (
            "https://chatgpt.com/connector_platform_oauth_redirect",
            "https://chatgpt.com/connector/oauth/pilot-test",
            "https://claude.ai/api/mcp/auth_callback",
        ):
            with self.subTest(redirect=redirect):
                self.check_registration_and_consent(redirect)

    def test_unapproved_claude_redirects_are_refused(self):
        for redirect in (
            "https://claude.ai/api/mcp/other",
            "https://claude.example.org/api/mcp/auth_callback",
        ):
            with self.subTest(redirect=redirect):
                response = self.register_client(redirect)
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.json()["error"], "invalid_redirect_uri")

    def check_registration_and_consent(self, redirect):
        response = self.register_client(redirect)
        self.assertEqual(response.status_code, 201, response.text[:80])
        challenge = base64.urlsafe_b64encode(hashlib.sha256(b"a" * 48).digest()).rstrip(b"=").decode()
        consent = self.http.get("/authorize", params={
            "client_id": response.json()["client_id"], "redirect_uri": redirect,
            "response_type": "code", "code_challenge": challenge,
            "code_challenge_method": "S256", "state": "fixture",
            "resource": "https://pilot.example.org/mcp",
            "scope": "openid https://www.googleapis.com/auth/userinfo.email",
        })
        self.assertIn(consent.status_code, (302, 303, 307))
        self.assertIn("/consent", consent.headers["location"])

    def test_pocket_unavailable(self):
        with patch.dict(os.environ, {"VOICE_STATUS_SOCKET": "/nonexistent/pocket.sock"}):
            result = self.rpc("tools/call", {"name": "pocket_session_status", "arguments": {}}).json()["result"]
        self.assertTrue(result["isError"])

    def test_activity_read_is_owner_scoped_and_has_a_receipt(self):
        params = {"name": "memstem_activity", "arguments": {"day": "yesterday", "topic": "bridge"}}
        record = {"date": "2026-12-05", "results": [{"title": "A dated work item"}]}
        with patch("pilot.read_broker", return_value=record) as broker:
            self.assertEqual(self.rpc("tools/call", params, identity="other").status_code, 401)
            broker.assert_not_called()
            result = self.rpc("tools/call", params, identity="claude").json()["result"]["structuredContent"]
            self.assertEqual(broker.call_args.args[1], params["arguments"])
            self.assertEqual(result["date"], "2026-12-05")
            self.assertEqual(pilot.verify_receipt(pilot.receipt_file(), result["receipt"])[1], 1)
        with patch.dict(os.environ, {"VOICE_ACTIVITY_SOCKET": "/nonexistent/voice-activity.sock"}):
            result = self.rpc("tools/call", params).json()["result"]
            self.assertTrue(result["isError"])
            self.assertIn("unavailable", result["content"][0]["text"])

    def test_lookup_and_receipt(self):
        first = self.lookup("decision")["structuredContent"]
        second = self.lookup("no results")["structuredContent"]
        self.assertEqual(SearchFixture.calls[-2], ("/search", {"query":"decision","limit":3}))
        self.assertEqual(first["results"], [{"title": "Recorded decision",
                                            "excerpt": "The pilot uses read-only search.",
                                            "record_id": "5d0c3c2e-4f1a-4d5e-9a8b-0c1d2e3f4a5b",
                                            "type": "memory", "match_anchor": None, "source": None}])
        self.assertEqual(second["results"], [])
        self.assertNotEqual(first["receipt"], second["receipt"])
        for result in [first, second]:
            code = result["receipt"]
            self.assertRegex(code, r"^[0-9]{6}$")
            self.assertEqual(pilot.verify_receipt(pilot.receipt_file(), code)[1], len(result["results"]))

    def test_receipt_survives_process_exit_and_expires(self):
        code = self.lookup("decision")["structuredContent"]["receipt"]
        command = [sys.executable, "pilot.py", "verify", code]
        result = subprocess.run(command, capture_output=True, text=True, check=True)
        self.assertIn(code, result.stdout)
        with sqlite3.connect(pilot.receipt_file()) as db:
            db.execute("UPDATE receipts SET created = unixepoch() - 86401 WHERE code = ?", (code,))
        expired = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(expired.returncode, 1)

    def test_distilled_decision(self):
        before = len(SearchFixture.calls)
        result = self.lookup("prior decision")["structuredContent"]
        # Record reads are off here, so a distillation still shows its whole Summary section.
        self.assertEqual(result["results"][0]["excerpt"], "Real decision text.")
        self.assertEqual([path for path, _ in SearchFixture.calls[before:]],
                         ["/search", "/memory/be45640e-d628-44df-bad6-47d6cf86109a"])

    def test_failures(self):
        before = len(SearchFixture.calls)
        for query in ["   ", "x" * 501]:
            self.assertTrue(self.lookup(query)["isError"])
        self.assertEqual(len(SearchFixture.calls), before)
        failed = self.lookup("offline")
        self.assertTrue(failed["isError"])
        self.assertNotIn("receipt", failed.get("structuredContent") or {})


    def test_pocket_only_has_no_memory_tools(self):
        from fastmcp.server.auth import StaticTokenVerifier

        auth = StaticTokenVerifier(tokens={})
        settings = {"VOICE_STATUS_SOCKET": "/run/fixture.sock"}
        with patch.dict(os.environ, settings, clear=True):
            server = pilot.make_server(auth, pilot.receipt_file(),
                                       pilot.configured_writes(pilot.receipt_file().parent))
        tools = asyncio.run(server.list_tools())
        self.assertEqual({tool.name for tool in tools}, {"pocket_session_status", "pocket_voice_options"})


class ProjectReadWireTest(unittest.TestCase):
    enable_writes = True
    # Journaling stays on to prove project reads take no checkpoint.
    journal_sources = {connector_principal("claude-install", OWNER): "Claude"}
    setUpClass = classmethod(PilotWireTest.setUpClass.__func__)
    rpc = PilotWireTest.rpc

    @classmethod
    def build_targets(cls, stack):
        stack.enter_context(patch.dict(os.environ, {"VOICE_PROJECT_READS": "1"}))
        upstream = ThreadingHTTPServer(("127.0.0.1", 0), ProjectReadFixture)
        threading.Thread(target=upstream.serve_forever, daemon=True).start()
        stack.callback(upstream.server_close)
        stack.callback(upstream.shutdown)
        return WriteTargets(f"http://127.0.0.1:{upstream.server_port}", "f" * 64, None,
                            "https://pocket.example.org")

    def call(self, name, arguments, identity="claude"):
        return self.rpc("tools/call", {"name": name, "arguments": arguments}, identity)

    def test_enrolled_reads_discovery_pagination_and_no_side_effects(self):
        definitions = {t["name"]: t for t in self.rpc("tools/list").json()["result"]["tools"]}
        names = ("list_pocket_projects", "get_pocket_project")
        for name in names:
            self.assertTrue(definitions[name]["annotations"]["readOnlyHint"])
            self.assertNotIn("journal", definitions[name]["inputSchema"]["properties"])
        self.assertIn("journal", definitions["pocket_session_status"]["inputSchema"]["properties"])

        args = {"query": "Example Project"}
        self.assertEqual(self.call(names[0], args, "").status_code, 401)
        self.assertEqual(self.call(names[0], args, "other").status_code, 401)
        # Signed in, but not enrolled for Pocket actions.
        for identity in ("owner", "other-connector"):
            self.assertTrue(self.call(names[0], args, identity).json()["result"]["isError"])
        self.assertTrue(self.call(names[1], {"project_id": "missing"}).json()["result"]["isError"])
        self.assertTrue(self.call(names[0], {"limit": 21}).json()["result"]["isError"])

        result = self.call(names[0], args).json()["result"]["structuredContent"]
        self.assertEqual(result["total"], 1)
        project = result["items"][0]
        self.assertEqual(project["id"], "example-project")
        self.assertEqual(project["link"], "https://pocket.example.org/#/projects/example-project")
        params = {"project_id": project["id"], "limit": 1}
        card = self.call(names[1], params).json()["result"]["structuredContent"]
        self.assertEqual(card["project"]["waiting_for"], "Owner review")
        self.assertTrue(card["sessions"]["items"][0]["link"].startswith("https://pocket.example.org/#/chat/"))
        self.assertIsNone(card["sessions"]["items"][1]["link"])
        page = self.call(names[1], {**params, "section": "steps",
                                    "offset": card["steps"]["next_offset"]}).json()["result"]["structuredContent"]
        self.assertEqual(page["steps"]["items"], [{"id": "b", "text": "Ship", "passes_when": "", "done": False}])
        self.assertIsNone(page["steps"]["next_offset"])
        self.assertIsNone(self.writes.claim())


class ProjectReadSettingTest(unittest.TestCase):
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
            return {tool.name for tool in asyncio.run(server.list_tools())}

    def test_off_unless_enabled(self):
        for settings in ({}, {"VOICE_PROJECT_READS": "0"}):
            self.assertNotIn("list_pocket_projects", self.build(settings))
        self.assertTrue({"list_pocket_projects", "get_pocket_project"} <= self.build({"VOICE_PROJECT_READS": "1"}))

    def test_invalid_or_incomplete_settings_fail_at_startup(self):
        for value in ("yes", "true", " 1"):
            with self.assertRaisesRegex(ValueError, "must be 0 or 1"):
                self.build({"VOICE_PROJECT_READS": value})
        with self.assertRaisesRegex(ValueError, "VOICE_POCKET_WRITE_CONNECTORS"):
            self.build({"VOICE_PROJECT_READS": "1"}, writes=False)


class ProjectReadFixture(BaseHTTPRequestHandler):
    def do_GET(self):
        from urllib.parse import parse_qs, urlsplit

        url = urlsplit(self.path)
        params = parse_qs(url.query)
        project = {"id": "example-project", "waiting_for": "Owner review", "link": "/#/projects/example-project"}
        value = {"error": "Project is unavailable."}
        if self.headers.get("Authorization") != "Bearer " + "f" * 64:
            pass
        elif url.path == "/api/voice/projects" and params.get("query") == ["Example Project"]:
            value = {"items": [project], "total": 1, "next_offset": None}
        elif url.path == "/api/voice/project-card" and params.get("id") == ["example-project"]:
            if params.get("section") == ["overview"] and params.get("limit") == ["1"]:
                value = {"project": project, "steps": {"items": [], "next_offset": 1},
                         "sessions": {"items": [{"link": "/#/chat/cx:fixture"},
                                                {"link": "https://elsewhere.example/#/chat/x"}]}}
            elif params.get("section") == ["steps"] and params.get("offset") == ["1"]:
                value = {"steps": {"items": [{"id": "b", "text": "Ship", "passes_when": "", "done": False}],
                                   "next_offset": None}, "project": project}
        self.send_response(404 if "error" in value else 200)
        self.end_headers()
        self.wfile.write(json.dumps(value).encode())

    def log_message(self, *args):
        pass


class WriteWireTest(unittest.TestCase):
    enable_writes = True
    setUpClass = classmethod(PilotWireTest.setUpClass.__func__)
    rpc = PilotWireTest.rpc

    def setUp(self):
        with self.writes.transaction() as db:
            db.execute("DELETE FROM requests")

    def call(self, name, arguments, chat=None, identity="owner"):
        params = {"name": name, "arguments": arguments}
        if chat is not None:
            params["_meta"] = {"openai/session": chat}
        response = self.rpc("tools/call", params, identity)
        if response.status_code != 200:
            return response.status_code
        result = response.json()["result"]
        return result["structuredContent"] if not result.get("isError") else result

    def test_scopes_are_bound_to_the_verified_connector_and_chat(self):
        args = {"title": "Fixture summary", "summary": "This is a simulated write."}
        for identity in ("other", "unverified"):
            self.assertEqual(self.call("save_memstem_summary", args, "chat-a", identity), 401)
        for identity in ("claude", "other-connector"):
            self.assertTrue(self.call("save_memstem_summary", args, "chat-a", identity)["isError"])
        submitted = self.call("save_memstem_summary", args, "chat-a")
        self.assertEqual(submitted["state"], "queued")
        receipt = {"request_id": submitted["request_id"]}
        self.assertEqual(self.call("voice_write_status", receipt, "chat-a")["state"], "queued")
        self.assertEqual(self.call("voice_write_status", receipt, "chat-b")["state"], "not_found")
        self.assertEqual(self.call("voice_write_status", receipt, "chat-a", "claude")["state"], "not_found")
        self.assertEqual(self.call("save_memstem_summary", args, "chat-a"), submitted)

        launch = {"workspace": "test", "provider": "codex", "model": "example-model",
                  "effort": "high", "briefing": "Run the unit tests."}
        self.assertTrue(self.call("start_pocket_session", launch)["isError"])
        self.assertEqual(self.call("start_pocket_session", launch, identity="claude")["state"], "queued")
        del launch["effort"]
        self.assertTrue(self.call("start_pocket_session", launch, identity="claude")["isError"])

    def test_enrollment_reports_the_matching_capabilities(self):
        for label, client_id, pocket, memory in (
            ("owner", "chatgpt-install", False, True),
            ("claude", "claude-install", True, False),
            ("other-connector", "unapproved-install", False, False),
        ):
            options = self.call("pocket_voice_options", {}, identity=label)
            self.assertEqual(options["connector_fingerprint"], connector_principal(client_id, OWNER))
            self.assertEqual(options["pocket_actions_enabled"], pocket)
            self.assertEqual(options["memstem_save_enabled"], memory)
            self.assertEqual(options["pocket_session_access"], "review")

    def test_full_access_opt_in_marks_new_turns_but_not_memory_saves(self):
        launch = {"workspace": "test", "provider": "codex", "model": "example-model",
                  "effort": "high", "briefing": "Run the unit tests."}
        memory = {"title": "Fixture summary", "summary": "This is a simulated write."}
        with patch.object(self.writes, "full_access", True):
            self.assertEqual(self.call("start_pocket_session", launch, identity="claude")["state"], "queued")
            self.assertEqual(self.call("save_memstem_summary", memory)["state"], "queued")
        with self.writes.transaction() as db:
            rows = {row["action"]: json.loads(row["payload"])
                    for row in db.execute("SELECT action, payload FROM requests")}
        self.assertIs(rows["start_pocket_session"]["full_access"], True)
        self.assertNotIn("full_access", rows["save_memstem_summary"])


if __name__ == "__main__":
    unittest.main()
