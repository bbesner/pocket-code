// Options: connect this browser to a Pocket Code (address + the pbt_ token Pocket shows once), check it, disconnect;
// what Pocket controls right now; what Chrome lets the extension do; the blocked sites and the view-only sites.
// Connect asks Chrome for that one site first; nothing is stored until Pocket has answered with this token.
import { cleanBase, getPocket, setPocket, clearPocket, call, TOKEN_RE } from './lib/pocket.js';
import { NEVER_KEY, LOOK_KEY, ATTACH_KEY, ALL, parseSites, carryLists, getAttaches } from './lib/tabs.js';
import { el } from './lib/dom.js';
import { GMAIL_PATTERN } from './lib/gmail.js';

const $ = sel => document.querySelector(sel);
const say = (text, tone = '') => { const s = $('#pocket-state'); s.className = 'line-state' + (tone ? ' ' + tone : ''); s.textContent = text; };
const connected = (base, data) => `Connected to ${base} as "${data.device?.name || 'this browser'}" (Pocket Code ${data.version || 'version unknown'}).`;

let last = ['', '']; // what was last said, kept when the stored pairing changes under the page
async function show(note = '', tone = '') {
  last = [note, tone];
  const pocket = await getPocket();
  $('#pocket-form').hidden = Boolean(pocket);
  $('#pocket-on').hidden = !pocket;
  say(note || (pocket ? `Connected to ${pocket.base}${pocket.name ? ` as "${pocket.name}"` : ''}.` : 'Not connected.'), note ? tone : pocket ? 'ok' : '');
}

$('#pocket-form').addEventListener('submit', async e => {
  e.preventDefault();
  let target;
  try { target = cleanBase($('#pocket-url').value); } catch (err) { say(err.message, 'err'); return $('#pocket-url').focus(); }
  const token = $('#pocket-token').value.trim();
  if (!TOKEN_RE.test(token)) { say('Paste the token Pocket Code showed when you connected this browser. It starts with pbt_.', 'err'); return $('#pocket-token').focus(); }
  // The permission request must be the first await in the click, or Chrome drops the gesture and refuses to ask.
  let granted = false;
  try { granted = await chrome.permissions.request({ origins: [target.pattern] }); } catch (err) { return say('Chrome could not ask for permission: ' + (err.message || err), 'err'); }
  if (!granted) return say(`Chrome did not allow access to ${target.base}, so nothing was saved.`, 'err');
  say('Checking…');
  $('#pocket-connect').disabled = true;
  const res = await call({ base: target.base, token }, '/api/bridge/status');
  $('#pocket-connect').disabled = false;
  if (!res.ok) {
    // Nothing was paired, so the site's access goes back too. Chrome asks again on the next try.
    await chrome.permissions.remove({ origins: [target.pattern] }).catch(() => {});
    return say(res.reason === 'signin' ? `Open ${target.base} in this browser and sign in first, then choose Connect again.`
      : res.reason === 'unpaired' ? 'Pocket Code does not know that token. Connect this browser again in Pocket and paste the new token.' : res.message, 'err');
  }
  await setPocket({ base: target.base, token, name: res.data.device?.name || '' });
  $('#pocket-token').value = '';
  show(connected(target.base, res.data), 'ok');
});

$('#pocket-test').addEventListener('click', async () => {
  say('Checking…');
  const pocket = await getPocket();
  if (!pocket) return show();
  const res = await call(pocket, '/api/bridge/status');
  show(res.ok ? connected(pocket.base, res.data) : res.message, res.ok ? 'ok' : 'err');
});

$('#pocket-disconnect').addEventListener('click', async () => {
  const pocket = await getPocket();
  await clearPocket();
  // Give the site's access back.
  if (pocket) await chrome.permissions.remove({ origins: [cleanBase(pocket.base).pattern] }).catch(() => {});
  $('#pocket-url').value = pocket?.base || '';
  show('Disconnected. To stop the token working at all, disconnect this browser in Pocket Code → Settings → Features → Connected browsers.');
});

chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && 'pocket' in changes) show(...last); });
show();

// ---- What Chrome lets Pocket do: one row each, what it is now and the one button that changes it ----
const mayState = (text, tone = '') => { const s = $('#may-state'); s.className = 'line-state' + (tone ? ' ' + tone : ''); s.textContent = text; };
const now = (sel, text, on) => { const n = $(sel); n.textContent = text; n.className = 'now' + (on ? ' ok' : ''); };

// The tab list (0.3.0) is Chrome's optional `tabs` permission itself: Allow asks Chrome, Turn off gives it back.
async function showTabs() {
  const on = await chrome.permissions.contains({ permissions: ['tabs'] }).catch(() => false);
  now('#tabs-now', on ? 'Allowed' : 'Not allowed', on);
  $('#tabs-allow').hidden = on; $('#tabs-off').hidden = !on;
}
// The request must be the first thing the click does.
$('#tabs-allow').addEventListener('click', () => {
  chrome.permissions.request({ permissions: ['tabs'] }).then(async ok => { await showTabs(); mayState(ok ? 'Pocket can list your tabs.' : 'Chrome did not allow it.', ok ? 'ok' : 'err'); },
    async err => { await showTabs(); mayState(String(err?.message || err), 'err'); });
});
$('#tabs-off').addEventListener('click', () => {
  chrome.permissions.remove({ permissions: ['tabs'] }).then(async () => { await showTabs(); mayState('Pocket can no longer list your tabs.', 'ok'); },
    async err => { await showTabs(); mayState(String(err?.message || err), 'err'); });
});
chrome.permissions.onAdded.addListener(showTabs);
chrome.permissions.onRemoved.addListener(showTabs);
showTabs();

// ---- Blocked sites and view-only sites (0.4.0: a line is a site or a page) ----
function listBox(key, box, state, save, saved) {
  const say = (text, tone = '') => { const s = $(state); s.className = 'line-state' + (tone ? ' ' + tone : ''); s.textContent = text; };
  carryLists().then(() => chrome.storage.local.get(key)).then(v => { $(box).value = v[key] || ''; });
  $(save).addEventListener('click', async () => {
    const text = $(box).value;
    const { rules, bad } = parseSites(text);
    if (bad.length) return say(`Not a site or a page: ${bad.slice(0, 3).join(', ')}. Write one per line, like chase.com or example.com/billing.`, 'err');
    await chrome.storage.local.set({ [key]: text.trim() });
    say(rules.length ? `Saved. ${saved(rules.length)}` : 'Saved. The list is empty.', 'ok');
  });
  $(box).addEventListener('input', () => say(''));
}
listBox(NEVER_KEY, '#never', '#never-state', '#never-save', n => `Pocket won't use ${n === 1 ? 'that one' : `those ${n}`}.`);
listBox(LOOK_KEY, '#look', '#look-state', '#look-save', n => `Pocket can read ${n === 1 ? 'that one' : `those ${n}`}, and can't click or type there.`);

// ---- All of Chrome and the agent browser (0.4.0) ----
// Both need Chrome's all-sites permission, which stays once given: Chrome can't take it back without taking this
// Pocket's own site with it. So "Turn off" takes everything back and asks for this Pocket's site again in the same
// click; whatever was lent ends. If Chrome won't ask (the click was used up), Reconnect asks on its own click.
const holdsAll = () => chrome.permissions.contains({ origins: [ALL] }).catch(() => false);
async function showWide() {
  const all = await holdsAll();
  now('#wide-now', all ? 'Allowed' : 'Not allowed', all);
  $('#wide-allow').hidden = all;
  $('#wide-off').hidden = !all;
  const pocket = await getPocket();
  $('#wide-reconnect').hidden = !pocket || await chrome.permissions.contains({ origins: [cleanBase(pocket.base).pattern] }).catch(() => false);
  const inc = await Promise.resolve(chrome.extension?.isAllowedIncognitoAccess?.()).then(Boolean, () => false);
  now('#incognito-now', inc ? 'On' : 'Off', inc);
  const cmds = await chrome.commands?.getAll?.().catch(() => []) || [];
  for (const [name, sel] of [['take-back', '#shortcut-now'], ['attach-screenshot', '#shot-now'], ['add-to-inbox', '#send-now']]) {
    const cmd = cmds.find(c => c.name === name);
    now(sel, cmd?.shortcut || 'Not set', Boolean(cmd?.shortcut));
  }
}
$('#wide-allow').addEventListener('click', () => {
  chrome.permissions.request({ origins: [ALL] }).then(async ok => { await showWide(); mayState(ok ? 'Allowed. Pocket controls nothing until you give control from the Pocket button.' : 'Chrome did not allow it.', ok ? 'ok' : 'err'); },
    async err => { await showWide(); mayState(String(err?.message || err), 'err'); });
});
const askPocketSite = async () => {
  const pocket = await getPocket();
  return pocket ? chrome.permissions.request({ origins: [cleanBase(pocket.base).pattern] }) : true;
};
$('#wide-off').addEventListener('click', async () => {
  try {
    await chrome.permissions.remove({ origins: [ALL] });
    const ok = await askPocketSite();
    mayState(ok ? 'Turned off. Pocket controls nothing now.' : 'Turned off, and this browser is no longer connected to Pocket. Choose Reconnect.', ok ? 'ok' : 'err');
  } catch (err) {
    mayState('Turned off. Choose Reconnect so this browser can reach your Pocket again.', 'err');
  }
  showWide();
});
$('#wide-reconnect').addEventListener('click', () => {
  askPocketSite().then(async ok => { await showWide(); mayState(ok ? 'Connected again.' : 'Chrome did not allow it.', ok ? 'ok' : 'err'); },
    async err => { await showWide(); mayState(String(err?.message || err), 'err'); });
});
$('#incognito-open').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id }));
for (const sel of ['#shortcut-open', '#shot-open', '#send-open']) $(sel).addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
chrome.permissions.onAdded.addListener(showWide);
chrome.permissions.onRemoved.addListener(showWide);
window.addEventListener('focus', showWide); // back from Chrome's own settings page: Allow in Incognito or the shortcut may have changed
showWide();

// ---- Pocket in Gmail (0.7.0, 0.8.0): the worker keeps the state; this page asks Chrome for Gmail's site in the click ----
const gmailSay = (text, tone = '') => { const s = $('#gmail-state'); s.className = 'line-state' + (tone ? ' ' + tone : ''); s.textContent = text; };
const gmailAsk = type => chrome.runtime.sendMessage({ type }).then(r => { if (!r?.ok) throw new Error(r?.error || 'The extension did not answer.'); return r.value; });
async function showGmail() {
  const st = await gmailAsk('gmailState').catch(() => null);
  now('#gmail-now', !st ? 'Unknown' : st.on ? 'On' : st.blocked ? 'On your blocked sites' : 'Off', Boolean(st?.on));
  $('#gmail-on').hidden = !st || st.on || st.blocked;
  $('#gmail-off').hidden = !st?.on;
  const b = st?.block, until = b?.on && b.pausedUntil ? new Date(b.pausedUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  now('#block-now', !st ? 'Unknown' : b?.on ? (until ? `Paused until ${until}` : 'On') : st.blocked ? 'On your blocked sites' : 'Off', Boolean(b?.on) && !until);
  $('#block-on').hidden = !st || Boolean(b?.on) || st.blocked;
  $('#block-off').hidden = !b?.on;
  const t = st?.track, away = t?.on && (t.pocket === 'off' || t.pocket === 'no_address');
  now('#track-now', !st ? 'Unknown' : t?.on ? (away ? 'Off in Pocket' : 'On') : st.blocked ? 'On your blocked sites' : 'Off', Boolean(t?.on) && !away);
  $('#track-on').hidden = !st || Boolean(t?.on) || st.blocked;
  $('#track-off').hidden = !t?.on;
  return st;
}
// The request must be the first thing the click does.
$('#gmail-on').addEventListener('click', () => {
  chrome.permissions.request({ origins: [GMAIL_PATTERN] }).then(async ok => {
    if (!ok) { await showGmail(); return gmailSay('Chrome did not allow it, so nothing changed.', 'err'); }
    const st = await gmailAsk('gmailOn');
    await showGmail();
    gmailSay(st.connected ? 'On. Pocket is in Gmail now, in tabs you have open too.' : 'On. Connect this browser to your Pocket above, and it will work in Gmail.', 'ok');
  }).catch(async err => { await showGmail(); gmailSay(String(err?.message || err), 'err'); });
});
$('#gmail-off').addEventListener('click', () => {
  gmailAsk('gmailOff').then(async () => { await showGmail(); gmailSay('Turned off. Pocket is gone from Gmail.', 'ok'); },
    async err => { await showGmail(); gmailSay(String(err?.message || err), 'err'); });
});
// 0.10.0: Track emails I send: Gmail's site and Chrome's notifications are asked for in the click.
const TRACK_AWAY = { off: 'On here. Tracking is turned off in Pocket: turn on Track emails I send in Pocket\u2019s Settings, under Features.', no_address: 'On here. Pocket has no address for the tracking pictures yet: set one in Pocket\u2019s Settings, under Features.' };
$('#track-on').addEventListener('click', () => {
  chrome.permissions.request({ origins: [GMAIL_PATTERN], permissions: ['notifications'] }).then(async ok => {
    if (!ok) { await showGmail(); return gmailSay('Chrome did not allow it, so nothing changed.', 'err'); }
    const st = await gmailAsk('gmailTrackOn');
    await showGmail();
    const away = TRACK_AWAY[st?.track?.pocket];
    gmailSay(away || (st?.connected ? 'On. Emails you send from Gmail in this browser are tracked from now on.' : 'On. Connect this browser to your Pocket above, and emails you send from Gmail will be tracked.'), away ? '' : 'ok');
  }).catch(async err => { await showGmail(); gmailSay(String(err?.message || err), 'err'); });
});
$('#track-off').addEventListener('click', () => {
  gmailAsk('gmailTrackOff').then(async () => { await showGmail(); gmailSay('Turned off. Emails you send from now on carry no tracking picture. Ones you already sent are still counted in Pocket.', 'ok'); },
    async err => { await showGmail(); gmailSay(String(err?.message || err), 'err'); });
});
// 0.9.0: Block email trackers, the same way: Gmail's site is asked for in the click.
$('#block-on').addEventListener('click', () => {
  chrome.permissions.request({ origins: [GMAIL_PATTERN] }).then(async ok => {
    if (!ok) { await showGmail(); return gmailSay('Chrome did not allow it, so nothing changed.', 'err'); }
    await gmailAsk('gmailBlockOn');
    await showGmail();
    gmailSay('On. Email trackers are stopped in Gmail now, in tabs you have open too.', 'ok');
  }).catch(async err => { await showGmail(); gmailSay(String(err?.message || err), 'err'); });
});
$('#block-off').addEventListener('click', () => {
  gmailAsk('gmailBlockOff').then(async () => { await showGmail(); gmailSay('Turned off. Every picture in an email loads as it comes.', 'ok'); },
    async err => { await showGmail(); gmailSay(String(err?.message || err), 'err'); });
});
chrome.permissions.onAdded.addListener(() => showGmail());
chrome.permissions.onRemoved.addListener(() => showGmail());
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && (NEVER_KEY in changes || 'pocket' in changes)) showGmail(); });
window.addEventListener('focus', () => showGmail()); // a pause started or ended in Gmail meanwhile
showGmail();

// ---- Under Pocket's control now: everything in this Chrome, with the way to end each ----
const whenOf = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
async function showLent() {
  const all = Object.values(await getAttaches()).sort((a, b) => a.since - b.since);
  $('#lent-none').hidden = all.length > 0;
  $('#lent-list').hidden = !all.length;
  $('#lent-acts').hidden = all.length < 2;
  $('#lent-list').replaceChildren(...all.map(a => {
    const what = a.mode === 'chrome' ? 'All of Chrome' : a.mode === 'agent' ? 'Agent browser' : `A tab on ${a.site || 'a site'}`;
    return el('li', {},
      el('span', { class: 'what' }, el('span', { class: 't' }, what), el('span', { class: 'd' }, `${a.conversation || 'A conversation'} · since ${whenOf(a.since)}${a.mode === 'agent' ? ' · taking back control closes its window' : ''}`)),
      el('span', { class: 'ctl' }, el('button', { class: 'chip', type: 'button', 'aria-label': `Take back control: ${what}`,
        onclick: async e => { e.currentTarget.disabled = true; await chrome.runtime.sendMessage({ type: 'takeBack', attachId: a.id }).catch(() => {}); showLent(); } }, 'Take back control')));
  }));
}
$('#lent-all').addEventListener('click', async e => {
  const btn = e.currentTarget;   // null once the handler has awaited
  btn.disabled = true;
  await chrome.runtime.sendMessage({ type: 'takeAll' }).catch(() => {});
  btn.disabled = false;
  showLent();
});
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && ATTACH_KEY in changes) showLent(); });
showLent();
