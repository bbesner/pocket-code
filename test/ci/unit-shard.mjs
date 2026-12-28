// One shard of the unit tests, as the GitHub checks run them: node test/ci/unit-shard.mjs 3/8
// The same command as `npm test` (POCKET_SKILLS=0 node --test), given this shard's files from plan.mjs. Beside the
// usual output it records each file's time and result in $POCKET_CI_OUT/unit-3-of-8.json, and it fails when a file the
// plan gave it did not run, so the shards together are known to have run every file once.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { repo, UNIT_SHARDS, UNIT_LANES, unitShards, shardArg, runAttempt } from './plan.mjs';

const [k, n] = shardArg(process.argv[2], UNIT_SHARDS);
const shard = unitShards(n)[k - 1];
const outDir = process.env.POCKET_CI_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ci-'));
fs.mkdirSync(outDir, { recursive: true });
const record = path.join(outDir, `unit-${k}-of-${n}.json`), times = record + '.times';
console.log(`# shard ${k} of ${n}: ${shard.names.length} files, about ${shard.seconds} s\n# ${shard.names.join(' ')}`);

const began = Date.now();
// As many files at a time as a GitHub runner's four processors give `node --test` on its own (one fewer), said
// outright because the plan deals by it.
const run = spawnSync(process.execPath, ['--test', '--test-concurrency=' + UNIT_LANES,
  '--test-reporter=' + (process.stdout.isTTY ? 'spec' : 'tap'), '--test-reporter-destination=stdout',
  '--test-reporter=' + path.join(import.meta.dirname, 'file-times.mjs'), '--test-reporter-destination=' + times,
  ...shard.names], { cwd: repo, stdio: 'inherit', env: { ...process.env, POCKET_SKILLS: '0' } });
if (run.error) throw run.error;

let files = {}; try { files = JSON.parse(fs.readFileSync(times, 'utf8')).files; } catch { }
fs.rmSync(times, { force: true });
const missing = shard.names.filter(f => !files[f]), extra = Object.keys(files).filter(f => !shard.names.includes(f));
fs.writeFileSync(record, JSON.stringify({ kind: 'unit', shard: k, of: n, attempt: runAttempt(), planned: shard.names, files, seconds: Math.round((Date.now() - began) / 100) / 10, exit: run.status, signal: run.signal }, null, 1));
const slow = Object.entries(files).sort((a, b) => b[1].seconds - a[1].seconds).slice(0, 8).map(([f, v]) => `${v.seconds} s ${f}`);
console.log(`# shard ${k} of ${n} took ${Math.round((Date.now() - began) / 1000)} s; slowest files: ${slow.join(', ')}`);
if (missing.length || extra.length) { console.error(`shard ${k} of ${n} did not run what the plan gave it. Not run: ${missing.join(' ') || 'none'}. Not planned: ${extra.join(' ') || 'none'}.`); process.exit(run.status || 1); }
process.exit(run.status ?? 1);
