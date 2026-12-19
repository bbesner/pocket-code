// A node:test reporter for the CI shards: how long each test file took, and how its tests ended.
// It runs beside the usual reporter (see unit-shard.mjs), so the test output itself is unchanged.
// One JSON document goes to the reporter's destination:
//   { files: { "test/x.test.mjs": { seconds, tests, failed } }, seconds }
// seconds is the file's own run, from its process starting to its last test: the number the shard plan (plan.mjs)
// balances on. The runner reports each file as a test named by its path; that entry carries the time.
import path from 'node:path';

export default async function* fileTimes(source) {
  const files = new Map(), began = Date.now(), cwd = process.cwd();
  const rel = file => path.relative(cwd, file).split(path.sep).join('/');
  for await (const ev of source) {
    const d = ev.data, file = d?.file; if (!file) continue;
    const name = rel(file), now = Date.now(), whole = d.nesting === 0 && typeof d.name === 'string' && rel(path.resolve(cwd, d.name)) === name;
    let f = files.get(name); if (!f) files.set(name, f = { start: null, last: now, ms: null, tests: 0, failed: 0 });
    f.last = now;
    if (whole && ev.type === 'test:dequeue') f.start = now;
    if (whole && ev.type === 'test:complete' && Number.isFinite(d.details?.duration_ms)) f.ms = d.details.duration_ms;
    // A file that crashes before any test (on import, say) fails as a whole: counted, so the shard's record shows it.
    if (ev.type === 'test:fail' && whole) f.failed++;
    else if ((ev.type === 'test:pass' || ev.type === 'test:fail') && !whole && d.details?.type !== 'suite') { f.tests++; if (ev.type === 'test:fail') f.failed++; }
  }
  const out = {};
  for (const [name, f] of [...files].sort((a, b) => a[0] < b[0] ? -1 : 1)) out[name] = { seconds: Math.round((f.ms ?? (f.last - (f.start ?? f.last))) / 100) / 10, tests: f.tests, failed: f.failed };
  yield JSON.stringify({ files: out, seconds: Math.round((Date.now() - began) / 100) / 10 }, null, 1) + '\n';
}
