// Per-tab attach (Pocket for Chrome 0.3.0; docs/plans/browser-bridge.md, "Slice C"): the owner lends one tab to one
// conversation in Pocket. Chrome's own prompt for that tab's site is the grant: the extension asks for
// https://<host>/* (an optional host permission) when the owner clicks Let it use this tab in the popup, and gives it
// back when the tab is taken back, closed, goes to another site, or Pocket ends it.
//
// This file holds the rules (which sites are never used), what is kept (the attaches, in chrome.storage.local so they
// survive the service worker sleeping; asks and notes in chrome.storage.session, memory only), and the functions that run
// inside the page to read it and click or type in it. Those functions are sent to the page by chrome.scripting, so each
// one uses nothing outside itself. The pure parts are unit-tested under Node (test/chrome-extension.test.mjs).

export const ATTACH_KEY = 'pocketAttaches';   // local: { [attachId]: { id, tabId, windowId, site, pattern, session, conversation, since } }
export const NEVER_KEY = 'pocketNever';       // local: the owner's never-touch list, one host per line as typed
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

// The never-touch list as typed in Options: one host per line, "*." for every subdomain too, blank lines and "#" notes
// ignored, an address pasted whole reduced to its host. Answers { hosts, bad } (bad: lines that are not a host).
export function parseNever(text) {
  const hosts = [], bad = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw.replace(/#.*$/, '').trim().toLowerCase();
    if (!line) continue;
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(line)) { try { line = new URL(line).hostname; } catch { bad.push(raw.trim()); continue; } }
    line = line.replace(/\/.*$/, '').replace(/:\d+$/, '');
    const wild = line.startsWith('*.');
    const host = wild ? line.slice(2) : line;
    if (/^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(host)) hosts.push(wild ? '*.' + host : host);
    else bad.push(raw.trim());
  }
  return { hosts: [...new Set(hosts)], bad };
}

// "*.bank.com" matches bank.com and every subdomain; "bank.com" matches bank.com only.
export function onNeverList(host, hosts) {
  const h = String(host || '').toLowerCase();
  if (!h) return false;
  return (hosts || []).some(p => p.startsWith('*.') ? h === p.slice(2) || h.endsWith(p.slice(1)) : h === p);
}

// Why a page can't be lent, or null when it can: 'page' (not a web page), 'own' (Pocket's own site or its sign-in page),
// 'never' (on the owner's list).
export function blockedFor(url, { pocketBase = '', never = [] } = {}) {
  const host = hostOf(url);
  if (!host || !sitePattern(url)) return 'page';
  if (pocketBase && host === hostOf(pocketBase)) return 'own';
  if (ACCESS_RE.test(host)) return 'own';
  if (onNeverList(host, never)) return 'never';
  return null;
}

// The words the popup and the picker use for a block.
export const BLOCK_WORDS = {
  page: 'Only web pages can be lent to Pocket.',
  own: 'Pocket can’t use its own site or its sign-in page, so no conversation can click Allow on its own approval card.',
  never: 'This site is on your never-touch list, which you can change in Options.',
};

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
export async function attachOfTab(tabId) {
  return Object.values(await getAttaches()).find(a => a.tabId === tabId) || null;
}
export async function getNever() {
  return parseNever((await chrome.storage.local.get(NEVER_KEY).catch(() => ({})))[NEVER_KEY] || '').hosts;
}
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
  el.focus?.({ preventScroll: true });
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
