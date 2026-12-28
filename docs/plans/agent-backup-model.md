# A backup model for Pocket Agents

Status: **build specification, built in 1.187.0.** Written against Pocket Code 1.185.0 (build 332). Line numbers are from that
version and will drift; the function names are the anchor. "Main" means the agent's own engine and model. "Backup" means the
second one. "Event" means one thing that starts an assignment: a due time, an email, an Inbox entry, a webhook call,
another assignment's end, or a tap on Run now.

## Decided by the owner

1. Every agent can have a backup engine, model and effort.
2. Every agent has one by default. A Claude agent falls back to the newest GPT Astra offered. A Codex agent falls back to
   the newest Opus offered. The default backup effort is the agent's own effort, capped to what the backup model supports.
   An agent can override its backup or switch it off.
3. The backup takes over when a run cannot start or the model fails. It does not take over when a run is only slow.
4. The backup run is the same event, agent, standing instructions, workspace folder and access. Only engine, model and
   effort differ.

## Rules that follow

- One event gives at most one main run and one backup run. A failed backup is never retried. Nothing loops.
- The feature is one install-level switch, **off** by default. Off means today's behaviour, unchanged.
- No event ends in silence. If the main run fails and no backup finishes the work, the owner gets a push and the agent's
  page says why.
- Job keys are not part of this release.
- Chats the owner has with an agent are not part of it either. Only assignment runs have a backup.

---

## 1. Today's behaviour

### 1.1 How a run starts

| Step | Where |
|---|---|
| Every 30 s the scheduler looks for due times and queued events (`POCKET_SPECIALIST_TICK_MS`) | `server.mjs:10386` |
| Run now, `now` and `once` go through the same function | `server.mjs:10342`, `10260` `runSpecialist` |
| The occurrence id is `inbox:<event>`, `event:<event>`, the due time, or a random id for Run now | `server.mjs:10268` |
| A run already in progress for the assignment stops the start | `server.mjs:10269` |
| A stored run with the same occurrence id means the event was already used. It is consumed. If that run was `not_started`, the assignment is paused | `server.mjs:10271-10282` |
| Slots: 4 for the install (`POCKET_SPECIALIST_INSTALL_SLOTS`), 2 per agent. None free: `held='Waiting for a background slot'` | `server.mjs:10224`, `10283-10288` |
| The run is reserved: status `starting`, `specialistPhase:'reserved'` | `server.mjs:10295`, `job-keys.mjs:223` |
| The gate checks Pause all, plan ceiling, daily limit and attended-only engines. Refused: the run row is dropped, `held=<reason>`, and the event stays queued | `server.mjs:10298-10306`, `927` |
| `specialistPhase:'launching'` is saved, then the engine is started | `server.mjs:10308-10309`, `9144` `startJobTurn` |
| Status `working` and the conversation are saved, then the event is consumed | `server.mjs:10312-10315`, `10255` |

Both engines get the same standing instructions, because `specialistContext` (`server.mjs:815`) builds them from the profile
for every engine. The task text comes from `assignmentBrief` (`server.mjs:10234`). The folder is `specialistWorkspace`
(`server.mjs:10032`). The access is the assignment's, else the agent's (`server.mjs:10291`).

Both engines write their on-disk marker before the prompt is sent: Claude in `spawnRunner` (`server.mjs:2493`), Codex in
`startCodexTurn` (`codex.mjs:1287`, `turn.recorded`). So a start that Pocket finds unconfirmed after a restart, and cannot
adopt, did not receive its prompt on those two engines. OpenRouter gives no such guarantee.

### 1.2 Status and outcome values

- Status in the store: `starting`, `working`, `done`, `failed`. The API adds `needs_you` and `waiting` (`server.mjs:9300`).
- Outcome: `ok`, `error`, `stopped`, `limit`, `interrupted`, `not_started`, `jobs_off`.
- Flags on an agent run: `specialistPhase`, `limited`, `afterRecovery`, `pendingAfter`, `chainDepth`, `idempotencyKey`.

### 1.3 Every way a run ends today

All of these pass through `finishAgentAwareRun` (`server.mjs:10182`), from `jobFinished` (`9106`), `jobEndRun` (`9051`) or
`finishFailedSpecialistStart` (`10218`).

| Ending | Signal in the code | What the owner sees today |
|---|---|---|
| The model finished | Claude `result` with `subtype:'success'` and no `is_error` (`server.mjs:2385`). Codex `turn/completed` (`codex.mjs` `onTurnNotify`, ~1390) | Status Completed. Push with the first line, or "Finished" (`server.mjs:9134`) |
| The model finished with an empty reply | The same signals. Outcome `ok`, no `reply` | Completed. Push "Finished" |
| The model returned an error | Claude: `result` with another subtype or `is_error`, text from `result`, `errors` or `API error <status>` (`server.mjs:2385-2394`). Codex: `turn/failed`, `turn/aborted`, `error`. OpenRouter: `acpTurnFinished` (`server.mjs:4853`). Outcome `error` | Failed. Push "The assignment needs attention". The reason is only in the conversation |
| Sign-in expired or missing | No signal of its own. It arrives as an error result or as an exit with stderr. The words are the only clue | As above |
| The process ended | Claude `claude exited <code>: <stderr>` (`server.mjs:2836`). Codex `codex exited` | As above |
| The CLI is missing or broken | Claude: the spawn succeeds or errors later, so it is an exit ending, not a start failure. Codex: `openCodexSession` throws (`codex.mjs` ~1216) | Claude: as above. Codex: as "could not start" |
| No activity for 30 minutes | `stallCheck` sets `turn.stalled` (`server.mjs:2722`). It skips replies with background work, or an approval or question waiting. Text "Stopped: no activity for N minutes" (`2830`) | As "returned an error" |
| Usage limit | Claude: `detectRateLimit` on the error text and stderr (`server.mjs:2113`, `2846-2853`). Codex: `isCodexLimit` gives `ev.limit` (`codex.mjs` ~1744, `server.mjs:4419`). OpenRouter: `server.mjs:4860`. Outcome `limit` | The run stays `working` with `limited:true` (`server.mjs:9112`). A retry waits for the reset. The conversation's own usage-limit push goes out |
| The waiting retry is lost | `jobRetryDied` (`server.mjs:9061`) or `jobSettle` (`9033`). Outcome `limit`, `stopped` or `jobs_off` | Failed. Push "The assignment needs attention", except for `stopped` |
| Stopped: Cancel run, Stop, Pause all, longest unattended reply | `turn.stopped`. Outcome `stopped` (`server.mjs:2856`, `4431`, `8262`, `8509`) | "Cancelled". No push from the run (`9127`). No follow-up assignment starts (`10184`). The longest-reply limit sends its own push |
| Cancel run while a retry waits | `cancelRetry` without the owner as sender (`server.mjs:10335-10339`) | Ends as `limit`, not `stopped` |
| Cut off by a restart | `jobSettle`, outcome `interrupted` | Failed. Push "The assignment needs attention" |
| Could not start | `startJobTurn` throws, outcome `not_started` (`server.mjs:10318-10324`) | **No push.** A timed or event assignment is **paused** with `held='Start failed. Review the last run.'` |
| Start not confirmed after a restart | `launching` at boot and no adopted reply. `job-keys.mjs:139` sets `not_started` and `afterRecovery` | **No push.** The next pass **pauses** the assignment with `held='Start could not be confirmed. Review the last run before resuming.'` (`server.mjs:10278`) |

There are three more facts to know:

- "Overloaded" errors match the usage-limit pattern, so today they also wait about an hour (`server.mjs:2113`).
- Codex can reject or time out `turn/start`. `codex.mjs` then ends the turn first (so `jobFinished` settles the run as
  `error`) and throws after that. The catch at `server.mjs:10319` sees a run that is no longer `starting` and does nothing.
- A refused approval does not end a run. The model is told "The user denied this action…" and goes on. Approvals have no
  timeout.

### 1.4 What "cannot start" and "the model failed" mean

- **Cannot start:** `startJobTurn` threw, or the start was not confirmed after a restart.
- **The model failed:** the run started, then ended with outcome `error`, `limit` or `interrupted`.

### 1.5 What sets `held`, what pauses, what pushes

| Action | Where |
|---|---|
| `held` = a slot message or a gate reason (`paused`, `plan_ceiling`, `daily_limit`, `attended_only`, `feature_off`). Not a pause. The event waits | `server.mjs:10286`, `10305` |
| `held` + `paused=true`: start failed; start not confirmed | `server.mjs:10321`, `10278` |
| Push when a run ends, except `stopped` | `server.mjs:9134` |
| Push "Unattended work held", once per reason per day | `server.mjs:948` `autoNotice` |
| No push: the two pausing cases above | — |

---

## 2. Failure classes

"Yes" means a backup starts if the switch is on and a backup is available (section 3.3).

| # | Ending of the main run | Backup | Why | Signal |
|---|---|---|---|---|
| C1 | Finished, whatever the answer says, also when empty | No | The model did its work | outcome `ok` |
| C2 | Stopped: Cancel run, Stop, Pause all, longest unattended reply | No | A person or a limit chose to stop it | outcome `stopped`, `turn.stopped` |
| C3 | An approval was refused during the run, and the run then failed | No | The owner said no. Another model must not try again | new `refused` flag on the run (4.7) |
| C4 | Error result, API error, `turn/failed` | Yes | The model failed | outcome `error` |
| C5 | Sign-in missing or expired | Yes | The engine cannot work | outcome `error`; words only |
| C6 | The process ended, or the CLI is missing or broken | Yes | The engine failed | `claude exited`, `codex exited`, `openCodexSession` throw |
| C7 | `startJobTurn` threw because of the engine: engine switched off, Codex would not open, sign-in in progress, `turn/start` rejected or timed out | Yes | The run could not start | the throw, without `notStarted`, or the "not enabled" refusal at `server.mjs:9150` |
| C8 | Usage limit or overloaded | Yes, at once, instead of waiting | The model is not available now | `retryAt` in `finalizeTurn`; `ev.limit`; `limited` in `acpTurnFinished` |
| C9 | No activity for the stall time | Yes, with preface | The engine hung. This is not "slow": there is no output and no CPU use, and nothing waits for the owner | `turn.stalled` |
| C10 | Cut off by a restart (`interrupted`) | Yes, with preface | The work is unfinished | `jobSettle` with `interrupted` |
| C11 | Start not confirmed after a restart | Yes, with preface | The run did not get going | `afterRecovery` |
| C12 | The plan ceiling holds the main engine, and the backup engine's gate passes | Yes | Only the main engine is blocked | gate reason `plan_ceiling` |
| C13 | A gate blocks both engines: Pause all, daily limit, feature off | No, wait as today | The backup would hit the same gate | gate reasons `paused`, `daily_limit`, `feature_off` |
| C14 | No slot free, assignment paused, trigger changed, agent archived | No, as today | Nothing failed | `server.mjs:10283`, `10302` |
| C15 | Folder gone, disk full, marker not written | No | The backup would fail the same way | `notStarted:true`, except the "not enabled" refusal of C7 |
| C16 | A waiting retry was lost: `limit`, `stopped` or `jobs_off` after the wait | No | The wait was chosen because no backup was available | `jobRetryDied`, `jobSettle` with `limited` |
| C17 | The run that ended is itself a backup | No | One backup per event | `run.backupOf` |

C16 can only happen when no backup was available at the time of the limit, or the switch was off then.

A start refused with `e.paused` (`server.mjs` ~4614) is not a failure. With the switch on, treat it as C13: drop the run row,
set `held='paused'`, keep the event. With the switch off, leave today's behaviour alone.

---

## 3. Data model

### 3.1 Agent profile (`specialists.json`)

Four new optional strings. Flat strings fit the existing CLI and change-card code.

| Field | Values | Default |
|---|---|---|
| `backup` | `''` = default, `'off'`, `'custom'` | `''` |
| `backupEngine` | `''` or an engine id | `''` |
| `backupModel` | `''` or a model id | `''` |
| `backupEffort` | `''` or an effort level | `''` |

Rules, in `cleanProfile` (`specialist.mjs:25`) and `readSpecialistProfile` (`server.mjs:9409`):

- `cleanProfile` is a whitelist. Add the four fields there or they are lost on save. Leave a field out of the stored profile
  when it is empty, so an untouched agent's stored profile does not change.
- `backup` other than `custom` clears the other three.
- `custom` needs `backupEngine`. It must be in `specialistEngines()` and pass `takesUnattended`.
- `backupModel` and `backupEffort` get the same checks as `model` and `effort`, against the backup engine.
- An empty `backupModel` means "newest" (3.3) for Claude and Codex. For OpenRouter a model is required.
- An empty `backupEffort` means the agent's own effort, capped.
- The same engine with another model is allowed. The same engine **and** the same model as the main is refused: "Choose a
  backup that differs from the agent's own model."
- `readSpecialistProfile` skips its checks when engine, model and effort did not change (`server.mjs:9413`). Check the
  backup fields before that shortcut, and only when one of them changed. An agent whose saved backup is no longer offered
  must still be editable.

Migration: none. `SpecialistStore#check` does not look at profile fields, and an absent field means the default. An older
release drops the four fields when that agent is next saved, and ignores them until then.

### 3.2 Run (`job-keys.json`)

All optional. Absent means "no backup involved". `runView` (`job-keys.mjs:279`) does not change.

On the main run:

| Field | Type | Meaning |
|---|---|---|
| `backup.state` | `'pending'`, `'started'`, `'none'` | What happens after this run failed |
| `backup.reason` | reason code (3.4) | Why the main run failed |
| `backup.usedTools` | `'no'`, `'yes'`, `'unknown'` | Decides the preface |
| `backup.run` | run id | The backup run, once started |
| `backup.why` | why code (3.4) | Why no backup ran, when `state` is `none` |
| `backup.at` | ISO time | When the main run ended |
| `brief` | string | The exact text sent to the main run |
| `access` | `'review'` or `'full'` | The access of the main run |
| `usedTools` | `'yes'` or absent | Kept across usage-limit retries of the same run |
| `refused` | `true` or absent | An approval was refused in this run |
| `noticeDue` | `true` or absent | The closing steps of a final failure are not finished (4.6) |

On the backup run: `backupOf` (main run id), `backupReason` (copy of the reason code), `chainDepth` (copy),
`idempotencyKey: 'backup:' + <main run id>`, and `noticeDue`.

- `brief` and `access` are saved with the reservation, and only when the switch is on. Remove `brief` in the write that ends
  the event. It can hold an email or webhook body, so it must not stay.
- `commit` (`job-keys.mjs:156`) drops old finished runs. It must keep a run with `backup.state === 'pending'` or `noticeDue`,
  as it already keeps `pendingAfter`.
- The `specialistPhase === 'reserved'` exception at `server.mjs:10272` lets an event start again. A C12 main run is
  `not_started` and `reserved`, but its event is used. The exception must read
  `!(r.outcome === 'not_started' && r.specialistPhase === 'reserved' && !r.backup)`.

### 3.3 Which backup an agent has

Resolved each time it is needed. Never saved on the agent. One function, `resolveBackup(profile)`, returns
`{ engine, model, effort, label }` or `{ none: <why code> }`:

1. Switch off: `{ none: 'feature_off' }`.
2. `backup === 'off'`: `{ none: 'agent_off' }`.
3. `custom`: the saved engine. If it is not in `specialistEngines()` or not `takesUnattended`: `engine_unavailable`.
4. Default: the main engine is `profile.engine || specialistDefaultEngine()`.
   - Claude: engine `codex`, if `CODEX_ON`.
   - Codex: engine `claude`, if `claudeInstalled()`.
   - Any other engine: `{ none: 'no_default' }`.
   - The other engine is missing: `{ none: 'engine_unavailable' }`.
5. Model. An explicit `backupModel` is used as saved. For Claude, run it through the existing `successorOf` replacement, as
   for any saved model. If it is no longer offered: `model_unavailable`. Empty means the newest: `codex.codexNewestAstra()`
   for Codex, `claudeFamilyModel('opus')` for Claude. If that returns null: `model_unavailable`, or `not_loaded` when the
   Codex model list has not been read yet.
6. If the result is the same engine and model as the main: `{ none: 'same_model' }`.
7. Effort: `backupEffort`, else `profile.effort`, else `pocketDefault(mainEngine).effort`. Cap it:
   - Codex: the model's `efforts` from `codexKnownModels()`. If the level is not in the list, take the highest level in the
     list that is not above it.
   - Claude: `ultra` becomes `max`. Then `capEffort(effort, maxEffort())`.

`not_loaded`: `codexNewestAstra()` is null until the model list has been read once. When the switch is on and
`specialistsOn()`, read the list at boot (the call at `server.mjs:11664` exists) and again, with a 4-second limit, before
`resolveBackup` is called for a start. If it is still not loaded: C8 arms today's retry. For the other classes the run stays
`pending`, and each pass tries again for 2 minutes. After that it is `model_unavailable`.

### 3.4 Codes and their words

The store holds codes. The words are fixed text in the server. Never put the engine's own error text in a run field, an audit
line or a push.

| Reason code | Words |
|---|---|
| `limit` | usage limit reached |
| `signed_out` | the engine was not signed in |
| `error` | the model returned an error |
| `exited` | the engine stopped unexpectedly |
| `stalled` | no activity for N minutes |
| `not_started` | could not start |
| `engine_off` | the engine is not available |
| `plan_ceiling` | plan ceiling reached |
| `interrupted` | cut off by a restart |
| `unconfirmed` | the start could not be confirmed |

`signed_out` is a label only. It is set when the error text matches a small list of sign-in phrases, else the code is `error`.
No decision depends on it.

| Why code | Words |
|---|---|
| `agent_off` | the backup is off for this agent |
| `no_default` | this engine has no default backup |
| `engine_unavailable` | the backup engine is not available |
| `model_unavailable` | the backup model is not available |
| `same_model` | the backup is the same model |
| `refused` | an approval was refused in this run |
| `same_problem` | a backup would hit the same problem |
| `retry_lost` | the run was waiting for its usage limit and was not retried |
| `paused` | the assignment was paused |
| `gone` | the assignment or agent was removed |
| `owner_took_over` | you continued the run yourself |
| `daily_limit` | the daily limit was reached |
| `plan_ceiling` | the backup engine's plan ceiling was reached |
| `feature_off` | the backup model setting was switched off |

### 3.5 Install setting

A new group in `GROUPS` (`automation.mjs:36`), after `jobs`:

- group key `agentBackup`, title "Backup model for agents"
- setting key `agentBackup`, type `bool`, default `false`
- the preset name follows from the key: `POCKET_AUTOMATION_AGENT_BACKUP`

`automationView()` leaves the group out when `specialistsOn()` is false. `backupOn()` is
`specialistsOn() && <the setting>`.

Three tests pin the list of groups and need the new one: `test/automation.test.mjs:32`,
`test/automation-contract-blind.test.mjs:96`, `test/job-keys.test.mjs:178`.

---

## 4. Behaviour

### 4.1 One place decides

`finishAgentAwareRun(id, status, outcome, extra)` gets a fifth argument, `info = { reason, usedTools, minutes, sameProblem }`.
It decides in the same write that ends the run:

1. Not an agent run, or `backupOn()` is false and the run has no `backup` and no `backupOf`: today's code, unchanged.
2. Status `done`: plan the follow-ups. Remove `brief`.
3. Outcome `stopped`: no backup, no follow-ups, no push, as today. Remove `brief`.
4. The run has `backupOf`: final failure (4.6).
5. C3, C15 or C16: `backup.state='none'` with its why code, and final failure.
6. `resolveBackup` gives a backup, or `not_loaded`: `backup.state='pending'`. **Do not** set `pendingAfter`.
7. Otherwise: `backup.state='none'` with the why code, and final failure.

A run therefore holds a pending backup or pending follow-ups, never both. This is what keeps chained events single.

`jobEnded` (`server.mjs:9124`) writes its audit line as today. Then, if `done.backup?.state === 'pending'`, it returns: no
follow-ups and no push.

### 4.2 The normal sequence

| Write | What is saved |
|---|---|
| W1 | Main run: `failed`, outcome, `backup.state='pending'`, `reason`, `usedTools` |
| — | The main run's process is closed, and Pocket waits until it is gone |
| W2 | Backup run reserved: `starting`, `reserved`, `backupOf` |
| — | The gate is asked for the backup engine |
| W3 | One commit: backup run `launching`; main run `backup.state='started'`, `backup.run` |
| — | `startJobTurn` with the backup engine |
| W4 | Backup run `working`, `conversation` |
| W5 | Backup run ends: `done`, or `failed` with final failure |

W3 needs a new store method, `startBackup(mainId, backupId)`, that changes both rows in one `commit`.

`runBackups()` does everything after W1. It is called with `setImmediate` right after W1, and in each scheduler tick before
the due assignments. One flag stops two passes at the same time. A pass right after boot waits until `JOB_SETTLE_BOOT_MS`
has passed.

For each run with `backup.state === 'pending'`, oldest first:

1. Agent archived, or agent or assignment gone: `none`/`gone`. Assignment paused by the owner: `none`/`paused`. Switch now
   off: `none`/`feature_off`.
2. A reply is running, or a message from the owner is queued, in the main run's conversation: `none`/`owner_took_over`. Queue
   the follow-ups for `failed`, but send no push, because the owner is there.
3. Pause all is on: stay pending.
4. `resolveBackup` again. If it gives none: `none` with that code.
5. No slot (same rule and numbers as `runSpecialist`): stay pending, set `held='Waiting for a background slot'`. There is no
   time limit. Pending backups are looked at before due assignments, so the next free slot goes to a backup.
6. Close the main run's process: `closeRunner(r, why, {waiting:true})` and `runnerGone(r)` for Claude, `closeCodexSession`
   for Codex, `closeAcpSession` for OpenRouter. This also ends background commands the failed run left. Two runs never
   work in the folder at the same time.
7. Reserve (W2) and ask the gate for the backup engine with `origin:'job'`, `rootOrigin:'job'` and `originRef` = the backup
   run. `paused`: drop the row and stay pending. `plan_ceiling`, `daily_limit`, `attended_only` or `feature_off`: drop the
   row, then `none` with that code (`attended_only` maps to `engine_unavailable`).
8. Check points 1 and 2 again, because the gate took time.
9. W3, then `startJobTurn(k, run, text, null)`:
   - `k.id`, `k.specialistId` and `k.workspace` are the same as for the main run.
   - `k.access` is the lower of the saved `access` and the access the assignment has now.
   - `k.engine`, `k.model`, `k.effort` come from `resolveBackup`.
   - `text` is `brief`, with the preface in front when 4.4 says so.
   - The conversation title is the main run's title plus " (backup)".
10. The start throws: the backup run ends `failed`/`not_started`. Final failure. If the engine had already ended the run
    itself (Codex `turn/start`), do nothing more.

The backup is a normal unattended run. It counts in the slots, in the replies per day, and it has the longest-reply limit.

`runSpecialist` changes:

- It refuses to start while the assignment has a pending backup or a run with `afterRecovery`, also for Run now: "This
  assignment already has a run in progress."
- C7: when the start throws and the switch is on, end the run through `finishAgentAwareRun` with reason `not_started` or
  `engine_off`. Consume the event. Do **not** set `paused` or `held` here; 4.6 decides that.
- Also consume the event when the engine had already ended the run before it threw.
- C12: the gate said `plan_ceiling` and `resolveBackup` gives a backup on another engine. Ask the gate for that engine
  with a new `quiet:true` option (no log, no notice). It passes: end the main run as `not_started`, reason `plan_ceiling`,
  `backup.state='pending'`, and consume the event. It does not pass: drop the row and wait as today. Ask the main engine's
  gate with `quiet:true` too, and call `autoNotice` only when the event really waits.
- The block for a prior run (`10271-10282`) consumes the event as today. If the prior run has `backup`, it does not pause.

### 4.3 Usage limits

Today a limited run waits for its reset. The backup must replace that wait, or both would run.

- `finalizeTurn` (`server.mjs:2846-2853`), `codexTurnFinished` (`4419`) and `acpTurnFinished` (`4860`) each decide whether
  to arm a retry. Add one test in front: `limitTakenOver(turn)`.
- `limitTakenOver` is true when `turn.rootOrigin` is `job`, `originRef` is an agent run, `backupOn()` is true, and either the
  run has `backupOf`, or it has no `refused` flag and `resolveBackup` gives a backup.
- True: arm no retry, send no usage-limit push, and call `noteFinish` with outcome `limit` and `final:true`. `jobFinished`
  leaves the run `working` for a `limit` only when `final` is not set. With `final` it ends the run as `failed`/`limit`.
- False: today's retry, unchanged.
- A backup run never waits for a reset. A backup that hits a limit is a final failure.
- `jobFinished` adds the turn's tool use to `run.usedTools` when it leaves a run waiting. A later failure of the same run
  then still knows that an earlier attempt used tools.

If the backup engine's own gate then refuses, the event ends as a final failure. It does not go back to waiting. The push
says so.

### 4.4 Did the failed run use tools?

The turn gets a flag, `turn.usedTools`.

| Engine | Set the flag when | Code point |
|---|---|---|
| Claude | An assistant message has a `tool_use` block, or a `can_use_tool` request arrives. Count subagents too | `handleTurnLine`, `server.mjs:2330-2374`. After a restart the adopted turn is read again from its start offset, so the flag comes back |
| Codex | `item/started` or `item/completed` has a type other than `userMessage`, `agentMessage`, `reasoning` or `plan` | `onTurnNotify`, `codex.mjs` ~1390 |
| OpenRouter | A `tool` event | `acp.mjs:229` |

An unknown item type counts as a tool. The rule is "yes unless we know it is no".

| Case | `usedTools` | Preface |
|---|---|---|
| The start threw before a turn existed | `no` | No |
| C12 (never started) | `no` | No |
| The turn ended and the flag is not set | `no` | No |
| The flag is set, or `run.usedTools` is `yes` | `yes` | Yes |
| C9 stall, C10 interrupted, C11 unconfirmed, Codex `turn/start` timeout, a Codex turn adopted after a restart | `unknown` | Yes |
| Any case not listed | `unknown` | Yes |

The preface, exact text, followed by one empty line and the brief:

> Note from Pocket: an earlier attempt at this same assignment, on another model, failed partway. Some of its steps may
> already be done. Before you repeat any step that sends, posts, pays, deletes or changes something, check whether it was
> already done, and do not do it twice. If you cannot tell whether such a step was done, do not repeat it: say so in your
> report. Then finish the assignment below.

### 4.5 Restart at any point

| Pocket stops | After the start |
|---|---|
| Before W1, the main run is still running | Adopted as today, or settled as `interrupted` (C10) |
| Main run `launching`, not adopted | The tick turns `afterRecovery` into an ending through `finishAgentAwareRun` with reason `unconfirmed` (C11). Today that line (`server.mjs:10393`) plans the follow-ups directly; keep that for the switch off |
| After W1, before W2 | Still `pending`. `runBackups` goes on |
| After W2, before W3 | The constructor turns the `reserved` backup row into `not_started`. `runBackups` drops such a row and reserves a new one. The main run is still `pending` |
| After W3, no adopted reply | The backup row has `afterRecovery`. Final failure, reason `unconfirmed`. **It is never started again** |
| After W3, the reply is adopted | `recoverSpecialistRun` (`server.mjs:8960`) makes it `working`, as today |
| While the backup is `working` | Adopted, or `interrupted`, which is a final failure |
| During the closing steps | `noticeDue` makes the tick do them again (4.6) |

The guarantee: a backup starts only from `backup.state === 'pending'`, and W3 ends that state in the same write that allows
the start. So an event has at most one main run and one backup run.

### 4.6 The end of the event

The run that ends the event is the backup run, or the main run when no backup starts. Only that run plans follow-ups.
`planAfterEvents` builds the id `after:<run id>` from it, so a follower gets one event. `done` means the main or the backup
finished. `failed` fires only when the event finally failed. The summary and the conversation are those of the ending run.

**Final failure** steps, all safe to repeat:

1. In the write that ends the run: `pendingAfter` and `noticeDue:true`. Remove `brief` from the main run. (When a pending
   backup turns into `none`, this is the same write that sets `state='none'`.)
2. Deliver the follow-ups (`deliverAfterEvents`).
3. Pause the assignment **only** when it is timed or event-driven and no run of this event could start (every run of the event
   is `not_started`). This is today's rule, extended. Set
   `held = 'Start failed: <main reason>. <backup sentence>'`.
4. Send the push.
5. Remove `noticeDue`.

The tick repeats steps 2 to 5 for a run that still has `noticeDue`. A repeated push has the same tag, so it replaces the first.

### 4.7 A refused approval

Add `markRunRefused(sessionId)`. It finds the running turn, takes its `originRef`, and saves `refused:true` on the run. Call it
where the owner's Deny is recorded:

- `auditApproval` (`server.mjs:140`), for a `decision` record with `deny`. All engines use it, and it runs before the answer
  goes to the engine.
- The Files request answer (`server.mjs:7646`).
- The Vault deny. The Vault routes start at `server.mjs:7206`; the builder names the exact place in the pull request.

A request that Pocket withdraws because the process ended is not a refusal.

### 4.8 Pushes

All use kind `automation` and the title of today (`<agent> · <task>`). The tag is `specialist:<main run id>` for both runs of
an event.

| Case, switch on | Body |
|---|---|
| Main run finished | As today: the first line, or "Finished" |
| Main run failed, backup pending | No push |
| Backup finished | "On the backup (GPT Astra): " + first line, or "On the backup (GPT Astra): finished" |
| Both failed | "Not finished. Claude Opus: usage limit reached. Backup GPT Astra: the model returned an error." |
| No backup ran | "Not finished. Claude Opus: usage limit reached. No backup ran: the backup is off for this agent." |
| The assignment was paused as well | Add " The assignment is paused." |

Model names come from `projectModelLabel(engine, id)`, else the engine's label. A muted conversation follows today's
setting. The link goes to the source conversation, else the run that ended the event, else `/#/agents`.

With the switch off, every push is today's, letter for letter.

### 4.9 What the API adds

Only when the switch is on, or when a run already has backup fields:

- `specialistRuns` (`server.mjs:9300`): `modelLabel`, `backupOf`, `backupReason` (words), `backup: { state, reason, why, run }`
  (words). `modelLabel` names the model the reply really used (`turn.effectiveModel`), saved on the run at its end.
- `visibleAssignment` (`9354`): `lastFailure`, a sentence, when the newest event finally failed. It is computed, not stored.
- `profileView` (`9312`): the four fields, and `backupResolved: { engine, model, label, effort }` or `{ none: <words> }`.
- `GET /api/specialists`: `backupOn`.

`action:'cancel'` (`10335`) also accepts an assignment whose backup is pending. It sets `none`, sends nothing and queues no
follow-ups, like any stopped run.

Audit lines (`autoAudit`, action `agent`): `backup-started` and `backup-not-run`, with agent id, both run ids, engine, model
and the code. No task text and no event data.

### 4.10 What keeps job keys untouched

- A job key's `keyId` starts with `jk-`. `isSpecialistRun` is false for it, and step 1 of 4.1 returns today's result.
- `limitTakenOver` and `markRunRefused` test `isSpecialistRun` first.
- `POST /api/jobs/run` has its own start and failure path (`server.mjs:9180-9260`). It calls `jobStore.finishRun` directly.
  Do not change it.
- `scripts/pocket-run.mjs` and `runView` do not change.

---

## 5. CLI: `scripts/pocket-agent.mjs`

| Command | Change |
|---|---|
| `create`, `update`, `propose-change` | `--backup off\|default`, `--backup-engine <e>`, `--backup-model <id>`, `--backup-effort <level>` |
| `show` | One line: `Backup: GPT Astra, high (default)`, `Backup: Claude Opus, high`, `Backup: off`, or `Backup: none (the backup engine is not available)`. When the install switch is off, add `(switched off on this Pocket)` |
| `list` | `backup off` or `backup <model>` after the engine part, only when it is not the default |
| `--json` | `backup`, `backupEngine`, `backupModel`, `backupEffort`, `backupResolved` |

- Any of the three detail flags means `backup:'custom'`. With `--backup off` or `--backup default` they are an error: "Use
  either --backup or the --backup-… options."
- On `update`, an engine change clears a saved backup model and effort that are not given again.
- `--backup-effort` alone works only on an agent that already has a chosen backup. Otherwise: "Give --backup-engine too."
- Update the header comment. The help prints fixed lines of it (`slice(1, 15)`), so change that number as well.

Server side: add the four fields to `AGENT_CLI_FIELDS` (`server.mjs:9464`), `agentCliView` (`9485`), `CHANGE_FIELD_LABELS`
(`9776`: "Backup", "Backup engine", "Backup model", "Backup reasoning") and the profile fields of the propose-change route
(`9806`).

Approval: the same rule as for engine and model today. Nothing new.

- A reply with Review actions cannot `update` an agent that has Full access anywhere. It gets `access_above_reply`
  (`server.mjs:9472`) and uses `propose-change`. This covers the backup fields, because the check is on the agent and not on
  the field.
- `propose-change` always shows the card in the conversation. The card shows resolved words, for example
  "Backup: Default (GPT Astra) → Off".
- `create` and `update` from a Full access reply the owner started need no card, as today.

---

## 6. UI

Follow `DESIGN.md`: existing tokens, 44px targets (36px with a fine pointer), no new colours or fonts. Everything below is
hidden when `backupOn` is false, except runs that already have backup fields.

### 6.1 Profile form: "Backup model"

`profileFields` in `public/specialists.js:107`. A new `fieldset` with the same class, after **Run settings**. Legend
**Backup model**.

- Helper text under the legend: "Used when the agent's own model can't start or fails. It runs the same assignment, in the
  same folder, with the same permissions."
- **Use** (select):
  - **Default (GPT Astra, high)**. The words in brackets come from the server and change with the Engine and Reasoning fields.
  - **Choose a model**
  - **Off**
- Default with nothing to fall back to: the option reads **Default (none)**, with a line under it: "No backup: the backup
  engine is not available on this Pocket." or "No backup: this engine has no default backup."
- **Choose a model** shows three more selects: **Engine**, **Model** (first option "Newest", not for OpenRouter),
  **Reasoning** (first option "Same as the agent"). Fill them with the code of `bindAgentModel`. The Engine list leaves out
  engines that take no background work.
- Off: the line "If a run fails, Pocket tells you and doesn't try another model."
- For an agent with Full access, one more line: "The backup also runs with Full access."
- A saved model that is no longer offered stays in the list as "<model> (unavailable)".
- The form must work with only the keyboard. Selects that appear follow their trigger in tab order.

For the bracket words the form asks a small owner-only route, `POST /api/specialists/backup-preview` with
`{ engine, model, effort, backup… }`. It returns `backupResolved`. The browser must not hold a second copy of the rules.

### 6.2 Agent page

`agentDashboard` (~1000), **Run settings**: a new row **Backup** after **Reasoning**: "GPT Astra, high (default)",
"Claude Opus, high", "Off", or "None: the backup engine is not available".

### 6.3 Run rows

`agentRunRow` (~935). The meta line gets the model: `Completed · Dec 3, 2026, 9:00 AM · Claude Opus`.

| Run | Meta line and note |
|---|---|
| Backup run | `Completed · <time> · Backup: GPT Astra`. Note: "Ran on the backup because Claude Opus failed: usage limit reached." |
| Main run, backup waiting | `Failed · <time> · Claude Opus`. Note: "Usage limit reached. The backup is about to start." |
| Main run, backup started | Note: "Usage limit reached. The backup took over." with a link **Open the backup run** |
| Main run, no backup | Note: "Usage limit reached. No backup ran: the backup is off for this agent." |

These notes replace the summary for a failed run. A finished backup shows its note and its summary. The label is text, not
colour alone.

### 6.4 Assignment rows

`assignmentState` (~914):

- `lastFailure` adds a sentence: "Last run failed: usage limit reached on Claude Opus. No backup ran: the backup is off for
  this agent." It goes away when a later run finishes.
- Backup pending: "Backup about to start". **Run now** is disabled and **Cancel run** is shown.
- A pause after a failed start uses the text of `held`, which now has the reason. **Resume** works as today.

### 6.5 Settings

**Settings → Unattended work**. The page draws a group with one switch of the same name by itself (`public/automation.js:292`,
`326`), so no new page is needed.

- Title **Backup model for agents**, switch, off.
- Help: "When an agent's run can't start or its model fails, Pocket runs the same assignment once on a second model. Claude
  agents use the newest GPT Astra, Codex agents the newest Opus. You can change or switch off the backup for each agent."
- When Claude Code or Codex is missing (`backupDefaults` in `GET /api/specialists`, one flag per engine), add the line
  for the engine whose agents lose their default: "Codex is not available here, so Claude Code agents have no default
  backup." or "Claude Code is not available here, so Codex agents have no default backup." A default depends only on
  the other engine.
- The group is not shown when Agents is off.

---

## 7. Security notes for `SECURITY.md`

Add a section "Backup model for agents", after "Agent triggers":

- The backup runs with the agent's access, never more. If the access was lowered after the event started, the lower one counts.
- A Full access agent's backup has Full access on another engine. The two engines enforce Full access and Review actions in
  their own ways. Turning the switch on means trusting the second engine with the same agents. A Review actions run on the
  backup asks through the same cards and pushes.
- The task and the email, webhook body or earlier summary go to a second provider when the backup runs. An owner who does not
  want that switches the backup off for the agent.
- An event's data cannot choose the engine, model, effort or access. They come only from the agent's profile and the install's
  settings. The preface is fixed text. Reasons are fixed words, never the engine's error text.
- A refused approval is not a failure to route around. No backup follows a run in which the owner refused something.
- Changing the backup follows the rules for changing the engine or model. A run cannot change its own backup.
- While an event is open, its text is also in `job-keys.json` (mode 0600). It is removed when the event ends.
- One backup per event. A failing agent can at most double its runs. The daily limit, plan ceiling, slots, Pause all and the
  longest unattended reply apply to the backup too.

---

## 8. Tests

Server tests run the real `server.mjs` with the fake CLIs, as `test/job-settle.test.mjs` and `test/agent-cli.test.mjs` do, in
temp folders, with `POCKET_SPECIALISTS=1`, a short `POCKET_SPECIALIST_TICK_MS`, and `FAKE_CODEX_MODELS` set to a list with an
Astra model. The same task text reaches both fakes, so a marker must act on one engine only. `__APIERR__` exists for Claude
alone. Add to the fakes: `__CLAUDE_TOOLFAIL__` (a tool call, then an error), `__CODEX_FAIL__`, `__CODEX_TOOLFAIL__`, and
one-engine limits `__CLAUDE_LIMIT__` and `__CODEX_LIMIT__`.

New files: `test/agent-backup.test.mjs` (server), `test/agent-backup-store.test.mjs` (store and `resolveBackup`),
`test/agent-backup-cli.test.mjs`, `test/agent-backup-browser.mjs`.

**Off, and who has a backup**

- T1. Switch off, main run fails: one run, today's push text, no new field in `job-keys.json`.
- T2. Switch off, start fails: the assignment is paused with "Start failed. Review the last run." and no push is sent, as today.
- T3. Switch off, usage limit: the retry is armed and runs on the main engine.
- T4. Default for a Claude agent: the backup run starts on the newest Astra in the list.
- T5. Default for a Codex agent: the backup run starts on the newest Opus offered.
- T6. The model list gains a newer Astra: the next backup uses it, with no change to `specialists.json`.
- T7. Effort: an effort the backup model lacks becomes its highest level that is not above it, and `ultra` becomes `max` on Claude.
- T8. Chosen backup: the backup run has the saved engine, model and effort.
- T9. Backup off for the agent: one run, and the push says the backup is off.
- T10. Codex off, or Claude not offered: no backup, a usage limit still waits as today, and an error ends the event with a push.
- T11. A chosen backup equal to the main model is refused on save.

**The takeover**

- T12. Error, process exit, start throw, stall and sign-in error each give exactly one backup run.
- T13. Usage limit with a backup: no retry is armed and the backup starts at once.
- T14. Same event, folder, access and instructions: the fakes' call logs show equal values for both runs.
- T15. The backup fails: two runs in total after ten ticks, and no third start.
- T16. The backup hits a usage limit: no retry is armed, and the event ends as failed.
- T17. The main engine's plan ceiling, backup engine free: the backup runs and the event is consumed once.
- T18. All triggers (now, once, schedule, inbox, email, webhook, after): each gives one main and one backup run.
- T19. The main process is gone before the backup process starts.

**No backup**

- T20. An `ok` reply that says "I failed", and an empty `ok` reply: no backup.
- T21. Cancel run, Pause all and the longest-reply stop: no backup, no follow-up.
- T22. An approval refused, then an error: no backup, and the push says an approval was refused.
- T23. Slots full, assignment paused, daily limit reached: no run row stays, the event waits, no backup.
- T24. Folder gone: no backup, a push, and the assignment is paused with the reason.
- T25. The owner writes in the failed conversation before the backup starts: no backup.
- T26. A slow run that still gives output: no backup.

**Preface**

- T27. Tool use, then an error, on Claude and on Codex: the backup's text starts with the exact preface.
- T28. An error before any tool: no preface.
- T29. Interrupted, unconfirmed and stalled: preface present.
- T30. A run that used tools, waited for a limit, and failed after its retry (switch turned on in between): preface present.

**Restart** (stop the server with SIGKILL at each point, start it again)

- T31. After W1: one backup starts.
- T32. After W2: one backup starts and no extra row stays.
- T33. After W3, with no adopted reply: the backup is not started again, and the event ends as failed with a push.
- T34. While the backup is working: the reply is adopted and the run ends once.
- T35. During the closing steps: the follower gets one event, and the push has the same tag.
- T36. Main run `launching` and not adopted: one backup with preface, and the assignment is not paused.

**End of the event**

- T37. Main fails, backup finishes: a follower on `done` starts once, a follower on `failed` never.
- T38. Both fail: a follower on `failed` starts once. The push names both models and both reasons.
- T39. Both could not start: the assignment is paused, `held` has the reasons, and the push says it is paused.
- T40. Main could not start, backup finished: the assignment is not paused.
- T41. No slot for the backup: it waits with the slot message, then runs before a due assignment.
- T42. Pause all while pending: nothing starts until Resume. Cancel while pending: nothing starts at all.
- T43. The push for a finished backup starts with "On the backup (".
- T44. `brief` is gone from `job-keys.json` after every kind of ending.
- T45. No engine error text and no event data in the audit log, the push or the reason fields.

**Job keys, CLI, UI**

- T46. Switch on, a job key's run fails, hits a limit, or cannot start: the same answers, run fields and pushes as with the
  switch off. The existing `job-*.test.mjs` files pass with the switch on.
- T47. An event whose data asks for another model or engine does not change either run.
- T48. CLI: each flag saves the right fields, a wrong combination is refused, and `show` prints the resolved backup.
- T49. A Review actions reply cannot `update` the backup of a Full access agent, and `propose-change` shows a card with it.
- T50. Browser: the form's three choices save and load. Default names the resolved model. The labels of 6.3 appear. The
  controls are 44px on touch.
- T51. Browser: with the switch off, the form, agent page and run rows show nothing about a backup.

**Mutation checks.** Plant each fault. The named test must fail.

| # | Fault | Test |
|---|---|---|
| M1 | `backupOn()` always true | T1, T2, T3 |
| M2 | Leave out the `backupOf` check in 4.1 | T15 |
| M3 | Set `pendingAfter` on a main run with a pending backup | T37 |
| M4 | Save `state='started'` after the engine start instead of in W3 | T33 |
| M5 | Arm the retry as well as the backup | T13 |
| M6 | Treat `stopped` as a failure | T21 |
| M7 | Ignore `refused` | T22 |
| M8 | `usedTools` always `no` | T27, T29 |
| M9 | Leave out `noticeDue` | T35 |
| M10 | Keep the old `reserved` exception at `server.mjs:10272` | T17 |
| M11 | Save the resolved default on the agent | T6 |
| M12 | Leave out `isSpecialistRun` in `limitTakenOver` | T46 |
| M13 | Start the backup without closing the main process | T19 |
| M14 | Use the profile's access instead of the lower one | T14, in a variant that lowers the access in between |
| M15 | Put the engine's error text in `backup.reason` | T45 |
| M16 | Let a pending backup skip the slot count | T41 |

---

## 9. Build split

Three steps. A and B can run in parallel once the names in 3.1, 3.2 and 4.9 are fixed, which this document does. C starts when
A and B are merged into the feature branch.

**Step A: server and store.** Depends on nothing.

- Files: `job-keys.mjs`, `automation.mjs`, `codex.mjs` (tool flag), `acp.mjs` (tool flag), a new `agent-backup.mjs` (pure
  logic: resolve, reason codes, words, preface, class decision), `server.mjs`, the fakes, the three pinned automation tests,
  `test/agent-backup.test.mjs`, `test/agent-backup-store.test.mjs`.
- Owns in `server.mjs`: `gateUnattended`, `noteFinish`, `finalizeTurn`, `handleTurnLine`, `codexTurnFinished`,
  `acpTurnFinished`, `auditApproval` and the Deny hooks, `automationView`, everything from `recoverSpecialistRun` to
  `jobEnded`, `specialistRuns`, `visibleAssignment`, and everything from `finishAgentAwareRun` to the end of the scheduler
  tick, with the cancel action.
- Check: T1 to T10, T12 to T47, M1 to M16, and the existing `specialist`, `job-*` and `automation*` tests.

**Step B: profile, CLI and UI.** Depends on `agent-backup.mjs` from A. Until it is there, use a stub `resolveBackup` with the
same return value.

- Files: `specialist.mjs` (`cleanProfile`), `scripts/pocket-agent.mjs`, `public/specialists.js`, its CSS if needed,
  `server.mjs`, `test/agent-backup-cli.test.mjs`, `test/agent-backup-browser.mjs`.
- Owns in `server.mjs`: `profileView`, `GET /api/specialists`, `readSpecialistProfile`, `AGENT_CLI_FIELDS`,
  `agentCliProfile`, `agentCliView`, `CHANGE_FIELD_LABELS`, `changeRow`, the propose-change route, and the new preview route.
- Check: T11, T48 to T51, `test/agent-cli.test.mjs`, `test/specialists-live-browser.mjs`, and the design detector on a
  rendered page.

**Step C: documents and release.** Depends on A and B.

- Files: `docs/manual/agents.md`, `docs/manual/automation.md`, `docs/manual/for-agents.md`, `docs/operations.md`,
  `skills/pocket-agents/SKILL.md`, `SECURITY.md`, `DESIGN.md`, `CHANGELOG.md`, and the release files: `package.json`,
  `package-lock.json`, `public/release.json`, `server.mjs` (`RELEASE_NOTES` only), `public/index.html`, `public/sw.js`,
  `README.md`.
- The changelog entry says: off by default, how to turn it on, no migration, and what an older release does with the new
  fields.
- Check: `npm run check:release`, `npm run check:manual`, then the full test set once.

A and B both touch `server.mjs`, in different functions. The only shared names are `resolveBackup` and `backupOn`, and A owns
both.

---

## 10. Open points

Each has a recommendation. The build follows it unless the owner says otherwise.

1. **Usage limit: take over at once, or wait when the reset is near?** Recommended: at once, always. One rule is easier to
   understand. The cost: if the backup engine is then blocked by its own limit, the event ends with a push instead of waiting
   for the reset.
2. **Does a stalled run count as failed?** Recommended: yes, with the preface. Pocket already stops it as failed.
3. **Main engine at its plan ceiling, backup engine free.** Recommended: use the backup. The owner's rule says "cannot start",
   and only the main engine is blocked. The cost: work moves to the other plan without a push of its own; the run's label and
   push say it ran on the backup.
4. **A run cut off by a restart.** Recommended: use the backup, with the preface. Otherwise a restart loses the event.
5. **Agents on OpenRouter.** Recommended: no default backup. The owner can choose one per agent.
6. **Same engine with another model as a chosen backup.** Recommended: allow. It helps when one model fails, not when the
   engine does.
7. **Does a backup count in the replies per day?** Recommended: yes. It is an unattended reply.
