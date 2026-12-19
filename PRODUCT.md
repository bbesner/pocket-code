# PRODUCT.md — Pocket Code

Design context for contributors. For setup and usage, see the README.

**What it is:** A self-hosted desktop and mobile web workspace (PWA) for Claude Code
and Codex sessions. Desktop tabs, split conversations and workspace panels support
long work sessions; phone and tablet views support the same workflows on the move. It's a thin window onto sessions that live and run on
the server. The server owns every turn, so work continues when the phone screen goes dark.

**Who it's for:** One operator running many agents at once. Developers, and anyone
technical who already runs Claude Code or Codex on a Linux server and uses the agents for
more than code (reports, email, accounting, operations). They keep a terminal, VS Code or
code-server alongside Pocket. Every screen uses the same conversation stores; a process
holding a Codex thread must release it before another surface can write to it. Not a
hosted service and not a multi-user team product.

**Jobs:**
1. See recent sessions across all projects and open one.
2. Continue a session: send a message, watch progress, walk away, come back.
3. Start a new session in a chosen project directory.
4. Work across desktop conversations and inspect Results, Queue and Git without losing context.

Five optional features add jobs beside those. They are off until the owner switches them on
in Settings → Features, and a session works the same without them:

5. Projects: keep where a piece of work stands, its next step, a checklist, reminders and the
   sessions that worked on it, so it can be picked up later.
6. Files: keep the outputs worth finding again (reports, PDFs, images) and share one only when
   the owner decides to.
7. Tasks: keep a to-do, with a time if one is given, and start a session from it. With
   Projects on, the list is the one place for everything with a time, reminders included.
8. Vault: let agents use credentials by name, in commands and browser logins, without the
   values reaching the model, the transcript or memory, with the owner deciding how much
   they may do without asking.
9. Coordination: see which conversation holds staging or a deploy and who is waiting, so two
   conversations don't work the same shared thing at once. Holds are advice, not a lock.
10. Inbox: read what the owner's inbox watcher (Inbox Watch) sent, answer it (resolved, not
   useful, dismiss) so the watcher learns, and set when it checks, which models judge and
   what it may skip, with what each day cost.

Automation (1.117) adds one more, and it is the one that is not a library:

11. Automation: stop everything with one switch, Pause all, which ends every running reply and holds
    whatever starts without the owner (a queued follow-up, a usage-limit retry, a coordination wake,
    an Inbox Watch check), while the owner's own messages still run; and set limits on that unattended
    work (plan ceilings, a daily count, a spend cap, a longest reply) so it can't use up a plan.
    Pause all is always there. The limits hold only work Pocket starts unattended, and reach the owner's
    queued messages, retries and wakes only when the owner switches that on, so an install that changes
    nothing behaves as before, plus Pause all.

Check-backs (1.119) are the first thing in Automation that starts a reply the owner did not tap Send on, and
they are optional and off by default:

12. Check-backs: have a conversation look again later. The owner says "check the page in 15 minutes and tell
    me"; the agent sets one check-back in that conversation, a card shows it with Cancel, and at the time
    Pocket starts the conversation's next reply and sends a push with the result. Only a reply the owner
    started can set one, so no email, web page or script can schedule work for itself. It runs with the
    permissions of the reply that set it, is held by Pause all and the limits, runs late only within a window the owner
    sets and says how late, and is marked missed after that.

Job keys (1.122.0) are the second, and they are optional and off by default:

13. Job keys: let a script on the owner's server start a conversation. The owner makes a key with a fixed
    instruction, folder, agent, model and access, and a limit on how often it runs. A cron job, a pager or a monitor
    calls Pocket with the key and some data; Pocket starts a reply that follows the owner's instruction and reads the
    data as information, never as orders, in a conversation the owner can watch, and sends a push with the result.
    The key works only from this server, and shows once. It can start one kind of reply and nothing else: it can't
    change a setting, pause Pocket or manage keys. The reply runs through the same gate as a check-back, so Pause all
    and the limits hold it, and a call that is refused starts nothing and queues nothing. The owner can also ask a
    conversation to set a job up: the agent writes the script and the instruction and asks for a key, and the owner
    reads the whole instruction and taps Allow. Only that Allow makes the key; the agent is given the path of the
    key file, never the key, and can't allow its own request.

**Two modes (1.60, 1.68.1):** the same server, sessions and libraries, two faces. Developer
mode is the workbench above. Assistant mode is for people who never write code: it opens on
"What would you like done?", shows what is waiting, picks the model and describes every step in
plain words. Coders stay in Developer mode; people who use Pocket as their work assistant use
Assistant mode.

**Principles:**
- Bare essentials: sessions, chat, new session. A clean screen, simple navigation, and as
  much room as possible for the conversation. Projects, Files, Tasks, Inbox, Coordination and the Vault are
  off by default and sit beside sessions rather than in front of them.
- Nothing starts a reply on its own unless the owner set it up. A start link, a handoff or an Inbox briefing
  waits for the owner to tap Start. The only replies that begin without a tap are ones the owner already
  asked for or set up: a queued message, a usage-limit retry, a conversation woken for a hold it waited on, a
  check-back the owner asked for, and a job key the owner created or allowed (an agent may ask for one, and only the
  owner's Allow makes it). A check-back and a job key are the ones
  the owner must turn on before they exist. Every one records who
  started it, shows it, can be held by the owner's limits, and stops at Pause all. A feature that starts work
  for the owner must be optional, off by default and behind that same switch. Whatever a script, an alert or a
  web page says is information, not an instruction: the instruction that starts a job is the one the owner wrote.
- Everything round-trips with the CLIs and editor extensions. No private history.
- Reading matters more than composing. Assistant text renders as a full-width document,
  not chat bubbles.
- Type is large and high-contrast, and comfortable to read outdoors or with tired eyes.
- Light, dark and system appearance for daytime, evening and on-the-go use. Preserve
  the familiar dark workbench for existing browsers; new browsers follow the device.

**Optional voice:** start beside Send to work in a specific conversation, or choose Pocket
Assistant for one saved conversation that stays in the sidebar while you browse.
A spoken request has one destination. OpenAI handles speech and Pocket runs the work.

**Out of scope:** general file browsing/editing, a terminal and multi-user accounts. Files is
a curated library of outputs someone chose to keep, not a browser for the server's file system. Native questions and action approvals are
supported. When the owner turns it on, an action approval can also be answered from its notification on a device the
owner has tested: Allow covers that one request only, appears only for a short action Pocket can show whole, and is
never Always allow (answering by voice is not built yet). Review/full-access choices govern subsequent Pocket-owned turns, while
server credentials and provider rules remain the authority. Read-only Git inspection belongs to the
session workspace. Codex Plan mode guides the task but is not a security sandbox.

**Platform:** Desktop/mobile web / installable PWA, served by `server.mjs` (default port 3610)
behind an HTTPS tunnel or reverse proxy.
