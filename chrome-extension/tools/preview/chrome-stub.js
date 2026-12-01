// A stand-in for the chrome.* extension APIs so the popup and Options render in an ordinary browser tab (design
// checks and screenshots). Sample data only, and never part of the extension: serve.mjs adds it to the pages it serves.
//   ?pocket=attention|quiet|paused|signin|unpaired|unreachable   pretend this browser is paired with a Pocket at
//                                                                https://pocket.example that answers that way;
//                                                                without it the pages are not connected
//   ?page=none                                                   the active tab is not a web page (chrome://newtab)
//   ?tasks=off                                                   Pocket refuses tasks (Tasks is off there)
//   ?chat=open|long                                              a conversation is open in a Pocket tab ("Lox Club camera
//                                                                outage", or a title too long for the popup)
//   ?include=off                                                 "Include the page's text and a screenshot" unticked
//   ?read=none                                                   the page cannot be read (no text, no screenshot)
//   ?attach=fail                                                 Pocket no longer has the open conversation (404)
//   ?slow=1 | ?slow=read                                         sends and attaches never answer, or the page is never
//                                                                read (the "…" lines)
(() => {
  const params = new URLSearchParams(location.search);
  const listeners = () => { const fns = []; return { addListener: fn => fns.push(fn), removeListener: fn => fns.splice(fns.indexOf(fn), 1), fire: (...a) => fns.forEach(fn => fn(...a)) }; };
  const log = (...a) => { (window.__calls ||= []).push(a); };
  window.close = () => log('window.close');

  const state = params.get('pocket');
  const base = 'https://pocket.example';
  const seed = {
    ...(state ? { pocket: { base, token: 'pbt_' + 'a'.repeat(43), name: 'Office desktop' } } : {}),
    ...(params.get('include') === 'off' ? { pocketInclude: false } : {}),
  };
  const chatId = '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44';
  const chatTitle = params.get('chat') === 'long' ? 'Lox Club camera outage: P22 keeps dropping after the IDF-D switch swap on Tuesday night' : 'Lox Club camera outage';
  const pocketTab = { id: 7, windowId: 3, index: 0, lastAccessed: Date.now() - 60_000, title: 'Pocket', url: base + (params.get('chat') ? '/#/chat/' + chatId : '/#/') };
  const statuses = {
    attention: { counts: { running: 2, waiting: 2, approvals: 1, questions: 0 }, waiting: [{ title: 'Yamato quote QT-011204: confirm the camera count', path: '/#/chat/abc' }, { title: 'Oaks NVR firmware check', path: '/#/chat/def' }], tasks: { open: 12, due: 3 }, inbox: { new: 4 }, paused: false },
    quiet: { counts: { running: 0, waiting: 0, approvals: 0, questions: 0 }, waiting: [], tasks: { open: 12, due: 0 }, inbox: { new: 0 }, paused: false },
    paused: { counts: { running: 0, waiting: 1, approvals: 0, questions: 1 }, waiting: [{ title: 'Which folder for the March invoices?', path: '/#/chat/ghi' }], tasks: { open: 12, due: 0 }, inbox: { new: 0 }, paused: true },
  };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, init = {}) => {
    // The stubbed Pocket is one origin; anything else is the preview's own files.
    let origin = '';
    try { origin = new URL(String(url), location.href).origin; } catch {}
    if (origin !== base) return realFetch(url, init);
    log('fetch', String(url), init.method || 'GET', init.body || '');
    await new Promise(r => setTimeout(r, 120));
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (state === 'unreachable') throw new TypeError('Failed to fetch');
    if (state === 'signin') return { type: 'opaqueredirect', status: 0, json: async () => { throw new Error('redirect'); } };
    if (state === 'unpaired') return json(401, { error: 'This browser is not paired with this Pocket.', code: 'bad_token' });
    const where = new URL(String(url)).pathname;
    if (where === '/api/bridge/status') return json(200, { ok: true, version: '1.136.0', device: { id: 'bd-00000001', name: 'Office desktop' }, checkedAt: Date.now(), ...(statuses[state] || statuses.attention) });
    if (where.startsWith('/api/bridge/conversation/')) {
      const id = decodeURIComponent(where.split('/').pop());
      return id === chatId ? json(200, { ok: true, session: id, title: chatTitle }) : json(404, { error: 'There is no such conversation in Pocket.', code: 'no_conversation' });
    }
    if (params.get('slow') && params.get('slow') !== 'read') await new Promise(() => {});
    const sent = JSON.parse(init.body || '{}');
    const carried = { text: Boolean(sent.page?.text), shot: Boolean(sent.page?.shot) };
    if (where === '/api/bridge/attach') {
      if (params.get('attach') === 'fail') return json(404, { error: 'That conversation is no longer in Pocket. Open it again, then add the page.', code: 'no_conversation' });
      return json(201, { ok: true, session: sent.session, title: chatTitle, path: '/#/chat/' + sent.session, files: [{ name: 'page-www.example.com.md' }, ...(sent.page?.shot ? [{ name: 'page-www.example.com.jpg' }] : [])] });
    }
    if (sent.kind === 'task' && params.get('tasks') === 'off') return json(409, { error: 'Tasks is off on this Pocket. Turn it on in Settings → Features, or send this as a conversation.', code: 'tasks_off' });
    return json(201, sent.kind === 'task' ? { ok: true, kind: 'task', id: 't1', path: '/#/tasks', carried } : { ok: true, kind: 'start', id: 'abcdef012345', path: '/#/start/abcdef012345', carried });
  };
  // A small picture of "the tab", as captureVisibleTab would give it.
  const fakeShot = () => {
    const c = document.createElement('canvas');
    c.width = 640; c.height = 400;
    const g = c.getContext('2d');
    g.fillStyle = '#e8e2da'; g.fillRect(0, 0, 640, 400);
    g.fillStyle = '#28221e'; g.fillRect(40, 40, 360, 28);
    return c.toDataURL('image/jpeg', 0.7);
  };
  const unreadable = params.get('read') === 'none';

  const onChanged = listeners();
  const area = (name, seedData) => {
    const data = { ...seedData };
    const changed = keys => onChanged.fire(Object.fromEntries(keys.map(k => [k, { newValue: data[k] }])), name);
    return {
      get: async keys => {
        if (keys == null) return { ...data };
        const out = {};
        for (const k of [].concat(typeof keys === 'object' && !Array.isArray(keys) ? Object.keys(keys) : keys)) if (k in data) out[k] = structuredClone(data[k]);
        return out;
      },
      set: async patch => { Object.assign(data, structuredClone(patch)); changed(Object.keys(patch)); },
      remove: async keys => { const ks = [].concat(keys).filter(k => k in data); for (const k of ks) delete data[k]; if (ks.length) changed(ks); },
    };
  };
  const page = params.get('page') === 'none'
    ? { id: 2, windowId: 1, index: 1, title: 'New Tab', url: 'chrome://newtab/' }
    : { id: 2, windowId: 1, index: 1, title: 'How to size a PoE switch for a 16-camera system', url: 'https://www.example.com/guides/poe-switch-sizing' };

  window.chrome = {
    runtime: {
      id: 'previewpreviewpreviewpreviewprev',
      getURL: p => p,
      getManifest: () => ({ version: '0.2.0' }),
      sendMessage: async msg => { log('sendMessage', msg); return { ok: true }; },
      openOptionsPage: () => log('openOptionsPage'),
      onMessage: listeners(),
    },
    storage: { local: area('local', seed), session: area('session', {}), sync: area('sync', {}), onChanged },
    tabs: {
      query: async q => (q.active ? [{ ...page }] : q.url ? [{ ...pocketTab }] : []),
      update: async (...a) => { log('tabs.update', ...a); return {}; },
      create: async o => { log('tabs.create', o); return { id: 99 }; },
      captureVisibleTab: async (...a) => { log('captureVisibleTab', ...a); if (unreadable) throw new Error('Cannot access contents of the page.'); return fakeShot(); },
    },
    scripting: {
      executeScript: async o => {
        log('executeScript', o.target);
        if (params.get('slow') === 'read') await new Promise(() => {});
        if (unreadable) throw new Error('Cannot access contents of the page.');
        return [{ result: { text: 'How to size a PoE switch for a 16-camera system\n\nAdd up each camera\'s draw…', cut: false } }];
      },
    },
    windows: { update: async (...a) => log('windows.update', ...a), getAll: async () => [{ id: 1, type: 'normal' }, { id: 3, type: 'app' }] },
    permissions: { contains: async () => true, request: async o => { log('permissions.request', o); return true; }, remove: async o => { log('permissions.remove', o); return true; } },
    action: { setBadgeText: async o => log('badge', o), setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, setTitle: async o => log('title', o) },
  };
})();
