import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmedAssignmentDelivery, prepareAssignments, applyAssignments, directAssignment } from '../chat-assignments.mjs';

test('Recover a webhook setup after the specialist write fails without creating a second secret', () => {
  const agent = { id: 'example', assignments: [], profile: { name: 'Example' } };
  const store = { state: { agents: [agent] }, get: () => agent, update(fn) { fn(this.state); } };
  const spec = directAssignment('Assign Example by webhook test-hook: Review a batch.', [agent]);
  const draft = prepareAssignments(store, 'chat', spec, 'review');
  const saved = new Map();
  const vault = { byName: k => saved.get(k), act(item, { assignmentSetup }) {
    assert.ok(!saved.has(item.name));
    saved.set(item.name, { values: item.values, assignmentSetup });
  } };
  const finish = () => applyAssignments({ store, draft, make: row => ({ repeat: row.repeat }),
    vault, hookUrl: k => 'http://127.0.0.1:1234/api/agent-hooks/' + k });
  const update = store.update;
  store.update = () => { throw Error('write failed'); };
  assert.throws(finish, /write failed/);
  assert.equal(agent.assignments.length, 0);
  assert.equal(saved.size, 1);
  store.update = update;
  finish();
  finish();
  assert.equal(agent.assignments.length, 1);
  assert.equal(saved.size, 1);
  assert.equal(agent.assignments[0].hookHash.length, 64);
  assert.ok(!JSON.stringify(store.state).includes('/api/agent-hooks/'));
});

test('ambiguous active names require a stable ID', () => {
  const agents = ['one', 'two'].map(id => ({ id, profile: { name: 'Example' } }));
  assert.throws(() => directAssignment('Assign Example now: review', agents), /agent ID/);
  assert.equal(directAssignment('Assign two now: review', agents)[0].agent, 'two');
  agents.push({ id: 'three', profile: { name: 'two words' } });
  assert.equal(directAssignment('Assign two words now: review', agents)[0].agent, 'three');
});

test('assignment receipt reflects the committed work when conversation delivery fails', async () => {
  for (const send of [res => res.status(409).json({error:'busy'}), () => { throw Error('offline'); }])
    assert.deepEqual(await confirmedAssignmentDelivery(send), { ok: true, assigned: true, replyUnconfirmed: true });
  assert.deepEqual(await confirmedAssignmentDelivery(res => res.status(202).json({queued:true})), { assigned:true, queued:true });
});
