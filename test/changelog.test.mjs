import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { parseChangelog, loadChangelog, filterChangelog, compareVersions } from '../changelog.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

test('parseChangelog parses versions, dates, builds, and skips developer-only notes', () => {
  const md = `# Changelog

## [1.147.0] — 2026-12-03 · build 265

- **Versioned What's new.** Clean grouped release notes in Settings.
- **Inline approvals** appear right inside the conversation.

Developer note: internal implementation details should be omitted.

### Tests

- \`test/changelog.test.mjs\`

## [1.146.0] — 2026-12-02 · build 264

- Cold handoff saves tokens when a conversation's cache is cold.
`;
  const parsed = parseChangelog(md);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].version, '1.147.0');
  assert.equal(parsed[0].date, '2026-12-03');
  assert.equal(parsed[0].build, 265);
  assert.equal(parsed[0].items.length, 2);
  assert.equal(parsed[0].items[0].title, "Versioned What's new");
  assert.equal(parsed[0].items[0].text, 'Clean grouped release notes in Settings.');
  assert.equal(parsed[0].items[0].sentenceStart, false);
  assert.equal(parsed[0].items[1].title, 'Inline approvals');
  assert.equal(parsed[0].items[1].sentenceStart, true);
  assert.equal(parsed[1].version, '1.146.0');
  assert.equal(parsed[1].items.length, 1);
});

test('loadChangelog parses repository CHANGELOG.md cleanly', () => {
  const releases = loadChangelog(path.join(ROOT, 'CHANGELOG.md'));
  assert.ok(releases.length > 50, 'should parse full changelog history');
  assert.equal(releases[0].version, JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, 'top entry is this release');
  assert.ok(releases[0].items.length >= 3);
  const filtered = filterChangelog(releases, { q: 'cold handoff', limit: 10 });
  assert.ok(filtered.some(r => r.version === '1.146.0'));
});

test('compareVersions orders semantic versions correctly', () => {
  assert.ok(compareVersions('1.147.0', '1.146.0') > 0);
  assert.ok(compareVersions('1.145.1', '1.145.0') > 0);
  assert.equal(compareVersions('1.146.0', '1.146.0'), 0);
  assert.ok(compareVersions('1.99.0', '1.100.0') < 0);
});
