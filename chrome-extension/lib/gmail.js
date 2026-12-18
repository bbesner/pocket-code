// Pocket in Gmail (0.7.0, 0.8.0): what the worker and Options share. The buttons themselves are gmail.js, a content script
// Chrome runs in Gmail only after the owner turns this on in Options (the site permission is asked for then, and the
// script is registered then; it is not in the manifest).
// What leaves Gmail: a conversation's id and the address of the mailbox the tab shows. With Stop showing me these (0.8.0),
// also the one sender's address the owner chose. Never a subject or a word of an email. Pocket's inbox watcher reads the
// conversation itself, with the Google access the owner gave it.
// What goes to Gmail's page (0.8.0): which of its conversations are in Pocket and a status word for each. No title, no text.

export const GMAIL_KEY = 'pocketGmail';        // local: true once the owner turned the button on
export const GMAIL_PATTERN = 'https://mail.google.com/*';
export const GMAIL_SCRIPT = 'pocket-gmail';
export const GMAIL_MAX = 20;                   // conversations in one send (ticked rows)
export const THREAD_RE = /^[0-9a-f]{12,20}$/;
export const GMAIL_STATES = ['new', 'open', 'working', 'done']; // where a conversation stands on the owner's Pocket Inbox
const ENTRY_RE = /^[0-9a-f]{12}$/;
const SENDER_RE = /^[a-z0-9_][a-z0-9._+-]{0,63}@[a-z0-9](?:[a-z0-9.-]{0,180}[a-z0-9])?\.[a-z]{2,24}$/i;

// One sender's address as a Gmail filter takes it, or '' when it does not read as a plain address.
export const cleanSender = v => (typeof v === 'string' && v.length <= 254 && SENDER_RE.test(v.trim()) ? v.trim().toLowerCase() : '');

// Pocket's answer about this mailbox's conversations, cut down to what Gmail's page may be told: ids, a status word, the
// entry's id (to open it), the ids on their way, whether Add and Stop showing me these can work, and what the watcher did
// with the last few senders. Anything else Pocket said stays in the worker.
export function cleanStatus(d) {
  const threads = {};
  for (const [id, t] of Object.entries(d?.threads && typeof d.threads === 'object' ? d.threads : {}).slice(0, 2000)) {
    if (THREAD_RE.test(id) && t && GMAIL_STATES.includes(t.state)) threads[id] = { state: t.state, id: ENTRY_RE.test(t.id || '') ? t.id : '' };
  }
  const muted = [].concat(d?.muted || []).filter(r => r && cleanSender(r.from) && typeof r.at === 'string').slice(0, 10)
    .map(r => ({ from: cleanSender(r.from), at: r.at.slice(0, 40), ok: r.ok === true, moved: Number.isInteger(r.moved) && r.moved > 0 ? r.moved : 0, why: typeof r.why === 'string' ? r.why.slice(0, 200) : '' }));
  return { known: true, on: d?.on === true, filter: d?.filter === true, filterLabel: typeof d?.filterLabel === 'string' && d.filterLabel.trim() ? d.filterLabel.trim().slice(0, 60) : 'Pocket Filtered',
    threads, adding: cleanThreads(d?.adding).slice(0, 100), muted };
}

// Pocket's answer to Stop showing me these ({ ok, data } or { ok: false, message }) as what the notice in Gmail says.
export function muteSummary(from, answer) {
  if (!answer?.ok) return { tone: 'err', text: answer?.message || 'Pocket did not take it.', path: '' };
  if (answer.data?.state === 'waiting') return { tone: 'ok', text: `Already asked for. Pocket is making the filter for ${from}.`, path: '' };
  return { tone: 'ok', text: answer.data?.quiet ? `Asked. Mail from ${from} skips your inbox once Inbox Watch next runs; it has not reported lately.` : `Asked. Mail from ${from} skips your inbox within a minute or two.`, path: '' };
}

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
