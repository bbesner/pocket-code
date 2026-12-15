#!/usr/bin/env node
// Screenshots of the popup and Options in every state, light and dark, at 2x, from the preview (serve.mjs).
//   node chrome-extension/tools/preview/shots.mjs <out dir>      (CHROMIUM=<path to chrome> to choose the browser)
// Starts its own preview server on a free port and stops it when done.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const out = path.resolve(process.argv[2] || 'pfc-shots');
fs.mkdirSync(out, { recursive: true });
const chrome = process.env.CHROMIUM || path.join(os.homedir(), '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome');
const port = 47000 + Math.floor(Math.random() * 900);
const server = spawn(process.execPath, [path.join(import.meta.dirname, 'serve.mjs'), String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(r => server.stdout.once('data', r));
const base = `http://127.0.0.1:${port}`;
const wait = ms => new Promise(r => setTimeout(r, ms));

// [name, page, query, themes, after-load actions]
const SHOTS = [
  ['popup-not-connected', 'popup.html', '', ['dark', 'light']],
  ['popup-quiet', 'popup.html', '?pocket=quiet', ['dark', 'light']],
  ['popup-attention', 'popup.html', '?pocket=attention', ['dark', 'light']],
  ['popup-paused', 'popup.html', '?pocket=paused', ['dark', 'light']],
  ['popup-signin', 'popup.html', '?pocket=signin', ['dark', 'light']],
  ['popup-unpaired', 'popup.html', '?pocket=unpaired', ['dark']],
  ['popup-unreachable', 'popup.html', '?pocket=unreachable', ['dark']],
  ['popup-not-a-web-page', 'popup.html', '?pocket=quiet&page=none&chat=open', ['dark']],
  ['popup-send-open', 'popup.html', '?pocket=attention&chat=open', ['dark', 'light'], async p => { await p.click('#start-chat'); await p.type('#send-note', 'Check the PoE budget against the quote'); }],
  ['popup-send-task-open', 'popup.html', '?pocket=attention&chat=open', ['dark'], async p => { await p.click('#start-task'); }],
  ['popup-send-task-added', 'popup.html', '?pocket=attention&chat=open', ['dark', 'light'], async p => { await p.click('#start-task'); await p.click('#send-go'); await p.waitForFunction(() => /Added/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-send-task-existing', 'popup.html', '?pocket=attention&chat=open&task=existing', ['dark', 'light'], async p => { await p.click('#start-task'); await p.type('#send-note', 'Ask about lead times'); await p.click('#send-go'); await p.waitForFunction(() => /Already in/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-send-refused', 'popup.html', '?pocket=quiet&chat=open&tasks=refused', ['dark'], async p => { await p.click('#start-task'); await p.click('#send-go'); await p.waitForFunction(() => /Tasks is off/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-tasks-off', 'popup.html', '?pocket=quiet&chat=open&tasks=off', ['dark']],
  // 0.5.0: the conversation Attach and Give control go to
  ['popup-choose', 'popup.html', '?pocket=quiet', ['dark', 'light']],
  ['popup-choose-open', 'popup.html', '?pocket=attention', ['dark', 'light'], async p => { await p.click('#conv'); await p.waitForSelector('#conv-menu .row'); }],
  ['popup-choose-none', 'popup.html', '?pocket=quiet&pick=empty', ['dark']],
  ['popup-choose-failed', 'popup.html', '?pocket=quiet&pick=fail', ['dark']],
  ['popup-choose-older-pocket', 'popup.html', '?pocket=quiet&pick=old', ['dark', 'light']],
  ['popup-engine-cannot-control', 'popup.html', '?pocket=quiet&chosen=1&engine=other&lists=1', ['dark', 'light']],
  ['popup-page-changed', 'popup.html', '?pocket=quiet&chosen=1&moved=1&lists=1', ['dark'], async p => { await p.click('#attach-shot'); await p.waitForFunction(() => /page changed/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-chosen', 'popup.html', '?pocket=quiet&chosen=1&lists=1&inc=on', ['dark', 'light']],
  ['popup-change', 'popup.html', '?pocket=attention&chat=open', ['dark', 'light'], async p => { await p.click('#conv'); await p.waitForSelector('#conv-menu .row'); }],
  ['popup-attached-here', 'popup.html', '?pocket=quiet&chosen=1&lists=1', ['dark', 'light'], async p => { await p.click('#attach-add'); await p.waitForFunction(() => /Attached to/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-screenshot-attached', 'popup.html', '?pocket=quiet&chosen=1&lists=1', ['dark'], async p => { await p.click('#attach-shot'); await p.waitForFunction(() => /Attached to/.test(document.querySelector('#send-state').textContent)); }],
  // 0.2.0: what is on the page, and the conversation open in Pocket
  ['popup-chat-open', 'popup.html', '?pocket=quiet&chat=open', ['dark', 'light']],
  ['popup-chat-long-title', 'popup.html', '?pocket=quiet&chat=long', ['dark']],
  ['popup-include-off', 'popup.html', '?pocket=quiet&include=off&chat=open', ['dark', 'light']],
  ['popup-send-unreadable', 'popup.html', '?pocket=quiet&chat=open&read=none', ['dark', 'light'], async p => { await p.click('#start-task'); await p.click('#send-go'); await p.waitForFunction(() => /only its address went/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-send-reading', 'popup.html', '?pocket=quiet&chat=open&slow=read', ['dark'], async p => { await p.click('#start-chat'); await p.click('#send-go'); await p.waitForFunction(() => /Reading the page/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-attach-adding', 'popup.html', '?pocket=quiet&chat=open&slow=1', ['dark', 'light'], async p => { await p.click('#attach-add'); await p.waitForFunction(() => /Attaching/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-attach-failed', 'popup.html', '?pocket=quiet&chat=open&attach=fail', ['dark', 'light'], async p => { await p.click('#attach-add'); await p.waitForFunction(() => /not on this Pocket/.test(document.querySelector('#send-state').textContent)); }],
  // After a good attach the popup closes; the shot is only the check that the Pocket tab came forward untouched.
  ['popup-attach-done', 'popup.html', '?pocket=quiet&chat=open', ['dark'], async p => {
    await p.click('#attach-add');
    await p.waitForFunction(() => (window.__calls || []).some(c => c[0] === 'window.close'));
    const calls = JSON.stringify(await p.evaluate(() => window.__calls.filter(c => /^(tabs|windows)\.update$/.test(c[0]))));
    if (calls !== JSON.stringify([['tabs.update', 7, { active: true }], ['windows.update', 3, { focused: true }]])) throw new Error('attach: ' + calls);
  }],
  ['popup-plain-task', 'popup.html', '?pocket=quiet&page=none&chat=open', ['dark', 'light'], async p => { await p.click('#start-task'); await p.type('#send-note', 'Call Dana about the Acme quote\nBefore Friday, she needs the revised camera count.'); }],
  ['popup-plain-task-added', 'popup.html', '?pocket=quiet&page=none&chat=open', ['dark'], async p => { await p.click('#start-task'); await p.type('#send-note', 'Call Dana about the Acme quote'); await p.click('#send-go'); await p.waitForFunction(() => /Added/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-plain-task-empty', 'popup.html', '?pocket=quiet&page=none&chat=open', ['dark'], async p => { await p.click('#start-task'); await p.click('#send-go'); }],
  // 0.3.0 and 0.4.0: control of a tab, all of Chrome, the agent browser
  ['popup-offer', 'popup.html', '?pocket=attention&chat=open', ['dark', 'light']],
  // 0.6.0: what each Give control button means shows for the pointer or the keyboard
  ['popup-tip-tab', 'popup.html', '?pocket=attention&chat=open&lists=1', ['dark', 'light'], async p => { await p.hover('#lend-tab'); }],
  ['popup-tip-chrome', 'popup.html', '?pocket=attention&chat=open&lists=1', ['dark', 'light'], async p => { await p.hover('#lend-chrome'); }],
  ['popup-tip-agent', 'popup.html', '?pocket=attention&chat=open&lists=1&inc=on', ['dark', 'light'], async p => { await p.hover('#lend-agent'); }],
  ['popup-tip-agent-set-up', 'popup.html', '?pocket=attention&chat=open&lists=1', ['dark'], async p => { await p.hover('#lend-agent'); }],
  ['popup-tip-blocked-site', 'popup.html', '?pocket=quiet&chat=open&site=blocked', ['dark'], async p => { await p.hover('#lend-tab'); }],
  ['popup-offer-all-allowed', 'popup.html', '?pocket=quiet&chat=open&all=on&inc=on', ['dark', 'light']],
  ['popup-tab-lent', 'popup.html', '?pocket=quiet&chat=open&lent=tab', ['dark', 'light']],
  ['popup-chrome-lent', 'popup.html', '?pocket=attention&chat=open&lent=chrome', ['dark', 'light']],
  // 0.6.0: another conversation in control folds Give control to its heading; a conversation asking folds Attach this page
  ['popup-other-in-control', 'popup.html', '?pocket=attention&chat=open&lent=chrome&holder=other&lists=1', ['dark', 'light']],
  ['popup-other-in-control-give', 'popup.html', '?pocket=attention&chat=open&lent=chrome&holder=other&lists=1', ['dark', 'light'], async p => { await p.click('#lend-fold'); await p.waitForSelector('#lend .ctl'); }],
  ['popup-ask-chrome-chosen', 'popup.html', '?pocket=attention&ask=chrome&chat=open', ['dark', 'light']],
  ['popup-ask-chrome-attach', 'popup.html', '?pocket=attention&ask=chrome&chat=open', ['dark'], async p => { await p.click('#send-fold'); await p.waitForSelector('#attach-add'); }],
  ['popup-agent-lent', 'popup.html', '?pocket=quiet&chat=open&lent=agent', ['dark', 'light']],
  ['popup-ask-tab', 'popup.html', '?pocket=quiet&ask=use', ['dark', 'light']],
  ['popup-ask-chrome', 'popup.html', '?pocket=quiet&ask=chrome', ['dark', 'light']],
  ['popup-ask-agent', 'popup.html', '?pocket=quiet&ask=agent&all=on', ['dark', 'light']],
  // 0.5.1: given in Pocket's New conversation box, so it waits for that conversation's first message
  ['popup-tab-waiting', 'popup.html', '?pocket=quiet&lent=tab&held=1', ['dark', 'light']],
  ['popup-chrome-waiting', 'popup.html', '?pocket=quiet&lent=chrome&held=1', ['dark', 'light']],
  ['popup-agent-waiting', 'popup.html', '?pocket=quiet&lent=agent&held=1', ['dark']],
  ['popup-ask-tab-new', 'popup.html', '?pocket=quiet&ask=use&held=1', ['dark', 'light']],
  ['popup-ask-chrome-new', 'popup.html', '?pocket=quiet&ask=chrome&held=1', ['dark']],
  ['popup-agent-private-open', 'popup.html', '?pocket=quiet&chat=open&all=on&inc=on&note=private', ['dark']],
  ['popup-site-blocked', 'popup.html', '?pocket=quiet&chat=open&site=blocked', ['dark', 'light']],
  ['popup-site-look-only', 'popup.html', '?pocket=quiet&chat=open&site=look&lent=chrome', ['dark']],
  ['popup-chrome-lent-paused', 'popup.html', '?pocket=paused&lent=chrome&chat=open', ['dark']],
  ['options-not-connected', 'options.html', '', ['dark', 'light']],
  ['options-connected-lists-all-sites', 'options.html', '?pocket=quiet&lists=1&all=on&inc=on&tabs=on', ['dark', 'light']],
  ['options-chrome-lent', 'options.html', '?pocket=quiet&lists=1&lent=chrome&inc=on&tabs=on', ['dark', 'light']],
  ['options-connected', 'options.html', '?pocket=quiet', ['dark', 'light']],
  ['options-bad-token', 'options.html', '', ['dark'], async p => { await p.type('#pocket-url', 'pocket.example.com'); await p.type('#pocket-token', 'nope'); await p.click('#pocket-connect'); }],
];

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox', '--no-first-run'] });
const files = [];
try {
  for (const [name, file, query, themes, act] of SHOTS) {
    for (const theme of themes) {
      const p = await browser.newPage();
      const errors = [];
      p.on('pageerror', e => errors.push(String(e)));
      const popup = file === 'popup.html';
      await p.setViewport({ width: popup ? 360 : 900, height: popup ? 600 : 900, deviceScaleFactor: 2 });
      await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
      await p.goto(`${base}/${file}${query}`, { waitUntil: 'load' });
      await wait(400);
      if (act) { await act(p); await wait(300); }
      if (errors.length) throw new Error(`${name} (${theme}): ${errors.join('; ')}`);
      const dest = path.join(out, `${name}-${theme}.png`);
      if (popup) {
        // As tall as Chrome would make it: the page, and whatever lies over it (the open list, a description).
        const h = await p.evaluate(() => Math.max(Math.ceil(document.body.getBoundingClientRect().height),
          ...[...document.querySelectorAll('.menu, .tip')].filter(x => getComputedStyle(x).display !== 'none').map(x => Math.ceil(x.getBoundingClientRect().bottom + 6))));
        if (h > 600) console.error(`${name} (${theme}): ${h}px, taller than Chrome's popup`);
        await p.screenshot({ path: dest, clip: { x: 0, y: 0, width: 360, height: Math.min(h, 600) } });
      } else {
        await p.screenshot({ path: dest, fullPage: true });
      }
      files.push(dest);
      await p.close();
    }
  }
} finally {
  await browser.close();
  server.kill();
}
console.log(files.join('\n'));
