// The chat keeps its composer and draft while note status changes.
const ConversationNotesUI = (() => {
  const statuses = { waiting: 'Waiting', unconfirmed: 'Delivery unconfirmed', delivered: 'Delivered', acknowledged: 'Acknowledged' };
  const label = p => (p.title || 'Untitled conversation') + ' · ' + (ENGINE_LABELS[p.engine || providerOf(p.id)] || p.engine);
  const endpoint = id => '/conversation-notes/' + encodeURIComponent(id);
  const post = (id, action, data) => api(endpoint(id) + '/' + action, { method: 'POST', body: JSON.stringify(data) });
  const optedOut = new Set();
  let outstanding = null;

  function selection(id) {
    const area = document.getElementById('conversation-notes');
    if (area?.dataset.session !== id) return [];
    return [...area.querySelectorAll('input:checked')].map(el => el.value);
  }

  async function refresh(id) {
    const area = document.getElementById('conversation-notes');
    if (!id || !area || !coordOn() || outstanding === area) return;
    outstanding = area;
    try {
      const view = await api(endpoint(id) + '?summary=1');
      if (id !== chatId || !area.isConnected) return;
      const content = JSON.stringify(view);
      if (area.dataset.session === id && area.noteContent === content) return;
      area.dataset.session = id;
      area.noteContent = content;
      area.hidden = !view.latest;
      if (!view.latest) return;
      const n = view.latest, incoming = n.to === id;
      const peer = incoming ? n.source : n.recipient;
      area.innerHTML = '<button type="button" class="chip" data-open></button><span class="peer-preview"></span>';
      area.querySelector('button').textContent = (n.author === 'owner' ? 'Your note · ' : '') + (incoming ? 'From ' : 'To ') + label(peer) + ' · ' + statuses[n.status];
      area.querySelector('button').onclick = () => open(id, incoming ? n : null);
      area.querySelector('span').textContent = n.text;
      for (const note of view.attended || []) {
        const check = document.createElement('input');
        check.type = 'checkbox'; check.value = note.id; check.checked = !optedOut.has(note.id);
        check.onchange = () => check.checked ? optedOut.delete(note.id) : optedOut.add(note.id);
        const line = document.createElement('label'); line.append(check, note.id === n.id ? ' Include with my next message' : ' Include · ' + note.text);
        area.append(line);
      }
    } catch { /* Temporary disconnect: retain the last confirmed status. */ }
    finally { if (outstanding === area) outstanding = null; }
  }

  async function open(id, reply = null) {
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
      form.innerHTML = '<label>Conversation<select required></select></label><label>Note<textarea rows="3" maxlength="1600" required></textarea></label><button class="primary">Send note</button>';
      sh.append(form);
      const dest = form.querySelector('select'), input = form.querySelector('textarea'), send = form.querySelector('button');
      const option = (sel, p) => sel.add(new Option(label(p) + ' · ' + p.id.slice(-8), p.id));
      for (const p of data.peers) option(dest, p);
      let requestKey, signature, replyTo = reply?.id;
      if (reply) dest.value = reply.from;
      dest.onchange = () => { replyTo = null; };
      send.disabled = !data.peers.length;
      if (send.disabled) status.textContent = 'Link a conversation below, or choose two conversations in the same Pocket project.';
      form.onsubmit = async event => {
        event.preventDefault();
        const payload = { to: dest.value, text: input.value, replyTo };
        const next = JSON.stringify(payload);
        if (signature !== next) { requestKey = crypto.randomUUID(); signature = next; }
        send.disabled = true;
        try { await post(id, 'send', { ...payload, key: requestKey }); if (sh.isConnected) closeCurrentSheet?.(); refresh(id); }
        catch (e) { status.textContent = e.message; send.disabled = false; }
      };
      const links = document.createElement('details');
      links.innerHTML = '<summary>Linked conversations</summary><label>Link another conversation<select></select></label><button class="chip" type="button">Link</button>';
      sh.append(links);
      const choices = links.querySelector('select'), add = links.querySelector('button');
      const known = new Set([id, ...data.peers.map(p => p.id)]);
      for (const p of allSessions) if (!known.has(p.id)) option(choices, p);
      add.disabled = !choices.length;
      const change = async (peer, enabled) => {
        try { await post(id, 'link', { peer, enabled }); if (sh.isConnected) open(id); }
        catch (e) { status.textContent = e.message; }
      };
      add.onclick = () => change(choices.value, true);
      for (const peer of data.links) {
        const button = document.createElement('button'); button.className = 'opt';
        button.textContent = 'Unlink ' + label(data.peers.find(p => p.id === peer) || { id: peer });
        button.onclick = () => change(peer, false); links.append(button);
      }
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
  return { refresh, open, selection };
})();
