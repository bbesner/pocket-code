import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { CliUpdates, runChild } from '../cli-updates.mjs';
import { agyPlatform, agyRelease } from '../antigravity-updates.mjs';

const selection = { key: 'antigravity', version: '1.5.30' };
const provider = u => u.snapshot().providers.find(p => p.key === selection.key);
function fixture(t, { compatible = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = (version, load = true) => `#!/bin/sh
[ "$AGY_CLI_DISABLE_AUTO_UPDATE" = true ] || exit 2
if [ "$1" = --version ]; then echo ${version}; exit; fi
[ "$1" = acp ] && [ -z "$POCKET_SECRET" ] || exit 3
read input
echo '{"id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":${load}}}}'
`;
  const base = path.join(dir, 'agy');
  fs.writeFileSync(base, script('1.5.20'), { mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'antigravity'), script(selection.version, compatible));
  const archive = execFileSync('tar', ['-czf', '-', 'antigravity'], { cwd: dir });
  const platform = agyPlatform();
  const release = { version: selection.version, sha512: createHash('sha512').update(archive).digest('hex'),
    url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-123/' + platform.archive };
  const calls = [];
  const options = { dir, bins: { antigravity: base }, pocketEnabled: false, zone: () => 'UTC',
    now: () => Date.parse('2026-12-12T04:00:00Z'),
    fetcher: async (url, options) => {
      assert.equal(options.redirect, 'error');
      calls.push(url);
      if (url.endsWith('/manifests/' + platform.manifest)) return Response.json(release);
      assert.equal(url, release.url);
      return new Response(archive);
    } };
  return { dir, base, release, calls, options, u: new CliUpdates(options) };
}

test('daily discovery, exact selection, real extraction and ACP probe, restart and private restore', async t => {
  const { u, base, calls, options } = fixture(t);
  await u.tick(); await u.tick();
  assert.equal(calls.length, 1);
  assert.equal(provider(u).available, true);
  assert.equal(provider(u).installed, '1.5.20');
  assert.throws(() => u.begin([{ ...selection, version: '1.5.31' }]), /no longer/);
  u.begin([selection]); await u.task;
  assert.equal(u.state.job.phase, 'complete', u.state.job.error);
  assert.equal(provider(u).previous, '1.5.20');
  assert.equal(provider(u).available, false);
  const again = new CliUpdates(options);
  assert.equal(again.binary(selection.key), u.binary(selection.key));
  assert.notEqual(again.binary(selection.key), base);
  fs.writeFileSync(base, 'changed externally');
  again.begin([{ ...selection, version: '1.5.20' }], { rollback: true }); await again.task;
  assert.equal(again.state.job.phase, 'complete', again.state.job.error);
  assert.equal(provider(again).installed, '1.5.20');
  assert.equal(calls.length, 3, 'no network needed to restore');
  assert.equal(provider(new CliUpdates({ ...options, bins: {} })), undefined);
});

test('override remains external, off skips the network, all three CLIs can be selected', async t => {
  const { options, u, calls } = fixture(t);
  const off = new CliUpdates({ ...options, enabled: false });
  await off.tick(); assert.deepEqual(calls, []);
  u.overrides.antigravity = true;
  await u.check(); assert.equal(provider(u).canUpgrade, false);
  assert.throws(() => u.begin([selection]), /no longer/);
  u.overrides.antigravity = false;
  const both = ['claude', 'codex'].map(key => {
    u.bins[key] = options.bins.antigravity;
    u.state.providers[key] = { installed: '1.0.0', latest: '1.1.0' };
    return { key, version: '1.1.0' };
  });
  u.test = async key => key === 'antigravity' ? selection.version : '1.1.0';
  // Use the real tar extractor, stub npm.
  u.run = (bin, ...args) => bin === 'npm' ? Promise.resolve('') : runChild(bin, ...args);
  u.begin([...both, selection]); await u.task;
  assert.deepEqual(u.state.job.results, [...both, selection]);
});

test('reject foreign origins, wrong platforms and malformed manifest, keep the last good check', async t => {
  const { release, u, options } = fixture(t);
  await u.check();
  for (const url of ['https://example.org/agy', release.url + '?x', release.url.replace('1.5.30-', '1.5.31-'), release.url.replace('cli_', 'other_')])
    await assert.rejects(agyRelease(async () => Response.json({ ...release, url })), /manifest/);
  release.sha512 = 'bad';
  await assert.rejects(agyRelease(options.fetcher), /manifest/);
  await u.check();
  assert.equal(provider(u).latest, '1.5.30');
  assert.match(provider(u).error, /publisher/);
  assert.equal(agyPlatform('linux', 'x64', true).manifest, 'linux_amd64_musl.json');
  assert.equal(agyPlatform('darwin', 'arm64').archive, 'darwin-arm/cli_mac_arm64.tar.gz');
});

for (const fault of ['changed release', 'checksum', 'ACP']) {
  test(fault + ' failure leaves the original selected and removes staging', async t => {
    const { u, base, release } = fixture(t, { compatible: fault !== 'ACP' });
    if (fault === 'checksum') release.sha512 = '0'.repeat(128);
    await u.check();
    if (fault === 'changed release') release.sha512 = '1'.repeat(128);
    u.begin([selection]); await u.task;
    assert.equal(u.state.job.phase, 'failed');
    assert.match(u.state.job.error, fault === 'changed release' ? /release changed/ : new RegExp(fault));
    assert.equal(u.binary(selection.key), base);
    assert.deepEqual(fs.readdirSync(u.root), ['state.json']);
  });
}
