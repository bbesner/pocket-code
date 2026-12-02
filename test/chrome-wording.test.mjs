// One vocabulary for Pocket for Chrome, on both sides (0.5.0, Brad 2026-12-02): Attach (a one-time copy of a page),
// Control (Give control, Controlling, Take back control), Blocked sites, View-only sites, Connect / Connected browsers,
// Add a task. This reads the words a person or an agent is shown (string literals, the pages' text, the skill) and fails
// on the ones that were retired: lend, pair, browser bridge, block list, look-only, send this page, quick note.
// Identifiers keep their old names (#lend, the reason 'unpaired', /api/bridge/…): renaming them is churn with no reader.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

// Every string and template literal in a script, without its comments. A template's ${…} becomes " … ", and the
// strings inside it are read too.
export function literals(src) {
  const out = [], n = src.length;
  let i = 0, prev = '';
  const esc = () => { const c = src[i + 1]; i += 2; return c === 'n' || c === 't' ? ' ' : c; };
  const str = q => { let s = ''; i++; while (i < n && src[i] !== q) s += src[i] === '\\' ? esc() : src[i++]; i++; return s; };
  const tpl = () => {
    let s = ''; i++;
    while (i < n && src[i] !== '`') {
      if (src[i] === '\\') s += esc();
      else if (src[i] === '$' && src[i + 1] === '{') { i += 2; s += ' … '; code(true); }
      else s += src[i++];
    }
    i++; out.push(s);
  };
  const regexHere = () => prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev) || /(?:^|[^\w$.])(?:return|typeof|case|of|in|void|delete|do|else)\s*$/.test(src.slice(Math.max(0, i - 12), i));
  function code(inTpl) {
    let depth = 0;
    while (i < n) {
      const c = src[i];
      if (inTpl && c === '}' && depth === 0) { i++; prev = 'x'; return; }
      if (c === '{') depth++; else if (c === '}') depth--;
      if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? n : end + 2; continue; }
      if (c === '\'' || c === '"') { out.push(str(c)); prev = 'x'; continue; }
      if (c === '`') { tpl(); prev = 'x'; continue; }
      if (c === '/' && regexHere()) {
        i++;
        for (let cls = false; i < n && (src[i] !== '/' || cls) && src[i] !== '\n'; i++) { if (src[i] === '\\') i++; else if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; }
        i++; prev = 'x'; continue;
      }
      if (!/\s/.test(c)) prev = c;
      i++;
    }
  }
  code(false);
  return out;
}

// What of a piece of markup is read: its text, and the attributes that are spoken or shown.
const SPOKEN = /\b(?:aria-label|title|placeholder|alt)="([^"]*)"/g;
const shownText = html => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
  .replace(/<[^>]*>/g, tag => ' ' + [...tag.matchAll(SPOKEN)].map(m => m[1]).join(' ') + ' ');
// Names that are not words: selectors, addresses and paths, and ids-with-hyphens (but not the two retired terms that
// are spelled that way).
const KEPT = new Set(['look-only', 're-pair', 're-paired']);
const noNames = s => s.replace(/(^|[\s,>(\[])[#.][\w-]+/g, '$1 ').replace(/(?:https?:\/)?\/[\w./:#?=&%-]+/g, ' ')
  .replace(/\b[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)+\b/g, w => KEPT.has(w.toLowerCase()) ? w : ' ');

const RETIRED = [
  [/\blen(?:d|t|ds|ding)\b/i, 'lend → give control'],
  [/\b(?:un|re-)?pair(?:ed|ing|s)?\b/i, 'pair → connect'],
  [/\bbrowser bridge\b/i, 'browser bridge → Connected browsers'],
  [/\bblock list\b/i, 'block list → Blocked sites'],
  [/\blook-only\b/i, 'look-only → view-only'],
  [/\bsend (?:this page|to pocket)\b/i, 'send → attach, or a new conversation'],
  [/\bquick note\b/i, 'Quick note → Add a task'],
  [/\bTake (?:it|everything|them|Chrome) back\b/, 'Take it back → Take back control'],
  [/\bLet it use\b/, 'Let it use → Give control'],
  [/\bAdd to (?:the )?open conversation\b/i, 'Add to open conversation → Attach'],
  [/\battach a copy\b/i, 'Attach a copy → Attach this page'],
];
// One word on its own is a label when it is capitalised ("Lend"), and a key or a code when it is not ('lent').
const LABEL = /^(?:Lend|Lent|Lending|Pair|Paired|Pairing|Unpair|Unpaired)$/;

export function retiredIn(piece) {
  const text = piece.trim();
  if (!/\s/.test(text)) return LABEL.test(text) ? ['a retired label'] : [];
  const words = noNames(shownText(text));
  return RETIRED.filter(([re]) => re.test(words)).map(([, why]) => why);
}

const SCRIPTS = ['chrome-extension/popup.js', 'chrome-extension/options.js', 'chrome-extension/background.js', 'chrome-extension/lib/pocket.js', 'chrome-extension/lib/tabs.js',
  'chrome-extension/lib/badge.js', 'chrome-extension/lib/capture.js', 'chrome-extension/lib/dom.js', 'public/bridge.js', 'public/chrome-tabs.js', 'scripts/pocket-chrome.mjs',
  'bridge.mjs', 'bridge-tabs.mjs'];
const PAGES = ['chrome-extension/popup.html', 'chrome-extension/options.html'];

test('the guard itself: it reads strings and not comments, and knows a label from a key', () => {
  const got = literals('// lend\nconst a = \'it\\\'s\', b = "two"; /* pair */ const re = /["\'`]/g; const c = `x ${f(\'in\')} y`; const d = a / 2; // "no"\n');
  assert.deepEqual(got, ['it\'s', 'two', 'in', 'x  …  y']);
  assert.deepEqual(retiredIn('lent'), []);
  assert.deepEqual(retiredIn('#lend .lend-row'), []);
  assert.deepEqual(retiredIn('/api/bridge/tab/'), []);
  assert.deepEqual(retiredIn('<ul id="s-bridge-lent" hidden></ul> Under Pocket’s control now'), []);
  assert.deepEqual(retiredIn('Lend'), ['a retired label']);
  assert.deepEqual(retiredIn('Lend this tab'), ['lend → give control']);
  assert.deepEqual(retiredIn('<button aria-label="Take it back">x y</button>'), ['Take it back → Take back control']);
  assert.deepEqual(retiredIn('Control lasts until you take it back.'), [], 'plain English, not the old button');
  assert.deepEqual(retiredIn('This browser is not paired with this Pocket.'), ['pair → connect']);
  assert.deepEqual(retiredIn('One of your look-only sites'), ['look-only → view-only']);
  assert.deepEqual(retiredIn('It needs a repair today'), []);
});

test('no retired word is shown by the extension, by Pocket’s side of it, or by the command an agent runs', () => {
  const found = [];
  for (const rel of SCRIPTS) for (const lit of literals(read(rel))) for (const why of retiredIn(lit)) found.push(`${rel}: ${why}: ${lit.replace(/\s+/g, ' ').trim().slice(0, 140)}`);
  for (const rel of PAGES) for (const why of retiredIn(read(rel))) found.push(`${rel}: ${why}`);
  assert.deepEqual(found, []);
});

test('no retired word in the extension’s name and shortcuts, or in the skill an agent reads', () => {
  const m = JSON.parse(read('chrome-extension/manifest.json'));
  const shown = [m.name, m.description, m.action?.default_title, ...Object.values(m.commands || {}).map(c => c.description)].filter(Boolean);
  assert.ok(shown.length >= 4);
  for (const s of shown) assert.deepEqual(retiredIn(s), [], s);
  // The skill, without the block Pocket writes into it (that one names the manual's file).
  const skill = read('skills/pocket-chrome/SKILL.md').replace(/<!-- pocket:manual -->[\s\S]*?<!-- \/pocket:manual -->/, ' ');
  for (const line of skill.split('\n')) assert.deepEqual(retiredIn(line), [], line);
});
