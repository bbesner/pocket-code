// Server-level integration of the ACP engine: boots the real server.mjs with the engine enabled
// and pointed at the fake ACP agent (no model/network), then drives the actual HTTP endpoints —
// /api/new (provider:'acp'), the SSE event stream, the approvals endpoint, and /api/acp/models.
// Proves the server wiring (dispatch, SSE bridge, ApprovalInbox via /approvals, picker) end to end.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE)_/.test(k)));

async function server(t, port, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-http-'));
  fs.mkdirSync(path.join(dir, 'cwd'), { recursive: true });
  const secret = 'sek-' + port;
  const exp = Date.now() + 3600_000;
  const headers = { 'content-type': 'application/json', cookie: 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex') };
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: repo, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...cleanEnv(), PORT: String(port), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
      POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0',
      POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'),
      CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'),
      // ACP engine on, pointed at the fake agent
      POCKET_ACP_ENABLE: '1', POCKET_ACP_CMD: process.execPath, POCKET_ACP_ARGS: path.join(repo, 'test/fake-acp.mjs'),
      POCKET_ACP_STORE: path.join(dir, 'acp-store'), ...extraEnv,
    },
  });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  // Wait for the server to be gone and stop what it left running before the folder goes: an agent still writing its
  // store made the removal fail (ENOTEMPTY) now and then.
  const gone = new Promise(r => child.once('exit', r));
  t.after(async () => { try { child.kill('SIGKILL'); } catch { } await gone; killStrays(path.join(dir, 'data')); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  for (let i = 0; ; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { } if (i > 150) throw new Error('server did not start: ' + logs); await sleep(30); }
  const call = async (p, body, method) => { const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: method || (body ? 'POST' : 'GET'), headers, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch { } return { status: r.status, body: j }; };
  return { dir, port, headers, call, logs: () => logs };
}

// Read the SSE stream, calling onEvent for each parsed event; resolves when onEvent returns true or on timeout.
async function readSSE(url, headers, onEvent, ms = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers, signal: ctrl.signal });
    let buf = '';
    for await (const chunk of r.body) {
      buf += Buffer.from(chunk).toString();
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = block.split('\n').find(l => l.startsWith('data:'));
        if (!line) continue;
        let ev; try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
        if (await onEvent(ev)) { clearTimeout(timer); ctrl.abort(); return; }
      }
    }
  } catch { /* aborted */ } finally { clearTimeout(timer); }
}

test('/api/acp/models reports enabled + curated DeepSeek (catalog may be offline → tiers empty)', async t => {
  const s = await server(t, 18801);
  const { status, body } = await s.call('/acp/models');
  assert.equal(status, 200);
  assert.equal(body.enabled, true, 'engine reports enabled');
  assert.equal(body.defaultModel, 'openrouter/deepseek/deepseek-v4.1-flash-1017');
  assert.ok(Array.isArray(body.curated) && Array.isArray(body.experimental));
  // 1.84.1: each model carries the effort levels OpenCode offers for it (from the boot probe)
  for (const m of [...body.curated, ...body.experimental]) assert.ok(Array.isArray(m.efforts), 'efforts on ' + m.slug);
  const ds = body.curated.find(m => m.slug === 'openrouter/deepseek/deepseek-v4.1-flash-1017');
  if (ds) assert.deepEqual(ds.efforts, ['none', 'low', 'high', 'max']);
});

test('new acp session: start → SSE stream → approval card → allow → assistant reply → done', async t => {
  const s = await server(t, 18802);
  const start = await s.call('/new', { provider: 'acp', cwd: path.join(s.dir, 'cwd'), text: 'do the thing' });
  assert.equal(start.status, 202, 'started: ' + JSON.stringify(start.body));
  const id = start.body.id;
  assert.ok(id.startsWith('acp:'), 'got an acp session id');

  let decided = false, sawDelta = false, sawAssistant = false, result = null;
  await readSSE(`http://127.0.0.1:${s.port}/api/session/${encodeURIComponent(id)}/events`, s.headers, async ev => {
    if (ev.type === 'delta') sawDelta = true;
    if (ev.type === 'assistant') sawAssistant = true;
    if (ev.type === 'approvals' && !decided) {
      const list = await s.call(`/session/${encodeURIComponent(id)}/approvals`);
      const card = list.body?.requests?.[0];
      if (card) { decided = true; await s.call(`/session/${encodeURIComponent(id)}/approvals/${card.id}/decision`, { decision: 'allow' }); }
    }
    if (ev.type === 'result') result = ev;
    return ev.type === 'done';
  });
  assert.ok(decided, 'an approval card was surfaced and allowed over HTTP');
  assert.ok(sawDelta, 'streamed a delta over SSE');
  assert.ok(sawAssistant, 'assistant message streamed');
  assert.ok(result && result.stopReason === 'end_turn', 'turn finished end_turn: ' + JSON.stringify(result));
});

test('stop a running acp turn over HTTP', async t => {
  const s = await server(t, 18803);
  const start = await s.call('/new', { provider: 'acp', cwd: path.join(s.dir, 'cwd'), text: 'do the thing' });
  const id = start.body.id;
  // wait until the approval card is pending (turn is live), then stop
  let ok = false;
  for (let i = 0; i < 100; i++) { const l = await s.call(`/session/${encodeURIComponent(id)}/approvals`); if (l.body?.requests?.length) { ok = true; break; } await sleep(50); }
  assert.ok(ok, 'turn became live');
  const stop = await s.call(`/session/${encodeURIComponent(id)}/stop`, {});
  assert.equal(stop.status, 200);
  assert.equal(stop.body.ok, true);
});

test('an OpenRouter conversation opens in the app: live (your message shown, stream after it), then finished (history + list row)', async t => {
  const s = await server(t, 18804);
  const id = (await s.call('/new', { provider: 'acp', cwd: repo, text: 'do the thing' })).body.id;
  const e = encodeURIComponent(id);
  // live: the chat view's GET works and points the stream at the start of the turn
  let live; for (let i = 0; i < 100; i++) { live = await s.call(`/session/${e}`); if (live.status === 200 && live.body.active) break; await sleep(50); }
  assert.equal(live.status, 200, 'GET /api/session/:id serves an OpenRouter conversation: ' + JSON.stringify(live.body));
  assert.equal(live.body.provider, 'acp'); assert.equal(live.body.active, true);
  // 1.86: your message is in the conversation while its reply runs (it was hidden until the reply), and the stream
  // starts after it
  assert.equal(live.body.turnEvents, 1);
  assert.deepEqual(live.body.messages.map(m => [m.role, m.text, m.pending]), [['user', 'do the thing', true]]);
  assert.equal(live.body.model, 'openrouter/deepseek/deepseek-v4.1-flash-1017');
  let card; for (let i = 0; i < 100 && !card; i++) { card = (await s.call(`/session/${e}/approvals`)).body?.requests?.[0]; if (!card) await sleep(50); }
  await s.call(`/session/${e}/approvals/${card.id}/decision`, { decision: 'allow' });
  for (let i = 0; i < 100; i++) { if (!(await s.call(`/session/${e}`)).body.active) break; await sleep(50); }
  // finished: history comes from session/load, user and assistant both
  const done = (await s.call(`/session/${e}`)).body;
  assert.equal(done.active, false);
  assert.deepEqual(done.messages.map(m => m.role), ['user', 'assistant']);
  assert.equal(done.messages[0].text, 'do the thing'); assert.match(done.messages[1].text, /echo of do the thing/);
  // the assistant message carries `blocks` so the UI (msgHTML) renders it (blank on reopen without them), with the
  // thinking and tool lines in the order the live turn showed them (1.84.2)
  assert.deepEqual(done.messages[1].blocks, [{ t: 'tool', name: 'Thinking', detail: 'Checking with a quick command.' }, { t: 'tool', name: 'Bash', detail: 'echo ACP_OK' }, { t: 'text', text: done.messages[1].text }]);
  assert.equal(done.messages[0].blocks, undefined, 'user messages render from text, no blocks');
  assert.equal(done.title, 'do the thing', 'titled from the agent');
  // and it is in the conversation list, labelled as OpenRouter
  let row; for (let i = 0; i < 60 && !row; i++) { row = (await s.call('/sessions')).body.sessions.find(x => x.id === id); if (!row) await sleep(100); }
  assert.ok(row, 'the finished conversation is in the list'); assert.equal(row.provider, 'acp'); assert.equal(row.title, 'do the thing');
  // an idle stream does not replay history the GET already returned
  const r = await fetch(`http://127.0.0.1:${s.port}/api/session/${e}/events`, { headers: s.headers });
  assert.match(await r.text(), /"type":"idle"/); 
  // the side panels: OpenCode has no subagents; Results reads the conversation like the other engines (1.86)
  const ag = await s.call(`/session/${e}/agents`); assert.equal(ag.status, 200); assert.deepEqual(ag.body, { running: 0, agents: [] });
  const rs = await s.call(`/session/${e}/results`); assert.equal(rs.status, 200); assert.equal(rs.body.scannedMessages, 2);
  // unknown OpenRouter ids are a clean 404
  assert.equal((await s.call('/session/' + encodeURIComponent('acp:ses_nope'))).status, 404);
});

// 1.84.1: an OpenRouter conversation waiting on an approval said "Recent" (idle) in the list and the chat, so the
// phone showed Stop with no Allow card. It now reports Needs approval like Claude and Codex, and the turn runs on
// the model and effort the message asked for.
test('an OpenRouter approval shows as Needs approval; the turn runs on the chosen model and effort', async t => {
  const s = await server(t, 18805);
  const id = (await s.call('/new', { provider: 'acp', cwd: path.join(s.dir, 'cwd'), text: 'do the thing', effort: 'high' })).body.id;
  const e = encodeURIComponent(id);
  let card; for (let i = 0; i < 100 && !card; i++) { card = (await s.call(`/session/${e}/approvals`)).body?.requests?.[0]; if (!card) await sleep(50); }
  assert.ok(card, 'approval pending');
  const chat = (await s.call(`/session/${e}`)).body;
  assert.equal(chat.state.kind, 'input'); assert.equal(chat.state.label, 'Needs approval'); assert.equal(chat.state.approvals, 1);
  let row; for (let i = 0; i < 60 && !row; i++) { row = (await s.call('/sessions')).body.sessions.find(x => x.id === id); if (!row) await sleep(100); }
  assert.equal(row?.state.kind, 'input', 'the list row says it needs you: ' + JSON.stringify(row?.state));
  await s.call(`/session/${e}/approvals/${card.id}/decision`, { decision: 'allow' });
  for (let i = 0; i < 100; i++) { if (!(await s.call(`/session/${e}`)).body.active) break; await sleep(50); }
  const store = JSON.parse(fs.readFileSync(path.join(s.dir, 'acp-store', encodeURIComponent(id.slice(4)) + '.json'), 'utf8'));
  assert.deepEqual(store.ranOn, { model: 'openrouter/deepseek/deepseek-v4.1-flash-1017', effort: 'high' });
  assert.equal((await s.call(`/session/${e}`)).body.state.kind, 'finished');
  // an effort the model does not take is dropped by the server, so the model's default runs
  const again = await s.call(`/session/${e}/message`, { text: 'again', effort: 'xhigh' });
  assert.equal(again.status, 202, 'second message: ' + JSON.stringify(again.body));
  card = null; for (let i = 0; i < 100 && !card; i++) { card = (await s.call(`/session/${e}/approvals`)).body?.requests?.[0]; if (!card) await sleep(50); }
  await s.call(`/session/${e}/approvals/${card.id}/decision`, { decision: 'allow' });
  for (let i = 0; i < 100; i++) { if (!(await s.call(`/session/${e}`)).body.active) break; await sleep(50); }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.dir, 'acp-store', encodeURIComponent(id.slice(4)) + '.json'), 'utf8')).ranOn, { model: 'openrouter/deepseek/deepseek-v4.1-flash-1017', effort: 'default' });
});

// 1.84.2: Full access ran every tool call past an approval card (OpenCode is set to ask, and Pocket never passed the
// mode on), and no reply showed its cost. Now Full access answers OpenCode at once and each reply's result carries
// what it cost, kept across a restart of the session through the conversation's saved running total.
test('Full access over HTTP runs without approvals, and each reply reports its own cost', async t => {
  const s = await server(t, 18806, { FAKE_ACP_DELAY_MS: '2000' }); // a reply that waits for nobody must not end before the stream attaches
  const results = [];
  const runTurn = async (pathname, body) => {
    const r = await s.call(pathname, body); assert.equal(r.status, 202, JSON.stringify(r.body));
    const id = r.body.id || decodeURIComponent(pathname.split('/')[2]);
    await readSSE(`http://127.0.0.1:${s.port}/api/session/${encodeURIComponent(id)}/events`, s.headers, ev => { if (ev.type === 'result') results.push(ev); return ev.type === 'done'; });
    return id;
  };
  const id = await runTurn('/new', { provider: 'acp', cwd: path.join(s.dir, 'cwd'), text: 'do the thing', approvalMode: 'full' });
  assert.ok(results[0], 'a result on the stream; server log: ' + s.logs().slice(-1500));
  assert.equal(results[0].ok, true, 'finished with nobody answering: ' + JSON.stringify(results[0]));
  assert.equal(results[0].cost, 0.0021);
  assert.equal((await s.call(`/session/${encodeURIComponent(id)}/approvals`)).body.requests.length, 0);
  await runTurn(`/session/${encodeURIComponent(id)}/message`, { text: 'again', approvalMode: 'full' });
  assert.equal(results[1].cost, 0.0021, 'the second reply alone');
  const store = JSON.parse(fs.readFileSync(path.join(s.dir, 'acp-store', encodeURIComponent(id.slice(4)) + '.json'), 'utf8'));
  assert.equal(store.cost, 0.0042, 'OpenCode\'s running total');
  // and Pocket kept it, so the cost line is right after a restart reopens the session (OpenCode does not report it then)
  let meta; for (let i = 0; i < 40; i++) { try { meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'data', 'session-meta.json'), 'utf8'))[id]; } catch { } if (meta?.acpCost) break; await sleep(50); }
  assert.equal(meta?.acpCost, 0.0042);
});

// 1.124.3 (engines-08): a reply that fails at once (a model OpenCode does not offer) ended before startAcpFromApi went on, which
// then marked the conversation as running. Nothing cleared that until the next reply, so a Pocket restart first replaced the
// real error with "Pocket restarted during this reply".
test('an OpenRouter reply that fails at once is not left marked as running', async t => {
  const s = await server(t, 18807);
  const start = await s.call('/new', { provider: 'acp', cwd: path.join(s.dir, 'cwd'), text: 'hello', model: 'openrouter/nobody/no-such-model' });
  assert.equal(start.status, 202, JSON.stringify(start.body));
  const id = start.body.id;
  let meta; for (let i = 0; i < 40; i++) { try { meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'data', 'session-meta.json'), 'utf8'))[id]; } catch { } if (meta?.outcome) break; await sleep(50); }
  assert.match(meta?.outcome?.error || '', /does not offer openrouter\/nobody\/no-such-model/, 'the reply failed: ' + JSON.stringify(meta));
  await sleep(200);
  meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'data', 'session-meta.json'), 'utf8'))[id];
  assert.ok(!meta.acpRunning, 'not marked as running, so a restart keeps the error: ' + JSON.stringify(meta));
});

// 1.142 (Pocket for Chrome 0.5.0): an OpenRouter conversation has no pocket-chrome. A connected browser is told so with
// the conversation, a page can still be attached to it, and nothing that starts control is accepted for it.
test('an OpenRouter conversation can have a page attached and is never given control of Chrome', async t => {
  const s = await server(t, 18808);
  const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
  const id = (await s.call('/new', { provider: 'acp', cwd: repo, text: 'do the thing', approvalMode: 'full' })).body.id;
  assert.match(id, /^acp:/);
  for (let i = 0; i < 200; i++) { const b = (await s.call('/session/' + encodeURIComponent(id))).body; if (b && !b.active) break; await sleep(50); }
  assert.equal((await s.call('/settings', { bridge: true })).status, 200);
  const paired = (await s.call('/bridge/devices', { name: 'Office desktop' })).body;
  assert.ok(paired?.token);
  const ext = async (p, body) => { const r = await fetch(`http://127.0.0.1:${s.port}/api${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + paired.token, origin: EXT, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch { } return { status: r.status, body: j }; };
  const WHY = 'OpenRouter conversations can\'t control Chrome.';

  let one; for (let i = 0; i < 100; i++) { one = await ext('/bridge/conversation/' + encodeURIComponent(id)); if (one.status === 200) break; await sleep(100); }
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.deepEqual(Object.keys(one.body).sort(), ['noControl', 'ok', 'session', 'title']);
  assert.equal(one.body.noControl, WHY);
  const row = (await ext('/bridge/conversations')).body.conversations.find(c => c.session === id);
  assert.deepEqual(Object.keys(row).sort(), ['noControl', 'running', 'session', 'title']);
  assert.equal(row.noControl, WHY);

  // Nothing that starts control: from the extension's popup (one tab, all of Chrome, an agent browser)...
  for (const body of [{ session: id, tabId: 5, site: 'example.com', title: 'T' }, { session: id, mode: 'chrome', tabId: 5, site: 'example.com' }, { session: id, mode: 'agent' }]) {
    const r = await ext('/bridge/tab/attach', body);
    assert.deepEqual([r.status, r.body.code, r.body.error], [409, 'engine_unsupported', WHY + ' You can still attach a page to it.'], JSON.stringify(body));
  }
  // ...or from Pocket's own globe button (the browser has to be reachable for the ask to get that far).
  assert.equal((await ext('/bridge/poll?wait=0&v=0.5.0')).status, 200);
  for (const kind of ['use', 'chrome', 'agent']) {
    const r = await s.call('/chrome/ask', { session: id, device: paired.device.id, kind, tabId: 5, site: 'example.com', title: 'T' });
    assert.deepEqual([r.status, r.body.code], [409, 'engine_unsupported'], kind + ': ' + JSON.stringify(r.body));
  }
  assert.deepEqual((await s.call('/chrome/state?session=' + encodeURIComponent(id))).body.attach ?? null, null, 'nothing is under control');

  // A page still goes into its message box.
  const sent = await ext('/bridge/attach', { session: id, page: { title: 'A page', url: 'https://example.com/a', text: 'words on the page' } });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  // And Pocket asking for a copy of a tab is still allowed for it.
  const copy = await s.call('/chrome/ask', { session: id, device: paired.device.id, kind: 'copy', tabId: 5, site: 'example.com', title: 'T' });
  assert.equal(copy.status, 200, JSON.stringify(copy.body));
});

// 1.143: control given in the New conversation box is held for whichever conversation the box becomes. The box said
// Claude when Chrome allowed it; sent as OpenRouter, the conversation gets none of it and the answer says so.
test('control of Chrome held for a new conversation is taken back when the conversation starts as OpenRouter', async t => {
  const s = await server(t, 18809);
  const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
  assert.equal((await s.call('/settings', { bridge: true })).status, 200);
  const paired = (await s.call('/bridge/devices', { name: 'Office desktop' })).body;
  const ext = async (p, body) => { const r = await fetch(`http://127.0.0.1:${s.port}/api${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + paired.token, origin: EXT, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch { } return { status: r.status, body: j }; };
  const poll = async () => (await ext('/bridge/poll?wait=0&v=0.5.1')).body.msgs;
  const WHY = 'OpenRouter conversations can\'t control Chrome.';
  const K = 'draft-' + 'a'.repeat(24), K2 = 'draft-' + 'b'.repeat(24);
  await poll();

  // All of Chrome held, a page waiting, and an ask for a tab still open in Chrome.
  let r = await s.call('/chrome/ask', { session: K, device: paired.device.id, kind: 'chrome', engine: 'claude' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await ext(`/bridge/request/${r.body.request.id}/allow`, {});
  assert.equal(r.body.attach.held, true, JSON.stringify(r.body));
  const attachId = r.body.attach.id;
  assert.equal((await ext('/bridge/attach', { session: K, page: { title: 'A page', url: 'https://example.com/a', text: 'words on the page' } })).status, 201);
  r = await s.call('/chrome/ask', { session: K, device: paired.device.id, kind: 'use', tabId: 5, site: 'example.com', title: 'T', engine: 'claude' });
  const openAsk = r.body.request.id;
  await poll();

  r = await s.call('/new', { provider: 'acp', cwd: repo, text: 'do the thing', approvalMode: 'full', chromeDraft: K });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  const id = r.body.id;
  assert.match(id, /^acp:/);
  assert.deepEqual(r.body.chrome, { refused: WHY + ' Control of Chrome was taken back.' });
  const msgs = await poll();
  assert.deepEqual(msgs.filter(m => m.type === 'release'), [{ type: 'release', attachId, reason: 'engine' }]);
  assert.ok(msgs.some(m => m.type === 'cancel' && m.requestId === openAsk), JSON.stringify(msgs));
  assert.deepEqual(msgs.filter(m => m.type === 'bound'), [], 'nothing was bound to it');
  assert.equal((await ext(`/bridge/request/${openAsk}/allow`, { tabId: 5, site: 'example.com' })).body.code, 'request_ended', 'a click in Chrome after the send gives nothing');
  const st = (await s.call('/chrome/state?session=' + encodeURIComponent(id))).body;
  assert.deepEqual([st.attach, (await s.call('/chrome/state?session=' + K)).body.became], [null, id]);
  // The key is the OpenRouter conversation's now: control by it is refused like any other way in, and the page follows.
  r = await ext('/bridge/tab/attach', { session: K, mode: 'chrome', tabId: 5, site: 'example.com' });
  assert.deepEqual([r.status, r.body.code], [409, 'engine_unsupported']);
  assert.equal((await s.call('/chrome/ask', { session: K, device: paired.device.id, kind: 'chrome', engine: 'claude' })).body.code, 'draft_used', 'Pocket\'s page can\'t ask with a sent key at all');
  assert.equal((await s.call('/chrome/ask', { session: id, device: paired.device.id, kind: 'chrome', engine: 'claude' })).body.code, 'engine_unsupported', 'and a word for the engine counts for nothing once the conversation exists');
  assert.ok((await s.call('/bridge/incoming', { session: id })).body.files.length >= 1, 'the page that waited is in its message box');

  // Only an ask was waiting: the answer says it was cancelled.
  r = await s.call('/chrome/ask', { session: K2, device: paired.device.id, kind: 'agent', engine: 'claude' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ask2 = r.body.request.id;
  r = await s.call('/new', { provider: 'acp', cwd: repo, text: 'do another thing', approvalMode: 'full', chromeDraft: K2 });
  assert.deepEqual(r.body.chrome, { refused: WHY + ' The request waiting in Chrome was cancelled.' });
  assert.equal((await ext(`/bridge/request/${ask2}/allow`, { tabId: 40 })).body.code, 'request_ended');
  // A copy of a page asked for in the box is not control: it follows the conversation and can still be allowed.
  const K3 = 'draft-' + 'c'.repeat(24);
  r = await s.call('/chrome/ask', { session: K3, device: paired.device.id, kind: 'copy', tabId: 5, site: 'example.com', title: 'T', engine: 'acp' });
  const copyAsk = r.body.request.id;
  r = await s.call('/new', { provider: 'acp', cwd: repo, text: 'a third thing', approvalMode: 'full', chromeDraft: K3 });
  assert.equal(r.body.chrome, undefined, JSON.stringify(r.body));
  assert.equal((await ext(`/bridge/request/${copyAsk}/allow`, { tabId: 5, site: 'example.com' })).status, 200);
});

test('1.164.1: the history is read when a reply ends, and opening the conversation joins or reuses that read', async t => {
  const slow = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acp-warm-')), 'slow'); t.after(() => fs.rmSync(path.dirname(slow), { recursive: true, force: true }));
  const s = await server(t, 18897, { FAKE_ACP_NO_ASK: '1', FAKE_ACP_SLOW_LOAD: slow });
  const id = (await s.call('/new', { provider: 'acp', cwd: path.join(s.dir, 'cwd'), text: 'do the thing' })).body.id, e = encodeURIComponent(id);
  fs.writeFileSync(slow, ''); // from here a history read takes 1.5 s, and each is noted
  const loads = () => { try { return fs.readFileSync(slow + '.loads', 'utf8').trim().split('\n').length; } catch { return 0; } };
  for (let i = 0; i < 200 && !loads(); i++) await sleep(50);
  assert.equal(loads(), 1, 'read without anyone opening it');
  const [a, b] = await Promise.all([s.call(`/session/${e}`), s.call(`/session/${e}`)]);
  assert.equal(a.body.active, false); assert.equal(a.body.messages.at(-1).role, 'assistant'); assert.deepEqual(a.body.messages, b.body.messages);
  assert.equal(loads(), 1, 'both opens joined the read under way');
  const at = Date.now(), again = await s.call(`/session/${e}`);
  assert.ok(Date.now() - at < 1000, 'no wait'); assert.deepEqual(again.body.messages, a.body.messages); assert.equal(loads(), 1);
});
