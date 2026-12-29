/* Pocket Code — Jarvis control, the app half (desk-hub.mjs on the server). The owner gives a conversation control of
   Jarvis on one of their devices by clicking in Jarvis there; nothing in Pocket starts it. While control lasts, the
   conversation's message box shows a strip, the same one as a Chrome tab in use: which device, what it last did,
   Activity and Take back control. When control ended by itself (unused past the limit, or the device stopped answering)
   the strip says so until it is closed.
   Server contract (owner routes, Pocket's own sign-in cookie):
     GET  /api/desk/state?session=<id>    -> { on, paused, idleMinutes, grant: {id, session, deviceName, platform, version,
          since, actions, last, reachable} | null, ended?: {id, deviceName, endedAt, reason:'idle'|'lost'} }
     POST /api/desk/release    { session } -> { ok, released }
     POST /api/desk/ended-seen { session } -> { ok }
     GET  /api/desk/activity?session=<id> -> { ok, grant, log:[{at, did, failed?}], last: {…grant, log, endedAt, reason} | null }
          (failed: a code, on what the conversation asked for and did not finish)
   Asked for every 5 seconds while a conversation is open and Jarvis control is on, every 60 while it is off or the answer
   failed, and not at all while no conversation is open or the window is hidden. Nothing here is kept in localStorage,
   the URL or the console. Loaded before app.js: everything runs only when called, so app.js's helpers (api, esc, toast,
   mountSheet, closeCurrentSheet, IC, chatId) are there by then. */
const Desk = (() => {
  const POLL_ON = 5000, POLL_OFF = 60000;
  const ENDED = { owner: 'you took back control', device: 'control was released in Jarvis', completed: 'the conversation was completed', paused: 'Pocket was paused', replaced: 'control was given to something else instead',
    idle: 'nothing used it for the time set in Settings', lost: 'the device stopped answering', off: 'Jarvis control was switched off', unenrolled: 'the device is no longer connected to Pocket', restart: 'Pocket restarted' };
  const IDLE_FOR = { 15: '15 minutes', 60: '1 hour', 240: '4 hours' };
  const OFF = { on: false, paused: false, grant: null, ended: null, idleMinutes: 60 };
  let st = null, stSession = null, failed = false;
  let timer = null, busy = null, signature = '';
  let sheetEl = null, loadSeq = 0, showing = false;

  const sid = () => (typeof chatId !== 'undefined' && chatId) || null;
  const visible = () => document.visibilityState !== 'hidden';
  const sign = s => s ? JSON.stringify([s.on, s.paused, s.grant && [s.grant.id, s.grant.deviceName, s.grant.last, s.grant.actions, s.grant.reachable], s.ended && s.ended.id]) : '';
  const norm = a => { const o = a && typeof a === 'object' ? a : {}; return { on: Boolean(o.on), paused: Boolean(o.paused), idleMinutes: Number(o.idleMinutes) || 0,
    grant: o.grant && typeof o.grant === 'object' ? o.grant : null, ended: o.ended && typeof o.ended === 'object' ? o.ended : null }; };

  /* ---------- the state, and when to ask for it ---------- */
  function take(id, answer) {
    if (sid() !== id) return;
    failed = false; stSession = id; st = norm(answer);
    const now = sign(st);
    if (now !== signature) { signature = now; paint(); if (showing) showActivity(); }
  }
  function refresh() {
    const id = sid(); if (!id) return Promise.resolve();
    if (busy) return busy;
    if (!window.pocketFeatures || !window.pocketFeatures.desk) { take(id, OFF); return Promise.resolve(); }
    busy = api('/desk/state?session=' + encodeURIComponent(id), { cache: 'no-store' }).then(a => take(id, a), e => {
      if (e.message === 'login') return;
      failed = true;
      if (stSession !== id) { stSession = id; st = null; }
    }).finally(() => { busy = null; });
    return busy;
  }
  const delay = () => (st && st.on && !failed ? POLL_ON : POLL_OFF);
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
    if (stSession !== id) { st = null; stSession = null; failed = false; signature = ''; kick(); return; }
    if (!timer && !busy) schedule();
  }
  document.addEventListener('visibilitychange', () => { if (!visible()) stop(); else if (sid()) kick(); });

  /* ---------- the strip in the message box ---------- */
  function paint() {
    ensure();
    const id = sid(), known = id && stSession === id ? st : null;
    const row = document.getElementById('attrow') || document.getElementById('tabrow'); if (!row) return; // tabrow: the same strip under the Working row
    let strip = row.querySelector('.desk-live');
    const g = known && known.on ? known.grant : null, ended = known && known.on && !g ? known.ended : null;
    if (!g && !ended) { strip?.remove(); return; }
    const key = g ? ['on', g.id, g.deviceName, g.last, g.reachable, known.paused].join('\n') : ['ended', ended.id].join('\n');
    if (strip && strip.dataset.key === key) return;
    strip?.remove();
    strip = document.createElement('span'); strip.dataset.key = key;
    if (g) {
      // The words that matter come first: the strip cuts its end off on a narrow screen.
      const note = !g.reachable ? 'not answering' : g.last || '';
      strip.className = 'afile desk-live';
      strip.innerHTML = `${IC.desktop}<span class="n">Controlling Jarvis on ${esc(g.deviceName || 'your device')}${note ? ` <span class="h">· ${esc(note)}</span>` : ''}</span><button class="chip" type="button" data-act="log">Activity</button><button class="chip" type="button" data-act="back" aria-label="Take back control of Jarvis on ${esc(g.deviceName || 'your device')}">Take back control</button>`;
      strip.querySelector('[data-act=log]').onclick = ev => showActivity(ev.currentTarget);
      strip.querySelector('[data-act=back]').onclick = ev => release(ev.currentTarget);
    } else {
      // Control ended by itself: what ended and why. Giving it again happens in Jarvis on that device, so there is no button for it here.
      const span = IDLE_FOR[known.idleMinutes];
      const why = ended.reason === 'lost' ? 'the device stopped answering' : `not used${span ? ' for ' + span : ''}`;
      strip.className = 'afile desk-live tab-idle';
      strip.innerHTML = `${IC.desktop}<span class="n">Control of Jarvis on ${esc(ended.deviceName || 'your device')} ended: ${why}. Give it again from Jarvis there.</span><button class="tab-idle-x" type="button" data-act="seen" aria-label="Dismiss">${IC.x}</button>`;
      strip.querySelector('[data-act=seen]').onclick = ev => dismiss(ev.currentTarget, ended);
    }
    row.append(strip);
  }
  async function release(btn) {
    const id = sid(); if (!id) return;
    btn.disabled = true;
    try {
      const name = st && stSession === id && st.grant ? st.grant.deviceName : '';
      await api('/desk/release', { method: 'POST', body: JSON.stringify({ session: id }) });
      if (st && stSession === id) st.grant = null;
      signature = ''; paint(); toast(`Took back control of Jarvis${name ? ' on ' + name : ''}`); kick();
      if (showing) showActivity();
    } catch (e) { if (e.message !== 'login') toast(e.message || 'Could not take back control'); if (btn.isConnected) btn.disabled = false; }
  }
  async function dismiss(btn, ended) {
    const id = sid(); if (!id) return;
    btn.disabled = true;
    try {
      await api('/desk/ended-seen', { method: 'POST', body: JSON.stringify({ session: id }) });
      if (st && stSession === id && st.ended && st.ended.id === ended.id) st.ended = null;
      signature = ''; paint(); document.querySelector('#comp textarea')?.focus({ preventScroll: true }); kick();
    } catch (e) { if (e.message !== 'login') toast(e.message || 'Could not close this notice'); if (btn.isConnected) btn.disabled = false; }
  }

  /* ---------- Activity: what the conversation did through Jarvis. Time and the tool's words; never what was typed, a
     command, a path or what was on the screen. Read when opened, on Refresh, and when the strip's state changes. ---------- */
  const clock = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const TITLE = '<h2>Jarvis activity</h2>';
  // What became of a command that did not finish. The words are Pocket's, picked by the code; never the device's.
  const FAILED = { blocked: 'blocked by Jarvis', declined: 'not allowed on the device', timeout: 'no answer in time, may have run', cancelled: 'stopped, may have partly run',
    no_answer: 'nobody answered', busy: 'Jarvis was busy', bad_args: 'not understood by Jarvis', unknown_tool: 'not available there', not_saved: 'could not be saved', released: 'control ended first' };
  function fill(html, opener) {
    if (!(sheetEl && sheetEl.isConnected)) {
      const scrim = document.createElement('div'); scrim.className = 'scrim';
      const sh = document.createElement('div'); sh.className = 'sheet tab-sheet';
      sh.innerHTML = TITLE;
      mountSheet(scrim, sh, opener || document.querySelector('.desk-live [data-act=log]'));
      sheetEl = sh;
    }
    sheetEl.querySelectorAll(':scope > :not(.sheet-close)').forEach(n => n.remove());
    sheetEl.insertAdjacentHTML('beforeend', html);
    const h = sheetEl.querySelector('h2'); if (h) h.id = 'sheet-title';
    sheetEl.setAttribute('aria-labelledby', 'sheet-title');
    return sheetEl;
  }
  async function showActivity(opener) {
    const id = sid(); if (!id) return;
    if (!opener && !(sheetEl && sheetEl.isConnected)) { showing = false; return; } // the sheet was closed: nothing to redraw
    const seq = ++loadSeq, first = !(sheetEl && sheetEl.isConnected); // not `showing`: that stays set after the sheet is closed
    showing = true;
    if (first) fill(`${TITLE}<p class="sheet-help" role="status">Loading…</p>`, opener).focus({ preventScroll: true });
    const live = () => seq === loadSeq && sid() === id && sheetEl && sheetEl.isConnected;
    let r;
    try { r = await api('/desk/activity?session=' + encodeURIComponent(id), { cache: 'no-store' }); }
    catch (e) { if (e.message !== 'login' && live()) fill(`${TITLE}<p class="sheet-help" role="alert">${esc(e.message || 'Could not load the activity')}</p>`); return; }
    if (!live()) return;
    const a = r.grant || r.last, log = (r.grant ? r.log : r.last && r.last.log) || [];
    if (!a) { fill(`${TITLE}<p class="sheet-help">This conversation has not used Jarvis in the last day.</p>`); return; }
    const when = r.grant ? `In use since ${clock(a.since)}.` : `From ${clock(a.since)} to ${clock(a.endedAt)}. It ended because ${ENDED[a.reason] || 'it ended'}.`;
    const n = Number(a.actions) || 0;
    const done = log.filter(l => !l.failed).length, not = log.length - done;
    const count = (!n ? (r.grant ? 'Nothing done yet.' : 'Nothing was done.') : `${n} action${n === 1 ? '' : 's'}${done < n ? `, the last ${done} shown` : ''}${log.length > 1 ? ', newest first' : ''}.`)
      + (not ? ` ${not} did not finish.` : '');
    const rows = log.slice().reverse().map(l => `<li${l.failed ? ' data-failed' : ''}><span class="at">${esc(clock(l.at))}</span><span class="did">${esc(l.did)}</span><span class="on">${l.failed ? esc(FAILED[l.failed] || 'did not finish') : ''}</span></li>`).join('');
    fill(`${TITLE}
      <p class="sheet-name">Jarvis on ${esc(a.deviceName || 'your device')}</p>
      <p class="sheet-help" id="desk-log-when">${esc(when)} ${count}</p>
      ${rows ? `<ol class="tab-log" aria-label="What it did, newest first">${rows}</ol>` : ''}
      <div class="tab-acts"><button class="chip" type="button" id="desk-log-again">Refresh</button>${r.grant ? '<button class="chip" type="button" id="desk-log-back">Take back control</button>' : ''}</div>`);
    sheetEl.querySelector('#desk-log-again').onclick = () => showActivity(true);
    const back = sheetEl.querySelector('#desk-log-back'); if (back) back.onclick = ev => release(ev.currentTarget);
  }

  return { paint, kick, state: () => (sid() && stSession === sid() ? st : null) };
})();
