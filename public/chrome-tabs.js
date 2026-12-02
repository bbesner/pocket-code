/* Pocket Code — per-tab attach, the app half (docs/plans/browser-bridge.md, "Slice C"). In a conversation with a paired
   browser reachable, a globe button beside the paperclip opens Chrome tabs: that browser's open tabs, with two actions,
   Attach a copy (the page's text and a screenshot join the message box, unsent) and Let it use this tab (this conversation
   may read and click in that tab until it is taken back). Chrome's own prompt on that computer is the gate, so Pocket only
   asks and then shows Finish on <browser> while it waits. While a tab is in use the message box shows a strip with Take it
   back.
   Server contract (all owner routes, Pocket's own sign-in cookie):
     GET  /api/chrome/state?session=<id>  -> { on, paused, devices:[{id,name,reachable}],
          attach: {id, device, deviceName, tabId, title, site, since, actions, last} | null,
          request: {id, kind:'use'|'copy'|'list', device, deviceName, tabId, title, site,
                    state:'asking'|'fallback'|'done'|'declined'|'failed'|'cancelled', message?} | null }
     POST /api/chrome/tabs    { device }                                   -> { ok, device:{id,name}, tabs:[{tabId, windowId,
          window, title, site, active, blocked:null|'own'|'never'|'page'}] }; 409 need_tabs_permission; 503 unreachable
     POST /api/chrome/ask     { session, device, kind, tabId?, site?, title? } -> { ok, request }
     POST /api/chrome/cancel  { session }                                  -> { ok }
     POST /api/chrome/release { session }                                  -> { ok }
   The state is asked for every 5 seconds while a conversation is open and the bridge is on, every 60 seconds while it is
   off or the answer failed, every 1.5 seconds while Finish on <browser> is showing, and not at all while no conversation is
   open or the window is hidden. Tab titles and addresses live in this file's variables only: never in localStorage,
   sessionStorage, the URL or the console. Loaded before app.js: everything here runs only when called, so app.js's helpers
   (api, esc, toast, mountSheet, IC, refreshSessions, chatId, tb) are there by then. */
const ChromeTabs = (() => {
  const POLL_ON = 5000, POLL_OFF = 60000, POLL_WAIT = 1500;
  const WHY = { own: 'Pocket can’t use its own site', never: 'On your never-touch list', page: 'Not a web page' };
  const OFF = { on: false, paused: false, devices: [], attach: null, request: null };
  let st = null, stSession = null, failed = false;   // the last answer, the conversation it belongs to, whether the last ask failed
  let timer = null, busy = null, lastDevice = null;
  let sheetEl = null, view = null, loadSeq = 0;       // the open sheet, what it shows, the picker load being waited for
  let tracked = null;                                 // the ask this window made: { id, kind, device, deviceName }
  let signature = '';

  const sid = () => (typeof chatId !== 'undefined' && chatId) || null;
  const visible = () => document.visibilityState === 'visible';
  const reachable = () => (st && Array.isArray(st.devices) ? st.devices.filter(d => d.reachable) : []);
  const pending = r => Boolean(r) && (r.state === 'asking' || r.state === 'fallback');
  const waiting = () => Boolean(sheetEl && sheetEl.isConnected && view && view.kind === 'wait');
  const sign = s => s ? JSON.stringify([s.on, s.paused, (s.devices || []).map(d => [d.id, d.name, d.reachable]),
    s.attach && [s.attach.id, s.attach.title, s.attach.site], s.request && [s.request.id, s.request.state, s.request.message, s.request.site]]) : '';

  /* ---------- the state, and when to ask for it ---------- */
  function norm(a) {
    const o = a && typeof a === 'object' ? a : {};
    return {
      on: Boolean(o.on), paused: Boolean(o.paused),
      devices: (Array.isArray(o.devices) ? o.devices : []).filter(d => d && typeof d.id === 'string').map(d => ({ id: d.id, name: String(d.name || 'Browser'), reachable: Boolean(d.reachable) })),
      attach: o.attach && typeof o.attach === 'object' ? o.attach : null,
      request: o.request && typeof o.request === 'object' ? o.request : null,
    };
  }
  function take(id, answer) {
    if (sid() !== id) return;
    failed = false; stSession = id; st = norm(answer);
    settle();
    const now = sign(st);
    if (now !== signature) { signature = now; paint(); }
  }
  function refresh() {
    const id = sid(); if (!id) return Promise.resolve();
    if (busy) return busy;
    if (window.pocketFeatures && window.pocketFeatures.bridge === false) { take(id, OFF); return Promise.resolve(); }
    busy = api('/chrome/state?session=' + encodeURIComponent(id), { cache: 'no-store' }).then(a => take(id, a), e => {
      if (e.message === 'login') return;
      if (e.code === 'bridge_off') { take(id, OFF); return; }
      failed = true;
      if (stSession !== id) { stSession = id; st = null; } // nothing known yet: stop asking at every repaint
    }).finally(() => { busy = null; });
    return busy;
  }
  const delay = () => waiting() ? POLL_WAIT : (st && st.on && !failed ? POLL_ON : POLL_OFF);
  function stop() { clearTimeout(timer); timer = null; }
  function schedule() {
    stop();
    if (!sid() || !visible()) return;
    timer = setTimeout(async () => { timer = null; await refresh(); schedule(); }, delay());
  }
  function kick() { stop(); return Promise.resolve(refresh()).finally(schedule); }
  function ensure() {
    const id = sid();
    if (!id || !visible()) { stop(); return; }
    if (stSession !== id) { st = null; stSession = null; failed = false; signature = ''; tracked = null; kick(); return; }
    if (!timer && !busy) schedule();
  }
  document.addEventListener('visibilitychange', () => { if (!visible()) stop(); else if (sid()) kick(); });

  /* ---------- the button and the strip in the message box ---------- */
  function paint() {
    ensure();
    const id = sid(), actions = document.getElementById('composer-actions');
    // While a reply runs the message box has no paperclip row: the button sits in the Working row, before Stop. A lent
    // tab is used during a reply, so that is when the owner most needs to reach it.
    const stop = actions ? null : document.getElementById('stopb');
    const work = stop && stop.parentNode;
    const known = id && stSession === id ? st : null;
    let b = document.getElementById('c-tab');
    const want = Boolean((actions || work) && typeof tb !== 'undefined' && tb && tb.key === id && known && known.on && reachable().length);
    if (!want) { b?.remove(); }
    else {
      if (!b) {
        b = document.createElement('button'); b.id = 'c-tab'; b.type = 'button'; b.innerHTML = IC.globe;
        b.setAttribute('aria-label', 'Use a Chrome tab'); b.title = 'Use a Chrome tab'; b.setAttribute('aria-haspopup', 'dialog');
      }
      if (work) {
        b.className = 'icon wbell' + (known.attach ? ' on' : '');
        if (stop.previousElementSibling !== b) stop.before(b);
      } else {
        b.className = 'icon';
        const att = document.getElementById('c-att');
        if (att && att.parentNode === actions) { if (att.nextElementSibling !== b) att.after(b); }
        else if (actions.firstElementChild !== b) actions.prepend(b);
      }
      b.disabled = typeof loadOutbox === 'function' && loadOutbox(tb.key); // a message waiting to be resent holds attachments too
      b.onclick = openFromButton;
    }
    paintStrip(known && known.attach);
    syncSheet();
  }
  function paintStrip(att) {
    const row = document.getElementById('attrow') || document.getElementById('tabrow'); if (!row) return; // tabrow: the same strip under the Working row
    let strip = row.querySelector('.tab-live');
    if (!att) { strip?.remove(); return; }
    const key = [att.id, att.title, att.site].join('\n');
    if (strip && strip.dataset.key === key) return;
    strip?.remove();
    strip = document.createElement('span'); strip.className = 'afile tab-live'; strip.dataset.key = key;
    const name = String(att.title || '').trim(), site = String(att.site || '').trim();
    strip.innerHTML = `${IC.globe}<span class="n">Using Chrome tab: ${esc(name || site)}${name && site ? ` <span class="h">· ${esc(site)}</span>` : ''}</span><button class="chip" type="button" aria-label="Take back the Chrome tab${name ? ': ' + esc(name) : ''}">Take it back</button>`;
    strip.querySelector('button').onclick = ev => release(ev.currentTarget);
    row.append(strip);
  }
  async function release(btn) {
    const id = sid(); if (!id) return;
    btn.disabled = true;
    try {
      await api('/chrome/release', { method: 'POST', body: JSON.stringify({ session: id }) });
      if (st && stSession === id) st.attach = null;
      signature = ''; paint(); toast('Took the Chrome tab back'); kick();
    } catch (e) { if (e.message !== 'login') toast(e.message || 'Could not take the tab back'); if (btn.isConnected) btn.disabled = false; }
  }

  /* ---------- the sheet: one panel whose content changes in place ---------- */
  function mount() {
    if (sheetEl && sheetEl.isConnected) return sheetEl;
    const scrim = document.createElement('div'); scrim.className = 'scrim';
    const sh = document.createElement('div'); sh.className = 'sheet tab-sheet';
    sh.innerHTML = '<h2>Chrome tabs</h2>';
    mountSheet(scrim, sh, document.getElementById('c-tab'));
    sheetEl = sh;
    return sh;
  }
  function fill(html) {
    const sh = mount();
    sh.querySelectorAll(':scope > :not(.sheet-close)').forEach(n => n.remove());
    sh.insertAdjacentHTML('beforeend', html);
    const h = sh.querySelector('h2'); if (h) h.id = 'sheet-title';
    sh.setAttribute('aria-labelledby', 'sheet-title');
    sh.focus({ preventScroll: true }); // the panel, not the search box: on a phone that would open the keyboard
    return sh;
  }
  function closeSheet() { if (sheetEl && sheetEl.isConnected && typeof closeCurrentSheet === 'function') closeCurrentSheet(); }
  const $s = sel => (sheetEl && sheetEl.isConnected ? sheetEl.querySelector(sel) : null);

  function openFromButton() {
    if (!st) return;
    const r = st.request;
    if (pending(r)) {
      if (!tracked || tracked.id !== r.id) tracked = { id: r.id, kind: r.kind, device: r.device, deviceName: r.deviceName };
      showWait(); kick(); return;
    }
    showPicker();
  }

  /* the picker */
  const chipsHTML = dev => reachable().length < 2 ? '' : `<div class="tab-browsers" role="group" aria-label="Browser">${reachable().map(d =>
    `<button class="chip${d.id === dev.id ? ' set' : ''}" type="button" data-device="${esc(d.id)}" aria-pressed="${d.id === dev.id}">${esc(d.name)}</button>`).join('')}</div>`;
  function bindChips() {
    sheetEl.querySelectorAll('.tab-browsers [data-device]').forEach(c => { c.onclick = () => { if (c.getAttribute('aria-pressed') !== 'true') showPicker(c.dataset.device); }; });
  }
  async function showPicker(deviceId) {
    const reach = reachable();
    if (!reach.length) { toast('No browser is reachable right now'); return; }
    const dev = reach.find(d => d.id === deviceId) || reach.find(d => d.id === lastDevice) || reach[0];
    lastDevice = dev.id;
    const seq = ++loadSeq, id = sid();
    view = { kind: 'loading', device: dev };
    fill(`<h2>Chrome tabs</h2>${chipsHTML(dev)}<p class="sheet-help" role="status">Loading the tabs from ${esc(dev.name)}…</p>`);
    bindChips();
    const live = () => seq === loadSeq && sid() === id && sheetEl && sheetEl.isConnected;
    try {
      const r = await api('/chrome/tabs', { method: 'POST', body: JSON.stringify({ device: dev.id }), cache: 'no-store' });
      if (!live()) return;
      view = { kind: 'picker', device: dev, tabs: Array.isArray(r.tabs) ? r.tabs.filter(t => t && t.tabId !== undefined) : [], sel: null };
      view.sel = view.tabs.find(t => t.active && !t.blocked) || null;
      renderPicker();
    } catch (e) {
      if (e.message === 'login' || !live()) return;
      if (e.code === 'need_tabs_permission') { showFirst(dev); return; }
      if (e.code === 'unreachable' || e.status === 503) { closeSheet(); toast(`Pocket for Chrome on ${dev.name} isn’t answering. Check that the browser is open.`); return; }
      view = { kind: 'loading', device: dev };
      fill(`<h2>Chrome tabs</h2>${chipsHTML(dev)}<p class="sheet-help" role="alert">${esc(e.message || 'Could not load the tabs')}</p>`);
      bindChips();
    }
  }
  function rowHTML(t, i, sel) {
    const off = Boolean(t.blocked), site = String(t.site || '').trim();
    const sub = [site, off ? (WHY[t.blocked] || 'Not available') : t.active ? 'Showing' : ''].filter(Boolean).join(' · ');
    const title = String(t.title || '').trim() || site || 'Untitled tab';
    return `<button class="opt${sel ? ' sel' : ''}${off ? ' off' : ''}" type="button" data-i="${i}" ${off ? 'aria-disabled="true"' : `aria-pressed="${sel}"`}><span class="dot"></span><span><span class="t">${esc(title)}</span><span class="sub">${esc(sub)}</span></span></button>`;
  }
  function renderPicker() {
    const { device, tabs, sel } = view, groups = [];
    for (const [i, t] of tabs.entries()) {
      let g = groups.find(x => x.key === t.windowId);
      if (!g) { g = { key: t.windowId, n: t.window, rows: [] }; groups.push(g); }
      g.rows.push([t, i]);
    }
    const list = groups.length ? groups.map((g, gi) => `<div class="tab-win" role="group" aria-labelledby="tab-g${gi}"><div class="tab-group" id="tab-g${gi}">${esc(device.name)}${g.n ? ` · window ${esc(g.n)}` : ''}</div>${g.rows.map(([t, i]) => rowHTML(t, i, t === sel)).join('')}</div>`).join('')
      : '<p class="sheet-help">This browser has no open tabs to show.</p>';
    const a = st && st.attach;
    fill(`<h2>Chrome tabs</h2>${chipsHTML(device)}
      <div class="sheet-find"><div class="session-search">${IC.search}<input type="search" aria-label="Search tabs" placeholder="Search tabs" autocomplete="off" spellcheck="false" enterkeyhint="go" data-no-autofocus></div><p class="sheet-search-status" role="status"></p></div>
      <div class="tab-list">${list}</div>
      <div class="tab-acts"><button class="chip" type="button" data-act="copy">Attach a copy</button><button class="primary" type="button" data-act="use">Let it use this tab</button></div>
      <p class="sheet-help" id="tab-help">Attach a copy adds the page’s text and a screenshot to your message, once. Let it use this tab lets this conversation read and click in it until you take it back; Chrome asks you to allow the site first.${a ? ' Choosing another tab takes back the one in use.' : ''}</p>`);
    bindChips();
    const sh = sheetEl, rows = [...sh.querySelectorAll('.tab-list .opt')], input = sh.querySelector('.sheet-find input'), status = sh.querySelector('.sheet-search-status');
    const choose = t => {
      view.sel = t;
      rows.forEach(r => { const on = tabs[Number(r.dataset.i)] === t && r.getAttribute('aria-disabled') !== 'true'; r.classList.toggle('sel', on); if (r.hasAttribute('aria-pressed')) r.setAttribute('aria-pressed', String(on)); });
      syncSheet();
    };
    rows.forEach(r => { r.onclick = () => { if (r.getAttribute('aria-disabled') !== 'true') choose(tabs[Number(r.dataset.i)]); }; });
    const hay = rows.map(r => r.textContent.toLowerCase());
    const shown = () => rows.filter(r => !r.hidden && r.getAttribute('aria-disabled') !== 'true');
    input.oninput = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      rows.forEach((r, i) => { r.hidden = !words.every(w => hay[i].includes(w)); });
      sh.querySelectorAll('.tab-win').forEach(w => { w.hidden = ![...w.querySelectorAll('.opt')].some(r => !r.hidden); });
      if (view.sel && rows.find(r => tabs[Number(r.dataset.i)] === view.sel)?.hidden) choose(null); // never act on a tab that can't be seen
      const n = rows.filter(r => !r.hidden).length;
      status.textContent = !words.length ? '' : n ? `${n} of ${rows.length} tabs` : `No tabs match “${input.value.trim()}”`;
    };
    input.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); shown()[0]?.click(); }
      else if (e.key === 'Escape' && input.value) { e.preventDefault(); e.stopPropagation(); input.value = ''; input.oninput(); } // first Escape clears, the next closes
      else if (e.key === 'ArrowDown') { e.preventDefault(); rows.find(r => !r.hidden)?.focus(); }
    };
    sh.querySelectorAll('.tab-acts [data-act]').forEach(b => { b.onclick = () => { if (view.sel && !(st && st.paused)) ask(b.dataset.act, device, view.sel); }; });
    syncSheet();
  }
  // The actions follow the choice and Pause all, whenever either changes.
  function syncSheet() {
    if (!sheetEl || !sheetEl.isConnected || !view || view.kind !== 'picker') return;
    const off = !view.sel || Boolean(st && st.paused);
    sheetEl.querySelectorAll('.tab-acts [data-act]').forEach(b => { b.disabled = off || Boolean(b.dataset.busy); });
    const help = sheetEl.querySelector('#tab-help'), note = sheetEl.querySelector('#tab-paused');
    if (st && st.paused && !note && help) help.insertAdjacentHTML('beforebegin', '<p class="sheet-help" id="tab-paused" role="status">Pocket for Chrome is paused, so no tab can be attached until you turn Pause all off in Chrome.</p>');
    else if (!(st && st.paused) && note) note.remove();
  }

  /* the first time: the tab list needs Chrome's own permission, asked for on that computer */
  function showFirst(dev) {
    view = { kind: 'first', device: dev };
    fill(`<h2>Chrome tabs</h2>
      <p class="sheet-name">Let Pocket list your open tabs?</p>
      <p class="sheet-help">Pocket for Chrome on <b>${esc(dev.name)}</b> needs Chrome’s “Read your browsing history” permission to show your tabs’ titles and addresses here. Pocket reads the list only while this window is open and keeps none of it.</p>
      <p class="sheet-help">Chrome asks on that computer, not here. You can turn it off again in Pocket for Chrome’s Options.</p>
      <button class="primary" type="button" id="tab-ask-list">Ask on ${esc(dev.name)}</button>`);
    const go = $s('#tab-ask-list'); go.onclick = () => ask('list', dev, null);
  }

  /* ---------- asking, and Finish on <browser> ---------- */
  async function ask(kind, dev, tab) {
    const id = sid(); if (!id) return;
    const buttons = [...sheetEl.querySelectorAll('button[data-act], #tab-ask-list')];
    buttons.forEach(b => { b.disabled = true; b.dataset.busy = '1'; });
    const restore = () => buttons.forEach(b => { delete b.dataset.busy; if (b.isConnected) b.disabled = false; });
    try {
      const body = { session: id, device: dev.id, kind }; if (tab) Object.assign(body, { tabId: tab.tabId, site: tab.site, title: tab.title });
      const r = await api('/chrome/ask', { method: 'POST', body: JSON.stringify(body) });
      if (sid() !== id) return;
      const req = r.request && typeof r.request === 'object' ? r.request : {};
      tracked = { id: req.id, kind, device: dev.id, deviceName: dev.name, at: Date.now() };
      if (st) { st.request = { kind, device: dev.id, deviceName: dev.name, state: 'asking', ...req }; signature = sign(st); }
      if (sheetEl && sheetEl.isConnected) showWait(); else if (!tab) { /* closed meanwhile: the poll still settles it */ }
      kick();
    } catch (e) {
      if (e.message === 'login') return;
      restore();
      if (e.status === 503 || e.code === 'unreachable') toast(`Pocket for Chrome on ${dev.name} isn’t answering. Check that the browser is open.`);
      else toast(e.message || 'Could not ask Chrome');
      syncSheet();
    }
  }
  const bold = s => `<b>${esc(s)}</b>`;
  function waitLine(r, name) {
    const site = String(r.site || '').trim();
    if (r.state === 'fallback') {
      const then = r.kind === 'copy' ? 'Attach a copy' : r.kind === 'list' ? 'Allow' : 'Let it use this tab';
      return `Click the Pocket button in Chrome on ${esc(name)}, then ${bold(then)}.`;
    }
    return `Chrome is asking on ${esc(name)}. ${r.kind === 'list' || !site ? 'Allow it there.' : `Allow ${bold(site)} there.`}`;
  }
  function showWait() {
    const r = st && st.request; if (!pending(r)) return;
    const name = r.deviceName || (tracked && tracked.deviceName) || 'your browser';
    view = { kind: 'wait', id: r.id, state: r.state };
    fill(`<h2>Chrome tab</h2>
      <p class="sheet-name">Finish on ${esc(name)}</p>
      <p class="sheet-help" id="tab-wait-line" role="status">${waitLine(r, name)}</p>
      <div class="tab-acts"><button class="chip" type="button" id="tab-cancel">Cancel</button></div>`);
    $s('#tab-cancel').onclick = cancel;
  }
  async function cancel() {
    const id = sid(), btn = $s('#tab-cancel'); if (!id) return;
    if (btn) btn.disabled = true;
    try {
      await api('/chrome/cancel', { method: 'POST', body: JSON.stringify({ session: id }) });
      tracked = null; if (st && stSession === id) st.request = null;
      signature = ''; closeSheet(); paint(); kick();
    } catch (e) { if (e.message !== 'login') toast(e.message || 'Could not cancel'); if (btn && btn.isConnected) btn.disabled = false; }
  }

  // Each answer from the server settles the ask this window made: update the sheet while it waits, close it when Chrome answered.
  function settle() {
    if (!tracked) { if (waiting() && !pending(st.request)) closeSheet(); return; }
    const r = st.request;
    if (r && r.id === tracked.id && pending(r)) {
      if (waiting() && (view.state !== r.state)) { view.state = r.state; const line = $s('#tab-wait-line'); if (line) line.innerHTML = waitLine(r, r.deviceName || tracked.deviceName || 'your browser'); }
      return;
    }
    // An answer that was already on its way when the ask was made may not know the ask yet: give it a few seconds. An
    // answer that names this ask as finished settles it at once.
    if (!(r && r.id === tracked.id) && Date.now() - (tracked.at || 0) < 4000) return;
    const t = tracked; tracked = null;
    // Pocket may drop a finished ask from the answer: an attach that is there then says a use was allowed.
    const state = r && r.id === t.id ? r.state : t.kind === 'use' && st.attach ? 'done' : r ? 'cancelled' : 'gone';
    finish(state, t, r);
  }
  function finish(state, t, r) {
    const open = waiting();
    if (state === 'done') {
      if (t.kind === 'list') { if (open) showPicker(t.device); return; }
      closeSheet();
      if (t.kind === 'copy') { toast('Added the page from Chrome'); refreshSessions(); }  // the page's files arrive through the browser bridge's incoming flow
      else toast('Chrome tab attached');
    } else if (state === 'declined') { closeSheet(); toast('Not allowed in Chrome'); }
    else if (state === 'failed') {
      const msg = (r && r.message) || 'Chrome could not do that.';
      if (open) {
        view = { kind: 'failed' };
        fill(`<h2>Chrome tab</h2><p class="sheet-name">That did not work on ${esc(t.deviceName || 'your browser')}</p><p class="sheet-help" role="alert">${esc(msg)}</p><div class="tab-acts"><button class="chip" type="button" id="tab-close">Close</button></div>`);
        $s('#tab-close').onclick = closeSheet;
      } else toast(msg);
    } else closeSheet(); // cancelled elsewhere, or gone
  }

  return { paint, refresh: kick };
})();
