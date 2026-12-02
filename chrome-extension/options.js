// Options: pair this browser with a Pocket Code (address + the pbt_ token Pocket shows once), check it, disconnect.
// Connect asks Chrome for that one site first; nothing is stored until Pocket has answered with this token.
import { cleanBase, getPocket, setPocket, clearPocket, call, TOKEN_RE } from './lib/pocket.js';
import { NEVER_KEY, parseNever } from './lib/tabs.js';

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

// ---- Tabs (0.3.0): the tab list permission, and the never-touch list ----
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

const neverState = (text, tone = '') => { const s = $('#never-state'); s.className = 'line-state' + (tone ? ' ' + tone : ''); s.textContent = text; };
chrome.storage.local.get(NEVER_KEY).then(v => { $('#never').value = v[NEVER_KEY] || ''; });
$('#never-save').addEventListener('click', async () => {
  const text = $('#never').value;
  const { hosts, bad } = parseNever(text);
  if (bad.length) return neverState(`Not a site: ${bad.slice(0, 3).join(', ')}. Write one site per line, like secure.chase.com.`, 'err');
  await chrome.storage.local.set({ [NEVER_KEY]: text.trim() });
  neverState(hosts.length ? `Saved. Pocket won't use ${hosts.length === 1 ? 'that site' : `those ${hosts.length} sites`}.` : 'Saved. The list is empty.', 'ok');
});
$('#never').addEventListener('input', () => neverState(''));
