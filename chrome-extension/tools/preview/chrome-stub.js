// A stand-in for the chrome.* extension APIs so the popup and Options render in an ordinary browser tab (design
// checks and screenshots). Sample data only, and never part of the extension: serve.mjs adds it to the pages it serves.
//   ?pocket=attention|quiet|paused|signin|unpaired|unreachable   pretend this browser is paired with a Pocket at
//                                                                https://pocket.example that answers that way;
//                                                                without it the pages are not connected
//   ?page=none                                                   the active tab is not a web page (chrome://newtab)
//   ?tasks=off                                                   Pocket refuses tasks (Tasks is off there)
(() => {
  const params = new URLSearchParams(location.search);
  const listeners = () => { const fns = []; return { addListener: fn => fns.push(fn), removeListener: fn => fns.splice(fns.indexOf(fn), 1), fire: (...a) => fns.forEach(fn => fn(...a)) }; };
  const log = (...a) => { (window.__calls ||= []).push(a); };
  window.close = () => log('window.close');

  const state = params.get('pocket');
  const base = 'https://pocket.example';
  const seed = state ? { pocket: { base, token: 'pbt_' + 'a'.repeat(43), name: 'Office desktop' } } : {};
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
    if (String(url).endsWith('/api/bridge/status')) return json(200, { ok: true, version: '1.136.0', device: { id: 'bd-00000001', name: 'Office desktop' }, checkedAt: Date.now(), ...(statuses[state] || statuses.attention) });
    const sent = JSON.parse(init.body || '{}');
    if (sent.kind === 'task' && params.get('tasks') === 'off') return json(409, { error: 'Tasks is off on this Pocket. Turn it on in Settings → Features, or send this as a conversation.', code: 'tasks_off' });
    return json(201, sent.kind === 'task' ? { ok: true, kind: 'task', id: 't1', path: '/#/tasks' } : { ok: true, kind: 'start', id: 'abcdef012345', path: '/#/start/abcdef012345' });
  };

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
      getManifest: () => ({ version: '0.1.0' }),
      sendMessage: async msg => { log('sendMessage', msg); return { ok: true }; },
      openOptionsPage: () => log('openOptionsPage'),
      onMessage: listeners(),
    },
    storage: { local: area('local', seed), session: area('session', {}), sync: area('sync', {}), onChanged },
    tabs: {
      query: async q => (q.active ? [{ ...page }] : []),
      update: async (...a) => { log('tabs.update', ...a); return {}; },
      create: async o => { log('tabs.create', o); return { id: 99 }; },
    },
    windows: { update: async (...a) => log('windows.update', ...a) },
    permissions: { contains: async () => true, request: async o => { log('permissions.request', o); return true; }, remove: async o => { log('permissions.remove', o); return true; } },
    action: { setBadgeText: async o => log('badge', o), setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, setTitle: async o => log('title', o) },
  };
})();
