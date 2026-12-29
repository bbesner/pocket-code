// Jarvis control: what Pocket keeps, in memory only, while the owner's Jarvis on one of their devices is under the
// control of one conversation.
//
// The owner gives control by clicking in Jarvis on that device. Jarvis signs in to Pocket through the voice bridge, so the
// device is an enrolled voice connector (its fingerprint, voice-agents.mjs). From then on the conversation's agent runs
// `pocket-jarvis`, Pocket queues the command for that device, Jarvis (which long-polls while control lasts) runs it with
// its own tools and its own safety rules, and answers. Control ends when the owner takes it back in Pocket or in Jarvis,
// when the conversation is completed, on Pause all, when nothing has used it for the owner's idle limit, when the device
// stops asking for commands, or when Pocket restarts (nothing here is written to disk).
//
//   - grants: one device under the control of one conversation. A conversation controls one device, and a device is
//     controlled by one conversation: giving either a new grant ends the old one ('replaced').
//   - a message queue per grant, which Jarvis long-polls;
//   - commands that wait for Jarvis's answer, each with a deadline. One whose caller went away (Stop, a killed command)
//     or whose time ran out is withdrawn: never handed over, or, when Jarvis already has it, cancelled there;
//   - what each grant did (the tool's words, never an argument, screen text or a file's contents), kept for a day after it
//     ends so the owner can read it;
//   - sliding-window allowances.
//
// Nothing here knows about HTTP, settings or the audit: server.mjs calls it and says what happened. The ids are random
// and short; they name things to Jarvis and the app, and grant nothing by themselves (every route checks its caller).
import { randomBytes } from 'node:crypto';

export const DESK = Object.freeze({
  pollWaitMs: 20_000,      // how long a poll is held open when there is nothing to send
  reachableMs: 45_000,     // a device that polled within this is "reachable"
  lostMs: 120_000,         // a device that has not polled for this long has lost control (asleep, offline, Jarvis closed)
  commandMs: 210_000,      // how long a command waits for Jarvis's answer: Jarvis allows 190 s, 120 of them for the owner to answer its Allow prompt
  resendMs: 2_000,         // a command handed to a poll and not answered is handed out again after this long,
  resendMax: 2,            // this many times at most (the second after four times as long): Jarvis runs a command id once
  askMs: 90_000,           // a question to the owner on that device
  queueMax: 20,            // commands one device has not answered yet, waiting or handed to it (Jarvis runs one at a time and holds 20)
  waitingChars: 36_000_000, // and their arguments together: three of the largest files
  pollChars: 12_000_000,   // arguments one poll carries, the first command always
  cancelSends: 2,          // times a withdrawal is handed to the device (a poll's answer can go to nobody)
  cmdMax: 240, cmdWindowMs: 10 * 60_000, // commands per conversation
  grantMax: 30, grantWindowMs: 10 * 60_000, // grants, all devices together
  idleMs: 60 * 60_000,     // control a conversation has not used ends after this
});
// What a conversation may ask Jarvis to do. The first group is Jarvis's own tools by their own names (the arguments are
// each tool's own, checked by Jarvis); the second exists for this connection.
export const TOOLS = Object.freeze(['list_windows', 'take_screenshot', 'read_window', 'act_in_app', 'bring_to_front', 'arrange_windows', 'open',
  'run_command', 'read_file', 'write_file', 'list_files', 'search_files', 'status', 'say', 'ask', 'pull_file', 'push_file']);
export const PLATFORMS = Object.freeze(['win32', 'darwin', 'linux', 'android']);
export const RELEASE_REASONS = Object.freeze(['owner', 'device', 'replaced', 'paused', 'completed', 'idle', 'lost', 'off', 'unenrolled']);
export const LIMITS = Object.freeze({ args: 256_000, pushData: 11_500_000, text: 200_000, failText: 20_000, images: 4, imageData: 11_500_000, fileData: 11_500_000, name: 200 });
export const LOG_MAX = 100, PAST_MAX = 30, PAST_MS = 24 * 3600_000;

export const GRANT_ID_RE = /^dg_[0-9a-f]{12}$/;
export const MSG_ID_RE = /^dm_[0-9a-f]{12}$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const newId = prefix => prefix + randomBytes(6).toString('hex');
const fail = (message, status, code) => Object.assign(new Error(message), { status, code });
// Text is cut by length, and a cut can fall inside an emoji and leave half of one. The bridge cannot carry that, so
// the call it rides in fails whole: every cut here, and every string a command carries, is made well formed.
const line = (v, n) => String(typeof v === 'string' ? v : '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n).toWellFormed();
const whole = v => typeof v === 'string' ? v.toWellFormed() : Array.isArray(v) ? v.map(whole)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k.toWellFormed(), whole(x)])) : v;
const plain = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

// ---- validation of what Jarvis and the agent send ----

// The device as Jarvis describes itself when control is given: a name for the owner's screens, and the tools this build
// of Jarvis has. Only tools Pocket knows are kept; a device that names none can be controlled by nothing.
export function readDevice(d) {
  const o = plain(d) ? d : {};
  const name = line(o.name, 40);
  if (!name) throw fail('Name the device, for example "Home office PC".', 400, 'bad_device');
  if (!PLATFORMS.includes(o.platform)) throw fail('Say which kind of device this is.', 400, 'bad_device');
  const version = /^\d{1,4}(\.\d{1,6}){1,3}$/.test(String(o.version || '')) ? String(o.version) : '';
  const tools = [...new Set((Array.isArray(o.tools) ? o.tools : []).filter(t => TOOLS.includes(t)))];
  if (!tools.length) throw fail('That Jarvis offers nothing Pocket can use.', 400, 'bad_device');
  return { name, platform: o.platform, version, tools };
}

// What `pocket-jarvis` may send, checked before it goes to the device: { tool, args }. The arguments are the tool's own
// and Jarvis checks them against its own rules; here they only have to be an object of a sane size.
export function readCommand(body) {
  const b = plain(body) ? body : {};
  const tool = typeof b.tool === 'string' ? b.tool : '';
  if (!TOOLS.includes(tool)) throw fail(`Unknown tool. Use one of: ${TOOLS.join(', ')}.`, 400, 'bad_tool');
  const args = b.args === undefined || b.args === null ? {} : b.args;
  if (!plain(args)) throw fail('The arguments must be an object.', 400, 'bad_args');
  let size; try { size = JSON.stringify(args).length; } catch { throw fail('The arguments can’t be sent.', 400, 'bad_args'); }
  if (size > (tool === 'push_file' ? LIMITS.pushData + 10_000 : LIMITS.args)) throw fail(tool === 'push_file' ? 'That file is larger than 8 MB.' : 'Those arguments are too large to send.', 400, 'too_large');
  if (tool === 'push_file' && (typeof args.data !== 'string' || !B64_RE.test(args.data))) throw fail('Give the file to copy.', 400, 'bad_args');
  if ((tool === 'say' || tool === 'ask') && !line(tool === 'say' ? args.text : args.question, 600)) throw fail(tool === 'say' ? 'Give the words to say.' : 'Give the question to ask.', 400, 'bad_args');
  return { tool, args: whole(args) };
}

// Jarvis's answer to a command: { ok, text, images:[{ext, data}], file:{name, data}, error, code }, or a refusal when it
// is not shaped as one. Bytes are decoded here and must begin as their type says.
const MAGIC = { jpg: Buffer.from([0xff, 0xd8, 0xff]), png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) };
export function readReply(body) {
  const b = plain(body) ? body : {};
  const out = { ok: b.ok === true, text: '', cut: false, images: [], file: null, error: '', code: '' };
  const clean = v => String(typeof v === 'string' ? v : '').replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f]/g, '');
  if (!out.ok) {
    // One line of why, and with it what the failure printed (a command's output, say): the start of it, as data.
    out.error = line(b.error, 500) || 'Jarvis refused.';
    out.code = typeof b.code === 'string' && /^[a-z_]{1,40}$/.test(b.code) ? b.code : 'refused';
    const said = clean(b.text);
    out.text = said.slice(0, LIMITS.failText).toWellFormed(); out.cut = said.length > LIMITS.failText;
    return out;
  }
  if (b.text !== undefined && typeof b.text !== 'string') throw fail('The answer’s text is not text.', 400, 'bad_reply');
  const text = clean(b.text);
  out.text = text.slice(0, LIMITS.text).toWellFormed(); out.cut = text.length > LIMITS.text;
  let total = 0;
  for (const im of (Array.isArray(b.images) ? b.images : []).slice(0, LIMITS.images)) {
    const ext = im?.mime === 'image/jpeg' ? 'jpg' : im?.mime === 'image/png' ? 'png' : '';
    if (!ext || typeof im.data !== 'string' || !B64_RE.test(im.data)) throw fail('A picture in the answer is not a JPEG or a PNG.', 400, 'bad_reply');
    total += im.data.length;
    if (total > LIMITS.imageData) throw fail('The pictures in the answer are too large.', 400, 'too_large');
    const data = Buffer.from(im.data, 'base64');
    if (data.length < 16 || !data.subarray(0, MAGIC[ext].length).equals(MAGIC[ext])) throw fail('A picture in the answer is not the image it says it is.', 400, 'bad_reply');
    out.images.push({ ext, data });
  }
  if (b.file !== undefined && b.file !== null) {
    if (!plain(b.file) || typeof b.file.data !== 'string' || !B64_RE.test(b.file.data)) throw fail('The file in the answer can’t be read.', 400, 'bad_reply');
    if (b.file.data.length > LIMITS.fileData) throw fail('The file in the answer is larger than 8 MB.', 400, 'too_large');
    out.file = { name: fileName(b.file.name), data: Buffer.from(b.file.data, 'base64') };
  }
  return out;
}
// A file's name as one safe path segment: no folders, no leading dot, nothing a shell or a path would read specially.
export function fileName(v) {
  const base = String(typeof v === 'string' ? v : '').split(/[\\/]/).pop().replace(/[^\w.() -]+/g, '_').replace(/^[.\s]+/, '').trim().slice(0, LIMITS.name);
  return base || 'file';
}

// The words for a command, for the grant's "Last:" line, the activity list and the audit. An app's or a site's name at
// most: never what was typed, a command line, a path or a file's contents.
const host = v => { try { const u = new URL(String(v)); return /^https?:$/.test(u.protocol) ? u.hostname.slice(0, 60) : ''; } catch { return ''; } };
// An app's name as the owner would say it: up to three plain words. A file's name, a path, an address, a long number
// or a sentence is not one, so "opened 2025 tax return.pdf" is never written down.
const appName = v => {
  const s = line(v, 60).replace(/\.exe$/i, '');
  return /^\p{L}[\p{L}\p{N}&+' -]{0,29}$/u.test(s) && s.split(' ').length <= 3 && !/\d{4}/.test(s) && !/^(front|browser|screen|window|monitor)$/i.test(s) ? s : '';
};
export function commandWords(tool, args = {}) {
  const a = plain(args) ? args : {};
  const steps = Array.isArray(a.steps) ? a.steps.length : 0;
  const where = appName(a.target);
  return {
    status: 'checked the device', list_windows: 'listed the open windows', take_screenshot: 'took a screenshot', read_window: `read ${where ? where + '’s window' : 'a window'}`,
    act_in_app: `did ${steps || 'some'} step${steps === 1 ? '' : 's'} in ${where || 'an app'}`, bring_to_front: 'brought a window to the front', arrange_windows: 'arranged windows',
    open: `opened ${host(a.target) || appName(a.target) || 'a file or an app'}`, run_command: 'ran a command', read_file: 'read a file', write_file: 'wrote a file',
    list_files: 'listed a folder', search_files: 'searched files', say: 'said something aloud', ask: 'asked you a question', pull_file: 'copied a file to Pocket', push_file: 'copied a file to the device',
  }[tool] || tool;
}

// ---- the hub ----

export class DeskHub {
  constructor({ now = () => Date.now(), limits = DESK } = {}) {
    this.now = now;
    this.limits = limits;
    this.grants = new Map();   // grant id -> grant
    this.pending = new Map();  // message id -> { grant, resolve, reject, timer }
    this.ended = new Map();    // grant id -> why it ended, so a device still polling for it is told
    this.past = new Map();     // conversation -> its last ended grant, with what it did
    this.windows = new Map();  // allowance key -> [times]
  }

  grant(id) { return GRANT_ID_RE.test(String(id)) ? this.grants.get(id) || null : null; }
  grantFor(session) { for (const g of this.grants.values()) if (g.session === session) return g; return null; }
  grantOf(device) { for (const g of this.grants.values()) if (g.device === device) return g; return null; }
  list() { return [...this.grants.values()]; }

  // Puts `device` under the control of `session`. Any other grant of that conversation or of that device ends first
  // ('replaced'); the answer lists them so the caller can tell the audit.
  give({ session, conversation = '', device, deviceName, platform, version = '', tools = [] }) {
    const ended = [];
    for (const g of [...this.grants.values()]) if (g.session === session || g.device === device) ended.push(this.release(g.id, 'replaced'));
    const now = this.now();
    const g = { id: newId('dg_'), session, conversation: line(conversation, 120), device, deviceName: line(deviceName, 40), platform, version, tools: [...tools],
      since: now, activeAt: now, seenAt: now, actions: 0, last: '', log: [], queue: [], out: new Map(), cancels: new Map(), waiter: null, again: null };
    this.grants.set(g.id, g);
    this.past.delete(session);
    return { grant: g, ended };
  }

  // Ends a grant. Its device is told at its next poll (or at once, when one is open), and a command still waiting for an
  // answer fails with 'released'.
  release(id, reason = 'owner') {
    const g = this.grants.get(id);
    if (!g) return null;
    this.grants.delete(id);
    this.ended.set(id, reason);
    while (this.ended.size > 200) this.ended.delete(this.ended.keys().next().value);
    for (const [mid, p] of [...this.pending]) if (p.grant === id) { this.pending.delete(mid); clearTimeout(p.timer); p.reject(fail('Control of the device ended while the command ran.', 409, 'released')); }
    if (g.waiter) { const w = g.waiter; g.waiter = null; clearTimeout(w.timer); w.resolve({ live: false, reason, msgs: [] }); }
    clearTimeout(g.again); g.again = null;
    this.past.delete(g.session); // newest last
    this.past.set(g.session, { ...grantView(g), log: g.log, endedAt: this.now(), reason });
    while (this.past.size > PAST_MAX) this.past.delete(this.past.keys().next().value);
    return { ...g, queue: [], waiter: null, again: null, reason };
  }

  // ---- the long poll ----

  // Resolves with { live, reason?, msgs }: at once when commands are waiting or the grant has ended, else when one
  // arrives or after waitMs with none. Only the device the grant is on may poll it. A second poll for the same grant
  // ends the first (with none). Call cancel() when the HTTP request goes away, so nothing is handed to a dead connection.
  poll(id, device, waitMs = this.limits.pollWaitMs) {
    const g = this.grant(id);
    if (!g || g.device !== device) {
      const reason = GRANT_ID_RE.test(String(id)) && this.ended.get(id);
      return { promise: Promise.resolve({ live: false, reason: reason || 'restart', msgs: [] }), cancel: () => { } };
    }
    g.seenAt = this.now();
    if (g.waiter) { const w = g.waiter; g.waiter = null; clearTimeout(w.timer); w.resolve({ live: true, msgs: [] }); }
    const first = this.hand(g);
    if (first.length) return { promise: Promise.resolve({ live: true, msgs: first }), cancel: () => { } };
    let waiter;
    const promise = new Promise(resolve => {
      waiter = { resolve, timer: setTimeout(() => { if (g.waiter === waiter) g.waiter = null; g.seenAt = this.now(); resolve({ live: true, msgs: [] }); }, Math.max(0, waitMs)) };
      waiter.timer.unref?.();
      g.waiter = waiter;
    });
    this.resendLater(g);
    const cancel = () => { if (g.waiter === waiter) { g.waiter = null; clearTimeout(waiter.timer); waiter.resolve(null); } };
    return { promise, cancel };
  }

  reachable(id) {
    const g = this.grant(id);
    return Boolean(g && (g.waiter || this.now() - g.seenAt < this.limits.reachableMs));
  }

  // A command for the device, which waits for its answer (reply()). Rejects with code 'unreachable' when the device has
  // not polled lately, 'timeout' when it did not answer in time, 'released' when control ended meanwhile, 'cancelled'
  // when `signal` aborted (the caller went away), or Jarvis's own refusal (the error has `device: true`).
  send(id, { tool, args }, timeoutMs = this.limits.commandMs, { signal } = {}) {
    const g = this.grant(id);
    if (!g) return Promise.reject(fail('This conversation has no control of a device.', 409, 'no_grant'));
    if (signal?.aborted) return Promise.reject(fail('The command was withdrawn.', 499, 'cancelled'));
    if (!this.reachable(id)) return Promise.reject(fail(`${g.deviceName} is not answering Pocket right now. Is it awake, with Jarvis open?`, 503, 'unreachable'));
    const size = JSON.stringify(args ?? {}).length;
    const waiting = [...g.queue, ...g.out.values()];
    if (waiting.length >= this.limits.queueMax) return Promise.reject(fail('Too many commands are waiting for that device. Wait for their answers.', 429, 'rate_limited'));
    if (waiting.length && waiting.reduce((n, m) => n + m.size, size) > this.limits.waitingChars) return Promise.reject(fail('Too much is waiting for that device. Wait for the answers.', 429, 'rate_limited'));
    const mid = newId('dm_');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.withdraw(mid, 'timeout'), timeoutMs);
      timer.unref?.();
      this.pending.set(mid, { grant: id, resolve, reject, timer });
      signal?.addEventListener('abort', () => this.withdraw(mid, 'cancelled'), { once: true });
      g.queue.push({ msg: { type: 'do', id: mid, tool, args }, size });
      this.wake(g);
    });
  }

  // Stops waiting for a command: its caller went away (Stop, or the command's process was killed: 'cancelled') or its
  // time ran out ('timeout'). One the device has not taken is never handed to it. One it has taken is withdrawn there
  // too, by a `cancel` message at its next polls: Jarvis stops it, or never starts it. Answers false when no such
  // command is waiting.
  withdraw(mid, why = 'cancelled', { wake = true } = {}) {
    const p = this.pending.get(mid);
    if (!p) return false;
    this.pending.delete(mid);
    clearTimeout(p.timer);
    const g = this.grants.get(p.grant);
    let taken = false;
    if (g) {
      const i = g.queue.findIndex(m => m.msg.id === mid);
      if (i >= 0) g.queue.splice(i, 1);
      else if (g.out.delete(mid)) {
        taken = true;
        g.cancels.set(mid, { left: this.limits.cancelSends, at: -Infinity });
        while (g.cancels.size > 200) g.cancels.delete(g.cancels.keys().next().value);
        if (wake) this.wake(g);
      }
    }
    const name = g?.deviceName || 'The device';
    const error = why !== 'timeout' ? fail('The command was withdrawn.', 499, 'cancelled')
      : fail(taken ? `${name} did not answer in time. Jarvis was told to stop, but the command may have run or partly run there: look before you repeat it.`
        : `${name} did not take the command in time, so it did not run.`, 504, 'timeout');
    p.reject(Object.assign(error, { taken }));
    return true;
  }
  // Every command still waiting in `session`: its reply ended or the owner pressed Stop, so nothing it asked for runs on.
  // All of them are withdrawn before Jarvis is told, in one poll: told of the running one alone, it would stop that and
  // start the next one waiting behind it before the next poll could say that one was withdrawn too.
  withdrawFor(session) {
    const g = this.grantFor(session);
    let n = 0;
    if (g) for (const [mid, p] of [...this.pending]) if (p.grant === g.id && this.withdraw(mid, 'cancelled', { wake: false })) n++;
    if (n) this.wake(g);
    return n;
  }
  // Hands what is waiting to the poll that is being held open, when one is.
  wake(g) {
    if (!g.waiter) return;
    const msgs = this.hand(g);
    if (!msgs.length) return;
    const w = g.waiter; g.waiter = null; clearTimeout(w.timer);
    w.resolve({ live: true, msgs });
  }
  // The poll being held is not one Jarvis is still reading: answer it with nothing, so what comes next waits for the
  // poll Jarvis sends next.
  letGo(g) {
    if (!g.waiter) return;
    const w = g.waiter; g.waiter = null; clearTimeout(w.timer);
    w.resolve({ live: true, msgs: [] });
  }
  // While a poll is held, whatever becomes due to be handed out again goes to it then, not at the poll after it.
  resendLater(g) {
    clearTimeout(g.again); g.again = null;
    if (!g.waiter || !this.grants.has(g.id)) return;
    const now = this.now();
    let due = Infinity;
    for (const [mid, o] of g.out) if (this.pending.has(mid) && o.n <= this.limits.resendMax) due = Math.min(due, o.at + this.again(o) - now);
    for (const c of g.cancels.values()) due = Math.min(due, c.at + this.limits.resendMs - now);
    if (due === Infinity) return;
    g.again = setTimeout(() => { g.again = null; this.wake(g); this.resendLater(g); }, Math.max(0, Math.min(due, 60_000)) + 1);
    g.again.unref?.();
  }
  again(o) { return this.limits.resendMs * (o.n > 1 ? 4 : 1); }

  // What a poll takes away: withdrawals first, then any command an earlier poll took that has no answer yet and was
  // handed out a while ago, then the commands waiting. Jarvis drops a held poll whenever it has something else to ask
  // Pocket, and the bridge between them can finish a request Jarvis has left, so a command can be handed to nobody.
  // Jarvis ignores a command id it has seen, so handing one out again runs it once; it is handed out again twice at
  // most, so a large file is not sent over and over while Jarvis works on it. One poll carries the first command
  // whatever its size and then only what fits (pollChars); the rest go with the next poll, which Jarvis sends at once.
  hand(g) {
    const now = this.now(), msgs = [];
    for (const [mid, c] of [...g.cancels]) {
      if (now - c.at < this.limits.resendMs) continue;
      c.at = now;
      if (--c.left <= 0) g.cancels.delete(mid);
      msgs.push({ type: 'cancel', id: mid });
    }
    let chars = 0, n = 0;
    const fits = m => !n || chars + m.size <= this.limits.pollChars;
    const take = m => { chars += m.size; n++; msgs.push(m.msg); };
    for (const [mid, o] of [...g.out]) {
      if (!this.pending.has(mid)) g.out.delete(mid);
      else if (o.n <= this.limits.resendMax && now - o.at >= this.again(o) && fits(o)) { o.at = now; o.n++; take(o); }
    }
    while (g.queue.length && fits(g.queue[0])) { const m = g.queue.shift(); g.out.set(m.msg.id, { ...m, at: now, n: 1 }); take(m); }
    return msgs;
  }

  // The poll that took these could not be answered (its connection was gone): the next poll takes them at once.
  undeliver(id, msgs) {
    const g = this.grant(id);
    if (g) for (const m of msgs || []) {
      if (m?.type === 'cancel') g.cancels.set(m.id, { left: this.limits.cancelSends, at: -Infinity });
      else { const o = g.out.get(m?.id); if (o) { o.at = -Infinity; o.n = Math.max(1, o.n - 1); } } // that time reached nobody
    }
  }

  // Jarvis's answer to message `mid`. Only the device the grant is on can answer, and only for that grant. Answers false
  // when no such message is waiting (it timed out, control ended, or another device tried).
  reply(device, id, mid, answer) {
    const g = this.grant(id);
    if (!g || g.device !== device) return false;
    // Jarvis asks Pocket one thing at a time: to send this answer (taken or not) it let go of the poll it was holding,
    // which the bridge may still hold open here. A command sent now would go to that poll and reach nobody.
    this.letGo(g);
    g.seenAt = this.now();
    const p = MSG_ID_RE.test(String(mid)) ? this.pending.get(mid) : null;
    if (!p || p.grant !== id) return false;
    this.pending.delete(mid);
    clearTimeout(p.timer);
    g.out.delete(mid);
    if (answer.ok) p.resolve(answer);
    else p.reject(Object.assign(fail(answer.error || 'Jarvis refused.', 409, answer.code || 'refused'),
      { device: true, said: answer.text ? `${answer.text}${answer.cut ? '\n…(cut here)' : ''}` : '' })); // the device's words: data
    return true;
  }

  // One thing the conversation did, or (with `failed`, a code) asked for that did not finish: the tool's words. Never an
  // argument, screen text or a file's contents. Only what finished counts as an action and shows as the last one.
  noteCommand(id, words, failed = '') {
    const g = this.grants.get(id);
    if (!g) return;
    const did = String(words || '').slice(0, 120).toWellFormed(), code = /^[a-z_]{1,40}$/.test(String(failed)) ? String(failed) : failed ? 'failed' : '';
    g.activeAt = this.now();
    if (!code) { g.actions += 1; g.last = did; }
    g.log.push({ at: this.now(), did, ...(code ? { failed: code } : {}) });
    if (g.log.length > LOG_MAX) g.log.splice(0, g.log.length - LOG_MAX);
  }

  // What the conversation's grant did, and (when it has none now) what its last one did, for the owner to read.
  activity(session) {
    const g = this.grantFor(session);
    let last = this.past.get(session) || null;
    if (last && this.now() - last.endedAt > PAST_MS) { this.past.delete(session); last = null; }
    return { grant: g ? grantView(g) : null, log: g ? g.log.slice() : [], last: g ? null : last };
  }

  // ---- control that ends by itself ----

  // A reply to the owner ended in `session`: its idle time starts now.
  touch(session) { const g = this.grantFor(session); if (g) g.activeAt = this.now(); }

  // Ends control unused for longer than the limit, each conversation by its own time. `busy(session)`: is a reply to the
  // owner running there? That counts as use for as long as it runs.
  sweepIdle(busy = () => false) {
    const now = this.now(), ended = [];
    for (const g of [...this.grants.values()]) {
      if (busy(g.session)) { g.activeAt = now; continue; }
      if (now - g.activeAt > this.limits.idleMs) ended.push(this.release(g.id, 'idle'));
    }
    return ended;
  }

  // Ends control of a device that stopped asking for commands: asleep, offline, or Jarvis was closed.
  sweepLost() {
    const now = this.now(), ended = [];
    for (const g of [...this.grants.values()]) if (!g.waiter && now - g.seenAt > this.limits.lostMs) ended.push(this.release(g.id, 'lost'));
    return ended;
  }

  // What ended in `session` without the owner's doing, for the notice in the message box: until the owner dismisses it
  // or gives control again, and for a day at most. Null otherwise.
  endedNotice(session) {
    const p = this.grantFor(session) ? null : this.past.get(session);
    if (!p || p.seen || !['idle', 'lost'].includes(p.reason) || this.now() - p.endedAt > PAST_MS) return null;
    return { id: p.id, deviceName: p.deviceName, endedAt: p.endedAt, reason: p.reason };
  }
  dismissEnded(session) { const p = this.past.get(session); if (p) p.seen = true; }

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

  // Everything ends (the feature was switched off, Pause all). Answers the grants that ended.
  reset(reason = 'off') { return [...this.grants.values()].map(g => this.release(g.id, reason)); }
}

// What the app and Jarvis are shown of a grant: nothing of the screen, a file or a command, only the tool's words.
export function grantView(g) {
  return g ? { id: g.id, session: g.session, conversation: g.conversation, deviceName: g.deviceName, platform: g.platform, version: g.version, since: g.since, actions: g.actions, last: g.last } : null;
}
