#!/usr/bin/env node
// pocket-agent: create or change a Pocket agent (a named specialist) when the owner asks for one (1.132).
// Talks to the running Pocket Code server over loopback with the token it writes to <data dir>/cli-token; it never opens
// specialists.json itself. Which conversation it is comes from the runner token Pocket put in the environment.
//
//   pocket-agent create --name April --duty "Accounts receivable and collections" --instructions-file /tmp/april.md
//                       [--avatar 🧾] [--engine claude|codex] [--model <id>] [--effort <level>] [--access review|full]
//                       [--backup off|default | --backup-engine <engine> [--backup-model <id>] [--backup-effort <level>]]
//   pocket-agent update <id> [--name …] [--duty …] [--instructions-file f] [--avatar …] [--engine …] [--model …]
//                       [--effort …] [--access review|full|default] [--backup… as for create]
//   pocket-agent propose-change <id> [the same options]   the owner approves the change on a card in the conversation
//   pocket-agent list [--json]          every agent: id, name, role, engine, access, assignments
//   pocket-agent show <id> [--json]     one agent, standing instructions included
// The backup is the model that runs an assignment once more when the agent's own can't start or fails. Without --backup-model
// it is the engine's newest; without --backup-effort, the agent's own level. --backup-engine takes claude, codex or acp
// (acp is OpenRouter, and needs --backup-model), whichever of them this Pocket has.
// Only a reply the owner started can create or change an agent; access is never more than that reply's. Assignments are
// prepared with pocket-agent prepare --file <path|->. The signed-in owner approves the card to assign. Exit codes: 0 done, 1 refused or failed,
// 2 no reply running or a limit, 4 not authorized, 5 Agents is off. Environment: POCKET_DATA_DIR and PORT as for the server.
import fs from 'node:fs';
import path from 'node:path';
import { readEnvFile } from '../env-file.mjs';

const root = path.resolve(import.meta.dirname, '..');
const envFile = process.env.POCKET_ENV_FILE ?? path.join(root, '.env');
const fileEnv = readEnvFile(envFile);
const env = k => process.env[k] ?? fileEnv[k];
const dataDir = env('POCKET_DATA_DIR') || root;
// The daemon's own address first, then this checkout's .env, and only then an inherited PORT (never send the token to an
// app the agent is working on that happens to export PORT).
const base = (() => { if (env('POCKET_URL')) return env('POCKET_URL'); try { const u = fs.readFileSync(path.join(dataDir, 'cli-url'), 'utf8').trim(); if (/^http:\/\/127\.0\.0\.1:\d+$/.test(u)) return u; } catch { } return `http://127.0.0.1:${Number(fileEnv.PORT) || Number(process.env.PORT) || 3610}`; })();

const argv = process.argv.slice(2);
const opts = { _: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--json') opts.json = true;
  else if (a.startsWith('--')) opts[a.slice(2)] = argv[++i] ?? '';
  else opts._.push(a);
}
const [cmd, arg] = opts._;
const die = (msg, code = 1) => { console.error(msg); process.exit(code); };
if (!cmd || cmd === 'help' || cmd === '--help') { console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 19).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0); }
if (!process.env.POCKET_RUNNER_TOKEN) die('pocket-agent works only inside a Pocket conversation, and this command is not running in one (no runner token: a terminal or code-server). The owner can choose Create agent in Agents.');

let token = '';
try { token = fs.readFileSync(path.join(dataDir, 'cli-token'), 'utf8').trim(); } catch { die(`No CLI token at ${path.join(dataDir, 'cli-token')}. Is Pocket Code running from this checkout?`); }
const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-pocket-runner': process.env.POCKET_RUNNER_TOKEN };
async function call(p, body) {
  let r;
  try { r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) }); }
  catch (e) { die(`Pocket Code is not reachable at ${base}: ${e.name === 'TimeoutError' ? 'no answer in 30 seconds' : e.cause?.code || e.message}`); }
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  if (r.status === 404 && !data.code) die('Agents is switched off on this Pocket (or this Pocket is older than 1.132). The owner turns it on.', 5);
  die(data.error || `${r.status} from ${p}`, r.status === 401 ? 4 : r.status === 409 ? 2 : 1);
}
// The profile fields from the flags; --instructions-file reads the standing instructions from a file (or - for stdin).
function fields() {
  const f = {};
  for (const k of ['name', 'avatar', 'duty', 'engine', 'model', 'effort']) if (k in opts) f[k] = String(opts[k]);
  if ('role' in opts) f.duty = String(opts.role);
  if ('access' in opts) f.approvalMode = opts.access === 'default' ? '' : String(opts.access);
  const details = ['engine', 'model', 'effort'].filter(k => 'backup-' + k in opts);
  if ('backup' in opts) {
    if (details.length) die('Use either --backup or the --backup-… options.');
    if (!['off', 'default'].includes(opts.backup)) die('--backup is off or default. To choose a model, use --backup-engine and --backup-model.');
    f.backup = opts.backup === 'off' ? 'off' : '';
  }
  for (const k of details) f['backup' + k[0].toUpperCase() + k.slice(1)] = String(opts['backup-' + k]);
  if ('instructions' in opts) f.instructions = String(opts.instructions);
  if ('instructions-file' in opts) {
    const file = opts['instructions-file'];
    try { f.instructions = fs.readFileSync(file === '-' ? 0 : file, 'utf8'); } catch (e) { die(`Can't read the instructions file ${file}: ${e.code || e.message}`); }
  }
  return f;
}
const out = (data, text) => console.log(opts.json ? JSON.stringify(data, null, 1) : text);
const ACCESS = { full: 'Full access', review: 'Review actions', '': 'the default access' };
// In the list only when it is not the default: "backup off", "backup <model's label>".
const backupPart = a => a.backup === 'off' ? '; backup off' : a.backup === 'custom' ? `; backup ${a.backupResolved?.label || a.backupModel || a.backupEngine}` : '';
function backupLine(a) {
  const r = a.backupResolved;
  if (!r) return '';
  const text = a.backup === 'off' ? 'off' : r.none ? `none (${r.none})` : `${r.label}, ${r.effort || "the model's own level"}${a.backup === 'custom' ? '' : ' (default)'}`;
  return `\nBackup: ${text}${a.backupOn ? '' : ' (switched off on this Pocket)'}`;
}
const line = a => `${a.id}  ${a.avatar} ${a.name}  ${a.duty}  (${a.engine}${a.model ? ' ' + a.model : ''}${a.effort ? ', ' + a.effort : ''}${backupPart(a)}; ${ACCESS[a.access] ?? a.access}; ${a.assignments} assignment${a.assignments === 1 ? '' : 's'}${a.archived ? '; archived' : ''})`;

switch (cmd) {
  case 'prepare': {
    if (!opts.file) die('Use prepare --file <path|-> with a JSON array of assignments.');
    let assignments;
    try { assignments = JSON.parse(fs.readFileSync(opts.file === '-' ? 0 : opts.file, 'utf8')); }
    catch { die('The assignment file must contain JSON.'); }
    const d = await call('/api/specialists/agent/prepare', { assignments });
    console.log(JSON.stringify(d, null, 2));
    break;
  }
  case 'create': {
    const f = fields();
    if (!f.name) die('Give the agent a name: --name "April".');
    if (!f.duty) die('Say what the agent is for: --duty "Accounts receivable and collections".');
    const d = await call('/api/specialists/agent/create', f);
    out(d, `Created ${d.agent.avatar} ${d.agent.name} (${d.agent.id}) with ${ACCESS[d.agent.access] ?? d.agent.access}. It opens at ${d.agent.link}.\nAssign work from this conversation with pocket-agent prepare, or use the assignment form.`);
    break;
  }
  case 'update': {
    if (!arg) die('Name the agent to change: pocket-agent update <id> (pocket-agent list shows them).');
    const d = await call('/api/specialists/agent/update', { id: arg, ...fields() });
    out(d, `Changed ${d.agent.avatar} ${d.agent.name} (${d.agent.id}).`);
    break;
  }
  case 'propose-change': {
    if (!arg) die('Name the agent to change: pocket-agent propose-change <id> [--assignment <aid>] [--access review|full|default] [--paused true|false] ...');
    const body = { id: arg, ...fields() };
    if ('assignment' in opts) body.assignment = String(opts.assignment);
    if ('task' in opts) body.task = String(opts.task);
    if ('paused' in opts) {
      if (opts.paused !== 'true' && opts.paused !== 'false') die('--paused must be true or false.');
      body.paused = opts.paused === 'true';
    }
    const d = await call('/api/specialists/agent/propose-change', body);
    out(d, `Proposed change (${d.proposal.id}) for ${d.proposal.agentName}. An approval card is now waiting in this conversation and a push notification was sent.`);
    break;
  }
  case 'list': {
    const d = await call('/api/specialists/agent/list');
    if (opts.json) { console.log(JSON.stringify(d, null, 1)); break; }
    if (!d.agents.length) console.log('No agents yet.');
    for (const a of d.agents) console.log(line(a));
    if (d.createBlocked) console.log(`New agents can't be created here: ${d.createBlocked}`);
    break;
  }
  case 'show': {
    if (!arg) die('Name the agent: pocket-agent show <id>.');
    const d = await call('/api/specialists/agent/list');
    const a = d.agents.find(x => x.id === arg || x.name.toLowerCase() === String(arg).toLowerCase());
    if (!a) die('Unknown agent. pocket-agent list shows their ids.');
    const asgs = (a.assignmentList || []).map(x => `  ${x.id}  ${x.repeat}  (${ACCESS[x.access] ?? x.access}${x.paused ? '; paused' : ''})  ${x.task}`).join('\n');
    out(a, `${line(a)}${backupLine(a)}\nOpens at ${a.link}${asgs ? `\n\nAssignments:\n${asgs}` : ''}\n\nStanding instructions:\n${a.instructions || '(none)'}`);
    break;
  }
  default: die(`Unknown command: ${cmd}. Run pocket-agent help.`);
}
