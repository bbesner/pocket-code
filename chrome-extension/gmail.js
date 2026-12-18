// Pocket for Chrome 0.7.0: Add to Pocket Inbox in Gmail.
// Chrome runs this in Gmail (https://mail.google.com) only after the owner turned it on in the extension's Options. It
// adds three ways to put a conversation on the owner's Pocket Inbox: a button on the row the pointer is on, a button
// beside the subject of an open conversation, and the shortcut (which sends the ticked rows, else the open
// conversation, else the row the pointer is on).
// What it reads from Gmail's page: the id of a conversation (an attribute Gmail puts on its row and on its subject) and
// the mailbox address in the tab's title. Nothing else: no subject, sender or text of an email. Both go to the
// extension's worker, which sends them to the owner's own Pocket with this browser's token; the token never comes here.
// What it changes on Gmail's page: one element of its own on top of the page (the row button and the notice), and one
// beside an open conversation's subject. It never touches Gmail's own controls. If Gmail's page is not what this
// expects, the buttons do not appear and nothing else happens.
(() => {
  'use strict';
  if (window.top !== window) return;
  const HOST_ID = 'pocket-for-chrome-gmail', OPEN_ID = 'pocket-for-chrome-gmail-open';
  for (const id of [HOST_ID, OPEN_ID]) document.getElementById(id)?.remove(); // an earlier copy's, left when the extension was updated

  const THREAD = '[data-legacy-thread-id],[data-thread-id]';
  const HEX = /^[0-9a-f]{12,20}$/;
  const MAX = 20, ROW_MAX = 140, PATCH = 36;
  const NAME = 'Add to Pocket Inbox';
  const sent = new Set(), pending = new Set(); // conversation ids, for this page's life
  let dead = false, hovered = null, raf = 0, hideT = 0, toastT = 0, moT = 0;

  const alive = () => { try { return !dead && Boolean(chrome.runtime?.id) && host.isConnected; } catch { return false; } };

  // ---- reading Gmail's page: conversation ids only ----
  const hexOf = perm => { const m = /thread-f:(\d+)$/.exec(perm || ''); try { return m ? BigInt(m[1]).toString(16) : ''; } catch { return ''; } };
  const pick = (node, sel) => (node.matches?.(sel) ? node : node.querySelector?.(sel));
  function idIn(node) {
    let id = pick(node, '[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id') || '';
    if (!HEX.test(id)) {
      const b = pick(node, '[data-thread-id],[data-thread-perm-id]');
      id = hexOf(b?.getAttribute('data-thread-id') || b?.getAttribute('data-thread-perm-id'));
    }
    return HEX.test(id) ? id : '';
  }
  const shown = el => Boolean(el && el.isConnected && el.getClientRects().length);
  const SUBJECT = 'h2[data-legacy-thread-id],h2[data-thread-perm-id]';
  // A row of the conversation list. (An open conversation sits in a table too: its row holds the subject heading.)
  function listRow(node) {
    const tr = node?.closest?.('tr');
    return tr && tr.querySelector(THREAD) && !tr.querySelector(SUBJECT) ? tr : null;
  }
  function openSubject() {
    for (const h of document.querySelectorAll(SUBJECT)) if (shown(h) && idIn(h)) return h;
    return null;
  }
  function tickedIds() {
    const rows = [...document.querySelectorAll('tr [role="checkbox"][aria-checked="true"]')].map(b => listRow(b)).filter(shown);
    return [...new Set(rows.map(idIn).filter(Boolean))];
  }
  const account = () => /[^\s@<>"()]+@[^\s@<>"()]+\.[a-z]{2,24}/i.exec(document.title)?.[0] || '';

  // ---- colours taken from the page, so the buttons sit in any Gmail theme ----
  function rgbOf(color) {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?/.exec(color || '');
    if (!m) return null;
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: +m[1], g: +m[2], b: +m[3], a };
  }
  const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  // The colour behind an element: the first painted background going up, laid over white or black when it is see-through.
  function surfaceOf(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = rgbOf(getComputedStyle(n).backgroundColor);
      if (!c || c.a < 0.05) continue;
      if (c.a >= 0.98) return c;
      const under = lum(c) < 0.4 ? 0 : 255, mix = v => Math.round(v * c.a + under * (1 - c.a));
      return { r: mix(c.r), g: mix(c.g), b: mix(c.b), a: 1 };
    }
    return matchMedia('(prefers-color-scheme: dark)').matches ? { r: 31, g: 31, b: 31, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
  }
  const css = c => `rgb(${c.r}, ${c.g}, ${c.b})`;
  const inkFor = dark => ({ ink: dark ? '#c4c7c5' : '#444746', clay: dark ? '#d97757' : '#c4623f' });

  // ---- this script's own elements ----
  const SHEET = `
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    button { margin: 0; font: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
    button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
    svg { flex: none; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    [data-state="sending"] svg { opacity: 0.45; }
    [data-state="sent"] svg { color: var(--clay); }

    .row { position: fixed; display: none; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 0; background: var(--bg); color: var(--ink); pointer-events: auto; }
    .row[data-on] { display: flex; }
    .row .dot { display: flex; align-items: center; justify-content: center; width: var(--dot); height: var(--dot); border-radius: 50%; transition: background-color 120ms ease-out; }
    .row:hover .dot { background: color-mix(in srgb, currentColor 12%, transparent); }
    .row:active .dot { background: color-mix(in srgb, currentColor 20%, transparent); }

    .open { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 12px 0 6px; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius: 14px; background: transparent; color: var(--ink); font-size: 12px; font-weight: 500; line-height: 1; letter-spacing: 0.01em; white-space: nowrap; transition: background-color 120ms ease-out; }
    .open:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
    .open:active { background: color-mix(in srgb, currentColor 14%, transparent); }
    .open:focus-visible { outline-offset: 2px; }
    .open svg { width: 18px; height: 18px; }

    .toast { position: fixed; left: 50%; bottom: 24px; display: flex; align-items: center; min-height: 48px; max-width: min(640px, calc(100vw - 32px)); padding: 6px 6px 6px 16px; border-radius: 4px; background: var(--toast-bg); color: var(--toast-ink); font-size: 14px; line-height: 20px; letter-spacing: 0.01em; box-shadow: 0 3px 5px -1px rgba(0, 0, 0, 0.2), 0 6px 10px rgba(0, 0, 0, 0.14), 0 1px 18px rgba(0, 0, 0, 0.12); opacity: 0; visibility: hidden; transform: translate(-50%, 8px); pointer-events: none; transition: opacity 150ms cubic-bezier(0.2, 0, 0, 1), transform 150ms cubic-bezier(0.2, 0, 0, 1), visibility 0s 150ms; }
    .toast[data-on] { opacity: 1; visibility: visible; transform: translate(-50%, 0); pointer-events: auto; transition-delay: 0s; }
    .toast .text { padding: 8px 10px 8px 0; overflow-wrap: anywhere; }
    .toast button { flex: none; min-height: 36px; padding: 0 12px; border: 0; border-radius: 4px; background: transparent; color: var(--toast-act); font-size: 14px; font-weight: 500; line-height: 20px; }
    .toast button:hover { background: color-mix(in srgb, currentColor 14%, transparent); }
    .toast .x { display: flex; align-items: center; justify-content: center; width: 36px; padding: 0; color: var(--toast-ink); }
    .toast .x svg { width: 18px; height: 18px; }
    @media (prefers-reduced-motion: reduce) { .toast, .row .dot, .open { transition: none; } .toast { transform: translate(-50%, 0); } }
  `;
  const SVG = 'http://www.w3.org/2000/svg';
  function glyph(paths) {
    const s = document.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    for (const d of paths) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); s.append(p); }
    return s;
  }
  const mark = () => glyph(['M6 7l6 5-6 5', 'M13.5 17H19']); // Pocket's prompt mark
  const make = (tag, cls, ...kids) => { const n = document.createElement(tag); if (cls) n.className = cls; n.append(...kids); return n; };
  function rooted(el) {
    const root = el.attachShadow({ mode: 'closed' });
    try { const sheet = new CSSStyleSheet(); sheet.replaceSync(SHEET); root.adoptedStyleSheets = [sheet]; }
    catch { const st = document.createElement('style'); st.textContent = SHEET; root.append(st); }
    return root;
  }
  const font = getComputedStyle(document.body).fontFamily || '"Google Sans", Roboto, Helvetica, Arial, sans-serif';

  // On top of the page: the row button and the notice. It takes no room and no clicks except on those two.
  const host = make('div');
  host.id = HOST_ID;
  host.style.cssText = `position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483000; pointer-events: none; font-family: ${font};`;
  const top = rooted(host);
  const rowBtn = make('button', 'row', make('span', 'dot', mark()));
  rowBtn.type = 'button';
  const toastText = make('span', 'text'), toastOpen = make('button', 'act', 'Open Pocket'), toastX = make('button', 'x', glyph(['M7 7l10 10', 'M17 7L7 17']));
  toastOpen.type = toastX.type = 'button';
  toastX.setAttribute('aria-label', 'Close');
  const toastEl = make('div', 'toast', toastText, toastOpen, toastX);
  toastEl.setAttribute('role', 'status');
  top.append(rowBtn, toastEl);
  document.documentElement.append(host);

  // Beside an open conversation's subject.
  const openHost = make('span');
  openHost.id = OPEN_ID;
  openHost.style.cssText = 'display: inline-block; margin: 0 0 0 10px; vertical-align: middle; font-size: 12px; line-height: 1;';
  const openLabel = make('span', '', NAME), openBtn = make('button', 'open', mark(), openLabel);
  openBtn.type = 'button';
  rooted(openHost).append(openBtn);

  const stateOf = id => (pending.has(id) ? 'sending' : sent.has(id) ? 'sent' : '');
  const titleOf = state => (state === 'sent' ? 'Added to Pocket Inbox' : state === 'sending' ? 'Adding to Pocket Inbox' : NAME);
  function tint(btn, around) {
    const bg = surfaceOf(around), c = inkFor(lum(bg) < 0.4);
    btn.style.setProperty('--bg', css(bg)); btn.style.setProperty('--ink', c.ink); btn.style.setProperty('--clay', c.clay);
  }
  function paint() {
    if (hovered) { const s = stateOf(hovered.id); rowBtn.dataset.state = s; rowBtn.title = titleOf(s); rowBtn.setAttribute('aria-label', titleOf(s)); }
    if (openHost.isConnected) { const s = stateOf(openHost.dataset.thread || ''); openBtn.dataset.state = s; openLabel.textContent = titleOf(s); }
  }

  // ---- the row the pointer is on ----
  function hide() { clearTimeout(hideT); cancelAnimationFrame(raf); hovered = null; rowBtn.removeAttribute('data-on'); }
  const hideSoon = () => { clearTimeout(hideT); hideT = setTimeout(hide, 160); }; // time to travel from the row to the button
  function show(row) {
    const id = idIn(row);
    if (!id) return hide();
    clearTimeout(hideT);
    hovered = { row, id };
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      if (!hovered || hovered.row !== row || !row.isConnected) return;
      const r = row.getBoundingClientRect();
      if (r.width < 320 || r.height < 18 || r.height > ROW_MAX) return hide();
      // Left of Gmail's own row buttons (Archive, Delete, Mark as unread, Snooze) when they can be found, else where they are.
      const bar = [...row.querySelectorAll('[role="toolbar"]')].map(t => t.getBoundingClientRect()).find(b => b.width > 20 && b.height > 0 && b.right <= r.right + 2 && b.left > r.left + r.width / 2);
      const left = Math.max(r.left + 120, Math.round(bar ? bar.left - PATCH - 2 : r.right - 196 - PATCH));
      const h = Math.round(r.height) - 2; // a pixel short at the top and bottom: the row's own hover outline stays whole
      rowBtn.style.left = left + 'px'; rowBtn.style.top = Math.round(r.top) + 1 + 'px'; rowBtn.style.width = PATCH + 'px'; rowBtn.style.height = h + 'px';
      rowBtn.style.setProperty('--dot', Math.max(20, Math.min(32, h)) + 'px');
      tint(rowBtn, row);
      paint();
      rowBtn.setAttribute('data-on', '');
    });
  }
  function onOver(ev) {
    if (!alive()) return teardown();
    if (ev.target === host) return void clearTimeout(hideT); // on the button itself
    const row = listRow(ev.target);
    if (row) { clearTimeout(hideT); if (!hovered || hovered.row !== row) show(row); } else if (hovered) hideSoon();
  }
  const onOut = ev => { if (!ev.relatedTarget && hovered) hideSoon(); }; // the pointer left the window
  const onMove = () => { if (hovered) hide(); };

  // ---- the open conversation ----
  function placeOpen() {
    const h = openSubject();
    if (!h) { openHost.remove(); delete openHost.dataset.thread; return; }
    if (h.nextElementSibling !== openHost) h.after(openHost);
    openHost.dataset.thread = idIn(h);
    const c = inkFor(lum(surfaceOf(h)) < 0.4);
    openBtn.style.setProperty('--ink', c.ink); openBtn.style.setProperty('--clay', c.clay);
    paint();
  }
  const watch = new MutationObserver(() => { if (!moT) moT = setTimeout(() => { moT = 0; if (alive()) placeOpen(); else teardown(); }, 250); });

  // ---- the notice ----
  function hideToast() { clearTimeout(toastT); toastEl.removeAttribute('data-on'); }
  function toast({ tone = 'ok', text = '', path = '' }) {
    clearTimeout(toastT);
    const dark = lum(surfaceOf(document.body)) < 0.4; // the notice is the page's inverse, as Gmail's own is
    toastEl.style.setProperty('--toast-bg', dark ? '#e3e3e3' : '#2f2f2f'); toastEl.style.setProperty('--toast-ink', dark ? '#1f1f1f' : '#f2f2f2');
    toastEl.style.setProperty('--toast-act', dark ? '#9a3f22' : '#efa081');
    toastEl.dataset.tone = tone === 'err' ? 'err' : 'ok';
    toastEl.setAttribute('aria-live', tone === 'err' ? 'assertive' : 'polite');
    toastText.textContent = String(text).slice(0, 400);
    toastOpen.hidden = !path; toastOpen.dataset.path = path || '';
    toastEl.setAttribute('data-on', '');
    toastT = setTimeout(hideToast, tone === 'err' ? 10_000 : 6000);
  }
  const GONE = 'Pocket for Chrome was updated or turned off. Reload this Gmail tab to use Add to Pocket Inbox.';

  // ---- sending ----
  async function send(ids) {
    ids = ids.filter(id => HEX.test(id) && !pending.has(id));
    if (!ids.length) return;
    if (!alive()) { toast({ tone: 'err', text: GONE }); return teardown({ keepToast: true }); }
    for (const id of ids) pending.add(id);
    paint();
    let res = null;
    try { res = await chrome.runtime.sendMessage({ type: 'gmailSend', threads: ids, account: account() }); } catch { res = null; }
    for (const id of ids) pending.delete(id);
    if (!res?.ok || !res.value) {
      paint();
      let there = false; try { there = Boolean(chrome.runtime?.id); } catch { there = false; }
      toast({ tone: 'err', text: there ? (res?.error ? String(res.error) : 'Pocket for Chrome did not answer. Try again.') : GONE });
      return there ? undefined : teardown({ keepToast: true });
    }
    for (const id of [].concat(res.value.sent || [])) if (HEX.test(id)) sent.add(id);
    paint();
    toast(res.value);
  }
  function sendCurrent() {
    const ticked = tickedIds();
    if (ticked.length > MAX) return toast({ tone: 'err', text: `${ticked.length} conversations are ticked. Add up to ${MAX} at a time.` });
    const open = openSubject();
    const ids = ticked.length ? ticked : open ? [idIn(open)] : hovered ? [hovered.id] : [];
    if (!ids.length) return toast({ tone: 'err', text: 'Open a conversation, tick one or point at one, then add it to your Pocket Inbox.' });
    send(ids);
  }
  const quiet = ev => { ev.preventDefault(); ev.stopPropagation(); };
  rowBtn.addEventListener('click', ev => { quiet(ev); if (hovered) send([hovered.id]); });
  rowBtn.addEventListener('mouseleave', hideSoon);
  openBtn.addEventListener('click', ev => { quiet(ev); const id = openHost.dataset.thread; if (id) send([id]); });
  for (const type of ['mousedown', 'mouseup', 'dblclick', 'keydown', 'keyup', 'keypress']) for (const b of [rowBtn, openBtn, toastEl]) b.addEventListener(type, ev => ev.stopPropagation()); // Gmail's own keys and row clicks stay out of it
  toastX.addEventListener('click', ev => { quiet(ev); hideToast(); });
  toastOpen.addEventListener('click', ev => {
    quiet(ev);
    try { chrome.runtime.sendMessage({ type: 'gmailOpen', path: toastOpen.dataset.path || '' }).catch(() => {}); } catch { }
    hideToast();
  });
  toastEl.addEventListener('mouseenter', () => clearTimeout(toastT));
  toastEl.addEventListener('mouseleave', () => { clearTimeout(toastT); toastT = setTimeout(hideToast, 3000); });

  // From the worker: the shortcut was pressed in this tab, or the owner turned this off in Options.
  const onMessage = (msg, sender, reply) => {
    if (sender?.id !== chrome.runtime.id || (msg?.type !== 'pocketGmailSend' && msg?.type !== 'pocketGmailOff')) return false;
    reply({ ok: true });
    if (msg.type === 'pocketGmailOff') teardown();
    else if (alive()) sendCurrent();
    return false;
  };

  function teardown({ keepToast = false } = {}) {
    if (dead) return;
    dead = true;
    hide();
    clearTimeout(moT);
    watch.disconnect();
    document.removeEventListener('mouseover', onOver, true);
    document.removeEventListener('mouseout', onOut, true);
    window.removeEventListener('scroll', onMove, true);
    window.removeEventListener('resize', onMove, true);
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch { }
    openHost.remove();
    if (keepToast) setTimeout(() => host.remove(), 10_500); else host.remove();
  }

  document.addEventListener('mouseover', onOver, { capture: true, passive: true });
  document.addEventListener('mouseout', onOut, { capture: true, passive: true });
  window.addEventListener('scroll', onMove, { capture: true, passive: true });
  window.addEventListener('resize', onMove, { capture: true, passive: true });
  chrome.runtime.onMessage.addListener(onMessage);
  watch.observe(document.body, { childList: true, subtree: true });
  placeOpen();
})();
