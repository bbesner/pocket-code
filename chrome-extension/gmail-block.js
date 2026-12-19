// Pocket for Chrome 0.9.0: Block email trackers, in Gmail.
// Chrome runs this in Gmail (https://mail.google.com) only after the owner turned it on in the extension's Options,
// straight after gmail-trackers.js, which says what a tracker is.
// How it works: this script tells the extension's worker it is running in this tab. From then on Chrome does not ask
// Google's image proxy for any of an email's pictures in this tab (the worker's rules, lib/gmail.js). This script looks
// at each picture Gmail puts on the page: an ordinary one is let through at once (the worker adds a rule for that one
// address, and the picture is asked for again); a known open tracker, or a picture the email sizes at nothing, stays
// stopped, so the sender is never asked for it and never learns the email was opened.
// Tracking links (gmail-trackers.js, linkOf) are blocked at the click: when the link itself shows where it leads, a
// new tab opens there, without the click tracker and without the tracking tags; when it does not, the click is stopped
// and a small box at the link offers "Unblock and open". "Unblock this email" in the note's box lets an email's links
// work as they were sent (and loads what was stopped), and a pause does the same for every Gmail tab.
// What it reads from Gmail's page: the addresses of an email's pictures (the src of its img elements, and addresses in
// its styles) and the sizes the email wrote on them; the addresses of the links in the open conversation; and that
// conversation's id, to remember in this page that it was unblocked. Not a subject, not a sender, not a word of it.
// What leaves the page: the picture addresses, to the extension's worker, which makes the rules from them. A link's
// address goes nowhere but into the new tab it opens. Nothing goes to Pocket or to any server.
// What it changes on Gmail's page: nothing an email is made of. A picture that is let through has its own address set
// again, unchanged, so Chrome asks for it; one small note of its own is drawn after an open conversation's subject when
// something was stopped, with a box that opens from it. A link is never rewritten: a blocked click is stopped, and the
// tab is opened from a link of this script's own that is never put on the page.
// If anything here goes wrong, the tab leaves the worker's rules, its pictures load and its links work as they always did.
(() => {
  'use strict';
  if (window.top !== window) return;
  const T = globalThis.pocketTrackers;
  if (!T) return;
  const CHIP_ID = 'pocket-for-chrome-gmail-block', TOP_ID = 'pocket-for-chrome-gmail-block-top', STATUS_ID = 'pocket-for-chrome-gmail-open';
  try { globalThis.pocketBlockStop?.(); } catch { } // an earlier copy in this page
  for (const id of [CHIP_ID, TOP_ID]) document.getElementById(id)?.remove();

  const SUBJECT = 'h2[data-legacy-thread-id],h2[data-thread-perm-id]';
  const FIND = 'img, style, [background], [style*="url("]';
  const RETRIES = 2, LINES = 6, PAUSE_MIN = 10;
  // element -> what was decided about its pictures:
  //   { key, state: 'held' | 'wait' | 'asked' | 'ok', held: [{ id, kind, name }], urls: [proxied address], tries, tiny }
  // held: stopped for good; wait: not drawn yet, so stopped until it is; asked: on its way through; ok: let through.
  const known = new Map();
  const waiting = new Set();
  let on = false, pausedUntil = 0, dead = false, forcing = false;
  let mine = ''; // 0.10.0: where the owner's own tracking pictures live (Track emails I send), or ''
  let asking = false, dirtyT = 0, waitT = 0, waitLate = 0, settleT = 0, popOpen = false;
  const SETTLE = 700, firstSeen = new WeakMap(); // how long a conversation is on the page before "No trackers found" is said of it
  const want = new Map(); // proxied address -> what to do once Chrome may ask for it
  const linkSeen = new Map(); // a link's address as written -> what linkOf() said of it
  const freed = new Set();    // links the owner unblocked one at a time, as the email wrote them
  const openMail = new Set(); // conversations the owner unblocked, by id: until this page is next loaded
  let askFor = null;          // the link the small box is asking about

  const alive = () => { try { return !dead && Boolean(chrome.runtime?.id); } catch { return false; } };
  const paused = () => pausedUntil > Date.now();
  const abs = v => { try { return new URL(v, document.baseURI).href; } catch { return ''; } };
  const drawn = el => el.getClientRects().length > 0;
  // Whether a picture is in a part of the page that is shown. Chrome takes a picture it was told not to ask for out of
  // the page (it gets no box, and its style reads as hidden), so once that has happened only what is above it can say.
  // `own` is what the picture's own style said the first time, before Chrome had been refused it.
  function shown(el, own = true) {
    if (!own || el.style.display === 'none') return false;
    const up = el.parentElement;
    if (!up || drawn(up)) return true;
    for (let n = up; n && n.nodeType === 1; n = n.parentElement) if (getComputedStyle(n).display === 'none') return false;
    return true;
  }
  const say = msg => chrome.runtime.sendMessage(msg).then(r => (r?.ok ? r.value : null), () => null);

  // ---- deciding ----
  function sizeOf(el) {
    const least = (...v) => { const n = v.filter(x => x !== null); return n.length ? Math.min(...n) : null; };
    const w = least(T.px(el.getAttribute('width')) ?? T.px(el.style.width), T.px(el.style.maxWidth));
    const h = least(T.px(el.getAttribute('height')) ?? T.px(el.style.height), T.px(el.style.maxHeight));
    return { w, h, unseen: el.style.visibility === 'hidden' || (el.style.opacity !== '' && Number(el.style.opacity) === 0) };
  }
  // Ask for these addresses to be let through, and run `then` when they are. `anyway`: the owner asked for what was
  // stopped (Unblock this email); the worker keeps such a rule only until a Gmail page is next loaded.
  function letThrough(urls, then, anyway = false) {
    for (const [i, url] of urls.entries()) {
      const w = want.get(url) || { fns: [], anyway: false };
      if (i === 0 && then) w.fns.push(then);
      w.anyway ||= anyway;
      want.set(url, w);
    }
    if (!asking) { asking = true; queueMicrotask(flush); }
  }
  async function flush() {
    asking = false;
    const all = [...want]; want.clear();
    for (const anyway of [false, true]) {
      const batch = all.filter(([, w]) => w.anyway === anyway);
      for (let i = 0; i < batch.length; i += 200) {
        const part = batch.slice(i, i + 200);
        const res = await say({ type: 'gmailBlockAllow', urls: part.map(([url]) => url), anyway });
        if (dead) return;
        if (!res || res.on !== true) return fail(); // the worker is gone or this was turned off: nothing must stay stopped
        const ok = new Set(res.allowed || []);
        for (const [url, w] of part) if (ok.has(url)) for (const fn of w.fns) guard(fn);
      }
    }
    dirty();
  }
  // Ask Chrome for a picture again, by setting the address it already has.
  function again(el) {
    if (el.complete && el.naturalWidth > 0) return;
    const v = el.getAttribute('src');
    if (v !== null) el.setAttribute('src', v);
  }
  function picture(el, failed = false) {
    const all = [el.getAttribute('src'), ...T.srcsetUrls(el.getAttribute('srcset'))].filter(Boolean).map(abs).map(T.proxied).filter(Boolean);
    if (!all.length) { known.delete(el); waiting.delete(el); return; }
    const p = all[0], urls = [...new Set(all.map(c => c.url))], st = known.get(el);
    if (st && st.key === p.url && !forcing) {
      if (st.state === 'wait' && shown(el, st.own)) waiting.delete(el); // shown now: decided below
      else {
        // Let through, and it failed again: its rule was not there yet, or was dropped as one of the oldest.
        if (st.state === 'ok' && failed && st.tries < RETRIES) { st.tries++; letThrough(urls, () => again(el), st.forced); }
        return;
      }
    }
    // The picture's own style can be read until Chrome is refused it: while it is still being asked for.
    const own = st && st.key === p.url ? st.own : el.complete || getComputedStyle(el).display !== 'none';
    const next = { key: p.url, state: 'ok', held: [], urls, tries: 0, tiny: false, forced: forcing, own };
    known.set(el, next);
    if (el.complete && el.naturalWidth > 0) return; // from Chrome's memory, or loaded before this ran: nothing was asked of anyone
    // The owner's own tracking picture, in an email they sent: never asked for (that would count as an open), even when
    // the owner unblocks the email, and not something a sender did to them, so the note does not count it.
    if (mine && (p.original || '').startsWith(mine)) { next.state = 'held'; return; }
    const v = forcing ? { block: false } : T.judge(p, sizeOf(el));
    if (v.block) {
      next.state = 'held';
      if (v.kind !== 'spacer') next.held.push({ id: p.original || p.url, kind: v.kind, name: v.name });
      return dirty();
    }
    // Not shown: a picture in a part of the email that is folded away, or one the email hides. Held until it shows.
    if (!forcing && !shown(el, own)) { next.state = 'wait'; waiting.add(el); return; }
    next.state = 'asked';
    letThrough(urls, () => { next.state = 'ok'; again(el); }, forcing);
  }
  // A background: an element's background attribute or its own style, or an email's style sheet. Only a known tracker
  // stays stopped here (a background has no size to go by).
  function backdrop(el, text, redo) {
    const all = text.map(abs).map(T.proxied).filter(Boolean);
    if (!all.length) { known.delete(el); return; }
    const key = all.map(c => c.url).join(' '), st = known.get(el);
    if (st && st.key === key && !forcing) return;
    const next = { key, state: 'asked', held: [], urls: [...new Set(all.map(c => c.url))], tries: 0, tiny: false, forced: forcing, redo };
    known.set(el, next);
    const pass = [];
    for (const c of all) {
      const name = forcing ? '' : T.trackerOf(c);
      if (name) next.held.push({ id: c.original || c.url, kind: 'tracker', name }); else if (!pass.includes(c.url)) pass.push(c.url);
    }
    if (next.held.length) dirty();
    if (pass.length) letThrough(pass, () => { next.state = 'ok'; redo(); }, forcing);
    else next.state = 'held';
  }
  // Chrome asks for an element's style pictures again when the style is taken off and put back.
  function restyle(el) {
    const had = [];
    for (const prop of [...el.style]) if (el.style.getPropertyValue(prop).includes('url(')) had.push([prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
    for (const [prop] of had) el.style.removeProperty(prop);
    if (had.length) void el.offsetWidth;
    for (const [prop, value, priority] of had) el.style.setProperty(prop, value, priority);
    const b = el.getAttribute('background');
    if (b !== null) el.setAttribute('background', b);
  }
  // And for a style sheet's when its text changes: a space is added, and taken away two frames later.
  function resheet(el) {
    const text = el.textContent;
    el.textContent = text + ' ';
    requestAnimationFrame(() => requestAnimationFrame(() => { if (el.textContent === text + ' ') el.textContent = text; }));
  }
  function consider(el) {
    if (el.nodeType !== 1) return;
    const tag = el.localName;
    if (tag === 'img') return picture(el);
    if (tag === 'style') { const text = el.textContent || ''; return text.includes('url(') ? backdrop(el, T.cssUrls(text), () => resheet(el)) : undefined; }
    const b = el.getAttribute('background'), s = el.getAttribute('style');
    const text = [...(b ? [b] : []), ...(s && s.includes('url(') ? T.cssUrls(el.style.cssText) : [])];
    if (text.length) backdrop(el, text, () => restyle(el));
  }
  function scan(root) {
    if (root.nodeType === 1) consider(root);
    if (root.querySelectorAll) for (const el of root.querySelectorAll(FIND)) consider(el);
  }
  // Pictures that were not shown: looked at again after a press or a key (a folded part of an email opens that way),
  // and when Gmail changes the page.
  function recheck() {
    if (!waiting.size) return;
    const look = guardFn(() => {
      if (!alive()) return stop();
      if (paused()) return;
      for (const el of [...waiting]) { if (!el.isConnected) { waiting.delete(el); known.delete(el); } else if (shown(el, known.get(el)?.own)) picture(el); }
    });
    clearTimeout(waitT); clearTimeout(waitLate);
    waitT = setTimeout(look, 150); waitLate = setTimeout(look, 900); // and once more, for a part that opens slowly
  }

  // ---- links ----
  const mailId = h => h.getAttribute('data-legacy-thread-id') || h.getAttribute('data-thread-perm-id') || '';
  function linkAt(a) {
    const raw = a.getAttribute('href');
    if (!raw) return null;
    let l = linkSeen.get(raw);
    if (l === undefined) { if (linkSeen.size > 2000) linkSeen.clear(); l = T.linkOf(abs(raw)); linkSeen.set(raw, l); }
    return l;
  }
  // The tracking links of a conversation, each different one once.
  function linksIn(root) {
    const all = new Map();
    for (const a of root.querySelectorAll('a[href]')) { const l = linkAt(a); if (l && !all.has(l.href)) all.set(l.href, l); }
    return [...all.values()];
  }
  // A new tab at an address, from a link of this script's own that is never put on Gmail's page.
  function go(url) {
    const a = document.createElement('a');
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.click();
  }
  // A click on one of an email's links, before Gmail or Chrome acts on it.
  const onLink = guardFn(ev => {
    if (!on || paused() || (ev.type === 'auxclick' && ev.button !== 1)) return;
    const a = ev.target?.closest?.('a[href]');
    if (!a) return;
    const l = linkAt(a);
    if (!l || freed.has(l.href)) return;
    const h = openSubject();
    if (h && openMail.has(mailId(h))) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    if (l.to) { closeAsk(); go(l.to); } else openAsk(a, l);
  });

  // ---- when it must let go ----
  // Everything held is asked for again: used once Chrome is no longer stopping this tab's pictures (a pause, turned off).
  function release() {
    for (const [el, st] of known) {
      if (!el.isConnected) { known.delete(el); continue; }
      if (st.state === 'ok') continue;
      st.state = 'ok'; st.held = [];
      if (st.redo) st.redo(); else again(el);
    }
    waiting.clear();
  }
  // Only these pictures, with the tab still stopped: each is let through by its own rule.
  function loadAnyway(els) {
    forcing = true;
    try { for (const el of els) { known.delete(el); waiting.delete(el); consider(el); } } finally { forcing = false; }
  }
  function stop({ letGo = false } = {}) {
    if (dead) return;
    dead = true;
    clearTimeout(dirtyT); clearTimeout(waitT); clearTimeout(waitLate); clearTimeout(settleT);
    watch.disconnect();
    document.removeEventListener('error', onError, true);
    document.removeEventListener('load', onLoad, true);
    document.removeEventListener('click', recheck, true);
    document.removeEventListener('keyup', recheck, true);
    window.removeEventListener('click', onLink, true);
    window.removeEventListener('auxclick', onLink, true);
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch { }
    closePop(); closeAsk();
    chipHost.remove(); topHost.remove();
    if (globalThis.pocketBlockStop === stopAll) delete globalThis.pocketBlockStop;
    // The extension itself is gone (updated): its new copy takes over and looks at what is held again. Nothing is
    // asked for here, or a tracker would load in between.
    if (letGo) release();
  }
  const stopAll = () => stop();
  // Something was not what this expects: the tab leaves the rules first, then what was held loads.
  function fail() {
    if (dead) return;
    const gone = !alive();
    stop();
    if (gone) return;
    say({ type: 'gmailBlockBye' }).then(() => release());
  }
  function guard(fn) { try { fn(); } catch (err) { console.warn('Pocket for Chrome: Block email trackers stopped in this tab.', err); fail(); } }
  function guardFn(fn) { return (...a) => { if (!dead) guard(() => fn(...a)); }; }

  // ---- the note beside an open conversation's subject, and its box ----
  const SHEET = `
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .t { --ink: #444746; --dim: #444746; --bg: #ffffff; --text: #1f1f1f; --act: #0b57d0; display: contents; }
    .t[data-dark] { --ink: #c4c7c5; --dim: #c4c7c5; --bg: #2d2f31; --text: #e3e3e3; --act: #a8c7fa; }
    button { margin: 0; font: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
    button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    svg { flex: none; width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .chip { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 12px 0 7px; border: 0; border-radius: 14px; background: color-mix(in srgb, var(--ink) 10%, transparent); color: var(--ink); font-size: 12px; font-weight: 500; line-height: 1; letter-spacing: 0.01em; white-space: nowrap; transition: box-shadow 120ms ease-out; }
    .chip:hover, .chip[aria-expanded="true"] { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 55%, transparent); }
    .pop { position: fixed; display: none; flex-direction: column; gap: 10px; width: 336px; max-width: calc(100vw - 24px); padding: 16px; border-radius: 8px; background: var(--bg); color: var(--text); font-size: 13px; line-height: 18px; letter-spacing: 0.01em; box-shadow: 0 4px 8px 3px rgba(0, 0, 0, 0.15), 0 1px 3px rgba(0, 0, 0, 0.3); pointer-events: auto; }
    .pop[data-on] { display: flex; }
    .pop:focus { outline: none; }
    .pop h2 { margin: 0; font-size: 14px; font-weight: 500; line-height: 20px; }
    .pop h2.next { margin-top: 4px; padding-top: 12px; border-top: 1px solid color-mix(in srgb, var(--ink) 22%, transparent); }
    .pop ul { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; list-style: none; overflow-wrap: anywhere; }
    .pop p { margin: 0; color: var(--dim); }
    .pop .foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; margin: 2px -8px -6px 0; }
    .pop .foot button { min-height: 36px; padding: 0 12px; border: 0; border-radius: 18px; background: transparent; color: var(--act); font-size: 13px; font-weight: 500; }
    .pop .foot button:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
    @media (prefers-reduced-motion: reduce) { .chip { transition: none; } }
  `;
  let sheet = null;
  try { sheet = new CSSStyleSheet(); sheet.replaceSync(SHEET); } catch { sheet = null; }
  const SVG = 'http://www.w3.org/2000/svg';
  function glyph(paths) {
    const s = document.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    for (const d of paths) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); s.append(p); }
    return s;
  }
  const SHIELD = ['M12 3.5l7 2.6v5.2c0 4.3-2.9 7.6-7 9.2-4.1-1.6-7-4.9-7-9.2V6.1l7-2.6z'];
  const make = (tag, cls, ...kids) => { const n = document.createElement(tag); if (cls) n.className = cls; n.append(...kids); return n; };
  const button = (cls, ...kids) => { const b = make('button', cls, ...kids); b.type = 'button'; return b; };
  function rooted(el, ...kids) {
    const root = el.attachShadow({ mode: 'closed' }), t = make('div', 't', ...kids);
    if (sheet) { try { root.adoptedStyleSheets = [sheet]; } catch { sheet = null; } }
    if (!sheet) { const st = document.createElement('style'); st.textContent = SHEET; root.append(st); }
    root.append(t);
    return t;
  }
  const quiet = ev => { ev.preventDefault(); ev.stopPropagation(); };
  const fence = el => { for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'keydown', 'keyup', 'keypress']) el.addEventListener(type, ev => ev.stopPropagation()); };
  function rgbOf(color) {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?/.exec(color || '');
    if (!m) return null;
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]) };
  }
  const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  // Whether what is behind an element is dark: the first painted background going up.
  function darkAt(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = rgbOf(getComputedStyle(n).backgroundColor);
      if (c && c.a >= 0.5) return lum(c) < 0.4;
    }
    return matchMedia('(prefers-color-scheme: dark)').matches;
  }

  const chipHost = make('span');
  chipHost.id = CHIP_ID;
  chipHost.style.cssText = 'display: inline-block; vertical-align: middle; font-size: 12px; line-height: 1;';
  const chipWord = make('span', ''), chip = button('chip', glyph(SHIELD), chipWord);
  chip.setAttribute('aria-haspopup', 'dialog'); chip.setAttribute('aria-expanded', 'false');
  const chipT = rooted(chipHost, chip);
  const topHost = make('div');
  topHost.id = TOP_ID;
  topHost.style.cssText = 'position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483000; pointer-events: none;';
  const popTitle = make('h2', ''), popList = make('ul', ''), popMore = make('p', ''), popNote = make('p', '');
  const linkTitle = make('h2', ''), linkList = make('ul', ''), linkNote = make('p', '');
  const loadBtn = button('', 'Unblock this email'), pauseBtn = button('', `Pause for ${PAUSE_MIN} minutes`), resumeBtn = button('', 'Turn blocking back on');
  const pop = make('div', 'pop', popTitle, popList, popMore, popNote, linkTitle, linkList, linkNote, make('div', 'foot', loadBtn, pauseBtn, resumeBtn));
  pop.setAttribute('role', 'dialog'); pop.tabIndex = -1;
  // The small box at a link whose click was stopped.
  const askTitle = make('h2', '', 'Tracking link blocked'), askText = make('p', ''), askBtn = button('', 'Unblock and open');
  const askBox = make('div', 'pop', askTitle, askText, make('div', 'foot', askBtn));
  askBox.setAttribute('role', 'dialog'); askBox.setAttribute('aria-label', 'Tracking link blocked'); askBox.tabIndex = -1;
  const topT = rooted(topHost, pop, askBox);
  fence(chipHost); fence(pop); fence(askBox);

  function openSubject() {
    for (const h of document.querySelectorAll(SUBJECT)) if (drawn(h)) return h;
    return null;
  }
  // The open conversation: as far up from its subject as the page holds no other conversation's subject.
  function conversationOf(h) {
    let root = h.parentElement;
    for (let n = root, i = 0; n && n !== document.documentElement && i < 16; n = n.parentElement, i++) {
      if (n.querySelectorAll(SUBJECT).length > 1) break;
      root = n;
    }
    return root;
  }
  // What was stopped and what was let through in the open conversation. The same picture, quoted in a reply, is one.
  function tally(h) {
    const root = conversationOf(h), held = new Map(), els = [], passed = new Set();
    let tiny = 0;
    for (const [el, st] of known) {
      if (!el.isConnected) { known.delete(el); waiting.delete(el); continue; }
      if (!root || !root.contains(el)) continue;
      if (st.held.length || st.state === 'held') els.push(el); // a spacer is not counted, and "Unblock this email" loads it too
      for (const x of st.held) if (!held.has(x.id)) held.set(x.id, x);
      if (st.state === 'ok' || st.state === 'asked') for (const u of st.urls) passed.add(u);
      if (st.tiny) tiny++;
    }
    return { held: [...held.values()], els, passed: passed.size, tiny, links: root ? linksIn(root) : [] };
  }
  const timeOf = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function paint() {
    if (dead) return;
    if (!alive()) return stop();
    const h = on ? openSubject() : null, now = h ? tally(h) : null, off = paused(), free = Boolean(h) && openMail.has(mailId(h));
    if (off && askFor) closeAsk();
    if (!h) { closePop(); chipHost.remove(); return; }
    // Nothing to block: said too, so that no note never has to be read as "nothing found". Gmail draws a conversation
    // in pieces, so it is said only once the conversation has been on the page for a moment.
    const clean = !off && !free && !now.held.length && !now.links.length;
    if (clean) {
      if (!firstSeen.has(h)) firstSeen.set(h, Date.now());
      const left = SETTLE - (Date.now() - firstSeen.get(h));
      if (left > 0) { closePop(); chipHost.remove(); if (!settleT) settleT = setTimeout(guardFn(() => { settleT = 0; paint(); }), left + 20); return; }
    }
    const words = T.wordsFor(now.held);
    const text = off ? 'Tracker blocking paused' : free ? 'Trackers unblocked' : clean ? (now.tiny ? 'No trackers blocked' : 'No trackers found') : T.noteWords(words.count, now.links.length);
    if (chipWord.textContent !== text) chipWord.textContent = text;
    chip.title = off ? `Pictures load and links work as they come until ${timeOf(pausedUntil)}.` : free ? 'This email is unblocked until Gmail is next loaded.'
      : clean ? 'Pocket found nothing to block in this email.' : 'What Pocket blocked in this email.';
    const status = h.nextElementSibling?.id === STATUS_ID ? h.nextElementSibling : null, after = status || h;
    const margin = status ? '0 8px 0 0' : '0 8px 0 10px';
    if (chipHost.style.margin !== margin) chipHost.style.margin = margin;
    if (after.nextElementSibling !== chipHost) after.after(chipHost);
    const dark = darkAt(h);
    chipT.toggleAttribute('data-dark', dark);
    if (popOpen) fill(now, words, dark, free);
  }
  function dirty() { if (!dirtyT) dirtyT = setTimeout(guardFn(() => { dirtyT = 0; paint(); }), 100); }
  function fill(now, words, dark, free) {
    const off = paused(), many = n => `${n} ${n === 1 ? 'picture' : 'pictures'}`, lw = T.linkWords(now.links);
    const pics = !off && !free && words.count > 0, links = !off && !free && lw.count > 0, clean = !off && !free && !pics && !links;
    topT.toggleAttribute('data-dark', dark);
    popTitle.textContent = off ? 'Tracker blocking is paused' : free ? 'This email is unblocked' : clean ? (now.tiny ? 'No trackers blocked' : 'No trackers found')
      : words.count === 1 ? 'Stopped in this conversation' : `Stopped in this conversation (${words.count})`;
    popTitle.hidden = !(off || free || pics || clean);
    popList.replaceChildren(...(pics ? words.lines.slice(0, LINES).map(line => make('li', '', line)) : []));
    popList.hidden = !pics || !words.lines.length;
    popMore.textContent = words.lines.length > LINES ? `And ${words.lines.length - LINES} more.` : '';
    popMore.hidden = !pics || words.lines.length <= LINES;
    const pixel = now.tiny ? ` ${now.tiny === 1 ? 'One of those turned out to be a single pixel' : `${now.tiny} of those turned out to be a single pixel`}: the email gave no size for it, so it could not be told apart first.` : '';
    popNote.textContent = off ? `Every picture loads as it comes, in all your Gmail tabs, until ${timeOf(pausedUntil)}. Links work as they were sent.`
      : free ? 'Its pictures load and its links work as they were sent, so the sender can tell that you opened it and what you click. This lasts until Gmail is next loaded.'
        : clean ? `${now.tiny ? 'Nothing in this email was blocked.' : 'Pocket found no tracking pictures and no tracking links in this email.'}${now.passed ? ` ${many(now.passed)} loaded as usual.` : ''}${pixel}`
          : `The sender is not told you opened it. ${now.passed ? `${many(now.passed)} loaded as usual.` : 'There were no other pictures.'}${pixel}`;
    popNote.hidden = !(off || free || pics || clean);
    linkTitle.textContent = lw.count === 1 ? 'Tracking link blocked' : `Tracking links blocked (${lw.count})`;
    linkTitle.className = pics ? 'next' : '';
    linkList.replaceChildren(...(links ? lw.lines.slice(0, LINES).map(line => make('li', '', line)) : []));
    linkNote.textContent = 'A click opens where the link leads, without its tracking. When a link hides where it leads, you are asked first.';
    linkTitle.hidden = linkList.hidden = linkNote.hidden = !links;
    pop.setAttribute('aria-label', links && !pics ? linkTitle.textContent : popTitle.textContent);
    loadBtn.hidden = off || free || !(pics || links || now.els.length); pauseBtn.hidden = off; resumeBtn.hidden = !off;
  }
  function openPop() {
    const h = openSubject();
    if (!h) return;
    if (!topHost.isConnected) { topHost.style.fontFamily = getComputedStyle(document.body).fontFamily || '"Google Sans", Roboto, Helvetica, Arial, sans-serif'; document.documentElement.append(topHost); }
    const now = tally(h);
    closeAsk();
    fill(now, T.wordsFor(now.held), darkAt(document.body), openMail.has(mailId(h)));
    popOpen = true;
    pop.setAttribute('data-on', ''); chip.setAttribute('aria-expanded', 'true');
    const a = chipHost.getBoundingClientRect(), w = pop.offsetWidth, ht = pop.offsetHeight;
    const left = Math.max(12, Math.min(Math.round(a.left), window.innerWidth - w - 12));
    const top = a.bottom + 6 + ht > window.innerHeight - 12 ? Math.max(12, Math.round(a.top - ht - 6)) : Math.round(a.bottom + 6);
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
    document.addEventListener('mousedown', onAway, true);
    document.addEventListener('keydown', onEsc, true);
    pop.focus({ preventScroll: true });
  }
  function closePop({ back = false } = {}) {
    if (!popOpen) return;
    popOpen = false;
    pop.removeAttribute('data-on'); chip.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onAway, true);
    document.removeEventListener('keydown', onEsc, true);
    if (back && chipHost.isConnected) chip.focus({ preventScroll: true });
  }
  const onAway = ev => { if (ev.target !== topHost && ev.target !== chipHost) closePop(); };
  const onEsc = ev => { if (ev.key === 'Escape') { quiet(ev); closePop({ back: true }); } };
  // The small box at a link: what stopped the click, and the one button that lets it through.
  function openAsk(a, l) {
    closePop(); closeAsk();
    if (!topHost.isConnected) { topHost.style.fontFamily = getComputedStyle(document.body).fontFamily || '"Google Sans", Roboto, Helvetica, Arial, sans-serif'; document.documentElement.append(topHost); }
    topT.toggleAttribute('data-dark', darkAt(document.body));
    askText.textContent = `This link goes through ${l.name}'s click tracker, which tells the sender you clicked. The link does not show where it leads, so it cannot be opened without that.`;
    askFor = { a, link: l.href };
    askBox.setAttribute('data-on', '');
    const r = a.getClientRects()[0] || a.getBoundingClientRect(), w = askBox.offsetWidth, ht = askBox.offsetHeight;
    const left = Math.max(12, Math.min(Math.round(r.left), window.innerWidth - w - 12));
    const top = r.bottom + 6 + ht > window.innerHeight - 12 ? Math.max(12, Math.round(r.top - ht - 6)) : Math.round(r.bottom + 6);
    askBox.style.left = left + 'px'; askBox.style.top = top + 'px';
    document.addEventListener('mousedown', askAway, true);
    document.addEventListener('keydown', askEsc, true);
    askBtn.focus({ preventScroll: true });
  }
  function closeAsk({ back = false } = {}) {
    if (!askFor) return;
    const { a } = askFor;
    askFor = null;
    askBox.removeAttribute('data-on');
    document.removeEventListener('mousedown', askAway, true);
    document.removeEventListener('keydown', askEsc, true);
    if (back && a.isConnected) a.focus({ preventScroll: true });
  }
  const askAway = ev => { if (ev.target !== topHost) closeAsk(); };
  const askEsc = ev => { if (ev.key === 'Escape') { quiet(ev); closeAsk({ back: true }); } };
  function setPause(until) {
    const was = paused();
    pausedUntil = Number(until) || 0;
    if (paused() && !was) release(); // the worker took its rules away before it said so
    paint();
  }
  async function pause(minutes) {
    const res = await say({ type: 'gmailBlockPause', minutes });
    if (dead) return;
    if (!res || res.on !== true) return fail();
    setPause(res.pausedUntil);
    closePop({ back: true });
  }
  chip.addEventListener('click', guardFn(ev => { quiet(ev); if (popOpen) closePop(); else openPop(); }));
  // Unblock this email: what was stopped loads, and its links work as they were sent, until this page is next loaded.
  loadBtn.addEventListener('click', guardFn(ev => {
    quiet(ev);
    const h = openSubject();
    closePop({ back: true });
    if (h) { const id = mailId(h); if (id) openMail.add(id); loadAnyway(tally(h).els); }
    dirty();
  }));
  // Unblock and open: this link, as the email wrote it, from now until this page is next loaded.
  askBtn.addEventListener('click', guardFn(ev => {
    quiet(ev);
    const f = askFor;
    closeAsk();
    if (!f) return;
    freed.add(f.link);
    if (f.a.isConnected) f.a.click(); else go(f.link);
    dirty();
  }));
  pauseBtn.addEventListener('click', guardFn(ev => { quiet(ev); pause(PAUSE_MIN); }));
  resumeBtn.addEventListener('click', guardFn(ev => { quiet(ev); pause(0); }));

  // ---- watching Gmail's page ----
  const watch = new MutationObserver(guardFn(records => {
    if (!alive()) return stop();
    if (!paused()) {
      for (const r of records) {
        if (r.type === 'attributes') consider(r.target);
        else for (const n of r.addedNodes) if (n.nodeType === 1 && n !== chipHost && n !== topHost) scan(n);
      }
      if (waiting.size) recheck();
    }
    dirty(); // the open conversation may have changed
  }));
  // A picture this did not see being put on the page, and one that failed after it was let through.
  const onError = guardFn(ev => { const el = ev.target; if (el?.localName === 'img' && el.complete && !el.naturalWidth && !paused()) picture(el, true); });
  // A picture that was let through and turned out to be a single pixel: said in the box, so the count is honest.
  const onLoad = guardFn(ev => {
    const el = ev.target, st = el?.localName === 'img' ? known.get(el) : null;
    if (!st) return;
    // Held, and it loaded all the same: it was let through earlier in this Chrome session (Unblock this email).
    if (st.state === 'held' || st.state === 'wait') { st.state = 'ok'; st.held = []; st.forced = true; waiting.delete(el); return dirty(); }
    if (st.state !== 'ok' || st.tiny || st.forced || el.naturalWidth > 3 || el.naturalHeight > 3) return;
    const p = T.proxied(st.key);
    if (p && p.host && !T.spacerLike(p)) { st.tiny = true; dirty(); }
  });
  const onMessage = (msg, sender, reply) => {
    if (sender?.id !== chrome.runtime.id || (msg?.type !== 'pocketGmailBlock' && msg?.type !== 'pocketGmailBlockOff')) return false;
    reply({ ok: true });
    if (msg.type === 'pocketGmailBlockOff') stop({ letGo: true }); else guard(() => setPause(msg.pausedUntil));
    return false;
  };

  window.addEventListener('click', onLink, true);
  window.addEventListener('auxclick', onLink, true);
  globalThis.pocketBlockStop = stopAll;
  say({ type: 'gmailBlockHello' }).then(res => {
    if (dead) return;
    if (!res || res.on !== true) return stop();
    guard(() => {
      on = true; pausedUntil = Number(res.pausedUntil) || 0;
      mine = typeof res.own === 'string' && /^https?:\/\/[^/]+\/o\/$/.test(res.own) ? res.own : '';
      chrome.runtime.onMessage.addListener(onMessage);
      document.addEventListener('error', onError, true);
      document.addEventListener('load', onLoad, true);
      document.addEventListener('click', recheck, true);
      document.addEventListener('keyup', recheck, true);
      watch.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset', 'background'] });
      if (!paused()) scan(document.documentElement);
      paint();
    });
  });
})();
