import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ENGINE_IDS } from './engines.mjs';
import { KINDS as INBOX_KINDS, LIMITS as INBOX_LIMITS } from './inbox.mjs';
import { atomicWrite } from './usage.mjs';

export const SAM = 'sam-seo';
const STORE_VERSION = 1;
const AGENT_ID = /^(?:sam-seo|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const DAY = 86_400_000;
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
    !/^[\w.:/\[\]-]{0,200}$/.test(profile.model) ||
    !/^[\w-]{0,32}$/.test(profile.effort)
  )
    throw Error('Check the name, role, model and reasoning settings.');
  if (profile.instructions.length > 10000) throw Error('Standing instructions can be up to 10,000 characters.');
  return profile;
}

function localClock(timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
  });
}

function wallDateTime(clock, at) {
  const parts = Object.fromEntries(clock.formatToParts(at).map(p => [p.type, p.value]));
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${parts.fractionalSecond}`;
}

function wallInstant(clock, local) {
  // Look at both offsets across a clock change. Use the earlier repeated time or, for a skipped time, move it forward by the gap.
  const wall = Date.parse(`${local}Z`);
  const candidates = [-DAY, DAY].map(delta => {
    const sample = wall + delta;
    return wall - (Date.parse(`${wallDateTime(clock, sample)}Z`) - sample);
  }).sort((a, b) => a - b);
  return candidates.find(at => wallDateTime(clock, at) >= local);
}

export function assignmentTiming(input, now = Date.now()) {
  const { repeat } = input;
  if (!['now', 'once', 'daily', 'inbox'].includes(repeat)) throw Error('Choose run now, once, daily, or an Inbox Watch event.');
  const timeZone = trimmed(input.timeZone) || 'UTC';
  let clock;
  try {
    if (timeZone.length > 64) throw Error();
    clock = localClock(timeZone);
  } catch {
    throw Error('Choose a valid time zone.');
  }
  if (repeat === 'now' || repeat === 'inbox')
    return { repeat, timeZone, next: repeat === 'now' ? new Date(now).toISOString() : null };

  const match = ASSIGNMENT_TIME.exec(trimmed(input.next));
  if (!match) throw Error('Choose a future start time.');
  const [, date, minute, second = '00', fractions = '000', offset] = match;
  const local = `${date}T${minute}:${second}.${fractions.padEnd(3, '0')}`;
  const wall = Date.parse(`${local}Z`);
  if (!Number.isFinite(wall) || new Date(wall).toISOString() !== `${local}Z`) throw Error('Choose a valid start time.');
  const due = offset ? Date.parse(local + offset) : wallInstant(clock, local);
  if (!Number.isFinite(due) || due < now - 60_000) throw Error('Choose a future start time.');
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

export function advance(next, repeat, now, timeZone, wallTime) {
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
  create(profile) {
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
