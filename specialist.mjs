import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { atomicWrite } from './usage.mjs';

export const SAM = 'sam-seo';
export const initialProfile = {
  name: 'Sam',
  avatar: '🔎',
  duty: 'Search engine optimization',
  engine: 'claude',
  model: '',
  effort: '',
};
export function cleanProfile(input) {
  const limited = (key, max) =>
    String(input[key] ?? '')
      .trim()
      .slice(0, max);
  const profile = {
    name: limited('name', 40),
    avatar: limited('avatar', 16),
    duty: limited('duty', 300),
    engine: input.engine,
    model: limited('model', 100),
    effort: limited('effort', 12),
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
    !['claude', 'codex'].includes(profile.engine) ||
    !/^[\w.:/\[\]-]*$/.test(profile.model) ||
    !['', 'low', 'medium', 'high', 'xhigh', 'max'].includes(profile.effort)
  )
    throw Error('Check the name, role, model and reasoning settings.');
  return profile;
}
export function newAssignment(input, now = Date.now()) {
  const property = String(input.property || '').trim();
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
  const due = Date.parse(input.next);
  if (!Number.isFinite(due) || due < now - 60000) throw Error('Choose a future start time.');
  if (!['once', 'daily'].includes(input.repeat)) throw Error('Choose once or daily.');
  return {
    id: randomUUID(),
    property,
    keywords,
    next: new Date(due).toISOString(),
    repeat: input.repeat,
    paused: false,
    source: typeof input.source === 'string' && /^[\w:-]{1,100}$/.test(input.source) ? input.source : null,
  };
}
export function advance(next, repeat, now) {
  if (repeat === 'once') return null;
  const day = 86400000,
    due = Date.parse(next);
  return new Date(due + Math.max(1, Math.floor((now - due) / day) + 1) * day).toISOString();
}
export class SpecialistStore {
  constructor(file) {
    this.file = file;
    try {
      this.state = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      this.state = { profile: initialProfile, assignments: [], chats: [] };
    }
  }
  update(change) {
    const state = structuredClone(this.state);
    change(state);
    atomicWrite(this.file, state);
    this.state = state;
  }
}
export function specialistBrief(profile) {
  return [
    `You are ${profile.name}, the Pocket specialist responsible for ${profile.duty}.`,
    'Use the MemStem search tool or the memstem search CLI to find prior assignments, business context and recorded changes. Read the selected memory before citing it. If the MCP connection is unavailable and the CLI only supports search, use the configured local MemStem HTTP endpoint GET /memory/<complete relative path from search>, including the directory and .md extension. Identify your sources and observation dates. Use read-only SEO data. Routine keyword checks do not require helper agents.',
  ].join('\n');
}
