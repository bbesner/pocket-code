import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { coldBriefing, searchHistory } from '../cold-handoff.mjs';

test('Codex cold handoff reads only the final exchange and searches prior visible messages', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cold-handoff-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "history's file");
  const row = (type, text, phase) => ({ type: 'event_msg', payload: { type: 'item_completed', item: { type, content: [{ type: 'text', text }], phase } } });
  const rows = [row('UserMessage', 'Choose the orchid'), row('AgentMessage', 'Orchid works.'),
    row('UserMessage', 'Next request'), row('AgentMessage', 'Planning', 'commentary'), row('CommandExecution', 'Orchid secret'),
    row('AgentMessage', 'Final reply', 'final_answer')];
  const write = () => fs.writeFile(file,rows.map(x=>JSON.stringify(x)).join('\n'));
  await write();
  const text = await coldBriefing(file, 'codex', '/app/pocket-history.mjs');
  assert.match(text,/Previous request:\nNext request/);
  assert.match(text,/Previous reply:\nFinal reply/);
  assert.doesNotMatch(text,/orchid|Planning/i);
  assert.deepEqual(await searchHistory(file,'codex','orchid'), ['user: Choose the orchid','assistant: Orchid works.']);
  rows.push(row('UserMessage', 'A reply is still due'));
  await write();
  assert.equal(await coldBriefing(file,'codex','/app/tool'),null);
});
