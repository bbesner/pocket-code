// Delegated supervision of one conversation by an enrolled voice connector, and the owner's take-back.
//
// One grant per conversation, owned by this daemon and kept in supervision.json. A grant names the owner's install, the
// enrolled supervisor (the connector's verified fingerprint) and the exact conversation id. It is asked for by the
// connector, and it starts only when the signed-in owner allows it in Pocket: a connector, and so a scheduled run of
// one, can use a grant or end it, never give itself one or make one last longer.
//
// Every change of who may steer the conversation (a grant starting, ending, being taken back, the owner steering) takes
// the next number of one counter. A grant's id and that number are its fence: a supervised write names both, and they are
// compared again, with no await in between, at the moment the write would reach the provider. A write that was being
// prepared when the owner took the conversation back therefore never arrives.
//
// Receipts: a supervised write reserves its receipt on disk before it is dispatched. The same action again gets the same
// receipt; the same identifier with a different action is a conflict; the question request or the reply it answers is
// used once, whatever identifier a second write carries. A write whose outcome is not known (a crash between the
// reservation and the provider's answer) is never sent again: the grant ends and the owner reconciles.
//
// Pure of the server: the store takes its file, a clock and callbacks, so the rules are unit-tested without one
// (test/supervision.test.mjs).
import { createHash, randomUUID } from 'node:crypto';
import { atomicWrite } from './usage.mjs';
import { readStore } from './store-file.mjs';

// How much of the feature is on (POCKET_VOICE_SUPERVISION). Each level includes the ones before it.
//   off      nothing: every supervision route answers as if it did not exist
//   read     grants can be asked for, allowed, shown, taken back and read; no supervised write
//   answers  an exact answer to a live question request
//   replies  a reply to an idle conversation, and binding a conversation the connector has just started
export const LEVELS = ['off', 'read', 'answers', 'replies'];
export const levelOf = v => LEVELS.includes(v) ? v : 'off';
export const levelAtLeast = (have, need) => LEVELS.indexOf(levelOf(have)) >= LEVELS.indexOf(need);

export const DEFAULT_EXPIRY_MS = 4 * 3600_000; // a grant with no deadline from the owner
export const MAX_EXPIRY_MS = 24 * 3600_000; // the longest any grant runs, deadline or not
export const PENDING_MS = 15 * 60_000; // how long a request waits for the owner's answer
export const POLL_MINUTES = 20; // the pace the connector is told to keep
export const FINGERPRINT = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY = /^[a-zA-Z0-9-]{16,80}$/;
const LABEL_MAX = 40, PAST_MAX = 200, RECEIPT_AGE_MS = 7 * 24 * 3600_000, RECEIPT_MAX = 2000;

// Why a grant ended. `owner`: the person; `supervisor`: the connector; `pocket`: a rule here.
export const END_REASONS = {
  taken_back: 'You took the conversation back',
  owner_steered: 'You steered the conversation yourself',
  denied: 'You declined the request',
  completed: 'The supervisor reported the work finished',
  withdrawn: 'The supervisor withdrew',
  needs_owner: 'The supervisor needs you',
  expired: 'The time you allowed ran out',
  request_expired: 'The request was not answered in time',
  paused: 'Pocket was paused',
  closed: 'The conversation was closed',
  uncertain_delivery: 'A supervised action could not be confirmed',
  not_enrolled: 'The supervisor is no longer enrolled',
  disabled: 'Supervision was turned off',
  replaced: 'A newer request replaced it',
};
const SUPERVISOR_REASONS = new Set(['completed', 'withdrawn', 'needs_owner']);

export const fail = (status, code, message, extra) => Object.assign(new Error(message), { status, code, ...extra });
// The keyed stores (grants by conversation, receipts, labels) have no prototype, so a key that came off the wire can
// only ever name an entry, never something inherited. Whatever the routes validated first, this holds here too.
const RESERVED_KEYS = ['__proto__', 'constructor', 'prototype'];
const bare = v => {
  const out = Object.create(null);
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) if (!RESERVED_KEYS.includes(k)) out[k] = x;
  return out;
};
const text = (v, max, name, required) => {
  if (v == null || v === '') { if (required) throw fail(400, 'invalid_terms', `Say ${name}.`); return ''; }
  if (typeof v !== 'string') throw fail(400, 'invalid_terms', `${name} must be text.`);
  const s = v.replace(/\r\n?/g, '\n').trim();
  if (!s && required) throw fail(400, 'invalid_terms', `Say ${name}.`);
  if (s.length > max) throw fail(400, 'invalid_terms', `${name} is longer than ${max} characters.`);
  return s;
};
// Two texts are the same decision when they match character for character once the ends are trimmed and runs of
// whitespace are one space. Case and punctuation count.
export const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ');

// The enrolled supervisors (POCKET_VOICE_SUPERVISORS): {"<connector fingerprint>": "Default label"}.
export function parseSupervisors(raw) {
  const out = new Map();
  let d; try { d = JSON.parse(raw || '{}'); } catch { return out; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return out;
  for (const [id, label] of Object.entries(d)) {
    if (!FINGERPRINT.test(id)) continue;
    out.set(id, cleanLabel(label) || 'ChatGPT');
  }
  return out;
}
// A label is words for the strip and nothing else: no control or format characters, one line, at most LABEL_MAX.
export function cleanLabel(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX).trim();
}

// What the owner is asked to allow. Everything a supervised write is later checked against is here, fixed when the
// request is made; nothing in a later call can widen it.
export function cleanTerms(input, { now = Date.now() } = {}) {
  const t = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const decisions = t.decisions == null ? [] : t.decisions;
  if (!Array.isArray(decisions) || decisions.length > 12) throw fail(400, 'invalid_terms', 'List at most 12 permitted decisions.');
  const seen = new Set(), list = [];
  for (const d of decisions) { const s = text(d, 200, 'A permitted decision', true); const k = s.replace(/\s+/g, ' '); if (!seen.has(k)) { seen.add(k); list.push(s); } }
  const terms = {
    goal: text(t.goal, 1000, 'the goal', true),
    finishLine: text(t.finishLine, 1000, 'the finish line', true),
    evidence: text(t.evidence, 1000, 'the evidence that shows it is finished', true),
    decisions: list,
    recommended: t.recommended === true, // may pick the one option the agent marked Recommended
    idleText: text(t.idleText, 2000, 'The idle continuation text', false),
    exclusions: text(t.exclusions, 1000, 'The exclusions', false),
    model: text(t.model, 120, 'The model', false),
    effort: text(t.effort, 20, 'The effort', false),
    notify: t.notify === 'none' ? 'none' : 'push',
  };
  let deadline = null;
  if (t.expiresAt != null && t.expiresAt !== '') {
    deadline = typeof t.expiresAt === 'number' ? t.expiresAt : Date.parse(String(t.expiresAt));
    if (!Number.isFinite(deadline) || deadline <= now + 60_000) throw fail(400, 'invalid_terms', 'The deadline must be a time at least a minute from now.');
    if (deadline > now + MAX_EXPIRY_MS + PENDING_MS) throw fail(400, 'invalid_terms', 'A grant runs for at most 24 hours.');
  }
  return { terms, deadline };
}
// May start a reply by itself: it named a decision, the recommended option, or idle text.
export const startsReplies = terms => Boolean(terms?.idleText || terms?.recommended || terms?.decisions?.length);

// Is `value` one the grant lets the supervisor choose from `options` (the card's own option texts)?
// `rec` is the index of the option the agent marked Recommended, when there is exactly one.
export function decisionPermitted(terms, value, options, rec = null) {
  if (typeof value !== 'string' || !Array.isArray(options)) return false;
  const at = options.findIndex(o => sameText(o, value));
  if (at < 0) return false; // only an option the card itself offers
  if (terms.decisions.some(d => sameText(d, value))) return true;
  return terms.recommended === true && Number.isInteger(rec) && rec === at;
}
// A native question's options carry "(Recommended)" in the label, when the agent marked one.
const REC = /\s*(?:[-–—:]\s*)?[(\[]\s*recommended\s*[)\]]\s*$/i;
export function recommendedIndex(labels) {
  const hits = (labels || []).map((l, i) => REC.test(String(l)) ? i : -1).filter(i => i >= 0);
  return hits.length === 1 ? hits[0] : null;
}
// Every question in a live request answered with one permitted option each. Anything else is not delegated: a question
// with no options (free text), a secret one, a multiple choice, an answer the card does not offer.
export function answersPermitted(terms, request, answers) {
  if (!request || !Array.isArray(request.questions) || !answers || typeof answers !== 'object' || Array.isArray(answers)) return { ok: false, why: 'invalid' };
  const ids = request.questions.map(q => q.id);
  const given = Object.keys(answers);
  if (given.length !== ids.length || !ids.every(id => given.includes(id))) return { ok: false, why: 'partial' };
  for (const q of request.questions) {
    if (q.isSecret) return { ok: false, why: 'sensitive' };
    const a = answers[q.id];
    if (!Array.isArray(a) || a.length !== 1 || typeof a[0] !== 'string') return { ok: false, why: 'ambiguous' };
    const labels = (q.options || []).map(o => o.label);
    if (!labels.length) return { ok: false, why: 'ambiguous' };
    if (!decisionPermitted(terms, a[0], labels, recommendedIndex(labels))) return { ok: false, why: 'not_delegated' };
  }
  return { ok: true };
}

// The revision a supervised write must name: any change to what could be acted on changes it.
export const revisionOf = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
export const payloadHash = payload => createHash('sha256').update(JSON.stringify(payload)).digest('hex');

export class Supervision {
  constructor(file, { write = atomicWrite, now = Date.now, log = () => {}, enrolled = () => new Map(), onChange = () => {} } = {}) {
    Object.assign(this, { file, write, now, log, enrolled, onChange });
    const d = file ? readStore(file, { log }) : {};
    this.seq = Number.isSafeInteger(d.seq) ? d.seq : 0;
    this.grants = bare(d.grants);
    this.past = Array.isArray(d.past) ? d.past : [];
    this.receipts = bare(d.receipts);
    this.consumed = bare(d.consumed);
    this.labels = bare(d.labels);
    this.inflight = new Map();
    // A receipt reserved and never settled: Pocket stopped between the reservation and the provider's answer. Whether
    // the write arrived is not known, so it is never sent again and its grant ends for the owner to reconcile.
    let changed = false;
    for (const r of Object.values(this.receipts)) {
      if (r.state !== 'reserved') continue;
      r.state = 'uncertain'; changed = true;
      const g = this.grantAt(r.session);
      if (g && g.id === r.grant && g.status !== 'ended') this.finish(g, 'pocket', 'uncertain_delivery', null, this.now());
    }
    if (changed) this.saveSoft();
  }

  // An end holds in memory at once, which is what every check reads. When the disk refuses the write, the end is kept
  // and saved again at the next change or sweep (`unsaved`); until then a restart would bring the grant back, so the
  // owner is told. Starting a grant is the other way round: it does not start unless it was saved.
  saveSoft() {
    try { this.save(); this.unsaved = false; return true; }
    catch (e) { this.unsaved = true; this.log(`supervision: not saved (${e.message}); it holds until Pocket restarts`); return false; }
  }
  // The sweep: the time limits and enrollment applied to every live grant, and a save that failed tried again.
  tick() { this.live(); if (this.unsaved) this.saveSoft(); }

  save() {
    if (!this.file) return;
    this.prune();
    this.write(this.file, { v: 1, seq: this.seq, grants: this.grants, past: this.past, receipts: this.receipts, consumed: this.consumed, labels: this.labels });
  }
  prune() {
    const cutoff = this.now() - RECEIPT_AGE_MS;
    for (const [k, r] of Object.entries(this.receipts)) if (r.state !== 'reserved' && (r.at || 0) < cutoff) delete this.receipts[k];
    const keys = Object.keys(this.receipts).filter(k => this.receipts[k].state !== 'reserved').sort((a, b) => (this.receipts[a].at || 0) - (this.receipts[b].at || 0));
    for (const k of keys.slice(0, Math.max(0, keys.length - RECEIPT_MAX))) delete this.receipts[k];
    for (const [k, c] of Object.entries(this.consumed)) if ((c.at || 0) < cutoff) delete this.consumed[k];
    if (this.past.length > PAST_MAX) this.past = this.past.slice(-PAST_MAX);
    for (const [s, g] of Object.entries(this.grants)) if (g.status === 'ended' && (g.endedAt || 0) < cutoff) delete this.grants[s];
  }

  // ---- labels: the owner's own name for a supervisor, keyed by its stable id. Words only: a label confers nothing.
  label(id) { return cleanLabel(this.labels[id]) || this.enrolled().get(id) || 'ChatGPT'; }
  setLabel(id, label) {
    if (!FINGERPRINT.test(String(id))) throw fail(400, 'invalid_supervisor', 'Unknown supervisor.');
    const clean = cleanLabel(label);
    if (clean) this.labels[id] = clean; else delete this.labels[id];
    this.save();
    for (const g of Object.values(this.grants)) if (g.supervisor === id && g.status !== 'ended') this.onChange(g, 'label');
    return this.label(id);
  }

  // The label of the supervisor a grant belongs to, for the words "Started by …" on a reply it started.
  labelOfGrant(grantId) {
    const g = Object.values(this.grants).find(x => x.id === grantId) || this.past.findLast(x => x.id === grantId);
    return g ? this.label(g.supervisor) : 'the supervisor';
  }

  // ---- reading
  // The grant stored for a conversation id, ended ones included. Only a string that is not a reserved name is looked up.
  grantAt(session) {
    if (typeof session !== 'string' || session === '__proto__' || session === 'constructor' || session === 'prototype') return undefined;
    return Object.hasOwn(this.grants, session) ? this.grants[session] : undefined;
  }
  // The conversation's live grant (pending or active), after its time limits are applied; null when there is none.
  current(session) {
    const g = this.grantAt(session);
    if (!g || g.status === 'ended') return null;
    const now = this.now();
    if (g.status === 'pending' && now >= g.pendingUntil) { this.finish(g, 'pocket', 'request_expired', null, now); this.saveSoft(); return null; }
    if (g.status === 'active' && now >= g.expiresAt) { this.finish(g, 'pocket', 'expired', null, now); this.saveSoft(); return null; }
    if (!this.enrolled().has(g.supervisor)) { this.finish(g, 'pocket', 'not_enrolled', null, now); this.saveSoft(); return null; }
    return g;
  }
  active(session) { const g = this.current(session); return g?.status === 'active' ? g : null; }
  // The newest grant this supervisor had on the conversation, ended ones included (so it learns why it ended).
  latestFor(session, supervisor) {
    this.current(session);
    const g = this.grantAt(session);
    if (g && g.supervisor === supervisor) return g;
    for (let i = this.past.length - 1; i >= 0; i--) if (this.past[i].session === session && this.past[i].supervisor === supervisor) return this.past[i];
    return null;
  }
  // Every live grant, for the conversation list and the sweep.
  live() { return Object.keys(this.grants).map(s => this.current(s)).filter(Boolean); }
  // What the owner's screens show for a conversation: null unless a grant is active.
  view(session) {
    const g = this.active(session);
    return g ? { id: g.id, supervisor: g.supervisor, label: this.label(g.supervisor), since: g.activatedAt, expiresAt: g.expiresAt } : null;
  }

  // ---- changes
  // The connector asks. An identical request from the same supervisor (the same key) returns the one already made, so a
  // retry never makes two. Anything else while a grant is live is refused: one grant per conversation.
  request({ session, supervisor, terms, deadline = null, key }) {
    if (!FINGERPRINT.test(String(supervisor)) || !this.enrolled().has(supervisor)) throw fail(403, 'not_enrolled', 'This connection is not enrolled as a supervisor.');
    if (typeof key !== 'string' || !KEY.test(key)) throw fail(400, 'invalid_request', 'A request identifier is required.');
    const now = this.now(), hash = payloadHash({ terms, deadline });
    const live = this.current(session);
    if (live) {
      if (live.supervisor === supervisor && live.requestKey === key) {
        if (live.requestHash !== hash) throw fail(409, 'request_conflict', 'This request identifier was already used for different terms.');
        return live;
      }
      throw fail(409, 'already_supervised', live.status === 'pending' ? 'A supervision request is already waiting for the owner in this conversation.' : 'This conversation is already supervised.');
    }
    if (typeof session !== 'string' || session === '__proto__' || session === 'constructor' || session === 'prototype') throw fail(404, 'unavailable', 'Pocket conversation unavailable.');
    const prior = this.grantAt(session);
    if (prior && prior.supervisor === supervisor && prior.requestKey === key) {
      if (prior.requestHash !== hash) throw fail(409, 'request_conflict', 'This request identifier was already used for different terms.');
      return prior; // the same request again after it ended: its end is the answer, never a second grant
    }
    const g = { id: randomUUID(), session, supervisor, status: 'pending', version: ++this.seq, terms, deadline, requestKey: key, requestHash: hash,
      createdAt: now, pendingUntil: now + PENDING_MS, activatedAt: null, expiresAt: null, endedAt: null, endedBy: null, endReason: null, result: null };
    this.grants[session] = g;
    if (prior) this.past.push(prior);
    try { this.save(); }
    catch { if (prior) { this.grants[session] = prior; this.past.pop(); } else delete this.grants[session]; throw fail(503, 'not_saved', 'The request could not be saved. Nothing was asked.'); }
    this.onChange(g, 'requested');
    return g;
  }
  // The owner answers the request. Only this starts a grant.
  decide(session, grantId, allow) {
    const g = this.current(session);
    if (!g || g.id !== grantId || g.status !== 'pending') throw fail(409, 'request_gone', 'This request is no longer waiting. It was answered, withdrawn or it expired.');
    const now = this.now();
    if (!allow) { this.finish(g, 'owner', 'denied', null, now); this.saveSoft(); return g; }
    const until = g.deadline ? Math.min(g.deadline, now + MAX_EXPIRY_MS) : now + DEFAULT_EXPIRY_MS;
    if (until <= now) { this.finish(g, 'pocket', 'expired', null, now); this.saveSoft(); throw fail(409, 'request_gone', 'The deadline in this request has passed.'); }
    const was = { status: g.status, version: g.version, activatedAt: g.activatedAt, expiresAt: g.expiresAt };
    Object.assign(g, { status: 'active', version: ++this.seq, activatedAt: now, expiresAt: until });
    try { this.save(); }
    catch { Object.assign(g, was); throw fail(503, 'not_saved', 'Supervision could not be saved, so it did not start. Try again.'); }
    this.onChange(g, 'started');
    return g;
  }
  finish(g, by, reason, result, now) {
    Object.assign(g, { status: 'ended', version: ++this.seq, endedAt: now, endedBy: by, endReason: reason, result: result || null });
    this.onChange(g, 'ended');
  }
  // End the conversation's live grant. Returns the ended grant, or null when there was none (which is not an error:
  // a take-back that finds nothing to take back has still left the owner in control).
  end(session, { by, reason, result = null, grantId = null, supervisor = null } = {}) {
    const g = this.current(session);
    if (!g) return null;
    if (grantId && g.id !== grantId) return null;
    if (supervisor && g.supervisor !== supervisor) return null;
    this.finish(g, by, reason, result, this.now());
    this.saveSoft();
    return g;
  }
  // The supervisor ends its own grant with a reason and one result or blocker. Ending it twice returns the same end.
  supervisorEnd({ session, supervisor, grantId, reason, result }) {
    if (!SUPERVISOR_REASONS.has(reason)) throw fail(400, 'invalid_request', 'Say why: completed, withdrawn or needs_owner.');
    const clean = text(result, 2000, 'The result', false);
    const g = this.latestFor(session, supervisor);
    if (!g || g.id !== grantId) throw fail(404, 'unavailable', 'Pocket conversation unavailable.');
    if (g.status === 'ended') return g;
    this.finish(g, 'supervisor', reason, clean, this.now());
    this.saveSoft();
    return g;
  }
  endAll(reason, by = 'pocket', only = () => true) {
    const ended = [];
    for (const g of this.live()) if (only(g)) { this.finish(g, by, reason, null, this.now()); ended.push(g); }
    if (ended.length) this.saveSoft();
    return ended;
  }

  // ---- the fence
  // The check a supervised write passes when it arrives and again, with nothing awaited in between, at the moment it
  // would reach the provider. Throws; never answers with a reason that names another supervisor or the owner's terms.
  check(session, { supervisor, grantId, version }) {
    const gone = () => fail(409, 'supervision_ended', 'This conversation is no longer supervised by this connection. The owner is in control.', { ownerInControl: true });
    const g = this.current(session);
    if (!g || g.status !== 'active' || g.supervisor !== supervisor || g.id !== grantId) throw gone();
    if (g.version !== version) throw gone();
    return g;
  }

  // ---- receipts
  // Run a supervised write once. `action` returns { status, body }: 2xx is delivered and kept; 4xx (and a start that did
  // not begin) reached nothing and is forgotten, so it can be asked again; anything else, or a throw, is not known, and
  // ends the grant. `target` is what the write uses up: a question request, or the reply it answers.
  async deliver({ grant, key, payload, target }, action) {
    if (typeof key !== 'string' || !KEY.test(key)) throw fail(400, 'invalid_request', 'An action identifier is required.');
    const rkey = [grant.supervisor, grant.session, grant.id, key].join(':'), tkey = grant.session + '|' + target, hash = payloadHash(payload);
    const prior = this.receipts[rkey];
    if (prior) {
      if (prior.hash !== hash) throw fail(409, 'action_conflict', 'This action identifier was already used for a different action.');
      if (this.inflight.has(rkey)) return this.inflight.get(rkey);
      if (prior.state === 'done') return prior.response;
      throw fail(409, 'delivery_uncertain', 'This action may or may not have been delivered. It was not sent again. The owner needs to check the conversation.');
    }
    const used = this.consumed[tkey];
    if (used && used.key !== rkey) throw fail(409, 'already_answered', 'This was already answered. Read the current status.');
    this.receipts[rkey] = { session: grant.session, grant: grant.id, supervisor: grant.supervisor, target, hash, state: 'reserved', at: this.now() };
    this.consumed[tkey] = { key: rkey, at: this.now() };
    try { this.save(); }
    catch { delete this.receipts[rkey]; delete this.consumed[tkey]; throw fail(503, 'receipt_unavailable', 'A receipt could not be saved. Nothing was sent.'); }
    const forget = () => { delete this.receipts[rkey]; delete this.consumed[tkey]; try { this.save(); } catch { } };
    const unknown = () => {
      if (this.receipts[rkey]) this.receipts[rkey].state = 'uncertain';
      const g = this.grantAt(grant.session);
      if (g && g.id === grant.id && g.status !== 'ended') this.finish(g, 'pocket', 'uncertain_delivery', null, this.now());
      try { this.save(); } catch { }
      return { status: 503, body: { error: 'This action may or may not have been delivered. It was not sent again, and supervision ended. The owner needs to check the conversation.', code: 'delivery_uncertain' } };
    };
    // One microtask later, so the reservation is in place before a simultaneous write is looked at.
    const run = Promise.resolve().then(action).then(response => {
      if (!response || !Number.isInteger(response.status)) return unknown();
      if ((response.status >= 400 && response.status < 500) || response.body?.code === 'not_started') { forget(); return response; }
      if (response.status >= 300) return unknown();
      Object.assign(this.receipts[rkey], { state: 'done', response });
      try { this.save(); } catch { return unknown(); }
      return response;
    }, () => unknown()).finally(() => this.inflight.delete(rkey));
    this.inflight.set(rkey, run);
    return run;
  }
}
