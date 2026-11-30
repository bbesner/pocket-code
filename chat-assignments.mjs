// Assignment setup is prepared by a runner. Only the signed-in owner's message commits it.
// The confirmation identifies immutable terms, so a later draft cannot change what a reply means.
import { createHash, randomBytes, randomUUID } from 'node:crypto';

export function assignmentReply(text) {
  return /^Assign work ([0-9a-f]{16})[.!]?$/i.exec(text.trim())?.[1].toLowerCase();
}

// A direct request needs no previous draft. Other triggers use the conversational proposal flow.
export function directAssignment(text, agents) {
  const input = text.trim();
  const form = /^Assign (.+?) (now|by webhook ([a-z][a-z0-9-]{0,63})):\s+([\s\S]+)$/i.exec(input);
  // Ordinary wording for the same request. The owner's own text supplies the task.
  const spoken = /^(?:Have|Assign) (.+?) (?:to )?([\s\S]+?) (when (?:a|the) webhook (?:arrives|fires)|now)[.!]?$/i.exec(input);
  if (!form && !spoken) return null;
  const name = (form || spoken)[1].toLowerCase();
  const agent = agents.find(a => !a.archived && [a.id, a.profile.name].some(n => n.toLowerCase() === name));
  // A general message can also start with "Have" and end with "now".
  if (!agent && !form) return null;
  if (!agent) throw Error('Unknown agent in the assignment request.');
  const task = form ? form[4] : spoken[2];
  const hook = form ? Boolean(form[3]) : spoken[3].toLowerCase() !== 'now';
  const vaultName = hook && (form?.[3]?.toLowerCase() || 'assignment-' + fingerprint([agent.id, task]));
  return [{ agent: agent.id, task, repeat: hook ? 'webhook' : 'now', ...(hook && { vaultName }) }];
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

export function prepareAssignments(store, session, specs, access, requestId) {
  const code = fingerprint([session, access, specs, requestId]);
  const old = store.state.setupDrafts?.find(x => x.session === session && x.code === code);
  if (old && old.created > Date.now() - 7 * 86400_000) return old;
  const draft = { code, session, access, created: Date.now(), specs: specs.map(spec => ({ ...spec, setupId: randomUUID() })) };
  store.update(state => {
    state.setupDrafts = (state.setupDrafts || []).filter(x => x.created > Date.now() - 7 * 86400_000);
    if (state.setupDrafts.length >= 300) throw Error('Too many recent assignment proposals.');
    state.setupDrafts.push(draft);
  });
  return draft;
}

export function applyAssignments({ store, draft, make, vault, hookUrl, now = Date.now() }) {
  if (draft.created < now - 7 * 86400_000) throw Error('This assignment proposal expired. Prepare it again.');
  if (draft.done) return;
  const changes = draft.specs.map(spec => {
    const agent = store.get(spec.agent);
    if (!agent || agent.archived) throw Error('The agent is unavailable.');
    const prior = spec.reconnect && agent.assignments.find(a => a.id === spec.reconnect);
    if (spec.reconnect && (!prior || prior.source !== draft.session || prior.repeat !== 'webhook' ||
        prior.task !== spec.task || prior.hookHash !== spec.previousHash)) throw Error('The webhook assignment changed. Prepare its reconnection again.');
    const item = prior ? structuredClone(prior) : make(spec, draft);
    if (!prior) item.id = spec.setupId;
    return { agent, spec, item, reconnect: Boolean(prior) };
  });
  for (const agent of new Set(changes.map(c => c.agent))) {
    if (agent.assignments.length + changes.filter(c => c.agent === agent && !c.reconnect).length > 100)
      throw Error('This agent would exceed 100 assignments.');
  }
  // Only the Vault keeps the private address. A retry can reuse this draft's item if
  // Pocket stopped between the Vault write and the atomic specialist-store write.
  const hooks = changes.filter(c => c.item.repeat === 'webhook');
  if (hooks.length && !vault) throw Error('Turn on the Vault before connecting a webhook.');
  for (const { spec } of hooks) {
    const existing = vault.byName(spec.vaultName);
    if (existing && existing.assignmentSetup !== spec.setupId)
      throw Error('The proposed Vault name is already in use. Choose another name.');
  }
  for (const { spec, item } of hooks) {
    const existing = vault.byName(spec.vaultName);
    let key;
    if (existing) {
      const url = existing.values.value;
      const prefix = hookUrl('');
      if (typeof url !== 'string' || !url.startsWith(prefix) || !/^[A-Za-z0-9_-]{32}$/.test(url.slice(prefix.length)))
        throw Error('The saved webhook has changed. Prepare a new Vault name.');
      key = url.slice(prefix.length);
    } else {
      key = randomBytes(24).toString('base64url');
      vault.act({ action: 'add', kind: 'token', name: spec.vaultName, values: { value: hookUrl(key) } },
        { actor: 'agent', session: draft.session, assignmentSetup: spec.setupId });
    }
    item.webhookVaultName = spec.vaultName;
    item.hookHash = createHash('sha256').update(key).digest('hex');
  }
  store.update(state => {
    for (const { spec, item, reconnect } of changes) {
      const assignments = state.agents.find(a => a.id === spec.agent).assignments;
      if (reconnect) Object.assign(assignments.find(a => a.id === item.id), { hookHash: item.hookHash, webhookVaultName: item.webhookVaultName });
      else assignments.push(item);
    }
    state.setupDrafts.find(x => x.session === draft.session && x.code === draft.code).done = true;
  });
}
