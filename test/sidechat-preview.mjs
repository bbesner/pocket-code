// 1.158 A rendered preview of the side chat picker for the Impeccable detector (`impeccable detect --cdp <port>`):
// a private server.mjs with the fake Claude and Codex CLIs and its own temporary folders, one conversation, the side
// chat open with its picker showing. Not part of npm test.
//   node test/sidechat-preview.mjs [width=1440] [cdpPort=9333] [state=picker|badge]
// It prints READY when the page is ready to scan and keeps running until the file named by SIDE_PREVIEW_STOP exists
// (default /tmp/sidechat-preview.stop), then cleans up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import puppeteer from 'puppeteer-core';

const repo = path.resolve(import.meta.dirname, '..');
const [width = '1440', cdp = '9333', state = 'picker'] = process.argv.slice(2);
const stop = process.env.SIDE_PREVIEW_STOP || '/tmp/sidechat-preview.stop';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = 18898 + (Number(width) < 700 ? 1 : 0);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-sidex-preview-'));
const secret = randomUUID(), exp = Date.now() + 3600000, cookie = exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
const codexHome = path.join(dir, 'codex-home'); fs.mkdirSync(codexHome); fs.writeFileSync(path.join(codexHome, 'config.toml'), 'model = "gpt-6-sol"\n');
const home = path.join(dir, 'home'); fs.mkdirSync(home);
const models = [{ id: 'gpt-6-sol', model: 'gpt-6-sol', displayName: 'GPT-6 Sol', description: 'Fast everyday model', isDefault: true, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(reasoningEffort => ({ reasoningEffort })) },
  { id: 'gpt-6-astra', model: 'gpt-6-astra', displayName: 'GPT-6 Astra', description: 'Deepest reasoning', isDefault: false, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'].map(reasoningEffort => ({ reasoningEffort })) }];
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|GEMINI|GOOGLE)_/.test(k)));
const server = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...clean, HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
  POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'docs'),
  POCKET_TEST_CALLS: path.join(dir, 'calls'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'), CODEX_HOME: codexHome, FAKE_CODEX_MODELS: JSON.stringify(models) } });
let logs = ''; server.stdout.on('data', b => { logs += b; }); server.stderr.on('data', b => { logs += b; });
const done = () => { try { server.kill(); } catch { } fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
try {
  for (let i = 0; ; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { } if (i > 200) throw new Error('server did not start: ' + logs); await sleep(30); }
  const headers = { 'content-type': 'application/json', cookie: 'pc_auth=' + cookie };
  fs.mkdirSync(path.join(dir, 'sessions', 'test-workspace'), { recursive: true });
  const id = (await (await fetch(`http://127.0.0.1:${port}/api/new`, { method: 'POST', headers, body: JSON.stringify({ cwd: repo, text: 'Move the lobby cameras to the new recorder and update the camera list', clientMessageId: randomUUID() }) })).json()).id;
  for (let i = 0; i < 100; i++) { const s = await (await fetch(`http://127.0.0.1:${port}/api/session/${id}`, { headers })).json(); if (s.active === false) break; await sleep(100); }
  const browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox', '--remote-debugging-port=' + cdp] });
  const page = await browser.newPage(); const w = Number(width);
  await page.setViewport({ width: w, height: w < 700 ? 844 : 900, isMobile: w < 700, hasTouch: w < 700 });
  await page.setCookie({ name: 'pc_auth', value: cookie, domain: '127.0.0.1', path: '/' });
  await page.goto(`http://127.0.0.1:${port}/#/chat/${id}`); await page.waitForSelector('#msgs .m-asst');
  await page.$eval(w < 1280 ? '#sideb' : '#side-open', e => e.click());
  await page.waitForSelector('.side-sheet [data-side-pick]:not([hidden])');
  if (state === 'badge') {
    await page.$eval('.side-sheet [data-side-pick]', e => e.click()); await page.waitForSelector('.side-picker:not([hidden])');
    await page.click('.side-pick-agents [data-pick-agent=codex]'); await page.waitForSelector('[data-pick-model=gpt-6-astra]');
    await page.click('[data-pick-model=gpt-6-astra]'); await page.click('[data-pick-effort=high]');
    await page.type('.side-compose textarea', 'What is it doing?'); await page.click('.side-send');
    await page.waitForFunction(() => /Read-only/.test(document.querySelector('.side-status')?.textContent || ''), { timeout: 15000 });
  } else {
    await page.$eval('.side-sheet [data-side-pick]', e => e.click()); await page.waitForSelector('.side-picker:not([hidden])');
  }
  await sleep(400);
  await page.screenshot({ path: path.join(process.env.SIDE_PREVIEW_OUT || os.tmpdir(), `side-preview-${state}-${width}.png`) });
  console.log('READY', page.url());
  while (!fs.existsSync(stop)) await sleep(200);
  await browser.close();
} catch (e) { console.error(e); console.error(logs.slice(-2000)); process.exitCode = 1; } finally { done(); }
