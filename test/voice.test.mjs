import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { VoiceService } from '../voice.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const fake = [process.execPath, path.join(repo, 'test/fake-voice.mjs')];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ctx = vm.createContext({}); vm.runInContext(fs.readFileSync(path.join(repo, 'public/voice-text.js'), 'utf8'), ctx);
const V = ctx.VoiceText;
const cleanups = []; const t_after = f => cleanups.push(f); test.after(() => cleanups.forEach(f => f()));

test('spoken text drops code, tables, URLs and long paths; summaries stay short', () => {
  const md = '**Done.** The root cause was an off-by-one in `vec_compact.py`, so the table never compacted.\n\n' +
    'I changed `/home/u/projects/memstem/src/memstem/search.py` and added a test. All 142 tests pass in 1.7.3.\n\n' +
    '| File | Change |\n|---|---|\n| a | b |\n\n```js\nconst secret = 1\n```\n\nSee https://example.com/x for details.';
  const spoken = V.speakable(md);
  assert.doesNotMatch(spoken, /secret|\||https?:|\/home|[*`#]/);
  assert.match(spoken, /search\.py/); assert.match(spoken, /1\.7\.3/);
  assert.equal(V.summary(md), 'Done. The root cause was an off-by-one in vec_compact.py, so the table never compacted. I changed search.py and added a test.');
  const parts = V.chunks('A'.repeat(50) + ', ' + 'b '.repeat(120) + 'end.');
  assert.ok(parts[0].length <= 120 && parts.every(p => p.length <= 221), JSON.stringify(parts.map(p => p.length)));
});

test('mute and unmute are quick commands on the device; longer sentences are not', () => {
  const cases = { 'Mute.': 'mute', 'mute the voice': 'mute', 'voice off': 'mute', 'turn your voice off': 'mute', 'stop speaking': 'mute',
    'Unmute': 'unmute', 'voice on': 'unmute', 'turn the voice back on': 'unmute', 'be quiet': 'quiet', 'mute the lobby TV and then continue the import': null };
  for (const [said, kind] of Object.entries(cases)) assert.equal(V.intent(said), kind, said);
});

test('spoken reply length: brief is one line, normal about two sentences, detailed the whole reply', () => {
  const md = '**Done.** The nightly import now skips archived suppliers, so the run is down from 14 minutes to 3.\n\n' +
    'I also added a retry around the Zeta token refresh. It failed twice last week when the token expired mid-run.\n\n' +
    '```sh\nnpm test\n```\n\nNext, the duplicate SKU check should move into the same job so it runs once a night.';
  assert.equal(V.reply(md, 'brief'), 'The nightly import now skips archived suppliers, so the run is down from 14 minutes to 3.');
  assert.equal(V.reply(md, 'normal'), V.summary(md));
  assert.equal(V.reply(md), V.summary(md), 'normal is the default');
  assert.equal(V.reply(md, 'detailed'), V.speakable(md));
  assert.match(V.reply(md, 'detailed'), /duplicate SKU check/); assert.doesNotMatch(V.reply(md, 'detailed'), /npm test/);
  const long = Array.from({ length: 80 }, (_, i) => `Sentence number ${i} explains one more part of the change in detail.`).join(' ');
  const capped = V.full(long);
  assert.ok(capped.length <= 2500 + 30, String(capped.length));
  assert.match(capped, /in detail\. The rest is on screen\.$/, 'ends on a whole sentence and says where the rest is');
  assert.match(V.full('word '.repeat(700) + '.'), /\. The rest is on screen\.$/, 'a single overlong sentence is cut at a word');
});

test('phantom phrases on short noise are ignored while waiting for a reply', () => {
  assert.equal(V.isNoise('Thank you.', 0.8), true);
  assert.equal(V.isNoise('you', 1.2), true);
  assert.equal(V.isNoise('Thank you.', 2.5), false, 'a longer, deliberate thank-you is kept');
  assert.equal(V.isNoise('Okay, run it', 0.9), false);
});

test('spoken alerts: who finished, a one-line summary, and what needs you', () => {
  const reply = '**Done.** Updated the reorder report: 42 products are below their reorder level. See the CSV.';
  assert.equal(V.alertText({ title: 'Warehouse inventory', kind: 'finished', reply }, 'summary'), 'The Warehouse inventory conversation finished. Updated the reorder report: 42 products are below their reorder level.');
  assert.equal(V.alertText({ title: 'Warehouse inventory', kind: 'finished', reply }, 'name'), 'The Warehouse inventory conversation finished.');
  assert.equal(V.alertText({ title: 'Shop bug 41 session', kind: 'input', approvals: 1 }, 'summary'), 'The Shop bug 41 session needs your approval.');
  assert.equal(V.alertText({ title: 'Footer refresh', kind: 'input' }, 'name'), 'The Footer refresh conversation has a question for you.');
  assert.equal(V.alertText({ title: 'Nightly import', kind: 'failed' }, 'summary'), 'The Nightly import conversation stopped with an error.');
  assert.equal(V.shortTitle('Review `/home/u/projects/x/src/very/long/path.py` and then fix the remaining flaky tests in CI'), 'Review path.py and then fix the remaining flaky…');
  assert.ok(V.oneLine('x '.repeat(200) + '.').length <= 161);
});

test('only short, specific phrases are local commands', () => {
  const cases = { 'Stop.': 'stop', 'Cancel that please': 'stop', "What's it doing right now?": 'status', 'status': 'status',
    'Okay, read me the result.': 'read', 'Read it all': 'readAll', 'Is anything waiting on me?': 'waiting', 'Be quiet': 'quiet',
    'Tell it to stop the memstem session and start over': null, 'Stop the build after the tests and then push': null,
    'what is it doing with the database migration in the other branch': null, '': null };
  for (const [said, kind] of Object.entries(cases)) assert.equal(V.intent(said), kind, said);
});

// 1.117: Pause all by voice. In 1.116 "stop everything" was no command (it went to the agent as a message), so it joins
// the pause phrases; "stop" and its short forms still stop only this conversation's reply.
test('pause everything is Pause all; stop still stops only this reply', () => {
  const cases = { 'Pause everything.': 'pauseAll', 'pause all': 'pauseAll', 'Pause it all please': 'pauseAll', 'pause pocket': 'pauseAll',
    'pause all the replies': 'pauseAll', 'pause all replies': 'pauseAll', 'pause all work': 'pauseAll', 'pause all the work': 'pauseAll',
    'pause all agents': 'pauseAll', 'pause all the agents': 'pauseAll', 'pause all conversations': 'pauseAll', 'pause all the conversations': 'pauseAll', 'Stop everything': 'pauseAll', 'Hey Pocket, pause everything': 'pauseAll',
    'Stop.': 'stop', 'stop it': 'stop', 'stop working': 'stop',
    'pause everything after the import finishes': null, 'pause the import': null, 'stop everything in the staging branch': null };
  for (const [said, kind] of Object.entries(cases)) assert.equal(V.intent(said), kind, said);
});

test('voice service: not installed, custom engine, transcribe, speak, idle stop and failed start', async () => {
  const missing = new VoiceService({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'pv-')) });
  assert.equal(missing.status().available, false);
  assert.match(missing.status().reason, /voice-setup\.sh/);
  assert.equal(new VoiceService({ disabled: true, command: fake }).status().available, false);

  const v = new VoiceService({ command: fake, idleMs: 300 });
  t_after(() => v.stop());
  assert.equal(v.status().available, true);
  const [a, b] = await Promise.all([v.ensure(), v.ensure()]);
  assert.equal(a, b, 'concurrent first uses share one engine');
  const out = await v.transcribe(Buffer.alloc(32000), 'MemStem, Zeta — café ✓\nContoso');
  assert.equal(out.text, 'tell it to run the unit tests');
  assert.equal(out.prompt, 'MemStem, Zeta caf Contoso', 'hint is single-line printable ASCII');
  await assert.rejects(v.transcribe(Buffer.alloc(100)), e => e.status === 400);
  const wav = await v.speak('Hello there.', 'not-a-voice');
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
  await sleep(700);
  assert.equal(v.port, null, 'idle engine is stopped');
  assert.ok(await v.ensure(), 'and restarts on the next use');
  v.stop();

  process.env.FAKE_VOICE_FAIL = '1';
  try {
    const broken = new VoiceService({ command: fake });
    await assert.rejects(broken.ensure(), e => e.code === 'voice_start_failed' && /fake engine failed/.test(e.message));
    assert.match(broken.status().lastError, /exited during startup/);
  } finally { delete process.env.FAKE_VOICE_FAIL; }
});

// 1.73.7: the sidecar's lifecycle. A malformed POCKET_VOICE_COMMAND used to stop the daemon from booting; a junk idle time
// gave a 1 ms timer; stop() missed an engine still starting; a late exit of an earlier start cleared a newer one, so a third
// call spawned a second engine; and SIGTERM was never followed by SIGKILL.
test('voice service: bad settings turn voice off or fall back; stop reaches a starting engine; one engine per start; SIGKILL follows SIGTERM', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-')), pids = path.join(dir, 'pids');
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const gone = async (pid, ms = 2000) => { for (let i = 0; i < ms / 50 && alive(pid); i++) await sleep(50); return !alive(pid); };
  const started = () => fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').trim().split('\n').filter(Boolean).map(Number) : [];
  process.env.POCKET_VOICE_COMMAND = '["node", "unterminated';
  try { const bad = new VoiceService(); assert.equal(bad.status().available, false); assert.match(bad.status().reason, /POCKET_VOICE_COMMAND is not valid JSON/); }
  finally { delete process.env.POCKET_VOICE_COMMAND; }
  for (const idleMs of [NaN, 0, -5]) assert.equal(new VoiceService({ command: fake, idleMs }).idleMs, 15 * 60000, `idle ${idleMs} falls back to the default`);
  Object.assign(process.env, { FAKE_VOICE_PIDFILE: pids, FAKE_VOICE_SLOW: '400' });
  try {
    const v = new VoiceService({ command: fake });
    const first = v.ensure().catch(e => e);
    for (let i = 0; i < 40 && !started().length; i++) await sleep(25);
    const [a] = started(); assert.ok(a, 'the first engine started');
    v.stop();
    assert.ok(await gone(a), 'stop() ends an engine that is still starting');
    await sleep(100);
    const second = v.ensure(), third = v.ensure();
    const [p2, p3] = await Promise.all([second, third]);
    assert.equal(p2, p3, 'both calls share the new engine'); assert.equal(started().length, 2, 'the stopped start exiting late did not open a second one');
    assert.match((await first).message, /stopped|exited/);
    assert.equal(v.status().lastError, undefined, 'the late exit did not mark the running engine failed');
    v.stop();
    process.env.FAKE_VOICE_STUBBORN = '1'; process.env.FAKE_VOICE_SLOW = '0';
    const s = new VoiceService({ command: fake }); await s.ensure();
    const stubborn = started().at(-1); s.stop();
    await sleep(1000); assert.ok(alive(stubborn), 'it ignored SIGTERM');
    assert.ok(await gone(stubborn, 6000), 'SIGKILL followed');
  } finally { for (const k of ['FAKE_VOICE_PIDFILE', 'FAKE_VOICE_SLOW', 'FAKE_VOICE_STUBBORN']) delete process.env[k]; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('HTTP: voice routes require login, report availability and round-trip audio', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-voice-')); let port = 18461, logs = '';
  const secret = randomUUID(), exp = Date.now() + 3600000;
  const cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID)_/.test(k))), PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
    POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_SKILLS: '0', POCKET_DATA_DIR: dir, POCKET_DOCUMENTS_DIR: path.join(dir,'docs'), POCKET_CLAUDE_DISCOVERY:'0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'),
    POCKET_VOICE_COMMAND: JSON.stringify(fake), FAKE_VOICE_TEXT: 'what is it doing' };
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env });
  child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
  t.after(async () => { if (child.exitCode === null) { const e = new Promise(r => child.once('exit', r)); child.kill(); await e; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 150; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { } await sleep(30); }
  const url = p => `http://127.0.0.1:${port}/api/voice${p}`;
  assert.equal((await fetch(url('/status'))).status, 401);
  const status = await (await fetch(url('/status'), { headers: { cookie } })).json();
  assert.equal(status.openai,false);
  const relay = headers => fetch('http://127.0.0.1:'+port+'/api/openai-voice',
    {method:'POST',headers:{'content-type':'application/json',...headers},body:'{}'});
  assert.equal((await relay({})).status,401);
  assert.equal((await relay({cookie,origin:'https://other.example'})).status,403);
  assert.equal((await relay({cookie,'content-type':'text/plain'})).status,415);
  const off = await relay({cookie});
  assert.equal(off.status,403);
  assert.match(off.headers.get('cache-control'),/no-store/);
  assert.equal(status.available, true); assert.equal(status.defaultVoice, 'af_heart');
  assert.ok(status.voices.some(v => v.id === 'bm_george'));
  const empty = await fetch(url('/transcribe'), { method: 'POST', headers: { cookie } });
  assert.equal(empty.status, 400);
  const heard = await fetch(url('/transcribe'), { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream', 'x-vocabulary': 'MemStem' }, body: Buffer.alloc(32000) });
  assert.equal(heard.status, 200, logs); assert.equal((await heard.json()).text, 'what is it doing');
  assert.equal(heard.headers.get('cache-control'), 'private, no-store');
  const spoken = await fetch(url('/speak'), { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Done.', voice: 'bm_george' }) });
  assert.equal(spoken.status, 200); assert.equal(spoken.headers.get('content-type'), 'audio/wav');
  assert.equal((await fetch(url('/speak'), { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })).status, 400);
});

test('hands-free confirmation: only a short yes sends; cancel, edit or anything else does not', () => {
  for (const t of ['Yes', 'yes, send it', 'Send it.', 'Go ahead', 'do it', 'Okay send it', "That's right", 'Send it please']) assert.equal(V.confirmReply(t), 'yes', t);
  for (const t of ['No', 'Cancel', "Don't send it", 'Never mind', 'Scratch that', 'stop']) assert.equal(V.confirmReply(t), 'no', t);
  for (const t of ['Edit', 'let me edit it', 'Change it']) assert.equal(V.confirmReply(t), 'edit', t);
  for (const t of ['', 'Yes and also deploy the site to production', 'I said yes to him earlier', 'send the invoice to Rob', 'Deploy the new build']) assert.equal(V.confirmReply(t), null, t);
});
