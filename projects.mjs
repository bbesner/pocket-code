// Projects (1.29): the tracked-project board. One JSON file in the data directory, written atomically, with a
// per-project revision so a stale edit is refused with the current card. A project is tracked only when the user
// asks (Track, or an agent passing --requested); nothing enrolls a project by inference. States active, waiting
// and done; the remaining steps are a checklist on the card; reminders belong to the project or to one task.
// Projects link to the sessions that worked on them. The server, the CLI and the import all write through here.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { shellArg } from './skills.mjs';
import { readStore } from './store-file.mjs';

export const LIMITS = { name: 120, text: 600, task: 300, projects: 200, tasks: 200, reminders: 50, sessions: 50, history: 200, link: 1024, directory: 1024, doneWhen: 600, check: 300, places: 10, place: 1024 };
export const MODES = ['off', 'conductor']; // Project mode (project-mode.mjs): off, or Conductor
export const STATUSES = ['active', 'waiting', 'done'];
export const ACTIONS = ['track', 'update', 'task-add', 'task-update', 'remind', 'reminder-dismiss', 'note', 'link-session', 'unlink-session'];
const SESSION_RE = /^(cx:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fail = (message, status = 400, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const str = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
// Project mode: card text that reaches the lead's instructions is one line, so a card cannot add headings or paragraphs there.
const oneLine = (v, max) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const shortId = () => randomBytes(6).toString('hex');
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

function checkLink(link) {
  if (!link) return '';
  let u; try { u = new URL(link); } catch { throw fail('The link must be a full http or https address.'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw fail('The link must be a full http or https address.');
  return link;
}
function checkDirectory(dir) {
  if (!dir) return '';
  if (!path.isAbsolute(dir)) throw fail('The directory must be a full path.');
  return path.normalize(dir).replace(/\/+$/, '') || '/';
}
// Project mode: where the lead may work without asking. An array, or one string split on newlines and commas; each a full
// path or an http(s) address. Duplicates are dropped.
const PLACE_ERROR = 'Each place must be a full path or a web address.';
function checkPlaces(v) {
  const list = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,]/) : v == null ? [] : null);
  if (!list) throw fail(PLACE_ERROR);
  const out = [];
  for (const raw of list) {
    if (typeof raw !== 'string') throw fail(PLACE_ERROR);
    const x = raw.replace(/\s+/g, ' ').trim(); if (!x) continue;
    if (x.length > LIMITS.place) throw fail(PLACE_ERROR);
    let place;
    if (/^[a-z][a-z0-9+.-]*:/i.test(x) && !path.isAbsolute(x)) {
      let u; try { u = new URL(x); } catch { throw fail(PLACE_ERROR); }
      if (!['http:', 'https:'].includes(u.protocol)) throw fail(PLACE_ERROR);
      place = x;
    } else if (path.isAbsolute(x)) place = path.normalize(x).replace(/\/+$/, '') || '/';
    else throw fail(PLACE_ERROR);
    if (!out.includes(place)) out.push(place);
  }
  if (out.length > LIMITS.places) throw fail(`A project lists up to ${LIMITS.places} places.`);
  return out;
}
function checkMode(v) { if (!MODES.includes(v)) throw fail('Mode must be off or conductor.'); return v; }
function checkSession(id) {
  const s = str(id, 64);
  if (!SESSION_RE.test(s)) throw fail('That is not a session id.');
  return s;
}
// A project keeps every open reminder and the last ten settled ones once past the cap; the same rule on reload as on `remind`.
const trimReminders = list => list.length > LIMITS.reminders ? list.filter(r => r.state === 'open').concat(list.filter(r => r.state !== 'open').slice(-10)) : list;
export function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'project';
}

// A time for a reminder: an ISO string with an offset is taken as written; one without an offset means the
// install's time zone (POCKET_TZ, else the system zone), never UTC by accident. Returns UTC ISO or throws.
// 1.81 (#178): the stores pass the owner's zone (`zone`), the one the commands print times in, so a printed time typed
// back without an offset lands where it was shown; POCKET_TZ alone could be hours from the zone the owner's browser reports.
export function parseWhen(input, tz = process.env.POCKET_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const s = str(input, 40);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) throw fail('Use a time like 2026-10-14T09:00 (your time zone) or an ISO time with an offset.');
  const [, Y, Mo, D, h, mi, sec = '00', off] = m;
  if (off) { const d = new Date(`${Y}-${Mo}-${D}T${h}:${mi}:${sec}${off.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')}`); if (Number.isNaN(d.getTime())) throw fail('That time is not valid.'); return iso(d.getTime()); }
  // Wall time in tz → UTC: guess UTC, measure how tz renders it, correct by the difference (twice for DST edges).
  const want = Date.UTC(+Y, +Mo - 1, +D, +h, +mi, +sec), w = new Date(want);
  if (Number.isNaN(want) || w.getUTCMonth() + 1 !== +Mo || w.getUTCDate() !== +D || +h > 23 || +mi > 59 || +sec > 59) throw fail('That time is not valid.');
  const parts = ms => { const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)); const g = t => +f.find(p => p.type === t).value; return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute'), g('second')); };
  let utc = want;
  for (let i = 0; i < 2; i++) utc += want - parts(utc);
  return iso(utc);
}

// One line for an agent's instructions when Projects is on: how to track the session as a project when, and only
// when, the user asks. The CLI path is the install's; the session id is this session's (null when not yet known).
export function projectInstructions(cli, sessionId) {
  cli = shellArg(cli); // 1.73.8: one shell word even with a space in the install path
  const sid = sessionId ? ` --session ${sessionId}` : '';
  return `This Pocket Code tracks projects. Only when the user asks to track this work, make it a project, or add it to one, use the pocket-board command (\`node ${cli}\`); the pocket-projects skill (\`${path.join(path.dirname(cli), '..', 'skills', 'pocket-projects', 'SKILL.md')}\`) has the full procedure, which questions to ask and when to set reminders. Check \`node ${cli} status --all\` first and link this session to a matching project (\`link-session ${sessionId || '<this session id>'} -p <project-id>\`) rather than duplicating it; otherwise run \`node ${cli} track --requested --name "<name>"${sid} --summary … --next …\` from the working directory. Ask at most one question, and set a reminder (\`remind --at\`) only when the user asks or agrees to a time. When a tracked project's work reaches a stopping point, keep its card current with \`update --summary … --next …\`, \`task add|done\` and \`note\`. Never track a project the user did not ask for.`;
}

export class ProjectStore {
  constructor(file, { write, now, zone, log } = {}) {
    this.file = file;
    this.now = now || Date.now;
    this.zone = zone || (() => undefined); // the owner's IANA zone, or undefined for parseWhen's default
    this.write = write || ((f, data) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 }); fs.renameSync(tmp, f); });
    const d = readStore(file, { log, now: this.now }); // 1.124.2: one that does not parse is kept aside and logged
    this.projects = Array.isArray(d.projects) ? d.projects.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string').map(p => this.normalize(p)) : [];
  }
  normalize(p) {
    const arr = (v, max) => Array.isArray(v) ? v.slice(-max) : [];
    return { ...p, summary: p.summary || '', next: p.next || '', waitingFor: p.waitingFor || '', directory: p.directory || '', link: p.link || '',
      mode: p.mode === 'conductor' ? 'conductor' : 'off', doneWhen: oneLine(p.doneWhen, LIMITS.doneWhen),
      worksIn: Array.isArray(p.worksIn) ? p.worksIn.map(x => oneLine(x, LIMITS.place)).filter(Boolean).slice(0, LIMITS.places) : [],
      status: STATUSES.includes(p.status) ? p.status : 'active', revision: Number.isInteger(p.revision) && p.revision > 0 ? p.revision : 1,
      enrollment: p.enrollment === 'suggested' ? 'suggested' : 'requested',
      sessions: arr(p.sessions, LIMITS.sessions).filter(s => SESSION_RE.test(s)),
      tasks: arr(p.tasks, LIMITS.tasks).filter(t => t && t.id && typeof t.text === 'string').map(t => ({ ...t, check: oneLine(t.check, LIMITS.check) })),
      reminders: trimReminders((Array.isArray(p.reminders) ? p.reminders : []).filter(r => r && r.id && r.dueAt).map(r => ({ ...r, aheadNotifiedAt: r.aheadNotifiedAt || null }))), // 1.73.6: open reminders are never cut on reload
      history: arr(p.history, LIMITS.history) };
  }
  // 1.73.6: a change is computed on a copy of the card, written, and installed only once the file holds it; a failed check
  // or write leaves the card as it was.
  save(projects = this.projects) { this.write(this.file, { version: 1, projects }); }
  commit(projects) { this.save(projects); this.projects = projects; }
  get(id) { const p = this.projects.find(x => x.id === id); if (!p) throw fail('That project does not exist.', 404); return p; }
  // Why `link-session` would refuse to link a new session to this project (the store's message), or null when it would link.
  linkProblem(id, session = null) {
    try {
      const p = this.get(String(id).slice(0, 80));
      if (session && p.sessions.includes(session)) return null;
      if (p.sessions.length >= LIMITS.sessions) return `A project links up to ${LIMITS.sessions} sessions.`;
      return null;
    } catch (e) { return e.message; }
  }

  // The card as the UI and CLI see it: open reminders carry `due`, the project carries `dueCount`.
  // 1.127.2: `history: false` leaves the history out and names its length in `historyCount`; historyOf() reads it for one card.
  view(p, now = this.now(), { history = true } = {}) {
    const reminders = p.reminders.filter(r => r.state === 'open').map(r => ({ ...r, due: Date.parse(r.dueAt) <= now }));
    const out = { ...p, reminders, dueCount: reminders.filter(r => r.due).length, openTasks: p.tasks.filter(t => !t.done).length };
    if (!history) { delete out.history; out.historyCount = p.history.length; }
    return out;
  }
  // One card's history, with the revision and time of the change it is current to.
  historyOf(id) { const p = this.get(String(id ?? '').slice(0, 80)); return { project: p.id, revision: p.revision, updated: p.updated, history: p.history }; }
  snapshot({ now = this.now(), dir, history = true } = {}) {
    const projects = this.projects.map(p => this.view(p, now, { history }));
    const order = { active: 0, waiting: 1, done: 2 };
    projects.sort((a, b) => order[a.status] - order[b.status] || b.dueCount - a.dueCount || Date.parse(b.updated) - Date.parse(a.updated));
    const scheduled = projects.flatMap(p => p.reminders.map(r => ({ ...r, project: p.id, projectName: p.name, projectStatus: p.status, taskText: r.task ? p.tasks.find(t => t.id === r.task)?.text || '' : '' })))
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
    const out = { version: 1, now, projects, scheduled, dueCount: scheduled.filter(r => r.due).length };
    if (dir) out.match = this.matchDirectory(dir)?.id || null;
    return out;
  }
  // The project whose directory is, or contains, the given path; the deepest match wins. Done projects do not match.
  matchDirectory(dir) {
    let best = null; const d = checkDirectory(dir);
    for (const p of this.projects) {
      if (p.status === 'done' || !p.directory) continue;
      if (d === p.directory || d.startsWith(p.directory.replace(/\/$/, '') + '/')) if (!best || p.directory.length > best.directory.length) best = p;
    }
    return best;
  }
  uniqueId(name, among = this.projects) {
    const base = slugify(name); let id = base, n = 2;
    while (among.some(p => p.id === id)) id = `${base}-${n++}`;
    return id;
  }
  history(p, actor, action, detail, at) {
    p.history.push({ at, actor, action, detail: typeof detail === 'string' ? detail.slice(0, LIMITS.text) : JSON.stringify(detail).slice(0, LIMITS.text) });
    if (p.history.length > LIMITS.history) p.history.splice(0, p.history.length - LIMITS.history);
  }
  touch(p, at, { verified = true } = {}) { p.updated = at; if (verified) p.verified = at; p.revision += 1; }

  // Every change goes through here. `actor` is 'ui', 'cli' or 'import'; `expected_revision` refuses stale edits with 409.
  act(input, { actor = 'ui' } = {}) {
    const action = str(input?.action, 40);
    if (!ACTIONS.includes(action)) throw fail('Unknown action.');
    const at = iso(this.now());
    if (action === 'track') return this.track(input, actor, at);
    const live = this.get(str(input.project, 80));
    if (input.expected_revision != null && Number(input.expected_revision) !== live.revision) throw fail('This project changed since you loaded it. Review the current card and try again.', 409, { project: this.view(live) });
    if (live.status === 'done' && !['update', 'note', 'link-session', 'unlink-session'].includes(action)) throw fail('This project is finished. Resume it first.', 409, { project: this.view(live) });
    const p = structuredClone(live);
    switch (action) {
      case 'update': {
        const changes = {};
        if ('name' in input) { const name = str(input.name, LIMITS.name).replace(/\s+/g, ' '); if (!name) throw fail('Give the project a name.'); changes.name = name; }
        for (const k of ['summary', 'next', 'waitingFor']) if (k in input) changes[k] = str(input[k], LIMITS.text);
        if ('link' in input) changes.link = checkLink(str(input.link, LIMITS.link));
        if ('directory' in input) changes.directory = checkDirectory(str(input.directory, LIMITS.directory));
        if ('status' in input) { if (!STATUSES.includes(input.status)) throw fail('Status must be active, waiting or done.'); changes.status = input.status; }
        if ('mode' in input) changes.mode = checkMode(input.mode);
        if ('doneWhen' in input) changes.doneWhen = oneLine(input.doneWhen, LIMITS.doneWhen);
        if ('worksIn' in input) changes.worksIn = checkPlaces(input.worksIn);
        if (!Object.keys(changes).length) throw fail('Nothing to change.');
        Object.assign(p, changes);
        if (changes.status === 'done') for (const r of p.reminders) if (r.state === 'open') { r.state = 'cancelled'; r.updated = at; }
        // 1.81: resuming (status active) leaves cancelled reminders cancelled; they are never restored.
        this.history(p, actor, changes.status ? `status-${changes.status}` : 'updated', changes, at);
        this.touch(p, at); break;
      }
      case 'task-add': {
        const text = str(input.text, LIMITS.task); if (!text) throw fail('The step needs some text.');
        if (p.tasks.length >= LIMITS.tasks) throw fail(`A project keeps up to ${LIMITS.tasks} steps.`, 409);
        p.tasks.push({ id: shortId(), text, check: oneLine(input.check, LIMITS.check), done: false, created: at, updated: at });
        this.history(p, actor, 'task-added', text, at); this.touch(p, at); break;
      }
      case 'task-update': {
        const t = p.tasks.find(x => x.id === str(input.task, 40)); if (!t) throw fail('That step does not exist.', 404);
        if ('text' in input) { const text = str(input.text, LIMITS.task); if (!text) throw fail('The step needs some text.'); t.text = text; }
        if ('check' in input) t.check = oneLine(input.check, LIMITS.check);
        if ('done' in input) {
          t.done = Boolean(input.done);
          if (t.done) for (const r of p.reminders) if (r.state === 'open' && r.task === t.id) { r.state = 'done'; r.updated = at; } // finishing a step stops its reminder
        }
        t.updated = at;
        this.history(p, actor, 'done' in input ? (t.done ? 'task-done' : 'task-reopened') : 'task-updated', t.text, at); this.touch(p, at); break;
      }
      case 'remind': {
        const task = input.task ? str(input.task, 40) : null;
        if (task && !p.tasks.some(x => x.id === task)) throw fail('That step does not exist.', 404);
        if (task && p.tasks.find(x => x.id === task).done) throw fail('That step is already done.', 409);
        const dueAt = parseWhen(input.at, this.zone() || undefined);
        const label = str(input.text, LIMITS.text) || (task ? p.tasks.find(x => x.id === task).text : `Revisit ${p.name}`);
        // One open reminder per project or per step: a new one replaces it (that is how "Remind later" works).
        for (const r of p.reminders) if (r.state === 'open' && (r.task || null) === task) { r.state = 'replaced'; r.updated = at; }
        p.reminders.push({ id: shortId(), task, label, dueAt, state: 'open', notifiedAt: null, aheadNotifiedAt: null, created: at, updated: at });
        p.reminders = trimReminders(p.reminders);
        this.history(p, actor, 'reminder-set', { at: dueAt, label }, at); this.touch(p, at, { verified: false }); break;
      }
      case 'reminder-dismiss': {
        const r = p.reminders.find(x => x.id === str(input.reminder, 40) && x.state === 'open'); if (!r) throw fail('That reminder is not open.', 404);
        r.state = 'cancelled'; r.updated = at;
        this.history(p, actor, 'reminder-dismissed', r.label, at); this.touch(p, at, { verified: false }); break;
      }
      case 'note': {
        const text = str(input.text, LIMITS.text); if (!text) throw fail('The note is empty.');
        this.history(p, actor, 'note', text, at); this.touch(p, at, { verified: false }); break;
      }
      case 'link-session': {
        const id = checkSession(input.session);
        if (!p.sessions.includes(id)) { if (p.sessions.length >= LIMITS.sessions) throw fail(`A project links up to ${LIMITS.sessions} sessions.`, 409); p.sessions.push(id); this.history(p, actor, 'session-linked', id, at); this.touch(p, at, { verified: false }); }
        break;
      }
      case 'unlink-session': {
        const id = checkSession(input.session), i = p.sessions.indexOf(id);
        if (i >= 0) { p.sessions.splice(i, 1); this.history(p, actor, 'session-unlinked', id, at); this.touch(p, at, { verified: false }); }
        break;
      }
    }
    this.commit(this.projects.map(x => x === live ? p : x));
    return this.view(p);
  }
  track(input, actor, at) {
    const name = str(input.name, LIMITS.name).replace(/\s+/g, ' '); if (!name) throw fail('Give the project a name.');
    if (this.projects.length >= LIMITS.projects) throw fail(`You can track up to ${LIMITS.projects} projects. Finish or remove one first.`, 409);
    const p = { id: this.uniqueId(name), name, summary: str(input.summary, LIMITS.text), next: str(input.next, LIMITS.text), waitingFor: '', status: 'active',
      directory: checkDirectory(str(input.directory, LIMITS.directory)), link: checkLink(str(input.link, LIMITS.link)), sessions: [],
      mode: input.mode === undefined ? 'off' : checkMode(input.mode), doneWhen: oneLine(input.doneWhen, LIMITS.doneWhen), worksIn: checkPlaces(input.worksIn),
      created: at, updated: at, verified: at, revision: 1, enrollment: input.requested === false ? 'suggested' : 'requested', tasks: [], reminders: [], history: [] };
    if (input.session) p.sessions.push(checkSession(input.session));
    this.history(p, actor, 'tracked', { name, enrollment: p.enrollment }, at);
    this.commit([...this.projects, p]);
    return this.view(p);
  }

  // Reminders that are due and not yet announced. The caller announces them (push, hook) and marks each one.
  due(now = this.now()) {
    return this.projects.flatMap(p => p.reminders.filter(r => r.state === 'open' && !r.notifiedAt && Date.parse(r.dueAt) <= now).map(r => ({ project: p.id, projectName: p.name, reminder: r.id, label: r.label, dueAt: r.dueAt, task: r.task, taskText: r.task ? p.tasks.find(t => t.id === r.task)?.text || '' : '' })));
  }
  markNotified(projectId, reminderId, now = this.now()) { this.markReminder(projectId, reminderId, { notifiedAt: iso(now) }); }
  markReminder(projectId, reminderId, patch) {
    const live = this.get(projectId); if (!live.reminders.some(x => x.id === reminderId)) return;
    const p = { ...live, reminders: live.reminders.map(x => x.id === reminderId ? { ...x, ...patch } : x) };
    this.commit(this.projects.map(x => x === live ? p : x));
  }
  // 1.50: the day-before notice for open reminders within `aheadMs` of their time and not yet due. A reminder set
  // less than `aheadMs` ahead gets no notice; the due announcement covers it.
  dueAhead(aheadMs, now = this.now()) {
    return this.projects.flatMap(p => p.reminders.filter(r => r.state === 'open' && !r.aheadNotifiedAt && Date.parse(r.dueAt) > now && Date.parse(r.dueAt) - aheadMs <= now && Date.parse(r.created) <= Date.parse(r.dueAt) - aheadMs)
      .map(r => ({ project: p.id, projectName: p.name, reminder: r.id, label: r.label, dueAt: r.dueAt, task: r.task, taskText: r.task ? p.tasks.find(t => t.id === r.task)?.text || '' : '' })));
  }
  markAheadNotified(projectId, reminderId, now = this.now()) { this.markReminder(projectId, reminderId, { aheadNotifiedAt: iso(now) }); }


  // One-time import of an older dashboard's board snapshot (`board snapshot` JSON, version 2). Existing ids are skipped.
  importSnapshot(snap, { actor = 'import' } = {}) {
    const rows = Array.isArray(snap?.projects) ? snap.projects : null;
    if (!rows) throw fail('That is not a board snapshot.');
    const at = iso(this.now()), added = [], skipped = [], next = [...this.projects];
    const when = v => { const t = Date.parse(v); return Number.isNaN(t) ? at : iso(t); };
    const objects = v => (Array.isArray(v) ? v : []).filter(x => x && typeof x === 'object'); // 1.73.6: a null row in a list is skipped, not a crash
    for (const r of rows) {
      if (!r || typeof r !== 'object') continue;
      const id = str(r.id, 80) || this.uniqueId(str(r.name, LIMITS.name) || 'project', next);
      if (!str(r.name, LIMITS.name)) { skipped.push({ id, reason: 'no name' }); continue; }
      if (next.some(p => p.id === id)) { skipped.push({ id, reason: 'already here' }); continue; }
      let link = '', directory = '';
      try { link = checkLink(str(r.link, LIMITS.link)); } catch { }
      try { directory = checkDirectory(str(r.directory, LIMITS.directory)); } catch { }
      const p = { id, name: str(r.name, LIMITS.name), summary: str(r.summary, LIMITS.text), next: str(r.next_step ?? r.next, LIMITS.text), waitingFor: str(r.waiting_for ?? r.waitingFor, LIMITS.text),
        status: STATUSES.includes(r.status) ? r.status : 'active', directory, link, sessions: [],
        created: when(r.created), updated: when(r.updated), verified: when(r.verified), revision: Number.isInteger(r.revision) && r.revision > 0 ? r.revision : 1,
        enrollment: /suggest/.test(String(r.enrollment)) ? 'suggested' : 'requested',
        tasks: objects(r.tasks).slice(0, LIMITS.tasks).map(t => ({ id: str(t.id, 40) || shortId(), text: str(t.text, LIMITS.task), done: Boolean(t.done), created: when(t.created), updated: when(t.updated) })).filter(t => t.text),
        reminders: objects(r.reminders).slice(0, LIMITS.reminders).map(x => ({ id: str(x.id, 40) || shortId(), task: x.task ? str(x.task, 40) : null, label: str(x.label, LIMITS.text) || `Revisit ${r.name}`, dueAt: when(x.due_at ?? x.dueAt), state: x.state === 'open' || x.state == null ? 'open' : 'cancelled', notifiedAt: x.notified_at ?? x.notifiedAt ?? null, created: when(x.created ?? x.updated), updated: when(x.updated) })),
        history: objects(r.history).slice(-LIMITS.history + 1).map(h => ({ at: when(h.at), actor: str(h.actor, 40) || 'import', action: str(h.action, 40) || 'note', detail: typeof h.detail === 'string' ? h.detail.slice(0, LIMITS.text) : JSON.stringify(h.detail ?? '').slice(0, LIMITS.text) })) };
      p.reminders = p.reminders.filter(x => !x.task || p.tasks.some(t => t.id === x.task));
      this.history(p, actor, 'imported', { from: 'mission-control', revision: p.revision }, at);
      next.push(p); added.push(id);
    }
    if (added.length) this.commit(next);
    return { added, skipped };
  }
}
