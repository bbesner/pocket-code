// The named SEO pilot. The open assignment lives on the server even after this view closes.
let specialistRoster=null;
async function discoverSpecialists(){
  if(!specialistRoster){
    specialistRoster=api('/specialists').then(r=>Array.isArray(r.agents)?r.agents:[]).catch(()=>{specialistRoster=null;return [];});
  }
  const agents=await specialistRoster;
  return agents.some(a=>a.id==='sam-seo');
}
const samOn = () => Boolean(window.pocketFeatures?.specialists);
const samPath = '/specialists/sam';
const samHome = '#/agents';
const samPost = (path, body) => api(samPath + path, { method: 'POST', body: JSON.stringify(body) });
let samSnapshot = null,
  samRefresh = null,
  samSection = 'Chat';
const samUrl = (id) => '#/chat/' + encodeURIComponent(id);
const samWhen = (date) =>
  date
    ? new Date(date).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : 'Finished';
const samStatus = (run) =>
  ({ working: 'Working in background', needs_you: 'Needs your input', done: 'Finished', failed: 'Failed' })[
    run.status
  ] || run.status;
function activeSamRuns(data) {
  return data.assignments.flatMap((a) => a.runs.filter((r) => ['working', 'needs_you'].includes(r.status)));
}
function samBadge(data) {
  const runs = activeSamRuns(data);
  document.querySelectorAll('[data-sam-badge]').forEach((el) => {
    el.hidden = !runs.length;
    el.textContent = String(runs.length);
    el.title = runs.length + ' active background runs';
    el.parentElement.setAttribute('aria-label', runs.length ? 'Agents · ' + el.title : 'Agents');
  });
}
async function loadSam() {
  if (!samOn()) return null;
  if (!samRefresh)
    samRefresh = api(samPath)
      .then((data) => {
        samSnapshot = data;
        samBadge(data);
        paintSourceAssignments(data);
        return data;
      })
      .finally(() => {
        samRefresh = null;
      });
  return samRefresh;
}
function samForm(title, fields, submit, save) {
  const scrim = document.createElement('div'),
    sh = document.createElement('div');
  scrim.className = 'scrim';
  sh.className = 'sheet';
  sh.innerHTML =
    '<h2>' +
    esc(title) +
    '</h2><form class="sam-form">' +
    fields +
    '<p role="alert"></p><button class="chip" type="button" data-close>Cancel</button> <button class="chip primary" type="submit">' +
    esc(submit) +
    '</button></form>';
  mountSheet(scrim, sh);
  sh.querySelector('[data-close]').onclick = () => closeCurrentSheet?.();
  const form = sh.querySelector('form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      await save(Object.fromEntries(new FormData(form)));
      closeCurrentSheet?.();
      await refreshSamView();
    } catch (err) {
      form.querySelector('[role=alert]').textContent = err.message;
      btn.disabled = false;
    }
  };
}
function samPermissions(selected, inherited, inheritedLabel) {
  const mode = nextApprovalMode({ approvalMode: inherited });
  const value = selected === 'full' && !approvalPolicy.allowFullAccess ? 'review' : selected;
  const choices = [['', inheritedLabel + ' (' + permissionLabel(mode) + ')'], ['review', permissionLabel('review')]];
  if (approvalPolicy.allowFullAccess) choices.push(['full', permissionLabel('full')]);
  return '<label>Permissions<select name="approvalMode">' + choices.map(([key, label]) =>
    '<option value="' + key + '"' + (key === value ? ' selected' : '') + '>' + esc(label) + '</option>'
  ).join('') + '</select></label>';
}
function samWorkPermissions(source) {
  const prefs = getPrefs(source || NEW_KEY);
  const mode = source ? nextApprovalMode(prefs) : (samSnapshot?.profile.approvalMode ? '' : prefs.approvalMode);
  return samPermissions(mode, samSnapshot?.profile.approvalMode, 'Agent setting');
}
async function sendSamChat(form) {
  const input = new FormData(form);
  const result = await samPost('/chat', {
    text: input.get('question'), approvalMode: input.get('approvalMode'), clientMessageId: crypto.randomUUID(),
  });
  setPrefs(result.id, { ...getPrefs(result.id), approvalMode: result.approvalMode, approvalModeSource: 'user' });
  return result;
}
function samAssign(source, draft = {}) {
  const when = Date.parse(draft.next);
  const now = new Date(when > Date.now() ? when : Date.now() + 86400000);
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  samForm(
    'Assign a keyword check',
    '<label>Search Console property<input name="property" required value="' +
      esc(draft.property || '') +
      '" placeholder="https://example.com/"></label><label>Keywords<textarea name="keywords" required placeholder="One per line">' +
      esc(draft.keywords || '') +
      '</textarea></label><label>First check, local time<input type="datetime-local" name="next" required value="' +
      now.toISOString().slice(0, 16) +
      '"></label><label>Repeat<select name="repeat"><option value="once">Once</option><option value="daily" ' +
      (draft.repeat === 'daily' ? 'selected' : '') +
      '>Every 24 hours</option></select></label>' + samWorkPermissions(source),
    'Assign',
    async (values) => {
      await samPost('/assignments', { ...values, next: new Date(values.next).toISOString(), source });
      toast('Assigned to ' + (samSnapshot?.profile.name || 'Sam'));
    },
  );
}
function samIdentity(p) {
  const avatar = p.avatarImage
    ? '<img class="sam-avatar" alt="" src="' + esc(p.avatarImage) + '">'
    : esc(p.avatar);
  return avatar + ' ' + esc(p.name);
}
async function samPhoto(file) {
  if (!file || !file.size) return null;
  if (file.size > 5 * 1024 * 1024) throw Error('Choose an image under 5 MB.');
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 80;
    const side = Math.min(image.width, image.height);
    canvas
      .getContext('2d')
      .drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 80, 80);
    return canvas.toDataURL('image/png');
  } finally {
    image.close();
  }
}
function samEdit(p) {
  samForm(
    'Agent settings',
    '<label>Name<input name="name" required maxlength="40" value="' +
      esc(p.name) +
      '"></label><label>Avatar (emoji or initials)<input name="avatar" maxlength="16" required value="' +
      esc(p.avatar) +
      '"></label><label>Avatar photo<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label><label><input type="checkbox" name="resetPhoto"> Use emoji only</label><label>Duties<textarea name="duty" required>' +
      esc(p.duty) +
      '</textarea></label><label>Engine<select name="engine">' +
      ['claude', 'codex']
        .map((e) => '<option ' + (e === p.engine ? 'selected' : '') + '>' + e + '</option>')
        .join('') +
      '</select></label><label>Model<input name="model" placeholder="Engine default" value="' +
      esc(p.model) +
      '"></label><label>Reasoning<select name="effort">' +
      ['', 'low', 'medium', 'high', 'xhigh', 'max']
        .map(
          (e) =>
            '<option value="' +
            e +
            '" ' +
            (e === p.effort ? 'selected' : '') +
            '>' +
            (e || 'Engine default') +
            '</option>',
        )
        .join('') +
      '</select></label>' + samPermissions(p.approvalMode, null, 'Pocket default'),
    'Save',
    async ({ photo, resetPhoto, ...values }) =>
      samPost('/profile', {
        ...values,
        avatarImage: resetPhoto ? null : (await samPhoto(photo)) || p.avatarImage,
      }),
  );
}
function samRunRow(r) {
  const label = samStatus(r) + ' · ' + samWhen(r.startedAt);
  return (
    '<li>' +
    (r.conversation ? '<a href="' + esc(samUrl(r.conversation)) + '">' + esc(label) + '</a>' : esc(label)) +
    (r.summary ? '<p>' + esc(r.summary) + '</p>' : '') +
    '</li>'
  );
}
async function refreshSamView() {
  const data = await loadSam(),
    main = document.querySelector('#sam-main');
  if (!main || !data) return;
  const { profile: p, assignments, chats } = data,
    runs = activeSamRuns(data);
  const inherited = main.querySelector('[data-sam-chat] option[value=""]');
  if (inherited) inherited.textContent = 'Agent setting (' + permissionLabel(nextApprovalMode(p)) + ')';
  main.querySelector('[data-sam-name]').innerHTML = samIdentity(p);
  main.querySelector('[data-sam-duty]').textContent = p.duty;
  main.querySelector('[data-sam-status]').textContent = runs.length
    ? runs.length +
      ' background run' +
      (runs.length === 1 ? '' : 's') +
      ' · ' +
      (runs.some((r) => r.status === 'needs_you') ? 'Needs your input' : 'Working')
    : 'No background work running';
  const body = main.querySelector('[data-sam-items]');
  const list = assignments
    .map(
      (a) =>
        '<article class="sam-assignment"><strong>' +
        esc(a.keywords.join(', ')) +
        '</strong><p>' +
        esc(a.property) +
        '</p><p>' +
        esc(
          a.paused
            ? 'Paused'
            : a.held
              ? 'Held · ' + a.held
              : (a.next ? (a.repeat === 'daily' ? 'Every 24 hours · Next ' : 'Next ') : '') + samWhen(a.next),
        ) +
        '</p>' +
        (a.runs.length ? '<ul>' + samRunRow(a.runs[0]) + '</ul>' : '') +
        '<button class="chip" data-action="run" ' +
        (a.paused ? 'disabled' : '') +
        ' data-id="' +
        a.id +
        '">Run now</button> <button class="chip" data-action="' +
        (a.paused ? 'resume' : 'pause') +
        '" data-id="' +
        a.id +
        '">' +
        (a.paused ? 'Resume' : 'Pause') +
        '</button> <button class="chip" data-action="reschedule" data-id="' +
        a.id +
        '">Reschedule</button>' +
        (a.source ? ' <a href="' + esc(samUrl(a.source)) + '">Source conversation</a>' : '') +
        '</article>',
    )
    .join('');
  const history = assignments
    .flatMap((a) =>
      a.runs.map((r) => ({
        at: r.startedAt,
        html: samRunRow({ ...r, summary: a.keywords.join(', ') + (r.summary ? ' · ' + r.summary : '') }),
      })),
    )
    .concat(
      chats.map((c) => ({
        at: c.at,
        html: '<li><a href="' + esc(samUrl(c.id)) + '">' + esc(c.title) + '</a> · Chat</li>',
      })),
    )
    .sort((a, b) => b.at.localeCompare(a.at));
  const html =
    samSection === 'Assignments'
      ? list || '<p>No assignments yet.</p>'
      : samSection === 'History'
        ? '<ul>' +
          history.map((x) => x.html).join('') +
          '</ul>' +
          (history.length ? '' : '<p>No conversations or runs yet.</p>')
        : '<ul>' +
          chats
            .slice(0, 8)
            .map((c) => '<li><a href="' + esc(samUrl(c.id)) + '">' + esc(c.title) + '</a></li>')
            .join('') +
          '</ul>';
  if (body.innerHTML !== html) body.innerHTML = html;
  body.querySelectorAll('[data-action]').forEach(
    (b) =>
      (b.onclick = async () => {
        const path = '/assignments/' + b.dataset.id,
          action = b.dataset.action;
        if (action === 'reschedule')
          return samForm(
            'Reschedule check',
            '<label>Next check, local time<input type="datetime-local" name="next" required></label>' +
              samPermissions(assignments.find(a => a.id === b.dataset.id)?.approvalMode, p.approvalMode, 'Agent setting'),
            'Save',
            (v) => samPost(path, { action, next: new Date(v.next).toISOString(), approvalMode: v.approvalMode }),
          );
        b.disabled = true;
        try {
          await samPost(path, { action });
          await refreshSamView();
        } catch (e) {
          toast(e.message);
        } finally {
          b.disabled = false;
        }
      }),
  );
}
async function renderSam() {
  if (!samSnapshot) await loadSam().catch(() => {});
  Voice.onLeave?.();
  const col =
    '<header class="bar"><a class="icon" href="#/" aria-label="Back to conversations">' +
    IC.back +
    '</a><h1>Agents</h1></header><main class="scroll projects-view" id="sam-main"><h2 data-sam-name>Sam</h2><p data-sam-duty></p><p role="status" data-sam-status>Loading…</p><div class="sam-actions"><button class="chip" data-sam-assign>Assign work</button><button class="chip" data-sam-edit>Settings</button></div><nav class="sam-actions" aria-label="Agent views">' +
    ['Chat', 'Assignments', 'History']
      .map((t) => '<button class="chip" data-sam-section="' + t + '">' + t + '</button>')
      .join('') +
    '</nav><form class="sam-form" data-sam-chat><label>Start a discussion<textarea required name="question" rows="2"></textarea></label>' + samWorkPermissions(null) + '<button class="chip primary">Send</button></form><div data-sam-items></div></main>';
  app.innerHTML = withShell(col);
  wireShell();
  if (!PANE && !SOLO) rememberOpenView('agents', 'Agents');
  const main = $('#sam-main');
  const select = () => {
    main.querySelector('[data-sam-chat]').hidden = samSection !== 'Chat';
    main
      .querySelectorAll('[data-sam-section]')
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.samSection === samSection)));
  };
  main.querySelectorAll('[data-sam-section]').forEach(
    (b) =>
      (b.onclick = () => {
        samSection = b.dataset.samSection;
        select();
        refreshSamView().catch((e) => toast(e.message));
      }),
  );
  select();
  main.querySelector('[data-sam-assign]').onclick = () => samAssign(null);
  main.querySelector('[data-sam-edit]').onclick = () => samSnapshot && samEdit(samSnapshot.profile);
  main.querySelector('[data-sam-chat]').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const r = await sendSamChat(e.target);
      location.hash = samUrl(r.id);
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  };
  try {
    await refreshSamView();
  } catch (e) {
    main.querySelector('[data-sam-status]').textContent = e.message;
  }
}
setInterval(() => {
  if (!document.hidden && samOn()) refreshSamView().catch(() => {});
}, 8000);

function paintSourceAssignments(data) {
  const el = document.querySelector('[data-sam-source]');
  if (!el) return;
  const assigned = data.assignments.filter((a) => a.source === chatId);
  const active = activeSamRuns(data);
  const elsewhere =
    active.length && !assigned.some((a) => a.runs.some((r) => active.some((w) => w.run === r.run)))
      ? '<a class="chip" href="#/agents?view=assignments">' +
        esc(
          data.profile.avatar +
            ' ' +
            data.profile.name +
            ' · ' +
            active.length +
            ' active background ' +
            (active.length === 1 ? 'run' : 'runs'),
        ) +
        '</a>'
      : '';
  const html =
    elsewhere +
    assigned
      .map((a) => {
        const r = a.runs[0],
          label = r ? samStatus(r.status) : a.paused ? 'Paused' : samWhen(a.next);
        return (
          '<a class="chip" href="' +
          esc(r?.conversation ? samUrl(r.conversation) : samHome) +
          '">' +
          esc(data.profile.avatar + ' ' + data.profile.name + ' · ' + a.keywords.join(', ') + ' · ' + label) +
          '</a>'
        );
      })
      .join('');
  if (el.innerHTML !== html) el.innerHTML = html;
}
async function samPanel(source) {
  const { profile, chats } = await loadSam();
  const scrim = document.createElement('div'),
    sh = document.createElement('div');
  scrim.className = 'scrim';
  sh.className = 'sheet';
  sh.innerHTML =
    '<h2>' +
    samIdentity(profile) +
    '</h2><p>' +
    esc(profile.duty) +
    '</p><button class="chip" data-assign>Assign a keyword check</button> <a class="chip" href="#/agents">Open agent</a>' +
    '<form class="sam-form"><label>Ask a question<textarea name="question" required></textarea></label>' + samWorkPermissions(source) + '<button class="chip primary">Send</button></form><div data-thread></div>' +
    (chats[0] ? '<a href="' + esc(samUrl(chats[0].id)) + '">Resume last discussion</a>' : '');
  mountSheet(scrim, sh);
  sh.querySelector('[data-assign]').onclick = () => samAssign(source);
  sh.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target,
      btn = form.querySelector('button');
    btn.disabled = true;
    try {
      const r = await sendSamChat(form);
      form.hidden = true;
      const thread = sh.querySelector('[data-thread]'),
        url = samUrl(r.id);
      thread.innerHTML =
        '<a class="chip" href="' +
        esc(url) +
        '">Open conversation in tab</a><iframe title="Agent conversation" class="sam-thread"></iframe>';
      thread.querySelector('iframe').src = '/?solo=1' + url;
    } catch (err) {
      toast(err.message);
      btn.disabled = false;
    }
  };
}
