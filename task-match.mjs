// Tasks (1.155): is a task about to be added the same to-do as one already open? Two answers, both from the words alone:
// `same` (the same sentence, or one wholly inside the other) and `related` (several distinctive words in common). The app stops for `same` only,
// since a person typing knows their own list; an agent adding a task is stopped for both and shown the candidates, since
// it can read them and decide. Nothing here merges or removes a task: it only points at the one that exists.
// A page sent from the browser is matched by its address instead (pageKey), which is exact.

// Words that say nothing about which to-do it is.
const STOP = new Set(('a an the and or of to in on for with at by from if is are be it its that this these those now then after before when whether still has have ' +
  'had was were will not no as into up out off over than so but can do does done all any each per via about there their they them he she his her you your we our i me my ' +
  'please task todo remind reminder s t').split(' '));
// Words nearly every to-do starts with: they count a little, so two tasks are not alike for both saying "check".
const WEAK = new Set(('check recheck review run confirm test verify follow look see make get set add update finish complete send ask call email reply decide plan ' +
  'new first next again once back also real live').split(' '));
// Small words that turn a to-do round. Most are filler above, so they are read apart: "before the meeting" is not
// "after the meeting", and "has not shipped" is not "shipped".
const TURN = new Set('before after on off up down in out over under with without into onto'.split(' '));
const NOT = new Set('not no never dont doesnt didnt cant cannot wont isnt arent wasnt werent shouldnt'.split(' '));
const fold = text => String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, '');
// The turning words a task holds, and whether it says not.
function turns(text) {
  const out = new Set();
  for (const w of fold(text).split(/[^a-z0-9]+/)) { if (TURN.has(w)) out.add(w); else if (NOT.has(w)) out.add('not'); }
  return out;
}
// Two tasks are turned apart when one says not and the other does not, or each has a turning word the other lacks
// (on and off, before and after, up and out). One alone ("on Dec 10" against "Dec 10") parts nothing.
function turned(a, b) {
  if (a.has('not') !== b.has('not')) return true;
  let onlyA = 0, onlyB = 0;
  for (const w of a) if (!b.has(w)) onlyA += 1;
  for (const w of b) if (!a.has(w)) onlyB += 1;
  return onlyA > 0 && onlyB > 0;
}
const stem = w => w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
// The words of a task, each once. A word with a digit in it (an invoice number, a version, a date) is kept whole, and
// so is a single letter: "Item B" is not "Item C".
export function taskWords(text) {
  const out = new Map();
  for (const raw of fold(text).split(/[^a-z0-9.]+|\.(?!\d)/)) {
    const w = stem(raw.replace(/^\.+|\.+$/g, ''));
    if (!w || STOP.has(w)) continue;
    out.set(w, WEAK.has(w) ? 0.25 : /\d/.test(w) ? 1.5 : 1);
  }
  return out;
}
// How alike two word sets are: the shared weight over the combined weight (0 to 1), how much of the shorter one the
// other covers, how many distinctive words they share, and how many words each has that the other lacks (the smaller of
// the two counts: 0 when one task's words are all in the other).
export function likeness(a, b) {
  let shared = 0, strong = 0, wa = 0, wb = 0, onlyA = 0, onlyB = 0;
  for (const [w, x] of a) { wa += x; if (b.has(w)) { shared += x; if (x >= 1) strong += 1; } else onlyA += 1; }
  for (const [w, x] of b) { wb += x; if (!a.has(w)) onlyB += 1; }
  const union = wa + wb - shared;
  return { score: union ? shared / union : 0, cover: Math.min(wa, wb) ? shared / Math.min(wa, wb) : 0, strong, miss: Math.min(onlyA, onlyB) };
}
export const MATCH = { same: 'same', related: 'related' };
// `same`: one task's words are all in the other, and enough of them to mean the same to-do. Two tasks that each have a
// word of their own (another client, another invoice number, another date, another verb) are related at most, however
// alike the rest: saying "this is already on your list" about another client's task would be wrong. The same goes for
// two that a small word turns apart (`apart`): the opposite to-do is not the same one.
function level({ score, cover, strong, miss }, apart = false) {
  if (!miss && !apart && (strong >= 3 || (strong >= 2 && score >= 0.6) || score >= 0.75)) return MATCH.same;
  if (strong >= 3 && (score >= 0.25 || cover >= 0.6)) return MATCH.related;
  return null;
}
// A task as a plain sentence: lower case, no accents, punctuation and spacing aside. A send with no page goes to an open
// task without asking only when the two are equal here: every word, in order, with nothing dropped.
export const plain = text => fold(text).replace(/[^a-z0-9]+/g, ' ').trim();
// Open tasks like `text`, the most alike first, at most `limit`. `tasks` are task records; finished ones are skipped.
export function similarTasks(text, tasks, { limit = 3, except = '' } = {}) {
  const words = taskWords(text), turn = turns(text);
  if (!words.size) return [];
  const out = [];
  for (const t of tasks) {
    if (t.done || t.id === except) continue;
    const l = likeness(words, taskWords(t.text)), match = level(l, turned(turn, turns(t.text)));
    if (match) out.push({ task: t, match, score: l.score });
  }
  return out.sort((x, y) => (x.match === y.match ? y.score - x.score : x.match === MATCH.same ? -1 : 1)).slice(0, limit);
}

// The page a task was made from, as a key: its address without the fragment, tracking parameters, a trailing slash or
// "www.". Two sends of one page give one key; a different query (another record, another search) gives another.
const TRACKING = /^(utm_[a-z0-9_]+|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|_hsenc|_hsmi|igshid|ref_src)$/i;
export function pageKey(url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return ''; }
  if (!/^https?:$/.test(u.protocol)) return '';
  const q = [...u.searchParams].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const query = q.length ? '?' + q.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&') : '';
  return (u.hostname.replace(/^www\./, '') + (u.port ? ':' + u.port : '') + (u.pathname.replace(/\/+$/, '') || '/') + query).slice(0, 1024);
}
