// A backup model for Pocket Agents (docs/plans/agent-backup-model.md). When an assignment's run cannot start or its model
// fails, the same event runs once more on a second engine and model. This file is the pure part: which backup an agent
// has, what follows a run's end, the text the backup receives, and the fixed words the owner reads. It imports nothing
// and reads nothing: every outside fact comes in as an argument (test/agent-backup-store.test.mjs).

// ---------- codes and their words ----------
// The run store, the audit log and the pushes hold codes or these words, never the engine's own error text. A code this
// file does not know never reaches the owner: it reads as the general words.
const REASONS = {
  limit: 'usage limit reached',
  signed_out: 'the engine was not signed in',
  error: 'the model returned an error',
  exited: 'the engine stopped unexpectedly',
  stalled: 'no activity for a long time', // with minutes: "no activity for N minutes"
  not_started: 'could not start',
  engine_off: 'the engine is not available',
  plan_ceiling: 'plan ceiling reached',
  interrupted: 'cut off by a restart',
  unconfirmed: 'the start could not be confirmed',
};
const WHYS = {
  agent_off: 'the backup is off for this agent',
  no_default: 'this engine has no default backup',
  engine_unavailable: 'the backup engine is not available',
  model_unavailable: 'the backup model is not available',
  same_model: 'the backup is the same model',
  refused: 'an approval was refused in this run',
  same_problem: 'a backup would hit the same problem',
  retry_lost: 'the run was waiting for its usage limit and was not retried',
  paused: 'the assignment was paused',
  gone: 'the assignment or agent was removed',
  owner_took_over: 'you continued the run yourself',
  daily_limit: 'the daily limit was reached',
  plan_ceiling: "the backup engine's plan ceiling was reached",
  feature_off: 'the backup model setting was switched off',
  cancelled: 'you cancelled the run',
};
export const REASON_CODES = Object.freeze(Object.keys(REASONS));
export const WHY_CODES = Object.freeze(Object.keys(WHYS));
export function reasonWords(code, { minutes } = {}) {
  if (code === 'stalled' && Number.isFinite(minutes) && minutes > 0) return `no activity for ${minutes} minute${minutes === 1 ? '' : 's'}`;
  return Object.hasOwn(REASONS, code) ? REASONS[code] : REASONS.error;
}
// `not_loaded` is not a stored code (the run waits); shown on a page meanwhile, it reads as an unavailable model.
export const whyWords = code => Object.hasOwn(WHYS, code) ? WHYS[code] : WHYS.model_unavailable;

// ---------- what an error text says ----------
// A label for the owner only: no decision depends on it.
const SIGNED_OUT = [
  /\bnot (?:logged|signed) in\b/i, /\b(?:log|sign) ?in again\b/i, /\bplease (?:run \/login|log ?in|sign in)\b/i, /\brun [`'"]?(?:\/login|(?:claude|codex) (?:auth )?login)\b/i,
  /\binvalid (?:x-)?api[ -]key\b/i, /\bauthentication_error\b/i, /\b(?:oauth |access |refresh )?token (?:has |was |is )?(?:been )?(?:expired|revoked)\b/i,
  /\b401\b.{0,20}\bunauthorized\b/i, /\bAPI error:? 401\b/i,
];
export const looksSignedOut = text => typeof text === 'string' && SIGNED_OUT.some(re => re.test(text));
// The reason code of an error ending (outcome `error`): `stalled` is the turn's own flag; the rest is read from the text.
export function errorReason(text, { stalled = false } = {}) {
  if (stalled) return 'stalled';
  if (looksSignedOut(text)) return 'signed_out';
  return typeof text === 'string' && /^\w+ exited\b/i.test(text.trim()) ? 'exited' : 'error';
}

// ---------- which backup an agent has ----------
export const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// The highest level of `supported` that is not above `effort`; its lowest when every level is above. '' (the model's own
// level) for a level this order does not know. No list to check against: the level as asked.
export function fitEffort(effort, supported) {
  if (!effort || effort === 'default') return '';
  if (!supported?.length || supported.includes(effort)) return effort;
  const at = EFFORT_ORDER.indexOf(effort), known = EFFORT_ORDER.filter(e => supported.includes(e));
  if (at < 0 || !known.length) return '';
  return known.filter(e => EFFORT_ORDER.indexOf(e) <= at).at(-1) || known[0];
}
const chosen = model => model && model !== 'default' ? model : '';
const sameId = (a, b) => a.replace(/\[1m\]$/i, '') === b.replace(/\[1m\]$/i, '');

// resolveBackup(profile, deps) -> { engine, model, effort, label } | { none: <why code or 'not_loaded'> }
// Worked out each time it is needed and never saved on the agent, so a newer model is used as soon as it is offered.
// deps, all functions:
//   featureOn()               the install switch (server.mjs backupOn)
//   engines()                 engine ids agents may use here (specialistEngines)
//   defaultEngine()           the engine of an agent that names none (specialistDefaultEngine)
//   takesUnattended(engine)   engines.mjs
//   codexOn(), claudeInstalled()
//   codexModelsRead()         Codex has listed its models since the start
//   codexModels()             [{ id, efforts? }], the newest of each family (codexKnownModels)
//   newestAstra(), newestOpus()   model id or null
//   codexSuccessor(id)        the id that runs instead of a replaced one, else the id itself
//   claudeSuccessor(id)       the same for Claude, or null (successorOf with the policy)
//   claudeOffered(id)         is this Claude model offered here
//   capEffort(effort, max), maxEffort()   the managed policy's ceiling for Claude
//   pocketDefault(engine)     { model, effort } a turn on Default gets
//   configuredModel(engine)   the model the engine's own config names, for a turn with neither; null when unknown (optional)
//   modelLabel(engine, id)    projectModelLabel
export function resolveBackup(profile, deps) {
  if (!deps.featureOn()) return { none: 'feature_off' };
  if (profile.backup === 'off') return { none: 'agent_off' };
  const custom = profile.backup === 'custom', main = profile.engine || deps.defaultEngine();
  let engine;
  if (custom) {
    engine = profile.backupEngine;
    if (!engine || !deps.engines().includes(engine) || !deps.takesUnattended(engine)) return { none: 'engine_unavailable' };
  } else {
    if (main !== 'claude' && main !== 'codex') return { none: 'no_default' };
    engine = main === 'claude' ? 'codex' : 'claude';
    if (!(engine === 'codex' ? deps.codexOn() : deps.claudeInstalled())) return { none: 'engine_unavailable' };
  }
  const saved = custom ? chosen(profile.backupModel) : '';
  // The id a saved model really runs as, or null when it is not offered any more.
  const claudeModel = id => { const next = deps.claudeSuccessor(id) || id; return deps.claudeOffered(next) ? next : null; };
  let model, efforts;
  if (engine === 'codex') {
    // Without the list neither the model nor its levels can be checked.
    if (!deps.codexModelsRead()) return { none: 'not_loaded' };
    model = saved ? deps.codexSuccessor(saved) : deps.newestAstra();
    const known = deps.codexModels().find(m => m.id === model);
    if (!known) return { none: 'model_unavailable' };
    efforts = known.efforts;
  } else if (engine === 'claude') {
    model = saved ? claudeModel(saved) : deps.newestOpus();
    efforts = CLAUDE_EFFORTS;
  } else model = saved; // OpenRouter: no "newest", and its model list is not at hand here
  if (!model) return { none: 'model_unavailable' };
  if (engine === main) {
    // What the agent's own runs use: its model, else the default (as a turn's own defaults do, server.mjs withDefaults).
    const own = chosen(profile.model), dflt = chosen(deps.pocketDefault(main)?.model);
    // The engine's own config runs as it is written there: Pocket moves only its own choices to a newer version.
    const runs = (main === 'claude' ? (own && claudeModel(own)) || (dflt && claudeModel(dflt)) : main === 'codex' ? deps.codexSuccessor(own || dflt) : own || dflt)
      || deps.configuredModel?.(main);
    if (runs && sameId(runs, model)) return { none: 'same_model' };
  }
  let effort = (custom && chosen(profile.backupEffort)) || chosen(profile.effort) || chosen(deps.pocketDefault(main)?.effort);
  // OpenRouter's levels are the model's own and are checked when its session starts, so they pass as they are.
  if (engine !== 'acp') effort = fitEffort(effort, efforts);
  if (engine === 'claude' && effort) effort = deps.capEffort(effort, deps.maxEffort());
  return { engine, model, effort, label: deps.modelLabel(engine, model) || model };
}

// ---------- what follows a run's end ----------
const CLASS_OF = { error: 'C4', signed_out: 'C5', exited: 'C6', not_started: 'C7', engine_off: 'C7', limit: 'C8', stalled: 'C9', interrupted: 'C10', unconfirmed: 'C11', plan_ceiling: 'C12' };
const REASON_OF = { limit: 'limit', jobs_off: 'limit', interrupted: 'interrupted', not_started: 'not_started' };
// classifyEnd({ status, outcome, run, info }) -> { cls, reason }: the plan's failure class of an ending, and the reason
// code (null when nothing failed). run: the stored run before this end. info: { reason, usedTools, minutes, sameProblem,
// retryLost }. C13 and C14 are not endings (no run row stays), so they never come out of here.
// A limit is a lost retry (C16) when info.retryLost says so, when Job keys went off, or when the run was already waiting
// (`limited`) and the caller names no reason of its own; a fresh limit says reason 'limit'.
export function classifyEnd({ status, outcome, run = {}, info = {} }) {
  info ||= {};
  if (status === 'done') return { cls: 'C1', reason: null };
  if (outcome === 'stopped') return { cls: 'C2', reason: null };
  const reason = Object.hasOwn(REASONS, info.reason) ? info.reason : REASON_OF[outcome] || 'error';
  if (run.backupOf) return { cls: 'C17', reason };
  if (run.refused) return { cls: 'C3', reason };
  if (info.sameProblem && reason !== 'engine_off') return { cls: 'C15', reason };
  if (info.retryLost || outcome === 'jobs_off' || (outcome === 'limit' && run.limited && !info.reason)) return { cls: 'C16', reason };
  return { cls: CLASS_OF[reason], reason };
}
// Did the failed run use tools? 'yes' unless it is known that it did not.
export function toolsUsed({ cls, run = {}, info = {} }) {
  if (run?.usedTools === 'yes' || info?.usedTools === 'yes') return 'yes';
  if (cls === 'C12') return 'no'; // held by the gate, never started
  if (['C9', 'C10', 'C11'].includes(cls)) return 'unknown';
  return info?.usedTools === 'no' ? 'no' : 'unknown';
}
const NO_BACKUP = { C3: 'refused', C15: 'same_problem', C16: 'retry_lost' };
// decideEnd({ agentRun, on, status, outcome, run, info, resolved, at }) -> what the write that ends the run does (plan 4.1).
//   { action: 'today' }                              not this feature's: the code as it was
//   { action: 'done', cls }                          plan the follow-ups
//   { action: 'stopped', cls }                       no backup, no follow-ups, no push
//   { action: 'pending', cls, reason, backup }       save `backup`; no follow-ups and no push yet
//   { action: 'failed', cls, reason, backup?, why? } final: follow-ups, noticeDue, push. `backup` ({ state: 'none' … }) is
//                                                    for the main run; a backup run (C17) has none, save its `reason` as failReason.
// agentRun: isSpecialistRun. on: backupOn(). resolved: resolveBackup's answer, or a function giving it (asked only when it matters).
export function decideEnd({ agentRun, on, status, outcome, run = {}, info = {}, resolved, at }) {
  if (!agentRun || (!on && !run.backup && !run.backupOf)) return { action: 'today' };
  const { cls, reason } = classifyEnd({ status, outcome, run, info });
  if (cls === 'C1') return { action: 'done', cls };
  if (cls === 'C2') return { action: 'stopped', cls };
  if (cls === 'C17') return { action: 'failed', cls, reason };
  const when = at ? { at } : {};
  let why = NO_BACKUP[cls];
  if (!why) {
    const r = typeof resolved === 'function' ? resolved() : resolved;
    if (r?.engine || r?.none === 'not_loaded') return { action: 'pending', cls, reason, backup: { state: 'pending', reason, usedTools: toolsUsed({ cls, run, info }), ...when } };
    why = r?.none || 'model_unavailable';
  }
  return { action: 'failed', cls, reason, why, backup: { state: 'none', reason, why, ...when } };
}

// ---------- the backup's text ----------
export const PREFACE = 'Note from Pocket: an earlier attempt at this same assignment, on another model, failed partway. Some of its steps may '
  + 'already be done. Before you repeat any step that sends, posts, pays, deletes or changes something, check whether it was '
  + 'already done, and do not do it twice. If you cannot tell whether such a step was done, do not repeat it: say so in your '
  + 'report. Then finish the assignment below.';
export const needsPreface = usedTools => usedTools !== 'no';
export const backupText = (brief, usedTools) => needsPreface(usedTools) ? `${PREFACE}\n\n${brief}` : String(brief);

// ---------- what the owner reads ----------
// Every argument is a code, a number or a model's label, except `line`, the finished reply's first line, as today.
const capital = s => s.charAt(0).toUpperCase() + s.slice(1);
const noBackup = why => `No backup ran: ${whyWords(why)}.`;
export const finishedPush = ({ line = '', backupLabel = '' } = {}) => backupLabel ? `On the backup (${backupLabel}): ${line || 'finished'}` : line || 'Finished';
// backup: { label, reason } when the backup ran and failed too; else `why` says why none ran.
export function failedPush({ label, reason, minutes, backup = null, why, paused = false }) {
  return `Not finished. ${label}: ${reasonWords(reason, { minutes })}. ${backup ? `Backup ${backup.label}: ${reasonWords(backup.reason, { minutes })}.` : noBackup(why)}${paused ? ' The assignment is paused.' : ''}`;
}
// The sentence under a run row, from the stored run; '' when it has none. mainLabel: the main run's model, for a backup run.
export function runNote(run, { mainLabel = '', minutes } = {}) {
  if (run?.backupOf) return `Ran on the backup because ${mainLabel || "the agent's own model"} failed: ${reasonWords(run.backupReason, { minutes })}.`;
  const b = run?.backup; if (!b) return '';
  const next = b.state === 'pending' ? 'The backup is about to start.' : b.state === 'started' ? 'The backup took over.' : noBackup(b.why);
  return `${capital(reasonWords(b.reason, { minutes }))}. ${next}`;
}
const backupSentence = ({ backup, why, minutes }) => backup ? `The backup ${backup.label} failed too: ${reasonWords(backup.reason, { minutes })}.` : noBackup(why);
// An assignment's `lastFailure`, and `held` when the assignment is paused because no run of the event could start.
export const lastFailureText = ({ label, reason, minutes, backup = null, why }) => `Last run failed: ${reasonWords(reason, { minutes })} on ${label}. ${backupSentence({ backup, why, minutes })}`;
export const startFailedHeld = ({ reason, minutes, backup = null, why }) => `Start failed: ${reasonWords(reason, { minutes })}. ${backupSentence({ backup, why, minutes })}`;
