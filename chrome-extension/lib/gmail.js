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

// ---- Block email trackers (0.9.0) ----
// Gmail loads an email's pictures through Google's image proxy, at an address that ends with "#" and the sender's own
// address. While this is on, Chrome is told not to ask for any such picture in a Gmail tab where gmail-block.js is
// running, and then to let through, one address at a time, each picture that script found to be an ordinary one
// (gmail-trackers.js says which). The rules are session rules: they are gone when Chrome closes or the extension is
// updated, and they name the tabs, so a Gmail tab without the script keeps loading its pictures as before.
// Nothing about this leaves the browser: no address, no count, nothing goes to Pocket. Links are not touched.
export const BLOCK_KEY = 'pocketGmailBlock';          // local: true once the owner turned the blocker on
export const BLOCK_SCRIPT = 'pocket-gmail-block';
export const BLOCK_FILES = ['gmail-trackers.js', 'gmail-block.js'];
export const BLOCK_STATE = 'pocketGmailBlockState';   // session: { tabs: [tab ids], pausedUntil }
export const BLOCK_RESUME = 'pocket-gmail-block-resume';
export const BLOCK_PAUSES = [0, 10, 60];              // minutes the owner can pause it for (0 ends a pause)
export const ALLOW_BASE = 1000;                       // rule ids from here up let one picture through
export const ANYWAY_BASE = 1_000_000_000;             // and from here up, one the owner asked for (Unblock this email)
export const ALLOW_MAX = 4000, ALLOW_KEEP = 3000;     // Chrome takes 5000 session rules; the oldest go first
export const ANYWAY_MAX = 500, ANYWAY_KEEP = 400;
export const ALLOW_BATCH = 200, ALLOW_LEN = 6000;

// The rules that stop the proxy's pictures in the given Gmail tabs. The same two shapes gmail-trackers.js reads
// (proxied()): Google's mail proxy by its host and path, and any Google-hosted picture that carries "#http…".
export function blockRules(tabIds) {
  const tabs = [...new Set([].concat(tabIds || []).filter(Number.isInteger))];
  if (!tabs.length) return [];
  const rule = (id, regexFilter) => ({ id, priority: 1, action: { type: 'block' },
    condition: { regexFilter, isUrlFilterCaseSensitive: false, resourceTypes: ['image'], initiatorDomains: ['mail.google.com'], tabIds: tabs } });
  return [rule(1, '^https://ci[0-9]+\\.googleusercontent\\.com/(meips|proxy)/'), rule(2, '^https://[a-z0-9.-]+\\.googleusercontent\\.com/[^#]*#https?:')];
}
// The rule that lets one picture through, by its whole address.
export const allowRule = (id, url) => ({ id, priority: 2, action: { type: 'allow' }, condition: { urlFilter: '|' + url + '|', isUrlFilterCaseSensitive: true, resourceTypes: ['image'] } });
export const allowedUrl = rule => { const f = rule?.condition?.urlFilter; return rule?.action?.type === 'allow' && typeof f === 'string' && f.length > 2 ? f.slice(1, -1) : ''; };
// The addresses Gmail's page asked to let through, cut down to ones that can only be a Google-hosted picture: the page
// cannot use this to make a rule about any other site.
export function cleanProxied(urls) {
  const out = [];
  for (const v of [].concat(urls || []).slice(0, ALLOW_BATCH)) {
    if (typeof v !== 'string' || v.length > ALLOW_LEN || !/^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\/[\x21-\x7e]*$/i.test(v)) continue;
    if (!out.includes(v)) out.push(v);
  }
  return out;
}
// What to do with the let-through rules when `urls` are asked for and `have` are the session rules now:
// { add: [rule], remove: [id] }. An address that has a rule already gets no second one; past ALLOW_MAX the oldest go.
// `anyway`: these are pictures the owner asked for after they were stopped. Their rules are numbered apart, so that
// the worker can take them away when a Gmail page is next loaded: what was a tracker is one again then.
export function planAllow(have, urls, { anyway = false } = {}) {
  const base = anyway ? ANYWAY_BASE : ALLOW_BASE, top = anyway ? Infinity : ANYWAY_BASE;
  const max = anyway ? ANYWAY_MAX : ALLOW_MAX, keep = anyway ? ANYWAY_KEEP : ALLOW_KEEP;
  const mine = [].concat(have || []).filter(r => r.id >= base && r.id < top).sort((a, b) => a.id - b.id);
  const known = new Set(mine.map(allowedUrl));
  let next = mine.length ? mine[mine.length - 1].id + 1 : base;
  const add = [];
  for (const url of urls) if (!known.has(url)) { known.add(url); add.push(allowRule(next++, url)); }
  const over = mine.length + add.length - max;
  const remove = over > 0 ? mine.slice(0, Math.min(mine.length, mine.length + add.length - keep)).map(r => r.id) : [];
  return { add, remove };
}
export const cleanPause = v => (BLOCK_PAUSES.includes(v) ? v : 0);

// ---- Track emails I send (0.10.0) ----
// The owner's own email, sent from Gmail in this browser, carries a tracking picture addressed to their Pocket. What goes
// to Pocket for a tracked email: its token, the mailbox, the subject and the recipients. Never the text of the email.
export const TRACK_KEY = 'pocketGmailTrack';           // local: true once the owner turned tracking on in this browser
export const TRACK_SCRIPT = 'pocket-gmail-track';
export const TRACK_FILES = ['gmail-track.js'];
export const TRACK_QUEUE = 'pocketGmailTrackQueue';    // local: sends Pocket has not been told about yet
export const TRACK_SEQ = 'pocketGmailTrackSeq';        // local: the newest open this browser has shown a notification for
export const TRACK_RULE = 4900;                        // dynamic rule: Gmail's own page never asks Pocket for a tracking picture
export const TRACK_QUEUE_MAX = 50, TRACK_QUEUE_AGE = 3 * 24 * 60 * 60_000;
export const TRACK_NOTE_GAP = 10 * 60_000;             // the same email opened again: one notification in this long
export const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
export const cleanToken = v => (typeof v === 'string' && TOKEN_RE.test(v) ? v : '');
export const cleanTokens = list => [...new Set([].concat(list || []).map(cleanToken).filter(Boolean))].slice(0, 50);
const oneLine = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
export const cleanSubject = v => oneLine(v, 200);
// Recipients as the page read them: [{ name, address }], an address once, at most 20.
export function cleanRecipients(list) {
  const out = [], seen = new Set();
  for (const r of [].concat(list || [])) {
    const address = cleanSender(r?.address);
    if (!address || seen.has(address)) continue;
    seen.add(address);
    const name = oneLine(r?.name, 80);
    out.push({ name: name && name.toLowerCase() !== address ? name : '', address });
    if (out.length >= 20) break;
  }
  return out;
}
// Where the tracking pictures live: "https://host[:port]", or '' for anything else.
export function cleanTrackBase(v) {
  try {
    const u = new URL(String(v || ''));
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    return (u.protocol === 'https:' || (u.protocol === 'http:' && local)) && (u.pathname === '/' || u.pathname === '') && !u.search && !u.hash && !u.username ? u.origin : '';
  } catch { return ''; }
}
// Gmail's own page (the message being written, a sent email before Google's proxy has it) must not ask Pocket for a
// tracking picture: that would count as an open by the owner.
export function trackRule(base) {
  const u = new URL(base);
  return { id: TRACK_RULE, priority: 1, action: { type: 'block' }, condition: { urlFilter: `|${u.origin}/o/`, initiatorDomains: ['mail.google.com'], resourceTypes: ['image'] } };
}
// One open, as the notification says it: { title, message, context }.
export function openWords(e) {
  const who = oneLine(e?.to, 80) || 'Someone', more = Number.isInteger(e?.more) && e.more > 0 ? e.more : 0, n = Number.isInteger(e?.n) && e.n > 0 ? e.n : 1;
  const subject = cleanSubject(e?.subject) || '(no subject)';
  return {
    title: more ? `${who} or ${more === 1 ? '1 other' : more + ' others'} opened your email` : `${who} opened your email`,
    message: subject,
    context: n > 1 ? `Opened ${n} times` : 'First open',
  };
}
// Where a click on that notification goes in Gmail: the conversation when Pocket knows it, or else a search of Sent.
export function openTarget(e) {
  const account = cleanAccount(e?.mailbox), who = account ? '?authuser=' + encodeURIComponent(account) : '';
  const base = 'https://mail.google.com/mail/u/0/' + who;
  if (typeof e?.thread === 'string' && THREAD_RE.test(e.thread)) return `${base}#all/${e.thread}`;
  const subject = cleanSubject(e?.subject);
  return `${base}#search/${encodeURIComponent('in:sent' + (subject ? ` subject:"${subject.replace(/"/g, '')}"` : ''))}`;
}
// What Pocket said of this mailbox's tracked emails, as the page may use it: { on, base, threads: { id: { opens, last } } }.
export function cleanTrackStatus(d) {
  const base = cleanTrackBase(d?.base);
  if (d?.on !== true || !base) return { on: false, why: d?.why === 'no_address' ? 'no_address' : 'off', base: '', threads: {} };
  const threads = {};
  for (const [id, t] of Object.entries(d.threads && typeof d.threads === 'object' ? d.threads : {}).slice(0, 500)) {
    if (!THREAD_RE.test(id) || !t || typeof t !== 'object') continue;
    const last = typeof t.last === 'string' && !Number.isNaN(Date.parse(t.last)) ? t.last : '';
    threads[id] = { opens: Number.isInteger(t.opens) && t.opens > 0 ? t.opens : 0, last };
  }
  return { on: true, why: '', base, threads };
}
