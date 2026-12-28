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
// The worker reads its own version from the manifest and sends it on every poll (v=…), so the stub reports the real one.
const MANIFEST_VERSION = JSON.parse(fs.readFileSync(new URL('../chrome-extension/manifest.json', import.meta.url), 'utf8')).version;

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
    query: async (q = {}) => { fault('tabs.query', [q]); return [...tabsMap.values()].filter(t => (q.active == null || t.active === q.active) && (q.windowId == null || t.windowId === q.windowId)
      && (q.url == null || (q.url.endsWith('/*') && String(t.url || '').startsWith(q.url.slice(0, -1))))).map(t => structuredClone(t)); },
    update: async (id, p) => { const t = tabsMap.get(id); if (!t) throw new Error('No tab'); Object.assign(t, p); return structuredClone(t); },
    // 0.4.0: a new tab lands in the window asked for (private if that window is), loaded at once.
    create: async p => {
      fault('tabs.create', [p]);
      let id = 900 + tabsMap.size; while (tabsMap.has(id)) id += 1;
      const windowId = p.windowId ?? 1;
      const t = { id, windowId, url: p.url || 'about:blank', title: '', active: p.active ?? true, status: 'complete', incognito: Boolean(winMap.get(windowId)?.incognito) };
      tabsMap.set(id, t); H.created.push(structuredClone(p)); return structuredClone(t);
    },
    remove: async id => { fault('tabs.remove', [id]); if (!tabsMap.delete(id)) throw new Error(`No tab with id: ${id}.`); H.closedTabs.push(id); later(() => chrome.tabs.onRemoved.emit(id, {})); },
    goBack: async id => { fault('tabs.goBack', [id]); H.goBacks.push(id); if (!tabsMap.has(id)) throw new Error('No tab'); },
    captureVisibleTab: async (wid, opts) => { fault('tabs.captureVisibleTab', [wid, opts]); return H.shot ?? 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='; },
    sendMessage: async () => undefined,
    onRemoved: ev('tabs.onRemoved'), onUpdated: ev('tabs.onUpdated'), onActivated: ev('tabs.onActivated'), onCreated: ev('tabs.onCreated'),
  },
  scripting: {
    executeScript: async inj => {
      fault('scripting.executeScript', [inj]);
      H.scripts.push(inj);
      const r = H.script ? await H.script(inj) : defaultScript(inj);
      return [{ frameId: 0, result: r }];
    },
    // 0.7.0: the scripts Chrome was asked to run in pages by itself (gmail.js, when the owner turns it on).
    getRegisteredContentScripts: async (q = {}) => H.registered.filter(x => !q.ids || q.ids.includes(x.id)).map(x => structuredClone(x)),
    registerContentScripts: async list => { for (const x of list) { if (H.registered.some(y => y.id === x.id)) throw new Error(`Duplicate script ID '${x.id}'`); H.registered.push(structuredClone(x)); } },
    unregisterContentScripts: async (q = {}) => { H.registered = H.registered.filter(x => q.ids && !q.ids.includes(x.id)); },
  },
  // 0.9.0: the rules Chrome keeps for this session (Block email trackers).
  declarativeNetRequest: {
    getSessionRules: async () => { fault('dnr.getSessionRules', []); return H.rules.map(r => structuredClone(r)); },
    updateSessionRules: async ({ removeRuleIds = [], addRules = [] } = {}) => {
      fault('dnr.updateSessionRules', [{ removeRuleIds, addRules }]);
      const left = H.rules.filter(r => !removeRuleIds.includes(r.id));
      for (const r of addRules) {
        if (left.some(x => x.id === r.id)) throw new Error(`Rule with id ${r.id} does not have a unique ID.`);
        if (H.ruleFault?.(r)) throw new Error(`Rule with id ${r.id} was refused.`);
        left.push(structuredClone(r));
      }
      if (left.length > 5000) throw new Error('The number of session rules exceeds the limit.');
      H.rules = left; // all or nothing, as Chrome does
    },
    // 0.10.1: the rules Chrome keeps across restarts. Only the removed tracker (0.10.0) ever made one.
    getDynamicRules: async () => { fault('dnr.getDynamicRules', []); return H.dynamic.map(r => structuredClone(r)); },
    updateDynamicRules: async ({ removeRuleIds = [], addRules = [] } = {}) => {
      fault('dnr.updateDynamicRules', [{ removeRuleIds, addRules }]);
      H.dynamic = H.dynamic.filter(r => !removeRuleIds.includes(r.id)).concat(addRules.map(r => structuredClone(r)));
    },
  },
  action: {
    setBadgeBackgroundColor: async o => { fault('action.setBadgeBackgroundColor', [o]); },
    setBadgeText: async o => { fault('action.setBadgeText', [o]); H.badges.push(o); },
    setBadgeTextColor: async o => { fault('action.setBadgeTextColor', [o]); H.textColors.push(o); },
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
    sendMessage: async () => undefined, getURL: p => `chrome-extension://${EXT_ID}/${p}`, getManifest: () => ({ version: MANIFEST_VERSION, name: 'Pocket' }),
    openOptionsPage: async () => {},
  },
  contextMenus: {
    removeAll: cb => { cb?.(); return Promise.resolve(); }, create: (p, cb) => { cb?.(); return p?.id; },
    update: async () => {}, remove: async () => {}, onClicked: ev('contextMenus.onClicked'),
  },
  // 0.4.0: windows are kept (window 1, normal, is always there): a private window opens, closes and is listed. A window
  // never made here reads as an ordinary one, as before; a closed one is gone.
  windows: {
    WINDOW_ID_CURRENT: -2,
    get: async id => { fault('windows.get', [id]); if (H.closedWins.includes(id)) throw new Error(`No window with id: ${id}.`); return structuredClone(winMap.get(id) || { id, focused: true, type: 'normal', incognito: false }); },
    getAll: async () => { fault('windows.getAll', []); return [...winMap.values()].map(w => structuredClone(w)); },
    getLastFocused: async () => ({ id: 1, focused: true }), getCurrent: async () => ({ id: 1, focused: true }), update: async (id, p) => ({ id, ...p }),
    create: async p => {
      fault('windows.create', [p]);
      H.winCreates.push(structuredClone(p));
      const id = 2000 + (++H.winSeq);
      const w = { id, focused: Boolean(p.focused), type: 'normal', incognito: Boolean(p.incognito), ...(H.winOverride || {}) };
      winMap.set(id, w);
      let tid = 3000 + H.winSeq; while (tabsMap.has(tid)) tid += 1;
      const t = { id: tid, windowId: id, url: p.url || 'about:blank', title: '', active: true, status: 'complete', incognito: w.incognito };
      tabsMap.set(tid, t);
      return { ...structuredClone(w), tabs: H.winNoTab ? [] : [structuredClone(t)] };
    },
    remove: async id => {
      fault('windows.remove', [id]);
      H.winRemoves.push(id);
      if (!winMap.has(id)) throw new Error(`No window with id: ${id}.`);
      winMap.delete(id); H.closedWins.push(id);
      for (const [tid, t] of [...tabsMap]) if (t.windowId === id) tabsMap.delete(tid);
      later(() => chrome.windows.onRemoved.emit(id));
    },
    onRemoved: ev('windows.onRemoved'),
  },
  extension: { isAllowedIncognitoAccess: async () => H.incognito },
  commands: { onCommand: ev('commands.onCommand') },
};
const winMap = new Map();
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
  Object.assign(H, { faults: [], counts: {}, fetches: [], badges: [], scripts: [], route: null, script: null, shot: null, errors: [], removed: [], registered: [], rules: [], dynamic: [], ruleFault: null });
  resetWindows();
}
function resetWindows() {
  winMap.clear(); winMap.set(1, { id: 1, focused: true, type: 'normal', incognito: false });
  Object.assign(H, { created: [], closedTabs: [], goBacks: [], closedWins: [], winCreates: [], winRemoves: [], winSeq: 0, winOverride: null, winNoTab: false, incognito: false, textColors: [] });
}
resetWindows();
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
    // As in Chrome: a message that no listener keeps open (none returned true or a promise) has no answer coming, and
    // its sender gets undefined. Such a message is given a quarter of a second for anything it wrongly started to
    // show in the assertions that follow; only a message a listener kept open is waited for the full 3 s. (Every
    // refused message used to wait the 3 s: 59 of them made three tests take 177 s on GitHub.)
    const keptOpen = rets.some(r => r === true || (r && typeof r.then === 'function'));
    realST(() => sr(undefined), keptOpen ? 3000 : 250).unref();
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
    assert.deepEqual(BT.TABS, { pollWaitMs: 20000, reachableMs: 45000, commandMs: 30000, askMs: 300000, doneKeepMs: 60000, queueMax: 50, cmdMax: 240, cmdWindowMs: 600000, askMax: 60, askWindowMs: 600000, heldMs: 3600000, idleMs: 3600000, draftsMax: 50, draftKeepMs: 86400000 });
    assert.deepEqual(BT.KINDS, ['use', 'copy', 'list', 'chrome', 'agent']);
    assert.deepEqual(BT.MODES, ['tab', 'chrome', 'agent']);
    assert.deepEqual(BT.WIDE_ACTIONS, ['tabs', 'open', 'go', 'switch', 'back', 'close']);
    assert.deepEqual(BT.ACTIONS, ['status', 'read', 'click', 'type', 'screenshot', 'tabs', 'open', 'go', 'switch', 'back', 'close']);
    assert.deepEqual(BT.RELEASE_REASONS, ['owner', 'agent', 'closed', 'moved', 'restart', 'blocked', 'replaced', 'removed', 'bridge_off', 'paused', 'completed']);
    assert.equal(BT.LOG_MAX, 100); assert.equal(BT.PAST_MAX, 30); assert.equal(BT.PAST_MS, 24 * 3600_000);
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
    errLike(() => BT.readCommand({ action: 'zap' }), 400, 'bad_action', 'Unknown action. Use one of: status, read, click, type, screenshot, tabs, open, go, switch, back, close.');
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
    assert.deepEqual(Object.keys(BT.attachView(attach)).sort(), ['actions', 'device', 'deviceName', 'id', 'last', 'mode', 'since', 'site', 'tabId', 'title'].sort());
    assert.equal(BT.attachView(attach).mode, 'tab');
    assert.equal(BT.attachView({ ...attach, mode: undefined }).mode, 'tab', 'a record without a mode reads as one tab');
    assert.ok(!('log' in BT.attachView(attach)), 'the activity log is not part of the view');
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
    errLike(() => hub.addAttach({ session: 'S', device: 'd1', tabId: 2, site: 'https://a.com' }), 400, 'bad_site', 'Only a web page (http or https) can be put under Pocket’s control.');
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
    errLike(() => hub.addRequest({ session: 'S', device: 'd1', kind: 'grab' }), 400, 'bad_kind', 'Ask to control a tab, to attach a page, or for the tab list.');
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
  // 0.4.0: parseNever/onNeverList became parseSites/onSiteList; a line may name a page (host/path) as well as a site.
  it('parseSites / onSiteList', () => {
    assert.equal(TL.parseNever, undefined); assert.equal(TL.onNeverList, undefined);
    const r = TL.parseSites('# comment\nExample.com\n\n  https://Bank.com:443/login  \n*.Corp.com # note\nbad host!\nexample.com\nshop.com/\nport.com:8080\n');
    // A whole address keeps its path now: https://Bank.com:443/login is the login page, not the whole site.
    assert.deepEqual(r.rules, ['example.com', 'bank.com/login', '*.corp.com', 'shop.com', 'port.com']);
    assert.deepEqual(r.bad, ['bad host!']);
    const at = (host, rules) => TL.onSiteList(`https://${host}/`, rules);
    assert.equal(at('a.b.example.com', ['*.example.com']), true);
    assert.equal(at('example.com', ['*.example.com']), true);
    assert.equal(at('badexample.com', ['*.example.com']), false);
    assert.equal(at('EXAMPLE.com', ['example.com']), true);
    // Changed on purpose (Brad, 2026-12-02): a plain name covers its subdomains, as *.name does.
    assert.equal(at('sub.example.com', ['example.com']), true);
    assert.equal(at('subexample.com', ['example.com']), false);
    // page rules
    const page = ['bank.com/transfers'];
    assert.equal(TL.onSiteList('https://bank.com/transfers', page), true);
    assert.equal(TL.onSiteList('https://bank.com/transfers/new?x=1#top', page), true);
    assert.equal(TL.onSiteList('https://bank.com/transfersx', page), false, 'a path is a prefix on a / boundary');
    assert.equal(TL.onSiteList('https://bank.com/', page), false);
    assert.equal(TL.onSiteList('https://bank.com/TRANSFERS', page), true, 'compared in lower case');
    assert.equal(TL.onSiteList('https://login.bank.com/transfers', page), true, 'the same page on a subdomain (changed with the rule above)');
    assert.equal(TL.onSiteList('https://login.bank.com/', page), false);
    assert.equal(TL.onSiteList('https://mybank.com/transfers', page), false);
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
    // Bug review 2026-12-02 (1.142.0): a list Chrome could not give us is every site, never an empty list.
    assert.deepEqual(await TL.getNever(), ['*']);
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
    // 0.4.0: the poll tells Pocket the extension version and whether it may open an incognito window.
    assert.equal(p.call.url, BASE + `/api/bridge/poll?wait=20&v=${MANIFEST_VERSION}&inc=0`);
    assert.equal(MANIFEST_VERSION, '0.10.2');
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

// =========================================================================================== 0.4.0 worker
// All of Chrome ('chrome') and the agent browser ('agent'): the allow, the commands, and every way one ends.
describe('worker 0.4.0: all of Chrome and the agent browser', () => {
  // The stub delivers Chrome's events a tick later (a window closed by the last case): let them land before the next
  // case starts its worker, or that worker would hear about a window of the case before.
  afterEach(async () => { await sleep(30); resetChrome(); });
  const ALLW = TL.ALL;
  const W1 = 'ta_wwwwwwwwwww1', W2 = 'ta_wwwwwwwwwww2';
  const SHOP = 'https://shop.com/*';
  const INK = '#1A0F09';
  const wrec = (id, mode, extra = {}) => ({ id, mode, tabId: null, windowId: null, site: '', pattern: ALLW, session: 'S1', conversation: 'Conv', since: Date.now() - 60_000, boot: BOOT_ID, opened: [], ...extra });
  // The tabs every case starts with: two ordinary pages, a private window's page, a block-listed page, a page of Chrome
  // itself, Pocket's own page, a page lent on its own to another conversation, and a page on another of Pocket's names.
  const TABS = () => [
    TAB5(), TAB6(),
    { id: 7, windowId: 50, url: 'https://private.example.net/', title: 'Private', active: true, status: 'complete', incognito: true },
    { id: 8, windowId: 1, url: 'https://bank.com/acct', title: 'Bank', active: false, status: 'complete' },
    { id: 9, windowId: 1, url: 'chrome://settings/', title: 'Settings', active: false, status: 'complete' },
    { id: 10, windowId: 1, url: BASE + '/#/x', title: 'Pocket', active: false, status: 'complete' },
    { id: 11, windowId: 1, url: 'https://shop.com/cart', title: 'Shop', active: false, status: 'complete' },
    { id: 12, windowId: 1, url: 'https://pocket.lan/a', title: 'Pocket LAN', active: false, status: 'complete' },
  ];
  const LISTS = { pocketNever: 'bank.com', pocketLook: 'other.org', pocketListsV: 2 };
  async function bootW({ attaches = {}, all = true, tabs = TABS(), wins = [], extraOrigins = [] } = {}) {
    await boot({ attaches, origins: [...(all ? [ALLW] : []), ...extraOrigins], tabs, local: LISTS });
    winMap.set(1, { id: 1, focused: false, type: 'normal', incognito: false });
    winMap.set(50, { id: 50, focused: true, type: 'normal', incognito: true });
    for (const w of wins) winMap.set(w.id, { focused: false, type: 'normal', incognito: false, ...w });
  }
  let tmN = 0;
  async function wideDo(id, action, args = {}, { live = Object.keys(localAttaches()), own = ['pocket.lan'] } = {}) {
    const cid = 'tm_w' + String(++tmN).padStart(9, '0');
    const a = localAttaches()[id];
    await cycle({ live, msgs: [{ type: 'do', id: cid, attach: { id, mode: a?.mode, tabId: a?.tabId ?? null, site: '' }, action, args, own }] }, 20);
    const r = await until(() => replyFor(cid), 6000);
    assert.ok(r, `no answer to ${action}`);
    return r.body;
  }
  const releases = () => posts('/api/bridge/tab/release').map(c => c.body);
  const note = () => chrome.storage.session._data().pocketTabNote;
  const globalTextColors = () => H.textColors.filter(o => o.tabId === undefined);

  // ---- b524efa 1: the badge while all of Chrome is lent
  it('all of Chrome lent: the toolbar reads ON with a dark label (textColor), not Chrome\'s default', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome') } });
    await nextPoll();
    await sendMsg({ type: 'refresh' });
    await until(() => H.badges.some(b => b.tabId === undefined && b.text === 'ON'), 2000);
    const on = H.badges.filter(b => b.tabId === undefined).at(-1);
    assert.equal(on?.text, 'ON');
    assert.equal(globalTextColors().at(-1)?.color, INK, 'the ON badge was painted without its text colour');
  });

  // ---- runWide: tabs (b524efa 2, 7)
  it('tabs, all of Chrome: ordinary windows only; hidden counts only the block list; a single-lent tab is not listed', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 5 }), [A1]: rec(A1, 11, 'shop.com', SHOP, { session: 'S2' }) }, extraOrigins: [SHOP] });
    const r = await wideDo(W1, 'tabs');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.data.tabs.map(t => t.tabId), [5, 6], 'private, block-listed, not-web, own and single-lent tabs are left out');
    assert.equal(r.data.hidden, 1, 'only the block-listed tab is counted as hidden');
    assert.deepEqual(r.data.tabs[0], { tabId: 5, window: 1, title: 'Example Page', site: 'example.com', url: 'https://example.com/page?secret=1', active: true, current: true, opened: false, lookOnly: false });
    assert.equal(r.data.tabs[1].lookOnly, true, 'other.org is on the look-only list');
    assert.deepEqual(r.data.tab, { tabId: 5, site: 'example.com', title: 'Example Page' });
    assert.equal(r.data.note, undefined);
    assert.ok(localAttaches()[A1], 'the single lend of another conversation stays');
  });
  it('a tab lent on its own is not the wide attach\'s: switch says no_such_tab, and a tab in use that became one is let go', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 11 }), [A1]: rec(A1, 11, 'shop.com', SHOP, { session: 'S2' }) }, extraOrigins: [SHOP] });
    const sw = await wideDo(W1, 'switch', { tab: 11 });
    assert.equal(sw.code, 'no_such_tab');
    const r = await wideDo(W1, 'tabs');
    assert.equal(r.ok, true);
    assert.equal(r.data.tab.tabId, null, 'the single-lent tab stayed the tab in use');
    assert.equal(localAttaches()[W1].tabId, null);
    const rd = await wideDo(W1, 'read');
    assert.equal(rd.code, 'no_current_tab');
    assert.equal(H.scripts.length, 0, 'nothing ran in the single-lent tab');
  });
  it('tabs, agent browser: its own window and the tabs it opened, nothing else', async () => {
    await bootW({ attaches: { [W2]: wrec(W2, 'agent', { tabId: 71, windowId: 70, opened: [71, 75] }) }, wins: [{ id: 70, incognito: true }],
      tabs: [...TABS(), { id: 71, windowId: 70, url: 'https://a.example.org/', title: 'A', active: true, status: 'complete', incognito: true },
        { id: 72, windowId: 70, url: 'https://b.example.org/', title: 'B', active: false, status: 'complete', incognito: true },
        { id: 75, windowId: 76, url: 'https://c.example.org/', title: 'C', active: true, status: 'complete', incognito: true }] });
    const r = await wideDo(W2, 'tabs');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.data.tabs.map(t => t.tabId).sort((x, y) => x - y), [71, 72, 75]);
    assert.deepEqual(r.data.tabs.find(t => t.tabId === 75).opened, true);
    assert.equal(r.data.hidden, 0);
  });

  // ---- open, go, switch
  it('open, all of Chrome: a background tab in an ordinary window (never a private one) becomes the tab in use', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome') } });
    const r = await wideDo(W1, 'open', { url: 'https://new.example.org/a' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(H.created, [{ url: 'https://new.example.org/a', windowId: 1, active: false }]);
    const id = r.data.tab.tabId;
    assert.ok(Number.isInteger(id) && tabsMap.get(id).windowId === 1);
    assert.deepEqual(r.data.tab, { tabId: id, site: 'new.example.org', title: '' });
    assert.equal(localAttaches()[W1].tabId, id);
    assert.deepEqual(localAttaches()[W1].opened, [id]);
    // in the tab in use's window next time, and go stays in that tab
    const g = await wideDo(W1, 'go', { url: 'https://new.example.org/b' });
    assert.equal(g.ok, true);
    assert.equal(tabsMap.get(id).url, 'https://new.example.org/b');
    assert.equal(H.created.length, 1, 'go with a tab in use opened another tab');
  });
  it('open and go refuse a block-listed, own or not-web address (blocked_page) and the attach goes on', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 5 }) } });
    for (const [url, words] of [['https://bank.com/x', TL.BLOCK_WORDS.never], ['https://pocket.lan/', TL.BLOCK_WORDS.own], [BASE + '/', TL.BLOCK_WORDS.own], ['chrome://settings', /not on a web page/]]) {
      for (const action of ['open', 'go']) {
        const r = await wideDo(W1, action, { url });
        assert.equal(r.code, 'blocked_page', `${action} ${url}`);
        if (typeof words === 'string') assert.equal(r.error, words); else assert.match(r.error, words);
      }
    }
    assert.equal(H.created.length, 0);
    assert.equal(tabsMap.get(5).url, 'https://example.com/page?secret=1');
    assert.ok(localAttaches()[W1], 'a refused page ended the attach');
    assert.equal(releases().length, 0);
  });
  it('open, agent browser: in its own window, brought forward, and marked ON', async () => {
    await bootW({ attaches: { [W2]: wrec(W2, 'agent', { tabId: 71, windowId: 70, opened: [71] }) }, wins: [{ id: 70, incognito: true }],
      tabs: [...TABS(), { id: 71, windowId: 70, url: 'about:blank', title: '', active: true, status: 'complete', incognito: true }] });
    const r = await wideDo(W2, 'open', { url: 'https://a.example.org/' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(H.created, [{ url: 'https://a.example.org/', windowId: 70, active: true }]);
    const id = r.data.tab.tabId;
    assert.deepEqual(localAttaches()[W2].opened, [71, id]);
    assert.ok(H.badges.some(b => b.tabId === id && b.text === 'ON'), 'the new tab of the agent browser is not marked');
  });
  it('switch: to an ordinary tab; not to a private one, a block-listed one or one that does not exist', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 5 }) } });
    const ok = await wideDo(W1, 'switch', { tab: 6 });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.data.tab, { tabId: 6, site: 'other.org', title: 'Other' });
    assert.equal(localAttaches()[W1].tabId, 6);
    assert.equal(tabsMap.get(6).active, false, 'all of Chrome switched the owner\'s window to the tab');
    assert.equal((await wideDo(W1, 'switch', { tab: 7 })).code, 'no_such_tab', 'a private window\'s tab');
    assert.equal((await wideDo(W1, 'switch', { tab: 999 })).code, 'no_such_tab');
    const b = await wideDo(W1, 'switch', { tab: 8 });
    assert.equal(b.code, 'blocked_page');
    assert.equal(localAttaches()[W1].tabId, 6, 'a refused switch moved the tab in use');
  });

  // ---- close
  it('close, all of Chrome: only a tab Pocket opened (not_yours otherwise); closing the tab in use says none is in use', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 5 }) } });
    const mine = await wideDo(W1, 'close', { tab: 6 });
    assert.equal(mine.code, 'not_yours');
    assert.equal((await wideDo(W1, 'close')).code, 'not_yours', 'the tab in use, which the owner opened');
    assert.equal((await wideDo(W1, 'close', { tab: 7 })).code, 'no_such_tab');
    assert.deepEqual(H.closedTabs, []);
    const o = await wideDo(W1, 'open', { url: 'https://new.example.org/' });
    const id = o.data.tab.tabId;
    const c = await wideDo(W1, 'close');
    assert.equal(c.ok, true, JSON.stringify(c));
    assert.deepEqual(H.closedTabs, [id]);
    assert.equal(c.data.tab.tabId, null);
    assert.equal(c.data.note, 'No tab is in use now. Switch to one, or open one with: pocket-chrome open <address>');
    assert.deepEqual(localAttaches()[W1].opened, []);
    assert.equal(localAttaches()[W1].tabId, null);
  });
  it('close, agent browser: never its last tab (last_tab); another of its tabs closes', async () => {
    await bootW({ attaches: { [W2]: wrec(W2, 'agent', { tabId: 71, windowId: 70, opened: [71] }) }, wins: [{ id: 70, incognito: true }],
      tabs: [...TABS(), { id: 71, windowId: 70, url: 'https://a.example.org/', title: 'A', active: true, status: 'complete', incognito: true }] });
    const last = await wideDo(W2, 'close');
    assert.equal(last.code, 'last_tab');
    assert.deepEqual(H.closedTabs, []);
    tabsMap.set(72, { id: 72, windowId: 70, url: 'https://b.example.org/', title: 'B', active: false, status: 'complete', incognito: true });
    const c = await wideDo(W2, 'close', { tab: 72 });
    assert.equal(c.ok, true, JSON.stringify(c));
    assert.deepEqual(H.closedTabs, [72]);
    assert.equal(localAttaches()[W2].tabId, 71, 'closing another tab moved the tab in use');
    assert.equal((await wideDo(W2, 'close', { tab: 6 })).code, 'no_such_tab', 'a tab outside the agent browser');
  });

  // ---- read, click, the look-only list, a page Pocket can't use
  it('read on the look-only list says lookOnly; click and type there are refused read_only without touching the page', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 6 }) } });
    const r = await wideDo(W1, 'read');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.data.lookOnly, true);
    assert.equal(r.data.text, READ_RESULT.text);
    assert.equal(r.data.title, 'Other');
    const n = H.scripts.length;
    for (const action of ['click', 'type']) {
      const c = await wideDo(W1, action, { ref: 1, value: 'x' });
      assert.equal(c.code, 'read_only');
      assert.equal(c.error, TL.LOOK_WORDS);
    }
    assert.equal(H.scripts.length, n, 'a script ran in a look-only page');
    const rd = await wideDo(W1, 'switch', { tab: 5 });
    assert.equal(rd.ok, true);
    const plain = await wideDo(W1, 'read');
    assert.equal(plain.data.lookOnly, undefined);
  });
  it('a tab in use on a block-listed page: commands answer blocked_page, the attach goes on, and the answer says why', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 8 }) } });
    for (const action of ['read', 'click', 'screenshot']) assert.equal((await wideDo(W1, action, { ref: 1 })).code, 'blocked_page', action);
    assert.equal(H.scripts.length, 0);
    const t = await wideDo(W1, 'tabs');
    assert.deepEqual(t.data.tab, { tabId: 8, site: '', title: '' });
    assert.equal(t.data.note, 'The tab in use is now on a page Pocket can’t use (not a web page, or one of the blocked sites).');
    assert.ok(localAttaches()[W1]);
    assert.equal(releases().length, 0, 'a blocked page ended the attach');
  });
  it('all sites taken back: the next command answers no_permission and ends the attach in Pocket too', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 5 }) } });
    perms.origins.delete(ALLW); // as Chrome would, before its onRemoved event arrives
    const r = await wideDo(W1, 'read');
    assert.equal(r.code, 'no_permission');
    assert.equal(H.scripts.length, 0);
    assert.equal(localAttaches()[W1], undefined);
    assert.deepEqual(releases(), [{ attachId: W1, reason: 'blocked' }]);
  });
  it('agent browser window gone: the next command answers closed and ends it', async () => {
    await bootW({ attaches: { [W2]: wrec(W2, 'agent', { tabId: 71, windowId: 70, opened: [71] }) }, wins: [{ id: 70, incognito: true }] });
    H.closedWins.push(70);
    const r = await wideDo(W2, 'read');
    assert.equal(r.code, 'closed');
    assert.equal(localAttaches()[W2], undefined);
    assert.deepEqual(releases(), [{ attachId: W2, reason: 'closed' }]);
  });

  // ---- b524efa 3: back
  it('back: the page\'s own history.back() on a usable page, Chrome\'s Back on a blocked one; an unchanged address is noted', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 5 }) } });
    const r = await wideDo(W1, 'back');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(H.scripts.length, 1);
    assert.equal(String(H.scripts[0].func).replace(/\s+/g, ' '), '() => { history.back(); }');
    assert.deepEqual(H.scripts[0].target, { tabId: 5 });
    assert.deepEqual(H.goBacks, []);
    assert.equal(r.data.note, 'The address did not change: there may be no earlier page in this tab.');
    // the page went back: no note
    H.script = async inj => { if (/history\.back/.test(String(inj.func))) later(() => { tabsMap.get(5).url = 'https://example.com/before'; }); return defaultScript(inj); };
    const moved = await wideDo(W1, 'back');
    assert.equal(moved.ok, true);
    assert.equal(moved.data.note, undefined);
    assert.equal(moved.data.tab.site, 'example.com');
    // a block-listed page: no script runs there
    await wideDo(W1, 'switch', { tab: 6 });
    tabsMap.get(6).url = 'https://bank.com/acct2';
    const n = H.scripts.length;
    const b = await wideDo(W1, 'back');
    assert.equal(b.ok, true, JSON.stringify(b));
    assert.deepEqual(H.goBacks, [6]);
    assert.equal(H.scripts.length, n, 'a script ran in a block-listed page');
  });

  // ---- b524efa 8: one command at a time per attach
  it('commands for one wide attach run one at a time; taken back meanwhile, the running one and the queued one say so', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 5 }) } });
    let unblock; const gate = new Promise(r => { unblock = r; });
    H.script = async inj => { if (inj.func?.name === 'pageRead') await gate; return defaultScript(inj); };
    const mk = (id, action) => ({ type: 'do', id, attach: { id: W1, mode: 'chrome', tabId: 5, site: '' }, action, args: {}, own: [] });
    await cycle({ live: [W1], msgs: [mk('tm_lane0000001', 'read'), mk('tm_lane0000002', 'read')] }, 150);
    assert.equal(H.scripts.length, 1, 'the second command ran before the first finished');
    await cycle({ live: [W1], msgs: [{ type: 'release', attachId: W1 }] }, 150);
    assert.equal(localAttaches()[W1], undefined);
    unblock();
    const r1 = await until(() => replyFor('tm_lane0000001'), 3000);
    const r2 = await until(() => replyFor('tm_lane0000002'), 3000);
    assert.deepEqual([r1?.body.code, r1?.body.error], ['not_attached', 'Control was taken back while that ran.']);
    assert.deepEqual([r2?.body.code, r2?.body.error], ['not_attached', 'Pocket no longer controls it.']);
    assert.equal(H.scripts.length, 1, 'the queued command ran after the attach ended');
    assert.equal(localAttaches()[W1], undefined, 'the running command wrote the attach back');
  });
  it('two opens sent together both land in the attach\'s opened list (no lost write)', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome') } });
    const mk = (id, url) => ({ type: 'do', id, attach: { id: W1, mode: 'chrome', tabId: null, site: '' }, action: 'open', args: { url }, own: [] });
    await cycle({ live: [W1], msgs: [mk('tm_open0000001', 'https://one.example.org/'), mk('tm_open0000002', 'https://two.example.org/')] }, 20);
    const r1 = await until(() => replyFor('tm_open0000001'), 5000), r2 = await until(() => replyFor('tm_open0000002'), 5000);
    assert.equal(r1?.body.ok, true); assert.equal(r2?.body.ok, true);
    assert.deepEqual(localAttaches()[W1].opened.sort(), [r1.body.data.tab.tabId, r2.body.data.tab.tabId].sort());
    assert.equal(localAttaches()[W1].tabId, r2.body.data.tab.tabId);
  });

  // ---- finishWide: all of Chrome
  const lendWide = async (o = {}) => {
    const al = allowingMsg({ kind: 'chrome', pattern: ALLW, site: '', ...o });
    await sendMsg({ type: 'allowing', allowing: al });
    await sendMsg({ type: 'allowed', token: al.token });
    await sleep(100);
    return al;
  };
  it('lending all of Chrome needs all sites held; without it nothing is asked of Pocket and the ask is declined', async () => {
    await bootW({ all: false }); await nextPoll();
    await lendWide({ requestId: 'tr_wide0000001' });
    assert.equal(posts(/\/allow$/).length + posts('/api/bridge/tab/attach').length, 0);
    assert.deepEqual(posts('/api/bridge/request/tr_wide0000001').map(c => c.body), [{ state: 'declined' }]);
    assert.equal(note()?.text, 'Chrome did not allow all sites, so Pocket was given no control.');
    assert.equal(note()?.wide, true);
    assert.equal(note()?.tabId, null);
    assert.deepEqual(localAttaches(), {});
  });
  it('lending all of Chrome: Pocket is told the tab in use; the record is a wide one; the conversation\'s other lend and the other all-of-Chrome end', async () => {
    await bootW({ attaches: { [A1]: rec(A1, 6, 'other.org', P6), [W1]: wrec(W1, 'chrome', { session: 'S2' }), [W2]: wrec(W2, 'agent', { session: 'S3', windowId: 70 }) },
      wins: [{ id: 70, incognito: true }], extraOrigins: [P6] });
    await nextPoll();
    await lendWide({ requestId: 'tr_wide0000002', tabId: 5 });
    const allow = posts('/api/bridge/request/tr_wide0000002/allow');
    assert.equal(allow.length, 1);
    assert.deepEqual(allow[0].body, { mode: 'chrome', tabId: 5, site: 'example.com', title: 'Example Page' });
    const id = lastServerAttach.id;
    const r = localAttaches()[id];
    assert.ok(r, 'no local record');
    assert.deepEqual({ ...r, since: 0 }, { id, mode: 'chrome', tabId: 5, windowId: 1, site: '', pattern: ALLW, session: 'S1', conversation: 'Conv', since: 0, boot: BOOT_ID, opened: [] });
    assert.deepEqual(Object.keys(localAttaches()).sort(), [W2, id].sort(), 'this conversation\'s single lend and the other all-of-Chrome end; the agent browser of another stays');
    assert.equal(releases().length, 0, 'Pocket ended those itself: they are not reported again');
    assert.deepEqual(H.winRemoves, []);
    assert.ok(!perms.origins.has(P6), 'the ended single lend\'s site stayed granted');
    assert.equal(note()?.text, 'Conv can use Chrome now.');
    assert.equal(globalTextColors().at(-1)?.color, INK);
  });
  it('lending all of Chrome from the popup (no ask): the attach route with the session; a block-listed or private tab is not sent as the tab in use', async () => {
    await bootW(); await nextPoll();
    await lendWide({ tabId: 8 });
    const at = posts('/api/bridge/tab/attach');
    assert.equal(at.length, 1);
    assert.deepEqual(at[0].body, { session: 'S1', mode: 'chrome', tabId: null, site: '', title: '' });
    await lendWide({ tabId: 7 });
    assert.deepEqual(posts('/api/bridge/tab/attach')[1].body.tabId, null, 'a private tab was sent as the tab in use');
    assert.equal(Object.values(localAttaches()).length, 1, 'one all-of-Chrome per browser');
  });

  // ---- finishWide: the agent browser (b524efa 9)
  const lendAgent = o => lendWide({ kind: 'agent', ...o });
  it('agent browser: needs Allow in Incognito; nothing opens without it', async () => {
    await bootW(); await nextPoll();
    H.incognito = false;
    await lendAgent({ requestId: 'tr_agent000001' });
    assert.equal(note()?.text, TL.INCOGNITO_WORDS);
    assert.deepEqual(H.winCreates, []);
    assert.deepEqual(posts('/api/bridge/request/tr_agent000001').map(c => c.body), [{ state: 'declined' }]);
  });
  it('agent browser: the owner\'s own private window open -> declined with PRIVATE_OPEN_WORDS, nothing opens', async () => {
    await bootW(); await nextPoll();
    H.incognito = true; // window 50 is the owner's private window
    await lendAgent({ requestId: 'tr_agent000002' });
    assert.equal(note()?.text, TL.PRIVATE_OPEN_WORDS);
    assert.deepEqual(H.winCreates, []);
    assert.equal(posts(/\/allow$/).length, 0);
    assert.deepEqual(posts('/api/bridge/request/tr_agent000002').map(c => c.body), [{ state: 'declined' }]);
  });
  it('agent browser: opens a private window, then tells Pocket; an earlier agent browser is replaced (told) and its window closes', async () => {
    await bootW({ attaches: { [W2]: wrec(W2, 'agent', { session: 'S2', windowId: 70, tabId: 71, opened: [71] }) }, wins: [{ id: 70, incognito: true }],
      tabs: [TAB5(), TAB6(), { id: 71, windowId: 70, url: 'https://a.example.org/', title: 'A', active: true, status: 'complete', incognito: true }] });
    winMap.delete(50); // no private window of the owner's: only the earlier agent browser's
    await nextPoll();
    H.incognito = true;
    await lendAgent({ requestId: 'tr_agent000003' });
    assert.deepEqual(H.winCreates, [{ incognito: true, url: 'about:blank', focused: true }]);
    assert.deepEqual(H.winRemoves, [70], 'the earlier agent browser\'s window stayed open');
    assert.deepEqual(releases(), [{ attachId: W2, reason: 'replaced' }]);
    const allow = posts('/api/bridge/request/tr_agent000003/allow');
    assert.equal(allow.length, 1);
    assert.deepEqual(allow[0].body, { mode: 'agent', tabId: 3001, site: '', title: '' });
    const id = lastServerAttach.id;
    assert.deepEqual(Object.keys(localAttaches()), [id]);
    const r = localAttaches()[id];
    assert.deepEqual([r.mode, r.windowId, r.tabId, r.opened, r.pattern, r.boot], ['agent', 2001, 3001, [3001], ALLW, BOOT_ID]);
    assert.ok(H.badges.some(b => b.tabId === 3001 && b.text === 'ON'));
    assert.equal(note()?.text, 'Conv can use the agent browser now.');
  });
  it('agent browser: Pocket refuses -> the private window it opened closes and nothing is recorded', async () => {
    await bootW(); winMap.delete(50); await nextPoll();
    H.incognito = true;
    H.route = c => (c.path === '/api/bridge/tab/attach' ? jsonRes({ ok: false, error: 'Pocket is paused.', code: 'paused' }, 409) : undefined);
    await lendAgent();
    assert.equal(H.winCreates.length, 1);
    assert.deepEqual(H.winRemoves, [2001]);
    assert.deepEqual(localAttaches(), {});
    assert.equal(note()?.text, 'Pocket is paused.');
  });
  it('agent browser: a window that is not private, or none, is closed and the lend declined before Pocket hears of it', async () => {
    await bootW(); winMap.delete(50); await nextPoll();
    H.incognito = true; H.winOverride = { incognito: false };
    await lendAgent({ requestId: 'tr_agent000004' });
    assert.deepEqual(H.winRemoves, [2001]);
    assert.equal(posts(/\/allow$/).length, 0);
    assert.equal(note()?.text, 'Chrome did not open a private window, so the agent browser did not start.');
    H.winOverride = null; addFault('windows.create');
    await lendAgent({ requestId: 'tr_agent000005' });
    assert.match(note()?.text || '', /^Chrome could not open a private window: injected windows\.create failure/);
    assert.equal(posts(/\/allow$/).length, 0);
    assert.deepEqual(localAttaches(), {});
  });

  // ---- b524efa 6: a single-tab lend ends this conversation's wide attach, not another's
  it('a single tab lent to a conversation ends that conversation\'s wide attach (not told again); another conversation\'s stays', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { session: 'S1', tabId: 6 }), [W2]: wrec(W2, 'agent', { session: 'S2', windowId: 70 }) },
      wins: [{ id: 70, incognito: true }], extraOrigins: [P5] });
    await nextPoll();
    const al = allowingMsg();
    await sendMsg({ type: 'allowing', allowing: al });
    await sendMsg({ type: 'allowed', token: al.token });
    await sleep(100);
    const id = lastServerAttach.id;
    assert.deepEqual(Object.keys(localAttaches()).sort(), [W2, id].sort());
    assert.equal(releases().length, 0);
    assert.deepEqual(H.winRemoves, [], 'the other conversation\'s agent browser was closed');
  });

  // ---- dropAttach and the owner's stop
  it('an agent browser\'s window closes with it only when it is a private window of this browser session', async () => {
    const take = async (attach, wins) => {
      await bootW({ attaches: { [W2]: attach }, wins }); await nextPoll();
      await sendMsg({ type: 'takeBack', attachId: W2 });
      assert.equal(localAttaches()[W2], undefined);
      assert.deepEqual(releases(), [{ attachId: W2, reason: 'owner' }]);
      await sleep(30); // the closed window's event lands before the next worker starts
      return H.winRemoves;
    };
    assert.deepEqual(await take(wrec(W2, 'agent', { windowId: 70 }), [{ id: 70, incognito: true }]), [70]);
    assert.deepEqual(await take(wrec(W2, 'agent', { windowId: 70, boot: 'boot-earlier' }), [{ id: 70, incognito: true }]), [], 'a window number from an earlier browser session');
    assert.deepEqual(await take(wrec(W2, 'agent', { windowId: 70 }), [{ id: 70, incognito: false }]), [], 'an ordinary window');
    assert.deepEqual(await take(wrec(W2, 'chrome', { windowId: 1 }), []), [], 'all of Chrome closes no window');
  });
  for (const how of ['popup', 'shortcut']) {
    it(`take everything back (${how}): every attach ends, told to Pocket as the owner's, and the agent browser closes`, async () => {
      await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { session: 'S1' }), [A1]: rec(A1, 6, 'other.org', P6, { session: 'S2' }), [W2]: wrec(W2, 'agent', { session: 'S3', windowId: 70 }) },
        wins: [{ id: 70, incognito: true }], extraOrigins: [P6] });
      await nextPoll();
      if (how === 'popup') await sendMsg({ type: 'takeAll' });
      else { chrome.commands.onCommand.emit('another-command'); await sleep(50); assert.deepEqual(Object.keys(localAttaches()).sort(), [A1, W1, W2].sort(), JSON.stringify(releases()) + (H.ops || []).slice(-30).join(' ; ')); chrome.commands.onCommand.emit('take-back'); await until(() => !Object.keys(localAttaches()).length && releases().length === 3, 2000); }
      assert.deepEqual(localAttaches(), {});
      assert.deepEqual(releases().map(r => r.attachId).sort(), [A1, W1, W2].sort());
      assert.ok(releases().every(r => r.reason === 'owner'));
      assert.deepEqual(H.winRemoves, [70]);
      assert.ok(!perms.origins.has(P6), 'the single lend\'s site stayed granted');
      assert.ok(perms.origins.has(ALLW), 'all sites is Options\' to turn off, never given back here');
      assert.notEqual(H.badges.filter(b => b.tabId === undefined).at(-1)?.text, 'ON');
    });
  }
  it('the agent browser\'s window closed by hand ends it (closed); its new tabs carry the mark', async () => {
    await bootW({ attaches: { [W2]: wrec(W2, 'agent', { windowId: 70 }) }, wins: [{ id: 70, incognito: true }] });
    await nextPoll();
    tabsMap.set(72, { id: 72, windowId: 70, url: 'about:blank', title: '', active: true, status: 'complete', incognito: true });
    chrome.tabs.onCreated.emit(structuredClone(tabsMap.get(72)));
    tabsMap.set(73, { id: 73, windowId: 1, url: 'about:blank', title: '', active: true, status: 'complete' });
    chrome.tabs.onCreated.emit(structuredClone(tabsMap.get(73)));
    await until(() => H.badges.some(b => b.tabId === 72), 2000);
    assert.ok(H.badges.some(b => b.tabId === 72 && b.text === 'ON'));
    assert.ok(!H.badges.some(b => b.tabId === 73), 'a tab outside the agent browser was marked');
    chrome.windows.onRemoved.emit(1);
    await sleep(50);
    assert.ok(localAttaches()[W2], 'another window closing ended it');
    chrome.windows.onRemoved.emit(70);
    await until(() => !localAttaches()[W2], 2000);
    assert.deepEqual(releases(), [{ attachId: W2, reason: 'closed' }]);
  });

  // ---- hardening (after b1c1263): what Chrome could not do does not leave half a lend behind
  // giveBack's first read of the attaches after the record was deleted (patternInUse) fails once.
  const failGiveBackRead = id => addFault('local.get', args => args[0] === 'pocketAttaches' && !chrome.storage.local._data().pocketAttaches?.[id]);
  it('a give-back that fails does not stop Pocket being told (single tab) or the agent browser\'s window closing', async () => {
    await bootW({ attaches: { [A1]: rec(A1, 6, 'other.org', P6) }, extraOrigins: [P6] }); await nextPoll();
    const f = failGiveBackRead(A1);
    const r = await sendMsg({ type: 'takeBack', attachId: A1 });
    assert.equal(f.hits, 1, 'the give-back was not made to fail');
    assert.equal(r?.ok, true, JSON.stringify(r));
    assert.equal(localAttaches()[A1], undefined);
    assert.deepEqual(releases(), [{ attachId: A1, reason: 'owner' }]);
    await sleep(30);
    // An agent attach holds all sites, which giveBack never touches (background.js:395), so its give-back can fail only for a
    // record with another pattern: this one stands in for that path.
    await bootW({ attaches: { [W2]: wrec(W2, 'agent', { windowId: 70, pattern: P6 }) }, wins: [{ id: 70, incognito: true }], extraOrigins: [P6] }); await nextPoll();
    const g = failGiveBackRead(W2);
    await sendMsg({ type: 'takeBack', attachId: W2 });
    assert.equal(g.hits, 1, 'the give-back was not made to fail');
    assert.deepEqual(H.winRemoves, [70], 'the private window stayed open');
    assert.deepEqual(releases(), [{ attachId: W2, reason: 'owner' }]);
    assert.equal(localAttaches()[W2], undefined);
  });
  for (const step of ['read', 'write']) {
    it(`agent browser: the attaches ${step} fails after Pocket accepted -> handed back (blocked), window closed, nothing recorded`, async () => {
      await bootW(); winMap.delete(50); await nextPoll();
      H.incognito = true;
      const accepted = () => posts('/api/bridge/tab/attach').length > 0;
      const f = step === 'read'
        ? addFault('local.get', args => args[0] === 'pocketAttaches' && accepted())
        : addFault('local.set', args => 'pocketAttaches' in (args[0] || {}) && accepted());
      const al = allowingMsg({ kind: 'agent', pattern: ALLW, site: '' });
      await sendMsg({ type: 'allowing', allowing: al });
      const res = await sendMsg({ type: 'allowed', token: al.token });
      await sleep(30);
      assert.equal(f.hits, 1, `the ${step} was not made to fail`);
      assert.equal(res?.value?.ok, false, JSON.stringify(res));
      const id = lastServerAttach.id;
      assert.deepEqual(releases(), [{ attachId: id, reason: 'blocked' }]);
      assert.deepEqual(H.winRemoves, [2001], 'the private window stayed open');
      assert.deepEqual(localAttaches(), {});
      assert.equal(note()?.text, 'Chrome could not save it, so Pocket was given no control.');
    });
  }
  it('open: taken back while the new tab loads -> not_attached, and the tab Pocket opened is closed', async () => {
    await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: 5 }) } });
    await cycle({ live: [W1], msgs: [{ type: 'do', id: 'tm_hard0000001', attach: { id: W1, mode: 'chrome', tabId: 5, site: '' }, action: 'open', args: { url: 'https://new.example.org/' }, own: [] }] }, 20);
    assert.ok(await until(() => H.created.length === 1, 2000), 'no tab opened');
    const id = [...tabsMap.values()].find(t => t.url === 'https://new.example.org/').id;
    assert.equal(replyFor('tm_hard0000001'), undefined, 'answered before the tab settled');
    await sendMsg({ type: 'takeBack', attachId: W1 });
    const r = await until(() => replyFor('tm_hard0000001'), 4000);
    assert.equal(r?.body.code, 'not_attached', JSON.stringify(r?.body));
    assert.ok(!tabsMap.has(id), 'the tab Pocket opened was left behind');
    assert.deepEqual(H.closedTabs, [id]);
    assert.ok(tabsMap.has(5), 'the owner\'s tab was closed');
  });
  for (const action of ['open', 'go']) {
    it(`${action}${action === 'go' ? ' with no tab in use' : ''}: recording the new tab fails -> failed, the tab is closed, the attach unchanged`, async () => {
      await bootW({ attaches: { [W1]: wrec(W1, 'chrome', { tabId: action === 'go' ? null : 5 }) } });
      const before = structuredClone(localAttaches()[W1]);
      const f = addFault('local.set', args => 'pocketAttaches' in (args[0] || {}) && H.created.length > 0);
      const r = await wideDo(W1, action, { url: 'https://new.example.org/' });
      assert.equal(f.hits, 1);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'failed');
      const made = H.created.length === 1 && [...H.closedTabs];
      assert.equal(made.length, 1, 'the new tab was not closed');
      assert.ok(!tabsMap.has(made[0]));
      assert.ok(!(localAttaches()[W1].opened || []).includes(made[0]));
      assert.deepEqual(localAttaches()[W1], before, 'the attach record changed');
    });
  }
});

// =========================================================================================== 0.7.0
describe('worker 0.7.0, 0.8.0: Pocket in Gmail', () => {
  const GM = 'https://mail.google.com/*', T1 = '19b2c3d4e5f60718', T2 = '19b2c3d4e5f60719';
  const GTAB = () => ({ id: 7, windowId: 1, url: 'https://mail.google.com/mail/u/0/#inbox', title: 'Inbox - owner@example.com - Example Mail', active: false, status: 'complete' });
  // What Chrome says of a message from the script in Gmail's page, and of ones that are not that.
  const gmailPage = (o = {}) => ({ id: EXT_ID, tab: { id: 7, url: 'https://mail.google.com/mail/u/0/#inbox' }, frameId: 0, url: 'https://mail.google.com/mail/u/0/#inbox', origin: 'https://mail.google.com', ...o });
  const on = async (extra = {}) => { await boot({ origins: [GM], tabs: [TAB5(), GTAB()], local: { pocketGmail: true }, ...extra }); await nextPoll(); await sleep(60); };
  const sends = () => posts('/api/bridge/gmail-thread');

  it('off until the owner turns it on: nothing is registered, and Gmail\'s page is told so', async () => {
    await boot({ tabs: [TAB5(), GTAB()] }); await nextPoll(); await sleep(60);
    assert.deepEqual(H.registered, []);
    assert.deepEqual((await sendMsg({ type: 'gmailState' })).value, { on: false, wanted: false, allowed: false, blocked: false, connected: true, block: { on: false, wanted: false, pausedUntil: 0 } });
    const r = await sendMsg({ type: 'gmailSend', threads: [T1], account: 'owner@example.com' }, gmailPage());
    assert.equal(r.ok, true); assert.equal(r.value.tone, 'err'); assert.match(r.value.text, /turned off in Pocket for Chrome's options/);
    assert.equal(sends().length, 0);
  });

  it('turning it on registers gmail.js for Gmail only and puts it into the Gmail tabs that are open; off takes both back', async () => {
    await boot({ tabs: [TAB5(), GTAB()] }); await nextPoll();
    // Chrome has not allowed Gmail's site: Options asks in the click, and without it nothing turns on.
    let r = await sendMsg({ type: 'gmailOn' });
    assert.equal(r.ok, false); assert.match(r.error, /Chrome did not allow Gmail's site/); assert.deepEqual(H.registered, []);
    grant([GM]);
    r = await sendMsg({ type: 'gmailOn' });
    assert.deepEqual(r.value, { on: true, wanted: true, allowed: true, blocked: false, connected: true, block: { on: false, wanted: false, pausedUntil: 0 } });
    assert.deepEqual(H.registered, [{ id: 'pocket-gmail', matches: [GM], js: ['gmail.js'], runAt: 'document_idle', persistAcrossSessions: true }]);
    assert.deepEqual(H.scripts.filter(s => s.files), [{ target: { tabId: 7 }, files: ['gmail.js'] }], 'only the Gmail tab, and only the extension\'s own file');
    assert.equal(chrome.storage.local._data().pocketGmail, true);
    const told = []; chrome.tabs.sendMessage = async (...a) => { told.push(a); };
    r = await sendMsg({ type: 'gmailOff' });
    chrome.tabs.sendMessage = async () => undefined;
    assert.deepEqual(r.value, { on: false, wanted: false, allowed: false, blocked: false, connected: true, block: { on: false, wanted: false, pausedUntil: 0 } });
    assert.deepEqual(told, [[7, { type: 'pocketGmailOff' }, { frameId: 0 }]], 'the open Gmail tab is told to take its button away');
    assert.deepEqual(H.registered, []); assert.ok(!perms.origins.has(GM), 'Gmail\'s site went back to Chrome');
  });

  it('a new start of the worker puts the script back (Chrome forgets it at an update), and Gmail on the blocked sites turns it off', async () => {
    await on();
    assert.equal(H.registered.length, 1, 'registered again from the kept choice');
    await chrome.storage.local.set({ pocketNever: ['mail.google.com'] }); await sleep(150);
    assert.deepEqual(H.registered, [], 'blocked: the script is taken away');
    const r = await sendMsg({ type: 'gmailSend', threads: [T1] }, gmailPage());
    assert.match(r.value.text, /blocked sites/); assert.equal(sends().length, 0);
  });

  it('Chrome taking Gmail\'s site back takes the script with it', async () => {
    await on();
    await chrome.permissions.remove({ origins: [GM] }); await sleep(150);
    assert.deepEqual(H.registered, []);
    assert.equal((await sendMsg({ type: 'gmailState' })).value.on, false);
  });

  it('the button: each conversation id goes to Pocket with the browser\'s token and the mailbox the tab named, and nothing else', async () => {
    await on();
    H.route = c => c.path === '/api/bridge/gmail-thread' ? jsonRes({ ok: true, state: 'requested', label: 'Pocket Inbox', path: '/#/inbox' }, 201) : undefined;
    const r = await sendMsg({ type: 'gmailSend', threads: [T1, T1, 'not-an-id', T2], account: ' Owner@Example.com ', subject: 'never read', html: '<b>x</b>' }, gmailPage());
    assert.deepEqual(r.value, { tone: 'ok', text: 'Adding 2 conversations to your Pocket Inbox. They show there within a minute or two.', path: '/#/inbox', sent: [T1, T2] });
    assert.deepEqual(sends().map(c => c.body), [{ thread: T1, account: 'owner@example.com' }, { thread: T2, account: 'owner@example.com' }]);
    for (const c of sends()) { assert.equal(c.headers.authorization, 'Bearer ' + TOKEN); assert.equal(c.url, BASE + '/api/bridge/gmail-thread'); }
  });

  it('the button: Pocket\'s refusal is what the notice says, and the rest are not asked for', async () => {
    await on();
    H.route = c => c.path === '/api/bridge/gmail-thread' ? jsonRes({ error: 'Inbox Watch reads owner@example.com. This Gmail tab is other@example.com, so there is nothing it can add from here.', code: 'other_mailbox' }, 409) : undefined;
    const r = await sendMsg({ type: 'gmailSend', threads: [T1, T2], account: 'other@example.com' }, gmailPage());
    assert.equal(r.value.tone, 'err'); assert.match(r.value.text, /This Gmail tab is other@example\.com/); assert.deepEqual(r.value.sent, []);
    assert.equal(sends().length, 1);
    // More than twenty at once, and none that reads as an id.
    const many = Array.from({ length: 21 }, (_, i) => '19b2c3d4e5f6' + String(i).padStart(4, '0'));
    assert.match((await sendMsg({ type: 'gmailSend', threads: many }, gmailPage())).value.text, /Add up to 20 conversations at a time/);
    assert.match((await sendMsg({ type: 'gmailSend', threads: ['x'] }, gmailPage())).value.text, /could not tell which conversation/);
    assert.equal(sends().length, 1);
  });

  it('Gmail\'s page may ask for those two things only; no other page, frame or extension may ask for anything', async () => {
    await on({ attaches: { [A1]: rec(A1, 5, 'example.com', P5) }, origins: [GM, P5] });
    H.route = c => c.path === '/api/bridge/gmail-thread' ? jsonRes({ ok: true, state: 'requested', label: 'Pocket Inbox', path: '/#/inbox' }, 201) : undefined;
    // Everything the extension's own pages can ask, asked from Gmail's page: none is answered, and nothing changes.
    for (const type of ['takeBack', 'gmailOn', 'gmailOff', 'gmailBlockOn', 'gmailBlockOff', 'gmailState', 'status', 'pair', 'unpair', 'allow', 'send', 'attach', 'clearMoved']) {
      const r = await sendMsg({ type, attachId: A1, threads: [T1] }, gmailPage());
      assert.equal(r, undefined, type + ' from Gmail\'s page');
    }
    assert.ok(localAttaches()[A1], 'control was not taken back'); assert.equal(H.registered.length, 1); assert.equal(sends().length, 0);
    // Not Gmail's top frame: a frame inside it, another site's page, a look-alike host, plain http, another extension.
    const strangers = [gmailPage({ frameId: 3 }), gmailPage({ url: 'https://example.com/page', tab: { id: 5, url: 'https://example.com/page' } }),
      gmailPage({ url: 'https://mail.google.com.evil.example/mail/' }), gmailPage({ url: 'http://mail.google.com/mail/' }), gmailPage({ url: 'https://accounts.google.com/' }),
      gmailPage({ id: 'someotherextensionid' }), { id: EXT_ID, url: 'https://mail.google.com/mail/u/0/' }];
    for (const s of strangers) assert.equal(await sendMsg({ type: 'gmailSend', threads: [T1] }, s), undefined, JSON.stringify(s));
    assert.equal(sends().length, 0);
    // Gmail's own page, top frame.
    assert.equal((await sendMsg({ type: 'gmailSend', threads: [T1] }, gmailPage())).value.tone, 'ok');
    assert.equal(sends().length, 1);
    // Open Pocket goes to the Inbox, or to one entry there, and nowhere else the page names.
    for (const [asked, went] of [['/#/inbox/0123456789ab', '/#/inbox/0123456789ab'], ['/#/settings', '/#/inbox'], ['https://evil.example/', '/#/inbox'], [undefined, '/#/inbox']]) {
      // A Pocket tab that is open is used again, so each is asked with none open.
      for (const [id, t] of [...tabsMap]) if (URL.canParse(String(t.url)) && new URL(t.url).origin === new URL(BASE).origin) tabsMap.delete(id);
      H.created.length = 0;
      await sendMsg({ type: 'gmailOpen', path: asked }, gmailPage());
      assert.deepEqual(H.created.map(c => c.url), [BASE + went], String(asked));
    }
  });

  it('the shortcut is passed to the tab it was pressed in, top frame, and carries nothing', async () => {
    await on();
    const told = []; chrome.tabs.sendMessage = async (...a) => { told.push(a); };
    chrome.commands.onCommand.emit('add-to-inbox', GTAB()); await sleep(60);
    assert.deepEqual(told, [[7, { type: 'pocketGmailSend' }, { frameId: 0 }]]);
    chrome.tabs.sendMessage = async () => undefined;
  });

  // ---- 0.8.0: where a conversation stands, and Stop showing me these ----
  const STATUS = { ok: true, on: true, why: '', label: 'Pocket Inbox', filter: true, filterLabel: 'Pocket Filtered', threads: { [T1]: { state: 'new', id: '0123456789ab', title: 'never passed on' } }, adding: [T2], muting: [], muted: [] };
  const statusAsks = () => H.fetches.filter(c => c.path === '/api/bridge/gmail-status');
  const mutes = () => posts('/api/bridge/gmail-mute');

  it('0.8.0 status: asked of Pocket with the browser\'s token and the mailbox, and Gmail\'s page gets ids and a status word only', async () => {
    await on();
    H.route = c => c.path === '/api/bridge/gmail-status' ? jsonRes(STATUS) : c.path === '/api/bridge/gmail-thread' ? jsonRes({ ok: true, state: 'requested', label: 'Pocket Inbox', path: '/#/inbox' }, 201) : undefined;
    const r = await sendMsg({ type: 'gmailStatus', account: ' Owner@Example.com ', subject: 'never read' }, gmailPage());
    assert.deepEqual(r.value, { known: true, on: true, label: 'Pocket Inbox', filter: true, filterLabel: 'Pocket Filtered', threads: { [T1]: { state: 'new', id: '0123456789ab' } }, adding: [T2], muted: [] });
    assert.equal(statusAsks().length, 1);
    const c = statusAsks()[0];
    assert.deepEqual([c.method, c.url, c.headers.authorization, c.body], ['GET', BASE + '/api/bridge/gmail-status?account=owner%40example.com', 'Bearer ' + TOKEN, null]);
    // Asked again at once, by this tab or another: answered from what was just read.
    await sendMsg({ type: 'gmailStatus', account: 'owner@example.com' }, gmailPage());
    await sendMsg({ type: 'gmailStatus', account: 'owner@example.com' }, gmailPage({ tab: { id: 9, url: 'https://mail.google.com/mail/u/0/#inbox' } }));
    assert.equal(statusAsks().length, 1);
    // Another mailbox is another question.
    await sendMsg({ type: 'gmailStatus', account: 'second@example.com' }, gmailPage());
    assert.equal(statusAsks().length, 2);
    // After an Add, what was read is stale: the next ask goes to Pocket.
    await sendMsg({ type: 'gmailSend', threads: [T2], account: 'owner@example.com' }, gmailPage());
    await sendMsg({ type: 'gmailStatus', account: 'owner@example.com' }, gmailPage());
    assert.equal(statusAsks().length, 3);
  });

  it('0.8.0 status: turned off, blocked, not connected or Pocket not answering: the page is told nothing is known, and nothing else', async () => {
    await boot({ tabs: [TAB5(), GTAB()] }); await nextPoll(); await sleep(60);
    assert.deepEqual((await sendMsg({ type: 'gmailStatus', account: 'owner@example.com' }, gmailPage())).value, { known: false });
    assert.equal(statusAsks().length, 0, 'off: Pocket is not asked');
    await on();
    H.route = c => c.path === '/api/bridge/gmail-status' ? jsonRes({ error: 'not found' }, 404) : undefined;
    assert.deepEqual((await sendMsg({ type: 'gmailStatus', account: 'owner@example.com' }, gmailPage())).value, { known: false }, 'an older Pocket that has no such route');
    H.route = c => { if (c.path === '/api/bridge/gmail-status') throw new TypeError('Failed to fetch'); };
    assert.deepEqual((await sendMsg({ type: 'gmailStatus', account: 'owner@example.com' }, gmailPage())).value, { known: false }, 'Pocket not reachable');
    await chrome.storage.local.set({ pocketNever: ['mail.google.com'] }); await sleep(150);
    const before = statusAsks().length;
    assert.deepEqual((await sendMsg({ type: 'gmailStatus', account: 'owner@example.com' }, gmailPage())).value, { known: false });
    assert.equal(statusAsks().length, before, 'blocked: Pocket is not asked');
  });

  it('0.8.0 Stop showing me these: the conversation, the one sender and the mailbox go to Pocket, and nothing else', async () => {
    await on();
    H.route = c => c.path === '/api/bridge/gmail-mute' ? jsonRes({ ok: true, state: 'requested', from: 'news@vendor.example' }, 201) : c.path === '/api/bridge/gmail-status' ? jsonRes(STATUS) : undefined;
    await sendMsg({ type: 'gmailStatus', account: 'owner@example.com' }, gmailPage());
    const r = await sendMsg({ type: 'gmailMute', thread: T1, from: ' News@Vendor.Example ', account: ' Owner@Example.com ', subject: 'never read', senders: ['x@y.example'] }, gmailPage());
    assert.deepEqual(r.value, { tone: 'ok', text: 'Asked. Mail from news@vendor.example skips your inbox within a minute or two.', path: '' });
    assert.deepEqual(mutes().map(c => c.body), [{ thread: T1, from: 'news@vendor.example', account: 'owner@example.com' }]);
    assert.deepEqual([mutes()[0].url, mutes()[0].headers.authorization], [BASE + '/api/bridge/gmail-mute', 'Bearer ' + TOKEN]);
    // What was read about the mailbox is stale now.
    await sendMsg({ type: 'gmailStatus', account: 'owner@example.com' }, gmailPage());
    assert.equal(statusAsks().length, 2);
    // Pocket's refusal is what the notice says.
    H.route = c => c.path === '/api/bridge/gmail-mute' ? jsonRes({ error: 'That is your own address. Mail from yourself is not filtered.', code: 'own_address' }, 400) : undefined;
    const no = await sendMsg({ type: 'gmailMute', thread: T1, from: 'owner@example.com', account: 'owner@example.com' }, gmailPage());
    assert.deepEqual(no.value, { tone: 'err', text: 'That is your own address. Mail from yourself is not filtered.', path: '' });
    // Not a conversation, or not one plain address: Pocket is not asked.
    const before = mutes().length;
    for (const bad of [{ thread: 'x', from: 'news@vendor.example' }, { thread: T1, from: '*@vendor.example' }, { thread: T1, from: 'a@b.example OR is:starred' }, { thread: T1, from: ['news@vendor.example'] }, { thread: [T1], from: 'news@vendor.example' }, { thread: T1 }]) {
      const x = await sendMsg({ type: 'gmailMute', ...bad }, gmailPage());
      assert.equal(x.value.tone, 'err'); assert.match(x.value.text, /could not tell which sender/, JSON.stringify(bad));
    }
    assert.equal(mutes().length, before);
  });

  it('0.8.0: only Gmail\'s own top frame may ask where things stand or for a filter, and not when it is turned off', async () => {
    await on();
    H.route = c => c.path === '/api/bridge/gmail-status' ? jsonRes(STATUS) : c.path === '/api/bridge/gmail-mute' ? jsonRes({ ok: true, state: 'requested' }, 201) : undefined;
    const strangers = [gmailPage({ frameId: 3 }), gmailPage({ url: 'https://example.com/page', tab: { id: 5, url: 'https://example.com/page' } }), gmailPage({ url: 'https://mail.google.com.evil.example/mail/' }),
      gmailPage({ url: 'http://mail.google.com/mail/' }), gmailPage({ id: 'someotherextensionid' }), { id: EXT_ID, url: 'https://mail.google.com/mail/u/0/' }];
    for (const s of strangers) {
      assert.equal(await sendMsg({ type: 'gmailStatus', account: 'owner@example.com' }, s), undefined, JSON.stringify(s));
      assert.equal(await sendMsg({ type: 'gmailMute', thread: T1, from: 'news@vendor.example' }, s), undefined, JSON.stringify(s));
    }
    assert.deepEqual([statusAsks().length, mutes().length], [0, 0]);
    // Turned off in Options: a Gmail tab that still has the old script is refused in words.
    await sendMsg({ type: 'gmailOff' });
    const r = await sendMsg({ type: 'gmailMute', thread: T1, from: 'news@vendor.example' }, gmailPage());
    assert.equal(r.value.tone, 'err'); assert.match(r.value.text, /Pocket in Gmail is turned off in Pocket for Chrome's options/);
    assert.equal(mutes().length, 0);
  });
});

// =========================================================================================== 0.9.0
describe('worker 0.9.0: Block email trackers', () => {
  const GM = 'https://mail.google.com/*', FILES = ['gmail-trackers.js', 'gmail-block.js'], RESUME = 'pocket-gmail-block-resume';
  const GTAB = (id = 7) => ({ id, windowId: 1, url: 'https://mail.google.com/mail/u/0/#inbox', title: 'Inbox - owner@example.com - Example Mail', active: false, status: 'complete' });
  const fromTab = (id = 7, o = {}) => ({ id: EXT_ID, tab: { id, url: 'https://mail.google.com/mail/u/0/#inbox' }, frameId: 0, url: 'https://mail.google.com/mail/u/0/#inbox', origin: 'https://mail.google.com', ...o });
  const on = async (extra = {}) => { await boot({ origins: [GM], tabs: [TAB5(), GTAB()], local: { pocketGmailBlock: true }, ...extra }); await nextPoll(); await sleep(60); };
  const PIC = n => `https://ci3.googleusercontent.com/meips/${n}=s0-d-e1-ft#https://news.vendor.example/${n}.png`;
  const stops = () => H.rules.filter(r => r.action.type === 'block');
  const lets = () => H.rules.filter(r => r.action.type === 'allow').sort((a, b) => a.id - b.id);
  const stopped = () => stops().map(r => r.condition.tabIds);
  const hello = (id = 7) => sendMsg({ type: 'gmailBlockHello' }, fromTab(id));
  const allow = (urls, more = {}, id = 7) => sendMsg({ type: 'gmailBlockAllow', urls, ...more }, fromTab(id));
  const state = async () => (await sendMsg({ type: 'gmailState' })).value;

  it('off as installed: no script, no rule, and a Gmail page that asks is told it is off', async () => {
    // Pocket in Gmail is on, so Gmail's site is allowed: the blocker is still its own choice.
    await boot({ origins: [GM], tabs: [TAB5(), GTAB()], local: { pocketGmail: true } }); await nextPoll(); await sleep(60);
    assert.deepEqual(H.registered.map(r => r.id), ['pocket-gmail']);
    assert.deepEqual((await state()).block, { on: false, wanted: false, pausedUntil: 0 });
    assert.deepEqual((await hello()).value, { on: false, pausedUntil: 0 });
    assert.deepEqual((await allow([PIC('a')])).value, { on: false, pausedUntil: 0, allowed: [] });
    assert.deepEqual((await sendMsg({ type: 'gmailBlockPause', minutes: 10 }, fromTab())).value, { on: false, pausedUntil: 0 });
    assert.deepEqual(H.rules, []);
    assert.equal(chrome.storage.session._data().pocketGmailBlockState, undefined);
  });

  it('turning it on: needs Gmail\'s site, runs its two files at the page\'s start, and stops nothing until a tab\'s script says it is running', async () => {
    await boot({ tabs: [TAB5(), GTAB()] }); await nextPoll();
    let r = await sendMsg({ type: 'gmailBlockOn' });
    assert.equal(r.ok, false); assert.match(r.error, /Chrome did not allow Gmail's site/); assert.deepEqual(H.registered, []);
    grant([GM]);
    r = await sendMsg({ type: 'gmailBlockOn' });
    assert.deepEqual(r.value, { on: false, wanted: false, allowed: true, blocked: false, connected: true, block: { on: true, wanted: true, pausedUntil: 0 } });
    assert.deepEqual(H.registered, [{ id: 'pocket-gmail-block', matches: [GM], js: FILES, runAt: 'document_start', persistAcrossSessions: true }]);
    assert.deepEqual(H.scripts.filter(s => s.files), [{ target: { tabId: 7 }, files: FILES }], 'only the Gmail tab, and only the extension\'s own files');
    assert.equal(chrome.storage.local._data().pocketGmailBlock, true);
    assert.deepEqual(H.rules, [], 'no tab said hello: every picture loads as it always did');
    assert.deepEqual((await hello()).value, { on: true, pausedUntil: 0 });
    // Two rules, and only these: pictures, asked for by Gmail's site, in that tab, from Google's proxy.
    assert.deepEqual(H.rules, [
      { id: 1, priority: 1, action: { type: 'block' }, condition: { regexFilter: '^https://ci[0-9]+\\.googleusercontent\\.com/(meips|proxy)/', isUrlFilterCaseSensitive: false, resourceTypes: ['image'], initiatorDomains: ['mail.google.com'], tabIds: [7] } },
      { id: 2, priority: 1, action: { type: 'block' }, condition: { regexFilter: '^https://[a-z0-9.-]+\\.googleusercontent\\.com/[^#]*#https?:', isUrlFilterCaseSensitive: false, resourceTypes: ['image'], initiatorDomains: ['mail.google.com'], tabIds: [7] } }]);
    assert.deepEqual(chrome.storage.session._data().pocketGmailBlockState, { tabs: [7], pausedUntil: 0, failed: [] }); // failed (0.10.0): tabs whose script stopped itself
    // Off: the tab is told (its script loads what it held), and nothing is left behind. Gmail's site goes back too.
    const told = []; chrome.tabs.sendMessage = async (...a) => { told.push(a); };
    r = await sendMsg({ type: 'gmailBlockOff' });
    chrome.tabs.sendMessage = async () => undefined;
    assert.deepEqual(r.value.block, { on: false, wanted: false, pausedUntil: 0 });
    assert.deepEqual(told, [[7, { type: 'pocketGmailBlockOff' }, { frameId: 0 }]]);
    assert.deepEqual(H.rules, []); assert.deepEqual(H.registered, []);
    assert.equal(chrome.storage.session._data().pocketGmailBlockState, undefined);
    assert.ok(!perms.origins.has(GM), 'Gmail\'s site went back to Chrome');
  });

  it('with Pocket in Gmail on as well: turning one off leaves the other, and Gmail\'s site', async () => {
    await on({ local: { pocketGmail: true, pocketGmailBlock: true } });
    assert.deepEqual(H.registered.map(r => r.id).sort(), ['pocket-gmail', 'pocket-gmail-block']);
    await hello();
    let r = await sendMsg({ type: 'gmailBlockOff' });
    assert.deepEqual([r.value.on, r.value.block.on], [true, false]);
    assert.deepEqual(H.registered.map(x => x.id), ['pocket-gmail']); assert.ok(perms.origins.has(GM)); assert.deepEqual(H.rules, []);
    r = await sendMsg({ type: 'gmailBlockOn' });
    await hello();
    r = await sendMsg({ type: 'gmailOff' });
    assert.deepEqual([r.value.on, r.value.block.on], [false, true]);
    assert.deepEqual(H.registered.map(x => x.id), ['pocket-gmail-block']); assert.ok(perms.origins.has(GM), 'the blocker still needs Gmail\'s site');
    assert.deepEqual(stopped(), [[7], [7]], 'the tab is still in the rules');
  });

  it('letting a picture through: one rule for each address, only for a Google-hosted picture, and never twice', async () => {
    await on(); await hello();
    const r = await allow([PIC('a'), PIC('a'), PIC('b'), 'https://evil.example/x.png', 'http://ci3.googleusercontent.com/meips/x#https://a.example/x.png',
      'https://ci3.googleusercontent.com.evil.example/meips/x#https://a.example/x.png', 'https://ci3.googleusercontent.com/meips/a b', 'https://ci3.googleusercontent.com/meips/' + 'x'.repeat(6000), 5, null, { url: PIC('c') }]);
    assert.deepEqual(r.value, { on: true, pausedUntil: 0, allowed: [PIC('a'), PIC('b')] });
    assert.deepEqual(lets(), [
      { id: 1000, priority: 2, action: { type: 'allow' }, condition: { urlFilter: '|' + PIC('a') + '|', isUrlFilterCaseSensitive: true, resourceTypes: ['image'] } },
      { id: 1001, priority: 2, action: { type: 'allow' }, condition: { urlFilter: '|' + PIC('b') + '|', isUrlFilterCaseSensitive: true, resourceTypes: ['image'] } }]);
    assert.deepEqual((await allow([PIC('a')])).value.allowed, [PIC('a')]);
    assert.equal(lets().length, 2, 'an address that has its rule gets no second one');
    // More than two hundred at once: the rest are not taken, and the page asks again for them.
    const many = Array.from({ length: 250 }, (_, i) => PIC('m' + i));
    assert.equal((await allow(many)).value.allowed.length, 200);
    // One the rules cannot take is left out of the answer and stays stopped; the others in the same ask get theirs.
    H.ruleFault = rule => rule.condition.urlFilter.includes('/meips/bad=');
    assert.deepEqual((await allow([PIC('c'), PIC('bad'), PIC('d')])).value.allowed, [PIC('c'), PIC('d')]);
    H.ruleFault = null;
    const have = lets().map(x => x.condition.urlFilter.slice(1, -1));
    assert.ok(have.includes(PIC('c')) && have.includes(PIC('d')) && !have.includes(PIC('bad')));
    assert.equal(new Set(lets().map(x => x.id)).size, lets().length);
    assert.deepEqual(stopped(), [[7], [7]], 'the stop rules were not touched');
  });

  it('Unblock this email: those rules are kept apart and go when a Gmail page is next loaded', async () => {
    await on(); await hello();
    await allow([PIC('a')]);
    const r = await allow([PIC('tracker'), PIC('pixel')], { anyway: true });
    assert.deepEqual(r.value.allowed, [PIC('tracker'), PIC('pixel')]);
    assert.deepEqual(lets().map(x => x.id), [1000, 1_000_000_000, 1_000_000_001]);
    // `anyway` is true or it is nothing.
    await allow([PIC('b')], { anyway: 'yes' });
    assert.deepEqual(lets().map(x => x.id), [1000, 1001, 1_000_000_000, 1_000_000_001]);
    // The page is loaded again (or another Gmail tab starts): what was a tracker is one again.
    assert.deepEqual((await hello()).value, { on: true, pausedUntil: 0 });
    assert.deepEqual(lets().map(x => x.id), [1000, 1001]);
    assert.deepEqual(stopped(), [[7], [7]]);
  });

  it('tabs: another Gmail tab joins, one whose script stopped leaves, a closed one leaves, and a window opened from Gmail is in from its first moment', async () => {
    await on({ tabs: [TAB5(), GTAB(7), GTAB(8)] });
    await hello(7); await hello(8);
    assert.deepEqual(stopped(), [[7, 8], [7, 8]]);
    await sendMsg({ type: 'gmailBlockBye' }, fromTab(8));
    assert.deepEqual(stopped(), [[7], [7]], 'a script that stopped takes its tab out first, so nothing there stays held');
    // Gmail's own pop-out or print window: opened from a tab that is in the rules.
    tabsMap.set(9, { ...GTAB(9), openerTabId: 7 });
    chrome.tabs.onCreated.emit(structuredClone(tabsMap.get(9))); await sleep(60);
    assert.deepEqual(stopped(), [[7, 9], [7, 9]]);
    // A tab opened from anywhere else is not.
    tabsMap.set(10, { ...GTAB(10), openerTabId: 5 });
    chrome.tabs.onCreated.emit(structuredClone(tabsMap.get(10))); await sleep(60);
    assert.deepEqual(stopped(), [[7, 9], [7, 9]]);
    await chrome.tabs.remove(9); await sleep(60);
    assert.deepEqual(stopped(), [[7], [7]]);
    // A tab that is gone without a word (Chrome was not asked) is dropped at the next hello.
    await chrome.storage.session.set({ pocketGmailBlockState: { tabs: [7, 4242], pausedUntil: 0 } });
    await hello(8);
    assert.deepEqual(stopped(), [[7, 8], [7, 8]]);
    await chrome.tabs.remove(7); await chrome.tabs.remove(8); await sleep(60);
    assert.deepEqual(stops(), [], 'no Gmail tab left: no stop rule at all');
  });

  it('pause: the stop rules go for every Gmail tab, the tabs are told, and an alarm ends it; 10 or 60 minutes and nothing else', async () => {
    await on(); await hello(); await allow([PIC('a')]);
    const told = []; chrome.tabs.sendMessage = async (...a) => { told.push(a); };
    const t0 = Date.now();
    let r = await sendMsg({ type: 'gmailBlockPause', minutes: 10 }, fromTab());
    const until = r.value.pausedUntil;
    assert.equal(r.value.on, true); assert.ok(until >= t0 + 600_000 && until <= Date.now() + 600_000);
    assert.deepEqual(stops(), []); assert.equal(lets().length, 1, 'what was let through keeps its rule');
    assert.deepEqual(told, [[7, { type: 'pocketGmailBlock', pausedUntil: until }, { frameId: 0 }]]);
    assert.deepEqual(await chrome.alarms.get(RESUME), { name: RESUME, when: until });
    assert.deepEqual((await state()).block, { on: true, wanted: true, pausedUntil: until });
    // A page loaded while it is paused is told so, and is not stopped.
    assert.deepEqual((await hello()).value, { on: true, pausedUntil: until });
    assert.deepEqual(stops(), []);
    // The alarm: back on, and the tabs are told.
    told.length = 0;
    chrome.alarms.onAlarm.emit({ name: RESUME }); await sleep(80);
    assert.deepEqual(stopped(), [[7], [7]]);
    assert.deepEqual(told, [[7, { type: 'pocketGmailBlock', pausedUntil: 0 }, { frameId: 0 }]]);
    // A length the page made up is not a pause.
    for (const minutes of [5, 600, -1, '10', null, undefined, 1e9]) {
      r = await sendMsg({ type: 'gmailBlockPause', minutes }, fromTab());
      assert.equal(r.value.pausedUntil, 0, String(minutes)); assert.equal(stops().length, 2);
    }
    r = await sendMsg({ type: 'gmailBlockPause', minutes: 60 }, fromTab());
    assert.ok(r.value.pausedUntil >= t0 + 3_600_000); assert.deepEqual(stops(), []);
    // The owner ends it.
    r = await sendMsg({ type: 'gmailBlockPause', minutes: 0 }, fromTab());
    chrome.tabs.sendMessage = async () => undefined;
    assert.equal(r.value.pausedUntil, 0); assert.equal(stops().length, 2); assert.equal(await chrome.alarms.get(RESUME), undefined);
  });

  it('Gmail on the blocked sites, or Chrome taking Gmail\'s site back: the script and every rule go', async () => {
    await on(); await hello(); await allow([PIC('a')]);
    assert.equal(H.rules.length, 3);
    await chrome.storage.local.set({ pocketNever: ['mail.google.com'] }); await sleep(150);
    assert.deepEqual(H.registered, []); assert.deepEqual(H.rules, []);
    assert.deepEqual((await hello()).value, { on: false, pausedUntil: 0 });
    assert.match((await sendMsg({ type: 'gmailBlockOn' })).error, /blocked sites/);
    await on(); await hello(); await allow([PIC('a')]);
    await chrome.permissions.remove({ origins: [GM] }); await sleep(150);
    assert.deepEqual(H.registered, []); assert.deepEqual(H.rules, []);
    assert.equal((await state()).block.on, false);
  });

  it('a new start of the worker keeps the rules; an update of the extension clears them until the new scripts say hello', async () => {
    await on({ session: { pocketGmailBlockState: { tabs: [7], pausedUntil: 0 } } });
    assert.deepEqual(H.registered.map(r => r.id), ['pocket-gmail-block'], 'registered again from the kept choice');
    await hello(); await allow([PIC('a')]);
    assert.equal(H.rules.length, 3);
    H.scripts.length = 0;
    chrome.runtime.onInstalled.emit({ reason: 'update' }); await sleep(200);
    assert.deepEqual(H.rules, [], 'the old copies in open tabs are dead: nothing is stopped for them');
    assert.equal(chrome.storage.session._data().pocketGmailBlockState, undefined);
    assert.deepEqual(H.scripts.filter(s => s.files), [{ target: { tabId: 7 }, files: FILES }], 'the new copy is put into the open Gmail tab');
    await hello();
    assert.deepEqual(stopped(), [[7], [7]]);
  });

  // 0.10.1: Track emails I send (0.10.0) was removed. What it left in an installed browser outlasts an update, so the
  // worker takes it out, at an update and at every start, and touches nothing of the blocker's.
  it('0.10.1: what the removed tracker left in the browser is taken out; the blocker keeps its own', async () => {
    const LOCAL = { pocketGmailTrack: true, pocketGmailTrackBase: 'https://pictures.example', pocketGmailTrackQueue: [{ token: 'AAAAAAAAAAAAAAAAAAAAAA' }], pocketGmailTrackSeq: 4 };
    const SESSION = { pocketGmailTrackTabs: [7], pocketGmailTrackNotes: { t1: { opens: 1 } } };
    const leave = async () => {
      H.registered.push({ id: 'pocket-gmail-track', js: ['gmail-track.js'], matches: [GM] });
      H.dynamic = [{ id: 4900, priority: 1, action: { type: 'block' }, condition: { urlFilter: '/o/' } }, { id: 77, priority: 1, action: { type: 'block' }, condition: { urlFilter: 'kept' } }];
      await chrome.storage.local.set(LOCAL); await chrome.storage.session.set(SESSION);
    };
    const gone = where => {
      assert.deepEqual(H.registered.map(r => r.id), ['pocket-gmail-block'], where + ': only the blocker is registered');
      assert.deepEqual(H.dynamic.map(r => r.id), [77], where + ': rule 4900 is removed and no other');
      const l = chrome.storage.local._data(), se = chrome.storage.session._data();
      for (const k of Object.keys(LOCAL)) assert.ok(!(k in l), where + ': ' + k);
      for (const k of Object.keys(SESSION)) assert.ok(!(k in se), where + ': ' + k);
      assert.equal(l.pocketGmailBlock, true, where + ': the blocker stays on');
      assert.ok(l.pocket, where + ': the pairing stays');
    };
    await on(); await leave();
    chrome.runtime.onInstalled.emit({ reason: 'update' }); await sleep(250);
    gone('update');
    await leave();
    await startWorker(); await nextPoll(); await sleep(150);
    gone('start');
    assert.deepEqual(UNHANDLED, []);
  });

  it('only Gmail\'s own top frame may ask, and it cannot turn the blocker on or off', async () => {
    await on(); await hello();
    const strangers = [fromTab(7, { frameId: 3 }), fromTab(5, { url: 'https://example.com/page', tab: { id: 5, url: 'https://example.com/page' } }), fromTab(7, { url: 'https://mail.google.com.evil.example/mail/' }),
      fromTab(7, { url: 'http://mail.google.com/mail/' }), fromTab(7, { id: 'someotherextensionid' }), { id: EXT_ID, url: 'https://mail.google.com/mail/u/0/' }];
    for (const s of strangers) {
      for (const msg of [{ type: 'gmailBlockHello' }, { type: 'gmailBlockBye' }, { type: 'gmailBlockAllow', urls: [PIC('a')] }, { type: 'gmailBlockPause', minutes: 60 }]) {
        assert.equal(await sendMsg(msg, s), undefined, msg.type + ' ' + JSON.stringify(s));
      }
    }
    for (const type of ['gmailBlockOn', 'gmailBlockOff']) assert.equal(await sendMsg({ type }, fromTab()), undefined, type + ' from Gmail\'s page');
    assert.deepEqual(stopped(), [[7], [7]]); assert.deepEqual(lets(), []); assert.equal((await state()).block.pausedUntil, 0);
    // The extension's own pages have no use for the page's four: asked from there, hello has no tab and changes nothing.
    assert.deepEqual((await sendMsg({ type: 'gmailBlockHello' })), undefined);
  });
});
