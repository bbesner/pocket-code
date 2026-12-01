// 1.135.3: a short Claude CLI call that outlives Pocket's wait is not killed, because it may be renewing
// the claude.ai sign-in; killing it mid-renewal lost the new refresh token and forced a fresh sign-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readClaudeIdentity, CLI_LIMIT_MS } from '../environment.mjs';
import { runClaude } from '../titles.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
// A fake CLI that counts its starts, sleeps, then records that it finished (as a renewal would save its token).
function fakeCli(sleepS, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-renewal-'));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, `#!/bin/sh\necho x >> "${dir}/starts"\nsleep ${sleepS}\necho saved > "${dir}/finished"\n${body}\n`, { mode: 0o755 });
  const starts = () => (fs.existsSync(path.join(dir, 'starts')) ? fs.readFileSync(path.join(dir, 'starts'), 'utf8').trim().split('\n').length : 0);
  return { dir, bin, starts, finished: () => fs.existsSync(path.join(dir, 'finished')), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the limit leaves room for a slow sign-in renewal', () => {
  assert.ok(CLI_LIMIT_MS >= 60_000);
});

test('a slow auth status reads as unknown but is left to finish, and concurrent checks share it', async () => {
  const cli = fakeCli(0.6, `echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"team"}'`);
  try {
    const [a, b] = await Promise.all([readClaudeIdentity(cli.bin, process.env, { answerMs: 100 }), readClaudeIdentity(cli.bin, process.env, { answerMs: 100 })]);
    assert.equal(a.signedIn, null); assert.equal(b.signedIn, null);
    assert.equal(cli.starts(), 1, 'two checks at once start one CLI, so they cannot race each other to renew');
    assert.equal(cli.finished(), false);
    await wait(900);
    assert.equal(cli.finished(), true, 'the CLI ran past the wait instead of being killed');
    const again = await readClaudeIdentity(cli.bin, process.env, { answerMs: 2000 });
    assert.equal(again.signedIn, true); assert.equal(again.plan, 'team');
    assert.equal(cli.starts(), 2, 'a finished check is not reused');
  } finally { cli.done(); }
});

test('auth status that never ends is stopped at the limit', async () => {
  const cli = fakeCli(5, '');
  try {
    const r = await readClaudeIdentity(cli.bin, process.env, { answerMs: 50, limitMs: 200 });
    assert.equal(r.signedIn, null);
    await wait(700);
    assert.equal(cli.finished(), false);
    // The stopped run is forgotten, so the next check starts a fresh CLI.
    await readClaudeIdentity(cli.bin, process.env, { answerMs: 50, limitMs: 200 });
    assert.equal(cli.starts(), 2);
  } finally { cli.done(); }
});

test('a title past its wait gives up without killing the CLI', async () => {
  const cli = fakeCli(0.6, `echo '{"is_error":false,"result":"late title","modelUsage":{}}'`);
  try {
    assert.equal(await runClaude(cli.bin, 'text', { system: 's', timeoutMs: 100 }), null);
    await wait(900);
    assert.equal(cli.finished(), true);
  } finally { cli.done(); }
});
