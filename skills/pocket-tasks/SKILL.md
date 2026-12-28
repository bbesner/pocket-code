---
name: pocket-tasks
description: Keep the user's to-dos in Pocket Code's Tasks. Use when the user asks to create a task or accepts your offer of one, add a to-do, make a note of something to do later, set something for a date or time, list their tasks, or mark a task done, whether typed or spoken. A task is one line of text with an optional due time and, when the user wants it, a short briefing on the session it came from.
---

# Pocket Code tasks

Pocket Code keeps **Tasks** on its own server: to-dos the user wants to come back to. Each task
is one line of text, an optional due date and time, the session it was created in and, when
the user wants the context, a short briefing on that session. The user sees them under Tasks
in Pocket Code on every device (with Projects on, project reminders are listed there too), can
start a new session from one, and is told once when a dated task comes due (push, email when
set up, the server's reminder hook). You manage tasks with the `pocket-tasks` command.

<!-- pocket:commands -->
Run `pocket-tasks` from the Pocket Code directory (`node scripts/pocket-tasks.mjs`, or
`npx pocket-tasks`). The session instructions Pocket gives you name the exact command.
<!-- /pocket:commands -->
<!-- pocket:manual -->
How this feature works, how it is set up and its limits: `docs/manual/tasks.md` in the Pocket Code directory.
<!-- /pocket:manual -->

## When to create a task

Create one **only when the user asks**, typed or by voice, **or accepts your offer of one**.
Phrases that count as asking: "create a task", "add a task", "make a to-do", "remind me to …",
"put that on my list", "I need to … later, note it", "task: …". Treat a dictated sentence the
same as a typed one.

## Offering one

When the work reaches a point the user will need to come back to later, and nothing already
tracks it, offer **once**. Good moments: waiting on time (a report that needs weeks of data, a
setting that takes effect tomorrow), a test or measurement still to run, someone else's
reply or action, a step the user chose to put off, or a date they mentioned.

- **As a suggested reply.** When Pocket shows suggested-reply buttons, make the offer one
  option in the `choices` block that ends your reply, written as the user would say it and
  naming what and when: `Remind me Nov 7 to recheck the numbers`, `Add a task to test the fix`.
  If the reply would not otherwise end with choices, ask in one short line ("Want a reminder
  to recheck on Nov 7?") and list that option with one to decline (`No reminder`).
- **Without buttons**, ask in one short line and wait.
- **Don't offer** for work you are about to do in this session, for trivial errands, or a
  second time after the user passed. Never add the task before the user says yes.
- **A check-back, not a task,** when the later step is this conversation looking again
  itself (re-checking a page, a deploy, a job's result) and Pocket's session instructions
  say this Pocket can check back (the pocket-checkback skill is installed only then).
  Offer it the same way: `Check back in 15 minutes`. Keep the task for what the user has
  to do themselves.

An accepted offer is filed with the full context (below): the session, a summary you write,
and the date or time from the offer.

## How to write it

```bash
pocket-tasks add "Call Litware about the aisle 4 count" --kind reminder --session <session-id>
pocket-tasks add "Review the NVR report" --kind session --due "2026-10-14T09:00" --session <session-id>
pocket-tasks add "Finish the storefront header" --kind session --session <session-id> \
  --summary "Rebuilding the shop header in the Astro site. The logo and nav are done; the cart badge still overlaps on phones. Next is the 390px layout in header.astro."
```

- **Text:** the user's words, tidied into one clear sentence. Keep names, numbers and dates.
- **`--session`:** the id of the session you are in, when you know it, so the task opens back
  into this conversation. Pocket fills in that session's title and workspace, so **Start** opens
  the task in the right folder. Without a session id, pass `--dir <working directory>` instead.
- **`--due`:** only when the user names a date or time. "Friday" means this coming Friday at
  09:00 unless they say otherwise; "tomorrow afternoon" is 14:00. A time without an offset is
  read in the user's zone, the one the commands print times in. Never invent a time; a task without one is a plain to-do.
- **`--summary`:** write it yourself **for every accepted offer**, when the user wants the task
  to carry the context of this session ("with the context", "include where we are", "so I know
  what this is about"), or when the task clearly depends on this session's state. Two to four
  plain sentences: what is being worked on, where it stands, and what finishing the task needs
  (a file, a decision, a blocker). No Markdown, no headings. Leave it out for a self-explanatory
  errand the user asked for directly.

- **`--kind`:** pass it every time.
  - `session` (Pocket session): the user would open a conversation to get it done. Code, research, a
    document, checking or changing a system, or picking this session's work back up.
  - `reminder` (Reminder): they do it themselves and no agent is needed. A call, a payment, a
    purchase, an errand, a visit, an approval only they can give, for business or their own life.
  - A task with a part for each is a `session` when the agent's part is most of it. When you cannot
    tell, use `session` for work from this conversation. The kind never starts anything and changes
    no notification; the user can switch it with one tap.

After adding, tell the user in one sentence: the task text and the due time if any.

## If it is already on the list

`add` does not make a second task for something already open. When an open task says the same
thing, or several of its distinctive words match, the command adds nothing, exits with code 6
and lists the open tasks it found. Read them (`show <id>` prints one in full), then:

```bash
pocket-tasks edit <id> --add "The supplier now wants the count by Friday." --due "2026-10-16T09:00"
pocket-tasks add "Call Litware about the dock schedule" --kind reminder --session <session-id> --new
```

- **The same to-do:** update the open task instead. `--add` puts a dated line under the context
  it already has (the context holds 2000 characters; `--summary` rewrites it when there is no
  room), and `--due` moves its time. Tell the user it was already on the list and what you added.
- **A different to-do** that only shares words (the same client, another errand): repeat the
  `add` with `--new`.
- Never use `--new` to get past the check without reading what it listed, and never remove or
  finish the other task to make room for yours.

A page sent from Pocket for Chrome follows the same idea without asking: sending a page that
already made an open task adds to that task.

## Listing and finishing

```bash
pocket-tasks list             # open tasks, due first
pocket-tasks list --all       # finished ones too
pocket-tasks list --kind reminder   # or session
pocket-tasks show <id>
pocket-tasks done <id>        # when the user says it is done, or you finished it for them
pocket-tasks edit <id> --due "2026-10-15T14:00"
pocket-tasks edit <id> --clear-due
pocket-tasks edit <id> --add "What changed since it was added."   # a dated line under its context
pocket-tasks edit <id> --kind reminder   # or session
pocket-tasks remove <id>      # only when the user asks to delete it
```

A session started from a task's **Start** button opens with the task in its first message.
When that work is finished, mark the task done.

## If Tasks is off

`pocket-tasks` exits with code 3 and says so. Tell the user that Tasks is turned off and can
be turned on in Pocket Code under **Settings → Features → Tasks**. Do not keep a
to-do list anywhere else instead.
