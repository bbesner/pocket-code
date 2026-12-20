// 1.161.1: the same rule across devices, on Codex and for conversations older than the record, through the owner's own routes. The 2026-12-12 report: a Codex conversation started on
// a computer with GPT Astra picked, continued from a phone whose browser held no pick for it, quietly ran its next reply
// on the default (GPT Sol). The second device is modelled the way it behaves: a reply that names no model and no effort,
// or names both as "default". A conversation from before 1.161.1 has no record; what it last ran on is read from its own
// transcript (Codex rollout, Claude transcript). Every server here runs on its own temp data, files, session folders and
// Codex home with the fake Codex and the fake Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const repo = path.resolve(import.meta.dirname, '..');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|FAKE)_/.test(k)));
const SOL = 'gpt-6-sol', ASTRA = 'gpt-6-astra';
const sidebarSetup = { model: ASTRA, effort: 'xhigh', confirmStart: true }; // Pocket's default here is Sol at High; the owner picks Astra

async function fixture(t, port, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-picks-cx-')), codexHome = path.join(dir, 'codex-home');
  const secret = randomUUID(), exp = Date.now() + 3600000;
  const owner = { 'content-type': 'application/json', cookie: 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex') };
  let child, logs = '';
  const start = async () => {
    child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_UPDATE_CHECK: '0',
      POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'files'),
      POCKET_TEST_CALLS: path.join(dir, 'calls'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'),
      CODEX_HOME: codexHome, POCKET_CODEX_MODEL: SOL, POCKET_CODEX_EFFORT: 'high',
      FAKE_CODEX_MODELS: JSON.stringify([{id:ASTRA, supportedReasoningEfforts:[{reasoningEffort:'xhigh'}]}]), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
    for (let i = 0; i < 200; i++) { if (child.exitCode !== null) break; try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return; } catch { } await sleep(30); }
    if (child.exitCode !== null && /EADDRINUSE/.test(logs) && (start.tries = (start.tries || 0) + 1) < 4) { port += 41; logs = ''; return start(); }
    throw Error('Test server failed: ' + logs);
  };
  const stop = async () => { if (child && child.exitCode === null) { const exit = new Promise(r => child.once('exit', r)); child.kill(); await exit; } };
  const call = async (p, body) => { const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: body ? 'POST' : 'GET', headers: owner, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const read = name => { try { return fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
  const calls = () => read('calls.codex');
  const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(40); } return false; };
  const idle = async id => !(await call(`/session/${id}`)).body?.active;
  t.after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true }); fs.mkdirSync(codexHome, { recursive: true });
  await start();
  const f = { dir, codexHome, call, calls, until, idle, start, stop, logs: () => logs };
  // a reply, then the turn as the fake Codex received it: [model, effort]
  f.reply = async (id, send) => {
    const n = calls().length, r = await send();
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.ok(await until(async () => calls().length === n + 1 && await idle(id || r.body.id)), 'reply finished\n' + logs.slice(-1500));
    const c = calls().at(-1);
    return { id: id || r.body.id, ran: [c.model, c.effort], both: c.collaborationModel };
  };
  f.effective = async id => (await call(`/session/${id}`)).body.effective;
  f.begin = (more = {}) => () => call('/new', { cwd: repo, provider: 'codex', text: 'first', clientMessageId: randomUUID(), ...(more.voiceSidebar?sidebarSetup:{}), ...more });
  f.send = (id, more = {}) => () => call(`/session/${id}/message`, { text: 'reply', clientMessageId: randomUUID(), ...more });
  // the same for a Claude conversation: the launch as the fake Claude recorded it
  f.claude = async (id, send) => {
    const n = read('calls').length, r = await send();
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.ok(await until(async () => read('calls').length === n + 1 && await idle(id || r.body.id)), 'reply finished\n' + logs.slice(-1500));
    return { ...read('calls').at(-1), id: id || r.body.id };
  };
  // What conversations from before 1.161.1 look like after a release: Pocket restarted, no record, no process.
  f.forget = async (ids, pids = [], between = () => {}) => {
    await stop();
    const metaFile = path.join(dir, 'data', 'session-meta.json'), meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    for (const id of ids) { assert.ok(meta[id].effective, 'recorded'); delete meta[id].effective; }
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    for (const pid of pids) { try { process.kill(pid); } catch { } assert.ok(await until(async () => { try { process.kill(pid, 0); return false; } catch { return true; } }), 'process gone'); }
    between();
    await start();
  };
  // the thread's rollout as the Codex CLI writes it: one turn_context a turn, the last one being what it last ran on
  f.rollout = (id, turns) => {
    const day = path.join(codexHome, 'sessions', '2026', '12', '12'); fs.mkdirSync(day, { recursive: true });
    fs.writeFileSync(path.join(day, `rollout-2026-12-12T18-53-38-${id.replace(/^cx:/, '')}.jsonl`),
      turns.map(([model, effort]) => JSON.stringify({ timestamp: new Date().toISOString(), type: 'turn_context', payload: { cwd: repo, model, effort, summary: 'none' } })
        + '\n' + JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'user_message', message: 'turn_context is only a word here' } })).join('\n') + '\n');
  };
  return f;
}

test('a Codex conversation started on Astra stays on Astra when another device replies with no pick', async t => {
  const f = await fixture(t, 18761);
  const first = await f.reply(null, f.begin({ model: ASTRA, effort: 'xhigh' }));
  const id = first.id;
  assert.deepEqual(first.ran, [ASTRA, 'xhigh'], 'the start ran what was picked');
  const picked = { model: ASTRA, effort: 'xhigh', chosen: { model: true, effort: true } };
  assert.deepEqual(await f.effective(id), picked, 'the conversation says what it runs on, for any device that opens it');
  // the phone: a browser with no saved pick for this conversation sends neither field
  const phone = await f.reply(id, f.send(id));
  assert.deepEqual(phone.ran, [ASTRA, 'xhigh'], 'a reply with no model and no effort did not fall to the Sol default');
  assert.equal(phone.both, ASTRA, 'and the collaboration model agrees');
  // or names both as Default
  assert.deepEqual((await f.reply(id, f.send(id, { model: 'default', effort: 'default' }))).ran, [ASTRA, 'xhigh']);
  // a suggested-reply tap sends the same body as a typed message; a queued reply behind a running one keeps it too
  assert.deepEqual((await f.reply(id, f.send(id, { mode: 'auto' }))).ran, [ASTRA, 'xhigh']);
  assert.deepEqual(await f.effective(id), picked);
  // a restart of Pocket (a release) keeps the record
  await f.stop(); await f.start();
  assert.deepEqual(await f.effective(id), picked, 'kept across a restart');
  assert.deepEqual((await f.reply(id, f.send(id))).ran, [ASTRA, 'xhigh'], 'the first reply after the restart still runs Astra');
});

test('on Codex a pick replaces the kept one and is kept in turn; Default on purpose goes back to the default', async t => {
  const f = await fixture(t, 18762);
  const id = (await f.reply(null, f.begin({ model: ASTRA, effort: 'xhigh' }))).id;
  // the owner picks Sol at Medium on some device: it applies, and the next device's Default reply keeps it
  assert.deepEqual((await f.reply(id, f.send(id, { model: SOL, effort: 'medium' }))).ran, [SOL, 'medium']);
  assert.deepEqual(await f.effective(id), { model: SOL, effort: 'medium', chosen: { model: true, effort: true } });
  assert.deepEqual((await f.reply(id, f.send(id))).ran, [SOL, 'medium']);
  // a pick of one keeps the other
  assert.deepEqual((await f.reply(id, f.send(id, { model: ASTRA }))).ran, [ASTRA, 'medium']);
  // Default chosen in the panel on purpose (resetPick) lets go of the pick: the conversation follows the default again
  assert.deepEqual((await f.reply(id, f.send(id, { resetPick: ['model', 'effort'] }))).ran, [SOL, 'high']);
  assert.deepEqual(await f.effective(id), { model: SOL, effort: 'high', chosen: { model: false, effort: false } });
  assert.deepEqual((await f.reply(id, f.send(id))).ran, [SOL, 'high']);
});

test('a Codex conversation started on Default records the default as not chosen and follows a changed default', async t => {
  const f = await fixture(t, 18763);
  const first = await f.reply(null, f.begin());
  assert.deepEqual(first.ran, [SOL, 'high']);
  assert.deepEqual(await f.effective(first.id), { model: SOL, effort: 'high', chosen: { model: false, effort: false } });
});

test('a Codex conversation from before this release keeps the model its rollout says it last ran on', async t => {
  const f = await fixture(t, 18764);
  const id = (await f.reply(null, f.begin({ model: ASTRA, effort: 'xhigh' }))).id;
  await f.forget([id], [], () => f.rollout(id, [[SOL, 'high'], [ASTRA, 'xhigh']]));
  // any device that opens it is told Astra, and a reply with no pick runs Astra
  assert.deepEqual(await f.effective(id), { model: ASTRA, effort: 'xhigh', chosen: { model: true, effort: true } });
  assert.deepEqual((await f.reply(id, f.send(id))).ran, [ASTRA, 'xhigh'], 'the first reply after the release did not fall to Sol');
  assert.deepEqual((await f.reply(id, f.send(id, { model: 'default', effort: 'default' }))).ran, [ASTRA, 'xhigh']);
  // and it is still the owner's to change
  assert.deepEqual((await f.reply(id, f.send(id, { resetPick: ['model', 'effort'] }))).ran, [SOL, 'high']);
});

test('an older Codex conversation is read before its first reply too, with no app having opened it', async t => {
  const f = await fixture(t, 18765);
  const id = (await f.reply(null, f.begin({ model: ASTRA }))).id;
  await f.forget([id], [], () => f.rollout(id, [[ASTRA, 'high']]));
  assert.deepEqual((await f.reply(id, f.send(id))).ran, [ASTRA, 'high']);
  assert.deepEqual(await f.effective(id), { model: ASTRA, effort: 'high', chosen: { model: true, effort: false } }, 'the model was a pick; High is the default here');
});

test('an older Codex conversation that ran on the default, or has no rollout, is not labelled and follows the default', async t => {
  const f = await fixture(t, 18766);
  const a = (await f.reply(null, f.begin())).id, b = (await f.reply(null, f.begin({ model: ASTRA }))).id;
  await f.forget([a, b], [], () => f.rollout(a, [[SOL, 'high']])); // b has no rollout
  assert.equal(await f.effective(a), null);
  assert.equal(await f.effective(b), null, 'unknown stays unknown');
  assert.deepEqual((await f.reply(a, f.send(a))).ran, [SOL, 'high']);
  assert.deepEqual((await f.reply(b, f.send(b))).ran, [SOL, 'high']);
});

test('a Claude conversation from before this release keeps the model its transcript says it last ran on', async t => {
  const OPUS = 'claude-opus-5-5[1m]', FABLE = 'claude-fable-5-1[1m]';
  const f = await fixture(t, 18767, { POCKET_CLAUDE_MODEL: OPUS, POCKET_CLAUDE_EFFORT: 'high' });
  const begin = () => f.call('/new', { cwd: repo, text: 'first', clientMessageId: randomUUID() });
  const first = await f.claude(null, begin), other = await f.claude(null, begin);
  assert.equal(first.model, OPUS, 'started on the default');
  const transcript = id => fs.readdirSync(path.join(f.dir, 'sessions')).map(d => path.join(f.dir, 'sessions', d, id + '.jsonl')).find(p => fs.existsSync(p));
  const said = (id, model, more = {}) => fs.appendFileSync(transcript(id), JSON.stringify({ type: 'assistant', sessionId: id, ...more, message: { role: 'assistant', model, content: [{ type: 'text', text: 'Earlier reply.' }] } }) + '\n');
  await f.forget([first.id, other.id], [first.pid, other.pid], () => {
    // the first one last ran on Fable (a transcript spells it without the window suffix); a subagent's model and a synthetic line after it do not count
    said(first.id, 'claude-fable-5-1'); said(first.id, 'claude-haiku-5-5', { isSidechain: true }); said(first.id, '<synthetic>');
    said(other.id, 'claude-opus-5-5'); // the other ran on what is the default
  });
  assert.deepEqual(await f.effective(first.id), { model: FABLE, effort: null, chosen: { model: true, effort: false }, unknown: ['effort'] }, 'the effort is marked as not known, so a device keeps its own pick for it');
  assert.equal(await f.effective(other.id), null, 'a conversation on the default is not labelled');
  const reply = await f.claude(first.id, f.send(first.id));
  assert.deepEqual([reply.model, reply.effort], [FABLE, 'high'], 'a reply with no pick stayed on Fable; the effort, which no transcript records, is the default');
  assert.deepEqual(await f.effective(first.id), { model: FABLE, effort: 'high', chosen: { model: true, effort: false } }, 'after a reply the record is that reply');
  assert.equal((await f.claude(other.id, f.send(other.id))).model, OPUS);
  assert.equal((await f.claude(first.id, f.send(first.id, { resetPick: ['model'] }))).model, OPUS, 'Default on purpose still goes back');
});

test('voice sidebar starts one isolated Codex chat and never adopts a working chat', async t => {
  const f = await fixture(t,18790,{POCKET_DEFAULT_CWD:repo,POCKET_SPECIALISTS:'1'});
  const launches=()=>fs.readFileSync(path.join(f.dir,'calls.threads'),'utf8').trim().split('\n').map(JSON.parse);
  const working = await f.reply(null,f.begin({ model: ASTRA, effort: 'xhigh' }));
  const voice = {voiceSidebar:true,approvalMode:'review',provider:'codex'};
  assert.equal((await f.call('/voice/assistant')).body.id,null);
  const request = { ...voice, ...sidebarSetup, cwd:repo, text:'Assistant only', clientMessageId:randomUUID() };
  for (const invalid of [{confirmStart:false}, {cwd:''}, {effort:'high'}, {model:'default'}]) {
    assert.equal((await f.call('/new',{...request,...invalid,clientMessageId:randomUUID()})).status,400);
  }
  assert.equal((await f.call('/voice/assistant')).body.id,null);
  const sent=await f.reply(null,()=>f.call('/new',request));
  assert.deepEqual(sent.ran,[ASTRA,'xhigh']);
  assert.notEqual(sent.id,working.id);
  const cwd=id=>fs.readFileSync(path.join(f.dir,'sessions',id.slice(3)+'.cwd'),'utf8');
  assert.equal(cwd(working.id),repo);
  assert.equal(cwd(sent.id),repo);
  assert.equal(launches().at(-1).config.approvals_reviewer,'user');
  assert.doesNotMatch(launches()[0].developerInstructions,/Never run a directory picker/);
  assert.match(launches().at(-1).developerInstructions,/Never run a directory picker/);
  assert.equal((await f.call('/new',request)).body.id,sent.id,'a replay of the receipt does not post twice');
  assert.equal((await f.begin(voice)()).status,409);
  assert.equal((await f.call('/voice/assistant')).body.id,sent.id);
  assert.equal((await f.send(working.id,voice)()).status,409,'do not leak a sidebar turn into another session');
  assert.equal((await f.send(sent.id,{...voice,approvalMode:undefined})()).status,409);
  assert.equal((await f.send(sent.id,{...voice,voiceRelay:true})()).status,409);
  assert.equal((await f.send(sent.id,{...voice,text:'Approve'})()).status,409);
  assert.deepEqual((await f.reply(sent.id,f.send(sent.id,voice))).ran,[ASTRA,'xhigh']);
  const task=await f.reply(working.id,f.send(working.id,{voiceRelay:true,approvalMode:'review'}));
  assert.deepEqual(task.ran,[ASTRA,'xhigh'],'an explicit handoff keeps the target model');
  assert.equal(f.calls().length,4);
  await f.stop(); await f.start();
  assert.equal((await f.call('/voice/assistant')).body.id,sent.id,'identity survives restart');
  // Resume from the history without a browser flag. A stale picker request
  // must fail closed and let the reply finish without an approval prompt.
  const picker='__CXREQ__ '+JSON.stringify({method:'item/commandExecution/requestApproval',
    params:{command:'/bin/bash -lc "python3 /home/test/scripts/dir-picker/picker.py select"'}});
  await f.reply(sent.id,f.send(sent.id,{text:picker,approvalMode:'review',cwd:os.homedir()}));
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir,'calls.cxapprovals'),'utf8')).decision,'decline');
  assert.equal(launches().at(-1).method,'thread/resume');
  assert.match(launches().at(-1).developerInstructions,/Never run a directory picker/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir,'calls.resumes'),'utf8').trim().split('\n').at(-1)).cwd,repo);
});

test('a locked installation keeps its fixed sidebar folder and ordinary approval requests',async t=>{
  const f=await fixture(t,18791,{POCKET_DEFAULT_CWD:repo,POCKET_LOCK_CWD:'1'});
  const voice={voiceSidebar:true,provider:'codex',approvalMode:'review'};
  assert.equal((await f.begin({...voice,cwd:os.tmpdir()})()).status,400);
  const sent=await f.reply(null,f.begin(voice));
  assert.equal(fs.readFileSync(path.join(f.dir,'sessions',sent.id.slice(3)+'.cwd'),'utf8'),repo);
  assert.equal((await f.send(sent.id,{...voice,text:'__CMDAPPROVAL__'})()).status,202);
  assert.ok(await f.until(async()=> (await f.call('/voice/assistant')).body.state?.approvals===1));
  assert.equal((await f.call('/voice/conversations')).body.sessions.find(s=>s.id===sent.id)?.activity,'input');
});

test('signed-in sidebar uses normal Full access on start and resume, without granting approvals by speech',async t=>{
  const f=await fixture(t,18792,{POCKET_APPROVAL_MODE:'full',POCKET_ALLOW_FULL_ACCESS:'1'});
  const latest=()=>JSON.parse(fs.readFileSync(path.join(f.dir,'calls.threads'),'utf8').trim().split('\n').at(-1));
  const voice={voiceSidebar:true,approvalMode:'full'};
  assert.equal((await f.begin({voiceSidebar:true})()).status,403,'require an explicit call mode');
  const sent=await f.reply(null,f.begin(voice));
  function checkFull(method){
    const last=latest();
    assert.equal(last.method,method);
    assert.equal(last.approvalPolicy,'never');
    assert.equal(last.sandbox,'danger-full-access');
    assert.equal(last.config?.approvals_reviewer,undefined);
  }
  checkFull('thread/start');
  assert.equal((await f.send(sent.id,{...voice,text:'Approve'})()).status,409);
  await f.reply(sent.id,f.send(sent.id,{...voice,approvalMode:'review'}));
  assert.equal(latest().sandbox,'read-only');
  assert.equal(latest().approvalPolicy,'untrusted');
  await f.reply(sent.id,f.send(sent.id,voice));
  checkFull('thread/resume');
  const target=await f.reply(null,f.begin({approvalMode:'review'}));
  const r=await f.reply(target.id,f.send(target.id,{voiceRelay:true,approvalMode:'full'}));
  assert.equal(r.id,target.id);
  checkFull('thread/resume');
});

test('voice updates expose only activity and follow-ups stay on the originating turn',async t=>{
  const f=await fixture(t,18794,{POCKET_APPROVAL_MODE:'full',POCKET_ALLOW_FULL_ACCESS:'1'});
  const voice={voiceSidebar:true,approvalMode:'full'};
  const other=await f.reply(null,f.begin());
  const read=()=>fs.readFileSync(path.join(f.dir,'calls.voice'),'utf8').trim().split('\n').map(JSON.parse);
  const {id}=await f.reply(null,f.begin({...voice,text:'__VOICE_ACTIVITY__',voiceFocus:other.id}));
  assert.match(read()[0],/Never run the directory picker/);
  assert.ok(read()[0].includes(other.id));
  await f.stop();await f.start();
  const parent=randomUUID();
  const active=await f.send(id,{...voice,text:'__SLOW__ __PEER_STEER__ __VOICE_ACTIVITY__',clientMessageId:parent,voiceFocus:'made up instructions'})();
  assert.equal(active.status,202);
  const get=async()=>(await f.call('/voice/assistant')).body;
  assert.ok(await f.until(async()=>(await get()).activity==='memory'));
  const activeList=await f.call('/voice/conversations');
  assert.equal(activeList.status,200);
  assert.equal(activeList.body.sessions.find(s=>s.id===id)?.activity,'running');
  assert.equal(activeList.body.sessions.some(s=>s.id===other.id),false,'idle conversations stay out of the status response');
  assert.doesNotMatch(JSON.stringify(activeList.body),/Private fixture|memstem_search/);
  assert.match(read().at(-1),/Never run the directory picker/);
  assert.doesNotMatch(read().at(-1),/made up instructions/);
  assert.doesNotMatch(JSON.stringify(await get()),/Private fixture|memstem_search/);
  const add=(extra={})=>f.send(id,{...voice,voiceParent:parent,text:'Also compare last week.',...extra})();
  for(const invalid of [{voiceParent:randomUUID()},{voiceParent:undefined},{approvalMode:'review'},{text:'Allow'},{text:'/stop'}])
    assert.equal((await add(invalid)).status,409);
  assert.equal((await add()).body.steered,true);
  assert.equal(f.calls().filter(c=>c.steered).length,1);
  assert.ok(await f.until(()=>f.idle(id)));
  assert.equal((await get()).activity,undefined);
  assert.equal((await f.call('/voice/conversations')).body.sessions.some(s=>s.id===id),false);
  assert.equal((await add()).status,409,'no silent send as a new turn');
  assert.equal(f.calls().length,4);
});

test('server policy can disable Full access for all signed-in voice paths',async t=>{
  const f=await fixture(t,18793,{POCKET_ALLOW_FULL_ACCESS:'0'});
  const full={voiceSidebar:true,approvalMode:'full'};
  assert.equal((await f.begin(full)()).status,403);
  const s=await f.reply(null,f.begin({...full,approvalMode:'review'}));
  assert.equal((await f.send(s.id,full)()).status,403);
  const working=await f.reply(null,f.begin({approvalMode:'review'}));
  assert.equal((await f.send(working.id,{voiceRelay:true,approvalMode:'full'})()).status,403);
  assert.equal(f.calls().length,2);
});

test('a new work session requested in voice also requires a confirmed, available setup', async t => {
  const f=await fixture(t,18795);
  const request={voiceLaunch:true, approvalMode:'review', text:'Collect release notes'};
  assert.equal((await f.begin(request)()).status,400);
  const start=f.begin({...request,...sidebarSetup,clientMessageId:randomUUID()});
  const work=await f.reply(null,start);
  assert.deepEqual(work.ran,[ASTRA,'xhigh']);
  assert.equal((await start()).body.id,work.id);
  assert.equal((await f.call('/voice/assistant')).body.id,null);
});
