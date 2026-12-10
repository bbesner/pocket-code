// Test-only Codex app-server for session-output.test.mjs: answers the read methods codex.mjs readCodexOutput uses,
// from the JSON file named by FAKE_OUTPUT_FILE ({ mode, turns, items }), and logs each method to FAKE_OUTPUT_LOG.
//   mode 'normal'   thread/turns/list + thread/items/list (small pages, so paging is exercised)
//   mode 'noturns'  a build without thread/turns/list: the reader falls back to thread/read includeTurns
//   mode 'legacy'   a legacy-format thread: thread/items/list is "not supported yet"
//   mode 'unpaged'  what Codex 0.166.0 does for a thread outside its paged store: both lists answer with an empty
//                   page and no error, while thread/read still has the turns
//   mode 'nohistory' the same, and thread/read has no turns either, only the first message as the thread's preview
import fs from 'node:fs';
import readline from 'node:readline';

const data = JSON.parse(fs.readFileSync(process.env.FAKE_OUTPUT_FILE, 'utf8'));
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const fail = (id, code, message) => send({ id, error: { code, message } });
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id == null) return; // notifications (initialized)
  const p = m.params || {};
  if (process.env.FAKE_OUTPUT_LOG) fs.appendFileSync(process.env.FAKE_OUTPUT_LOG, m.method + '\n');
  const page = (list, size) => { const at = Number(p.cursor || 0), n = Math.min(p.limit || size, size); return { data: list.slice(at, at + n), nextCursor: at + n < list.length ? String(at + n) : null }; };
  switch (m.method) {
    case 'initialize': return send({ id: m.id, result: {} });
    case 'thread/turns/list':
      if (data.mode === 'unpaged' || data.mode === 'nohistory') return send({ id: m.id, result: { data: [], nextCursor: null, backwardsCursor: null } });
      if (data.mode !== 'normal') return fail(m.id, -32601, 'method not found');
      if (p.itemsView !== 'notLoaded') return fail(m.id, -32602, 'expected itemsView notLoaded');
      return send({ id: m.id, result: page([...data.turns].reverse().map(t => ({ ...t, items: [], itemsView: 'notLoaded' })), 2) });
    case 'thread/items/list':
      if (data.mode === 'unpaged' || data.mode === 'nohistory') return send({ id: m.id, result: { data: [], nextCursor: null, backwardsCursor: null } });
      if (data.mode === 'legacy') return fail(m.id, -32601, 'thread/items/list is not supported yet');
      if (p.sortDirection !== 'asc') return fail(m.id, -32602, 'expected ascending');
      return send({ id: m.id, result: page(data.items, 3) });
    case 'thread/read':
      if (data.mode === 'nohistory') return send({ id: m.id, result: { thread: { id: p.threadId, preview: 'Plan it', turns: [] } } });
      return send({ id: m.id, result: { thread: { id: p.threadId, preview: 'Plan it', turns: p.includeTurns ? data.turns.map(t => ({ ...t, items: data.items.filter(i => i.turnId === t.id).map(i => i.item) })) : [] } } });
    default: return fail(m.id, -32601, 'unsupported in fake: ' + m.method);
  }
});
