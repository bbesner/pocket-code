// The last word of the GitHub checks: did the runners, between them, run everything exactly once?
//   node test/ci/verify.mjs <folder holding the records every shard and part wrote>
// The plan (plan.mjs) deals each test to one runner. This reads what the runners say they ran (unit-*.json from
// unit-shard.mjs, live-*.json from live-part.mjs, app-*.json from browser.mjs) and compares it with what exists in
// this checkout: every test/*.test.mjs, every script of `npm run test:browser:live`, every stage of test/browser.mjs
// and every check of test/ui-regressions.mjs must have run once, on one runner, and passed. A record that is missing,
// a runner that ran something else than its plan, or a test nobody ran fails the `validate` job.
// "Re-run failed jobs" keeps the records of the attempt before: each runner is judged by its newest one.
import fs from 'node:fs';
import path from 'node:path';
import { UNIT_SHARDS, LIVE_PARTS, APP_PARTS, APP_STAGES, unitFiles, unitShards, liveScripts, liveParts, appParts } from './plan.mjs';

export function recordsIn(dir) {
  const found = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/^(unit|live|app)-\d+-of-\d+\.json$/.test(e.name)) found.push({ ...JSON.parse(fs.readFileSync(p, 'utf8')), from: p }); } };
  walk(dir);
  return newest(found);
}
// Each runner's records from the last attempt it ran in. Two from that same attempt both stay, and are refused below.
export function newest(records) {
  const key = r => `${r.kind} ${r.shard ?? r.part}`, at = r => r.attempt || 1, last = new Map();
  for (const r of records) last.set(key(r), Math.max(last.get(key(r)) || 0, at(r)));
  return records.filter(r => at(r) === last.get(key(r)));
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
// Every name in `all` exactly once in `ran`, and nothing else.
function once(what, all, ran, problems) {
  const count = new Map(); for (const x of ran) count.set(x, (count.get(x) || 0) + 1);
  const missing = all.filter(x => !count.has(x)), twice = [...count].filter(([, c]) => c > 1).map(([x]) => x), unknown = [...count.keys()].filter(x => !all.includes(x));
  if (missing.length) problems.push(`${what} not run by any runner: ${missing.join(', ')}`);
  if (twice.length) problems.push(`${what} run more than once: ${twice.join(', ')}`);
  if (unknown.length) problems.push(`${what} run but not in this checkout: ${unknown.join(', ')}`);
}
// One record for each of the n runners of a kind, each holding what the plan gave it.
function runners(kind, n, plan, records, problems) {
  const mine = records.filter(r => r.kind === kind), by = new Map();
  for (const r of mine) {
    const k = r.shard ?? r.part;
    if (r.of !== n) problems.push(`${kind} ${k}: ran as one of ${r.of}, the plan has ${n}`);
    else if (by.has(k)) problems.push(`${kind} ${k} of ${n}: two records`);
    else by.set(k, r);
  }
  for (let k = 1; k <= n; k++) {
    const r = by.get(k);
    if (!r) { problems.push(`${kind} ${k} of ${n}: no record, so nothing says it ran`); continue; }
    if (!same(r.planned || [], plan[k - 1].names)) problems.push(`${kind} ${k} of ${n}: the runner had a different plan than this checkout gives it`);
  }
  return [...by.values()].sort((a, b) => (a.shard ?? a.part) - (b.shard ?? b.part));
}

export function verify(records) {
  const problems = [], totals = {};

  const unit = runners('unit', UNIT_SHARDS, unitShards(), records, problems);
  for (const r of unit) {
    if (r.exit !== 0) problems.push(`unit ${r.shard} of ${r.of}: exit ${r.exit ?? r.signal}`);
    const ran = Object.keys(r.files);
    if (!same([...ran].sort(), [...r.planned].sort())) problems.push(`unit ${r.shard} of ${r.of}: did not run exactly the files it was given`);
    for (const [f, v] of Object.entries(r.files)) if (v.failed) problems.push(`${f}: ${v.failed} failed`);
  }
  once('unit test files', unitFiles(), unit.flatMap(r => Object.keys(r.files)), problems);
  totals.unit = { runners: unit.length, files: unit.reduce((n, r) => n + Object.keys(r.files).length, 0), tests: unit.reduce((n, r) => n + Object.values(r.files).reduce((m, v) => m + v.tests, 0), 0), seconds: unit.map(r => r.seconds) };

  const live = runners('live', LIVE_PARTS, liveParts(), records, problems);
  for (const r of live) {
    if (r.exit !== 0) problems.push(`live ${r.part} of ${r.of}: exit ${r.exit}`);
    for (const x of r.ran) if (x.exit !== 0) problems.push(`${x.script}: exit ${x.exit ?? x.signal}`);
    if (!same(r.ran.map(x => x.script), r.planned)) problems.push(`live ${r.part} of ${r.of}: did not run exactly the scripts it was given, in order`);
  }
  once('live browser scripts', liveScripts(), live.flatMap(r => r.ran.map(x => x.script)), problems);
  totals.live = { runners: live.length, scripts: live.reduce((n, r) => n + r.ran.length, 0), seconds: live.map(r => r.seconds) };

  const app = runners('app', APP_PARTS, appParts(), records, problems);
  for (const r of app) if (!same(r.stages, r.planned)) problems.push(`app ${r.part} of ${r.of}: did not run exactly the stages it was given, in order`);
  once('stages of test/browser.mjs', APP_STAGES, app.flatMap(r => r.stages), problems);
  // ui-regressions.mjs meets every one of its checks on every runner that has a slice of it, and runs the ones in its
  // slices: the lists it met must agree, and the checks run must be that list, once each. (all and tops leave out a
  // check that runs inside another one; it runs when the outer check does, and checks counts it.)
  const ui = app.filter(r => r.ui), met = ui[0]?.ui.all || [];
  for (const r of ui) if (!same(r.ui.all, met)) problems.push(`app ${r.part} of ${r.of}: met a different list of UI checks than app ${ui[0].part}`);
  if (new Set(met).size !== met.length) problems.push('two checks in test/ui-regressions.mjs have the same name');
  if (app.length && !met.length) problems.push('no runner ran test/ui-regressions.mjs');
  once('UI checks', met, ui.flatMap(r => r.ui.tops), problems);
  const scans = ui.flatMap(r => r.ui.scans);
  totals.app = { runners: app.length, stages: app.reduce((n, r) => n + r.stages.length, 0), uiChecks: ui.reduce((n, r) => n + r.ui.checks.length, 0), accessibilityScans: new Set(scans).size, accessibilityScansRun: scans.length, seconds: app.map(r => r.wall) };

  return { problems, totals };
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(dir)) { console.error('give the folder the records are in'); process.exit(2); }
  const { problems, totals } = verify(recordsIn(dir));
  const t = totals, lines = [
    `unit tests: ${t.unit.files} files (${t.unit.tests} tests) on ${t.unit.runners} runners, ${t.unit.seconds.join(' / ')} s`,
    `live browser: ${t.live.scripts} scripts on ${t.live.runners} runners, ${t.live.seconds.join(' / ')} s`,
    `app browser: ${t.app.stages} stages on ${t.app.runners} runners, ${t.app.uiChecks} UI checks, ${t.app.accessibilityScans} accessibility scans by name (${t.app.accessibilityScansRun} run), ${t.app.seconds.join(' / ')} s`,
  ];
  console.log(lines.join('\n'));
  const verdict = problems.length ? `NOT every test ran exactly once:\n${problems.map(p => '- ' + p).join('\n')}` : 'Every test file, live script, browser stage and UI check ran exactly once and passed.';
  console.log(verdict);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### What the runners ran\n\n${lines.map(l => '- ' + l).join('\n')}\n\n${verdict}\n`);
  process.exit(problems.length ? 1 : 0);
}
