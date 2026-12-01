import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { SAM, SpecialistStore, cleanProfile, specialistBrief, newAssignment, advance } from '../specialist.mjs';
import { rankings } from '../scripts/seo-rankings.mjs';

const legacy = {
  profile: { name: 'Sam SEO', avatar: '🔎', duty: 'Search engine optimization', engine: 'codex', model: 'gpt-6.2-sol', effort: 'high', approvalMode: 'full' },
  chats: [{ id: 'cx:f0328ea9-1aae-4d3e-b489-d045b940e271', title: 'Last check?', at: '2026-11-27T20:45:00.000Z', model: 'gpt-6.2-sol', effort: 'high' }],
  assignments: [
    { id: '8a1ac8c3-2e5b-4d8a-8468-2acc79b0b001', property: 'sc-domain:example.com', keywords: ['network camera'], next: '2026-11-30T14:00:00.000Z', repeat: 'daily', paused: true, source: '19633f01-f84f-4a18-86dd-330d3bbcf201', approvalMode: 'review', held: 'paused' },
    { id: '8a1ac8c3-2e5b-4d8a-8468-2acc79b0b002', property: 'https://example.com/', keywords: ['camera'], next: null, repeat: 'once', paused: false, source: null, held: null },
  ],
};
const secondProfile = { name: 'Jamie', avatar: '📫', duty: 'Review new Inbox Watch alerts', instructions: 'Summarize matching alerts and link to the source.' };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'pocket-specialist-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, file: path.join(root, 'specialists.json'), agents: path.join(root, 'agents') };
}

test('legacy Sam migrates atomically with its workspace, settings, and assignment and chat links', t => {
  const { file, agents } = fixture(t);
  const workspace = path.join(agents, SAM);
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'prior-work.txt'), 'kept');
  fs.writeFileSync(file, JSON.stringify(legacy));

  const store = new SpecialistStore(file);
  const sam = store.get('sam');
  assert.equal(sam, store.get(SAM));
  assert.equal(sam.archived, false);
  assert.deepEqual(sam.profile, { ...legacy.profile, id: SAM, instructions: '' });
  assert.deepEqual(sam.chats, legacy.chats);
  assert.deepEqual(sam.assignments, legacy.assignments.map(a => ({ ...a, type: 'seo' })));
  assert.equal(store.folder('sam'), workspace);
  assert.equal(fs.readFileSync(path.join(workspace, 'prior-work.txt'), 'utf8'), 'kept');
  assert.equal(store.state.version, 1);
  const persisted = fs.readFileSync(file, 'utf8');
  const restarted = new SpecialistStore(file, { write: () => assert.fail('Restart attempted to rerun the migration') });
  assert.deepEqual(restarted.get(SAM), sam);
  assert.equal(fs.readFileSync(file, 'utf8'), persisted);
});

test('a failed migration preserves the legacy file and is retried by the next startup', t => {
  const { file, agents } = fixture(t);
  const before = JSON.stringify(legacy);
  fs.writeFileSync(file, before);
  fs.mkdirSync(`${file}.tmp`);
  assert.throws(() => new SpecialistStore(file), { code: 'EISDIR' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(agents, SAM)), false);

  fs.rmdirSync(`${file}.tmp`);
  const store = new SpecialistStore(file);
  assert.equal(store.get(SAM).assignments[0].next, legacy.assignments[0].next);
  assert.deepEqual(new SpecialistStore(file).state, store.state);
});

test('creating and renaming an agent keeps its private workspace and history separate across restart', t => {
  const { file, agents } = fixture(t);
  const store = new SpecialistStore(file);
  const agent = store.create(cleanProfile({ ...secondProfile, id: SAM }));
  assert.notEqual(agent.id, SAM);
  assert.equal(agent.profile.id, agent.id);
  assert.equal(agent.profile.engine, '');
  const workspace = store.folder(agent.id);
  assert.equal(workspace, path.join(agents, agent.id));
  assert.equal(fs.statSync(workspace).mode & 0o077, 0);
  assert.throws(() => store.folder('../somewhere'), /Unknown agent/);
  const result = { id: 'inbox-chat', title: 'Inbox update' };
  store.update(state => {
    const saved = state.agents.find(x => x.id === agent.id);
    saved.profile = cleanProfile({ ...agent.profile, name: 'Jamie Alerts', engine: 'codex', model: 'gpt-6.2-sol', effort: 'ultra' }, agent.id);
    saved.chats.push(result);
    saved.archived = true;
  });

  const restarted = new SpecialistStore(file);
  const renamed = restarted.get(agent.id);
  assert.equal(restarted.folder(agent.id), workspace);
  assert.equal(renamed.profile.name, 'Jamie Alerts');
  assert.equal(renamed.profile.effort, 'ultra');
  assert.equal(renamed.archived, true);
  assert.deepEqual(renamed.chats, [result]);
  assert.deepEqual(restarted.get('sam').chats, []);
  assert.match(specialistBrief(renamed.profile), /Summarize matching alerts/);
  assert.doesNotMatch(specialistBrief(renamed.profile), /read-only SEO/);
  assert.match(specialistBrief(restarted.get('sam').profile), /read-only SEO/);
});

test('failed agent creation and updates leave the previous roster on disk and in memory', t => {
  const { file, agents } = fixture(t);
  const store = new SpecialistStore(file);
  const previous = store.state;
  const persisted = fs.readFileSync(file, 'utf8');
  fs.mkdirSync(`${file}.tmp`);
  assert.throws(() => store.create(cleanProfile(secondProfile)), { code: 'EISDIR' });
  assert.throws(() => store.update(state => { state.agents[0].profile.name = 'New Name'; }), { code: 'EISDIR' });
  assert.equal(store.state, previous);
  assert.equal(fs.readFileSync(file, 'utf8'), persisted);
  assert.deepEqual(fs.readdirSync(agents), [SAM]);

  fs.rmdirSync(`${file}.tmp`);
  fs.renameSync(agents, `${agents}-original`);
  fs.writeFileSync(agents, 'workspace obstruction');
  assert.throws(() => store.create(cleanProfile(secondProfile)), { code: 'EEXIST' });
  assert.equal(store.state, previous);
  assert.equal(fs.readFileSync(file, 'utf8'), persisted);
});

test('generic assignments support immediate and narrow Inbox Watch triggers', () => {
  const now = Date.parse('2026-11-29T16:30:00.123Z');
  const immediate = newAssignment({ task: ' Summarize the new reports. ', repeat: 'now', source: 'cx:source' }, now);
  assert.equal(immediate.type, 'task');
  assert.equal(immediate.task, 'Summarize the new reports.');
  assert.equal(immediate.next, '2026-11-29T16:30:00.123Z');
  assert.equal(immediate.timeZone, 'UTC');
  assert.equal(immediate.source, 'cx:source');
  assert.equal(advance(immediate.next, immediate.repeat, now), null);

  const trigger = { type: 'task', task: 'Summarize alerts about camera C5.', repeat: 'inbox', eventKind: 'alert', eventMatch: ' Camera C5 ', eventSource: 'watcher' };
  const event = newAssignment(trigger, now);
  assert.equal(event.repeat, 'inbox');
  assert.equal(event.next, null);
  assert.equal(event.eventKind, 'alert');
  assert.equal(event.eventMatch, 'Camera C5');
  assert.equal(event.eventSource, 'watcher');
  assert.throws(() => newAssignment({ ...trigger, eventMatch: '  ' }, now), /match/);
  assert.throws(() => newAssignment({ ...trigger, eventKind: 'message' }, now), /event type/);
  assert.throws(() => newAssignment({ ...trigger, task: '' }, now), /assignment/);
  assert.throws(() => newAssignment({ ...trigger, timeZone: 'America/Invalid' }, now), /time zone/);
});

test('daily assignments keep their selected local time through DST and coalesce overdue days', () => {
  const now = Date.parse('2026-03-05T14:00:00Z');
  const schedule = { task: 'Review the daily snapshot.', repeat: 'daily', timeZone: 'America/New_York', next: '2026-03-07T09:30' };
  const daily = newAssignment(schedule, now);
  assert.equal(daily.next, '2026-03-07T14:30:00.000Z');
  assert.equal(advance(daily.next, daily.repeat, Date.parse('2026-03-07T14:31:00Z'), daily.timeZone, daily.wallTime), '2026-03-08T13:30:00.000Z');
  assert.equal(advance(daily.next, daily.repeat, Date.parse('2026-03-10T10:00:00Z'), daily.timeZone, daily.wallTime), '2026-03-10T13:30:00.000Z');
  assert.throws(() => newAssignment({ ...schedule, next: '2026-02-30T09:30Z' }, now), /valid start time/);

  const spring = newAssignment({ ...schedule, next: '2026-03-07T02:30' }, now);
  const moved = advance(spring.next, spring.repeat, Date.parse('2026-03-07T08:00:00Z'), spring.timeZone, spring.wallTime);
  assert.equal(moved, '2026-03-08T07:30:00.000Z');
  assert.equal(advance(moved, spring.repeat, Date.parse(moved), spring.timeZone, spring.wallTime), '2026-03-09T06:30:00.000Z');

  const fall = newAssignment({ ...schedule, next: '2026-10-31T01:30' }, now);
  const repeated = advance(fall.next, fall.repeat, Date.parse(fall.next), fall.timeZone, fall.wallTime);
  assert.equal(repeated, '2026-11-01T05:30:00.000Z');
  assert.equal(advance(repeated, fall.repeat, Date.parse(repeated), fall.timeZone, fall.wallTime), '2026-11-02T06:30:00.000Z');
});

test('late schedules coalesce, exact queries retain missing observations', async () => {
  const next = '2026-06-01T12:00:00.000Z',
    at = Date.parse('2026-06-04T13:00:00Z');
  assert.equal(advance(next, 'daily', at), '2026-06-05T12:00:00.000Z');
  assert.equal(advance(next, 'once', at), null);
  assert.throws(() => newAssignment({ property: 'file:///etc', next, repeat: 'daily', keywords: 'lens' }, 0));
  const legacyInput = newAssignment({ property: 'sc-domain:example.com', next, repeat: 'once', keywords: 'lens,lens\ncamera' }, 0);
  assert.equal(legacyInput.type, 'seo');
  assert.equal(legacyInput.next, next);
  assert.deepEqual(legacyInput.keywords, ['lens', 'camera']);
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const responses = [{ access_token: 'test' }, { rows: [{ position: 4, clicks: 2, impressions: 10 }] }, {}],
    calls = [];
  const result = await rankings({
    property: 'sc-domain:example.com',
    keywords: ['x', 'y'],
    email: 'g@example.com',
    key: privateKey,
    now: new Date(at),
    request: async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, json: async () => responses.shift() };
    },
  });
  assert.equal(result.rows[1].reported, false);
  assert.equal(result.rows[0].averagePosition, 4);
  assert.equal(JSON.parse(calls[1].opts.body).dimensionFilterGroups[0].filters[0].operator, 'equals');
  assert.deepEqual([result.startDate, result.endDate], ['2026-05-05', '2026-06-01']);
});

test('1.131: recurring schedules, email rules, webhooks and chains are validated assignments', async () => {
  const { mailMatches, queueEvent, PENDING_MAX } = await import('../specialist.mjs');
  const now = Date.parse('2026-11-30T15:00:00Z');
  const weekly = newAssignment({ task: 'Weekly report', repeat: 'schedule', next: '2026-12-01T08:00', timeZone: 'America/New_York',
    cron: '0 8 * * 1;0 8 * * 4' }, now);
  assert.deepEqual(weekly.schedule, { cron: ['0 8 * * 1', '0 8 * * 4'] });
  assert.equal(weekly.next, '2026-12-03T13:00:00.000Z'); // Thursday is the first rule on or after the start
  assert.equal(advance(weekly.next, 'schedule', Date.parse('2026-12-03T13:00:01Z'), weekly.timeZone, null, weekly.schedule), '2026-12-07T13:00:00.000Z');
  const hourly = newAssignment({ task: 'Check', repeat: 'schedule', next: '2026-11-30T10:15', timeZone: 'America/New_York', every: 20, unit: 'minute' }, now);
  assert.equal(hourly.next, '2026-11-30T15:15:00.000Z');
  assert.throws(() => newAssignment({ task: 'x', repeat: 'schedule', next: '2026-12-01T08:00', timeZone: 'UTC' }, now), /repeats/);

  const email = newAssignment({ task: 'Process the card', repeat: 'email', mailFrom: 'avidxchange.com, avidpay', mailSubject: 'Payment', mailAttachment: 'yes' }, now);
  assert.deepEqual(email.mail, { from: ['avidxchange.com', 'avidpay'], subject: ['Payment'], attachment: true });
  assert.equal(email.next, null);
  assert.throws(() => newAssignment({ task: 'x', repeat: 'email' }, now), /at least one/);
  const message = { from: 'AvidPay <noreply@avidxchange.com>', to: 'ap@example.test', subject: 'Payment advisory 4471', body: 'Card ending 1234',
    labels: ['INBOX'], attachments: ['remit.pdf'] };
  assert.equal(mailMatches(email.mail, message), true);
  assert.equal(mailMatches(email.mail, { ...message, attachments: [] }), false);
  assert.equal(mailMatches(email.mail, { ...message, subject: 'Statement' }), false);
  assert.equal(mailMatches(email.mail, { ...message, labels: ['SENT'] }), false, 'mail the owner sent is skipped unless the rule asks for it');
  assert.equal(mailMatches({ ...email.mail, sent: true }, { ...message, labels: ['SENT'] }), true);
  assert.equal(mailMatches({ body: ['card ending'] }, message), true);
  assert.equal(mailMatches({ label: ['Vendors'] }, { ...message, labels: ['INBOX', 'vendors'] }), true);

  const hook = newAssignment({ task: 'Deploy notes', repeat: 'webhook' }, now);
  assert.equal(hook.repeat, 'webhook');
  const after = newAssignment({ task: 'Summarize', repeat: 'after', afterAgent: SAM, afterAssignment: '8a1ac8c3-2e5b-4d8a-8468-2acc79b0b001' }, now);
  assert.equal(after.afterOutcome, 'done');
  assert.throws(() => newAssignment({ task: 'x', repeat: 'after', afterAgent: SAM, afterAssignment: 'nope' }, now), /assignment to follow/);
  assert.throws(() => newAssignment({ task: 'x', repeat: 'after', afterAgent: SAM, afterAssignment: '8a1ac8c3-2e5b-4d8a-8468-2acc79b0b001', afterOutcome: 'maybe' }, now), /finished, failed/);

  const a = {};
  assert.equal(queueEvent(a, { id: 'e1' }), 'queued');
  assert.equal(queueEvent(a, { id: 'e1' }), 'duplicate');
  for (let i = 2; i <= PENDING_MAX; i++) queueEvent(a, { id: 'e' + i });
  assert.equal(queueEvent(a, { id: 'overflow' }), 'full');
  assert.equal(a.eventReceipts.includes('overflow'), false, 'a refused event can be sent again later');
});

test('a persisted completion retries a failed follower write and deduplicates after a failed acknowledgement', async () => {
  const { deliverCompletion, PENDING_MAX } = await import('../specialist.mjs');
  const follower = { id: 'follow', repeat: 'after', afterAgent: 'source', afterAssignment: 'a', afterOutcome: 'failed' };
  const state = { agents: [{ id: 'dest', assignments: [follower] }] };
  const pending = { run: 'run', pendingAfter: { event: { id: 'after:run', sourceAgent: 'source', sourceAssignment: 'a', status: 'failed' },
    targets: [{ agentId: 'dest', assignmentId: 'follow' }] } };
  const jobs = { updateRun: () => { throw Error('write'); } };
  assert.throws(() => deliverCompletion(jobs, { update() { throw Error('offline'); } }, pending), /offline/);
  const specialists = { update(fn) { fn(state); } };
  assert.throws(() => deliverCompletion(jobs, specialists, pending), /write/);
  let ack;
  deliverCompletion({ updateRun: (_id, patch) => { ack = patch; } }, specialists, structuredClone(pending));
  assert.equal(follower.pendingEvents.length, 1);
  assert.deepEqual(ack, { pendingAfter: undefined });
  const full = { ...follower, id: 'full', eventReceipts: [], pendingEvents: Array(PENDING_MAX).fill({ id: 'earlier' }) };
  state.agents[0].assignments.push(full);
  const blocked = { agentId: 'dest', assignmentId: 'full' };
  pending.pendingAfter.targets.push(blocked);
  deliverCompletion({ updateRun: (_id, patch) => { ack = patch; } }, specialists, pending);
  assert.deepEqual(ack.pendingAfter.targets, [blocked]);
});
