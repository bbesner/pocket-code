// The chat keeps its composer and draft while note status changes.
const ConversationNotesUI = (() => {
  const statuses = { waiting: 'Waiting', unconfirmed: 'Delivery unconfirmed', delivered: 'Delivered', acknowledged: 'Acknowledged' };
  const label = p => (p.title || 'Untitled conversation') + ' · ' + (ENGINE_LABELS[p.engine || providerOf(p.id)] || p.engine);
  const endpoint = id => '/conversation-notes/' + encodeURIComponent(id);
  const post = (id, action, data) => api(endpoint(id) + '/' + action, { method: 'POST', body: JSON.stringify(data) });
  let outstanding = null, previewTimer;

  async function refresh(id) {
    const area = document.getElementById('conversation-notes');
    if (!id || !area || outstanding === area) return;
    outstanding = area;
    try {
      const view = await api(endpoint(id) + '?summary=1');
      if (id !== chatId || !area.isConnected) return;
      const content = JSON.stringify(view);
      if (area.dataset.session === id && area.noteContent === content) return;
      area.dataset.session = id;
      area.noteContent = content;
      clearTimeout(previewTimer);
      area.hidden = !view.latest;
      if (!view.latest) return;
      const n = view.latest, incoming = n.to === id;
      // Age from the note itself: polling and reopening a conversation must not revive old previews.
      const remaining = Math.min(6000, n.at + 6000 - Date.now());
      area.classList.toggle('quiet-note', n.status !== 'unconfirmed' && !(remaining > 0));
      if (n.status !== 'unconfirmed' && remaining > 0) {
        previewTimer = setTimeout(() => area.classList.add('quiet-note'), remaining);
      }
      const peer = incoming ? n.source : n.recipient;
      area.innerHTML = '<button type="button" class="chip" data-open></button><span class="peer-preview"></span>';
      area.querySelector('button').textContent = (n.author === 'owner' ? 'Your note · ' : '') + (incoming ? 'From ' : 'To ') + label(peer) + ' · ' + statuses[n.status];
      area.querySelector('button').onclick = () => open(id, { reply: incoming ? n : null, to: peer.id }); // 1.152.1: the sheet opens on the conversation the strip names
      area.querySelector('span').textContent = n.text;
    } catch { /* Temporary disconnect: retain the last confirmed status. */ }
    finally { if (outstanding === area) outstanding = null; }
  }

  async function open(id, { reply = null, to = '' } = {}) {
    const scrim = document.createElement('div'); scrim.className = 'scrim';
    const sh = document.createElement('div'); sh.className = 'sheet peer-notes-sheet';
    sh.innerHTML = '<h2>Message a conversation</h2><p role="status">Loading conversations…</p>';
    mountSheet(scrim, sh);
    const status = sh.querySelector('[role=status]');
    try {
      const data = await api(endpoint(id));
      if (!sh.isConnected) return;
      status.textContent = '';
      const form = document.createElement('form');
      // 1.152.1: no silent first pick; the box is plainly a new note, apart from the notes already sent.
      form.innerHTML = '<label>Conversation<select required><option value="" disabled>Choose a conversation</option></select></label><label>New note<textarea rows="3" maxlength="1600" required placeholder="Write a new note to send"></textarea></label><button class="primary">Send note</button>';
      sh.append(form);
      const dest = form.querySelector('select'), input = form.querySelector('textarea'), send = form.querySelector('button');
      const option = (sel, p) => sel.add(new Option(label(p) + ' · ' + p.id.slice(-8), p.id));
      for (const p of data.peers) option(dest, p);
      let requestKey, signature, replyTo = reply?.id;
      dest.value = reply ? reply.from : data.peers.some(p => p.id === to) ? to : '';
      dest.onchange = () => { replyTo = null; };
      send.disabled = !data.peers.length;
      if (send.disabled) status.textContent = 'No other conversations are available yet.';
      form.onsubmit = async event => {
        event.preventDefault();
        const payload = { to: dest.value, text: input.value, replyTo };
        const next = JSON.stringify(payload);
        if (signature !== next) { requestKey = crypto.randomUUID(); signature = next; }
        send.disabled = true;
        try { await post(id, 'send', { ...payload, key: requestKey }); if (sh.isConnected) closeCurrentSheet?.(); refresh(id); }
        catch (e) { status.textContent = e.message; send.disabled = false; }
      };
      if (data.notes.length) { const head = document.createElement('h3'); head.className = 'vault-set-head'; head.textContent = 'Earlier notes'; sh.append(head); }
      for (const n of data.notes.slice().reverse()) {
        const incoming = n.to === id, peer = incoming ? n.source : n.recipient;
        const article = document.createElement('article');
        const link = document.createElement('a'); link.href = '#/chat/' + encodeURIComponent(peer.id);
        link.textContent = (incoming ? 'From ' : 'To ') + label(peer);
        link.onclick = () => closeCurrentSheet?.();
        const body = document.createElement('p'); body.textContent = n.text;
        const receipt = document.createElement('small');
        receipt.textContent = (n.author === 'owner' ? 'Sent by you · ' : '') + statuses[n.status];
        article.append(link, body, receipt);
        if (incoming && data.peers.some(p => p.id === n.from)) {
          const answer = document.createElement('button'); answer.className = 'chip'; answer.textContent = 'Reply';
          answer.onclick = () => { dest.value = n.from; replyTo = n.id; input.focus(); };
          article.append(answer);
        }
        sh.append(article);
      }
    } catch (e) { status.textContent = e.message; }
  }
  return { refresh, open };
})();
