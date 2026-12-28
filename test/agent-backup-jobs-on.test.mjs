// T46, second half (docs/plans/agent-backup-model.md): the job-key suites pass with the backup model for agents switched on.
// Each file runs as it is, in a process of its own, with JOB_TESTS_AGENT_BACKUP set (test/job-tests-switch.mjs). They run side
// by side, so this takes about as long as the longest of them, job-routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-on-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function runFile(name, t) {
  const record = path.join(dir, name + '.servers');
  // NODE_TEST_CONTEXT would make the child report to this file's runner instead of running on its own.
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const child = spawn(process.execPath, ['--test', '--test-reporter=tap', `test/${name}.test.mjs`], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, POCKET_SKILLS: '0', JOB_TESTS_AGENT_BACKUP: record } });
  t.after(() => { if (child.exitCode === null) child.kill('SIGTERM'); });
  let out = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);
  return new Promise(resolve => child.once('close', code => {
    const count = what => Number(new RegExp(`^# ${what} (\\d+)$`, 'm').exec(out)?.[1] ?? NaN);
    const servers = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').length : 0;
    resolve({ code, out, servers, pass: count('pass'), fail: count('fail'), cancelled: count('cancelled'), skipped: count('skipped') });
  }));
}

test('T46. The job-key suites pass with the backup setting on', { timeout: 600_000, concurrency: true }, async t => {
  await Promise.all(['job-guards', 'job-propose', 'job-settle', 'job-keys', 'job-routes'].map(name => t.test(name, async t => {
    const r = await runFile(name, t);
    const failed = r.out.split('\n').filter(l => /^\s*not ok /.test(l)).join('\n');
    assert.deepEqual([r.code, r.fail, r.cancelled, r.skipped], [0, 0, 0, 0], `${name}:\n${failed}\n${r.out.slice(-3000)}`);
    assert.ok(r.pass > 0, name + ' ran no test');
    if (name !== 'job-keys') assert.ok(r.servers > 0, name + ': no server was started with the setting on'); // job-keys has no server
  })));
});
