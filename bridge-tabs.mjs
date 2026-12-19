// Slices C and D of the browser bridge (docs/plans/browser-bridge.md): what Pocket keeps, in memory only, while a paired
// browser lends a conversation one of its tabs (mode 'tab'), all of Chrome ('chrome'), or a private window the extension
// opened for it ('agent', the agent browser).
//
//   - a message queue per browser, which the extension's service worker long-polls (GET /api/bridge/poll);
//   - messages that wait for the browser's answer (a command, the tab list), each with a deadline;
//   - attaches: one tab of one browser lent to one conversation, until it is taken back, the tab closes or leaves its site,
//     the browser is removed, the bridge is turned off, it goes unused for the idle limit (sweepIdle), or Pocket restarts
//     (nothing here is written to disk). A whole-Chrome
//     or agent-browser attach is the same record with a mode: its tab and site are the ones in use now, and change;
//   - what each attach did (verbs and site names, never page text), kept for a day after it ends so the owner can read it;
//   - asks: the owner asked from Pocket for a tab, a copy of a tab or the tab list, and Chrome's prompt on that computer
//     answers it;
//   - sliding-window allowances;
//   - drafts (1.143): a New conversation box in Pocket that has not been sent yet, by a key Pocket's page made. An ask or
//     an attach for that key is held: no conversation has that id, so no agent's command reaches it. The first message
//     makes it that conversation's (bindDraft). Held control nobody started ends after an hour.
//
// Nothing here knows about HTTP, settings or the audit: server.mjs calls it and says what happened. The ids are random
// and short; they name things to the extension and the app, and grant nothing by themselves (every route checks its caller).
import { randomBytes } from 'node:crypto';

export const TABS = Object.freeze({
  pollWaitMs: 20_000,     // how long a poll is held open when there is nothing to send
  reachableMs: 45_000,    // a browser that polled within this is "reachable" (the app shows the globe button)
  commandMs: 30_000,      // how long a command or the tab list waits for the browser's answer
  askMs: 5 * 60_000,      // an ask nobody answered in Chrome fails after this
  doneKeepMs: 60_000,     // a finished ask stays readable this long, so the app's waiting sheet sees how it ended
  queueMax: 50,           // messages waiting for one browser; the oldest go first when it is full
  cmdMax: 240, cmdWindowMs: 10 * 60_000, // commands per conversation
  askMax: 60, askWindowMs: 10 * 60_000,  // owner asks, all browsers together
  heldMs: 60 * 60_000,    // control held for a conversation that was never started ends after this
  idleMs: 60 * 60_000,    // control a conversation has not used, and sent nothing for, ends after this (1.163)
  draftsMax: 50,          // New conversation boxes Pocket remembers a key for
  draftKeepMs: 24 * 3600_000, // a key with nothing held or waiting is forgotten after this
});
export const KINDS = Object.freeze(['use', 'copy', 'list', 'chrome', 'agent']);
export const MODES = Object.freeze(['tab', 'chrome', 'agent']);
export const WIDE_ACTIONS = Object.freeze(['tabs', 'open', 'go', 'switch', 'back', 'close']); // not for a single lent tab
export const ACTIONS = Object.freeze(['status', 'read', 'click', 'type', 'screenshot', ...WIDE_ACTIONS]);
export const RELEASE_REASONS = Object.freeze(['owner', 'agent', 'closed', 'moved', 'restart', 'blocked', 'replaced', 'removed', 'bridge_off', 'paused', 'completed']);
// Three more that only Pocket gives (a browser can't claim them): 'unstarted', held control whose conversation was never
// started; 'engine', held control whose conversation started on an engine that can't control Chrome; 'idle', control
// nothing used for the owner's idle limit.
export const LOG_MAX = 100;            // actions kept per attach
export const PAST_MAX = 30;            // ended attaches kept, newest first out
export const PAST_MS = 24 * 3600_000;
export const TAB_ID_MAX = 2 ** 31 - 1;

const newId = prefix => prefix + randomBytes(6).toString('hex');
const fail = (message, status, code) => Object.assign(new Error(message), { status, code });

// ---- validation of what the extension and the app send ----

export const ATTACH_ID_RE = /^ta_[0-9a-f]{12}$/;
export const REQUEST_ID_RE = /^tr_[0-9a-f]{12}$/;
export const MSG_ID_RE = /^tm_[0-9a-f]{12}$/;
export const isTabId = v => Number.isInteger(v) && v >= 0 && v <= TAB_ID_MAX;
// The key of a New conversation box that has not been sent yet. Pocket's page makes it; it is never a conversation's id.
export const DRAFT_RE = /^draft-[0-9a-f]{24}$/;
export const isDraft = v => typeof v === 'string' && DRAFT_RE.test(v);
export const DRAFT_TITLE = 'A new conversation';
// A host name as Chrome reports it for an http(s) tab: lower case, no port, no user. '' when it is not one.
export function cleanSite(v) {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(s) || /^\[[0-9a-f:.]+\]$/.test(s) ? s : '';
}
export const cleanTitle = v => String(typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

// Sites no attach may ever name, whatever the extension says: Pocket's own host (an agent could otherwise click Allow on
// its own approval card) and the Cloudflare Access sign-in pages. The extension checks the same and the owner's
// block list as well.
export function blockedSite(site, ownHosts = []) {
  const s = cleanSite(site);
  if (!s) return 'page';
  if (ownHosts.map(h => cleanSite(String(h || '').replace(/:\d+$/, ''))).filter(Boolean).includes(s)) return 'own';
  if (s === 'cloudflareaccess.com' || s.endsWith('.cloudflareaccess.com')) return 'own';
  return null;
}

// What a command from `pocket-chrome` may carry, checked before it goes to the browser. Answers { action, args } or throws.
export function readCommand(body) {
  const b = body && typeof body === 'object' ? body : {};
  const action = typeof b.action === 'string' ? b.action : '';
  if (!ACTIONS.includes(action)) throw fail(`Unknown action. Use one of: ${ACTIONS.join(', ')}.`, 400, 'bad_action');
  const args = {};
  const target = () => {
    if (b.ref !== undefined && b.ref !== null) {
      const n = Number(b.ref);
      if (!Number.isInteger(n) || n < 1 || n > 5000) throw fail('A control number is a whole number from the last read (1 to 5000).', 400, 'bad_ref');
      args.ref = n;
    } else if (typeof b.text === 'string' && b.text.trim()) {
      args.text = b.text.replace(/\s+/g, ' ').trim().slice(0, 200);
    } else throw fail(`Say which control: --ref <number from read> or the control's visible text.`, 400, 'no_target');
  };
  if (action === 'click') target();
  if (action === 'type') {
    target();
    if (typeof b.value !== 'string') throw fail('Give the text to type.', 400, 'no_value');
    if (b.value.length > 5000) throw fail('That is more than 5,000 characters to type.', 400, 'bad_value');
    args.value = b.value;
    if (b.enter === true) args.enter = true;
  }
  if (action === 'open' || action === 'go') args.url = readAddress(b.url);
  if (action === 'switch' || (action === 'close' && b.tab !== undefined && b.tab !== null)) {
    // A number, or its digits: Number() alone reads null, '', true and [] as tab 0 or 1.
    const n = typeof b.tab === 'number' ? b.tab : typeof b.tab === 'string' && /^\d{1,10}$/.test(b.tab.trim()) ? Number(b.tab.trim()) : NaN;
    if (!isTabId(n)) throw fail('Say which tab: its number from pocket-chrome tabs.', 400, 'bad_tab');
    args.tab = n;
  }
  return { action, args };
}

// An address the agent asked to open: http or https only, no user name or password in it. "example.com" means https.
export function readAddress(v) {
  const raw = typeof v === 'string' ? v.trim() : '';
  if (!raw) throw fail('Give the address to open, like https://example.com/page.', 400, 'no_url');
  if (raw.length > 2000) throw fail('That address is longer than 2,000 characters.', 400, 'bad_url');
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^/]*:\d+(\/|$)/.test(raw) ? raw : 'https://' + raw); } catch { throw fail('That is not a web address.', 400, 'bad_url'); }
  if (!/^https?:$/.test(u.protocol)) throw fail('Only http and https addresses can be opened.', 400, 'bad_url');
  if (u.username || u.password) throw fail('An address with a user name or password in it can’t be opened.', 400, 'bad_url');
  if (!cleanSite(u.hostname)) throw fail('That is not a web address.', 400, 'bad_url');
  return u.href;
}
const hostOfAddress = v => { try { return new URL(v).hostname.toLowerCase(); } catch { return ''; } };

// The words for a command, for the attach's "Last:" line and the popup. Never the typed value.
export function commandWords(action, args = {}) {
  const which = args.ref ? `control ${args.ref}` : args.text ? `“${String(args.text).slice(0, 60)}”` : '';
  return { status: 'checked the tab', read: 'read the page', click: `clicked ${which}`, type: `typed into ${which}${args.enter ? ' and pressed Enter' : ''}`, screenshot: 'took a screenshot',
    tabs: 'listed the open tabs', open: `opened ${hostOfAddress(args.url) || 'a page'} in a new tab`, go: `went to ${hostOfAddress(args.url) || 'a page'}`, switch: 'switched to another tab', back: 'went back a page', close: 'closed a tab' }[action] || action;
}

// ---- the hub ----

// Engines whose agents can run pocket-chrome (server.mjs chromeCaller). A conversation on another engine can have a page
// attached, and is never given control: '' when it can, else the words for why.
export const CHROME_ENGINES = ['claude', 'codex'];
export function noControl(session, engineOf, labelOf) {
  const engine = engineOf(session);
  return CHROME_ENGINES.includes(engine) ? '' : `${labelOf(engine) || 'These'} conversations can't control Chrome.`;
}

export class TabHub {
  constructor({ now = () => Date.now(), limits = TABS } = {}) {
    this.now = now;
    this.limits = limits;
    this.devices = new Map();   // device id -> { seenAt, waiter, queue }
    this.pending = new Map();   // message id -> { device, resolve, reject, timer }
    this.attaches = new Map();  // attach id -> attach
    this.requests = new Map();  // request id -> request
    this.past = new Map();      // conversation -> its last ended attach, with what it did
    this.exts = new Map();      // device id -> { version, wide, incognito, host }: what its extension last said of itself on the poll
    this.windows = new Map();   // allowance key -> [times]
    this.drafts = new Map();    // draft key -> { key, at, session, title }: session '' until the first message starts the conversation
  }

  #dev(id) {
    let d = this.devices.get(id);
    if (!d) { d = { seenAt: 0, waiter: null, queue: [] }; this.devices.set(id, d); }
    return d;
  }

  // ---- the long poll ----

  // Resolves with the messages for this browser: at once when some are waiting, else when one arrives or after waitMs
  // with none. A second poll from the same browser ends the first (with none). `onClose` registration: call the returned
  // cancel() when the HTTP request goes away, so nothing is handed to a dead connection.
  poll(deviceId, waitMs = this.limits.pollWaitMs) {
    const d = this.#dev(deviceId);
    d.seenAt = this.now();
    if (d.waiter) { const w = d.waiter; d.waiter = null; clearTimeout(w.timer); w.resolve([]); }
    if (d.queue.length) { const msgs = d.queue.splice(0); return { promise: Promise.resolve(msgs), cancel: () => {} }; }
    let waiter;
    const promise = new Promise(resolve => {
      waiter = { resolve, timer: setTimeout(() => { if (d.waiter === waiter) d.waiter = null; d.seenAt = this.now(); resolve([]); }, Math.max(0, waitMs)) };
      waiter.timer.unref?.();
      d.waiter = waiter;
    });
    const cancel = () => { if (d.waiter === waiter) { d.waiter = null; clearTimeout(waiter.timer); waiter.resolve(null); } };
    return { promise, cancel };
  }

  // Ends every waiting poll now, with no messages, so each browser reads the poll's other fields at once (the open
  // tracker's event number). No new message type: an older extension just polls again.
  nudge() {
    let n = 0;
    for (const d of this.devices.values()) if (d.waiter) { const w = d.waiter; d.waiter = null; clearTimeout(w.timer); w.resolve([]); n++; }
    return n;
  }

  reachable(deviceId) {
    const d = this.devices.get(deviceId);
    return Boolean(d && (d.waiter || this.now() - d.seenAt < this.limits.reachableMs));
  }

  // A message to the browser that needs no answer.
  push(deviceId, msg) {
    const d = this.#dev(deviceId);
    d.queue.push(msg);
    if (d.queue.length > this.limits.queueMax) d.queue.splice(0, d.queue.length - this.limits.queueMax);
    if (d.waiter) { const w = d.waiter; d.waiter = null; clearTimeout(w.timer); w.resolve(d.queue.splice(0)); }
  }

  // A message that waits for the browser's answer (reply()). Rejects with code 'unreachable' when the browser has not
  // polled lately, 'timeout' when it did not answer in time, or the browser's own refusal.
  send(deviceId, msg, timeoutMs = this.limits.commandMs) {
    if (!this.reachable(deviceId)) return Promise.reject(fail('That browser is not connected to Pocket right now. Open Chrome on that computer.', 503, 'unreachable'));
    const id = newId('tm_');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(fail('The browser did not answer in time.', 504, 'timeout')); }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { device: deviceId, resolve, reject, timer });
      this.push(deviceId, { ...msg, id });
    });
  }

  // The browser's answer to message `id`. Only the browser the message went to can answer it. Answers false when there
  // is no such message waiting (it timed out, or another browser tried).
  reply(deviceId, id, { ok, data, error, code } = {}) {
    const p = this.pending.get(id);
    if (!p || p.device !== deviceId) return false;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (ok) p.resolve(data ?? null);
    else p.reject(fail(cleanTitle(error) || 'The browser refused.', 409, typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? code : 'browser_refused'));
    return true;
  }

  // ---- attaches ----

  attachFor(session) { for (const a of this.attaches.values()) if (a.session === session) return a; return null; }
  attachesOf(deviceId) { return [...this.attaches.values()].filter(a => a.device === deviceId); }
  attach(id) { return ATTACH_ID_RE.test(String(id)) ? this.attaches.get(id) || null : null; }

  // Lends tab `tabId` of browser `device` to `session` (mode 'tab'), or all of that browser ('chrome'), or the private
  // window the extension opened ('agent'). Any other attach of that conversation ends first, and so does any other attach
  // of that tab (one tab, one conversation) or, for the two wide modes, the browser's other attach of the same mode (one
  // whole-Chrome session and one agent browser per browser). They end with reason 'replaced'; the answer lists them so
  // the caller can tell the browser and the audit. A wide attach may start with no tab in use (tabId null, site '').
  addAttach({ session, device, deviceName = '', mode = 'tab', tabId, site, title }) {
    if (!MODES.includes(mode)) throw fail('Give control of one tab, all of Chrome, or an agent browser.', 400, 'bad_mode');
    const wide = mode !== 'tab';
    const s = cleanSite(site);
    if (wide) {
      if (tabId !== null && tabId !== undefined && !isTabId(tabId)) throw fail('That is not a Chrome tab.', 400, 'bad_tab');
      if (mode === 'agent' && !isTabId(tabId)) throw fail('The agent browser did not open.', 400, 'bad_tab');
    } else {
      if (!isTabId(tabId)) throw fail('That is not a Chrome tab.', 400, 'bad_tab');
      if (!s) throw fail('Only a web page (http or https) can be put under Pocket’s control.', 400, 'bad_site');
    }
    const ended = [];
    for (const a of [...this.attaches.values()]) {
      if (a.session === session || (a.device === device && (wide ? a.mode === mode : a.mode === 'tab' && a.tabId === tabId))) ended.push(this.release(a.id, 'replaced'));
    }
    const a = { id: newId('ta_'), session, device, deviceName: cleanTitle(deviceName).slice(0, 80), mode, tabId: isTabId(tabId) ? tabId : null, site: s,
      title: s || !wide ? cleanTitle(title) : '', since: this.now(), activeAt: this.now(), actions: 0, last: '', log: [] };
    this.attaches.set(a.id, a);
    return { attach: a, ended };
  }

  release(id, reason = 'owner') {
    const a = this.attaches.get(id);
    if (!a) return null;
    this.attaches.delete(id);
    this.push(a.device, { type: 'release', attachId: a.id, reason });
    this.past.delete(a.session); // newest last
    this.past.set(a.session, { ...attachView(a), log: a.log, endedAt: this.now(), reason });
    while (this.past.size > PAST_MAX) this.past.delete(this.past.keys().next().value);
    return { ...a, reason };
  }

  // What a browser's extension says of itself on each poll, and the host name it reaches Pocket by. An older one says no
  // version: it lends single tabs only.
  noteExt(device, version, incognito, host = '') {
    this.exts.set(device, { version: String(version || '').slice(0, 20), wide: wideVersion(version), incognito: incognito === '1' || incognito === true, host: String(host || '').slice(0, 260) });
  }
  ext(device) { return this.exts.get(device) || { version: '', wide: false, incognito: false, host: '' }; }

  // The wide attaches end (Pause all): whole Chrome and the agent browser are handed back, a single lent tab only waits.
  releaseWide(reason = 'paused') {
    return [...this.attaches.values()].filter(a => a.mode !== 'tab').map(a => this.release(a.id, reason));
  }

  // One thing the conversation did: the verb's words and the site it was on. Never an address, a title or page text.
  noteCommand(id, words, site = '') {
    const a = this.attaches.get(id);
    if (!a) return;
    a.actions += 1;
    a.activeAt = this.now();
    a.last = String(words || '').slice(0, 120);
    a.log.push({ at: this.now(), did: a.last, site: cleanSite(site) });
    if (a.log.length > LOG_MAX) a.log.splice(0, a.log.length - LOG_MAX);
  }

  // The tab a wide attach is using now, as the browser reported it with a command's answer.
  noteTab(id, tab) {
    const a = this.attaches.get(id);
    if (!a || a.mode === 'tab' || !tab || typeof tab !== 'object') return;
    a.tabId = isTabId(tab.tabId) ? tab.tabId : null;
    a.site = a.tabId === null ? '' : cleanSite(tab.site);
    a.title = a.site ? cleanTitle(tab.title) : '';
  }

  // What the conversation's attach did, and (when none is lent now) what its last one did, for the owner to read.
  activity(session) {
    const a = this.attachFor(session);
    let last = this.past.get(session) || null;
    if (last && this.now() - last.endedAt > PAST_MS) { this.past.delete(session); last = null; }
    return { attach: a ? attachView(a) : null, log: a ? a.log.slice() : [], last: a ? null : last };
  }

  // ---- a conversation that has not started ----

  // The owner asked for something in a New conversation box: Pocket remembers its key. When there are too many, a key
  // that already became a conversation goes first, then one with nothing held or waiting; never one that holds control.
  noteDraft(key) {
    if (!isDraft(key)) throw fail('That is not a new conversation of this Pocket.', 400, 'bad_draft');
    let d = this.drafts.get(key);
    if (d) { if (!d.session) d.at = this.now(); return d; }
    if (this.drafts.size >= this.limits.draftsMax) {
      const idle = [...this.drafts.values()].filter(x => x.session || !this.#busyDraft(x.key)).sort((a, b) => Boolean(b.session) - Boolean(a.session) || a.at - b.at)[0];
      if (!idle) throw fail('Too many new conversations are waiting for Chrome. Send one, or take back control in one, first.', 429, 'too_many_drafts');
      this.drafts.delete(idle.key);
    }
    d = { key, at: this.now(), session: '', title: '' };
    this.drafts.set(key, d);
    return d;
  }
  draft(key) { return isDraft(key) ? this.drafts.get(key) || null : null; }
  // The box was started over: its key stands for nothing from now on. One that became a conversation keeps pointing at it.
  dropDraft(key) { const d = this.draft(key); if (!d || d.session) return false; this.drafts.delete(key); return true; }
  #busyDraft(key) {
    if (this.attachFor(key)) return true;
    for (const r of this.requests.values()) if (r.session === key && isOpen(r)) return true;
    return false;
  }

  // The first message was sent: what the key held is conversation `session`'s from now on, and so is an ask still waiting
  // in Chrome. Answers { attach, ended } (attach null when nothing was held), or null when Pocket does not know the key or
  // it already became a conversation. The browser is told, so its popup names the conversation.
  bindDraft(key, session, title = '') {
    const d = this.draft(key);
    if (!d || d.session || !session || isDraft(session)) return null;
    const a = this.attachFor(key), ended = [];
    for (const old of [...this.attaches.values()]) if (old.session === session) ended.push(this.release(old.id, 'replaced'));
    d.session = session; d.title = cleanTitle(title).slice(0, 120); d.at = this.now();
    this.past.delete(key);
    if (a) { a.session = session; a.activeAt = this.now(); this.push(a.device, { type: 'bound', attachId: a.id, session, conversation: d.title }); }
    for (const r of this.requests.values()) {
      if (r.session !== key) continue;
      r.session = session;
      if (isOpen(r)) this.push(r.device, { type: 'bound', requestId: r.id, session, conversation: d.title });
    }
    return { attach: a, ended };
  }

  // Held control whose conversation was not started in time ends (answered, for the audit), and keys nobody uses are forgotten.
  sweepHeld() {
    const now = this.now(), ended = [];
    for (const a of [...this.attaches.values()]) if (isDraft(a.session) && now - a.since > this.limits.heldMs) ended.push(this.release(a.id, 'unstarted'));
    this.#sweepRequests();
    for (const d of [...this.drafts.values()]) if (now - d.at > this.limits.draftKeepMs && (d.session || !this.#busyDraft(d.key))) this.drafts.delete(d.key);
    return ended;
  }

  // ---- control nobody is using (1.163) ----

  // A reply to the owner ended in `session`: its idle time starts now. Where the idle limit already ended control, that
  // reply ran without it, so the notice in the message box has done its work, unless the reply went looking for Chrome
  // (missed), when giving control again is what the owner does next.
  touch(session) {
    const a = this.attachFor(session);
    if (a) a.activeAt = this.now();
    else if (!this.past.get(session)?.wanted) this.dismissEnded(session);
  }
  missed(session) { const p = this.past.get(session); if (p?.reason === 'idle') p.wanted = true; }

  // Ends control unused for longer than the limit, each conversation by its own time. `busy(session)`: is a reply to the
  // owner running there? That counts as use for as long as it runs. Control that still waits for a first message has its
  // own limit (sweepHeld). `minutes` is the owner's choice, kept so the notice can say it after the choice changes.
  sweepIdle(busy = () => false, minutes = 0) {
    const now = this.now(), ended = [];
    for (const a of [...this.attaches.values()]) {
      if (isDraft(a.session)) continue;
      if (busy(a.session)) { a.activeAt = now; continue; }
      if (now - a.activeAt <= this.limits.idleMs) continue;
      ended.push(this.release(a.id, 'idle'));
      this.past.get(a.session).minutes = minutes;
    }
    return ended;
  }

  // What the idle limit ended in `session`, for the notice in the message box: until the owner dismisses it, gives
  // control again or gets a reply that did not need Chrome, and for a day at most. Null otherwise.
  idleEnded(session) {
    const p = this.attachFor(session) ? null : this.past.get(session);
    if (!p || p.reason !== 'idle' || p.seen || this.now() - p.endedAt > PAST_MS) return null;
    return { id: p.id, mode: p.mode, device: p.device, deviceName: p.deviceName, endedAt: p.endedAt, minutes: p.minutes || 0 };
  }
  dismissEnded(session) {
    const p = this.past.get(session);
    if (p?.reason === 'idle') p.seen = true;
  }

  // ---- asks ----

  request(id) { this.#sweepRequests(); return REQUEST_ID_RE.test(String(id)) ? this.requests.get(id) || null : null; }
  requestFor(session) {
    this.#sweepRequests();
    let best = null;
    for (const r of this.requests.values()) if (r.session === session && (!best || r.at >= best.at)) best = r; // the later of two in the same millisecond
    return best;
  }
  openRequestsOf(deviceId) { this.#sweepRequests(); return [...this.requests.values()].filter(r => r.device === deviceId && isOpen(r)); }
  openRequestsFor(session) { this.#sweepRequests(); return [...this.requests.values()].filter(r => r.session === session && isOpen(r)); }

  // An ask from the owner in Pocket. An earlier open ask of the same conversation is cancelled. The browser is told at once.
  addRequest({ session, conversation = '', device, deviceName = '', kind, tabId = null, site = '', title = '' }) {
    if (!KINDS.includes(kind)) throw fail('Ask to control a tab, to attach a page, or for the tab list.', 400, 'bad_kind');
    const oneTab = kind === 'use' || kind === 'copy'; // the others name no tab: the tab list, all of Chrome, an agent browser
    if (oneTab && !isTabId(tabId)) throw fail('Choose a tab first.', 400, 'bad_tab');
    for (const r of this.requests.values()) if (r.session === session && isOpen(r)) this.endRequest(r.id, 'cancelled');
    const r = { id: newId('tr_'), session, device, deviceName: cleanTitle(deviceName).slice(0, 80), kind, tabId: oneTab ? tabId : null,
      site: oneTab ? cleanSite(site) : '', title: oneTab ? cleanTitle(title) : '', state: 'asking', at: this.now(), endedAt: 0, message: '' };
    this.requests.set(r.id, r);
    // held: the conversation has not started; control given now starts with its first message
    this.push(device, { type: 'ask', request: { id: r.id, kind: r.kind, session, conversation: cleanTitle(conversation).slice(0, 120), tabId: r.tabId, site: r.site, title: r.title, ...(isDraft(session) ? { held: true } : {}) } });
    return r;
  }

  // The extension says what happened in Chrome: 'shown' (the popup opened on it), 'fallback' (Chrome stayed behind
  // another program; the toolbar button carries a mark), 'declined'. Only the browser the ask went to.
  markRequest(id, deviceId, state) {
    const r = this.request(id);
    if (!r || r.device !== deviceId) return null;
    if (!isOpen(r)) return r;
    if (state === 'fallback') r.state = 'fallback';
    else if (state === 'shown') r.shown = true;
    else if (state === 'declined') this.endRequest(id, 'declined');
    return r;
  }

  endRequest(id, state, message = '') {
    const r = this.requests.get(id);
    if (!r || !isOpen(r)) return r || null;
    r.state = state;
    r.endedAt = this.now();
    r.message = cleanTitle(message);
    if (state === 'cancelled' || state === 'failed') this.push(r.device, { type: 'cancel', requestId: r.id });
    return r;
  }

  #sweepRequests() {
    const now = this.now();
    for (const r of [...this.requests.values()]) {
      if (isOpen(r) && now - r.at > this.limits.askMs) this.endRequest(r.id, 'failed', 'Nobody answered in Chrome.');
      if (!isOpen(r) && now - r.endedAt > this.limits.doneKeepMs) this.requests.delete(r.id);
    }
  }

  // ---- allowances ----

  // true and counted when `key` is inside max per windowMs; false (not counted) when over.
  allow(key, max, windowMs) {
    const now = this.now();
    const times = (this.windows.get(key) || []).filter(t => now - t < windowMs);
    if (times.length >= max) { this.windows.set(key, times); return false; }
    times.push(now);
    this.windows.set(key, times);
    return true;
  }

  // ---- ending everything of a browser, or everything ----

  // The browser was removed (or the bridge turned off): its attaches end, its asks fail, its waiting messages are
  // refused, its poll ends. Answers the attaches that ended.
  dropDevice(deviceId, reason = 'removed') {
    const ended = this.attachesOf(deviceId).map(a => this.release(a.id, reason));
    for (const r of this.requests.values()) if (r.device === deviceId) this.endRequest(r.id, 'failed', 'That browser was disconnected.');
    for (const [id, p] of [...this.pending]) if (p.device === deviceId) { this.pending.delete(id); clearTimeout(p.timer); p.reject(fail('That browser was disconnected.', 503, 'unreachable')); }
    const d = this.devices.get(deviceId);
    if (d?.waiter) { const w = d.waiter; d.waiter = null; clearTimeout(w.timer); w.resolve([]); }
    this.devices.delete(deviceId);
    this.exts.delete(deviceId);
    return ended;
  }

  reset(reason = 'bridge_off') {
    const ended = [];
    for (const id of new Set([...this.devices.keys(), ...[...this.attaches.values()].map(a => a.device)])) ended.push(...this.dropDevice(id, reason));
    this.drafts.clear();
    return ended;
  }
}

const isOpen = r => r.state === 'asking' || r.state === 'fallback';

// What the app's state answer shows of an attach and an ask (no ids of other conversations, nothing of a page but its
// title and site). function, not const: release() uses it.
// Can an extension of this version lend all of Chrome or open an agent browser? (Pocket for Chrome 0.4.0 on.)
export function wideVersion(v) {
  const m = /^(\d{1,4})\.(\d{1,4})(?:\.\d{1,6}){0,2}$/.exec(String(v || ''));
  return Boolean(m) && (Number(m[1]) > 0 || Number(m[2]) >= 4);
}

// held: it belongs to a conversation that has not started, so nothing can use it yet.
export function attachView(a) { return a ? { id: a.id, mode: a.mode || 'tab', device: a.device, deviceName: a.deviceName, tabId: a.tabId, title: a.title, site: a.site, since: a.since, actions: a.actions, last: a.last, ...(isDraft(a.session) ? { held: true } : {}) } : null; }
export const requestView = r => r ? { id: r.id, kind: r.kind, device: r.device, deviceName: r.deviceName, tabId: r.tabId, title: r.title, site: r.site, state: r.state, ...(r.message ? { message: r.message } : {}), ...(isDraft(r.session) ? { held: true } : {}) } : null;
