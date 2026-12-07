import fs from 'node:fs';
import readline from 'node:readline';
import { normalizeLine } from './claude-transcript.mjs';

function visibleText(block) {
  if (block.t === 'choices') return block.options.map((o, i) => o + (block.rec === i ? ' (Recommended)' : '')).join('\n');
  if (block.t === 'questions') return (block.items || []).map(q => q.question + (q.options?.length ? '\n' + q.options.map((o, i) => '- ' + o + (q.rec === i ? ' (Recommended)' : '')).join('\n') : '')).join('\n'); // 1.158.0
  return ['text', 'question', 'done'].includes(block.t) ? block.text : '';
}

function visibleMessage(row, provider) {
  if (provider === 'claude') {
    const msg = normalizeLine(row);
    if (!msg) {
      const parts = row.message?.content;
      if (row.type === 'user' && !row.isMeta && !row.isSidechain && Array.isArray(parts) &&
          parts.some(b => b?.type === 'image') && !parts.some(b => b?.type === 'tool_result'))
        return { role: 'user', text: '[Image in the previous request]' };
      return null;
    }
    const text = msg.role === 'user'
      ? [msg.text, ...(msg.files || []).map(f => f.p)].filter(Boolean).join('\n')
      : (msg.blocks || []).map(visibleText).filter(Boolean).join('\n');
    return text ? { role: msg.role, text } : null;
  }
  // The public history events omit developer messages, reasoning and tool output.
  if (row.type !== 'event_msg') return null;
  const p = row.payload;
  if (p?.type === 'user_message' || p?.type === 'agent_message') {
    const text = p.message || (p.type === 'user_message' && p.images?.length ? '[Image in the previous request]' : '');
    return typeof text === 'string' ? { role: p.type === 'user_message' ? 'user' : 'assistant', text, phase: p.phase } : null;
  }
  const item = p?.item;
  if (p?.type !== 'item_completed' || !['UserMessage', 'AgentMessage'].includes(item?.type)) return null;
  const parts = Array.isArray(item.content) ? item.content : [];
  const text = parts.map(b => b?.type === 'text' ? b.text :
    item.type === 'UserMessage' && /image/i.test(b?.type || '') ? '[Image in the previous request]' : '').filter(Boolean).join('\n');
  return text ? { role: item.type === 'UserMessage' ? 'user' : 'assistant', text, phase: item.phase } : null;
}

async function* history(file, provider) {
  const stream = fs.createReadStream(file);
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row) continue;
      const msg = visibleMessage(row, provider);
      if (msg?.text?.trim()) yield msg;
    }
  } finally { lines.close(); stream.destroy(); }
}

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const excerpt = text => text.length <= 8000 ? text : text.slice(0, 3900) + '\n[… abbreviated for the handoff …]\n' + text.slice(-3900);

export async function coldBriefing(file, provider, cli) {
  let request = '', reply = '';
  for await (const msg of history(file, provider)) {
    if (msg.role === 'user') { request = excerpt(msg.text); reply = ''; }
    else if (msg.phase !== 'commentary') reply = excerpt(msg.text);
  }
  if (!request || !reply) return null;
  return [
    'Cold handoff. The previous exchange below is background. Follow the owner’s new request. If none is given, ask what to pick up.',
    'To find an earlier detail, search the old conversation locally. Replace SEARCH_WORDS with a literal phrase:',
    'node ' + quote(cli) + ' ' + provider + ' ' + quote(file) + ' SEARCH_WORDS',
    'Previous request:\n' + request, 'Previous reply:\n' + reply,
  ].join('\n\n');
}

export async function searchHistory(file, provider, query) {
  const needle = query.trim().toLowerCase(), matches = [];
  if (needle.length < 2 || needle.length > 200) throw new Error('Use a search phrase of 2 to 200 characters.');
  for await (const msg of history(file, provider)) {
    const i = msg.text.toLowerCase().indexOf(needle);
    if (i < 0) continue;
    matches.push(msg.role + ': ' + msg.text.slice(Math.max(0, i - 180), i + needle.length + 260));
    if (matches.length > 8) matches.shift();
  }
  return matches;
}
