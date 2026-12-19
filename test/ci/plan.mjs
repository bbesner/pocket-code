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

const measured = (() => { try { return JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'durations.json'), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } })();

// Longest first, each to the shard with the least so far: the same answer every time for the same names and weights.
export function deal(names, weights = {}, n) {
  if (!Number.isInteger(n) || n < 1) throw new Error('shards must be a whole number above 0');
  const known = names.map(x => weights[x]).filter(Number.isFinite).sort((a, b) => a - b);
  const middle = known.length ? known[Math.floor(known.length / 2)] : 1;
  const weight = x => Number.isFinite(weights[x]) ? weights[x] : middle;
  const shards = Array.from({ length: n }, () => ({ names: [], seconds: 0 }));
  for (const x of [...names].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))) {
    let least = shards[0]; for (const s of shards) if (s.seconds < least.seconds) least = s;
    least.names.push(x); least.seconds += weight(x);
  }
  // Within a shard, the order the files have on disk (for the live scripts, the order package.json runs them in).
  const at = new Map(names.map((x, i) => [x, i]));
  return shards.map(s => ({ names: s.names.sort((a, b) => at.get(a) - at.get(b)), seconds: Math.round(s.seconds) }));
}

export const unitFiles = () => fs.readdirSync(path.join(repo, 'test')).filter(f => f.endsWith('.test.mjs')).sort().map(f => 'test/' + f);
export const unitShards = (n = UNIT_SHARDS) => deal(unitFiles(), measured.unit, n);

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

// "3/8" → [3, 8]
export function shardArg(text, of) {
  const m = /^(\d+)\/(\d+)$/.exec(String(text || ''));
  if (!m || +m[1] < 1 || +m[1] > +m[2]) throw new Error('give the shard as <number>/<of>, for example 3/' + of);
  if (+m[2] !== of) throw new Error(`the plan has ${of} shards, not ${m[2]}: the workflow and test/ci/plan.mjs must agree`);
  return [+m[1], +m[2]];
}
