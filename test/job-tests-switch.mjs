// Test helper (not a test file): lets the job-key suites (test/job-*.test.mjs) run with the backup model for agents switched
// on, for the second half of T46 (docs/plans/agent-backup-model.md). Their boot() asks here for each server it starts.
// Without JOB_TESTS_AGENT_BACKUP nothing changes. With it (test/agent-backup-jobs-on.test.mjs), Agents and the backup setting
// are on unless the test itself says otherwise, each fixed port is swapped for a free one, so the same file can run beside
// itself, and one line per server goes to the file the variable names: the proof that the switch reached the servers.
import fs from 'node:fs';
import { freePort } from './free-port.mjs';

const ports = new Map(); // the port a test names -> the one it gets, the same again after a restart

export async function backupSwitch(port) {
  const record = process.env.JOB_TESTS_AGENT_BACKUP;
  if (!record) return { port, env: {} };
  if (!ports.has(port)) ports.set(port, await freePort());
  fs.appendFileSync(record, port + '\n');
  return { port: ports.get(port), env: { POCKET_SPECIALISTS: '1', POCKET_AUTOMATION_AGENT_BACKUP: '1' } };
}
