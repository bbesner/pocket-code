// The plan for the GitHub checks: which runner runs which tests.
// Nothing is listed here by hand. The unit shards are dealt from test/*.test.mjs, and the live browser parts from the
// scripts `npm run test:browser:live` names in package.json, so a new test file or script is in the plan the moment it
// exists, and each one is in exactly one shard. durations.json (measured seconds on a GitHub runner) only decides
// which shard, so the shards finish at about the same time; a file with no measurement gets the middle weight.
import fs from 'node:fs';
import path from 'node:path';

export const repo = path.resolve(import.meta.dirname, '../..');
export const UNIT_SHARDS = 8;
export const LIVE_PARTS = 4;
export const APP_PARTS = 4;

const measured = (() => { try { return JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'durations.json'), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } })();

// Longest first, each to the shard with the least so far: the same answer every time for the same names and weights.
// apart(name) gives the things a file must not share with another file in its shard (for the unit tests, the fixed
// ports it listens on): a shard that already holds one of them is passed over.
export function deal(names, weights = {}, n, apart = () => [], longestFirst = false) {
  if (!Number.isInteger(n) || n < 1) throw new Error('shards must be a whole number above 0');
  const known = names.map(x => weights[x]).filter(Number.isFinite).sort((a, b) => a - b);
  const middle = known.length ? known[Math.floor(known.length / 2)] : 1;
  const weight = x => Number.isFinite(weights[x]) ? weights[x] : middle;
  const shards = Array.from({ length: n }, () => ({ names: [], seconds: 0, held: new Set() }));
  for (const x of [...names].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))) {
    const mine = [...apart(x)];
    let least = null; for (const s of shards) if (!mine.some(k => s.held.has(k)) && (!least || s.seconds < least.seconds)) least = s;
    if (!least) throw new Error(`${x} shares a fixed port with a file in every one of the ${n} shards (${mine.join(', ')}): give one of them its own port`);
    least.names.push(x); least.seconds += weight(x); for (const k of mine) least.held.add(k);
  }
  // Within a shard, the order the names came in (the order package.json runs the live scripts in, the order
  // browser.mjs runs its stages in). The unit shards keep the dealing order instead, longest first: a shard runs
  // several files at once, and its longest file should be among the first to start.
  const at = new Map(names.map((x, i) => [x, i]));
  return shards.map(s => ({ names: longestFirst ? s.names : s.names.sort((a, b) => at.get(a) - at.get(b)), seconds: Math.round(s.seconds) }));
}

// The unit tests start servers on ports written into the files, and a shard runs several files at once: two files that
// name the same port would meet there. Every five-digit number a file names that could be a port counts, except the
// round thousands, which are waits in milliseconds. Counting a number that is not a port only keeps two files apart.
export function fixedPorts(file) {
  const found = new Set();
  for (const m of fs.readFileSync(path.join(repo, file), 'utf8').matchAll(/(?<![\w.$])([1-6]\d{4})(?![\w.])/g)) { const p = +m[1]; if (p <= 65535 && p % 1000) found.add(p); }
  return found;
}

export const unitFiles = () => fs.readdirSync(path.join(repo, 'test')).filter(f => f.endsWith('.test.mjs')).sort().map(f => 'test/' + f);
export const unitShards = (n = UNIT_SHARDS) => deal(unitFiles(), measured.unit, n, fixedPorts, true);

// `node test/a.mjs && node test/b.mjs && …`: anything else in that script is refused, so nothing is passed over in silence.
export function liveScripts() {
  const script = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).scripts['test:browser:live'];
  return script.split('&&').map(part => {
    const m = /^node (test\/[\w.-]+\.mjs)$/.exec(part.trim());
    if (!m) throw new Error('test:browser:live has a step the CI plan cannot read: ' + part.trim());
    return m[1];
  });
}
export const liveParts = (n = LIVE_PARTS) => deal(liveScripts(), measured.live, n);

// The stages of test/browser.mjs, in the order it runs them. browser.mjs fails when its stages and this list differ, so
// a stage cannot be added there without a place here. Each stage also runs alone on the starting fixture (its
// POCKET_*_ONLY switch), which is what lets the parts run them on separate runners.
export const APP_STAGES = ['links', 'main', 'model-selection', 'ui-regressions:1', 'ui-regressions:2', 'ui-regressions:3', 'ui-test-fixes', 'side-chat', 'handoff',
  'inbox-news', 'complete', 'decision-scroll', 'question-cards', 'explain', 'slash', 'conditional-lists', 'open-fast', 'board-history', 'cli-updates', 'cleanup',
  'themes', 'project-mode', 'coordination', 'automation', 'check-backs', 'job-keys'];
// test/ui-regressions.mjs is the longest stage by far, so its checks run as three slices. A slice begins at the check
// named here and runs to the next one; ui-regressions.mjs fails unless it meets each name once, in this order.
export const UI_SLICES = [
  '1.20 Settings: generated titles switch on and off, choose a model, and say why one is unavailable',
  'Projects (1.29): off by default, then the list, card, steps, reminders, finish and resume, tracking from a session, tabs, split pane, rail switch, settings and the phone',
];
// A stage written for what an earlier stage leaves behind stays on that stage's runner, after it. cleanup-ui.mjs reads
// the settings as the last UI checks leave them (Projects switched on, among others) and has no switch to run alone.
export const APP_AFTER = { cleanup: 'ui-regressions:3' };
export function appParts(n = APP_PARTS) {
  const w = measured.app || {}, heads = APP_STAGES.filter(s => !APP_AFTER[s]), weights = {};
  for (const h of heads) if (Number.isFinite(w[h])) weights[h] = APP_STAGES.filter(s => APP_AFTER[s] === h).reduce((sum, s) => sum + (Number.isFinite(w[s]) ? w[s] : 0), w[h]);
  return deal(heads, weights, n).map(p => ({ names: APP_STAGES.filter(s => p.names.includes(APP_AFTER[s] ?? s)), seconds: p.seconds }));
}
// The stages POCKET_BROWSER_PART=<k>/<n> runs.
export const appPart = text => { const [k, n] = shardArg(text, APP_PARTS); return appParts(n)[k - 1].names; };

// "3/8" → [3, 8]
export function shardArg(text, of) {
  const m = /^(\d+)\/(\d+)$/.exec(String(text || ''));
  if (!m || +m[1] < 1 || +m[1] > +m[2]) throw new Error('give the shard as <number>/<of>, for example 3/' + of);
  if (+m[2] !== of) throw new Error(`the plan has ${of} shards, not ${m[2]}: the workflow and test/ci/plan.mjs must agree`);
  return [+m[1], +m[2]];
}
