import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ENGINE_IDS } from './engines.mjs';
import { KINDS as INBOX_KINDS, LIMITS as INBOX_LIMITS } from './inbox.mjs';
import { atomicWrite } from './usage.mjs';
import { DAY, localClock, wallDateTime, wallInstant, cleanSchedule, nextRun } from './schedule.mjs';

export const SAM = 'sam-seo';
const STORE_VERSION = 1;
const AGENT_ID = /^(?:sam-seo|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const ASSIGNMENT_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?$/;
export const initialProfile = {
  id: SAM,
  name: 'Sam',
  avatar: '🔎',
  duty: 'Search engine optimization',
  instructions: '',
  engine: 'claude',
  model: '',
  effort: '',
};
const trimmed = value => (typeof value === 'string' ? value.trim() : '');
const MODEL_ID = /^[\w.:/\[\]-]{0,200}$/;
const EFFORT_ID = /^[\w-]{0,32}$/;
// The backup model (docs/plans/agent-backup-model.md): '' the default, 'off', or 'custom' with its own engine, model and
// effort. An empty field is left out, so an untouched agent's stored profile does not change.
export const BACKUP_FIELDS = ['backup', 'backupEngine', 'backupModel', 'backupEffort'];
function cleanBackup(input) {
  const pick = key => (trimmed(input[key]) === 'default' ? '' : trimmed(input[key]));
  const backup = pick('backup');
  if (!['', 'off', 'custom'].includes(backup)) throw Error('Choose Default, a model or Off for the backup.');
  if (backup !== 'custom') return backup ? { backup } : {};
  const [backupEngine, backupModel, backupEffort] = BACKUP_FIELDS.slice(1).map(pick);
  if (!ENGINE_IDS.includes(backupEngine)) throw Error('Choose an engine for the backup.');
  if (!MODEL_ID.test(backupModel) || !EFFORT_ID.test(backupEffort)) throw Error('Check the backup model and reasoning settings.');
  return { backup, backupEngine, ...(backupModel && { backupModel }), ...(backupEffort && { backupEffort }) };
}

export function cleanProfile(input = {}, id) {
  const profile = {
    ...(id ? { id } : {}),
    name: trimmed(input.name).slice(0, 40),
    avatar: trimmed(input.avatar).slice(0, 16),
    duty: trimmed(input.duty).slice(0, 300),
    instructions: trimmed(input.instructions),
    engine: input.engine ?? '',
    model: trimmed(input.model),
    effort: input.effort === 'default' ? '' : trimmed(input.effort),
    ...cleanBackup(input),
  };
  if (input.avatarImage) {
    if (
      typeof input.avatarImage !== 'string' ||
      input.avatarImage.length > 64000 ||
      !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(input.avatarImage)
    )
      throw Error('Choose a small PNG avatar.');
    profile.avatarImage = input.avatarImage;
  }
  if (
    !profile.name ||
    !profile.avatar ||
    !profile.duty ||
    !['', ...ENGINE_IDS].includes(profile.engine) ||
    !MODEL_ID.test(profile.model) ||
    !EFFORT_ID.test(profile.effort)
  )
    throw Error('Check the name, role, model and reasoning settings.');
  if (profile.instructions.length > 20000) throw Error('Standing instructions can be up to 20,000 characters.');
  return profile;
}

// 1.131: `schedule` repeats on any calendar rule or interval; events start a run when something happens:
// an Inbox Watch entry, an email that matches a rule, a call to the assignment's webhook, or another assignment finishing.
export const TIMED = ['now', 'once', 'daily', 'schedule'];
export const EVENTS = ['inbox', 'email', 'webhook', 'after'];
export const MAIL_FIELDS = ['from', 'to', 'subject', 'body', 'label'];
export const AFTER_OUTCOMES = ['done', 'failed', 'any'];
export const PENDING_MAX = 50;
export const RECEIPTS_KEEP = 1000;
export function assignmentTiming(input, now = Date.now()) {
  const { repeat } = input;
  if (![...TIMED, ...EVENTS].includes(repeat)) throw Error('Choose when the assignment runs.');
  const timeZone = trimmed(input.timeZone) || 'UTC';
  let clock;
  try {
    if (timeZone.length > 64) throw Error();
    clock = localClock(timeZone);
  } catch {
    throw Error('Choose a valid time zone.');
  }
  if (repeat === 'now' || EVENTS.includes(repeat))
    return { repeat, timeZone, next: repeat === 'now' ? new Date(now).toISOString() : null };

  const match = ASSIGNMENT_TIME.exec(trimmed(input.next));
  if (!match) throw Error('Choose a future start time.');
  const [, date, minute, second = '00', fractions = '000', offset] = match;
  const local = `${date}T${minute}:${second}.${fractions.padEnd(3, '0')}`;
  const wall = Date.parse(`${local}Z`);
  if (!Number.isFinite(wall) || new Date(wall).toISOString() !== `${local}Z`) throw Error('Choose a valid start time.');
  const due = offset ? Date.parse(local + offset) : wallInstant(clock, local);
  if (!Number.isFinite(due) || due < now - 60_000) throw Error('Choose a future start time.');
  if (repeat === 'schedule') {
    const schedule = cleanSchedule(input, { anchor: due, timeZone });
    return { repeat, timeZone, schedule, next: new Date(nextRun(schedule, due - 1, timeZone)).toISOString() };
  }
  return {
    repeat,
    timeZone,
    next: new Date(due).toISOString(),
    ...(repeat === 'daily' ? { wallTime: (offset ? wallDateTime(clock, due) : local).slice(11) } : {}),
  };
}

function seoFields(input) {
  const property = trimmed(input.property);
  let url;
  try {
    url = new URL(property);
  } catch {}
  if (
    !(
      /^sc-domain:[a-z0-9.-]+$/i.test(property) ||
      (url?.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash)
    ) ||
    property.length > 300
  )
    throw Error('Enter a Search Console property, such as https://example.com/ or sc-domain:example.com.');
  const keywords = [
    ...new Set(
      String(input.keywords || '')
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (!keywords.length || keywords.length > 20 || keywords.some((s) => s.length > 100))
    throw Error('Enter 1–20 keywords of up to 100 characters.');
  return { property, keywords };
}

export function newAssignment(input, now = Date.now()) {
  const type = input.type || (input.property || input.keywords ? 'seo' : 'task');
  if (!['seo', 'task'].includes(type)) throw Error('Choose a supported assignment type.');
  let fields;
  if (type === 'seo') {
    fields = seoFields(input);
  } else {
    const task = trimmed(input.task);
    if (!task || task.length > 10_000) throw Error('Enter an assignment of at most 10,000 characters.');
    fields = { task };
  }

  const timing = assignmentTiming(input, now);
  if (timing.repeat === 'email') fields = { ...fields, mail: cleanMailRule(input) };
  if (timing.repeat === 'after') {
    const afterAgent = trimmed(input.afterAgent), afterAssignment = trimmed(input.afterAssignment);
    const afterOutcome = trimmed(input.afterOutcome) || 'done';
    if (!AGENT_ID.test(afterAgent) || !/^[0-9a-f-]{36}$/.test(afterAssignment)) throw Error('Choose the assignment to follow.');
    if (!AFTER_OUTCOMES.includes(afterOutcome)) throw Error('Choose when to follow: finished, failed or either.');
    fields = { ...fields, afterAgent, afterAssignment, afterOutcome };
  }
  if (timing.repeat === 'inbox') {
    const { eventKind } = input;
    const eventMatch = trimmed(input.eventMatch);
    const eventSource = trimmed(input.eventSource);
    if (!INBOX_KINDS.includes(eventKind)) throw Error('Choose an Inbox Watch event type.');
    if (!eventMatch || eventMatch.length > INBOX_LIMITS.title) throw Error('Enter words to match in the Inbox Watch title.');
    if (eventSource.length > INBOX_LIMITS.source) throw Error('Choose an Inbox Watch source.');
    fields = { ...fields, eventKind, eventMatch, ...(eventSource ? { eventSource } : {}) };
  }
  return {
    id: randomUUID(),
    type,
    ...fields,
    ...timing,
    paused: false,
    source: typeof input.source === 'string' && /^[\w:-]{1,100}$/.test(input.source) ? input.source : null,
  };
}

const listOf = value => (Array.isArray(value) ? value : String(value ?? '').split(','))
  .map(v => String(v).trim()).filter(Boolean);
// An email rule: each field lists alternatives (any one may match); every filled field must match.
export function cleanMailRule(input) {
  const rule = {};
  for (const key of MAIL_FIELDS) {
    const name = 'mail' + key[0].toUpperCase() + key.slice(1);
    const raw = input.mail?.[key] ?? input[name];
    const values = [...new Set(listOf(raw))];
    if (values.length > 20 || values.some(v => v.length > 200)) throw Error('Each email rule field takes up to 20 entries of 200 characters.');
    if (values.length) rule[key] = values;
  }
  const attachment = input.mail?.attachment ?? input.mailAttachment;
  if (attachment === true || attachment === 'yes' || attachment === 'on') rule.attachment = true;
  const sent = input.mail?.sent ?? input.mailSent;
  if (sent === true || sent === 'yes' || sent === 'on') rule.sent = true;
  if (!MAIL_FIELDS.some(k => rule[k]) && !rule.attachment) throw Error('Enter at least one thing the email must contain, such as a sender or subject words.');
  return rule;
}
// message: { from, to, subject, body, labels: [], attachments: [] }. Matching ignores case.
export function mailMatches(rule, message) {
  const has = (text, needles) => needles.some(n => String(text || '').toLowerCase().includes(n.toLowerCase()));
  const labels = (message.labels || []).map(l => String(l).toLowerCase());
  if (!rule.sent && (labels.includes('sent') || message.fromOwner)) return false;
  if (rule.from && !has(message.from, rule.from)) return false;
  if (rule.to && !has(message.to, rule.to)) return false;
  if (rule.subject && !has(message.subject, rule.subject)) return false;
  if (rule.body && !has(`${message.subject || ''}\n${message.body || ''}`, rule.body)) return false;
  if (rule.label && !rule.label.some(l => labels.includes(l.toLowerCase()))) return false;
  if (rule.attachment && !(message.attachments || []).length) return false;
  return true;
}
// Queue one event on an assignment unless it was seen before. Returns 'queued', 'duplicate' or 'full'.
export function queueEvent(assignment, event) {
  assignment.eventReceipts ||= [];
  if (assignment.eventReceipts.includes(event.id)) return 'duplicate';
  assignment.pendingEvents ||= [];
  if (assignment.pendingEvents.length >= PENDING_MAX) return 'full';
  assignment.eventReceipts.push(event.id);
  if (assignment.eventReceipts.length > RECEIPTS_KEEP) assignment.eventReceipts.splice(0, assignment.eventReceipts.length - RECEIPTS_KEEP);
  assignment.pendingEvents.push(event);
  return 'queued';
}

export function advance(next, repeat, now, timeZone, wallTime, schedule) {
  if (repeat === 'schedule') {
    if (!schedule) return null;
    const at = nextRun(schedule, Math.max(now, Date.parse(next)), timeZone);
    return at === null ? null : new Date(at).toISOString();
  }
  if (repeat !== 'daily') return null;
  const due = Date.parse(next);
  if (!timeZone) return new Date(due + Math.max(1, Math.floor((now - due) / DAY) + 1) * DAY).toISOString();

  const clock = localClock(timeZone);
  const dueLocal = wallDateTime(clock, due);
  const dateNumber = local => Date.parse(`${local.slice(0, 10)}T00:00:00.000Z`);
  const atLocalDate = date => wallInstant(clock, `${new Date(date).toISOString().slice(0, 10)}T${wallTime || dueLocal.slice(11)}`);
  const date = Math.max(dateNumber(dueLocal) + DAY, dateNumber(wallDateTime(clock, now)));
  const candidate = atLocalDate(date);
  return new Date(candidate > now ? candidate : atLocalDate(date + DAY)).toISOString();
}
export class SpecialistStore {
  constructor(file, { write = atomicWrite } = {}) {
    this.file = file;
    this.workspaceRoot = path.join(path.dirname(file), 'agents');
    this.write = write;
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    let stored;
    if (raw !== undefined) try { stored = JSON.parse(raw); } catch { throw Error('The agent store does not contain valid JSON.'); }
    if (stored?.version === STORE_VERSION) {
      this.state = stored;
      this.#check(this.state);
      return;
    }

    const legacy = stored === undefined ? { profile: initialProfile, assignments: [], chats: [] } : stored;
    if (!legacy?.profile || typeof legacy.profile !== 'object' || Array.isArray(legacy.profile) || legacy.version !== undefined ||
      !Array.isArray(legacy.assignments) || !Array.isArray(legacy.chats))
      throw Error('Unsupported agent store format.');
    const { profile, assignments, chats, ...extra } = legacy;
    const sam = {
      ...extra,
      id: SAM,
      profile: { ...initialProfile, ...profile, id: SAM },
      assignments: assignments.map(assignment => ({ type: 'seo', ...assignment })),
      chats,
      archived: false,
    };
    const state = { version: STORE_VERSION, agents: [sam] };
    this.#check(state);
    this.#provision(SAM, () => this.write(this.file, state));
    this.state = state;
  }
  #check(state) {
    const seen = new Set();
    if (state.version !== STORE_VERSION || !Array.isArray(state.agents)) throw Error('Unsupported agent store format.');
    for (const agent of state.agents) {
      if (typeof agent?.id !== 'string' || !AGENT_ID.test(agent.id) || seen.has(agent.id) || agent.profile?.id !== agent.id ||
        !Array.isArray(agent.assignments) || agent.assignments.some(a => typeof a?.id !== 'string') ||
        !Array.isArray(agent.chats) || agent.chats.some(c => typeof c?.id !== 'string') || typeof agent.archived !== 'boolean')
        throw Error('Invalid agent record in the store.');
      seen.add(agent.id);
    }
  }
  #provision(id, save, existing = true) {
    const folder = path.join(this.workspaceRoot, id);
    fs.mkdirSync(this.workspaceRoot, { recursive: true, mode: 0o700 });
    let created = false;
    try {
      fs.mkdirSync(folder, { mode: 0o700 });
      created = true;
    } catch (e) {
      if (e.code !== 'EEXIST' || !existing || !fs.lstatSync(folder).isDirectory()) throw e;
    }
    try {
      save?.();
    } catch (e) {
      // Keep pre-existing workspaces and never remove a folder that gained contents.
      if (created) try { fs.rmdirSync(folder); } catch {}
      throw e;
    }
    return folder;
  }
  get(id) {
    return this.state.agents.find(agent => agent.id === (id === 'sam' ? SAM : id));
  }
  folder(id) {
    const agent = this.get(id);
    if (!agent) throw Error('Unknown agent.');
    return this.#provision(agent.id);
  }
  checkName(name, exceptId) {
    if (this.state.agents.some(a => !a.archived && a.id !== exceptId &&
        a.profile.name.toLowerCase() === name.toLowerCase()))
      throw Object.assign(Error('An active agent already uses that name.'), { status: 409, code: 'name_taken' });
  }
  create(profile) {
    this.checkName(profile.name);
    const id = randomUUID();
    const agent = { id, profile: { ...profile, id }, chats: [], assignments: [], archived: false };
    this.#provision(id, () => this.update(state => state.agents.push(agent)), false);
    return agent;
  }
  update(change) {
    const state = structuredClone(this.state);
    change(state);
    this.#check(state);
    this.write(this.file, state);
    this.state = state;
  }
}
export function specialistBrief(profile) {
  return [
    `You are ${profile.name}, the Pocket specialist responsible for ${profile.duty}.`,
    profile.instructions && `Standing instructions from the owner:\n${profile.instructions}`,
    'Use the MemStem search tool or the memstem search CLI to find prior assignments, business context and recorded changes. Read the selected memory before citing it. If the MCP connection is unavailable and the CLI only supports search, use the configured local MemStem HTTP endpoint GET /memory/<complete relative path from search>, including the directory and .md extension. Identify your sources and observation dates.',
    'When an assignment benefits from independent research, use native subagents if the engine and the owner permit delegation.',
    profile.id === SAM && 'Use read-only SEO data. Routine keyword checks do not require helper agents.',
  ].filter(Boolean).join('\n');
}

// The terminal run and its follower list were saved together. Only clear the
// run's outbox after the assignment store acknowledges the queued events.
export function deliverCompletion(jobs, specialists, run) {
  const { event, targets } = run.pendingAfter;
  const remaining = [];
  specialists.update(state => {
    for (const { agentId, assignmentId } of targets) {
      const agent = state.agents.find(a => a.id === agentId);
      const assignment = agent?.assignments.find(a => a.id === assignmentId);
      if (assignment?.repeat === 'after' && !agent.archived && !assignment.paused &&
          (assignment.afterOutcome === 'any' || assignment.afterOutcome === event.status) &&
          assignment.afterAgent === event.sourceAgent && assignment.afterAssignment === event.sourceAssignment &&
          queueEvent(assignment, event) === 'full') remaining.push({ agentId, assignmentId });
    }
  });
  if (remaining.length < targets.length)
    jobs.updateRun(run.run, { pendingAfter: remaining.length ? { event, targets: remaining } : undefined });
}
