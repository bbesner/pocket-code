/* Pocket Code — Unified inline session approval cards (1.149).
   Renders any pending Vault, File share/publish, Job key, Pocket Agent assignment, or
   Pocket Agent change approval right inside the active conversation so the owner never has
   to leave the session to approve it. */
const SessionApprovals = (() => {
  const KIND_LABEL = {
    vault: 'Vault',
    document: 'Files',
    jobkey: 'Job key',
    'agent-assignment': 'Pocket Agent',
    'agent-change': 'Pocket Agent',
    'voice-write': 'ChatGPT',
    supervision: 'Supervision',
  };
  let lastSession = '', lastSig = '', inFlight = null;
  const localOutcomes = new Map(); // key ("kind:id") -> { text, ok, at }

  const keyOf = item => `${item.kind}:${item.id}`;
  const hostEl = () => document.querySelector('#session-approvals');

  function whenText(iso) {
    if (!iso) return '';
    try {
      const ms = Date.parse(iso) - Date.now();
      if (!Number.isFinite(ms)) return '';
      if (ms <= 0) return 'expiring soon';
      const mins = Math.round(ms / 60000);
      if (mins < 60) return `expires in ${mins}m`;
      const hrs = Math.round(mins / 60);
      if (hrs < 48) return `expires in ${hrs}h`;
      return `expires in ${Math.round(hrs / 24)}d`;
    } catch { return ''; }
  }

  function bodyHTML(item) {
    if (item.kind === 'supervision') {
      // The whole request, in the owner's order of questions: what for, when it stops, what it may do, until when.
      const t = item.terms || {}, who = esc(item.label || 'The supervisor');
      const may = Array.isArray(t.may) ? t.may : [];
      const rows = [
        ['Goal', esc(t.goal || '')],
        ['Finished when', esc(t.finishLine || '')],
        ['Evidence it will bring', esc(t.evidence || '')],
        ['It may', may.length ? (may.length === 1 ? esc(may[0]) : `<ul class="sa-list">${may.map(m => `<li>${esc(m)}</li>`).join('')}</ul>`) : 'Read this conversation and report back. It cannot answer or send.'],
        ...(t.replies ? [['Replies it starts run on', esc(t.replies)]] : []),
        ...(t.exclusions ? [['Not allowed', esc(t.exclusions)]] : []),
        ['Ends', `${esc(t.until || '')}, or when you take it back`],
      ].filter(([, v]) => v);
      return `<dl class="sa-terms">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
        <p class="sa-meta-line">Commands, secrets and sharing still ask you. Sending a message, answering or pressing Stop here takes the conversation back from ${who}.${t.notify ? ` You get a notification when ${who} stops.` : ''}</p>`;
    }
    if (item.kind === 'voice-write' && item.workspace) {
      return `<p class="sa-summary">${esc(item.summary)}</p><p class="sa-meta-line">Workspace <code>${esc(item.workspace)}</code></p>`;
    }
    if (item.kind === 'vault') {
      const changed = item.changed ? '<p class="sa-warn">Changed since you allowed it before. Check before allowing.</p>' : '';
      const cmd = item.mono
        ? `<pre class="sa-mono" tabindex="0">${esc(item.summary || '')}</pre>`
        : `<p class="sa-summary">${esc(item.summary || '')}</p>`;
      const cwd = item.details?.cwd ? `<p class="sa-meta-line">Folder: <code>${esc(typeof projShort === 'function' ? projShort(item.details.cwd) : item.details.cwd)}</code></p>` : '';
      return changed + cmd + cwd;
    }
    if (item.kind === 'document') {
      return `<p class="sa-summary">${esc(item.summary || '')}</p>`;
    }
    if (item.kind === 'jobkey') {
      const f = item.details?.fields || {};
      const access = f.access === 'full' ? 'Full access (acts without asking)' : 'Ask first (every action waits for your OK)';
      const folder = typeof projShort === 'function' ? projShort(f.workspace || '') : (f.workspace || '');
      return `<p class="sa-summary">${esc([folder, f.engine, access].filter(Boolean).join(' · '))}</p>
        ${item.instruction ? `<div class="sa-instruction" role="region" aria-label="Job instruction">${esc(item.instruction)}</div>` : ''}
        ${item.error ? `<p class="sa-warn">${esc(item.error)}</p>` : ''}`;
    }
    if (item.kind === 'agent-assignment') {
      const specs = item.details?.specs || [];
      const terms = specs.map(s => `
        ${specs.length > 1 ? `<strong>${esc(s.agentName)}</strong>` : ''}
        <p class="sa-summary">${esc(s.task)}</p>
        <p class="sa-meta-line">${esc(s.when)}</p>
        ${s.reconnect ? '<p class="sa-meta-line">Keeps the existing assignment and its run permissions.</p>' : ''}
        ${s.vaultName ? `<p class="sa-meta-line">${s.reconnect ? 'Replaces the old webhook address. Saves the new address in Vault as' : 'Saves the webhook address in Vault as'} <code>${esc(s.vaultName)}</code>.</p>` : ''}`);
      const access = item.access === 'full' ? 'Full access. Routine actions run without asking.' : 'Review actions. A run may pause for tool approval.';
      return (terms.length === 1 ? terms[0] : `<ul class="sa-list">${terms.map(t => `<li>${t}</li>`).join('')}</ul>`)
        + (specs.some(s => !s.reconnect) ? `<p class="sa-meta-line">${esc(access)}</p><p class="sa-summary">Approve once to let Pocket run this work automatically.</p>` : '');
    }
    if (item.kind === 'agent-change') {
      // Long text (instructions, a task) arrives whole: a line diff of what changes, then the full new text.
      const diffHTML = c => {
        if (!Array.isArray(c.diff)) return '';
        const lines = c.diff.map(([op, s]) => op === '…'
          ? '<span class="sa-diff-gap">…</span>'
          : `<span class="sa-diff-${op === '+' ? 'add' : op === '-' ? 'del' : 'same'}"><span class="sa-diff-op" aria-hidden="true">${op === ' ' ? '&nbsp;' : op === '-' ? '&minus;' : '+'}</span>${op === '+' ? '<span class="vh">Added: </span>' : op === '-' ? '<span class="vh">Removed: </span>' : ''}${esc(s) || '&nbsp;'}</span>`).join('');
        return `<pre class="sa-diff" tabindex="0" aria-label="${esc(c.label)} changes">${lines}</pre>`;
      };
      const fullHTML = c => typeof c.full === 'string' && c.full
        ? `<details class="sa-full"><summary>Full new ${esc(c.label.toLowerCase())}</summary><pre class="sa-mono" tabindex="0">${esc(c.full)}</pre></details>` : '';
      const rows = (item.changes || []).map(c =>
        `<li><strong>${esc(c.label)}:</strong> <span class="sa-from">${esc(c.from || '(default)')}</span> &rarr; <span class="sa-to">${esc(c.to || '(default)')}</span>${diffHTML(c)}${fullHTML(c)}</li>`
      ).join('');
      const origin = item.origin === 'job'
        ? '<p class="sa-warn">Proposed in a conversation an assignment or job ran in, not in a reply you started. Read the change before approving.</p>' : '';
      return origin + (rows ? `<ul class="sa-list">${rows}</ul>` : `<p class="sa-summary">${esc(item.summary || '')}</p>`);
    }
    return `<p class="sa-summary">${esc(item.summary || '')}</p>`;
  }

  function actionsHTML(item) {
    const deny = `<button type="button" class="chip sa-deny" data-sa-action="deny">Deny</button>`;
    if (item.kind === 'supervision') return `${deny}<button type="button" class="sa-allow" data-sa-action="allow">Allow supervision</button>`;
    if (item.kind === 'voice-write') {
      return `${deny}<button type="button" class="sa-allow" data-sa-action="allow">${esc(item.allowLabel)}</button>`;
    }
    if (item.kind === 'vault') {
      const always = item.allowAlways ? `<button type="button" class="chip" data-sa-action="always">Always allow</button>` : '';
      return `${deny}${always}<button type="button" class="sa-allow" data-sa-action="allow">Allow once</button>`;
    }
    if (item.kind === 'jobkey') {
      const edit = `<a class="chip" href="#/settings/jobs/request/${esc(encodeURIComponent(item.id))}">Edit first</a>`;
      return `${deny}${edit}<button type="button" class="sa-allow" data-sa-action="allow">Allow</button>`;
    }
    if (item.kind === 'agent-assignment') {
      return `${deny}<button type="button" class="sa-allow" data-sa-action="allow">Approve &amp; assign</button>`;
    }
    if (item.kind === 'agent-change') {
      return `${deny}<button type="button" class="sa-allow" data-sa-action="allow">Approve change</button>`;
    }
    return `${deny}<button type="button" class="sa-allow" data-sa-action="allow">Allow</button>`;
  }

  function cardHTML(item) {
    const k = keyOf(item);
    const meta = [KIND_LABEL[item.kind] || 'Approval', whenText(item.expiresAt)].filter(Boolean).join(' · ');
    return `<article class="sa-card" data-sa-key="${esc(k)}" data-sa-kind="${esc(item.kind)}" data-sa-id="${esc(item.id)}">
      <div class="sa-head"><h2>${esc(item.title || 'Approval needed')}</h2><span class="sa-kind">${esc(meta)}</span></div>
      ${bodyHTML(item)}
      <p class="sa-error" role="alert" hidden></p>
      <p class="sa-outcome" role="status" hidden></p>
      <div class="sa-actions">${actionsHTML(item)}</div>
    </article>`;
  }

  async function submitDecision(sessionId, item, action, card) {
    const errEl = card.querySelector('.sa-error');
    const outEl = card.querySelector('.sa-outcome');
    const btns = [...card.querySelectorAll('button')];
    btns.forEach(b => { b.disabled = true; });
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
    try {
      let msg = '';
      if (item.kind === 'supervision') {
        const decision = action === 'allow' ? 'allow' : 'deny';
        const r = await api('/session/' + encodeURIComponent(item.session || sessionId) + '/supervision/' + encodeURIComponent(item.id) + '/decision', { method: 'POST', body: JSON.stringify({ decision }) });
        msg = decision === 'allow' ? `${item.label || 'The supervisor'} is supervising this conversation. Take it back at any time.` : 'Denied. Nobody is supervising this conversation.';
        if (typeof Supervision !== 'undefined') Supervision.set(item.session || sessionId, r.supervision || null);
      } else if (item.kind === 'voice-write') {
        await api('/voice/approvals/' + encodeURIComponent(item.id) + '/decision', { method: 'POST', body: JSON.stringify({ decision: action }) });
        msg = action === 'deny' ? 'Denied. Nothing was written.' : item.allowLabel.replace('Approve', 'Approved') + '.';
      } else if (item.kind === 'vault') {
        const decision = action === 'always' ? 'always' : action === 'allow' ? 'once' : 'deny';
        await api('/vault/act', { method: 'POST', body: JSON.stringify({ action: 'answer', request: item.id, decision }) });
        msg = decision === 'deny' ? 'Denied.' : decision === 'always' ? 'Allowed and remembered for this command.' : 'Allowed once.';
      } else if (item.kind === 'document') {
        const decision = action === 'allow' ? 'allow' : 'deny';
        await api('/documents/requests/' + encodeURIComponent(item.id) + '/answer', { method: 'POST', body: JSON.stringify({ decision }) });
        msg = decision === 'allow' ? 'Allowed. File visibility updated.' : 'Denied.';
      } else if (item.kind === 'jobkey') {
        const answer = action === 'allow' ? 'allow' : 'deny';
        const res = await api('/jobs/requests/' + encodeURIComponent(item.id) + '/answer', { method: 'POST', body: JSON.stringify({ answer }) });
        msg = answer === 'allow' ? `Allowed. Key saved to ${res.file || 'job key folder'}.` : 'Denied.';
      } else if (item.kind === 'agent-assignment') {
        const decision = action === 'allow' ? 'allow' : 'deny';
        await api('/specialists/proposals/' + encodeURIComponent(item.id) + '/answer', { method: 'POST', body: JSON.stringify({ session: sessionId, decision }) });
        msg = decision === 'allow' ? 'Approved and assigned.' : 'Declined.';
        if (typeof clearSpecialistRoster === 'function') clearSpecialistRoster();
      } else if (item.kind === 'agent-change') {
        const decision = action === 'allow' ? 'allow' : 'deny';
        await api('/specialists/changes/' + encodeURIComponent(item.id) + '/answer', { method: 'POST', body: JSON.stringify({ decision }) });
        msg = decision === 'allow' ? 'Change approved and applied.' : 'Change declined.';
        if (typeof clearSpecialistRoster === 'function') clearSpecialistRoster();
      }
      localOutcomes.set(keyOf(item), { text: msg, ok: action !== 'deny', at: Date.now() });
      if (outEl) { outEl.textContent = msg; outEl.hidden = false; }
      card.querySelector('.sa-actions')?.setAttribute('hidden', '');
      card.dataset.saDone = '1';
      if (typeof toast === 'function') toast(msg);
      if (typeof refreshSessions === 'function') refreshSessions();
      setTimeout(() => {
        localOutcomes.delete(keyOf(item));
        if (sessionId && typeof chatId !== 'undefined' && chatId === sessionId) refresh(sessionId, true);
      }, 2200);
    } catch (e) {
      if (errEl) { errEl.textContent = e.message || 'Could not record your decision.'; errEl.hidden = false; }
      btns.forEach(b => { b.disabled = false; });
    }
  }

  function createCard(sessionId, item) {
    const tpl = document.createElement('template');
    tpl.innerHTML = cardHTML(item);
    const card = tpl.content.firstElementChild;
    card.querySelectorAll('[data-sa-action]').forEach(btn => {
      btn.onclick = () => submitDecision(sessionId, item, btn.dataset.saAction, card);
    });
    return card;
  }

  async function openVoice(id, missed) {
    if (!missed && chatId) {
      const sessionId = chatId;
      await refresh(sessionId);
      if (chatId !== sessionId) return;
      const inline = hostEl()?.querySelector(`[data-sa-key="voice-write:${id}"]`);
      if (inline) {
        inline.tabIndex = -1;
        inline.focus({ preventScroll: true });
        inline.scrollIntoView({ block: 'center' });
        return;
      }
    }
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    const sh = document.createElement('div');
    sh.className = 'sheet voice-approval-sheet';
    sh.innerHTML = '<h2>ChatGPT approval</h2><p class="sheet-help" role="status">Checking this request…</p>';
    const status = sh.querySelector('[role=status]');
    mountSheet(scrim, sh);
    sh.focus({ preventScroll: true });
    try {
      const item = await api('/voice/approvals/' + encodeURIComponent(id), { signal: AbortSignal.timeout(8000) });
      if (!sh.isConnected) return;
      if (missed) status.textContent = 'The request is still waiting. You can answer it here.';
      else status.remove();
      // The sheet and the conversation each use the same view of the pending request.
      sh.append(createCard(item.session, item));
    } catch (error) {
      status.textContent = error.message === 'login' ? 'Sign in to check this request.' : error.message || 'Pocket could not load this request.';
    }
  }

  function paint(sessionId, items) {
    const host = hostEl();
    if (!host) return;
    // Prune stale local outcomes older than 8s
    const now = Date.now();
    for (const [k, v] of localOutcomes) if (now - v.at > 8000) localOutcomes.delete(k);
    const activeItems = (items || []).filter(i => !localOutcomes.has(keyOf(i)));
    const activeKeys = new Set(activeItems.map(keyOf));
    // Remove cards that are no longer pending (keep freshly answered outcome cards until their timeout clears)
    for (const el of [...host.querySelectorAll(':scope > .sa-card')]) {
      const k = el.dataset.saKey;
      if (el.dataset.saDone === '1') {
        if (!localOutcomes.has(k)) el.remove();
        continue;
      }
      if (!activeKeys.has(k)) el.remove();
    }
    // Insert or update active cards without detaching unchanged sibling cards
    for (const item of activeItems) {
      const k = keyOf(item);
      const itemSig = JSON.stringify([item.kind, item.id, item.title, item.summary, item.error || '']);
      const existing = host.querySelector(`:scope > .sa-card[data-sa-key="${CSS.escape(k)}"]`);
      if (existing && existing.dataset.saSig === itemSig) continue;
      const card = createCard(sessionId, item);
      card.dataset.saSig = itemSig;
      if (existing) existing.replaceWith(card);
      else host.append(card);
    }
    const anyVisible = host.querySelectorAll(':scope > .sa-card').length > 0;
    host.hidden = !anyVisible;
    lastSig = sessionId + '|' + activeItems.map(keyOf).join(',');
  }

  async function refresh(sessionId, force = false) {
    if (!sessionId || typeof chatId === 'undefined' || chatId !== sessionId) return;
    if (!force && inFlight && lastSession === sessionId) return inFlight;
    lastSession = sessionId;
    const req = api('/session/' + encodeURIComponent(sessionId) + '/pending-approvals', { signal: AbortSignal.timeout(8000) })
      .then(d => {
        if (typeof chatId !== 'undefined' && chatId === sessionId) paint(sessionId, d?.items || []);
        if (d && 'supervision' in d && typeof Supervision !== 'undefined') Supervision.set(sessionId, d.supervision); // who supervises it now
        return d;
      })
      .catch(() => null)
      .finally(() => { if (inFlight === req) inFlight = null; });
    inFlight = req;
    return req;
  }

  function reset() {
    lastSession = '';
    lastSig = '';
    const host = hostEl();
    if (host) { host.hidden = true; host.innerHTML = ''; }
  }

  return { refresh, reset, openVoice };
})();
