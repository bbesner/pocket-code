/* 1.78: Side chat. A private aside next to a conversation: ask about it while it keeps working, and nothing
   is added to it. 1.158: on any engine, running on Claude or Codex as picked (a copy of the conversation on its own
   agent, else a fresh session given Pocket's snapshot of it). The server (sidechat.mjs) runs an unsaved, read-only agent and keeps the
   side chat's events, so this panel holds no history of its own: opening it replays them, on any device. It docks
   beside the conversation on a wide window (with Results, Queue and Git) and is a sheet on a phone. */
// 1.79: two ways off a conversation, worded the same everywhere they appear (buttons, hover text, Conversation options,
// the panel and the Branch sheet) so they are never confused.
const SIDE_WHAT = 'Ask a quick question about this conversation. Nothing is saved and nothing changes.';
const BRANCH_WHAT = 'Start a new saved conversation that carries on from here and can do work. This one stays as it is.';
// 1.102: the third way off a conversation. The agent writes the briefing; the card it leaves has Start.
const HANDOFF_WHAT = 'Have the agent write a briefing and offer a fresh conversation that picks up from it. This one stays as it is.';
const COLD_HANDOFF_WHAT = 'Save tokens when the cache is cold. Start a new conversation with just your last message and its reply. The new session can search the old conversation for earlier details.';
const HANDOFF_ASK = 'Hand this off: write a briefing for a new conversation to pick up from here, and give me the handoff card.';
const SideChat = (() => {
  const sides = new Map(); // conversation id -> its live side chat id
  let view = null;         // {parentId, sh, es, list, box, send, status, busy, total, model, ended, live}
  const available = id => Boolean(id) && (window.PocketEngines?.has(window.PocketEngines.providerOf(id), 'sideChat') ?? true); // 1.86: where the engine has it
  // 1.158: Side chat is on every engine now, Branch still only where the engine can copy a conversation
  const branchable = id => Boolean(id) && (window.PocketEngines?.has(window.PocketEngines.providerOf(id), 'branch') ?? true);
  const modelName = m => { if (!m) return 'Default model'; const hit = (typeof MODELS !== 'undefined' ? MODELS : []).find(x => x[0] === m); return hit ? hit[1] : m; };
  const money = n => '$' + (n < 0.01 && n > 0 ? n.toFixed(3) : n.toFixed(2));
  const parentEngine = id => window.PocketEngines?.providerOf(id) || 'claude';

  // ---------- 1.158: the agent, model and effort of a new side chat ----------
  // Picked before the first question (a chip over the box, opening a picker in the panel); a side chat that has started
  // shows them as a badge in its status line, and New side chat picks again. Nothing picked is the conversation's own
  // agent and model (a copy of it), so a side chat starts as it always did. The last pick is kept per kind of conversation.
  const GUEST_NAMES = { claude: 'Claude Code', codex: 'Codex' };
  const PICK_KEY = engine => 'pc-side-pick-' + engine;
  const savedPick = engine => { try { const p = JSON.parse(localStorage.getItem(PICK_KEY(engine)) || 'null'); return p && typeof p.provider === 'string' ? p : null; } catch { return null; } };
  const guestModels = p => p === 'codex' ? (typeof CODEX_MODELS !== 'undefined' ? CODEX_MODELS : []) : (typeof MODELS !== 'undefined' ? MODELS : []);
  // A copy runs the conversation's own model when nothing is picked; a fresh side chat runs that agent's default.
  const copies = v => v.pick.provider === parentEngine(v.parentId);
  function pickModels(v) {
    const list = guestModels(v.pick.provider);
    if (!copies(v)) return list.length ? list : [['default', 'Default', '']];
    return [['default', 'Same as the conversation', 'The model the conversation runs on', 'Same model'], ...list.slice(1)];
  }
  function pickEfforts(v) {
    const p = v.pick.provider, d = (typeof providerDefaults !== 'undefined' && providerDefaults[p]) || {};
    const all = typeof EFFORTS !== 'undefined' ? EFFORTS : [], order = all.map(e => e[0]).reverse();
    const cap = p === 'claude' ? d.maxEffort : null, allowed = cap ? all.filter(([x]) => order.indexOf(x) <= order.indexOf(cap)) : all;
    const m = v.pick.model === 'default' ? d.model : v.pick.model;
    const ultra = p === 'codex' && typeof codexEfforts !== 'undefined' && codexEfforts.get(m)?.includes('ultra');
    return [['default', 'Default', `${GUEST_NAMES[p]}'s own setting`], ...(ultra ? [['ultra', 'Ultra', 'Maximum, with automatic task delegation']] : []), ...allowed];
  }
  const rowLabel = (list, x) => { const r = list.find(o => o[0] === x); return r ? r[3] || r[1] : x; };
  function pickWords(v) {
    const p = v.pick, effort = p.effort === 'default' ? '' : rowLabel(pickEfforts(v), p.effort);
    const model = p.model === 'default' ? (copies(v) ? 'Same model' : rowLabel(pickModels(v), 'default')) : rowLabel(pickModels(v), p.model);
    return [GUEST_NAMES[p.provider] || 'Claude Code', model, effort].filter(Boolean);
  }
  const started = v => Boolean(v.side && !v.ended);
  // Keeps the pick valid for the agent: a model or effort the agent does not list goes back to Default.
  function fitPick(v) {
    if (!v.guests.some(g => g.id === v.pick.provider)) v.pick = { provider: v.guest, model: 'default', effort: 'default' };
    if (!pickModels(v).some(o => o[0] === v.pick.model)) v.pick.model = 'default';
    if (!pickEfforts(v).some(o => o[0] === v.pick.effort)) v.pick.effort = 'default';
  }
  function paintPick() {
    if (!isOpen()) return;
    const v = view, chip = v.sh.querySelector('[data-side-pick]'), box = v.sh.querySelector('.side-picker');
    const show = !started(v) && v.guests.length > 0;
    chip.hidden = !show;
    if (!show) { box.hidden = true; chip.setAttribute('aria-expanded', 'false'); return; }
    fitPick(v);
    const words = pickWords(v);
    chip.innerHTML = IC.model + `<span>${esc(words.join(' · '))}</span>`;
    chip.setAttribute('aria-label', `Side chat agent, model and effort: ${words.join(', ')}. Change`);
    chip.classList.toggle('set', v.pick.provider !== v.guest || v.pick.model !== 'default' || v.pick.effort !== 'default');
    if (!box.hidden) paintPicker();
  }
  const radio = (on, attrs, label) => `<button type="button" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}" ${attrs}>${esc(label)}</button>`;
  function savePick(v) { try { localStorage.setItem(PICK_KEY(parentEngine(v.parentId)), JSON.stringify(v.pick)); } catch { } }
  function paintPicker() {
    const v = view, box = v.sh.querySelector('.side-picker');
    const agents = box.querySelector('.side-pick-agents'), efforts = box.querySelector('.side-pick-efforts'), models = box.querySelector('.side-pick-models');
    const keep = box.contains(document.activeElement) ? document.activeElement.closest('[role=radiogroup]')?.className : null;
    agents.closest('section').hidden = v.guests.length < 2;
    agents.innerHTML = v.guests.map(g => radio(g.id === v.pick.provider, `data-pick-agent="${esc(g.id)}"`, g.label)).join('');
    const el = pickEfforts(v);
    efforts.innerHTML = el.map(([x, label]) => radio(x === v.pick.effort, `data-pick-effort="${esc(x)}"`, label)).join('');
    models.innerHTML = pickModels(v).map(([x, label, sub]) => `<button class="opt ${x === v.pick.model ? 'sel' : ''}" type="button" role="radio" aria-checked="${x === v.pick.model}" tabindex="${x === v.pick.model ? 0 : -1}" data-pick-model="${esc(x)}"><span class="dot"></span><span>${esc(label)}<span class="sub">${esc(sub || '')}</span></span></button>`).join('');
    box.querySelector('.side-pick-note').textContent = copies(v)
      ? 'Starts from a copy of this conversation, so it already knows everything said in it.'
      : `Starts fresh with a summary of this conversation and reads its files when it needs exact code.`;
    const set = (k, x) => { v.pick = { ...v.pick, [k]: x }; if (k === 'provider') { v.pick.model = 'default'; v.pick.effort = 'default'; loadModelsFor(x).then(() => { if (view === v && isOpen()) paintPick(); }); } savePick(v); paintPick(); };
    agents.querySelectorAll('[data-pick-agent]').forEach(b => b.onclick = () => set('provider', b.dataset.pickAgent));
    efforts.querySelectorAll('[data-pick-effort]').forEach(b => b.onclick = () => set('effort', b.dataset.pickEffort));
    models.querySelectorAll('[data-pick-model]').forEach(b => b.onclick = () => set('model', b.dataset.pickModel));
    [agents, efforts, models].forEach(g => bindRadioGroup(g));
    if (keep) box.querySelector(`.${keep.split(' ')[0]} [aria-checked="true"]`)?.focus({ preventScroll: true });
  }
  function togglePicker(force) {
    const v = view; if (!v) return;
    const box = v.sh.querySelector('.side-picker'), chip = v.sh.querySelector('[data-side-pick]');
    const open = force ?? box.hidden;
    box.hidden = !open; chip.setAttribute('aria-expanded', String(open));
    if (open) { paintPicker(); box.querySelector('.side-pick-models .opt.sel')?.scrollIntoView({ block: 'nearest' }); }
  }
  // The badge of a side chat that has started: what it runs on and that it only reads.
  function badge(v) {
    if (!v.label) return modelName(v.model);
    const effort = v.effort ? (typeof EFFORT_NAMES !== 'undefined' && EFFORT_NAMES[v.effort]) || v.effort : '';
    return [v.label, effort, 'Read-only'].filter(Boolean).join(' · ');
  }
  const ENDED = { idle: 'This side chat ended after a quiet spell.', 'account sign-in': 'This side chat ended because the Claude sign-in changed.',
    replaced: 'This side chat was replaced by a newer one.', limit: 'This side chat ended to make room for another.', 'daemon stopped': 'This side chat ended because Pocket restarted.' };
  const isOpen = () => Boolean(view?.sh.isConnected);

  function paintState() {
    if (!isOpen()) return;
    const v = view;
    v.send.textContent = v.busy ? 'Stop' : 'Ask';
    v.send.classList.toggle('side-stop', v.busy);
    v.send.setAttribute('aria-label', v.busy ? 'Stop the answer' : 'Ask in the side chat');
    const live = started(v) && (v.label || v.model);
    v.status.textContent = v.busy ? 'Answering…' : !live ? '' : v.total ? `${badge(v)} · ${money(v.total)} so far` : badge(v);
    v.status.hidden = !v.status.textContent;
    v.sh.querySelector('[data-side-new]').hidden = !sides.get(v.parentId) && !v.list.querySelector('.m-user');
    v.sh.querySelector('.side-empty').hidden = Boolean(v.list.children.length || v.own.children.length);
    paintPick();
  }

  // ---------- 1.127: a note for the conversation ----------
  // The side chat drafts a note (a {t:'note'} block) or you write one here; either is a card, and nothing reaches the
  // conversation until you press one of its buttons. The buttons say what the press does for the conversation as it
  // is: into the running reply, after it, or (when nothing is running) a new reply.
  const NOTE_SENT = { steered: 'Sent. It reads this at its next step.', queued: 'Queued. It goes after the current reply.',
    started: 'Sent. The conversation started a reply.', held: 'Saved in the conversation\'s queue.' };
  const parentWorking = id => id === chatId ? composerWorking
    : ['running', 'input'].includes(rowState((typeof allSessions !== 'undefined' ? allSessions : []).find(r => r.id === id) || {}).kind);
  const noteText = card => (card.querySelector('textarea')?.value ?? card.querySelector('.side-note-text').textContent).trim();
  function noteSay(card, text, err = false) {
    const el = card.querySelector('.side-note-status');
    el.textContent = text; el.hidden = !text; el.classList.toggle('side-error', Boolean(err && text));
    if (err && text) el.scrollIntoView({ block: 'nearest' }); // a refusal under the buttons is not left below the fold
  }
  // working: what the buttons are drawn for; given after the server said the conversation is not as the card showed it.
  // The card's name for a screen reader: which note this is, so two cards do not read alike.
  function nameNote(card) {
    const text = noteText(card).replace(/\s+/g, ' ');
    card.setAttribute('aria-label', card.dataset.sent ? 'Note for the conversation, sent' : card.dataset.own ? 'Your note for the conversation'
      : 'Note for the conversation' + (text ? ': ' + (text.length > 60 ? text.slice(0, 59) + '…' : text) : ''));
  }
  function paintNote(card, working = null) {
    if (card.dataset.sent || !view) return;
    const seen = parentWorking(view.parentId);
    if (working !== null) card.dataset.told = working ? 'working' : 'idle';
    else if (card.dataset.told && (card.dataset.told === 'working') !== seen) working = card.dataset.told === 'working'; // this device has not caught up yet
    else { delete card.dataset.told; working = seen; }
    const acts = card.querySelector('.side-note-actions'), busy = card.dataset.busy === '1', editing = Boolean(card.querySelector('textarea'));
    // gone: the server no longer has this note's side chat (Pocket restarted), so it cannot say whether the note went.
    const was = acts.dataset.for, now = card.dataset.gone ? 'gone' : working ? 'working' : 'idle';
    if (was !== now) {
      const hadFocus = acts.contains(document.activeElement);
      acts.dataset.for = now;
      // 1.158: a conversation that runs only the messages a person sends (Antigravity) has no queue for "after"
      const queues = window.PocketEngines?.has(parentEngine(view.parentId), 'unattended') ?? true;
      acts.innerHTML = now === 'gone' ? '<button type="button" class="chip" data-note-copy>Copy to a new note</button>' : (working
        ? '<button type="button" class="primary" data-note-send="now">Send now</button>' + (queues ? '<button type="button" class="chip" data-note-send="after">After this reply</button>' : '')
        : '<button type="button" class="primary" data-note-send="start">Send and start a reply</button>')
        + '<button type="button" class="chip" data-note-edit>Edit</button>' + (card.dataset.own ? '<button type="button" class="chip" data-note-drop>Discard</button>' : '');
      acts.querySelectorAll('[data-note-send]').forEach(b => { b.onclick = () => sendNote(card, b.dataset.noteSend); });
      const edit = acts.querySelector('[data-note-edit]'), drop = acts.querySelector('[data-note-drop]'), copy = acts.querySelector('[data-note-copy]');
      if (edit) edit.onclick = () => editNote(card);
      if (drop) drop.onclick = () => { const v = view; card.remove(); paintState(); v.sh.querySelector('[data-side-write]').focus(); };
      if (copy) copy.onclick = () => { const text = noteText(card); card.remove(); writeNote(text); };
      if (hadFocus) acts.querySelector('button').focus(); // the button under your finger changed: keep the keyboard on the card
    }
    const edit = acts.querySelector('[data-note-edit]'); if (edit) edit.hidden = editing;
    acts.querySelectorAll('button').forEach(b => { b.disabled = busy; });
  }
  function paintNotes() { if (isOpen()) view.sh.querySelectorAll('.side-note').forEach(c => paintNote(c)); }
  function editNote(card) {
    if (card.dataset.sent || card.dataset.gone || card.querySelector('textarea')) return card.querySelector('textarea')?.focus();
    const p = card.querySelector('.side-note-text'), box = document.createElement('textarea');
    box.className = 'queue-editor side-note-edit'; box.setAttribute('aria-label', 'Note for the conversation');
    box.placeholder = 'What should the conversation know or do?'; box.maxLength = 4000; box.value = p.textContent;
    box.oninput = () => { noteSay(card, ''); nameNote(card); };
    p.hidden = true; p.after(box);
    paintNote(card); box.focus(); box.setSelectionRange(box.value.length, box.value.length);
  }
  // side: the side chat that drafted it. The card keeps it, so the server checks this note and not a later side chat's.
  function noteCard(id, text, { own = false, side = '' } = {}) {
    const card = document.createElement('div');
    card.className = 'side-note'; card.dataset.note = id; card.setAttribute('role', 'group'); if (side) card.dataset.side = side;
    card.innerHTML = `<div class="side-note-head">${IC.up}<span>Note for the conversation</span></div><p class="side-note-text"></p><div class="side-note-actions"></div><p class="side-note-status" role="status" hidden></p>`;
    card.querySelector('.side-note-text').textContent = text;
    if (own) card.dataset.own = '1'; // before the buttons are drawn: a note you wrote can be discarded
    nameNote(card); paintNote(card);
    return card;
  }
  function markSent(card, { text, outcome, ts } = {}) {
    if (card.dataset.sent) return;
    card.dataset.sent = '1'; delete card.dataset.busy; card.classList.add('sent');
    const p = card.querySelector('.side-note-text');
    card.querySelector('textarea')?.remove(); p.hidden = false;
    if (text) p.textContent = text;
    card.querySelector('.side-note-actions').remove();
    const at = ts && Date.parse(ts) ? timeLabel(Date.parse(ts)) : '';
    noteSay(card, (NOTE_SENT[outcome] || 'Sent to the conversation.') + (at ? ' ' + at : ''));
    card.querySelector('.side-note-status').insertAdjacentHTML('afterbegin', IC.tick); nameNote(card);
    // a note you wrote joins the side chat's messages where it was sent, as it will be drawn after a reload
    if (view && card.parentNode === view.own) { view.list.append(card); paintState(); }
  }
  // One identifier per text and button, so a second press of the same button is one delivery and an edited note is a new one.
  function noteMessageId(card, key) {
    if (card._mid?.key !== key) card._mid = { key, id: crypto.randomUUID() };
    return card._mid.id;
  }
  async function sendNote(card, how) {
    const v = view; if (!v || card.dataset.busy === '1' || card.dataset.sent) return;
    const text = noteText(card);
    if (!text) { noteSay(card, 'Write the note first.', true); editNote(card); return; }
    const held = card.contains(document.activeElement); // the pressed button is switched off while the note goes
    card.dataset.busy = '1'; paintNote(card); noteSay(card, 'Sending…');
    // the settings the conversation's next message would use, as a typed message carries them
    const opts = typeof tb !== 'undefined' && tb?.key === v.parentId ? (({ approvalMode, executionMode, model, effort }) => ({ approvalMode, executionMode, model, effort }))(turnOpts()) : {};
    try {
      const r = await api(`/session/${v.parentId}/side/note`, { method: 'POST', body: JSON.stringify({ text, how, note: card.dataset.note,
        side: card.dataset.side || undefined, clientMessageId: noteMessageId(card, how + '\n' + text), ...opts }) });
      markSent(card, { text: r.note || text, outcome: r.outcome, ts: r.sentAt });
      if (view === v) v.box.focus();
      if (chatId === v.parentId && typeof resyncChat === 'function') resyncChat(v.parentId).catch(() => { });
      if (typeof refreshSessions === 'function') refreshSessions();
    } catch (e) {
      delete card.dataset.busy;
      if (e.code === 'sent') { markSent(card, { text }); if (held && view === v) v.box.focus(); return; }
      if (view !== v) return; // the panel closed while the note was on its way
      if (e.code === 'gone') {
        card.querySelector('textarea')?.remove(); card.querySelector('.side-note-text').textContent = text; card.querySelector('.side-note-text').hidden = false;
        card.dataset.gone = '1'; paintNote(card);
        noteSay(card, 'This note was not sent. Its side chat is no longer on this Pocket, so the card cannot send it. Copy it to a new note to send it yourself.', true);
      } else if (e.code === 'idle' || e.code === 'working') {
        paintNote(card, e.code === 'working'); noteSay(card, e.code === 'working' ? 'The conversation started working. Choose again.' : 'That reply has ended. Choose again.', true);
        if (typeof refreshSessions === 'function') refreshSessions();
      } else {
        paintNote(card);
        noteSay(card, e.code === 'secret_detected' ? 'That looks like a secret, so it was not sent. Store it in the Vault and use its name instead.' : e.message || 'Could not send the note.', true);
      }
      if (held) card.querySelector('.side-note-actions button:not([hidden])')?.focus(); // back on the card, not lost to the page
    }
  }
  // A note you write yourself: a card that opens for typing. It sits under the side chat's messages, so a replay of
  // the side chat (a new question starts one) does not take your draft with it. text: words to start it with.
  function writeNote(text = '') {
    const v = view; if (!v) return;
    text = typeof text === 'string' ? text : ''; // the button's click hands over an event
    let card = [...v.own.children].find(c => !c.dataset.sent && (!text || !noteText(c)));
    if (!card) { card = noteCard('own-' + crypto.randomUUID(), text, { own: true }); v.own.append(card); }
    else if (text) { const box = card.querySelector('textarea'); if (box) box.value = text; else card.querySelector('.side-note-text').textContent = text; }
    editNote(card); paintState(); scrollEnd();
  }
  // The side chat's record of a sent note: marks its card on every device, and draws it again after a reload.
  function onSent(v, d) {
    let card = d.id ? [...v.sh.querySelectorAll('.side-note')].find(c => c.dataset.note === d.id) : null;
    if (!card) { card = noteCard(d.id || 'sent-' + (d.ts || ''), d.text || ''); v.list.append(card); }
    markSent(card, d);
  }
  // Streamed text up to a `note` fence that opens a line.
  function beforeNote(t) {
    for (let i = t.indexOf('```note'); i >= 0; i = t.indexOf('```note', i + 1)) if (!t.slice(t.lastIndexOf('\n', i) + 1, i).trim()) return t.slice(0, i).trimEnd();
    return t;
  }
  function note(text, cls = '') { view.list.insertAdjacentHTML('beforeend', `<div class="turnmeta ${cls}" role="status">${esc(text)}</div>`); }
  function scrollEnd() { const s = view.list.closest('.side-scroll'); if (s) s.scrollTop = s.scrollHeight; }
  function onEvent(v, d) {
    if (view !== v || !isOpen()) { v.es?.close(); return; }
    const dropLive = () => { v.live?.remove(); v.live = null; v.liveText = ''; };
    if (d.type === 'user') { v.busy = true; v.list.insertAdjacentHTML('beforeend', msgHTML({ role: 'user', text: d.msg.text, ts: d.msg.ts })); }
    else if (d.type === 'delta') {
      if (!v.live?.isConnected) { v.list.insertAdjacentHTML('beforeend', '<div class="m-asst live"></div>'); v.live = v.list.lastElementChild; }
      // a note being drafted streams as a code fence; the card replaces it when the reply is whole
      v.liveText = (v.liveText || '') + d.text; v.live.textContent = beforeNote(v.liveText);
    } else if (d.type === 'assistant') {
      dropLive();
      const blocks = (d.msg.blocks || []).filter(b => b.t !== 'choices' && b.t !== 'done'), rest = blocks.filter(b => b.t !== 'note');
      if (rest.length) v.list.insertAdjacentHTML('beforeend', msgHTML({ ...d.msg, blocks: rest }));
      mergeToolFolds(v.list);
      for (const b of blocks) if (b.t === 'note' && b.id && b.text) v.list.append(noteCard(b.id, b.text, { side: v.side }));
    } else if (d.type === 'sent') { onSent(v, d);
    } else if (d.type === 'result') {
      dropLive(); v.busy = false; v.total = d.total || 0;
      if (d.error) note(d.error, d.error === 'Stopped' ? '' : 'side-error');
      else { const meta = [d.cost != null ? money(d.cost) : '', d.duration_ms ? Math.max(1, Math.round(d.duration_ms / 1000)) + 's' : ''].filter(Boolean).join(' · '); if (meta) note(meta); }
    } else if (d.type === 'error') { dropLive(); v.busy = false; note(d.error, 'side-error'); }
    else if (d.type === 'closed') {
      dropLive(); v.busy = false; v.ended = true; v.es?.close(); v.es = null;
      if (sides.get(v.parentId) === v.side) sides.delete(v.parentId);
      if (d.why !== 'closed') note((ENDED[d.why] || 'This side chat has ended.') + ' Your next question starts a new one.');
    }
    paintState(); scrollEnd();
  }
  // Replays the side chat's events from the start, then follows it (EventSource resumes after the last event it saw).
  function connect(v, side) {
    v.es?.close();
    v.side = side; v.ended = false; v.list.innerHTML = ''; v.live = null; v.liveText = ''; v.busy = false; v.total = 0;
    const es = new EventSource(`/api/side/${encodeURIComponent(side)}/events?from=0`);
    v.es = es;
    es.onmessage = ev => { let d; try { d = JSON.parse(ev.data); } catch { return; } onEvent(v, d); };
    es.onerror = () => { if (view !== v || !isOpen()) es.close(); else if (es.readyState === EventSource.CLOSED) { v.es = null; if (!v.ended) { sides.delete(v.parentId); v.ended = true; paintState(); } } };
  }
  async function ask(text) {
    const v = view; if (!v) return;
    text = text.trim(); if (!text) return;
    if (v.busy) return toast('Wait for the answer, or stop it, before asking again.');
    v.send.disabled = true;
    try {
      // 1.89 (S-2): the mode the conversation's next message would use, so a Full access conversation's side chat can search the web
      const approvalMode = typeof nextApprovalMode === 'function' && typeof getPrefs === 'function' ? nextApprovalMode(getPrefs(v.parentId)) : undefined;
      const side = v.ended ? undefined : sides.get(v.parentId);
      // 1.158: the agent, model and effort go with the question that starts a side chat; one that is going keeps its own
      const pick = side ? {} : { provider: v.pick.provider, model: v.pick.model, effort: v.pick.effort };
      const r = await api(`/session/${v.parentId}/side`, { method: 'POST', body: JSON.stringify({ text, side, approvalMode, ...pick }) });
      v.box.value = ''; sizeBox(v.box);
      Object.assign(v, { model: r.model, label: r.label || null, effort: r.effort || null });
      togglePicker(false);
      if (r.side !== v.side || !v.es) { sides.set(v.parentId, r.side); connect(v, r.side); }
      v.busy = true; paintState();
    } catch (e) {
      if (e.code === 'secret_detected') toast('That looks like a secret, so it was not sent. Store it in the Vault and use its name instead.');
      else toast(e.message || 'Could not send to the side chat.');
    } finally { v.send.disabled = false; if (view === v) v.box.focus(); }
  }
  async function stop() { const v = view; if (!v?.side) return; try { await api(`/side/${v.side}/stop`, { method: 'POST', body: '{}' }); } catch { } }
  async function startOver() {
    const v = view; if (!v) return;
    const side = sides.get(v.parentId); sides.delete(v.parentId);
    v.es?.close(); v.es = null; v.side = null; v.ended = true; v.busy = false; v.total = 0; v.list.innerHTML = ''; // a note you are writing stays
    v.label = null; v.effort = null; v.model = null; // 1.158: the picker comes back for the next one
    paintState(); v.box.focus();
    if (side) try { await api(`/side/${side}`, { method: 'DELETE' }); } catch { }
  }
  function sizeBox(box) { box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight + 2, 160) + 'px'; }

  // question: asked at once (/btw); draft: only put in the box (moved over from Branch).
  async function open(parentId, question = '', { draft = '' } = {}) {
    if (!available(parentId)) return; // 1.81: only a missing id; Claude and Codex both have a side chat, so there is nothing to say
    if (isOpen() && view.parentId === parentId) { if (question) ask(question); else { if (draft) { view.box.value = draft; sizeBox(view.box); } view.box.focus(); } return; }
    view?.es?.close();
    const scrim = document.createElement('div'); scrim.className = 'scrim';
    const sh = document.createElement('div'); sh.className = 'sheet side-sheet';
    sh.innerHTML = `<h2>Side chat</h2>
      <p class="sheet-help side-help">Ask about this conversation while it keeps going. Nothing here is saved, and the side chat can read but not change anything. It reaches the conversation only when you send it a note. <button type="button" class="text-link" data-side-branch>Need work done? Branch instead</button></p>
      <div class="side-scroll"><p class="side-empty">Ask why something was decided, what a file does or where the work stands. Each answer takes in what the conversation has done up to that question.</p><div class="msgs side-msgs" role="log" aria-label="Side chat messages"></div><div class="side-own"></div></div>
      <div class="side-picker" id="side-picker" hidden><section><p class="settings-scope" id="sp-agent-h">Agent</p><div class="model-pick-row side-pick-agents" role="radiogroup" aria-labelledby="sp-agent-h"></div></section>
        <section><p class="settings-scope" id="sp-effort-h">Effort</p><div class="model-pick-row side-pick-efforts" role="radiogroup" aria-labelledby="sp-effort-h"></div></section>
        <section><p class="settings-scope" id="sp-model-h">Model</p><div class="side-pick-models" role="radiogroup" aria-labelledby="sp-model-h"></div></section>
        <p class="sheet-help side-pick-note"></p></div>
      <div class="side-foot"><button type="button" class="chip side-pick" data-side-pick aria-expanded="false" aria-controls="side-picker" hidden></button><span class="turnmeta side-status" role="status"></span><span class="side-foot-actions"><button type="button" class="chip" data-side-write>Write a note</button><button type="button" class="chip" data-side-new hidden>New side chat</button></span></div>
      <form class="composer side-compose"><textarea rows="1" aria-label="Ask in the side chat" placeholder="Ask about this conversation" enterkeyhint="send"></textarea><button class="primary side-send" type="submit">Ask</button></form>`;
    const engine = parentEngine(parentId), seed = ['claude', 'codex'].includes(engine) ? engine : 'claude';
    view = { parentId, sh, list: sh.querySelector('.side-msgs'), own: sh.querySelector('.side-own'), box: sh.querySelector('textarea'), send: sh.querySelector('.side-send'), status: sh.querySelector('.side-status'), busy: false, total: 0, model: null, ended: true, live: null, es: null, side: null,
      label: null, effort: null, guests: [], guest: seed, pick: savedPick(engine) || { provider: seed, model: 'default', effort: 'default' } }; // 1.158
    const v = view;
    workspaceMount(scrim, sh, 'side');
    watchClose(sh); paintButton();
    v.box.oninput = () => sizeBox(v.box);
    v.box.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && isWide()) { e.preventDefault(); ask(v.box.value); } };
    sh.querySelector('form').onsubmit = e => { e.preventDefault(); if (v.busy) stop(); else ask(v.box.value); };
    sh.querySelector('[data-side-new]').onclick = startOver;
    sh.querySelector('[data-side-pick]').onclick = () => togglePicker();
    sh.querySelector('[data-side-write]').onclick = writeNote;
    const toBranch = sh.querySelector('[data-side-branch]');
    if (!branchable(parentId)) toBranch.remove(); // 1.158: no Branch on Antigravity or OpenRouter, so no way there from here
    else toBranch.onclick = () => { const text = v.box.value; close(); Branch.open(parentId, text); };
    paintState();
    if (question || draft) { v.box.value = question || draft; sizeBox(v.box); }
    v.box.focus();
    // This device's side chat, or one started on another device or before a reload.
    // 1.158: and the agents a new one can run on, for the picker
    let side = sides.get(parentId);
    try {
      const r = await api(`/session/${parentId}/side`);
      if (Array.isArray(r.guests)) Object.assign(v, { guests: r.guests, guest: r.guest || v.guest });
      if (r.chat && (!side || side === r.chat.side)) { side = r.chat.side; Object.assign(v, { model: r.chat.model, label: r.chat.label || null, effort: r.chat.effort || null }); sides.set(parentId, side); }
    } catch { }
    if (view !== v || !isOpen()) return;
    await Promise.all(v.guests.map(g => loadModelsFor(g.id).catch(() => { })));
    if (view !== v || !isOpen()) return;
    paintState();
    if (side) connect(v, side);
    if (question) ask(question);
  }
  function close() {
    if (!isOpen()) return;
    view.es?.close();
    const dockClose = view.sh.querySelector('[data-close-dock]');
    if (dockClose) dockClose.click(); else closeCurrentSheet?.();
  }
  // 1.78.2: on a desktop the Side chat button sits with Add task and Add project (the header icon is for phones);
  // an icon in the Working row, a chip in the reply toolbar, pressed while this conversation's side chat is open.
  function paintButton() {
    paintNotes(); // 1.127: this runs whenever the conversation starts or stops working, which is when a note's buttons change
    const head = document.getElementById('sideb'); if (head) head.dataset.tip = 'Side chat (Ctrl+;): ' + SIDE_WHAT;
    const b = document.getElementById('side-open'), br = document.getElementById('branch-open');
    const show = available(chatId) && isWide(); // phones: the header icon, and Branch in Conversation options
    if (br) {
      br.hidden = !show || !branchable(chatId);
      br.innerHTML = br.classList.contains('icon') ? IC.branch : IC.branch + '<span>Branch</span>';
      br.setAttribute('aria-label', 'Branch: ' + BRANCH_WHAT); br.dataset.tip = 'Branch: ' + BRANCH_WHAT;
      br.onclick = () => Branch.open(chatId);
    }
    Handoff.paintButton();
    if (!b) return;
    if (!show) { b.hidden = true; return; }
    b.hidden = false;
    b.innerHTML = b.classList.contains('icon') ? IC.chat : IC.chat + '<span>Side chat</span>';
    const open = isOpen() && view.parentId === chatId;
    b.setAttribute('aria-pressed', String(open)); b.classList.toggle('set', open);
    b.setAttribute('aria-label', open ? 'Close the side chat' : 'Side chat: ' + SIDE_WHAT);
    b.dataset.tip = 'Side chat (Ctrl+;): ' + SIDE_WHAT;
    b.onclick = () => toggle(chatId);
  }
  // Repaint the button whenever the panel goes away (its close button, Escape, another dock tab, a new page).
  function watchClose(sh) {
    const obs = new MutationObserver(() => { if (!sh.isConnected) { obs.disconnect(); paintButton(); } });
    obs.observe(document.body, { childList: true, subtree: true });
  }
  function toggle(parentId) { if (isOpen() && view.parentId === parentId) close(); else open(parentId); }
  matchMedia('(min-width: 900px)').addEventListener('change', () => paintButton());
  return { open, toggle, close, isOpen, available, paintButton };
})();

/* 1.79: Branch. A new, saved conversation that starts with everything in this one and carries on by itself, with this
   conversation's model and permissions. The parent is only read. The sheet says what it is, what it costs, warns when
   the parent is still working in the same folder, and offers Side chat for a question that needs no work. */
const Branch = (() => {
  function open(parentId, text = '') {
    if (!parentId) return;
    const scrim = document.createElement('div'); scrim.className = 'scrim';
    const sh = document.createElement('div'); sh.className = 'sheet branch-sheet';
    const here = tb?.key === parentId, working = parentId === chatId && composerWorking;
    const folder = parentId === chatId ? ($('#cproj')?.textContent || '') : '';
    const settings = here ? [tbLabel(modelList(), tb.prefs.model), permissionLabel(nextApprovalMode())].filter(Boolean).join(' · ') : '';
    sh.innerHTML = `<h2>Branch</h2>
      <p class="sheet-help">A new saved conversation that carries on from here. It starts with everything in this one so far, can edit files and run commands on its own, and shows in your list as a branch. This conversation stays as it is.</p>
      ${working ? `<p class="sheet-help branch-warn" role="status">This conversation is still working. Both will work in <span data-branch-where>${folder ? esc(folder) : 'the same folder'}</span>, so keep them off the same files.</p>` : ''}
      <label class="branch-label" for="branch-text">What should the branch do?</label>
      <textarea class="queue-editor" id="branch-text" placeholder="For example: write the export script we discussed"></textarea>
      <p class="sheet-help branch-note"><span data-branch-folder></span>${settings ? 'Uses ' + esc(settings) + '. ' : ''}Its first reply reads the whole conversation again.</p>
      <button class="primary" data-branch-start>Start branch</button>
      <div class="branch-alt"><span>Only want to ask something?</span><button type="button" class="chip" data-branch-side>${IC.chat}Use side chat instead</button></div>`;
    mountSheet(scrim, sh);
    const box = sh.querySelector('textarea'), go = sh.querySelector('[data-branch-start]');
    box.value = text; box.focus();
    // 1.97: a branch starts where the work is, which may not be the folder the conversation began in
    api(`/session/${encodeURIComponent(parentId)}/folders`).then(f => {
      const name = String(f.activePath || '').split('/').filter(Boolean).pop();
      if (!name || !sh.isConnected) return;
      sh.querySelector('[data-branch-folder]').textContent = `Starts in ${name}. `;
      const where = sh.querySelector('[data-branch-where]'); if (where) where.textContent = name;
    }).catch(() => { });
    const clientMessageId = crypto.randomUUID(); // a double tap is one branch
    go.onclick = async () => {
      const t = box.value.trim(); if (!t) { toast('Say what the branch should do.'); return box.focus(); }
      go.disabled = true; go.textContent = 'Starting…';
      const { attachments, ...opts } = here ? turnOpts() : {};
      try {
        const r = await api(`/session/${parentId}/branch`, { method: 'POST', body: JSON.stringify({ text: t, clientMessageId, ...opts }) });
        closeCurrentSheet?.();
        toast('Branch started. The original conversation is unchanged.');
        location.hash = '#/chat/' + r.id;
      } catch (e) {
        go.disabled = false; go.textContent = 'Start branch';
        if (e.code === 'secret_detected') toast('That looks like a secret, so it was not sent. Store it in the Vault and use its name instead.');
        else toast(e.message || 'Could not start the branch.');
      }
    };
    sh.querySelector('[data-branch-side]').onclick = () => { const t = box.value; closeCurrentSheet?.(); SideChat.open(parentId, '', { draft: t }); };
  }
  // "Branch of …" on a branch, and this conversation's own branches, under the header.
  function paintLineage(s) {
    const el = document.getElementById('lineage'); if (!el) return;
    const link = b => `<a href="#/chat/${esc(b.id)}">${esc(b.title || 'Untitled branch')}</a>`;
    const parts = [];
    if (s.branchOf) parts.push(`<span>Branch of ${link(s.branchOf)}</span>`);
    const kids = s.branches || [];
    if (kids.length) parts.push(`<span>${kids.length === 1 ? 'Branch' : kids.length + ' branches'}: ${kids.slice(0, 3).map(link).join(', ')}${kids.length > 3 ? ' and ' + (kids.length - 3) + ' more' : ''}</span>`);
    if (s.continuedFrom) parts.push(`<span>Continued from ${link(s.continuedFrom)}</span>`); // 1.96: handoffs
    const next = s.continuedIn || [];
    if (next.length) parts.push(`<span>Continued in ${next.slice(0, 3).map(link).join(', ')}${next.length > 3 ? ' and ' + (next.length - 3) + ' more' : ''}</span>`);
    Handoff.noteLineage(s);
    el.hidden = !parts.length;
    el.innerHTML = parts.length ? (s.branchOf || kids.length ? IC.branch : IC.hand) + parts.join('<span class="lineage-sep" aria-hidden="true">·</span>') : '';
  }
  return { open, paintLineage };
})();

/* 1.102: Handoff. A button beside Branch (Conversation options on a phone) that asks the agent for the handoff card, and
   a one-line offer under the latest finished reply once the conversation passes the size set in Settings → Agents → Long conversations and helpers (200K tokens
   by default, sooner when Compact conversations would compact first). The offer waits for a break in the work: nothing
   running, nothing waiting on you, nothing typed. Not now hides it until the conversation has grown by that size again;
   a conversation that was already handed off is not offered again. The request is an ordinary message, so it queues
   behind a running reply rather than steering it, and it shows in the conversation like anything else you send. */
const Handoff = (() => {
  const continued = new Set(); // conversations already continued elsewhere (from the lineage)
  // 1.106: a project-mode conversation carries its own offer size (lower for a Conductor lead); the server's otherwise.
  const at = () => { const own = Number(typeof projectModeNow === 'function' && chatProjectMode?.session === chatId ? chatProjectMode.handoffAt : 0); return own > 0 ? own : Number(window.pocketFeatures?.handoffAt) || 0; };
  const showing = id => { const e = document.getElementById(id); return Boolean(e && !e.hidden); };
  function noteLineage(s) { if (!s?.id) return; if ((s.continuedIn || []).length) continued.add(s.id); else continued.delete(s.id); }
  // Reply choices still open under the latest reply: a handoff carries them, so the new conversation asks you there.
  // Typing /handoff hides them for a moment, so this reads the latest reply's set unless you dismissed it with ×.
  const openSet = () => {
    const msgs = document.getElementById('msgs'); if (!msgs) return null;
    const last = [...msgs.children].filter(e => e.matches('.m-user, .m-asst:not(.live)')).pop();
    const set = last?.matches('.m-asst') ? last.querySelector('[data-choices]') : null;
    return set && set.dataset.choices !== readLocal('pc-choices-dismissed', {})[chatId] ? set : null;
  };
  const optionsOf = set => set ? [...set.querySelectorAll('.choice:not(.choice-handoff)')].map(b => b.dataset.choice + (b.matches('.choice-rec') ? ' (Recommended)' : '')) : [];
  const askWith = (options, base = HANDOFF_ASK) => options.length ? base + ' I have not picked one of these options yet: ' + options.map(o => '"' + o + '"').join('; ') + '. Put them in the briefing as the first decision, so the new conversation starts by offering them.' : base;
  // `ask` (1.115): the request in other words. Inbox news hands off with the new mail in it (InboxNews, inbox.js).
  function send(id = chatId, { ask: own } = {}) {
    if (!id || id !== chatId) return;
    const box = document.getElementById('box');
    if (loadOutbox(id) || sendsInFlight.has(id)) return toast('Wait for your last message to send, then hand off.');
    if (box?.value.trim() || tb?.attachments?.length) return toast('Send or clear what you are writing first, then hand off.');
    dismiss(id);
    const set = openSet(), ask = askWith(optionsOf(set), own || HANDOFF_ASK); if (set) set.hidden = true;
    const mode = sendModes.get(id), working = composerWorking;
    if (working) sendModes.set(id, 'queue'); // after the reply: a briefing written mid-step would miss the end of it
    const sent = sendMsg(ask);         // sendMsg reads the mode before its first await
    if (working) { if (mode) sendModes.set(id, mode); else sendModes.delete(id); }
    if (working) toast('Handoff asked for. It runs after the current reply.');
    return sent;
  }
  const coldPending = new Set();
  function isCold(id) {
    return id === chatId && !composerWorking && cacheStatus(cacheData.get(id))?.kind === 'cold';
  }
  async function openCold(id) {
    if (!isCold(id) || coldPending.has(id)) return;
    if (loadOutbox(id) || sendsInFlight.has(id)) return toast('Wait for your message to finish sending.');
    coldPending.add(id);
    try {
      const entry = await api('/session/' + encodeURIComponent(id) + '/cold-handoff', { method: 'POST' });
      if (chatId !== id) return;
      const slot = newSlotKey(entry.id), draft = document.getElementById('box')?.value || '';
      const prefs = getPrefs(id);
      setPrefs(slot, { ...prefs, approvalMode: entry.approvalMode === 'review' ? 'review' : nextApprovalMode(prefs) });
      if (draft.trim()) {
        saveDraft(slot, entry.text + '\n\nNew request:\n' + draft);
        writeLocal('pc-new-briefing-' + slot, entry.text);
      }
      const files = tb?.attachments || [];
      if (files.length) localStorage.setItem('pc-attachments-' + slot, JSON.stringify(files));
      location.hash = '#/start/' + entry.id;
    } catch (e) { if (e.message !== 'login') toast(e.body?.error || 'Could not prepare the cold handoff. Try again.'); }
    finally { coldPending.delete(id); }
  }
  function paintButton() {
    const b = document.getElementById('handoff-open'); if (!b) return;
    b.hidden = !(chatId && isWide()); // phones: Conversation options
    const cold = isCold(chatId), label = cold ? 'Cold handoff' : 'Handoff';
    b.innerHTML = b.classList.contains('icon') ? IC.hand : IC.hand + '<span>' + label + '</span>';
    b.dataset.tip = label + ': ' + (cold ? COLD_HANDOFF_WHAT : HANDOFF_WHAT);
    b.setAttribute('aria-label', b.dataset.tip);
    b.onclick = () => cold ? openCold(chatId) : send(chatId);
  }
  // The step this size is in: 1 past the offer size, 2 past twice it, and so on. Not now records the step.
  const step = (used, size) => Math.floor(used / size);
  function dismiss(id) {
    const ctx = ctxCache.get(id), size = at(); if (!ctx?.used || !size) return;
    const m = readLocal('pc-handoff-dismissed', {});
    delete m[id]; m[id] = step(ctx.used, size);                        // newest last, so pruning drops the oldest
    const keys = Object.keys(m); keys.slice(0, Math.max(0, keys.length - 100)).forEach(k => delete m[k]);
    writeLocal('pc-handoff-dismissed', m);
  }
  function eligible(id, msgs) {
    const size = at(), ctx = ctxCache.get(id);
    if (!size || !id || !ctx?.used || ctx.used < size || continued.has(id)) return null;
    if ((readLocal('pc-handoff-dismissed', {})[id] || 0) >= step(ctx.used, size)) return null;
    if (composerWorking || sendsInFlight.has(id) || loadOutbox(id)) return null;
    const box = document.getElementById('box'); if (box?.value.trim() || box?.readOnly) return null;
    if (showing('approvals-open') || showing('questions-open')) return null;
    const row = allSessions.find(r => r.id === id);
    if (row && ['running', 'background', 'observed', 'waiting', 'input'].includes(rowState(row).kind)) return null;
    const last = [...msgs.children].filter(e => e.matches('.m-user, .m-asst:not(.live)')).pop();
    if (!last?.matches('.m-asst') || !last.textContent.trim() || last.querySelector('.handoff-card')) return null;
    if (last.querySelector('.done-card:not([hidden])')) return null; // 1.111: a finished conversation has nothing to hand off
    if (typeof InboxNews !== 'undefined' && InboxNews.pending()) return null; // 1.115: the news card says the size and offers the handoff
    return { last, used: ctx.used };
  }
  function paintHint(msgs = document.getElementById('msgs')) {
    if (!msgs) return;
    const had = msgs.querySelector('.handoff-offer, .choice-handoff');
    msgs.querySelectorAll('.handoff-offer, .choice-handoff').forEach(e => e.remove());
    const hit = eligible(chatId, msgs); if (!hit) return;
    // Reply choices showing: one more button among them, so you decide once. Picking a choice answers it too.
    const set = hit.last.querySelector('[data-choices]:not([hidden]) .choice-opts');
    const cold = isCold(chatId);
    if (set) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'choice choice-handoff';
      b.innerHTML = IC.hand + '<span>Hand off first</span>';
      b.title = 'This conversation is at ' + fmtTokens(hit.used).replace(/k$/, 'K') + ' tokens. Start a fresh one that offers these choices.';
      b.setAttribute('aria-label', 'Hand off first: start a fresh conversation that offers these choices. This one is at ' + fmtTokens(hit.used).replace(/k$/, 'K') + ' tokens.');
      if (cold) {
        b.innerHTML = IC.hand + '<span>Cold handoff</span>';
        b.title = b.dataset.tip = COLD_HANDOFF_WHAT;
        b.setAttribute('aria-label', 'Cold handoff. ' + COLD_HANDOFF_WHAT);
      }
      b.onclick = () => cold ? openCold(chatId) : send(chatId);
      set.append(b);
      return;
    }
    const el = document.createElement('div'); el.className = 'handoff-offer'; el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'Handoff suggestion');
    el.innerHTML = `<p class="handoff-offer-text">This conversation is at ${esc(fmtTokens(hit.used).replace(/k$/, 'K'))} tokens, and every reply reads all of it.</p>
      <div class="handoff-offer-actions"><button type="button" class="chip" data-handoff-offer>${IC.hand}<span>Hand off</span></button><button type="button" class="handoff-offer-later" data-handoff-later>Not now</button></div>`;
    const action = el.querySelector('[data-handoff-offer]');
    if (cold) { action.querySelector('span').textContent = 'Cold handoff'; action.dataset.tip = COLD_HANDOFF_WHAT; }
    action.onclick = () => cold ? openCold(chatId) : send(chatId);
    el.querySelector('[data-handoff-later]').onclick = () => { dismiss(chatId); el.remove(); document.getElementById('box')?.focus(); };
    const after = hit.last.nextElementSibling?.matches('.try-harder') ? hit.last.nextElementSibling : hit.last;
    after.after(el); // beside the reply, not in it, so copying or reading the reply aloud never includes it
    if (!had) scrollBottom();
  }
  matchMedia('(min-width: 900px)').addEventListener('change', () => paintButton());
  return { send, openCold, isCold, dismiss, paintButton, paintHint, noteLineage, past: id => { const c = ctxCache.get(id), size = at(); return Boolean(size && c?.used >= size); } };
})();
