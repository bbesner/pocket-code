<!-- manual
checked: 1.186.0
sources: tasks.mjs, task-match.mjs, checkbacks.mjs, job-keys.mjs, public/tasks.js, public/listtools.js, public/jobs.js, scripts/pocket-tasks.mjs, scripts/owner-zone.mjs, skills/pocket-tasks/SKILL.md
-->
# Tasks

Tasks are your to-dos, kept beside your conversations. A task is one line of text with an optional date and time, the conversation it came from and, when you want it, a short briefing on that conversation. Pocket tells you once when a dated task comes due, and **Start** opens a new conversation with the task already written in. You add tasks yourself, or ask an agent, typed or spoken; agents also offer one when work will need you to come back to it.

## Turn it on

Tasks is off until you switch it on for the whole instance:

1. Open **Settings → Features**.
2. Turn on **Tasks**.

While Tasks is on, Pocket installs the `pocket-tasks` skill for Claude Code and Codex and tells the agents it runs when to create and offer tasks (see [For agents](#for-agents)). Turning it off hides Tasks, refuses `pocket-tasks` and stops due tasks from being announced; your tasks stay on disk.

When Assistant mode is locked, ask the person who runs the install. Tapping **Tasks** in **Settings → Features** opens the Tasks page, with the two switches that list check-backs and job keys in Tasks.

## Use it

### Open the list

- On a computer, use the **Tasks** segment in the rail. It shows **Add task**, **All**, a search box with a sort button, up to 40 open items and a link to the finished ones. The rail's **Filters** toggle folds the search row away.
- On a phone, use the **Tasks** chip on the conversation list.
- The full list is at `#/tasks`. It opens like a conversation: as a tab, beside a conversation, in a window of its own, or full screen on a phone.

**To do** lists open tasks in the order you chose (see **Sort and search** below). The default, **Due first**, lists dated ones first, soonest first, then undated ones, newest first. Finished tasks collapse under **Done**, most recently finished first. The check button on each row marks a task done or reopens it.

With [Projects](projects.md) on as well, open project reminders appear in **To do** among the dated tasks, in time order. A reminder row names the reminder, its project and its step; it opens the project card, and its hourglass or **⋯** offers **Remind later** and **Dismiss**.

The **Tasks** segment, the phone chip and the tab show how many items are due, counting due tasks and due project reminders together. When some of them are past due, the segment shows a second, smaller red number with how many, and its tooltip says both (*Tasks, 4 due, 3 past due*). With a name beside the icon the red number sits right after the count; when the icon stands over its name it takes the icon's other corner. The phone chip and the **To do** heading say it in words: *4 due (3 past due)*. The installed app's icon shows the due count unless you turn off **Settings → Notifications → Count on the app icon** on that device.

### Pocket sessions and Reminders

Every task has a **Type** (Pocket Code 1.186):

- **Pocket session**: work you open a conversation for, such as a quote to prepare or a setting to check.
- **Reminder**: something you do yourself, such as a call, a deposit or an errand, for business or your own life.

The type never starts anything. Both kinds are announced the same way, on the same devices and by the same email, and a conversation opens only when you press **Start**. If a task has the wrong type, nothing is blocked: every open task has both **Start** and **Mark done**.

A task you add from the list starts as a Reminder. One you add from a conversation starts as a Pocket session. An agent or a voice assistant picks the type that fits, and you can say which: "add a reminder to call the supplier on Friday". Change it with **Make it a Reminder** or **Make it a Pocket session** in the task's sheet, or under **Type** in its form.

When the list has both kinds, **All**, **Reminders** and **Pocket sessions** sit above the list and in the rail, each with its count, and the rail's link to the full list reads **Full list**. The choice filters both, search included, and is kept on this device. With **All** on, each row names its type. **Add task** starts with the type you are looking at. Project reminders show under **Reminders**; check-backs and job keys show only under **All**. The counts on the Tasks entry and the app icon are always everything that is due.

Tasks from before 1.186 were given a type once: Pocket session when they came from a conversation or have a workspace, Reminder otherwise.

### Sort and search

The full list has **Search tasks** and **Sort** above it. In the rail, the sort button beside the search box opens the same choices. On a phone, the full-screen list has both.

| Sort | Order |
|---|---|
| **Due first** (default) | Dated tasks and project reminders in one timeline, soonest first, then undated tasks, newest first. |
| **Newest added** | The most recently added task first. |
| **Oldest added** | The task waiting longest first. |
| **A–Z** | By the task's text. |
| **Workspace** | A heading per workspace, with how many it holds, how many are due and how many of those are past due; tasks without a workspace come last under **No workspace**. |

In every order except **Due first**, project reminders gather in a **Project reminders** group after the tasks, soonest first.

The order you pick is the order Tasks opens in next time, on every device. **Settings → Features → Tasks ›** shows the same choice as **Default order**, and changing either changes both. The header under **Tasks** names the order, for example *To do, due first*.

**Search tasks** narrows the list as you type. It matches the task's text, its conversation's title, its workspace and its briefing. With several words, all must match; case does not matter. The matched words are marked in each row. While you search, finished tasks that match show under **Done**, opened, and the **Check-backs** and **Jobs** groups are hidden. In the rail, a line under the box says how many match, with **Clear**. **Esc** in the box clears it. The search is not saved: it clears when you leave the list.

### Check-backs in the list

With **Check-backs** on ([Automation](automation.md#check-backs)) and **Show check-backs in Tasks** on (the switch is **Settings → Features → Check-backs**, the option is on **Settings → Features → Tasks**), the list gains a read-only **Check-backs** group, between your to-dos and **Done**: one row for each check-back that is waiting or running, soonest first. Each row shows its note, and under it the time it is set for, the conversation and, when something holds it or it is running, what (*Held while Pocket is paused*, *Waiting for the conversation to finish*, *Waiting for a usage limit to reset*, *Held by a plan ceiling*, *Held by the daily limit* or *Checking back now*). Tap the row to open the conversation. **Cancel** is on the row unless the check-back is running. A check-back is not a task: you can't edit it, finish it or set a reminder on it, and it is not announced as due (its own push says *Checked back · …* when it has run). The group is not shown, and the setting does nothing, while check-backs are off. A check-back is also not in the **Done** list; the card in its conversation says how it ended.

### Jobs in the list

With **Job keys** on ([Automation](automation.md#job-keys)) and **Show job keys in Tasks** on (the switch is **Settings → Features → Job keys**, the option is on **Settings → Features → Tasks**), the list gains a read-only **Jobs** group after **Check-backs**, so everything that runs without you is in one place. The heading counts your keys and, when any wait, the requests: *Jobs 2 · 1 waiting for you*.

- **A request a conversation made** for a job key leads the group, titled *Job key request: weekly-backup*, with *Waiting for you*, the conversation it came from and when it expires. Tap it to open its card in **Settings → Features → Job keys**, where you read the whole instruction and **Allow**, **Edit first** or **Deny** it ([Let a conversation set one up](automation.md#let-a-conversation-set-one-up)).
- **Each key** follows, in the order Settings lists them, with its title (*Disk check* for `disk-check`) and under it its state, its last run and its folder: *On · Last run 2:30 PM · Done · ~/ops*, *Off · Never ran · ~/reports*. The state is **On**, **Off**, **Running**, or **Needs you** while its newest run waits on an approval or a question; that run's status (**Done** or **Failed**) follows the time once it has ended. Tap the row to open the key's own sheet, the same one as in Settings, with **Turn off**, **Rotate key**, **Delete** and **Recent runs**.
- **Open** is on a key's row while its newest run needs you, and opens that run's conversation.

Nothing in the group changes a key: the changes are on the key's sheet. A job key has no due time, so the group shows no dates to come and nothing in it is announced as due; a script or a cron line on the server decides when a key runs. The group is not shown while job keys are off, when there is no key and no request, or with the setting off. Agents never see it: an agent's task list (`pocket-tasks`) has no Jobs group, as agents can't list job keys.

### Add a task yourself

- **Add task** on the list or in the rail.
- The **Add task** chip in the row above a conversation's message box.
- **Add task** in a conversation's options.

The form has:

- **Task**: what needs doing, up to 600 characters.
- **Date and time (optional)**, in this device's time zone. **No date** clears it.
- **Type**: **Reminder** or **Pocket session** (see [Pocket sessions and Reminders](#pocket-sessions-and-reminders)).
- From a conversation only, **Include a summary of this conversation**, on by default.

With the summary on, Pocket asks the helper model chosen in **Settings → Conversations → Model for titles and summaries** for a few lines on what the conversation is doing, and keeps them with the task as its **Context**. If no helper is available or the conversation is too short, the task is added without context and a message says so.

A task added from a conversation remembers that conversation and its workspace, so **Start** opens in the right folder.

### When it is already on your list

Pocket does not add a second task for something that is already open (Pocket Code 1.155).

- **In the app.** When you press **Add task** and an open task already says the same thing, nothing is added and the form stays open. A note at the top says **An open task already says this. Open it to update it, or add yours anyway.**, and the open task is listed under it with its date. Click the task to open it; **Add anyway** adds yours as a separate task. Changing the words takes the note away and Pocket checks again. From a conversation, the check comes before the summary is written. The app stops you only for the same sentence, or one task's words wholly inside the other's; a task that shares a client or a few words with another, or says the opposite (before instead of after, not), is added without a question.
- **An agent.** An agent that tries to add a task is also shown open tasks that look related (several distinctive words in common), and nothing is added until it has read them. It then adds a dated line to the open task and tells you it was already on your list, or adds a separate task when yours is a different to-do.
- **Pocket for Chrome.** Sending a page that already made an open task adds to that task instead of making another: see [Start a new conversation or task with a page](browser-bridge.md#start-a-new-conversation-or-task-with-a-page).

A finished task never stands in the way: the same words add a new one. Tasks already on the list are not merged or removed; to tidy duplicates from before, finish or remove the extra ones.

### Add a task by asking an agent

Tell the agent, typed or by voice: "create a task to call the supplier", "remind me Friday to check the report", "add a to-do to update the price list, with the context". The agent runs `pocket-tasks add`. It sets a date only when you name one, writes the context itself when you ask for it, and confirms the task and its time in one sentence. If the task is already on your list, the agent adds what is new to that task and says so, instead of adding a second (see [When it is already on your list](#when-it-is-already-on-your-list)).

### Accept an agent's offer

When the work reaches a point you will need to return to (waiting on time or data, a test still to run, someone's reply, a step you chose to put off, a date you mentioned), the agent offers a task once. Usually it is one of the suggested-reply buttons at the end of its reply, such as *Remind me Nov 7 to recheck the numbers*. Nothing is added unless you tap it or say yes; an offer you pass on is not repeated. An accepted offer is filed with the conversation, a briefing the agent writes and the date from the offer.

### Due times and time zones

- Times you pick in Pocket are in the device's time zone and saved as an exact moment, so they mean the same thing on every device.
- A time an agent passes without an offset is read in the owner's zone (the one their browser reports to Pocket, else `POCKET_TZ`, else the server's), the zone the commands print times in.
- Times the `pocket-tasks` command prints are in your time zone (the one your browser reports to Pocket, else `POCKET_TZ`, else the server's), with the zone named.

### When a task comes due

A dated task is announced once, when its time arrives:

- **Push** to every device that has **Settings → Notifications → Push to this device** on with **Due tasks and reminders** selected. The notification reads "Task due" with the task's text and opens the list. **Tomorrow** moves the task to 9:00 the next day in that device's time zone; **Done** finishes it. Both work without opening Pocket.
- **Email**, when the server has email set up and **Email due tasks and reminders to** has an address.
- **The server's reminder hook**, when the operator set `POCKET_REMINDER_HOOK`. The hook gets the task as JSON with `kind: "task"`.

With **Notice a day before** on (in **Settings → Notifications**, for the whole instance), a second notice, "Task due tomorrow", goes out 24 hours ahead. A task whose time was set less than a day ahead gets only the due announcement.

A due task stays marked **Due**, in amber, until you finish it or give it a new time. From the day after its date it reads **Past due**, in red, so a task you missed stands apart from one that came due today. The day is counted on the device you are looking at: a task due at 11:30 PM is past due from midnight there. Project reminders in the list follow the same rule. Nothing else changes when a task becomes past due: it is not announced again and keeps its place in the order. Giving it a new time, from **Remind later**, **Edit** or the notification's **Tomorrow**, means it is announced again at the new time.

### Open, start and finish a task

Click a task to open its sheet: the text, the date, the conversation it came from, its workspace, its type, who added it, and its **Context**. The sheet offers these, with **Start** first for a Pocket session and **Mark done** first for a Reminder:

| Option | What it does |
|---|---|
| **Start** | Open tasks only. Opens a new conversation in the task's workspace, with the agent of the conversation it came from. The first message is already written: the task, its context, and a line asking the agent to mark the task done with `pocket-tasks done <id>` when it is finished. Edit it if you like, then send it. |
| **Open the conversation** | Goes back to the conversation the task came from. |
| **Mark done** / **Reopen** | Finishes the task or puts it back on the list. A finished task is not announced. |
| **Remind later** | For an open, dated task: **Tomorrow morning**, **In three days**, **Next Monday**, **In a week** (each at 9:00 on this device), or **Another time**. |
| **Edit** | Changes the text, date, type and context. |
| **Make it a Reminder** / **Make it a Pocket session** | Changes the type. |
| **Remove** | Deletes the task after one confirmation. |

## How it works

- **Data.** Tasks live in `tasks.json` in `POCKET_DATA_DIR`, which defaults to the Pocket Code directory. Pocket writes it atomically, mode `0600`, and keeps it in memory, so edit tasks only through Pocket or `pocket-tasks`.
- **One writer.** The UI and `pocket-tasks` both go through the server. A change from the UI carries the task's revision; if the task changed since you loaded it, the change is refused and the current task is shown. In **Edit task** the sheet stays open: fields the other side changed and you had not touched take the new values, fields you edited keep what you typed, and a note at the top says which is which. **Save** again saves it.
- **Already on the list.** The check reads the words of the open tasks, nothing else: filler words are dropped, common verbs (check, call, send, review) count for little, and a word with a digit in it (an invoice number, a date, a version) counts for more. Two tasks are **the same** when they have the same words, or one's words are all in the other's and there are enough of them; they are **related** when they share three or more distinctive words but each has a word of its own (another client, another number, another date, another letter as in Item B and Item C). A small word that turns a to-do round also keeps two tasks from being the same: one says not and the other does not, or each has one the other lacks (before and after, on and off, with and without). A page sent from Chrome is matched by its address instead: without the part after `#`, tracking parameters (`utm_…`, `fbclid`, `gclid` and the like), a trailing slash or `www.`. No model is asked and nothing leaves the server.
- **Conversation facts.** When an agent adds a task with `--session`, the server fills in that conversation's title and workspace, as the **Add task** button does.
- **Due checks.** The server checks for due tasks every minute and a few seconds after it starts. Each task is marked as announced before it is sent, so a crash never announces it twice; a failed push, email or hook is logged and not retried.
- **Check-backs.** The group is not in `tasks.json`: the server adds the waiting and running check-backs from `checkbacks.json` to the list's response, for the app only (the `pocket-tasks` command doesn't see them). Cancelling one there is the same as cancelling it on its card.
- **Refreshing.** An open list refreshes when the window regains focus, when a reply ends in any Pocket window on the device, and every 30 seconds while it is open.

### Limits

| Limit | Value |
|---|---|
| Tasks, open and finished together | 500 |
| Task text | 600 characters |
| Context | 2,000 characters |

### Settings and environment

| Setting or variable | Effect |
|---|---|
| **Settings → Features → Tasks** | Turns Tasks on for the instance (`tasks` in `pocket-settings.json`). |
| **Settings → Features → Tasks → Default order** | The order Tasks opens in, on every device (`tasksOrder`: `due`, `new`, `old`, `name` or `workspace`; default `due`). Picking an order in the list changes it too. |
| **Settings → Features → Tasks → Show check-backs in Tasks** | Shows the read-only **Check-backs** group in the list (on by default, and only while check-backs are on). |
| **Settings → Features → Tasks → Show job keys in Tasks** | Shows the read-only **Jobs** group in the list (on by default, and only while job keys are on). |
| **Settings → Notifications → Notice a day before** | A second notice 24 hours before each dated task. |
| **Email due tasks and reminders to** (same group) | The address for due-task email. Needs `POCKET_SMTP_URL`. |
| **Settings → Conversations → Model for titles and summaries** | Which helper writes the summary for **Include a summary of this conversation**. |
| `POCKET_REMINDER_HOOK` | A shell command run for each due task, with the task as JSON on standard input. It runs without Pocket's own secrets in its environment. See [operations](../operations.md#optional-libraries-projects-files-tasks-inbox-and-the-vault) for the payload. |
| `POCKET_REMINDER_HOOK_TIMEOUT_MS` | How long one hook run may take before Pocket stops it and everything it started. Default 60000. |
| `POCKET_TZ` | The user's time zone until their browser reports one, for due times shown and given to `pocket-tasks` without an offset. Default: the server's own zone. |
| `POCKET_CHOICES=0` | Agents offer a task in one plain line instead of as a suggested-reply button. |
| `POCKET_REMINDER_CHECK_MS` | How often due tasks are checked, in milliseconds. Default 60000. |

## For agents

### When to create a task, and when to offer one

Create a task **only when the user asks** (create a task, add a to-do, remind me, note something for later; typed or spoken) **or accepts your offer**. Never create one the user did not ask for or accept.

While Tasks is on, every conversation Pocket runs gets an instruction that says, in substance:

- Before finishing each reply, check whether the work now needs the user to come back later: waiting on time (propagation, data building up, a scheduled date), a test or measurement still to run, another person's reply or action, a step the user chose to put off, or a date they mentioned.
- If so, and no task or reminder already covers it, offer once. When suggested replies are on, make the offer one option in the `choices` block that ends the reply, worded as the user would say it and naming what and when ("Remind me Nov 7 to recheck the numbers"). If the reply would not otherwise end with choices, ask in one short line and list that option with one to decline. With `POCKET_CHOICES=0`, offer in one short line and wait.
- This applies even when the user only asked for a recap or a short answer. Do not offer for work about to be done in this conversation, for trivial errands, or again after the user passed.
- If `add` answers that an open task already covers this, or lists open tasks that look related, nothing was added. When one of them is the same to-do, update it (`edit <id> --add "what is new"`, with `--due` for a new time) and tell the user it was already on the list; repeat the command with `--new` only when yours is a different to-do.
- When the user asks or accepts, run `add "<text>" --session <id> --summary "…" [--due "YYYY-MM-DDTHH:MM"]`. The text is one clear sentence. Write the summary yourself (always for an accepted offer, and whenever the task depends on this conversation): two to four plain sentences on what is being worked on, where it stands and what finishing needs. Give `--due` only for a time the user named or agreed. Then confirm in one sentence with the task and its time.

When Pocket does not know the conversation's id, the instruction asks for `--dir "<working directory>"` instead of `--session`, so **Start** opens in the right place.

When check-backs are on for your engine, the instruction adds one sentence: when the follow-up is this conversation looking again itself (re-checking a page, a deploy, a result), offer a check-back instead of a task, and keep the task for what the user has to do. See [Check-backs](automation.md#check-backs) and [For agents](for-agents.md#check-back-later).

The [pocket-tasks skill](../../skills/pocket-tasks/SKILL.md) has the full procedure, including how to read "Friday" (09:00 that day) and "tomorrow afternoon" (14:00). While Tasks is on, Pocket installs it into `~/.claude/skills/pocket-tasks` and, when Codex is installed, `$CODEX_HOME/skills/pocket-tasks`, with the exact command for this server. It never overwrites a same-named folder it did not create.

A conversation opened with **Start** has the task id in its first message. Mark the task done when the work is finished.

### Running the command

Run `node scripts/pocket-tasks.mjs` from the Pocket Code directory; the installed skill names the full path. It talks to the running server over loopback with the token in `<data dir>/cli-token` and never opens `tasks.json`. It finds the server and data directory the same way as [`pocket-board`](projects.md#running-the-command).

A `--due` time without an offset is read in the zone the command prints times in (the user's), so a printed time can be passed back as it reads. An explicit offset (`2026-11-06T09:00-05:00`) is also accepted.

### Command reference

| Command | What it does |
|---|---|
| `add "text" [--due "YYYY-MM-DDTHH:MM"] [--session <id>] [--summary "…"] [--dir <path>] [--kind session\|reminder] [--new]` | Adds a task. `--session` is a Claude session id, or `cx:<id>` for Codex; the server fills in its title and workspace. A relative `--dir` is taken from the current directory. `--due` also takes seconds and an offset. When an open task already says the same thing or looks related, nothing is added: the command lists those tasks and exits with code 6. `--new` adds the task regardless, for a different to-do. `--kind session` is work the user opens a conversation for; `--kind reminder` is something they do themselves. Without it, a task with a session or a directory is a session and any other is a reminder. |
| `list [--all] [--kind session\|reminder] [--json]` | Open tasks, due first, as `[ ] text (id) session due …`, with the kind after the id. `--all` adds finished ones; `--kind` shows one kind. |
| `show <id> [--json]` | One task with its conversation, workspace, context and who added it. |
| `done <id>` / `reopen <id>` | Finishes a task or reopens it. |
| `edit <id> [--text "…"] [--due "…" \| --clear-due] [--summary "…" \| --add "…"] [--kind session\|reminder]` | Changes the text, due time, context or kind. At least one is required. A new due time is announced again. `--add` puts a line under the context the task already has, dated in the owner's zone (`Added 2026-12-04: …`); the context holds 2,000 characters, and a line that does not fit is refused, not cut. |
| `remove <id>` | Deletes the task. Only when the user asks. |
| `help` | The usage summary. |

Commands that change a task print it; add `--json` for JSON.

### Examples

Here `pocket-tasks` stands for `node scripts/pocket-tasks.mjs`.

```bash
pocket-tasks add "Call the supplier about the delayed order" --kind reminder --session 3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b
pocket-tasks add "Recheck the traffic numbers" --kind session --due "2026-11-07T09:00" \
  --session 3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b \
  --summary "Comparing ad traffic before and after the landing page change. The new page went live Oct 31. Recheck once a week of data is in; the report script is reports/traffic.py."
pocket-tasks list
pocket-tasks edit 1c2d3e4f5a6b --clear-due
pocket-tasks done 1c2d3e4f5a6b
```

### Exit codes

| Code | Meaning |
|---|---|
| 0 | Done. |
| 1 | Any other error; the message says what. |
| 2 | The task changed since it was read (someone edited or finished it). The message is followed by the task as it is now; check it before changing it again. |
| 3 | Tasks is off. Tell the user to turn it on under **Settings → Features → Tasks**; do not keep a to-do list anywhere else. |
| 4 | The token was refused. |
| 5 | No task has that id (`show`). |

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| A check-back is not in the list | Check-backs are off, **Show check-backs in Tasks** is off, or it has already run. | See [Automation](automation.md#check-backs). |
| A task comes due hours off | The agent gave a time without an offset before the user's browser reported a zone, and `POCKET_TZ` (or the server's zone) is not the user's zone. | Open Pocket in the user's browser once, set `POCKET_TZ` to the user's zone, or pass an offset. |
| No announcement on any channel | Tasks is off, or the task has no date. | Turn on **Settings → Features → Tasks**; give the task a date. |
| No push when a task comes due | Push is not set up on the server, the device is not subscribed, or **Due tasks and reminders** is off for that device. | Check **Settings → Notifications** on the device. The list still shows the task as due. |
| No email | `POCKET_SMTP_URL` is not set, or no address is saved. | Set it up (see [Settings](settings.md#notifications)) and use **Send a test** in **Settings → Notifications**. |
| A push, email or hook run failed once and never came | Each due task is announced once; a failed send is logged, not retried. | Check the server log; the list still shows the task as **Due**. |
| "task added without context" | No helper model is available, or the conversation is too short to summarize. | Add the context with **Edit**, or check **Model for titles and summaries**. |
| **Start** opens in the wrong folder | The task has no workspace: it was added from the list, or by an agent without `--session` or `--dir`. | Choose the workspace in the new conversation, or have agents pass `--session` or `--dir`. |
| `You can keep up to 500 tasks.` | The limit counts finished tasks too. | Remove finished tasks you no longer need. |
| `The directory must be a full path.` | A relative directory reached the server through the API (the command resolves `--dir` against the current directory). | Pass an absolute path. |
| `No CLI token at …`, `not reachable`, exit 4 | The same causes as for `pocket-board`. | See [Projects troubleshooting](projects.md#troubleshooting). |
| Every task is gone after a restart, and the server log says `tasks.json could not be read` | `tasks.json` did not hold valid JSON when Pocket started (a hand edit, or a file damaged by a power cut). Since 1.124.2 Pocket keeps it beside the original as `tasks.json.corrupt-<time>`, says so in the server log, and starts with an empty list. | Stop Pocket, fix the kept copy (or take `tasks.json` from your backup), move it back to `tasks.json`, then start Pocket. Tasks added since then are replaced by the old file. |

When [Pocket Agents](agents.md) is enabled, **Agent assignments** opens the roster. Choose an agent to see its schedule and run history. Personal to-dos stay in Tasks.
