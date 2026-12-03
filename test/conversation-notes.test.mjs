import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConversationNotes } from '../conversation-notes.mjs';

test('duplicate requests and a restart around provider delivery', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-notes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'notes.json');
  const s = new ConversationNotes(file);
  const data = { from: 'a', to: 'c', text: 'Ready', author: 'agent', key: 'stable-key' };
  const n = s.send(data);
  assert.throws(() => s.send({ ...data, text: 'Changed' }), /already used/);
  const rows = s.reserve('c');
  const after = new ConversationNotes(file);
  assert.equal(after.send(data).id, n.id);
  assert.equal(after.send(data).status, 'unconfirmed');
  assert.deepEqual(after.reserve('c'), []);
  after.acknowledge('c', n.id);
  after.transition(rows, 'unconfirmed', 'delivered');
  assert.equal(after.history('c')[0].status, 'acknowledged');
  after.write = () => { throw new Error('disk full'); };
  assert.throws(() => after.send({ ...data, key: 'another-key' }), /disk full/);
  assert.equal(after.notes.length, 1);
});
