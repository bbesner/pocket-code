// The link to your own Pocket Code. Requests go straight from this browser to the address you enter:
// there is no server in between. The address and this browser's token are kept in chrome.storage.local
// only and are never synced. The copy of the status kept in chrome.storage.session never holds the token.
//
// What the token can do is decided by Pocket (docs/plans/browser-bridge.md): read a short status, hand Pocket a
// page or a note as a start card or a task, and put a page in the message box of a conversation you have open.
// Nothing starts in Pocket until you tap Start or press send there.
//
// This file has no UI. The popup, the options page and the service worker all use it, and the unit tests run
// it under Node (test/chrome-extension.test.mjs). A later feature that talks to Pocket (attaching a tab, a
// timed session) adds its own calls here on top of call(), and keeps the same answer shape.

export const KEY = 'pocket';
export const CACHE_KEY = 'pocketStatus';
export const INCLUDE_KEY = 'pocketInclude'; // "Include what's on the page": a preference, so local and kept on Disconnect
export const TOKEN_RE = /^pbt_[A-Za-z0-9_-]{43}$/;
export const SESSION_RE = /^[\w.:-]{6,160}$/; // a conversation id, as Pocket accepts it
export const STATUS_MAX_AGE = 30_000;
const TIMEOUT = 8000;
export const SEND_TIMEOUT = 30_000; // a page's text and screenshot can be a megabyte or two on a slow line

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
// reason: signin | unpaired | off | rate | refused | unreachable | access | too_big | no_conversation
export function readAnswer({ type, status, json }) {
  const no = (reason, message) => ({ ok: false, reason, message });
  // A redirect is the sign-in wall in front of Pocket (Cloudflare Access): this browser is signed out.
  if (type === 'opaqueredirect' || (status >= 300 && status < 400)) return no('signin', 'Sign in to Pocket Code in this browser.');
  if (status >= 200 && status < 300 && json && json.ok !== false) return { ok: true, data: json };
  // Before anything else reads the body: Pocket's size limit answers before its own routes do, in its own words.
  if (status === 413) return no('too_big', 'The page is too big for Pocket to take.');
  const code = json?.code;
  if (status === 401 && !json) return no('signin', 'Sign in to Pocket Code in this browser.');
  if (status === 401) return no('unpaired', 'This browser was disconnected in Pocket Code. Connect it again in Settings → Features → Connected browsers.');
  if (code === 'bridge_off') return no('off', 'Connected browsers is switched off in Pocket Code (Settings → Features).');
  if (code === 'no_conversation') return no('no_conversation', json.error || 'That conversation is no longer in Pocket.');
  if (status === 404 && !json) return no('off', 'Pocket Code did not answer at that address, or Connected browsers is off there (Settings → Features).');
  if (status === 429) return no('rate', json?.error || 'Too many requests. Wait a minute.');
  if (json?.error) return no('refused', String(json.error).slice(0, 300));
  return no('unreachable', `Pocket Code answered with an error (${status || 'no status'}).`);
}

// The words for a problem, short enough for a badge's title and the popup's heading.
export const PROBLEM = {
  signin: 'Sign in to Pocket',
  unpaired: 'This browser is no longer connected',
  off: 'Connected browsers is off in Pocket',
  rate: 'Pocket is busy',
  refused: 'Pocket refused the request',
  access: 'Chrome is not allowed to reach Pocket',
  unreachable: 'Pocket is not answering',
  too_big: 'Too big for Pocket',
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

const originOf = url => { try { return new URL(url).origin; } catch { return ''; } };

// The Pocket tab a send opens in: one on this Pocket's own origin (the query's pattern covers every port on the
// host), in the installed Pocket app's window first (windowTypes: window id -> 'app' | 'normal' | ...), then the one
// used last. null when none.
export function pickPocketTab(tabs, windowTypes, origin) {
  const app = t => (windowTypes?.[t.windowId] === 'app' ? 1 : 0);
  return (tabs || []).filter(t => t && originOf(t.url) === origin)
    .sort((a, b) => app(b) - app(a) || (b.lastAccessed || 0) - (a.lastAccessed || 0))[0] || null;
}

// The conversation a Pocket tab shows (Pocket's hash router: #/chat/<id>), or null.
export function chatIdOf(url, origin) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.origin !== origin) return null;
  const m = /^#\/chat\/([^/?]+)/.exec(u.hash);
  if (!m) return null;
  let id;
  try { id = decodeURIComponent(m[1]); } catch { return null; }
  return SESSION_RE.test(id) ? id : null;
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

// "Include what's on the page" (the popup's checkbox; the right-click menu follows it too). On unless turned off.
export async function getInclude() {
  return (await chrome.storage.local.get(INCLUDE_KEY).catch(() => ({})))[INCLUDE_KEY] !== false;
}
export const setInclude = on => chrome.storage.local.set({ [INCLUDE_KEY]: Boolean(on) });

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

export async function call(pocket, path, { method = 'GET', body, fetchImpl = fetch, timeout = TIMEOUT } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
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

const NOT_PAIRED = { ok: false, reason: 'unpaired', message: 'Connect Pocket Code in Options first.' };

// A page goes to Pocket. With its text or screenshot aboard the call may take a while (SEND_TIMEOUT). When Pocket
// says the body is too big (413) it goes once more without the screenshot, the largest part, and the answer says so
// (dropped: ['shot']). On success the answer carries url: where it landed in Pocket.
async function postPage(path, body) {
  const pocket = await getPocket();
  if (!pocket) return NOT_PAIRED;
  if (!(await hasAccess(pocket))) return NO_ACCESS;
  const timeout = body.page?.text || body.page?.shot ? SEND_TIMEOUT : TIMEOUT;
  let result = await call(pocket, path, { method: 'POST', body, timeout });
  if (!result.ok && result.reason === 'too_big' && body.page?.shot) {
    const { shot, ...page } = body.page;
    result = await call(pocket, path, { method: 'POST', body: { ...body, page }, timeout });
    if (result.ok) result.dropped = ['shot'];
  }
  if (result.ok) {
    result.url = pocketUrl(pocket.base, result.data.path);
    // The status is read fresh after a send (the badge follows).
    await chrome.storage.session?.remove(CACHE_KEY).catch(() => {});
  }
  return result;
}

// payload: { kind: 'start' | 'task', note?, page?: { title, url, selection?, text?, textCut?, shot? } }
// The answer's data.carried says what of the page Pocket kept: { text, shot }.
export const sendToPocket = payload => postPage('/api/bridge/send', payload);

// The page goes into the message box of conversation `session` in Pocket, as files; you press send there.
export function attachToConversation(session, page) {
  if (!SESSION_RE.test(String(session || ''))) return Promise.resolve({ ok: false, reason: 'refused', message: 'Choose a conversation to attach to.' });
  return postPage('/api/bridge/attach', { session, page });
}

// The title of a conversation, to show beside Attach and Give control. A 404 means Pocket has no such conversation.
export async function conversationTitle(session) {
  const pocket = await getPocket();
  if (!pocket) return NOT_PAIRED;
  if (!SESSION_RE.test(String(session || ''))) return { ok: false, reason: 'refused', message: 'No conversation.' };
  if (!(await hasAccess(pocket))) return NO_ACCESS;
  return call(pocket, '/api/bridge/conversation/' + encodeURIComponent(session));
}

// ---- Pocket's tabs ----
// Reading a tab's address needs a permission for its site; this extension has one for your Pocket only, so the
// query sees Pocket's tabs and no others.

async function pocketTabs(base) {
  const tabs = await chrome.tabs.query({ url: cleanBase(base).pattern });
  return tabs.filter(t => originOf(t.url) === base);
}

// Open a place in Pocket where Pocket already is: the installed app's window if it is open, else the Pocket tab
// used last, which is taken to `url` (a hash change, so Pocket is not reloaded) and brought forward. `stay` brings
// it forward without moving it. With no Pocket tab open, a new tab opens (beside the tab `beside`, when given).
export async function openInPocket(base, url, { beside, stay = false } = {}) {
  try {
    const tabs = await pocketTabs(base);
    if (tabs.length) {
      // windows.get and getAll leave app windows out unless asked for them.
      const wins = await chrome.windows.getAll({ windowTypes: ['normal', 'popup', 'app'] }).catch(() => []);
      const tab = pickPocketTab(tabs, Object.fromEntries(wins.map(w => [w.id, w.type])), base);
      // Asking for the address the tab already shows would reload it.
      await chrome.tabs.update(tab.id, { active: true, ...(stay || tab.url === url ? {} : { url }) });
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      return { reused: true, tabId: tab.id };
    }
  } catch {}
  await chrome.tabs.create({ url, ...(beside ? { index: beside.index + 1, windowId: beside.windowId } : {}) });
  return { reused: false };
}

// The conversation open in Pocket (the Pocket tab showing #/chat/<id> that was used last): { tabId, windowId,
// session } or null.
export async function openConversation(base) {
  let tabs;
  try { tabs = await pocketTabs(base); } catch { return null; }
  const open = tabs.map(t => ({ t, session: chatIdOf(t.url, base) })).filter(x => x.session)
    .sort((a, b) => (b.t.lastAccessed || 0) - (a.t.lastAccessed || 0))[0];
  return open ? { tabId: open.t.id, windowId: open.t.windowId, session: open.session, at: open.t.lastAccessed || 0 } : null;
}

// ---- the conversation Attach and Give control go to ----
// The one used last: the conversation open in a Pocket tab of this Chrome, or the one chosen in the popup (or attached
// to from the shortcut) since then, whichever is newer. The choice is kept for the browser session only.
export const TARGET_KEY = 'pocketTarget'; // session: { session, title, at }
export async function getTarget() {
  const v = (await chrome.storage.session?.get(TARGET_KEY).catch(() => ({})))?.[TARGET_KEY];
  return v && SESSION_RE.test(String(v.session || '')) ? v : null;
}
export const setTarget = ({ session, title }, now = Date.now()) =>
  Promise.resolve(chrome.storage.session?.set({ [TARGET_KEY]: { session, title: String(title || '').slice(0, 120), at: now } })).catch(() => {});

// Which of the two comes first: the open conversation, unless one was chosen after that Pocket tab was last used.
export const targetOrder = (open, chosen) => (chosen && (!open || chosen.at > (open.at || 0)) ? [chosen, open] : [open, chosen]).filter(Boolean);

// { session, title, tabId?, windowId? } (the tab, when a Pocket tab here shows it); null when there is none;
// undefined when Pocket could not say (the status above names the trouble).
export const targetConversation = async base => { const found = await findTarget(base); return found.problem ? undefined : found.target; };
// The same, keeping the trouble: { target } (null when there is none) or { problem } (Pocket's answer, with its words).
// target.noControl: why this conversation can't be given control of Chrome (its engine has no pocket-chrome), in Pocket's words.
export async function findTarget(base) {
  const [open, chosen] = await Promise.all([openConversation(base), getTarget()]);
  for (const c of targetOrder(open, chosen)) {
    const res = await conversationTitle(c.session);
    if (res.ok) return { target: { session: c.session, title: String(res.data.title || 'Untitled conversation'), ...noControlOf(res.data), ...(open && open.session === c.session ? { tabId: open.tabId, windowId: open.windowId } : {}) } };
    if (res.reason !== 'no_conversation') return { problem: res };
  }
  return { target: null };
}
export const noControlOf = c => (typeof c?.noControl === 'string' && c.noControl.trim() ? { noControl: c.noControl.trim().slice(0, 200) } : {});

// Pocket Code lists its conversations for the popup since 1.142.0. An older one still takes Attach and Give control for
// the conversation open in a Pocket tab.
export const LIST_SINCE = '1.142.0';
// Is `version` (Pocket's, from its status) older than `min`? One that cannot be read is not called old.
export function olderThan(version, min) {
  const parts = v => (/^\d+\.\d+\.\d+(?:$|[^\d.])/.test(String(v ?? '')) ? String(v).split('.').slice(0, 3).map(n => parseInt(n, 10)) : null);
  const a = parts(version), b = parts(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

// The newest few conversations in Pocket, for the popup's list: data.conversations = [{ session, title, running }].
export async function recentConversations() {
  const pocket = await getPocket();
  if (!pocket) return NOT_PAIRED;
  if (!(await hasAccess(pocket))) return NO_ACCESS;
  return call(pocket, '/api/bridge/conversations');
}
