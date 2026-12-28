// The plan for the GitHub checks (test/ci/plan.mjs) deals the tests to many runners. These tests hold it to its one
// promise: everything is on exactly one runner, and the workflow asks for the runners the plan has.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repo, UNIT_SHARDS, LIVE_PARTS, APP_PARTS, APP_STAGES, APP_AFTER, UI_SLICES, deal, finishes, fixedPorts, unitFiles, unitShards, liveScripts, liveParts, appParts, appPart, shardArg, runAttempt } from './ci/plan.mjs';
import { verify, newest } from './ci/verify.mjs';

const read = f => fs.readFileSync(path.join(repo, f), 'utf8');
const sorted = a => [...a].sort();

test('every unit test file is in exactly one shard, and the shards are the files on disk', () => {
  const onDisk = fs.readdirSync(path.join(repo, 'test')).filter(f => f.endsWith('.test.mjs')).map(f => 'test/' + f);
  const dealt = unitShards().flatMap(s => s.names);
  assert.equal(unitShards().length, UNIT_SHARDS);
  assert.deepEqual(sorted(dealt), sorted(onDisk));
  assert.equal(new Set(dealt).size, dealt.length, 'no file twice');
  assert.ok(dealt.includes('test/ci-plan.test.mjs'), 'this file too');
});

test('no shard runs two files that listen on the same fixed port', () => {
  for (const [i, s] of unitShards().entries()) {
    const held = new Map();
    for (const f of s.names) for (const p of fixedPorts(f)) { assert.ok(!held.has(p), `shard ${i + 1}: ${f} and ${held.get(p)} both name port ${p}`); held.set(p, f); }
  }
  // The pair that met on GitHub when the shards were first dealt without this rule (both name one port).
  const of = f => unitShards().findIndex(s => s.names.includes(f));
  assert.notEqual(of('test/codex-session.test.mjs'), of('test/review-fixes.test.mjs'));
});

test('every live browser script of package.json is in exactly one part, in the order package.json runs them', () => {
  const scripts = liveScripts(), dealt = liveParts().flatMap(p => p.names);
  assert.ok(scripts.length >= 21);
  for (const s of scripts) assert.ok(fs.existsSync(path.join(repo, s)), s);
  assert.deepEqual(sorted(dealt), sorted(scripts));
  assert.equal(new Set(dealt).size, dealt.length);
  for (const p of liveParts()) assert.deepEqual(p.names, scripts.filter(s => p.names.includes(s)));
});

test('every stage of test/browser.mjs is in exactly one part, in order, and a stage that needs an earlier one is on its runner', () => {
  const parts = appParts(), dealt = parts.flatMap(p => p.names);
  assert.equal(parts.length, APP_PARTS);
  assert.deepEqual(sorted(dealt), sorted(APP_STAGES));
  assert.equal(new Set(dealt).size, dealt.length);
  for (const p of parts) assert.deepEqual(p.names, APP_STAGES.filter(s => p.names.includes(s)), 'a part keeps the order of the full run');
  for (const [later, earlier] of Object.entries(APP_AFTER)) {
    assert.ok(APP_STAGES.indexOf(earlier) < APP_STAGES.indexOf(later));
    assert.ok(parts.find(p => p.names.includes(later)).names.includes(earlier), `${later} runs where ${earlier} ran`);
  }
  assert.deepEqual(appPart('2/' + APP_PARTS), parts[1].names);
  // browser.mjs names each stage where it runs it, and fails when its stages and APP_STAGES differ.
  const src = read('test/browser.mjs');
  for (const s of APP_STAGES.filter(s => !s.startsWith('ui-regressions:'))) assert.ok(src.includes(`stage('${s}',`), s);
  assert.ok(src.includes("wanted('ui-regressions:'+k)") && src.includes('assert.deepEqual(staged,APP_STAGES'));
});

test('the UI check slices begin at checks that exist, once each', () => {
  const src = read('test/ui-regressions.mjs');
  assert.equal(UI_SLICES.length + 1, APP_STAGES.filter(s => s.startsWith('ui-regressions:')).length);
  for (const name of UI_SLICES) assert.equal(src.split(`await check('${name}',`).length - 1, 1, name);
});

test('the workflow asks for the shards and parts the plan has', () => {
  const yml = read('.github/workflows/ci.yml');
  const list = re => { const m = re.exec(yml); assert.ok(m, String(re)); return m[1].split(',').map(x => +x.trim()); };
  const upTo = n => Array.from({ length: n }, (_, i) => i + 1);
  assert.deepEqual(list(/shard: \[([\d, ]+)\]/), upTo(UNIT_SHARDS));
  assert.ok(yml.includes(`node test/ci/unit-shard.mjs \${{ matrix.shard }}/${UNIT_SHARDS}`));
  assert.ok(yml.includes(`tests (\${{ matrix.shard }} of ${UNIT_SHARDS})`));
  assert.equal(APP_PARTS, LIVE_PARTS, 'one matrix serves both kinds of browser part');
  assert.deepEqual(list(/part: \[([\d, ]+)\]/), upTo(APP_PARTS));
  assert.ok(yml.includes(`POCKET_BROWSER_PART="\${{ matrix.part }}/${APP_PARTS}" node test/browser.mjs`));
  assert.ok(yml.includes(`node test/ci/live-part.mjs "\${{ matrix.part }}/${LIVE_PARTS}"`));
  assert.ok(yml.includes(`of ${APP_PARTS})`));
  assert.match(yml, /validate:\n    needs: \[metadata, unit, browser\]\n    if: always\(\)/);
  assert.ok(yml.includes('node test/ci/verify.mjs'));
  // a rerun's records have names of their own, and the validate job downloads those of every attempt
  const names = [...yml.matchAll(/name: (pocket-ci-\S.*)/g)].map(m => m[1]);
  assert.equal(names.length, 2); for (const n of names) assert.ok(n.endsWith('-attempt-${{ github.run_attempt }}'), n);
  assert.match(yml, /pattern: pocket-ci-\*\n/);
});

test('deal: longest first to the least loaded, the same every time, files that must be apart are apart', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f'], w = { a: 50, b: 30, c: 20, d: 10, e: 10 };
  const two = deal(names, w, 2);
  assert.deepEqual(sorted(two.flatMap(s => s.names)), names);
  // f has no time, so it weighs the middle one (20): a 50, b 30, c 20, f 20, d 10, e 10 in turn to the lighter shard.
  assert.deepEqual(two, [{ names: ['a', 'f'], seconds: 70 }, { names: ['b', 'c', 'd', 'e'], seconds: 70 }]);
  assert.deepEqual(deal(['e', 'd', 'c', 'b', 'a', 'f'], w, 2)[1].names, ['e', 'd', 'c', 'b'], 'a shard keeps the order the names came in');
  // The unit shards: `node --test` starts files in name order, three at a time, so a long file late in the alphabet
  // starts late. z (100 s) behind a, b and c would finish at 110; the deal keeps the files that sort before it away.
  const t = { a: 10, b: 10, c: 10, d: 10, z: 100 }, weight = x => t[x];
  assert.equal(finishes(['z', 'a', 'b', 'c'], weight, 3), 110);
  assert.equal(finishes(['a', 'b', 'z'], weight, 3), 100);
  // Two files beside z cost nothing (it still starts at once), and the lighter shard gets each file; a third file
  // ahead of z would hold it back 40 s, so g goes to the other shard though that one has more work in it.
  const forty = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(x => [x, 40]));
  const lanes = deal(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'z'], { ...forty, z: 100 }, 2, () => [], 3);
  assert.deepEqual(lanes, [{ names: ['d', 'f', 'z'], seconds: 100 }, { names: ['a', 'b', 'c', 'e', 'g'], seconds: 80 }]);
  assert.deepEqual(deal(names, w, 2), two, 'the same answer for the same input');
  const apart = deal(['x', 'y', 'z'], { x: 9, y: 1, z: 1 }, 2, n => n === 'z' ? [] : ['port']);
  assert.notEqual(apart.findIndex(s => s.names.includes('x')), apart.findIndex(s => s.names.includes('y')));
  assert.throws(() => deal(['x', 'y', 'z'], {}, 2, () => ['port']), /shares a fixed port/);
  assert.throws(() => deal(names, w, 0), /whole number/);
  assert.throws(() => shardArg('9/8', 8)); assert.throws(() => shardArg('1/4', 8), /the plan has 8/); assert.deepEqual(shardArg('3/8', 8), [3, 8]);
});

// What the runners would record on a run where everything passed.
function goodRun() {
  const records = [];
  unitShards().forEach((s, i) => records.push({ kind: 'unit', shard: i + 1, of: UNIT_SHARDS, planned: s.names, exit: 0, seconds: 1, files: Object.fromEntries(s.names.map(f => [f, { seconds: 1, tests: 2, failed: 0 }])) }));
  liveParts().forEach((p, i) => records.push({ kind: 'live', part: i + 1, of: LIVE_PARTS, planned: p.names, exit: 0, seconds: 1, ran: p.names.map(script => ({ script, seconds: 1, exit: 0 })) }));
  const checks = ['one', 'two', 'three', 'four', 'five', 'six'], sliceOf = { 1: ['one', 'two'], 2: ['three'], 3: ['four', 'five', 'six'] };
  appParts().forEach((p, i) => {
    const mine = p.names.filter(s => s.startsWith('ui-regressions:')).flatMap(s => sliceOf[s.split(':')[1]]);
    records.push({ kind: 'app', part: i + 1, of: APP_PARTS, planned: p.names, stages: p.names, seconds: {}, wall: 1, ui: mine.length ? { all: checks, tops: mine, checks: mine, scans: mine.map(c => 'scan-' + c), seconds: {} } : null });
  });
  return records;
}

test('verify: a run where every runner ran its plan passes, and counts what ran', () => {
  const { problems, totals } = verify(goodRun());
  assert.deepEqual(problems, []);
  assert.equal(totals.unit.files, unitFiles().length); assert.equal(totals.live.scripts, liveScripts().length);
  assert.equal(totals.app.stages, APP_STAGES.length); assert.equal(totals.app.uiChecks, 6); assert.equal(totals.app.accessibilityScans, 6);
});

test('verify: a missing runner, a file nobody ran, a file run twice, a failure and a changed plan are each refused', () => {
  const has = (records, want) => { const { problems } = verify(records); assert.ok(problems.some(p => typeof want === 'string' ? p.includes(want) : want.test(p)), `${want} not in ${JSON.stringify(problems.slice(0, 4))}`); };
  const run = () => structuredClone(goodRun());
  let r = run(); r.splice(r.findIndex(x => x.kind === 'unit' && x.shard === 3), 1); has(r, /unit 3 of \d+: no record/); has(r, /unit test files not run by any runner/);
  r = run(); r.splice(r.findIndex(x => x.kind === 'live' && x.part === 2), 1); has(r, /live 2 of \d+: no record/);
  r = run(); r.splice(r.findIndex(x => x.kind === 'app' && x.part === 1), 1); has(r, /app 1 of \d+: no record/); has(r, /stages of test\/browser\.mjs not run/);
  r = run(); { const u = r.find(x => x.kind === 'unit' && x.shard === 1), f = u.planned[0]; delete u.files[f]; has(r, /unit 1 of \d+: did not run exactly the files/); has(r, 'not run by any runner: ' + f); }
  r = run(); { const a = r.find(x => x.kind === 'unit' && x.shard === 1), b = r.find(x => x.kind === 'unit' && x.shard === 2); b.files[a.planned[0]] = { seconds: 1, tests: 1, failed: 0 }; has(r, /unit test files run more than once/); }
  r = run(); r.find(x => x.kind === 'unit' && x.shard === 4).exit = 1; has(r, /unit 4 of \d+: exit 1/);
  r = run(); { const u = r.find(x => x.kind === 'unit' && x.shard === 5); u.files[u.planned[0]].failed = 2; has(r, /: 2 failed/); }
  r = run(); { const u = r.find(x => x.kind === 'unit' && x.shard === 6); u.planned = u.planned.slice(1); has(r, /unit 6 of \d+: the runner had a different plan/); }
  r = run(); r.find(x => x.kind === 'unit' && x.shard === 7).of = 4; has(r, /ran as one of 4/);
  r = run(); { const l = r.find(x => x.kind === 'live' && x.part === 1); l.ran.pop(); has(r, /live 1 of \d+: did not run exactly the scripts/); has(r, /live browser scripts not run by any runner/); }
  r = run(); { const l = r.find(x => x.kind === 'live' && x.part === 3); l.ran[0].exit = 1; l.exit = 1; has(r, /exit 1/); }
  r = run(); { const a = r.find(x => x.kind === 'app' && x.ui); a.ui.tops = a.ui.tops.slice(1); has(r, /UI checks not run by any runner/); }
  r = run(); { const [a, b] = r.filter(x => x.kind === 'app' && x.ui); b.ui.tops = [...b.ui.tops, a.ui.tops[0]]; has(r, /UI checks run more than once/); }
  r = run(); { const a = r.filter(x => x.kind === 'app' && x.ui)[1]; a.ui.all = [...a.ui.all, 'seven']; has(r, /met a different list of UI checks/); }
  r = run(); { const a = r.find(x => x.kind === 'app' && x.part === 2); a.stages = a.stages.slice(0, -1); has(r, /app 2 of \d+: did not run exactly the stages/); }
});

test('verify: after Re-run failed jobs each runner is judged by its newest record, whichever is read first', () => {
  const failed = (kind, k) => { const r = structuredClone(goodRun().find(x => x.kind === kind && (x.shard ?? x.part) === k)); r.exit = 1; if (kind === 'unit') r.files[r.planned[0]].failed = 1; else { r.ran = r.ran.slice(0, 1); r.ran[0].exit = 1; } return r; };
  const at = (r, attempt) => ({ ...r, attempt });
  // Dec 28: unit 5 failed and passed on the rerun; validate read the first record and refused the run.
  const first = goodRun().map(r => r.kind === 'unit' && r.shard === 5 ? at(failed('unit', 5), 1) : r.kind === 'live' && r.part === 2 ? at(failed('live', 2), 1) : at(r, 1));
  const again = goodRun().filter(r => r.kind === 'unit' && r.shard === 5 || r.kind === 'live' && r.part === 2).map(r => at(r, 2));
  assert.ok(verify(newest(first)).problems.length, 'the first attempt alone is refused');
  for (const all of [[...first, ...again], [...again, ...first]]) { const { problems, totals } = verify(newest(all)); assert.deepEqual(problems, []); assert.equal(totals.unit.files, unitFiles().length); }
  // a rerun that fails is a failure, however well an earlier attempt did
  const worse = verify(newest([...goodRun().map(r => at(r, 1)), at(failed('unit', 3), 2)])).problems;
  assert.ok(worse.some(p => /unit 3 of \d+: exit 1/.test(p)), JSON.stringify(worse));
  // two records from one attempt are still two records
  const twice = verify(newest([...goodRun().map(r => at(r, 1)), ...again, ...again])).problems;
  assert.ok(twice.some(p => /unit 5 of \d+: two records/.test(p)), JSON.stringify(twice));
  // a record with no attempt is a first attempt
  assert.deepEqual(verify(newest([...first.map(({ attempt, ...r }) => r), ...again])).problems, []);
  const was = process.env.GITHUB_RUN_ATTEMPT;
  try { process.env.GITHUB_RUN_ATTEMPT = '3'; assert.equal(runAttempt(), 3); delete process.env.GITHUB_RUN_ATTEMPT; assert.equal(runAttempt(), 1); }
  finally { if (was === undefined) delete process.env.GITHUB_RUN_ATTEMPT; else process.env.GITHUB_RUN_ATTEMPT = was; }
});
