// Unified inline session approvals (1.149): aggregates pending approvals owned by a conversation
// (Vault requests, File share/publish requests, Job key proposals, Pocket Agent assignment proposals,
// and Pocket Agent profile/assignment change proposals) and manages agent change proposals.
import { chatAssignment } from './chat-assignments.mjs';
import { describeSchedule } from './schedule.mjs';
import { randomUUID } from 'node:crypto';

export const CHANGE_TTL_MS = 7 * 86400_000;
const MAX_PROPOSALS = 300;
export const MAX_PENDING_PER_SESSION = 5;
const DIFF_CONTEXT = 2;
const DIFF_MAX_CELLS = 4_000_000;

// Line diff for a long text field (standing instructions, an assignment's task) so the owner reads exactly what
// changes on the approval card. Unchanged runs collapse to DIFF_CONTEXT lines either side ('…' marks a gap).
// Returns null when the texts are too large to compare; the card then shows the whole new text.
export function lineDiff(before, after) {
  const a = String(before || '').split('\n'), b = String(after || '').split('\n');
  const n = a.length, m = b.length;
  if ((n + 1) * (m + 1) > DIFF_MAX_CELLS) return null;
  const w = m + 1, lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { ops.push([' ', a[i]]); i++; j++; }
    else if (j < m && (i >= n || lcs[i * w + j + 1] >= lcs[(i + 1) * w + j])) { ops.push(['+', b[j]]); j++; }
    else { ops.push(['-', a[i]]); i++; }
  }
  const keep = ops.map(() => false);
  ops.forEach(([op], k) => { if (op !== ' ') for (let x = Math.max(0, k - DIFF_CONTEXT); x <= Math.min(ops.length - 1, k + DIFF_CONTEXT); x++) keep[x] = true; });
  const out = [];
  ops.forEach((o, k) => {
    if (keep[k]) out.push(o);
    else if (out.length === 0 || out[out.length - 1][0] !== '…') out.push(['…', '']);
  });
  return out;
}

export function proposeAgentChange(store, { session, agentId, agentName, targetKind, assignmentId = null, patch, before = {}, changes, summary, origin = 'owner', now = Date.now() }) {
  if (!session || !agentId) throw Object.assign(Error('Session and agent are required.'), { status: 400 });
  if (targetKind !== 'profile' && targetKind !== 'assignment') throw Object.assign(Error('Invalid change target.'), { status: 400 });
  if (!Array.isArray(changes) || !changes.length) throw Object.assign(Error('No changes were proposed.'), { status: 400 });
  const id = 'ac-' + randomUUID().slice(0, 12);
  const proposal = {
    id,
    session,
    agentId,
    agentName: String(agentName || agentId),
    targetKind,
    ...(assignmentId ? { assignmentId } : {}),
    patch: structuredClone(patch || {}),
    before: structuredClone(before || {}),
    changes: changes.map(c => ({
      field: String(c.field), label: String(c.label || c.field), from: String(c.from ?? ''), to: String(c.to ?? ''),
      ...(Array.isArray(c.diff) ? { diff: c.diff } : {}),
      ...(typeof c.full === 'string' ? { full: c.full } : {}),
    })),
    summary: String(summary || ''),
    origin: origin === 'job' ? 'job' : 'owner',
    created: now,
    expiresAt: new Date(now + CHANGE_TTL_MS).toISOString(),
    status: 'pending',
  };
  store.update(state => {
    const cutoff = now - CHANGE_TTL_MS;
    state.changeProposals = (state.changeProposals || []).filter(p => (p.created || 0) > cutoff);
    if (state.changeProposals.length >= MAX_PROPOSALS) throw Object.assign(Error('Too many recent agent change proposals.'), { status: 429 });
    const waiting = state.changeProposals.filter(p => p.session === session && p.status === 'pending' && Date.parse(p.expiresAt || 0) > now);
    if (waiting.length >= MAX_PENDING_PER_SESSION)
      throw Object.assign(Error(`This conversation already has ${waiting.length} agent changes waiting for the owner. Wait for an answer before proposing another.`), { status: 429, code: 'too_many_pending' });
    state.changeProposals.push(proposal);
  });
  return proposal;
}

export function pendingAgentChanges(store, session = null, now = Date.now()) {
  const list = store?.state?.changeProposals || [];
  return list.filter(p =>
    p.status === 'pending' &&
    (!session || p.session === session) &&
    Date.parse(p.expiresAt || 0) > now
  );
}

export function pendingAgentAssignments(store, session = null, now = Date.now()) {
  const list = store?.state?.setupDrafts || [];
  const cutoff = now - CHANGE_TTL_MS;
  return list.filter(d =>
    !d.done && !d.declined &&
    (!session || d.session === session) &&
    (d.created || 0) > cutoff
  );
}

export function findAgentChange(store, id) {
  return (store?.state?.changeProposals || []).find(p => p.id === id) || null;
}

export function markAgentChange(store, id, status, { now = Date.now() } = {}) {
  let updated = null;
  store.update(state => {
    const p = (state.changeProposals || []).find(x => x.id === id);
    if (!p) return;
    p.status = status;
    p.answeredAt = new Date(now).toISOString();
    updated = structuredClone(p);
  });
  return updated;
}

const formatVaultCmd = argv => Array.isArray(argv)
  ? (argv[0] === 'pocket-fill' && argv.length === 3 ? `Fill into ${argv[1]} (${argv[2]})` : argv.join(' '))
  : String(argv || '');

const ACCESS_WORD = { full: 'Full access', review: 'Review actions', ask: 'Ask first', '': 'Default' };

// Session lists poll these cards. Resolve an immutable draft's calendar only once per loaded spec.
const assignmentPreviews = new WeakMap();
function previewAssignment(spec, draft) {
  if (!assignmentPreviews.has(spec)) assignmentPreviews.set(spec, chatAssignment(spec, draft.session, draft.created));
  return assignmentPreviews.get(spec);
}

function assignmentScheduleLine(item, store) {
  const { repeat, timeZone } = item;
  if (repeat === 'now') return 'Runs once after approval';
  if (repeat === 'webhook') return 'Runs each time the webhook receives a request';
  if (repeat === 'inbox') return `With each Inbox Watch ${item.eventKind} matching “${item.eventMatch}”`;
  if (repeat === 'email') {
    const filters = Object.entries(item.mail).map(([key, values]) =>
      Array.isArray(values) ? `${key}: ${values.join(' or ')}` : key === 'sent' ? 'include sent mail' : 'has an attachment');
    return 'On each matching email · ' + filters.join(' · ');
  }
  if (repeat === 'after') {
    const agent = store.get(item.afterAgent);
    const prior = agent?.assignments.find(a => a.id === item.afterAssignment);
    const outcome = { done: 'succeeds', failed: 'fails', any: 'finishes with any outcome' }[item.afterOutcome];
    return `Each time ${agent?.profile.name || item.afterAgent}’s assignment “${prior?.task || item.afterAssignment}” ${outcome}`;
  }
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
  const first = clock.format(new Date(item.next));
  if (repeat === 'once') return `Once on ${first} (${timeZone})`;
  const cadence = repeat === 'daily' ? 'Daily' : describeSchedule({ ...item.schedule, until: null }, timeZone);
  const end = item.schedule?.until ? ' · Ends ' + clock.format(new Date(item.schedule.until)) : '';
  return `${cadence} · First run ${first}${end} (${timeZone})`;
}

export function collectSessionApprovals({
  sessionId,
  vault = null,
  vaultLocked = false,
  docs = null,
  docChangeWords = null,
  jobStore = null,
  jobsOn = false,
  specialistStore = null,
  specialistsOn = false,
  now = Date.now(),
}) {
  const items = [];
  if (!sessionId) return items;

  // 1. Vault secret requests
  if (vault && !vaultLocked) {
    const reqs = (vault.snapshot?.().requests || []).filter(r =>
      !r.answer && r.session === sessionId && (!r.expiresAt || Date.parse(r.expiresAt) > now)
    );
    for (const r of reqs) {
      const names = Array.isArray(r.itemNames) && r.itemNames.length ? r.itemNames : [r.itemName].filter(Boolean);
      const cmd = formatVaultCmd(r.argv);
      items.push({
        kind: 'vault',
        id: r.id,
        title: `Allow access to ${names.join(', ')}?`,
        summary: cmd || 'Use stored secret',
        mono: Boolean(cmd && !(Array.isArray(r.argv) && r.argv[0] === 'pocket-fill')),
        allowAlways: r.allowAlways !== false && r.action === 'run',
        changed: r.changed === 'changed',
        createdAt: r.createdAt || null,
        expiresAt: r.expiresAt || null,
        details: {
          itemNames: names,
          cwd: r.cwd || '',
          action: r.action || 'run',
          command: cmd,
        },
      });
    }
  }

  // 2. File share / publish requests
  if (docs && typeof docs.pendingRequests === 'function') {
    const reqs = docs.pendingRequests().filter(r => r.session === sessionId);
    for (const r of reqs) {
      const what = typeof docChangeWords === 'function' ? docChangeWords(r) : (r.change?.to === 'public' ? 'Make public' : 'Create share link');
      items.push({
        kind: 'document',
        id: r.id,
        title: `${r.change?.to === 'public' ? 'Publish' : 'Share'} ${r.title || 'file'}?`,
        summary: what,
        docId: r.doc,
        createdAt: r.createdAt || null,
        expiresAt: r.expiresAt || null,
        details: {
          docId: r.doc,
          title: r.title || '',
          change: r.change || {},
          url: r.url || '',
        },
      });
    }
  }

  // 3. Job key proposals
  if (jobsOn && jobStore) {
    const props = jobStore.pendingProposals().filter(p => p.session === sessionId && Date.parse(p.expiresAt || 0) > now);
    for (const p of props) {
      const f = p.fields || {};
      const meta = [f.workspace, f.engine, ACCESS_WORD[f.access] || f.access].filter(Boolean).join(' · ');
      items.push({
        kind: 'jobkey',
        id: p.id,
        title: `Allow job key "${f.name || ''}"?`,
        summary: meta,
        instruction: f.instruction || '',
        createdAt: p.proposedAt || null,
        expiresAt: p.expiresAt || null,
        error: p.error?.error || '',
        details: {
          fields: f,
        },
      });
    }
  }

  // 4. Pocket Agent assignment proposals (setupDrafts)
  if (specialistsOn && specialistStore) {
    const drafts = pendingAgentAssignments(specialistStore, sessionId, now);
    for (const d of drafts) {
      const specs = (d.specs || []).map(spec => {
        const ag = specialistStore.get(spec.agent);
        const item = previewAssignment(spec, d);
        return {
          agent: spec.agent,
          agentName: ag?.profile?.name || spec.agent,
          task: item.task || `Check search rankings for ${item.property} · ${item.keywords.join(', ')}`,
          when: assignmentScheduleLine(item, specialistStore),
          vaultName: spec.vaultName || null,
          reconnect: Boolean(spec.reconnect),
        };
      });
      const first = specs[0];
      const title = specs.length === 1
        ? `Approve autonomous assignment for ${first?.agentName || 'agent'}?`
        : `Approve ${specs.length} autonomous assignments?`;
      const summary = specs.length === 1
        ? `${first.when} — ${first.task}`
        : specs.map(s => `${s.agentName}: ${s.when}`).join(' · ');
      items.push({
        kind: 'agent-assignment',
        id: d.code,
        title,
        summary,
        access: d.access || 'review',
        createdAt: d.created ? new Date(d.created).toISOString() : null,
        expiresAt: d.created ? new Date(d.created + CHANGE_TTL_MS).toISOString() : null,
        details: { specs, access: d.access || 'review' },
      });
    }

    // 5. Pocket Agent profile / assignment change proposals
    const changes = pendingAgentChanges(specialistStore, sessionId, now);
    for (const c of changes) {
      items.push({
        kind: 'agent-change',
        id: c.id,
        title: c.targetKind === 'assignment'
          ? `Approve assignment change for ${c.agentName}?`
          : `Approve change to ${c.agentName}?`,
        summary: c.summary || c.changes.map(x => `${x.label}: ${x.from || '(default)'} → ${x.to || '(default)'}`).join(' · '),
        agentId: c.agentId,
        agentName: c.agentName,
        targetKind: c.targetKind,
        assignmentId: c.assignmentId || null,
        changes: c.changes,
        origin: c.origin || 'owner',
        createdAt: c.created ? new Date(c.created).toISOString() : null,
        expiresAt: c.expiresAt || null,
      });
    }
  }

  return items;
}

export function countSessionApprovals(opts) {
  return collectSessionApprovals(opts).length;
}
