import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ctx = vm.createContext({}); vm.runInContext(fs.readFileSync(path.join(repo, 'public/voice-text.js'), 'utf8'), ctx);
const V = ctx.VoiceText;

test('only named activity codes have spoken descriptions',()=>{
  assert.match(V.activity('memory'),/searching MemStem/);
  assert.match(V.activity('sessions'),/sessions/);
  assert.equal(V.activity('search user supplied private text'),'');
  assert.equal(V.activity('__proto__'),'');
});

test('spoken text drops code, tables, URLs and long paths; summaries stay short', () => {
  const md = '**Done.** The root cause was an off-by-one in `vec_compact.py`, so the table never compacted.\n\n' +
    'I changed `/home/u/projects/memstem/src/memstem/search.py` and added a test. All 142 tests pass in 1.7.3.\n\n' +
    '| File | Change |\n|---|---|\n| a | b |\n\n```js\nconst secret = 1\n```\n\nSee https://example.com/x for details.';
  const spoken = V.speakable(md);
  assert.doesNotMatch(spoken, /secret|\||https?:|\/home|[*`#]/);
  assert.match(spoken, /search\.py/); assert.match(spoken, /1\.7\.3/);
  assert.equal(V.summary(md), 'Done. The root cause was an off-by-one in vec_compact.py, so the table never compacted. I changed search.py and added a test.');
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
  assert.ok(capped.length <= 1150, String(capped.length));
  assert.match(capped, /in detail\. The rest is on screen\.$/, 'ends on a whole sentence and says where the rest is');
  assert.match(V.full('word '.repeat(700) + '.'), /\. The rest is on screen\.$/, 'a single overlong sentence is cut at a word');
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

test('HTTP: voice routes require login, report Live and retire local audio', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-voice-')); let port = 18461, logs = '';
  const secret = randomUUID(), exp = Date.now() + 3600000;
  const cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID)_/.test(k))), PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
    POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_SKILLS: '0', POCKET_DATA_DIR: dir, POCKET_DOCUMENTS_DIR: path.join(dir,'docs'), POCKET_CLAUDE_DISCOVERY:'0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'),
  };
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env });
  child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
  t.after(async () => { if (child.exitCode === null) { const e = new Promise(r => child.once('exit', r)); child.kill(); await e; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 150; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { } await sleep(30); }
  const url = p => `http://127.0.0.1:${port}/api/voice${p}`;
  assert.equal((await fetch(url('/status'))).status, 401);
  assert.equal((await fetch(url('/assistant'))).status, 401);
  assert.equal((await fetch(url('/assistant'),{headers:{cookie}})).status, 403);
  assert.equal((await fetch(url('/conversations'))).status, 401);
  assert.equal((await fetch(url('/conversations'),{headers:{cookie}})).status, 403);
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
  for (const route of ['/transcribe','/speak']) {
    assert.equal((await fetch(url(route),{method:'POST',headers:{cookie}})).status,404);
  }
});
