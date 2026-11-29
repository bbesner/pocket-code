const specialistsOn = () => Boolean(window.pocketFeatures?.specialists);
const agentsHome = '#/agents';
const samId = 'sam-seo';
const agentHref = (id, view = 'chat') => agentsHome + '/' + encodeURIComponent(id) +
  (view === 'chat' ? '' : '?view=' + view);
const agentPath = id => '/specialists/' + encodeURIComponent(id);
const specialistPost = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });
const agentPost = (id, path, body) => specialistPost(agentPath(id) + path, body);
const agentSections = { chat: 'Chat', assignments: 'Assignments', history: 'History', settings: 'Settings' };

let rosterSnapshot, rosterRequest, rosterAt = 0;
function agentViewTitle(id) {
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
function profileFields(p, { engines, defaultEngine }) {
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
  <label class="voice-field">Standing instructions<textarea name="instructions" rows="4" maxlength="10000"${p.id === samId ? '' : ' required'}>${esc(p.instructions || '')}</textarea></label>
  <details class="specialist-details"><summary>Avatar photo</summary>
    <label class="voice-field">Upload an image<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label>
    ${p.avatarImage ? '<label class="specialist-checkbox"><input type="checkbox" name="resetPhoto"> Remove current photo</label>' : ''}
  </details>
  <fieldset class="specialist-fields"><legend>Run settings</legend>
    <label class="voice-field">Engine<select name="engine">${settings.map(([key, label]) => agentOption(key, label, p.engine || '')).join('')}</select></label>
    <label class="voice-field">Model<select name="model">${agentOption('', 'Engine default', p.model)}${p.model ? agentOption(p.model, p.model, p.model) : ''}</select></label>
    <label class="voice-field">Reasoning<select name="effort">${agentOption('', 'Engine default', p.effort)}${p.effort ? agentOption(p.effort, EFFORT_NAMES[p.effort] || p.effort, p.effort) : ''}</select></label>
    ${agentPermissions(p.approvalMode, null, 'Pocket default')}
  </fieldset>`;
}
function bindAgentModel(form, roster) {
  const { engine, model, effort } = form.elements;
  const engineForForm = () => engine.value || roster.defaultEngine || 'claude';
  const reasoning = () => {
    const provider = engineForForm();
    const current = effort.value;
    const levels = provider === 'acp'
      ? acpEfforts.get(model.value || providerDefaults.acp.model) || []
      : provider === 'codex'
        ? codexEfforts.get(model.value || providerDefaults.codex.model) || EFFORTS.map(([key]) => key)
        : provider === 'antigravity'
          ? agyEfforts.get(model.value || providerDefaults.antigravity.model) || []
          : EFFORTS.slice(Math.max(0, EFFORTS.findIndex(([key]) => key === providerDefaults.claude.maxEffort))).map(([key]) => key);
    const choices = [...new Set([...levels, ...(current ? [current] : [])])];
    effort.innerHTML = agentOption('', 'Engine default', current) +
      choices.map(key => agentOption(key, EFFORT_NAMES[key] || key, current)).join('');
  };
  const update = async () => {
    const provider = engineForForm();
    await loadModelsFor(provider);
    if (!form.isConnected || provider !== engineForForm()) return;
    const current = model.value;
    const catalog = modelsOf(provider).filter(([key]) => key !== 'default');
    if (current && !catalog.some(([key]) => key === current)) catalog.push([current, current]);
    model.innerHTML = agentOption('', 'Engine default', current) +
      catalog.map(([key, label]) => agentOption(key, label, current)).join('');
    reasoning();
  };
  engine.onchange = () => { model.value = ''; effort.value = ''; update(); };
  model.onchange = () => { effort.value = ''; reasoning(); };
  update();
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
  bindAgentForm(form, async values => {
    const { id, profile } = await specialistPost('/specialists', await profileValues(values));
    clearSpecialistRoster();
    if (!element.isConnected) return;
    close();
    location.hash = agentHref(id || profile.id);
  });
}
function agentRosterRow(p, selected = '', alongside = false) {
  return `<li><a class="specialist-row" href="${agentHref(p.id)}"${p.id === selected ? ' aria-current="page"' : ''}>${agentAvatar(p)}
    <span><strong>${esc(p.name)}</strong><span class="specialist-note">${esc(p.duty)}</span></span></a>${alongside
      ? `<button type="button" class="icon" data-agent-alongside="${esc(p.id)}" aria-label="Ask ${esc(p.name)} alongside this work" title="Ask alongside this work">${IC.columns}</button>`
      : ''}</li>`;
}
async function paintRailAgents(rail) {
  const current = () => rail.isConnected && railView() === 'agents';
  if (!rail.querySelector('.rail-agents')) rail.innerHTML = '<div class="rail-projects rail-agents"><p role="status">Loading agents…</p></div>';
  try {
    const roster = await loadSpecialistRoster();
    if (!current()) return;
    const agents = roster.agents.filter(p => !p.archived);
    const selected = rail.closest('.split')?.querySelector('.chatcol')?.dataset.agentId;
    const html = `<div class="rail-projects rail-agents"><div class="rail-project-actions">
      <a class="chip" href="#/agents">All agents</a>
      ${roster.createBlocked ? '' : '<button class="chip" type="button" data-rail-create>Create agent</button>'}</div>
      ${agents.length ? '<ul class="specialist-list">' + agents.map(p => agentRosterRow(p, selected, true)).join('') + '</ul>' : '<p class="sheet-help">No active agents.</p>'}</div>`;
    if (rail.agentHTML === html && rail.querySelector('.rail-agents .rail-project-actions')) return;
    rail.agentHTML = html;
    rail.innerHTML = html;
    rail.querySelectorAll('[data-agent-alongside]').forEach(button => {
      button.onclick = async () => {
        const source = chatId;
        try {
          const data = await loadAgent(button.dataset.agentAlongside);
          if (button.isConnected) openAgentChatPanel(data, roster, source, button);
        } catch (error) { toast(error.message); }
      };
    });
    const create = rail.querySelector('[data-rail-create]');
    if (create) create.onclick = () => createSpecialist(roster, create);
  } catch {
    if (!current()) return;
    rail.innerHTML = '<p class="sheet-help">Could not load agents.</p><button class="chip" type="button">Try again</button>';
    rail.querySelector('button').onclick = () => paintRailAgents(rail);
  }
}
function agentMenuLinks(p) {
  const links = [['chat', 'Open chat', IC.chat], ...(!p.archived ? [['new', 'New conversation', IC.plus]] : []),
    ['assignments', 'Assignments', IC.list], ['history', 'History', IC.hourglass], ['settings', 'Agent settings', IC.cog]];
  return optGroup(esc(p.name), links.map(([view, label, icon]) =>
    `<a class="opt" href="${agentHref(p.id, view)}">${icon}<span>${label}</span></a>`));
}
function paintAgentsRoster(main, roster) {
  const active = roster.agents.filter(p => !p.archived);
  const archived = roster.agents.filter(p => p.archived);
  main.innerHTML = `<div class="specialist-head"><h2>Agent roster</h2>
    ${roster.createBlocked ? '' : `<button class="chip primary" type="button" data-create-agent>${IC.plus}Create agent</button>`}</div>
    ${roster.createBlocked ? `<p class="specialist-note specialist-notice">${esc(roster.createBlocked)}</p>` : ''}
    ${active.length ? `<ul class="specialist-list">${active.map(p => agentRosterRow(p)).join('')}</ul>` : !roster.createBlocked ? '<p class="specialist-note">Create an agent to give it a standing job and its own conversations.</p>' : ''}
    ${archived.length ? `<details class="specialist-details"><summary>Archived agents (${archived.length})</summary>
      <ul class="specialist-list">${archived.map(p => agentRosterRow(p)).join('')}</ul></details>` : ''}`;
  const create = main.querySelector('[data-create-agent]');
  if (create) create.onclick = event => createSpecialist(roster, event.currentTarget);
}
function paintAgentSettings(main, p, roster) {
  main.innerHTML = `<form class="specialist-form">${profileFields(p, roster)}${agentFormActions('Save settings')}</form>
    <div class="specialist-lifecycle"><button class="chip" type="button" data-archive-agent>${p.archived ? 'Restore agent' : 'Archive agent'}</button>
      <p class="specialist-note">${p.archived ? 'After restoring, resume any assignments you want to run again.' : 'Archiving pauses assignments and keeps conversations and run history.'}</p></div>`;
  const form = main.querySelector('form');
  const original = new FormData(form);
  bindAgentModel(form, roster);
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
    const { element, close } = agentSheet(p.name + ' options', agentMenuLinks(p), menu);
    element.querySelectorAll('a').forEach(link => link.onclick = e => { if (plainClick(e)) close(); });
  };
  const tab = 'agents/' + p.id;
  if (PANE) paneSay('route', { id: tab, title: p.name });
  else if (SOLO) document.title = p.name + ' · ' + appName();
  else rememberOpenView(tab, p.name);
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
    const draftKey = 'agent-first/' + profile.id;
    const section = document.createElement('section');
    section.className = 'composerwrap agent-first';
    section.setAttribute('aria-label', 'Message composer');
    section.innerHTML = `<form class="composer"><textarea name="question" rows="2" maxlength="10000" required aria-label="Message ${esc(profile.name)}" placeholder="Message ${esc(profile.name)}"></textarea>
      <div class="agent-send-tools"><details class="specialist-details"><summary>Permissions</summary>${agentWorkPermissions(profile)}</details>
      <button class="send" type="submit" aria-label="Send">${IC.up}</button></div><p class="specialist-error" role="alert"></p></form>`;
    main.after(section);
    const form = section.querySelector('form'), input = form.elements.question;
    input.onkeydown = e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !e.repeat && !matchMedia('(pointer: coarse)').matches) {
        e.preventDefault();
        form.requestSubmit();
      }
    };
    bindAgentChat(form, profile, result => openAgentThread(profile.id, result.id), null, draftKey);
    return;
  }
  if (view === 'assignments') {
    const canAssign = agentCanRun(profile, roster);
    body.innerHTML = `<div class="specialist-actions specialist-manage">
      ${canAssign && !profile.archived ? '<button class="chip primary" type="button" data-agent-assign>Assign work</button>' : ''}
      ${Automation.on() ? '<button class="chip" type="button" data-agent-unattended>Unattended work</button>' : ''}
      </div>${!profile.archived && !canAssign ? '<p class="specialist-note">Choose an engine in Settings that supports background work to add assignments.</p>' : ''}`;
    const assign = body.querySelector('[data-agent-assign]');
    if (assign) assign.onclick = () => openAgentAssignment({ agent: profile.id }, null, assign).catch(error => toast(error.message));
    const unattended = body.querySelector('[data-agent-unattended]');
    if (unattended) unattended.onclick = Automation.moreMenu;
  }
  const rows = document.createElement('div');
  rows.dataset.agentRows = view;
  body.append(rows);
  paintAgentRows(rows, data, view);
  if (view === 'assignments') bindAgentAssignments(rows, profile);
}
function openAgentThread(agent, id) {
  if (!PANE && !SOLO) forgetOpenSession('agents/' + agent);
  location.replace(tabHref(id));
}
async function renderSpecialists(id = '', view = 'chat', { proposal = false } = {}) {
  Voice.onLeave?.();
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
  main.dataset.agentId = id;
  main.closest('.chatcol').dataset.agentId = id;
  try {
    const [roster, detail] = await Promise.all([
      loadSpecialistRoster(),
      id ? loadAgent(id) : null,
    ]);
    if (!main.isConnected) return;
    paintAgentBadge(roster.activeRuns);
    if (detail && view === 'chat' && !proposal && !detail.profile.archived && detail.chats.length && !loadDraft('agent-first/' + id)) {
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
    main.querySelector('button').onclick = () => renderSpecialists(id, view);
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
function agentChatForm(profile, source) {
  return `<form class="specialist-form">
    <label class="voice-field">Message to ${esc(profile.name)}<textarea name="question" rows="3" maxlength="10000" required></textarea></label>
    ${agentWorkPermissions(profile, source)}${agentFormActions('Send')}</form>`;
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
    ? active.map(profile => `<button class="opt" type="button" data-ask-agent="${esc(profile.id)}">${agentAvatar(profile)}
        <span>${esc(profile.name)}<span class="sub">${esc(profile.duty)}</span></span></button>`).join('')
    : '<p class="sheet-help">Create or restore an agent to start a conversation.</p><a class="opt" href="#/agents">Open Agents</a>';
  const { element } = agentSheet('Ask an agent', body, trigger);
  element.querySelectorAll('[data-ask-agent]').forEach(button => {
    button.onclick = async () => {
      button.disabled = true;
      try {
        const data = await loadAgent(button.dataset.askAgent);
        if (element.isConnected) openAgentChatPanel(data, roster, source, button);
      } catch (error) {
        toast(error.message);
      } finally {
        button.disabled = false;
      }
    };
  });
}
function openAgentChatPanel({ profile, chats }, roster, source, trigger) {
  const { element, close } = agentSheet(profile.name, `
    <p class="sheet-help">${esc(profile.duty)}</p>
    <div class="specialist-inset">
      <div class="specialist-actions specialist-panel-actions"><a class="chip" href="${agentHref(profile.id)}">Open agent</a>
        ${agentCanRun(profile, roster) ? '<button class="chip" type="button" data-agent-assign>Assign work</button>' : ''}
        <button class="chip" type="button" data-resume-agent${chats.length ? '' : ' hidden'}>Resume last conversation</button>
      </div>
      ${profile.archived ? '<p class="specialist-note">This agent was archived. Restore it in Settings to chat.</p>' : agentChatForm(profile, source)}
      <div data-agent-thread hidden></div>
    </div>`, trigger);
  const title = element.querySelector('h2');
  title.classList.add('specialist-identity');
  title.insertAdjacentHTML('afterbegin', agentAvatar(profile));
  const thread = element.querySelector('[data-agent-thread]');
  const form = element.querySelector('form');
  const switchChat = element.querySelector('[data-resume-agent]');
  let recent = chats[0]?.id;
  const showThread = id => {
    recent = id;
    switchChat.hidden = false;
    switchChat.textContent = 'New conversation';
    if (form) form.hidden = true;
    thread.hidden = false;
    thread.innerHTML = `<iframe title="${esc(profile.name)} conversation" class="specialist-thread" tabindex="0"></iframe>
      <div class="specialist-actions"><a class="chip" href="${esc(tabHref(id))}">Open conversation in tab</a>
        <button class="chip" type="button" data-close-agent-chat>Close agent chat</button></div>`;
    const iframe = thread.querySelector('iframe');
    iframe.addEventListener('load', () => iframe.contentDocument?.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.defaultPrevented) close();
    }));
    iframe.src = '/?solo=1' + tabHref(id);
    thread.querySelector('a').focus();
    thread.querySelector('a').onclick = event => {
      if (!plainClick(event) || (!PANE && !SOLO)) return;
      event.preventDefault();
      window.open('/' + tabHref(id), '_blank', 'noopener');
    };
    thread.querySelector('[data-close-agent-chat]').onclick = close;
  };
  const draftKey = 'agent-panel/' + profile.id + '/' + (source || 'workspace');
  const bindFirst = () => bindAgentChat(form, profile, result => showThread(result.id), source, draftKey);
  bindFirst();
  switchChat.onclick = () => {
    if (thread.hidden) return showThread(recent);
    thread.replaceChildren();
    thread.hidden = true;
    form.hidden = false;
    bindFirst();
    switchChat.textContent = 'Resume last conversation';
    form.elements.question.focus();
  };
  if (recent && form && !loadDraft(draftKey)) showThread(recent);
  const assign = element.querySelector('[data-agent-assign]');
  if (assign) assign.onclick = () => openAgentAssignment({ agent: profile.id }, source, assign).catch(error => toast(error.message));
}

const agentInboxKinds = { alert: 'Alert', digest: 'Digest', lookahead: 'Look-ahead' };
const agentRepeats = { now: 'Run now', once: 'Once', daily: 'Daily', inbox: 'Inbox Watch event' };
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
    else next = agentWallTime(draft.next ? new Date(draft.next) : new Date(Date.now() + 86400000), timeZone);
  } catch { next = ''; }
  return `<div class="specialist-fields">
    <label class="voice-field">First run<input type="datetime-local" name="next" required value="${esc(next)}"></label>
    <label class="voice-field">Time zone<select name="timeZone">${[...zones].map(zone => agentOption(zone, zone, timeZone)).join('')}</select></label>
  </div>`;
}
function agentScheduleFields(draft) {
  const repeats = Object.entries(agentRepeats).filter(([key]) => key !== 'inbox' || inboxOn() || draft.repeat === key);
  return `<label class="voice-field">When<select name="repeat">${repeats.map(([key, label]) => agentOption(key, label, draft.repeat)).join('')}</select></label>
    <fieldset class="specialist-schedule" aria-label="Scheduled time" data-agent-time>${agentTimeFields(draft)}</fieldset>
    <fieldset class="specialist-schedule" aria-label="Inbox Watch rule" data-agent-event>
      <label class="voice-field">Inbox Watch entry<select name="eventKind">${Object.entries(agentInboxKinds)
        .map(([key, label]) => agentOption(key, label, draft.eventKind)).join('')}</select></label>
      <label class="voice-field">Words in the entry title<input name="eventMatch" required maxlength="160" value="${esc(draft.eventMatch || '')}"></label>
      <p class="specialist-note">Matches the exact phrase in the title, ignoring case.</p>
    </fieldset>`;
}
async function openAgentAssignment(draft = {}, source = null, trigger = document.activeElement) {
  const hash = location.hash, currentSheet = closeCurrentSheet;
  const sourceId = linkedAgentId(source);
  const canSelectSource = Boolean(sourceId || draft.assign === '1');
  const [roster] = await Promise.all([
    loadSpecialistRoster(true),
    canSelectSource ? refreshSessions() : null,
  ]);
  if (location.hash !== hash || closeCurrentSheet !== currentSheet) return;
  const active = roster.agents.filter(p => !p.archived && agentCanRun(p, roster));
  const preferred = draft.agent || (draft.property || draft.keywords ? samId : '');
  const initial = active.find(p => p.id === preferred) || active[0];
  if (!initial) throw Error('Create or restore an agent with a background-capable engine to assign work.');

  const type = draft.type || (draft.property || draft.keywords ? 'seo' : 'task');
  const keywords = Array.isArray(draft.keywords) ? draft.keywords.join('\n') : draft.keywords || '';
  const sources = new Map(allSessions.filter(row => linkedAgentId(row.id)).map(row => [row.id, row.title || row.id]));
  if (sourceId && !sources.has(sourceId)) sources.set(sourceId, sourceId === chatId ? chatTitle || sourceId : sourceId);
  const unavailable = Boolean(preferred && preferred !== initial.id);
  const { element, close } = agentSheet('Assign work', `<form class="specialist-form">
    ${unavailable ? '<p class="specialist-note">The proposed agent is unavailable. Choose who should handle the work.</p>' : ''}
    <label class="voice-field">Agent<select name="agent">${active.map(p => agentOption(p.id, p.name, initial.id)).join('')}</select></label>
    <label class="voice-field" data-agent-type>Assignment type<select name="type"></select></label>
    <fieldset class="specialist-schedule" aria-label="Task details" data-agent-task>
      <label class="voice-field">Task<textarea name="task" rows="4" required maxlength="10000">${esc(draft.task || '')}</textarea></label>
    </fieldset>
    <fieldset class="specialist-schedule" aria-label="Search Console keyword check" data-agent-seo>
      <label class="voice-field">Search Console property<input name="property" required maxlength="300" value="${esc(draft.property || '')}" placeholder="sc-domain:example.com"></label>
      <label class="voice-field">Keywords<textarea name="keywords" rows="3" required placeholder="One per line">${esc(keywords)}</textarea></label>
    </fieldset>
    ${agentScheduleFields({ ...draft, repeat: draft.repeat || (type === 'seo' ? 'once' : 'now') })}
    ${canSelectSource ? `<label class="voice-field">Source conversation<select name="source">
      ${agentOption('', 'No linked conversation', sourceId || '')}
      ${[...sources].map(([id, title]) => agentOption(id, title, sourceId)).join('')}
      </select></label>` : ''}
    <div data-agent-access>${agentWorkPermissions(initial, sourceId)}</div>
    ${agentFormActions('Assign', true)}</form>`, trigger);

  const form = element.querySelector('form');
  const enabled = (selector, show) => {
    const fieldset = form.querySelector(selector);
    fieldset.hidden = !show;
    fieldset.disabled = !show;
  };
  const showType = () => {
    const seo = form.elements.type.value === 'seo';
    enabled('[data-agent-task]', !seo);
    enabled('[data-agent-seo]', seo);
  };
  const showSchedule = () => {
    const when = form.elements.repeat.value;
    enabled('[data-agent-time]', when === 'once' || when === 'daily');
    enabled('[data-agent-event]', when === 'inbox');
  };
  const currentRecipient = () => active.find(p => p.id === form.elements.agent.value);
  let permissionChanged = false;
  const access = form.querySelector('[data-agent-access]');
  access.onchange = () => { permissionChanged = true; };
  const showRecipient = previousType => {
    const recipient = currentRecipient();
    const types = recipient.assignmentTypes || ['task'];
    form.elements.type.innerHTML = types.map(key => agentOption(key, key === 'seo' ? 'Search Console keyword check' : 'Task', previousType)).join('');
    form.querySelector('[data-agent-type]').hidden = types.length < 2;
    const selected = form.elements.approvalMode.value;
    access.innerHTML = agentPermissions(selected, recipient.approvalMode, 'Agent setting');
    showType();
  };
  form.elements.agent.onchange = () => showRecipient(form.elements.type.value);
  if (form.elements.source) form.elements.source.onchange = event => {
    if (!permissionChanged) access.innerHTML = agentWorkPermissions(currentRecipient(), event.target.value);
  };
  form.elements.type.onchange = showType;
  form.elements.repeat.onchange = showSchedule;
  showRecipient(type);
  showSchedule();
  form.querySelector('[data-agent-cancel]').onclick = close;
  bindAgentForm(form, async ({ agent, source, ...values }) => {
    await agentPost(agent, '/assignments', { ...values, source: linkedAgentId(source), timeZone: values.timeZone || agentLocalZone() });
    if (!element.isConnected) return;
    close();
    toast('Assigned to ' + active.find(p => p.id === agent).name);
    refreshAgentRows().catch(() => {});
    refreshAgentActivity().catch(() => {});
  });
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
  const held = { paused: 'Pause all is on', busy: 'Another run is in progress', plan_ceiling: 'Plan ceiling reached',
    daily_limit: 'Daily limit reached', attended_only: 'This engine requires a person to send each message',
  };
  if (a.held) return (a.paused ? 'Paused · ' : 'Waiting · ') + (held[a.held] || a.held);
  if (a.paused) return 'Paused';
  if (a.repeat === 'inbox') return 'Waiting for a matching Inbox Watch entry';
  if (a.next) {
    const repeat = a.repeat === 'daily' ? (a.timeZone ? 'Daily · ' : 'Every 24 hours · ') : '';
    return repeat + 'Next ' + agentWhen(a.next, a.timeZone) + (a.timeZone ? ' · ' + a.timeZone : '');
  }
  return a.runs?.length ? 'No next run' : 'Waiting';
}
function agentRunRow(run, title = '') {
  const status = agentRunStatus(run);
  const label = run.conversation ? `<a href="${esc(tabHref(run.conversation))}">${esc(title || status)}</a>` : esc(title || status);
  const meta = [title ? status : '', agentWhen(run.startedAt)].filter(Boolean).join(' · ');
  const summary = run.summary?.trim();
  return `<li class="specialist-run" data-run-status="${esc(run.status)}">${label}
    ${meta ? `<p class="specialist-note">${esc(meta)}</p>` : ''}
    ${summary ? `<p class="specialist-note">${esc(summary.length > 280 ? summary.slice(0, 277) + '…' : summary)}</p>` : ''}</li>`;
}
const specialistButton = (action, label, disabled = false) =>
  `<button type="button" class="chip" data-agent-action="${action}"${disabled ? ' disabled' : ''}>${label}</button>`;
function agentAssignmentRow(item, profile) {
  const latest = item.runs[0], running = item.runs.some(liveAgentRun);
  const property = item.property ? `<p class="specialist-note">${esc(item.property)}</p>` : '';
  const rule = item.repeat === 'inbox'
    ? `<p class="specialist-note">${esc(agentInboxKinds[item.eventKind] || 'Inbox Watch')} titled with “${esc(item.eventMatch)}”</p>` : '';
  const controls = profile.archived ? '' : [
    specialistButton('run', 'Run now', item.paused || running),
    item.next || item.repeat === 'daily' || item.repeat === 'inbox' || item.paused
      ? specialistButton(item.paused ? 'resume' : 'pause', item.paused ? 'Resume' : 'Pause') : '',
    item.repeat === 'once' || item.repeat === 'daily' ? specialistButton('reschedule', 'Reschedule') : '',
  ].join('');
  return `<li class="specialist-assignment" data-agent-item="${esc(item.id)}">
    <h3>${esc(agentTaskName(item))}</h3>${property}${rule}
    <p class="specialist-note">${esc(assignmentState(item))}</p>
    ${latest ? `<ul class="specialist-run-list">${agentRunRow(latest)}</ul>` : ''}
    <div class="specialist-actions">${controls}
      ${running ? specialistButton('cancel', 'Cancel run', !item.runs.some(run => liveAgentRun(run) && run.conversation)) : ''}
      ${item.source ? `<a class="chip" href="${esc(tabHref(item.source))}">Source conversation</a>` : ''}
    </div>
  </li>`;
}
function paintAgentRows(element, { profile, assignments, chats }, view, updateFocused = false) {
  let html;
  if (view === 'assignments') {
    const paused = Automation.isPaused() ? '<p class="specialist-note" role="status">Pause all is on. Scheduled runs are held.</p>' : '';
    html = paused + (assignments.length
      ? `<ul class="specialist-list">${assignments.map(item => agentAssignmentRow(item, profile)).join('')}</ul>`
      : '<p class="specialist-note">No assignments yet.</p>');
  } else if (view === 'history') {
    const entries = assignments.flatMap(item => item.runs.map(run => [run.startedAt, agentRunRow(run, agentTaskName(item))]));
    entries.push(...chats.map(chat => [chat.at,
      `<li class="specialist-run"><a href="${esc(tabHref(chat.id))}">${esc(chat.title)}</a><p class="specialist-note">Chat · ${esc(agentWhen(chat.at))}</p></li>`]));
    entries.sort(([a], [b]) => Date.parse(b) - Date.parse(a));
    html = entries.length ? `<ul class="specialist-list">${entries.map(([, row]) => row).join('')}</ul>`
      : '<p class="specialist-note">Chats and assignment runs will appear here.</p>';
  } else {
    html = chats.length ? `<h3>Recent conversations</h3><ul class="specialist-list">${chats.slice(0, 8)
      .map(chat => `<li><a class="specialist-row" href="${esc(tabHref(chat.id))}">${esc(chat.title)}</a></li>`).join('')}</ul>` : '';
  }
  element.agentData = { profile, assignments, chats };
  if (html === element.agentHTML) return;
  // A refresh can change a run's status while the owner is using its controls.
  const focused = document.activeElement;
  if (element.contains(focused) && !updateFocused) return;
  const item = focused.closest('[data-agent-item]')?.dataset.agentItem;
  const action = focused.dataset.agentAction;
  element.agentHTML = html;
  element.innerHTML = html;
  if (item && action) element.querySelector(`[data-agent-item="${CSS.escape(item)}"] [data-agent-action="${action}"]:not([disabled])`)?.focus({ preventScroll: true });
}
function rescheduleAgentAssignment(item, profile, trigger) {
  const { element, close } = agentSheet('Reschedule assignment', `<form class="specialist-form">
    ${agentTimeFields(item)}${agentPermissions(item.approvalMode, profile.approvalMode, 'Agent setting')}
    ${agentFormActions('Save schedule', true)}</form>`, trigger);
  const form = element.querySelector('form');
  form.querySelector('[data-agent-cancel]').onclick = close;
  bindAgentForm(form, async values => {
    await agentPost(profile.id, '/assignments/' + encodeURIComponent(item.id), { ...values, action: 'reschedule' });
    if (!element.isConnected) return;
    close();
    toast('Schedule saved');
    await refreshAgentRows(true);
  });
}
function bindAgentAssignments(element, profile) {
  element.onclick = async event => {
    const button = event.target.closest('[data-agent-action]');
    if (!button || button.disabled) return;
    const id = button.closest('[data-agent-item]').dataset.agentItem;
    const item = element.agentData.assignments.find(a => a.id === id);
    const action = button.dataset.agentAction;
    if (!item) return;
    if (action === 'reschedule') return rescheduleAgentAssignment(item, profile, button);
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
  const { activeRuns, sourceAssignments } = await activityRequest.data;
  paintAgentBadge(activeRuns);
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
    if (railView() === 'agents' && $('#rail')) paintRailAgents($('#rail'));
    refreshAgentRows().catch(() => {});
    refreshAgentActivity().catch(() => {});
  }
}, 8000);
