// Socket-activated local worker. Only these Pocket CLI reads are available to the voice service.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const root = process.env.POCKET_STATUS_ROOT || '/opt/pocket-status';
const page = 8;

function clean(text, limit = 180) {
  const value = String(text || '').trim();
  if (globalThis.PocketSecrets.scan(value, { mode: 'message' }).length) return '[sensitive text withheld]';
  return value.replace(/\s+/g, ' ').slice(0, limit);
}

function timestamp(ms) {
  return ms ? new Date(ms).toISOString() : null;
}

function row(s) {
  return {
    id: s.id, title: clean(s.title) || 'Untitled conversation', engine: s.provider,
    status: clean(s.state?.label) || 'Status unavailable',
    link: s.link || null,
    confirmed: s.state?.confirmed === true,
    active: s.active === true, needs_attention: s.waiting === true,
    updated_at: timestamp(s.mtimeMs), queued: s.state?.queued || 0,
  };
}

async function pocket(args) {
  const env = { ...process.env };
  if (env.CREDENTIALS_DIRECTORY) env.POCKET_DATA_DIR = env.CREDENTIALS_DIRECTORY;
  const { stdout } = await exec(process.execPath,
    [path.join(root, 'scripts/pocket-status.mjs'), ...args, '--json'],
    { env, timeout: 32000, maxBuffer: 4 * 1024 * 1024 });
  return JSON.parse(stdout);
}

function report(data) {
  return {
    checked_at: timestamp(data.checkedAt), paused: data.pause?.paused === true,
    counts_in_recent_window: data.counts, warnings: (data.warnings || []).map(w => clean(w)),
  };
}

async function detailFor(id, run, warnings = []) {
  let detail;
  try {
    detail = await run(['show', id, '--messages', '4', '--chars', '1200']);
  } catch (error) {
    if (error.code === 5) return { matches: [], resolution: 'Conversation unavailable', warnings };
    throw error;
  }
  const last = detail.messages?.findLast(m => m.role === 'assistant');
  const questionSets = (detail.questions || []).slice(0, 3).map(q => ({
    request_id: q.id, blocking: q.blocking === true,
    questions: (q.questions || []).map(item => ({
      id: item.id, question: clean(item.question),
      options: (item.options || []).slice(0, 30).map(option => clean(option)),
    })),
  })).filter(q => q.questions.length);
  const questions = questionSets.flatMap(q => q.questions.map(item => item.question));
  return { checked_at: timestamp(detail.checkedAt), warnings,
    session: row(detail), questions: questions.slice(0, 3),
    ...(questionSets.some(q => q.request_id) ? { question_requests: questionSets } : {}),
    approvals: (detail.approvals || []).slice(0, 3).map(a => clean(a.title || a.kind)),
    latest_assistant_update: last ? { at: last.ts || null, text: clean(last.text, 460) } : null };
}

export async function status({ view = 'overview', query = '' }, run, validId) {
  if (!['overview', 'running', 'waiting', 'recent'].includes(view) ||
      typeof query !== 'string' || query.length > 180) throw new Error('Invalid status request');
  query = query.trim();
  if (validId(query)) return detailFor(query, run);
  if (query) {
    // Request one extra row so truncation and ambiguity never look like unique matches.
    const data = await run(['list', '--query', query, '--limit', String(page + 1)]);
    const selected = data.sessions.length === 1 ? data.sessions[0] : null;
    if (!selected) {
      return { ...report(data), matches: data.sessions.slice(0, page).map(row),
        more_matches: data.sessions.length > page,
        resolution: data.sessions.length ? 'Choose a conversation by id' : 'No match in recent conversations' };
    }
    return detailFor(selected.id, run, report(data).warnings);
  }
  if (view === 'overview') {
    const [active, waiting] = await Promise.all(['active', 'waiting'].map(
      filter => run([filter, '--limit', String(page)])));
    const snapshot = report(active);
    const attention = report(waiting);
    return { ...snapshot, checked_at: attention.checked_at > snapshot.checked_at ? attention.checked_at : snapshot.checked_at,
      counts_in_recent_window: { ...snapshot.counts_in_recent_window, waiting: waiting.counts.waiting,
        approvals: waiting.counts.approvals, questions: waiting.counts.questions },
      warnings: [...new Set([...snapshot.warnings, ...attention.warnings])],
      running: active.sessions.map(row), waiting: waiting.sessions.map(row), limit_per_list: page };
  }
  const cmd = { running: 'active', waiting: 'waiting', recent: 'list' }[view];
  const data = await run([cmd, '--limit', String(page)]);
  return { ...report(data), sessions: data.sessions.map(row), limit: page };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await import(pathToFileURL(path.join(root, 'public/secret-detect.js')).href);
    const { validConversationId } = await import(pathToFileURL(path.join(root, 'engines.mjs')).href);
    // The peer half-closes after sending one small JSON object.
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 2048) throw new Error('Request too large');
      chunks.push(chunk);
    }
    const result = await status(JSON.parse(Buffer.concat(chunks).toString('utf8')), pocket, validConversationId);
    process.stdout.write(JSON.stringify({ result }));
  } catch {
    process.stdout.write(JSON.stringify({ error: 'Live Pocket status unavailable. Retry shortly.' }));
  }
}
