<!-- manual
checked: 1.184.1
sources: cold-handoff.mjs, scripts/pocket-history.mjs, checkbacks.mjs, choices.mjs, project-mode.mjs, public/projects.js, starts.mjs, results.mjs, queue.mjs, sidechat.mjs, public/sidechat.js, subagents.mjs, workspace.mjs, worktrees.mjs, public/secret-detect.js, public/format.js, public/links.js, voice-agents.mjs, public/voice-agent.js
-->
# Working in a conversation

A conversation is one Claude Code, Codex, OpenRouter or Antigravity session opened in Pocket Code: the replies, the message box under them, and the
panels around them for results, changed files, Git, the follow-up queue, side chats and subagents. This page covers
everything you do inside one conversation, from sending a message to steering a reply that is still running. It is always
on. Starting, finding and organizing conversations is in [Conversations (sessions)](sessions.md); questions from the
agent and approval cards have their own page, [Questions and approvals](approvals.md).

**Conversation options → Message a conversation** opens [notes shared with other conversations](conversation-notes.md).

## Use it

### Send a message

Type in the message box at the bottom and press the send button.

- On a window at least 900px wide, **Enter** sends and **Shift+Enter** starts a new line. On narrower screens and phones
  Enter adds a line and only the send button sends.
- Your draft is saved on this browser as you type, per conversation, so it survives a reload, a closed tab or a phone that
  killed the app in the background. Drafts are not shared with your other devices.
- A conversation open in two windows of the same browser (the main window and a pane, or two tabs) has one draft: what
  you type in one shows in the other. While one window is sending, the other says **Sending from another window…**.
- A reply started somewhere else (another device, a job key, a check-back) shows on a page that already has the
  conversation open, with **Working** and **Stop**, within a few seconds.
- The chips above the box set the next reply: the model and effort on one chip (*Model · Effort*, which opens **Model and
  effort**; on New conversation it also holds the agent), permissions (**Review actions** or **Full access**,
  see [Questions and approvals](approvals.md#choose-review-actions-or-full-access)) and, on Codex, OpenRouter and Antigravity, **Work normally**
  or **Plan first**. These choices are remembered per conversation on this browser. See
  [Choose agent, model, effort, permissions and mode](sessions.md#choose-agent-model-effort-permissions-and-mode).
- When delivery cannot be confirmed (the network dropped mid-send), the message stays on the device and the box shows
  **Retry same message**, **Review conversation** and **Discard message** (which deletes the unsent message). Retry resends with the same request id, so the
  server does not start a second reply for a message it already received. A message the server refused, or could not
  start at all (a full disk, a folder that is gone), reads **Not sent:** with the server's reason and shows **Edit
  message** instead of Review conversation.
- When the last reply failed, the end of the conversation says so and offers **Send again** (the same text as a new reply)
  and **Edit message** (puts it back in the box). This notice comes from the server, so every device shows it.

### Attach files and screenshots

- The paperclip opens **Attach a file or screenshot**: **Choose files** (from the device), **Paste screenshot** (an image on
  the clipboard), **A page from Chrome** (when [Connected browsers](browser-bridge.md) has a connected browser online)
  and, when the Vault is on, **Store in the Vault**.
- Pasting an image straight into the message box attaches it too. Reading the clipboard depends on the browser; when it is
  refused, Pocket says so and you can choose a file instead.
- Each file can be up to 30 MB. Up to 10 attachments go with one message.
- Wait for **Uploading … files** to finish before sending; Pocket will not send while an upload is in flight. An upload
  stays with the conversation it started in, even if you switch conversations meanwhile.
- Attachments go with a new message only. While the agent is working, attach after the reply finishes.
- With [Connected browsers](browser-bridge.md#attach-this-page) on, **Attach** or **Screenshot only** in Pocket for
  Chrome (or **Alt+Shift+S** / right-click → **Pocket → Attach screenshot**) attaches the web page you are on to the
  conversation you used last, or one you pick from the popup. The files appear here, unsent, with a line saying which
  browser and page they came from. The globe button beside the paperclip (and in the Working row while a reply runs)
  opens the **Chrome** sheet to attach a tab or give this conversation control of one tab, all of Chrome or an agent
  browser; while it has control, a **Controlling …** strip above the box shows **Activity** and **Take back control**.

Uploaded files are saved on the server under `~/pocket-uploads/<year-month>/` (in the home directory of the user Pocket
runs as). The agent receives the message with a list of the attached file paths and reads them as needed. Attachment
references survive a reload on the same browser.

### Use slash commands and skills

Type `/` at the start of the message box to open the list of commands, on New conversation as well as in a conversation.
Keep typing to narrow it: names are matched first, and descriptions only when no name matches. The best match is
selected. On a computer, use the up and down arrows, then Enter or Tab to pick and Escape to close; on a phone, tap one.

The list has three groups:

- **Claude Code** (Claude conversations): the CLI's own commands that work through Pocket. Pocket offers only the
  ones your Claude Code lists, so one it does not have is left out.

  | Command | What it does |
  |---------|--------------|
  | `/compact [focus]` | Summarizes the conversation so far to free up context; add what to keep in focus, or send it as is |
  | `/context` | Shows what is filling the context window |
  | `/recap` | Sums up where the conversation stands |
  | `/init` | Writes a `CLAUDE.md` that describes the project |
  | `/code-review [level]` | Reviews the current changes for bugs |
  | `/security-review` | Checks the pending changes for security problems |
  | `/simplify` | Cleans up the code that was just changed |
  | `/mcp` | Shows which MCP servers are connected |

- **Codex** (Codex conversations, since 1.87): Codex's counterparts, run as Codex's own turns.

  | Command | What it does |
  |---------|--------------|
  | `/compact` | Compacts the conversation so far to free up context |
  | `/review [base branch]` | Reviews the uncommitted changes, or the branch against a base branch (`/review commit <sha>` for one commit); the findings are the reply |
  | `/recap` | Sums up where the conversation stands |
  | `/context` | Shows what is filling the context window |

- **OpenRouter** conversations list OpenCode's own commands and skills.
- **Antigravity** conversations list the Antigravity CLI's own commands.

- **Pocket**: actions Pocket runs itself. Nothing is sent to the agent.

  | Command | What it does |
  |---------|--------------|
  | `/btw` | Opens the [side chat](#ask-a-side-question-side-chat); type your question after it |
  | `/branch` | Opens [Branch](#branch-into-a-new-conversation) |
  | `/handoff` | Asks the agent for a [handoff](#hand-off-to-a-fresh-conversation) |
  | `/new` | Starts a new conversation in this conversation's folder |
  | `/model`, `/effort` | Open the **Model and effort** panel, the same as the chip; `/effort` puts focus on the effort choices |
  | `/usage` | Opens Plan usage |

- **Skills**: for Claude, the skills and commands in `~/.claude/skills` and `~/.claude/commands`, the conversation
  folder's own `.claude/skills` and `.claude/commands`, and plugin skills (`plugin:skill`). A skill whose `SKILL.md` says
  `user-invocable: false` is left out. For Codex, the skills Codex reports for the conversation's folder.

In a conversation, a command that needs nothing more (`/context`, `/recap`, `/init`, …) is sent as soon as you pick it.
The others are typed into the box with a space after them, ready for the rest of the message. A Codex skill is typed as
its skill line, such as `Use the $name skill at <path>.` While a reply is running, only `/btw`, `/branch`, `/new` and
`/usage` are offered. On New conversation, only what works without a conversation is offered, and picking one types it in.

Any `/command` you type in full is sent to the agent as typed, so every command and skill of the CLI works as it does in
a terminal, listed or not. A command's answer, such as the `/context` table, shows as the reply and stays after a reload.

On the **New conversation** screen, the spark button **Choose a skill** also opens a searchable list of the skills and
puts the chosen one at the top of your first message.

### Pick a suggested reply

When an agent recommends a next action or needs you to decide something, the question comes as a card under the reply,
on the same amber colour as **Needs your answer**, never only in the reply's text. A fully answered standalone question
can show **Complete**. If work is waiting and you have nothing to decide, the agent reports what is pending.

- **One decision:** the card holds the answers as buttons. Tapping one sends that text as your next message, exactly as
  if you had typed it. To answer in your own words, type in the message box: it takes over from the buttons.
- **Several questions:** the card lists them, for example **3 questions for you**, with **Answer the questions**. That
  opens a form with each question, its answers, the agent's recommended answer already chosen, and a box under each
  for your own answer (typing there replaces the choice). Every question needs an answer, then **Send answers** sends
  them as one message: each question followed by your answer.
- **A question only you can answer in words** (a name, an amount, an address): the card has its own **Your answer** box
  and **Send**.
- When the agent has a clear recommendation, that button is filled and tagged **Recommended**. The tag is not part of what
  is sent.
- The buttons show only under the latest reply, once it has finished, while the message box is empty. Typing hides
  them; the X dismisses them for that reply on this browser.
- **How did we get here?** is on every one of these cards once a conversation has some length (a second message of
  yours, or three steps of work). Tap it when you have lost the thread: a **How we got here** recap opens above the
  card with a few lines on what you asked for and what happened since, **Why it is asking**, and **What each option
  does** (or **Why each question matters**). The card and its buttons stay as they are, so you answer as usual.
  **Hide** or a second tap closes the recap; it is written once and reopens without another wait. The recap stays
  while you type your own answer. The model that writes titles and catch-up summaries writes it (**Settings →
  Conversations → Model for titles and summaries**), from the conversation as it stands. Nothing is sent to the
  agent and nothing is added to the conversation, and it works with **Catch-up summary** switched off. It is a
  summary: read the messages for the details.
- Opening a final decision leaves it in **Attention** until you answer, press **Dismiss decision**, or close it with
  the X on its row in the list (see [Conversations](sessions.md#find-a-conversation)). Dismissal applies across devices.
- A conversation waiting on your answer opens at its end, where the buttons are, even if you were reading higher up
  last time. The action card stays under the reply as you scroll through earlier messages.
- Questions an agent asks while it is still working use the question form instead (see
  [Questions and approvals](approvals.md#answer-a-question)).

### See a check-back (the check-back card)

With **Check-backs** on ([Automation](automation.md#check-backs)), when you ask an agent to look again later ("check the page in 15 minutes") it sets a check-back and a small card appears under the reply that set it, one line (two on a narrow phone): *Will check back at 2:30 PM*, with **Cancel**. The card changes in place, with no reload, as the check-back moves on: *Checking back now*, then *Checked back 2:30 PM*, or *Missed: …* or *Cancelled*. While something holds it the card says what, after the time: *· held while Pocket is paused*, *· waiting for the conversation to finish*, *· waiting for a usage limit to reset*, *· held by a plan ceiling* or *· held by the daily limit*. Times are in your device's time zone; hover for the full date. Several check-backs set by one reply sit together under it, oldest first. The reply the check-back starts is a new reply in the same conversation, labelled **Started by a check-back**, and you get a push with its first line. **Cancel** on the card cancels a waiting or held check-back (*Check-back cancelled.*); one that is already running can be stopped as any reply is, with **Stop**, and the card then reads *Checked back 2:30 PM · stopped*.

### A conversation a job started

With **Job keys** on ([Automation](automation.md#job-keys)), a script on the server can start a reply with a job key you made. The conversation is titled with the job's name (*Disk check*), sits under **Automated** in the list, and says **Started by job disk-check** under its header and on its row. Its first message is your instruction followed by the script's data, fenced and labelled as information ([What the reply receives](automation.md#what-the-reply-receives)). Open it like any other conversation: watch, answer an approval, steer or send a message of your own. Your next message clears the label. Under **Ask first**, an action that isn't on your list waits for you, and the conversation reads **Needs approval**. A push, titled with the job's name, tells you when the run ends.

### A conversation asks for a job key

With **Job keys** on, you can ask a conversation to set up something that runs by itself. It writes the script and the instruction, then asks Pocket for a job key. Nothing exists yet. While the request waits for you, the conversation shows a line, *Waiting for you: job key disk-check*, that opens the request in **Settings → Features → Job keys**, where you read the whole instruction and tap **Allow**, **Edit first** or **Deny** ([Let a conversation set one up](automation.md#let-a-conversation-set-one-up)). The conversation doesn't wake by itself when you answer: tell it you did, and it gets the path of the key file, never the key. Only a reply to a message you sent can ask.

### A conversation a voice assistant started

On a server where it is switched on ([Operations](../operations.md#voice-assistant-conversations-and-complete-output)), a conversation that an enrolled voice assistant starts for you is its own agent conversation. You tell the assistant what to start, with which model and effort, and it starts it. Nothing waits for an approval in Pocket.

The conversation is marked **Agent · Dot** in the list and on Home, the way a Pocket agent's conversation is. Open it and a strip above the message box says **Agent · Dot · started this and can keep working here**, with **Take back**. The strip is there on every device, whether the conversation is idle, waiting or working. The name is the one you gave the assistant in [Settings](settings.md#agents).

While the conversation is the assistant's, the assistant can send the next message there and answer a waiting question. You can work in it too: your own messages, answers and **Stop** do what they always do, and the conversation stays the assistant's.

**Take back** makes it yours, in one tap. The mark and the strip go away, Pocket confirms *This conversation is yours again. Dot can only read it now*, and from then on the assistant can read the conversation but cannot send a message or an answer there. Anything it had waiting to start (a queued message, a retry after a usage limit) never starts. A reply it had already started keeps running and stays visible; **Stop** stops it as usual. Unless you have switched on [taking over](#let-a-voice-assistant-take-over-a-conversation), that is for good: a conversation cannot be given back, so ask the assistant to start a new one instead.

Every other conversation is read-only to a voice assistant: one you started, one another assistant started, and one you took back. It can check on them and read them, and it cannot steer them. A conversation an assistant started before this was switched on counts as yours.

A reply the assistant starts is unattended work ([Automation](automation.md#who-started-a-reply)). **Pause all** stops it and holds new ones until you resume, without taking the conversation back. Command, Vault and sharing approvals in the conversation stay yours.

### Let a voice assistant take over a conversation

You often start a conversation yourself and later want your voice assistant to carry on in it, while you are on the phone and nowhere near Pocket. Switch on **Take over my conversations when I ask** once, in [Settings → Agents → Voice assistants](settings.md#agents). It is off to begin with.

With it on, you ask the assistant by voice to carry on in a conversation, and its first message there, or its first answer to a question the conversation is waiting on, makes the conversation the assistant's. There is no step in Pocket. From that moment the conversation is marked **Agent · Dot** in the list and on Home, and its strip says **Agent · Dot · took this over and can keep working here**, with **Take back**. Everything in the section above then holds: the assistant can keep working there, its replies are unattended work, and you can work in it too.

**Take back** ends it at once, as above. With this switch on it is no longer for good: Pocket confirms *This conversation is yours again. Dot only reads it, unless you ask it to take over again*, and the next time you ask, the assistant's next message takes the conversation over again and the mark comes back. For two minutes after Take back nothing can take the conversation over, so a message the assistant had already sent when you tapped does not undo your tap. What the assistant left waiting before you took it back (a queued message, a retry) still never starts.

What it cannot take over:

- A conversation another voice assistant holds now. One assistant at a time: take it back first.
- A conversation a Pocket agent runs.
- A conversation outside the folders voice may use, and one whose reply is running (it can answer that reply's question, and it can send a message once the reply has ended).

Two things worth knowing before you switch it on:

- **Pocket cannot hear what you asked.** The assistant decides that you asked it to take a conversation over. That is why the switch is yours and why the mark and **Take back** appear every time. A message that Pocket refuses (Pocket is paused, the daily limit is reached) takes nothing over.
- **Your browser and your computer stay yours.** A reply the assistant starts cannot use Chrome or Jarvis control that the conversation holds, as before. When a reply *you* started is waiting on a question in a conversation that holds either, the assistant cannot answer it: answer it in Pocket.

### Close a finished conversation (the Complete card)

When an agent has finished everything you asked for in the conversation and has nothing more to recommend, its reply
ends with a **Complete** card instead of reply buttons: a green card with a tick, **Complete**, the outcome in one line
and a green **Close conversation** button, so you do not have to read the reply to know where things stand.

- Tapping the card closes the conversation. It leaves **Attention** on all your devices, its tab or pane closes, and its
  server process is released. On a computer **New conversation** opens (or the conversation beside it becomes the main
  one); on a phone you return to the list.
- Nothing is sent to the agent and nothing is deleted. The conversation stays under **Recent**, and sending a message
  reopens it.
- **Undo** shows for ten seconds and reopens the conversation.
- You do not have to tap it. Reading the reply and leaving the conversation open works as before.
- The card shows only under the latest reply, once it has finished, while the message box is empty. It is not shown
  while background jobs are still running or a question is waiting, and never together with reply buttons.
- In the conversation list the row reads **Complete** with the same line, and the X on that row closes it without
  opening it, in two taps (see [Conversations](sessions.md#find-a-conversation)).
- When mail has arrived on the Inbox entry this conversation was started from, a news card takes the Complete card's
  place until you bring the mail in, start a new conversation for it or choose **Not now** (see
  [Inbox Watch](inbox-watch.md#what-goes-on-the-list)). The conversation reads **New mail**, not Complete, while it does. The
  suggestion to hand off a large conversation waits behind that card too.

The card is the agent's own statement that the work is done. Pocket drops it when the reply also offers choices or ends
with a question, but it cannot check the work itself.

### Read a reply

Replies render as GitHub-flavoured Markdown: headings, lists, tables, quotes, code and task checklists.

- Raw HTML in a reply is shown as text, never run.
- A link in a reply can point inside this Pocket with a full address or a short one such as `#/tasks` or
  `/#/tasks`. Both forms work in old and new replies. Opening a private file this way keeps it private.
  Files, conversations, Tasks, Inbox and Vault follow **Settings → Features → Files → Open files and links**.
  Projects follow the separate setting under **Projects**. On a phone, a link set to open beside the conversation
  opens in the current view.
- Links to outside websites (`http` or `https`) open in a new browser tab. A served file shows in a
  link view with **Open in browser** and **Copy link**. A Vault intake link (`/intake/…`) and a share link (`/share/…`) open in a new browser tab,
  because their pages refuse to be shown inside another page; for a share link that is also what the person you send
  it to sees. A public link to one of your files (`/files/…`) opens the file in Files. Other links, and a website link with a user name or password in
  it, show as plain text.
- A local image path on its own line (under the home directory, `.png`, `.jpg`, `.gif` or `.webp`) shows the image.
- Each code block has a **Copy code** button, and each reply a **Copy message** button that copies the prose and code
  without the tool steps.
- Runs of tool calls fold behind one line with the count and the latest step. **Settings → Conversations → Collapse steps**
  keeps them folded; **Describe steps in plain words** shows "Saved Proposal.pdf" instead of the raw tool name. Both are
  per browser.
- **Settings → Conversations → Show message times** shows a time on each message and a divider for each day.

### See the cost of a reply

When a Claude reply finishes while the conversation is open, a small line under it shows that reply's cost, how long it
took, and either how much of the context came from the prompt cache ("97% cached") or "cold start". Codex replies show the
time and cache only, since Codex is paid by subscription. The line is not saved in the transcript, so it is gone after a
reload. The push notification for a finished reply says **Ready** followed by the same cost and time. Assistant mode hides
the line and leaves only **Ready** in the notification.

### Try harder (Assistant mode)

In Assistant mode, a **Try harder** button sits under the latest finished Claude reply. It sends "Please take another,
more careful pass at that. Check your work before you answer." on Opus when the picker offers it (otherwise the strongest
offered model) at high effort, and the conversation keeps that model and effort for later replies. Codex conversations
do not show it.

### Open results and files from a reply

**Results** in the conversation header lists the links and report files mentioned in this conversation's replies, newest
first. Search it with **Find a result**; **Copy link** copies the address.

- A file counts when a reply names it as a link, a code span or a path on its own line, or when a tool wrote or edited it.
  It must be under `/home/`, `/Users/` or `/root/`, have no hidden folder in its path, and be one of: PDF, CSV, TSV, XLSX,
  DOCX, PPTX, TXT, MD, HTML, JSON, ZIP, PNG, JPEG, GIF or WEBP.
- Downloading a file requires your Pocket sign-in, a mention of the file in this conversation, and a real path inside the
  server user's home directory. A file that was moved or deleted shows "This result is not available".
- Results scans the latest 4,000 messages and keeps the latest 200 references. Older ones may still be in the transcript;
  the panel says when it is showing recent references only.
- A mention does not prove the file was created. Open it to check.

Files a reply hands over (named in its text, not only written by a tool) also appear as **file cards** under that reply:
a picture, the name and type, and **Download**. A PDF's card shows its first page. Tapping the card opens PDFs, HTML, text,
Markdown, CSV and JSON in Pocket's viewer; Office files and ZIPs download. HTML opened this way is sandboxed and its scripts
do not run. Images get no card because they already show in the reply.

With the Files library on, cards and Results rows offer **Keep in Files**, and a kept file reads **In Files** (or **Kept ·
Open** in Results). **Settings → Features → Files → Keep files from replies** keeps them automatically. See [Files](files.md).

### See what the agent changed

- **Changed files** (the diff button in the header, or **Conversation options → Changed files**) lists every file this
  conversation edited or wrote, read from its transcript, with the before and after of each edit. Failed edits are counted
  but not shown. Codex conversations show each edit's diff (since 1.87); OpenRouter's show before and after, as Claude's do.
- **Git** in the header shows the whole working tree of the repository the conversation is working in: branch, changed files
  and their diffs, including changes made by other conversations or by hand. It is read-only. Pick a file to see its
  **Working tree** or **Staged** diff. Untracked files are listed without content. The panel follows the work, not the folder
  the conversation began in: its title reads `Working in <folder> · <branch>`, and it opens on the repository of the last
  file the agent edited, then the last folder it worked in that is in a repository, then the starting folder. If the
  conversation touched more than one repository, **Repository** lists up to six, newest first. **Also working here** names
  other running conversations in the same repository, each with a link. The Git button is hidden until the conversation has
  worked in a repository inside the server user's home directory. Claude conversations are read from the folder on each
  transcript line and the files they edit, Codex conversations from each command's working folder and the paths in its
  patches. OpenRouter conversations stay on their starting folder.

Git limits: the first 250 changed files, 256 KB per diff. The repository must be inside the server user's home directory.
Files in hidden folders, symlinks that point outside the repository, and names that look like keys or credentials
(`id_rsa`, `credentials`, `secrets`, `*.pem`, `*.key` and similar) are listed but cannot be previewed.

### See and remove worktrees

A worktree is a second folder of the same repository, on its own branch, so two pieces of work don't get in each other's way.
Agents make them and rarely clean up. Under the changed files, the Git panel lists every worktree of the repository in three
groups, and only shows the section when there is more than the repository's main folder. Each row has the folder, the branch
and the date of its last commit. Assistant mode doesn't show it.

| Group | Means | Row says |
|---|---|---|
| **In use** | A conversation is running there, one was active in the last 24 hours, a process has it open, or it is your live Pocket folder. | Which one, with a link to the conversation |
| **Has work** | There are uncommitted changes, commits Pocket can't find anywhere else, the worktree is locked, a conversation used it in the last 14 days, or Pocket could not check which programs are running. | What is keeping it: `2 uncommitted changes`, `Commits not safe elsewhere`, `Locked`, `Used 3 days ago`, `Running programs could not be checked` |
| **Ready to remove** | Nothing would be lost and it has been idle for 14 days. The commit is in the default branch or on a remote, or its pull request merged at exactly this commit. | Why it's safe: `Merged in PR #41`, `In origin/main`, `On a remote branch` |

The list opens first and the groups fill in as each folder is checked. On a phone the groups start closed with their counts
showing.

**Remove** only appears on a **Ready to remove** row. It opens a sheet that names what goes with the folder, then asks once:

1. Ignored files that would be deleted, such as `.env` or exported data. Rebuildable folders like `node_modules` are not
   listed.
2. Any conversation that started in that folder. It keeps its history and carries on from your home folder. Pocket says so,
   once, the next time you send it a message.

**Remove folder** deletes the folder and keeps the branch and its commits. Pocket checks again at the moment you confirm. If
anything changed since the sheet opened, it refuses and lists the worktree again. Pocket never forces a removal, never
removes the repository's main folder, a locked worktree, or the folder Pocket runs from, and never deletes a branch. Only the
signed-in person can remove one: agents and the command-line token can't, and each removal is written to
`worktrees-removed.jsonl`.

### Find in a conversation

The search button in the header, or **Ctrl/Cmd F**, opens **Find in conversation**. It highlights matches in the messages
on screen; Enter and Shift+Enter (or the arrows) step through them. When the conversation is longer than what is rendered,
Pocket also searches the whole transcript and offers **N matches in older messages — view**, which lists them with a
snippet. Older-message search needs at least two characters and returns up to 50 messages.

### Steer a running reply or queue a follow-up

While the agent works, the message box shows two buttons, **Steer now** and **After this reply**. OpenRouter
conversations cannot be steered, so there the buttons are hidden and a message sent during a reply waits for it to end.
[Antigravity](sessions.md#antigravity-google-models-on-your-google-plan) conversations have no queue (a person
sends each message), so there the buttons are hidden too, a message sent during a reply goes into it, and the header has
no **Queue**.

- **Steer now** (the default in Developer mode) sends your message into the reply that is running. The agent sees it at
  its next step. It does not start a separate reply and does not change the running reply's model or permissions. If the
  agent is waiting on a question, a steered message skips the question; see
  [Questions and approvals](approvals.md#type-instead-of-answering). When the reply cannot take a message at that moment
  (it is finishing, or Pocket restarted and lost its input), the message is queued after it instead and the note reads
  **Queued after the current reply.** If the reply has already ended, the message starts the next one.
- **After this reply** (the default in Assistant mode, where the choice is hidden) saves the message in the conversation's
  queue. Each queued message runs as its own reply when the current one finishes successfully, one at a time, in order. It
  runs with the model, reasoning and permissions that were selected when you queued it.

Steered and queued messages are text only: attachments wait for a new message.

### Manage the queue

**Queue** in the header opens **Queued instructions**. Each row shows its position, its state, the text and its
permissions.

| State | Meaning |
|---|---|
| After the current reply | Waiting; runs when the running reply finishes successfully. |
| Paused | Waiting, with no reply running. Use **Run next instruction**. |
| After the usage-limit retry | The last reply hit a usage limit. Pocket retries it after the reset, then runs the queue; the panel says when. **Run next instruction** is not offered meanwhile, since the message would only hit the same limit. |
| After the background jobs | Waiting for background jobs the last Claude reply left running; it sends by itself when they finish. The panel names the jobs, and the button reads **Stop background jobs and run it**. |
| Editing · paused | Someone opened it for editing. It will not run until saved or cancelled. |
| Starting… | Being handed to the agent. |
| Needs review | The start could not be confirmed, or the message could not start (the row says why). Everything behind it waits. |

- **Edit** reserves the row; **Save changes** or **Cancel edit** releases it. Closing the panel mid-edit leaves the row
  paused, and **Continue editing** brings back this browser's unsaved text. Other devices see the paused row but not your
  unsaved text.
- **Remove** deletes a row. A row that is starting cannot be removed.
- **Run next instruction** appears when the first row is waiting and nothing is running, except while the conversation waits for a usage-limit retry. It is disabled while activity is
  seen in another app (a terminal or code-server), and the panel says **Recent activity was seen elsewhere. Refresh after
  that reply finishes.**
- Stopping a reply, or a reply that fails, pauses the queue. Use **Run next instruction** to continue.
- **Pause all** ([Automation](automation.md#pause-all)) holds every queue too: nothing drains while Pocket is paused, and after **Resume** the rows stay paused until you start them with **Run next instruction**. You can still add to a queue while paused. A queued message that did run shows **Queued message** under the conversation's header.
- A **Needs review** row blocks the rows behind it. Check the conversation to see whether it ran, then remove it.

A conversation holds up to 10 queued messages. Every edit carries a revision number, so an edit made from a stale panel is
refused with "The queue changed. Refresh before editing."

### Stop a reply

**Stop** in the Working row stops the running reply. Pending questions and approval cards are withdrawn, the queue pauses,
and no finished-reply notification is sent. Work the agent already did stays done; review the conversation before sending
the next message.

### Ask a side question (side chat)

A side chat asks a quick question about this conversation without adding anything to it. Nothing is saved, and nothing
in the conversation changes unless you [send it a note](#send-a-note-from-the-side-chat). Use it to ask why something was decided, what a file does, or where the work stands, even while
the main reply is still running.

Open it with:

- **Side chat** in the chip row above the message box on a computer (an icon in the Working row while the agent works);
- the speech-bubble button in the header on a phone;
- **Conversation options → Side chat** on any device;
- **Ctrl/Cmd ;** in the conversation (press again to close);
- a message that starts with `/btw`, for example `/btw what did we decide about the cache?`. The rest of the message is
  asked in the side chat at once.

On a window at least 1280px wide it opens in the right-hand panel beside Results, Queue and Git; elsewhere it opens as a
sheet.

How it behaves:

- It knows it is a side chat. It speaks about the conversation's agent as "it", reports what that agent did and is
  doing, and says so when you ask for something it cannot do, such as an edit or a command. It can offer to draft a
  note asking the conversation to do it.
- It starts from a copy of the conversation taken at your first question and remembers its own questions and answers.
  With every question Pocket also tells it how the conversation stands at that moment: whether it is working and for
  how long, what it is waiting on (an approval, a question, a usage limit, Pause all), its background jobs, your
  queued messages, and the messages and steps added since the last question, with a short piece of each step's
  output. So "what is it doing now?" gets a current answer however long the side chat has been open. You do not see
  this note in the panel. A long stretch of new work is trimmed to the most recent part.
- A conversation running in another app (a terminal or an editor) is followed from its saved transcript: the side
  chat sees its steps as they are written, but not whether it is waiting on you there.
- Text you have not sent stays in the box when you switch tabs or apps, close the panel or open another conversation
  (1.181.2). It is kept in the open page only, so reloading Pocket clears it.
- After you press **Ask** the footer says *Sending…* until Pocket accepts the question. You can keep typing the next one.
- **New side chat** starts over with a fresh copy of the conversation.
- Claude's side chat can read files and search them. It searches the web only when the conversation would do that
  without asking: in Full access, or when you trust `WebSearch`
  ([Let read-only actions run without asking](approvals.md#let-read-only-actions-run-without-asking)). In Review
  actions it does not search the web, because the side chat cannot ask you. It cannot run commands or edit anything. Codex's side chat runs in a read-only sandbox and can also run read-only
  commands. Neither uses MCP servers or app connectors, and Claude Code hooks do not run in it.
- A Codex side chat asks Codex which MCP servers it has and turns each one off. If Codex cannot list them (for example,
  its `config.toml` does not load), the side chat does not start and says why.
- It uses the conversation's model.
- The server holds it while it is open, so closing the panel, reloading, or opening the conversation on another device
  shows the same side chat. One side chat per conversation.
- It ends when you close it, after 30 quiet minutes, when Pocket restarts, when the Claude sign-in changes (Claude side
  chats), or when a newer one replaces it. Your next question starts a new one.
- Claude answers show their cost and the footer what this side chat has spent so far, not what the conversation
  itself has spent. The first question reads the whole conversation, so it costs the most; follow-ups read it from the
  prompt cache. Codex answers show their time only.
- **Stop** (the Ask button while it answers) stops the answer. If a Codex side chat does not answer Stop within 20
  seconds, Pocket ends that side chat; your next question starts a new one.
- **Need work done? Branch instead** moves your typed text to [Branch](#branch-into-a-new-conversation) without sending it.

The side chat needs at least one message in the conversation first. Its messages go through the same
[secret check](#the-secret-check-on-sending) as the message box.

### Send a note from the side chat

A note is the one way anything in the side chat reaches the conversation, and it goes only when you press a button.
The side chat never sends one itself, and there is no setting that lets it.

Get a note in either of two ways:

- **Ask the side chat for one**, for example *tell it to use the staging database* or *remind it to run the tests when
  it is done*. Its answer ends with a card, **Note for the conversation**, holding the note it drafted.
- **Write a note** (beside **New side chat**) opens an empty card to type in. **Discard** removes it.

Read the note, press **Edit** to change it, then choose when it goes. The buttons fit what the conversation is doing:

| The conversation is | Button | What happens |
|---|---|---|
| working on a reply | **Send now** | The note goes into the running reply; the agent reads it at its next step. If the reply cannot take it, the note is queued to go after it. |
| working on a reply | **After this reply** | The note joins the [queue](#manage-the-queue) and is sent when the reply ends. |
| not working | **Send and start a reply** | The note is sent as your next message and the conversation answers it. |

The card then says how it went (*Sent. It reads this at its next step.*, *Queued. It goes after the current reply.*,
*Sent. The conversation started a reply.*) and its buttons are gone: a note goes once. In the conversation the note is
one of your messages with **Sent from the side chat** above it, and the agent is told the same. The side chat is told
too, so it can answer "did it get my note?".

- If the conversation started or finished a reply after the card was drawn, the press sends nothing. The card says so
  and shows the buttons that fit now; choose again.
- A card stays on screen after its side chat has ended (a quiet spell, **New side chat** on another device), and it
  still sends once: a second device showing the same card is told the note already went. After Pocket restarts, a card
  the side chat drafted can no longer be sent, because Pocket cannot tell whether it already went. The card says so and
  offers **Copy to a new note**, which puts its words in a note of your own to send.
- **New side chat** clears the side chat's messages but keeps a note you are still writing.
- A note is plain text, 4,000 characters at most, with no attachments. Characters that draw nothing (zero-width and
  text-direction marks, control characters, the invisible marks that can carry hidden text) are taken out before the card is drawn and again before it is sent, so what
  you read is what goes.
- A note is a message from you in every other way: it goes through the [secret check](#the-secret-check-on-sending)
  (a note that looks like it holds a secret is not sent, and a note has no **Send as is**), it uses the model and
  permissions your next message would use, a second press or a retry is still one delivery, and Pause all treats it as
  one of your own messages ([Automation](automation.md)).
- The side chat writes a note only when you ask for one or agree to its offer. Text it reads in a file, on a web page
  or in the conversation is not a reason to write one. Still read a drafted note before you send it: it becomes an
  instruction to an agent that may be able to run commands.
- **After this reply** needs a queue, which Antigravity and OpenRouter conversations do not have; there the button
  says why and nothing is sent. (The side chat itself is for Claude and Codex conversations.)
- An unsent card is kept only on the device where it was drawn. **New side chat** clears one the side chat drafted and
  keeps one you are writing; reloading Pocket clears both.

### Branch into a new conversation

Branch starts a new, saved conversation that carries on from this one with everything so far ([a handoff](#hand-off-to-a-fresh-conversation) carries a briefing instead). It can edit files and run
commands, with the permissions chosen for it. The original conversation stays as it is.

1. Choose **Branch** in the chip row above the message box on a computer (an icon in the Working row while the agent works), or
   **Conversation options → Branch** on any device.
2. Under **What should the branch do?**, write the first instruction.
3. Check the note under the box: it names the model and permissions the branch will use, which are this conversation's
   settings for its next reply. If this conversation is still working, the sheet warns that both will work in the same
   folder, so keep them off the same files.
4. Choose **Start branch**.

The branch starts in the folder the work is in, the same one the [Git panel](#see-what-the-agent-changed) opens on, and the sheet names it (`Starts in <folder>.`). A conversation that began in `~` and moved into a repository branches in that repository.

The branch opens at once. Its title is `Branch: …` with the start of your instruction until a proper title is ready. It
shows **Branch of …** under its header, linking back, and the original lists its branches the same way (the first three,
then "and N more"). The branch's first reply reads the whole conversation again. From then on it is an ordinary
conversation.

**Use side chat instead** moves your text to the side chat without sending it. A double tap on **Start branch** starts one
branch, not two.

### Hand off to a fresh conversation

**Cold handoff** appears when Pocket estimates that an idle Claude or Codex conversation’s prompt cache has expired.
Hover or focus the control on desktop for an explanation. On a phone, open **Conversation options → Cold handoff**.
It opens an unsent draft with your last message, the last reply, and a local search command for earlier messages.
Long messages are abbreviated. Add what you want to do next and send when ready. Preparing the draft and searching
the transcript make no model calls. Ordinary **Handoff** remains in Conversation options for a full briefing.

A handoff starts a new conversation that knows only a briefing the agent wrote, not the whole history. Use it when a
conversation has grown long or the next step is a separate job. Use [Branch](#branch-into-a-new-conversation) when the new
conversation needs everything said so far: Branch keeps all of it, and each of its replies reads all of it again.

1. Choose **Handoff** in the chip row above the message box on a computer (an icon in the Working row while the agent
   works), **Conversation options → Handoff** on any device, or `/handoff` from the `/` list. You can also ask in your own
   words. The agent writes the briefing. If the agent is still working, the request waits in the queue and runs after
   the current reply.
2. The reply shows a card, **Continue in a new conversation**, with the title, folder and the start of
   the briefing. Assistant mode shows the title and briefing only. A handoff written in a Conductor or
   Solo conversation adds **Continues in *project*** and a **Conductor** (or **Solo**) chip. Tap the chip
   to choose the other start for the new conversation; the **ⓘ** beside the choice says when each one fits.
3. Choose **Open draft** to open New conversation with the briefing and workspace filled in. The handoff
   does not choose your agent, model, effort or permissions for you: pick whichever you want before
   pressing Send. A handoff from a project keeps its project link and Conductor/Solo choice; a handoff
   from a conversation with no project offers **Start a project** on New conversation
   (see [Projects](projects.md#track-a-project)).

The new conversation opens with the briefing as its first message. It shows **Continued from …** under its header, and the
original shows **Continued in …**.

When a conversation grows past the size set in [Settings → Agents → Long conversations and helpers](settings.md#agents-developer-mode) (200K tokens unless you
change it; 150K in a [Conductor conversation](#project-mode-chip), or your size when that is lower), a line appears under the latest finished reply: **This conversation is at 435K tokens, and every reply reads
all of it.** with **Hand off** and **Not now**. Hand off asks for the briefing, the same as the button. The line shows
only while nothing is running, waiting for you or typed in the message box, and not in a conversation that has already
been continued in another. **Not now** hides it until the conversation reaches the next multiple of that size (400K, then 600K
with the default), on this browser. The context ring turns amber at the same point. Pocket never hands off by itself.

When the reply ends with [suggested replies](#pick-a-suggested-reply), the line is not shown. Instead the replies get one more
button, **Hand off first**, so you decide once. Pick a reply to carry on here (that also counts as Not now). Choose
**Hand off first** to start the handoff with your choice still open: the briefing lists the suggested replies as the
first decision, so the new conversation offers them to you. The Handoff button does the same while suggested replies
are showing.

- A handoff starts once. If it has started, the card reads **Started** and links the conversation; Start on another device
  opens that conversation instead of making a second one.
- A handoff never has more permission than the conversation that wrote it. It gets Full access only when that conversation
  and your default are both Full access, otherwise Review actions. Review first can change this, because that is you
  choosing.
- A handoff from OpenRouter, or from a terminal outside Pocket, has no conversation to link back to and gets Review actions.
- If the folder has gone, Start is off and the card says so. Review first lets you choose another folder.
- Handoff links last 7 days unless the agent sets another length. After that the card says the link has expired.
- A handoff from a Conductor or Solo conversation links the new conversation to the same project. It starts the same
  way unless you pick the other start on the card or on New conversation. The project itself comes with the handoff
  and cannot be removed there.

### Project mode chip

When a conversation belongs to a project, select the flagged project name below the title to open its card. The link stays visible with the header collapsed and while a reply runs.

A conversation in a project's [Conductor mode](projects.md#conductor-mode) shows a **Conductor** or **Solo** chip beside the
project chip above the message box (Developer mode only; Assistant mode never runs Conductor mode). Tap it for a short note on
what that start means and which model leads; it changes nothing. A conversation started in, handed off within or linked to the project after the switch went on gets the mode;
one linked before stays as it was. Switching the mode off, finishing the project or unlinking the conversation ends the
mode at its next reply (the model goes back to the usual default, which restarts the agent's process; a running
background job finishes first). The chip follows a link or unlink made from the conversation straight away.

- **Conductor**: the top model (Fable on Claude Code, GPT Astra on Codex) leads at high effort, hands the work to cheaper
  models and checks what comes back.
- **Solo**: one cheaper model does the work itself, with no lead.

In these conversations the model panel's **Default** is the model this start chose, and its line says so (**Fable 5.1 · this
project's lead**, or **Opus 5.5 · this project's Solo model**); the effort's **Default** is **High**. New conversation shows the
same before the first message, with the start as a chip beside the project chip. In a Conductor conversation the model choices carry one more
line: **Changing the model restarts the lead without its reasoning. A handoff carries the work over cleanly.** You can still
pick another model; a [handoff](#hand-off-to-a-fresh-conversation) is the cleaner way, because it keeps the project and the
start.

### Watch subagents

When the agent delegates work to subagents, or leaves work running in the background, a **Subagents** button appears
under the conversation's status controls, for example **2 subagents working · View**, **1 subagent working · 1 background
job · View**, **Working in background · 1 job · View** or **Subagents · 5 recorded · View**. **Conversation options →
Subagents** opens the same view at any time. On a phone with the header folded, use this menu to see the count and open the activity.

The sheet names the background jobs (commands the agent left running) first. Expand an agent to read its task, its
latest step or sentence, its kind and model, whether it runs in the background, and its counts of tool calls and
messages (or tokens when the provider reports them). States are Working, Starting, Completed, Failed, Interrupted,
Closed and **Status unconfirmed**.

**Show activity** (Claude agents with a transcript of their own) opens what the agent has done so far: its steps as
ledger lines and what it wrote, from its own transcript (`<project>/<session>/subagents/agent-<id>.jsonl`), the last
300 messages. While the agent works the box follows it every 5 seconds. **Hide activity** closes it.

A permission request or question from a subagent reaches you like any other, named after the agent; see
[Questions and approvals](approvals.md#review-an-action).

- The view refreshes every 5 seconds while the app is visible. Reading it never sends anything to an agent.
- "Working" is shown only while Pocket can confirm the conversation's reply is running (or the agent runs in the
  background). Otherwise an unfinished agent shows **Status unconfirmed**. If refreshing fails for 15 seconds the view
  says "Activity could not be confirmed", keeps the last details and offers **Retry**.
- Up to 100 agents are listed; the task and result text of each is cut at 12,000 characters. Background shell jobs are not
  agents and are not listed.
- Conversations run in a terminal or code-server show their history, but their running state cannot be confirmed.

### The secret check on sending

Before a message leaves, Pocket checks it for text that looks like a credential: private keys, API keys and tokens with a
known format (Anthropic, OpenAI, OpenRouter, GitHub, GitLab, AWS, Stripe, Slack, Google, Twilio, SendGrid), signed JWTs, a
password inside a URL, card numbers, and assignments such as `password: …` or `api key is …` whose value has a digit or
symbol. When you paste or drop text, a lone long random-looking token is caught too.

When something matches, the message is held and **That looks like a secret** opens:

- With the Vault on and unlocked, **Store and send** saves each secret in the Vault under the suggested name and sends the
  message with a `{{vault:name}}` placeholder that agents use instead.
- **Send as is** sends it unchanged. It goes to the model and stays in the transcript.
- **Edit** returns to the message. Nothing is sent.

On paste, the same sheet offers **Store in the Vault**, **Paste as is** and **Cancel**. The server runs the same check on
every message, branch and side chat question, so a held message is never recorded or delivered. Turn the check off with
**Settings → Features → Vault → Catch secrets in messages** (on by default, for the whole install). More in
[Vault](vault.md#catch-secrets-typed-into-messages).

## How it works

### Where data lives

| What | Where |
|---|---|
| Conversation history | The provider's own transcript (Claude Code's project files, Codex's session store). Pocket does not copy it. |
| Uploaded attachments | `~/pocket-uploads/<year-month>/` |
| Follow-up queue | `followup-queue.json` in `POCKET_DATA_DIR` |
| Check-backs (the cards) | `checkbacks.json` in `POCKET_DATA_DIR` |
| Worktree removals | `worktrees-removed.jsonl` in `POCKET_DATA_DIR`, one line each |
| Delivery receipts (for Retry same message) | `delivery-receipts.json` in `POCKET_DATA_DIR`, kept a week, at most 2,000 |
| Branch links (Branch of …) | `session-meta.json` in `POCKET_DATA_DIR` |
| File-card pictures | `artifact-thumbs/` in `POCKET_DATA_DIR` |
| Side chats | Server memory only; nothing is written |
| Drafts, unsent messages, attachment references, queue edit drafts | This browser's storage |

`POCKET_DATA_DIR` defaults to the Pocket Code directory.

### The Complete card

The same instruction asks the agent to end a reply with a fenced block whose info string is `done`, holding one line
(the outcome), when the work asked for is finished and checked, nothing failed or was skipped, nothing is running or
waiting, and it has no next step to recommend or question to ask. Pocket strips the block and shows the card. The rules
Pocket applies itself:

- Only a block at the very end of the reply counts (a Sources or References list may follow it, as with suggested
  replies). The first line is the outcome, cut at 140 characters; an empty block gives *Nothing left to do*.
- A reply with a `choices` block gets the buttons and no card, whichever block came last.
- A reply whose closing paragraph contains a question gets no card.
- The list, the tab and the notification read **Complete** only when the block was the last thing the agent did in
  the reply and no background job was running when it ended. Otherwise the reply is an ordinary **Response ready**.

Closing calls `POST /api/session/:id/release` (the same as **Close conversation process**), marks the reply reviewed
and removes the tab. `POCKET_CHOICES=0` turns the card off together with suggested replies.

### Suggested replies

Pocket keeps the final question and options with the turn outcome. The transcript, Attention row and Complete
card use that result after a reload. A final `question` block requests a typed answer and shows the answer card.
A final `questions` block holds several questions, each on its own line followed by its answers as `- ` lines (the
recommended one marked `(Recommended)`); Pocket reads at most 6 questions and shows them as the questions card. A
`questions` block with one question becomes buttons, or the answer card when it has no answers. Pocket also recognizes a
direct closing question and can display an explicit short list of options below it. It never infers completion
from ordinary prose. For replies saved by older versions, opening a conversation can recover its last decision.


Pocket adds an instruction to every conversation it runs (Claude through `--append-system-prompt`, Codex through the
thread's developer instructions) asking the agent to turn a recommended next action or decision into a question and a fenced block whose info string is `choices`,
with 2 to 4 short options, one per line, the recommended one first and marked `(Recommended)`. Pocket strips the block
from the reply and shows the options as buttons. Only a block at the very end of a reply counts, apart from a short “Let me know” after a closing choice question, or a
Sources or References list after it (a heading, then list items that each carry a link) stays in the reply above the
buttons. Anything else after the block keeps it as text. Pocket reads at most 5
options and cuts each at 120 characters. Conversations run from a terminal or code-server do not get the instruction. A Codex
`config.toml` that sets its own `developer_instructions` replaces Pocket's lines, so those conversations show no buttons.

The same instruction tells the agent to ask with these cards in place of its own question tool (Claude's
AskUserQuestion, Codex's native question), including when a skill names that tool. The cards are read from the reply
text, so they work the same on every agent, model and mode; a native question tool does not (Codex has one only in
Plan first). The agent keeps its own tool for the two things a card cannot do: an answer it needs before it can carry
on in the same turn, and a question that takes several answers at once. Those still show as described in
[Questions and approvals](approvals.md#answer-a-question).

### Side chat processes

A Claude side chat is a separate Claude Code process started as a fork of the conversation that is never saved
(`--fork-session --no-session-persistence`), with only the Read, Grep and Glob tools (plus WebSearch when the
conversation is in Full access or `WebSearch` is a trusted action), no MCP servers and hooks disabled. A Codex side chat
runs its own `codex app-server` with an ephemeral, read-only fork of the thread, approvals off, and app connectors and
every MCP server that `codex mcp list` reports for the conversation's folder switched off. Either process leads its own
process group, and closing the side chat ends the whole group, so nothing it started outlives it. At most 4 side chats
run at once across Pocket; when a fifth is needed, the one idle longest is closed.

### Settings

| Setting or variable | Effect |
|---|---|
| **Settings → Conversations → Collapse steps** | Fold runs of tool calls. This browser. |
| **Settings → Conversations → Describe steps in plain words** | Plain-language step lines. This browser. |
| **Settings → Conversations → Show message times** | Times and day dividers. This browser. |
| **Settings → Features → Vault → Catch secrets in messages** | The secret check. Whole install, on by default. |
| **Settings → Features → Files → Keep files from replies** | Keep files named in replies in Files automatically. |
| `POCKET_CHOICES=0` | Stop asking agents for suggested-reply buttons. |
| `POCKET_SIDE_CHAT=0` | Turn side chat off. |
| `POCKET_SIDE_CHAT_BUDGET_USD` | Spending cap for one Claude side chat, in dollars. Default `5`; `0` removes the cap. |
| `POCKET_SIDE_CHAT_IDLE_MS` | Quiet time before a side chat ends, in milliseconds. Default 30 minutes; `0` never ends it for quiet. |
| `POCKET_SIDE_CHAT_MAX` | Side chats running at once. Default `4`. |
| `POCKET_CHROME`, `POCKET_PDFTOPPM`, `POCKET_CONVERT` | Paths to the tools that draw file-card pictures. An empty value turns that tool off. |

Variables go in the Pocket Code directory's `.env`; restart Pocket after changing them.

## For agents

- **Offer choices the Pocket way.** When you recommend a next action or the user can choose how to proceed, ask the question and finish
  with a fenced code block whose info string is `choices`, 2 to 4 options, one per line, each the short reply the user
  would send (under 60 characters). Put a clear recommendation first and end it with `(Recommended)`; mark at most one.
  The block must be the last thing in the reply; put any sources list above the question. Do not add it for open-ended questions or questions that need a typed
  answer. Example:

  ````
  Should I merge now or wait for the test run?

  ```choices
  Merge and deploy (Recommended)
  Wait for the tests
  ```
  ````

- **Say when you are finished.** When a reply completes the work the user asked for and nothing is left (everything is
  done and checked, nothing failed or was skipped, nothing is running or waiting, no next step to recommend, no question
  to ask), finish with a fenced code block whose info string is `done`, holding one line under 100 characters that
  states the outcome. A fully answered question can qualify. A scheduled follow-up or unfinished job keeps work open. Example:

  ````
  The release is out and the smoke test passes.

  ```done
  Released 2.4.1 to production; all tests pass
  ```
  ````

- **Hand over files so they show.** Name a deliverable by its absolute path on its own line, in a code span or as a Markdown
  link. Files under the home directory with a supported extension then appear in Results and as a file card the user can
  open or download. Avoid hidden folders in the path.
- **Read attachments.** A message with attachments ends with `[Attached file — read as needed:` followed by absolute paths.
  Read them with your file tools.
- **A steered message is part of the same reply.** A user message that arrives while you work is a correction to the running work;
  take it into account at your next step.
- **Side chat agents** are told they cannot change anything. If the user wants work done, suggest asking in the main
  conversation or using Branch.
- Do not try to drive the queue, side chat or Branch for the user; they are user controls in the app. The HTTP API behind
  them requires the user's sign-in.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| "Wait for the attachment upload to finish." | An upload for this conversation is still in flight. | Wait for **Uploading … files** to clear, then send. |
| "Upload failed: … is over 30 MB" | The file is larger than the 30 MB upload limit. | Share a smaller file, or put it on the server and give the agent its path. |
| "Attach files after this reply finishes." | Attachments only go with a new message. | Wait for the reply to finish, or Stop it. |
| "This browser cannot read clipboard images." | The browser does not allow clipboard reads (common in embedded views). | Paste into the message box directly, or choose a file. |
| "This conversation is being used in another app right now" | A terminal or code-server wrote a reply to this conversation in the last 45 seconds. | Wait for that reply to finish, then send again. |
| "Queue is full (10 messages)." | The conversation already has 10 queued messages. | Run or remove some in **Queue**. |
| Queue shows **Needs review** | Pocket could not confirm the item started (a crash or failed start). | Check the conversation; remove the row once you know whether it ran, then send again if needed. |
| A check-back card says *Missed* or stays *held* | See [Check-backs](automation.md#troubleshooting): the card gives the reason. | Ask the agent to set another, or resume Pocket. |
| Queued messages do not run | The last reply was stopped or failed, or Pocket restarted. | **Queue → Run next instruction**. |
| No Complete card on a finished reply | The agent did not end with a `done` block, the reply also offers choices or ends with a question, background jobs are still running, the box has text, or the conversation was run outside Pocket. | Nothing is wrong; read the reply. Close the tab yourself when you are done. |
| "This conversation is working again, so it stays open." | A queued message or a background job started after the reply. | Wait for it to finish. |
| No suggested-reply buttons | The reply is still running, the box has text, they were dismissed, the conversation was run outside Pocket, `POCKET_CHOICES=0`, or Codex's `config.toml` sets `developer_instructions`. | Clear the box, or check the configuration. |
| "This result is not available. It may have moved or been removed." | The file named in the reply no longer exists at that path. | Ask the agent where the file is now. |
| "This file is not a result referenced by the conversation." | The download link was opened from another conversation or the file is not in Results. | Open it from Results in the conversation that mentions it. |
| Git: "This workspace is not an available Git repository." | The conversation hasn't worked in a repository. | Nothing to fix; Git only shows repositories. |
| No Git button in a conversation that is in a repository | The conversation runs in a folder outside the server user's home, or its repository starts above home. Git only reads repositories inside home, so the button is not shown there. | Use Changed files for that conversation's edits. |
| Git: "This diff exceeds the 256 KB preview limit." | The diff is too large to preview. | Ask the agent for a summary or inspect it in an editor. |
| "This conversation's folder is gone, so it carries on from your home folder." | The folder it started in was removed. | Nothing to fix. History is kept. Tell the agent which folder to work in if it matters. |
| **Worktrees** section missing | The repository has only its main folder, or Pocket is in Assistant mode. | None needed. |
| A worktree you expected to remove is under **Has work** | It has changes, commits Pocket can't find elsewhere, or a conversation used it in the last 14 days. The row says which. | Commit and push, or merge the pull request, then open Git again. A recently used folder moves to Ready once 14 days pass. |
| Remove: "This worktree changed…" | Something changed after the sheet opened. | Look at the list again, and remove it from there if it's still ready. |
| Side chat: "Send a message in the conversation first…" | The conversation has no transcript yet. | Send a first message, then ask again. |
| Side chat: "This side chat has ended. Your next question starts a new one." | Pocket restarted while the panel was open, so the copy it was asking is gone. | Ask again. |
| Side chat: "This side chat reached its spending cap." | One Claude side chat spent `POCKET_SIDE_CHAT_BUDGET_USD`. | **New side chat**. |
| Side chat: "Claude AI usage limit reached" or "API Error: …" in red | Claude Code stopped the answer at a usage limit or on an error from Anthropic's API. These are its own words (1.124.2; before, the answer ended with no message). | After the limit resets, or for an API error a minute later, ask again. |
| Side chat: "Too many side chats are answering right now." | `POCKET_SIDE_CHAT_MAX` side chats are all mid-answer. | Wait for one to finish. |
| Side chat: "Side chat is switched off on this Pocket." | `POCKET_SIDE_CHAT=0`. | Remove it from `.env` and restart. |
| Side chat or Branch: "Claude account sign-in is in progress." | A Claude sign-in is open in **Claude and Codex accounts**. | Finish or cancel the sign-in. |
| Cost line missing under a reply | The reply finished while the conversation was closed, or the page was reloaded (the line is not saved), or the conversation's process was started by an older Pocket. | Use the **Ready** notification or the plan usage view. |
| Subagents show **Status unconfirmed** | Pocket cannot confirm the reply is running (it ran elsewhere, or the status check failed). | **Retry**; the last details stay readable. |
| An agent has no **Show activity** | It has not written a transcript yet, or it is a Codex agent (Codex keeps none Pocket can read). | Wait for its first step; read **Latest activity**. |

Delivery and queue recovery after a restart: [Operations](../operations.md#delivery-and-queue-recovery).

Use **Ask an agent** in Conversation options to keep a [specialist chat](agents.md) beside the current conversation. The source draft stays in place.
