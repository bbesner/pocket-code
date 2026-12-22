// The owner picks the unpacked extension on the computer running Chrome.
// Directory handles and backups stay in this page and are never sent to Pocket.
async function writeChromeRelease(directory, pkg, installed) {
  const paths = new Set();
  const staged = pkg.files.map(({ path, data }) => {
    if (!/^(?:manifest\.json|[a-zA-Z0-9_-]+\.(?:js|html|css)|lib\/[a-zA-Z0-9_-]+\.js|icons\/\d+\.png)$/.test(path) || paths.has(path))
      throw Error('The download contains an unsupported file.');
    paths.add(path);
    return { path, bytes: Uint8Array.from(atob(data), c => c.charCodeAt(0)) };
  });
  const valid = m => m.name === 'Pocket for Chrome' && m.manifest_version === 3 &&
    m.background?.service_worker === 'background.js' && m.action?.default_popup === 'popup.html';
  const incoming = staged.find(f => f.path === 'manifest.json');
  const next = JSON.parse(new TextDecoder().decode(incoming?.bytes));
  if (!valid(next) || next.version !== pkg.version || !paths.has('background.js') || !paths.has('popup.html'))
    throw Error('The download does not match the published extension.');

  let current;
  try {
    const manifest = await directory.getFileHandle('manifest.json');
    current = JSON.parse(await (await manifest.getFile()).text());
    if (!valid(current)) throw Error();
    await directory.getFileHandle('background.js');
    await directory.getFileHandle('popup.html');
  } catch { throw Error('That is not the Pocket for Chrome folder. Nothing changed. Choose the Pocket for Chrome folder from step 1.'); }
  if (current.version !== next.version && installed && current.version !== installed)
    throw Error('That folder has a different version from the one Chrome is running. Nothing changed. Choose the folder from step 1.');
  if (current.version.localeCompare(next.version, 'en', { numeric: true }) > 0)
    throw Error('That folder already contains a newer extension.');

  // Take all backups before replacing any file. Commit the manifest last, so an
  // interrupted update with the old manifest can be retried from the same row.
  const changes = [];
  const subdirs = new Map();
  for (const file of staged.filter(f => f !== incoming).concat(incoming)) {
    const parts = file.path.split('/');
    const name = parts.pop(), sub = parts[0];
    let parent = directory;
    if (sub) {
      if (!subdirs.has(sub)) subdirs.set(sub, await directory.getDirectoryHandle(sub, { create: true }));
      parent = subdirs.get(sub);
    }
    let before = null;
    try {
      const old = await (await parent.getFileHandle(name)).getFile();
      if (old.size > 8 * 1024 * 1024) throw Error('Unexpected file size in the chosen folder.');
      before = new Uint8Array(await old.arrayBuffer());
    } catch (err) { if (err.name !== 'NotFoundError') throw err; }
    if (!before || before.length !== file.bytes.length || !before.every((b,i) => b === file.bytes[i]))
      changes.push({ parent, name, before, bytes: file.bytes });
  }
  async function write(parent, name, bytes) {
    const handle = await parent.getFileHandle(name, { create: true });
    const stream = await handle.createWritable();
    try { await stream.write(bytes); await stream.close(); }
    catch (err) { await stream.abort().catch(() => {}); throw err; }
  }
  const attempted = [];
  try {
    for (const change of changes) {
      attempted.push(change);
      await write(change.parent, change.name, change.bytes);
    }
  } catch {
    let restored = true;
    for (const { parent, name, before } of attempted.reverse()) {
      try { if (before) await write(parent, name, before); else await parent.removeEntry(name); }
      catch (err) { if (err.name !== 'NotFoundError') restored = false; }
    }
    throw Error(restored ? 'The write failed. Your previous files are in place. Try again, or use the ZIP.'
      : 'The write was interrupted. Use the ZIP to put the folder right before you reload Chrome.');
  }
}

// 1.164: the update as three steps, with pictures of Chrome's own buttons. Chrome never says where the extension's
// folder is until you open its Details page, so that is step 1. `chromeFilesReady` remembers the browsers whose new
// files are in place, so the row still asks for Reload when Updates is closed and opened again, and stays when that
// browser is away for a moment.
const chromeFilesReady = new Map();
function chromeUpdateView(root) {
  const rows = new Map();
  let busy = false, first = true, section = null;
  const agent = navigator.userAgent;
  const desktop = !navigator.userAgentData?.mobile && !/Android|iPhone|iPad|Mobile/i.test(agent);
  const canChoose = desktop && window.isSecureContext && !!window.showDirectoryPicker && !!navigator.locks;
  const windows = /Windows/.test(agent);
  const picture = (name, width, height, alt) =>
    `<img class="chrome-step-shot" src="/guide/chrome-${name}.png" width="${width}" height="${height}" alt="${alt}">`;
  const address = '<span class="chrome-address"><code>chrome://extensions</code><button type="button" class="chip" data-copy-address>' + IC.copy + 'Copy</button></span>';

  const steps = name => `<ol class="chrome-steps">
    <li><h4>Find the folder Chrome uses</h4>
      <p>Open an ordinary Chrome window on ${name}. Paste this into the address bar and press Enter.</p>
      ${address}
      <p>On the <b>Pocket for Chrome</b> card, click <b>Details</b>.</p>
      ${picture('details', 424, 184, 'The Pocket for Chrome card in Chrome, with the Details button circled')}
      <p>Scroll down to <b>Source</b> and click the blue path after <b>Loaded from</b>. The folder opens in its own window.</p>
      ${picture('folder', 448, 88, 'The Source section of the Details page, with the path after Loaded from circled')}
      ${windows && canChoose ? '<p>In that window, press <b>Alt+D</b>, then <b>Ctrl+C</b>. That copies the folder’s path for step 2.</p>' : ''}</li>
    <li><h4>Put the new files in that folder</h4>
      ${canChoose ? `<p>${windows ? 'Click <b>Choose the folder</b>. In the window that opens, click the <b>Folder</b> box at the bottom, press <b>Ctrl+V</b>, then click <b>Select Folder</b>.'
        : 'Click <b>Choose the folder</b> and pick the folder from step 1.'} It can look empty there, because that window lists only folders.</p>
      <p>Chrome asks whether Pocket can edit the files. Allow it, and Pocket puts the new version in.</p>
      <div class="cli-update-actions"><button type="button" class="chip set" data-folder>Choose the folder</button></div>
      <p class="chrome-step-result" data-result role="status" aria-live="polite"></p>
      <details class="chrome-zip"><summary>Can’t choose the folder? Use a ZIP</summary>` : ''}
      <p>Download the ZIP and extract it. Copy everything inside it into the folder from step 1, and replace the files already there.</p>
      <div class="cli-update-actions"><a class="chip" data-zip download>Download ZIP</a></div>
      ${canChoose ? '</details>' : ''}</li>
    <li><h4>Reload it in Chrome</h4>
      <p>Go back to <b>chrome://extensions</b> and click the round arrow on the <b>Pocket for Chrome</b> card.</p>
      ${picture('reload', 424, 184, 'The Pocket for Chrome card in Chrome, with the round reload arrow circled')}
      <p class="chrome-step-result" data-reload role="status" aria-live="polite"></p>
      <p class="title-note">Still the old version after a minute? The new files went into a different folder. Do steps 1 and 2 again, using the path after <b>Loaded from</b>.</p></li>
  </ol>`;

  // Text is replaced only when it changes, so the two-second refresh never repeats itself to a screen reader.
  const say = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };

  function build(d) {
    const el = document.createElement('div');
    el.className = 'cli-update-row';
    const id = 'chrome-steps-' + (rows.size + 1), name = esc(d.name);
    el.innerHTML = `<b>${name}</b> <span class="update-badge" data-badge hidden>Update available</span><p data-version></p><p data-done role="status" aria-live="polite" hidden></p>
      <div data-guide hidden><p class="title-note">${desktop
        ? `Chrome runs the extension from a folder on ${name}. The new version goes into that folder, then Chrome reloads it. Do all three steps on ${name}.`
        : `This update is done on ${name}, not on a phone. Open Pocket in Chrome there, then <b>Settings → Help &amp; updates → Updates</b>. It shows the steps.`}</p>
      ${desktop ? `<button type="button" class="chip" data-steps aria-expanded="false" aria-controls="${id}">Show the steps</button><div id="${id}" hidden>${steps(name)}</div>` : ''}</div>`;
    const row = { el, d, $: s => el.querySelector(s) };
    if (desktop) {
      row.open = on => {
        el.querySelector('#' + id).hidden = !on;
        const b = row.$('[data-steps]');
        b.setAttribute('aria-expanded', String(on));
        b.textContent = on ? 'Hide the steps' : 'Show the steps';
      };
      row.$('[data-steps]').onclick = () => row.open(el.querySelector('#' + id).hidden);
      row.$('[data-copy-address]').onclick = e => vaultCopy('chrome://extensions', e.currentTarget, 'Address');
      const folder = row.$('[data-folder]');
      if (folder) folder.onclick = () => choose(row);
    }
    return row;
  }

  function paint(row, d, chrome) {
    const was = row.d;
    if (chrome.latest && chromeFilesReady.get(d.id)?.latest !== chrome.latest) chromeFilesReady.delete(d.id); // a newer release came out since
    const ready = chromeFilesReady.get(d.id);
    row.d = d; row.tag = chrome.tag; row.latest = chrome.latest;
    const running = d.installed || 'a version before 0.4';
    const status = d.available ? `Available: ${chrome.latest}` : !chrome.latest ? (chrome.error ? 'Latest version unavailable' : 'Checking the release…')
      : d.installed === chrome.latest ? 'Up to date' : 'Newer than the published release';
    say(row.$('[data-version]'), `Installed: ${d.installed || 'Earlier than 0.4'} · ${status}`);
    row.$('[data-guide]').hidden = !d.available;
    row.$('[data-badge]').hidden = !d.available; // 1.178: the same amber mark as the other rows
    if (d.available) {
      row.finished = false;
      const zip = row.$('[data-zip]');
      if (zip) zip.href = `/api/cli-updates/chrome/${encodeURIComponent(chrome.tag)}/zip`;
      say(row.$('[data-reload]'), ready ? `The new files are in place. ${d.name} still runs ${running}. This line changes when Chrome has reloaded it.`
        : `${d.name} runs ${running} now. This line changes when Chrome has reloaded it.`);
    } else if (d.installed && d.installed === chrome.latest && (ready || was.available)) {
      chromeFilesReady.delete(d.id);
      row.finished = true;
    }
    const done = row.$('[data-done]');
    done.hidden = !row.finished;
    say(done, row.finished ? `Done. ${d.name} is running ${d.installed}.` : '');
  }

  async function choose(row) {
    if (busy) return;
    const message = row.$('[data-result]'), { d, tag, latest } = row;
    busy = true;
    root.querySelectorAll('[data-folder]').forEach(b => b.disabled = true);
    try {
      const directory = await window.showDirectoryPicker({ id: 'pocket-chrome-update', mode: 'readwrite' });
      await navigator.locks.request('pocket-chrome-folder-update', { ifAvailable: true }, async lock => {
        if (!lock) throw Error('An update is open in another Pocket tab.');
        say(message, 'Getting the new version…');
        const response = await fetch(`/api/cli-updates/chrome/${encodeURIComponent(tag)}/files`, { cache: 'no-store', signal: AbortSignal.timeout(60000) }).catch(() => null);
        if (!response?.ok) throw Error(`Could not get the new version. Check that Chrome is open on ${d.name} and try again.`);
        const pkg = await response.json();
        if (pkg.version !== latest) throw Error('A newer release came out. Close Updates, open it again and repeat this step.');
        say(message, 'Putting the new files in the folder…');
        await writeChromeRelease(directory, pkg, d.installed);
        chromeFilesReady.set(d.id, { d, latest, tag });
        say(message, `${latest} is in the folder. Now do step 3.`);
        paint(row, row.d, row);
      });
    } catch (err) {
      say(message, err.name === 'AbortError' ? 'No folder was chosen. Nothing changed.'
        : err.name === 'NotAllowedError' ? 'Chrome was not allowed to edit that folder. Try again and allow it, or use the ZIP below.' : err.message);
    } finally {
      busy = false;
      root.querySelectorAll('[data-folder]').forEach(b => b.disabled = false);
    }
  }

  // `only`: nothing else in Updates has a new version, so the steps are what the person came for.
  return function render(chrome, only = false) {
    const devices = chrome ? [...chrome.devices] : [];
    for (const [id, saved] of chromeFilesReady) if (!devices.some(d => d.id === id)) devices.push(saved.d);
    // A browser being updated here goes offline for a moment when Chrome reloads the extension. Keep its row.
    for (const [id, row] of rows) if (row.d.available && !devices.some(d => d.id === id)) devices.push(row.d);
    if (!devices.length) { root.replaceChildren(); rows.clear(); section = null; return; }
    if (!section) {
      section = document.createElement('section');
      section.setAttribute('aria-label', 'Pocket for Chrome');
      section.innerHTML = '<h3>Pocket for Chrome</h3><p data-error role="status" hidden></p>';
      root.replaceChildren(section);
    }
    const error = section.querySelector('[data-error]');
    say(error, chrome?.error || '');
    error.hidden = !error.textContent;
    for (const [id, row] of rows) if (!devices.some(d => d.id === id)) { row.el.remove(); rows.delete(id); }
    for (const d of devices) {
      let row = rows.get(d.id);
      if (!row) { row = build(d); rows.set(d.id, row); section.append(row.el); }
      paint(row, d, chrome || (row.tag ? row : chromeFilesReady.get(d.id)));
    }
    const waiting = devices.filter(d => d.available);
    if (first && waiting.length) {
      first = false;
      if (desktop && only && waiting.length === 1) rows.get(waiting[0].id).open(true);
    }
  };
}
