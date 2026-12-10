/* Pocket Code — delegated supervision in the conversation.
   While an assistant the owner allowed is supervising the open conversation, a strip in the message box says who, and
   one button takes it back. The strip sits where the Chrome strip sits (the attachment row, or the row under Working
   while a reply runs), so it is in reach while the conversation is idle, waiting or working. The server ends the
   grant before it answers; the strip goes only after that answer. Names are the owner's own words for a supervisor
   and carry no authority. */
const Supervision = (() => {
  let session = '', view = null;
  const ended = new Set(); // grants this page took back: a slower answer that still names one is not shown again
  const row = () => document.getElementById('attrow') || document.getElementById('tabrow');
  const open = () => (typeof chatId !== 'undefined' && chatId === session ? view : null);
  const untilText = at => {
    const t = typeof at === 'number' ? at : Date.parse(at); if (!Number.isFinite(t)) return '';
    const d = new Date(t), sameDay = d.toDateString() === new Date().toDateString();
    return d.toLocaleString([], sameDay ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  };

  function paint() {
    const r = row(); if (!r) return;
    let strip = r.querySelector('.sup-live');
    const v = open();
    if (!v) { strip?.remove(); return; }
    const key = [v.id, v.label, v.expiresAt].join('\n');
    if (strip && strip.dataset.key === key) return;
    strip?.remove();
    strip = document.createElement('span'); strip.className = 'afile tab-live sup-live'; strip.dataset.key = key;
    const until = untilText(v.expiresAt);
    // The words that matter come first: the strip cuts its end off on a narrow screen.
    strip.innerHTML = `${IC.agents}<span class="n">Supervised by ${esc(v.label)}${until ? ` <span class="h">· until ${esc(until)}</span>` : ''}</span><button class="chip" type="button" data-act="back">Take back from ${esc(v.label)}</button>`;
    strip.querySelector('[data-act=back]').onclick = ev => takeBack(ev.currentTarget);
    r.prepend(strip); // before attachments and the Chrome strip: who else may act here is the first thing to know
  }

  async function takeBack(btn) {
    const id = session, v = open(); if (!id || !v) return;
    btn.disabled = true;
    try {
      const r = await api('/session/' + encodeURIComponent(id) + '/supervision/take-back', { method: 'POST', body: '{}' });
      ended.add(v.id);
      if (session === id) view = null;
      paint();
      toast(r.took ? `You took this conversation back from ${r.label || v.label}` : 'You are already in control of this conversation');
      if (typeof refreshSessions === 'function') refreshSessions();
    } catch (e) {
      if (e.message !== 'login') toast(e.message || 'Could not take it back. Try again.');
      if (btn.isConnected) btn.disabled = false;
    }
  }

  // What the server says now for one conversation: from its own payload, the approvals poll or its row in the list.
  function set(id, v) {
    if (!id) return;
    const next = v && typeof v === 'object' && v.id && !ended.has(v.id) ? v : null;
    const was = session === id ? view : null;
    session = id; view = next;
    // It ended and this page did not end it (the supervisor finished, the time ran out, or the owner's own message,
    // answer or Stop took it back): say so once, where the strip was.
    if (was && !next && !ended.has(was.id) && typeof chatId !== 'undefined' && chatId === id) { ended.add(was.id); toast(`${was.label} is no longer supervising this conversation`); }
    paint();
  }
  const shown = () => Boolean(open());
  const rowLabel = s => (s && s.supervision && s.supervision.label ? `Supervised by ${s.supervision.label}` : '');
  function reset() { session = ''; view = null; row()?.querySelector('.sup-live')?.remove(); }

  // Settings → Agents → Supervisors: the owner's own name for each assistant this server lets supervise. The name
  // is words on the strip and the card. Who may supervise is the server's list; a name changes nothing about that.
  const offered = () => Number(window.pocketFeatures?.supervisors) > 0;
  function settingsHTML() {
    if (!offered()) return '';
    return `<div class="title-settings model-offer sup-names" id="s-supervisors" role="group" aria-labelledby="s-supervisors-h" aria-describedby="s-supervisors-lead">
      <h3 class="vault-set-head" id="s-supervisors-h">Supervisors</h3>
      <p class="title-note" id="s-supervisors-lead">Assistants you can let supervise a conversation. Each one asks in the conversation first, and you can take it back there at any time. The name is yours: it shows on the request and beside Take back, and changes nothing about what the assistant may do.</p>
      <div id="s-supervisors-list" aria-busy="true"><p class="trusted-empty">Loading…</p></div></div>`;
  }
  function rowHTML(s, i) {
    const using = s.supervising ? `Supervising ${s.supervising} conversation${s.supervising === 1 ? '' : 's'} now. ` : '';
    return `<form class="trusted-add" data-supervisor="${esc(s.id)}" novalidate>
      <label class="trusted-label" for="s-supervisor-${i}">Your name for ${esc(s.defaultLabel)}</label>
      <span class="trusted-add-row"><input id="s-supervisor-${i}" type="text" maxlength="40" value="${esc(s.label)}" placeholder="${esc(s.defaultLabel)}" autocomplete="off" spellcheck="false" enterkeyhint="done" aria-describedby="s-supervisor-${i}-note"><button class="chip" type="submit">Save</button></span>
      <p class="title-note" id="s-supervisor-${i}-note" role="status">${esc(using)}Leave it empty to use ${esc(s.defaultLabel)}.</p></form>`;
  }
  async function bindSettings(sh) {
    const list = sh.querySelector('#s-supervisors-list'); if (!list) return;
    let rows;
    try { rows = (await api('/supervisors', { signal: AbortSignal.timeout(8000) })).supervisors || []; }
    catch (e) { if (list.isConnected) { list.removeAttribute('aria-busy'); list.innerHTML = '<p class="trusted-empty">Could not load the supervisors. Close Settings and open it again.</p>'; } return; }
    if (!list.isConnected) return;
    list.removeAttribute('aria-busy');
    list.innerHTML = rows.length ? rows.map(rowHTML).join('') : '<p class="trusted-empty">No assistant is set up to supervise on this server.</p>';
    list.onsubmit = async ev => {
      ev.preventDefault();
      const form = ev.target.closest('form[data-supervisor]'); if (!form) return;
      const input = form.querySelector('input'), btn = form.querySelector('button'), note = form.querySelector('[role=status]');
      btn.disabled = true;
      try {
        const r = await api('/supervisors/' + encodeURIComponent(form.dataset.supervisor) + '/label', { method: 'POST', body: JSON.stringify({ label: input.value }) });
        input.value = r.label; note.textContent = `Saved. It shows as ${r.label} on every device.`;
        if (view && typeof SessionApprovals !== 'undefined' && session) SessionApprovals.refresh(session, true); // the open strip takes the new name
      } catch (e) { if (e.message !== 'login') note.textContent = e.message || 'Could not save the name. Try again.'; }
      finally { if (btn.isConnected) btn.disabled = false; }
    };
  }

  return { paint, set, shown, rowLabel, reset, settingsHTML, bindSettings };
})();
