// The toolbar button's badge and title: Pocket's status at a glance. badgeFor() is pure (unit-tested); paintBadge()
// is the one place that draws it. The rules (README "The toolbar badge"):
//
//   not paired             no badge   "Pocket for Chrome: not connected. Click to connect."
//   a problem              "!"        sign-in needed, no longer paired, bridge off, not answering, busy, refused,
//                                     Chrome access taken away. Red. The title names the problem.
//   paused                 "||"       Pocket's Pause all is on. Grey, because a pause is a fact, not an alarm.
//                                     Paused wins over a number; the title still gives the counts.
//   something needs you    a number   conversations waiting for you + tasks due. Amber, Pocket's "waiting on you".
//                                     Approvals and questions are not added: each one sits in a conversation that is
//                                     already counted as waiting. 100 or more reads "99+".
//   otherwise              no badge   the title says "all quiet", or what is running and new in Inbox.
//   not read yet           no badge   "Pocket: checking…"
//
// A send from the right-click menu flashes its result for about 30 seconds (a tick, or "!" when it was refused),
// then the status comes back. The flash is kept in chrome.storage.session, so it survives the service worker sleeping.
import { problemText } from './pocket.js';
import { missedNote } from './capture.js';

export const FLASH_KEY = 'pocketFlash';
export const FLASH_MS = 30_000;
// Pocket's own colours (public/app.css, dark theme): --err, --dim, --warn, --ok, and the dark ink on them.
export const COLORS = { problem: '#E87568', paused: '#A99E93', attention: '#D9A94E', ok: '#7FB069', ink: '#1A0F09' };

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// What the counts say in words: "2 waiting for you, 1 task due, 3 running, 4 new in Inbox".
export function countWords(data) {
  const c = data?.counts || {}, out = [];
  if (c.waiting > 0) out.push(`${c.waiting} waiting for you`);
  if (data?.tasks?.due > 0) out.push(`${plural(data.tasks.due, 'task')} due`);
  if (c.running > 0) out.push(`${c.running} running`);
  if (data?.inbox?.new > 0) out.push(`${data.inbox.new} new in Inbox`);
  return out.join(', ');
}

// result: undefined (not read yet), null (not paired), or a pocket.js answer.
// flash: { text, title, tone, until } or null. Returns { text, title, color, textColor }.
export function badgeFor(result, { flash = null, now = Date.now() } = {}) {
  const make = (text, title, tone) => ({ text, title, color: COLORS[tone] || COLORS.paused, textColor: COLORS.ink });
  if (flash && flash.until > now && result !== null) return make(String(flash.text || ''), String(flash.title || 'Pocket'), flash.tone);
  if (result === null) return make('', 'Pocket for Chrome: not connected. Click to connect.', 'paused');
  if (result === undefined) return make('', 'Pocket: checking…', 'paused');
  if (!result.ok) return make('!', `Pocket: ${problemText(result.reason)}. ${result.message || ''}`.trim(), 'problem');
  const d = result.data || {}, words = countWords(d);
  if (d.paused) return make('||', `Pocket is paused${words ? `. ${words}` : ''}`, 'paused');
  const n = (d.counts?.waiting > 0 ? d.counts.waiting : 0) + (d.tasks?.due > 0 ? d.tasks.due : 0);
  if (n > 0) return make(n > 99 ? '99+' : String(n), `Pocket: ${words}`, 'attention');
  return make('', `Pocket: ${words || 'all quiet'}`, 'ok');
}

// The flash a right-click send leaves (and a popup send whose page did not all go: the popup closes as Pocket comes
// forward, so the badge is where that is said). res.missed: what of the page did not go (capture.js).
export function sendFlash(res, kind, now = Date.now()) {
  if (!res.ok) return { text: '!', title: `${kind === 'attach' ? 'Not attached' : 'Not added to Pocket'}: ${res.message}`, tone: 'problem', until: now + FLASH_MS };
  const done = { task: 'Added to your Pocket tasks', attach: `Attached to ${res.data?.title || 'your conversation'} in Pocket` }[kind] || 'Start card opened in Pocket';
  const note = missedNote(res.missed);
  return { text: '✓', title: note ? `${done}. ${note}` : done, tone: 'ok', until: now + FLASH_MS };
}

export async function paintBadge(b) {
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ color: b.color }),
    chrome.action.setBadgeTextColor?.({ color: b.textColor }),
    chrome.action.setBadgeText({ text: b.text }),
    chrome.action.setTitle({ title: b.title.slice(0, 300) }),
  ]);
}
