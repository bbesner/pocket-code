// Options: pair this browser with a Pocket Code (address + the pbt_ token Pocket shows once), check it, disconnect.
// Connect asks Chrome for that one site first; nothing is stored until Pocket has answered with this token.
import { cleanBase, getPocket, setPocket, clearPocket, call, TOKEN_RE } from './lib/pocket.js';
import { NEVER_KEY, LOOK_KEY, ALL, parseSites, carryLists } from './lib/tabs.js';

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
  if (!TOKEN_RE.test(token)) { say('Paste the token Pocket Code showed when you paired this browser. It starts with pbt_.', 'err'); return $('#pocket-token').focus(); }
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
      : res.reason === 'unpaired' ? 'Pocket Code does not know that token. Pair this browser again and paste the new token.' : res.message, 'err');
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
  show('Disconnected. To stop the token working at all, remove this browser in Pocket Code → Settings → Features → Browser bridge.');
});

chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && 'pocket' in changes) show(...last); });
show();

// ---- Tabs (0.3.0): the tab list permission ----
// The checkbox is Chrome's optional `tabs` permission itself: ticking it asks Chrome, unticking gives it back.
const tabsState = (text, tone = '') => { const s = $('#tabs-state'); s.className = 'line-state' + (tone ? ' ' + tone : ''); s.textContent = text; };
async function showTabs() { $('#tabs-list').checked = await chrome.permissions.contains({ permissions: ['tabs'] }).catch(() => false); }
$('#tabs-list').addEventListener('change', e => {
  const want = e.target.checked;
  // The request must be the first thing the click does.
  const asked = want ? chrome.permissions.request({ permissions: ['tabs'] }) : chrome.permissions.remove({ permissions: ['tabs'] });
  asked.then(async ok => { await showTabs(); tabsState(want ? (ok ? 'Pocket can list your tabs.' : 'Chrome did not allow it.') : 'Pocket can no longer list your tabs.', want && !ok ? 'err' : 'ok'); },
    async err => { await showTabs(); tabsState(String(err?.message || err), 'err'); });
});
chrome.permissions.onAdded.addListener(showTabs);
chrome.permissions.onRemoved.addListener(showTabs);
showTabs();

// ---- The block list and the look-only list (0.4.0: a line is a site or a page) ----
function listBox(key, box, state, save, saved) {
  const say = (text, tone = '') => { const s = $(state); s.className = 'line-state' + (tone ? ' ' + tone : ''); s.textContent = text; };
  carryLists().then(() => chrome.storage.local.get(key)).then(v => { $(box).value = v[key] || ''; });
  $(save).addEventListener('click', async () => {
    const text = $(box).value;
    const { rules, bad } = parseSites(text);
    if (bad.length) return say(`Not a site or a page: ${bad.slice(0, 3).join(', ')}. Write one per line, like secure.chase.com or example.com/billing.`, 'err');
    await chrome.storage.local.set({ [key]: text.trim() });
    say(rules.length ? `Saved. ${saved(rules.length)}` : 'Saved. The list is empty.', 'ok');
  });
  $(box).addEventListener('input', () => say(''));
}
listBox(NEVER_KEY, '#never', '#never-state', '#never-save', n => `Pocket won't use ${n === 1 ? 'that one' : `those ${n}`}.`);
listBox(LOOK_KEY, '#look', '#look-state', '#look-save', n => `Pocket can read ${n === 1 ? 'that one' : `those ${n}`}, and can't click or type there.`);

// ---- All of Chrome and the agent browser (0.4.0) ----
// Both need Chrome's all-sites permission, which stays once given: Chrome can't take it back without taking this
// Pocket's own site with it. So "Turn it off" takes everything back and asks for this Pocket's site again in the same
// click; whatever was lent ends. If Chrome won't ask (the click was used up), Reconnect asks on its own click.
const wideState = (text, tone = '') => { const s = $('#wide-state'); s.className = 'line-state' + (tone ? ' ' + tone : ''); s.textContent = text; };
const holdsAll = () => chrome.permissions.contains({ origins: [ALL] }).catch(() => false);
async function showWide() {
  const all = await holdsAll();
  $('#wide-now').textContent = all ? 'Chrome lets Pocket for Chrome reach all sites. It uses that only inside something you started with a click: all of Chrome, or an agent browser.'
    : 'Not allowed yet. Chrome asks the first time you choose All of Chrome or an agent browser, or allow it here.';
  $('#wide-allow').hidden = all;
  $('#wide-off').hidden = !all;
  const pocket = await getPocket();
  $('#wide-reconnect').hidden = !pocket || await chrome.permissions.contains({ origins: [cleanBase(pocket.base).pattern] }).catch(() => false);
  const inc = await Promise.resolve(chrome.extension?.isAllowedIncognitoAccess?.()).then(Boolean, () => false);
  $('#incognito-now').textContent = inc ? 'Allow in Incognito is on: the agent browser can start.' : 'Allow in Incognito is off, so the agent browser can’t start. Switch it on in Chrome’s settings for this extension.';
  const cmd = (await chrome.commands?.getAll?.().catch(() => []) || []).find(c => c.name === 'take-back');
  $('#shortcut-now').textContent = cmd?.shortcut ? `${cmd.shortcut} takes back everything lent, from any window.` : 'No keyboard shortcut is set for taking everything back.';
}
$('#wide-allow').addEventListener('click', () => {
  chrome.permissions.request({ origins: [ALL] }).then(async ok => { await showWide(); wideState(ok ? 'Allowed.' : 'Chrome did not allow it.', ok ? 'ok' : 'err'); },
    async err => { await showWide(); wideState(String(err?.message || err), 'err'); });
});
const askPocketSite = async () => {
  const pocket = await getPocket();
  return pocket ? chrome.permissions.request({ origins: [cleanBase(pocket.base).pattern] }) : true;
};
$('#wide-off').addEventListener('click', async () => {
  try {
    await chrome.permissions.remove({ origins: [ALL] });
    const ok = await askPocketSite();
    wideState(ok ? 'Turned off. Anything that was lent has ended.' : 'Turned off, and this browser is no longer connected to Pocket. Choose Reconnect.', ok ? 'ok' : 'err');
  } catch (err) {
    wideState('Turned off. Choose Reconnect so this browser can reach your Pocket again.', 'err');
  }
  showWide();
});
$('#wide-reconnect').addEventListener('click', () => {
  askPocketSite().then(async ok => { await showWide(); wideState(ok ? 'Connected again.' : 'Chrome did not allow it.', ok ? 'ok' : 'err'); },
    async err => { await showWide(); wideState(String(err?.message || err), 'err'); });
});
$('#incognito-open').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id }));
$('#shortcut-open').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
chrome.permissions.onAdded.addListener(showWide);
chrome.permissions.onRemoved.addListener(showWide);
showWide();
