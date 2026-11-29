// 1.127.1: the projects, files, inbox and tasks lists answer 304 while their content is unchanged, and go out gzipped
// when it changed. The app asks for all four each time a conversation opens. On the real server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { freePort } from './free-port.mjs';

const repo = path.resolve(import.meta.dirname, '..'), sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE)_/.test(k)));
const LISTS = ['/board', '/documents', '/inbox?state=all', '/tasks'];

test('the four lists answer 304 while unchanged', { timeout: 90_000 }, async t => {
  const PORT = await freePort();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cond-lists-'))), home = path.join(dir, 'home'), data = path.join(dir, 'data');
  for (const d of [path.join(home, 'work'), data, path.join(dir, 'sessions')]) fs.mkdirSync(d, { recursive: true });
  const secret = 'cond-' + PORT, exp = Date.now() + 3600_000, cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...cleanEnv(), HOME: home, PORT: String(PORT), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
    POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data, CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), POCKET_CODEX: '0', POCKET_INBOX_RUNNER: '0' } });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  t.after(() => { try { child.kill('SIGKILL'); } catch { } fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  for (let i = 0; ; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) break; } catch { } if (i > 200) throw new Error('server did not start: ' + logs); await sleep(30); }
  const get = (p, headers = {}) => fetch(`http://127.0.0.1:${PORT}/api${p}`, { headers: { cookie, ...headers } });
  const post = async (p, body) => { const r = await fetch(`http://127.0.0.1:${PORT}/api${p}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const bearer = { cookie: '', authorization: 'Bearer ' + fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim() };

  assert.equal((await post('/settings', { projects: true, documents: true, tasks: true, inbox: true })).status, 200);
  // Enough tasks that the list is well over the size where gzip starts.
  for (let i = 0; i < 12; i++) assert.equal((await post('/tasks/act', { action: 'add', text: `Check the delivery note for order ${1000 + i} against the packing list` })).status, 200, logs);

  const tags = {};
  for (const p of LISTS) {
    const first = await get(p); assert.equal(first.status, 200, p);
    const etag = first.headers.get('etag'); assert.match(etag, /^"[\w-]{20,}"$/, p + ' carries a tag');
    assert.equal(first.headers.get('cache-control'), 'private, no-store', p + ' stays out of every cache');
    const body = await first.json(); tags[p] = { etag, body };
    if ('now' in body) assert.equal(first.headers.get('x-pocket-checked-at'), String(body.now), p + ' names its clock reading in a header too');
    await sleep(15); // the snapshot's clock reading moves on; the tag must not
    const again = await get(p, { 'if-none-match': etag });
    assert.equal(again.status, 304, p + ' unchanged'); assert.equal(await again.text(), ''); assert.equal(again.headers.get('etag'), etag);
    if ('now' in body) assert.ok(Number(again.headers.get('x-pocket-checked-at')) > body.now, p + ' a 304 still carries the new clock reading');
    // A proxy that re-compressed the answer hands the tag back weak, and a client may send several.
    assert.equal((await get(p, { 'if-none-match': 'W/' + etag })).status, 304, p + ' weak tag');
    assert.equal((await get(p, { 'if-none-match': '"other", ' + etag })).status, 304, p + ' one of several');
    assert.equal((await get(p, { 'if-none-match': '"other"' })).status, 200, p + ' another tag');
    assert.equal((await fetch(`http://127.0.0.1:${PORT}/api${p}`, { headers: { 'if-none-match': etag } })).status, 401, p + ' the 304 path still requires sign-in');
  }

  // The tasks list is big enough to be gzipped, and it reads back as the same list either way.
  const zipped = await get('/tasks', { 'accept-encoding': 'gzip' }); assert.equal(zipped.headers.get('content-encoding'), 'gzip'); assert.match(zipped.headers.get('vary') || '', /accept-encoding/i);
  const plain = await get('/tasks', { 'accept-encoding': 'identity' }); assert.equal(plain.headers.get('content-encoding'), null);
  const a = await zipped.json(), b = await plain.json(); delete a.now; delete b.now; assert.deepEqual(a, b);
  assert.equal(a.tasks.length, 12); assert.equal(a.version, 1); assert.equal(typeof tags['/tasks'].body.now, 'number');

  // A change answers the whole list again, with a new tag; the other lists are untouched by it.
  const added = await post('/tasks/act', { action: 'add', text: 'Call the supplier about the short shipment' }); assert.equal(added.status, 200);
  const changed = await get('/tasks', { 'if-none-match': tags['/tasks'].etag });
  assert.equal(changed.status, 200); assert.notEqual(changed.headers.get('etag'), tags['/tasks'].etag);
  assert.ok((await changed.json()).tasks.some(x => x.text === 'Call the supplier about the short shipment'));
  assert.equal((await get('/documents', { 'if-none-match': tags['/documents'].etag })).status, 304);
  // Undoing the change brings the first tag back: the tag is the content and nothing else.
  assert.equal((await post('/tasks/act', { action: 'remove', task: added.body.task.id, revision: added.body.task.revision })).status, 200, logs);
  assert.equal((await get('/tasks', { 'if-none-match': tags['/tasks'].etag })).status, 304);

  // An agent's CLI gets a different Files list (no requests waiting for the owner), so the app's tag does not match it.
  const cli = await get('/documents', bearer); assert.equal(cli.status, 200);
  const cliTag = cli.headers.get('etag'), cliBody = await cli.json();
  assert.ok(!('requests' in cliBody) && 'requests' in tags['/documents'].body, 'the two lists differ');
  assert.notEqual(cliTag, tags['/documents'].etag, 'and so do their tags');
  assert.equal((await get('/documents', { ...bearer, 'if-none-match': tags['/documents'].etag })).status, 200, 'the app\'s tag gets the CLI its own list, whole');
  assert.equal((await get('/documents', { ...bearer, 'if-none-match': cliTag })).status, 304);
  assert.equal((await get('/documents', { 'if-none-match': cliTag })).status, 200, 'and the CLI\'s tag gets the app its own');
  // A different question is a different answer.
  const onlyNew = await get('/inbox?state=new'); assert.equal(onlyNew.status, 200);
  assert.equal((await get('/inbox?state=bogus', { 'if-none-match': tags['/inbox?state=all'].etag })).status, 400, 'a refused request is refused, tag or not');

  // The session list takes a weak tag too.
  const sessions = await get('/sessions?limit=200'), stag = sessions.headers.get('etag'); assert.ok(stag);
  assert.equal((await get('/sessions?limit=200', { 'if-none-match': 'W/' + stag })).status, 304);
});
