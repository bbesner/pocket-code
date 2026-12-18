// Per-tab attach (Pocket for Chrome 0.3.0; docs/plans/browser-bridge.md, "Slice C"): the owner lends one tab to one
// conversation in Pocket. Chrome's own prompt for that tab's site is the grant: the extension asks for
// https://<host>/* (an optional host permission) when the owner clicks Let it use this tab in the popup, and gives it
// back when the tab is taken back, closed, goes to another site, or Pocket ends it.
//
// 0.4.0 (Slice D): the owner can also lend all of Chrome, or have the extension open a private window for the
// conversation (the agent browser). Those two "wide" attaches need Chrome's all-sites permission, which stays granted
// once given (giving it back would take the permission for the paired Pocket's own site with it: Chrome removes every
// site permission the removed one covers). What limits them is this extension: nothing runs outside an attach the owner
// started with a click, the block list, and the look-only list.
//
// This file holds the rules (which sites are never used), what is kept (the attaches, in chrome.storage.local so they
// survive the service worker sleeping; asks and notes in chrome.storage.session, memory only), and the functions that run
// inside the page to read it and click or type in it. Those functions are sent to the page by chrome.scripting, so each
// one uses nothing outside itself. The pure parts are unit-tested under Node (test/chrome-extension.test.mjs).

export const ATTACH_KEY = 'pocketAttaches';   // local: { [attachId]: { id, mode, tabId, windowId, site, pattern, session, conversation, since, boot, opened, held? } }
// 0.5.1: held, given in Pocket's New conversation box. Nothing controls it until that conversation's first message is sent.
export const HELD_NOTE = 'Control starts when you send the first message of that conversation in Pocket.';
export const NEVER_KEY = 'pocketNever';       // local: the owner's block list, one site or page per line as typed
export const LOOK_KEY = 'pocketLook';         // local: the look-only list (read, never click or type), same form
export const LISTS_KEY = 'pocketListsV';      // local: 2 once a block list from before 0.4.0 was carried over (whole sites)
export const ALL = '<all_urls>';              // Chrome's all-sites permission, for a wide attach
export const ASKS_KEY = 'pocketAsks';         // session: { [requestId]: { id, kind, session, conversation, tabId, site, title, at } }
export const MOVED_KEY = 'pocketMoved';       // session: { [tabId]: { site, conversation, at } } a tab that left its site
export const ALLOWING_KEY = 'pocketAllowing'; // session: the click waiting on Chrome's prompt (the popup may close under it)
export const TAB_NOTE_KEY = 'pocketTabNote';  // session: { tabId, text, tone } what the last allow said, for the popup
export const GRANTS_KEY = 'pocketGrants';     // local: { [pattern]: at } site permissions asked for to lend a tab, until given back
export const BOOT_KEY = 'pocketBoot';         // session: this browser session's id; an attach from an earlier session is void
export const READ_MAX = 60_000;               // characters of page text a read returns
export const CONTROLS_MAX = 400;

// The sign-in pages in front of a Pocket (Cloudflare Access) are never used, whatever the list says.
const ACCESS_RE = /(^|\.)cloudflareaccess\.com$/;

// ---- pure ----

export function hostOf(url) {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase() : ''; } catch { return ''; }
}

// The permission pattern for a page's site: https://host/* (or http:// for a page on this computer). Chrome's patterns
// carry no port, so one pattern covers every port on the host. '' for a page that is not http(s).
export function sitePattern(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return `https://${u.hostname}/*`;
    if (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)) return `http://${u.hostname}/*`;
  } catch {}
  return '';
}

const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

// A list of sites and pages as typed in Options (the block list, the look-only list): one per line, blank lines and "#"
// notes ignored. "bank.com" is that site and every subdomain ("*.bank.com", how that was written until 0.4.0, still
// reads and means the same); "bank.com/transfers" is that page and everything under it, there and on the subdomains
// (an address pasted whole works: its scheme, port, query and anything after "#" are dropped).
// Answers { rules, bad }: rules in lower case as "[*.]host[/path]", bad the lines that are not a site.
export function parseSites(text) {
  const rules = [], bad = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim().toLowerCase();
    if (!line) continue;
    const wild = line.startsWith('*.');
    const rest = wild ? line.slice(2) : line;
    let u = null;
    try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(rest) ? rest : 'https://' + rest); } catch {}
    if (!u || !/^https?:$/.test(u.protocol) || !HOST_RE.test(u.hostname)) { bad.push(raw.trim()); continue; }
    rules.push((wild ? '*.' : '') + u.hostname + u.pathname.replace(/\/+$/, ''));
  }
  return { rules: [...new Set(rules)], bad };
}

// A list Chrome could not give us counts as every site: nothing is read, attached or clicked on the strength of a list
// that was not read. parseSites never yields this rule.
export const EVERY_SITE = '*';
// Is the page at `url` on the list? Host and path compare in lower case, so a rule never matches less than it reads.
export function onSiteList(url, rules) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  const h = u.hostname.toLowerCase(), p = u.pathname.toLowerCase();
  return (rules || []).some(rule => {
    if (rule === EVERY_SITE) return true;
    const body = rule.startsWith('*.') ? rule.slice(2) : rule, cut = body.indexOf('/');
    const host = cut < 0 ? body : body.slice(0, cut), path = cut < 0 ? '' : body.slice(cut);
    // A name covers its subdomains, at a dot only: "bank.com" is online.bank.com and never notbank.com.
    if (h !== host && !h.endsWith('.' + host)) return false;
    return !path || p === path || p.startsWith(path + '/');
  });
}

// Before 0.4.0 a line was a whole site whatever was typed after the host. The same text read by parseSites would block
// only the page, so a list saved by an older version is rewritten once as whole sites.
export function sitesOnly(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw.replace(/#.*$/, '').trim().toLowerCase();
    if (!line) continue;
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(line)) { try { line = new URL(line).hostname; } catch { continue; } }
    line = line.replace(/\/.*$/, '').replace(/:\d+$/, '');
    if (HOST_RE.test(line.startsWith('*.') ? line.slice(2) : line)) out.push(line);
  }
  return [...new Set(out)].join('\n');
}

// Why a page can't be lent, or null when it can: 'page' (not a web page), 'own' (Pocket's own site or its sign-in page),
// 'never' (on the owner's block list). `wide`: any http or https page counts as a web page (a single lent tab needs a
// site Chrome can be asked for: https, or http on this computer). `own`: more host names of the paired Pocket.
export function blockedFor(url, { pocketBase = '', never = [], own = [], wide = false } = {}) {
  const host = hostOf(url);
  if (!host || !(wide || sitePattern(url))) return 'page';
  if (pocketBase && host === hostOf(pocketBase)) return 'own';
  if ((own || []).includes(host)) return 'own';
  if (ACCESS_RE.test(host)) return 'own';
  if (onSiteList(url, never)) return 'never';
  return null;
}

// The words the popup and the picker use for a block.
export const BLOCK_WORDS = {
  page: 'Pocket can only control web pages.',
  own: 'Pocket can’t use its own site or its sign-in page, so no conversation can click Allow on its own approval card.',
  never: 'This page is one of your blocked sites, which you can change in Options.',
};
export const LOOK_WORDS = 'This page is one of your view-only sites: Pocket can read it, and can’t click or type in it.';
export const INCOGNITO_WORDS = 'The agent browser is a private window, and Chrome has not let Pocket for Chrome use those yet. Turn on Allow in Incognito for it in Chrome’s extension settings, then try again.';
export const PRIVATE_OPEN_WORDS = 'Close your other private (Incognito) windows first. Chrome keeps one private session for all of them, so an agent browser opened now would be signed in wherever they are.';
export const isWide = a => Boolean(a) && (a.mode === 'chrome' || a.mode === 'agent');

// The open tabs as Pocket's picker shows them: windows numbered in order, each tab's title and host (never its full
// address), whether it is the one showing, and why it can't be lent.
export function tabRows(tabs, opts) {
  const order = [...new Set((tabs || []).map(t => t.windowId))];
  return (tabs || []).filter(t => Number.isInteger(t.id) && t.id >= 0).map(t => ({
    tabId: t.id, windowId: t.windowId, window: order.indexOf(t.windowId) + 1,
    title: String(t.title || '').slice(0, 200), site: hostOf(t.url), active: Boolean(t.active), blocked: blockedFor(t.url, opts),
  }));
}

// Is permission pattern `pattern` still needed by an attach other than `exceptId`?
export const patternInUse = (attaches, pattern, exceptId = '') => Object.values(attaches || {}).some(a => a.id !== exceptId && a.pattern === pattern);

// ---- storage ----

export async function getAttaches() {
  const v = (await chrome.storage.local.get(ATTACH_KEY))[ATTACH_KEY];
  return v && typeof v === 'object' ? v : {};
}
export const setAttaches = all => chrome.storage.local.set({ [ATTACH_KEY]: all });
// The single-tab attach of this tab. A wide attach is not "of" a tab: the tab it is using changes.
export async function attachOfTab(tabId) {
  return Object.values(await getAttaches()).find(a => !isWide(a) && a.tabId === tabId) || null;
}
export async function wideAttaches() {
  return Object.values(await getAttaches()).filter(isWide);
}
// Once per page or worker: a block list saved before 0.4.0 becomes whole sites (see sitesOnly). A new install has none.
let carried = null;
export function carryLists() {
  return (carried ||= (async () => {
    const carry = async () => {
      const v = await chrome.storage.local.get([LISTS_KEY, NEVER_KEY]);
      if (v[LISTS_KEY] === 2) return;
      await chrome.storage.local.set({ [LISTS_KEY]: 2, ...(v[NEVER_KEY] ? { [NEVER_KEY]: sitesOnly(v[NEVER_KEY]) } : {}) });
    };
    // One at a time across the worker, the popup and Options (one lock for the extension's origin): a list the owner
    // saves in Options a moment after updating is never overwritten by another page's rewrite of the old one.
    const locks = globalThis.navigator?.locks;
    return locks?.request ? locks.request('pocket-lists', carry) : carry();
  })().catch(() => { carried = null; }));
}
async function listOf(key) {
  await carryLists();
  let v;
  try { v = await chrome.storage.local.get(key); } catch { return [EVERY_SITE]; }
  return parseSites(v[key] || '').rules;
}
export const getNever = () => listOf(NEVER_KEY);
export const getLook = () => listOf(LOOK_KEY);
export async function sessionGet(key) {
  return (await chrome.storage.session.get(key).catch(() => ({})))[key] || {};
}
export const sessionSet = (key, value) => chrome.storage.session.set({ [key]: value }).catch(() => {});

// ---- inside the page (chrome.scripting) ----
// Each function below is sent to the page as source: it may use only its arguments and the page's own globals.
// Controls are numbered on each read and the number is written on the element (data-pocket-ref), so a click by number
// finds the element the read listed, or says it is gone. A field's value is never read: a field is named by its label,
// aria-label, placeholder or name.

export function pageRead(max, controlsMax) {
  const SEL = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=radio], [role=tab], [role=menuitem], [role=option], [role=switch], [contenteditable=""], [contenteditable=true]';
  const shown = el => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
  const squash = s => String(s || '').replace(/\s+/g, ' ').trim();
  const labelOf = el => {
    const id = el.getAttribute('id');
    const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    const wrap = el.closest('label');
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(x => x && document.getElementById(x)).filter(Boolean).map(n => n.innerText).join(' ');
    return squash(el.getAttribute('aria-label') || by || byFor?.innerText || wrap?.innerText || '');
  };
  const kindOf = el => {
    const tag = el.tagName.toLowerCase(), type = (el.getAttribute('type') || '').toLowerCase(), role = el.getAttribute('role');
    if (tag === 'a' || role === 'link') return 'link';
    if (tag === 'select') return 'list';
    if (tag === 'textarea' || el.isContentEditable) return 'field';
    if (tag === 'input') {
      if (type === 'password') return 'password field';
      if (['checkbox', 'radio'].includes(type)) return type;
      if (['submit', 'button', 'reset', 'image'].includes(type)) return 'button';
      if (type === 'file') return 'file picker';
      return 'field';
    }
    return role && role !== 'button' ? role : 'button';
  };
  const nameOf = (el, kind) => {
    if (kind === 'field' || kind === 'password field' || kind === 'list' || kind === 'file picker' || kind === 'checkbox' || kind === 'radio')
      return squash(labelOf(el) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '');
    if (el.tagName === 'INPUT') return squash(el.getAttribute('aria-label') || el.getAttribute('value') || el.getAttribute('alt') || el.getAttribute('title') || '');
    return squash(el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || el.querySelector('img[alt]')?.getAttribute('alt') || '').slice(0, 120);
  };
  for (const old of document.querySelectorAll('[data-pocket-ref]')) old.removeAttribute('data-pocket-ref');
  const controls = [];
  for (const el of document.querySelectorAll(SEL)) {
    if (controls.length >= controlsMax) break;
    if (!shown(el) || el.closest('[aria-hidden=true]')) continue;
    const kind = kindOf(el), ref = controls.length + 1;
    el.setAttribute('data-pocket-ref', String(ref));
    controls.push({ ref, kind, name: nameOf(el, kind) });
  }
  const raw = String(document.body?.innerText || '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title: document.title, text: raw.slice(0, max), cut: raw.length > max, controls };
}

// target: { ref } or { text }. Answers { ok: true } or { error, code }.
export function pageClick(target) {
  const squash = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const shown = el => { const r = el.getBoundingClientRect(); return r.width >= 1 && r.height >= 1 && getComputedStyle(el).visibility !== 'hidden'; };
  let el = null;
  if (target.ref) {
    el = document.querySelector(`[data-pocket-ref="${Number(target.ref)}"]`);
    if (!el) return { error: `Control ${target.ref} is no longer on the page. Read the page again.`, code: 'stale' };
  } else {
    const want = squash(target.text);
    const all = [...document.querySelectorAll('a[href], button, input[type=submit], input[type=button], input[type=checkbox], input[type=radio], summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=switch]')].filter(shown);
    const name = e => squash(e.getAttribute('aria-label') || e.innerText || e.getAttribute('value') || e.getAttribute('title') || '');
    el = all.find(e => name(e) === want) || all.find(e => name(e).includes(want));
    if (!el) return { error: `Nothing to click reads “${target.text}”. Read the page to see its controls.`, code: 'no_target' };
  }
  if (el.matches('input[type=password]')) return { error: 'Pocket does not use password fields.', code: 'password' };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  // 0.7.0: the press and release a person's click is made of, before the click itself. Some pages open a menu on the
  // press and ignore the click (Gmail's dropdowns), so a bare click() did nothing there.
  const r = el.getBoundingClientRect(), at = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  const ptr = { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { ...ptr, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
  } catch {}
  el.focus?.({ preventScroll: true });
  try {
    el.dispatchEvent(new PointerEvent('pointerup', { ...ptr, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...at, buttons: 0 }));
  } catch {}
  el.click();
  return { ok: true };
}

// target: { ref } or { text } (a field's label, aria-label, placeholder or name). Never a password, file or hidden field.
export function pageType(target, value, enter) {
  const squash = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const isField = e => e && (e.tagName === 'TEXTAREA' || e.isContentEditable || (e.tagName === 'INPUT' && !['hidden', 'checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'file', 'range', 'color'].includes((e.getAttribute('type') || '').toLowerCase())));
  let el = null;
  if (target.ref) {
    el = document.querySelector(`[data-pocket-ref="${Number(target.ref)}"]`);
    if (!el) return { error: `Control ${target.ref} is no longer on the page. Read the page again.`, code: 'stale' };
  } else {
    const want = squash(target.text);
    const fields = [...document.querySelectorAll('input, textarea, [contenteditable=""], [contenteditable=true]')].filter(isField);
    const label = e => { const id = e.getAttribute('id'); const f = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null; return squash(e.getAttribute('aria-label') || f?.innerText || e.closest('label')?.innerText || e.getAttribute('placeholder') || e.getAttribute('name') || ''); };
    el = fields.find(e => label(e) === want) || fields.find(e => label(e).includes(want));
    if (!el) return { error: `No field is labelled “${target.text}”. Read the page to see its fields.`, code: 'no_target' };
  }
  if (el.matches('input[type=password]')) return { error: 'Pocket does not type into password fields. Ask the user to sign in themselves.', code: 'password' };
  if (!isField(el)) return { error: 'That control is not a text field.', code: 'not_field' };
  if (el.disabled || el.readOnly) return { error: 'That field can’t be changed.', code: 'not_field' };
  el.scrollIntoView({ block: 'center' });
  el.focus();
  if (el.isContentEditable) { el.textContent = value; }
  else {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); // the native setter, so frameworks see the change
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  if (enter) {
    const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    const go = el.dispatchEvent(new KeyboardEvent('keydown', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
    if (go && el.form && el.tagName !== 'TEXTAREA') el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
  }
  return { ok: true };
}
