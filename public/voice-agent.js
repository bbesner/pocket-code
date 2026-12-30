/* Pocket Code — a conversation a voice assistant holds.
   A conversation an enrolled voice assistant started, or took over when the owner asked it to by voice (1.189, the
   owner's switch in Settings), is an agent conversation under that assistant's name: the list marks it the way it
   marks a Pocket agent's, and while it is open a strip in the message box says whose it is and how it came to be, with
   one button that takes it back. The strip sits where the Chrome strip sits (the attachment row, or the row under
   Working while a reply runs), so it is in reach while the conversation is idle, waiting or working. Taking it back
   makes it the owner's: the mark goes, and the assistant can only read the conversation. With the take-over switch on
   the assistant may take it over again when asked, and the mark comes back then. The server records a take-back
   before it answers; the strip goes only after that answer. Names are the owner's own words for an assistant and
   carry no authority. */
const VoiceAgent = (() => {
  let session = '', view = null;
  // Conversations this page took back, and when: a slower answer that still carries the mark from before that is not
  // shown again. A mark made later (the assistant took the conversation over again) is newer, and is shown.
  const taken = new Map();
  const stale = (id, v) => taken.has(id) && !(Date.parse(v?.since) > taken.get(id));
  const row = () => document.getElementById('attrow') || document.getElementById('tabrow');
  const open = () => (typeof chatId !== 'undefined' && chatId === session ? view : null);

  function paint() {
    const r = row(); if (!r) return;
    let strip = r.querySelector('.va-live');
    const v = open();
    if (!v) { strip?.remove(); return; }
    const key = v.label + (v.tookOver ? '\ntook-over' : '');
    if (strip && strip.dataset.key === key) return;
    strip?.remove();
    strip = document.createElement('span'); strip.className = 'afile tab-live va-live'; strip.dataset.key = key;
    // The words that matter come first: the strip cuts its end off on a narrow screen.
    strip.innerHTML = `${IC.agents}<span class="n">Agent · ${esc(v.label)} <span class="h">· ${v.tookOver ? 'took this over' : 'started this'} and can keep working here</span></span><button class="chip" type="button" data-act="back" aria-label="Take this conversation back from ${esc(v.label)}">Take back</button>`;
    strip.querySelector('[data-act=back]').onclick = ev => takeBack(ev.currentTarget);
    r.prepend(strip); // before attachments and the Chrome strip: who else may act here is the first thing to know
  }

  async function takeBack(btn) {
    const id = session, v = open(); if (!id || !v) return;
    btn.disabled = true;
    try {
      const r = await api('/session/' + encodeURIComponent(id) + '/voice-agent/take-back', { method: 'POST', body: '{}' });
      taken.set(id, Date.parse(r.at) || Date.now());
      if (session === id) view = null;
      paint();
      const who = r.label || v.label;
      toast(r.saved === false ? `This conversation is yours again. Pocket could not save that yet, so check it after a restart.`
        : r.again ? `This conversation is yours again. ${who} only reads it, unless you ask it to take over again.` : `This conversation is yours again. ${who} can only read it now.`);
      if (typeof refreshSessions === 'function') refreshSessions();
    } catch (e) {
      if (e.message !== 'login') toast(e.message || 'Could not take it back. Try again.');
      if (btn.isConnected) btn.disabled = false;
    }
  }

  // What the server says now for one conversation: from its own payload, the approvals poll or its row in the list.
  function set(id, v) {
    if (!id) return;
    session = id; view = v && typeof v === 'object' && v.label && !stale(id, v) ? { label: String(v.label), tookOver: v.tookOver === true } : null;
    paint();
  }
  const shown = () => Boolean(open());
  // The mark in the conversation list, where a Pocket agent's conversation carries its own.
  const of = s => (s && s.voiceAgent && s.voiceAgent.label && !stale(s.id, s.voiceAgent) ? String(s.voiceAgent.label) : '');
  // The words behind the mark in the list: how the assistant came to hold the conversation.
  const how = s => (of(s) ? `${s.voiceAgent.tookOver ? 'Taken over' : 'Started'} by ${of(s)}, which can keep working here until you take it back` : '');
  function reset() { session = ''; view = null; row()?.querySelector('.va-live')?.remove(); }

  // Settings → Agents → Voice assistants: the owner's own name for each assistant this server lets start
  // conversations. The name is words on the mark. Who is enrolled is the server's list; a name changes nothing there.
  const offered = () => Number(window.pocketFeatures?.voiceAgents) > 0;
  function settingsHTML() {
    if (!offered()) return '';
    return `<div class="title-settings model-offer va-names" id="s-voice-agents" role="group" aria-labelledby="s-voice-agents-h" aria-describedby="s-voice-agents-lead">
      <h3 class="vault-set-head" id="s-voice-agents-h">Voice assistants</h3>
      <p class="title-note" id="s-voice-agents-lead">Assistants that can start conversations here by voice. A conversation one of them starts is marked as its agent conversation, and it can keep working there until you tap Take back in that conversation. Your own conversations it can only read, unless you switch on taking over below. The name is yours: it shows on the mark, and changes nothing about what the assistant may do.</p>
      <div id="s-voice-agents-list" aria-busy="true"><p class="trusted-empty">Loading…</p></div>
      <div id="s-voice-takeover-slot"></div></div>`;
  }
  // The owner's switch for take-over. Off to begin with: Pocket cannot hear what you asked the assistant, so with
  // this on the assistant is the one that decides it was asked.
  function takeoverHTML(on) {
    return `<button class="opt" type="button" id="s-voice-takeover" aria-pressed="${on}" aria-describedby="s-voice-takeover-note"><span class="dot ${on ? 'on' : ''}"></span><span>Take over my conversations when I ask<span class="sub">Ask an assistant by voice to carry on in a conversation you started, and its first message or answer there makes it the assistant's. The conversation gets the same mark and the same Take back. Off, your conversations stay read-only to it</span></span></button>
      <p class="title-note" id="s-voice-takeover-note" role="status">${on ? 'On. Pocket cannot hear what you asked, so the assistant decides when it was asked. Take back ends it in that conversation.' : ''}</p>`;
  }
  function bindTakeover(sh, on) {
    const slot = sh.querySelector('#s-voice-takeover-slot'); if (!slot) return;
    slot.innerHTML = takeoverHTML(on);
    const btn = slot.querySelector('#s-voice-takeover'), note = slot.querySelector('#s-voice-takeover-note');
    btn.onclick = async () => {
      const want = btn.getAttribute('aria-pressed') !== 'true';
      btn.disabled = true;
      try {
        const r = await api('/voice-agents/takeover', { method: 'POST', body: JSON.stringify({ on: want }) });
        bindTakeover(sh, r.takeover === true);
        sh.querySelector('#s-voice-takeover')?.focus();
      } catch (e) { if (e.message !== 'login') note.textContent = e.message || 'Could not save that. Try again.'; if (btn.isConnected) btn.disabled = false; }
    };
  }
  function rowHTML(a, i) {
    const holds = a.holding ? `Has ${a.holding} conversation${a.holding === 1 ? '' : 's'} now. ` : '';
    return `<form class="trusted-add" data-voice-agent="${esc(a.id)}" novalidate>
      <label class="trusted-label" for="s-voice-agent-${i}">Your name for ${esc(a.defaultLabel)}</label>
      <span class="trusted-add-row"><input id="s-voice-agent-${i}" type="text" maxlength="40" value="${esc(a.label)}" placeholder="${esc(a.defaultLabel)}" autocomplete="off" spellcheck="false" enterkeyhint="done" aria-describedby="s-voice-agent-${i}-note"><button class="chip" type="submit">Save</button></span>
      <p class="title-note" id="s-voice-agent-${i}-note" role="status">${esc(holds)}Leave it empty to use ${esc(a.defaultLabel)}.</p></form>`;
  }
  async function bindSettings(sh) {
    const list = sh.querySelector('#s-voice-agents-list'); if (!list) return;
    let rows;
    let told;
    try { told = await api('/voice-agents', { signal: AbortSignal.timeout(8000) }); rows = told.agents || []; }
    catch (e) { if (list.isConnected) { list.removeAttribute('aria-busy'); list.innerHTML = '<p class="trusted-empty">Could not load the voice assistants. Close Settings and open it again.</p>'; } return; }
    if (!list.isConnected) return;
    list.removeAttribute('aria-busy');
    list.innerHTML = rows.length ? rows.map(rowHTML).join('') : '<p class="trusted-empty">No voice assistant is set up on this server.</p>';
    if (rows.length && told.on) bindTakeover(sh, told.takeover === true); // only where assistants hold conversations at all
    list.onsubmit = async ev => {
      ev.preventDefault();
      const form = ev.target.closest('form[data-voice-agent]'); if (!form) return;
      const input = form.querySelector('input'), btn = form.querySelector('button'), note = form.querySelector('[role=status]');
      btn.disabled = true;
      try {
        const r = await api('/voice-agents/' + encodeURIComponent(form.dataset.voiceAgent) + '/label', { method: 'POST', body: JSON.stringify({ label: input.value }) });
        input.value = r.label; note.textContent = `Saved. It shows as ${r.label} on every device.`;
        if (view && typeof SessionApprovals !== 'undefined' && session) SessionApprovals.refresh(session, true); // the open strip takes the new name
        if (typeof refreshSessions === 'function') refreshSessions();
      } catch (e) { if (e.message !== 'login') note.textContent = e.message || 'Could not save the name. Try again.'; }
      finally { if (btn.isConnected) btn.disabled = false; }
    };
  }

  return { paint, set, shown, of, how, reset, settingsHTML, bindSettings };
})();
