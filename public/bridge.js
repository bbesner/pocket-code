/* Pocket Code — the browser bridge, the app half (docs/plans/browser-bridge.md). Settings → Features → Browser bridge:
   the switch in Features' list, and its page: what is lent to a conversation right now (each with Take it back), pair a
   browser (the token shown once, with Copy), and the paired browsers, each with whether it is connected, what its Pocket
   for Chrome can lend, and Remove (asked first). Developer mode only.
   Server contract: the top-level setting `bridge` (GET/POST /api/settings, /api/me features.bridge), GET
   /api/bridge/devices → { devices, limit }, POST /api/bridge/devices { name } → 201 { ok, device, token, note }, POST
   /api/bridge/devices/:id/delete → { ok, device }. While the switch is off the device routes answer 404 bridge_off.
   GET /api/chrome/lent → { ok, paused, devices: [{ id, name, reachable, version, wide, incognito, lent: [{ session,
   conversation, mode, site, since, actions, held? }] }], heldMinutes, idleMinutes }; POST /api/chrome/release { session } takes one back.
   1.143: the setting `bridgeHeldMinutes` (15, 60, 240, or 0 for no limit) is shown from heldMinutes and saved with
   POST /api/settings. 1.163: so is `bridgeIdleMinutes`, from idleMinutes: how long control nothing uses lasts.
   Loaded before app.js: everything here runs only when called, so app.js's helpers (api, esc, toast, mountSheet, IC,
   assistantMode, vaultCopy, onSheetGone) are there by then.
   The token lives only in the read-only field that shows it: never in a variable that outlives the answer, localStorage,
   sessionStorage, the URL, a toast or the console. Done, leaving the page, closing Settings, pairing another browser and
   turning the switch off each empty the field. */
const Bridge = (() => {
  const on = () => Boolean(window.pocketFeatures?.bridge);
  const LEAD = 'Connecting lets the Pocket for Chrome browser extension show what is waiting in Pocket on its toolbar button, attach a page here or make a start card or a task of it, and give a conversation control of Chrome: one tab, all of Chrome, or a private agent browser. A connected browser cannot start or read a conversation. Nothing runs until you tap Start.';
  const LENDING = 'Giving control takes your click in Chrome each time, and lasts until you take back control, complete the conversation, or leave it unused past the time below. Blocked sites and View-only sites are in Pocket for Chrome’s Options on each computer.';
  // 1.143: how long control given in the New conversation box waits for its first message (minutes; 0 = no limit)
  const HELD_CHOICES = [[15, '15 minutes'], [60, '1 hour'], [240, '4 hours'], [0, 'No limit']];
  // The two times on the page, each a select with the same choices: its setting, and what the toast says once saved.
  const TIMES = {
    idle: { key: 'bridgeIdleMinutes', said: t => t ? 'Unused control is taken back after ' + t : 'Unused control has no time limit' },
    held: { key: 'bridgeHeldMinutes', said: t => t ? 'Control that waits is taken back after ' + t : 'Control that waits has no time limit' },
  };
  const minutes = { idle: null, held: null }; // from /api/chrome/lent; null until it is known
  const choiceOf = m => HELD_CHOICES.find(([v]) => v === m);
  let host = null, devices = null, live = null, limit = 10, loading = null, after = null; // live: /api/chrome/lent's devices by id, or null when it could not be read; after: what to say (and focus) once Settings reopens after a remove

  /* ---------- words ---------- */
  const valid = at => at && !Number.isNaN(new Date(at).getTime());
  const dateOf = at => { const d = new Date(at); return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }); };
  const when = at => typeof CheckBacks !== 'undefined' ? CheckBacks.when(at) : new Date(at).toLocaleString();
  function factsOf(d) {
    const out = [valid(d.createdAt) ? 'Connected ' + dateOf(d.createdAt) : 'Connected'];
    if (!valid(d.lastSeenAt)) out.push('Never used');
    else { out.push('Last used ' + when(d.lastSeenAt)); out.push(valid(d.lastSendAt) ? 'Last page or note ' + when(d.lastSendAt) : 'No page or note yet'); }
    return out.join(' · ');
  }
  const switchWords = v => v ? 'On: a browser you connect can show what is waiting in Pocket, attach pages here, and give a conversation control of Chrome'
    : 'Off. Turn on to connect the Pocket for Chrome extension, so a browser can see what is waiting, attach pages here and give a conversation control of Chrome';
  // Whether the browser is online now, and what its Pocket for Chrome can lend. '' while that is not known.
  function nowOf(d) {
    const x = live?.get(d.id); if (!x) return '';
    if (!x.reachable) return 'Not online right now. Open Chrome on that computer.';
    if (!x.wide) return 'Online now. Its Pocket for Chrome is an older one and gives control of one tab at a time: update it to 0.4.0 or later for all of Chrome and the agent browser.';
    return `Online now · Pocket for Chrome ${x.version || '0.4.0 or later'} · ${x.incognito ? 'agent browser ready' : 'agent browser needs Allow in Incognito'}`;
  }
  const LENT = { chrome: 'All of Chrome', agent: 'An agent browser' };
  const clock = at => valid(at) ? new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const lentRows = () => live ? [...live.values()].flatMap(x => (Array.isArray(x.lent) ? x.lent : []).map(l => ({ ...l, deviceName: x.name }))) : [];

  /* ---------- markup ---------- */
  // The switch row (Features' list) and the page; organizeSettings moves each to its place. Nothing in Assistant mode.
  function settingsHTML() {
    if (typeof assistantMode === 'function' && assistantMode()) return '';
    const v = on();
    return `<button class="opt" id="s-bridge" aria-pressed="${v}"><span class="dot${v ? ' on' : ''}"></span><span>Connected browsers<span class="sub" id="s-bridge-state">${esc(switchWords(v))}</span></span></button>
    <div class="bridge-settings" id="s-bridge-page">
     <div class="title-settings model-offer" id="s-bridge-intro">
      <p class="title-note" id="s-bridge-lead">${esc(LEAD)}</p>
      <p class="title-note" id="s-bridge-lending">${esc(LENDING)}</p>
      <p class="title-note automation-inactive-note" id="s-bridge-off"${v ? ' hidden' : ''}>These apply when Connected browsers is on.</p>
     </div>
     <div class="title-settings model-offer" id="s-bridge-lent-group" role="group" aria-labelledby="s-bridge-lent-h"${v ? '' : ' hidden'}>
      <h3 class="vault-set-head" id="s-bridge-lent-h">Under Pocket’s control now</h3>
      <ul class="trusted-list" id="s-bridge-lent" aria-labelledby="s-bridge-lent-h" hidden></ul>
      <p class="trusted-empty" id="s-bridge-lent-empty">Loading…</p>
     </div>
     <div class="title-settings model-offer" id="s-bridge-idle-group" role="group" aria-labelledby="s-bridge-idle-h"${v ? '' : ' hidden'}>
      <h3 class="vault-set-head" id="s-bridge-idle-h">Control that goes unused</h3>
      <label class="voice-field">Take back control after no activity for<select id="s-bridge-idle" aria-describedby="s-bridge-idle-note" disabled>${HELD_CHOICES.map(([m, l]) => `<option value="${m}">${l}</option>`).join('')}</select></label>
      <p class="title-note" id="s-bridge-idle-note">The time starts when a reply to your message finishes, and starts over with each message you send. Control never ends while that reply is running. Each conversation has its own time.</p>
     </div>
     <div class="title-settings model-offer" id="s-bridge-held-group" role="group" aria-labelledby="s-bridge-held-h"${v ? '' : ' hidden'}>
      <h3 class="vault-set-head" id="s-bridge-held-h">Control that waits for a first message</h3>
      <label class="voice-field">Take back control after<select id="s-bridge-held" aria-describedby="s-bridge-held-note" disabled>${HELD_CHOICES.map(([m, l]) => `<option value="${m}">${l}</option>`).join('')}</select></label>
      <p class="title-note" id="s-bridge-held-note">Control you give in the New conversation box waits for that conversation’s first message, and nothing can use it until then. It also ends when you choose Take back control, start the box over or pause Pocket, and when Chrome or Pocket restarts.</p>
     </div>
     <div class="title-settings model-offer" id="s-bridge-pair-group" role="group" aria-labelledby="s-bridge-pair-h">
      <h3 class="vault-set-head" id="s-bridge-pair-h">Connect a browser</h3>
      <form class="access-form" id="s-bridge-form" novalidate aria-labelledby="s-bridge-pair-h">
        <label class="voice-field">Name this browser<input id="s-bridge-name" type="text" maxlength="40" placeholder="Office desktop" autocomplete="off" spellcheck="false" enterkeyhint="go" aria-describedby="s-bridge-name-err"></label>
        <p class="vault-field-error" id="s-bridge-name-err" role="alert"></p>
        <span class="vault-set-actions"><button class="chip" type="submit" id="s-bridge-pair">Connect</button></span>
      </form>
      <div class="bridge-once" id="s-bridge-once" role="group" aria-labelledby="s-bridge-once-h" hidden>
        <p class="vault-key-note" id="s-bridge-once-h"></p>
        <label class="vault-key-label" for="s-bridge-token">Token</label>
        <textarea class="vault-key" id="s-bridge-token" readonly rows="2" spellcheck="false" autocapitalize="none" autocorrect="off" autocomplete="off" aria-describedby="s-bridge-where"></textarea>
        <div class="vault-key-actions"><button type="button" class="chip" id="s-bridge-copy">${IC.copy}Copy</button></div>
        <p class="sheet-help" id="s-bridge-where">In Pocket for Chrome, open Options and paste the token with this Pocket's address. It is not shown again.</p>
        <label class="vault-key-label" for="s-bridge-origin">This Pocket's address</label>
        <textarea class="vault-key" id="s-bridge-origin" readonly rows="1" spellcheck="false" autocapitalize="none" autocorrect="off" autocomplete="off"></textarea>
        <div class="vault-key-actions"><button type="button" class="chip" id="s-bridge-copy-origin">${IC.copy}Copy</button><button type="button" class="primary" id="s-bridge-done">Done</button></div>
      </div>
     </div>
     <div class="title-settings model-offer" id="s-bridge-list-group" role="group" aria-labelledby="s-bridge-list-h">
      <h3 class="vault-set-head" id="s-bridge-list-h">Connected browsers</h3>
      <ul class="trusted-list" id="s-bridge-list" aria-labelledby="s-bridge-list-h" hidden></ul>
      <p class="trusted-empty" id="s-bridge-empty">${v ? 'Loading the connected browsers…' : 'Connected browsers are kept while this is off. Turn it on to see them.'}</p>
      <p class="title-note" id="s-bridge-status" role="status"></p>
      <p class="vault-field-error" id="s-bridge-error" role="alert"></p>
     </div>
    </div>`;
  }
  const rowHTML = d => { const now = nowOf(d); return `<li class="trusted-row" data-bridge-device="${esc(d.id)}"><span class="job-key-text"><span class="job-key-name">${esc(d.name)}</span>${now ? `<span class="title-note bridge-now${live.get(d.id).reachable ? ' on' : ''}" data-bridge-now>${esc(now)}</span>` : ''}<span class="title-note" data-bridge-facts>${esc(factsOf(d))}</span></span><button type="button" class="chip" data-bridge-remove="${esc(d.id)}" aria-label="Disconnect ${esc(d.name)}">Disconnect</button></li>`; };
  const lentHTML = l => {
    const what = LENT[l.mode] || `A tab${l.site ? ' on ' + l.site : ''}`, since = clock(l.since), n = Number(l.actions) || 0;
    // 1.143: given in the New conversation box, so nothing controls it until that conversation's first message
    const facts = l.held ? [since && 'Waiting since ' + since, 'starts when you send its first message'].filter(Boolean).join(' · ')
      : [since && 'Since ' + since, l.mode !== 'tab' && l.site && 'now on ' + l.site, n ? `${n} action${n === 1 ? '' : 's'}` : 'nothing done yet'].filter(Boolean).join(' · ');
    return `<li class="trusted-row" data-bridge-lent="${esc(l.session)}"><span class="job-key-text"><span class="job-key-name">${esc(what)} on ${esc(l.deviceName)}</span><span class="title-note bridge-conv">${esc(l.conversation || 'A conversation')}</span><span class="title-note" data-bridge-lent-facts>${esc(facts)}</span></span><button type="button" class="chip" data-bridge-back="${esc(l.session)}" aria-label="${esc(`Take back control of ${what.replace(/^A/, 'a')} from ${l.conversation || 'the conversation'}`)}">Take back control</button></li>`;
  };

  /* ---------- painting ---------- */
  const $h = sel => host?.querySelector(sel) || null;
  const say = (text = '') => { const s = $h('#s-bridge-status'); if (s) s.textContent = text; };
  const alertLine = (text = '') => { const e = $h('#s-bridge-error'); if (e) e.textContent = text; };
  function paintSwitch() {
    const b = $h('#s-bridge'); if (!b) return;
    const v = on();
    b.setAttribute('aria-pressed', String(v)); b.querySelector('.dot').classList.toggle('on', v);
    $h('#s-bridge-state').textContent = switchWords(v);
  }
  function paintPage() {
    if (!$h('#s-bridge-page')) return;
    const v = on();
    $h('#s-bridge-off').hidden = v;
    const name = $h('#s-bridge-name'), pair = $h('#s-bridge-pair');
    name.disabled = !v; pair.disabled = !v;
    if (!v) { hideToken(); devices = null; live = null; }
    const lentGroup = $h('#s-bridge-lent-group'), lentList = $h('#s-bridge-lent'), lentEmpty = $h('#s-bridge-lent-empty');
    if (lentGroup) {
      const lent = v ? lentRows() : [];
      lentGroup.hidden = !v;
      lentList.innerHTML = lent.map(lentHTML).join('');
      lentList.hidden = !lent.length; lentEmpty.hidden = lent.length > 0;
      lentEmpty.textContent = !devices ? 'Loading…' : !live ? 'Could not check what Pocket controls. Reopen this page to try again.' : 'Pocket controls nothing in your browsers right now.';
    }
    for (const which of Object.keys(TIMES)) {
      const group = $h(`#s-bridge-${which}-group`), sel = $h('#s-bridge-' + which);
      if (!group || !sel) continue;
      group.hidden = !v;
      const known = Boolean(choiceOf(minutes[which]));
      if (sel.dataset.saving) continue; // a list read meanwhile must not put the old choice back over the one being saved
      if (known) sel.value = String(minutes[which]);
      sel.disabled = !v || !known;
    }
    const list = $h('#s-bridge-list'), empty = $h('#s-bridge-empty');
    const rows = v && devices ? devices : [];
    list.innerHTML = rows.map(rowHTML).join('');
    list.hidden = !rows.length;
    empty.hidden = rows.length > 0;
    empty.textContent = !v ? 'Connected browsers are kept while this is off. Turn it on to see them.'
      : !devices ? 'Loading the connected browsers…' : `No browser is connected yet. Up to ${limit} can be.`;
  }
  // The token's field, emptied and hidden. Called on Done, on leaving the page or Settings, before another pairing, and off.
  function hideToken() {
    const once = $h('#s-bridge-once'); if (!once) return;
    const t = $h('#s-bridge-token'), o = $h('#s-bridge-origin');
    if (t) t.value = ''; if (o) o.value = '';
    $h('#s-bridge-once-h').textContent = '';
    once.hidden = true;
  }
  function load() {
    if (!on() || !host?.isConnected) return Promise.resolve();
    if (loading) return loading;
    $h('#s-bridge-list')?.setAttribute('aria-busy', 'true');
    // What is lent and which browsers are connected is a second answer: the list still shows without it.
    const lent = api('/chrome/lent', { cache: 'no-store' }).then(r => {
      if (choiceOf(r.heldMinutes)) minutes.held = r.heldMinutes;
      if (choiceOf(r.idleMinutes)) minutes.idle = r.idleMinutes;
      return new Map((Array.isArray(r.devices) ? r.devices : []).map(x => [x.id, x]));
    }, () => null);
    loading = Promise.all([api('/bridge/devices', { cache: 'no-store' }), lent]).then(([d, l]) => {
      devices = Array.isArray(d.devices) ? d.devices : []; limit = d.limit > 0 ? d.limit : limit; live = l;
      alertLine(''); paintPage();
    }, e => {
      if (e.message === 'login') return;
      if (e.code === 'bridge_off' && window.pocketFeatures) { window.pocketFeatures.bridge = false; paintSwitch(); paintPage(); return; }
      devices = devices || []; paintPage(); alertLine(e.message || 'Could not load the connected browsers.');
    }).finally(() => { loading = null; $h('#s-bridge-list')?.removeAttribute('aria-busy'); });
    return loading;
  }

  /* ---------- actions ---------- */
  async function toggle(b) {
    const want = !on(); b.disabled = true;
    try {
      const srv = await api('/settings', { method: 'POST', body: JSON.stringify({ bridge: want }), signal: AbortSignal.timeout(8000) });
      window.pocketFeatures = { ...(window.pocketFeatures || {}), bridge: Boolean(srv.bridge) };
      devices = null; live = null; alertLine(''); say('');
      paintSwitch(); paintPage(); load();
      toast(srv.bridge ? 'Connected browsers is on' : 'Connected browsers is off');
    } catch (err) { if (err.message !== 'login') toast('Could not save: ' + (err.message || 'error')); }
    finally { if (b.isConnected) b.disabled = false; }
  }
  async function saveTime(which, sel) {
    const { key, said } = TIMES[which], want = Number(sel.value), was = minutes[which];
    sel.disabled = true; sel.dataset.saving = '1';
    try {
      const srv = await api('/settings', { method: 'POST', body: JSON.stringify({ [key]: want }), signal: AbortSignal.timeout(8000) });
      const now = minutes[which] = choiceOf(srv[key]) ? srv[key] : want;
      toast(said(now && choiceOf(now)[1].replace(/^1 hour$/, 'an hour')));
    } catch (err) {
      if (was != null) sel.value = String(was);
      if (err.message !== 'login') toast('Could not save: ' + (err.message || 'error'));
    } finally { delete sel.dataset.saving; if (sel.isConnected) sel.disabled = !on(); }
  }
  async function pair(ev) {
    ev.preventDefault();
    const name = $h('#s-bridge-name'), err = $h('#s-bridge-name-err'), btn = $h('#s-bridge-pair');
    if (!on() || btn.disabled) return;
    hideToken(); err.textContent = ''; name.removeAttribute('aria-invalid'); alertLine(''); say('');
    btn.disabled = true;
    try {
      const r = await api('/bridge/devices', { method: 'POST', body: JSON.stringify({ name: name.value }), cache: 'no-store' });
      if (!host?.isConnected) return;
      name.value = '';
      showToken(r);
      load();
    } catch (e) {
      if (e.message === 'login') return;
      if (e.code === 'bridge_off') { window.pocketFeatures.bridge = false; paintSwitch(); paintPage(); alertLine(e.message); return; }
      err.textContent = e.message || 'Could not connect this browser.';
      if (['bad_name', 'name_taken'].includes(e.code)) name.setAttribute('aria-invalid', 'true');
      name.focus({ preventScroll: true });
    } finally { if (btn.isConnected) btn.disabled = !on(); }
  }
  // The answer to Pair is the only place the token exists in the app; it goes into the field and the answer is dropped.
  function showToken(r) {
    const once = $h('#s-bridge-once');
    $h('#s-bridge-once-h').textContent = `${r.device?.name ? `Connected “${r.device.name}”. ` : ''}${r.note || 'This is the only time the token is shown.'}`;
    $h('#s-bridge-token').value = r.token || '';
    $h('#s-bridge-origin').value = location.origin;
    once.hidden = false;
    requestAnimationFrame(() => { if (!once.hidden) { once.scrollIntoView({ block: 'nearest' }); $h('#s-bridge-copy')?.focus({ preventScroll: true }); } });
  }
  // Take it back, from the page: the same route as the strip over the message box. The list is read again either way.
  async function takeBack(btn) {
    const session = btn.dataset.bridgeBack, row = lentRows().find(l => l.session === session);
    btn.disabled = true; alertLine(''); say('');
    try {
      await api('/chrome/release', { method: 'POST', body: JSON.stringify({ session }) });
      if (loading) await loading;   // a read that began before this release would still show the row
      await load();
      if (host?.isConnected) { say(row ? `Took back control of ${(LENT[row.mode] || 'the tab').replace(/^A/, 'a')} from ${row.conversation || 'the conversation'}.` : 'Took back control.'); ($h('[data-bridge-back]') || $h('#s-bridge-name'))?.focus({ preventScroll: true }); }
    } catch (e) {
      if (e.message === 'login') return;
      if (btn.isConnected) btn.disabled = false;
      alertLine(e.message || 'Could not take back control.');
    }
  }
  const copy = (text, btn, what) => typeof vaultCopy === 'function' ? vaultCopy(text, btn, what) : navigator.clipboard?.writeText(text).then(() => toast(what + ' copied'), () => toast('Copy failed'));
  // Remove asks first, in a sheet of its own (the job keys' confirm); either answer returns to this page.
  function confirmRemove(id) {
    const d = devices?.find(x => x.id === id); if (!d) return;
    const scrim = document.createElement('div'); scrim.className = 'scrim';
    const sh = document.createElement('div'); sh.className = 'sheet bridge-confirm';
    sh.innerHTML = `<h2>${esc(`Disconnect ${d.name}?`)}</h2><p class="sheet-help">Its token stops working at once, so the extension on that browser can no longer show Pocket's status, attach pages or give control of Chrome, and you take back control of anything Pocket controls in it. Connect it again to use it with Pocket.</p>`
      + `<button type="button" class="opt doc-danger" data-yes>${IC.tick}<span>Disconnect</span></button><button type="button" class="opt" data-no>${IC.x}<span>Keep it as it is</span></button>`;
    mountSheet(scrim, sh);
    const back = () => { const b = sh._settingsParent; if (b) b(); else closeCurrentSheet?.(); };
    const yes = sh.querySelector('[data-yes]');
    sh.querySelector('[data-no]').onclick = () => { after = { focus: id }; back(); };
    yes.onclick = async () => {
      yes.disabled = true;
      try {
        await api(`/bridge/devices/${encodeURIComponent(id)}/delete`, { method: 'POST', body: '{}' });
        after = { status: `Disconnected ${d.name}. Its token no longer works.` };
      } catch (e) {
        if (e.message === 'login') return;
        after = { error: e.message || 'Could not disconnect this browser.', focus: id };
      }
      back();
    };
    yes.focus({ preventScroll: true });
  }

  /* ---------- binding ---------- */
  function bindSettings(sh) {
    const page = sh.querySelector('#s-bridge-page'), sw = sh.querySelector('#s-bridge');
    if (!page || !sw) { host = null; return; }
    host = sh; devices = null; live = null; loading = null;
    sw.onclick = () => toggle(sw);
    page.querySelector('#s-bridge-form').onsubmit = pair;
    for (const which of Object.keys(TIMES)) page.querySelector('#s-bridge-' + which).onchange = e => saveTime(which, e.currentTarget);
    page.querySelector('#s-bridge-name').addEventListener('input', e => { e.target.removeAttribute('aria-invalid'); });
    page.querySelector('#s-bridge-copy').onclick = e => copy(page.querySelector('#s-bridge-token').value, e.currentTarget, 'Token');
    page.querySelector('#s-bridge-copy-origin').onclick = e => copy(page.querySelector('#s-bridge-origin').value, e.currentTarget, 'Address');
    page.querySelector('#s-bridge-done').onclick = () => { hideToken(); page.querySelector('#s-bridge-name').focus({ preventScroll: true }); };
    page.querySelector('#s-bridge-token').addEventListener('focus', e => e.target.select());
    page.querySelector('#s-bridge-origin').addEventListener('focus', e => e.target.select());
    page.querySelector('#s-bridge-list').addEventListener('click', e => { const b = e.target.closest('[data-bridge-remove]'); if (b) confirmRemove(b.dataset.bridgeRemove); });
    page.querySelector('#s-bridge-lent').addEventListener('click', e => { const b = e.target.closest('[data-bridge-back]'); if (b && !b.disabled) takeBack(b); });
    // Leaving the page (its panel hidden) or Settings (the sheet gone) empties the token's field; coming back reloads the list.
    const panel = page.closest('[data-settings-panel]');
    if (panel) new MutationObserver(() => { if (panel.hidden) hideToken(); else load(); }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    if (typeof onSheetGone === 'function') onSheetGone(sh, () => { hideToken(); if (host === sh) host = null; });
    paintPage();
    const next = after; after = null;
    if (panel && !panel.hidden) load().then(() => {
      if (!next || !host?.isConnected) return;
      if (next.status) say(next.status);
      if (next.error) alertLine(next.error);
      // Focus returns to the row's Remove (kept, or refused), else the next row's, else the name field.
      const own = next.focus && $h(`[data-bridge-remove="${CSS.escape(next.focus)}"]`);
      (own || $h('[data-bridge-remove]') || $h('#s-bridge-name'))?.focus({ preventScroll: true });
    });
  }
  // app.js: Settings' own load of /api/settings, so the switch shows the server's value.
  function fromSettings(srv) {
    if (!srv || typeof srv.bridge !== 'boolean' || !host?.isConnected) return;
    if (Boolean(window.pocketFeatures?.bridge) === srv.bridge) return;
    window.pocketFeatures = { ...(window.pocketFeatures || {}), bridge: srv.bridge };
    devices = null; live = null; paintSwitch(); paintPage(); load();
  }

  return { on, settingsHTML, bindSettings, fromSettings };
})();
