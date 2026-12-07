import { createHmac, timingSafeEqual } from 'node:crypto';
import { createConnection } from 'node:net';
import { PUSH_TITLE_MAX, pushShape } from './push-text.mjs';

export const VOICE_APPROVAL_ID = /^[a-f0-9]{32}$/;
const ACTIONS = {
  start_pocket_session: 'Start a Pocket session',
  send_pocket_message: 'Send a Pocket message',
  answer_pocket_question: 'Answer a Pocket question',
  save_memstem_summary: 'Save a MemStem summary',
};

export function voiceApprovalCard(row, now = Date.now()) {
  if (!row || typeof row.id !== 'string' || !VOICE_APPROVAL_ID.test(row.id) || typeof row.action !== 'string' ||
      !Object.hasOwn(ACTIONS, row.action) ||
      !Number.isSafeInteger(row.expires) || row.expires * 1000 <= now || row.expires * 1000 > now + 300_000 ||
      typeof row.full !== 'boolean' || typeof row.chatScoped !== 'boolean') return null;
  const access = row.full ? 'Full access' : 'Review actions';
  const pocket = row.action !== 'save_memstem_summary';
  const summary = row.chatScoped
    ? `30 minutes for this ChatGPT chat. MemStem and Pocket writes. Pocket ${access}.`
    : `One write from ChatGPT.${pocket ? ` Pocket ${access}.` : ''}`;
  const workspace = typeof row.workspace === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(row.workspace) ? row.workspace : null;
  const session = typeof row.session === 'string' && /^[A-Za-z0-9:._-]{1,200}$/.test(row.session) ? row.session : null;
  return { kind: 'voice-write', id: row.id, title: ACTIONS[row.action], summary,
    allowLabel: row.chatScoped ? 'Approve for 30 minutes' : 'Approve once',
    expiresAt: new Date(row.expires * 1000).toISOString(), workspace, session,
    access: row.chatScoped || pocket ? access : null, chatScoped: row.chatScoped };
}

export function approvalSocket(path, request, { timeoutMs = 1500, maxLength = 16384 } = {}) {
  return new Promise((resolve, reject) => {
    const connection = createConnection(path);
    let reply = '';
    const timer = setTimeout(() => connection.destroy(new Error('Approval socket timed out')), timeoutMs);
    connection.setEncoding('utf8');
    connection.once('connect', () => connection.write(JSON.stringify(request) + '\n'));
    connection.on('data', text => {
      reply += text;
      if (reply.length > maxLength) return connection.destroy(new Error('Approval socket response too large'));
      const end = reply.indexOf('\n');
      if (end < 0) return;
      try {
        const message = JSON.parse(reply.slice(0, end));
        if (message.ok !== true) throw new Error('Approval socket refused the request');
        resolve(message.result);
        connection.destroy();
      } catch (error) {
        connection.destroy(error);
      }
    });
    connection.once('error', reject);
    connection.once('close', () => {
      clearTimeout(timer);
      reject(new Error('Approval socket closed'));
    });
  });
}

function signature(secret, generation, card, device, consent, at) {
  // Turning approvals off and back on, retesting, or signing out everywhere invalidates old proofs.
  const material = ['voice-approval', generation, device.endpoint, consent, at,
    card.id, card.title, card.summary, card.allowLabel, card.expiresAt, card.workspace, card.session];
  return createHmac('sha256', secret).update(JSON.stringify(material)).digest('hex');
}

export function voiceApprovalPush(card, device, { secret, generation, consent, compact, maxLength, at, url }) {
  const action = card.workspace ? `${card.title} in ${card.workspace}` : card.title;
  const actionLine = compact && card.access ? `${card.access} | ${action}` : action;
  const scope = compact ? (card.chatScoped ? 'This ChatGPT chat can write to MemStem and Pocket for 30 minutes.' : 'One write from ChatGPT.') : card.summary;
  if (actionLine.length > Math.min(maxLength, PUSH_TITLE_MAX) || scope.length > maxLength) return null;
  const { base, why } = pushShape('ChatGPT approval needed', `${actionLine}. ${scope}`, {
    tag: 'voice-approval:' + card.id, url,
    actions: [{ action: 'deny', title: 'Deny' }, { action: 'allow', title: card.allowLabel }],
    voiceApproval: { id: card.id, at, proof: signature(secret, generation, card, device, consent, at) },
  });
  return why ? null : base;
}

export function matchesVoiceApproval(card, device, { secret, generation, consent, at, proof }) {
  if (!Number.isSafeInteger(at) || typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return false;
  const expected = signature(secret, generation, card, device, consent, at);
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(proof, 'hex'));
}
