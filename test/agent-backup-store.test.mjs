// A backup model for agents, the parts under the server (docs/plans/agent-backup-model.md): which backup an agent has
// (agent-backup.mjs resolveBackup), what follows each kind of ending, the backup's text, the owner's words, the run
// store's backup fields and writes (job-keys.mjs), the tool flag on a Codex and an OpenRouter turn, the fakes' one-engine
// failures, and the setting, which is off and not shown while Agents is off.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import * as B from '../agent-backup.mjs';
import { JobKeyStore, KEEP, runView } from '../job-keys.mjs';
import * as auto from '../automation.mjs';
import { startAcpTurn, acpSessions, acpTurns } from '../acp.mjs';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));
const tmp = t => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentbackup-'))); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })); return d; };

// ---------- resolveBackup ----------
const ASTRA = { id: 'gpt-6-astra', efforts: ['low', 'medium', 'high', 'xhigh'] };
const deps = (over = {}) => ({
  featureOn: () => true, engines: () => ['claude', 'codex', 'acp'], defaultEngine: () => 'claude', takesUnattended: e => e !== 'antigravity',
  codexOn: () => true, claudeInstalled: () => true, codexModelsRead: () => true, codexModels: () => [ASTRA, { id: 'gpt-6-sol', efforts: ['low', 'high'] }],
  newestAstra: () => 'gpt-6-astra', newestOpus: () => 'claude-opus-9', codexSuccessor: id => id === 'gpt-5-astra' ? 'gpt-6-astra' : id,
  claudeSuccessor: id => id === 'claude-opus-8' ? 'claude-opus-9' : null, claudeOffered: id => ['claude-opus-9', 'claude-sonnet-9'].includes(id),
  capEffort: (e, max) => max && ['low', 'medium', 'high', 'xhigh', 'max'].indexOf(e) > ['low', 'medium', 'high', 'xhigh', 'max'].indexOf(max) ? max : e, maxEffort: () => null,
  pocketDefault: e => e === 'claude' ? { model: 'claude-sonnet-9', effort: 'medium' } : { model: 'gpt-6-sol', effort: 'high' },
  modelLabel: (e, id) => ({ 'gpt-6-astra': 'GPT Astra', 'claude-opus-9': 'Claude Opus' })[id] || null, ...over,
});
const resolve = (profile, over) => B.resolveBackup(profile, deps(over));

test('T4, T5: a Claude agent falls back to the newest Astra, a Codex agent to the newest Opus', () => {
  assert.deepEqual(resolve({ engine: 'claude', effort: 'high' }), { engine: 'codex', model: 'gpt-6-astra', effort: 'high', label: 'GPT Astra' });
  assert.deepEqual(resolve({ engine: 'codex', effort: 'low' }), { engine: 'claude', model: 'claude-opus-9', effort: 'low', label: 'Claude Opus' });
  assert.equal(resolve({}).engine, 'codex', 'no engine named: the default engine is the main one');
  assert.equal(resolve({}).effort, 'medium', "and the main engine's default effort");
});

test('T6: a newer Astra is used as soon as it is listed; nothing is saved on the profile', () => {
  const profile = Object.freeze({ engine: 'claude', effort: 'high' });
  assert.equal(resolve(profile).model, 'gpt-6-astra');
  const r = resolve(profile, { newestAstra: () => 'gpt-7-astra', codexModels: () => [{ id: 'gpt-7-astra', efforts: ['high'] }] });
  assert.deepEqual([r.model, r.label], ['gpt-7-astra', 'gpt-7-astra'], 'a model without a label shows its id');
});

test('T7: the effort is the highest the backup model has that is not above the one asked', () => {
  assert.equal(resolve({ engine: 'claude', effort: 'max' }).effort, 'xhigh');
  assert.equal(resolve({ engine: 'codex', effort: 'ultra' }).effort, 'max', 'ultra is max on Claude');
  assert.equal(resolve({ engine: 'codex', effort: 'minimal' }).effort, 'low', 'all above: the lowest');
  assert.equal(resolve({ engine: 'codex', effort: 'ultra' }, { maxEffort: () => 'high' }).effort, 'high', 'the managed policy caps it');
  assert.equal(resolve({ engine: 'claude', effort: 'high' }, { codexModels: () => [{ id: 'gpt-6-astra' }] }).effort, 'high', 'no list of levels: as asked');
  assert.equal(B.fitEffort('high', ['low', 'medium']), 'medium');
  assert.equal(B.fitEffort('strange', ['low']), '');
  assert.equal(B.fitEffort('default', ['low']), '');
});

test('A chosen backup: its engine, model and effort; replaced models run as their successor', () => {
  assert.deepEqual(resolve({ engine: 'claude', effort: 'low', backup: 'custom', backupEngine: 'codex', backupModel: 'gpt-6-sol', backupEffort: 'high' }), { engine: 'codex', model: 'gpt-6-sol', effort: 'high', label: 'gpt-6-sol' });
  assert.equal(resolve({ engine: 'claude', backup: 'custom', backupEngine: 'codex', backupModel: 'gpt-5-astra' }).model, 'gpt-6-astra');
  assert.equal(resolve({ engine: 'codex', backup: 'custom', backupEngine: 'claude', backupModel: 'claude-opus-8' }).model, 'claude-opus-9');
  assert.equal(resolve({ engine: 'acp', model: 'maker/one', effort: 'high', backup: 'custom', backupEngine: 'claude' }).model, 'claude-opus-9', 'no model chosen: the newest');
  assert.equal(resolve({ engine: 'claude', model: 'claude-sonnet-9', backup: 'custom', backupEngine: 'claude', backupModel: 'claude-opus-9' }).model, 'claude-opus-9', 'the same engine with another model is allowed');
  assert.deepEqual(resolve({ engine: 'claude', effort: 'high', backup: 'custom', backupEngine: 'acp', backupModel: 'maker/one' }), { engine: 'acp', model: 'maker/one', effort: 'high', label: 'maker/one' });
});

test('No backup: each why code, and not_loaded while the Codex list is unread (T10)', () => {
  const none = (code, profile, over) => assert.deepEqual(resolve(profile, over), { none: code });
  none('feature_off', { engine: 'claude' }, { featureOn: () => false });
  none('feature_off', { engine: 'claude', backup: 'off' }, { featureOn: () => false });
  none('agent_off', { engine: 'claude', backup: 'off' });
  none('no_default', { engine: 'acp' });
  none('engine_unavailable', { engine: 'claude' }, { codexOn: () => false });
  none('engine_unavailable', { engine: 'codex' }, { claudeInstalled: () => false });
  none('engine_unavailable', { engine: 'claude', backup: 'custom' });
  none('engine_unavailable', { engine: 'claude', backup: 'custom', backupEngine: 'codex' }, { engines: () => ['claude'] });
  none('engine_unavailable', { engine: 'claude', backup: 'custom', backupEngine: 'antigravity' }, { engines: () => ['claude', 'antigravity'] });
  none('model_unavailable', { engine: 'codex' }, { newestOpus: () => null });
  none('model_unavailable', { engine: 'claude' }, { newestAstra: () => null });
  none('model_unavailable', { engine: 'codex', backup: 'custom', backupEngine: 'claude', backupModel: 'claude-gone-1' });
  none('model_unavailable', { engine: 'claude', backup: 'custom', backupEngine: 'codex', backupModel: 'gpt-gone' });
  none('model_unavailable', { engine: 'claude', backup: 'custom', backupEngine: 'acp' });
  none('not_loaded', { engine: 'claude' }, { codexModelsRead: () => false, newestAstra: () => null, codexModels: () => [] });
  none('same_model', { engine: 'claude', model: 'claude-opus-9', backup: 'custom', backupEngine: 'claude' });
  none('same_model', { engine: 'claude', model: 'claude-opus-8[1m]', backup: 'custom', backupEngine: 'claude' }, { claudeSuccessor: id => /opus-8/.test(id) ? 'claude-opus-9' : null });
  none('same_model', { engine: 'claude', backup: 'custom', backupEngine: 'claude', backupModel: 'claude-sonnet-9' }); // the agent runs the default
  none('same_model', { engine: 'codex', model: 'gpt-5-astra', backup: 'custom', backupEngine: 'codex', backupModel: 'gpt-6-astra' });
});

// ---------- the decision ----------
const YES = { engine: 'codex', model: 'gpt-6-astra', effort: 'high', label: 'GPT Astra' };
const decide = (o = {}) => B.decideEnd({ agentRun: true, on: true, status: 'failed', outcome: 'error', run: {}, info: { usedTools: 'no' }, resolved: YES, at: '2026-01-02T03:04:05Z', ...o });

test('Not an agent run, or the switch off: today\'s code; a run that already has backup fields is still settled', () => {
  assert.deepEqual(decide({ agentRun: false }), { action: 'today' });
  assert.deepEqual(decide({ agentRun: false, run: { backupOf: 'jr-1' } }), { action: 'today' });
  assert.deepEqual(decide({ on: false }), { action: 'today' });
  assert.deepEqual(decide({ on: false, status: 'done', outcome: 'ok' }), { action: 'today' });
  assert.equal(decide({ on: false, run: { backupOf: 'jr-1' } }).cls, 'C17');
  assert.equal(decide({ on: false, run: { backup: { state: 'pending' } }, resolved: { none: 'feature_off' } }).why, 'feature_off');
});

test('Each failure class: who gets a backup, with which reason and tool use', () => {
  const pending = (cls, reason, usedTools, o) => assert.deepEqual(decide(o), { action: 'pending', cls, reason, backup: { state: 'pending', reason, usedTools, at: '2026-01-02T03:04:05Z' } }, cls);
  assert.deepEqual(decide({ status: 'done', outcome: 'ok' }), { action: 'done', cls: 'C1' });
  assert.deepEqual(decide({ outcome: 'stopped' }), { action: 'stopped', cls: 'C2' });
  assert.deepEqual(decide({ outcome: 'stopped', run: { backupOf: 'jr-1' } }), { action: 'stopped', cls: 'C2' }, 'a stopped backup is a stop');
  pending('C4', 'error', 'no', {});
  pending('C4', 'error', 'yes', { run: { usedTools: 'yes' } }); // an earlier attempt of the same run used tools
  pending('C4', 'error', 'yes', { info: { usedTools: 'yes' } });
  pending('C4', 'error', 'unknown', { info: {} });
  pending('C4', 'error', 'unknown', { info: undefined });
  pending('C4', 'error', 'no', { info: { usedTools: 'no', reason: 'API key abc' } }); // not a code: never stored
  pending('C5', 'signed_out', 'no', { info: { usedTools: 'no', reason: 'signed_out' } });
  pending('C6', 'exited', 'yes', { info: { usedTools: 'yes', reason: 'exited' } });
  pending('C7', 'not_started', 'no', { outcome: 'not_started' });
  pending('C7', 'engine_off', 'no', { outcome: 'not_started', info: { reason: 'engine_off', usedTools: 'no', sameProblem: true } });
  pending('C8', 'limit', 'no', { outcome: 'limit' });
  pending('C8', 'limit', 'no', { outcome: 'limit', run: { limited: true }, info: { reason: 'limit', usedTools: 'no' } });
  pending('C9', 'stalled', 'unknown', { info: { reason: 'stalled', usedTools: 'no' } });
  pending('C10', 'interrupted', 'unknown', { outcome: 'interrupted' });
  pending('C11', 'unconfirmed', 'unknown', { outcome: 'not_started', info: { reason: 'unconfirmed' } });
  pending('C12', 'plan_ceiling', 'no', { outcome: 'not_started', info: { reason: 'plan_ceiling' } });
  const failed = (cls, reason, why, o) => assert.deepEqual(decide(o), { action: 'failed', cls, reason, why, backup: { state: 'none', reason, why, at: '2026-01-02T03:04:05Z' } }, cls);
  failed('C3', 'error', 'refused', { run: { refused: true } });
  failed('C15', 'not_started', 'same_problem', { outcome: 'not_started', info: { sameProblem: true } });
  failed('C16', 'limit', 'retry_lost', { outcome: 'limit', run: { limited: true } });
  failed('C16', 'limit', 'retry_lost', { outcome: 'limit', info: { reason: 'limit', retryLost: true } });
  failed('C16', 'limit', 'retry_lost', { outcome: 'jobs_off' });
  assert.deepEqual(decide({ run: { backupOf: 'jr-1' } }), { action: 'failed', cls: 'C17', reason: 'error' });
  assert.deepEqual(decide({ outcome: 'limit', run: { backupOf: 'jr-1' } }), { action: 'failed', cls: 'C17', reason: 'limit' });
});

test('No backup available ends the event with its why code; an unread model list waits; the backup is looked up only when it matters', () => {
  for (const why of ['agent_off', 'no_default', 'engine_unavailable', 'model_unavailable', 'same_model']) assert.equal(decide({ resolved: { none: why } }).why, why);
  assert.equal(decide({ resolved: { none: 'not_loaded' } }).action, 'pending');
  assert.equal(decide({ resolved: null }).why, 'model_unavailable');
  let asked = 0; const resolved = () => { asked++; return YES; };
  for (const o of [{ status: 'done', outcome: 'ok' }, { outcome: 'stopped' }, { run: { refused: true } }, { run: { backupOf: 'jr-1' } }, { on: false }]) decide({ ...o, resolved });
  assert.equal(asked, 0);
  assert.equal(decide({ resolved }).action, 'pending'); assert.equal(asked, 1);
});

test('The reason read from an error text', () => {
  for (const s of ['Not logged in · Please run /login', 'Invalid API key', 'OAuth token has expired', 'API Error: 401 {"type":"error"}', '401 Unauthorized', 'Your access token was revoked. Please sign in again.']) assert.equal(B.errorReason(s), 'signed_out', s);
  for (const s of ['API Error: 500 Internal server error', 'The signature of the function changed', 'line 401 of the file', '', undefined, null]) assert.equal(B.errorReason(s), 'error', String(s));
  assert.equal(B.errorReason('claude exited 1: boom'), 'exited');
  assert.equal(B.errorReason('codex exited'), 'exited');
  assert.equal(B.errorReason('claude exited 1: Not logged in'), 'signed_out');
  assert.equal(B.errorReason('Not logged in', { stalled: true }), 'stalled');
});

// ---------- text and words ----------
test('The preface: the exact text and one empty line, unless it is known that no tool was used', () => {
  const preface = 'Note from Pocket: an earlier attempt at this same assignment, on another model, failed partway. Some of its steps may already be done. Before you repeat any step that sends, posts, pays, deletes or changes something, check whether it was already done, and do not do it twice. If you cannot tell whether such a step was done, do not repeat it: say so in your report. Then finish the assignment below.';
  assert.equal(B.PREFACE, preface);
  for (const u of ['yes', 'unknown', undefined]) assert.equal(B.backupText('Do it.\n', u), preface + '\n\nDo it.\n');
  assert.equal(B.backupText('Do it.\n', 'no'), 'Do it.\n');
});

test('The words: pushes, notes, last failure and the pause; an unknown code never shows', () => {
  assert.equal(B.finishedPush({ line: 'All good' }), 'All good');
  assert.equal(B.finishedPush({}), 'Finished');
  assert.equal(B.finishedPush({ line: 'All good', backupLabel: 'GPT Astra' }), 'On the backup (GPT Astra): All good');
  assert.equal(B.finishedPush({ backupLabel: 'GPT Astra' }), 'On the backup (GPT Astra): finished');
  const main = { label: 'Claude Opus', reason: 'limit' };
  assert.equal(B.failedPush({ ...main, backup: { label: 'GPT Astra', reason: 'error' } }), 'Not finished. Claude Opus: usage limit reached. Backup GPT Astra: the model returned an error.');
  assert.equal(B.failedPush({ ...main, why: 'agent_off' }), 'Not finished. Claude Opus: usage limit reached. No backup ran: the backup is off for this agent.');
  assert.equal(B.failedPush({ ...main, reason: 'stalled', minutes: 30, why: 'same_model', paused: true }), 'Not finished. Claude Opus: no activity for 30 minutes. No backup ran: the backup is the same model. The assignment is paused.');
  assert.equal(B.runNote({ backupOf: 'jr-1', backupReason: 'limit' }, { mainLabel: 'Claude Opus' }), 'Ran on the backup because Claude Opus failed: usage limit reached.');
  assert.equal(B.runNote({ backup: { state: 'pending', reason: 'limit' } }), 'Usage limit reached. The backup is about to start.');
  assert.equal(B.runNote({ backup: { state: 'started', reason: 'limit' } }), 'Usage limit reached. The backup took over.');
  assert.equal(B.runNote({ backup: { state: 'none', reason: 'limit', why: 'agent_off' } }), 'Usage limit reached. No backup ran: the backup is off for this agent.');
  assert.equal(B.runNote({ status: 'done' }), '');
  assert.equal(B.lastFailureText({ ...main, why: 'agent_off' }), 'Last run failed: usage limit reached on Claude Opus. No backup ran: the backup is off for this agent.');
  assert.match(B.lastFailureText({ ...main, backup: { label: 'GPT Astra', reason: 'exited' } }), /on Claude Opus\. The backup GPT Astra failed too: the engine stopped unexpectedly\.$/);
  assert.equal(B.startFailedHeld({ reason: 'not_started', why: 'same_problem' }), 'Start failed: could not start. No backup ran: a backup would hit the same problem.');
  assert.equal(B.reasonWords('token=abc'), 'the model returned an error');
  assert.equal(B.reasonWords('constructor'), 'the model returned an error');
  assert.equal(B.whyWords('token=abc'), 'the backup model is not available');
  assert.equal(B.reasonWords('stalled', { minutes: 1 }), 'no activity for 1 minute');
  assert.equal(new Set(B.REASON_CODES.map(c => B.reasonWords(c))).size, 10);
  assert.equal(new Set(B.WHY_CODES.map(c => B.whyWords(c))).size, 15);
});

// ---------- the store ----------
const AGENT = { id: 'agent:a1', name: 'Fixture agent', engine: 'claude' }, OTHER = { ...AGENT, engine: 'codex' };
function store(t) {
  const file = path.join(tmp(t), 'job-keys.json'), s = new JobKeyStore(file);
  let writes = 0; const write = s.write.bind(s); s.write = d => { write(d); writes++; };
  return { file, s, saved: () => JSON.parse(fs.readFileSync(file, 'utf8')).runs, count: fn => { const n = writes, value = fn(); return { value, writes: writes - n }; } };
}
const pendingRun = (s, extra = {}) => { const m = s.reserve(AGENT, { idempotencyKey: 'event:e1', chainDepth: 2, brief: 'Task and data', access: 'review' });
  return s.finishRun(m.run, 'failed', 'error', { backup: { state: 'pending', reason: 'error', usedTools: 'yes' }, ...extra }); };

test('reserve keeps the brief and the access for an agent only; runView never shows a backup field', t => {
  const { s, saved } = store(t);
  const r = s.reserve(AGENT, { brief: 'Task', access: 'full' });
  assert.deepEqual([saved()[0].brief, saved()[0].access], ['Task', 'full']);
  const plain = s.reserve(AGENT, {});
  assert.ok(!('brief' in plain) && !('access' in plain));
  const { key } = s.addKey({ name: 'k', workspace: '/tmp', engine: 'claude', limits: { perHour: 1, perDay: 1, atOnce: 1 } });
  const j = s.reserve(key, { brief: 'Task', access: 'full' });
  assert.ok(!('brief' in j) && !('access' in j), "a job key's run has none");
  assert.deepEqual(Object.keys(runView({ ...r, backup: { state: 'pending' }, backupOf: 'x', refused: true, noticeDue: true })), Object.keys(runView(plain)));
});

test('T44: finishing removes the brief, unless the backup is still to run', t => {
  const { s, saved } = store(t);
  for (const [status, outcome, extra] of [['done', 'ok', {}], ['failed', 'stopped', {}], ['failed', 'error', { backup: { state: 'none', reason: 'error', why: 'agent_off' } }]]) {
    const r = s.reserve(AGENT, { brief: 'Task' }); s.finishRun(r.run, status, outcome, extra);
    assert.ok(!('brief' in saved().find(x => x.run === r.run)), outcome);
  }
  const m = pendingRun(s);
  assert.equal(m.brief, 'Task and data');
  const b = s.reserveBackup(OTHER, m.run); s.startBackup(m.run, b.run);
  assert.equal(s.run(m.run).brief, 'Task and data');
  const after = s.reserve(AGENT, { brief: 'Another' });
  assert.equal(s.finishRun(b.run, 'done', 'ok').status, 'done');
  assert.ok(!('brief' in s.run(m.run)), "the backup's end removes the main run's brief");
  assert.equal(s.run(after.run).brief, 'Another');
  s.clearBrief(after.run); assert.ok(!JSON.stringify(saved()).includes('Another'));
});

test('startBackup changes both rows in one write, once; a failed write changes nothing', t => {
  const { s, saved, count } = store(t);
  const m = pendingRun(s), b = s.reserveBackup(OTHER, m.run);
  assert.deepEqual([b.backupOf, b.backupReason, b.chainDepth, b.idempotencyKey, b.engine, b.status, b.specialistPhase], [m.run, 'error', 2, 'backup:' + m.run, 'codex', 'starting', 'reserved']);
  assert.ok(!('brief' in b));
  assert.equal(s.reserveBackup(OTHER, m.run), null, 'one reserved backup at a time');
  const write = s.write; s.write = () => { throw new Error('disk full'); };
  assert.throws(() => s.startBackup(m.run, b.run), /disk full/);
  assert.equal(s.run(m.run).backup.state, 'pending'); assert.equal(s.run(b.run).specialistPhase, 'reserved');
  s.write = write;
  assert.equal(s.startBackup(m.run, 'jr-none'), null);
  const r = count(() => s.startBackup(m.run, b.run));
  assert.equal(r.writes, 1);
  assert.deepEqual(saved().find(x => x.run === m.run).backup, { state: 'started', reason: 'error', usedTools: 'yes', run: b.run });
  assert.equal(saved().find(x => x.run === b.run).specialistPhase, 'launching');
  assert.deepEqual(count(() => s.startBackup(m.run, b.run)), { value: null, writes: 0 }, 'never twice');
  assert.equal(s.reserveBackup(OTHER, m.run), null, 'nor another one');
  s.finishRun(b.run, 'failed', 'error');
  assert.equal(s.reserveBackup(OTHER, m.run), null, 'nor after it failed');
});

test('noBackup and the one-way marks', t => {
  const { s, count } = store(t);
  const m = pendingRun(s);
  const r = count(() => s.noBackup(m.run, 'paused', { noticeDue: true }));
  assert.equal(r.writes, 1);
  assert.deepEqual(r.value.backup, { state: 'none', reason: 'error', usedTools: 'yes', why: 'paused' });
  assert.ok(r.value.noticeDue && !('brief' in r.value));
  assert.equal(s.noBackup(m.run, 'gone'), null, 'only from pending');
  for (const [fn, field, on] of [['markUsedTools', 'usedTools', 'yes'], ['markRefused', 'refused', true], ['clearNotice', 'noticeDue', undefined]]) {
    assert.equal(count(() => s[fn](m.run)).writes, 1, fn); assert.equal(s.run(m.run)[field], on);
    assert.equal(count(() => s[fn](m.run)).writes, 0, fn + ' again');
    assert.equal(s[fn]('jr-none'), null);
  }
});

test('commit keeps a pending backup and an unfinished notice however old, and drops them once settled', t => {
  const { s } = store(t);
  const m = pendingRun(s), n = s.finishRun(s.reserve(AGENT, {}).run, 'failed', 'error', { noticeDue: true });
  const later = i => new Date(Date.now() + 1000 * (i + 1)).toISOString();
  const filler = Array.from({ length: KEEP.runs + 5 }, (_, i) => ({ run: 'jr-f' + i, keyId: AGENT.id, engine: 'claude', status: 'done', outcome: 'ok', startedAt: later(i), endedAt: later(i) }));
  s.commit(s.keys, [...s.runs, ...filler]);
  assert.ok(s.run(m.run) && s.run(n.run)); assert.equal(s.runs.length, KEEP.runs + 2);
  s.clearNotice(n.run); s.noBackup(m.run, 'gone');
  assert.ok(!s.run(m.run) && !s.run(n.run));
});

test('A restart: a reserved backup leaves the event pending and is replaced; a launching one never starts again', t => {
  const { file, s } = store(t);
  const m = pendingRun(s), first = s.reserveBackup(OTHER, m.run);
  const reserved = s.reserve(AGENT, { brief: 'Goes' });
  const launching = s.reserve(AGENT, { brief: 'Stays' }); s.updateRun(launching.run, { specialistPhase: 'launching' });
  let again = new JobKeyStore(file);
  assert.equal(again.run(m.run).backup.state, 'pending'); assert.equal(again.run(m.run).brief, 'Task and data');
  assert.equal(again.run(first.run).outcome, 'not_started'); assert.ok(!again.run(first.run).afterRecovery);
  assert.ok(!('brief' in again.run(reserved.run)));
  assert.equal(again.run(launching.run).brief, 'Stays'); assert.equal(again.run(launching.run).afterRecovery, true);
  const second = again.reserveBackup(OTHER, m.run);
  assert.equal(again.run(first.run), null, 'no extra row stays'); assert.ok(second);
  again.startBackup(m.run, second.run);
  again = new JobKeyStore(file);
  assert.equal(again.run(second.run).afterRecovery, true);
  assert.equal(again.run(m.run).backup.state, 'started');
  assert.equal(again.reserveBackup(OTHER, m.run), null); assert.equal(again.startBackup(m.run, second.run), null);
});

// ---------- the tool flag and the fakes' one-engine failures ----------
test('Codex: a tool item sets turn.usedTools, words alone do not; the one-engine failures', { timeout: 60_000 }, async t => {
  const dir = tmp(t); for (const d of ['sessions', 'data', 'home']) fs.mkdirSync(path.join(dir, d));
  const code = `const c = await import(${JSON.stringify(path.join(repo, 'codex.mjs'))}); const out = {};
for (const m of ['plain', '__CODEX_FAIL__', '__CODEX_TOOLFAIL__', '__CODEX_LIMIT__', '__CLAUDE_LIMIT__', '__CLAUDE_TOOLFAIL__']) {
  let done; const end = new Promise(r => { done = r; });
  const turn = await c.startCodexTurn({ cwd: ${JSON.stringify(dir)}, text: 'Task ' + m, model: 'gpt-fixture', effort: 'medium', emit() {}, onFinish: () => done() });
  await end; const r = turn.events.find(e => e.type === 'result');
  out[m] = { ok: r.ok, error: r.error || null, limit: Boolean(turn.limit), usedTools: turn.usedTools || 'no' };
  await Promise.all([...c.codexSessions.values()].map(s => c.closeCodexSession(s, 'test')));
}
process.stdout.write('\\nRESULT ' + JSON.stringify(out) + '\\n'); process.exit(0);`;
  const env = { ...cleanEnv(), HOME: path.join(dir, 'home'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_TEST_CALLS: path.join(dir, 'calls'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs') };
  const stdout = await new Promise((ok, no) => execFile(process.execPath, ['--input-type=module', '-e', code], { env, timeout: 50_000 }, (e, o, err) => e ? no(new Error(err || o || e.message)) : ok(o)));
  const r = JSON.parse(/^RESULT (.*)$/m.exec(stdout)[1]);
  assert.deepEqual([r.plain.ok, r.plain.usedTools], [true, 'no']);
  assert.deepEqual(r.__CODEX_FAIL__, { ok: false, error: 'Codex fixture failure', limit: false, usedTools: 'no' });
  assert.deepEqual(r.__CODEX_TOOLFAIL__, { ok: false, error: 'Codex fixture failure', limit: false, usedTools: 'yes' });
  assert.deepEqual([r.__CODEX_LIMIT__.ok, r.__CODEX_LIMIT__.limit], [false, true]);
  for (const m of ['__CLAUDE_LIMIT__', '__CLAUDE_TOOLFAIL__']) assert.equal(r[m].ok, true, m + ' does nothing on Codex');
});

test('Claude fake: its own failures, and the Codex ones do nothing', { timeout: 60_000 }, async t => {
  const dir = tmp(t), root = path.join(dir, 'sessions'); fs.mkdirSync(root);
  const ask = marker => new Promise((ok, no) => {
    const c = spawn(process.execPath, [path.join(repo, 'test/fake-claude.mjs'), '--session-id', 'fixture-' + marker, '--settings', '{}'], { cwd: dir, env: { ...cleanEnv(), POCKET_SESSION_ROOT: root, POCKET_TEST_CALLS: path.join(dir, 'calls') }, stdio: ['pipe', 'pipe', 'pipe'] });
    const seen = []; let buf = '', err = ''; c.stderr.on('data', d => { err += d; }); c.once('error', no);
    c.stdout.on('data', d => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { const o = JSON.parse(buf.slice(0, i)); seen.push(o); if (o.type === 'result') c.kill('SIGKILL'); } });
    c.once('exit', () => { const result = seen.find(o => o.type === 'result'); if (!result) return no(new Error(marker + ': no result. ' + err)); ok({ result, tool: seen.some(o => o.type === 'assistant' && Array.isArray(o.message.content) && o.message.content.some(b => b.type === 'tool_use')) }); });
    c.stdin.on('error', () => {}); c.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Task ' + marker }] } }) + '\n');
  });
  const limit = await ask('__CLAUDE_LIMIT__'), fail = await ask('__CLAUDE_TOOLFAIL__');
  assert.deepEqual([limit.result.is_error, limit.result.api_error_status, limit.tool], [true, 429, false]);
  assert.deepEqual([fail.result.is_error, fail.result.api_error_status, fail.tool], [true, 500, true]);
  for (const m of ['__CODEX_FAIL__', '__CODEX_TOOLFAIL__', '__CODEX_LIMIT__']) assert.ok(!(await ask(m)).result.is_error, m + ' does nothing on Claude');
});

test('OpenRouter: a tool event sets turn.usedTools', { timeout: 30_000 }, async t => {
  const dir = tmp(t);
  t.after(() => { for (const [, s] of acpSessions) { try { s.client.close(); } catch { } } acpSessions.clear(); acpTurns.clear(); });
  const turn = await startAcpTurn({ cmd: process.execPath, args: [path.join(repo, 'test/fake-acp.mjs')], env: { ...process.env, POCKET_ACP_STORE: dir, FAKE_ACP_NO_ASK: '1' }, text: 'do the thing', model: 'openrouter/deepseek/deepseek-v4.1-flash-1017', hooks: {} });
  for (let i = 0; i < 500 && turn.usedTools !== 'yes'; i++) await sleep(20);
  assert.equal(turn.usedTools, 'yes');
});

// ---------- the setting ----------
test('The setting: its own group after Job keys, off by default, with an environment preset', () => {
  const keys = auto.GROUPS.map(g => g.key);
  assert.equal(keys[keys.indexOf('jobs') + 1], 'agentBackup');
  const g = auto.GROUPS.find(x => x.key === 'agentBackup');
  assert.deepEqual([g.title, g.settings.length, g.settings[0].key, g.settings[0].type, g.settings[0].default], ['Backup model for agents', 1, 'agentBackup', 'bool', false]);
  assert.deepEqual(auto.applySave({}, { group: 'agentBackup', values: { agentBackup: true } }).automation, { agentBackup: { agentBackup: true } });
  assert.ok(auto.applySave({}, { group: 'agentBackup', values: { agentBackup: 'yes' } }).error);
  assert.equal(auto.groupValues({}, 'agentBackup', {}).agentBackup, false);
  assert.equal(auto.groupValues({}, 'agentBackup', { POCKET_AUTOMATION_AGENT_BACKUP: '1' }).agentBackup, true);
});

async function boot(t, env) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentbackup-srv-'))), data = path.join(dir, 'data');
  for (const d of ['home', 'sessions', 'data', 'documents']) fs.mkdirSync(path.join(dir, d));
  const secret = 'agent-backup-test', exp = Date.now() + 3600_000, cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...cleanEnv(), HOME: path.join(dir, 'home'), PORT: '0', POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_CLI_UPDATES: '0',
    POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data, POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), POCKET_TEST_CALLS: path.join(dir, 'calls'),
    CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'), ...env } });
  let logs = ''; child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  const exited = new Promise(r => child.once('exit', r));
  t.after(async () => { child.kill('SIGKILL'); await exited; killStrays(data); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  let port; for (let i = 0; i < 400 && !port; i++) { port = /listening on 127\.0\.0\.1:(\d+)/.exec(logs)?.[1]; if (!port) await sleep(30); }
  assert.ok(port, logs);
  return async (p, body) => { const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: body ? 'POST' : 'GET', headers: { cookie, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json() }; };
}
test('The page has the group only while Agents is on; there it is off until saved', { timeout: 60_000 }, async t => {
  const group = r => r.body.groups.find(g => g.key === 'agentBackup');
  const off = await boot(t, {}), v = await off('/automation');
  assert.equal(v.status, 200); assert.equal(group(v), undefined); assert.ok(v.body.groups.some(g => g.key === 'jobs'));
  const on = await boot(t, { POCKET_SPECIALISTS: '1' });
  assert.equal(group(await on('/automation')).settings[0].value, false);
  const saved = await on('/automation/settings', { group: 'agentBackup', values: { agentBackup: true } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body)); assert.equal(group(saved).settings[0].value, true);
});
