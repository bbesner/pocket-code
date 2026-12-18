// A stand-in for the chrome.* extension APIs so the popup and Options render in an ordinary browser tab (design
// checks and screenshots). Sample data only, and never part of the extension: serve.mjs adds it to the pages it serves.
//   ?pocket=attention|quiet|paused|signin|unpaired|unreachable   pretend this browser is paired with a Pocket at
//                                                                https://pocket.example that answers that way;
//                                                                without it the pages are not connected
//   ?page=none                                                   the active tab is not a web page (chrome://newtab)
//   ?tasks=off | ?tasks=refused                                  Tasks is off on that Pocket (its status says so, and New task
//                                                                is not offered); or it was switched off after the popup read
//                                                                the status, so a task is refused
//   ?task=existing                                               a task sent joins one already open (Pocket Code 1.155)
//   ?chat=open|long|url                                          a conversation is open in a Pocket tab ("Fabrikam camera
//                                                                outage", a title too long for the popup, or one with
//                                                                no spaces in it); without it none is, and the popup's
//                                                                dropdown says Choose a conversation
//   ?chosen=1                                                    that conversation was chosen from the list earlier (no
//                                                                Pocket tab shows it)
//   ?engine=other                                                the conversation is on an engine that can't control Chrome
//   ?moved=1                                                     the tab went to another page while the popup was open
//   ?pick=empty|fail|old                                         Pocket has no conversations, cannot list them, or is older than 1.142
//   ?include=off                                                 "Include the page's text and a screenshot" unticked
//   ?read=none                                                   the page cannot be read (no text, no screenshot)
//   ?attach=fail                                                 Pocket no longer has the open conversation (404)
//   ?slow=1 | ?slow=read                                         sends and attaches never answer, or the page is never
//                                                                read (the "…" lines)
//   ?lent=tab|chrome|agent                                       this tab, all of Chrome or an agent browser is lent to
//                                                                "Fabrikam camera outage" (with a short activity list)
//   ?holder=other                                                what is lent belongs to another conversation
//                                                                ("Northwind NVR swap"), not the one open in Pocket
//   ?ask=use|list|chrome|agent                                   Pocket is asking for this tab, the tab list, all of
//                                                                Chrome or an agent browser
//   ?held=1                                                      (0.5.1) what is lent, or asked for, is for a New
//                                                                conversation box in Pocket that has not been sent
//   ?all=on                                                      Chrome holds the all-sites permission
//   ?inc=on                                                      Allow in Incognito is on for the extension
//   ?lists=1                                                     a block list and a look-only list are saved
//   ?note=private|incognito                                      what the last click said (a private window is open;
//                                                                Allow in Incognito is off)
//   ?site=blocked|look                                           the active tab is on the block list or the look-only list
(() => {
  const params = new URLSearchParams(location.search);
  const listeners = () => { const fns = []; return { addListener: fn => fns.push(fn), removeListener: fn => fns.splice(fns.indexOf(fn), 1), fire: (...a) => fns.forEach(fn => fn(...a)) }; };
  const log = (...a) => { (window.__calls ||= []).push(a); };
  window.close = () => log('window.close');

  const state = params.get('pocket');
  const base = 'https://pocket.example';
  const lent = params.get('lent'), asking = params.get('ask'), now = Date.now();
  const lists = params.get('lists') || params.get('site');
  const attachId = 'ta_previewpreview';
  // ?chat=url: the conversation's name is one unbroken run, wherever it is shown.
  const plainName = params.get('chat') === 'url' ? 'https://pocket.example.com/share/3f9c2b7e41d7a9630c1f44e8b7d0c1f445f0c2a9e41d74c1b9a632e8b7d0c1f4477aa01bc' : 'Fabrikam camera outage';
  const waits = params.get('held') === '1'; // given in Pocket's New conversation box: nothing controls it until the first message
  const heldBy = waits ? { session: 'draft-5f0c2a9e41d74c1b9a632e8b', conversation: 'A new conversation', held: true }
    : params.get('holder') === 'other' ? { session: '9b1d7e30-5a2c-4f6e-8d14-0c3a6b9e2f71', conversation: 'Northwind NVR swap' }
    : { session: '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44', conversation: plainName };
  const seed = {
    ...(state ? { pocket: { base, token: 'pbt_' + 'a'.repeat(43), name: 'Office desktop' } } : {}),
    ...(params.get('include') === 'off' ? { pocketInclude: false } : {}),
    pocketListsV: 2,
    ...(lists ? { pocketNever: '*.bankofamerica.com\n*.chase.com\nbooks.zoho.com/app/billing', pocketLook: 'mail.google.com\nbooks.zoho.com' } : {}),
    ...(lent ? { pocketAttaches: { [attachId]: lent === 'tab'
      ? { id: attachId, tabId: 2, windowId: 1, site: 'www.example.com', pattern: 'https://www.example.com/*', ...heldBy, since: now - 14 * 60_000, boot: 'preview' }
      : { id: attachId, mode: lent, tabId: lent === 'agent' ? 41 : 2, windowId: lent === 'agent' ? 9 : 1, site: '', pattern: '<all_urls>', ...heldBy, since: now - 14 * 60_000, boot: 'preview', opened: lent === 'agent' ? [41] : [] } } } : {}),
  };
  const sessionSeed = {
    pocketBoot: 'preview',
    ...(asking ? { pocketAsks: { tr_preview: { id: 'tr_preview', kind: asking, ...(waits ? heldBy : { session: '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44', conversation: plainName }),
      ...(asking === 'use' ? { tabId: 2, site: 'www.example.com', title: 'How to size a PoE switch for a 16-camera system' } : { tabId: null, site: '', title: '' }), at: now - 20_000 } } } : {}),
    ...(params.get('note') ? { pocketTabNote: { tabId: null, tone: 'err', at: now - 2000, text: params.get('note') === 'private'
      ? 'Close your other private (Incognito) windows first. Chrome keeps one private session for all of them, so an agent browser opened now would be signed in wherever they are.'
      : 'The agent browser is a private window, and Chrome has not let Pocket for Chrome use those yet. Turn on Allow in Incognito for it in Chrome’s settings.' } } : {}),
  };
  const activity = [
    { at: now - 13 * 60_000, did: 'listed the tabs', site: '' },
    { at: now - 12 * 60_000, did: 'switched to a tab', site: 'criticalvue.example.com' },
    { at: now - 11 * 60_000, did: 'read the page', site: 'criticalvue.example.com' },
    { at: now - 9 * 60_000, did: 'clicked “Cameras offline (4)”', site: 'criticalvue.example.com' },
    { at: now - 4 * 60_000, did: 'opened books.zoho.com in a new tab', site: 'books.zoho.com' },
    { at: now - 60_000, did: 'read the page', site: 'books.zoho.com' },
  ];
  const chatId = '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44';
  const chatTitle = params.get('chat') === 'long' ? 'Fabrikam camera outage: P07 keeps dropping after the IDF-X switch swap on Tuesday night'
    : plainName;
  // Pocket's newest conversations, as GET /api/bridge/conversations lists them.
  const recent = [
    { session: chatId, title: chatTitle, running: true },
    { session: '9b1d7e30-5a2c-4f6e-8d14-0c3a6b9e2f71', title: 'Northwind NVR swap', running: false },
    { session: '1c7e5b2a-93f4-4d08-b6a1-7e2f9c4d5a10', title: 'Adatum quote QT-000204: confirm the camera count', running: false },
    { session: '6a0f3d9c-2b71-4e85-9c3d-41b8e7f2a6c3', title: 'Acme NVR firmware check', running: false },
    { session: 'e42b8c17-7d5a-4f39-a1e6-0b9c3d8f5e27', title: 'March invoices: which folder do they go in', running: false },
    { session: '3f9a1d6e-8c24-4b70-95d2-c6e1a7b40f88', title: 'SCK product photos for the 4K turret', running: false },
  ];
  if (params.get('engine') === 'other') recent[0].noControl = 'OpenRouter conversations can\'t control Chrome.';
  if (params.get('chosen')) sessionSeed.pocketTarget = { session: chatId, title: chatTitle, at: now };
  const pocketTab = { id: 7, windowId: 3, index: 0, lastAccessed: Date.now() - 60_000, title: 'Pocket', url: base + (params.get('chat') ? '/#/chat/' + chatId : '/#/') };
  const statuses = {
    attention: { counts: { running: 2, waiting: 2, approvals: 1, questions: 0 }, waiting: [{ title: 'Adatum quote QT-000204: confirm the camera count', path: '/#/chat/1c7e5b2a-93f4-4d08-b6a1-7e2f9c4d5a10' }, { title: 'Acme NVR firmware check', path: '/#/chat/6a0f3d9c-2b71-4e85-9c3d-41b8e7f2a6c3' }], tasks: { open: 12, due: 3 }, inbox: { new: 4 }, paused: false },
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
    if (state === 'unpaired') return json(401, { error: 'This browser is not connected to this Pocket, or it was disconnected in Pocket.', code: 'bad_token' });
    const where = new URL(String(url)).pathname;
    if (where === '/api/bridge/status') return json(200, { ok: true, version: params.get('pick') === 'old' ? '1.137.0' : '1.142.0', device: { id: 'bd-00000001', name: 'Office desktop' }, checkedAt: Date.now(), ...(statuses[state] || statuses.attention), ...(params.get('tasks') === 'off' ? { tasks: null } : {}) });
    if (where.startsWith('/api/bridge/tab/') && (init.method || 'GET') === 'GET') {
      if (!lent) return json(404, { error: 'Pocket no longer controls that tab.', code: 'no_tab' });
      const wide = lent !== 'tab';
      return json(200, { ok: true, paused: state === 'paused', conversation: { session: heldBy.session, title: heldBy.conversation, ...(waits ? { draft: true } : { path: '/#/chat/' + heldBy.session }) },
        attach: { id: attachId, mode: lent, session: heldBy.session, deviceName: 'Office desktop', tabId: 2, site: wide ? (waits ? '' : 'books.zoho.com') : 'www.example.com', title: wide ? (waits ? '' : 'Invoices · Zoho Books') : 'How to size a PoE switch for a 16-camera system', since: now - (waits ? 2 : 14) * 60_000, actions: waits ? 0 : wide ? 6 : 2, last: waits ? '' : 'read the page', ...(waits ? { held: true } : {}) },
        log: waits ? [] : wide ? activity : activity.slice(2, 4).map(l => ({ ...l, site: 'www.example.com' })) });
    }
    if (where.startsWith('/api/bridge/conversation/')) {
      const id = decodeURIComponent(where.split('/').pop());
      if (waits && id === heldBy.session) return json(200, { ok: true, session: id, title: heldBy.conversation, draft: true });
      const known = recent.find(c => c.session === id);
      return known ? json(200, { ok: true, session: id, title: known.title, ...(known.noControl ? { noControl: known.noControl } : {}) }) : json(404, { error: 'There is no such conversation in Pocket.', code: 'no_conversation' });
    }
    if (where === '/api/bridge/conversations') {
      if (params.get('pick') === 'old') return new Response('<!DOCTYPE html><pre>Cannot GET /api/bridge/conversations</pre>', { status: 404, headers: { 'content-type': 'text/html' } }); // Express's own page: no such route
      if (params.get('pick') === 'fail') return json(503, { error: 'Pocket\'s conversations are unavailable. Please retry.', code: 'unavailable' });
      return json(200, { ok: true, conversations: params.get('pick') === 'empty' ? [] : recent });
    }
    if (params.get('slow') && params.get('slow') !== 'read') await new Promise(() => {});
    const sent = JSON.parse(init.body || '{}');
    const carried = { text: Boolean(sent.page?.text), shot: Boolean(sent.page?.shot) };
    if (where === '/api/bridge/attach') {
      if (params.get('attach') === 'fail') return json(404, { error: 'That conversation is not on this Pocket, or it is too old to attach to. Open it in Pocket and try again.', code: 'no_conversation' });
      return json(201, { ok: true, session: sent.session, title: recent.find(c => c.session === sent.session)?.title || chatTitle, path: '/#/chat/' + sent.session, files: [{ name: 'page-www.example.com.md' }, ...(sent.page?.shot ? [{ name: 'page-www.example.com.jpg' }] : [])] });
    }
    if (sent.kind === 'task' && params.get('tasks')) return json(409, { error: 'Tasks is off on this Pocket. Turn it on in Settings → Features, or make this a new conversation.', code: 'tasks_off' });
    if (sent.kind === 'task' && params.get('task') === 'existing') return json(200, { ok: true, kind: 'task', id: 't1', path: '/#/tasks', existing: true });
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
    : params.get('site') === 'blocked' ? { id: 2, windowId: 1, index: 1, title: 'Accounts · Bank of America', url: 'https://secure.bankofamerica.com/myaccounts/' }
    : params.get('site') === 'look' ? { id: 2, windowId: 1, index: 1, title: 'Inbox (3) · Gmail', url: 'https://mail.google.com/mail/u/0/' }
    : { id: 2, windowId: 1, index: 1, title: 'How to size a PoE switch for a 16-camera system', url: 'https://www.example.com/guides/poe-switch-sizing' };
  const holds = new Set(['https://pocket.example/*', ...(params.get('all') === 'on' || (lent && lent !== 'tab') ? ['<all_urls>'] : []), ...(lent === 'tab' ? ['https://www.example.com/*'] : [])]);
  const permAdded = listeners(), permRemoved = listeners();
  let gmail = params.get('gmail') || '', block = params.get('block') || '';

  window.chrome = {
    runtime: {
      id: 'previewpreviewpreviewpreviewprev',
      getURL: p => p,
      getManifest: () => ({ version: '0.2.0' }),
      // Answered in a later task, as Chrome does: by then the click that sent it is over (its currentTarget is null).
      sendMessage: async msg => {
        log('sendMessage', msg); await new Promise(r => setTimeout(r, 0));
        // 0.7.0: the Gmail rows of Options (?gmail=on|blocked).
        if (msg?.type === 'gmailOn') gmail = 'on'; if (msg?.type === 'gmailOff') gmail = '';
        // 0.9.0: and Block email trackers (?block=on|paused).
        if (msg?.type === 'gmailBlockOn') block = 'on'; if (msg?.type === 'gmailBlockOff') block = '';
        const blocking = block !== '' && gmail !== 'blocked';
        if (/^gmail(State|On|Off|BlockOn|BlockOff)$/.test(msg?.type || '')) return { ok: true, value: { on: gmail === 'on', wanted: gmail === 'on', allowed: gmail === 'on' || blocking, blocked: gmail === 'blocked', connected: Boolean(seed.pocket),
          block: { on: blocking, wanted: block !== '', pausedUntil: blocking && block === 'paused' ? new Date().setHours(15, 40, 0, 0) + 864e5 : 0 } } };
        return { ok: true };
      },
      openOptionsPage: () => log('openOptionsPage'),
      onMessage: listeners(),
    },
    storage: { local: area('local', seed), session: area('session', sessionSeed), sync: area('sync', {}), onChanged },
    extension: { isAllowedIncognitoAccess: async () => params.get('inc') === 'on' || lent === 'agent' },
    commands: { getAll: async () => [{ name: 'take-back', shortcut: 'Alt+Shift+K', description: 'Take back control of Chrome from Pocket' }, { name: 'attach-screenshot', shortcut: params.get('shot') === 'unset' ? '' : 'Alt+Shift+S', description: 'Attach a screenshot of this tab to Pocket' },
      { name: 'add-to-inbox', shortcut: params.get('gmailkey') === 'unset' ? '' : 'Alt+Shift+M', description: 'In Gmail: add the conversation to your Pocket Inbox' }] },
    tabs: {
      query: async q => (q.active ? [{ ...page }] : q.url ? [{ ...pocketTab }] : []),
      get: async id => (id === page.id ? { ...page, active: true, ...(params.get('moved') ? { title: 'Another page', url: 'https://www.example.com/somewhere-else' } : {}) } : id === pocketTab.id ? { ...pocketTab } : Promise.reject(new Error('No tab with id: ' + id + '.'))),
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
    permissions: {
      contains: async o => (o.permissions || []).every(p => p !== 'tabs' || params.get('tabs') === 'on') && (o.origins || []).every(x => holds.has(x) || (holds.has('<all_urls>'))),
      request: async o => { log('permissions.request', o); for (const x of o.origins || []) holds.add(x); permAdded.fire(o); return true; },
      remove: async o => { log('permissions.remove', o); for (const x of o.origins || []) holds.delete(x); permRemoved.fire(o); return true; },
      onAdded: permAdded, onRemoved: permRemoved,
    },
    action: { setBadgeText: async o => log('badge', o), setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, setTitle: async o => log('title', o) },
  };
})();
