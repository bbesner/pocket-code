// The link to your own Pocket Code. Requests go straight from this browser to the address you enter:
// there is no server in between. The address and this browser's token are kept in chrome.storage.local
// only and are never synced. The copy of the status kept in chrome.storage.session never holds the token.
//
// What the token can do is decided by Pocket (docs/plans/browser-bridge.md): read a short status, and hand
// Pocket a page or a note as a start card or a task. Nothing starts in Pocket until you tap Start there.
//
// This file has no UI. The popup, the options page and the service worker all use it, and the unit tests run
// it under Node (test/chrome-extension.test.mjs). A later feature that talks to Pocket (attaching a tab, a
// timed session) adds its own calls here on top of call(), and keeps the same answer shape.

export const KEY = 'pocket';
export const CACHE_KEY = 'pocketStatus';
export const TOKEN_RE = /^pbt_[A-Za-z0-9_-]{43}$/;
export const STATUS_MAX_AGE = 30_000;
const TIMEOUT = 8000;

// ---- pure helpers ----

// "pocket.example.com/" -> { base: "https://pocket.example.com", pattern: "https://pocket.example.com/*" }.
// https only, except a Pocket on this computer. Throws an Error whose message can be shown as is.
export function cleanBase(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('Enter the address you open Pocket Code at.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { throw new Error('That does not look like a web address.'); }
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('Use the https:// address of your Pocket Code.');
  if (u.username || u.password) throw new Error('Leave the user name and password out of the address.');
  // Chrome's permission patterns have no port: a permission covers every port on the host.
  return { base: u.origin, pattern: `${u.protocol}//${u.hostname}/*` };
}

// One answer shape for every call: { ok: true, data } or { ok: false, reason, message }.
// reason: signin | unpaired | off | rate | refused | unreachable | access
export function readAnswer({ type, status, json }) {
  const no = (reason, message) => ({ ok: false, reason, message });
  // A redirect is the sign-in wall in front of Pocket (Cloudflare Access): this browser is signed out.
  if (type === 'opaqueredirect' || (status >= 300 && status < 400)) return no('signin', 'Sign in to Pocket Code in this browser.');
  if (status >= 200 && status < 300 && json && json.ok !== false) return { ok: true, data: json };
  const code = json?.code;
  if (status === 401 && !json) return no('signin', 'Sign in to Pocket Code in this browser.');
  if (status === 401) return no('unpaired', 'This browser is not paired with Pocket Code any more. Pair it again in Settings.');
  if (code === 'bridge_off') return no('off', 'The browser bridge is switched off in Pocket Code (Settings → Features).');
  if (status === 404 && !json) return no('off', 'Pocket Code did not answer at that address, or its browser bridge is off (Settings → Features).');
  if (status === 429) return no('rate', json?.error || 'Too many requests. Wait a minute.');
  if (json?.error) return no('refused', String(json.error).slice(0, 300));
  return no('unreachable', `Pocket Code answered with an error (${status || 'no status'}).`);
}

// The words for a problem, short enough for a badge's title and the popup's heading.
export const PROBLEM = {
  signin: 'Sign in to Pocket',
  unpaired: 'This browser is no longer paired',
  off: 'The browser bridge is off in Pocket',
  rate: 'Pocket is busy',
  refused: 'Pocket refused the request',
  access: 'Chrome is not allowed to reach Pocket',
  unreachable: 'Pocket is not answering',
};
export const problemText = reason => PROBLEM[reason] || PROBLEM.unreachable;

// What the popup shows, from a status answer. null = not connected.
// { tone: 'quiet' | 'attention' | 'paused' | 'problem', items: [{ text, path?, strong?, paused?, hint?, list?, settings? }] }
// list: the conversations waiting for you, each { title, path }.
export function statusModel(result) {
  if (!result) return null;
  if (!result.ok) {
    const r = result.reason;
    return { tone: 'problem', items: [{ text: problemText(r), ...(r === 'signin' ? { path: '/' } : {}), ...(r === 'unpaired' || r === 'access' ? { settings: true } : {}) }] };
  }
  const d = result.data, c = d.counts || {}, items = [];
  const n = (count, one, many = one + 's') => `${count} ${count === 1 ? one : many}`;
  if (d.paused) items.push({ text: 'Paused', path: '/', strong: true, paused: true });
  if (c.waiting > 0) {
    const list = Array.isArray(d.waiting) ? d.waiting.filter(w => w && typeof w.path === 'string' && /^\/(?!\/)/.test(w.path)).map(w => ({ title: String(w.title || 'Untitled'), path: w.path })) : [];
    const only = c.waiting === 1 && list[0];
    items.push({ text: `${c.waiting} waiting for you`, path: only ? only.path : '/', strong: true, ...(list.length ? { hint: list.map(w => w.title).join(' · '), list } : {}) });
  }
  if (c.running > 0) items.push({ text: `${c.running} running`, path: '/' });
  if (d.tasks?.due > 0) items.push({ text: `${n(d.tasks.due, 'task')} due`, path: '/#/tasks', strong: true });
  if (d.inbox?.new > 0) items.push({ text: `${d.inbox.new} new in Inbox`, path: '/#/inbox' });
  if (!items.length) items.push({ text: 'All quiet', path: '/' });
  return { tone: d.paused ? 'paused' : c.waiting > 0 || d.tasks?.due > 0 ? 'attention' : 'quiet', items };
}

// A place in Pocket. Only a path on Pocket's own site is followed: "//elsewhere" or "@elsewhere" glued to the
// address would leave it, so anything else is Pocket's home.
export const pocketUrl = (base, path) => base + (/^\/(?!\/)/.test(String(path || '')) ? path : '/');

// A quick note as the text of a task: the first line (or a given title) is the task, the rest its details.
export function noteAsTask(title, text) {
  const body = String(text || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const head = String(title || '').replace(/\s+/g, ' ').trim();
  return (head ? `${head}\n${body}` : body).trim().slice(0, 2000);
}

// The page a tab shows, as Pocket takes it, or null when it is not a web page (chrome://, a PDF viewer, the
// new tab page) or Chrome did not tell us its address.
export function pageOf(tab) {
  const url = String(tab?.url || '');
  if (!/^https?:\/\//i.test(url)) return null;
  return { title: String(tab.title || '').slice(0, 300), url };
}

// ---- storage ----

export async function getPocket() {
  const p = (await chrome.storage.local.get(KEY))[KEY];
  return p && typeof p.base === 'string' && p.base && TOKEN_RE.test(p.token || '') ? p : null;
}
export async function setPocket({ base, token, name = '' }) {
  await chrome.storage.local.set({ [KEY]: { base, token, name } });
  await chrome.storage.session?.remove(CACHE_KEY).catch(() => {});
}
export async function clearPocket() {
  await chrome.storage.local.remove(KEY);
  await chrome.storage.session?.remove(CACHE_KEY).catch(() => {});
}

// The last status read, whatever its age, without calling Pocket: { at, result } or null.
export async function peekStatus() {
  const pocket = await getPocket();
  if (!pocket) return null;
  const hit = (await chrome.storage.session?.get(CACHE_KEY).catch(() => ({})) || {})[CACHE_KEY];
  return hit && hit.base === pocket.base ? { at: hit.at, result: hit.result } : null;
}

// ---- calls ----

// Chrome still lets this extension reach the paired Pocket. Someone can take the site access back in
// chrome://extensions; without it every call would fail as if Pocket were down.
export async function hasAccess(pocket) {
  if (!globalThis.chrome?.permissions?.contains) return true;
  try { return await chrome.permissions.contains({ origins: [cleanBase(pocket.base).pattern] }); } catch { return false; }
}
const NO_ACCESS = { ok: false, reason: 'access', message: 'Chrome no longer lets this extension reach your Pocket. Connect again in Options.' };

export async function call(pocket, path, { method = 'GET', body, fetchImpl = fetch } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const res = await fetchImpl(pocket.base + path, {
      method, signal: ctl.signal, cache: 'no-store',
      // The cookie of your Pocket sign-in wall (Cloudflare Access) has to go along; the token is what Pocket checks.
      credentials: 'include', redirect: 'manual',
      headers: { Authorization: `Bearer ${pocket.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let json = null;
    if (res.type !== 'opaqueredirect') try { json = await res.json(); } catch {}
    return readAnswer({ type: res.type, status: res.status, json });
  } catch {
    return { ok: false, reason: 'unreachable', message: 'Pocket Code is not answering. Check the address and your connection.' };
  } finally {
    clearTimeout(timer);
  }
}

// The status. A copy younger than 30 seconds is reused unless forced. Every answer is kept in
// chrome.storage.session (address, time and answer; never the token), which is what the badge is drawn from.
export async function fetchStatus({ force = false } = {}) {
  const pocket = await getPocket();
  if (!pocket) return null;
  const session = chrome.storage.session;
  if (!force && session) {
    const hit = (await session.get(CACHE_KEY).catch(() => ({})))[CACHE_KEY];
    if (hit && hit.base === pocket.base && Date.now() - hit.at < STATUS_MAX_AGE) return hit.result;
  }
  const result = (await hasAccess(pocket)) ? await call(pocket, '/api/bridge/status') : NO_ACCESS;
  // Disconnected while the call was out: keep nothing.
  if ((await getPocket())?.base !== pocket.base) return null;
  await session?.set({ [CACHE_KEY]: { at: Date.now(), base: pocket.base, result } }).catch(() => {});
  return result;
}

// payload: { kind: 'start' | 'task', note?, page?: { title, url, selection? } }
// On success the answer carries url: where the card or the task list is in Pocket.
export async function sendToPocket(payload) {
  const pocket = await getPocket();
  if (!pocket) return { ok: false, reason: 'unpaired', message: 'Connect Pocket Code in Options first.' };
  if (!(await hasAccess(pocket))) return NO_ACCESS;
  const result = await call(pocket, '/api/bridge/send', { method: 'POST', body: payload });
  if (result.ok) {
    result.url = pocketUrl(pocket.base, result.data.path);
    // The status is read fresh after a send (the badge follows).
    await chrome.storage.session?.remove(CACHE_KEY).catch(() => {});
  }
  return result;
}
