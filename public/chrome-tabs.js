/* Pocket Code — per-tab attach, the app half (docs/plans/browser-bridge.md, "Slice C"). In a conversation with a paired
   browser reachable, a globe button beside the paperclip opens Chrome tabs: that browser's open tabs, with two actions,
   Attach a copy (the page's text and a screenshot join the message box, unsent) and Let it use this tab (this conversation
   may read and click in that tab until it is taken back). Chrome's own prompt on that computer is the gate, so Pocket only
   asks and then shows Finish on <browser> while it waits. While a tab is in use the message box shows a strip with Take it
   back.
   1.140.0 (Slice D): the same sheet offers Use all of Chrome and Start an agent browser (a private window on that
   computer with none of the owner's logins) when that browser's extension is 0.4.0 or later. It ends on Take it back, when
   the conversation is completed, on Pause all, or when Chrome restarts. Activity lists what the
   conversation did in Chrome and on which site (never the pages' text).
   1.143.0: the same button is on the New conversation box, and the paperclip's list has A page from Chrome, which opens
   this sheet. A conversation that has not started has no id, so Pocket's server knows the box by a key made here the
   first time Chrome is asked for something (`session` below is that key; the ask also names the box's `engine`). A page
   attached there joins the box's attachments like any other. Control given there is held: the strip says When you send,
   and the first message makes it the conversation's (POST /api/new carries the key as `chromeDraft`). Held control ends
   on Take back control, when the box is started over, or after the time set in Settings → Connected browsers (an hour
   unless changed) without a message.
   1.163.0: control a conversation has stopped using ends too (an hour unless changed in the same Settings page). The state
   then carries `idle`, and the strip says so, with Give control again and a close button, until it is closed, control is
   given again or the conversation gets a reply that did not need Chrome.
   Server contract (all owner routes, Pocket's own sign-in cookie):
     GET  /api/chrome/state?session=<id>  -> { on, paused, devices:[{id,name,reachable,wide,incognito}],
          attach: {id, mode:'tab'|'chrome'|'agent', device, deviceName, tabId, title, site, since, actions, last} | null,
          request: {id, kind:'use'|'copy'|'list'|'chrome'|'agent', device, deviceName, tabId, title, site,
                    state:'asking'|'fallback'|'done'|'declined'|'failed'|'cancelled', message?} | null }
          (attach.held and request.held: true while the conversation has not started)
     POST /api/chrome/tabs    { device }                                   -> { ok, device:{id,name}, tabs:[{tabId, windowId,
          window, title, site, active, blocked:null|'own'|'never'|'page'}] }; 409 need_tabs_permission; 503 unreachable
     POST /api/chrome/ask     { session, device, kind, tabId?, site?, title? } -> { ok, request }
     POST /api/chrome/cancel  { session }                                  -> { ok }
     POST /api/chrome/release { session }                                  -> { ok }
     POST /api/chrome/idle-seen { session }                                -> { ok }   (the notice was closed)
     GET  /api/chrome/activity?session=<id> -> { ok, attach, log:[{at, did, site}], last: {…attach, log, endedAt, reason} | null }
   The state is asked for every 5 seconds while a conversation (or the New conversation box) is open and the bridge is on, every 60 seconds while it is
   off or the answer failed, every 1.5 seconds while Finish on <browser> is showing, and not at all while no conversation is
   open or the window is hidden. Tab titles and addresses live in this file's variables only: never in localStorage,
   sessionStorage, the URL or the console (the New box's key is kept in localStorage; it names no page). Loaded before app.js: everything here runs only when called, so app.js's helpers
   (api, esc, toast, mountSheet, IC, refreshSessions, chatId, tb, NEW_KEY) are there by then. */
const ChromeTabs = (() => {
  const POLL_ON = 5000, POLL_OFF = 60000, POLL_WAIT = 1500;
  const WHY = { own: 'Pocket can’t use its own site', never: 'One of your blocked sites', page: 'Not a web page' };
  // All of Chrome and the agent browser: what the sheet, the strip and the toasts call them.
  const WIDE = {
    chrome: { go: 'Give control of all of Chrome', then: 'Give control of all of Chrome', strip: 'Controlling all of Chrome', done: 'This conversation controls all of Chrome now', back: 'Took back control of Chrome', stop: 'Take back control' },
    agent: { go: 'Start an agent browser', then: 'Start an agent browser', strip: 'Agent browser', done: 'The agent browser is open', back: 'Took back control. The agent browser closed.', stop: 'Take back control' },
  };
  const ENDED = { owner: 'you took back control', completed: 'the conversation was completed', paused: 'Pocket was paused', closed: 'it was closed', moved: 'the tab went to another site',
    blocked: 'Chrome stopped allowing it', restart: 'Chrome or Pocket restarted', replaced: 'control of something else was given instead', removed: 'the browser was disconnected', bridge_off: 'Connected browsers was switched off', agent: 'the conversation gave back control',
    idle: 'nothing used it for the time set in Settings', unstarted: 'no message was sent in the time set in Settings', engine: 'that kind of conversation can’t control Chrome' };
  // Control given in the New conversation box: what the strip and the toast say until the first message is sent.
  const HELD = {
    tab: { strip: 'Chrome tab', done: 'Control of the Chrome tab starts when you send' },
    chrome: { strip: 'all of Chrome', done: 'Control of all of Chrome starts when you send' },
    agent: { strip: 'agent browser', done: 'The agent browser is open. This conversation gets it when you send' },
  };
  const IDLE_FOR = { 15: '15 minutes', 60: '1 hour', 240: '4 hours' };
  const OFF = { on: false, paused: false, devices: [], attach: null, request: null, idle: null };
  let st = null, stSession = null, failed = false;   // the last answer, the conversation it belongs to, whether the last ask failed
  let timer = null, busy = null, lastDevice = null;
  let sheetEl = null, view = null, loadSeq = 0;       // the open sheet, what it shows, the picker load being waited for
  let tracked = null;                                 // the ask this window made: { id, kind, device, deviceName }
  let signature = '';

  // The message box this is for. A conversation: its id. The New conversation box: it has no id until its first message,
  // so the view is named by the box's own key, and Pocket's server by a key made the first time Chrome is asked for
  // something there (draftKey).
  const DRAFT_STORE = 'pc-chrome-draft-', DRAFT_RE = /^draft-[0-9a-f]{24}$/;
  const kept = new Map(); // box key -> draft key, when localStorage would not keep it
  const openChat = () => (typeof chatId !== 'undefined' && chatId) || null;
  const draftBox = () => (!openChat() && typeof tb !== 'undefined' && tb && tb.allowAttach && typeof NEW_KEY !== 'undefined' && tb.key === NEW_KEY && document.getElementById('first') ? tb.key : null);
  const sid = () => openChat() || (draftBox() ? 'new\n' + draftBox() : null);
  function readDraft(box) {
    let v = null;
    try { v = localStorage.getItem(DRAFT_STORE + box); } catch { }
    v = v || kept.get(box) || null;
    return DRAFT_RE.test(v || '') ? v : null;
  }
  function draftKey(make) {
    const box = draftBox(); if (!box) return null;
    let v = readDraft(box);
    if (!v && make) {
      v = 'draft-' + [...crypto.getRandomValues(new Uint8Array(12))].map(x => x.toString(16).padStart(2, '0')).join('');
      // kept only when the browser would not store it: a key another window removed (it sent the box) must not live on here
      try { localStorage.setItem(DRAFT_STORE + box, v); } catch { kept.set(box, v); }
    }
    return v;
  }
  // What Pocket's server knows this message box by: the conversation's id, or the New box's key (null before the first ask).
  const ses = make => openChat() || draftKey(make);
  // The New box was sent (its key is the conversation's now) or started over (what it held goes back).
  function forget(box, { release = false } = {}) {
    const v = readDraft(box);
    kept.delete(box);
    try { localStorage.removeItem(DRAFT_STORE + box); } catch { }
    if (!v || !release) return;
    // One call: what the box held goes back, an ask still open in Chrome ends, and the server forgets the key.
    api('/chrome/release', { method: 'POST', body: JSON.stringify({ session: v, forget: true }) }).catch(() => { });
  }
  // Pocket for Chrome links to a New conversation box by its key (#/chat/draft-…) until the box is sent. Where that is
  // now: the box, when this browser still holds the key; the conversation it became; or New.
  async function whereIs(key) {
    if (!DRAFT_RE.test(key)) return '#/new';
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(DRAFT_STORE) || localStorage.getItem(k) !== key) continue;
        const box = k.slice(DRAFT_STORE.length);
        // A split pane's box has no address of its own: say where it is instead of showing another box as if it were that one.
        if (box.startsWith('new-pane-')) { toast('That new conversation is in a split pane of your Pocket window.'); return '#/new'; }
        return box.startsWith('new-s-') ? '#/new/' + box.slice(6) : '#/new';
      }
    } catch { }
    try { const s = await api('/chrome/state?session=' + encodeURIComponent(key)); if (s && typeof s.became === 'string' && s.became && !DRAFT_RE.test(s.became)) return '#/chat/' + encodeURIComponent(s.became); } catch { }
    return '#/new';
  }
  const visible = () => document.visibilityState === 'visible';
  const reachable = () => (st && Array.isArray(st.devices) ? st.devices.filter(d => d.reachable) : []);
  const pending = r => Boolean(r) && (r.state === 'asking' || r.state === 'fallback');
  const waiting = () => Boolean(sheetEl && sheetEl.isConnected && view && view.kind === 'wait');
  const sign = s => s ? JSON.stringify([s.on, s.paused, (s.devices || []).map(d => [d.id, d.name, d.reachable, d.wide, d.incognito]),
    s.attach && [s.attach.id, s.attach.mode, s.attach.title, s.attach.site, s.attach.held], s.request && [s.request.id, s.request.state, s.request.message, s.request.site], s.idle && s.idle.id]) : '';

  /* ---------- the state, and when to ask for it ---------- */
  function norm(a) {
    const o = a && typeof a === 'object' ? a : {};
    return {
      on: Boolean(o.on), paused: Boolean(o.paused),
      devices: (Array.isArray(o.devices) ? o.devices : []).filter(d => d && typeof d.id === 'string').map(d => ({ id: d.id, name: String(d.name || 'Browser'), reachable: Boolean(d.reachable), wide: Boolean(d.wide), incognito: Boolean(d.incognito) })),
      attach: o.attach && typeof o.attach === 'object' ? o.attach : null,
      request: o.request && typeof o.request === 'object' ? o.request : null,
      idle: o.idle && typeof o.idle === 'object' ? o.idle : null,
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
    const known = ses(false), box = draftBox(); // a New box nothing was asked for yet: only which browsers are online
    busy = api('/chrome/state' + (known ? '?session=' + encodeURIComponent(known) : ''), { cache: 'no-store' }).then(a => {
      if (a && a.became && box && readDraft(box) === known) forget(box); // sent from another window: this box starts over with its own key
      take(id, a);
    }, e => {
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
    const mine = typeof tb !== 'undefined' && tb && (openChat() ? tb.key === id : Boolean(draftBox()));
    const want = Boolean((actions || work) && mine && known && known.on && reachable().length);
    if (!want) { b?.remove(); }
    else {
      if (!b) {
        b = document.createElement('button'); b.id = 'c-tab'; b.type = 'button'; b.innerHTML = IC.globe;
        b.setAttribute('aria-label', 'Chrome: attach a page or give control'); b.title = 'Chrome: attach a page or give control'; b.setAttribute('aria-haspopup', 'dialog');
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
    paintStrip(known && known.attach, known && known.on && !known.attach ? known.idle : null);
    syncSheet();
  }
  function paintStrip(att, idle) {
    const row = document.getElementById('attrow') || document.getElementById('tabrow'); if (!row) return; // tabrow: the same strip under the Working row
    let strip = row.querySelector('.tab-live');
    if (!att && idle) { paintIdle(row, strip, idle); return; }
    if (!att) { strip?.remove(); return; }
    const key = [att.id, att.mode, att.title, att.site, att.held ? 'held' : ''].join('\n');
    if (strip && strip.dataset.key === key) return;
    strip?.remove();
    strip = document.createElement('span'); strip.className = 'afile tab-live'; strip.dataset.key = key;
    const name = String(att.title || '').trim(), site = String(att.site || '').trim(), w = WIDE[att.mode];
    if (att.held) {
      // Given in the New conversation box: nothing controls it until the first message is sent.
      const h = HELD[att.mode] || HELD.tab;
      // The words that matter come first: the strip cuts its end off on a narrow screen.
      const what = w ? `${h.strip} on ${esc(att.deviceName || 'your browser')}` : `${h.strip}: ${esc(name || site)}${name && site ? ` · ${esc(site)}` : ''}`;
      strip.classList.add('tab-held');
      strip.innerHTML = `${IC.globe}<span class="n">Starts when you send <span class="h">· ${what}</span></span><button class="chip" type="button" data-act="back" aria-label="${w ? (att.mode === 'agent' ? 'Take back control of the agent browser' : 'Take back control of Chrome') : 'Take back control of the Chrome tab' + (name ? ': ' + esc(name) : '')}">Take back control</button>`;
    } else if (w) {
      // All of Chrome or the agent browser: on which computer, and the site it is on now.
      strip.innerHTML = `${IC.globe}<span class="n">${w.strip} on ${esc(att.deviceName || 'your browser')}${site ? ` <span class="h">· ${esc(site)}</span>` : ''}</span><button class="chip" type="button" data-act="log">Activity</button><button class="chip" type="button" data-act="back" aria-label="${att.mode === 'agent' ? 'Take back control of the agent browser' : 'Take back control of Chrome'}">${w.stop}</button>`;
      strip.querySelector('[data-act=log]').onclick = () => showActivity();
    } else {
      strip.innerHTML = `${IC.globe}<span class="n">Controlling Chrome tab: ${esc(name || site)}${name && site ? ` <span class="h">· ${esc(site)}</span>` : ''}</span><button class="chip" type="button" data-act="back" aria-label="Take back control of the Chrome tab${name ? ': ' + esc(name) : ''}">Take back control</button>`;
    }
    strip.querySelector('[data-act=back]').onclick = ev => release(ev.currentTarget);
    row.append(strip);
  }
  // Control ended because nothing used it: what ended and why, and the way back. The browser may be off by now; then the
  // strip says only what happened.
  function paintIdle(row, strip, idle) {
    const dev = reachable().find(d => d.id === idle.device), can = Boolean(dev) && !st.paused;
    const key = ['idle', idle.id, can].join('\n');
    if (strip && strip.dataset.key === key) return;
    strip?.remove();
    strip = document.createElement('span'); strip.className = 'afile tab-live tab-idle'; strip.dataset.key = key;
    const what = idle.mode === 'agent' ? 'The agent browser closed' : idle.mode === 'chrome' ? 'Control of Chrome ended' : 'Control of the Chrome tab ended';
    const span = IDLE_FOR[idle.minutes];
    strip.innerHTML = `${IC.globe}<span class="n">${what}: not used${span ? ' for ' + span : ''}</span>${can ? '<button class="chip" type="button" data-act="again">Give control again</button>' : ''}<button class="tab-idle-x" type="button" data-act="seen" aria-label="Dismiss">${IC.x}</button>`;
    const again = strip.querySelector('[data-act=again]'); if (again) again.onclick = () => giveAgain(idle);
    strip.querySelector('[data-act=seen]').onclick = ev => dismissIdle(ev.currentTarget, idle);
    row.append(strip);
  }
  // The same ask as before: all of Chrome or an agent browser goes straight to Finish on <browser>; for a tab, the list,
  // since the tab it had may be gone or on another page.
  function giveAgain(idle) {
    const dev = reachable().find(d => d.id === idle.device);
    if (!dev) { toast('That browser is not online right now'); return; }
    if (!WIDE[idle.mode] || !dev.wide || pending(st.request)) { if (pending(st.request)) openFromButton(); else showPicker(dev.id); return; }
    view = { kind: 'asking', device: dev };
    fill(`<h2>Chrome</h2><p class="sheet-help" role="status">Asking Chrome on ${esc(dev.name)}…</p>`);
    ask(idle.mode, dev, null).then(() => { if (view && view.kind === 'asking') closeSheet(); });
  }
  async function dismissIdle(btn, idle) {
    const id = sid(), to = ses(false); if (!id || !to) return;
    btn.disabled = true;
    try {
      await api('/chrome/idle-seen', { method: 'POST', body: JSON.stringify({ session: to }) });
      if (st && stSession === id && st.idle && st.idle.id === idle.id) st.idle = null;
      signature = ''; paint(); (document.getElementById('c-tab') || document.querySelector('#comp textarea'))?.focus({ preventScroll: true }); kick();
    } catch (e) { if (e.message !== 'login') toast(e.message || 'Could not close this notice'); if (btn.isConnected) btn.disabled = false; }
  }
  async function release(btn) {
    const id = sid(), to = ses(false); if (!id || !to) return;
    btn.disabled = true;
    try {
      const mode = st && stSession === id && st.attach ? st.attach.mode : 'tab';
      await api('/chrome/release', { method: 'POST', body: JSON.stringify({ session: to }) });
      if (st && stSession === id) st.attach = null;
      signature = ''; paint(); toast(WIDE[mode] ? WIDE[mode].back : 'Took back control of the Chrome tab'); kick();
      if (view && view.kind === 'activity') showActivity();
    } catch (e) { if (e.message !== 'login') toast(e.message || 'Could not take back control'); if (btn.isConnected) btn.disabled = false; }
  }

  /* ---------- the sheet: one panel whose content changes in place ---------- */
  function mount() {
    if (sheetEl && sheetEl.isConnected) return sheetEl;
    const scrim = document.createElement('div'); scrim.className = 'scrim';
    const sh = document.createElement('div'); sh.className = 'sheet tab-sheet';
    sh.innerHTML = '<h2>Chrome</h2>';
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
    if (!st || !reachable().length) return;
    const r = st.request;
    if (pending(r)) {
      if (!tracked || tracked.id !== r.id) tracked = { id: r.id, kind: r.kind, device: r.device, deviceName: r.deviceName };
      showWait(); kick(); return;
    }
    showPicker();
  }

  /* all of Chrome and the agent browser: two rows at the top of the sheet, wherever it lists a browser's tabs or can't.
     What each is, and one button; the same words as the popup in Chrome. */
  function wideHTML(dev) {
    if (!dev.wide) return `<p class="sheet-help" id="tab-wide-old">To give control of all of Chrome or start an agent browser, update Pocket for Chrome on ${esc(dev.name)} to 0.4.0 or later.</p>`;
    const row = (kind, name, note, go) => `<li class="trusted-row"><span class="job-key-text"><span class="job-key-name">${name}</span><span class="title-note">${note}</span></span><button class="chip" type="button" data-wide="${kind}" aria-label="${WIDE[kind].go}">${go}</button></li>`;
    return `<ul class="trusted-list" id="tab-wide" aria-label="All of Chrome, or an agent browser">
        ${row('chrome', 'All of Chrome', 'Every tab in your ordinary windows, signed in as you. Never your blocked sites.', 'Give control')}
        ${row('agent', 'An agent browser', `A private window with none of your logins.${dev.incognito ? '' : ' Needs Allow in Incognito switched on first.'}`, 'Start')}
      </ul>
      <p class="sheet-help" id="tab-wide-help">${draftBox() ? 'Either starts when you send your first message, and lasts' : 'Either lasts'} until you take back control, complete this conversation, or leave it unused past the time set in Settings. You confirm in Chrome on ${esc(dev.name)}.</p>`;
  }
  const logHTML = () => (draftBox() ? '' : '<button class="chip" type="button" data-act="log">Activity</button>');
  function bindWide(dev) {
    sheetEl.querySelectorAll('[data-wide]').forEach(b => { b.onclick = () => { if (!(st && st.paused)) ask(b.dataset.wide, dev, null); }; });
    const log = sheetEl.querySelector('.tab-acts [data-act=log]'); if (log) log.onclick = () => showActivity();
  }

  /* what the conversation did in Chrome: time, what, which site. Read when opened and on Refresh; never the pages' text. */
  const clock = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  async function showActivity() {
    const id = sid(), of = ses(false); if (!id || !of) return;
    const seq = ++loadSeq;
    view = { kind: 'activity' };
    fill('<h2>Chrome activity</h2><p class="sheet-help" role="status">Loading…</p>');
    const live = () => seq === loadSeq && sid() === id && sheetEl && sheetEl.isConnected;
    let r;
    try { r = await api('/chrome/activity?session=' + encodeURIComponent(of), { cache: 'no-store' }); }
    catch (e) { if (e.message !== 'login' && live()) fill(`<h2>Chrome activity</h2><p class="sheet-help" role="alert">${esc(e.message || 'Could not load the activity')}</p>`); return; }
    if (!live()) return;
    const a = r.attach || r.last, log = (r.attach ? r.log : r.last && r.last.log) || [];
    if (!a) { fill('<h2>Chrome activity</h2><p class="sheet-help">This conversation has not controlled Chrome in the last day.</p>'); return; }
    const what = a.mode === 'chrome' ? 'All of Chrome' : a.mode === 'agent' ? 'An agent browser' : `A tab${a.site ? ' on ' + a.site : ''}`;
    const when = r.attach ? `In use since ${clock(a.since)}.` : `From ${clock(a.since)} to ${clock(a.endedAt)}. It ended because ${ENDED[a.reason] || 'it ended'}.`;
    const n = Number(a.actions) || 0;
    const count = !n ? (r.attach ? 'Nothing done yet.' : 'Nothing was done.') : `${n} action${n === 1 ? '' : 's'}${log.length < n ? `, the last ${log.length} shown` : ''}, newest first.`;
    // Newest first: when, what it did, and the site it was on (never an address, a title or page text).
    const rows = log.slice().reverse().map(l => `<li><span class="at">${esc(clock(l.at))}</span><span class="did">${esc(l.did)}</span><span class="on">${esc(l.site || '')}</span></li>`).join('');
    fill(`<h2>Chrome activity</h2>
      <p class="sheet-name">${esc(what)} on ${esc(a.deviceName || 'your browser')}</p>
      <p class="sheet-help" id="tab-log-when">${esc(when)} ${count}</p>
      ${rows ? `<ol class="tab-log" aria-label="What it did, newest first">${rows}</ol>` : ''}
      <div class="tab-acts"><button class="chip" type="button" id="tab-log-again">Refresh</button>${r.attach ? `<button class="chip" type="button" id="tab-log-back">${(WIDE[a.mode] || { stop: 'Take back control' }).stop}</button>` : ''}</div>`);
    $s('#tab-log-again').onclick = () => showActivity();
    const back = $s('#tab-log-back'); if (back) back.onclick = ev => release(ev.currentTarget);
  }

  /* the picker */
  const chipsHTML = dev => reachable().length < 2 ? '' : `<div class="tab-browsers" role="group" aria-label="Browser">${reachable().map(d =>
    `<button class="chip${d.id === dev.id ? ' set' : ''}" type="button" data-device="${esc(d.id)}" aria-pressed="${d.id === dev.id}">${esc(d.name)}</button>`).join('')}</div>`;
  function bindChips() {
    sheetEl.querySelectorAll('.tab-browsers [data-device]').forEach(c => { c.onclick = () => { if (c.getAttribute('aria-pressed') !== 'true') showPicker(c.dataset.device); }; });
  }
  async function showPicker(deviceId) {
    const reach = reachable();
    if (!reach.length) { toast('No connected browser is online right now'); return; }
    const dev = reach.find(d => d.id === deviceId) || reach.find(d => d.id === lastDevice) || reach[0];
    lastDevice = dev.id;
    const seq = ++loadSeq, id = sid();
    view = { kind: 'loading', device: dev };
    fill(`<h2>Chrome</h2>${chipsHTML(dev)}<p class="sheet-help" role="status">Loading the tabs from ${esc(dev.name)}…</p>`);
    bindChips();
    const live = () => seq === loadSeq && sid() === id && sheetEl && sheetEl.isConnected;
    try {
      // The browser's state is read again with its tabs: an extension updated a moment ago is offered all of Chrome at once.
      const [r] = await Promise.all([api('/chrome/tabs', { method: 'POST', body: JSON.stringify({ device: dev.id }), cache: 'no-store' }), Promise.resolve(refresh()).catch(() => { })]);
      if (!live()) return;
      view = { kind: 'picker', device: reachable().find(d => d.id === dev.id) || dev, tabs: Array.isArray(r.tabs) ? r.tabs.filter(t => t && t.tabId !== undefined) : [], sel: null };
      view.sel = view.tabs.find(t => t.active && !t.blocked) || null;
      renderPicker();
    } catch (e) {
      if (e.message === 'login' || !live()) return;
      if (e.code === 'need_tabs_permission') { showFirst(dev); return; }
      if (e.code === 'unreachable' || e.status === 503) { closeSheet(); toast(`Pocket for Chrome on ${dev.name} isn’t answering. Check that the browser is open.`); return; }
      view = { kind: 'loading', device: dev };
      fill(`<h2>Chrome</h2>${chipsHTML(dev)}${wideHTML(dev)}<p class="sheet-help" role="alert">${esc(e.message || 'Could not load the tabs')}</p><div class="tab-acts">${logHTML()}</div>`);
      bindChips(); bindWide(dev);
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
    fill(`<h2>Chrome</h2>${chipsHTML(device)}${wideHTML(device)}
      <h3 class="tab-group tab-one">One tab</h3>
      <div class="sheet-find"><div class="session-search">${IC.search}<input type="search" aria-label="Search tabs" placeholder="Search tabs" autocomplete="off" spellcheck="false" enterkeyhint="go" data-no-autofocus></div><p class="sheet-search-status" role="status"></p></div>
      <div class="tab-list">${list}</div>
      <div class="tab-acts">${logHTML()}<button class="chip" type="button" data-act="copy">Attach this page</button><button class="primary" type="button" data-act="use">Give control of this tab</button></div>
      <p class="sheet-help" id="tab-help">Attach this page adds the page’s text and a screenshot to your message, once. Give control of this tab lets this conversation read and click in that tab, on that site, ${draftBox() ? 'from your first message ' : ''}until you take back control or leave it unused past the time set in Settings.${a ? (a.held ? ' Giving control of something else takes back what is waiting for this conversation now.' : ' Giving control of something else takes back what this conversation controls now.') : ''}</p>`);
    bindChips(); bindWide(device);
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
    sh.querySelectorAll('.tab-acts [data-act=copy], .tab-acts [data-act=use]').forEach(b => { b.onclick = () => { if (view.sel && !(st && st.paused)) ask(b.dataset.act, device, view.sel); }; });
    syncSheet();
  }
  // The actions follow the choice and Pause all, whenever either changes.
  function syncSheet() {
    if (!sheetEl || !sheetEl.isConnected || !view || view.kind !== 'picker') return;
    const paused = Boolean(st && st.paused), off = !view.sel || paused;
    sheetEl.querySelectorAll('.tab-acts [data-act=copy], .tab-acts [data-act=use]').forEach(b => { b.disabled = off || Boolean(b.dataset.busy); });
    sheetEl.querySelectorAll('[data-wide]').forEach(b => { b.disabled = paused || Boolean(b.dataset.busy); });
    const help = sheetEl.querySelector('#tab-help'), note = sheetEl.querySelector('#tab-paused');
    if (st && st.paused && !note && help) help.insertAdjacentHTML('beforebegin', '<p class="sheet-help" id="tab-paused" role="status">Pocket is paused. Resume it before a conversation can control Chrome.</p>');
    else if (!(st && st.paused) && note) note.remove();
  }

  /* the first time: the tab list needs Chrome's own permission, asked for on that computer */
  function showFirst(dev) {
    view = { kind: 'first', device: dev };
    fill(`<h2>Chrome</h2>
      <p class="sheet-name">Let Pocket list your open tabs?</p>
      <p class="sheet-help">Pocket for Chrome on <b>${esc(dev.name)}</b> needs Chrome’s “Read your browsing history” permission to show your tabs’ titles and addresses here. Pocket reads the list only while this window is open and keeps none of it.</p>
      <p class="sheet-help">Chrome asks on that computer, not here. You can turn it off again in Pocket for Chrome’s Options.</p>
      <button class="primary" type="button" id="tab-ask-list">Ask on ${esc(dev.name)}</button>
      ${wideHTML(dev)}
      <div class="tab-acts">${logHTML()}</div>`);
    const go = $s('#tab-ask-list'); go.onclick = () => ask('list', dev, null);
    bindWide(dev);
  }

  /* ---------- asking, and Finish on <browser> ---------- */
  async function ask(kind, dev, tab, again) {
    const id = sid(); if (!id) return;
    const buttons = [...sheetEl.querySelectorAll('button[data-act=copy], button[data-act=use], button[data-wide], #tab-ask-list')];
    buttons.forEach(b => { b.disabled = true; b.dataset.busy = '1'; });
    const restore = () => buttons.forEach(b => { delete b.dataset.busy; if (b.isConnected) b.disabled = false; });
    try {
      const body = { session: ses(true), device: dev.id, kind }; if (tab) Object.assign(body, { tabId: tab.tabId, site: tab.site, title: tab.title });
      if (draftBox()) body.engine = String(tb.provider || 'claude'); // the engine chosen for the conversation that will start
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
      // The key was sent from another window: this box is a new one. Forget the key and ask once more with its own.
      if (e.code === 'draft_used' && !again && draftBox() && sid() === id) { forget(draftBox()); return ask(kind, dev, tab, true); }
      if (e.status === 503 || e.code === 'unreachable') toast(`Pocket for Chrome on ${dev.name} isn’t answering. Check that the browser is open.`);
      else toast(e.message || 'Could not ask Chrome');
      syncSheet();
    }
  }
  const bold = s => `<b>${esc(s)}</b>`;
  function waitLine(r, name) {
    const site = String(r.site || '').trim();
    if (r.state === 'fallback') {
      const then = WIDE[r.kind] ? WIDE[r.kind].then : r.kind === 'copy' ? 'Attach this page' : r.kind === 'list' ? 'Allow' : 'Give control of this tab';
      return `Click the Pocket button in Chrome on ${esc(name)}, then ${bold(then)}.`;
    }
    return `Chrome is asking on ${esc(name)}. ${r.kind === 'list' || !site ? 'Allow it there.' : `Allow ${bold(site)} there.`}`;
  }
  function showWait() {
    const r = st && st.request; if (!pending(r)) return;
    const name = r.deviceName || (tracked && tracked.deviceName) || 'your browser';
    view = { kind: 'wait', id: r.id, state: r.state };
    fill(`<h2>${r.kind === 'chrome' ? 'All of Chrome' : r.kind === 'agent' ? 'An agent browser' : 'Chrome'}</h2>
      <p class="sheet-name">Finish on ${esc(name)}</p>
      <p class="sheet-help" id="tab-wait-line" role="status">${waitLine(r, name)}</p>
      <div class="tab-acts"><button class="chip" type="button" id="tab-cancel">Cancel</button></div>`);
    $s('#tab-cancel').onclick = cancel;
  }
  async function cancel() {
    const id = sid(), of = ses(false), btn = $s('#tab-cancel'); if (!id || !of) return;
    if (btn) btn.disabled = true;
    try {
      await api('/chrome/cancel', { method: 'POST', body: JSON.stringify({ session: of }) });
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
    const state = r && r.id === t.id ? r.state : (t.kind === 'use' || WIDE[t.kind]) && st.attach ? 'done' : r ? 'cancelled' : 'gone';
    finish(state, t, r);
  }
  function finish(state, t, r) {
    const open = waiting();
    if (state === 'done') {
      if (t.kind === 'list') { if (open) showPicker(t.device); return; }
      closeSheet();
      if (t.kind === 'copy') { toast('Attached the page from Chrome'); refreshSessions(); }  // the page's files arrive through the browser bridge's incoming flow
      else if (st.attach && st.attach.held) toast((HELD[t.kind === 'use' ? 'tab' : t.kind] || HELD.tab).done);
      else toast(WIDE[t.kind] ? WIDE[t.kind].done : 'This conversation controls the Chrome tab now');
    } else if (state === 'declined') { closeSheet(); toast('Not allowed in Chrome'); }
    else if (state === 'failed') {
      const msg = (r && r.message) || 'Chrome could not do that.';
      if (open) {
        view = { kind: 'failed' };
        fill(`<h2>Chrome</h2><p class="sheet-name">That did not work on ${esc(t.deviceName || 'your browser')}</p><p class="sheet-help" role="alert">${esc(msg)}</p><div class="tab-acts"><button class="chip" type="button" id="tab-close">Close</button></div>`);
        $s('#tab-close').onclick = closeSheet;
      } else toast(msg);
    } else closeSheet(); // cancelled elsewhere, or gone
  }

  // For app.js. open: the paperclip's A page from Chrome. online: the connected browsers that can be asked now (the
  // paperclip shows that row only then). draftKey: the New box's key, or null. forget: the box was sent or started over.
  return { paint, refresh: kick, open: openFromButton, online: () => (st && stSession === sid() && st.on ? reachable() : []), draftKey: () => draftKey(false), forget, whereIs };
})();
