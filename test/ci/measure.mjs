// Refresh test/ci/durations.json from a real run of the GitHub checks, so the plan deals by current times:
//   gh run download <run id> --pattern 'pocket-ci-*' --dir /tmp/pocket-ci-run && node test/ci/measure.mjs /tmp/pocket-ci-run
// It reads the records the shards and parts wrote (unit-*.json, live-*.json, app-*.json) and keeps one number each:
// seconds per unit test file, per live script, per stage of browser.mjs and per check of ui-regressions.mjs.
// A name the run did not have keeps the number it had before. The times only decide which runner runs what; a test
// with no time, or a stale one, still runs exactly once.
import fs from 'node:fs';
import path from 'node:path';
import { recordsIn } from './verify.mjs';

const dir = process.argv[2];
if (!dir) { console.error('give the folder the run\'s pocket-ci-* artifacts were downloaded to'); process.exit(2); }
const file = path.join(import.meta.dirname, 'durations.json');
const was = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const now = { unit: { ...was.unit }, live: { ...was.live }, app: { ...was.app }, ui: { ...was.ui } };
const records = recordsIn(dir);
for (const r of records) {
  if (r.kind === 'unit') for (const [f, v] of Object.entries(r.files)) now.unit[f] = v.seconds;
  if (r.kind === 'live') for (const x of r.ran) if (x.exit === 0) now.live[x.script] = x.seconds;
  if (r.kind === 'app') {
    for (const [stage, s] of Object.entries(r.seconds)) if (Number.isFinite(s)) now.app[stage] = s;
    for (const [check, s] of Object.entries(r.ui?.seconds || {})) now.ui[check] = s;
  }
}
const sorted = o => Object.fromEntries(Object.entries(o).sort((a, b) => a[0] < b[0] ? -1 : 1));
fs.writeFileSync(file, JSON.stringify({ unit: sorted(now.unit), live: sorted(now.live), app: sorted(now.app), ui: sorted(now.ui) }, null, 1) + '\n');
console.log(`${records.length} records read; durations.json now has ${Object.keys(now.unit).length} unit files, ${Object.keys(now.live).length} live scripts, ${Object.keys(now.app).length} stages and ${Object.keys(now.ui).length} UI checks`);
