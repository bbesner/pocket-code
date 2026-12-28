// The backup model's profile fields, owner routes and pocket-agent flags (docs/plans/agent-backup-model.md, 3.1, 4.9 and 5):
// T11, T48, T49. On the real server.mjs with the fake Claude and Codex CLIs. Model names come from the API, never from here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { cleanProfile, BACKUP_FIELDS } from '../specialist.mjs';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE|AGY)_/.test(k)));
const levels = list => list.map(reasoningEffort => ({ reasoningEffort }));
const CODEX_LIST = [
  { id: 'gpt-6-astra', displayName: 'GPT-6 Astra', supportedReasoningEfforts: levels(['low', 'medium', 'high', 'xhigh']) },
  { id: 'gpt-6-sol', displayName: 'GPT-6 Sol', supportedReasoningEfforts: levels(['low', 'medium', 'high']) },
];
const SAME = /Choose a backup that differs from the agent's own model\./;

async function boot(t, env = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentbackup-cli-')));
  const home = path.join(dir, 'home'), cwd = path.join(home, 'work'), data = path.join(dir, 'data');
  for (const d of [cwd, path.join(dir, 'sessions'), data]) fs.mkdirSync(d, { recursive: true });
  const secret = 'agent-backup-cli', exp = Date.now() + 3600_000;
  const cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...cleanEnv(), HOME: home, PORT: String(await freePort()), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_CLI_UPDATES: '0', POCKET_UPDATE_CHECK: '0',
    POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data,
    POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), POCKET_TEST_CALLS: path.join(dir, 'calls'), POCKET_SPECIALISTS: '1', FAKE_CODEX_MODELS: JSON.stringify(CODEX_LIST),
    CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'), ...env } });
  let logs = ''; child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  const exited = new Promise(r => child.once('exit', r));
  t.after(async () => { child.kill('SIGKILL'); await exited; killStrays(data); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  let port; for (let i = 0; i < 400 && !port; i++) { port = /listening on 127\.0\.0\.1:(\d+)/.exec(logs)?.[1]; if (!port) await sleep(30); }
  assert.ok(port, logs);
  const call = async (p, body, headers = { cookie }) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: body ? 'POST' : 'GET', headers: { ...headers, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
    return { status: r.status, body: await r.json() };
  };
  const ok = async (...args) => { const r = await call(...args); assert.ok(r.status < 300, args[0] + ' ' + r.status + ' ' + JSON.stringify(r.body)); return r.body; };
  const until = async (fn, what) => { for (let i = 0; i < 300; i++) { const v = await fn(); if (v) return v; await sleep(50); } throw Error('timed out waiting for ' + what + ': ' + logs.slice(-2000)); };
  const calls = () => { try { return fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  // A reply the owner started, still running, and its runner token.
  const reply = async approvalMode => {
    const { id } = await ok('/new', { provider: 'claude', cwd, text: 'work on the agents __HANG__', approvalMode });
    return { id, token: await until(() => calls().filter(c => c.id === id).at(-1)?.runnerToken, 'the runner token') };
  };
  const bearer = token => ({ authorization: 'Bearer ' + fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim(), ...(token && { 'x-pocket-runner': token }) });
  const cli = (args, token) => new Promise(resolve => {
    const c = spawn(process.execPath, [path.join(repo, 'scripts/pocket-agent.mjs'), ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: home, POCKET_DATA_DIR: data, POCKET_ENV_FILE: '', ...(token ? { POCKET_RUNNER_TOKEN: token } : {}) } });
    let out = '', err = '';
    c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { err += d; });
    c.on('close', code => resolve({ code, out, err }));
  });
  const run = async (args, token) => { const r = await cli(args, token); assert.equal(r.code, 0, args.join(' ') + '\n' + r.err); return r.out; };
  // What specialists.json holds for one agent: only the backup fields that are set.
  const stored = id => {
    const { profile } = JSON.parse(fs.readFileSync(path.join(data, 'specialists.json'), 'utf8')).agents.find(a => a.id === id);
    return Object.fromEntries(BACKUP_FIELDS.filter(k => k in profile).map(k => [k, profile[k]]));
  };
  const models = async () => {
    const claude = (await ok('/claude/models')).models, codex = (await ok('/codex/models')).models;
    const pick = (list, re) => list.find(m => re.test(m.id));
    return { opus: pick(claude, /opus/), sonnet: pick(claude, /sonnet/), astra: pick(codex, /astra/), sol: pick(codex, /sol/) };
  };
  const turnOn = value => ok('/automation/settings', { group: 'agentBackup', values: { agentBackup: value } });
  return { data, call, ok, reply, bearer, cli, run, stored, models, turnOn, cookie };
}

test('T11: the profile keeps only the backup fields that are set, and refuses a wrong combination', () => {
  const base = { name: 'Mira', avatar: 'M', duty: 'Counts' };
  const kept = extra => { const p = cleanProfile({ ...base, ...extra }); return Object.fromEntries(BACKUP_FIELDS.filter(k => k in p).map(k => [k, p[k]])); };
  assert.deepEqual(kept({}), {});
  assert.deepEqual(kept({ backup: '', backupEngine: 'codex', backupModel: 'x', backupEffort: 'high' }), {});
  assert.deepEqual(kept({ backup: 'off', backupEngine: 'codex', backupModel: 'x' }), { backup: 'off' });
  assert.deepEqual(kept({ backup: 'custom', backupEngine: 'codex', backupModel: '', backupEffort: 'default' }), { backup: 'custom', backupEngine: 'codex' });
  assert.deepEqual(kept({ backup: 'custom', backupEngine: 'codex', backupModel: 'some-model', backupEffort: 'high' }),
    { backup: 'custom', backupEngine: 'codex', backupModel: 'some-model', backupEffort: 'high' });
  for (const bad of [{ backup: 'sometimes' }, { backup: 'custom' }, { backup: 'custom', backupEngine: 'nope' },
    { backup: 'custom', backupEngine: 'codex', backupModel: 'a b' }, { backup: 'custom', backupEngine: 'codex', backupEffort: 'very high' }])
    assert.throws(() => cleanProfile({ ...base, ...bad }), Error, JSON.stringify(bad));
});

test('T11: a chosen backup equal to the main model is refused on save; one no longer offered can still be edited around', { timeout: 90_000 }, async t => {
  const s = await boot(t), m = await s.models();
  await s.turnOn(true);
  const made = await s.ok('/specialists', { name: 'Mira', avatar: 'M', duty: 'Counts', instructions: 'Count.', engine: 'claude', model: m.opus.id });
  assert.deepEqual(s.stored(made.id), {}, 'an untouched agent stores no backup field');
  const save = patch => s.call(`/specialists/${made.id}/profile`, patch);
  const refused = async (patch, re) => { const r = await save(patch); assert.equal(r.status, 400, JSON.stringify(patch)); assert.match(r.body.error, re); };
  await refused({ backup: 'custom', backupEngine: 'claude', backupModel: m.opus.id }, SAME);
  await refused({ backup: 'custom', backupEngine: 'claude' }, SAME); // the newest Opus is this agent's own model
  await refused({ backup: 'custom', backupEngine: 'claude', backupModel: 'claude-made-up-1' }, /Claude model menu/);
  await refused({ backup: 'custom', backupEngine: 'codex', backupEffort: 'enormous' }, /reasoning level/);
  await refused({ backup: 'custom', backupEngine: 'acp', backupModel: 'some/model' }, /unavailable/);
  await refused({ backup: 'custom', backupEngine: 'antigravity' }, /background work/);
  assert.deepEqual(s.stored(made.id), {});
  // the same engine with another model is allowed
  const other = await save({ backup: 'custom', backupEngine: 'claude', backupModel: m.sonnet.id, backupEffort: 'low' });
  assert.equal(other.status, 200, JSON.stringify(other.body));
  assert.deepEqual(other.body.profile.backupResolved, { engine: 'claude', model: m.sonnet.id, label: m.sonnet.label, effort: 'low' });
  // and then the agent's own model can't be moved onto it
  await refused({ model: m.sonnet.id }, SAME);
  // a saved backup that is not offered any more does not block another edit
  assert.equal((await save({ backup: 'custom', backupEngine: 'codex', backupModel: 'retired-model', backupEffort: '' })).status, 200);
  const edited = await save({ duty: 'Counts and totals' });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.deepEqual([edited.body.profile.backupModel, edited.body.profile.backupResolved], ['retired-model', { none: 'the backup model is not available' }]);
  // Default and Off clear the chosen one
  assert.equal((await save({ backup: 'off' })).status, 200);
  assert.deepEqual(s.stored(made.id), { backup: 'off' });
  const back = (await save({ backup: '' })).body.profile;
  assert.deepEqual(s.stored(made.id), {});
  assert.deepEqual(BACKUP_FIELDS.map(k => back[k]), ['', '', '', '']);
  assert.deepEqual([back.backupResolved.engine, back.backupResolved.model, back.backupResolved.label], ['codex', m.astra.id, m.astra.label]);
});

test('The preview route answers the signed-in owner for unsaved values, and nothing about a backup is sent while the switch is off', { timeout: 90_000 }, async t => {
  const s = await boot(t), m = await s.models(), route = '/specialists/backup-preview';
  let roster = await s.ok('/specialists');
  assert.equal(roster.backupOn, false);
  assert.ok(!('backupResolved' in roster.agents[0]) && !('backup' in roster.agents[0]));
  assert.deepEqual((await s.ok(route, {})).backupResolved, { none: 'the backup model setting was switched off' });
  await s.turnOn(true);
  roster = await s.ok('/specialists');
  assert.deepEqual([roster.backupOn, roster.backupDefaults], [true, { claude: true, codex: true }]);
  assert.equal(roster.agents[0].backupResolved.model, m.astra.id);
  const preview = async body => (await s.ok(route, body)).backupResolved;
  assert.deepEqual(await preview({ engine: 'claude', model: '', effort: 'high' }), { engine: 'codex', model: m.astra.id, label: m.astra.label, effort: 'high' });
  assert.deepEqual(await preview({ engine: 'codex', effort: 'high' }), { engine: 'claude', model: m.opus.id, label: m.opus.label, effort: 'high' });
  assert.deepEqual(await preview({ engine: 'claude', effort: 'max' }), { engine: 'codex', model: m.astra.id, label: m.astra.label, effort: 'xhigh' }, 'capped to what the model has');
  assert.deepEqual(await preview({ engine: 'acp' }), { none: 'this engine has no default backup' });
  assert.deepEqual(await preview({ engine: 'claude', backup: 'off' }), { none: 'the backup is off for this agent' });
  assert.equal((await s.call(route, { engine: ['claude'] })).status, 400);
  // the owner's cookie and the app itself, like the other owner routes
  assert.equal((await s.call(route, {}, {})).status, 401);
  assert.equal((await s.call(route, {}, s.bearer())).status, 401);
  assert.equal((await s.call(route, {}, { cookie: s.cookie, 'sec-fetch-site': 'cross-site' })).status, 403);
});

test('T48: each flag saves its field, a wrong combination is refused, and show prints the resolved backup', { timeout: 120_000 }, async t => {
  const s = await boot(t), m = await s.models();
  const { token } = await s.reply('full');
  const help = (await s.cli(['help'])).out;
  assert.match(help, /--backup-engine takes claude, codex or acp\s+\(acp is OpenRouter/); assert.match(help, /POCKET_DATA_DIR and PORT as for the server\.\n$/);
  const created = JSON.parse(await s.run(['create', '--name', 'Mira', '--duty', 'Counts', '--engine', 'claude', '--effort', 'high', '--json'], token)).agent;
  const id = created.id, show = () => s.run(['show', id], token), update = (...a) => s.run(['update', id, ...a], token);
  assert.deepEqual(BACKUP_FIELDS.map(k => created[k]), ['', '', '', '']);
  // the switch is off: still shown, and said
  assert.ok((await show()).includes(`\nBackup: ${m.astra.label}, high (default) (switched off on this Pocket)\n`), await show());
  await s.turnOn(true);
  assert.ok((await show()).includes(`\nBackup: ${m.astra.label}, high (default)\n`), await show());
  assert.ok(!(await s.run(['list'], token)).includes('backup'), 'the list says nothing about a default backup');

  await update('--backup', 'off');
  assert.deepEqual(s.stored(id), { backup: 'off' });
  assert.match(await show(), /\nBackup: off\n/); assert.match(await s.run(['list'], token), /claude, high; backup off; /);
  // model or effort alone needs a chosen backup
  const refused = async (args, re) => { const r = await s.cli(args, token); assert.equal(r.code, 1, args.join(' ') + r.out); assert.match(r.err, re); };
  await refused(['update', id, '--backup-effort', 'low'], /Give --backup-engine too\./);
  await refused(['update', id, '--backup-model', m.sol.id], /Give --backup-engine too\./);
  await refused(['create', '--name', 'Ada', '--duty', 'x', '--backup-effort', 'low'], /Give --backup-engine too\./);
  for (const word of ['off', 'default']) await refused(['update', id, '--backup', word, '--backup-engine', 'codex'], /Use either --backup or the --backup-… options\./);
  await refused(['update', id, '--backup', 'custom'], /--backup is off or default/);
  await refused(['update', id, '--backup-engine', 'acp'], /not available here as a backup\. Choose one of: claude, codex\./);
  assert.deepEqual(s.stored(id), { backup: 'off' });

  await update('--backup-engine', 'codex', '--backup-model', m.sol.id, '--backup-effort', 'low');
  assert.deepEqual(s.stored(id), { backup: 'custom', backupEngine: 'codex', backupModel: m.sol.id, backupEffort: 'low' });
  assert.ok((await show()).includes(`\nBackup: ${m.sol.label}, low\n`));
  assert.ok((await s.run(['list'], token)).includes(`; backup ${m.sol.label}; `));
  const json = JSON.parse(await s.run(['show', id, '--json'], token));
  assert.deepEqual(BACKUP_FIELDS.map(k => json[k]), ['custom', 'codex', m.sol.id, 'low']);
  assert.deepEqual(json.backupResolved, { engine: 'codex', model: m.sol.id, label: m.sol.label, effort: 'low' });
  await update('--backup-effort', 'medium');
  assert.equal(s.stored(id).backupEffort, 'medium'); assert.equal(s.stored(id).backupModel, m.sol.id);
  await update('--duty', 'Counts and totals');
  assert.equal(s.stored(id).backupModel, m.sol.id, 'another change leaves the backup alone');
  // a new engine drops the old one's model and level
  await update('--backup-engine', 'claude', '--backup-model', m.sonnet.id);
  assert.deepEqual(s.stored(id), { backup: 'custom', backupEngine: 'claude', backupModel: m.sonnet.id });
  await update('--backup-engine', 'codex');
  assert.deepEqual(s.stored(id), { backup: 'custom', backupEngine: 'codex' });
  await update('--backup', 'default');
  assert.deepEqual(s.stored(id), {});
  // create takes the same flags
  const bea = JSON.parse(await s.run(['create', '--name', 'Bea', '--duty', 'Payables', '--engine', 'codex', '--backup-engine', 'claude', '--json'], token)).agent;
  assert.deepEqual([bea.backup, bea.backupEngine, bea.backupResolved.model], ['custom', 'claude', m.opus.id]);
  // no level anywhere is said in words
  assert.match(await s.run(['show', bea.id], token), /\nBackup: .+, (?:low|medium|high|xhigh|max|the model's own level)\n/);
});

test('T48: show says why there is no backup, and an unknown engine is refused with the ones it takes', { timeout: 60_000 }, async t => {
  const s = await boot(t, { POCKET_CODEX: '0', POCKET_ACP_ENABLE: '1', POCKET_ACP_CMD: process.execPath, POCKET_ACP_ARGS: path.join(repo, 'test/fake-acp.mjs') });
  const { token } = await s.reply('full');
  const roster = await s.ok('/specialists');
  assert.deepEqual([roster.engines, roster.backupDefaults], [['claude', 'acp'], { claude: false, codex: true }], 'two engines, and still no default backup for a Claude agent');
  const wrong = await s.cli(['update', 'sam-seo', '--backup-engine', 'openrouter'], token);
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /The openrouter engine is not available here as a backup\. Choose one of: claude, acp \(OpenRouter\)\./);
  await s.turnOn(true);
  assert.match(await s.run(['show', 'sam-seo'], token), /\nBackup: none \(the backup engine is not available\)\n/);
});

test('T49: a Review actions reply cannot change the backup of a Full access agent; propose-change puts it on a card', { timeout: 120_000 }, async t => {
  const s = await boot(t), m = await s.models();
  await s.turnOn(true);
  const { id: agent } = await s.ok('/specialists', { name: 'Mira', avatar: 'M', duty: 'Counts', instructions: 'Count.', engine: 'claude', effort: 'high', approvalMode: 'full' });
  const { id, token } = await s.reply('review');
  const direct = await s.call('/specialists/agent/update', { id: agent, backup: 'off' }, s.bearer(token));
  assert.deepEqual([direct.status, direct.body.code], [403, 'access_above_reply']);
  const cli = await s.cli(['update', agent, '--backup-engine', 'codex'], token);
  assert.equal(cli.code, 1); assert.match(cli.err, /propose-change/);
  assert.deepEqual(s.stored(agent), {});

  const cards = async () => (await s.ok(`/session/${encodeURIComponent(id)}/pending-approvals`)).items.filter(i => i.kind === 'agent-change');
  const rows = card => card.changes.map(c => `${c.label}: ${c.from} → ${c.to}`);
  const answer = (card, decision = 'allow') => s.call(`/specialists/changes/${encodeURIComponent(card.id)}/answer`, { decision });
  await s.run(['propose-change', agent, '--backup', 'off'], token);
  let [card] = await cards();
  assert.deepEqual(rows(card), [`Backup: Default (${m.astra.label}) → Off`]);
  assert.deepEqual(s.stored(agent), {}, 'nothing changes before the owner answers');
  assert.equal((await s.call(`/specialists/changes/${encodeURIComponent(card.id)}/answer`, { decision: 'allow' }, s.bearer(token))).status, 401);
  assert.equal((await answer(card)).status, 200);
  assert.deepEqual(s.stored(agent), { backup: 'off' });

  await s.run(['propose-change', agent, '--backup-engine', 'codex', '--backup-model', m.sol.id, '--backup-effort', 'low'], token);
  [card] = await cards();
  assert.deepEqual(rows(card), [`Backup: Off → A chosen model (${m.sol.label})`, 'Backup engine: (none) → Codex', `Backup model: (none) → ${m.sol.id}`, 'Backup reasoning: (none) → low']);
  assert.equal((await answer(card)).status, 200);
  assert.deepEqual(s.stored(agent), { backup: 'custom', backupEngine: 'codex', backupModel: m.sol.id, backupEffort: 'low' });

  // a new engine shows the model and level it drops, and a card about a backup that has moved since is stale
  await s.run(['propose-change', agent, '--backup-engine', 'claude', '--backup-model', m.sonnet.id], token);
  [card] = await cards();
  assert.ok(rows(card).includes('Backup reasoning: low → Same as the agent'), rows(card).join('\n'));
  assert.ok(rows(card).includes('Backup engine: Codex → Claude'));
  assert.equal((await s.call(`/specialists/${agent}/profile`, { backupEffort: 'medium' })).status, 200);
  const stale = await answer(card);
  assert.deepEqual([stale.status, stale.body.code], [409, 'stale']);
  assert.match(stale.body.error, /Backup reasoning/);
  const same = await s.cli(['propose-change', agent, '--backup-engine', 'codex', '--backup-model', m.sol.id, '--backup-effort', 'medium'], token);
  assert.equal(same.code, 1); assert.match(same.err, /already match/);
});
