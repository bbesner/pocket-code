// Structured parser for CHANGELOG.md — powers GET /api/changelog and Settings → Help & updates → What's new.
// Keeps user-facing release notes grouped by version and date while omitting internal developer/test sections.
import fs from 'node:fs';

const HEADING_RE = /^## \[([^\]]+)\](.*)$/;
const SKIP_SUBHEADINGS = /^###\s+(?:Tests|Not changed|Not built|Cost|Rollback|Verification)\b/i;
const SKIP_LINE = /^(?:Developer note:|For developers:|For a paired browser|New routes\b|New bridge routes\b|\*\*Checked before release\*\*|\*\*Tests:\*\*|\*\*Review\.\*\*|\*\*Not yet checked)/i;

const cleanInline = s => String(s || '')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  .replace(/`([^`]+)`/g, '$1')
  .replace(/\s+/g, ' ')
  .trim();

function splitLead(raw) {
  const s = raw.trim();
  // Match leading **Title.** or **Title:** or **Title —** or **Lead phrase** rest
  const m = /^\*\*([^*]+?)\*\*\s*(?:([—–:-])\s*)?(.*)$/.exec(s);
  if (m) {
    const rawTitle = cleanInline(m[1]);
    const text = cleanInline(m[3].replace(/\*\*/g, ''));
    // If the bold span is the start of a sentence (no trailing punctuation and continuation begins lowercase or with '(')
    const sentenceStart = !/[.?!:]$/.test(rawTitle) && !m[2] && /^[a-z(]/.test(text);
    const title = rawTitle.replace(/[.:]+$/, '');
    return { title, text, sentenceStart };
  }
  return { title: '', text: cleanInline(s.replace(/\*\*/g, '')), sentenceStart: false };
}

export function compareVersions(a, b) {
  const pa = String(a || '').split('-')[0].split('.').map(n => Number(n) || 0);
  const pb = String(b || '').split('-')[0].split('.').map(n => Number(n) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function parseChangelog(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const releases = [];
  let cur = null;
  let skipSub = false;
  let buf = [];
  let bufKind = null; // 'bullet' | 'para'

  const flush = () => {
    if (!cur || !buf.length) { buf = []; bufKind = null; return; }
    const joined = buf.join(' ').trim();
    buf = [];
    bufKind = null;
    if (!joined || SKIP_LINE.test(joined)) return;
    if (cur.items.length >= 12) return;
    const item = splitLead(joined);
    if (!item.title && !item.text) return;
    cur.items.push(item);
  };

  for (const line of lines) {
    const hm = HEADING_RE.exec(line);
    if (hm) {
      flush();
      const version = hm[1].trim();
      const rest = hm[2] || '';
      const dateMatch = /(\d{4}-\d{2}-\d{2})/.exec(rest);
      const buildMatch = /build\s+(\d+)/i.exec(rest);
      cur = {
        version,
        date: dateMatch ? dateMatch[1] : (/unreleased/i.test(rest) ? 'Unreleased' : ''),
        build: buildMatch ? Number(buildMatch[1]) : null,
        items: [],
      };
      releases.push(cur);
      skipSub = false;
      continue;
    }
    if (!cur) continue;

    if (/^###\s+/.test(line)) {
      flush();
      skipSub = SKIP_SUBHEADINGS.test(line);
      continue;
    }
    if (skipSub) continue;

    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }

    // Top-level bullet
    if (/^-\s+/.test(line)) {
      flush();
      bufKind = 'bullet';
      buf.push(line.replace(/^-\s+/, '').trim());
      continue;
    }
    // Nested bullet (indented) — skip overly deep sub-lists if parent was skipped, else append concisely
    if (/^\s+-\s+/.test(line)) {
      if (bufKind === 'bullet' && buf.length) {
        const sub = line.replace(/^\s+-\s+/, '').trim();
        if (!SKIP_LINE.test(sub) && cur.items.length < 12) {
          flush();
          bufKind = 'bullet';
          buf.push(sub);
        }
      }
      continue;
    }
    // Continuation of a bullet
    if (bufKind === 'bullet' && /^\s+/.test(line)) {
      buf.push(trimmed);
      continue;
    }
    // Plain paragraph (used by some releases as a summary line)
    if (bufKind === 'para') {
      buf.push(trimmed);
    } else {
      flush();
      if (/^(?:Asked for by |After you upgrade:|`)/.test(trimmed) && cur.items.length > 0) continue;
      bufKind = 'para';
      buf.push(trimmed);
    }
  }
  flush();
  return releases;
}

export function loadChangelog(filePath) {
  try {
    return parseChangelog(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return [];
  }
}

export function filterChangelog(releases, { q = '', limit = 30 } = {}) {
  const query = String(q || '').trim().toLowerCase();
  const max = Math.min(200, Math.max(1, Number(limit) || 30));
  let list = releases;
  if (query) {
    const words = query.split(/\s+/).filter(Boolean);
    list = releases.filter(r => {
      const hay = [r.version, r.date, ...r.items.flatMap(i => [i.title, i.text])].join(' ').toLowerCase();
      return words.every(w => hay.includes(w));
    });
  }
  return list.slice(0, max);
}
