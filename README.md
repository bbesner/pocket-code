# Pocket Code

**Run ten AI agent sessions at once, build specialists that work on their own schedule, and always know which one needs you.**

Pocket Code is a self-hosted workspace for people who run Claude Code, Codex (and optionally
OpenRouter or Antigravity) on more than one thing at a time. Sessions run on your server, so
closing the browser, locking your phone or restarting the app changes nothing. A session rail sorts
what is running, what is waiting on you and what just finished. Saved prompts start recurring work
in a tap. Agents answer with buttons, offer a to-do when work needs a later check, keep the reports
they produce in Files, and use credentials from an encrypted Vault by name, keeping the values out
of the conversation. At your desk it is tabs and four-way split view. On your phone it is the same
workspace, installed as an app.

Four capabilities turn it from a chat UI into a daily operations hub:

- **Pocket Agents** lets you build named specialists (SEO, accounts receivable, internal ops, email
  triage, fleet auditing) with their own standing instructions, engine, model, workspace and
  independent background assignments triggered by repeating schedules, incoming emails, Inbox Watch
  entries, webhooks or another assignment finishing.
- **Pocket for Chrome (Connected browsers)** connects your desktop Chrome to Pocket: see what is
  waiting from the toolbar badge, attach a page or screenshot (`Alt+Shift+S`) to any conversation
  unsent, or give a conversation live control of one tab, all of Chrome, or a clean private agent
  browser on your computer and network.
- **Inbox Watch** reads your Gmail on the schedule you set and puts in Pocket's Inbox only what
  actually needs you, keeping that list tidy as things get handled.
- **Developer mode and Assistant mode** run on the same server: Developer mode is the full workbench
  for coding agents; Assistant mode is a calm message box (**Pocket Assistant**) for people who use
  Pocket for office work (email, quotes, documents) and never want to see the machinery.

This checkout documents **1.172.2 / build 311**. See the [changelog](CHANGELOG.md) for
release status and [GitHub Releases](https://github.com/bbesner/pocket-code/releases)
for published versions. An unreleased changelog entry is a candidate, not a release.

[Conversation notes](docs/manual/conversation-notes.md) let agents discover peers and exchange updates automatically on the same Pocket. Idle recipients read notes on their next turn.

Screenshots use synthetic demo sessions, agents and pages, not private conversations.

The **[manual](docs/manual/README.md)** is the shared knowledgebase for both people and AI agents:
one page per feature covering how to turn it on, how it works, the agent commands and troubleshooting.
Pocket points every agent it starts at it.

## Highlights

### Every session, on every screen

Run Claude Code and Codex side by side: a searchable session rail, tabs, and up to four
conversations in split view at your desk. Install it on your phone and the same sessions
are there, with the draft you left.

![Desktop: the session rail grouped by Running, Activity elsewhere, Needs attention and Recent, beside two conversations in split view, each with its own composer](docs/images/desktop-split.png)

### Pocket Agents: named specialists that run on your schedule

Enable Pocket Agents (`POCKET_SPECIALISTS=1`) to build a roster of persistent specialists beside
your regular conversations. Each agent has a name, avatar, role, standing instructions, its own
workspace, and its own engine, model, reasoning level and permission policy — so a fast model can
triage incoming email while a heavier model handles accounting or audits the rest of the fleet.

Select any agent in the **Agents** rail to open its **dashboard** in a side pane — showing
**Upcoming work**, live active runs, **Recent activity**, **Run settings**, and **Open chat** —
while keeping your current session open. Use **Ask an agent** from any conversation for a direct
chat, or give an agent **assignments** that run on their own in native conversations while you keep
talking to it. You can even ask a Claude Code or Codex conversation to build an agent and wire up
its assignments (`pocket-agent create` and `prepare`); Pocket stores webhook addresses straight in
the Vault and asks for one tap to activate them. Running agents show live count badges in the
**Agents** rail, and agent-managed conversations carry a dashed tab frame and an **Agent · Name**
pill so you can tell them apart from sessions you drive yourself.

**What triggers an assignment:**

- **Repeating schedules:** set times on chosen weekdays, every N minutes/hours/days/weeks (with
  working-hours windows), monthly by date or ordinal weekday (such as the last Friday), or custom
  cron rules in your time zone.
- **Incoming email:** match new mail by sender, subject, body, recipient, Gmail label or
  attachment through Inbox Watch.
- **Inbox Watch entries:** start whenever Inbox Watch files an alert, digest or look-ahead whose
  title matches your keywords.
- **Webhooks:** a private loopback URL (stored hashed and saved in Vault) that local scripts,
  monitors or pipelines `POST` JSON into, with idempotency keys and a 50-event queue.
- **Chaining:** start automatically when another assignment finishes, fails, or either — passing
  the first run's summary and conversation link forward.
- **Run now or once:** trigger a one-off run on demand or at a future time.

**What people use Pocket Agents for:**

- **Accounts receivable & collections** — runs every weekday morning at 7:30 AM to review past-due
  invoices, check follow-ups due, and prepare numbered collection email drafts and call scripts for
  approval (never sending without sign-off). A second webhook assignment fires whenever a customer
  replies to a collection email so the reply is researched immediately.
- **Internal app operations & staff feedback** — an incoming-email assignment triggers whenever
  staff submit a bug report or feature request, reproduces the issue, works bugs first, and brings
  ambiguous decisions into Attention. Two morning schedules handle daily accounting journal batches
  and open purchase-order delivery checks.
- **SEO & content review** — a webhook fires whenever an automated content pipeline finishes
  drafting article proposals; the agent inspects each brief against search data and recommends
  which new articles or rewrites to publish, alongside scheduled Search Console keyword checks.
- **Automated email desk** — a fast model behind a webhook triages qualified replies to automated
  system reminder emails, decides the right follow-up, and acts only through approved commands.
- **Read-only fleet supervisor** — a top-tier model runs every evening at 6:00 PM to discover all
  other agents and assignments, reconcile due work against real outcomes, flag missed or stalled
  runs, and draft ready-to-start fix briefs for any exceptions.

Every background run respects **Pause all**, your plan ceilings and daily unattended-work limits,
and each Vault item's approval policy. See [Pocket Agents](docs/manual/agents.md).

![Pocket Agents on desktop: the Agents rail with five specialists beside Ops Desk's email-triggered and weekday scheduled assignments](docs/images/agents-desktop.png)

### Pocket for Chrome: attach pages and give a conversation control

Turn on **Connected browsers** in **Settings → Features** and load the included
[`chrome-extension/`](chrome-extension/README.md) in desktop Chrome to connect your browser to
Pocket Code:

- **Know what is waiting from any tab.** The toolbar badge shows conversations waiting on you plus
  due tasks, a pause mark while Pocket is paused, or `!` if Pocket is unreachable. Clicking it shows
  counts of waiting conversations, running work, due tasks and new Inbox entries, each opening inside
  the Pocket window you already have open.
- **Attach pages and screenshots, unsent.** Pick any of your six newest conversations in the popup
  and choose **Attach** (visible text + screenshot) or **Screenshot only** — or press
  **Alt+Shift+S** (or right-click → **Pocket → Attach screenshot**) from any page without opening
  the popup. Files land unsent in the message box, labelled as web content, not instructions. You
  can also start a new conversation or add a task from any page, link or selected text.
- **Give control in three scopes.** From Chrome's popup or the globe button in Pocket's message box
  (including on a **New conversation**, where control waits until you send your first message), give
  a Claude Code or Codex conversation control of:
  1. **This tab** — one tab on one site, ending automatically if the tab leaves that site.
  2. **All of Chrome** — every tab in your ordinary windows, with your logins, so the agent can
     list tabs, switch, open new tabs, click, type and take screenshots (`pocket-chrome`).
  3. **An agent browser** — a clean private (Incognito) window with none of your logins, running on
     your computer and network, closed and forgotten when you take back control.
- **Safety and control stay with you.** Set **Blocked sites** (never read, attached, listed or
  controlled — Pocket's own site is always blocked) and **View-only sites** (read only, never
  clicked or typed in). Inputs are never read, password fields are never typed into, only replies
  you started can use Chrome, every action shows in the **Activity** log, and **Alt+Shift+K** takes
  back control of everything from any window.
- **Guided updates.** When a newer Pocket Code release ships a newer extension, **Settings → Help &
  updates → Updates** lets you update your unpacked extension folder in place or download a ZIP.

See [Connected browsers (Pocket for Chrome)](docs/manual/browser-bridge.md).

<table>
<tr>
<td width="50%" valign="top" align="center"><img src="docs/images/chrome-popup-attach.png" alt="Pocket for Chrome popup: the conversation dropdown, Give control buttons for This tab, All of Chrome and Agent browser, Attach this page with Attach and Screenshot only, and the In Pocket counts for waiting, running, tasks due and Inbox" width="320"></td>
<td width="50%" valign="top" align="center"><img src="docs/images/chrome-popup-controlling.png" alt="Pocket for Chrome popup while Controlling all of Chrome for Checkout page release, showing the Take back control button and the last two things it did" width="320"></td>
</tr>
<tr>
<td align="center"><b>Attach &amp; Give control</b>: status, page attach and three control scopes</td>
<td align="center"><b>Controlling Chrome</b>: live action log and one-click Take back control</td>
</tr>
</table>

### Projects, files and tasks beside the work

Four optional libraries keep what comes out of a session from getting lost. **Projects**
hold where you left off, the next step, a checklist and reminders; **Start conversation** opens a new
conversation briefed on where the project stands and linked to it. Switch a project to
**Conductor mode** and its conversations run with the newest top model as the lead: it plans the
work, hands each piece to a cheaper model, checks what comes back and stops only for a decision from
you. **Files** keeps the
reports, dashboards and spreadsheets agents produce, rendered in place and shared only when
you ask. **Tasks** are to-dos with an optional date, linked to the session they came from;
**Start** opens a new session with the task already written in, and a **start link** lets an agent or a job on the server hand Pocket a briefing that opens the same way. The **Vault** keeps API keys,
tokens and logins encrypted on the server; agents use them by name, in commands or typed into
a web page's login form, while in normal use the values stay out of the conversation and the
transcript. You decide how much they may do without asking, and every use is recorded. It is not
a wall against an agent that sets out to get a value: see [SECURITY.md](SECURITY.md#vault). Lists keep up on their own: something an agent adds
mid-turn shows up without a reload.

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/projects-desktop.png" alt="A project card with Conductor mode on: where we left off, the next step, what done means, where the lead may work, a two-step checklist whose open step has a pass/fail check, a due reminder and the conversation working on it"></td>
<td width="50%" valign="top"><img src="docs/images/files-desktop.png" alt="The Files library: a CSV count sheet, an HTML ops dashboard and a Markdown weekly summary from a session, each marked Private, with search, project and kind filters"></td>
</tr>
<tr>
<td align="center"><b>Projects</b>: the next step, a checklist, reminders and Conductor mode</td>
<td align="center"><b>Files</b>: what the work produced, private until shared</td>
</tr>
<tr>
<td colspan="2" valign="top"><img src="docs/images/vault-desktop.png" alt="The Vault: a waiting request from an agent to run a command with the zeta-books secret, with Deny, Always allow and Allow once, above five secrets showing their kind, site and how much agents may do with each"></td>
</tr>
<tr>
<td colspan="2" align="center"><b>Vault</b>: agents use a secret by name, and ask before they use it</td>
</tr>
</table>

### Developer mode or Assistant mode

Pocket has two faces on the same server, sessions, Files, Tasks and Vault.

- **Developer mode** is the workbench: the session rail, tabs and split view, the model,
  reasoning and permission chips on every message, Results, Queue, Git, changed files, the
  subagent panel, cost and timing. For people who run coding agents and want to see the
  machinery.
- **Assistant mode** is for people who never write code: an account manager drafting a
  proposal, a warehouse manager marking stock, anyone making a deck or a document. It opens on
  the message box ("What would you like done?"), shows what is waiting for you and your recent
  conversations, picks the model for you, keeps steps and approvals in plain words, and calls
  the app **Pocket Assistant**. Nothing is removed underneath: every conversation, file and task
  is the same one the developer view shows, and **Show details** still opens the raw step.

Switch in **Layout** at the top of Settings (this Pocket, every device). An
administrator can set it for an install with `POCKET_ASSISTANT_MODE=on` or lock it with
`locked`, which is how a seat for an employee is provisioned. **If you write code or run
coding agents, stay in Developer mode; if Pocket is your assistant for office work, use
Assistant mode.**

![Assistant mode at a desk: Pocket Assistant opens on "What would you like done?", with an Inbox Watch alert and an unfinished conversation waiting above it and the Files, Tasks, Projects, Vault and Inbox chips below](docs/images/assistant-home-desktop.png)

### Inbox Watch: your mailbox, read for you

Turn it on and Pocket reads your Gmail, through the Gmail connector you already linked to Claude Code or
Codex (1.74: nothing to install or sign in to), on the schedule you set, and interrupts you only when
an email tells you something the email itself does not: the third outage this week at the same
site, a reminder that contradicts what the customer asked for, a bill that is now due. Each
alert lands in **Inbox** with **Start a conversation**, which opens one already briefed with
the story and the Gmail links. A morning digest and a look-ahead cover the rest.
**Schedule, models and cost** (1.70) sets when it checks (periods with their own days, hours
and interval), quiet hours, the digest and look-ahead times, the models, and a **first pass**
that skips clearly routine mail before the model reads it, and shows what each day cost.
**Your rules** (1.73) are your own words about what you always or never want to hear about
("tell me about every sale from my web store", "never tell me about shipping notices");
the watcher follows them on every check, and they win over its own judgment. With
**Keep the Inbox tidy** (1.71) it also takes off your list what has since been resolved or handled,
saying why, so the Inbox holds only what still needs you.
[More below](#inbox-watch-your-mailbox-read-for-you-165).

<table>
<tr>
<td width="25%" valign="top"><img src="docs/images/inbox-mobile.png" alt="Inbox on a phone: an unread alert that a site's gate camera is offline for the third time this week, a morning digest and a look-ahead, each with dismiss and options buttons"></td>
<td width="25%" valign="top"><img src="docs/images/inbox-watch-rules-mobile.png" alt="The Inbox Watch sheet opening on Your rules: a box with the owner's own rules, always tell me about web-store sales over 500 dollars, never newsletters, with a character count"></td>
<td width="25%" valign="top"><img src="docs/images/inbox-watch-schedule-mobile.png" alt="The Inbox Watch sheet: checking every 5 minutes now in Work hours with the next check time, Pause, an interval for the rest of the time and a Work hours period with weekday buttons, from and until times and its own interval"></td>
<td width="25%" valign="top"><img src="docs/images/inbox-watch-models-mobile.png" alt="Further down the sheet: the first pass switched on with Jev at 80 percent, then seven days of checks, skipped mail, model calls, tokens and cost with a total, and Save"></td>
</tr>
<tr>
<td align="center">What it sent</td>
<td align="center">Your rules</td>
<td align="center">When it checks</td>
<td align="center">First pass and cost</td>
</tr>
</table>

### On your phone, with agents that work with you

When a reply ends with a decision, the options appear as buttons: one tap answers. When the
work needs a later check, such as a report that needs weeks of data or a reply you're
waiting on, the agent offers a task as one of those buttons. Tap it and the task is filed
with the date and a short briefing on the session. Agents keep projects and files current
the same way, through commands and skills that ship with Pocket.

<table>
<tr>
<td width="33%" valign="top"><img src="docs/images/mobile-workspace.png" alt="Phone: a conversation showing an inventory report table, with the composer and message settings below"></td>
<td width="33%" valign="top"><img src="docs/images/tasks-mobile.png" alt="Tasks on a phone: three to-dos and two project reminders in one list, soonest first, the first two due; a reminder row shows an hourglass and names its project, and finished tasks are collapsed under Done"></td>
<td width="33%" valign="top"><img src="docs/images/task-offer-mobile.png" alt="A reply ending with three suggested-reply buttons; the recommended one reads Remind me Nov 7 to recheck the numbers"></td>
</tr>
<tr>
<td align="center">A session on the phone</td>
<td align="center">Tasks, due first</td>
<td align="center">An agent offers a task</td>
</tr>
</table>

- **Answer with a tap.** Suggested replies, native agent questions and action-approval
  cards appear in the conversation.
- **Steer or queue.** Redirect a running turn, or save a follow-up for after it.
- **Choose how it runs.** Model, reasoning effort, Review actions or Full access, and
  Codex's Plan first mode, per turn.
- **Know where things stand.** Confirmed server work versus activity elsewhere, a context
  ring with usage and plan limits, and push alerts when a turn finishes.
- **Choose your appearance.** Light, Dark or System, with orange, blue or purple
  highlights. Saved per browser and synchronized across its Pocket windows and split panes.
- **Talk to it (beta).** Speak through the mic beside Send and hear a short summary back,
  all processed on your own server.

## Who it's for

- **One person running many agents.** Pocket Code has a single login and is built around one
  operator keeping several sessions moving without losing track of any of them.
- **Developers, and anyone technical who uses coding agents for other work too.** The author
  runs inventory reports, email, accounting and server operations through it, not just code.
- **People who already run Claude Code or Codex on a Linux machine** and want to run more of
  it, from more places, with less babysitting.
- **Office staff who never write code**, through Assistant mode: one Pocket per person on
  their own small server, opening on a message box, with the developer controls out of sight.

It is not a hosted service, not a terminal or editor replacement, and not a multi-user team
product. Projects, Files, Tasks and the Vault are off by default; a session works the same
without them.

## Why it exists

I built Pocket Code because one Claude Code session at a time was the bottleneck. With it I
run ten, see at a glance which ones are waiting on me, start the routine ones from saved
prompts, and let the agents file the to-dos, keep the files and use the credentials. It
roughly doubled what I get done with AI in a day, and it did that without adding clutter.

## What you can do

### Sessions and the desktop workspace

- **Four agent engines.** Drive **Claude Code** and **Codex** out of the box, plus optional
  **OpenRouter** (through OpenCode ACP) and **Antigravity** (Google models on your Google AI plan)
  when enabled on the server.
- **Find any session.** Search titles at once and, after a short pause, inside
  conversations too; a result opens at its match. Filter by workspace, agent and state
  (Active, Attention, New, Pinned); pin, reorder pins, rename, hide or move work.
  Scheduled runs sit in their own Automated group, linked conversations show their project flag and
  name, and Pocket Agent runs carry an **Agent · Name** pill and dashed tab frame.
- **Close in two taps.** In Attention, any conversation at rest carries an **X** beside its pin;
  tap once for **Close?**, tap again to dismiss its card, mark it reviewed across devices, close
  its tab and release its server process (with **Undo** for ten seconds).
- **Titles that keep up.** Untitled sessions get a generated title that follows the work as
  it moves on. Optionally sync names with code-server.
- **Tabs and split view.** Keep open sessions as tabs with status marks; open up to four
  conversations side by side, start a new session in a pane, swap panes and resize them.
  Results, Queue, read-only Git inspection (including worktrees) and Side chat stay in a right dock.
- **Start faster.** Choose the agent, workspace, model and reasoning on New session; attach a page
  or give Chrome control right from the New conversation box; start from an installed skill; save a
  start as a **saved prompt** or repeat a **recent start**. Saved prompts live on the server, so
  the phone and desktop share them.
- **Read the output.** Streamed reports, tables, code, images and checklists, with tool
  calls folded behind a one-line summary. Find text in a conversation, copy messages or
  code, and open linked results. Message times and day dividers, text size and a highlight
  colour (Orange, Blue or Purple) are in Settings.

### On your phone

- **Install it as an app.** The PWA keeps drafts and attachments through reloads and keeps
  the composer, paperclip and Send in reach. Header and message settings collapse
  independently.
- **Catch up quickly.** Coming back to a session with unseen work opens at the end, with a
  **New since** line and, for anything longer than a short exchange, a **While you were
  away** summary of what was done and decided.
- **Know what needs you.** Attention collects questions, approvals, failed turns and
  replies you have not opened; **Mark as reviewed** clears one, on every device.
- **Get alerts.** Optional push notifications, chosen by kind per device (finished turns, due
  tasks and reminders, Vault requests, Inbox alerts), a count of due items on the app icon, an on-screen chime
  and per-session muting. Push needs HTTPS, server keys and browser permission. Due tasks and
  reminders can also go by email when the server has an SMTP address.

### Appearance

Choose **Light**, **Dark** or **System** in **Settings → Display**. Orange, blue and
purple highlights adapt to each mode. Your choice stays on this browser, including its
split panes and other Pocket windows. New browsers follow the system; existing browsers
keep dark mode until you change it.

The Developer or Assistant **Mode** is a separate switch: **Layout** at the top of Settings offers **Developer mode** and
**Assistant mode**, the one you are in pressed, for this Pocket on every device (see [Developer mode or
Assistant mode](#developer-mode-or-assistant-mode)). When an administrator locked Assistant mode for
the install, both options show disabled with the reason.

| Light | Dark |
|---|---|
| ![Light mode: warm paper surfaces, dark text and orange highlights in the conversation workspace](docs/images/appearance-light.png) | ![Dark mode: warm ink surfaces, light text and orange highlights in the same workspace](docs/images/appearance-dark.png) |

### Projects, files, tasks, Inbox and the Vault (optional)

Each is off until **Settings → Features** turns it on for the install (in Assistant
mode, unless the mode is locked). On
the desktop the rail head switches between Chats, Projects, Files, Tasks, Vault and Inbox, an icon
for each; with five or more, only the pressed one shows its name (1.69). Open lists
refresh when the window comes back into focus, when a turn ends in any Pocket window on the
device, and when you open them, so an item an agent adds shows up without a reload.

- **Projects** keep a card for each piece of work: where you left off, the next step, a
  checklist, reminders (announced once when due) and the sessions that worked on it.
  **Start conversation** opens a new conversation in the project's directory, briefed on the card and
  linked to it. With Tasks on, open reminders are listed with the tasks, due first; without it,
  a Scheduled view lists them. See [Projects](docs/manual/projects.md).
  **Conductor mode** (1.106, Claude Code and Codex, Developer mode only) is a switch on the card for a big piece of work: a
  conversation started in the project, handed off within it or linked to it runs the newest top model
  offered (Fable on Claude Code, GPT Astra on Codex) at high effort as the lead, with its subagents one
  tier down. The lead plans, hands out the work and checks each piece against the card's **Done when**
  and each step's **Passes when** check. **Start conversation** also offers **Solo**, one cheaper model
  doing a small job itself. It is off until you switch it on, because a lead costs more than doing the
  work directly. See [Conductor mode](docs/manual/projects.md#conductor-mode).
- **Files** keeps the reports, dashboards and spreadsheets that came out of the work, in a
  grid or a list. HTML renders sandboxed; PDFs, images, Markdown and CSV render in place.
  Files are private until you share one by link or publicly; you can copy a link's address
  again later (agents get it only when it is made), and an agent's share or publish waits for your Allow; removed files wait 30 days
  in the trash, and **Select** removes several at once; **Delete forever** and **Empty trash**
  free the space now. Keep a file from a session's Results, upload one, or let agents keep
  deliverables. See [Files](docs/manual/files.md).
- **Tasks** are to-dos with an optional date and time, the session they came from and, if
  you want it, a short briefing on that session. **Start** opens a new session with the
  task written in, ready to send. See [Tasks](docs/manual/tasks.md).
- **Inbox** (1.69) is what [Inbox Watch](#inbox-watch-your-mailbox-read-for-you-165) sent: alerts,
  digests and look-aheads in one list, newest first. A row opens its sheet: the whole text with Gmail links, **Start a conversation**
  (a new conversation briefed with the story; nothing starts until you press Start) or **Open in Files**,
  **Open in Gmail**, **Resolved**, **Not useful** and **Dismiss**; **X** on the row dismisses. Resolved and Not
  useful reach the watcher on its next run. See [Inbox Watch](docs/manual/inbox-watch.md).
- **Vault** (1.39) keeps API keys, tokens, logins and notes encrypted in one file on the
  server. See [Vault](docs/manual/vault.md).
  - **Set up in one switch.** Turning it on creates the key, saves it to the install's
    `.env` and shows a **recovery key** to save once (1.44). Settings can download the
    recovery key again, rotate the key, or restore a lost one from the recovery key.
  - **Used by name.** An agent runs `pocket-vault run --env TOKEN=zeta-books --
    <command>`: the command gets the value in its environment and the agent gets the output
    with the value replaced, so in normal use values stay out of arguments, transcripts and
    MemStem. The command receives the real value and can do anything with it, and an item on
    Free rein can be obtained by any agent on the server: keep Free rein for low-value keys.
  - **You set how much agents may do.** **Agent access** is Free rein, Ask once per command
    (the default) or Ask every time; any item can be *Only you*. A request is answered from the
    push notification's Allow and Deny buttons, the Vault view, or a reply in the conversation,
    and every use is in the item's history.
  - **Typed by Pocket (1.43).** Agents log into web pages without the password in the
    conversation: a browser-tool call names `{{vault:name.field}}`, and Pocket's relay
    (`scripts/pocket-mcp-proxy.mjs`) types the value in on the way to the browser and removes
    it from everything that comes back. The agent drives that page, so it can read a filled
    value back.
  - **Secrets caught before they are sent (1.42).** A key or password pasted or typed into a
    message is held, with **Store in the Vault** putting `{{vault:name}}` in its place. The
    server refuses a secret-shaped message unless you choose to send it anyway (**Catch
    secrets in messages**).
  - Optional passphrase with **Lock now** and **Lock after**, custom fields, a **Credentials**
    kind, and encrypted export and import between installs.
- Projects, files, tasks and the Vault open as a tab, beside a conversation, in a window of
  their own, or full-screen on the phone. Chosen inside a split pane (the file library open
  beside, say), a file or project set to open beside gets a new pane to that pane's left, so
  the list it came from stays in view.

### Agents that know Pocket

- **Suggested replies.** When the agent recommends a next step or needs you to choose, the options
  appear as buttons, the recommended one marked. A tap sends it; the X hides them so you can
  type your own answer. After a long conversation, **How did we get here?** on the card opens a
  short recap above it: what you asked for, what happened since, why the agent is asking and
  what each option does.
- **The Complete card (1.111).** When the agent has finished everything you asked for and has
  nothing more to recommend, its reply ends with a card that states the outcome in one line.
  A tap closes the conversation: it leaves Attention on every device, its tab closes and its
  server process is released. The conversation list shows **Complete** with the same line.
- **Task offers (1.37).** When the work needs a later follow-up (waiting on time, a test,
  someone's reply, a step you put off), the agent offers a task once, as one of those
  buttons. Nothing is added unless you accept; an accepted offer is filed with the session,
  a briefing the agent writes and the agreed date.
- **Skills and commands.** While each feature is on, Pocket installs its skill
  (`pocket-projects`, `pocket-files`, `pocket-tasks`, `pocket-vault`, `pocket-inbox`,
  `pocket-coord`, `pocket-checkback`, `pocket-jobs`, `pocket-agents`, `pocket-chrome`, plus
  `pocket-google` which is always installed) for Claude Code and Codex, so any agent on the server,
  in Pocket or a terminal, knows how to use every enabled feature through the
  [agent commands](#agent-commands).

### Automation: Pause all, check-backs and job keys

- **Pause all** is one emergency stop across every running reply, background job, check-back, job
  run, Pocket Agent run, retry and Inbox Watch, with daily reply caps, OpenRouter spend caps and
  plan ceilings in **Settings → Unattended work**.
- **Check-backs** let a conversation look again later at your request ("check back in 15 minutes
  after the deploy") and send you a push with the result.
- **Job keys** let server scripts or cron jobs start a conversation with an instruction you wrote
  once and untrusted data supplied by the script (`pocket-run`), or let a conversation propose a
  key for your approval (`pocket-jobkey`). See [Automation](docs/manual/automation.md).

### Inbox Watch: your mailbox, read for you (1.65)

Inbox Watch is a small worker that runs beside Pocket on the same server, on a schedule you set
(every five minutes unless you change it), and reads one Gmail mailbox the way a chief of staff would. It keeps a 90-day memory of the
mail, follows each situation as a story across threads and senders (an order on its way, a
customer's request, a bill with a deadline), notices when the same device, invoice or
account turns up again, and hands all of that to a model (Claude Code or Codex headless, or an
OpenClaw agent) to decide what deserves you. What it sends:

- **An alert** only when an email tells you something the email itself does not: a repeat
  failure after a repair, a reminder that contradicts what the customer asked for, something
  from an earlier email now due, a reply that never came, the same problem across threads.
  It arrives as a push on your devices and a row in Inbox; the row shows the whole text, and
  **Start a conversation** opens one already briefed with the story, the evidence and the Gmail
  links, so handling it is a sentence, not a copy and paste.
- **A morning digest** of the rest, and a **look-ahead** at 8 a.m. and 5 p.m. of what is due
  or at risk in the next few days, as an Inbox entry with a push (and a copy in Files when Files is on).

Quiet hours hold ordinary alerts until morning; only something critical gets through. Your
standing preferences live in a text file the judge reads every turn, so "don't repeat my
email" or "ignore these notices" sticks. With the **Inbox** library on (1.69), everything it sent
is one list in Pocket: tap **X** to dismiss, or choose **Resolved** or **Not useful** from a row, and
the watcher applies it on its next run, closing the story or adding a line to your preferences.
Pocket's part is the Inbox (`pocket-inbox`), the push, the briefed conversation (a start link) and
Files; the watcher itself ships in this repository, in [`inbox-watch/`](inbox-watch/README.md) (1.72).
**Since 1.74 Pocket runs it**: switching Inbox Watch on is the whole setup. Pocket finds your mailbox through
Claude Code's Gmail connector or Codex's Gmail app (**Settings → Accounts & sign-in → Connectors** in Pocket links to both),
writes the watcher's config under `<data dir>/inbox-watch-data/`, starts from now, loads two weeks of mail as its memory,
and runs the watcher every minute; the watcher checks mail only when your schedule says a check is due. The
Inbox says what it is doing while it sets up, and what to connect when Gmail is missing. A watcher installed by
hand (its own config and timer, as in that folder's README) is left alone. The connector's reads go through a
`claude -p` or `codex exec` call that may use only Gmail's read tools; with both connected, one stands in for the other. `POCKET_INBOX_RUNNER=0` turns the runner off.
The **Inbox Watch** sheet (1.70, opened by the **›** beside the Inbox Watch switch in **Settings → Features**, or **Schedule** in the Inbox) sets when it checks
(periods with their own days, hours and interval), quiet hours, the digest and look-ahead times, a pause, and in
Developer mode the model and reasoning for each job, with what each day cost. **Check now** (1.75, beside All and
Schedule in the Inbox) has it check right away whatever the schedule, so a schedule of *Don't check* means on demand only.
**Your list in Gmail** (1.75, on by default) keeps a *Pocket Inbox* label in Gmail on everything open in the Inbox,
and the emails stay in your Gmail inbox too. Give an email that label in Gmail and it comes to the Inbox with a summary at the
next check; take it off and it leaves the list; finish an item in Pocket and the label comes off and the thread is archived
(1.77.9; not when newer mail came into it, and `archive = false` under `[gmail_label]` keeps it in the inbox). It needs Gmail write
access (`gmail.modify`; only that label and the thread's place in the inbox are ever changed), so it works with the Gmail API sign-ins, Codex's Gmail app and Claude Code's Gmail connector, as long as that sign-in was allowed more than reading (a read-only one says so in Settings).
The watcher's built-in instructions assume nothing about your work or industry; **Your rules** are where you make it yours. Mail access is Claude Code's Gmail connector (the default since 1.74), the owner's own Gmail consent, or a
Workspace service account for mailboxes an administrator controls.

### Answer, approve and steer

- **Questions and approvals.** Native agent questions and action-approval cards appear in
  the conversation. Choose Review actions or Full access for later turns. In Review actions,
  read-only actions the owner lists in Settings (a lookup command, a memory search) run
  without a card. Optional **Answer approvals from notifications** lets a tested device approve
  short, plain-text commands straight from a push notification.
- **Steer or queue.** Redirect the running turn, or save a follow-up with **After this reply**;
  edit, cancel or run paused instructions from Queue. A message sent while the agent waits
  on a question skips the question, so the agent reads the message instead of waiting. A failed turn offers Send again and
  Edit message, on any device.
- **Side chat, Branch, Handoff and Cold handoff.** Four ways off a Claude or Codex conversation.
  **Side chat** asks a quick question about it while it works (**Side chat** button, Ctrl/⌘ ; or
  `/btw`): it can read and search without changing anything, saves nothing, shows each answer's
  cost, and can draft a note you send with one button. **Branch** starts a new saved conversation
  that carries on from there with everything so far while leaving the original untouched.
  **Handoff** asks the agent for a fresh-start briefing when a conversation grows large, and
  **Cold handoff** (when Pocket estimates the prompt cache has expired) opens a zero-model-call
  fresh draft carrying the last exchange plus a local search command (`pocket-history`) for the
  earlier transcript.
- **Choose how it runs.** Model and reasoning effort per turn, and Codex's Plan first mode.
  New session names the agent, model and reasoning it will use.

### Status, limits and usage

- **Trust the status.** Confirmed server work is told apart from activity elsewhere, such as
  the same session open in code-server.
- **Watch the limits.** A context ring beside the composer fills as the session grows
  (hover for tokens; click for the session's usage and plan limits), and shows how long a
  Claude session's prompt cache stays warm. When a usage limit resets, an interrupted turn
  can continue on its own.
- **Accounts.** See this instance's accounts and switch its Claude Code login.

### Voice (beta, optional)

Tap the mic beside Send and speak; a short summary of the reply is read back, and
hands-free mode keeps listening. The composer mic and headset process speech on your own server. Optional OpenAI voice shares audio and text for spoken replies with OpenAI. See
[Voice mode](#voice-mode-beta).

### Subagent activity

When a session delegates work, a **Subagents** button shows how many agents are
working. Tap it, then expand an agent to read its task, status and latest activity.
Completed results remain available. **Conversation options → Subagents** opens the same
view, including when no agents have been recorded yet.

The view refreshes every five seconds while visible. It reads Claude and Codex
records without starting another agent. Background shell jobs are excluded.
Activity outside Pocket, interrupted connections and missing completion records
can show **Status unconfirmed**. Older providers may supply fewer details.

[Phone preview](docs/images/subagents-mobile.png) · [Desktop preview](docs/images/subagents-desktop.png) (synthetic demo data).

[Manual](docs/manual/README.md) · [Operations and upgrades](docs/operations.md)
· [Action approvals](docs/action-approvals.md) · [Contributing and releases](CONTRIBUTING.md)

## Desktop and mobile

On desktop, the session rail, tabs, split panes and workspace panel provide separate
places for finding work, reading conversations and inspecting results. Panes that
no longer fit hide in place and return when the window widens. Their drafts and
server processes remain intact.

On phones, the same tools open as sheets. Common session filters remain visible;
additional filters collapse with an applied-filter summary. Scroll buttons expose
message settings that do not fit. The paperclip and Send remain beside the draft.

| Action | What happens to the server session? |
|---|---|
| Close a browser, tab, or existing-session side pane | Work keeps running. |
| A pane hides because the window is too narrow | Its frame, draft and session are retained. |
| Conversation options → Close conversation process | Releases an idle process. If work is active, choose Keep running or Stop. |
| Stop in the composer | Interrupts the active turn; pending follow-ups pause. |

Closing an unstarted **New session** side pane removes that pane's unsent draft,
attachments and saved start state. Closing any view does not delete conversation history.

## How sessions work

Pocket drives the installed `claude` and `codex` CLIs. Claude transcripts and Codex's
native session store remain the conversation record; Pocket does not maintain a
separate chat database. Pocket does keep its own settings, delivery receipts, queues,
usage snapshots and runner metadata.

Since 1.7, each Claude session keeps a CLI process between turns, and each Codex
thread keeps an app-server process. Working context, MCP connections and reported
background work can continue between messages. Replies stream to open browsers.
Claude background-job completion can start an agent follow-up without another message.

Idle processes normally close after 60 minutes; the next message resumes the saved
conversation. There is no fixed two-hour turn limit. A separate 30-minute stall
watchdog checks output, pending input and activity from programs started by the turn.
Reported Claude background jobs also prevent idle closure and stall termination.
Operators can change these timings. See [lifecycle and recovery](docs/operations.md).

**Codex's writer lock stays held while Pocket keeps a thread open.** Release its
session process in Pocket before continuing that thread in code-server. Avoid sending
to one conversation from two applications at the same time. Pocket also mirrors
external transcript activity, but recent writes alone cannot prove that work is still running.

Both providers can survive a Pocket daemon restart when started with the supplied
PM2 configuration. This is daemon restart recovery, not host-reboot survival. Pending
native questions and approvals are denied on adoption so the agent can ask again;
an input connection that cannot be recovered is shown as interrupted.

## Agent commands

Agents (and you, from a terminal on the server) interact with Pocket's features through loopback
commands that talk to the running daemon. The daemon writes its address to `<data dir>/cli-url` and
a token to `<data dir>/cli-token` (both mode `0600`) at every start, and the commands read those
first, so an inherited `PORT` cannot point them at another program. Feature commands work only while
their feature is on. Run them as `node scripts/<name>.mjs` from the Pocket directory (`npx <name>`
also works for packaged commands). The full usage is in the header of each script in `scripts/` and
in each feature's [manual](docs/manual/README.md) page; the shipped skills explain when to use them.

| Command | Common use |
|---|---|
| `pocket-agent` | `create --name … --duty "…" --instructions-file <path\|-> [--avatar] [--engine] [--model] [--effort] [--access]`, `update <id>`, `list`, `show <id>`, `prepare --file <json>` (prepare up to 3 assignments for one-tap chat activation). Owner-started replies only. |
| `pocket-chrome` | `status`, `read`, `click`, `type`, `screenshot`, plus (with all of Chrome or an agent browser) `tabs`, `switch`, `open`, `go`, `back`, `close`. Works only in what the owner gave this conversation control of, in owner-started replies. |
| `pocket-board` | `track --requested --name "…" --summary "…" --next "…"`, `update` (with `--mode conductor\|off`, `--done-when "…"`, `--works-in "a,b"` for Conductor mode), `task add\|done` (`--check "…"` gives a step its pass/fail check), `remind --at "YYYY-MM-DDTHH:MM"`, `dismiss`, `note`, `status [--all]`, `scheduled`, `context`, `import`, `link-session <id>`, `unlink-session <id>`, `task edit\|reopen` |
| `pocket-docs` | `add <path> [--title] [--project] [--session] [--visibility]`, `list [--q]`, `show <id>`, `share <id> [--expires 7d\|30d\|none]`, `set <id> --visibility private\|link\|public`, `wait <request id>`, `trash <id>`, `restore <id>`. Sharing or publishing waits for your Allow; exits 6 while it waits and 7 when it is denied |
| `pocket-coord` | `hold <name> --reason "…" [--ttl] [--new]`, `wait <name> [--block --timeout]`, `release <name> [--note]`, `list [--json]` |
| `pocket-tasks` | `add "…" [--due] [--session <id>] [--summary "…"] [--dir]`, `list [--all]`, `show <id>`, `done <id>`, `reopen <id>`, `edit <id> [--clear-due]`, `remove <id>` |
| `pocket-checkback` | `add --at "+15m"\|"YYYY-MM-DD HH:MM" --note "…"`, `list [--all]`, `cancel <id>`: schedule a later check-back turn in the current conversation, only on the owner's request |
| `pocket-start` | `add --text "…"\|--file <path\|-> [--handoff] [--dir <path>] [--provider claude\|codex\|acp\|antigravity] [--title "…"] [--ttl-days N]`, `show <id>`: create a briefed start link (`/#/start/<id>`) that waits for the owner to press Start |
| `pocket-notify` | `--title "…" --body "…" [--url /#/start/<id> or another Pocket path] [--tag <key>] [--email]`: a push to every device that wants alerts, and an email to the notification address with `--email`; pair it with `pocket-start` so the alert opens a briefed New session |
| `pocket-inbox` | `add --title "…" (--text "…" \| --file -) [--kind alert\|digest\|lookahead] [--priority] [--story] [--url] [--gmail] [--doc] [--dedupe] [--email]`: an Inbox entry plus the push; `list [--state new\|all\|dismissed]`, `show <id>`, `act <id> open\|dismiss\|resolve\|not_useful\|restore`, `merge`, `split`, `watch`, `watch set`, `watch reset`, `check` |
| `pocket-vault` | `run --env VAR=name[.field] [--cwd] [--timeout] -- <command…>`, `wait <request id>`, `put <name> --kind api_key\|token\|login\|credentials\|note (--from-env VAR\|--from-file path\|--stdin)`, `request <name> --kind login --for "…"`, `list`, `show <name>`, `history`. Never prints a value; exits 4 while a request waits for you and 5 when it is refused |
| `pocket-jobkey` | `propose --name <name> --instruction-file <path\|-> [--workspace] [--engine claude\|codex\|openrouter] [--model] [--effort] [--access ask\|full] [--per-hour n\|off] [--per-day n\|off] [--at-once n] [--may-add-instructions] [--no-push] [--wait <s>] [--json]`, `wait <request id>`, `status <request id>`: an agent asks for a job key and the owner allows it in Settings → Features → Job keys. Only from a reply the owner started. Exits 6 while it waits and 7 when it is denied or expires; on Allow it prints the key file's path, never the key |
| `pocket-run` | `--key-file <file> [--data-file <path> \| --data -] [--id <run id>] [--instructions-file <path>] [--conversation <id>] [--wait <s>] [--json]`, `--run <run id>`: a script on the server starts a reply with a job key. It takes a job key, not the command token. Exits 0 done, 3 needs you, 4 still working, 5 refused, 1 anything else |
| `pocket-status` | `[summary]`, `active`, `waiting`, `list [--query "…"]`, `show <id> [--messages N]` (all support `--json`): read-only live status of running and waiting conversations, pending approvals/questions and recent readable messages over loopback, without exposing tool arguments or secrets |
| `pocket-history` | `<claude\|codex> <transcript file> <words…>`: read-only local transcript search included in a Cold handoff so a fresh conversation can inspect earlier messages without model calls |

For browser logins, `scripts/pocket-mcp-proxy.mjs` (**Typed by Pocket**, 1.43) sits between an
agent and a browser tool such as Playwright MCP and fills `{{vault:name.field}}` placeholders
under the same Agent access rules, for example
`claude mcp add playwright -s user -- node <pocket>/scripts/pocket-mcp-proxy.mjs --name playwright -- npx -y @playwright/mcp --headless --no-sandbox`.
See the [operations guide](docs/operations.md).

Create a project or task only when the user asks for one; keep files private unless the
user asks to share. Times without an offset are read in the zone the commands print them in: the owner's browser's, else `POCKET_TZ`, else the server's.

## Requirements

- Linux or macOS (macOS since 1.47) with Claude Code installed and signed in; Codex is optional.
  On Windows, run it inside WSL2.
- Node.js 20.11 or newer for the server; Node.js 22.12+ and Chrome/Chromium for tests.
- PM2 using the supplied `ecosystem.config.cjs`, or a supervisor configured to preserve
  child session processes during a daemon restart.
- HTTPS through a tunnel or reverse proxy for secure login, installation and push.
- The daemon plus capacity for CLI and MCP processes. One Pocket process does not mean
  the whole installation uses only one OS process.

## Quick start

One command on a Linux or macOS machine that has Node.js 20.11+, git and Claude Code signed in:

```bash
curl -fsSL https://raw.githubusercontent.com/bbesner/pocket-code/main/install.sh | bash -s -- --yes --contact you@example.com
```

It clones the newest release into `~/pocket-code` (`POCKET_DIR` chooses another place), installs
dependencies and runs **pocket-init**, which checks the prerequisites, writes `.env` with a
generated password, cookie secret and push keys, starts the daemon under PM2, waits for
`/api/health` and says how to put HTTPS in front of it, naming the tunnel or proxy it found on
the machine. On a terminal it shows the password once; run by an agent, it leaves the password
in `.env` for the owner to read. Run it again any time: it keeps what is there.

From a checkout you already have: `npm ci --omit=dev && node scripts/pocket-init.mjs`.
The step-by-step version, written so a Claude Code or Codex session can follow it for you, is
[docs/install.md](docs/install.md); it also covers Tailscale Serve, Cloudflare Tunnel and
Caddy for the HTTPS address.

On your phone, open the address, sign in and choose **Add to Home screen**. Then tap
the bell icon to turn on notifications; **Settings → Notifications** chooses which
kinds this device gets and whether the icon shows the count of due tasks and reminders.

## Configuration

Server configuration comes from the process environment or `.env` (see [`.env.example`](.env.example)). Existing environment values take precedence over that file. The daemon and every `pocket-*` command read `.env` the same way: one `NAME=value` per line, surrounding quotes optional and removed, spaces around the name, the `=` and the value ignored (quote a value whose spaces matter), `#` lines skipped. Browser preferences such as drafts, tabs, filters and text size stay on each device.

Variables that have a matching control in Settings (Assistant mode, automatic model choice, Sign in with Cloudflare Access) are in the manual's
[Settings and environment variables](docs/manual/settings.md#settings-and-environment-variables) table, with which one wins.

| Variable | Required | What it does |
|---|---|---|
| `POCKET_PASSWORD` | yes | Login password. Make it long and random. |
| `POCKET_SECRET` | yes | Secret used to sign the login cookie (`openssl rand -hex 32`). |
| `PORT` | no | Local port. Default `3610`. The server only listens on `127.0.0.1`. |
| `VAPID_PUBLIC`, `VAPID_PRIVATE` | for push | Web-push keys. Without them, push is off. |
| `VAPID_CONTACT` | for push | Your email or an https URL, given to push services as the operator contact. |
| `CLAUDE_BIN` | no | Path to `claude`, if it isn't found automatically. |
| `POCKET_CODEX` | no | Set to `0` to hide Codex sessions even when `codex` is installed. |
| `POCKET_CHOICES` | no | Set to `0` to stop asking agents for reply suggestions (the buttons under a closing question). |
| `POCKET_AUTO_TITLES` | no | Starting value for **Settings → Conversations → Short titles** (on unless `0`). Titles are made for sessions named only by their first message, with the signed-in Claude CLI (Haiku, about 400 tokens each) or Codex (GPT-6-Luna, about 25k tokens each), on that CLI's own account: your subscription, or an API key if that is how the CLI is signed in. After the first change in Settings, the Settings value wins. |
| `POCKET_TITLE_CLAUDE_MODEL`, `POCKET_TITLE_CODEX_MODEL` | no | Models for generated titles. Defaults `haiku` (the Claude CLI's newest Haiku) and `gpt-6-luna`. |
| `POCKET_LIVE_TITLE_GAP_MS` | no | Minimum time between two title checks on one session (**Settings → Conversations → Keep titles up to date**). Default ten minutes. |
| `POCKET_MEMSTEM_URL` | no | MemStem daemon for searching inside conversations. Default `http://127.0.0.1:7821`; without a healthy MemStem, Pocket searches recent conversations itself. `POCKET_MEMSTEM=0` turns MemStem search off. |
| `CODEX_BIN`, `CODEX_HOME` | no | Path to `codex` and its home directory, if not the defaults. |
| `POCKET_RETRY_BUFFER_MS` | no | Wait after a usage-limit reset before auto-continuing. Default 5 minutes. |
| `POCKET_CLAUDE_MODEL`, `POCKET_CLAUDE_EFFORT` | no | Pocket-only Claude default for turns left on Default, e.g. `claude-opus-5-5[1m]` and `high`. The model must be one the picker offers; otherwise Default is the CLI's own default. It follows its family forward to the newest version. |
| `POCKET_CLAUDE_MODELS` | no | Claude models the picker offers until one is chosen in **Settings → Agents → Models offered in the picker** (the Settings choice wins once saved). Comma-separated catalog ids, e.g. `claude-sonnet-5-5,claude-opus-5-5[1m]`. Default: every model. Models blocked by Claude Code's managed settings (`availableModels`/`deniedModels`) are never offered either way; see [Models in the picker](docs/manual/sessions.md#models-in-the-picker). |
| `POCKET_CLAUDE_MANAGED_DIR` | no | Where to read Claude Code's managed settings from, if not the system directory (`/etc/claude-code`, or `/Library/Application Support/ClaudeCode` on macOS). Used by the tests. |
| `POCKET_CODEX_MODEL`, `POCKET_CODEX_EFFORT` | no | Pocket-only Codex default, e.g. `gpt-6.1-sol` and `medium`. A model with a newer version of its family in Codex's list runs that version. |
| `POCKET_CLAUDE_DISCOVERY` | no | `0` stops the daily check of Anthropic's model list that adds new Claude models to the picker (see [Models in the picker](docs/manual/sessions.md#models-in-the-picker)). Default: on. |
| `POCKET_DEFAULT_CWD` | no | Workspace the New session screen preselects, e.g. your home directory. Default: wherever you last started a session. |
| `POCKET_LOCK_CWD` | no | `1` pins every session to `POCKET_DEFAULT_CWD`: the New session screen shows that folder with nothing to choose, and a start naming another folder is moved there. For installs whose users should never meet a folder. Ignored without a valid `POCKET_DEFAULT_CWD`. |
| `POCKET_IDLE_CLOSE_MS` | no | How long a session's process (Claude Code or Codex) stays up with no turn and no background job, in milliseconds. Default `3600000` (1 hour); `0` keeps processes until Pocket closes them for another reason. |
| `POCKET_SIDE_CHAT` | no | `0` turns side chat off. On by default. |
| `POCKET_SIDE_CHAT_BUDGET_USD` | no | Spending cap for one side chat, in US dollars, passed to Claude Code as `--max-budget-usd`. Default `5`; `0` removes the cap. |
| `POCKET_SIDE_CHAT_IDLE_MS` | no | How long a side chat stays open with no question, in milliseconds. Default `1800000` (30 minutes). |
| `POCKET_SIDE_CHAT_MAX` | no | How many side chats can be open at once across all conversations; the longest-quiet one closes to make room. Default `4`. |
| `POCKET_STALL_MS` | no | A turn with no output, no background job, nothing waiting on you and no CPU use by programs it started for this long is stopped. Milliseconds; default `1800000` (30 minutes); `0` disables the watchdog. A value that is not a number is logged and ignored. |
| `POCKET_MAX_PROCESSES` | no | Soft target for live CLI processes (Claude Code and Codex together) kept at once. Starting one past the cap closes the longest-idle process that has no turn and no background job. Default `8`; `0` means no cap. Active work is never evicted to meet this target, so the count can exceed it. CLI and MCP processes add memory beyond the Pocket daemon. |
| `POCKET_APPROVAL_MODE` | no | Default permissions for new turns: `review` (default) or `full`. |
| `POCKET_TRUSTED_ACTIONS` | no | Read-only actions agents run without an approval card in Review actions (Claude Code; Codex, OpenRouter and Antigravity for commands), until a list is saved in **Settings → Agents → Actions that run without asking** (the Settings list wins once saved, even when empty). One rule per line, or comma-separated: `Bash(command:*)`, `Bash(exact command)`, `mcp__server__tool`, `mcp__server__*`, `WebSearch`, `WebFetch`, e.g. `Bash(acme-lookup:*),mcp__notes__*`. Edit/Write/NotebookEdit cannot be listed; a rule Pocket cannot use is logged and skipped. Default: none, every action asks. Claude only; a convenience, not a security boundary. See [action approvals](docs/action-approvals.md#actions-that-run-without-asking). |
| `POCKET_ALLOW_FULL_ACCESS` | no | Set to `0` to reject Full access in both API and UI. |
| `POCKET_DATA_DIR` | no | Pocket state and runner files; defaults to the checkout. Move only after all session processes are closed. |
| `POCKET_SESSION_ROOT` | no | Override Claude transcript storage for isolated tests; does not relocate Codex. |
| `POCKET_REMINDER_HOOK` | no | A command run when a project reminder (Projects, 1.29) or a dated task (Tasks, 1.36) comes due, with it as JSON on its standard input. A reminder carries `project`, `projectName`, `reminder`, `label`, `dueAt`, `task`, `taskText`, `url`; a task carries `kind: "task"`, `task`, `text`, `dueAt`, `session`, `url`; the day-before notice (1.50, when Settings turns it on) carries the same with `ahead: true`. It runs through the shell, with the same environment as agent turns: Pocket's own secrets are removed (1.37.1). Each one is announced once. Use it for chat or anything else; web push and email happen regardless. |
| `POCKET_SMTP_URL`, `POCKET_SMTP_FROM` | no | Email for due tasks and reminders (1.50): an SMTP address such as `smtps://user:app-password@smtp.gmail.com:465` (or `smtp://…:587` with STARTTLS) and the address to send from (defaults to the URL's user when it is an address). The address to send *to* is set in **Settings → Notifications**, with a test button. Nothing else is emailed. |
| `POCKET_PUBLIC_URL` | no | Pocket's public address (`https://pocket.example.com`), used for links in reminder emails and Inbox Watch alerts, and to make the share addresses `pocket-docs` prints absolute. Without it, Pocket uses the address the owner last signed in from through the tunnel or proxy. |
| `POCKET_DOCUMENTS_DIR` | no | Where Files (1.30; Documents before 1.34) keeps files. Default `<data dir>/documents`. Files placed there appear as private files; removed files wait in its `.trash` for 30 days. |
| `POCKET_SPECIALISTS` | no | Set to `1` to enable [Pocket Agents](docs/manual/agents.md) (named specialists, assignments, schedules, email triggers, webhooks and chaining). |
| `POCKET_SPECIALIST_INSTALL_SLOTS` | no | Install-wide concurrent background slot limit across all Pocket Agents. Default `4`. |
| `POCKET_ACP_ENABLE`, `OPENROUTER_API_KEY` | no | Enable the OpenRouter engine (via OpenCode ACP) with your OpenRouter API key. |
| `POCKET_AGY_ENABLE` | no | Set to `1` to enable the Antigravity engine (`agy` CLI on your Google AI plan) and include it in [Updates](docs/manual/settings.md#help--updates). |
| `POCKET_SKILLS` | no | `0` stops Pocket installing its `pocket-*` agent skills (`pocket-projects`, `pocket-files`, `pocket-tasks`, `pocket-vault`, `pocket-inbox`, `pocket-coord`, `pocket-checkback`, `pocket-jobs`, `pocket-agents`, `pocket-chrome`, plus `pocket-google` which is always on) into `~/.claude/skills` (or `$CLAUDE_CONFIG_DIR/skills`) and `$CODEX_HOME/skills`. Only folders carrying Pocket's `.pocket-managed` marker are touched. On by default while the matching feature is on. |
| `POCKET_VAULT_KEY` | no | The Vault's encryption key (1.39). Since 1.44 you don't set it: switching the Vault on creates it, saves it to this install's `.env` (mode `0600`) and shows a recovery key to keep; **Rotate key** and **Restore key** in Settings write it there too. Set it by hand (`openssl rand -base64 32`) only when there is no `.env` to write (`POCKET_ENV_FILE` empty). Pocket reads it at start and removes it, and `POCKET_VAULT_KEY_PREVIOUS` (present only for the moment of a rotation), from its environment, so no agent or other process it starts sees them. Keep the recovery key apart from your data backups: without it `vault.enc` cannot be opened. |
| `POCKET_CHROME`, `POCKET_PDFTOPPM`, `POCKET_CONVERT` | no | The tools that make the library's preview pictures (1.32): a Chrome or Chromium binary for HTML reports (and images when ImageMagick is absent), `pdftoppm` from poppler for PDFs, ImageMagick's `convert` for images. Found automatically in the usual places and on `PATH`; set one to a path to choose it, or to an empty value to turn it off. Pictures are cached in `<documents dir>/.thumbs`. A kind without a tool shows its name on the card instead. |
| `POCKET_TZ` | no | The owner's time zone until their browser reports one, e.g. `America/New_York`. Default: the server's zone. Times Pocket shows (reminder emails, the usage-limit notice, the commands' listings) and `pocket-board`/`pocket-tasks` times given without an offset use the zone the owner's browser reports, then this, then the server's. |
| `POCKET_URL` | no | Base address the `pocket-board`, `pocket-docs`, `pocket-tasks`, `pocket-vault`, `pocket-inbox`, `pocket-coord`, `pocket-start` and `pocket-notify` commands and the browser relay use to reach the server. Default: the address the daemon writes to `<data dir>/cli-url`, then `PORT` from this checkout's `.env`, then an inherited `PORT`. |
| `POCKET_VAULT_FILL_WAIT` | no | Seconds the browser relay (`scripts/pocket-mcp-proxy.mjs`) waits for your answer to a fill request before telling the agent to try again. Default `90`. |
| `POCKET_VAULT_FILL_TOOLS` | no | The tools the browser relay may type a Vault value into, comma-separated (1.73.5). Default `browser_type,browser_fill_form,type,fill`; a call to any other tool that names a placeholder is refused. |
| `POCKET_VAULT_PICTURE_TOOLS` | no | More tools the browser relay refuses once a Vault value has been typed, comma-separated (1.124.2), added to `browser_take_screenshot`, `browser_pdf_save` and `screenshot`, which are always refused then: the browser tool saves each picture to a file the agent could open. Since 1.124.5 the tools that capture the page another way are refused then too: `browser_run_code_unsafe`, video, tracing and `browser_annotate`. |
| `POCKET_VAULT_PICTURE_WAIT` | no | Seconds a Vault fill waits for a screenshot (or a call that saves to a file) sent before it to answer (1.124.4). Default `30`; if one is still running then, the fill is refused and nothing is typed. |
| `POCKET_INTAKE_ORG` | no | Your organisation's name on the Vault intake page (1.110), the one-time page where someone outside types a credential for you. Without it the page says "the team that sent you this link". |
| `POCKET_INTAKE_ACCENT` | no | The intake page's button and focus colour, `#rrggbb`. Pocket picks dark or white button text for contrast and darkens the colour where it is used as text. Default a quiet clay. |
| `POCKET_INTAKE_LOGO` | no | Path to a PNG, JPEG or WebP logo for a light background, up to 512 KB, shown above the intake page's card. |
| `POCKET_INBOX_RUNNER` | no | `0` stops Pocket running Inbox Watch itself (a watcher installed by hand keeps working). See [Inbox Watch](docs/manual/inbox-watch.md). |
| `POCKET_PIPE_DIR` | no | Folder for the persistent processes' named pipes. Default: a folder named after a hash of the data directory; each daemon needs its own. See [operations](docs/operations.md). |
| `POCKET_REMINDER_CHECK_MS` | no | How often due reminders and tasks are checked. Default 60000 (one minute); mainly for tests. |
| `POCKET_VOICE_COMMAND` | no | A JSON array that replaces the command starting the voice engine. For tests and custom engines. |
| `POCKET_FRAME_ANCESTORS` | no | Origins allowed to embed Pocket Code in a frame (for example an internal dashboard), space-separated. Default: only Pocket's own origin. |
| `POCKET_VOICE` | no | Set to `off` to disable voice mode even when it is installed. |
| `POCKET_OPENAI_VOICE` | no | Set to `off` to disable OpenAI voice while keeping local voice. |
| `POCKET_VOICE_HOME` | no | Where `scripts/voice-setup.sh` installed the voice engine. Default `~/.local/share/pocket-code/voice`. |
| `POCKET_VOICE_IDLE_MS` | no | How long the voice engine stays loaded after its last use, in milliseconds. Default `900000` (15 minutes). |
| `POCKET_ENV_FILE` | no | Read settings from this file instead of `.env` next to the server; empty means read none (the test suite sets it). |

Turns use your global CLI settings (`~/.claude/settings.json`, Codex config), such as
the default model, effort and hooks, unless you override them per turn in the composer.
The `POCKET_*_MODEL`/`_EFFORT` variables change the default for Pocket turns only; your
terminal and editor sessions keep the CLI settings. Hooks and instructions still apply.

## Security and approvals

Pocket Code runs as your server's OS user. **Anyone who can sign in can authorize
commands with that user's access.** Review actions is the default, while an operator
can enable or disallow Full access. These modes are execution controls, not employee
accounts or an isolation boundary. Changing the mode affects subsequent turns;
steering does not change permissions on an already-running turn.

The app binds to loopback, uses a signed secure cookie, login rate limiting and **Sign out
everywhere**, and sends a same-origin Content Security Policy. A reverse proxy in front must send
`X-Forwarded-For` (see [docs/install.md](docs/install.md)), or every caller looks local. Allow embedding origins explicitly with
`POCKET_FRAME_ANCESTORS`. Keep `.env`, private state and transcripts out of version control.
Use an additional identity layer in front when appropriate for your installation.
Read the [security model](SECURITY.md) and [approval/recovery behavior](docs/action-approvals.md).

## Operating and upgrading

Use the ecosystem file when starting or restarting PM2. Its `treekill: false` setting
preserves detached session processes so the new daemon can reattach. The PM2 process
is still called `pocket-claude` for compatibility with existing installations.

Upgrade to a reviewed release, preserve configuration and runtime state, install the
lockfile's dependencies, restart from the ecosystem file, then verify the server and
browser build. Do not restore an old state snapshot over newer queues or receipts.
Before moving data, uninstalling, or downgrading below 1.7, close **all session processes**,
including idle Codex app-servers. The [operations guide](docs/operations.md) gives the
state inventory, health checks, upgrade steps and rollback requirements.

## Voice mode (beta)

The optional **OpenAI voice** mode uses GPT-Live 1.2 through Codex signed in with ChatGPT. Turn it on in Settings → Voice, then tap the waveform beside Send. OpenAI receives live audio and text for spoken replies. Choose **Start hands-free** to send each request automatically and hear the answer, or **Review each message** to check first. Your selected agent uses the same history, tools, skills and permissions as a typed message. Nearby voices can also send requests. See [Voice](docs/manual/voice.md) for subscription requirements, privacy and confirmation rules.

**Local voice** uses the mic and headset in the composer.
It lets you speak to a session and hear its reply read aloud, as briefly or fully as you choose.
Speech-to-text ([faster-whisper](https://github.com/SYSTRAN/faster-whisper), `small.en`) and
text-to-speech ([Kokoro](https://github.com/thewh1teagle/kokoro-onnx)) run in a local process on
the Pocket server. No audio or text goes to a speech service, and there are no per-use fees.

```bash
bash scripts/voice-setup.sh   # Python 3 venv + models, about 1.5 GB; then restart Pocket Code
```

The engine starts the first time someone uses the mic (a few seconds) and stops after 15 idle
minutes. While loaded it uses about 1 GB of RAM and a few CPU cores per request; no GPU is needed.
On a 16-vCPU server a spoken command took about 1 second to transcribe, and the first sentence of
a reply was ready in under a second. Without the install, the mic button stays hidden.

- **Tap** the mic and speak; it sends when you pause. **Hold** it for push-to-talk. The mic sends one
  message and does not listen again.
- **Hands-free:** tap the headset beside the mic. Each reply is read aloud and the mic listens for your
  answer (up to 2 minutes by default) until you tap the headset again, tap Cancel or stay quiet. It is
  never on unless you start it, and it hides while you have a typed draft. Each instruction is read back
  and sent only after you say "send it" or tap Send.
- Short commands are answered without the agent: *what's it doing*, *stop*, *read it*,
  *read it all*, *what's waiting on me*, *be quiet*, and *mute* or *unmute* the voice. Anything else is
  sent as a normal message.
- Settings → Voice (beta): speak replies, spoken reply length (Brief: one sentence; Normal: about two;
  Detailed: the whole reply without code, tables or links), review before sending, how long hands-free
  waits for your reply, voice and names to recognize. Approvals still need a tap.
- **Spoken alerts.** Settings → Voice (beta) → Announce conversations says when any conversation finishes ("The
  inventory conversation finished", optionally with a one-line summary) or needs your approval or answer,
  in place of the chime, while Pocket is open. Muted sessions stay quiet; push covers a closed app.
  Announcements never turn the microphone on, even during a hands-free conversation.

Browsers allow the microphone only over HTTPS. An embedding page must grant the frame
`allow="microphone"`. Details: [Voice](docs/manual/voice.md) and
[operations](docs/operations.md#voice-engine).

## Optional MemStem integration

Agent turns use the CLI's configured instructions, skills, hooks and MCP servers.
If you already use [MemStem](https://github.com/Memstem/memstem), its shared memory is
available through those agents just as it is from the terminal or editor. Pocket Code
does not require MemStem and does not configure it for you.

To use Claude or ChatGPT voice chats with your own Pocket sessions, see the
[optional Pocket Voice Bridge](integrations/voice-bridge/README.md).

## Development

```bash
npm ci
npm run check:release
npm test
PUPPETEER_EXECUTABLE_PATH=/path/to/chrome npm run test:browser
python3 inbox-watch/tests/test_schedule.py   # Inbox Watch's watcher (no mailbox or model needed)
python3 inbox-watch/tests/test_connector.py
```

Tests use temporary stores, fake provider CLIs and synthetic browser sessions. They
require no model credentials. The browser suite covers responsive layouts, delivery
recovery, questions/approvals, split panes, keyboard behavior and axe accessibility
checks. Physical-device input, real screen readers and OS push delivery still need
manual validation.

[CONTRIBUTING.md](CONTRIBUTING.md) explains local development, CI, screenshot capture,
version consistency and release gates. Historical implementation plans are references;
the workspace and operations guides describe current behavior.

## Bugs and feature requests

Pocket Code is developed in the open. Report bugs and ask for features in
[GitHub Issues](https://github.com/bbesner/pocket-code/issues); the issue forms ask for
the details that make a report actionable. **Settings → Help & updates → Bugs & feature requests** in the
app opens the same forms with your version and build already filled in.

Security problems go through **Security → Report a vulnerability** on the repository, not
a public issue. See [SECURITY.md](SECURITY.md).

## License

Pocket Code is MIT licensed. See [LICENSE](LICENSE). It is an independent project,
unaffiliated with Anthropic or OpenAI. Claude and Claude Code are trademarks of
Anthropic; Codex is a trademark of OpenAI.
