// Per-specialist Claude PreToolUse guard against interpreter and file-writing heredocs.
// Claude Code's built-in shell parser can raise an unbypassable safety approval prompt on complex heredocs even in
// Full access, which would stall an unattended agent run. Enabling this guard for a specific specialist ID blocks
// those heredocs before Claude's permission layer runs and directs the agent to write a script file with Write and
// execute it by path instead. Globally off unless POCKET_CLAUDE_NO_HEREDOC_AGENTS names the specialist ID(s).
import path from 'node:path';
import { shellArg } from './skills.mjs';

const AGENT_ID = /^(?:sam-seo|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const INTERPRETER = /^(?:python(?:\d+(?:\.\d+)*)?|pypy3?|node|nodejs|deno|bun|bash|sh|dash|zsh|ksh|ash|fish|perl|ruby|php|awk|gawk|mawk|nawk|lua|rscript|tclsh|wish)$/i;

const NO_ARG_WRAPPERS = new Set(['command', 'exec', 'nohup', 'time', 'do', 'then', 'else', 'elif', '!', '{', '}']);
const ENV_VALUE_FLAGS = new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']);
const TIMEOUT_VALUE_FLAGS = new Set(['-k', '--kill-after', '-s', '--signal']);
const NICE_VALUE_FLAGS = new Set(['-n', '--adjustment']);
const STDBUF_VALUE_FLAGS = new Set(['-i', '--input', '-o', '--output', '-e', '--error']);

export const DEFAULT_DENY_REASON =
  'Blocked by unattended heredoc guard: do not pass code to an interpreter or write files with a heredoc (<<). ' +
  'Safe alternative: use the Write tool to create a script file inside your incident subfolder ' +
  '(for example <dispatch_id>/inspect.py or <dispatch_id>/inspect.mjs) and run it by path ' +
  '(python3 <dispatch_id>/inspect.py or node <dispatch_id>/inspect.mjs). Do not retry with a heredoc.';

export function parseGuardedAgents(raw) {
  const out = new Set();
  if (typeof raw !== 'string') return out;
  for (const part of raw.split(/[\s,]+/)) {
    const id = part.trim();
    if (id && AGENT_ID.test(id)) out.add(id);
  }
  return out;
}

export function claudeGuardHooks({ specialistId, guardedAgents, nodeBin, guardScript }) {
  if (!specialistId || !guardedAgents?.has(specialistId) || !nodeBin || !guardScript) return null;
  return {
    PreToolUse: [
      {
        matcher: 'Bash',
        hooks: [
          {
            type: 'command',
            command: `${shellArg(nodeBin)} ${shellArg(guardScript)}`,
            timeout: 5,
          },
        ],
      },
    ],
  };
}

function unquote(word) {
  let out = '';
  let quote = '';
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    if (quote === "'") {
      if (ch === "'") quote = '';
      else out += ch;
    } else if (quote === '"') {
      if (ch === '"' ) quote = '';
      else if (ch === '\\' && i + 1 < word.length && /["\\$`\n]/.test(word[i + 1])) out += word[++i];
      else out += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '\\' && i + 1 < word.length) {
      out += word[++i];
    } else {
      out += ch;
    }
  }
  return out;
}

// Tokenize one logical shell line (outside heredoc bodies), keeping quotes intact so `<<` inside strings is ignored.
function tokenizeLine(line) {
  const tokens = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    const ch = line[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue; }
    if (ch === '#') break; // unquoted comment at word boundary
    // Operators and separators
    if (line.startsWith('&&', i)) { tokens.push({ type: 'sep', value: '&&' }); i += 2; continue; }
    if (line.startsWith('||', i)) { tokens.push({ type: 'sep', value: '||' }); i += 2; continue; }
    if (ch === '|') { tokens.push({ type: 'pipe', value: '|' }); i++; continue; }
    if (ch === ';' || ch === '(' || ch === ')') { tokens.push({ type: 'sep', value: ch }); i++; continue; }
    if (line.startsWith('&>>', i)) { tokens.push({ type: 'redir_out', value: '&>>' }); i += 3; continue; }
    if (line.startsWith('&>', i)) { tokens.push({ type: 'redir_out', value: '&>' }); i += 2; continue; }
    if (ch === '&') { tokens.push({ type: 'sep', value: '&' }); i++; continue; }
    // Optional numeric fd immediately before < or > (e.g. 1>, 2>&1, 0<<EOF)
    let fdPrefix = '';
    if (/[0-9]/.test(ch)) {
      let j = i;
      while (j < n && /[0-9]/.test(line[j])) j++;
      if (j < n && (line[j] === '<' || line[j] === '>')) {
        fdPrefix = line.slice(i, j);
        i = j;
      }
    }
    if (line.startsWith('<<<', i)) { tokens.push({ type: 'redir_in', value: fdPrefix + '<<<' }); i += 3; continue; }
    if (line.startsWith('<<-', i)) { tokens.push({ type: 'heredoc', value: '<<-', stripTabs: true }); i += 3; continue; }
    if (line.startsWith('<<', i)) { tokens.push({ type: 'heredoc', value: '<<', stripTabs: false }); i += 2; continue; }
    if (line.startsWith('>&', i) || line.startsWith('<&', i)) {
      tokens.push({ type: 'redir_dup', value: fdPrefix + line.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if (line.startsWith('>>', i) || line.startsWith('>|', i)) {
      tokens.push({ type: 'redir_out', value: fdPrefix + line.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if (line[i] === '>') { tokens.push({ type: 'redir_out', value: fdPrefix + '>' }); i++; continue; }
    if (line[i] === '<') { tokens.push({ type: 'redir_in', value: fdPrefix + '<' }); i++; continue; }

    // Regular word (may include quoted regions and backslash escapes). Unquoted `$(` starts a nested segment so
    // `x=$(python3 - <<EOF ...)` is scanned too.
    let word = '';
    let quote = '';
    while (i < n) {
      const c = line[i];
      if (quote) {
        word += c;
        if (c === '\\' && quote === '"' && i + 1 < n) { word += line[++i]; }
        else if (c === quote) quote = '';
        i++;
        continue;
      }
      if (c === '\\' && i + 1 < n) { word += c + line[i + 1]; i += 2; continue; }
      if (c === "'" || c === '"') { quote = c; word += c; i++; continue; }
      if (c === '$' && line[i + 1] === '(') {
        if (word) { tokens.push({ type: 'word', value: word }); word = ''; }
        tokens.push({ type: 'sep', value: '$(' });
        i += 2;
        break;
      }
      if (/[\s;&|<>()]/.test(c)) break;
      word += c;
      i++;
    }
    if (word) tokens.push({ type: 'word', value: word });
  }
  return tokens;
}

// Resolve the underlying executable name + args after env assignments and common wrappers (`timeout`, `env`, `nice`, ...).
function effectiveCommand(rawWords) {
  const words = rawWords.map(unquote);
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (!w) { i++; continue; }
    if (ENV_ASSIGN.test(w)) { i++; continue; }
    const base = path.posix.basename(w);
    if (NO_ARG_WRAPPERS.has(base)) {
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        if (words[i] === '--') { i++; break; }
        i++;
      }
      continue;
    }
    if (base === 'env') {
      i++;
      while (i < words.length) {
        const arg = words[i];
        if (arg === '--') { i++; break; }
        if (ENV_VALUE_FLAGS.has(arg)) { i += 2; continue; }
        if (arg.startsWith('-')) { i++; continue; }
        if (ENV_ASSIGN.test(arg)) { i++; continue; }
        break;
      }
      continue;
    }
    if (base === 'timeout') {
      i++;
      while (i < words.length) {
        const arg = words[i];
        if (arg === '--') { i++; break; }
        if (TIMEOUT_VALUE_FLAGS.has(arg)) { i += 2; continue; }
        if (arg.startsWith('-')) { i++; continue; }
        break;
      }
      if (i < words.length) i++; // skip duration argument
      continue;
    }
    if (base === 'nice') {
      i++;
      while (i < words.length) {
        const arg = words[i];
        if (arg === '--') { i++; break; }
        if (NICE_VALUE_FLAGS.has(arg)) { i += 2; continue; }
        if (/^-\d+$/.test(arg) || arg.startsWith('-')) { i++; continue; }
        break;
      }
      continue;
    }
    if (base === 'stdbuf') {
      i++;
      while (i < words.length) {
        const arg = words[i];
        if (arg === '--') { i++; break; }
        if (STDBUF_VALUE_FLAGS.has(arg)) { i += 2; continue; }
        if (arg.startsWith('-')) { i++; continue; }
        break;
      }
      continue;
    }
    return { base, args: words.slice(i + 1) };
  }
  return { base: '', args: [] };
}

function isFileWriter(cmd, writesFile) {
  if (writesFile) return true;
  if (cmd.base === 'tee') return true;
  if (cmd.base === 'dd' && cmd.args.some(a => a.startsWith('of=') && a !== 'of=/dev/null')) return true;
  return false;
}

export function detectForbiddenHeredoc(command) {
  if (typeof command !== 'string' || !command.includes('<<')) return null;
  const lines = command.split('\n');
  const pendingHeredocs = [];

  for (const line of lines) {
    if (pendingHeredocs.length > 0) {
      const current = pendingHeredocs[0];
      const candidate = current.stripTabs ? line.replace(/^\t+/, '') : line;
      if (candidate === current.delimiter) pendingHeredocs.shift();
      continue;
    }

    const tokens = tokenizeLine(line);
    // Group tokens into pipeline chains separated by non-pipe separators (`;`, `&&`, `||`, `&`, `(`, `)`, `$(`).
    const pipelines = [[]];
    let seg = { words: [], heredocs: [], writesFile: false };
    const pushSeg = (newPipeline) => {
      if (seg.words.length || seg.heredocs.length || seg.writesFile) pipelines[pipelines.length - 1].push(seg);
      seg = { words: [], heredocs: [], writesFile: false };
      if (newPipeline && pipelines[pipelines.length - 1].length) pipelines.push([]);
    };

    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.type === 'pipe') { pushSeg(false); continue; }
      if (t.type === 'sep') { pushSeg(true); continue; }
      if (t.type === 'heredoc') {
        const next = tokens[i + 1];
        const delim = next?.type === 'word' ? unquote(next.value) : '';
        if (next?.type === 'word') i++;
        seg.heredocs.push({ operator: t.value, delimiter: delim, stripTabs: t.stripTabs });
        if (delim) pendingHeredocs.push({ delimiter: delim, stripTabs: t.stripTabs });
        continue;
      }
      if (t.type === 'redir_out') {
        const next = tokens[i + 1];
        const target = next?.type === 'word' ? unquote(next.value) : '';
        if (next?.type === 'word') i++;
        if (target && target !== '/dev/null') seg.writesFile = true;
        continue;
      }
      if (t.type === 'redir_in' || t.type === 'redir_dup') {
        if (tokens[i + 1]?.type === 'word') i++;
        continue;
      }
      if (t.type === 'word') seg.words.push(t.value);
    }
    pushSeg(false);

    for (const pipe of pipelines) {
      for (let idx = 0; idx < pipe.length; idx++) {
        const s = pipe[idx];
        if (!s.heredocs.length) continue;
        const cmd = effectiveCommand(s.words);
        if (cmd.base && INTERPRETER.test(cmd.base)) {
          return {
            kind: 'interpreter-heredoc',
            command: cmd.base,
            delimiter: s.heredocs[0].delimiter,
            reason: DEFAULT_DENY_REASON,
          };
        }
        if (isFileWriter(cmd, s.writesFile)) {
          return {
            kind: 'file-heredoc',
            command: cmd.base || 'redirect',
            delimiter: s.heredocs[0].delimiter,
            reason: DEFAULT_DENY_REASON,
          };
        }
        // Heredoc piped into an interpreter or file-writer later in the same pipeline (e.g. `cat <<EOF | python3 -`)
        for (let nextIdx = idx + 1; nextIdx < pipe.length; nextIdx++) {
          const downstream = effectiveCommand(pipe[nextIdx].words);
          if (downstream.base && INTERPRETER.test(downstream.base)) {
            return {
              kind: 'piped-interpreter-heredoc',
              command: downstream.base,
              delimiter: s.heredocs[0].delimiter,
              reason: DEFAULT_DENY_REASON,
            };
          }
          if (isFileWriter(downstream, pipe[nextIdx].writesFile)) {
            return {
              kind: 'piped-file-heredoc',
              command: downstream.base || 'redirect',
              delimiter: s.heredocs[0].delimiter,
              reason: DEFAULT_DENY_REASON,
            };
          }
        }
      }
    }
  }

  return null;
}

export function evaluateBashHookInput(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (payload.tool_name !== 'Bash') return null;
  const command = payload.tool_input?.command;
  const hit = detectForbiddenHeredoc(command);
  if (!hit) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: hit.reason,
    },
  };
}
