const specialistsOn = () => Boolean(window.pocketFeatures?.specialists);
const agentsHome = '#/agents';
const samId = 'sam-seo';
const agentHref = (id, view = 'dashboard', source = null) => {
  const from = linkedAgentId(source);
  const query = [view !== 'dashboard' && 'view=' + view, from && 'from=' + from].filter(Boolean).join('&');
  return agentsHome + '/' + encodeURIComponent(id) + (query ? '?' + query : '');
};
const agentPath = id => '/specialists/' + encodeURIComponent(id);
const specialistPost = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });
const agentPost = (id, path, body) => specialistPost(agentPath(id) + path, body);
const agentSections = { dashboard: 'Dashboard', chat: 'Chat', assignments: 'Assignments', history: 'History', settings: 'Settings' };

let rosterSnapshot, rosterRequest, rosterAt = 0;
function agentViewTitle(route) {
  const id = route.split('?')[0];
  return rosterSnapshot?.agents.find(profile => profile.id === id)?.name
    || openSessions.find(tab => tab.id === 'agents/' + id)?.title || 'Agent';
}
function clearSpecialistRoster() {
  rosterSnapshot = null;
  rosterRequest = null;
  rosterAt = 0;
}
async function loadSpecialistRoster(fresh = false) {
  if (rosterRequest) return rosterRequest;
  if (!fresh && rosterSnapshot && Date.now() - rosterAt < 8000) return rosterSnapshot;
  const request = api('/specialists').then(data => {
    if (rosterRequest === request) {
      rosterSnapshot = data;
      rosterAt = Date.now();
    }
    return data;
  }).finally(() => { if (rosterRequest === request) rosterRequest = null; });
  rosterRequest = request;
  return request;
}
async function discoverSpecialists() {
  try {
    const { agents, enabled } = await loadSpecialistRoster();
    return enabled ?? Boolean(agents?.length);
  } catch { return false; }
}

function agentAvatar(p) {
  return p.avatarImage
    ? `<img class="specialist-avatar" alt="" src="${esc(p.avatarImage)}">`
    : `<span class="specialist-avatar" aria-hidden="true">${esc(p.avatar)}</span>`;
}
function agentOption(value, label, selected) {
  return `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`;
}
function agentPermissions(selected, inherited, label) {
  const mode = nextApprovalMode({ approvalMode: inherited });
  const saved = selected === 'full' && !approvalPolicy.allowFullAccess ? 'review' : selected;
  const choices = [['', label + ' · ' + permissionLabel(mode)], ['review', permissionLabel('review')]];
  if (approvalPolicy.allowFullAccess) choices.push(['full', permissionLabel('full')]);
  return `<label class="voice-field">Permissions<select name="approvalMode">${choices.map(([value, name]) =>
    agentOption(value, name, saved)).join('')}</select></label>`;
}
function agentSheet(title, body, trigger) {
  const scrim = document.createElement('div');
  const element = document.createElement('div');
  scrim.className = 'scrim';
  element.className = 'sheet specialist-sheet';
  element.innerHTML = `<h2>${esc(title)}</h2>${body}`;
  const close = mountSheet(scrim, element, trigger);
  return { element, close };
}
function agentFormActions(submit, cancel = false) {
  return `<p class="specialist-error" role="alert"></p><div class="specialist-actions">${cancel
    ? '<button class="chip" type="button" data-agent-cancel>Cancel</button>' : ''
  }<button class="chip primary" type="submit">${esc(submit)}</button></div>`;
}
function bindAgentForm(form, save) {
  form.onsubmit = async event => {
    event.preventDefault();
    const button = event.submitter || form.querySelector('[type=submit]');
    if (button.disabled) return;
    const feedback = form.querySelector('[role=alert]');
    feedback.textContent = '';
    button.disabled = true;
    try {
      await save(Object.fromEntries(new FormData(form)));
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}

async function agentPhoto(file) {
  if (!file?.size) return null;
  if (file.size > 5 * 1024 * 1024) throw Error('Choose an image under 5 MB.');
  const image = await createImageBitmap(file).catch(() => { throw Error('Choose a JPEG, PNG or WebP image.'); });
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 80;
    const side = Math.min(image.width, image.height);
    canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 80, 80);
    return canvas.toDataURL('image/png');
  } finally {
    image.close();
  }
}
// The backup model (docs/plans/agent-backup-model.md, 6.1). The server says which model a backup is; this only shows it.
const backupWords = ({ label, effort }) =>
  label + ', ' + (effort ? (EFFORT_NAMES[effort] || effort).toLowerCase() : "the model's own level");
function backupFields(p, { engines, defaultEngine }) {
  const usable = engines.filter(engine => engineHas(engine, 'unattended'));
  const name = engine => engine === 'claude' ? 'Claude Code' : ENGINE_LABELS[engine] || engine;
  const choices = usable.map(engine => [engine, name(engine)]);
  if (p.backupEngine && !usable.includes(p.backupEngine)) choices.push([p.backupEngine, name(p.backupEngine) + ' (unavailable)']);
  const engine = p.backupEngine || usable.find(key => key !== (p.engine || defaultEngine)) || usable[0];
  const off = p.backup === 'custom' ? '' : ' hidden', disabled = off && ' disabled';
  return `<fieldset class="specialist-fields agent-backup"><legend>Backup model</legend>
    <p class="specialist-note">Used when the agent's own model can't start or fails. It runs the same assignment, in the same folder, with the same permissions.</p>
    <div><label class="voice-field">Use<select name="backup" aria-describedby="agent-backup-note">${[['', 'Default'], ['custom', 'Choose a model'], ['off', 'Off']]
      .map(([key, label]) => agentOption(key, label, p.backup || '')).join('')}</select></label>
    <p class="specialist-note" id="agent-backup-note" data-backup-note role="status" aria-live="polite"></p></div>
    <label class="voice-field"${off}>Engine<select name="backupEngine"${disabled}>${choices.map(([key, label]) => agentOption(key, label, engine)).join('')}</select></label>
    <label class="voice-field"${off}>Model<select name="backupModel"${disabled}>${agentOption('', 'Newest', p.backupModel)}${p.backupModel ? agentOption(p.backupModel, p.backupModel, p.backupModel) : ''}</select></label>
    <label class="voice-field"${off}>Reasoning<select name="backupEffort"${disabled}>${agentOption('', 'Same as the agent', p.backupEffort)}${p.backupEffort ? agentOption(p.backupEffort, EFFORT_NAMES[p.backupEffort] || p.backupEffort, p.backupEffort) : ''}</select></label>
    <p class="specialist-note" data-backup-access hidden>The backup also runs with Full access.</p>
  </fieldset>`;
}
function profileFields(p, { engines, defaultEngine, backupOn }) {
  const settings = [
    ['', `Pocket default (${ENGINE_LABELS[defaultEngine] || 'Claude'})`],
    ...engines.map(engine => [engine, engine === 'claude' ? 'Claude Code' : ENGINE_LABELS[engine] || engine]),
  ];
  if (p.engine && !engines.includes(p.engine)) settings.push([p.engine, (ENGINE_LABELS[p.engine] || p.engine) + ' (unavailable)']);
  return `<div class="specialist-fields">
    <label class="voice-field">Name<input name="name" required maxlength="40" value="${esc(p.name || '')}"></label>
    <label class="voice-field">Avatar (emoji or initials)<input name="avatar" maxlength="16" value="${esc(p.avatar || '')}"></label>
  </div>
  <label class="voice-field">Role<input name="duty" required maxlength="300" value="${esc(p.duty || '')}"></label>
  <label class="voice-field">Standing instructions<textarea name="instructions" rows="4" maxlength="20000"${p.id === samId ? '' : ' required'}>${esc(p.instructions || '')}</textarea></label>
  <details class="specialist-details"><summary>Avatar photo</summary>
    <label class="voice-field">Upload an image<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label>
    ${p.avatarImage ? '<label class="specialist-checkbox"><input type="checkbox" name="resetPhoto"> Remove current photo</label>' : ''}
  </details>
  <fieldset class="specialist-fields"><legend>Run settings</legend>
    <label class="voice-field">Engine<select name="engine">${settings.map(([key, label]) => agentOption(key, label, p.engine || '')).join('')}</select></label>
    <label class="voice-field">Model<select name="model">${agentOption('', 'Engine default', p.model)}${p.model ? agentOption(p.model, p.model, p.model) : ''}</select></label>
    <label class="voice-field">Reasoning<select name="effort">${agentOption('', 'Engine default', p.effort)}${p.effort ? agentOption(p.effort, EFFORT_NAMES[p.effort] || p.effort, p.effort) : ''}</select></label>
    ${agentPermissions(p.approvalMode, null, 'Pocket default')}
  </fieldset>${backupOn ? backupFields(p, { engines, defaultEngine }) : ''}`;
}
function bindAgentModel(form, roster) {
  bindModelSelects(form, form.elements, { engineForForm: () => form.elements.engine.value || roster.defaultEngine || 'claude' });
}
// Fills a Model and a Reasoning select for the engine beside them; the agent's own and its backup's.
function bindModelSelects(form, { engine, model, effort }, { engineForForm, modelFirst = () => 'Engine default', effortFirst = 'Engine default', unlisted = id => id,
  emptyModel = provider => providerDefaults[provider].model }) {
  const reasoning = () => {
    const provider = engineForForm();
    const current = effort.value;
    const levels = provider === 'acp'
      ? acpEfforts.get(model.value || emptyModel(provider)) || []
      : provider === 'codex'
        ? codexEfforts.get(model.value || emptyModel(provider)) || EFFORTS.map(([key]) => key)
        : provider === 'antigravity'
          ? agyEfforts.get(model.value || emptyModel(provider)) || []
          : EFFORTS.slice(Math.max(0, EFFORTS.findIndex(([key]) => key === providerDefaults.claude.maxEffort))).map(([key]) => key);
    const choices = [...new Set([...levels, ...(current ? [current] : [])])];
    effort.innerHTML = agentOption('', effortFirst, current) +
      choices.map(key => agentOption(key, EFFORT_NAMES[key] || key, current)).join('');
  };
  const update = async () => {
    const provider = engineForForm();
    await loadModelsFor(provider);
    if (!form.isConnected || provider !== engineForForm()) return;
    const current = model.value;
    const catalog = modelsOf(provider).filter(([key]) => key !== 'default');
    if (current && !catalog.some(([key]) => key === current)) catalog.push([current, unlisted(current)]);
    model.innerHTML = agentOption('', modelFirst(provider), current) +
      catalog.map(([key, label]) => agentOption(key, label, current)).join('');
    reasoning();
  };
  engine.onchange = () => { model.value = ''; effort.value = ''; update(); };
  model.onchange = () => { effort.value = ''; reasoning(); };
  update();
  return update;
}
function bindAgentBackup(form, p, roster) {
  const { backup: use, backupEngine, backupModel, backupEffort, engine, model, effort, approvalMode } = form.elements;
  if (!use) return;
  const note = form.querySelector('[data-backup-note]'), access = form.querySelector('[data-backup-access]');
  const details = [backupEngine, backupModel, backupEffort];
  let standard = p.id && !p.backup ? p.backupResolved : null, asked = 0, chosen = Boolean(p.backupEngine), spoken = '';
  const refill = bindModelSelects(form, { engine: backupEngine, model: backupModel, effort: backupEffort }, {
    engineForForm: () => backupEngine.value,
    modelFirst: provider => provider === 'acp' ? 'Choose a model' : 'Newest',
    effortFirst: 'Same as the agent',
    emptyModel: provider => provider === 'codex' ? roster.backupNewestCodex : null, // "Newest", not Codex's own default
    // A replaced version still runs, as its successor; anything else that left the list doesn't. Without a list nothing is known.
    unlisted: id => {
      const runs = id === p.backupModel && p.backupResolved;
      if (runs?.model && runs.model !== id) return `${id} (runs as ${runs.label})`;
      return id + (modelsOf(backupEngine.value).some(([key]) => key !== 'default') ? ' (unavailable)' : '');
    },
  });
  const paint = () => {
    const custom = use.value === 'custom', none = !use.value && standard?.none;
    use.options[0].textContent = 'Default' + (standard ? ` (${standard.none ? 'none' : backupWords(standard)})` : '');
    for (const field of details) {
      field.disabled = !custom;
      field.closest('label').hidden = !custom;
    }
    backupModel.required = backupEngine.value === 'acp';
    // Default's new words are in an option, which a screen reader does not read when they change: this live line says them.
    const words = use.value === 'off' ? "If a run fails, Pocket tells you and doesn't try another model." : none ? `No backup: ${none}.` : '';
    const heard = use.value ? '' : spoken;
    if (note.textContent !== words + heard) {
      note.textContent = words;
      if (heard) note.insertAdjacentHTML('beforeend', `<span class="vh">${esc(heard)}</span>`);
    }
    access.hidden = use.value === 'off' || Boolean(none) || nextApprovalMode({ approvalMode: approvalMode.value }) !== 'full';
  };
  // What Default means depends on the engine, model and reasoning chosen above.
  const preview = async changed => {
    const at = ++asked;
    const answer = await specialistPost('/specialists/backup-preview', { engine: engine.value, model: model.value, effort: effort.value }).catch(() => null);
    if (!form.isConnected || at !== asked) return;
    standard = answer?.backupResolved;
    spoken = changed && standard && !standard.none ? `Default backup: ${backupWords(standard)}.` : '';
    paint();
  };
  form.addEventListener('change', ({ target }) => {
    if (target === backupEngine) chosen = true;
    if (target === use && use.value === 'custom' && !chosen) {
      chosen = true;
      const main = engine.value || roster.defaultEngine;
      const other = [...backupEngine.options].find(option => option.value !== main);
      if (other && other.value !== backupEngine.value) { backupEngine.value = other.value; refill(); }
    }
    if ([engine, model, effort].includes(target)) preview(true);
    paint();
  });
  paint();
  preview();
}
// Settings → Unattended work, under the feature's switch: whose agents have no default backup, because the other engine is missing.
async function paintAgentBackupNote(section) {
  if (!section) return;
  const { backupDefaults } = await loadSpecialistRoster().catch(() => ({}));
  if (!section.isConnected || !backupDefaults || section.querySelector('[data-backup-engines]')) return;
  const { claude, codex } = backupDefaults;
  if (claude && codex) return;
  const words = claude ? 'Claude Code is not available here, so Codex agents have no default backup.'
    : codex ? 'Codex is not available here, so Claude Code agents have no default backup.'
      : 'Claude Code and Codex are not available here, so agents have no default backup.';
  section.querySelector('.automation-row').insertAdjacentHTML('beforeend',
    `<p class="title-note" data-backup-engines>${words}</p>`);
}
async function profileValues({ photo, resetPhoto, ...values }) {
  const avatarImage = resetPhoto ? null : await agentPhoto(photo);
  if (avatarImage || resetPhoto) values.avatarImage = avatarImage;
  if (!values.avatar.trim()) values.avatar = values.name.trim().split(/\s+/).slice(0, 2)
    .map(word => Array.from(word)[0]).join('').toLocaleUpperCase();
  return values;
}
function createSpecialist(roster, trigger) {
  const { element, close } = agentSheet('Create agent', `<form class="specialist-form">${profileFields({}, roster)}
    ${agentFormActions('Create agent', true)}</form>`, trigger);
  const form = element.querySelector('form');
  form.querySelector('[data-agent-cancel]').onclick = close;
  bindAgentModel(form, roster);
  bindAgentBackup(form, {}, roster);
  bindAgentForm(form, async values => {
    const { id, profile } = await specialistPost('/specialists', await profileValues(values));
    clearSpecialistRoster();
    if (!element.isConnected) return;
    close();
    location.hash = agentHref(id || profile.id);
  });
}
// Both entry points use a real destination link. A narrow screen, a solo window or
// a full split keeps the source intact by using the link's native new-tab action.
function agentLaunchLink(p, source, content, attributes, view = 'dashboard') {
  const href = '/?solo=1' + agentHref(p.id, view, source);
  return `<a ${attributes} href="${esc(href)}" target="_blank" rel="noopener">${content}</a>`;
}
function bindAgentLaunches(root, close) {
  for (const link of root.querySelectorAll('[data-open-agent]')) {
    link.onclick = event => {
      if (!plainClick(event)) return;
      if (readLocal('pc-agents-open', 'beside') === 'beside' && showAgentBeside(link)) event.preventDefault();
      close?.();
    };
  }
}
function showAgentBeside(link) {
  if (SOLO || (PANE && !window.frameElement?.closest('#panes'))) return false;
  const host = PANE ? parent : window;
  const id = link.dataset.openAgent;
  const wantsChat = new URLSearchParams(link.hash.split('?')[1]).get('view') === 'chat';
  const panes = host.document.querySelectorAll('#panes .split-pane');
  for (const pane of panes) {
    const frame = pane.querySelector('iframe');
    if (pane.hidden || !frame) continue;
    const openHash = frame.contentWindow.location.hash;
    const sameAgentChat = wantsChat && openHash.startsWith('#/chat/') &&
      frame.contentDocument?.querySelector('.chatcol')?.dataset.agentId === id;
    if (openHash === link.hash || sameAgentChat) {
      frame.focus();
      return true;
    }
  }
  if (panes.length >= SPLIT_MAX_PANES || !host.splitHasRoom()) return false;
  const target = link.hash.slice(2);
  if (PANE) paneSay('beside', { id: target });
  else openBeside(target);
  return true;
}
function agentRosterRow(p, selected = '', source = null) {
  const active = Number(p.activeRuns) || 0;
  const activeLabel = active === 1 ? '1 active run' : `${active} active runs`;
  const content = agentAvatar(p) + `<span class="specialist-row-body"><strong>${esc(p.name)}</strong><span class="specialist-note">${esc(p.duty)}</span>${active ? `<span class="specialist-active"><span class="ember" aria-hidden="true"></span>${esc(activeLabel)}</span>` : ''}</span>${active ? `<span class="badge specialist-run-badge" aria-hidden="true">${active}</span>` : ''}`;
  return `<li class="agent-launch-row${active ? ' agent-active' : ''}">${agentLaunchLink(p, source, content, `class="specialist-row" data-open-agent="${esc(p.id)}"${p.id === selected ? ' aria-current="page"' : ''}`)}
    ${agentLaunchLink(p, source, IC.external, `class="icon" aria-label="Open ${esc(p.name)} in a new browser tab" title="Open in a new browser tab"`)}</li>`;
}
function paintRailAgentsFromRoster(rail, roster) {
  const agents = roster.agents.filter(p => !p.archived || (Number(p.activeRuns) || 0) > 0);
  const selected = rail.closest('.split')?.querySelector('.chatcol')?.dataset.agentId;
  const html = `<div class="rail-projects rail-agents"><div class="rail-project-actions">
    <a class="chip" href="#/agents">All agents</a>
    ${roster.createBlocked ? '' : '<button class="chip" type="button" data-rail-create>Create agent</button>'}</div>
    ${agents.length ? '<ul class="specialist-list">' + agents.map(p => agentRosterRow(p, selected, chatId)).join('') + '</ul>' : '<p class="sheet-help">No active agents.</p>'}</div>`;
  if (rail.agentHTML === html && rail.querySelector('.rail-agents .rail-project-actions')) return;
  const focused = document.activeElement;
  const focusAgent = rail.contains(focused) ? focused.closest('[data-open-agent]')?.dataset.openAgent : null;
  const focusCreate = rail.contains(focused) && focused.matches('[data-rail-create]');
  rail.agentHTML = html;
  rail.innerHTML = html;
  bindAgentLaunches(rail);
  const create = rail.querySelector('[data-rail-create]');
  if (create) create.onclick = () => createSpecialist(roster, create);
  if (focusAgent) rail.querySelector(`[data-open-agent="${CSS.escape(focusAgent)}"]`)?.focus({ preventScroll: true });
  else if (focusCreate) create?.focus({ preventScroll: true });
}
async function paintRailAgents(rail, fresh = false) {
  const current = () => rail.isConnected && railView() === 'agents';
  if (!rail.querySelector('.rail-agents')) {
    if (rosterSnapshot?.agents) paintRailAgentsFromRoster(rail, rosterSnapshot);
    else rail.innerHTML = '<div class="rail-projects rail-agents"><p role="status">Loading agents…</p></div>';
  }
  try {
    const roster = await loadSpecialistRoster(fresh || Date.now() - rosterAt >= 2000);
    if (!current()) return;
    paintAgentBadge(roster.activeRuns);
    paintRailAgentsFromRoster(rail, roster);
  } catch {
    if (!current()) return;
    rail.innerHTML = '<p class="sheet-help">Could not load agents.</p><button class="chip" type="button">Try again</button>';
    rail.querySelector('button').onclick = () => paintRailAgents(rail, true);
  }
}
function agentMenuLinks(p, thread = null, source = null) {
  const active = Number(p.activeRuns) || 0;
  const links = [['dashboard', 'Dashboard', IC.list], ['chat', 'Open chat', IC.chat], ...(!p.archived ? [['new', 'New conversation', IC.plus]] : []),
    ['assignments', 'Assignments', IC.list], ['history', 'History', IC.hourglass], ['settings', 'Agent settings', IC.cog]];
  const tab = `<a class="opt" href="/?solo=1${esc(thread ? tabHref(thread) : agentHref(p.id, 'dashboard', source))}" target="_blank" rel="noopener">${IC.external}<span>Open in a new browser tab</span></a>`;
  return optGroup(esc(p.name), [tab, ...links.map(([view, label, icon]) =>
    `<a class="opt" href="${agentHref(p.id, view, source)}">${icon}<span>${label}${view === 'assignments' && active ? `<span class="sub">${active === 1 ? '1 active run' : active + ' active runs'}</span>` : ''}</span>${view === 'assignments' && active ? `<span class="badge specialist-run-badge" aria-hidden="true">${active}</span>` : ''}</a>`)]);
}
function paintAgentsRoster(main, roster) {
  const active = roster.agents.filter(p => !p.archived);
  const archived = roster.agents.filter(p => p.archived);
  const archivedOpen = main.querySelector('details.specialist-details')?.open;
  const html = `<div class="specialist-head"><h2>Agent roster</h2>
    ${roster.createBlocked ? '' : `<button class="chip primary" type="button" data-create-agent>${IC.plus}Create agent</button>`}</div>
    ${roster.createBlocked ? `<p class="specialist-note specialist-notice">${esc(roster.createBlocked)}</p>` : ''}
    ${active.length ? `<ul class="specialist-list">${active.map(p => agentRosterRow(p)).join('')}</ul>` : !roster.createBlocked ? '<p class="specialist-note">Create an agent to give it a standing job and its own conversations.</p>' : ''}
    ${archived.length ? `<details class="specialist-details"${archivedOpen ? ' open' : ''}><summary>Archived agents (${archived.length})</summary>
      <ul class="specialist-list">${archived.map(p => agentRosterRow(p)).join('')}</ul></details>` : ''}`;
  if (main.agentRosterHTML === html) return;
  const focused = document.activeElement;
  const focusAgent = main.contains(focused) ? focused.closest('[data-open-agent]')?.dataset.openAgent : null;
  const focusCreate = main.contains(focused) && focused.matches('[data-create-agent]');
  main.agentRosterHTML = html;
  main.innerHTML = html;
  bindAgentLaunches(main);
  const create = main.querySelector('[data-create-agent]');
  if (create) create.onclick = event => createSpecialist(roster, event.currentTarget);
  if (focusAgent) main.querySelector(`[data-open-agent="${CSS.escape(focusAgent)}"]`)?.focus({ preventScroll: true });
  else if (focusCreate) create?.focus({ preventScroll: true });
}
function paintAgentSettings(main, p, roster) {
  main.innerHTML = `<form class="specialist-form">${profileFields(p, roster)}${agentFormActions('Save settings')}</form>
    <div class="specialist-lifecycle"><button class="chip" type="button" data-archive-agent>${p.archived ? 'Restore agent' : 'Archive agent'}</button>
      <p class="specialist-note">${p.archived ? 'After restoring, resume any assignments you want to run again.' : 'Archiving pauses assignments and keeps conversations and run history.'}</p></div>`;
  const form = main.querySelector('form');
  const original = new FormData(form);
  bindAgentModel(form, roster);
  bindAgentBackup(form, p, roster);
  bindAgentForm(form, async values => {
    const patch = await profileValues(values);
    for (const field of Object.keys(patch)) {
      if (original.has(field) && values[field] === original.get(field)) delete patch[field];
    }
    const { profile } = await agentPost(p.id, '/profile', patch);
    clearSpecialistRoster();
    if (form.isConnected) {
      paintAgentIdentity(main.closest('#specialists-main'), profile);
      paintAgentSettings(main, profile, roster);
      if (railView() === 'agents') paintRail();
      main.querySelector('[type=submit]').focus({ preventScroll: true });
      toast('Settings saved');
    }
  });
  main.querySelector('[data-archive-agent]').onclick = async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await agentPost(p.id, '/profile', { archived: !p.archived });
      clearSpecialistRoster();
      if (button.isConnected) {
        await renderSpecialists(p.id, 'settings');
        document.querySelector('[data-archive-agent]')?.focus();
      }
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
  };
}
function paintAgentIdentity(main, p) {
  const header = main.closest('.chatcol').querySelector('.specialist-bar');
  header.querySelector('[data-agent-name]').innerHTML = `${agentAvatar(p)}<span>${esc(p.name)}</span>`;
  const menu = header.querySelector('[data-agent-more]');
  menu.setAttribute('aria-label', p.name + ' options');
  menu.onclick = () => {
    const { element, close } = agentSheet(p.name + ' options', agentMenuLinks(p, null, main.dataset.source), menu);
    element.querySelectorAll('a').forEach(link => link.onclick = e => { if (plainClick(e)) close(); });
  };
  const tab = agentHref(p.id, main.dataset.view, main.dataset.source).slice(2);
  if (PANE) paneSay('route', { id: tab, title: p.name });
  else if (SOLO) document.title = p.name + ' · ' + appName();
  else rememberOpenView('agents/' + p.id, p.name);
}
function paintAgentDetail(main, data, roster, view) {
  const { profile } = data;
  const chat = view === 'chat' || view === 'new';
  main.classList.toggle('agent-chat-start', chat);
  main.innerHTML = chat ? `<div class="agent-intro">${agentAvatar(profile)}<h2>${esc(profile.name)}</h2>
    <p class="specialist-note">${esc(profile.duty)}</p></div>` : `<h2>${agentSections[view]}</h2><div data-agent-body></div>`;
  paintAgentIdentity(main, profile);
  const body = main.querySelector('[data-agent-body]');
  if (view === 'settings') return paintAgentSettings(body, profile, roster);
  if (chat) {
    if (profile.archived) {
      main.insertAdjacentHTML('beforeend', `<p class="specialist-note">Archived · <a href="${agentHref(profile.id, 'history')}">View history</a></p>`);
      return;
    }
    const source = main.dataset.source;
    const draftKey = agentDraftKey(profile.id, source);
    const section = document.createElement('section');
    section.className = 'composerwrap agent-first';
    section.setAttribute('aria-label', 'Message composer');
    section.innerHTML = `<form class="composer"><textarea name="question" rows="2" maxlength="10000" required aria-label="Message ${esc(profile.name)}" placeholder="Message ${esc(profile.name)}"></textarea>
      <div class="agent-send-tools"><details class="specialist-details"><summary>Permissions</summary>${agentWorkPermissions(profile, source)}</details>
      <button class="send" type="submit" aria-label="Send">${IC.up}</button></div><p class="specialist-error" role="alert"></p></form>`;
    main.after(section);
    const form = section.querySelector('form'), input = form.elements.question;
    input.onkeydown = e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !e.repeat && !matchMedia('(pointer: coarse)').matches) {
        e.preventDefault();
        form.requestSubmit();
      }
    };
    bindAgentChat(form, profile, result => openAgentThread(profile.id, result.id), source, draftKey);
    return;
  }
  if (view === 'dashboard' || view === 'assignments') {
    const canAssign = agentCanRun(profile, roster);
    body.innerHTML = `<div class="specialist-actions specialist-manage">
      ${view === 'dashboard' && !profile.archived ? `<a class="chip" href="${esc(agentHref(profile.id, 'chat', main.dataset.source))}">${IC.chat}Open chat</a>` : ''}
      ${canAssign && !profile.archived ? '<button class="chip primary" type="button" data-agent-assign>Assign work</button>' : ''}
      ${view === 'assignments' && Automation.on() ? '<button class="chip" type="button" data-agent-unattended>Unattended work</button>' : ''}
      </div>${!profile.archived && !canAssign ? '<p class="specialist-note">Choose an engine in Settings that supports background work to add assignments.</p>' : ''}`;
    const assign = body.querySelector('[data-agent-assign]');
    if (assign) assign.onclick = () => openAgentAssignment({ agent: profile.id }, null, assign).catch(error => toast(error.message));
    const unattended = body.querySelector('[data-agent-unattended]');
    if (unattended) unattended.onclick = Automation.moreMenu;
  }
  const rows = document.createElement('div');
  rows.dataset.agentRows = view;
  rows.agentRoster = roster;
  body.append(rows);
  paintAgentRows(rows, data, view);
  if (view === 'assignments') bindAgentAssignments(rows, profile);
  const engine = profile.engine || roster.defaultEngine;
  if (view === 'dashboard' && roster.engines.includes(engine) && (!profile.model || profile.model === 'default' || !profile.effort)) {
    loadModelsFor(engine).then(() => {
      if (rows.isConnected) paintAgentRows(rows, rows.agentData, view);
    });
  }
}
function openAgentThread(agent, id) {
  if (!PANE && !SOLO) forgetOpenSession('agents/' + agent);
  location.replace(tabHref(id));
}
function agentDraftKey(id, source) {
  const first = 'agent-first/' + id;
  const panel = 'agent-panel/' + id + '/' + (source || 'workspace');
  if (loadDraft(panel)) return panel;
  if (loadDraft(first)) return first;
  return source ? panel : first;
}
async function renderSpecialists(id = '', view = 'dashboard', { proposal = false, source = null } = {}) {
  const back = id ? agentsHome : '#/';
  const paneButtons = PANE ? `<button class="icon" id="pane-main" aria-label="Make this the main view">${IC.swap}</button>` : '';
  const paneClose = PANE ? `<button class="icon" id="pane-close" aria-label="Close this pane">${IC.x}</button>` : '';
  const column = `<header class="bar specialist-bar">${paneButtons}<a class="icon" href="${back}" aria-label="${id ? 'Back to agent roster' : 'Back to conversations'}">${IC.back}</a>${id ? `<h1 class="specialist-identity" data-agent-name>Agent</h1><button class="icon" type="button" data-agent-more aria-label="Agent options" aria-haspopup="dialog">${IC.more}</button>` : '<h1>Agents</h1>'}${paneClose}</header>
    <main class="scroll specialists-view" id="specialists-main" tabindex="-1"><p class="specialist-note" role="status">Loading agents…</p></main>`;
  app.innerHTML = withShell(column);
  wireShell();
  const main = $('#specialists-main');
  const viewId = id ? 'agents/' + id : 'agents';
  if (PANE) {
    $('#pane-main').onclick = () => paneSay('main', { view: viewId });
    $('#pane-close').onclick = () => paneSay('close');
  }
  main.dataset.source = linkedAgentId(source) || '';
  main.dataset.view = view;
  main.dataset.agentId = id;
  main.closest('.chatcol').dataset.agentId = id;
  try {
    const [roster, detail] = await Promise.all([
      loadSpecialistRoster(!id),
      id ? loadAgent(id) : null,
    ]);
    if (!main.isConnected) return;
    paintAgentBadge(roster.activeRuns);
    if (detail && view === 'chat' && !proposal && !detail.profile.archived && detail.chats.length && !loadDraft(agentDraftKey(id, source))) {
      openAgentThread(id, detail.chats[0].id);
      return;
    }
    if (detail) paintAgentDetail(main, detail, roster, view);
    else {
      paintAgentsRoster(main, roster);
      if (PANE) paneSay('route', { id: 'agents', title: 'Agents' });
      else if (SOLO) document.title = 'Agents · ' + appName();
      else rememberOpenView('agents', 'Agents');
    }
  } catch (error) {
    main.innerHTML = '<p class="specialist-error" role="alert"></p><button class="chip" type="button">Try again</button>';
    main.querySelector('p').textContent = error.message;
    main.querySelector('button').onclick = () => renderSpecialists(id, view, { proposal, source });
  }
  if (main.isConnected && document.activeElement === document.body) main.focus({ preventScroll: true });
  return main;
}

const agentLoads = new Map();
function loadAgent(id) {
  if (!agentLoads.has(id)) agentLoads.set(id, api(agentPath(id)).finally(() => agentLoads.delete(id)));
  return agentLoads.get(id);
}
const linkedAgentId = id => /^[\w:-]{1,100}$/.test(id || '') ? id : null;
const agentCanRun = (profile, roster) => {
  const engine = profile.engine || roster.defaultEngine;
  return roster.engines.includes(engine) && engineHas(engine, 'unattended');
};
function agentWorkPermissions(profile, source) {
  const selected = source ? nextApprovalMode(getPrefs(source)) : '';
  return agentPermissions(selected, profile.approvalMode, 'Agent setting');
}
function bindAgentChat(form, profile, open, source, draftKey) {
  if (!form) return;
  const input = form.elements.question;
  input.value = loadDraft(draftKey);
  input.oninput = () => saveDraft(draftKey, input.value);
  let clientMessageId, lastBody;
  bindAgentForm(form, async values => {
    const body = { text: values.question, approvalMode: values.approvalMode, source: linkedAgentId(source) };
    const serialized = JSON.stringify(body);
    if (serialized !== lastBody) {
      clientMessageId = crypto.randomUUID();
      lastBody = serialized;
    }
    const result = await agentPost(profile.id, '/chat', { ...body, clientMessageId });
    try {
      setPrefs(result.id, { ...getPrefs(result.id), approvalMode: result.approvalMode, approvalModeSource: 'user' });
    } catch { /* The server accepted the message even if this browser cannot save its settings. */ }
    if (loadDraft(draftKey) === body.text) saveDraft(draftKey, '');
    if (form.isConnected) open(result);
  });
}
async function openAgentPicker(source, trigger = document.activeElement) {
  const hash = location.hash, currentSheet = closeCurrentSheet;
  const roster = await loadSpecialistRoster(true);
  if (hash !== location.hash || currentSheet !== closeCurrentSheet) return;
  const active = roster.agents.filter(profile => !profile.archived);
  const body = active.length
    ? active.map(p => agentLaunchLink(p, source, agentAvatar(p) + `<span>${esc(p.name)}<span class="sub">${esc(p.duty)}</span></span>`,
        `class="opt" data-open-agent="${esc(p.id)}"`, 'chat')).join('')
    : '<p class="sheet-help">Create or restore an agent to start a conversation.</p><a class="opt" href="#/agents">Open Agents</a>';
  const { element, close } = agentSheet('Ask an agent', body, trigger);
  bindAgentLaunches(element, close);
}

const agentInboxKinds = { alert: 'Alert', digest: 'Digest', lookahead: 'Look-ahead' };
// 1.131: when an assignment runs. Times first, then the things that can start it.
const agentRepeats = { now: 'Run now', once: 'Once', schedule: 'On a repeating schedule', email: 'When an email arrives',
  inbox: 'When Inbox Watch sends an entry', after: 'When another assignment finishes', webhook: 'When a program calls its webhook' };
const agentDays = [[1, 'M', 'Monday'], [2, 'T', 'Tuesday'], [3, 'W', 'Wednesday'], [4, 'T', 'Thursday'], [5, 'F', 'Friday'], [6, 'S', 'Saturday'], [0, 'S', 'Sunday']];
const agentWeekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const agentPatterns = { times: 'At set times on chosen days', interval: 'Every few minutes, hours, days or weeks', monthly: 'Monthly', cron: 'Custom rule (cron)' };
const agentUnits = { minute: 'Minutes', hour: 'Hours', day: 'Days', week: 'Weeks' };
const agentOutcomes = { done: 'When it finishes', failed: 'When it fails', any: 'Either way' };
const agentLocalZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
function agentWallTime(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const { year, month, day, hour, minute } = Object.fromEntries(fmt.formatToParts(date).map(part => [part.type, part.value]));
  return year + '-' + month + '-' + day + 'T' + hour + ':' + minute;
}
function agentTimeFields(draft) {
  const timeZone = draft.timeZone || agentLocalZone();
  const zones = new Set([timeZone, agentLocalZone(), 'UTC', ...(Intl.supportedValuesOf?.('timeZone') || [])]);
  let next;
  try {
    const local = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d{1,3})?)?$/.exec(draft.next || '');
    if (local) next = local[1] + 'T' + local[2];
    else next = agentWallTime(draft.next && Date.parse(draft.next) > Date.now() ? new Date(draft.next) : new Date(Date.now() + 86400000), timeZone);
  } catch { next = ''; }
  return `<div class="specialist-fields">
    <label class="voice-field"><span data-start-label>First run</span><input type="datetime-local" name="next" required value="${esc(next)}"></label>
    <label class="voice-field">Time zone<select name="timeZone">${[...zones].map(zone => agentOption(zone, zone, timeZone)).join('')}</select></label>
  </div>`;
}
// The weekday chips of Inbox Watch's schedule (1.70): 44px, clay when pressed.
function agentDayChips(selected, label) {
  return `<div class="watch-days" role="group" aria-label="${esc(label)}">${agentDays.map(([day, letter, name]) =>
    `<button type="button" class="chip" data-day="${day}" aria-pressed="${selected.includes(day)}" aria-label="${name}">${letter}</button>`).join('')}</div>`;
}
const agentTimeRow = time => `<div class="agent-time"><label class="voice-field">At<input type="time" data-time required value="${esc(time)}"></label>
  <button type="button" class="chip" data-remove-time aria-label="Remove ${esc(time || 'this time')}">Remove</button></div>`;
function agentTimeList(times) {
  return `<div class="agent-times" data-times>${times.map(agentTimeRow).join('')}</div>
    <button type="button" class="chip agent-add-time" data-add-time>Add a time</button>`;
}
const hm = (h, m) => String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
function agentExpandDays(text) {
  if (text === '*') return [0, 1, 2, 3, 4, 5, 6];
  const out = new Set();
  for (const part of text.split(',')) {
    const [a, b] = part.split('-').map(Number);
    for (let d = a; d <= (b ?? a); d++) out.add(d % 7);
  }
  return [...out];
}
// A stored schedule (or a proposal's cron/every fields) back into the form's simpler patterns where it fits one.
function agentScheduleDraft(draft) {
  const schedule = draft.schedule || {};
  const cron = schedule.cron || (draft.cron ? String(draft.cron).split(/;|\n/).map(l => l.trim().replace(/\s+/g, ' ')).filter(Boolean) : null);
  const base = { pattern: 'times', times: ['09:00'], days: [0, 1, 2, 3, 4, 5, 6], every: 1, unit: 'hour', from: '', to: '',
    monthMode: 'dates', dates: '1', lastDay: false, nth: '1', weekday: '1', cronText: '', until: '' };
  const untilValue = schedule.until || draft.until;
  if (untilValue) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(untilValue)) base.until = untilValue;
    else try { base.until = agentWallTime(new Date(untilValue), draft.timeZone || agentLocalZone()).slice(0, 10); } catch {}
  }
  const every = schedule.every || draft.every;
  if (every) {
    const days = schedule.days || (draft.days ? String(draft.days).split(',').map(Number) : null);
    return { ...base, pattern: 'interval', every: Number(every), unit: schedule.unit || draft.unit || 'hour',
      from: schedule.window?.from || draft.hoursFrom || '', to: schedule.window?.to || draft.hoursTo || '', days: days?.length ? days : base.days };
  }
  if (!cron?.length) return base;
  const parts = cron.map(line => line.split(' '));
  const timesOf = () => parts.map(([m, h]) => hm(h, m));
  const same = index => parts.every(p => p[index] === parts[0][index]);
  const simple = parts.every(p => /^\d{1,2}$/.test(p[0]) && /^\d{1,2}$/.test(p[1]) && p[3] === '*');
  if (simple && same(2) && same(4)) {
    const [, , dom, , dow] = parts[0];
    if (dom === '*' && /^(\*|[0-7](-[0-7])?(,[0-7](-[0-7])?)*)$/.test(dow)) return { ...base, pattern: 'times', times: timesOf(), days: agentExpandDays(dow) };
    if (dow === '*' && /^((\d{1,2}|L)(,(\d{1,2}|L))*)$/.test(dom)) {
      const list = dom.split(',');
      return { ...base, pattern: 'monthly', monthMode: 'dates', times: timesOf(), lastDay: list.includes('L'), dates: list.filter(d => d !== 'L').join(', ') };
    }
    const nth = /^([0-6])(#([1-5])|L)$/.exec(dow);
    if (dom === '*' && nth) return { ...base, pattern: 'monthly', monthMode: 'nth', times: timesOf(), weekday: nth[1], nth: nth[3] || 'L' };
  }
  return { ...base, pattern: 'cron', cronText: cron.join('\n') };
}
function agentScheduleFieldset(draft) {
  const d = agentScheduleDraft(draft);
  const ordinal = { 1: 'First', 2: 'Second', 3: 'Third', 4: 'Fourth', L: 'Last' };
  return `<fieldset class="specialist-schedule" aria-label="Repeating schedule" data-agent-recur>
    <label class="voice-field">Repeats<select name="pattern">${Object.entries(agentPatterns).map(([key, label]) => agentOption(key, label, d.pattern)).join('')}</select></label>
    <div class="specialist-schedule" data-pattern="times">
      ${agentTimeList(d.pattern === 'times' ? d.times : ['09:00'])}
      ${agentDayChips(d.pattern === 'times' ? d.days : [0, 1, 2, 3, 4, 5, 6], 'On these days')}
    </div>
    <div class="specialist-schedule" data-pattern="interval">
      <div class="specialist-fields">
        <label class="voice-field">Every<input type="number" name="every" min="1" max="100000" step="1" inputmode="numeric" value="${esc(String(d.every))}"></label>
        <label class="voice-field">Unit<select name="unit">${Object.entries(agentUnits).map(([key, label]) => agentOption(key, label, d.unit)).join('')}</select></label>
      </div>
      <div class="specialist-schedule" data-interval-window>
        <div class="specialist-fields">
          <label class="voice-field">Only from<input type="time" name="from" value="${esc(d.from)}"></label>
          <label class="voice-field">Until<input type="time" name="to" value="${esc(d.to)}"></label>
        </div>
        ${agentDayChips(d.pattern === 'interval' ? d.days : [0, 1, 2, 3, 4, 5, 6], 'On these days')}
        <p class="specialist-note">Leave the hours empty to run around the clock.</p>
      </div>
    </div>
    <div class="specialist-schedule" data-pattern="monthly">
      <label class="voice-field">On<select name="monthMode">${agentOption('dates', 'Dates of the month', d.monthMode)}${agentOption('nth', 'A weekday of the month', d.monthMode)}</select></label>
      <div class="specialist-schedule" data-month="dates">
        <label class="voice-field">Dates<input name="dates" inputmode="numeric" placeholder="1, 15" value="${esc(d.dates)}"></label>
        <label class="specialist-checkbox"><input type="checkbox" name="lastDay"${d.lastDay ? ' checked' : ''}>And the last day of the month</label>
      </div>
      <div class="specialist-fields" data-month="nth">
        <label class="voice-field">Which<select name="nth">${Object.entries(ordinal).map(([key, label]) => agentOption(key, label, d.nth)).join('')}</select></label>
        <label class="voice-field">Weekday<select name="weekday">${agentWeekdays.map((name, i) => agentOption(String(i), name, d.weekday)).join('')}</select></label>
      </div>
      ${agentTimeList(d.pattern === 'monthly' ? d.times : ['09:00'])}
    </div>
    <div class="specialist-schedule" data-pattern="cron">
      <label class="voice-field">Rules<textarea name="cronText" rows="3" spellcheck="false" autocapitalize="off" placeholder="0 8 * * 1-5">${esc(d.cronText)}</textarea></label>
      <p class="specialist-note">One rule per line: minute, hour, day of the month, month, weekday. Use L for the last day, 5L for the last Friday, 2#1 for the first Tuesday.</p>
    </div>
    <label class="voice-field">Ends<input type="date" name="until" value="${esc(d.until)}" data-original="${esc(draft.schedule?.until || draft.until || '')}"></label>
    <p class="specialist-note">Leave Ends empty to keep repeating.${draft.schedule?.until ? ' Current cutoff: ' + esc(agentWhen(draft.schedule.until, draft.timeZone)) + ' (' + esc(draft.timeZone || agentLocalZone()) + ').' : ''}</p>
    <p class="specialist-note agent-preview" data-agent-preview role="status" aria-live="polite"></p>
  </fieldset>`;
}
function agentTriggerFieldsets(draft, followable) {
  const mail = draft.mail || {};
  const mailValue = key => esc((mail[key] || []).join(', ') || draft['mail' + key[0].toUpperCase() + key.slice(1)] || '');
  const yes = v => v === true || v === 'yes' || v === 'on';
  const followValue = draft.afterAgent && draft.afterAssignment ? draft.afterAgent + '|' + draft.afterAssignment : '';
  return `<fieldset class="specialist-schedule" aria-label="Email rule" data-agent-email>
      <div class="specialist-fields">
        <label class="voice-field">From<input name="mailFrom" maxlength="4000" value="${mailValue('from')}" placeholder="name or address"></label>
        <label class="voice-field">Subject contains<input name="mailSubject" maxlength="4000" value="${mailValue('subject')}"></label>
        <label class="voice-field">Subject or text contains<input name="mailBody" maxlength="4000" value="${mailValue('body')}"></label>
        <label class="voice-field">Sent to<input name="mailTo" maxlength="4000" value="${mailValue('to')}"></label>
        <label class="voice-field">Gmail label<input name="mailLabel" maxlength="4000" value="${mailValue('label')}"></label>
      </div>
      <label class="specialist-checkbox"><input type="checkbox" name="mailAttachment"${yes(mail.attachment ?? draft.mailAttachment) ? ' checked' : ''}>Has an attachment</label>
      <label class="specialist-checkbox"><input type="checkbox" name="mailSent"${yes(mail.sent ?? draft.mailSent) ? ' checked' : ''}>Include mail I sent</label>
      <p class="specialist-note">Separate choices with commas. Every field you fill in must match. Inbox Watch reads the mail, so a run starts within its next check.</p>
    </fieldset>
    <fieldset class="specialist-schedule" aria-label="Inbox Watch rule" data-agent-event>
      <label class="voice-field">Inbox Watch entry<select name="eventKind">${Object.entries(agentInboxKinds)
        .map(([key, label]) => agentOption(key, label, draft.eventKind)).join('')}</select></label>
      <label class="voice-field">Words in the entry title<input name="eventMatch" required maxlength="160" value="${esc(draft.eventMatch || '')}"></label>
      <p class="specialist-note">Matches the exact phrase in the title, ignoring case.</p>
    </fieldset>
    <fieldset class="specialist-schedule" aria-label="Assignment to follow" data-agent-after>
      ${followable.length ? `<label class="voice-field">Assignment to follow<select name="follow" required>${followable.map(f =>
        agentOption(f.agentId + '|' + f.id, f.name + ' · ' + f.title, followValue)).join('')}</select></label>
      <label class="voice-field">Start<select name="afterOutcome">${Object.entries(agentOutcomes).map(([key, label]) => agentOption(key, label, draft.afterOutcome || 'done')).join('')}</select></label>
      <p class="specialist-note">The agent gets the finished run's summary and a link to its conversation.</p>`
        : '<p class="specialist-note">There is no other assignment to follow yet.</p><input type="hidden" name="follow" value="" required>'}
    </fieldset>
    <fieldset class="specialist-schedule" aria-label="Webhook" data-agent-webhook>
      ${draft.id && draft.repeat === 'webhook' ? '<p class="specialist-note">The address stays the same. To replace it, choose New webhook address on the assignment.</p>' : `<p class="specialist-note">Pocket makes a private address on this server when you save. A script, cron job or service on this server calls it to start a run, and what it sends reaches the agent as data, not instructions. You see the address once.</p>`}
    </fieldset>`;
}
function agentScheduleFields(draft, followable = []) {
  const shown = Object.entries(agentRepeats).filter(([key]) => !['inbox', 'email'].includes(key) || inboxOn() || draft.repeat === key);
  if (draft.repeat === 'daily') shown.splice(2, 0, ['daily', 'Daily (earlier setting)']);
  return `<label class="voice-field">When<select name="repeat">${shown.map(([key, label]) => agentOption(key, label, draft.repeat)).join('')}</select></label>
    <fieldset class="specialist-schedule" aria-label="Scheduled time" data-agent-time>${agentTimeFields(draft)}</fieldset>
    ${agentScheduleFieldset(draft)}
    ${agentTriggerFieldsets(draft, followable)}`;
}
// The schedule as the server reads it: cron lines, or an interval with its hours and days.
function agentScheduleValues(form) {
  const pattern = form.elements.pattern.value;
  const visible = selector => form.querySelector(`[data-agent-recur] ${selector}`);
  const days = root => [...root.querySelectorAll('[data-day][aria-pressed="true"]')].map(b => Number(b.dataset.day));
  const times = root => [...root.querySelectorAll('[data-time]')].map(input => input.value).filter(Boolean);
  const end = form.elements.until;
  const out = { until: end.value === end.defaultValue && end.dataset.original ? end.dataset.original : end.value };
  const lines = (list, dom, dow) => list.map(t => { const [h, m] = t.split(':').map(Number); return `${m} ${h} ${dom} * ${dow}`; });
  if (pattern === 'times') {
    const root = visible('[data-pattern="times"]'), chosen = days(root), list = times(root);
    if (!list.length) throw Error('Add at least one time.');
    if (!chosen.length) throw Error('Choose at least one day.');
    out.cron = lines(list, '*', chosen.length === 7 ? '*' : chosen.sort().join(',')).join(';');
  } else if (pattern === 'interval') {
    const root = visible('[data-pattern="interval"]'), chosen = days(root);
    Object.assign(out, { every: form.elements.every.value, unit: form.elements.unit.value });
    if (['minute', 'hour'].includes(out.unit)) {
      if (form.elements.from.value || form.elements.to.value) Object.assign(out, { from: form.elements.from.value, to: form.elements.to.value });
      if (!chosen.length) throw Error('Choose at least one day.');
      if (chosen.length < 7) out.days = chosen.sort().join(',');
    }
  } else if (pattern === 'monthly') {
    const root = visible('[data-pattern="monthly"]'), list = times(root);
    if (!list.length) throw Error('Add at least one time.');
    if (form.elements.monthMode.value === 'nth') {
      const day = form.elements.weekday.value, nth = form.elements.nth.value;
      out.cron = lines(list, '*', nth === 'L' ? day + 'L' : day + '#' + nth).join(';');
    } else {
      const dates = form.elements.dates.value.split(/[\s,]+/).filter(Boolean);
      if (dates.some(d => !/^\d{1,2}$/.test(d) || +d < 1 || +d > 31)) throw Error('Enter dates from 1 to 31, separated by commas.');
      if (form.elements.lastDay.checked) dates.push('L');
      if (!dates.length) throw Error('Enter at least one date, or choose the last day of the month.');
      out.cron = lines(list, [...new Set(dates)].join(','), '*').join(';');
    }
  } else out.cron = form.elements.cronText.value.split('\n').map(l => l.trim()).filter(Boolean).join(';');
  return out;
}
// Every assignment an agent could follow, from the agents' own records.
async function agentFollowable(agents, exclude) {
  const details = await Promise.all(agents.map(p => loadAgent(p.id).catch(() => null)));
  return details.filter(Boolean).flatMap(({ profile, assignments }) => assignments.filter(a => a.id !== exclude)
    .map(a => ({ agentId: profile.id, id: a.id, name: profile.name, title: agentTaskName(a).slice(0, 80) })));
}
async function openAgentAssignment(draft = {}, source = null, trigger = document.activeElement, editing = null) {
  const hash = location.hash, currentSheet = closeCurrentSheet;
  const sourceId = editing ? null : linkedAgentId(source);
  const canSelectSource = !editing && Boolean(sourceId || draft.assign === '1');
  const [roster] = await Promise.all([
    loadSpecialistRoster(true),
    canSelectSource ? refreshSessions() : null,
  ]);
  if (location.hash !== hash || closeCurrentSheet !== currentSheet) return;
  const active = editing ? roster.agents.filter(p => p.id === editing.profile.id) : roster.agents.filter(p => !p.archived && agentCanRun(p, roster));
  const preferred = draft.agent || (draft.property || draft.keywords ? samId : '');
  const initial = active.find(p => p.id === preferred) || active[0];
  if (!initial) throw Error('Create or restore an agent with a background-capable engine to assign work.');
  const followable = await agentFollowable(roster.agents.filter(p => !p.archived), editing?.item.id);
  if (location.hash !== hash || closeCurrentSheet !== currentSheet) return;

  const type = draft.type || (draft.property || draft.keywords ? 'seo' : 'task');
  const keywords = Array.isArray(draft.keywords) ? draft.keywords.join('\n') : draft.keywords || '';
  const sources = new Map(allSessions.filter(row => linkedAgentId(row.id)).map(row => [row.id, row.title || row.id]));
  if (sourceId && !sources.has(sourceId)) sources.set(sourceId, sourceId === chatId ? chatTitle || sourceId : sourceId);
  const unavailable = Boolean(preferred && preferred !== initial.id);
  const { element, close } = agentSheet(editing ? 'Edit assignment' : 'Assign work', `<form class="specialist-form">
    ${unavailable ? '<p class="specialist-note">The proposed agent is unavailable. Choose who should handle the work.</p>' : ''}
    <label class="voice-field"${editing ? ' hidden' : ''}>Agent<select name="agent">${active.map(p => agentOption(p.id, p.name, initial.id)).join('')}</select></label>
    <label class="voice-field" data-agent-type>Assignment type<select name="type"></select></label>
    <fieldset class="specialist-schedule" aria-label="Task details" data-agent-task>
      <label class="voice-field">Task<textarea name="task" rows="4" required maxlength="10000">${esc(draft.task || '')}</textarea></label>
    </fieldset>
    <fieldset class="specialist-schedule" aria-label="Search Console keyword check" data-agent-seo>
      <label class="voice-field">Search Console property<input name="property" required maxlength="300" value="${esc(draft.property || '')}" placeholder="sc-domain:example.com"></label>
      <label class="voice-field">Keywords<textarea name="keywords" rows="3" required placeholder="One per line">${esc(keywords)}</textarea></label>
    </fieldset>
    ${agentScheduleFields({ ...draft, repeat: draft.repeat || (type === 'seo' ? 'once' : 'now') }, followable)}
    ${canSelectSource ? `<label class="voice-field">Source conversation<select name="source">
      ${agentOption('', 'No linked conversation', sourceId || '')}
      ${[...sources].map(([id, title]) => agentOption(id, title, sourceId)).join('')}
      </select></label>` : ''}
    <div data-agent-access>${editing ? agentPermissions(editing.item.approvalMode, initial.approvalMode, 'Agent setting') : agentWorkPermissions(initial, sourceId)}</div>
    ${agentFormActions(editing ? 'Save changes' : 'Assign', true)}</form>`, trigger);

  const form = element.querySelector('form');
  const enabled = (selector, show) => {
    for (const box of form.querySelectorAll(selector)) {
      box.hidden = !show;
      if (box.tagName === 'FIELDSET') box.disabled = !show;
      else for (const control of box.querySelectorAll('input, select, textarea, button')) control.disabled = !show;
    }
  };
  const showType = () => {
    const seo = form.elements.type.value === 'seo';
    enabled('[data-agent-task]', !seo);
    enabled('[data-agent-seo]', seo);
  };
  let previewTimer, previewSeq = 0;
  const preview = form.querySelector('[data-agent-preview]');
  const refreshPreview = () => {
    clearTimeout(previewTimer);
    if (form.elements.repeat.value !== 'schedule') return;
    previewTimer = setTimeout(async () => {
      const seq = ++previewSeq;
      let text;
      try {
        const values = agentScheduleValues(form);
        const result = await specialistPost('/specialists/schedule-preview', { ...values, next: form.elements.next.value, timeZone: form.elements.timeZone.value });
        text = result.label + '. Next: ' + result.runs.map(run => agentWhen(run, result.timeZone)).join(' · ');
      } catch (error) { text = error.message; }
      if (seq === previewSeq && element.isConnected) preview.textContent = text;
    }, 300);
  };
  const showSchedule = () => {
    const when = form.elements.repeat.value;
    enabled('[data-agent-time]', ['once', 'daily', 'schedule'].includes(when));
    form.querySelector('[data-start-label]').textContent = when === 'schedule' ? 'Starts' : 'First run';
    enabled('[data-agent-recur]', when === 'schedule');
    enabled('[data-agent-email]', when === 'email');
    enabled('[data-agent-event]', when === 'inbox');
    enabled('[data-agent-after]', when === 'after');
    enabled('[data-agent-webhook]', when === 'webhook');
    if (when === 'schedule') {
      const pattern = form.elements.pattern.value;
      for (const key of Object.keys(agentPatterns)) enabled(`[data-pattern="${key}"]`, key === pattern);
      if (pattern === 'monthly') for (const key of ['dates', 'nth']) enabled(`[data-month="${key}"]`, form.elements.monthMode.value === key);
      if (pattern === 'interval') enabled('[data-interval-window]', ['minute', 'hour'].includes(form.elements.unit.value));
      refreshPreview();
    }
  };
  form.addEventListener('click', event => {
    const day = event.target.closest('[data-day]');
    if (day) { day.setAttribute('aria-pressed', String(day.getAttribute('aria-pressed') !== 'true')); refreshPreview(); return; }
    const add = event.target.closest('[data-add-time]');
    if (add) {
      const list = add.previousElementSibling;
      list.insertAdjacentHTML('beforeend', agentTimeRow(''));
      list.lastElementChild.querySelector('input').focus();
      return;
    }
    const remove = event.target.closest('[data-remove-time]');
    if (remove) {
      const list = remove.closest('[data-times]');
      if (list.children.length > 1) {
        remove.closest('.agent-time').remove();
        list.querySelector('input')?.focus();
        refreshPreview();
      } else toast('A schedule needs at least one time.');
    }
  });
  form.addEventListener('input', event => { if (event.target.closest('[data-agent-recur], [data-agent-time]')) refreshPreview(); });
  const currentRecipient = () => active.find(p => p.id === form.elements.agent.value);
  let permissionChanged = false;
  const access = form.querySelector('[data-agent-access]');
  access.onchange = () => { permissionChanged = true; };
  const showRecipient = previousType => {
    const recipient = currentRecipient();
    const types = recipient.assignmentTypes || ['task'];
    form.elements.type.innerHTML = types.map(key => agentOption(key, key === 'seo' ? 'Search Console keyword check' : 'Task', previousType)).join('');
    form.querySelector('[data-agent-type]').hidden = types.length < 2 || Boolean(editing);
    if (!editing) {
      const selected = form.elements.approvalMode.value;
      access.innerHTML = agentPermissions(selected, recipient.approvalMode, 'Agent setting');
    }
    showType();
  };
  form.elements.agent.onchange = () => showRecipient(form.elements.type.value);
  if (form.elements.source) form.elements.source.onchange = event => {
    if (!permissionChanged) access.innerHTML = agentWorkPermissions(currentRecipient(), event.target.value);
  };
  form.elements.type.onchange = showType;
  for (const name of ['repeat', 'pattern', 'monthMode', 'unit']) form.elements[name].addEventListener('change', showSchedule);
  showRecipient(type);
  showSchedule();
  form.querySelector('[data-agent-cancel]').onclick = close;
  bindAgentForm(form, async ({ agent, source, follow, pattern, monthMode, cronText, dates, lastDay, every, unit, from, to, nth, weekday, until, ...values }) => {
    const body = { ...values, timeZone: values.timeZone || agentLocalZone() };
    if (body.repeat === 'schedule') Object.assign(body, agentScheduleValues(form));
    if (body.repeat === 'after') {
      if (!follow) throw Error('Choose the assignment to follow.');
      [body.afterAgent, body.afterAssignment] = follow.split('|');
    }
    if (body.repeat === 'email') for (const name of ['mailAttachment', 'mailSent']) body[name] = form.elements[name].checked ? 'yes' : '';
    const result = editing
      ? await agentPost(agent, '/assignments/' + encodeURIComponent(editing.item.id), { ...body, action: 'update' })
      : await agentPost(agent, '/assignments', { ...body, source: linkedAgentId(source) });
    if (!element.isConnected) return;
    close();
    toast(editing ? 'Assignment saved' : 'Assigned to ' + active.find(p => p.id === agent).name);
    refreshAgentRows(true).catch(() => {});
    refreshAgentActivity().catch(() => {});
    if (result?.hook) showAgentHook(result.hook, trigger);
  });
}
// The webhook address, shown once, like a job key (1.122): a read-only box that selects on focus, Copy, and how to call it.
function showAgentHook(hook, trigger) {
  const example = `curl -X POST ${hook.url} -H 'content-type: application/json' -d '{"id":"optional-unique-id","note":"what happened"}'`;
  const { element, close } = agentSheet('Webhook address', `<div class="specialist-form">
    <p class="specialist-note">This is the only time the address is shown. Anyone on this server who has it can start the assignment.</p>
    <label class="voice-field">Address<textarea rows="3" readonly spellcheck="false" data-hook-url>${esc(hook.url)}</textarea></label>
    <div class="specialist-actions"><button type="button" class="chip" data-copy="url">Copy address</button></div>
    <label class="voice-field">Call it from a script on this server<textarea rows="4" readonly spellcheck="false" data-hook-example>${esc(example)}</textarea></label>
    <div class="specialist-actions"><button type="button" class="chip" data-copy="example">Copy command</button>
      <button type="button" class="chip primary" data-agent-cancel>Done</button></div></div>`, trigger);
  const boxes = { url: element.querySelector('[data-hook-url]'), example: element.querySelector('[data-hook-example]') };
  for (const box of Object.values(boxes)) box.onfocus = () => box.select();
  element.onclick = async event => {
    const copy = event.target.closest('[data-copy]');
    if (copy) {
      try { await navigator.clipboard.writeText(boxes[copy.dataset.copy].value); toast('Copied'); }
      catch { boxes[copy.dataset.copy].select(); toast('Select the text and copy it'); }
    }
    if (event.target.closest('[data-agent-cancel]')) close();
  };
  // Nothing keeps the secret once the sheet leaves the page.
  new MutationObserver((_, observer) => { if (!element.isConnected) { boxes.url.value = ''; boxes.example.value = ''; observer.disconnect(); } })
    .observe(document.body, { childList: true, subtree: true });
}

const liveAgentRun = run => ['working', 'needs_you', 'waiting', 'starting'].includes(run.status);
function agentRunStatus(run) {
  if (['cancelled', 'canceled', 'stopped'].includes(run.outcome)) return 'Cancelled';
  return ({
    working: 'Running', starting: 'Starting', needs_you: 'Needs your input', waiting: 'Waiting',
    done: 'Completed', failed: 'Failed', cancelled: 'Cancelled', canceled: 'Cancelled',
  })[run.status] || run.status;
}
function agentWhen(value, timeZone) {
  const time = new Date(value);
  if (!value || !Number.isFinite(time.valueOf())) return '';
  return time.toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric',
    minute: '2-digit', timeZone });
}
const agentTaskName = item => item.type === 'seo' || item.keywords ? item.keywords.join(', ') : item.task;
function assignmentState(a) {
  if (a.backupPending) return 'Backup about to start';
  const held = { paused: 'Pause all is on', busy: 'Another run is in progress', plan_ceiling: 'Plan ceiling reached',
    daily_limit: 'Daily limit reached', attended_only: 'This engine requires a person to send each message',
  };
  if (a.held) return (a.paused ? 'Paused · ' : 'Waiting · ') + (held[a.held] || a.held);
  if (a.paused) return 'Paused';
  const queued = a.queued ? ' · ' + a.queued + ' queued' : '';
  const waiting = { inbox: 'Waiting for a matching Inbox Watch entry', email: 'Waiting for a matching email',
    webhook: 'Waiting for its webhook', after: a.afterLabel === null ? 'The assignment it followed was removed' : 'Waiting for the other assignment' };
  if (waiting[a.repeat]) return waiting[a.repeat] + queued;
  if (a.next) {
    const repeat = a.repeat === 'schedule' ? (a.scheduleLabel || 'Repeating') + ' · '
      : a.repeat === 'daily' ? (a.timeZone ? 'Daily · ' : 'Every 24 hours · ') : '';
    return repeat + 'Next ' + agentWhen(a.next, a.timeZone) + (a.timeZone ? ' · ' + a.timeZone : '');
  }
  if (a.repeat === 'schedule') return (a.scheduleLabel ? a.scheduleLabel + ' · ' : '') + 'Ended';
  return a.runs?.length ? 'No next run' : 'Waiting';
}
// runs: the assignment's runs, to link a failed run to the backup that took over. The server writes backupNote.
function agentRunRow(run, title = '', runs = []) {
  const status = agentRunStatus(run);
  const label = run.conversation ? `<a href="${esc(tabHref(run.conversation))}">${esc(title || status)}</a>` : esc(title || status);
  let meta = [title ? status : '', agentWhen(run.startedAt)].filter(Boolean).map(esc).join(' · ');
  // The separator is inside the model's box, so on a narrow screen it wraps with the label and never ends a line.
  if (run.modelLabel) meta += `${meta && ' '}<span class="agent-run-model">${meta && '· '}${esc((run.backupOf ? 'Backup: ' : '') + run.modelLabel)}</span>`;
  const note = run.backupNote ? `<p class="specialist-note">${esc(run.backupNote)}</p>` : '';
  const summary = note && run.status === 'failed' ? '' : run.summary?.trim();
  const took = run.backup?.state === 'started' && run.backup.run && runs.find(other => other.run === run.backup.run)?.conversation;
  return `<li class="specialist-run" data-run-status="${esc(run.status)}">${label}
    ${meta ? `<p class="specialist-note">${meta}</p>` : ''}${note}
    ${took ? `<p class="specialist-note"><a class="agent-backup-link" href="${esc(tabHref(took))}">Open the backup run</a></p>` : ''}
    ${summary ? `<p class="specialist-note">${esc(summary.length > 280 ? summary.slice(0, 277) + '…' : summary)}</p>` : ''}</li>`;
}
const specialistButton = (action, label, disabled = false) =>
  `<button type="button" class="chip" data-agent-action="${action}"${disabled ? ' disabled' : ''}>${label}</button>`;
// What starts an event assignment, in a line under its title.
function agentTriggerText(item) {
  if (item.repeat === 'inbox') return (agentInboxKinds[item.eventKind] || 'Inbox Watch') + ' titled with “' + item.eventMatch + '”';
  if (item.repeat === 'webhook') return 'When its webhook is called';
  if (item.repeat === 'after') return item.afterLabel
    ? 'After ' + item.afterLabel + ({ done: ' finishes', failed: ' fails', any: ' finishes or fails' })[item.afterOutcome || 'done'] : '';
  if (item.repeat !== 'email' || !item.mail) return '';
  const quoted = list => list.map(v => '“' + v + '”').join(' or ');
  const mail = item.mail, parts = [];
  if (mail.from?.length) parts.push('from ' + quoted(mail.from));
  if (mail.to?.length) parts.push('to ' + quoted(mail.to));
  if (mail.subject?.length) parts.push('subject has ' + quoted(mail.subject));
  if (mail.body?.length) parts.push('mentions ' + quoted(mail.body));
  if (mail.label?.length) parts.push('labelled ' + quoted(mail.label));
  if (mail.attachment) parts.push('with an attachment');
  if (mail.sent) parts.push('including mail you sent');
  return 'Email ' + parts.join(' · ');
}
function agentAssignmentRow(item, profile) {
  const latest = item.runs[0], running = item.runs.some(liveAgentRun);
  const property = item.property ? `<p class="specialist-note">${esc(item.property)}</p>` : '';
  const ruleText = agentTriggerText(item);
  const rule = ruleText ? `<p class="specialist-note">${esc(ruleText)}</p>` : '';
  const repeats = ['daily', 'schedule', 'inbox', 'email', 'webhook', 'after'].includes(item.repeat);
  const controls = profile.archived ? '' : [
    specialistButton('run', 'Run now', item.paused || running || item.backupPending),
    item.next || repeats || item.paused ? specialistButton(item.paused ? 'resume' : 'pause', item.paused ? 'Resume' : 'Pause') : '',
    specialistButton('edit', 'Edit'),
    item.repeat === 'webhook' ? specialistButton('rotate-hook', 'New webhook address') : '',
  ].join('');
  return `<li class="specialist-assignment" data-agent-item="${esc(item.id)}">
    <h3>${esc(agentTaskName(item))}</h3>${property}${rule}
    <p class="specialist-note">${esc(assignmentState(item))}</p>
    ${item.lastFailure ? `<p class="specialist-note">${esc(item.lastFailure)}</p>` : ''}
    ${latest ? `<ul class="specialist-run-list">${agentRunRow(latest, '', item.runs)}</ul>` : ''}
    <div class="specialist-actions">${controls}
      ${running || item.backupPending ? specialistButton('cancel', 'Cancel run', !item.backupPending && !item.runs.some(run => liveAgentRun(run) && run.conversation)) : ''}
      ${item.source ? `<a class="chip" href="${esc(tabHref(item.source))}">Source conversation</a>` : ''}
    </div>
  </li>`;
}
function agentHistory(assignments, chats, limit = Infinity, includeActive = true) {
  const entries = assignments.flatMap(item => item.runs.filter(run => includeActive || !liveAgentRun(run))
    .map(run => ({ at: run.startedAt, run, item })));
  entries.push(...chats.map(chat => ({ at: chat.at, chat })));
  entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const rows = entries.slice(0, limit).map(({ run, item, chat }) => run ? agentRunRow(run, agentTaskName(item), item.runs) :
    `<li class="specialist-run"><a href="${esc(tabHref(chat.id))}">${esc(chat.title)}</a><p class="specialist-note">Chat · ${esc(agentWhen(chat.at))}</p></li>`);
  return rows.length ? `<ul class="specialist-list">${rows.join('')}</ul>` :
    '<p class="specialist-note">Chats and finished runs will appear here.</p>';
}
function agentDashboard({ profile, assignments, chats }, roster) {
  const engine = profile.engine || roster.defaultEngine;
  const engineName = engine === 'claude' ? 'Claude Code' : ENGINE_LABELS[engine] || engine || 'Unavailable';
  const defaultModel = engine && modelsOf(engine).find(([key]) => key === 'default')?.[3];
  const inherited = value => value && value !== 'Default' && value !== 'CLI default' ? value + ' (default)' : 'Engine default';
  const defaultEffort = engine === 'antigravity' ? agyDefaultEffort(profile.model || providerDefaults.antigravity.model)
    : providerDefaults[engine]?.effort;
  const backup = roster.backupOn && profile.backupResolved;
  const facts = [
    ['Engine', engineName + (profile.engine ? '' : ' (Pocket default)')],
    ['Model', profile.model && profile.model !== 'default' ? profile.model : inherited(defaultModel)],
    ['Reasoning', EFFORT_NAMES[profile.effort] || profile.effort || inherited(EFFORT_NAMES[defaultEffort] || defaultEffort)],
    ...(backup ? [['Backup', profile.backup === 'off' ? 'Off' : backup.none ? 'None: ' + backup.none
      : backupWords(backup) + (profile.backup === 'custom' ? '' : ' (default)')]] : []),
    ['Permissions', permissionLabel(nextApprovalMode(profile)) + (profile.approvalMode ? '' : ' (Pocket default)')],
  ];
  const live = assignments.flatMap(item => item.runs.filter(liveAgentRun).map(run => agentRunRow(run, agentTaskName(item), item.runs)));
  const upcoming = assignments.filter(a => a.next || a.held || a.paused || a.backupPending || ['email', 'webhook', 'inbox', 'after'].includes(a.repeat));
  const nextTime = a => a.next ? Date.parse(a.next) : Number.MAX_SAFE_INTEGER;
  upcoming.sort((a, b) => Number(!!a.paused) - Number(!!b.paused) || nextTime(a) - nextTime(b));
  const work = upcoming.map(a => {
    const trigger = agentTriggerText(a);
    const access = a.approvalMode ? ' · ' + permissionLabel(nextApprovalMode(a)) : '';
    const schedule = (a.paused || a.held) && a.scheduleLabel ? a.scheduleLabel + (a.timeZone ? ' · ' + a.timeZone : '') : '';
    const detail = [schedule, trigger].filter(Boolean).join(' · ');
    return `<li class="agent-upcoming"><strong>${esc(agentTaskName(a))}</strong>
      <p class="specialist-note">${esc(assignmentState(a) + access)}</p>
      ${detail ? `<p class="specialist-note">${esc(detail)}</p>` : ''}</li>`;
  });
  const section = (title, content, view, label) => `<section class="agent-dash-section">
    <div class="agent-dash-heading"><h3>${title}</h3>${view ? `<a href="${agentHref(profile.id, view)}">${label}</a>` : ''}</div>${content}</section>`;
  const paused = Automation.isPaused() ? '<p class="specialist-note">Pause all is on. Scheduled runs are held.</p>' : '';
  return `<p class="agent-duty">${profile.archived ? '<strong>Archived</strong> · ' : ''}${esc(profile.duty)}</p>
    <div class="agent-dash-columns"><div>
    ${live.length ? section('Active runs', '<ul class="specialist-list">' + live.join('') + '</ul>') : ''}
    ${section('Upcoming work', paused + (work.length ? '<ul class="specialist-list">' + work.join('') + '</ul>' :
      '<p class="specialist-note">No upcoming assignments.</p>'), 'assignments', 'Manage assignments')}
    </div><div>
    ${section('Run settings', '<dl class="agent-dash-facts">' + facts.map(([label, value]) =>
      `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('') + '</dl>', 'settings', 'Edit settings')}
    ${section('Recent activity', agentHistory(assignments, chats, 5, false), 'history', 'Full history')}
    </div></div>`;
}
function paintAgentRows(element, { profile, assignments, chats }, view, updateFocused = false) {
  let html;
  if (view === 'dashboard') {
    html = agentDashboard({ profile, assignments, chats }, element.agentRoster);
  } else if (view === 'assignments') {
    const paused = Automation.isPaused() ? '<p class="specialist-note" role="status">Pause all is on. Scheduled runs are held.</p>' : '';
    html = paused + (assignments.length
      ? `<ul class="specialist-list">${assignments.map(item => agentAssignmentRow(item, profile)).join('')}</ul>`
      : '<p class="specialist-note">No assignments yet.</p>');
  } else if (view === 'history') {
    html = agentHistory(assignments, chats);
  } else {
    html = chats.length ? `<h3>Recent conversations</h3><ul class="specialist-list">${chats.slice(0, 8)
      .map(chat => `<li><a class="specialist-row" href="${esc(tabHref(chat.id))}">${esc(chat.title)}</a></li>`).join('')}</ul>` : '';
  }
  element.agentData = { profile, assignments, chats };
  if (html === element.agentHTML) return;
  // A refresh can change a run's status while the owner is using its controls.
  const focused = document.activeElement;
  const dashboardLink = view === 'dashboard' && element.contains(focused) && focused.getAttribute('href');
  if (element.contains(focused) && !dashboardLink && !updateFocused) return;
  const item = focused.closest('[data-agent-item]')?.dataset.agentItem;
  const action = focused.dataset.agentAction;
  element.agentHTML = html;
  element.innerHTML = html;
  if (dashboardLink) element.querySelector(`a[href="${CSS.escape(dashboardLink)}"]`)?.focus({ preventScroll: true });
  if (item && action) element.querySelector(`[data-agent-item="${CSS.escape(item)}"] [data-agent-action="${action}"]:not([disabled])`)?.focus({ preventScroll: true });
}
function bindAgentAssignments(element, profile) {
  element.onclick = async event => {
    const button = event.target.closest('[data-agent-action]');
    if (!button || button.disabled) return;
    const id = button.closest('[data-agent-item]').dataset.agentItem;
    const item = element.agentData.assignments.find(a => a.id === id);
    const action = button.dataset.agentAction;
    if (!item) return;
    if (action === 'edit') return openAgentAssignment(item, null, button, { item, profile }).catch(error => toast(error.message));
    if (action === 'rotate-hook') return confirmSheet('Make a new webhook address?',
      'The current address stops working at once. Update every script or service that calls it with the new one.', 'Make a new address', async () => {
        try {
          const result = await agentPost(profile.id, '/assignments/' + encodeURIComponent(id), { action });
          showAgentHook(result.hook, button);
        } catch (error) { toast(error.message); }
      });
    button.disabled = true;
    try {
      await agentPost(profile.id, '/assignments/' + encodeURIComponent(id), { action });
      await refreshAgentRows(true);
      refreshAgentActivity().catch(() => {});
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
      if (!button.isConnected && element.isConnected) {
        const row = element.querySelector(`[data-agent-item="${CSS.escape(id)}"]`);
        row?.querySelector(`[data-agent-action="${action === 'pause' ? 'resume' : action === 'resume' ? 'pause' : action}"]:not([disabled])`)?.focus();
      }
    }
  };
}
async function refreshAgentRows(force = false) {
  const main = document.querySelector('#specialists-main[data-agent-id]');
  const rows = main?.querySelector('[data-agent-rows]');
  if (!rows) return;
  const data = await loadAgent(main.dataset.agentId);
  if (rows.isConnected) paintAgentRows(rows, data, rows.dataset.agentRows, force);
}
function paintAgentBadge(count) {
  if (!Number.isInteger(count)) return;
  document.querySelectorAll('[data-specialist-badge]').forEach(element => {
    element.hidden = count === 0;
    element.textContent = String(count);
    element.title = count === 1 ? '1 active agent run' : count + ' active agent runs';
    element.parentElement.setAttribute('aria-label', count ? 'Agents · ' + element.title : 'Agents');
  });
}
let activityRequest;
async function refreshAgentActivity() {
  if (!specialistsOn() || document.hidden) return;
  const sourceContainer = document.querySelector('[data-specialist-source]');
  const source = sourceContainer ? linkedAgentId(chatId) : null;
  if (!source && !document.querySelector('[data-specialist-badge]')) return;
  if (!activityRequest || activityRequest.source !== source) {
    const request = { source, data: source ? api('/specialists?source=' + encodeURIComponent(source)) : loadSpecialistRoster(true) };
    activityRequest = request;
    request.data.finally(() => { if (activityRequest === request) activityRequest = null; }).catch(() => {});
  }
  const data = await activityRequest.data;
  const { activeRuns, sourceAssignments } = data;
  paintAgentBadge(activeRuns);
  if (data.agents) {
    if (railView() === 'agents' && $('#rail')) paintRailAgentsFromRoster($('#rail'), data);
    const rosterMain = document.querySelector('#specialists-main');
    if (rosterMain?.isConnected && !rosterMain.dataset.agentId) paintAgentsRoster(rosterMain, data);
  } else if (rosterSnapshot && rosterSnapshot.activeRuns !== activeRuns) {
    rosterAt = 0;
    if (railView() === 'agents' && $('#rail')) paintRailAgents($('#rail'), true);
  }
  if (!sourceContainer?.isConnected || chatId !== source) return;
  const entries = (sourceAssignments || []).map(({ agentId, name, assignment }) => {
    const latest = assignment.runs?.[0];
    const destination = latest?.conversation ? tabHref(latest.conversation) : agentHref(agentId, 'assignments');
    const note = latest ? agentRunStatus(latest) : assignmentState(assignment);
    return `<li><a href="${esc(destination)}">${esc(name + ' · ' + agentTaskName(assignment))}</a>
      <span class="specialist-note">${esc(note)}</span></li>`;
  });
  const wasOpen = sourceContainer.querySelector('details')?.open;
  const html = entries.length ? `<details class="specialist-details">
    <summary>Agent assignments (${entries.length})</summary><ul>${entries.join('')}</ul></details>` : '';
  if (sourceContainer.agentHTML !== html && !sourceContainer.contains(document.activeElement)) {
    sourceContainer.agentHTML = html;
    sourceContainer.innerHTML = html;
    const details = sourceContainer.querySelector('details');
    if (details) details.open = wasOpen ?? entries.length === 1;
  }
}
setInterval(() => {
  if (!document.hidden && specialistsOn()) {
    if (railView() === 'agents' && $('#rail')) paintRailAgents($('#rail'), true);
    refreshAgentRows().catch(() => {});
    refreshAgentActivity().catch(() => {});
  }
}, 8000);
