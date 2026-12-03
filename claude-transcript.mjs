import {textBlocks, exclusiveBlocks} from './choices.mjs';

// ---------- transcript normalization ----------
function toolSummary(name, input) {
  if (!input) return name;
  if (name === 'Bash') return input.description || (input.command || '').slice(0, 140);
  if (name === 'Read' || name === 'Write' || name === 'Edit') return input.file_path || '';
  if (name === 'Skill') return input.skill || '';
  if (name === 'Agent' || name === 'Task') return input.description || '';
  if (name === 'WebFetch' || name === 'WebSearch') return input.url || input.query || '';
  try { return JSON.stringify(input).slice(0, 140); } catch { return ''; }
}

// The transcript format drifts across CLI versions — one surprising line must cost
// that line, never the whole session view.
export function normalizeLine(o, opts) {
  try { return normalizeLineInner(o, opts); } catch { return null; }
}

// Our attachment block at the end of a message reads back as file chips (name + path, so the client can thumbnail
// images), not raw bracket text. 1.89: a steered message is saved as a queued_command line, so both branches use it.
function splitAttachments(txt) {
  const am = txt.match(/\n\n\[Attached files? — read as needed:\n([\s\S]*?)\n\]\s*$/);
  if (!am) return { text: txt.trim() };
  return { text: txt.slice(0, am.index).trim(), files: am[1].split('\n').filter(Boolean).map(p => ({ n: p.split('/').pop(), p })) };
}

function normalizeLineInner(o, { sidechain = false } = {}) {
  // returns a display message or null. sidechain: reading a subagent's own transcript (1.82), where every line is one.
  if (o.isSidechain && !sidechain) return null;
  // a message steered/queued into a running turn lands as an attachment line, not a user line
  if (o.type === 'attachment' && o.attachment?.type === 'queued_command') {
    // prompt was an array of content blocks in older CLI versions, a plain string in newer ones
    const p = o.attachment.prompt;
    const raw = typeof p === 'string' ? p
      : Array.isArray(p) ? p.filter(b => b?.type === 'text').map(b => b.text).join('\n')
        : '';
    const txt = raw.trim();
    if (!txt || /^\s*<(local-command|command-name|system-remind|task-notification)/.test(txt)) return null;
    return { role: 'user', ...splitAttachments(raw), ts: o.timestamp };
  }
  // 1.83: a built-in slash command (/context, /usage, /compact…) answers in a system line; it is the reply.
  if (o.type === 'system' && o.subtype === 'local_command' && typeof o.content === 'string') {
    const out = o.content.replace(/<\/?local-command-(?:stdout|stderr)>/g, '').trim();
    return out ? { role: 'assistant', blocks: textBlocks(out), ts: o.timestamp } : null;
  }
  if (o.type === 'user') {
    // 1.89: a compaction's summary is written as a user line for the model (isCompactSummary, no isMeta); the owner
    // never sent it. The reader has no note row to say "compacted" with, so the line is left out.
    if (o.isCompactSummary) return null;
    // 1.89: Claude Code 2.1.199+ writes a background task's finish as a plain user line (origin.kind task-notification,
    // no isMeta); hidden as in the queued_command branch above, which shows nothing for it either
    if (o.origin?.kind === 'task-notification') return null;
    const c = o.message?.content;
    let txt = null;
    if (typeof c === 'string') txt = c;
    else if (Array.isArray(c)) {
      if (c.some(b => b.type === 'tool_result')) return null; // tool results ride user lines
      txt = c.filter(b => b.type === 'text').map(b => b.text).join('\n');
    }
    // 1.83: lines the CLI writes for the model (a skill's own instructions, image placeholders) are not the user's;
    // a message from another session and a safety stop notice still show
    if (o.isMeta && !/^\s*(Another Claude session|Your response above was stopped)/.test(txt || '')) return null;
    // 1.83: a slash command is saved as tags; show what was typed (/hello there), not nothing
    const cmd = txt && /^\s*<command-(?:name|message)>/.test(txt) && txt.match(/<command-name>\/?([^<]+)<\/command-name>/);
    if (cmd) { const args = txt.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1].trim(); return { role: 'user', text: '/' + cmd[1].trim() + (args ? ' ' + args : ''), ts: o.timestamp }; }
    if (!txt || !txt.trim() || /^\s*<(local-command|command-name|command-message|system-remind|task-notification)/.test(txt)) return null;
    return { role: 'user', ...splitAttachments(txt), ts: o.timestamp };
  }
  if (o.type === 'assistant') {
    const blocks = [];
    for (const b of o.message?.content || []) {
      if (b.type === 'text' && b.text?.trim()) blocks.push(...textBlocks(b.text)); // a trailing ```choices block → reply buttons
      if (b.type === 'tool_use') {
        // TodoWrite carries the plan — pass the list through so the client can draw a
        // live checklist instead of a truncated JSON blob on a ledger line.
        if (b.name === 'TodoWrite' && Array.isArray(b.input?.todos)) {
          blocks.push({ t: 'todo', todos: b.input.todos.map(x => ({ c: String(x.content ?? ''), s: String(x.status ?? '') })) });
        } else blocks.push({ t: 'tool', name: b.name, detail: toolSummary(b.name, b.input) });
      }
    }
    return blocks.length ? { role: 'assistant', blocks: exclusiveBlocks(blocks), ts: o.timestamp } : null; // 1.124.5: choices in one text part, done in another
  }
  return null;
}

