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
  ['popup-not-a-web-page', 'popup.html', '?pocket=quiet&page=none', ['dark']],
  ['popup-send-open', 'popup.html', '?pocket=attention', ['dark', 'light'], async p => { await p.click('#send-toggle'); await p.type('#send-note', 'Check the PoE budget against the quote'); }],
  ['popup-send-task-added', 'popup.html', '?pocket=attention', ['dark', 'light'], async p => { await p.click('#send-toggle'); await p.click('#send-form button[value=task]'); await p.waitForFunction(() => /Added/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-send-refused', 'popup.html', '?pocket=quiet&tasks=off', ['dark'], async p => { await p.click('#send-toggle'); await p.click('#send-form button[value=task]'); await p.waitForFunction(() => /Tasks is off/.test(document.querySelector('#send-state').textContent)); }],
  ['popup-quick-note', 'popup.html', '?pocket=quiet', ['dark', 'light'], async p => { await p.type('#note-text', 'Call Dana about the Oaks quote\nBefore Friday, she needs the revised camera count.'); }],
  ['popup-quick-note-added', 'popup.html', '?pocket=quiet', ['dark', 'light'], async p => { await p.type('#note-text', 'Call Dana about the Oaks quote'); await p.click('#note-add'); await p.waitForFunction(() => /Added/.test(document.querySelector('#note-state').textContent)); }],
  ['popup-quick-note-empty', 'popup.html', '?pocket=quiet', ['dark'], async p => { await p.click('#note-add'); }],
  ['options-not-connected', 'options.html', '', ['dark', 'light']],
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
        const h = await p.evaluate(() => Math.ceil(document.body.getBoundingClientRect().height));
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
