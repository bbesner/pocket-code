import test from 'node:test';
import assert from 'node:assert/strict';
import { activeWait, commandWait, startWait, waitProgress } from '../session-waits.mjs';

test('only a running wait tool supplies a label; time bounds survive missing completion events', () => {
  const turn = {}, now = Date.now();
  for (const other of ['echo sleep 5', 'gh pr checks', 'sleep 20 && npm test', 'echo gh run watch', 'gh pr checks --watch; false'])
    assert.equal(commandWait(other), null);
  startWait(turn, 'gh', commandWait('/bin/bash -lc "gh pr checks 42 --watch"'), now - 31_000);
  assert.equal(activeWait(turn, now), null);
  waitProgress(turn, 'gh');
  assert.equal(activeWait(turn, now), 'Waiting for GitHub checks');
  startWait(turn, 'delay', commandWait('sleep 2 # Waiting for deployment'), now);
  turn.liveWaits.delete('gh');
  assert.equal(activeWait(turn, now + 1), 'Waiting for deployment');
  assert.equal(activeWait({...turn, stopped:true}, now), null);
  assert.equal(activeWait(turn, now + 2000), null);
  assert.equal(activeWait({}, now), null);
});
