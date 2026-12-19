// Open tracker for sent email (Track emails I send, Pocket for Chrome). The extension puts a 1x1 tracking picture,
// <base>/o/<token>.gif, into an email the owner sends from Gmail and registers the token here with the subject and the
// recipients (never the body). When a recipient's mail program loads the picture, GET /o/:name calls hit(); a counted
// open waits PENDING_MS before it is real, so the owner's own Chrome can still say "that was me" (seen()). Real opens
// become events the extension reads (events()) and shows as a desktop notification. Once the other side has replied
// (the mail watcher reports it), later opens are kept quiet: counted, no event.
// The owner's own opens must not count: a hit just after sending, inside a self-view window, or right after another
// open is not counted, and seen() takes back what the owner's Chrome loaded in the last few seconds.
// One JSON file in the data directory, written atomically: { version, seq, entries, events }. Pending opens and self-view
// windows live in memory only: both last seconds, and a restart in between loses nothing that matters.
// Privacy: no IP address, no User-Agent (only the family it names: gmail, apple, outlook, other), no body.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readStore } from './store-file.mjs';

export const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
export const THREAD_RE = /^[0-9a-f]{12,20}$/;
export const TRACK = {
  subject: 200, recipients: 20, name: 120, address: 254, mailbox: 254, device: 40, why: 200,
  draftGraceMs: 10_000,   // a draft's picture loading within this of its creation is the compose window
  sentGraceMs: 10_000,    // ... and a sent one's, within this of sending
  selfViewMs: 60_000,     // after the owner's Chrome showed the picture, opens are the owner's for this long
  repeatMs: 3_000,        // an open this soon after the previous one is the same open
  pendingMs: 4_000,       // a counted open waits this long for seen() before it is real
  seenBackMs: 15_000,     // seen() takes back opens this recent
  opens: 200, events: 200, eventsPage: 50, threads: 500,
  cleanMs: 24 * 3600_000, cleanMax: 20,
  replyMs: 30 * 86400_000, replyMax: 200,
  draftKeepMs: 7 * 86400_000, keepMs: 400 * 86400_000, entries: 5000,
};
export const STATES = ['sent', 'draft', 'unsent'];
export const FILTERS = ['all', 'opened', 'unopened'];
export const VIAS = ['gmail', 'apple', 'outlook', 'other'];

const fail = (message, status = 400, code = 'bad_track') => Object.assign(new Error(message), { status, code });
const iso = t => new Date(t).toISOString(); // to the millisecond: the 3 s and 10 s rules are measured from these
const ms = v => { const t = Date.parse(v); return Number.isNaN(t) ? 0 : t; };
// one line of plain text: control characters become spaces, runs of space one
const line = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
const addr = v => { const a = line(v, TRACK.address + 1).toLowerCase(); return a.length <= TRACK.address && /^[^\s@<>"]+@[^\s@<>"]+$/.test(a) ? a : ''; };
const thread = v => typeof v === 'string' && THREAD_RE.test(v) ? v : '';

// Which mail program loaded the picture, from its User-Agent. The User-Agent itself is never kept.
export function viaFrom(ua) {
  const s = typeof ua === 'string' ? ua.trim() : '';
  if (/GoogleImageProxy/i.test(s)) return 'gmail';
  if (/Outlook|Microsoft Office|MSOffice|ms-office/i.test(s)) return 'outlook';
  if (s === 'Mozilla/5.0' || (/AppleWebKit/i.test(s) && /Macintosh|iPhone|iPad/i.test(s) && !/Safari|Chrome|Firefox|Edg/i.test(s))) return 'apple';
  return 'other';
}

// [{ name, address }] from what the extension sends: objects, or plain addresses. At most TRACK.recipients.
export function recipients(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const r of list) {
    const a = addr(typeof r === 'string' ? r : r?.address);
    if (!a || out.some(x => x.address === a)) continue;
    out.push({ name: typeof r === 'object' && r ? line(r.name, TRACK.name) : '', address: a });
    if (out.length >= TRACK.recipients) break;
  }
  return out;
}

export class TrackStore {
  constructor(file, { write, now, log, limits } = {}) {
    this.file = file;
    this.L = { ...TRACK, ...(limits || {}) }; // tests may shorten the times
    this.now = now || Date.now;
    this.write = write || ((f, data) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 }); fs.renameSync(tmp, f); });
    const d = readStore(file, { log, now: this.now });
    this.entries = Array.isArray(d.entries) ? d.entries.filter(e => e && typeof e.id === 'string' && TOKEN_RE.test(String(e.token))).map(e => this.normalize(e)) : [];
    this.events_ = Array.isArray(d.events) ? d.events.filter(e => e && Number.isInteger(e.seq) && e.seq > 0) : [];
    this.seq = Math.max(Number.isInteger(d.seq) && d.seq > 0 ? d.seq : 0, ...this.events_.map(e => e.seq));
    this.pending = new Map(); // token -> [{ at, via, quiet }]
    this.selfUntil = new Map(); // token -> ms
    if (this.prune()) this.save();
  }
  normalize(e) {
    const opens = (Array.isArray(e.opens) ? e.opens : []).filter(o => o && ms(o.at)).map(o => ({ at: o.at, via: VIAS.includes(o.via) ? o.via : 'other', ...(o.quiet ? { quiet: true } : {}) })).slice(-this.L.opens);
    return { id: e.id, token: e.token, mailbox: line(e.mailbox, this.L.mailbox).toLowerCase(), subject: line(e.subject, this.L.subject), to: recipients(e.to),
      createdAt: e.createdAt || iso(this.now()), sentAt: e.sentAt || null, state: e.state === 'sent' ? 'sent' : 'draft', thread: thread(e.thread), message: thread(e.message),
      device: line(e.device, this.L.device), clean: e.clean && typeof e.clean === 'object' ? { at: e.clean.at || null, ok: e.clean.ok === true, why: line(e.clean.why, this.L.why) } : null,
      repliedAt: e.repliedAt || null, opens, openCount: Number.isInteger(e.openCount) && e.openCount >= opens.length ? e.openCount : opens.length,
      firstOpenAt: e.firstOpenAt || (opens[0]?.at ?? null), lastOpenAt: e.lastOpenAt || (opens.at(-1)?.at ?? null) };
  }
  save() { this.write(this.file, { version: 1, seq: this.seq, entries: this.entries, events: this.events_ }); }
  view(e) { const { token, device, ...rest } = e; return structuredClone(rest); }
  byToken(token) { return typeof token === 'string' && TOKEN_RE.test(token) ? this.entries.find(e => e.token === token) || null : null; }
  // Drafts after a week, everything after 400 days, at most this.L.entries (newest kept). Answers how many went.
  prune() {
    const t = this.now(), before = this.entries.length;
    let next = this.entries.filter(e => t - ms(e.createdAt) < this.L.keepMs && !(e.state === 'draft' && t - ms(e.createdAt) >= this.L.draftKeepMs));
    if (next.length > this.L.entries) next = [...next].sort((a, b) => ms(a.createdAt) - ms(b.createdAt)).slice(next.length - this.L.entries);
    if (next.length === before) return 0;
    const kept = new Set(next);
    for (const e of this.entries) if (!kept.has(e)) { this.pending.delete(e.token); this.selfUntil.delete(e.token); }
    this.entries = next;
    return before - next.length;
  }

  // The extension put a picture into an email (draft), the email went (sent), or Undo Send took it back (unsent).
  // Idempotent on the token: a second call updates the subject, recipients and thread, and moves the state.
  register({ token, mailbox, subject, to, thread: th, device, state } = {}) {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw fail('token: 22 characters of A-Z, a-z, 0-9, - and _.');
    if (!STATES.includes(state)) throw fail('state: sent, draft or unsent.');
    const t = this.now(), at = iso(t);
    let e = this.byToken(token), changed = false;
    const subj = line(subject, this.L.subject), rcpt = recipients(to), tid = thread(th);
    if (!e) {
      this.prune();
      let id;
      do { id = randomBytes(6).toString('hex'); } while (this.entries.some(x => x.id === id));
      e = { id, token, mailbox: line(mailbox, this.L.mailbox).toLowerCase(), subject: subj, to: rcpt, createdAt: at, sentAt: null, state: 'draft', thread: tid, message: '',
        device: line(device, this.L.device), clean: null, repliedAt: null, opens: [], openCount: 0, firstOpenAt: null, lastOpenAt: null };
      this.entries.push(e);
      if (this.entries.length > this.L.entries) this.prune();
      changed = true;
    } else {
      if (subj && subj !== e.subject) { e.subject = subj; changed = true; }
      if (rcpt.length && JSON.stringify(rcpt) !== JSON.stringify(e.to)) { e.to = rcpt; changed = true; }
      if (tid && !e.thread) { e.thread = tid; changed = true; }
      if (!e.mailbox && mailbox) { e.mailbox = line(mailbox, this.L.mailbox).toLowerCase(); changed = true; }
    }
    if (state === 'sent' && e.state !== 'sent') { e.state = 'sent'; e.sentAt ||= at; changed = true; }
    else if (state === 'sent' && !e.sentAt) { e.sentAt = at; changed = true; }
    if (state === 'unsent' && e.state === 'sent') {
      // Undo Send: the email never left. Its opens were the owner's; when it is sent again, it is sent from then.
      Object.assign(e, { state: 'draft', sentAt: null, opens: [], openCount: 0, firstOpenAt: null, lastOpenAt: null, clean: null });
      this.pending.delete(token);
      changed = true;
    }
    if (changed) this.save();
    return this.view(e);
  }

  // The picture was loaded. Answers whether it counted (as a pending open). See the file's head for what does not count.
  hit(token, { ua, at } = {}) {
    const e = this.byToken(token);
    if (!e) return false;
    const t = typeof at === 'number' ? at : this.now();
    let promoted = false;
    if (e.state === 'draft') {
      if (e.sentAt) return false;
      if (t - ms(e.createdAt) < this.L.draftGraceMs) return false;
      // Loaded well after the draft was made: it was sent and the extension did not say so. It counts from now.
      e.state = 'sent'; e.sentAt = iso(t); promoted = true;
    }
    if (!promoted && t - ms(e.sentAt) < this.L.sentGraceMs) return false;
    if ((this.selfUntil.get(token) || 0) > t) { if (promoted) this.save(); return false; }
    const pend = this.pending.get(token) || [];
    const last = Math.max(ms(e.lastOpenAt), ...pend.map(o => o.at));
    if (last && t - last < this.L.repeatMs) { if (promoted) this.save(); return false; }
    pend.push({ at: t, via: viaFrom(ua), ...(e.repliedAt ? { quiet: true } : {}) });
    this.pending.set(token, pend);
    if (promoted) this.save();
    return true;
  }

  // Pending opens older than this.L.pendingMs become real, and each one that is not quiet an event. Answers the events.
  settle() {
    if (!this.pending.size) return [];
    const t = this.now(), out = [];
    let changed = false;
    for (const [token, pend] of [...this.pending]) {
      const e = this.byToken(token);
      if (!e) { this.pending.delete(token); continue; }
      const ready = pend.filter(o => t - o.at >= this.L.pendingMs), wait = pend.filter(o => t - o.at < this.L.pendingMs);
      if (wait.length) this.pending.set(token, wait); else this.pending.delete(token);
      for (const o of ready) {
        const at = iso(o.at);
        e.opens.push({ at, via: o.via, ...(o.quiet ? { quiet: true } : {}) });
        if (e.opens.length > this.L.opens) e.opens.splice(0, e.opens.length - this.L.opens);
        e.openCount += 1; e.firstOpenAt ||= at; e.lastOpenAt = at;
        changed = true;
        if (o.quiet) continue;
        const ev = { seq: ++this.seq, id: e.id, at, n: e.openCount, subject: e.subject, to: e.to[0] ? (e.to[0].name || e.to[0].address) : '',
          more: Math.max(0, e.to.length - 1), thread: e.thread, mailbox: e.mailbox, via: o.via };
        this.events_.push(ev); out.push(ev);
      }
    }
    if (this.events_.length > this.L.events) this.events_.splice(0, this.events_.length - this.L.events);
    if (changed) this.save();
    return out;
  }

  // The owner's own Gmail is showing these pictures. Answers how many of the tokens are known (for that mailbox).
  seen(tokens, { thread: th, mailbox } = {}) {
    const t = this.now(), tid = thread(th), box = line(mailbox, this.L.mailbox).toLowerCase(), floor = t - this.L.seenBackMs;
    let n = 0, changed = false;
    for (const token of new Set(Array.isArray(tokens) ? tokens : [])) {
      const e = this.byToken(token);
      if (!e || (box && e.mailbox && e.mailbox !== box)) continue;
      n++;
      this.selfUntil.set(token, t + this.L.selfViewMs);
      if (tid && !e.thread) { e.thread = tid; changed = true; }
      const pend = this.pending.get(token);
      if (pend) { const keep = pend.filter(o => o.at < floor); if (keep.length) this.pending.set(token, keep); else this.pending.delete(token); }
      const gone = e.opens.filter(o => ms(o.at) >= floor);
      if (gone.length) {
        e.opens = e.opens.filter(o => ms(o.at) < floor);
        e.openCount = Math.max(e.opens.length, e.openCount - gone.length);
        e.firstOpenAt = e.openCount ? e.firstOpenAt : null;
        e.lastOpenAt = e.opens.at(-1)?.at ?? (e.openCount ? e.lastOpenAt : null);
        // the notification it made, if the extension has not read it yet, goes too
        this.events_ = this.events_.filter(ev => !(ev.id === e.id && ms(ev.at) >= floor));
        changed = true;
      }
    }
    if (changed) this.save();
    return n;
  }

  // Events after `after`, oldest first, at most this.L.eventsPage. `seq` is the newest there is.
  events(after = 0) {
    this.settle();
    const a = Number.isFinite(Number(after)) ? Number(after) : 0;
    return { seq: this.seq, events: this.events_.filter(e => e.seq > a).slice(0, this.L.eventsPage).map(e => ({ ...e })) };
  }
  currentSeq() { this.settle(); return this.seq; }

  // { threadId: { id, opens, last, sentAt } } for sent emails with a known conversation, newest this.L.threads. Several
  // tracked emails in one conversation: the newest one's id and sentAt, every one's opens added up, the latest open.
  threads(mailbox) {
    this.settle();
    const box = line(mailbox, this.L.mailbox).toLowerCase(), out = {};
    const list = this.entries.filter(e => e.state === 'sent' && e.thread && (!box || e.mailbox === box)).sort((a, b) => ms(b.sentAt) - ms(a.sentAt));
    let n = 0;
    for (const e of list) {
      const had = out[e.thread];
      if (had) { had.opens += e.openCount; if (ms(e.lastOpenAt) > ms(had.last)) had.last = e.lastOpenAt; continue; }
      if (n >= this.L.threads) continue;
      out[e.thread] = { id: e.id, opens: e.openCount, last: e.lastOpenAt, sentAt: e.sentAt }; n++;
    }
    return out;
  }

  // The owner's list: sent emails, newest first. Drafts are left out.
  list({ filter = 'all' } = {}) {
    this.settle();
    const f = FILTERS.includes(filter) ? filter : 'all';
    const sent = this.entries.filter(e => e.state === 'sent').sort((a, b) => ms(b.sentAt) - ms(a.sentAt));
    const opened = sent.filter(e => e.openCount > 0).length;
    const items = (f === 'opened' ? sent.filter(e => e.openCount > 0) : f === 'unopened' ? sent.filter(e => !e.openCount) : sent).map(e => this.view(e));
    return { items, counts: { all: sent.length, opened, unopened: sent.length - opened } };
  }

  remove(id) {
    const i = this.entries.findIndex(e => e.id === id);
    if (i < 0) return false;
    const [e] = this.entries.splice(i, 1);
    this.pending.delete(e.token); this.selfUntil.delete(e.token);
    this.events_ = this.events_.filter(ev => ev.id !== id);
    this.save();
    return true;
  }

  // ---- the mail watcher's side ----

  // Sent emails whose copy in Sent still carries the picture, oldest first: [{ token, at }]. One not cleaned within a day
  // is given up on (clean: { ok: false, why: 'not found' }).
  cleanPending(mailbox) {
    const t = this.now(), box = line(mailbox, this.L.mailbox).toLowerCase();
    let changed = false;
    for (const e of this.entries) if (e.state === 'sent' && e.clean === null && t - ms(e.sentAt) >= this.L.cleanMs) { e.clean = { at: iso(t), ok: false, why: 'not found' }; changed = true; }
    if (changed) this.save();
    return this.entries.filter(e => e.state === 'sent' && e.clean === null && e.mailbox === box)
      .sort((a, b) => ms(a.sentAt) - ms(b.sentAt)).slice(0, this.L.cleanMax).map(e => ({ token: e.token, at: e.sentAt }));
  }
  // What the watcher did. Idempotent: a result already recorded changes nothing; a success replaces a failure.
  cleanDone(token, { ok, thread: th, message, why, at } = {}) {
    const e = this.byToken(token);
    if (!e) return false;
    const good = ok === true;
    if (e.clean && (e.clean.ok || !good)) return false;
    const t = typeof at === 'number' ? at : ms(at) || this.now();
    e.clean = { at: iso(t), ok: good, why: line(why, this.L.why) };
    const tid = thread(th), mid = thread(message);
    if (tid && !e.thread) e.thread = tid;
    if (mid) e.message = mid;
    this.save();
    return true;
  }
  // Conversations to watch for a reply: sent within 30 days, with a thread, no reply yet. Newest first, at most 200.
  replyWatch(mailbox) {
    const t = this.now(), box = line(mailbox, this.L.mailbox).toLowerCase(), out = [];
    const list = this.entries.filter(e => e.state === 'sent' && e.thread && !e.repliedAt && e.mailbox === box && t - ms(e.sentAt) < this.L.replyMs).sort((a, b) => ms(b.sentAt) - ms(a.sentAt));
    for (const e of list) { if (!out.includes(e.thread)) out.push(e.thread); if (out.length >= this.L.replyMax) break; }
    return out;
  }
  // The other side replied in `thread` at `at`: every email of that conversation sent before then goes quiet. Answers how
  // many changed. `mailbox`, when given, keeps it to that mailbox's emails.
  replied(th, at, { mailbox } = {}) {
    const tid = thread(th), t = typeof at === 'number' ? at : ms(at);
    if (!tid || !t) return 0;
    const box = line(mailbox, this.L.mailbox).toLowerCase();
    let n = 0;
    for (const e of this.entries) if (e.thread === tid && e.state === 'sent' && !e.repliedAt && ms(e.sentAt) < t && (!box || e.mailbox === box)) { e.repliedAt = iso(t); n++; }
    if (n) this.save();
    return n;
  }
}
