// 1.129.1 A decision asked while a background job still runs, the app on the real server. A Claude reply ends with reply
// buttons and leaves a job running (the fake CLI's __BG_LONG__ __CHOICES__). The owner must be able to find it and answer
// it: the row is in Attention and reads Needs your answer, the conversation shows the buttons and still says what is
// running, and a tap on a button is accepted and puts the conversation back to Working in background.
// Runs public/app.js against the real server.mjs and the fake Claude Code CLI, on a computer and on a phone.
// Screenshots go to POCKET_DECISION_BG_SHOTS (default a temporary folder).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decision-bg-live-')));
const home = path.join(dir, 'home'), cwd = path.join(home, 'work'), data = path.join(dir, 'data');
for (const d of [home, cwd, data, path.join(home, 'pocket-uploads'), path.join(dir, 'sessions'), path.join(dir, 'documents')]) fs.mkdirSync(d, { recursive: true });
const shots = process.env.POCKET_DECISION_BG_SHOTS || path.join(dir, 'shots'); fs.mkdirSync(shots, { recursive: true });
const secret = 'decision-bg-live-secret', port = 19057, base = `http://127.0.0.1:${port}`;
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));
const server = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...env, HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_UPDATE_CHECK: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
  POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data,
  POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), POCKET_TEST_CALLS: path.join(dir, 'calls'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'),
} });
let logs = ''; server.stdout.on('data', d => logs += d); server.stderr.on('data', d => logs += d);
const exited = new Promise(r => server.once('exit', r));
for (let i = 0; ; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { } if (i > 300) throw new Error('server did not start: ' + logs); await sleep(30); }

const call = async (p, body) => {
  const r = await fetch(base + '/api' + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: 'pc_auth=' + cookie }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { } return { status: r.status, body: j };
};
const until = async (fn, what, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}; log tail: ${logs.slice(-1500)}`); await sleep(60); } };
const row = async id => (await call('/sessions')).body.sessions.find(s => s.id === id);
const calls = () => { try { return fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const ask = async () => {
  const r = await call('/new', { provider: 'claude', cwd, text: '__BG_LONG__ __CHOICES__ build and ask', clientMessageId: randomUUID() });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  await until(async () => (await row(r.body.id))?.state.kind === 'input', 'the reply to end asking, with its job running');
  return r.body.id;
};

const browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
const t0 = Date.now(), errors = [];
let p;
try {
  for (const width of [1440, 390]) {
    const context = await browser.createBrowserContext();
    await context.setCookie({ name: 'pc_auth', value: cookie, domain: '127.0.0.1', path: '/' });
    p = await context.newPage(); p.setDefaultTimeout(12000);
    p.on('pageerror', e => errors.push(e.message));
    await p.setViewport({ width, height: width < 900 ? 844 : 900 });
    await p.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    const id = await ask();
    const state = (await row(id)).state;
    assert.equal(state.background.count, 1, 'its job still runs');

    console.log(`Decision with a job running, ${width}px: listed in Attention as Needs your answer`);
    await p.goto(base + '/#/');
    await p.locator('[data-filter="attention"]').click();
    await p.waitForFunction(id => [...document.querySelectorAll('.row')].some(r => r.dataset.id === id && r.textContent.includes('Needs your answer')), {}, id);
    const listed = await p.evaluate(id => [...document.querySelectorAll('.row')].find(r => r.dataset.id === id).textContent, id);
    assert.match(listed, /Should I publish when it is done\?/, 'the row shows the question: ' + listed);
    await p.screenshot({ path: path.join(shots, `attention-${width}.png`) });

    console.log(`Decision with a job running, ${width}px: the conversation shows the buttons and what is running`);
    await p.goto(base + '/#/chat/' + id);
    await p.waitForSelector('[data-reply-at] [data-choice]', { visible: true });
    assert.deepEqual(await p.$$eval('[data-reply-at] [data-choice]', bs => bs.map(b => b.textContent.trim())), ['Publish it', 'Hold it']);
    await p.waitForFunction(() => { const b = document.getElementById('agents-open'); return b && !b.hidden && /Working in background · 1 job/.test(b.textContent); });
    await p.screenshot({ path: path.join(shots, `conversation-${width}.png`) });

    console.log(`Decision with a job running, ${width}px: a tap answers it; back to Working in background`);
    const before = calls().length;
    await p.locator('[data-reply-at] [data-choice]').click();
    await until(() => calls().length === before + 1 && calls().at(-1).text === 'Publish it', 'the answer to reach the agent');
    // read from the conversation: the fake CLI's transcripts are outside this harness's workspace list, so the row was
    // listed only because it carried a decision
    await until(async () => (await call('/session/' + id)).body?.state.kind === 'background', 'Working in background again');
    assert.equal((await call('/session/' + id)).body.state.card, undefined, 'no decision left');
    await p.waitForFunction(() => !document.querySelector('[data-reply-at] [data-choice]'));
    await p.goto(base + '/#/');
    await p.locator('[data-filter="attention"]').click();
    await p.waitForFunction(id => ![...document.querySelectorAll('.row')].some(r => r.dataset.id === id && r.textContent.includes('Needs your answer')), {}, id);
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, decisionBackgroundLive: true, seconds: Math.round((Date.now() - t0) / 1000), screenshots: shots }));
} catch (x) { await p?.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => { }); console.error('Page URL:', p?.url(), 'Page errors:', errors); console.error('Server log tail:', logs.slice(-2000)); throw x; }
finally { await browser.close(); server.kill('SIGKILL'); await exited; killStrays(data); if (!process.env.POCKET_DECISION_BG_SHOTS) fs.rmSync(dir, { recursive: true, force: true }); else fs.rmSync(path.join(dir, 'sessions'), { recursive: true, force: true }); }
