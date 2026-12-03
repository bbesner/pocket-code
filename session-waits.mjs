// Keep only evidence for this reply. A tool result removes its own entry, even
// when concurrent waits complete out of order. Nothing here survives a turn.
const HEARTBEAT_MS = 30_000;

export function timerWait(ms, label = 'Waiting for a timer') {
  return Number.isSafeInteger(ms) && ms > 0 ? { label, duration: ms } : null;
}

export function commandWait(command) {
  if (typeof command !== 'string' || command.length > 4096) return null;
  // Codex sometimes supplies the shell wrapper. Match a single simple command.
  const cmd = command.trim().replace(/^\/(?:usr\/)?bin\/(?:ba)?sh -l?c (['"])([^'"\n]*)\1$/, '$2');
  const timer = /^sleep[ \t]+(\d+(?:\.\d+)?)([smh]?)(?: +# (Waiting for [\p{L}\p{N}][\p{L}\p{N} ._-]{0,48}))?$/u.exec(cmd);
  if (timer) return timerWait(Math.ceil(Number(timer[1]) * ({ m: 60, h: 3600 }[timer[2]] || 1) * 1000), timer[3]);
  if (!/^[\w ./=:@-]+$/.test(cmd)) return null;
  const words = cmd.split(/\s+/);
  if (words.includes('--help') || words.includes('-h')) return null;
  if (words[0] === 'gh' && words[1] === 'pr' && words[2] === 'checks' && words.includes('--watch'))
    return { label: 'Waiting for GitHub checks' };
  if (words[0] === 'gh' && words[1] === 'run' && words[2] === 'watch')
    return { label: 'Waiting for a GitHub workflow' };
  return null;
}

export function startWait(turn, id, wait, now = Date.now()) {
  if (!id || !wait) return;
  (turn.liveWaits ||= new Map()).set(id, { label: wait.label, until: now + (wait.duration || HEARTBEAT_MS), timed: Boolean(wait.duration) });
}

export function waitProgress(turn, id) {
  const wait = turn.liveWaits?.get(id);
  if (wait && !wait.timed) wait.until = Date.now() + HEARTBEAT_MS;
}

export function activeWait(turn, now = Date.now()) {
  if (!turn || turn.done || turn.stopped || turn.stalled) return null;
  for (const wait of turn.liveWaits?.values() || []) if (now < wait.until) return wait.label;
  return null;
}
