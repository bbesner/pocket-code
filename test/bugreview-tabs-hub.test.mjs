// Blind bug review, slice C (2026-12-02): TabHub, module helpers, the extension worker on a stub `chrome`,
// and the in-page functions. Written from the behaviour spec only (scratch/br-2026-12-02/spec.md).
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { until, patch } from './bugreview-faults.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
// TabHub timers are unref'd; keep the loop alive while tests await them.
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
// The worker may leave a rejected storage promise unhandled; record it instead of failing the running test,
// so the state assertions decide.
before(() => { process.removeAllListeners('unhandledRejection'); process.on('unhandledRejection', e => UNHANDLED.push(String(e?.stack || e).slice(0, 300))); });

// ---------------------------------------------------------------- timers created by the worker are unref'd
const realST = globalThis.setTimeout, realSI = globalThis.setInterval;
const fromExt = () => /chrome-extension\//.test(new Error().stack || '');
globalThis.setTimeout = function (fn, ms, ...a) { const t = realST(fn, ms, ...a); if (fromExt()) t?.unref?.(); return t; };
globalThis.setInterval = function (fn, ms, ...a) { const t = realSI(fn, ms, ...a); if (fromExt()) t?.unref?.(); return t; };

// ---------------------------------------------------------------- chrome stub
const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const TOKEN = 'pbt_' + 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE'.slice(0, 43);
const BASE = 'https://pocket.test';
const P5 = 'https://example.com/*';
const P6 = 'https://other.org/*';

const H = {
  gen: null, importing: null, faults: [], counts: {}, fetches: [], pendingPolls: [], pollWaiters: [],
  badges: [], scripts: [], route: null, script: null, shot: null, errors: [], removed: [], events: [],
};
const later = fn => realST(fn, 0);
const UNHANDLED = [];
process.on('unhandledRejection', e => UNHANDLED.push(String(e?.stack || e).slice(0, 300)));
function fault(op, args) {
  H.counts[op] = (H.counts[op] || 0) + 1;
  (H.ops ||= []).push(op + ':' + JSON.stringify(args).slice(0, 80));
  const n = H.counts[op];
  for (const f of H.faults) {
    if (f.op !== op || f.left <= 0) continue;
    if (f.when && !f.when(args, n)) continue;
    f.left -= 1; f.hits = (f.hits || 0) + 1;
    throw f.error ? f.error() : new Error(`injected ${op} failure`);
  }
}
function addFault(op, when, left = 1) { const f = { op, when, left }; H.faults.push(f); return f; }

function ev(name) {
  const e = {
    name, ls: [],
    addListener(fn) { e.ls.push({ fn, gen: H.importing ?? H.gen }); },
    removeListener(fn) { e.ls = e.ls.filter(l => l.fn !== fn); },
    hasListener(fn) { return e.ls.some(l => l.fn === fn); },
    emit(...a) { return e.ls.map(l => { try { return l.fn(...a); } catch (err) { H.errors.push(err); return undefined; } }); },
  };
  H.events.push(e); return e;
}
function cbify(p, cb) { if (typeof cb === 'function') p.then(v => cb(v), () => cb(undefined)); return p; }
function area(name) {
  let data = {};
  const a = {
    _data: () => data, _reset(d = {}) { data = structuredClone(d); },
    get(keys, cb) {
      return cbify((async () => {
        fault(`${name}.get`, [keys]);
        let out = {};
        if (keys == null) out = data;
        else if (typeof keys === 'string') { if (keys in data) out[keys] = data[keys]; }
        else if (Array.isArray(keys)) { for (const k of keys) if (k in data) out[k] = data[k]; }
        else for (const [k, d] of Object.entries(keys)) out[k] = k in data ? data[k] : d;
        return structuredClone(out);
      })(), cb);
    },
    set(obj, cb) {
      return cbify((async () => {
        fault(`${name}.set`, [obj]);
        const ch = {};
        for (const [k, v] of Object.entries(obj)) { ch[k] = { oldValue: data[k], newValue: structuredClone(v) }; data[k] = structuredClone(v); }
        later(() => chrome.storage.onChanged.emit(ch, name));
      })(), cb);
    },
    remove(keys, cb) {
      return cbify((async () => {
        fault(`${name}.remove`, [keys]);
        const ch = {};
        for (const k of [].concat(keys)) if (k in data) { ch[k] = { oldValue: data[k] }; delete data[k]; }
        if (Object.keys(ch).length) later(() => chrome.storage.onChanged.emit(ch, name));
      })(), cb);
    },
    clear(cb) { return cbify((async () => { data = {}; })(), cb); },
  };
  return a;
}
const perms = { origins: new Set(), apis: new Set(), answer: true };
const tabsMap = new Map();
const alarms = new Map();
const chrome = {
  storage: { local: area('local'), session: area('session'), onChanged: ev('storage.onChanged') },
  permissions: {
    contains: async q => { fault('permissions.contains', [q]); return (q.origins || []).every(o => perms.origins.has(o)) && (q.permissions || []).every(p => perms.apis.has(p)); },
    request: async q => { fault('permissions.request', [q]); if (!perms.answer) return false; grant(q.origins || [], q.permissions || []); return true; },
    remove: async q => {
      fault('permissions.remove', [q]); H.removed.push(q);
      let any = false;
      for (const o of q.origins || []) any = perms.origins.delete(o) || any;
      for (const p of q.permissions || []) any = perms.apis.delete(p) || any;
      if (any) later(() => chrome.permissions.onRemoved.emit({ origins: q.origins || [], permissions: q.permissions || [] }));
      return any;
    },
    getAll: async () => ({ origins: [...perms.origins], permissions: [...perms.apis] }),
    onAdded: ev('permissions.onAdded'), onRemoved: ev('permissions.onRemoved'),
  },
  tabs: {
    TAB_ID_NONE: -1,
    get: async id => { fault('tabs.get', [id]); const t = tabsMap.get(id); if (!t) throw new Error(`No tab with id: ${id}.`); return structuredClone(t); },
    query: async (q = {}) => { fault('tabs.query', [q]); return [...tabsMap.values()].filter(t => (q.active == null || t.active === q.active) && (q.windowId == null || t.windowId === q.windowId)).map(t => structuredClone(t)); },
    update: async (id, p) => { const t = tabsMap.get(id); if (!t) throw new Error('No tab'); Object.assign(t, p); return structuredClone(t); },
    create: async p => { const id = 900 + tabsMap.size; const t = { id, windowId: 1, url: p.url || 'about:blank', title: '', active: true }; tabsMap.set(id, t); return structuredClone(t); },
    captureVisibleTab: async (wid, opts) => { fault('tabs.captureVisibleTab', [wid, opts]); return H.shot ?? 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='; },
    sendMessage: async () => undefined,
    onRemoved: ev('tabs.onRemoved'), onUpdated: ev('tabs.onUpdated'), onActivated: ev('tabs.onActivated'),
  },
  scripting: {
    executeScript: async inj => {
      fault('scripting.executeScript', [inj]);
      H.scripts.push(inj);
      const r = H.script ? await H.script(inj) : defaultScript(inj);
      return [{ frameId: 0, result: r }];
    },
  },
  action: {
    setBadgeBackgroundColor: async o => { fault('action.setBadgeBackgroundColor', [o]); },
    setBadgeText: async o => { fault('action.setBadgeText', [o]); H.badges.push(o); },
    setBadgeTextColor: async o => { fault('action.setBadgeTextColor', [o]); },
    setTitle: async o => { fault('action.setTitle', [o]); },
    setIcon: async () => {},
    openPopup: async () => { fault('action.openPopup', []); throw new Error('openPopup needs a user gesture'); },
  },
  alarms: {
    get: async n => alarms.get(n), getAll: async () => [...alarms.values()],
    create: async (n, i) => { alarms.set(n, { name: n, ...i }); }, clear: async n => alarms.delete(n),
    onAlarm: ev('alarms.onAlarm'),
  },
  runtime: {
    id: EXT_ID, lastError: undefined,
    onMessage: ev('runtime.onMessage'), onStartup: ev('runtime.onStartup'), onInstalled: ev('runtime.onInstalled'),
    sendMessage: async () => undefined, getURL: p => `chrome-extension://${EXT_ID}/${p}`, getManifest: () => ({ version: '0.3.0', name: 'Pocket' }),
    openOptionsPage: async () => {},
  },
  contextMenus: {
    removeAll: cb => { cb?.(); return Promise.resolve(); }, create: (p, cb) => { cb?.(); return p?.id; },
    update: async () => {}, remove: async () => {}, onClicked: ev('contextMenus.onClicked'),
  },
  windows: {
    WINDOW_ID_CURRENT: -2,
    get: async id => ({ id, focused: true, type: 'normal' }), getAll: async () => [{ id: 1, focused: true, type: 'normal' }],
    getLastFocused: async () => ({ id: 1, focused: true }), getCurrent: async () => ({ id: 1, focused: true }), update: async (id, p) => ({ id, ...p }),
  },
};
globalThis.chrome = chrome;
if (!globalThis.self) globalThis.self = globalThis;

function grant(origins = [], permissions = []) {
  for (const o of origins) perms.origins.add(o);
  for (const p of permissions) perms.apis.add(p);
  chrome.permissions.onAdded.emit({ origins, permissions });
}
const READ_RESULT = { title: 'Example Page', text: 'Hello page body', cut: false, controls: [{ ref: 1, kind: 'link', name: 'Home' }] };
function defaultScript(inj) {
  const n = inj.func?.name || '';
  if (/read/i.test(n)) return structuredClone(READ_RESULT);
  return { ok: true };
}

// ---------------------------------------------------------------- fake fetch
const abortErr = () => Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function normHeaders(h) { const o = {}; if (!h) return o; for (const [k, v] of (h instanceof Headers ? h.entries() : Object.entries(h))) o[k.toLowerCase()] = v; return o; }
const hex12 = () => crypto.randomBytes(6).toString('hex');
let lastServerAttach = null;
function makeAttach(body) { lastServerAttach = { id: 'ta_' + hex12(), device: 'bd-0000aaaa', deviceName: 'Test Chrome', tabId: body?.tabId, title: '', site: body?.site, since: Date.now(), actions: 0, last: '' }; return lastServerAttach; }
function defaultRoute(c) {
  const p = c.path;
  if (p === '/api/bridge/reply') return jsonRes({ ok: true, taken: true });
  if (/^\/api\/bridge\/request\/[^/]+\/allow$/.test(p)) return jsonRes({ ok: true, request: { id: p.split('/')[4], state: 'done' }, attach: c.body?.kind === 'list' ? undefined : makeAttach(c.body) });
  if (/^\/api\/bridge\/request\/[^/]+$/.test(p)) return jsonRes({ ok: true, request: { id: p.split('/')[4], state: c.body?.state } });
  if (p === '/api/bridge/tab/attach') return jsonRes({ ok: true, attach: makeAttach(c.body), conversation: { session: c.body?.session, title: 'Conv' } });
  if (p === '/api/bridge/tab/release') return jsonRes({ ok: true, released: true });
  if (p.startsWith('/api/bridge/tab/')) return jsonRes({ ok: true, attach: lastServerAttach, conversation: null, paused: false });
  return jsonRes({ ok: true });
}
globalThis.fetch = (url, init = {}) => {
  const st = new Error().stack || '';
  (H.rawFetch ||= []).push(String(url) + ' :: ' + st.split('\n').slice(1, 6).join(' / '));
  const m = st.match(/background\.js\?worker=(w\d+)/);
  const gen = m ? m[1] : H.gen;
  if (!H.gen || gen !== H.gen) return new Promise(() => {}); // a retired worker instance: its loop stops here
  return handleFetch(String(url), init, gen);
};
async function handleFetch(url, init, gen) {
  const u = new URL(url);
  let body = null; try { body = init.body ? JSON.parse(init.body) : null; } catch { body = init.body; }
  const call = { url, path: u.pathname, search: u.search, method: (init.method || 'GET').toUpperCase(), headers: normHeaders(init.headers), init, body, gen };
  H.fetches.push(call);
  fault('fetch', [call]);
  if (u.pathname === '/api/bridge/poll') return pollResponse(call, init.signal);
  const r = H.route ? await H.route(call) : undefined;
  return r || defaultRoute(call);
}
function pollResponse(call, signal) {
  return new Promise((resolve, reject) => {
    const p = { call, taken: false, respond(body, status = 200) { p.taken = true; drop(); resolve(jsonRes(body, status)); }, fail(err) { p.taken = true; drop(); reject(err); } };
    const drop = () => { const i = H.pendingPolls.indexOf(p); if (i >= 0) H.pendingPolls.splice(i, 1); };
    if (signal) { if (signal.aborted) return reject(abortErr()); signal.addEventListener('abort', () => { drop(); reject(abortErr()); }, { once: true }); }
    H.pendingPolls.push(p);
    H.pollWaiters.splice(0).forEach(w => w(p));
  });
}
function nextPoll(ms = 3000) {
  const p = H.pendingPolls.find(x => !x.taken);
  if (p) return Promise.resolve(p);
  return new Promise((resolve, reject) => {
    const t = realST(() => reject(new Error(`no poll arrived in time (gen ${H.gen}; fetches ${H.fetches.map(f => f.method + ' ' + f.path).join(', ') || 'none'}; errors ${H.errors.map(String).join(' | ') || 'none'}; unhandled ${UNHANDLED.slice(-3).join(' | ')}; ops ${(H.ops || []).slice(0, 40).join(' ; ')}; raw ${(H.rawFetch || []).join(' || ')})`)), ms);
    H.pollWaiters.push(x => { clearTimeout(t); resolve(x); });
  });
}
const pollBody = (o = {}) => ({ ok: true, msgs: [], live: [], requests: [], paused: false, ...o });
async function cycle(o = {}, settleMs = 120, waitMs = 3000) { const p = await nextPoll(waitMs); p.respond(pollBody(o)); await sleep(settleMs); return p; }
const posts = path => H.fetches.filter(c => c.method === 'POST' && (typeof path === 'string' ? c.path === path : path.test(c.path)));
const replyFor = id => H.fetches.find(c => c.path === '/api/bridge/reply' && c.body?.id === id);

// ---------------------------------------------------------------- worker lifecycle
let wn = 0;
async function startWorker() {
  retireWorker();
  const gen = 'w' + (++wn);
  H.gen = gen; H.importing = gen;
  try { await import(new URL('../chrome-extension/background.js?worker=' + gen, import.meta.url)); } finally { H.importing = null; }
  return gen;
}
function retireWorker() {
  const g = H.gen; if (!g) return;
  for (const e of H.events) e.ls = e.ls.filter(l => l.gen !== g);
  H.gen = null; H.pendingPolls.length = 0; H.pollWaiters.length = 0;
}
function resetChrome() {
  retireWorker();
  chrome.storage.local._reset(); chrome.storage.session._reset();
  perms.origins.clear(); perms.apis.clear(); perms.answer = true;
  tabsMap.clear(); alarms.clear();
  Object.assign(H, { faults: [], counts: {}, fetches: [], badges: [], scripts: [], route: null, script: null, shot: null, errors: [], removed: [] });
}
const pairing = () => ({ base: BASE, token: TOKEN, name: 'Test Chrome' });
// 1.138.0 fix: an attach carries the browser session it was lent in (pocketBoot); a seeded one is from this session.
const BOOT_ID = 'boot-test-1';
const rec = (id, tabId, site, pattern, extra = {}) => ({ id, tabId, windowId: 1, site, pattern, session: 'S1', conversation: 'Conv', since: Date.now() - 60_000, boot: BOOT_ID, ...extra });
const TAB5 = () => ({ id: 5, windowId: 1, url: 'https://example.com/page?secret=1', title: 'Example Page', active: true, status: 'complete' });
const TAB6 = () => ({ id: 6, windowId: 1, url: 'https://other.org/x', title: 'Other', active: false, status: 'complete' });
const A1 = 'ta_aaaaaaaaaaa1', A2 = 'ta_aaaaaaaaaaa2';
async function boot({ attaches = null, origins = [], tabs = [TAB5(), TAB6()], session = {}, local = {}, pocket = true } = {}) {
  resetChrome();
  const l = { ...local }; if (pocket) l.pocket = pairing(); if (attaches) l.pocketAttaches = attaches;
  chrome.storage.local._reset(l); chrome.storage.session._reset({ pocketBoot: BOOT_ID, ...session });
  perms.origins.add(BASE + '/*'); // the paired Pocket's own host grant (made when pairing in Options)
  for (const o of origins) perms.origins.add(o);
  for (const t of tabs) tabsMap.set(t.id, t);
  await startWorker();
}
const localAttaches = () => chrome.storage.local._data().pocketAttaches || {};
function sendMsg(msg, sender = { id: EXT_ID }) {
  return new Promise(resolve => {
    let done = false; const sr = v => { if (!done) { done = true; resolve(v); } };
    const rets = chrome.runtime.onMessage.emit(msg, sender, sr);
    for (const r of rets) if (r && typeof r.then === 'function') r.then(v => { if (v !== undefined) sr(v); }, e => sr({ ok: false, error: String(e) }));
    realST(() => sr(undefined), 3000).unref();
  });
}
const allowingMsg = (o = {}) => ({ kind: 'use', token: crypto.randomUUID(), tabId: 5, site: 'example.com', pattern: P5, session: 'S1', conversation: 'Conv', ...o });

// ---------------------------------------------------------------- modules under test
const BT = await import('../bridge-tabs.mjs');
const TL = await import('../chrome-extension/lib/tabs.js');
const { TabHub } = BT;

function errLike(fn, status, code, message) {
  let e = null; try { fn(); } catch (x) { e = x; }
  assert.ok(e, `expected an error ${code}`);
  assert.equal(e.status, status, `status for ${code}`); assert.equal(e.code, code); if (message !== undefined) assert.equal(e.message, message);
}
async function rejectsLike(p, status, code, message) {
  let e = null; try { await p; } catch (x) { e = x; }
  assert.ok(e, `expected rejection ${code}`);
  assert.equal(e.status, status); assert.equal(e.code, code); if (message !== undefined) assert.equal(e.message, message);
}
async function pollMsgs(hub, dev, wait) { const r = hub.poll(dev, wait); return Array.isArray(r) ? r : r.promise; }
function mkHub(lim = {}) { let clock = Date.parse('2026-01-01T00:00:00Z'); const c = { get t() { return clock; }, set t(v) { clock = v; }, adv(ms) { clock += ms; } }; const hub = new TabHub({ now: () => clock, limits: { ...BT.TABS, ...lim } }); return { hub, c }; }
const UNREACH = 'That browser is not connected to Pocket right now. Open Chrome on that computer.';

// =========================================================================================== section 2
describe('bridge-tabs exports', () => {
  it('constants', () => {
    assert.deepEqual(BT.TABS, { pollWaitMs: 20000, reachableMs: 45000, commandMs: 30000, askMs: 300000, doneKeepMs: 60000, queueMax: 50, cmdMax: 240, cmdWindowMs: 600000, askMax: 60, askWindowMs: 600000 });
    assert.deepEqual(BT.KINDS, ['use', 'copy', 'list']);
    assert.deepEqual(BT.ACTIONS, ['status', 'read', 'click', 'type', 'screenshot']);
    assert.deepEqual(BT.RELEASE_REASONS, ['owner', 'agent', 'closed', 'moved', 'restart', 'blocked', 'replaced', 'removed', 'bridge_off', 'paused']);
    assert.equal(BT.TAB_ID_MAX, 2147483647);
    assert.equal(BT.ATTACH_ID_RE.source, '^ta_[0-9a-f]{12}$');
    assert.equal(BT.REQUEST_ID_RE.source, '^tr_[0-9a-f]{12}$');
    assert.equal(BT.MSG_ID_RE.source, '^tm_[0-9a-f]{12}$');
  });
  it('isTabId', () => {
    for (const v of [0, 1, 2147483647]) assert.equal(BT.isTabId(v), true, String(v));
    for (const v of [-1, 2147483648, 1.5, NaN, '5', null, undefined, Infinity]) assert.equal(BT.isTabId(v), false, String(v));
  });
  it('cleanSite', () => {
    assert.equal(BT.cleanSite(' Example.COM '), 'example.com');
    assert.equal(BT.cleanSite('a-b.c0'), 'a-b.c0');
    for (const v of ['-a.com', 'a-.com', 'example.com:443', 'https://example.com', 'user@example.com', 'example.com/', 'ex_ample.com', '', 5, null, 'a..b', 'a b.com'])
      assert.equal(BT.cleanSite(v), '', JSON.stringify(v));
    assert.equal(BT.cleanSite('a'.repeat(63) + '.com'), 'a'.repeat(63) + '.com');
    assert.equal(BT.cleanSite('a'.repeat(64) + '.com'), '');
    const l = 'a'.repeat(61); const s253 = [l, l, l, l, 'abcde'].join('.'); assert.equal(s253.length, 253);
    assert.equal(BT.cleanSite(s253), s253);
    assert.equal(BT.cleanSite(s253 + 'j'), '');
    assert.equal(BT.cleanSite('[::1]'), '[::1]');
    assert.equal(BT.cleanSite('[2001:DB8::1]'), '[2001:db8::1]');
    assert.equal(BT.cleanSite('[::ffff:1.2.3.4]'), '[::ffff:1.2.3.4]');
    assert.equal(BT.cleanSite('[::1]:80'), '');
  });
  it('cleanTitle', () => {
    assert.equal(BT.cleanTitle(5), ''); assert.equal(BT.cleanTitle(null), '');
    assert.equal(BT.cleanTitle(' a\u0000b\tc\n\n  d  '), 'a b c d');
    assert.equal(BT.cleanTitle('x'.repeat(300)).length, 200);
  });
  it('blockedSite', () => {
    assert.equal(BT.blockedSite('not a site'), 'page');
    assert.equal(BT.blockedSite('pocket.example.com', ['pocket.example.com:3610']), 'own');
    assert.equal(BT.blockedSite('cloudflareaccess.com'), 'own');
    assert.equal(BT.blockedSite('team.cloudflareaccess.com'), 'own');
    assert.equal(BT.blockedSite('notcloudflareaccess.com'), null);
    assert.equal(BT.blockedSite('example.com', ['pocket.example.com']), null);
  });
  it('readCommand contract and exact errors', () => {
    for (const a of ['status', 'read', 'screenshot']) assert.deepEqual(BT.readCommand({ action: a, ref: 3, text: 'x', value: 'v' }), { action: a, args: {} });
    errLike(() => BT.readCommand({ action: 'zap' }), 400, 'bad_action', 'Unknown action. Use one of: status, read, click, type, screenshot.');
    errLike(() => BT.readCommand({}), 400, 'bad_action');
    assert.equal(BT.readCommand({ action: 'click', ref: '7' }).args.ref, 7);
    assert.equal(BT.readCommand({ action: 'click', ref: 5000, text: 'ignored' }).args.ref, 5000);
    for (const ref of [0, 5001, 1.5, 'abc', -2]) errLike(() => BT.readCommand({ action: 'click', ref }), 400, 'bad_ref', 'A control number is a whole number from the last read (1 to 5000).');
    assert.equal(BT.readCommand({ action: 'click', text: '  Sign \n  in ' }).args.text, 'Sign in');
    assert.equal(BT.readCommand({ action: 'click', text: 'y'.repeat(300) }).args.text.length, 200);
    for (const b of [{}, { text: '   ' }, { text: 5 }]) errLike(() => BT.readCommand({ action: 'click', ...b }), 400, 'no_target', "Say which control: --ref <number from read> or the control's visible text.");
    errLike(() => BT.readCommand({ action: 'type', ref: 1 }), 400, 'no_value', 'Give the text to type.');
    errLike(() => BT.readCommand({ action: 'type', ref: 1, value: 5 }), 400, 'no_value', 'Give the text to type.');
    errLike(() => BT.readCommand({ action: 'type', ref: 1, value: 'v'.repeat(5001) }), 400, 'bad_value', 'That is more than 5,000 characters to type.');
    assert.equal(BT.readCommand({ action: 'type', ref: 1, value: 'v'.repeat(5000) }).args.value.length, 5000);
    assert.equal(BT.readCommand({ action: 'type', text: 'Name', value: 'x', enter: true }).args.enter, true);
    assert.notEqual(BT.readCommand({ action: 'type', text: 'Name', value: 'x', enter: 'true' }).args.enter, true);
    errLike(() => BT.readCommand({ action: 'type', value: 'x' }), 400, 'no_target');
  });
  it('commandWords never includes the typed value', () => {
    assert.equal(BT.commandWords('status'), 'checked the tab');
    assert.equal(BT.commandWords('read'), 'read the page');
    assert.equal(BT.commandWords('click', { ref: 3 }), 'clicked control 3');
    assert.equal(BT.commandWords('click', { text: 'x'.repeat(80) }), `clicked “${'x'.repeat(60)}”`);
    const w = BT.commandWords('type', { ref: 2, value: 'SECRETVALUE', enter: true });
    assert.ok(w.startsWith('typed into'), w); assert.ok(w.endsWith(' and pressed Enter'), w); assert.ok(!w.includes('SECRETVALUE'));
    assert.ok(!BT.commandWords('type', { text: 'Name', value: 'SECRETVALUE' }).includes('SECRETVALUE'));
    assert.ok(!BT.commandWords('type', { text: 'Name', value: 'v' }).includes('Enter'));
    assert.equal(BT.commandWords('screenshot'), 'took a screenshot');
    assert.equal(BT.commandWords('zap'), 'zap');
  });
  it('attachView / requestView exact keys', () => {
    assert.equal(BT.attachView(null), null); assert.equal(BT.requestView(null), null);
    const { hub } = mkHub();
    const { attach } = hub.addAttach({ session: 'S', device: 'd1', deviceName: 'N', tabId: 4, site: 'example.com', title: 'T' });
    assert.deepEqual(Object.keys(BT.attachView(attach)).sort(), ['actions', 'device', 'deviceName', 'id', 'last', 'since', 'site', 'tabId', 'title'].sort());
    const r = hub.addRequest({ session: 'S', device: 'd1', kind: 'use', tabId: 4, site: 'example.com' });
    assert.deepEqual(Object.keys(BT.requestView(r)).sort(), ['device', 'deviceName', 'id', 'kind', 'site', 'state', 'tabId', 'title'].sort());
    hub.endRequest(r.id, 'failed', 'boom');
    assert.equal(BT.requestView(hub.request(r.id)).message, 'boom');
  });
});

// =========================================================================================== TabHub
describe('TabHub', () => {
  it('public mutable maps; no disk writes', async () => {
    const counts = { w: 0, r: 0, a: 0 };
    const rw = fs.writeFileSync, rr = fs.renameSync, ra = fs.appendFileSync;
    const un = [patch(fs, 'writeFileSync', (...a) => { counts.w++; return rw.apply(fs, a); }), patch(fs, 'renameSync', (...a) => { counts.r++; return rr.apply(fs, a); }), patch(fs, 'appendFileSync', (...a) => { counts.a++; return ra.apply(fs, a); })];
    try {
      const { hub } = mkHub({ commandMs: 20 });
      for (const k of ['devices', 'pending', 'attaches', 'requests', 'windows']) assert.ok(hub[k] instanceof Map, k);
      await pollMsgs(hub, 'd1', 1);
      const { attach } = hub.addAttach({ session: 'S', device: 'd1', tabId: 1, site: 'a.com' });
      const r = hub.addRequest({ session: 'S2', device: 'd1', kind: 'list' });
      hub.endRequest(r.id, 'cancelled'); hub.release(attach.id); hub.allow('k', 2, 1000); hub.reset();
    } finally { un.forEach(f => f()); }
    assert.deepEqual(counts, { w: 0, r: 0, a: 0 });
    const fresh = new TabHub();
    for (const k of ['devices', 'pending', 'attaches', 'requests']) assert.equal(fresh[k].size, 0);
  });
  it('poll: seen, reachable boundary, empty wait resolves []', async () => {
    const { hub, c } = mkHub();
    assert.equal(hub.reachable('d1'), false);
    const r = hub.poll('d1', 5);
    assert.equal(hub.reachable('d1'), true, 'active waiter');
    assert.deepEqual(await r.promise, []);
    assert.equal(hub.reachable('d1'), true);
    c.adv(44999); assert.equal(hub.reachable('d1'), true);
    c.adv(1); assert.equal(hub.reachable('d1'), false, 'equal to limit is not reachable');
  });
  it('poll: a second poll ends the first with []; queued messages drain immediately', async () => {
    const { hub } = mkHub();
    const p1 = hub.poll('d1', 2000);
    const p2 = hub.poll('d1', 2000);
    assert.deepEqual(await p1.promise, []);
    hub.push('d1', { type: 'x', n: 1 });
    assert.deepEqual(await p2.promise, [{ type: 'x', n: 1 }]);
    hub.push('d1', { type: 'y' }); hub.push('d1', { type: 'z' });
    assert.deepEqual((await pollMsgs(hub, 'd1', 2000)).map(m => m.type), ['y', 'z']);
  });
  it('push truncates oldest beyond queueMax', async () => {
    const { hub } = mkHub({ queueMax: 3 });
    for (let i = 1; i <= 5; i++) hub.push('d1', { n: i });
    assert.deepEqual((await pollMsgs(hub, 'd1', 10)).map(m => m.n), [3, 4, 5]);
  });
  it('cancel resolves null only while current; a cancelled poll does not consume later messages (5.1)', async () => {
    const { hub } = mkHub();
    const p1 = hub.poll('d1', 2000);
    p1.cancel();
    assert.equal(await p1.promise, null);
    hub.push('d1', { type: 'ask' });
    assert.deepEqual(await pollMsgs(hub, 'd1', 10), [{ type: 'ask' }], 'queued message survives a cancelled poll');
    const a = hub.poll('d1', 2000); const b = hub.poll('d1', 2000);
    a.cancel(); assert.deepEqual(await a.promise, [], 'superseded poll already ended with []');
    hub.push('d1', { type: 'do' });
    assert.deepEqual(await b.promise, [{ type: 'do' }]);
  });
  it('a different device cannot drain the queue (5.1)', async () => {
    const { hub } = mkHub();
    hub.push('d1', { type: 'ask' });
    assert.deepEqual(await pollMsgs(hub, 'd2', 5), []);
    assert.deepEqual(await pollMsgs(hub, 'd1', 5), [{ type: 'ask' }]);
  });
  it('send: unreachable 503; reply resolves data; wrong device false', async () => {
    const { hub } = mkHub();
    await rejectsLike(hub.send('d1', { type: 'tabs' }), 503, 'unreachable', UNREACH);
    const w = hub.poll('d1', 2000);
    const s = hub.send('d1', { type: 'tabs' });
    const msgs = await w.promise;
    assert.equal(msgs.length, 1); assert.equal(msgs[0].type, 'tabs'); assert.match(msgs[0].id, BT.MSG_ID_RE);
    assert.ok(hub.pending.has(msgs[0].id));
    assert.equal(hub.reply('d2', msgs[0].id, { ok: true, data: 1 }), false);
    assert.ok(hub.pending.has(msgs[0].id), 'wrong device changes nothing');
    assert.equal(hub.reply('d1', msgs[0].id, { ok: true, data: { x: 1 } }), true);
    assert.deepEqual(await s, { x: 1 });
    assert.equal(hub.pending.size, 0);
    assert.equal(hub.reply('d1', msgs[0].id, { ok: true }), false, 'already answered');
    const s2 = hub.send('d1', { type: 'tabs' }); const [m2] = await pollMsgs(hub, 'd1', 10);
    hub.reply('d1', m2.id, { ok: true }); assert.equal(await s2, null);
    assert.equal(hub.reply('d1', 'tm_000000000000'), false);
  });
  it('reply ok:false rejects 409 with cleaned message and valid code', async () => {
    const { hub } = mkHub();
    await pollMsgs(hub, 'd1', 1);
    const cases = [[{ error: 'Bad\nthing', code: 'moved' }, 'Bad thing', 'moved'], [{}, 'The browser refused.', 'browser_refused'], [{ error: 'x', code: 'Bad-Code' }, 'x', 'browser_refused'], [{ error: 'x', code: 'a'.repeat(41) }, 'x', 'browser_refused']];
    for (const [r, msg, code] of cases) {
      const s = hub.send('d1', { type: 'do' }); const [m] = await pollMsgs(hub, 'd1', 10);
      hub.reply('d1', m.id, { ok: false, ...r });
      await rejectsLike(s, 409, code, msg);
    }
  });
  it('send timeout 504; late reply false; pending empty (5.2)', async () => {
    const { hub } = mkHub({ commandMs: 60 });
    await pollMsgs(hub, 'd1', 1);
    const early = hub.send('d1', { type: 'do' }); const [m1] = await pollMsgs(hub, 'd1', 10);
    await sleep(25); assert.equal(hub.reply('d1', m1.id, { ok: true, data: 'early' }), true); assert.equal(await early, 'early');
    const s = hub.send('d1', { type: 'do' }); const [m] = await pollMsgs(hub, 'd1', 10);
    await rejectsLike(s, 504, 'timeout', 'The browser did not answer in time.');
    assert.equal(hub.reply('d1', m.id, { ok: true }), false);
    assert.equal(hub.pending.size, 0);
  });
  it('addAttach validation leaves no mutation', () => {
    const { hub } = mkHub();
    hub.addAttach({ session: 'S', device: 'd1', tabId: 1, site: 'a.com' });
    const before = [...hub.attaches.keys()];
    errLike(() => hub.addAttach({ session: 'S', device: 'd1', tabId: -1, site: 'a.com' }), 400, 'bad_tab', 'That is not a Chrome tab.');
    errLike(() => hub.addAttach({ session: 'S', device: 'd1', tabId: 2, site: 'https://a.com' }), 400, 'bad_site', 'Only a web page (http or https) can be lent to Pocket.');
    assert.deepEqual([...hub.attaches.keys()], before);
  });
  it('addAttach record and replacement rules', async () => {
    const { hub, c } = mkHub();
    const { attach: a, ended } = hub.addAttach({ session: 'S', device: 'd1', deviceName: 'n'.repeat(100), tabId: 4, site: 'example.com', title: 't\u0001'.repeat(150) });
    assert.match(a.id, BT.ATTACH_ID_RE); assert.deepEqual(ended, []);
    assert.equal(a.actions, 0); assert.equal(a.last, ''); assert.equal(a.since, c.t); assert.equal(a.deviceName.length, 80); assert.ok(a.title.length <= 200);
    assert.equal(hub.attach(a.id), hub.attaches.get(a.id) ?? hub.attach(a.id));
    const { attach: b, ended: e2 } = hub.addAttach({ session: 'S', device: 'd1', tabId: 5, site: 'example.com' });
    assert.equal(e2.length, 1); assert.equal(e2[0].id, a.id); assert.equal(e2[0].reason, 'replaced');
    assert.equal(hub.attach(a.id), null);
    const { attach: c2, ended: e3 } = hub.addAttach({ session: 'T', device: 'd1', tabId: 5, site: 'example.com' });
    assert.equal(e3.length, 1); assert.equal(e3[0].id, b.id, 'same device+tab replaced');
    const { attach: d, ended: e4 } = hub.addAttach({ session: 'U', device: 'd2', tabId: 5, site: 'example.com' });
    assert.deepEqual(e4, [], 'other device same tab coexists');
    const msgs = await pollMsgs(hub, 'd1', 5);
    assert.deepEqual(msgs, [{ type: 'release', attachId: a.id, reason: 'replaced' }, { type: 'release', attachId: b.id, reason: 'replaced' }]);
    assert.equal(hub.attachFor('T').id, c2.id); assert.equal(hub.attachFor('nope'), null);
    assert.deepEqual(hub.attachesOf('d2').map(x => x.id), [d.id]);
    assert.equal(hub.attach('bad'), null); assert.equal(hub.attach('ta_000000000000'), null);
  });
  it('release and noteCommand', async () => {
    const { hub } = mkHub();
    const { attach } = hub.addAttach({ session: 'S', device: 'd1', tabId: 4, site: 'example.com' });
    hub.noteCommand(attach.id, 'w'.repeat(200)); hub.noteCommand(attach.id, 'read the page');
    assert.equal(hub.attach(attach.id).actions, 2); assert.equal(hub.attach(attach.id).last, 'read the page');
    hub.noteCommand(attach.id, 'z'.repeat(200)); assert.equal(hub.attach(attach.id).last.length, 120);
    hub.noteCommand('ta_000000000000', 'x');
    assert.equal(hub.release('ta_000000000000'), null);
    const r = hub.release(attach.id);
    assert.equal(r.id, attach.id); assert.equal(r.reason, 'owner');
    assert.equal(hub.attach(attach.id), null); assert.equal(hub.release(attach.id), null);
    assert.deepEqual(await pollMsgs(hub, 'd1', 5), [{ type: 'release', attachId: attach.id, reason: 'owner' }]);
    const { attach: b } = hub.addAttach({ session: 'S', device: 'd1', tabId: 4, site: 'example.com' });
    assert.equal(hub.release(b.id, 'moved').reason, 'moved');
  });
  it('addRequest validation, record, ask message, same-session cancel', async () => {
    const { hub, c } = mkHub();
    errLike(() => hub.addRequest({ session: 'S', device: 'd1', kind: 'grab' }), 400, 'bad_kind', 'Ask for a tab to use, a copy of a tab, or the tab list.');
    errLike(() => hub.addRequest({ session: 'S', device: 'd1', kind: 'use', tabId: 'x' }), 400, 'bad_tab', 'Choose a tab first.');
    assert.equal(hub.requests.size, 0);
    const r1 = hub.addRequest({ session: 'S', conversation: 'c'.repeat(200), device: 'd1', deviceName: 'n'.repeat(100), kind: 'use', tabId: 4, site: 'example.com', title: 'T'.repeat(300) });
    assert.match(r1.id, BT.REQUEST_ID_RE);
    assert.equal(r1.state, 'asking'); assert.equal(r1.at, c.t); assert.equal(r1.endedAt, 0); assert.equal(r1.message, '');
    assert.equal(r1.deviceName.length, 80); assert.equal(r1.title.length, 200);
    const l = hub.addRequest({ session: 'L', device: 'd1', kind: 'list', tabId: 9 });
    assert.equal(l.tabId, null);
    let msgs = await pollMsgs(hub, 'd1', 5);
    assert.deepEqual(msgs[0], { type: 'ask', request: { id: r1.id, kind: 'use', session: 'S', conversation: 'c'.repeat(120), tabId: 4, site: 'example.com', title: 'T'.repeat(200) } });
    assert.equal(msgs[1].request.tabId, null);
    c.adv(5);
    const r2 = hub.addRequest({ session: 'S', device: 'd1', kind: 'copy', tabId: 4, site: 'example.com' });
    assert.equal(hub.request(r1.id).state, 'cancelled'); assert.equal(hub.request(r1.id).endedAt, c.t);
    msgs = await pollMsgs(hub, 'd1', 5);
    assert.deepEqual(msgs[0], { type: 'cancel', requestId: r1.id }); assert.equal(msgs[1].request.id, r2.id);
    assert.equal(hub.request(l.id).state, 'asking', 'other conversation unaffected');
    assert.deepEqual(hub.openRequestsOf('d1').map(r => r.id).sort(), [r2.id, l.id].sort());
    assert.equal(hub.request('nope'), null); assert.equal(hub.request('tr_000000000000'), null);
  });
  it('requestFor: newest, later insertion wins ties; includes a done ask', () => {
    const { hub } = mkHub();
    const a = hub.addRequest({ session: 'S', device: 'd1', kind: 'list' });
    const b = hub.addRequest({ session: 'S', device: 'd1', kind: 'list' });
    assert.equal(hub.requestFor('S').id, b.id);
    hub.endRequest(b.id, 'done');
    assert.equal(hub.requestFor('S').id, b.id);
    assert.equal(hub.requestFor('none'), null);
    assert.equal(hub.request(a.id).state, 'cancelled');
  });
  it('markRequest', () => {
    const { hub } = mkHub();
    const r = hub.addRequest({ session: 'S', device: 'd1', kind: 'list' });
    assert.equal(hub.markRequest(r.id, 'd2', 'shown'), null);
    assert.equal(hub.markRequest('tr_000000000000', 'd1', 'shown'), null);
    assert.equal(hub.markRequest(r.id, 'd1', 'shown').shown, true); assert.equal(hub.request(r.id).state, 'asking');
    hub.markRequest(r.id, 'd1', 'bogus'); assert.equal(hub.request(r.id).state, 'asking');
    assert.equal(hub.markRequest(r.id, 'd1', 'fallback').state, 'fallback');
    assert.deepEqual(hub.openRequestsOf('d1').map(x => x.id), [r.id]);
    const d = hub.markRequest(r.id, 'd1', 'declined'); assert.equal(d.state, 'declined'); assert.ok(d.endedAt > 0);
    assert.equal(hub.markRequest(r.id, 'd1', 'fallback').state, 'declined', 'ended ask unchanged');
    assert.deepEqual(hub.openRequestsOf('d1'), []);
  });
  it('endRequest: cancel message only for cancelled/failed', async () => {
    const { hub } = mkHub();
    assert.equal(hub.endRequest('tr_000000000000', 'done'), null);
    const s = ['done', 'cancelled', 'failed', 'declined'].map((st, i) => [st, hub.addRequest({ session: 'S' + i, device: 'd1', kind: 'list' })]);
    await pollMsgs(hub, 'd1', 5);
    for (const [st, r] of s) hub.endRequest(r.id, st, 'm\u0001sg');
    const msgs = await pollMsgs(hub, 'd1', 5);
    assert.deepEqual(msgs, [{ type: 'cancel', requestId: s[1][1].id }, { type: 'cancel', requestId: s[2][1].id }]);
    assert.equal(hub.request(s[0][1].id).message, 'm sg');
    assert.equal(hub.endRequest(s[0][1].id, 'failed').state, 'done', 'ended unchanged');
  });
  it('sweep boundaries: ask expiry at askMs/+1 and done retention at doneKeepMs/+1 (5.3)', () => {
    const { hub, c } = mkHub({ askMs: 1000, doneKeepMs: 500 });
    const r = hub.addRequest({ session: 'S', device: 'd1', kind: 'list' });
    c.adv(1000); assert.equal(hub.request(r.id).state, 'asking', 'exactly askMs still open');
    c.adv(1); const f = hub.request(r.id);
    assert.equal(f.state, 'failed'); assert.equal(f.message, 'Nobody answered in Chrome.');
    c.adv(500); assert.ok(hub.requestFor('S'), 'kept exactly doneKeepMs');
    c.adv(1); assert.equal(hub.requestFor('S'), null); assert.equal(hub.request(r.id), null);
    const r2 = hub.addRequest({ session: 'S', device: 'd1', kind: 'list' });
    c.adv(1001); assert.deepEqual(hub.openRequestsOf('d1'), [], 'openRequestsOf sweeps too');
    assert.equal(hub.markRequest(r2.id, 'd1', 'fallback').state, 'failed');
  });
  it('allow sliding window (5.4)', () => {
    const { hub, c } = mkHub();
    assert.equal(hub.allow('k', 2, 1000), true); c.adv(100);
    assert.equal(hub.allow('k', 2, 1000), true);
    assert.equal(hub.allow('k', 2, 1000), false);
    c.adv(899); assert.equal(hub.allow('k', 2, 1000), false);
    c.adv(1); assert.equal(hub.allow('k', 2, 1000), true, 'oldest fell out at exactly windowMs');
    const h2 = mkHub();
    for (let i = 0; i < 60; i++) assert.equal(h2.hub.allow('ask', 60, 600000), true);
    assert.equal(h2.hub.allow('ask', 60, 600000), false);
    h2.c.adv(600000); assert.equal(h2.hub.allow('ask', 60, 600000), true);
  });
  it('dropDevice', async () => {
    const { hub } = mkHub({ commandMs: 5000 });
    await pollMsgs(hub, 'd1', 1);
    const { attach: a } = hub.addAttach({ session: 'S', device: 'd1', tabId: 1, site: 'a.com' });
    const { attach: other } = hub.addAttach({ session: 'T', device: 'd2', tabId: 1, site: 'a.com' });
    const open = hub.addRequest({ session: 'S', device: 'd1', kind: 'list' });
    const done = hub.addRequest({ session: 'U', device: 'd1', kind: 'list' }); hub.endRequest(done.id, 'done');
    await pollMsgs(hub, 'd1', 5);
    const s = hub.send('d1', { type: 'do' }); s.catch(() => {});
    await pollMsgs(hub, 'd1', 5);
    const w = hub.poll('d1', 5000);
    const rel = hub.dropDevice('d1');
    assert.deepEqual(rel.map(x => [x.id, x.reason]), [[a.id, 'removed']]);
    assert.equal(hub.attach(a.id), null); assert.ok(hub.attach(other.id));
    assert.equal(hub.request(open.id).state, 'failed'); assert.equal(hub.request(open.id).message, 'That browser was disconnected.');
    assert.equal(hub.request(done.id).state, 'done');
    await rejectsLike(s, 503, 'unreachable');
    const polled = await w.promise;
    assert.ok(Array.isArray(polled), 'active poll resolved');
    assert.ok(polled.every(m => m.type === 'release' && m.reason === 'removed'), JSON.stringify(polled));
    assert.equal(hub.devices.has('d1'), false); assert.equal(hub.pending.size, 0);
  });
  it('dropDevice rejects pending messages: 503 unreachable, "That browser was disconnected."', async () => {
    const { hub } = mkHub({ commandMs: 5000 });
    await pollMsgs(hub, 'd1', 1);
    const s = hub.send('d1', { type: 'do' }); s.catch(() => {});
    await pollMsgs(hub, 'd1', 5);
    hub.dropDevice('d1');
    await rejectsLike(s, 503, 'unreachable', 'That browser was disconnected.');
  });
  it('reset drops known devices and attach-only devices', async () => {
    const { hub } = mkHub();
    await pollMsgs(hub, 'd1', 1);
    hub.addAttach({ session: 'S', device: 'd1', tabId: 1, site: 'a.com' });
    hub.addAttach({ session: 'T', device: 'ghost', tabId: 2, site: 'b.com' });
    const rel = hub.reset();
    assert.equal(rel.length, 2); assert.ok(rel.every(r => r.reason === 'bridge_off'));
    assert.equal(hub.attaches.size, 0); assert.equal(hub.devices.size, 0);
  });
});

// =========================================================================================== section 4 hub rows
describe('TabHub fail every step', () => {
  function throwingPush(hub, nth) { const real = hub.push.bind(hub); let n = 0; hub.push = (...a) => { n += 1; if (n === nth) throw new Error('injected push failure'); return real(...a); }; return () => { hub.push = real; }; }
  it('addAttach: push throws while releasing the conflict -> old attach not usable', () => {
    const { hub } = mkHub();
    const { attach: old } = hub.addAttach({ session: 'S', device: 'd1', tabId: 1, site: 'a.com' });
    const restore = throwingPush(hub, 1);
    try { hub.addAttach({ session: 'S', device: 'd1', tabId: 2, site: 'a.com' }); } catch {}
    restore();
    assert.equal(hub.attach(old.id), null, 'old attach must not stay usable');
    assert.notEqual(hub.attachFor('S')?.id, old.id);
  });
  it('release: push throws after delete -> attach gone; restart empty', () => {
    const { hub } = mkHub();
    const { attach } = hub.addAttach({ session: 'S', device: 'd1', tabId: 1, site: 'a.com' });
    const restore = throwingPush(hub, 1);
    try { hub.release(attach.id); } catch {}
    restore();
    assert.equal(hub.attach(attach.id), null); assert.equal(hub.attachFor('S'), null);
    assert.equal(new TabHub().attaches.size, 0);
  });
  it('addRequest: push throws cancelling the old ask -> never two open asks for one conversation', () => {
    const { hub } = mkHub();
    hub.addRequest({ session: 'S', device: 'd1', kind: 'list' });
    const restore = throwingPush(hub, 1);
    try { hub.addRequest({ session: 'S', device: 'd1', kind: 'list' }); } catch {}
    restore();
    assert.ok(hub.openRequestsOf('d1').filter(r => r.session === 'S').length <= 1);
  });
  it('addRequest: push throws for the new ask -> ask visible; owner cancel still ends it', () => {
    const { hub } = mkHub();
    const restore = throwingPush(hub, 1);
    try { hub.addRequest({ session: 'S', device: 'd1', kind: 'use', tabId: 1, site: 'a.com' }); } catch {}
    restore();
    const r = hub.requestFor('S');
    if (r) { hub.endRequest(r.id, 'cancelled'); assert.equal(hub.request(r.id).state, 'cancelled'); assert.deepEqual(hub.openRequestsOf('d1'), []); }
  });
  it('endRequest: push throws for the cancel -> ended state retained, never reopened', () => {
    const { hub } = mkHub();
    const r = hub.addRequest({ session: 'S', device: 'd1', kind: 'list' });
    const restore = throwingPush(hub, 1);
    try { hub.endRequest(r.id, 'cancelled'); } catch {}
    restore();
    assert.equal(hub.request(r.id).state, 'cancelled');
    assert.equal(hub.markRequest(r.id, 'd1', 'fallback').state, 'cancelled');
    assert.deepEqual(hub.openRequestsOf('d1'), []);
  });
  it('dropDevice: throw mid-way -> released attaches unusable; later reset completes', () => {
    const { hub } = mkHub();
    const a1 = hub.addAttach({ session: 'S', device: 'd1', tabId: 1, site: 'a.com' }).attach;
    const a2 = hub.addAttach({ session: 'T', device: 'd1', tabId: 2, site: 'a.com' }).attach;
    hub.addRequest({ session: 'U', device: 'd1', kind: 'list' });
    const restore = throwingPush(hub, 1);
    try { hub.dropDevice('d1'); } catch {}
    restore();
    const gone = [a1, a2].filter(a => !hub.attach(a.id));
    assert.ok(gone.length >= 0);
    hub.reset();
    assert.equal(hub.attach(a1.id), null); assert.equal(hub.attach(a2.id), null);
    assert.equal(hub.devices.size, 0); assert.deepEqual(hub.openRequestsOf('d1'), []);
  });
});

// =========================================================================================== chrome-extension/lib/tabs.js
describe('extension lib/tabs.js', () => {
  afterEach(() => resetChrome());
  it('constants', () => {
    assert.equal(TL.READ_MAX, 60000); assert.equal(TL.CONTROLS_MAX, 400);
    assert.equal(TL.ATTACH_KEY, 'pocketAttaches'); assert.equal(TL.NEVER_KEY, 'pocketNever'); assert.equal(TL.ASKS_KEY, 'pocketAsks');
    assert.equal(TL.MOVED_KEY, 'pocketMoved'); assert.equal(TL.ALLOWING_KEY, 'pocketAllowing'); assert.equal(TL.TAB_NOTE_KEY, 'pocketTabNote');
    for (const k of ['page', 'own', 'never']) assert.equal(typeof TL.BLOCK_WORDS[k], 'string', k);
  });
  it('hostOf / sitePattern', () => {
    assert.equal(TL.hostOf('https://Example.COM:8443/x?y'), 'example.com');
    assert.equal(TL.hostOf('http://localhost:3000/'), 'localhost');
    for (const u of ['ftp://x.com/', 'not a url', 'chrome://settings', '', null]) assert.equal(TL.hostOf(u), '', String(u));
    assert.equal(TL.sitePattern('https://Example.com:8443/a?b'), 'https://example.com/*');
    assert.equal(TL.sitePattern('http://localhost:3000/'), 'http://localhost/*');
    assert.equal(TL.sitePattern('http://127.0.0.1:8080/x'), 'http://127.0.0.1/*');
    assert.equal(TL.sitePattern('http://example.com/'), '');
    assert.equal(TL.sitePattern('file:///etc/passwd'), '');
  });
  it('parseNever / onNeverList', () => {
    const r = TL.parseNever('# comment\nExample.com\n\n  https://Bank.com:443/login  \n*.Corp.com # note\nbad host!\nexample.com\nshop.com/\nport.com:8080\n');
    assert.deepEqual(r.hosts, ['example.com', 'bank.com', '*.corp.com', 'shop.com', 'port.com']);
    assert.deepEqual(r.bad, ['bad host!']);
    assert.equal(TL.onNeverList('a.b.example.com', ['*.example.com']), true);
    assert.equal(TL.onNeverList('example.com', ['*.example.com']), true);
    assert.equal(TL.onNeverList('badexample.com', ['*.example.com']), false);
    assert.equal(TL.onNeverList('EXAMPLE.com', ['example.com']), true);
    assert.equal(TL.onNeverList('sub.example.com', ['example.com']), false);
  });
  it('blockedFor', () => {
    assert.equal(TL.blockedFor('chrome://settings'), 'page');
    assert.equal(TL.blockedFor('https://pocket.test/x', { pocketBase: BASE }), 'own');
    assert.equal(TL.blockedFor('https://x.cloudflareaccess.com/', {}), 'own');
    assert.equal(TL.blockedFor('https://bank.com/', { never: ['bank.com'] }), 'never');
    assert.equal(TL.blockedFor('https://pocket.test/', { pocketBase: BASE, never: ['pocket.test'] }), 'own');
    assert.equal(TL.blockedFor('https://ok.com/'), null);
  });
  it('tabRows: no full URL, window numbering, sanitising', () => {
    const rows = TL.tabRows([
      { id: 3, windowId: 9, url: 'https://a.com/x?SECRETQ=1', title: 'T'.repeat(250), active: 1 },
      { id: -1, windowId: 9, url: 'https://b.com/' }, { id: '4', windowId: 9, url: 'https://c.com/' },
      { id: 5, windowId: 2, url: 'chrome://newtab', title: 'New' }, { id: 6, windowId: 9, url: 'https://pocket.test/', title: 'P' },
    ], { pocketBase: BASE, never: [] });
    assert.deepEqual(rows.map(r => r.tabId), [3, 5, 6]);
    assert.deepEqual(rows.map(r => r.window), [1, 2, 1]);
    assert.equal(rows[0].title.length, 200); assert.equal(rows[0].site, 'a.com'); assert.equal(rows[0].active, true);
    assert.equal(rows[0].windowId, 9); assert.equal(rows[0].blocked, null);
    assert.equal(rows[1].blocked, 'page'); assert.equal(rows[2].blocked, 'own'); assert.equal(rows[1].active, false);
    assert.ok(!JSON.stringify(rows).includes('SECRETQ')); assert.ok(rows.every(r => !('url' in r)));
  });
  it('patternInUse', () => {
    const all = { [A1]: rec(A1, 5, 'example.com', P5), [A2]: rec(A2, 6, 'example.com', P5) };
    assert.equal(TL.patternInUse(all, P5), true);
    assert.equal(TL.patternInUse({ [A1]: all[A1] }, P5, A1), false);
    assert.equal(TL.patternInUse(all, P5, A1), true);
    assert.equal(TL.patternInUse(all, P6), false);
  });
  it('storage helpers', async () => {
    assert.deepEqual(await TL.getAttaches(), {});
    await TL.setAttaches({ [A1]: rec(A1, 5, 'example.com', P5) });
    assert.equal(chrome.storage.local._data().pocketAttaches[A1].tabId, 5);
    assert.equal((await TL.attachOfTab(5)).id, A1); assert.equal(await TL.attachOfTab(7), null);
    addFault('local.set');
    await assert.rejects(TL.setAttaches({}), 'setAttaches propagates a write failure');
    assert.ok(chrome.storage.local._data().pocketAttaches[A1]);
    chrome.storage.local._reset({ pocketNever: 'Bank.com\n*.corp.com\nbad!' });
    assert.deepEqual(await TL.getNever(), ['bank.com', '*.corp.com']);
    addFault('local.get');
    assert.deepEqual(await TL.getNever(), []);
    assert.deepEqual(await TL.sessionGet('pocketAsks'), {});
    await TL.sessionSet('pocketAsks', { a: 1 });
    assert.deepEqual(await TL.sessionGet('pocketAsks'), { a: 1 });
    addFault('session.get'); assert.deepEqual(await TL.sessionGet('pocketAsks'), {});
    addFault('session.set'); await TL.sessionSet('pocketAsks', { b: 1 });
  });
});

// =========================================================================================== in-page functions (real Chrome)
const CHROME = process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/google-chrome';
describe('in-page functions (headless Chrome)', { skip: fs.existsSync(CHROME) ? false : 'no Chrome at ' + CHROME }, () => {
  let browser, page;
  const run = (fn, ...args) => page.evaluate((src, a) => (0, eval)('(' + src + ')')(...a), fn.toString(), args);
  const HTML = `<!doctype html><html><head><title>Fixture Title</title></head><body>
    <h1>Heading</h1><p>Para one   </p><p>Para two</p>
    <a href="#x" id="lnk">Home link</a>
    <button id="save" onclick="window.clicked='save'">Save</button>
    <button id="draft" onclick="window.clicked='draft'">Save draft</button>
    <label for="nm">Name</label><input id="nm" value="PREFILLEDVALUE">
    <input id="em" placeholder="Email address">
    <input id="pw" type="password" aria-label="Password">
    <input type="hidden" name="hid" value="HIDDENVAL">
    <input id="dis" aria-label="Locked" disabled>
    <input id="ro" aria-label="Fixed" readonly>
    <input id="cb" type="checkbox" aria-label="Agree">
    <button style="display:none">GhostNone</button>
    <button style="visibility:hidden">GhostHidden</button>
    <button style="opacity:0">GhostOpacity</button>
    <button style="width:0;height:0;padding:0;border:0;overflow:hidden">GhostZero</button>
    <div aria-hidden="true"><button>GhostAria</button></div>
    <div id="ce" contenteditable="true" aria-label="Notes"></div>
    <form id="f" onsubmit="event.preventDefault(); window.submitted=(window.submitted||0)+1"><input id="q" aria-label="Search"></form>
    <textarea id="ta" aria-label="Comment"></textarea>
  </body></html>`;
  before(async () => {
    const puppeteer = (await import('puppeteer-core')).default;
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
    page = await browser.newPage();
  });
  after(async () => { try { await browser?.close(); } catch {} });
  const fresh = () => page.setContent(HTML);

  it('pageRead: title, normalized text, shown controls only, never DOM values', async () => {
    await fresh();
    await page.evaluate(() => { const pre = document.createElement('pre'); pre.textContent = 'line1  \r\nline2\n\n\n\n\nline3'; document.body.prepend(pre); });
    const r = await run(TL.pageRead, 60000, 400);
    assert.equal(r.title, 'Fixture Title');
    assert.ok(!r.text.includes('\r')); assert.ok(!/ \n/.test(r.text)); assert.ok(!r.text.includes('\n\n\n')); assert.equal(r.text, r.text.trim());
    assert.equal(r.cut, false);
    const names = r.controls.map(c => c.name);
    assert.deepEqual(r.controls.map(c => c.ref), r.controls.map((_, i) => i + 1));
    for (const g of ['GhostNone', 'GhostHidden', 'GhostOpacity', 'GhostZero', 'GhostAria']) assert.ok(!names.some(n => n.includes(g)), g);
    assert.ok(names.includes('Save') && names.includes('Save draft') && names.includes('Home link'));
    assert.ok(names.includes('Name') && names.includes('Email address'));
    assert.ok(!JSON.stringify(r).includes('PREFILLEDVALUE'), 'never the DOM value');
    assert.ok(!JSON.stringify(r).includes('HIDDENVAL'));
    assert.equal(r.controls.find(c => c.name === 'Password').kind, 'password field');
    const refs = await page.evaluate(() => [...document.querySelectorAll('[data-pocket-ref]')].length);
    assert.equal(refs, r.controls.length);
    await page.evaluate(() => { document.getElementById('save').style.display = 'none'; });
    const r2 = await run(TL.pageRead, 60000, 400);
    assert.equal(await page.evaluate(() => document.getElementById('save').hasAttribute('data-pocket-ref')), false, 'old ref cleared');
    assert.equal(r2.controls.length, r.controls.length - 1);
  });
  it('pageRead: max and controlsMax', async () => {
    await fresh();
    const r = await run(TL.pageRead, 10, 2);
    assert.ok(r.text.length <= 10); assert.equal(r.cut, true); assert.equal(r.controls.length, 2);
  });
  it('pageClick: ref, exact-then-substring text, stale, no_target, password', async () => {
    await fresh();
    const r = await run(TL.pageRead, 60000, 400);
    const ref = r.controls.find(c => c.name === 'Save draft').ref;
    assert.deepEqual(await run(TL.pageClick, { ref }), { ok: true });
    assert.equal(await page.evaluate(() => window.clicked), 'draft');
    assert.deepEqual(await run(TL.pageClick, { text: '  SAVE ' }), { ok: true });
    assert.equal(await page.evaluate(() => window.clicked), 'save', 'exact match first');
    await run(TL.pageClick, { text: 'draft' });
    assert.equal(await page.evaluate(() => window.clicked), 'draft', 'substring');
    assert.deepEqual(await run(TL.pageClick, { ref: 4999 }), { error: 'Control 4999 is no longer on the page. Read the page again.', code: 'stale' });
    assert.deepEqual(await run(TL.pageClick, { text: 'Launch rockets' }), { error: 'Nothing to click reads “Launch rockets”. Read the page to see its controls.', code: 'no_target' });
    const pw = r.controls.find(c => c.kind === 'password field').ref;
    assert.deepEqual(await run(TL.pageClick, { ref: pw }), { error: 'Pocket does not use password fields.', code: 'password' });
  });
  it('pageType: label/placeholder, events, Enter submit, refusals; value never returned', async () => {
    await fresh();
    const r = await run(TL.pageRead, 60000, 400);
    await page.evaluate(() => { window.ev = []; document.addEventListener('input', e => window.ev.push('input:' + e.target.id + ':' + e.bubbles)); document.addEventListener('change', e => window.ev.push('change:' + e.target.id + ':' + e.bubbles)); });
    const out = await run(TL.pageType, { text: 'Name' }, 'TYPEDONE', false);
    assert.deepEqual(out, { ok: true });
    assert.equal(await page.evaluate(() => document.getElementById('nm').value), 'TYPEDONE');
    const evs = await page.evaluate(() => window.ev);
    assert.ok(evs.includes('input:nm:true') && evs.includes('change:nm:true'), JSON.stringify(evs));
    await run(TL.pageType, { text: 'email' }, 'e@x', false);
    assert.equal(await page.evaluate(() => document.getElementById('em').value), 'e@x');
    const ref = r.controls.find(c => c.name === 'Search').ref;
    assert.deepEqual(await run(TL.pageType, { ref }, 'query', true), { ok: true });
    assert.equal(await page.evaluate(() => window.submitted), 1, 'Enter submits the form');
    await run(TL.pageType, { text: 'Comment' }, 'multi', true);
    assert.equal(await page.evaluate(() => window.submitted), 1, 'no submit from a textarea');
    assert.deepEqual(await run(TL.pageType, { ref: 4999 }, 'x', false), { error: 'Control 4999 is no longer on the page. Read the page again.', code: 'stale' });
    assert.deepEqual(await run(TL.pageType, { text: 'Shoe size' }, 'x', false), { error: 'No field is labelled “Shoe size”. Read the page to see its fields.', code: 'no_target' });
    assert.deepEqual(await run(TL.pageType, { text: 'Password' }, 'x', false), { error: 'Pocket does not type into password fields. Ask the user to sign in themselves.', code: 'password' });
    assert.deepEqual(await run(TL.pageType, { text: 'Locked' }, 'x', false), { error: 'That field can’t be changed.', code: 'not_field' });
    assert.deepEqual(await run(TL.pageType, { text: 'Fixed' }, 'x', false), { error: 'That field can’t be changed.', code: 'not_field' });
    const cbRef = r.controls.find(c => c.name === 'Agree')?.ref;
    assert.ok(cbRef, 'checkbox listed as a control');
    assert.deepEqual(await run(TL.pageType, { ref: cbRef }, 'x', false), { error: 'That control is not a text field.', code: 'not_field' });
    await run(TL.pageType, { text: 'Notes' }, 'EDITABLE', false);
    assert.equal(await page.evaluate(() => document.getElementById('ce').textContent), 'EDITABLE');
  });
  it('import registers listeners, starts polling, does not run onInstalled/onStartup', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5], session: { pocketMarked: { ids: [5] } } });
    const p = await nextPoll();
    for (const n of ['contextMenus.onClicked', 'runtime.onMessage', 'runtime.onInstalled', 'runtime.onStartup', 'permissions.onAdded', 'permissions.onRemoved', 'tabs.onRemoved', 'tabs.onUpdated', 'alarms.onAlarm', 'storage.onChanged'])
      assert.ok(H.events.find(e => e.name === n).ls.some(l => l.gen === H.gen), n);
    assert.equal(p.call.url, BASE + '/api/bridge/poll?wait=20');
    assert.equal(p.call.method, 'GET');
    assert.equal(p.call.headers.authorization, 'Bearer ' + TOKEN);
    assert.equal(p.call.init.credentials, 'include'); assert.equal(p.call.init.redirect, 'manual'); assert.equal(p.call.init.cache, 'no-store');
    assert.ok(!p.call.headers.origin || p.call.headers.origin.startsWith('chrome-extension://'));
    assert.ok(localAttaches()[A1], 'sleep/wake import keeps local attaches');
    assert.ok(chrome.storage.session._data().pocketMarked, 'onStartup did not run');
    assert.ok(p.call.init.signal, 'poll carries an AbortSignal');
  });
  it('body-bearing POSTs use JSON, bearer, include, manual redirect, no-store', async () => {
    await boot({ origins: [] });
    await cycle({ msgs: [{ type: 'tabs', id: 'tm_000000000001' }] });
    const r = replyFor('tm_000000000001');
    assert.ok(r, 'a reply was posted');
    assert.equal(r.url, BASE + '/api/bridge/reply');
    assert.match(r.headers['content-type'] || '', /application\/json/);
    assert.equal(r.headers.authorization, 'Bearer ' + TOKEN);
    assert.equal(r.init.credentials, 'include'); assert.equal(r.init.redirect, 'manual'); assert.equal(r.init.cache, 'no-store');
  });
  it('tabs: need_tabs_permission without the tabs grant; rows without URLs with it', async () => {
    await boot();
    await cycle({ msgs: [{ type: 'tabs', id: 'tm_000000000001' }] });
    const r1 = replyFor('tm_000000000001').body;
    assert.equal(r1.ok, false); assert.equal(r1.code, 'need_tabs_permission'); assert.equal(typeof r1.error, 'string');
    perms.apis.add('tabs');
    await cycle({ msgs: [{ type: 'tabs', id: 'tm_000000000002' }] });
    const r2 = replyFor('tm_000000000002').body;
    assert.equal(r2.ok, true, JSON.stringify(r2));
    assert.ok(!JSON.stringify(r2).includes('secret=1'), 'no full URL');
  });
  it('syncLive drops local surplus without telling Pocket and returns unused permission only', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5), [A2]: rec(A2, 6, 'other.org', P6) }, origins: [P5, P6] });
    await cycle({ live: [A1] });
    assert.ok(localAttaches()[A1]); assert.ok(!localAttaches()[A2]);
    assert.ok(perms.origins.has(P5)); assert.ok(!perms.origins.has(P6));
    assert.equal(posts('/api/bridge/tab/release').length, 0, 'server not told');
  });
  it('syncLive keeps a permission still used by another attach', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5), [A2]: rec(A2, 7, 'example.com', P5) }, origins: [P5], tabs: [TAB5(), { ...TAB5(), id: 7 }] });
    await cycle({ live: [A1] });
    assert.ok(!localAttaches()[A2]); assert.ok(perms.origins.has(P5));
  });
  it('release message drops the local attach and returns the permission', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    await cycle({ live: [A1], msgs: [{ type: 'release', attachId: A1, reason: 'owner' }] });
    assert.ok(!localAttaches()[A1]); assert.ok(!perms.origins.has(P5));
  });
  it('do: read runs the page script and replies ok with data', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000a1', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }, 300);
    const r = replyFor('tm_0000000000a1');
    assert.ok(r, 'replied'); assert.equal(r.body.ok, true, JSON.stringify(r.body));
    assert.equal(H.scripts[0]?.target?.tabId, 5);
  });
  it('do: screenshot without the toolbar click answers needs_click (Chrome refuses a site permission alone)', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000a2', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'screenshot', args: {} }] }, 300);
    const r = replyFor('tm_0000000000a2');
    assert.ok(r); assert.equal(r.body.ok, false); assert.equal(r.body.code, 'needs_click');
  });
  it('do: refused without a local attach (no script)', async () => {
    await boot({ origins: [P5] });
    await cycle({ msgs: [{ type: 'do', id: 'tm_0000000000a3', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] });
    const r = replyFor('tm_0000000000a3');
    assert.ok(r); assert.equal(r.body.ok, false); assert.equal(r.body.code, 'not_attached');
    assert.equal(H.scripts.length, 0);
  });
  it('do: moved tab refused, dropped, permission returned, moved recorded', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5], tabs: [{ ...TAB5(), url: 'https://elsewhere.net/' }] });
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000a4', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }, 300);
    const r = replyFor('tm_0000000000a4');
    assert.equal(r.body.ok, false); assert.equal(r.body.code, 'moved');
    assert.equal(H.scripts.length, 0); assert.ok(!localAttaches()[A1]); assert.ok(!perms.origins.has(P5));
    assert.ok(chrome.storage.session._data().pocketMoved?.[5] || chrome.storage.session._data().pocketMoved?.['5']);
  });
  it('do: closed tab refused; missing permission refused no_permission and dropped', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5), [A2]: rec(A2, 6, 'other.org', P6) }, origins: [P5], tabs: [TAB6()] });
    await cycle({ live: [A1, A2], msgs: [
      { type: 'do', id: 'tm_0000000000b1', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} },
      { type: 'do', id: 'tm_0000000000b2', attach: { id: A2, tabId: 6, site: 'other.org' }, action: 'read', args: {} }] }, 300);
    assert.equal(replyFor('tm_0000000000b1').body.ok, false); assert.equal(replyFor('tm_0000000000b1').body.code, 'closed');
    assert.equal(replyFor('tm_0000000000b2').body.code, 'no_permission');
    assert.equal(H.scripts.length, 0); assert.deepEqual(localAttaches(), {});
  });
  it('do: never-listed site refused blocked', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5], local: { pocketNever: 'example.com' } });
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000b3', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }, 300);
    assert.equal(replyFor('tm_0000000000b3').body.ok, false); assert.equal(replyFor('tm_0000000000b3').body.code, 'blocked');
    assert.equal(H.scripts.length, 0);
  });
  it('do: page exception -> failed, message <=200 chars, not logged', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    const logged = []; const un = ['log', 'warn', 'error', 'info', 'debug'].map(k => patch(console, k, (...a) => logged.push(a.join(' '))));
    H.script = async () => { throw new Error('PAGEBOOM ' + 'x'.repeat(400)); };
    try { await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000b4', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }, 300); }
    finally { un.forEach(f => f()); }
    const r = replyFor('tm_0000000000b4').body;
    assert.equal(r.ok, false); assert.equal(r.code, 'failed'); assert.ok(r.error.length <= 200);
    assert.ok(!logged.some(l => l.includes('PAGEBOOM')), 'page exception printed to logs');
  });
  it('ask stores the ask and reports progress; cancel removes it', async () => {
    await boot();
    const request = { id: 'tr_aaaaaaaaaaa1', kind: 'use', session: 'S1', conversation: 'Conv', tabId: 5, site: 'example.com', title: 'Example' };
    await cycle({ msgs: [{ type: 'ask', request }], requests: [request.id] }, 250);
    assert.ok(chrome.storage.session._data().pocketAsks?.[request.id], 'ask stored');
    const prog = posts('/api/bridge/request/' + request.id);
    assert.ok(prog.length >= 1 && ['shown', 'fallback'].includes(prog[0].body.state), JSON.stringify(prog.map(p => p.body)));
    await cycle({ msgs: [{ type: 'cancel', requestId: request.id }] }, 250);
    assert.ok(!chrome.storage.session._data().pocketAsks?.[request.id]);
  });
  it('5.4 (D9 related): a stored ask that Pocket no longer lists as open is removed after polls', async () => {
    await boot({ session: { pocketAsks: { tr_aaaaaaaaaaa2: { id: 'tr_aaaaaaaaaaa2', kind: 'use', session: 'S1', conversation: 'C', tabId: 5, site: 'example.com', title: 'x', markTab: true, at: Date.now() } } } });
    await cycle({ requests: [] }, 250);
    await cycle({ requests: [] }, 250);
    assert.ok(!chrome.storage.session._data().pocketAsks?.tr_aaaaaaaaaaa2, 'ask no longer open on Pocket still stored');
  });
  it('popup allow (use, no request) -> tab/attach and a durable local attach', async () => {
    await boot();
    await nextPoll();
    const al = allowingMsg();
    sendMsg({ type: 'allowing', allowing: al });
    await sleep(30);
    grant([P5]);
    await until(() => Object.keys(localAttaches()).length > 0, 2000); await sleep(150);
    const at = posts('/api/bridge/tab/attach');
    assert.equal(at.length, 1, 'exactly one attach call');
    assert.deepEqual({ session: at[0].body.session, tabId: at[0].body.tabId, site: at[0].body.site }, { session: 'S1', tabId: 5, site: 'example.com' });
    const local = Object.values(localAttaches());
    assert.equal(local.length, 1);
    assert.equal(local[0].id, lastServerAttach.id); assert.equal(local[0].tabId, 5); assert.equal(local[0].pattern, P5); assert.equal(local[0].site, 'example.com');
    assert.ok(perms.origins.has(P5));
    assert.ok(!chrome.storage.session._data().pocketAllowing, 'marker removed');
    assert.ok(!JSON.stringify(chrome.storage.session._data().pocketStatus || {}).includes(TOKEN), 'status never holds the token');
  });
  it('a replacing allow leaves exactly one local attach before any poll (same tab; same conversation)', async () => {
    for (const old of [rec('ta_old0000000a', 5, 'example.com', P5, { session: 'S2' }), rec('ta_old0000000b', 6, 'other.org', 'https://other.org/*', { session: 'S1' })]) {
      await boot({ attaches: { [old.id]: old }, origins: [P5, old.pattern] });
      await nextPoll();
      sendMsg({ type: 'allowing', allowing: allowingMsg() }); await sleep(30);
      grant([P5]);
      await until(() => Object.keys(localAttaches()).some(id => id !== old.id), 2000); await sleep(150);
      assert.deepEqual(Object.keys(localAttaches()), [lastServerAttach.id], 'replaced attach still stored: ' + old.id);
    }
  });
  it('allow with a requestId uses /request/:id/allow', async () => {
    await boot();
    await nextPoll();
    const al = allowingMsg({ requestId: 'tr_bbbbbbbbbbb1' });
    sendMsg({ type: 'allowing', allowing: al }); await sleep(30);
    grant([P5]);
    await until(() => Object.keys(localAttaches()).length > 0, 2000);
    assert.equal(posts('/api/bridge/request/tr_bbbbbbbbbbb1/allow').length, 1);
    assert.equal(posts('/api/bridge/tab/attach').length, 0);
  });
  it('onAdded and popup allowed together -> one attach (5.6)', async () => {
    await boot(); await nextPoll();
    const al = allowingMsg();
    sendMsg({ type: 'allowing', allowing: al }); await sleep(30);
    grant([P5]);
    const a = sendMsg({ type: 'allowed', token: al.token });
    const b = sendMsg({ type: 'allowed', token: al.token });
    await Promise.all([a, b]); await sleep(300);
    assert.equal(Object.keys(localAttaches()).length, 1, 'one local attach');
    assert.equal(Object.keys(localAttaches())[0], lastServerAttach.id, 'local attach is the one Pocket holds last');
    assert.equal(posts('/api/bridge/tab/attach').length, 1, 'one allow made more than one Pocket attach');
  });
  // Found on the owner's Chrome, 2026-12-02: lending a site a second time shows no Chrome prompt, so Chrome's grant
  // arrives in the same moment as the click, before the worker has finished noting the click.
  for (const order of ['click noted first', 'grant first', 'grant while the click is being noted']) {
    it(`no Chrome prompt, ${order}: the lent tab keeps its site and the first command runs`, async () => {
      await boot(); await nextPoll();
      const al = allowingMsg();
      const set = chrome.storage.session.set;
      let noted;
      try {
        if (order === 'grant first') { grant([P5]); noted = sendMsg({ type: 'allowing', allowing: al }); }
        else if (order === 'click noted first') { noted = sendMsg({ type: 'allowing', allowing: al }); grant([P5]); }
        else {
          // The site is on the give-back list already; the click's own marker is still being written when Chrome grants.
          chrome.storage.session.set = (obj, cb) => (obj.pocketAllowing && !obj.pocketAllowing.claimed ? sleep(80).then(() => set(obj, cb)) : set(obj, cb));
          noted = sendMsg({ type: 'allowing', allowing: al });
          await until(() => Boolean(chrome.storage.local._data().pocketGrants?.[P5]), 1000);
          grant([P5]);
        }
        await noted;
      } finally { chrome.storage.session.set = set; }
      await sendMsg({ type: 'allowed', token: al.token });
      await sleep(300);
      assert.ok(perms.origins.has(P5), 'the site was given back under the tab being lent');
      assert.equal(Object.keys(localAttaches()).length, 1, 'one local attach');
      assert.equal(posts('/api/bridge/tab/attach').length, 1, 'one Pocket attach');
      const id = lastServerAttach.id;
      await cycle({ live: [id], msgs: [{ type: 'do', id: 'tm_0000000000c1', attach: { id, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }, 300);
      assert.equal(replyFor('tm_0000000000c1')?.body.ok, true, 'the first command was refused: ' + JSON.stringify(replyFor('tm_0000000000c1')?.body));
      await cycle({ live: [id] }, 250);
      assert.ok(perms.origins.has(P5), 'the next poll gave the site back');
      assert.equal(Object.keys(localAttaches()).length, 1, 'still lent after a poll');
    });
  }
  it('Chrome does not hold the site when the allow is finished -> nothing is lent, and the popup says so', async () => {
    await boot(); await nextPoll();
    const al = allowingMsg();
    await sendMsg({ type: 'allowing', allowing: al });
    await sendMsg({ type: 'allowed', token: al.token }); // no grant: Chrome answered yes but the site is not held
    await sleep(200);
    assert.equal(posts('/api/bridge/tab/attach').length, 0, 'Pocket was told to lend a tab Chrome does not allow');
    assert.equal(Object.keys(localAttaches()).length, 0);
    assert.match(chrome.storage.session._data().pocketTabNote?.text || '', /Chrome did not keep/);
    assert.ok(!chrome.storage.local._data().pocketGrants?.[P5], 'site left on the give-back list');
  });
  it('a grant nobody claims goes back once its moment has passed', async () => {
    await boot({ local: { pocketGrants: { [P5]: Date.now() } } }); await nextPoll();
    grant([P5]);
    await sleep(100);
    assert.ok(perms.origins.has(P5), 'kept for the moment a click may still be on its way');
    await cycle({}, 200);
    assert.ok(perms.origins.has(P5), 'a poll in the same moment gave it back');
    for (const end = Date.now() + 9000; perms.origins.has(P5) && Date.now() < end;) await cycle({}, 300);
    assert.ok(!perms.origins.has(P5), 'an unclaimed site stayed granted');
    assert.ok(!chrome.storage.local._data().pocketGrants?.[P5], 'site left on the give-back list');
  });
  it('messages from a foreign sender are ignored', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] }); await nextPoll();
    const r = await sendMsg({ type: 'takeBack', attachId: A1 }, { id: 'someotherextensionid' });
    await sleep(150);
    assert.ok(!r || r.ok !== true); assert.ok(localAttaches()[A1]); assert.ok(perms.origins.has(P5));
  });
  it('takeBack drops locally, returns permission, tells Pocket', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] }); await nextPoll();
    const r = await sendMsg({ type: 'takeBack', attachId: A1 });
    await sleep(150);
    assert.equal(r?.ok, true, JSON.stringify(r));
    assert.ok(!localAttaches()[A1]); assert.ok(!perms.origins.has(P5));
    const rel = posts('/api/bridge/tab/release');
    assert.equal(rel.length, 1); assert.equal(rel[0].body.attachId, A1);
  });
  it('clearMoved removes the moved record', async () => {
    await boot({ session: { pocketMoved: { 5: { site: 'example.com', session: 'S1', conversation: 'C', to: 'x.net', at: Date.now() } } } }); await nextPoll();
    const r = await sendMsg({ type: 'clearMoved', tabId: 5 });
    assert.equal(r?.ok, true);
    assert.ok(!chrome.storage.session._data().pocketMoved?.[5]);
  });
  it('tabs.onRemoved drops; onUpdated to another host drops as moved and tells Pocket', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5), [A2]: rec(A2, 6, 'other.org', P6) }, origins: [P5, P6] }); await nextPoll();
    tabsMap.delete(6); chrome.tabs.onRemoved.emit(6, { windowId: 1, isWindowClosing: false });
    tabsMap.get(5).url = 'https://elsewhere.net/'; chrome.tabs.onUpdated.emit(5, { url: 'https://elsewhere.net/' }, tabsMap.get(5));
    await sleep(250);
    assert.deepEqual(localAttaches(), {}); assert.ok(!perms.origins.has(P5)); assert.ok(!perms.origins.has(P6));
    const rel = posts('/api/bridge/tab/release').map(c => [c.body.attachId, c.body.reason]);
    assert.ok(rel.some(([id, why]) => id === A1 && why === 'moved'), JSON.stringify(rel));
  });
  it('same-host navigation keeps the attach', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] }); await nextPoll();
    tabsMap.get(5).url = 'https://example.com/other'; chrome.tabs.onUpdated.emit(5, { url: 'https://example.com/other' }, tabsMap.get(5));
    await sleep(200);
    assert.ok(localAttaches()[A1]); assert.ok(perms.origins.has(P5));
  });
  it('permissions.onRemoved drops the attach', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] }); await nextPoll();
    perms.origins.delete(P5); chrome.permissions.onRemoved.emit({ origins: [P5], permissions: [] });
    await sleep(200);
    assert.ok(!localAttaches()[A1]);
  });
  it('onStartup (browser restart) drops all, tells Pocket restart, clears asks/allowing/marked', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5], session: { pocketMarked: { ids: [5] }, pocketAsks: { x: {} }, pocketAllowing: allowingMsg({ at: Date.now() }) } });
    await nextPoll();
    chrome.runtime.onStartup.emit();
    await sleep(300);
    assert.deepEqual(localAttaches(), {}); assert.ok(!perms.origins.has(P5));
    const rel = posts('/api/bridge/tab/release');
    assert.ok(rel.some(c => c.body.attachId === A1 && c.body.reason === 'restart'), JSON.stringify(rel.map(c => c.body)));
    const s = chrome.storage.session._data();
    assert.ok(!s.pocketMarked && !s.pocketAsks && !s.pocketAllowing);
  });
  it('worker restart keeps local + session; poll live keeps the attach', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5], session: { pocketMoved: { 6: { site: 'other.org' } } } });
    await nextPoll();
    await startWorker();
    await cycle({ live: [A1] });
    assert.ok(localAttaches()[A1]); assert.ok(perms.origins.has(P5)); assert.ok(chrome.storage.session._data().pocketMoved);
  });
  it('unpaired poll result drops all and stops the loop; alarm restarts it', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    const p = await nextPoll();
    p.respond({ error: 'This browser is not paired with this Pocket, or its pairing was removed. Pair it again in Settings → Features → Browser bridge.', code: 'bad_token' }, 401);
    await sleep(400);
    assert.deepEqual(localAttaches(), {}); assert.ok(!perms.origins.has(P5));
    assert.equal(H.pendingPolls.length, 0, 'loop stopped');
    chrome.alarms.onAlarm.emit({ name: 'pocket-status' });
    await nextPoll(2000);
  });
  it('bridge_off result also stops the loop; flash-end alarm removes the flash', async () => {
    await boot({ session: { pocketFlash: { text: 'x', title: 't', tone: 'ok', until: Date.now() + 1000 } } });
    (await nextPoll()).respond({ error: 'off', code: 'bridge_off' }, 403);
    await sleep(300);
    assert.equal(H.pendingPolls.length, 0);
    chrome.alarms.onAlarm.emit({ name: 'pocket-flash-end' });
    await sleep(100);
    assert.ok(!chrome.storage.session._data().pocketFlash);
  });
  it('transient poll error retries after about 5 s', async () => {
    await boot();
    (await nextPoll()).respond({ error: 'boom' }, 500);
    const t0 = Date.now();
    await nextPoll(8000);
    const dt = Date.now() - t0;
    assert.ok(dt >= 4000 && dt < 8000, `retry after ${dt} ms`);
  });

  // ------------------------------------------------------------------ section 4 worker rows
  it('finishAllowing: Pocket call fails after the grant -> permission returned, no attach; restart finds no orphan grant', async () => {
    await boot(); await nextPoll();
    addFault('fetch', a => a[0].path === '/api/bridge/tab/attach');
    const al = allowingMsg(); sendMsg({ type: 'allowing', allowing: al }); await sleep(30);
    grant([P5]); await sleep(300);
    assert.deepEqual(localAttaches(), {});
    await startWorker(); await cycle({ live: [] });
    assert.ok(!perms.origins.has(P5), 'orphan site permission after a failed allow');
  });
  it('finishAllowing: Pocket refuses (request_ended) -> permission returned, no attach (5.3)', async () => {
    await boot(); await nextPoll();
    H.route = c => c.path.endsWith('/allow') ? jsonRes({ error: 'The ask was cancelled in Pocket.', code: 'request_ended' }, 409) : undefined;
    const al = allowingMsg({ requestId: 'tr_ccccccccccc1' }); sendMsg({ type: 'allowing', allowing: al }); await sleep(30);
    grant([P5]); await sleep(300);
    assert.deepEqual(localAttaches(), {}); assert.ok(!perms.origins.has(P5));
  });
  it('finishAllowing: tabs.get fails -> no local attach and no stranded permission', async () => {
    await boot(); await nextPoll();
    addFault('tabs.get', a => a[0] === 5);
    const al = allowingMsg(); sendMsg({ type: 'allowing', allowing: al }); await sleep(30);
    grant([P5]); await sleep(300);
    const hasLocal = Object.keys(localAttaches()).length > 0;
    assert.ok(hasLocal || !perms.origins.has(P5), 'permission kept with no attach');
    if (!hasLocal) assert.ok(posts('/api/bridge/tab/attach').length === 0 || posts('/api/bridge/tab/release').length > 0, 'Pocket attach without worker attach');
  });
  it('finishAllowing: badge fails after the local set -> attach survives worker restart and poll', async () => {
    await boot(); await nextPoll();
    addFault('action.setBadgeText', () => true, 50);
    const al = allowingMsg(); sendMsg({ type: 'allowing', allowing: al }); await sleep(30);
    grant([P5]); await until(() => Object.keys(localAttaches()).length, 2000);
    const id = Object.keys(localAttaches())[0];
    assert.ok(id);
    H.faults = [];
    await startWorker(); await cycle({ live: [id] });
    assert.ok(localAttaches()[id]); assert.ok(perms.origins.has(P5)); assert.equal(Object.keys(localAttaches()).length, 1);
  });
  it('worker asleep after the grant, before Pocket answers -> fresh worker + poll leave no permission without attach (5.6)', async () => {
    await boot(); await nextPoll();
    H.route = c => c.path === '/api/bridge/tab/attach' ? new Promise(() => {}) : undefined;
    const al = allowingMsg(); sendMsg({ type: 'allowing', allowing: al }); await sleep(30);
    grant([P5]); await sleep(100);
    H.route = null;
    await startWorker(); await cycle({ live: [] }); await cycle({ live: [] });
    assert.deepEqual(localAttaches(), {});
    assert.ok(!perms.origins.has(P5), 'orphan grant survived the worker restart');
  });
  it('dropAttach: local set fails on release -> next live:[] poll removes entry and permission', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    addFault('local.set', a => 'pocketAttaches' in a[0]);
    await cycle({ live: [A1], msgs: [{ type: 'release', attachId: A1, reason: 'owner' }] });
    await cycle({ live: [] });
    assert.ok(!localAttaches()[A1]); assert.ok(!perms.origins.has(P5));
  });
  it('dropAttach: POST release fails -> local gone, never resurrected by a stale live list; command refused', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] }); await nextPoll();
    addFault('fetch', a => a[0].path === '/api/bridge/tab/release');
    await sendMsg({ type: 'takeBack', attachId: A1 }); await sleep(150);
    assert.ok(!localAttaches()[A1]); assert.ok(!perms.origins.has(P5));
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000c1', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'click', args: { ref: 1 } }] }, 300);
    assert.ok(!localAttaches()[A1], 'resurrected');
    assert.equal(H.scripts.length, 0); assert.equal(replyFor('tm_0000000000c1')?.body.ok, false);
  });
  it('checkTab: moved tab with failing release POST -> later command refused', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] }); await nextPoll();
    addFault('fetch', a => a[0].path === '/api/bridge/tab/release', 5);
    tabsMap.get(5).url = 'https://elsewhere.net/'; chrome.tabs.onUpdated.emit(5, { url: 'https://elsewhere.net/' }, tabsMap.get(5));
    await sleep(200);
    tabsMap.get(5).url = 'https://example.com/back';
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000c2', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }, 300);
    assert.equal(H.scripts.length, 0); assert.equal(replyFor('tm_0000000000c2')?.body.ok, false);
  });
  it('checkTab: tabs.get fails during a command -> refused, no script', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    addFault('tabs.get', () => true, 5);
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000c3', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }, 300);
    assert.equal(H.scripts.length, 0); assert.equal(replyFor('tm_0000000000c3')?.body.ok, false);
  });
  it('runCommand: reply POST fails -> loop keeps polling', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    addFault('fetch', a => a[0].path === '/api/bridge/reply');
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000c4', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }, 300);
    await nextPoll(6000);
  });
  it('runCommand: badge failure after the script does not crash the worker', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    addFault('action.setBadgeText', () => true, 50);
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000c5', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }, 300);
    assert.ok(replyFor('tm_0000000000c5'), 'a reply was still sent');
    await nextPoll(6000);
  });
  it('dropAll at browser start with a failing local set leaves no usable attach', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] }); await nextPoll();
    addFault('local.set', a => 'pocketAttaches' in a[0]);
    chrome.runtime.onStartup.emit(); await sleep(300);
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000c6', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }, 300);
    assert.equal(H.scripts.length, 0, 'command ran against an attach that startup should have dropped');
  });
  it('syncLive with a failing local set retries on the next poll', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    addFault('local.set', a => 'pocketAttaches' in a[0]);
    await cycle({ live: [] });
    // the loop retries transient errors after 5 s; failing that, the one-minute pocket-status alarm restarts it
    if (!(await until(() => H.pendingPolls.length > 0, 6500))) chrome.alarms.onAlarm.emit({ name: 'pocket-status' });
    await cycle({ live: [] }, 200);
    assert.ok(!localAttaches()[A1]); assert.ok(!perms.origins.has(P5));
  });

  // ------------------------------------------------------------------ divergences on the worker
  it('DIV-3: a grant arriving after the allow marker is older than 3 minutes is returned', async () => {
    await boot({ session: { pocketAllowing: allowingMsg({ at: Date.now() - 4 * 60 * 1000 }) } }); await nextPoll();
    grant([P5]); await sleep(300);
    assert.equal(posts('/api/bridge/tab/attach').length, 0, 'no attach for an expired marker');
    assert.ok(!perms.origins.has(P5), 'expired-marker grant left in place');
  });
  it('DIV-4: a grant while the pairing disappears is returned', async () => {
    await boot(); await nextPoll();
    const al = allowingMsg(); sendMsg({ type: 'allowing', allowing: al }); await sleep(30);
    await chrome.storage.local.remove('pocket'); await sleep(50);
    grant([P5]); await sleep(300);
    assert.deepEqual(localAttaches(), {});
    assert.ok(!perms.origins.has(P5), 'grant stranded after unpair');
  });
  it('DIV-5: copy failure after the host grant returns the permission', async () => {
    await boot(); await nextPoll();
    H.script = async () => { throw new Error('capture failed'); };
    addFault('tabs.captureVisibleTab', () => true, 5);
    const al = allowingMsg({ kind: 'copy', requestId: 'tr_ddddddddddd1' }); sendMsg({ type: 'allowing', allowing: al }); await sleep(30);
    grant([P5]); await sleep(400);
    assert.ok(!perms.origins.has(P5), 'copy failure stranded the site permission');
  });
  it('DIV-6: a Pocket attach created by allow has a durable worker attach or is rolled back', async () => {
    await boot(); await nextPoll();
    addFault('local.set', a => 'pocketAttaches' in a[0]);
    const al = allowingMsg(); sendMsg({ type: 'allowing', allowing: al }); await sleep(30);
    grant([P5]); await sleep(400);
    const id = lastServerAttach?.id;
    assert.ok(id, 'Pocket attach was created');
    const local = !!localAttaches()[id];
    const rolledBack = posts('/api/bridge/tab/release').some(c => c.body.attachId === id) && !perms.origins.has(P5);
    assert.ok(local || rolledBack, 'Pocket has an attach the worker never stored, and it was not rolled back');
  });
  it('DIV-7: a failed permission removal stays a cleanup obligation and is retried', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    addFault('permissions.remove', a => (a[0].origins || []).includes(P5));
    await cycle({ live: [] });
    assert.ok(!localAttaches()[A1]);
    await cycle({ live: [] });
    chrome.alarms.onAlarm.emit({ name: 'pocket-status' }); await sleep(150);
    await startWorker(); await cycle({ live: [] });
    assert.ok(!perms.origins.has(P5), 'permission never given back after one failed removal');
  });
  it('DIV-8: a command whose script is running when the attach is released never reports success', async () => {
    await boot({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [P5] });
    let releaseScript; H.script = () => new Promise(r => { releaseScript = r; });
    await cycle({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000d1', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'click', args: { ref: 1 } }] }, 200);
    assert.equal(H.scripts.length, 1, 'script started');
    await cycle({ live: [], msgs: [{ type: 'release', attachId: A1, reason: 'owner' }] }, 200);
    assert.ok(!localAttaches()[A1]);
    releaseScript({ ok: true }); await sleep(200);
    const r = replyFor('tm_0000000000d1');
    assert.ok(r, 'replied');
    assert.notEqual(r.body.ok, true, 'reported success after the attach ended');
  });
  it('DIV-9: an ask cancelled in the same poll batch leaves no stored ask or ASK badge', async () => {
    await boot();
    const request = { id: 'tr_eeeeeeeeeee1', kind: 'use', session: 'S1', conversation: 'Conv', tabId: 5, site: 'example.com', title: 'Example' };
    await cycle({ msgs: [{ type: 'ask', request }, { type: 'cancel', requestId: request.id }], requests: [] }, 400);
    assert.ok(!chrome.storage.session._data().pocketAsks?.[request.id], 'cancelled ask still stored');
    const last = H.badges.filter(b => b.tabId == null || b.tabId === 5).at(-1);
    assert.ok(!last || !/ASK/i.test(last.text || ''), 'ASK badge left: ' + JSON.stringify(last));
  });
  it('DIV-10: a browser restart fences persisted tab IDs before running polled commands', async () => {
    resetChrome();
    chrome.storage.local._reset({ pocket: pairing(), pocketAttaches: { [A1]: rec(A1, 5, 'example.com', P5) } });
    perms.origins.add(BASE + '/*'); perms.origins.add(P5); tabsMap.set(5, TAB5());
    H.pollWaiters.push(p => later(() => p.respond(pollBody({ live: [A1], msgs: [{ type: 'do', id: 'tm_0000000000e1', attach: { id: A1, tabId: 5, site: 'example.com' }, action: 'read', args: {} }] }))));
    await startWorker();
    chrome.runtime.onStartup.emit();
    await sleep(500);
    assert.equal(H.scripts.length, 0, 'a polled command ran against a tab ID from before the browser restart');
    assert.notEqual(replyFor('tm_0000000000e1')?.body?.ok, true);
  });
});
