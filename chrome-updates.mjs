// Pocket for Chrome is released inside the Pocket Code tag. Only an authenticated
// extension poll starts discovery; opening Settings or pairing a device never does.
import { unzipSync, zipSync, strFromU8 } from 'fflate';
import { newer, version } from './cli-updates.mjs';

const DAY = 86400000, MiB = 1024 * 1024;
const runtimePath = /^(?:manifest\.json|[a-zA-Z0-9_-]+\.(?:html|js|css)|lib\/[a-zA-Z0-9_-]+\.js|icons\/\d+\.png)$/;

async function readBounded(fetcher, url, limit) {
  const r = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('GitHub could not supply the published release.');
  const chunks = [];
  let total = 0;
  for await (const chunk of r.body) {
    total += chunk.length;
    if (total > limit) throw new Error('The release is too large for this updater.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function manifestVersion(bytes) {
  const m = JSON.parse(strFromU8(bytes));
  if (m.name !== 'Pocket for Chrome' || m.manifest_version !== 3 || !version(m.version))
    throw new Error('The release has no supported Pocket for Chrome manifest.');
  return m.version;
}

export function extractPackage(archive, prefix, expected) {
  let total = 0;
  const files = {};
  const entries = unzipSync(archive, { filter(entry) {
    if (!entry.name.startsWith(prefix)) return false;
    const name = entry.name.slice(prefix.length);
    if (!name || name.endsWith('/') || name.startsWith('tools/') || name === 'README.md') return false;
    total += entry.originalSize;
    if (!runtimePath.test(name) || total > 8 * MiB) throw new Error('Unsupported extension package.');
    return true;
  } });
  for (const [key, data] of Object.entries(entries)) files[key.slice(prefix.length)] = data;
  if (manifestVersion(files['manifest.json']) !== expected || !files['background.js'] || !files['popup.html'])
    throw new Error('The downloaded extension did not match the advertised version.');
  return files;
}

export class ChromeUpdates {
  constructor({ repo, release, fetcher = fetch, now = Date.now }) {
    Object.assign(this, { repo, release, fetcher, now });
    this.nextCheck = 0;
  }

  check(force = false) {
    if (this.checking || (!force && this.now() < this.nextCheck)) return this.checking;
    this.checking = this.discover().finally(() => { this.checking = null; });
    return this.checking;
  }

  async discover() {
    try {
      const { notes } = await this.release();
      const tag = notes.split('/').at(-1);
      if (!/^v?\d+\.\d+\.\d+$/.test(tag)) throw new Error('Unsupported release tag.');
      const raw = await readBounded(this.fetcher, `https://raw.githubusercontent.com/${this.repo}/refs/tags/${tag}/chrome-extension/manifest.json`, 65536);
      this.latest = manifestVersion(raw);
      this.tag = tag;
      this.error = '';
      this.nextCheck = this.now() + DAY;
    } catch {
      this.error = 'Could not check the extension release. Choose Check now to retry.';
      this.nextCheck = this.now() + 15 * 60000;
    }
  }

  snapshot(devices) {
    if (!devices.length) return null;
    return { latest: this.latest || null, tag: this.tag || null, error: this.error || '',
      devices: devices.map(d => ({ ...d, available: d.installed ? newer(this.latest, d.installed) : !!this.latest })) };
  }

  package(tag) {
    if (!this.tag || tag !== this.tag) throw new Error('The release changed. Reopen Updates.');
    if (this.cached?.tag === tag) return this.cached.promise;
    const promise = this.download(tag, this.latest).catch(err => {
      if (this.cached?.tag === tag) this.cached = null;
      throw err;
    });
    this.cached = { tag, promise };
    return promise;
  }

  async download(tag, expected) {
    const archive = await readBounded(this.fetcher, `https://codeload.github.com/${this.repo}/zip/refs/tags/${tag}`, 48 * MiB);
    const project = this.repo.split('/')[1];
    const files = extractPackage(archive, `${project}-${tag.replace(/^v/, '')}/chrome-extension/`, expected);
    return { zip: Buffer.from(zipSync(files)), files: Object.entries(files).map(([path, bytes]) =>
      ({ path, data: Buffer.from(bytes).toString('base64') })), version: expected };
  }
}
