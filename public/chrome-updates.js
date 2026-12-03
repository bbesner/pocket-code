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
  } catch { throw Error('Choose the Pocket for Chrome folder that contains manifest.json.'); }
  if (current.version !== next.version && installed && current.version !== installed)
    throw Error('That folder has a different version. Choose the folder loaded by this browser.');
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
    throw Error(restored ? 'The write failed. Your previous files are in place. Retry or download the ZIP.'
      : 'The write was interrupted. Restore the folder using Download ZIP before reloading Chrome.');
  }
}

function chromeUpdateView(root) {
  let signature = '', busy = false;
  const desktop = !navigator.userAgentData?.mobile && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const canChoose = desktop && window.isSecureContext && !!window.showDirectoryPicker && !!navigator.locks;
  const reload = 'Open chrome://extensions and click Reload on Pocket for Chrome.';
  return function render(chrome) {
    const sig = JSON.stringify(chrome);
    if (busy || sig === signature) return;
    signature = sig;
    if (!chrome) { root.replaceChildren(); return; }
    const base = '/api/cli-updates/chrome/' + encodeURIComponent(chrome.tag);
    const rows = chrome.devices.map(d => {
      const latest = chrome.latest;
      const status = d.available ? `Available: ${latest}` : !latest ? (chrome.error ? 'Latest version unavailable' : 'Checking the release…')
        : d.installed === latest ? 'Up to date' : 'Ahead of the published release';
      return `<div class="cli-update-row"><b>${esc(d.name)}</b><p>Installed: ${esc(d.installed || 'Earlier than 0.4')} · ${esc(status)}</p>
        ${d.available ? `<p class="title-note">Use Chrome on ${esc(d.name)} for this update.</p>
          <div class="cli-update-actions">${canChoose ? '<button class="chip" data-folder>Update on this computer</button>' : ''}
          <a class="chip" href="${esc(base)}/zip" download>Download ZIP</a></div>
          <p class="title-note">${canChoose ? 'Choose the folder Chrome loaded. ' : ''}For a ZIP, extract it into that same folder. ${reload}</p>
          <p data-result role="status" aria-live="polite"></p>` : ''}</div>`;
    });
    root.innerHTML = `<section aria-label="Pocket for Chrome"><h3>Pocket for Chrome</h3>${chrome.error ? `<p role="status">${esc(chrome.error)}</p>` : ''}${rows.join('')}</section>`;
    for (const [i, row] of [...root.querySelectorAll('.cli-update-row')].entries()) {
      const button = row.querySelector('[data-folder]');
      if (!button) continue;
      button.onclick = async () => {
        if (busy) return;
        const message = row.querySelector('[data-result]');
        busy = true;
        root.querySelectorAll('button').forEach(b => b.disabled = true);
        try {
          const directory = await window.showDirectoryPicker({ id: 'pocket-chrome-update', mode: 'readwrite' });
          await navigator.locks.request('pocket-chrome-folder-update', { ifAvailable: true }, async lock => {
            if (!lock) throw Error('An update is open in another Pocket tab.');
            message.textContent = 'Getting the published extension…';
            const response = await fetch(base + '/files', { cache: 'no-store', signal: AbortSignal.timeout(60000) });
            if (!response.ok) throw Error('Could not get the release. Check that Chrome is connected and try again.');
            const pkg = await response.json();
            if (pkg.version !== chrome.latest) throw Error('The release changed. Reopen Updates.');
            message.textContent = 'Updating the selected folder…';
            await writeChromeRelease(directory, pkg, chrome.devices[i].installed);
            message.textContent = 'Files are ready. ' + reload + ' Pocket will confirm the version when Chrome reconnects.';
          });
        } catch (err) {
          message.textContent = err.name === 'AbortError' ? 'Update cancelled. You can also download the ZIP.'
            : err.name === 'NotAllowedError' ? 'Chrome did not grant folder access. Try Download ZIP.' : err.message;
        } finally {
          busy = false;
          root.querySelectorAll('button').forEach(b => b.disabled = false);
        }
      };
    }
  };
}
