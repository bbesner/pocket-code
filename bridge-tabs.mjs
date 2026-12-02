// Slice C of the browser bridge (docs/plans/browser-bridge.md, "Slice C: per-tab attach"): what Pocket keeps, in memory
// only, while a paired browser lends a conversation one of its tabs.
//
//   - a message queue per browser, which the extension's service worker long-polls (GET /api/bridge/poll);
//   - messages that wait for the browser's answer (a command, the tab list), each with a deadline;
//   - attaches: one tab of one browser lent to one conversation, until it is taken back, the tab closes or leaves its site,
//     the browser is removed, the bridge is turned off, or Pocket restarts (nothing here is written to disk);
//   - asks: the owner asked from Pocket for a tab, a copy of a tab or the tab list, and Chrome's prompt on that computer
//     answers it;
//   - sliding-window allowances.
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
});
export const KINDS = Object.freeze(['use', 'copy', 'list']);
export const ACTIONS = Object.freeze(['status', 'read', 'click', 'type', 'screenshot']);
export const RELEASE_REASONS = Object.freeze(['owner', 'agent', 'closed', 'moved', 'restart', 'blocked', 'replaced', 'removed', 'bridge_off', 'paused']);
export const TAB_ID_MAX = 2 ** 31 - 1;

const newId = prefix => prefix + randomBytes(6).toString('hex');
const fail = (message, status, code) => Object.assign(new Error(message), { status, code });

// ---- validation of what the extension and the app send ----

export const ATTACH_ID_RE = /^ta_[0-9a-f]{12}$/;
export const REQUEST_ID_RE = /^tr_[0-9a-f]{12}$/;
export const MSG_ID_RE = /^tm_[0-9a-f]{12}$/;
export const isTabId = v => Number.isInteger(v) && v >= 0 && v <= TAB_ID_MAX;
// A host name as Chrome reports it for an http(s) tab: lower case, no port, no user. '' when it is not one.
export function cleanSite(v) {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(s) || /^\[[0-9a-f:.]+\]$/.test(s) ? s : '';
}
export const cleanTitle = v => String(typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

// Sites no attach may ever name, whatever the extension says: Pocket's own host (an agent could otherwise click Allow on
// its own approval card) and the Cloudflare Access sign-in pages. The extension checks the same and the owner's
// never-touch list as well.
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
  return { action, args };
}

// The words for a command, for the attach's "Last:" line and the popup. Never the typed value.
export function commandWords(action, args = {}) {
  const which = args.ref ? `control ${args.ref}` : args.text ? `“${String(args.text).slice(0, 60)}”` : '';
  return { status: 'checked the tab', read: 'read the page', click: `clicked ${which}`, type: `typed into ${which}${args.enter ? ' and pressed Enter' : ''}`, screenshot: 'took a screenshot' }[action] || action;
}

// ---- the hub ----

export class TabHub {
  constructor({ now = () => Date.now(), limits = TABS } = {}) {
    this.now = now;
    this.limits = limits;
    this.devices = new Map();   // device id -> { seenAt, waiter, queue }
    this.pending = new Map();   // message id -> { device, resolve, reject, timer }
    this.attaches = new Map();  // attach id -> attach
    this.requests = new Map();  // request id -> request
    this.windows = new Map();   // allowance key -> [times]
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

  // Lends tab `tabId` of browser `device` to `session`. Any other attach of that conversation, and any other attach of that
  // tab, ends first (reason 'replaced'); the answer lists them so the caller can tell the browser and the audit.
  addAttach({ session, device, deviceName = '', tabId, site, title }) {
    if (!isTabId(tabId)) throw fail('That is not a Chrome tab.', 400, 'bad_tab');
    const s = cleanSite(site);
    if (!s) throw fail('Only a web page (http or https) can be lent to Pocket.', 400, 'bad_site');
    const ended = [];
    for (const a of [...this.attaches.values()]) if (a.session === session || (a.device === device && a.tabId === tabId)) ended.push(this.release(a.id, 'replaced'));
    const a = { id: newId('ta_'), session, device, deviceName: cleanTitle(deviceName).slice(0, 80), tabId, site: s, title: cleanTitle(title), since: this.now(), actions: 0, last: '' };
    this.attaches.set(a.id, a);
    return { attach: a, ended };
  }

  release(id, reason = 'owner') {
    const a = this.attaches.get(id);
    if (!a) return null;
    this.attaches.delete(id);
    this.push(a.device, { type: 'release', attachId: a.id, reason });
    return { ...a, reason };
  }

  noteCommand(id, words) {
    const a = this.attaches.get(id);
    if (a) { a.actions += 1; a.last = String(words || '').slice(0, 120); }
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

  // An ask from the owner in Pocket. An earlier open ask of the same conversation is cancelled. The browser is told at once.
  addRequest({ session, conversation = '', device, deviceName = '', kind, tabId = null, site = '', title = '' }) {
    if (!KINDS.includes(kind)) throw fail('Ask for a tab to use, a copy of a tab, or the tab list.', 400, 'bad_kind');
    if (kind !== 'list' && !isTabId(tabId)) throw fail('Choose a tab first.', 400, 'bad_tab');
    for (const r of this.requests.values()) if (r.session === session && isOpen(r)) this.endRequest(r.id, 'cancelled');
    const r = { id: newId('tr_'), session, device, deviceName: cleanTitle(deviceName).slice(0, 80), kind, tabId: kind === 'list' ? null : tabId,
      site: cleanSite(site), title: cleanTitle(title), state: 'asking', at: this.now(), endedAt: 0, message: '' };
    this.requests.set(r.id, r);
    this.push(device, { type: 'ask', request: { id: r.id, kind: r.kind, session, conversation: cleanTitle(conversation).slice(0, 120), tabId: r.tabId, site: r.site, title: r.title } });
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
    return ended;
  }

  reset(reason = 'bridge_off') {
    const ended = [];
    for (const id of new Set([...this.devices.keys(), ...[...this.attaches.values()].map(a => a.device)])) ended.push(...this.dropDevice(id, reason));
    return ended;
  }
}

const isOpen = r => r.state === 'asking' || r.state === 'fallback';

// What the app's state answer shows of an attach and an ask (no ids of other conversations, nothing of a page but its
// title and site).
export const attachView = a => a ? { id: a.id, device: a.device, deviceName: a.deviceName, tabId: a.tabId, title: a.title, site: a.site, since: a.since, actions: a.actions, last: a.last } : null;
export const requestView = r => r ? { id: r.id, kind: r.kind, device: r.device, deviceName: r.deviceName, tabId: r.tabId, title: r.title, site: r.site, state: r.state, ...(r.message ? { message: r.message } : {}) } : null;
