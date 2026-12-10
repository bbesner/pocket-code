// Conversations a voice assistant started, and the owner's take-back.
//
// The rule is ownership by who started the conversation. A conversation an enrolled voice assistant starts through the
// voice bridge is that assistant's: it is shown as an agent conversation under the assistant's name, the assistant may
// go on writing to it (a message, an answer to a question), and its replies are unattended work. That lasts until the
// owner taps Take back in the conversation. From then on the conversation is the owner's for good: the assistant can
// read it and nothing more. Every other conversation (one the owner started, one another assistant started, one
// started by voice before this was switched on) is read-only to the assistant from the start.
//
// The assistant is named by the bridge (the connector's fingerprint, a header on a request that carries the bridge's
// key) and must be enrolled here in POCKET_VOICE_AGENTS: {"<connector fingerprint>": "Name"}. The bridge's key proves
// the bridge and nothing about who is asking, so nothing in this file is decided by a conversation id alone.
//
// Pure of the server: the store takes its file, a clock and the enrolled list, so the rules are unit-tested without one
// (test/voice-agents.test.mjs).
import { atomicWrite } from './usage.mjs';
import { readStore } from './store-file.mjs';

export const FINGERPRINT = /^[a-f0-9]{64}$/;
const LABEL_MAX = 40, RECORD_MAX = 5000, DEFAULT_LABEL = 'Voice assistant';
const RESERVED_KEYS = ['__proto__', 'constructor', 'prototype'];

export const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
// The keyed stores have no prototype, so a key that came off the wire can only ever name an entry, never something
// inherited.
const bare = v => {
  const out = Object.create(null);
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) if (!RESERVED_KEYS.includes(k)) out[k] = x;
  return out;
};
// A name is words for the mark and nothing else: no control or format characters, one line, at most LABEL_MAX.
export function cleanLabel(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX).trim();
}
// The enrolled voice assistants (POCKET_VOICE_AGENTS): {"<connector fingerprint>": "Default name"}.
export function parseAgents(raw) {
  const out = new Map();
  let d; try { d = JSON.parse(raw || '{}'); } catch { return out; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return out;
  for (const [id, label] of Object.entries(d)) if (FINGERPRINT.test(id)) out.set(id, cleanLabel(label) || DEFAULT_LABEL);
  return out;
}

export class VoiceAgents {
  constructor(file, { write = atomicWrite, now = Date.now, log = () => {}, enrolled = () => new Map() } = {}) {
    Object.assign(this, { file, write, now, log, enrolled, unsaved: false });
    const d = file ? readStore(file, { log }) : {};
    this.sessions = bare(d.sessions); // conversation id -> { agent, at, takenBackAt? }
    this.labels = bare(d.labels); // connector fingerprint -> the owner's own name for it
    for (const [k, r] of Object.entries(this.sessions)) if (!r || typeof r !== 'object' || !FINGERPRINT.test(String(r.agent))) delete this.sessions[k];
  }

  save() {
    if (!this.file) return;
    // The oldest records go first. A conversation that loses its record is read-only to the assistant: the safe side.
    const keys = Object.keys(this.sessions);
    if (keys.length > RECORD_MAX) for (const k of keys.sort((a, b) => (this.sessions[a].at || 0) - (this.sessions[b].at || 0)).slice(0, keys.length - RECORD_MAX)) delete this.sessions[k];
    this.write(this.file, { v: 1, sessions: this.sessions, labels: this.labels });
  }
  // What was decided holds in memory at once, which is what every check reads. When the disk refuses the write it is
  // saved again at the next change or sweep; until then a restart would undo it, so the owner is told (`unsaved`).
  saveSoft() {
    try { this.save(); this.unsaved = false; return true; }
    catch (e) { this.unsaved = true; this.log(`voice agents: not saved (${e.message}); it holds until Pocket restarts`); return false; }
  }
  tick() { if (this.unsaved) this.saveSoft(); }

  // The record stored for a conversation id. Only a string that is not a reserved name is looked up.
  record(session) {
    if (typeof session !== 'string' || !session || RESERVED_KEYS.includes(session)) return null;
    return Object.hasOwn(this.sessions, session) ? this.sessions[session] : null;
  }
  isEnrolled(agent) { return typeof agent === 'string' && FINGERPRINT.test(agent) && this.enrolled().has(agent); }

  // ---- names: the owner's own word for an assistant. Words only: a name confers nothing.
  label(agent) { return cleanLabel(this.labels[agent]) || this.enrolled().get(agent) || DEFAULT_LABEL; }
  setLabel(agent, label) {
    if (!this.isEnrolled(agent)) throw fail(404, 'unknown_agent', 'Unknown voice assistant.');
    const clean = cleanLabel(label);
    if (clean) this.labels[agent] = clean; else delete this.labels[agent];
    this.save();
    return this.label(agent);
  }

  // ---- the start: the conversation this assistant has just started is its own. A record is never replaced, so a
  // conversation the owner took back, or another assistant's, cannot be claimed again under the same id.
  claim(session, agent) {
    if (typeof session !== 'string' || !session || RESERVED_KEYS.includes(session)) throw fail(400, 'invalid_request', 'Invalid conversation.');
    if (!this.isEnrolled(agent)) throw fail(403, 'not_enrolled', 'This voice assistant is not enrolled.');
    const had = this.record(session);
    if (had) return had.agent === agent && !had.takenBackAt ? had : null;
    const r = this.sessions[session] = { agent, at: this.now() };
    this.saveSoft();
    return r;
  }
  // A start that never happened: nothing was started, so nothing is anybody's.
  release(session, agent) {
    const r = this.record(session);
    if (!r || r.agent !== agent || r.takenBackAt) return false;
    delete this.sessions[session];
    this.saveSoft();
    return true;
  }

  // ---- may this assistant write to this conversation? null when it may; otherwise why not. The answer for an id
  // nobody has, an id out of reach, the owner's conversation and another assistant's is the same one: read_only.
  refusal(session, agent) {
    const r = this.record(session);
    if (!r || !this.isEnrolled(agent) || r.agent !== agent) return 'read_only';
    return r.takenBackAt ? 'taken_back' : null;
  }
  maySteer(session, agent) { return this.refusal(session, agent) === null; }

  // ---- the owner takes the conversation back, for good. One synchronous step: a write that checks after it is refused.
  takeBack(session) {
    const r = this.record(session);
    if (!r || r.takenBackAt) return { took: false, record: r };
    r.takenBackAt = this.now();
    this.saveSoft();
    return { took: true, record: r };
  }

  // What the owner's screens show: who holds the conversation now. Null once it is taken back, when nobody ever
  // started it by voice, and when the assistant is no longer enrolled (then nobody can write to it by voice).
  view(session) {
    const r = this.record(session);
    if (!r || r.takenBackAt || !this.isEnrolled(r.agent)) return null;
    return { agent: r.agent, label: this.label(r.agent), since: new Date(r.at).toISOString() };
  }
  // What the assistant is told about one conversation. Only its own record says anything; every other id reads the same.
  statusFor(session, agent) {
    const r = this.record(session), mine = Boolean(r && this.isEnrolled(agent) && r.agent === agent);
    return { started_by_this_assistant: mine, may_continue: mine && !r.takenBackAt, taken_back: mine && Boolean(r.takenBackAt),
      ...(mine && r.takenBackAt ? { taken_back_at: new Date(r.takenBackAt).toISOString() } : {}) };
  }
  // How many conversations each assistant holds now (Settings).
  held(agent) { let n = 0; for (const r of Object.values(this.sessions)) if (r.agent === agent && !r.takenBackAt) n++; return n; }
}
