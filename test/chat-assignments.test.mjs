import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareAssignments, applyAssignments, directAssignment } from '../chat-assignments.mjs';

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
