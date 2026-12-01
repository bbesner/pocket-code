#!/usr/bin/env node
// pocket-status: read-only live status of Pocket Code conversations from a terminal or companion assistant.
// Talks to the running Pocket Code server over loopback with the token it writes to <data dir>/cli-token;
// it never opens private state files directly and cannot approve actions or send messages.
//
//   pocket-status [summary] [--limit N] [--json]       counts, holds, running/waiting sessions, and recent rows
//   pocket-status active [--limit N] [--json]          only currently running conversations
//   pocket-status waiting [--limit N] [--json]         only conversations waiting for approval, answer, or Allow
//   pocket-status list [--limit N] [--query "…"] [--json]  recent conversations (optionally filtered by title/folder)
//   pocket-status show <id> [--messages N] [--chars N] [--json]  live state, pending prompts, and last N messages
// Environment: POCKET_DATA_DIR and PORT as for the server (the server's .env is read for both); POCKET_URL overrides.
import fs from 'node:fs';
import path from 'node:path';
import { ownerZone, whenIn } from './owner-zone.mjs';
import { readEnvFile } from '../env-file.mjs';

const root = path.resolve(import.meta.dirname, '..');
const envFile = process.env.POCKET_ENV_FILE ?? path.join(root, '.env');
const fileEnv = readEnvFile(envFile);
const env = k => process.env[k] ?? fileEnv[k];
const dataDir = env('POCKET_DATA_DIR') || root;
const base = (() => {
  if (env('POCKET_URL')) return env('POCKET_URL').replace(/\/$/, '');
  try {
    const u = fs.readFileSync(path.join(dataDir, 'cli-url'), 'utf8').trim();
    if (/^http:\/\/127\.0\.0\.1:\d+$/.test(u)) return u;
  } catch { }
  return `http://127.0.0.1:${Number(fileEnv.PORT) || Number(process.env.PORT) || 3610}`;
})();

const argv = process.argv.slice(2);
const opts = { _: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (['--json', '--help', '-h'].includes(a)) opts[a.replace(/^-+/, '')] = true;
  else if (a.startsWith('--')) {
    const k = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    opts[k] = argv[++i] ?? '';
  } else opts._.push(a);
}
const [rawCmd, ...rest] = opts._;
const cmd = rawCmd || 'summary';
const die = (msg, code = 1) => { console.error(msg); process.exit(code); };
if (opts.help || opts.h || cmd === 'help') {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 11).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}

let token = '';
try { token = fs.readFileSync(path.join(dataDir, 'cli-token'), 'utf8').trim(); }
catch { die(`No CLI token at ${path.join(dataDir, 'cli-token')}. Is Pocket Code running from this checkout? (POCKET_DATA_DIR=${dataDir})`); }

async function call(p) {
  let r;
  try {
    r = await fetch(base + p, {
      method: 'GET',
      headers: { authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    die(`Pocket Code is not reachable at ${base}: ${e.name === 'TimeoutError' ? 'no answer in 30 seconds' : e.cause?.code || e.message}`);
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) die(data.error || `${r.status} from ${p}`, r.status === 401 ? 4 : r.status === 404 ? 5 : 1);
  return data;
}

const when = whenIn(ownerZone(dataDir, env('POCKET_TZ')));
const stateTag = s => {
  const label = s.state?.label || (s.active ? 'Running' : 'Idle');
  const bits = [label];
  if (s.approvals?.length) bits.push(`${s.approvals.length} approval${s.approvals.length === 1 ? '' : 's'}`);
  if (s.questions?.length) bits.push(`${s.questions.length} question${s.questions.length === 1 ? '' : 's'}`);
  if (s.jobRequest) bits.push('job key waiting');
  return bits.join(' · ');
};
const rowLine = s => {
  const ts = s.mtimeMs ? when(s.mtimeMs) : '';
  const dir = s.cwd ? path.basename(s.cwd) || s.cwd : '';
  const bits = [`[${stateTag(s)}]`, s.title || '(untitled)', `(${s.provider || 'claude'}, ${s.id})`];
  if (dir) bits.push(`in ${dir}`);
  if (ts) bits.push(`· ${ts}`);
  const out = [bits.join(' ')];
  for (const a of s.approvals || []) out.push(`    Approval (${a.status}): ${a.title || a.kind}`);
  for (const q of s.questions || []) {
    for (const item of q.questions || []) out.push(`    Question: ${item.question}`);
  }
  if (s.state?.card?.question) out.push(`    Prompt: ${s.state.card.question}`);
  if (s.state?.done && s.state?.summary) out.push(`    Done: ${s.state.summary}`);
  if (s.state?.error) out.push(`    Error: ${s.state.error}`);
  return out.join('\n');
};

function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? '?' + s : '';
}

switch (cmd) {
  case 'summary': {
    const limit = Number(opts.limit) || 10;
    const data = await call('/api/cli/sessions' + qs({ limit: Math.max(limit, 25), filter: 'all' }));
    if (opts.json) { console.log(JSON.stringify(data, null, 1)); break; }
    const c = data.counts || {};
    const lines = [];
    // 1.135.2: `pause` is always sent (the banner's settings); only `pause.paused` says Pause all is on
    if (data.pause?.paused) lines.push(`PAUSED: Pocket Code is paused (${data.pause.ownMessages === 'blocked' ? 'own messages blocked' : 'own messages still run'}).`);
    lines.push(`Pocket Code: ${c.running || 0} running, ${c.waiting || 0} waiting (${c.approvals || 0} approvals, ${c.questions || 0} questions), ${c.total || 0} recent.`);
    if (data.held?.length) {
      lines.push('Holds: ' + data.held.map(h => `${h.name} (${h.title || h.reason || 'held'})`).join('; '));
    }
    const running = data.sessions.filter(s => s.active);
    const waiting = data.sessions.filter(s => !s.active && s.waiting);
    const restRows = data.sessions.filter(s => !s.active && !s.waiting);
    if (running.length) {
      lines.push('\nRunning:');
      for (const s of running) lines.push('  ' + rowLine(s).replace(/\n/g, '\n  '));
    }
    if (waiting.length) {
      lines.push('\nWaiting for you:');
      for (const s of waiting) lines.push('  ' + rowLine(s).replace(/\n/g, '\n  '));
    }
    const recentSlice = restRows.slice(0, Math.max(0, limit - running.length - waiting.length));
    if (recentSlice.length) {
      lines.push('\nRecent:');
      for (const s of recentSlice) lines.push('  ' + rowLine(s).replace(/\n/g, '\n  '));
    }
    console.log(lines.join('\n'));
    break;
  }
  case 'active':
  case 'waiting':
  case 'attention':
  case 'list': {
    const filter = cmd === 'list' ? 'all' : cmd;
    const limit = Number(opts.limit) || (cmd === 'list' ? 15 : 25);
    const data = await call('/api/cli/sessions' + qs({ filter, limit, q: opts.query || opts.q || '' }));
    if (opts.json) { console.log(JSON.stringify(data, null, 1)); break; }
    if (!data.sessions.length) {
      console.log(cmd === 'active' ? 'No conversations are currently running.'
        : cmd === 'waiting' ? 'No conversations are waiting for approval or input.'
        : 'No matching conversations.');
      break;
    }
    for (const s of data.sessions) console.log(rowLine(s));
    break;
  }
  case 'show': {
    const id = rest[0];
    if (!id) die('show needs a conversation id');
    const data = await call(`/api/cli/session/${encodeURIComponent(id)}` + qs({ limit: opts.messages || opts.limit || '', chars: opts.chars || '' }));
    if (opts.json) { console.log(JSON.stringify(data, null, 1)); break; }
    const lines = [
      `${data.title || '(untitled)'}  (${data.provider}, ${data.id})`,
      `State: ${stateTag(data)}${data.cwd ? `  ·  Folder: ${data.cwd}` : ''}${data.mtimeMs ? `  ·  Updated: ${when(data.mtimeMs)}` : ''}`,
    ];
    if (data.link) lines.push(`Link: ${data.link}`);
    for (const a of data.approvals || []) lines.push(`Pending approval (${a.status}): ${a.title || a.kind}`);
    for (const q of data.questions || []) {
      for (const item of q.questions || []) lines.push(`Pending question: ${item.question}${item.options?.length ? ` [${item.options.join(' / ')}]` : ''}`);
    }
    if (data.messages?.length) {
      lines.push(`\nLast ${data.messages.length} of ${data.totalMessages} messages:`);
      for (const m of data.messages) {
        const who = m.role === 'user' ? 'User' : 'Assistant';
        lines.push(`\n${who}${m.ts ? ` (${when(m.ts)})` : ''}:\n${m.text}`);
      }
    } else {
      lines.push('\nNo readable messages yet.');
    }
    console.log(lines.join('\n'));
    break;
  }
  default:
    die(`Unknown command ${cmd}. Run pocket-status help.`);
}
