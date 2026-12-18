// Add to Pocket Inbox in Gmail (0.7.0): what the worker and Options share. The button itself is gmail.js, a content script
// Chrome runs in Gmail only after the owner turns this on in Options (the site permission is asked for then, and the
// script is registered then; it is not in the manifest).
// What leaves Gmail: a conversation's id and the address of the mailbox the tab shows. Never a subject, a sender or a
// word of an email. Pocket's inbox watcher reads the conversation itself, with the Google access the owner gave it.

export const GMAIL_KEY = 'pocketGmail';        // local: true once the owner turned the button on
export const GMAIL_PATTERN = 'https://mail.google.com/*';
export const GMAIL_SCRIPT = 'pocket-gmail';
export const GMAIL_MAX = 20;                   // conversations in one send (ticked rows)
export const THREAD_RE = /^[0-9a-f]{12,20}$/;

// The conversation ids a send carries: hex ids only, each once, in the order given.
export const cleanThreads = list => [...new Set([].concat(list || []).filter(t => typeof t === 'string' && THREAD_RE.test(t)))];

// The mailbox address the Gmail tab named, or '' when it named none that reads as an address.
export const cleanAccount = v => (typeof v === 'string' && /^[^\s@<>"]{1,64}@[^\s@<>"]{1,180}\.[a-z]{2,24}$/i.test(v.trim()) ? v.trim().toLowerCase() : '');

// Is this sender Gmail's own page, top frame? The worker takes gmailSend from nothing else.
export function fromGmail(sender) {
  if (!sender?.tab || sender.frameId !== 0) return false;
  try { const u = new URL(sender.url || ''); return u.protocol === 'https:' && u.hostname === 'mail.google.com'; } catch { return false; }
}

// One send's answers ({ ok, data } or { ok: false, message } per conversation, in order) as what the notice in Gmail
// says: { tone: 'ok' | 'err', text, path (a place in Pocket to open, or ''), sent: [ids that reached Pocket] }.
export function gmailSummary(threads, answers) {
  const n = threads.length, got = answers.map((a, i) => ({ id: threads[i], a }));
  const good = got.filter(x => x.a?.ok), bad = got.find(x => !x.a?.ok);
  const state = s => good.filter(x => x.a.data?.state === s);
  const requested = state('requested'), listed = state('listed'), waiting = state('waiting');
  const sent = good.map(x => x.id);
  const many = k => `${k} conversation${k === 1 ? '' : 's'}`;
  if (!good.length) return { tone: 'err', text: bad?.a?.message || 'Pocket did not take it.', path: '', sent };
  if (bad) return { tone: 'err', text: `Added ${good.length} of ${n}. ${bad.a.message || 'Pocket did not take the rest.'}`, path: '/#/inbox', sent };
  const quiet = requested.some(x => x.a.data?.quiet);
  const when = quiet ? n === 1 ? 'Inbox Watch has not reported lately, so it shows there when it next runs.' : 'Inbox Watch has not reported lately, so they show there when it next runs.' : n === 1 ? 'It shows there within a minute or two.' : 'They show there within a minute or two.';
  if (n === 1) {
    if (listed.length) return { tone: 'ok', text: 'Already in your Pocket Inbox.', path: pathOf(listed[0].a.data?.entry?.path), sent };
    if (waiting.length) return { tone: 'ok', text: 'Already asked for. Pocket is adding it.', path: '/#/inbox', sent };
    return { tone: 'ok', text: `Adding to your Pocket Inbox. ${when}`, path: '/#/inbox', sent };
  }
  if (!requested.length) return { tone: 'ok', text: listed.length === n ? `All ${n} are already in your Pocket Inbox.` : `All ${n} were added already.`, path: '/#/inbox', sent };
  const rest = n - requested.length;
  return { tone: 'ok', text: `Adding ${many(requested.length)} to your Pocket Inbox.${rest ? ` ${rest === 1 ? '1 was' : `${rest} were`} there already.` : ''} ${when}`, path: '/#/inbox', sent };
}
const pathOf = p => (typeof p === 'string' && /^\/#\/inbox(\/[0-9a-f]{12})?$/.test(p) ? p : '/#/inbox');
