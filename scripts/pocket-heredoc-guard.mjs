#!/usr/bin/env node
// Claude Code PreToolUse hook for opt-in specialists (POCKET_CLAUDE_NO_HEREDOC_AGENTS).
// Reads Claude's hook JSON on stdin and denies interpreter / file-writing heredocs before Claude's
// shell safety parser can raise an unattended approval prompt.
import fs from 'node:fs';
import { evaluateBashHookInput } from '../heredoc-guard.mjs';

let raw = '';
try {
  raw = fs.readFileSync(0, 'utf8');
} catch {
  process.exit(0);
}
if (!raw.trim()) process.exit(0);

let payload;
try {
  payload = JSON.parse(raw);
} catch {
  process.exit(0);
}

const decision = evaluateBashHookInput(payload);
if (decision) process.stdout.write(JSON.stringify(decision) + '\n');
