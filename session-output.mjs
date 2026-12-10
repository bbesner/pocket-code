// The complete visible output of one Pocket conversation, for an assistant that reads it through the authenticated
// MCP bridge. Before this it got clipped excerpts (the 400-message view, one-line summaries), so a long plan reply or
// the last part of a reply was simply missing.
//
// Two reads:
//   latest_final  every visible final-answer part and reply card of the NEWEST CONFIRMED SETTLED reply. A turn still
//                 running is named separately (active_turn) and the previous settled reply is returned. Progress text
//                 (written before more tool calls) and anything from a stopped or failed turn is never final.
//   history       every visible user and assistant message, oldest first, through a settled boundary pinned on the
//                 first page. Progress and interrupted messages are included, labelled.
//
// Pure by design: the adapters only READ (a Claude JSONL stream, Codex's shared reader app-server, an ACP replay the
// caller already made) and the reader writes nothing: no snapshot, no cache, no seen marker, no pending user stub. A
// cursor carries what a later page needs (the pinned boundary and the position), signed, so it replays the same page
// after a restart and after normal appends. When the source no longer matches the pin the answer is an explicit
// snapshot_invalidated, never a page that silently skips or repeats.
//
// Visible projection only: user text, assistant text and reply cards (choices.mjs). Reasoning, tool calls and results,
// diffs, attachment lists, system/developer/injected lines (<system-reminder>, isMeta, compaction summaries, task
// notifications) stay out. The per-engine normalizers already drop those (claude-transcript normalizeLine, codex
// normalizeItem, acp messagesFromEvents); this module keeps only their text and card blocks.
//
// Every visible text goes through the injected secret detector BEFORE paging: each hit is replaced by REDACTED, so byte
// offsets are offsets into redacted text and no secret can straddle a page boundary.
//
// ---- what an adapter's load() resolves to ----
// { records, turns, coverage }
//   records  provider order, oldest first, one per visible message segment:
//     { message_id, turn_id, role: 'user'|'assistant', kind: 'user'|'final'|'progress'|'interrupted', at, parts }
//       message_id  unique and stable in the conversation: the provider's id, or a deterministic anchor (each adapter says)
//       turn_id     the turn the record belongs to; a turn's records are contiguous
//       kind        positional, as if the turn ended normally: 'final' = assistant text after the turn's last tool call,
//                   'progress' = assistant text with more tool calls (or a steered message) after it; 'interrupted' when
//                   the provider itself proves the turn stopped. The reader relabels from the turn's resolved state.
//       at          the provider's ISO time, or null
//       parts       [{ type:'text', text }
//                    | { type:'card', card:'choices', options:[…], recommended: index|null }
//                    | { type:'card', card:'question', question }
//                    | { type:'card', card:'questions', questions:[{ question, options:[…], recommended }] }
//                    | { type:'card', card:'done', outcome }]          (done = the green Complete card)
//   turns    provider order: { turn_id, status, started_at, closed_at, anchor? }   (times: ms since epoch, or null)
//     status 'completed'   the provider proves the turn ended normally
//            'interrupted' the provider proves it was stopped or failed
//            'continued'   (Claude) a message was steered in before it ended, so its text so far was progress
//            'running'     the provider says it is still going
//            'unclosed'    (Claude, newest turn) no closing line yet: Pocket's outcome can prove it stopped, never finished
//            'open'        (ACP, newest turn) the replay cannot tell: Pocket's outcome decides either way
//            'unknown'     nothing can be trusted: reported as incomplete coverage, never guessed
//   coverage { complete, reason? }   complete is false when the provider history could not be read in full
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import fsp from 'node:fs/promises';
import readline from 'node:readline';
import { normalizeLine } from './claude-transcript.mjs';

export const PAGE_CAP = 32768;                       // bytes of serialized response body per page
export const REDACTED = '[sensitive text withheld]';
export const HISTORY_LIMIT = 20, HISTORY_MAX = 50;   // messages per history page
const MODES = new Set(['latest_final', 'history']);
const SETTLED = new Set(['completed', 'interrupted', 'continued', 'unknown']);
const STOPPED = new Set(['stopped', 'failed', 'ended', 'waiting']); // Pocket's recordOutcome kinds for a reply that did not finish
const CARDS = new Set(['choices', 'question', 'questions', 'done']);
const BARRIERS = new Set(['tool', 'todo']);         // display blocks that are tool activity (todo = a TodoWrite/plan update)

// Error bodies are fixed strings: never conversation content, ids or anything about why.
const fail = (status, error) => ({ status, body: { error } });
const INVALID_REQUEST = () => fail(400, 'invalid_request');
const INVALID_CURSOR = () => fail(400, 'invalid_cursor');
const INVALIDATED = () => fail(409, 'snapshot_invalidated');
const UNAVAILABLE = () => fail(503, 'unavailable');
const SCAN_FAILED = Symbol('scan failed');

const b64u = buf => Buffer.from(buf).toString('base64url');
const sha = (...parts) => { const h = createHash('sha256'); for (const p of parts) h.update(p); return h.digest(); };
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const iso = v => (typeof v === 'string' && v ? v : num(v) != null ? new Date(v).toISOString() : null);
const msOf = ts => { const t = typeof ts === 'string' ? Date.parse(ts) : num(ts); return Number.isFinite(t) ? t : null; };
const nonEmpty = s => typeof s === 'string' && s.length > 0;

// ---------- display blocks -> parts ----------
// A display block (claude-transcript/codex/acp all produce choices.mjs's shapes) as a record part, or null when it is
// not visible output. Tool and todo blocks are barriers, handled by the callers.
export function blockPart(b) {
  if (!b || typeof b !== 'object') return null;
  if (b.t === 'text') return typeof b.text === 'string' && b.text.trim() ? { type: 'text', text: b.text } : null;
  if (b.t === 'choices' && Array.isArray(b.options)) return { type: 'card', card: 'choices', options: b.options.map(String), recommended: Number.isInteger(b.rec) ? b.rec : null };
  if (b.t === 'question') return { type: 'card', card: 'question', question: String(b.text ?? '') };
  if (b.t === 'questions' && Array.isArray(b.items)) return { type: 'card', card: 'questions', questions: b.items.map(q => ({ question: String(q?.question ?? ''), options: Array.isArray(q?.options) ? q.options.map(String) : [], recommended: Number.isInteger(q?.rec) ? q.rec : null })) };
  if (b.t === 'done') return { type: 'card', card: 'done', outcome: String(b.text ?? '') };
  return null;
}
// Blocks in order -> [{ parts }|{ barrier }]: visible parts grouped between tool activity.
function segments(blocks) {
  const out = []; let parts = [];
  for (const b of blocks || []) {
    if (BARRIERS.has(b?.t)) { if (parts.length) out.push({ parts }); parts = []; out.push({ barrier: true }); continue; }
    const p = blockPart(b); if (p) parts.push(p);
  }
  if (parts.length) out.push({ parts });
  return out;
}
// Positional kinds for one turn's sequence of {rec}|{barrier}: the assistant records after the last barrier are final.
function positionalKinds(seq, { finalOk = () => true } = {}) {
  let last = -1; seq.forEach((e, i) => { if (e.barrier) last = i; });
  seq.forEach((e, i) => { if (e.rec && e.rec.role === 'assistant') e.rec.kind = i > last && finalOk(e.rec) ? 'final' : 'progress'; });
}
function uniqueIds() {
  const used = new Set();
  return base => { let id = base, n = 1; while (used.has(id)) id = `${base}~${++n}`; used.add(id); return id; };
}

// ---------- Claude adapter ----------
// Streams the whole JSONL itself (server.mjs readTranscript keeps only the last 400 messages) and reuses normalizeLine,
// so what counts as visible is exactly what the conversation view shows, minus tool lines and file chips.
//
// What this relies on (checked read-only against real transcripts, Claude Code 2.1.32/2.1.33, December 2026):
// - Every line of one API message shares message.id and carries that message's FINAL stop_reason (a thinking line of an
//   end_turn message already says end_turn; 0 of ~84,000 assistant lines had a null stop_reason). 'tool_use' means more
//   is coming; any other stop reason (end_turn, stop_sequence, refusal, max_tokens) closes the reply.
// - isApiErrorMessage marks the CLI's give-up line after API errors: that turn failed.
// - A user line whose text starts "[Request interrupted by user" is the CLI's own stop marker: the turn was stopped. It
//   is a marker, not something the owner typed, so it is not returned as a user message.
// - A turn runs from one visible user message to the next. A steered message (Pocket writes it as a queued_command
//   attachment line, 1.89) arriving before the turn closed makes that turn 'continued': its text so far was progress.
//   A plain user line arriving before the turn closed means the turn was abandoned (killed, crashed): 'interrupted'.
// - Assistant output after a closed reply with no user line between (the CLI's own follow-up turn, e.g. after a
//   background task finished: that notification line is hidden) is a new turn of its own.
// - isSidechain lines (subagents) are skipped entirely. File order is the order (as readTranscript reads it).
// - A null stop_reason (older CLI formats) cannot prove anything: that turn is 'unknown'. An unparsable line that is
//   not the file's last (the last may still be being written) makes the turn it falls in 'unknown'.
// - system stop_hook_summary / turn_duration lines follow a closed reply but only when hooks are configured, so they
//   are not needed and not relied on.
// Ids: message_id = the line's uuid (a second visible segment on the same line, text after a tool call, gets ':1', ':2');
// turn_id = the uuid of the line that opened the turn.
const INTERRUPT = /^\s*\[Request interrupted by user/;
function claudeText(o) {
  const c = o.message?.content;
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? c.filter(b => b?.type === 'text').map(b => b.text || '').join('\n') : '';
}
export async function claudeOutputRecords(jsonlFile) {
  const records = [], turns = [], uid = uniqueIds();
  let cur = null, taintNext = false;
  const ended = t => t.closed || t.failed || t.interrupted;
  const newTurn = (id, ts) => {
    cur = { turn_id: id, started_at: msOf(ts), closed_at: null, seq: [], closed: false, closeMsg: null, failed: false, interrupted: false, continued: false, abandoned: false, nullStop: false, tainted: taintNext };
    taintNext = false; turns.push(cur);
  };
  const addBlocks = (blocks, id, ts) => {
    let k = 0;
    for (const s of segments(blocks)) {
      if (s.barrier) { cur.seq.push(s); continue; }
      const rec = { message_id: uid(k ? `${id}:${k}` : id), turn_id: cur.turn_id, role: 'assistant', kind: 'progress', at: iso(ts), parts: s.parts };
      k++; records.push(rec); cur.seq.push({ rec });
    }
  };
  const line = (o, lineNo) => {
    if (o.isSidechain) return;
    const id = nonEmpty(o.uuid) ? o.uuid : `line-${lineNo}`, ts = o.timestamp;
    if (o.type === 'user' && INTERRUPT.test(claudeText(o))) { if (cur && !cur.closed) cur.interrupted = true; return; }
    if (o.type === 'assistant') {
      const m = o.message || {}, mid = nonEmpty(m.id) ? m.id : id;
      if (!cur || (ended(cur) && cur.closeMsg !== mid)) newTurn(id, ts);
      addBlocks(normalizeLine(o)?.blocks, id, ts);
      if (o.isApiErrorMessage) { cur.failed = true; cur.closed = false; return; }
      const stop = m.stop_reason;
      if (stop == null) cur.nullStop = true;
      else if (stop !== 'tool_use') { cur.closed = true; cur.closeMsg = mid; cur.closed_at = msOf(ts) ?? cur.closed_at; }
      return;
    }
    // 1.83: a built-in slash command's answer is a system line; it is that turn's whole reply, closed at once
    if (o.type === 'system' && o.subtype === 'local_command') {
      const msg = normalizeLine(o); if (!msg) return;
      if (!cur || ended(cur)) newTurn(id, ts);
      addBlocks(msg.blocks, id, ts);
      cur.closed = true; cur.closeMsg = id; cur.closed_at = msOf(ts);
      return;
    }
    const msg = normalizeLine(o);
    if (msg?.role !== 'user') return;
    if (cur && !ended(cur)) { if (o.type === 'attachment') cur.continued = true; else cur.abandoned = true; }
    newTurn(id, ts);
    if (typeof msg.text === 'string' && msg.text.trim()) {
      const rec = { message_id: uid(id), turn_id: cur.turn_id, role: 'user', kind: 'user', at: iso(ts), parts: [{ type: 'text', text: msg.text }] };
      records.push(rec); cur.seq.push({ rec });
    }
  };
  const fh = await fsp.open(jsonlFile, 'r'); // read-only; a missing file throws here, so load() fails as unavailable
  try {
    const rl = readline.createInterface({ input: fh.createReadStream({ encoding: 'utf8', autoClose: false }), crlfDelay: Infinity });
    let lineNo = 0, bad = false;
    for await (const text of rl) {
      lineNo++;
      if (!text.trim()) continue;
      let o; try { o = JSON.parse(text); } catch { bad = true; continue; }
      // the unparsable line was not the last one: something in this turn (or the next one) may be missing
      if (bad) { if (cur && !ended(cur)) cur.tainted = true; else taintNext = true; bad = false; }
      if (o && typeof o === 'object' && !Array.isArray(o)) line(o, lineNo);
    }
  } finally { await fh.close(); }
  const last = turns.length - 1;
  turns.forEach((t, i) => {
    t.status = t.tainted ? 'unknown' : t.closed ? 'completed' : t.failed || t.interrupted ? 'interrupted'
      : t.continued ? 'continued' : t.nullStop ? 'unknown' : t.abandoned ? 'interrupted' : i === last ? 'unclosed' : 'unknown';
    positionalKinds(t.seq);
  });
  return { records, turns: turns.map(({ turn_id, status, started_at, closed_at }) => ({ turn_id, status, started_at, closed_at })), coverage: { complete: true } };
}

// ---------- Codex adapter ----------
// codexModule.readCodexOutput(threadId) (codex.mjs) reads every item of a Pocket-managed thread, oldest first, with its
// turn id, and every turn's status, the turns BEFORE the items (so a turn that ends between the two reads shows as still
// running, never as completed with its last items missing). It keeps nothing.
// What this relies on (app-server protocol of codex-cli 0.166, generated schema):
// - Turn.status: completed | interrupted | failed | inProgress. completed is final; interrupted and failed are stopped;
//   inProgress is running. A turn with no status is 'unknown' (incomplete coverage), except a turn whose items came in
//   after every turn with a status: it started after the statuses were read, so it is treated as still running.
// - Item ids are the message ids, the turn id the turn id. Items of a turn are contiguous, in thread order.
// - agentMessage.phase: 'commentary' is mid-turn narration by definition, so it is never final even at the end of a
//   turn; 'final_answer', 'partial_answer' and no phase (older models) count by position.
// - Visible: userMessage (the owner's text, attachment note removed), agentMessage, plan (Plan first's plan text) and
//   exitedReviewMode (a /review's result). reasoning and hookPrompt (injected) are not shown and are no barrier. An
//   error item is shown but never final. Every other item type is tool activity: a barrier.
const CX_TEXT = new Set(['agentMessage', 'plan', 'exitedReviewMode']);
const CX_SILENT = new Set(['reasoning', 'hookPrompt']);
const CX_STATUS = { completed: 'completed', interrupted: 'interrupted', failed: 'interrupted', inProgress: 'running' };
export async function codexOutputRecords(threadId, codexModule) {
  const r = await codexModule.readCodexOutput(threadId);
  if (!r || !Array.isArray(r.rows)) throw new Error('codex output unavailable');
  const statusOf = new Map(), hasStatus = Array.isArray(r.turns);
  for (const t of r.turns || []) if (t?.id) statusOf.set(t.id, t);
  const records = [], turns = [], byId = new Map(), uid = uniqueIds();
  let noTurn = 0;
  for (const row of r.rows) {
    if (!row || typeof row !== 'object') continue;
    const turnId = nonEmpty(row.turnId) ? row.turnId : `no-turn-${noTurn++}`;
    let t = byId.get(turnId);
    if (!t) {
      const s = statusOf.get(turnId);
      t = { turn_id: turnId, seq: [], n: 0, known: Boolean(s), status: s ? CX_STATUS[s.status] || 'unknown' : null,
        started_at: num(s?.startedAt) != null ? s.startedAt * 1000 : msOf(row.msg?.ts), closed_at: num(s?.completedAt) != null ? s.completedAt * 1000 : null };
      byId.set(turnId, t); turns.push(t);
    }
    const at = iso(num(row.completedAtMs) ?? num(row.startedAtMs) ?? row.msg?.ts ?? null);
    const ord = t.n++;
    const idFor = parts => uid(nonEmpty(row.id) ? row.id : `${turnId}:${ord}:${sha(JSON.stringify(parts)).toString('hex').slice(0, 8)}`);
    if (row.type === 'userMessage') {
      if (typeof row.msg?.text === 'string' && row.msg.text.trim()) {
        const parts = [{ type: 'text', text: row.msg.text }];
        const rec = { message_id: idFor(parts), turn_id: turnId, role: 'user', kind: 'user', at, parts };
        records.push(rec); t.seq.push({ rec });
      }
      t.seq.push({ barrier: true }); // a message steered into the turn: the agent's text before it was progress
      continue;
    }
    if (CX_SILENT.has(row.type)) continue;
    if (CX_TEXT.has(row.type) || row.type === 'error') {
      const parts = (row.msg?.blocks || []).map(blockPart).filter(Boolean);
      if (!parts.length) continue;
      const rec = { message_id: idFor(parts), turn_id: turnId, role: 'assistant', kind: 'progress', at, parts, ...(row.type === 'error' || row.phase === 'commentary' ? { notFinal: true } : {}) };
      records.push(rec); t.seq.push({ rec });
      continue;
    }
    t.seq.push({ barrier: true });
  }
  // a turn without a status: started after the statuses were read (then it is the newest) or unknown
  let lastKnown = -1; turns.forEach((t, i) => { if (t.known) lastKnown = i; });
  turns.forEach((t, i) => {
    if (!t.status) t.status = hasStatus && i > lastKnown ? 'running' : 'unknown';
    positionalKinds(t.seq, { finalOk: rec => !rec.notFinal });
    if (t.status === 'interrupted') for (const e of t.seq) if (e.rec?.role === 'assistant') e.rec.kind = 'interrupted';
  });
  for (const rec of records) delete rec.notFinal;
  const coverage = r.complete === false ? { complete: false, reason: r.reason || 'history_incomplete' }
    : !hasStatus ? { complete: true, reason: 'turn_status_unavailable' } : { complete: true };
  return { records, turns: turns.map(({ turn_id, status, started_at, closed_at }) => ({ turn_id, status, started_at, closed_at })), coverage };
}

// ---------- ACP adapter (OpenRouter through OpenCode, Antigravity) ----------
// `events` is what acp.readAcpTranscript resolved: a session/load replay, normalized. The replay has no reliable ids,
// no times and no turn status, so:
// - Ids are deterministic anchors: 'acp-<ordinal>-<hash>' where ordinal is the record's position in the replayed
//   history (immutable for everything before an append) and hash is a short digest of its role and visible content.
//   Identical repeated messages differ by ordinal. turn_id is the id of the turn's first record.
// - A turn runs from one user message (consecutive user chunks of one messageId, as messagesFromEvents groups them)
//   to the next. Tool calls and plan updates are barriers; reasoning is neither shown nor a barrier. Text between
//   barriers is folded with acp.messagesFromEvents, so reply cards come out exactly as the conversation shows them.
// - Every turn before the newest is taken as completed (status inferred, not proven: a stopped older reply is not
//   distinguishable in a replay). The newest is 'open': the caller's activeTurn / lastOutcome decide, and the turn
//   carries acp.acpReplyAnchor of its replayed reply so a lastOutcome.anchor (Pocket's smeta replyAnchor) can confirm
//   that the outcome is about this reply.
export function acpOutputRecords(events, acpModule) {
  if (!Array.isArray(events)) throw new TypeError('events must be an array');
  const { messagesFromEvents, trackAcpReply, acpReplyAnchor } = acpModule;
  const groups = []; let g = null;
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'user_chunk') {
      if (g && g.isUser && !g.events.length && g.mid === e.messageId) { g.user += e.text || ''; g.raw.push(e); continue; }
      g = { isUser: true, user: e.text || '', mid: e.messageId, events: [], raw: [e] }; groups.push(g); continue;
    }
    if (!g) { g = { isUser: false, user: '', mid: undefined, events: [], raw: [] }; groups.push(g); }
    g.events.push(e); g.raw.push(e);
  }
  const records = [], turns = [];
  const anchor = (role, parts) => `acp-${records.length}-${sha(role, '\0', JSON.stringify(parts)).toString('hex').slice(0, 12)}`;
  groups.forEach((grp, gi) => {
    const seq = [], first = records.length;
    if (grp.user.trim()) {
      const parts = [{ type: 'text', text: grp.user }];
      const rec = { message_id: anchor('user', parts), turn_id: null, role: 'user', kind: 'user', at: null, parts };
      records.push(rec); seq.push({ rec });
    }
    let text = [];
    const flush = () => {
      if (!text.length) return;
      const msg = messagesFromEvents(text)[0];
      const parts = (msg?.blocks || []).map(blockPart).filter(Boolean);
      if (parts.length) { const rec = { message_id: anchor('assistant', parts), turn_id: null, role: 'assistant', kind: 'progress', at: null, parts }; records.push(rec); seq.push({ rec }); }
      text = [];
    };
    const tools = new Set();
    for (const e of grp.events) {
      if (e.type === 'delta') { text.push(e); continue; }
      // same rule as messagesFromEvents: an update of a known call merges into it, an update of an unknown call is dropped
      if (e.type === 'tool') { if (e.update || tools.has(e.id)) continue; tools.add(e.id); flush(); seq.push({ barrier: true }); continue; }
      if (e.type === 'plan') { flush(); seq.push({ barrier: true }); }
    }
    flush();
    const turnId = records[first]?.message_id || `acp-turn-${gi}`;
    for (let i = first; i < records.length; i++) records[i].turn_id = turnId;
    positionalKinds(seq);
    const newest = gi === groups.length - 1;
    let replyAnchor = null;
    if (newest && typeof trackAcpReply === 'function' && typeof acpReplyAnchor === 'function') {
      const cursor = {}; for (const e of grp.raw) trackAcpReply(cursor, e); replyAnchor = acpReplyAnchor(cursor);
    }
    turns.push({ turn_id: turnId, status: newest ? 'open' : 'completed', started_at: null, closed_at: null, ...(replyAnchor ? { anchor: replyAnchor } : {}) });
  });
  return { records, turns, coverage: { complete: true } };
}

// ---------- redaction ----------
// scan(text) -> [{start, end}] in UTF-16 indices (PocketSecrets.scan). A detector that throws or answers nonsense fails
// the whole read (unavailable): output that could not be checked is not returned.
function redact(text, scan) {
  const s = Buffer.from(String(text), 'utf8').toString('utf8'); // well-formed: a lone surrogate reads as U+FFFD, as it pages
  let hits;
  try { hits = scan(s); } catch { throw SCAN_FAILED; }
  if (hits == null) return { text: s, redacted: false };
  if (!Array.isArray(hits)) throw SCAN_FAILED;
  const spans = [];
  for (const h of hits) {
    let a = h?.start, b = h?.end;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b > s.length || b < a) throw SCAN_FAILED;
    if (a === b) continue;
    // never split a surrogate pair: the marker replaces whole characters
    if (a > 0 && /[\uDC00-\uDFFF]/.test(s[a]) && /[\uD800-\uDBFF]/.test(s[a - 1])) a--;
    if (b < s.length && /[\uDC00-\uDFFF]/.test(s[b]) && /[\uD800-\uDBFF]/.test(s[b - 1])) b++;
    spans.push([a, b]);
  }
  if (!spans.length) return { text: s, redacted: false };
  spans.sort((x, y) => x[0] - y[0]);
  let out = '', at = 0;
  for (const [a, b] of spans) {
    if (b <= at) continue;
    out += s.slice(at, Math.max(a, at)) + (a >= at ? REDACTED : '');
    at = b;
  }
  return { text: out + s.slice(at), redacted: true };
}

// ---------- cards as visible text ----------
function cardText(p) {
  const rec = (i, r) => (i === r ? ' (Recommended)' : '');
  if (p.card === 'choices') return p.options.map((o, i) => `- ${o}${rec(i, p.recommended)}`).join('\n');
  if (p.card === 'question') return p.question;
  if (p.card === 'questions') return p.questions.map((q, n) => [`${n + 1}. ${q.question}`, ...q.options.map((o, i) => `   - ${o}${rec(i, q.recommended)}`)].join('\n')).join('\n');
  if (p.card === 'done') return p.outcome ? `Complete: ${p.outcome}` : 'Complete';
  return '';
}
// One part, redacted, as an item without its record label: { text, card?, …structured, redacted? }
function partItem(p, scan) {
  let flagged = false;
  const r = s => { const x = redact(s, scan); flagged ||= x.redacted; return x.text; };
  let out;
  if (p.type === 'text') out = { text: r(p.text) };
  else if (p.card === 'choices') { const options = p.options.map(r); out = { card: 'choices', options, recommended: p.recommended }; }
  else if (p.card === 'question') out = { card: 'question', question: r(p.question) };
  else if (p.card === 'questions') out = { card: 'questions', questions: p.questions.map(q => ({ question: r(q.question), options: q.options.map(r), recommended: q.recommended })) };
  else if (p.card === 'done') out = { card: 'done', outcome: r(p.outcome) };
  else return null;
  if (out.card) out = { text: cardText(out), ...out };
  return flagged ? { ...out, redacted: true } : out;
}

// ---------- validation of what load() returned ----------
const ROLES = new Set(['user', 'assistant']), KINDS = new Set(['user', 'final', 'progress', 'interrupted']);
const STATUSES = new Set(['completed', 'interrupted', 'continued', 'running', 'unclosed', 'open', 'unknown']);
function validPart(p) {
  if (!p || typeof p !== 'object') return false;
  if (p.type === 'text') return typeof p.text === 'string';
  if (p.type !== 'card' || !CARDS.has(p.card)) return false;
  if (p.card === 'choices') return Array.isArray(p.options) && p.options.every(o => typeof o === 'string');
  if (p.card === 'question') return typeof p.question === 'string';
  if (p.card === 'questions') return Array.isArray(p.questions) && p.questions.every(q => typeof q?.question === 'string' && Array.isArray(q.options) && q.options.every(o => typeof o === 'string'));
  return typeof p.outcome === 'string';
}
// -> { records, turns, spans, coverage } or null when the shape cannot be trusted
function source(src) {
  if (!src || typeof src !== 'object' || !Array.isArray(src.records)) return null;
  const ids = new Set(), spans = new Map(); // turn_id -> [first, end)
  let prevTurn = null, coverage = src.coverage && typeof src.coverage === 'object' ? { complete: src.coverage.complete !== false, ...(nonEmpty(src.coverage.reason) ? { reason: src.coverage.reason } : {}) } : { complete: true };
  for (let i = 0; i < src.records.length; i++) {
    const r = src.records[i];
    if (!r || !nonEmpty(r.message_id) || !nonEmpty(r.turn_id) || !ROLES.has(r.role) || !KINDS.has(r.kind) || !Array.isArray(r.parts) || !r.parts.every(validPart)) return null;
    if (ids.has(r.message_id)) return null; // ids must be unique, or a cursor's boundary is ambiguous
    ids.add(r.message_id);
    if (r.turn_id !== prevTurn) {
      // a turn's records are contiguous; one that comes back after another turn started cannot be paged as a prefix
      if (spans.has(r.turn_id)) return null;
      spans.set(r.turn_id, [i, i + 1]); prevTurn = r.turn_id;
    } else spans.get(r.turn_id)[1] = i + 1;
  }
  const turns = [], seen = new Set();
  for (const t of Array.isArray(src.turns) ? src.turns : []) {
    if (!t || !nonEmpty(t.turn_id) || seen.has(t.turn_id)) return null;
    seen.add(t.turn_id);
    turns.push({ turn_id: t.turn_id, status: STATUSES.has(t.status) ? t.status : 'unknown', started_at: num(t.started_at), closed_at: num(t.closed_at), anchor: nonEmpty(t.anchor) ? t.anchor : null });
  }
  // records whose turn the adapter did not describe: nothing is known about it
  for (const id of spans.keys()) if (!seen.has(id)) { turns.push({ turn_id: id, status: 'unknown', started_at: null, closed_at: null, anchor: null }); seen.add(id); }
  // turns in record order (turns without records keep their place relative to their neighbours)
  const order = new Map([...spans.keys()].map((id, i) => [id, i]));
  const withRecs = turns.filter(t => order.has(t.turn_id)).sort((a, b) => order.get(a.turn_id) - order.get(b.turn_id));
  let k = 0; const sorted = turns.map(t => (order.has(t.turn_id) ? withRecs[k++] : t));
  return { records: src.records, turns: sorted, spans, coverage };
}

// ---------- turn states ----------
// The newest turn's state, which the provider alone may not prove, from Pocket's own knowledge:
// - activeTurn: Pocket owns a running turn. With an id (a provider turn id: Codex), that turn is the running one. Without
//   one, the newest turn is the running one, unless it closed before the running turn started (activeTurn.startedAt):
//   then the running turn has written nothing yet and the newest is judged on its own.
// - lastOutcome (Pocket's session outcome, recordOutcome): proves an 'unclosed' or 'open' newest turn stopped
//   (stopped/failed/ended/waiting), and an 'open' (ACP) one finished. It is ignored when it is older than the turn
//   (lastOutcome.at < the turn's start) or names another reply (lastOutcome.anchor ≠ the turn's anchor).
function liveStates(turns, activeTurn, lastOutcome) {
  const st = turns.map(t => t.status), last = turns.length - 1;
  let runningIdx = st.findIndex(s => s === 'running');
  let active = null;
  if (activeTurn && typeof activeTurn === 'object') {
    const started = num(activeTurn.startedAt);
    let i = nonEmpty(activeTurn.id) ? turns.findIndex(t => t.turn_id === activeTurn.id) : -1;
    if (i < 0 && last >= 0 && !nonEmpty(activeTurn.id)) {
      const T = turns[last];
      const closedBefore = started != null && T.closed_at != null && T.closed_at < started && (T.status === 'completed' || T.status === 'interrupted');
      if (!closedBefore) i = last;
    }
    if (i >= 0) { st[i] = 'running'; if (runningIdx < 0 || i < runningIdx) runningIdx = i; }
    active = { turn_id: i >= 0 ? turns[i].turn_id : nonEmpty(activeTurn.id) ? activeTurn.id : null, started_at: iso(started ?? (i >= 0 ? turns[i].started_at : null)), state: 'running' };
  } else if (runningIdx >= 0) active = { turn_id: turns[runningIdx].turn_id, started_at: iso(turns[runningIdx].started_at), state: 'running' };
  let outcomeAt = null;
  if (last >= 0 && st[last] !== 'running' && (st[last] === 'open' || st[last] === 'unclosed')) {
    const T = turns[last], lo = lastOutcome && typeof lastOutcome === 'object' ? lastOutcome : null;
    const fresh = lo && nonEmpty(lo.kind) && !(num(lo.at) != null && T.started_at != null && lo.at < T.started_at) && !(nonEmpty(lo.anchor) && T.anchor && lo.anchor !== T.anchor);
    if (fresh && STOPPED.has(lo.kind)) st[last] = 'interrupted';
    else if (fresh && lo.kind === 'finished' && st[last] === 'open') { st[last] = 'completed'; outcomeAt = num(lo.at); }
    else st[last] = 'unknown';
  }
  for (let i = 0; i < st.length; i++) if (st[i] === 'open' || st[i] === 'unclosed') st[i] = 'unknown';
  return { st, active, outcomeAt };
}
const STATE_CODE = { completed: 'c', interrupted: 'i', continued: 'p', unknown: 'u' };
const CODE_STATE = Object.fromEntries(Object.entries(STATE_CODE).map(([k, v]) => [v, k]));

// The label a record gets once its turn's state is known.
function labelOf(rec, state) {
  if (rec.role === 'user') return 'user';
  if (state === 'interrupted') return 'interrupted';
  if (state === 'continued') return rec.kind === 'interrupted' ? 'interrupted' : 'progress';
  return rec.kind;
}

// ---------- cursors ----------
// base64url(payload) '.' base64url(HMAC-SHA256(key, [v, principal, session, mode, engine, payload]) first 16 bytes).
// The key is derived from the injected persistent secret, so a cursor survives a restart. Principal, session, mode
// and engine are bound by the MAC and never written into the cursor. Payload: { n: settled records, b: boundary
// record id, h: prefix hash, t: boundary turn state, i: item index, o: byte offset into that item }.
const CURSOR_RE = /^[A-Za-z0-9_-]{1,1400}\.[A-Za-z0-9_-]{22}$/;
function cursorMac(key, bind, payload) { return createHmac('sha256', key).update(JSON.stringify(['v1', bind.principal, bind.session, bind.mode, bind.engine, payload])).digest().subarray(0, 16); }
function sealCursor(key, bind, p) {
  const payload = b64u(JSON.stringify({ n: p.n, b: p.b, h: p.h, t: p.t, i: p.i, o: p.o }));
  return `${payload}.${b64u(cursorMac(key, bind, payload))}`;
}
function openCursor(key, bind, cursor) {
  if (typeof cursor !== 'string' || !CURSOR_RE.test(cursor)) return null;
  const [payload, mac] = cursor.split('.');
  const want = cursorMac(key, bind, payload), got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let p; try { p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
  const int = v => Number.isSafeInteger(v) && v >= 0;
  if (!p || typeof p !== 'object' || !int(p.n) || p.n < 1 || !nonEmpty(p.b) || !nonEmpty(p.h) || !CODE_STATE[p.t] || !int(p.i) || !int(p.o)) return null;
  return p;
}

// ---------- paging ----------
// Fits items into one body of at most PAGE_CAP bytes. The body is measured with a placeholder cursor at least as long
// as any real one, so swapping the real cursor in can only shrink it. An item that does not fit is split at the last
// UTF-8 character boundary that does; its pieces carry bytes {start, end, total} into the item's redacted UTF-8 text.
const bytes = v => Buffer.byteLength(JSON.stringify(v), 'utf8');
function piece(item, buf, start, end) {
  const { text, ...rest } = item;
  const whole = start === 0 && end === buf.length;
  const out = { record: rest.record, message_id: rest.message_id, turn_id: rest.turn_id, role: rest.role, at: rest.at, part: rest.part, text: whole ? text : buf.subarray(start, end).toString('utf8') };
  for (const [k, v] of Object.entries(rest)) if (!(k in out)) out[k] = v;
  if (!whole) out.bytes = { start, end, total: buf.length };
  return out;
}
const charStart = (buf, e) => { while (e > 0 && e < buf.length && (buf[e] & 0xc0) === 0x80) e--; return e; };
function fillPage(items, from, base, placeholder, limit) {
  const shell = { ...base, items: [], truncated: false, next_cursor: placeholder };
  let size = bytes(shell);
  const out = [], msgs = new Set();
  let i = from.i, o = from.o;
  while (i < items.length) {
    const it = items[i];
    if (limit && !msgs.has(it.message_id) && msgs.size >= limit) break;
    const buf = it.buf, comma = out.length ? 1 : 0;
    const rest = piece(it.item, buf, o, buf.length), cost = bytes(rest) + comma;
    if (size + cost <= PAGE_CAP) { out.push(rest); size += cost; msgs.add(it.message_id); i++; o = 0; continue; }
    // the largest prefix of what is left that fits, cut at a character boundary
    let lo = o + 1, hi = buf.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, e = charStart(buf, mid);
      if (e <= o) { lo = mid + 1; continue; }
      if (size + bytes(piece(it.item, buf, o, e)) + comma <= PAGE_CAP) { best = e; lo = mid + 1; } else hi = mid - 1;
    }
    if (best > o) { out.push(piece(it.item, buf, o, best)); msgs.add(it.message_id); o = best; }
    else if (!out.length) throw new Error('page cap too small for one character'); // cannot happen with PAGE_CAP
    break;
  }
  return { items: out, next: i < items.length ? { i, o } : null };
}

// ---------- the reader ----------
export function createOutputReader({ secret, scan } = {}) {
  const okSecret = (typeof secret === 'string' && secret.length >= 16) || (Buffer.isBuffer(secret) && secret.length >= 16);
  if (!okSecret) throw new TypeError('createOutputReader needs a persistent secret (16+ characters or bytes)');
  if (typeof scan !== 'function') throw new TypeError('createOutputReader needs a scan(text) function');
  const key = createHmac('sha256', secret).update('pocket/session-output/cursor/v1').digest();
  // the longest cursor any page can carry (payload fields at their widest), for measuring pages
  const placeholderFor = (bind, b, h) => sealCursor(key, bind, { n: Number.MAX_SAFE_INTEGER, b, h, t: 'c', i: Number.MAX_SAFE_INTEGER, o: Number.MAX_SAFE_INTEGER });

  async function read(req) {
    const { principal, session, engine = '', mode = 'latest_final', limit, cursor = null, load, activeTurn = null, lastOutcome = null } = req || {};
    if (!nonEmpty(principal) || !nonEmpty(session) || typeof engine !== 'string' || typeof load !== 'function' || !MODES.has(mode)) return INVALID_REQUEST();
    let lim = null;
    if (limit !== undefined && limit !== null && limit !== '') {
      const n = typeof limit === 'string' && /^\d{1,6}$/.test(limit) ? Number(limit) : limit;
      if (!Number.isSafeInteger(n) || n < 1) return INVALID_REQUEST();
      lim = Math.min(n, HISTORY_MAX);
    }
    if (mode === 'history') lim ??= HISTORY_LIMIT; else lim = null; // latest_final is one reply: bytes are its only limit
    const bind = { principal, session, mode, engine };
    let pin = null;
    if (cursor !== null && cursor !== undefined && cursor !== '') { pin = openCursor(key, bind, cursor); if (!pin) return INVALID_CURSOR(); }

    let src;
    try { src = source(await load()); } catch { return UNAVAILABLE(); }
    if (!src) return UNAVAILABLE();
    try { return pin ? pinned(src, pin, { bind, lim, mode, session, activeTurn, lastOutcome }) : fresh(src, { bind, lim, mode, session, activeTurn, lastOutcome }); }
    catch (e) { if (e === SCAN_FAILED) return UNAVAILABLE(); throw e; }
  }

  // Labelled, redacted items for records [0, n), and the prefix digest that pins them. `states` maps turn_id -> state.
  function prefix(src, n, states) {
    const h = createHash('sha256'), recs = [];
    for (let i = 0; i < n; i++) {
      const r = src.records[i], state = states.get(r.turn_id), label = labelOf(r, state);
      const items = r.parts.map(p => partItem(p, scan)).filter(Boolean);
      const unverified = state === 'unknown';
      h.update(JSON.stringify([r.message_id, r.turn_id, r.role, label, unverified, r.at ?? null, items]) + '\n');
      recs.push({ r, label, unverified, items });
    }
    return { recs, hash: b64u(h.digest().subarray(0, 16)) };
  }
  // Items in output form for one mode; each carries its UTF-8 buffer for splitting.
  function outputItems(recs, mode) {
    const out = [];
    for (const { r, label, unverified, items } of recs) items.forEach((it, part) => {
      const record = mode === 'latest_final' ? (it.card ? 'reply_card' : 'final_part')
        : label === 'user' ? 'user_message' : label === 'final' ? (it.card ? 'reply_card' : 'assistant_message') : label;
      const { text, redacted, ...card } = it;
      const item = { record, message_id: r.message_id, turn_id: r.turn_id, role: r.role, at: iso(r.at) ?? null, part, text, ...card, ...(unverified ? { unverified: true } : {}), ...(redacted ? { redacted: true } : {}) };
      out.push({ item, message_id: r.message_id, buf: Buffer.from(text, 'utf8') });
    });
    return out;
  }
  const snapshotOf = (session, n, boundary, hash) => ({ id: n ? b64u(sha(JSON.stringify([session, n, boundary, hash])).subarray(0, 16)) : null, settled_messages: n, boundary_message_id: boundary });
  // The settled prefix: every turn before the first running one; the newest turn too unless its state is unknown.
  function settledEnd(src, st) {
    let end = 0, newestUnknown = false;
    for (let k = 0; k < src.turns.length; k++) {
      const s = st[k];
      if (!SETTLED.has(s)) break;
      if (k === src.turns.length - 1 && s === 'unknown') { newestUnknown = true; break; }
      const span = src.spans.get(src.turns[k].turn_id); if (span) end = span[1];
    }
    return { end, newestUnknown };
  }
  function page(src, { bind, lim, mode, session, n, hash, boundaryState, from, status, active, reply, coverage, items }) {
    const boundary = n ? src.records[n - 1].message_id : null;
    const base = { session_id: session, mode, status, snapshot: snapshotOf(session, n, boundary, hash), active_turn: active, ...(mode === 'latest_final' ? { reply } : {}) };
    const placeholder = n ? placeholderFor(bind, boundary, hash) : null;
    const { items: got, next } = n && items.length ? fillPage(items, from, { ...base, coverage }, placeholder, lim) : { items: [], next: null };
    const next_cursor = next ? sealCursor(key, bind, { n, b: boundary, h: hash, t: STATE_CODE[boundaryState], i: next.i, o: next.o }) : null;
    return { status: 200, body: { ...base, items: got, truncated: Boolean(next), next_cursor, coverage } };
  }

  function fresh(src, { bind, lim, mode, session, activeTurn, lastOutcome }) {
    const { st, active, outcomeAt } = liveStates(src.turns, activeTurn, lastOutcome);
    const states = new Map(src.turns.map((t, k) => [t.turn_id, st[k]]));
    const { end, newestUnknown } = settledEnd(src, st);
    if (mode === 'history') {
      const bk = end ? src.turns.findIndex(t => t.turn_id === src.records[end - 1].turn_id) : -1;
      const unknownInside = src.turns.some((t, k) => k <= bk && st[k] === 'unknown' && src.spans.has(t.turn_id));
      const coverage = !src.coverage.complete ? src.coverage
        : newestUnknown ? { complete: false, reason: 'newest_turn_unverified' }
          : unknownInside ? { complete: false, reason: 'turn_status_unknown' } : src.coverage;
      const { recs, hash } = prefix(src, end, states);
      const boundaryState = end ? states.get(src.records[end - 1].turn_id) : null;
      return page(src, { bind, lim, mode, session, n: end, hash, boundaryState, from: { i: 0, o: 0 }, status: coverage.complete ? 'ok' : 'incomplete', active, coverage, items: outputItems(recs, mode) });
    }
    // latest_final: walk back from the newest turn to the newest completed one with final parts
    const none = (status, coverage) => ({ status: 200, body: { session_id: session, mode, status, snapshot: snapshotOf(session, 0, null, null), active_turn: active, reply: null, items: [], truncated: false, next_cursor: null, coverage } });
    if (!src.coverage.complete) return none('incomplete', src.coverage);
    for (let k = src.turns.length - 1; k >= 0; k--) {
      const t = src.turns[k], s = st[k], span = src.spans.get(t.turn_id);
      if (s === 'running' || s === 'interrupted' || s === 'continued') continue;
      if (s === 'unknown') return none('incomplete', { complete: false, reason: k === src.turns.length - 1 ? 'newest_turn_unverified' : 'turn_status_unknown' });
      if (!span) continue;
      const finals = src.records.slice(span[0], span[1]).filter(r => r.kind === 'final');
      if (!finals.length) continue;
      const n = span[1], { recs, hash } = prefix(src, n, states);
      const closed = t.closed_at ?? (k === src.turns.length - 1 ? outcomeAt : null);
      const reply = { turn_id: t.turn_id, message_ids: finals.map(r => r.message_id), completed_at: iso(closed) };
      return page(src, { bind, lim, mode, session, n, hash, boundaryState: 'completed', from: { i: 0, o: 0 }, status: 'ok', active, reply, coverage: src.coverage, items: outputItems(recs.slice(span[0]).filter(x => x.label === 'final'), mode) });
    }
    return none('no_final_reply', src.coverage);
  }

  function pinned(src, pin, { bind, lim, mode, session, activeTurn, lastOutcome }) {
    // the source must still hold the pinned prefix exactly
    if (src.records.length < pin.n || src.records[pin.n - 1].message_id !== pin.b) return INVALIDATED();
    const bTurn = src.records[pin.n - 1].turn_id, bIdx = src.turns.findIndex(t => t.turn_id === bTurn);
    const live = liveStates(src.turns, activeTurn, lastOutcome);
    // Turns inside the snapshot keep the states they had when it was pinned: the boundary turn's is in the cursor,
    // older ones are provider facts that appends cannot change. A turn started since cannot reach into the snapshot.
    const states = new Map(src.turns.map((t, k) => [t.turn_id, k < bIdx ? (SETTLED.has(t.status) ? t.status : 'unknown') : k === bIdx ? CODE_STATE[pin.t] : live.st[k]]));
    const { recs, hash } = prefix(src, pin.n, states);
    if (hash !== pin.h) return INVALIDATED();
    // the running turn shown with this page: one inside the snapshot is not running any more as far as this page goes
    let active = live.active;
    const ai = active?.turn_id ? src.turns.findIndex(t => t.turn_id === active.turn_id) : -1;
    if (ai >= 0 && ai <= bIdx) active = { ...active, turn_id: null };
    let coverage = src.coverage, reply, use = recs;
    if (mode === 'latest_final') {
      const span = src.spans.get(bTurn), t = src.turns[bIdx];
      use = recs.slice(span[0]).filter(x => x.label === 'final');
      if (pin.t !== 'c' || !use.length) return INVALIDATED();
      reply = { turn_id: bTurn, message_ids: use.map(x => x.r.message_id), completed_at: iso(t.closed_at ?? (bIdx === src.turns.length - 1 ? live.outcomeAt : null)) };
    } else {
      const unknownInside = src.turns.some((t, k) => k <= bIdx && states.get(t.turn_id) === 'unknown' && src.spans.has(t.turn_id));
      if (coverage.complete && unknownInside) coverage = { complete: false, reason: 'turn_status_unknown' };
    }
    const items = outputItems(use, mode);
    if (pin.i >= items.length || pin.o >= items[pin.i].buf.length) return INVALIDATED();
    return page(src, { bind, lim, mode, session, n: pin.n, hash, boundaryState: CODE_STATE[pin.t], from: { i: pin.i, o: pin.o }, status: coverage.complete ? 'ok' : 'incomplete', active, reply, coverage, items });
  }

  return { read };
}
