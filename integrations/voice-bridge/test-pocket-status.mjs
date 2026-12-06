import assert from 'node:assert/strict';
import test from 'node:test';
import { status } from './pocket-status.mjs';

globalThis.PocketSecrets = { scan: text => text.includes('PRIVATE_FIXTURE') ? [{}] : [] };
const first = { id: 'one', title: 'Migration', provider: 'codex', active: true, waiting: true,
  state: { label: 'Needs approval', confirmed: true }, mtimeMs: 1234 };
const report = { sessions: [first], counts: { total: 20, running: 1, waiting: 1, approvals: 1, questions: 0 },
  checkedAt: 5678, pause: { paused: true }, warnings: ['Partial provider list'] };
const invalidId = () => false;

test('preserves overlap, partial reads, time and pause state', async () => {
  const result = await status({}, async () => report, invalidId);
  assert.deepEqual(result.running, result.waiting);
  assert.equal(result.counts_in_recent_window.waiting, 1);
  assert.equal(result.paused, true);
  assert.deepEqual(result.warnings, report.warnings);
  assert.equal(result.checked_at, new Date(5678).toISOString());
});

test('ambiguous matches return choices without reading a conversation', async () => {
  const rows = Array.from({length: 9}, (_, i) => ({ ...first, id: String(i) }));
  const result = await status({ query: 'Migration' }, async args => {
    assert.equal(args[0], 'list');
    return { ...report, sessions: rows };
  }, invalidId);
  assert.equal(result.matches.length, 8);
  assert.equal(result.more_matches, true);
  assert.equal(result.session, undefined);
});

test('one match returns only bounded status fields from the selected conversation', async () => {
  const selected = { ...first, checkedAt: 5678, cwd: '/private', title: 'PRIVATE_FIXTURE',
    approvals: [{ title: 'Review release', args: ['private'] }],
    messages: [{role: 'assistant', text: 'Latest update'}, {role: 'user', text: 'Raw user text'}] };
  const result = await status({query: 'migration'}, async args => args[0] === 'list' ? report : selected, invalidId);
  assert.equal(result.session.title, '[sensitive text withheld]');
  assert.deepEqual(result.approvals, ['Review release']);
  assert.equal(result.latest_assistant_update.text, 'Latest update');
  assert.doesNotMatch(JSON.stringify(result), /Raw user text|private|PRIVATE_FIXTURE/);
});
