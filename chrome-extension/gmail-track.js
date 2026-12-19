// Pocket for Chrome: Track emails I send (0.10.0). Runs in Gmail's page, only while the owner has it turned on in Options.
//
// When the owner sends an email, a tracking picture addressed to their own Pocket goes into it, and the worker is told
// the email's token, subject and recipients (never its text). A small switch beside Send turns that off for one email.
// An open conversation whose email is tracked says beside its subject whether it was opened.
//
// The owner's own opens must not count. Gmail's page never asks Pocket for one of these pictures (a rule the worker
// keeps), and when this script sees one in an open conversation (a sent email before Pocket's clean copy replaced it,
// or one quoted in a reply) it says so, and Pocket takes back an open it counted in that moment.
//
// It reads, from Gmail's page: the message being written (to put the picture in), its subject and recipients, the open
// conversation's id and the mailbox address. Nothing else, and it changes nothing but the message being sent.
(() => {
  'use strict';
  if (window.top !== window) return;
  const NOTE_ID = 'pocket-for-chrome-gmail-track', SWITCH = 'data-pocket-for-chrome-track';
  const STATUS_ID = 'pocket-for-chrome-gmail-open', BLOCK_ID = 'pocket-for-chrome-gmail-block';
  try { globalThis.pocketTrackStop?.(); } catch { } // an earlier copy in this page
  document.getElementById(NOTE_ID)?.remove();
  for (const el of document.querySelectorAll(`[${SWITCH}]`)) el.remove();

  const SUBJECT = 'h2[data-legacy-thread-id],h2[data-thread-perm-id]';
  const BODY = 'div[contenteditable="true"][g_editable="true"], div[contenteditable="true"][aria-label="Message Body"]';
  const SEND = '[role="button"].aoO, [role="button"][data-tooltip^="Send"], [role="button"][aria-label^="Send"]';
  const QUOTE = '.gmail_quote, .gmail_extra, blockquote';
  const HEX = /^[0-9a-f]{12,20}$/, TOKEN = '[A-Za-z0-9_-]{22}';
  const ADDRESS = /^[a-z0-9_][a-z0-9._+-]{0,63}@[a-z0-9](?:[a-z0-9.-]{0,180}[a-z0-9])?\.[a-z]{2,24}$/i;
  const SLOW_MS = 60_000, SEEN_MS = 45_000;

  let on = false, base = '', threads = {}, dead = false, ownRe = null;
  let moT = 0, pollT = 0;
  const composes = new Map(); // a message body being written -> { body, root, token, off, host, parts, told }
  const asked = new Set();    // conversations whose count was asked for again after Pocket was told of a picture in them
  const seenAt = new Map();   // one of the owner's own tracking pictures in an open conversation -> when Pocket was last told

  const alive = () => { try { return !dead && Boolean(chrome.runtime?.id); } catch { return false; } };
  const say = msg => chrome.runtime.sendMessage(msg).then(r => (r?.ok ? r.value : null), () => null);
  const account = () => { const all = document.title.match(/[^\s@<>"()]+@[^\s@<>"()]+\.[a-z]{2,24}/gi); return all ? all[all.length - 1] : ''; };
  const shown = el => Boolean(el && el.isConnected && el.getClientRects().length);
  const hexOf = perm => { const m = /thread-f:(\d+)$/.exec(perm || ''); try { return m ? BigInt(m[1]).toString(16) : ''; } catch { return ''; } };
  function idOf(h) {
    const legacy = h?.getAttribute('data-legacy-thread-id') || '';
    if (HEX.test(legacy)) return legacy;
    const hex = hexOf(h?.getAttribute('data-thread-perm-id'));
    return HEX.test(hex) ? hex : '';
  }
  const openSubject = () => [...document.querySelectorAll(SUBJECT)].find(shown) || null;

  // ---- the owner's own tracking picture ----
  function newToken() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  // The token of one of Pocket's own pictures, from its address as written or as Google's proxy carries it, or ''.
  function tokenOf(img) {
    if (!ownRe) return '';
    const m = ownRe.exec(img.getAttribute('src') || '') || ownRe.exec(img.getAttribute('data-src') || '');
    return m ? m[1] : '';
  }
  const ownIn = root => [...root.querySelectorAll('img')].map(img => ({ img, token: tokenOf(img) })).filter(o => o.token);

  // ---- a message being written ----
  const labelOf = b => (b.getAttribute('data-tooltip') || b.getAttribute('aria-label') || b.textContent || '').trim();
  // Send, or Send and archive. Not "Send feedback", and not the arrow beside Send (scheduled sends are not tracked).
  const isSend = b => b.matches(SEND) && (b.classList.contains('aoO') || /^Send\b/.test(labelOf(b))) && !/feedback|options|schedule|later/i.test(labelOf(b));
  const sendsIn = n => [...n.querySelectorAll(SEND)].filter(isSend);
  // The window (or the reply box) a body belongs to: the nearest thing around it that also holds its Send button.
  function rootOf(body) {
    for (let n = body.parentElement, i = 0; n && i < 30 && n !== document.body; n = n.parentElement, i++) {
      if (sendsIn(n).length) return n.querySelectorAll(BODY).length === 1 ? n : null;
    }
    return null;
  }
  function recipientsOf(c) {
    const out = [], add = (address, name) => { address = String(address || '').trim(); if (ADDRESS.test(address)) out.push({ address, name: String(name || '').trim().slice(0, 80) }); };
    for (const el of c.root.querySelectorAll('[data-hovercard-id], span[email], [data-email]')) {
      if (c.body.contains(el)) continue;
      add(el.getAttribute('data-hovercard-id') || el.getAttribute('email') || el.getAttribute('data-email'), el.getAttribute('data-name') || el.getAttribute('name') || el.textContent);
    }
    for (const el of c.root.querySelectorAll('input[name="to"], input[name="cc"], input[name="bcc"]')) {
      for (const part of String(el.value || '').split(',')) {
        const m = /^\s*(?:"?([^"<]*)"?\s*)?<([^<>\s]+)>\s*$/.exec(part);
        if (m) add(m[2], m[1]); else add(part, '');
      }
    }
    return out.slice(0, 40);
  }
  function subjectOf(c) {
    const typed = c.root.querySelector('input[name="subjectbox"]')?.value;
    if (typed) return String(typed).slice(0, 300);
    const h = inline(c) ? openSubject() : null;
    return h ? (/^(re|fwd?):/i.test(h.textContent.trim()) ? '' : 'Re: ') + h.textContent.trim().slice(0, 290) : '';
  }
  // A reply written inside the open conversation (not a separate window): that conversation is the email's.
  const inline = c => Boolean(c.root.closest('[role="main"]')) && Boolean(openSubject());
  const threadOf = c => (inline(c) ? idOf(openSubject()) : '');

  // The send itself (the pointer comes up on Send, or the shortcut): the picture goes into the message now, before
  // Gmail's own button hears of it and reads the message. Not when the pointer goes down: a change to the message then
  // can move Send out from under the pointer, and Chrome would give the click to nobody.
  // Earlier pictures of Pocket's in quoted text come out, so an old email's count is not this one's.
  function prepare(c) {
    for (const o of ownIn(c.body)) if (o.img.closest(QUOTE)) o.img.remove();
    const mine = ownIn(c.body);
    if (c.off || !on || !base) { for (const o of mine) o.img.remove(); c.token = ''; return; }
    if (mine.length) { c.token = mine[0].token; for (const o of mine.slice(1)) o.img.remove(); return; } // a send that was undone: the same picture goes again
    c.token = newToken();
    const img = document.createElement('img');
    img.setAttribute('src', `${base}/o/${c.token}.gif`);
    img.setAttribute('width', '1'); img.setAttribute('height', '1'); img.setAttribute('alt', '');
    img.style.cssText = 'display:block;border:0;width:1px;height:1px;';
    const quote = c.body.querySelector(QUOTE);
    if (quote) quote.before(img); else c.body.append(img);
  }
  // The send itself: Pocket is told which email this picture is in.
  function confirm(c) {
    if (!c.token || (c.told === c.token && Date.now() - c.toldAt < 3000)) return;
    c.told = c.token; c.toldAt = Date.now();
    const thread = threadOf(c);
    say({ type: 'gmailTrack', state: 'sent', token: c.token, account: account(), subject: subjectOf(c), to: recipientsOf(c), ...(thread ? { thread } : {}) });
    clearTimeout(pollT); pollT = setTimeout(guardFn(() => refresh(true)), 5000);
  }
  function composeAt(node) {
    if (!(node instanceof Element)) return null;
    for (const c of composes.values()) if (c.root.contains(node)) return c;
    return null;
  }
  function onUp(ev) {
    const b = ev.target instanceof Element ? ev.target.closest(SEND) : null, c = b && isSend(b) ? composeAt(b) : null;
    if (c) prepare(c);
  }
  function onClick(ev) {
    const b = ev.target instanceof Element ? ev.target.closest(SEND) : null, c = b && isSend(b) ? composeAt(b) : null;
    if (c) { prepare(c); confirm(c); }
  }
  function onKey(ev) {
    if (ev.isComposing) return;
    const c = composeAt(ev.target);
    if (!c) return;
    const b = ev.target.closest(SEND);
    const shortcut = ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && !ev.altKey;
    const pressed = b && isSend(b) && (ev.key === 'Enter' || ev.key === ' ') && !ev.ctrlKey && !ev.metaKey && !ev.altKey;
    if (shortcut || pressed) { prepare(c); confirm(c); }
  }

  // ---- what is drawn: the switch beside Send, and the note beside an open conversation's subject ----
  const SHEET = `
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .t { --ink: #444746; --clay: #b3512f; display: contents; }
    .t[data-dark] { --ink: #c4c7c5; --clay: #f0a488; }
    button { margin: 0; padding: 0; font: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
    button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    svg { flex: none; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .sw { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border: 0; border-radius: 50%; background: transparent; color: var(--ink); transition: background-color 120ms ease-out; }
    .sw:hover { background: color-mix(in srgb, var(--ink) 10%, transparent); }
    .sw[aria-pressed="true"] { background: color-mix(in srgb, var(--ink) 12%, transparent); }
    .sw[aria-pressed="true"]:hover { background: color-mix(in srgb, var(--ink) 20%, transparent); }
    .sw[aria-pressed="false"] { opacity: 0.62; }
    .sw .slash { display: none; }
    .sw[aria-pressed="false"] .slash { display: inline; }
    .note { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 12px 0 7px; border-radius: 14px; background: color-mix(in srgb, var(--ink) 10%, transparent); color: var(--ink); font-size: 12px; font-weight: 500; line-height: 1; letter-spacing: 0.01em; white-space: nowrap; cursor: default; }
    .note svg { width: 18px; height: 18px; stroke-width: 2; }
    .note[data-opened] { background: color-mix(in srgb, var(--clay) 14%, transparent); color: var(--clay); }
    @media (prefers-reduced-motion: reduce) { .sw { transition: none; } }
  `;
  let sheet = null;
  try { sheet = new CSSStyleSheet(); sheet.replaceSync(SHEET); } catch { sheet = null; }
  const SVG = 'http://www.w3.org/2000/svg';
  function glyph(paths, slash = false) {
    const s = document.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    for (const d of paths) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); s.append(p); }
    if (slash) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', 'M4.5 4.5l15 15'); p.setAttribute('class', 'slash'); s.append(p); }
    return s;
  }
  const EYE = ['M2.5 12C3.9 8.2 7.6 5.5 12 5.5s8.1 2.7 9.5 6.5c-1.4 3.8-5.1 6.5-9.5 6.5S3.9 15.8 2.5 12z', 'M12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z'];
  const make = (tag, cls, ...kids) => { const n = document.createElement(tag); if (cls) n.className = cls; n.append(...kids); return n; };
  function rooted(el, ...kids) {
    const root = el.attachShadow({ mode: 'closed' }), t = make('div', 't', ...kids);
    if (sheet) { try { root.adoptedStyleSheets = [sheet]; } catch { sheet = null; } }
    if (!sheet) { const st = document.createElement('style'); st.textContent = SHEET; root.append(st); }
    root.append(t);
    return t;
  }
  const fence = el => { for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick', 'keydown', 'keyup', 'keypress']) el.addEventListener(type, ev => ev.stopPropagation()); };
  function rgbOf(color) {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?/.exec(color || '');
    if (!m) return null;
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]) };
  }
  const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  function darkAt(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = rgbOf(getComputedStyle(n).backgroundColor);
      if (c && c.a >= 0.5) return lum(c) < 0.4;
    }
    return matchMedia('(prefers-color-scheme: dark)').matches;
  }
  const font = getComputedStyle(document.body).fontFamily || '"Google Sans", Roboto, Helvetica, Arial, sans-serif';

  const SAY_ON = 'Tracking this email: Pocket tells you when it is opened. Click to send this one without tracking.';
  const SAY_OFF = 'Not tracking this email. Click to track it.';
  function dress(c) {
    const b = c.parts.button;
    b.setAttribute('aria-pressed', c.off ? 'false' : 'true');
    b.title = c.off ? SAY_OFF : SAY_ON;
    b.setAttribute('aria-label', c.off ? 'Track this email: off' : 'Track this email: on');
  }
  function makeSwitch(c) {
    const host = make('span'), b = make('button', 'sw', glyph(EYE, true));
    b.type = 'button';
    host.setAttribute(SWITCH, '');
    host.style.cssText = `display:inline-flex;align-items:center;vertical-align:middle;margin:0 0 0 4px;font-family:${font};`;
    const t = rooted(host, b);
    fence(host);
    b.addEventListener('click', guardFn(() => {
      c.off = !c.off;
      if (c.off) { for (const o of ownIn(c.body)) if (!o.img.closest(QUOTE)) o.img.remove(); c.token = ''; }
      dress(c);
    }));
    c.host = host; c.parts = { button: b, t };
    dress(c);
  }
  function placeSwitch(c) {
    const send = sendsIn(c.root)[0];
    if (!send || !on) { c.host?.remove(); return; }
    if (!c.host) makeSwitch(c);
    const group = send.parentElement && send.parentElement !== c.root && !send.parentElement.contains(c.body) ? send.parentElement : send;
    if (group.nextElementSibling !== c.host) group.after(c.host);
    c.parts.t.toggleAttribute('data-dark', darkAt(send.parentElement || send));
  }
  function scanComposes() {
    for (const [body, c] of composes) if (!body.isConnected || !c.root.isConnected) { c.host?.remove(); composes.delete(body); }
    for (const body of document.querySelectorAll(BODY)) {
      let c = composes.get(body);
      if (!c) {
        const root = rootOf(body);
        if (!root) continue;
        c = { body, root, token: '', off: false, host: null, parts: null, told: '', toldAt: 0 };
        composes.set(body, c);
        // A message that already carries its picture: a send that was undone, or one that never went. Not sent, as far
        // as Pocket should count: it goes back to waiting until it is sent again.
        const mine = ownIn(body).filter(o => !o.img.closest(QUOTE));
        if (mine.length && on) { c.token = mine[0].token; say({ type: 'gmailTrack', state: 'unsent', token: c.token, account: account() }); }
      }
      placeSwitch(c);
    }
  }

  const noteHost = make('span');
  noteHost.id = NOTE_ID;
  noteHost.style.cssText = `display:inline-flex;align-items:center;vertical-align:middle;font-family:${font};`;
  const noteWord = make('span', ''), note = make('span', 'note', glyph(EYE), noteWord), noteT = rooted(noteHost, note);
  note.setAttribute('role', 'status');
  const when = iso => {
    const d = new Date(iso), now = new Date();
    if (Number.isNaN(d.getTime())) return '';
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
  };
  function placeNote() {
    const h = on ? openSubject() : null, t = h ? threads[idOf(h)] : null;
    if (!t) { noteHost.remove(); return; }
    const last = t.opens ? when(t.last) : '';
    const text = t.opens ? `Opened ${t.opens === 1 ? 'once' : t.opens + ' times'}${last ? ' · last ' + last : ''}` : 'Not opened yet';
    if (noteWord.textContent !== text) noteWord.textContent = text;
    note.toggleAttribute('data-opened', t.opens > 0);
    note.title = t.opens ? 'Pocket counted these opens of the email you sent. Opening it yourself is not counted.' : 'Pocket is tracking the email you sent. Nobody has opened it yet.';
    let after = h;
    for (let n = h.nextElementSibling; n && (n.id === STATUS_ID || n.id === BLOCK_ID); n = n.nextElementSibling) after = n;
    const margin = after === h ? '0 8px 0 10px' : '0 8px 0 0';
    if (noteHost.style.margin !== margin) noteHost.style.margin = margin;
    if (after.nextElementSibling !== noteHost) after.after(noteHost);
    noteT.toggleAttribute('data-dark', darkAt(h));
  }
  // One of the owner's own tracking pictures is on the page, outside a message being written: Pocket is told, so the
  // open it may have counted a moment ago is taken back, and told again while the picture stays in view.
  function scanSeen() {
    if (!on || document.visibilityState !== 'visible') return;
    const h = openSubject(), main = h?.closest('[role="main"]') || null;
    if (!main) return;
    const now = Date.now(), tell = [];
    for (const o of ownIn(main)) {
      if (o.img.closest(BODY)) continue;
      if (now - (seenAt.get(o.token) || 0) < SEEN_MS) continue;
      seenAt.set(o.token, now); tell.push(o.token);
    }
    if (seenAt.size > 400) for (const k of [...seenAt.keys()].slice(0, 200)) seenAt.delete(k);
    const thread = idOf(h);
    if (!tell.length) return;
    // Pocket may have learned just now which conversation this email is in: ask once more, so the note can say.
    say({ type: 'gmailTrackSeen', tokens: tell.slice(0, 50), account: account(), ...(thread ? { thread } : {}) })
      .then(r => { if (r?.ok && thread && !threads[thread] && !asked.has(thread)) { asked.add(thread); if (asked.size > 200) asked.clear(); guardFn(() => refresh(true))(); } });
  }

  function paintAll() { scanComposes(); placeNote(); scanSeen(); }
  function take(res) {
    const was = on;
    on = res?.on === true && typeof res.base === 'string' && res.base !== '';
    base = on ? res.base : '';
    threads = on && res.threads && typeof res.threads === 'object' ? res.threads : {};
    ownRe = on ? new RegExp('(?:^|#)' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/o/(' + TOKEN + ')\\.gif$') : null;
    if (was !== on || on) paintAll();
  }
  async function refresh(fresh = false) {
    clearTimeout(pollT);
    if (!alive()) return stop();
    const res = await say({ type: 'gmailTrackHello', account: account(), fresh });
    if (dead) return;
    if (!res || res.ready !== true) return stop(); // turned off in Options, or the worker is gone
    guard(() => take(res));
    if (document.visibilityState === 'visible') pollT = setTimeout(guardFn(() => refresh()), SLOW_MS);
  }

  // ---- stopping ----
  function stop() {
    if (dead) return;
    dead = true;
    clearTimeout(moT); clearTimeout(pollT); clearInterval(seenT);
    watch.disconnect();
    window.removeEventListener('pointerup', onUpG, true);
    window.removeEventListener('mouseup', onUpG, true);
    window.removeEventListener('click', onClickG, true);
    window.removeEventListener('keydown', onKeyG, true);
    document.removeEventListener('visibilitychange', onVisible);
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch { }
    for (const c of composes.values()) c.host?.remove();
    composes.clear();
    noteHost.remove();
    if (globalThis.pocketTrackStop === stop) delete globalThis.pocketTrackStop;
  }
  // Something on Gmail's page was not what this expects: stop, and say so, so the worker does not put it straight back.
  function fail() { if (dead) return; stop(); say({ type: 'gmailTrackBye' }); }
  function guard(fn) { try { fn(); } catch (err) { console.warn('Pocket for Chrome: Track emails I send stopped in this tab.', err); fail(); } }
  function guardFn(fn) { return (...a) => { if (!dead) guard(() => fn(...a)); }; }
  const onUpG = guardFn(onUp), onClickG = guardFn(onClick), onKeyG = guardFn(onKey);
  const onVisible = guardFn(() => { if (document.visibilityState === 'visible') refresh(); else clearTimeout(pollT); });
  const watch = new MutationObserver(() => { if (!moT) moT = setTimeout(guardFn(() => { moT = 0; if (!alive()) return stop(); paintAll(); }), 150); });
  const onMessage = (msg, sender, reply) => {
    if (sender?.id !== chrome.runtime.id || (msg?.type !== 'pocketGmailTrackOff' && msg?.type !== 'pocketGmailTrackNews')) return false;
    reply({ ok: true });
    if (msg.type === 'pocketGmailTrackOff') stop(); else refresh(true);
    return false;
  };
  const seenT = setInterval(guardFn(scanSeen), 15_000);

  globalThis.pocketTrackStop = stop;
  say({ type: 'gmailTrackHello', account: account(), first: true, fresh: true }).then(res => {
    if (dead) return;
    if (!res || res.ready !== true) return stop();
    guard(() => {
      chrome.runtime.onMessage.addListener(onMessage);
      window.addEventListener('pointerup', onUpG, true);
      window.addEventListener('mouseup', onUpG, true);
      window.addEventListener('click', onClickG, true);
      window.addEventListener('keydown', onKeyG, true);
      document.addEventListener('visibilitychange', onVisible);
      watch.observe(document.body, { childList: true, subtree: true });
      take(res);
      pollT = setTimeout(guardFn(() => refresh()), SLOW_MS);
    });
  });
})();
