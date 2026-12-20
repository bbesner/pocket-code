// 1.117: Pause all and Settings → Unattended work on the real server.mjs, with the fake Claude Code, Codex and OpenRouter CLIs.
// Pause stops running replies on all three engines, holds a usage-limit retry, keeps the queue and coordination wakes
// from starting anything, lets the owner's own messages run (or refuses them when Blocked), and survives a restart. The
// settings route saves, refuses out of range, resets, beats an env preset, and refuses the CLI token. The gate's
// own cases (ceilings, the 41st reply, one notice a day) are unit-tested in test/automation.test.mjs. A Pause that lands
// after a start's gate passed is opened on purpose: FAKE_CODEX_SLOW_RESUME and FAKE_ACP_SLOW_LOAD slow a reopen in the
// fakes, and POCKET_TEST_START_GAP holds a Claude queue or retry start for 1.5 s after its gate (server.mjs).
// The tests are in two files so the GitHub checks can run them on two runners: the rest is in pause-routes-2.test.mjs,
// and what both share (the server, the push service) is in pause-fixture.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sleep, boot, tmpDir, ownerControlRefuses, bootWithPush, RETRIED } from './pause-fixture.mjs';

test('Pause all stops every engine, holds a usage-limit retry, keeps the queue still, survives a restart, and Resume re-arms', { timeout: 120_000 }, async t => {
  let s = await boot(t, 18943);
  assert.deepEqual((await s.call('/me')).body.paused, null);
  assert.equal((await s.call('/me')).body.features.automation, true);
  const ids = {};
  for (const engine of ['claude', 'codex', 'acp']) { ids[engine] = await s.start(engine, `pause hang ${engine} __HANG__`); await s.running(ids[engine]); }
  // a usage limit: the retry is armed (it fires 5 s on at the earliest)
  const limited = await s.start('claude', 'pause limit __LIMIT__');
  await s.until(async () => (await s.session(limited))?.state?.label === 'Waiting for usage reset', 10000, 'the retry to be armed');

  const before = (await s.call('/pause')).body;
  assert.deepEqual(before.paused, null);
  assert.deepEqual(before.would, { replies: { claude: 1, codex: 1, openrouter: 1 }, background: 0, retries: 1, checkbacks: 0, inboxWatch: false, jobs: 0 });
  assert.deepEqual([before.ownMessages, before.confirm], ['run', true]);

  // same-site JSON only, the cookie only
  assert.equal((await s.call('/pause', {}, { cookie: '', ...s.bearer() })).status, 401, 'the CLI token is refused');
  await ownerControlRefuses(s, 18943);
  assert.equal((await s.call('/me')).body.paused, null, 'the refused calls paused nothing');

  const p = await s.call('/pause', {});
  assert.equal(p.status, 200); assert.equal(p.body.ok, true); assert.ok(Date.parse(p.body.paused.at)); assert.equal(p.body.paused.by, 'owner');
  assert.deepEqual(p.body.stopped.replies, { claude: 1, codex: 1, openrouter: 1 }); assert.equal(p.body.stopped.retries, 1);
  for (const engine of ['claude', 'codex', 'acp']) await s.idle(ids[engine]);
  const marker = JSON.parse(fs.readFileSync(path.join(s.data, 'turnlogs', `${limited}.retry.json`), 'utf8'));
  assert.equal(marker.held, true); assert.equal(marker.rootOrigin, 'owner');
  const held = await s.session(limited);
  assert.deepEqual([held.state.kind, held.state.label, held.state.held], ['waiting', 'Retry held', true]);
  assert.deepEqual((await s.call('/pause')).body.held, { retries: 1, checkbacks: 0 });
  // the list carries the banner's part, so the app reads it with the list instead of a request of its own
  assert.deepEqual((await s.call('/sessions')).body.pause, { paused: p.body.paused, held: { retries: 1, checkbacks: 0 }, ownMessages: 'run', confirm: true });
  const twice = await s.call('/pause', {});
  assert.equal(twice.status, 200, 'pausing twice is fine');
  assert.deepEqual(twice.body.stopped, { replies: { claude: 0, codex: 0, openrouter: 0 }, background: 0, retries: 0, checkbacks: 0, inboxWatch: false, jobs: 0 }, 'and changes nothing');
  assert.equal(s.audit().filter(x => x.action === 'pause').length, 1, 'one audit line for one pause');
  assert.equal((await s.call('/me')).body.paused.at, p.body.paused.at, 'the first pause time stands');
  await sleep(6000); // past the retry's time: held, it does not run
  assert.ok(!s.claudeCalls().some(c => /interrupted by an API rate limit/.test(c.text || '')), 'the held retry did not run');

  // a restart keeps the pause and the held retry
  await s.stop();
  s = await boot(t, 18944, { dir: s.dir });
  const after = (await s.call('/pause')).body;
  assert.equal(after.paused.at, p.body.paused.at); assert.deepEqual(after.held, { retries: 1, checkbacks: 0 });
  assert.equal((await s.session(limited)).state.label, 'Retry held');

  // the owner's own message runs while paused
  const own = await s.start('claude', 'pause owner message');
  const done = await s.idle(own);
  assert.equal(done.state.kind, 'finished', JSON.stringify(done.state));
  assert.ok(s.claudeCalls().some(c => c.text === 'pause owner message'), 'it reached Claude');
  // a queued message does not drain while paused; it shows as paused, as after Stop
  const q = await s.start('claude', 'pause queue host __SLOW__');
  const qr = await s.call(`/session/${s.e(q)}/message`, { text: 'pause queued follow-up', mode: 'queue', approvalMode: 'full' });
  assert.equal(qr.status, 202); assert.equal(qr.body.queued, true);
  await s.idle(q);
  await sleep(800);
  const qs = await s.session(q);
  assert.deepEqual([qs.state.kind, qs.state.label], ['waiting', 'Queue paused']);
  assert.equal((await s.call(`/session/${s.e(q)}/queue`)).body.items.length, 1);
  assert.ok(!s.claudeCalls().some(c => c.text === 'pause queued follow-up'));

  // Resume re-arms the held retry; the queue stays as it is until the owner starts it
  assert.equal((await s.call('/resume', {}, { cookie: '', ...s.bearer() })).status, 401, 'the CLI token cannot resume');
  const r = await s.call('/resume', {});
  assert.deepEqual(r.body, { ok: true, paused: null, rearmed: 1, inboxWatch: null, checkbacks: { run: 0, missed: 0 } });
  assert.deepEqual((await s.call('/me')).body.paused, null);
  await s.until(() => s.claudeCalls().some(c => /interrupted by an API rate limit/.test(c.text || '')), 15000, 'the retry to run after Resume');
  await s.idle(limited);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.data, 'session-meta.json'), 'utf8'))[limited].lastOrigin, 'retry', 'smeta records who started the newest turn');
  assert.equal((await s.call(`/session/${s.e(q)}/queue`)).body.items.length, 1, 'the queue stays paused until started');
  const item = (await s.call(`/session/${s.e(q)}/queue`)).body.items[0];
  assert.equal((await s.call(`/session/${s.e(q)}/queue/start`, { itemId: item.id })).status, 200);
  await s.until(() => s.claudeCalls().some(c => c.text === 'pause queued follow-up'), 10000, 'the started queue row');

  const log = s.audit();
  assert.ok(log.some(x => x.action === 'pause' && x.replies?.claude === 1 && x.retries === 1));
  assert.ok(log.some(x => x.action === 'resume' && x.rearmed === 1));
  assert.ok(log.some(x => x.action === 'reply' && x.origin === 'retry' && x.engine === 'claude'), 'the finished unattended reply is recorded');
  assert.equal(log.find(x => x.action === 'reply' && x.origin === 'retry').model, 'claude-opus-5-5', 'with the model it ran on (the conversation is on the default)');
  assert.ok(!JSON.stringify(log).includes('pause limit'), 'never message text');
});

test('Blocked own messages, coordination wakes while paused, and the Automation settings route', { timeout: 120_000 }, async t => {
  const s = await boot(t, 18945, { env: { POCKET_AUTOMATION_DAILY_REPLIES: '1', POCKET_AUTOMATION_COUNT_OWNER_WORK: 'on', POCKET_AUTOMATION_WEEKLY_CEILING: '60', POCKET_INBOX_RUNNER: '0' } });

  // ---- the settings route ----
  let a = (await s.call('/automation')).body;
  assert.deepEqual(a.groups.map(g => g.key), ['pause', 'limits', 'checkbacks', 'jobs']);
  const L = key => a.groups[1].settings.find(x => x.key === key);
  assert.deepEqual([L('dailyReplies').value, L('dailyReplies').preset, L('dailyReplies').saved, L('dailyReplies').default], [1, true, false, 40], 'the env preset sets the starting value');
  assert.deepEqual([L('claudeWeekly').value, L('codexWeekly').value], [60, 60]);
  assert.deepEqual(Object.keys(a).sort(), ['checkbacks', 'groups', 'jobs', 'notices', 'paused', 'usage', 'warnings']);
  assert.deepEqual(a.checkbacks, { on: false, pending: 0, running: 0 }, '1.119: off by default');
  assert.equal(a.usage.days.length, 7);
  for (const [p, body] of [['/automation/settings', { group: 'limits', values: { dailyReplies: 5 } }], ['/pause', {}], ['/resume', {}]]) {
    assert.equal((await s.call(p, body, s.bearer())).status, 401, `${p}: the CLI token is refused`);
  }
  assert.equal((await s.call('/automation', null, s.bearer())).status, 401);
  // every setting saves and is refused out of range (all or nothing)
  const good = { pause: { ownMessages: 'blocked', inboxWatch: false, backgroundJobs: false, rearmRetries: false, confirm: false },
    limits: { claudeWeekly: 70, claudeFiveHour: 'off', codexWeekly: 75, codexFiveHour: 95, dailyReplies: 2, countOwnerWork: true, ceilingsHoldOwnerWork: true, openrouterDaily: 12.5,
      longestReply: 30, countWaiting: true, notice: 'settings', staleHours: 12 } };
  for (const [group, values] of Object.entries(good)) {
    const r = await s.call('/automation/settings', { group, values });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    for (const [k, v] of Object.entries(values)) { const x = r.body.groups.find(g => g.key === group).settings.find(y => y.key === k); assert.deepEqual([x.value, x.saved], [v, true], k); }
  }
  a = (await s.call('/automation')).body;
  assert.ok(a.warnings.some(w => w === 'Claude plan, 5-hour: stop unattended work at has no limit.'));
  const bad = await s.call('/automation/settings', { group: 'limits', values: { dailyReplies: 9, longestReply: 2 } });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /Longest unattended reply must be 5 min to 480 min, or No limit\./);
  assert.equal((await s.call('/automation')).body.groups[1].settings.find(x => x.key === 'dailyReplies').value, 2, 'nothing saved');
  for (const v of [0, 1001, 'many', 2.5]) assert.equal((await s.call('/automation/settings', { group: 'limits', values: { dailyReplies: v } })).status, 400, String(v));
  assert.equal((await s.call('/automation/settings', { group: 'limits', values: { dailyReplies: 3 } }, { 'sec-fetch-site': 'cross-site', cookie: '' })).status, 401);
  await ownerControlRefuses(s, 18945);
  assert.equal((await s.call('/automation')).body.groups[1].settings.find(x => x.key === 'dailyReplies').value, 2, 'the refused saves changed nothing');
  // reset: the table values, or this install's presets
  for (const group of ['pause', 'limits', 'checkbacks', 'jobs']) assert.equal((await s.call('/automation/settings', { group, reset: true })).status, 200);
  a = (await s.call('/automation')).body;
  assert.ok(a.groups.every(g => g.settings.every(x => !x.saved)));
  assert.deepEqual(a.groups[0].settings.map(x => [x.key, x.value]), [['ownMessages', 'run'], ['inboxWatch', true], ['backgroundJobs', true], ['rearmRetries', true], ['runOverdue', true], ['confirm', true]]);
  assert.equal(a.groups[1].settings.find(x => x.key === 'dailyReplies').value, 1, 'back to the preset');
  assert.equal(a.groups[1].settings.find(x => x.key === 'longestReply').value, 60);
  assert.ok(s.audit().some(x => x.action === 'settings' && x.group === 'limits' && x.reset === true));

  // ---- the daily count (preset 1, owner work counted): the first queue drain runs, the second is held, once noticed ----
  const c = await s.start('claude', 'limit host __SLOW__');
  for (const text of ['limit drain one __SLOW__', 'limit drain two']) assert.equal((await s.call(`/session/${s.e(c)}/message`, { text, mode: 'queue', approvalMode: 'full' })).status, 202);
  await s.until(() => s.claudeCalls().some(x => x.text === 'limit drain one __SLOW__'), 15000, 'the first drain');
  const first = await s.running(c);
  assert.equal(first.state.origin, 'queue', 'the running reply says who started it');
  await s.idle(c); await sleep(800);
  assert.ok(!s.claudeCalls().some(x => x.text === 'limit drain two'), 'the second drain is over the daily limit');
  assert.equal((await s.session(c)).state.label, 'Queue paused');
  a = (await s.call('/automation')).body;
  assert.deepEqual(a.notices.map(n => n.reason), ['daily_limit']); assert.match(a.notices[0].text, /1 unattended replies ran today/);
  assert.equal(a.usage.today.replies, 1);
  // a changed limit applies to the next start: raised, the next drain runs
  assert.equal((await s.call('/automation/settings', { group: 'limits', values: { dailyReplies: 5 } })).status, 200);
  assert.equal((await s.call(`/session/${s.e(c)}/message`, { text: 'limit owner again', approvalMode: 'full' })).status, 202);
  await s.until(() => s.claudeCalls().some(x => x.text === 'limit drain two'), 15000, 'the drain under the raised limit');
  await s.idle(c);

  // ---- Blocked: the owner's sends get 409 while paused; adding to the queue still works ----
  assert.equal((await s.call('/automation/settings', { group: 'pause', values: { ownMessages: 'blocked' } })).status, 200);
  assert.equal((await s.call('/pause')).body.ownMessages, 'blocked');
  assert.equal((await s.call('/pause', {})).status, 200);
  const refused = await s.call('/new', { provider: 'claude', cwd: s.cwd, text: 'blocked new', approvalMode: 'full' });
  assert.deepEqual([refused.status, refused.body], [409, { error: 'Pocket is paused. Resume to send.', paused: true }]);
  const msg = await s.call(`/session/${s.e(c)}/message`, { text: 'blocked message', approvalMode: 'full' });
  assert.equal(msg.status, 409); assert.equal(msg.body.paused, true);
  assert.equal((await s.call(`/session/${s.e(c)}/branch`, { text: 'blocked branch', approvalMode: 'full' })).status, 409);
  assert.equal((await s.call(`/session/${s.e(c)}/message`, { text: 'blocked but queued', mode: 'queue', approvalMode: 'full' })).status, 202);
  assert.ok(!s.claudeCalls().some(x => /^blocked/.test(x.text || '')));
  assert.equal((await s.call('/resume', {})).body.ok, true);
  assert.equal((await s.call('/new', { provider: 'claude', cwd: s.cwd, text: 'after resume', approvalMode: 'full' })).status, 202);

  // ---- Inbox Watch: paused through its own flag, and Resume clears only what Pause all set ----
  assert.equal((await s.call('/settings', { inbox: true })).status, 200);
  assert.equal((await s.call('/pause')).body.would.inboxWatch, true);
  let pz = await s.call('/pause', {});
  assert.equal(pz.body.stopped.inboxWatch, true);
  assert.equal((await s.call('/inbox/watch')).body.settings.paused, true);
  let rz = await s.call('/resume', {});
  assert.equal(rz.status, 200); assert.equal(rz.body.inboxWatch, 'resumed');
  assert.equal((await s.call('/inbox/watch')).body.settings, null, 'back to the config file, as before the pause');
  pz = await s.call('/pause', {});
  const mine = { ...(await s.call('/inbox/watch')).body.settings, paused: true, every: 30 };
  assert.equal((await s.call('/inbox/watch', { settings: mine })).status, 200, 'the owner changes Inbox Watch while paused');
  rz = await s.call('/resume', {});
  assert.equal(rz.status, 200); assert.equal(rz.body.inboxWatch, 'left_paused', 'Resume says Inbox Watch was left paused');
  assert.ok(s.audit().some(x => x.action === 'resume' && x.inboxWatch === 'left_paused'));
  assert.equal((await s.call('/inbox/watch')).body.settings.paused, true, 'Resume leaves a pause the owner set alone');
  assert.equal((await s.call('/inbox/watch', { settings: null })).status, 200);
  // the owner's change while paused set it running again: Resume does not say it was left paused
  pz = await s.call('/pause', {});
  assert.equal(pz.body.stopped.inboxWatch, true);
  const running = { ...(await s.call('/inbox/watch')).body.settings, paused: false };
  assert.equal((await s.call('/inbox/watch', { settings: running })).status, 200);
  rz = await s.call('/resume', {});
  assert.equal(rz.status, 200); assert.equal(rz.body.inboxWatch, null, 'Inbox Watch is running, so nothing was left paused');
  assert.equal(s.audit().filter(x => x.action === 'resume').at(-1).inboxWatch, undefined, 'nor does the audit line say so');
  assert.equal((await s.call('/inbox/watch')).body.settings.paused, false);
  assert.equal((await s.call('/inbox/watch', { settings: null })).status, 200);
  assert.equal((await s.call('/automation/settings', { group: 'pause', values: { inboxWatch: false } })).status, 200);
  assert.equal((await s.call('/pause')).body.would.inboxWatch, false, 'the owner can keep Inbox Watch out of Pause all');

  // ---- a coordination wake while paused queues its message and starts nothing ----
  assert.equal((await s.call('/automation/settings', { group: 'pause', reset: true })).status, 200);
  assert.equal((await s.call('/settings', { coordination: true })).status, 200);
  const runnerOf = id => s.until(() => s.claudeCalls().find(x => x.id === id)?.runnerToken, 10000, 'the runner token');
  const holder = await s.start('claude', 'coord holder __HANG__'), th = await runnerOf(holder);
  const waiter = await s.start('claude', 'coord waiter __HANG__'), tw = await runnerOf(waiter);
  assert.equal((await s.call('/coordination/hold', { name: 'pause-test', reason: 'Testing' }, { ...s.bearer(), 'x-pocket-runner': th })).status, 200);
  const w = await s.call('/coordination/wait', { name: 'pause-test' }, { ...s.bearer(), 'x-pocket-runner': tw });
  assert.equal(w.body.free, false);
  assert.equal((await s.call(`/session/${s.e(waiter)}/stop`, {})).status, 200); await s.idle(waiter);
  assert.equal((await s.call('/pause', {})).status, 200); await s.idle(holder);
  assert.equal((await s.call('/coordination/owner-release', { name: 'pause-test' })).status, 200, 'the holder was stopped by Pause all, so the owner releases it');
  const woke = await s.until(async () => { const r = (await s.call(`/session/${s.e(waiter)}/queue`)).body; return r.items.length ? r : null; }, 10000, 'the wake row');
  assert.match(woke.items[0].text, /^\[Pocket coordination\] pause-test is free/);
  assert.equal(woke.items[0].origin, 'coordination'); assert.equal(woke.items[0].rootOrigin, 'owner');
  await sleep(800);
  assert.equal(woke.active, false); assert.ok(!s.claudeCalls().some(x => /^\[Pocket coordination\]/.test(x.text || '')), 'the wake did not start while paused');
  assert.equal((await s.call('/resume', {})).body.ok, true);
});

// 1.124.2 (http-01): the CLI token is refused on Resume, so no agent or script on the host can lift a pause. Setting Inbox
// Watch running again through its own route (pocket-inbox watch set --resume, or reset to a config file that may say
// running) would lift Pause all's hold on it the same way, so while paused that token may change Inbox Watch only so it
// stays paused. The owner's cookie still can; Check now is documented to run while paused and is left alone.
test('Paused: the CLI token cannot set Inbox Watch running again; it can still change it while it stays paused, and the owner can', { timeout: 60_000 }, async t => {
  const s = await boot(t, 18966, { env: { POCKET_INBOX_RUNNER: '0' } });
  assert.equal((await s.call('/settings', { inbox: true })).status, 200);
  assert.equal((await s.call('/pause', {})).body.stopped.inboxWatch, true);
  assert.equal((await s.call('/resume', {}, s.bearer())).status, 401, 'the CLI token cannot resume');
  const cur = (await s.call('/inbox/watch', null, s.bearer())).body.settings;
  assert.equal(cur.paused, true);
  for (const settings of [{ ...cur, paused: false }, { ...cur, paused: undefined }, null]) {
    const r = await s.call('/inbox/watch', { settings }, s.bearer());
    assert.deepEqual([r.status, r.body.code], [409, 'paused'], `${JSON.stringify(settings)}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, /Pocket is paused/);
  }
  assert.equal((await s.call('/inbox/watch')).body.settings.paused, true, 'Inbox Watch stays paused');
  assert.match(s.logs(), /inbox watch settings refused \(paused\) by=cli/);
  // a change that keeps it paused goes through, and Resume then lets it go as Pause all set it
  const kept = await s.call('/inbox/watch', { settings: { ...cur, every: 30 } }, s.bearer());
  assert.equal(kept.status, 200, JSON.stringify(kept.body)); assert.equal(kept.body.settings.paused, true);
  assert.equal((await s.call('/inbox/check', {}, s.bearer())).status, 200, 'Check now is still the agent\'s to ask for');
  // the owner's own change while paused still sets it running
  assert.equal((await s.call('/inbox/watch', { settings: { ...cur, paused: false } })).status, 200);
  assert.equal((await s.call('/inbox/watch')).body.settings.paused, false);
  assert.equal((await s.call('/resume', {})).status, 200);
  // not paused: the token sets it as before
  assert.equal((await s.call('/inbox/watch', { settings: { ...cur, paused: true } }, s.bearer())).status, 200);
  assert.equal((await s.call('/inbox/watch', { settings: { ...cur, paused: false } }, s.bearer())).status, 200);
});


test('Background jobs and replies the agent starts: Pause all stops them on Claude and Codex, with no push', { timeout: 120_000 }, async t => {
  const { s, push } = await bootWithPush(t, 18946, { POCKET_TEST_BG_MS: '2500', POCKET_TEST_AUTOTURN_MS: '1500' });
  // A Claude conversation Working in background: Pause all stops its job, so the reply the CLI starts when it ends never comes
  const bg = await s.start('claude', 'bg job __BG__');
  const would = await s.until(async () => { const w = (await s.call('/pause')).body.would; return w.background === 1 ? w : null; }, 10000, 'the background job to count');
  assert.deepEqual(would.replies, { claude: 0, codex: 0, openrouter: 0 }, 'the reply itself has ended');
  const p = await s.call('/pause', {});
  assert.equal(p.body.stopped.background, 1);
  assert.match(s.logs(), /stopping 1 background job\(s\) \(Pause all\) session=/);
  assert.equal(s.audit().find(x => x.action === 'pause').background, 1);
  await sleep(3500); // past the job's end
  assert.ok(!s.logs().includes(`turn start (started by the agent) session=${bg}`), 'the CLI started no reply');
  assert.deepEqual(push.for(bg), [], 'and nothing was pushed');
  assert.equal((await s.call('/resume', {})).status, 200);

  // Off: the job keeps running until it starts a reply, and that reply is stopped at once (its process ends with it). It is nobody's queue row, so lastOrigin clears.
  assert.equal((await s.call('/automation/settings', { group: 'pause', values: { backgroundJobs: false } })).status, 200);
  const host = await s.start('claude', 'bg host __SLOW__');
  assert.equal((await s.call(`/session/${s.e(host)}/message`, { text: 'bg queued __BG__', mode: 'queue', approvalMode: 'full' })).status, 202);
  await s.until(() => s.prompts('claude').includes('bg queued __BG__'), 10000, 'the queued message to start');
  await s.idle(host); await sleep(300);
  assert.equal(s.smeta()[host].lastOrigin, 'queue');
  const p2 = await s.call('/pause', {});
  assert.deepEqual([p2.body.stopped.background, p2.body.stopped.replies.claude], [0, 0], 'Off: nothing stopped now');
  await s.until(() => s.logs().includes(`stop requested (paused; the agent started a reply) session=${host}`), 8000, 'the reply the job started to be stopped');
  await s.idle(host); await sleep(500);
  assert.ok(!s.smeta()[host].lastOrigin, 'a reply the agent started is not the queue\'s');
  assert.deepEqual(push.for(host), [], 'no push for the stopped reply (the queued one before it left a job running)');

  // Codex starts a turn by itself (a background terminal finished) while paused: interrupted at once, with no push
  assert.equal((await s.call('/resume', {})).status, 200);
  const cx = await s.start('codex', 'cx auto __AUTOTURN__');
  await s.until(() => push.for(cx).length === 1, 10000, 'the Codex reply\'s push');
  assert.equal((await s.call('/pause', {})).status, 200);
  await s.until(() => /stop requested \(paused; the agent started a reply\) thread=/.test(s.logs()), 8000, 'the turn Codex started to be stopped');
  await s.idle(cx); await sleep(800);
  assert.ok(!fs.existsSync(path.join(s.dir, 'calls.autoturns')), 'the turn was interrupted before it finished');
  assert.equal(push.for(cx).length, 1, 'no push for it');
  assert.ok(!s.smeta()[cx]?.lastOrigin);

  // A Claude reply still running with a background job: stopping the reply ends its process (the process group, as Stop
  // does) and the job with it, counted once. That holds with the switch Off too: the job can't outlive its process.
  assert.equal((await s.call('/resume', {})).status, 200);
  const runnerPid = id => { const d = path.join(s.data, 'turnlogs'); return JSON.parse(fs.readFileSync(path.join(d, fs.readdirSync(d).find(f => f.startsWith(id) && f.endsWith('.runner.json'))), 'utf8')).pid; };
  for (const on of [true, false]) {
    assert.equal((await s.call('/automation/settings', { group: 'pause', values: { backgroundJobs: on } })).status, 200);
    const id = await s.start('claude', `bg running ${on} __BGHANG__`);
    const w = await s.until(async () => { const x = (await s.call('/pause')).body.would; return x.background === 1 ? x : null; }, 10000, 'the running reply\'s job to count');
    assert.equal(w.replies.claude, 1, 'the reply counts as a reply');
    const pid = runnerPid(id);
    const pz = await s.call('/pause', {});
    assert.deepEqual([pz.body.stopped.replies.claude, pz.body.stopped.background], [1, 1], `switch ${on ? 'On' : 'Off'}: one reply, one job`);
    assert.equal(s.audit().filter(x => x.action === 'pause').at(-1).background, 1);
    await s.idle(id);
    await s.until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 5000, 'the process and its job to end');
    assert.match(s.logs(), new RegExp(`stopping 1 background job\\(s\\) with the running reply \\(Pause all\\) session=${id}`));
    assert.equal((await s.call('/resume', {})).status, 200);
  }
});

test('Paused while a queued message or a retry reopens its Codex conversation: nothing starts, the row stays and the retry is held', { timeout: 120_000 }, async t => {
  const dirSlow = tmpDir(), slow = path.join(dirSlow, 'slow-resume');
  const { s, push } = await bootWithPush(t, 18947, { FAKE_CODEX_SLOW_RESUME: slow, POCKET_IDLE_CLOSE_MS: '1500' });
  const resumes = () => s.lines(path.join(s.dir, 'calls.resumes')).length;
  fs.writeFileSync(slow, ''); // every reopen answers 1.5 s late, so Pause all lands after the gate and before the turn

  // a queued message that needs a fresh process (Review actions; the reply before it ran with Full access)
  const q = await s.start('codex', 'gap host __SLOW__');
  assert.equal((await s.call(`/session/${s.e(q)}/message`, { text: 'gap queued', mode: 'queue', approvalMode: 'review' })).status, 202);
  let n = resumes();
  await s.until(() => resumes() > n, 15000, 'the queued message to reopen the conversation');
  assert.equal((await s.call('/pause', {})).status, 200);
  await sleep(2500);
  assert.ok(!s.prompts('codex').includes('gap queued'), 'the queued message did not start');
  assert.deepEqual((await s.queue(q)).items.map(i => [i.text, i.status]), [['gap queued', 'pending']], 'its row is back to pending');
  assert.equal((await s.session(q)).state.label, 'Queue paused');
  assert.match(s.logs(), /queue start held \(paused\) session=/);
  assert.equal(push.for(q).length, 1, 'nothing started after the reply, so its own push went out');
  assert.equal((await s.call('/resume', {})).status, 200);

  // a usage-limit retry that reopens the conversation (closed while it waited)
  const lim = await s.start('codex', 'gap limit __LIMIT__');
  await s.until(async () => (await s.session(lim))?.state?.label === 'Waiting for usage reset', 10000, 'the retry to be armed');
  n = resumes();
  await s.until(() => resumes() > n, 20000, 'the retry to reopen the conversation');
  assert.equal((await s.call('/pause', {})).status, 200);
  await sleep(2500);
  assert.ok(!s.prompts('codex').some(x => RETRIED.test(x)), 'the retry did not start');
  const st = (await s.session(lim)).state;
  assert.deepEqual([st.label, st.held], ['Retry held', true]);
  assert.deepEqual((await s.call('/pause')).body.held, { retries: 1, checkbacks: 0 });
  fs.unlinkSync(slow);
  assert.equal((await s.call('/resume', {})).body.rearmed, 1);
  await s.until(() => s.prompts('codex').some(x => RETRIED.test(x)), 15000, 'the retry after Resume');
});

test('A queued message the daily limit holds: the reply before it is still pushed, on all three engines', { timeout: 120_000 }, async t => {
  const { s, push } = await bootWithPush(t, 18948, { POCKET_AUTOMATION_DAILY_REPLIES: '1', POCKET_AUTOMATION_COUNT_OWNER_WORK: 'on' });
  // the day's one unattended reply is the first drain on Claude; the second is held, and the reply before it is pushed
  const c = await s.start('claude', 'daily host __SLOW__');
  for (const text of ['daily drain one', 'daily drain two']) assert.equal((await s.call(`/session/${s.e(c)}/message`, { text, mode: 'queue', approvalMode: 'full' })).status, 202);
  await s.until(() => s.prompts('claude').includes('daily drain one'), 15000, 'the first drain');
  await s.idle(c);
  await s.until(() => push.for(c).length, 5000, 'the push for the reply before the held row');
  const ids = { claude: c };
  for (const engine of ['codex', 'acp']) {
    const id = ids[engine] = await s.start(engine, `daily host ${engine} __SLOW__`);
    assert.equal((await s.call(`/session/${s.e(id)}/message`, { text: `daily drain ${engine}`, mode: 'queue', approvalMode: 'full' })).status, 202);
    await s.idle(id);
    await s.until(() => push.for(id).length, 5000, `the ${engine} reply's push`);
  }
  await sleep(1000);
  assert.ok(!s.prompts('claude').includes('daily drain two'));
  for (const engine of ['codex', 'acp']) assert.ok(!s.prompts(engine).includes(`daily drain ${engine}`), `${engine}: held`);
  for (const [engine, id] of Object.entries(ids)) {
    assert.equal(push.for(id).length, 1, `${engine}: one push`);
    assert.equal((await s.session(id)).state.label, 'Queue paused', engine);
  }
  assert.deepEqual((await s.call('/automation')).body.notices.map(x => x.reason), ['daily_limit']);
});

test('Paused on Codex and OpenRouter: the owner\'s message runs, the queue stays, a usage limit\'s retry is held and its push says so; Resume re-arms', { timeout: 120_000 }, async t => {
  const { s, push } = await bootWithPush(t, 18949);
  assert.equal((await s.call('/pause', {})).status, 200);
  const limited = {};
  for (const engine of ['codex', 'acp']) {
    const id = await s.start(engine, `paused own ${engine} __SLOW__`);
    assert.equal((await s.call(`/session/${s.e(id)}/message`, { text: `paused queued ${engine}`, mode: 'queue', approvalMode: 'full' })).status, 202);
    await s.idle(id); await sleep(1000);
    assert.ok(s.prompts(engine).includes(`paused own ${engine} __SLOW__`), `${engine}: the owner's message ran`);
    assert.ok(!s.prompts(engine).includes(`paused queued ${engine}`), `${engine}: the queue did not drain`);
    assert.equal((await s.session(id)).state.label, 'Queue paused', engine);
    limited[engine] = await s.start(engine, `paused limit ${engine} __LIMIT__`);
  }
  await s.until(() => push.for(limited.codex).length && push.for(limited.acp).length, 10000, 'the Codex and OpenRouter limit pushes');
  // Claude too, with Resume set not to re-arm: its push says a message carries on
  assert.equal((await s.call('/automation/settings', { group: 'pause', values: { rearmRetries: false } })).status, 200);
  limited.claude = await s.start('claude', 'paused limit claude __LIMIT__');
  for (const [engine, id] of Object.entries(limited)) await s.until(async () => (await s.session(id))?.state?.label === 'Retry held', 10000, `${engine}: the retry held`);
  await s.until(() => Object.values(limited).every(id => push.for(id).length), 5000, 'the limit pushes');
  assert.deepEqual(push.for(limited.codex), ['Usage limit reached. The retry is held until you resume']);
  assert.deepEqual(push.for(limited.acp), ['Rate limited. The retry is held until you resume']);
  assert.deepEqual(push.for(limited.claude), ['Usage limit reached. The retry is held; send a message to carry on']);
  assert.match(s.logs(), /auto-resume held \(paused\)/);
  await sleep(6000); // past every retry's time
  for (const engine of ['claude', 'codex', 'acp']) assert.ok(!s.prompts(engine).some(x => RETRIED.test(x)), `${engine}: the held retry did not run`);
  assert.equal((await s.call('/automation/settings', { group: 'pause', values: { rearmRetries: true } })).status, 200);
  assert.equal((await s.call('/resume', {})).body.rearmed, 3);
  for (const engine of ['claude', 'codex', 'acp']) await s.until(() => s.prompts(engine).some(x => RETRIED.test(x)), 15000, `${engine}: the retry after Resume`);
});
