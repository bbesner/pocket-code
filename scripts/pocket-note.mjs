#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { readEnvFile } from '../env-file.mjs';

const [cmd, target, key, text, replyTo] = process.argv.slice(2);
if (!['list', 'send', 'ack'].includes(cmd) || (cmd !== 'list' && !target) || (cmd === 'send' && (!key || !text))) {
  console.error('Usage: pocket-note list | send <conversation-id> <retry-key> "note" [incoming-note-id] | ack <note-id>');
  process.exitCode = cmd === '--help' ? 0 : 1;
} else {
  try {
    const root = path.resolve(import.meta.dirname, '..');
    const env = readEnvFile(process.env.POCKET_ENV_FILE ?? path.join(root, '.env'));
    const dir = process.env.POCKET_DATA_DIR || env.POCKET_DATA_DIR || root;
    const base = fs.readFileSync(path.join(dir, 'cli-url'), 'utf8').trim();
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || !process.env.POCKET_RUNNER_TOKEN) throw new Error('Run this command inside a Pocket conversation.');
    const headers = { 'content-type': 'application/json', 'x-pocket-runner': process.env.POCKET_RUNNER_TOKEN,
      authorization: 'Bearer ' + fs.readFileSync(path.join(dir, 'cli-token'), 'utf8').trim() };
    const body = cmd === 'send' ? { to: target, key, text, replyTo } : { note: target };
    const response = await fetch(base + '/api/conversation-notes/me' + (cmd === 'list' ? '' : '/' + cmd), {
      method: cmd === 'list' ? 'GET' : 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(35000),
      body: cmd === 'list' ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Pocket refused the request.');
    console.log(JSON.stringify(data, null, 2));
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
