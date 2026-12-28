// One part of the live browser tests, as the GitHub checks run them: node test/ci/live-part.mjs 2/4
// `npm run test:browser:live` runs its scripts one after another and stops at the first that fails. A part does the
// same with the scripts plan.mjs gave it, and records each one's time and result in $POCKET_CI_OUT/live-2-of-4.json,
// so the parts together are known to have run every script once (test/ci/verify.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { repo, LIVE_PARTS, liveParts, shardArg, runAttempt } from './plan.mjs';

const [k, n] = shardArg(process.argv[2], LIVE_PARTS);
const part = liveParts(n)[k - 1];
const outDir = process.env.POCKET_CI_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ci-'));
fs.mkdirSync(outDir, { recursive: true });
console.log(`# live part ${k} of ${n}: ${part.names.length} scripts, about ${part.seconds} s\n# ${part.names.join(' ')}`);

const began = Date.now(), ran = [];
let exit = 0;
for (const script of part.names) {
  console.log(`\n# ${script}`);
  const t = Date.now(), run = spawnSync(process.execPath, [script], { cwd: repo, stdio: 'inherit' });
  const seconds = Math.round((Date.now() - t) / 100) / 10;
  ran.push({ script, seconds, exit: run.status, signal: run.signal, ...(run.error ? { error: run.error.message } : {}) });
  console.log(`# ${script}: ${seconds} s, exit ${run.status ?? run.signal ?? run.error?.message}`);
  if (run.status !== 0) { exit = run.status || 1; break; } // as `&&` does: the scripts after a failure do not run
}
fs.writeFileSync(path.join(outDir, `live-${k}-of-${n}.json`), JSON.stringify({ kind: 'live', part: k, of: n, attempt: runAttempt(), planned: part.names, ran, seconds: Math.round((Date.now() - began) / 100) / 10, exit }, null, 1));
console.log(`\n# live part ${k} of ${n} took ${Math.round((Date.now() - began) / 1000)} s: ${ran.map(r => `${r.seconds} s ${path.basename(r.script)}`).join(', ')}`);
process.exit(exit);
