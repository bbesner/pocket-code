// Match Google's antigravity.google/cli/install.sh. Never run the installer or
// "agy update": both target a shared binary, outside Pocket's activation record.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const manifests = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/';
const bucket = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/';

export function agyPlatform(os = process.platform, arch = process.arch, musl) {
  if (!['linux', 'darwin'].includes(os) || !['x64', 'arm64'].includes(arch)) return null;
  const arm = arch === 'arm64';
  const alpine = os === 'linux' && (musl ?? !process.report.getReport().header.glibcVersionRuntime);
  return {
    manifest: os + (arm ? '_arm64' : '_amd64') + (alpine ? '_musl' : '') + '.json',
    archive: os + (arm ? '-arm' : '-x64') + (alpine ? '-musl' : '') +
      '/cli_' + (os === 'darwin' ? 'mac' : os) + '_' + arch + (alpine ? '_musl' : '') + '.tar.gz',
  };
}

export async function agyRelease(fetcher) {
  const platform = agyPlatform();
  if (!platform) throw Error('Antigravity upgrades are unavailable on this platform.');
  const r = await fetcher(manifests + platform.manifest, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw Error('Could not check Antigravity releases.');
  const text = await r.text();
  if (text.length > 16384) throw Error('Unexpected Antigravity manifest.');
  const { version, url, sha512 } = JSON.parse(text);
  const build = typeof url === 'string' && url.slice(bucket.length).match(/^\d+\.\d+\.\d+-(\d+)\//)?.[1];
  if (!build || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) ||
      url !== bucket + version + '-' + build + '/' + platform.archive ||
      typeof sha512 !== 'string' || !/^[a-f0-9]{128}$/i.test(sha512)) {
    throw Error('Unexpected Antigravity manifest. Check again.');
  }
  return { version, url, sha512: sha512.toLowerCase() };
}

export async function installAgy({ fetcher, run, onChild, dest, target, checksum }) {
  const release = await agyRelease(fetcher);
  if (release.version !== target || release.sha512 !== checksum)
    throw Error('The Antigravity release changed. Choose Check now and review the new version.');
  const archive = path.join(dest, 'download.tar.gz');
  const file = path.join(dest, 'antigravity');
  const bin = path.join(dest, 'agy');
  const r = await fetcher(release.url, { redirect: 'error', signal: AbortSignal.timeout(300000) });
  if (!r.ok || !r.body) throw Error('Could not download Antigravity. Try again.');
  const hash = createHash('sha512');
  let size = 0;
  try {
    await pipeline(r.body, async function* (source) {
      for await (const chunk of source) {
        size += chunk.length;
        if (size > 512 * 1024 * 1024) throw Error('Unexpected Antigravity download size.');
        hash.update(chunk);
        yield chunk;
      }
    }, fs.createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
    if (hash.digest('hex') !== checksum) throw Error('Antigravity download failed its checksum. Check again.');
    await run('tar', ['-xzf', archive, 'antigravity'], { cwd: dest, onChild });
    if (!fs.lstatSync(file).isFile()) throw Error('Invalid Antigravity executable.');
    fs.chmodSync(file, 0o700);
    fs.renameSync(file, bin);
    return bin;
  } finally {
    fs.rmSync(archive, { force: true });
  }
}
