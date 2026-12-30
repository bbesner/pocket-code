<!-- manual
checked: 1.190.0
sources: limits.mjs, checkbacks.mjs, prompts.mjs, starts.mjs, project-mode.mjs, scripts/pocket-start.mjs, search.mjs, titles.mjs, usage.mjs, models.mjs, claude-catalog.mjs, codex.mjs, session-state.mjs, acp.mjs, openrouter.mjs, engines.mjs
-->
# Conversations (sessions)

A conversation is one Claude Code or Codex session that Pocket Code runs on your server. You start it
from **New conversation**, follow it from any device, and come back to it later from the conversation
list. Pocket drives the installed `claude` and `codex` command-line tools and reads their own session
stores, so a session started in a terminal or code-server is in the list too. Conversations are always
on; Codex appears when the `codex` CLI is installed. Two more agents appear only when the server turns
them on: **OpenRouter** (see [OpenRouter models](#openrouter-models)) and **Antigravity** (see
[Antigravity](#antigravity-google-models-on-your-google-plan)).

The app says *conversation* and *reply* where the code and the CLIs say *session* and *turn*. This page
uses the app's words.

## Use it

### Start a conversation

Open **New conversation**: the **+** button on the conversation list, the **+** at the top of the
desktop rail, or Ctrl/⌘ Shift L. The screen asks **What would you like done?** above the same message
box a conversation uses.

1. Check the setup card above the box. It names the **Workspace** and, for a project's start, the
   **Start**. The agent, model and effort are on the chip in the message box, and the permissions on
   the chip beside it (step 3).
   With [Projects](projects.md) on, a **Start a project** chip sits above the card: it makes a project card for this
   work (a name, Conductor mode on or off in Developer mode, and optionally what done means) and links the conversation
   you are about to start to it. See [Track a project](projects.md#track-a-project).
2. To change the workspace, tap **Edit setup** (it becomes **Close setup**):
   - **Start**: only when you came from **Start conversation** on a project in
     [Conductor mode](projects.md#conductor-mode). **Conductor** (the default) has the agent's top model lead at high
     effort and hand out the work; **Solo** has one model do the work itself, for a small task. The setup card shows
     the choice as **Start**. An agent without a top model here, or OpenRouter or Antigravity, starts as usual and the setup says so.
     While the choice shows, the model and effort start on **Default**, so the start picks its own model; a model
     or effort you choose on this screen is still used. If the server starts the conversation but cannot link it (the
     project already has its 50 conversations, say), a notice says **Started, but not linked to *project*:** and why;
     the conversation runs without the project and its mode.
   - **Project**: the ten most recently used workspaces, with the configured default first.
   - **Or a custom path**: any folder on the server, as a full path (`/home/alex/projects/website`). It
     must already exist on the server; a path on your phone or laptop does not work.
3. Set the chips above the box for the first reply: the agent, model and effort together, the
   permissions and, for Codex, the mode (see [Choose agent, model, effort, permissions and mode](#choose-agent-model-effort-permissions-and-mode)).
4. Write the task and press the Send arrow (**Start conversation**). On a screen 900 px or wider, Enter
   starts and Shift+Enter adds a line; on a phone Enter adds a line.

The workspace preselected is, in order: the folder a start link or a project's **Start** names, the
server's default workspace (`POCKET_DEFAULT_CWD`), the workspace you last started in on this browser,
else the most recently used one. With
`POCKET_LOCK_CWD=1` (and a valid `POCKET_DEFAULT_CWD`) there is nothing to choose: every conversation
starts in that folder, and a start that names another folder is moved there.

Beside the box:

- The paperclip (**Attach files**) offers **Choose files**, **Paste screenshot**, **A page from Chrome**
  (while a [connected browser](browser-bridge.md#chrome-on-a-new-conversation) is online) and, when the Vault is
  on, **Store in the Vault**. A reply carries up to 10 attachments.
- The globe (**Chrome: attach a page or give control**, shown while a connected browser is online) lets you
  attach a tab or give the new conversation control of one tab, all of Chrome or an agent browser before your
  first message — control waits until you send (**Starts when you send**, ending automatically after the timeout
  in **Settings → Features → Connected browsers** if nothing is sent).
- The spark (**Choose a skill**) lists the skills installed for the chosen agent and workspace. Picking
  one inserts an editable line (`Use the /name skill.` for Claude Code, a `$name` line for Codex); it
  does not start anything.
- The bookmark (**Save as prompt**) keeps the task as a saved prompt.
- The Live voice controls work as they do in a conversation (see [Voice](voice.md)).

In Assistant mode, this message box is the home screen and the setup card is hidden once a workspace is
set.

If something is missing, the reason shows above the box: **Choose a workspace above, or enter its
path.** or **Write what you would like done first.** If the start request was sent but not confirmed
(a dropped connection), the screen says **Start request not yet confirmed. Retry checks the same
request.** **Retry start** sends the same request again without starting a second conversation;
**Discard start** drops it, along with what you wrote. If the server answers that it could not start
the conversation at all (a full disk, a folder that is gone), the reason shows above the box as
**Not sent: …**; what you wrote stays, and **Start** tries again once the cause is fixed.

A briefing a task's or project's **Start** puts in the box stays only for that visit. Leave without starting
and the next **New conversation** opens empty, unless you edited the briefing. A draft you typed yourself
is kept. A start link's briefing (an Inbox alert, a handoff) is different: it opens in an unsent
conversation of its own, described under [Start links](#start-links).

### Choose agent, model, effort, permissions and mode

The chips above the message box apply to the next reply, on New conversation and in a conversation.

**One chip for the agent, model and effort** (1.124.9). It shows what the next reply will use:
*Agent · Model · Effort* on New conversation, for example *Codex · GPT-6 Sol · High*, and *Model ·
Effort* in a conversation. The effort is left out when it is **Default**. Tap the chip to open one
panel: **Agent, model and effort** on New conversation, **Model and effort** in a conversation.
Every pick applies at once and the chip changes behind the panel. **Done** closes it. The `/model`
and `/effort` commands open the same panel, and `/effort` puts focus on the effort choices. Assistant
mode has no chip: [Automatic model choice](settings.md#automatic-model-choice-page) picks the model
there.

The panel has up to four sections:

| Section | What it holds |
|---|---|
| **Recent** | The last few combinations you started or sent with, up to three besides the one now set, each as agent, model and effort. One tap applies it and closes the panel. On New conversation it can switch the agent; in a conversation it lists only that conversation's agent. It appears once you have sent something, and is kept in this browser. |
| **Agent** | New conversation only. **Claude Code**, **Codex** and, when the server has them on, **OpenRouter** and **Antigravity**. In a conversation this section says the conversation runs on that agent and to start a new conversation to use another. The choice is remembered on this browser. |
| **Effort** | **Default**, **Max**, **X-High**, **High**, **Medium**, **Low**, with a line under them saying what the chosen level does and what effort is: how much the model thinks before it answers; more is slower and uses more of your plan. For Claude, nothing above the ceiling in this computer's Claude Code policy (`maxEffortLevel`) is offered. For Codex, **Ultra** (maximum reasoning with automatic task delegation) is listed above **Max** only when the chosen model offers it; for **Default** that is Pocket's default Codex model, if one is set. Changing to a model without it sets the effort back to **Default**. For OpenRouter and Antigravity, only the levels the chosen model has (DeepSeek V4.1 Flash: **Max**, **High**, **Low**, **None**; some models also have **Minimal**); a model with no levels shows *This model has no effort setting.* and no choices, and changing to a model without the picked level sets it back to **Default**. |
| **Model** | **Default**, then the models the picker offers (see [Models in the picker](#models-in-the-picker)). Default's line names what it runs: the Pocket default (chosen in [Settings → Agents](settings.md#agents-developer-mode), else set on the server), or your CLI's own setting. In a conversation started from a [Conductor project](projects.md#conductor-mode), Default is that start's model: **this project's lead** or **this project's Solo model**. A **Search models** box shows above the list when it has more than 12 models. |

**Each agent remembers its own last model and effort.** Switching agents on New conversation brings
back that agent's last choice. An agent you have not used yet starts on its default model and keeps
the effort you had set.

The other chips:

| Chip | Choices |
|---|---|
| Permissions | **Review actions** (actions wait for your approval) or **Full access**. See [Questions and approvals](approvals.md#choose-review-actions-or-full-access). |
| Mode (Codex only, **Codex mode for the next reply**) | **Work normally** carries out the request; **Plan first** explores an approach and asks questions before implementing. Plan first is guidance for the agent, not a sandbox. |

**A conversation keeps the model and effort it runs on** (1.161.1). On Claude Code and Codex, Pocket
records the model and effort each reply ran with, so the chip shows the same thing on every device and
after a reload, including in a conversation a voice assistant or another app started. A model or
effort someone picked (you, a voice assistant, an API call) stays for later replies until someone
picks another; a reply sent with the chip on **Default** does not switch it. Picking **Default** in the
panel on purpose goes back to the default from the next reply. A pick you make in the panel shows on
the chip at once and applies when you send.

So a conversation you start on your computer keeps its model when you pick it up on your phone: the
phone shows the model and effort the conversation runs on, and a reply or a tapped suggested reply
from there runs on them.

A conversation started before 1.161.1 has no record yet. Pocket reads the model its last reply ran on
from the conversation's own transcript (on Codex, the effort too). If that is not the default, it is
kept like a pick, on every device. A Claude transcript does not record the effort, so for those
conversations this browser's effort choice stands until the next reply is recorded. A conversation
that was running on the default goes on following the default.

Permissions and mode are saved per conversation on this browser. Opening a conversation whose saved model belongs
to the other agent resets the model to Default. A Claude model the picker stopped offering also goes
back to Default. A Codex model the list does not offer is shown by its id and still sent.

On a Claude conversation, changing the model, effort or permissions between replies closes its
process; the next reply starts a fresh one that resumes the saved conversation.

### Use saved prompts and Recent

**Save as prompt** stores the task with its workspace and agent. **Keep model, effort and permissions**
(on by default) also stores the model, effort, permissions and Codex mode; turn it off to save only
the wording, workspace and agent.

- Saved prompts show as chips above the box. A tap fills the task, workspace, agent and saved choices;
  you still press Start. Hover a chip to see what it will set.
- **Manage** (or a long-press or right-click on a chip) lists every saved prompt with up and down
  arrows to reorder, **Edit** (rename, or **Replace with what is on screen**) and **Delete**, which asks
  once more (**Delete for good**).
- **Recent** lists your last five starts from any device, each with its workspace and agent. A tap fills
  the form the same way. Starts from a project card are not added to Recent. (The model panel has its
  own **Recent** of agent, model and effort combinations; see [Choose agent, model, effort, permissions and mode](#choose-agent-model-effort-permissions-and-mode).)

Saved prompts and Recent are kept on the server, so every device sees the same list. Limits: 50 saved
prompts, a name of up to 60 characters, a task of up to 8,000 characters.

### Find a conversation

The conversation list is the home screen on a phone and the rail on a desktop. Ctrl/⌘ K opens it as a
**Switch conversation** sheet from anywhere a conversation or the list is on screen.

- **Search conversations** filters by title and workspace path as you type. A title that is the opening
  request holds only its first 300 characters, so text further into a long request is found by **In conversations**
  below.
- With three or more characters, after a short pause, an **In conversations** section also searches
  inside conversations. Each result shows the matching passage and who wrote it; tapping one opens the
  conversation with Find on the match. See [How search works](#how-search-works).
- **All**, **Active** and **Attention** stay visible. **Filters** holds **Workspace**, **Agent** and
  **New** and **Hidden**. On desktop **Pinned** stays beside **Attention** and the sliders open the extra
  filters. An empty shortcut offers **Show all chats** when no other filters or searches apply.
  The summary line names the extra filters applied. **Clear filters** resets them.
- **Attention** collects questions, approvals, failed replies and finished replies you have not opened.
  A final decision reads **Needs your answer** until you reply or dismiss it. Opening the conversation on
  another device or using **Mark all reviewed** preserves that decision. Mark all reviewed clears unread
  replies and failures on every device, with **Undo** for ten seconds.
- **Close a conversation from the list (1.139).** A conversation in **Attention** that is at rest (**Response
  ready**, **Complete**, **Needs your answer** on a finished reply, **Didn't finish**) has an X beside its pin.
  Tap it and it turns into **Close?**; tap that within four seconds to close the conversation. Waiting, Esc or
  moving away puts the X back. Closing dismisses any reply buttons or question it was waiting on, marks it reviewed
  on every device so it leaves **Attention**, closes its tab and releases its server process. Nothing is deleted:
  it stays in **All** as **Recent**, and **Undo** in the toast puts it back for ten seconds, buttons included. A
  conversation that is running, waiting on an approval or a question mid-reply, working in the background or
  holding queued messages has no X, because closing it would stop work.
- A reply that ends with a [Complete card](conversation.md#close-a-finished-conversation-the-complete-card) reads
  **Complete** in the list, with the agent's one-line outcome under it, until you open or close it. Its
  notification reads *Complete* and the outcome.
- A finished conversation whose Inbox entry has had more mail since reads **New mail** instead, with what arrived
  under it, and has no X until you have dealt with the mail (see [Inbox Watch](inbox-watch.md#what-goes-on-the-list)).
- A reply to a wrap-up request skips **Attention**. When the message you send is a short closing reply,
  such as **Mark resolved**, **Mark the alert resolved**, **Dismiss**, **Remind me Nov 7 to recheck the numbers**, **Add a task to test
  the fix**, **No thanks** or **That's all**, the agent's confirmation counts as read the moment it
  finishes, on every device, and sends no notification, even if you closed the conversation first. It
  still waits in **Attention** when the reply asks you something, ends with reply buttons or runs past
  about 1,500 characters, and when your message says more than the closing step (*Mark resolved and fix the
  test*).

**All** groups the list by state: **Running**, **Working in background**, **Activity elsewhere**, **Needs
attention**, **Waiting** and **Recent**, with pinned conversations first in each group. **Working in
background** is a Claude conversation whose reply has ended while a background shell job or subagent it
started is still running; its finished-reply notification waits until the agent reports back. When such a
subagent asks permission or a question, the conversation moves to **Needs approval** or **Needs your answer**
until you answer, then back (see [Questions and approvals](approvals.md#what-happens-if-you-dont-answer)). When the
reply itself ended with a decision for you (reply buttons or a closing question) and left jobs running, the decision
comes first: the conversation reads **Needs your answer**, is listed in **Attention** and keeps its buttons, its
notification is sent at once and reads *Needs your answer. The rest of the work continues in the background*, and the
line above the conversation still shows what is running. It goes back to **Working in background** when you answer or
dismiss the decision. While the agent writes a reply it started by itself (a job finished), the conversation reads
**Running**; the decision returns when that reply ends, unless the reply asked a new one. Each conversation is
listed once: one that is running or working in the background while an approval waits for you (a Vault secret, a
Files share link, an agent change) sits under **Needs attention** only, and its row still shows what it is doing;
it returns to its own group when you answer. Scheduled runs
(a first message starting `[cron:<id> Job name]`) are titled by the job name and sit in a collapsed
**Automated** group at the end of All, unless they are pinned, running or need you.

A running reply shows what it is waiting for when Pocket can confirm it. For example, **Waiting for GitHub checks** appears during a watched check, and **Polling for shop-staging** while the reply checks a shared hold. A timed pause shows the reason the agent gave or **Waiting for a timer**. When the tool returns, the timer ends, or progress goes stale, the next status check drops the label. Losing the server connection also clears live status. A quiet reply with no evidence of a wait keeps its ordinary status.

Each row shows the title, the workspace (left out for the default or home folder, and for Pocket Agent
conversations), the agent, *Branch* for a branch, a project flag and name when linked to a
[project](projects.md) (also shown below the open conversation title), an **Agent · Name** pill and subtle tint
when managed by a [Pocket Agent](agents.md) or started by a [voice assistant](conversation.md#a-conversation-a-voice-assistant-started) and not yet taken back, and the state, such as **Response ready**, **Complete**, **Didn't finish**, **Needs your answer**,
**Needs approval**, **Queue paused** or **Waiting for usage reset**. When the newest reply was started by the queue, a
usage-limit retry, a coordination wake, a check-back or a job key rather than by you, a dim line under the agent says so (**Queued message**,
**Continued after a usage limit**, **Woken by a hold**, **Started by a check-back** or **Started by job** and the key's name, for example **Started by job disk-check**); see [Automation](automation.md#who-started-a-reply).
A conversation a [job key](automation.md#job-keys) started is titled with the job's name (*Disk check*) and sits in the collapsed **Automated** group. A conversation that has asked you to allow a job key shows a quiet line on its row, *Waiting for you: job key disk-check*, until you answer or the request expires after 24 hours ([Let a conversation set one up](automation.md#let-a-conversation-set-one-up)).
While a [check-back](automation.md#check-backs) is waiting or running in a conversation, a small clock shows at the end of its row's state line. Its label (hover it, or use a screen reader) reads *Check-back at 2:30 PM*, *2 check-backs, next at 2:30 PM*, *2 check-backs, one running now, next at 2:30 PM*, or *Checking back now*. It goes when the check-back has run, been missed or been cancelled.

### Pin, rename, hide and mark reviewed

Open **Conversation options** with the **⋯** on a row, a long-press (phone) or right-click (desktop),
or the title or **⋯** in an open conversation.

- **Pin conversation** (the first choice) keeps it at the top. Every row also has a pin beside its **⋯**: faint
  gray on an unpinned conversation, orange on a pinned one; one click pins or unpins it without opening it. Pins keep an order of their own on the server: drag a pinned
  row's grip, focus the grip and press the up and down arrows, or use **Move pin up** and **Move pin
  down**. Unpinning forgets its place.
- **Rename** sets your title (up to 120 characters) on every device. Save an empty name to go back to
  the automatic title.
- **Hide from this device** removes it from the list on this browser only. History stays; new activity
  brings it back; the **Hidden** filter lists hidden conversations with **Restore to conversation
  list**. Active or waiting conversations stay visible and cannot be hidden.
- **Mark as reviewed** clears Response ready or a failed reply on every device without opening it.

There is no archive or delete. Nothing in Pocket deletes a conversation's transcript.

### Resume a conversation

Open it from the list (or **Resume: <title>** at the top of the conversation list page, the one you
opened last on this browser) and send a message. If its process is still running the reply starts at
once; otherwise Pocket starts a new process that resumes the saved session (`claude --resume` for Claude
Code, the thread for Codex).

Coming back to a conversation with work you have not seen opens it at a **New since** line. When
**Summarize what you missed** is on and the new part is more than a short exchange, a **While you were
away** summary of what was done and decided shows with it.

### Close a conversation's process

Closing a tab or a pane never stops work. To end the server process now instead of at the idle timeout,
use **Conversation options → Close conversation process** (main view only). If a reply or background
job is running, choose **Keep it running in the background** (closes the view only) or **Stop the
reply**. The view then switches to the first side pane, or to New conversation.

**Stop** in the message area interrupts the running reply and pauses the follow-up queue (see
[Manage the queue](conversation.md#manage-the-queue)). Neither
control deletes the conversation; the next message resumes it.

### Read usage and limits

- The ring beside the message box fills with the conversation's context use: amber at 70 %, red at
  90 %. Hover for the model and tokens used; the small label beside it counts down the prompt cache
  (minutes left, or *cold*).
- Click the ring for **Usage**: the context window (window, used, free), the **Prompt cache** block for
  Claude conversations (status, expiry, cached tokens, lifetime, how the last reply started) and plan
  usage for that agent. **Conversation options → Plan usage** and **/usage** open the same panel in a conversation.
- **Plan usage** in **Settings → Usage** shows Claude Code's
  **5-hour**, **Weekly** and **Weekly + extra usage** windows with reset times and whether **Extra
  usage** is on, and Codex's windows when it reports them.
- After each Claude reply a line shows its cost, duration and either *N% cached* or *cold start*.
  Codex replies show the duration and cache start without a cost.
- On desktop tabs, a session with at least 100k cached tokens shows an hourglass when its cache is about
  to expire and a snowflake once it has. An idle conversation with an expired estimate offers [Cold handoff](conversation.md#hand-off-to-a-fresh-conversation).

Claude and Codex show their last reported readings. Antigravity checks the signed-in Google plan when you open the conversation’s usage panel.

When a Claude reply fails on a usage or rate limit, Pocket schedules the conversation to continue after
the reset (plus `POCKET_RETRY_BUFFER_MS`, five minutes by default). The conversation shows **Waiting
for usage reset** and *Rate limited — auto-resume at …*; a push says when it picks the task back up. Messages waiting in
the queue stay there through the wait and run after the retry's reply. While Pocket is
paused ([Pause all](automation.md#pause-all)) the retry is held, not cancelled: the conversation's header reads **Retry held**, the pause banner counts the held
retries, and **Resume** arms it again. If **On Resume, restart held retries** is off, it still reads **Retry held** and
waits for your next message. A retry that does run is labelled **Continued after
a usage limit** on the conversation's row and under its header.

### Models in the picker

**Only the newest version of each model is shown.** For Claude that is the newest Fable, Opus, Sonnet
and Haiku (for example Fable 5.2, Opus 5.6, Sonnet 5.6 and Haiku 5.5); for Codex, the newest of each family
Codex lists (GPT-6.1 Sol, not GPT-6 Sol beside it). An older version is left out of the model panel and of
Settings, and anything that still names it runs the newest version instead, without a notice: a
conversation started on GPT-6 Sol, a saved prompt on Sonnet 5, and the Pocket default, whether chosen in
Settings or set in `POCKET_CLAUDE_MODEL` or `POCKET_CODEX_MODEL` (**Default** names the version it really runs). The only
exception is a newer Claude version this computer's Claude Code policy blocks: then the older one stays.

**New models appear without a Pocket update.** In Settings → Agents → Models offered in the picker, tap **Check for new models** to refresh Claude immediately. The button is hidden when discovery is disabled. Your saved choices and policy still apply.

Codex's list is what the installed Codex CLI
reports, read again whenever the model panel opens. For Claude, Pocket reads Anthropic's model list a couple
of minutes after it starts and then once a day, with the sign-in Claude Code already has on this
computer (`~/.claude/.credentials.json`, or `ANTHROPIC_API_KEY`). A model newer than every model of
its family, such as an Opus 6, joins the list and replaces the older one; the Pocket log says
*claude catalog: Opus 6 (claude-opus-6[1m]) is new*. What it found is kept in `claude-models.json` in
the data directory. Without a file-based sign-in (Claude Code on macOS keeps it in the keychain) the
check finds nothing and the catalog stays as released. `POCKET_CLAUDE_DISCOVERY=0` turns the check off.

**Settings → Agents → Models offered in the picker** lists those models. Tap a row to offer
or stop offering it on every device; one must stay on (**Keep at least one model on**). **Use the
server's list** forgets the choice. A list that names an older version (saved before 1.91, or in
`POCKET_CLAUDE_MODELS`) offers the newest version of that family.

Which list applies, highest first:

1. The list saved in Settings.
2. `POCKET_CLAUDE_MODELS` in `.env`: comma-separated catalog ids such as
   `claude-sonnet-5-5,claude-opus-5-5[1m]`. An id without `[1m]` or a family alias (`sonnet`, `haiku`)
   works too; an unknown id is logged and ignored. Read when Pocket starts.
3. Every model.

This computer's Claude Code managed policy applies on top of whichever list is chosen. When
`managed-settings.json` or `managed-settings.d/*.json` (in `/etc/claude-code` on Linux,
`/Library/Application Support/ClaudeCode` on macOS, `C:\Program Files\ClaudeCode` on Windows) set
`availableModels` or `deniedModels`, a model the CLI would block is never offered. Its row in Settings
says *Blocked by this computer's Claude Code policy*. Pocket re-reads those files every few seconds.
Policy delivered any other way is not visible to Pocket; the CLI still enforces it.

The server enforces the list too. A reply sent with a model the picker does not offer (an old tab, a
saved prompt, a queued message) runs on Default, and the conversation and a toast say so, for example
*Opus 5.5 is not offered in Settings, so this reply uses the default model (Sonnet 5.5).*

Codex's model list is what the installed Codex CLI reports, newest version of each family only.

### OpenRouter models

OpenRouter is a third agent for models you pay for by the token through your own OpenRouter key, such
as DeepSeek V4.1 Flash, instead of through a Claude or ChatGPT subscription. It is off until the person
who runs Pocket turns it on, and it needs three things on the server:

- [OpenCode](https://opencode.ai) installed (`npm i -g opencode-ai`). Pocket drives it with
  `opencode acp`; set `POCKET_ACP_CMD` (and `POCKET_ACP_ARGS`) if it is somewhere unusual.
- `POCKET_ACP_ENABLE=1` and `OPENROUTER_API_KEY` in Pocket's environment, then a restart.
- A working OpenRouter key. A revoked key fails every reply with `User not found`; check one with
  `curl -H "Authorization: Bearer $OPENROUTER_API_KEY" https://openrouter.ai/api/v1/key` (401 = dead).

Nothing in OpenCode's own configuration is required. Since 1.86 Pocket starts each OpenCode process with
its own settings on top of yours (OpenCode merges them): ask-first permissions for edits, commands and
web fetches, Pocket's instructions, and Pocket's question tool. Your own MCP servers, instruction files
and providers stay as they are.

With it on, **OpenRouter** joins the **Agent** section of the model panel. Its model list is OpenRouter's live
catalog of models that can use tools: **Default** (`POCKET_ACP_MODEL`, else DeepSeek V4.1 Flash), the
**Tested** models (the default list plus any in `POCKET_ACP_MODELS`), then everything else marked
**Experimental — unverified**. A model OpenRouter adds shows up without a Pocket update. Experimental
means it may not use tools reliably.

The **Model** list has a search box at the top (1.88), shown for any list of more than 12 models. Type any words of a model's name or maker, such as `kimi`
or `sonnet 5.5`: the list narrows as you type, keeps Default and Tested first and says how many match.
Enter picks the first match and the arrow keys move through the list; on a phone the keyboard opens only
when you tap the box. Escape clears the box, a second Escape closes the panel.

What works the same as Claude Code and Codex:

- Your message shows as soon as you send it, the reply streams with its thinking and each file it reads
  and command it runs as ledger lines, and all of it is there when you reopen the conversation.
- Pocket's instructions reach it like the others (suggested replies, Projects, Files, Tasks, Inbox Watch,
  the Vault, the manual), so a reply that asks you to choose ends with reply buttons.
- Questions arrive as question cards with the options as buttons, through Pocket's own question tool
  (`acp-ask-mcp.mjs`; OpenCode's own question tool cannot reach Pocket over ACP). A push says when one
  is waiting.
- Permissions: **Review actions** shows each command, edit and web fetch as an approval card, with the
  command or file under it; **Full access** answers OpenCode at once so nothing waits.
- **Plan first** (OpenCode's plan mode: no edits), attachments (images are sent as images), the effort
  chip with the chosen model's own levels (OpenCode reports them; Pocket asks at start-up and every six
  hours), Stop, After this reply, the context meter, Results, Search, the Git panel and changes, and
  the `/` list with OpenCode's own commands and skills.
- Each reply shows its cost under it (to four decimals below a cent), its time and how much was read from
  cache. OpenCode reports a running total for the conversation; Pocket shows the change and keeps the
  total, so the cost stays right after a restart.
- A reply has no time limit. It is stopped after 30 minutes with no output, nothing waiting on you and
  no CPU use by the programs it started (`POCKET_STALL_MS`), as Claude Code and Codex replies are; before
  1.156.1 a reply was also cut off after one hour. `POCKET_ACP_TURN_TIMEOUT_MS` sets a hard limit in
  milliseconds for an install that wants one (off by default). An OpenCode
  process with no reply for 20 minutes is closed and reopens with the next message (`POCKET_ACP_IDLE_MS`).
  A stopped reply that the agent has not ended 20 seconds later has its process closed, as Codex's is
  (`POCKET_ACP_STOP_GRACE_MS`); a process that dies between replies is replaced by the next message.

What OpenRouter does not have (Pocket hides these on its conversations):

- **Steer**: a message sent during a reply waits for After this reply.
- **Side chat** and **Branch**, **While you were away** (OpenCode's history has no message times),
  the **Subagents** panel, and the Gmail, Calendar and Drive connectors.
- A reply running when Pocket restarts is not picked up again; the conversation says so, and you send
  it again.

Other points:

- Every reply is billed to the OpenRouter key, per token. OpenCode sends about 23,000 tokens of its own
  instructions with each reply, so even a short one costs a fraction of a cent on DeepSeek.
- Pocket sets the model (and effort) on OpenCode before every reply and checks OpenCode confirmed it. If
  OpenCode does not offer the model or does not switch, the reply stops with that reason instead of
  running on OpenCode's own default model.

### Memory and skills with OpenRouter

OpenRouter conversations use OpenCode's MCP settings. To give them shared memory,
add the MemStem server to OpenCode's `mcp` configuration and a memory-first
instruction file to its `instructions` list. Preserve the existing provider and
permission settings. Use an absolute MemStem executable path and an explicit
vault path. New and reopened agent processes load these settings.

MemStem's search, get, list-skills and get-skill tools provide the shared memories
and skills. When listing skills, omit `scope` to list them all; `all` is a literal
filter. Retrieve a skill by its exact returned title, not its folder name.

Saving these conversations requires MemStem's **OpenCode adapter** (ADR 0055),
which is separate from MCP access and off by default. Enable it only in the
intended vault. It reads OpenCode's SQLite database, backfills existing sessions,
and records the actual provider and model for each assistant response. Changing
models updates the same captured conversation. Exclude Pocket's `data/acp-probe`
directory and other test directories from capture.

See [MemStem's OpenCode setup](https://github.com/Memstem/memstem/tree/main/clients/opencode)
for the configuration examples and verification steps. This requires a MemStem
build containing the adapter; enabling OpenRouter in Pocket alone does not enable
capture. After setup, verify both directions: ask an OpenRouter session to search
a known memory and load a skill, then find a substantive new conversation in
MemStem and check its model tags.

### Antigravity (Google models on your Google plan)

Antigravity is a fourth agent. It runs Google's own command-line tool, the Antigravity CLI (`agy`), signed
in with your Google account, so replies use the Gemini models and the usage your Google AI plan includes
(Pro or Ultra) instead of a per-token key. Pocket talks to it the way an editor would, with
`agy acp` (the Agent Client Protocol), and never reads or copies the sign-in. It is off until the person
who runs Pocket turns it on.

**Read this before turning it on.** Google's Antigravity documentation says any ACP client can launch
the CLI, and its plan FAQ says wrapping `agy` in a third-party app is not supported under consumer plans.
Pocket is your own app on your own server, driving the CLI for you alone, and it is built to stay on the
personal-use side of that line (see [What Pocket will not do with it](#what-pocket-will-not-do-with-it)).
Google can still change what it allows, and the choice to turn it on is yours.

To set it up, on the server and as the user Pocket runs as:

1. Install the Antigravity CLI (1.5 or newer) so `agy` is on the path. Set `POCKET_AGY_CMD` if it is
   somewhere unusual.
2. Sign in once: run `agy acp --login`, open the link it prints, approve it in your browser and paste the
   code back. The sign-in is the CLI's own and stays in its folder.
3. Put `POCKET_AGY_ENABLE=1` in Pocket's environment and restart Pocket.

With it on, **Antigravity** joins the **Agent** section of the model panel.
[Updates](settings.md#help--updates) checks for new Antigravity CLI releases. After an upgrade,
the next message reopens an idle conversation with the selected version.

- **Model.** The list is what your plan lists when Pocket asks the CLI (at start-up, then every six
  hours): Gemini models and whatever else the plan includes. **Default** is the model chosen in
  **Settings → Agents → Default model and effort**, else `POCKET_AGY_MODEL`, each only while the plan lists
  it, otherwise the CLI's own default. A model that needs a higher plan appears after you
  upgrade, with no Pocket update.
- **Effort.** Only the thinking levels the chosen model has. **Default** is the effort chosen in the
  same place when the model has it, otherwise the level that model starts on, and a model with no levels says so and has no choices. Changing to a model without the chosen level
  sets it back to **Default**.
- **Permissions.** **Review actions** shows each command and file edit as an approval card; reading and
  searching files run without asking. **Full access** answers the CLI at once. Pocket never starts the CLI
  with its skip-all-permissions switch.
- **Plan first** uses the CLI's plan mode.

If nobody is signed in, the setup card says so, names the command to run on the server,
and **Check again** reads the sign-in afresh. The model list says **Not signed in**, and a reply that
finds the sign-in gone ends with the same instruction.

What works the same as the other agents: your message shows as you send it; the reply streams with its
thinking, commands and file edits as ledger lines; questions arrive as question cards; attachments
(images are sent as images), Stop, the context meter, Results, Search, the Git panel and changes, reply
buttons, and the `/` list with Pocket's actions and the CLI's own commands. Pocket's instructions reach
it like the others. The MCP servers listed in the CLI's own settings
(`~/.gemini/config/mcp_config.json`, or the file in `POCKET_AGY_MCP_CONFIG`) are passed to each
conversation, so it has the tools your terminal has. Under each reply Pocket shows tokens and time, not a
cost: the plan is billed by Google, not per token.

A message sent while a reply runs goes into that reply, as **Steer** does elsewhere. When the CLI leaves
a command running in the background, the reply stays open until the command reports back and the agent has
finished the steps after it, or until it goes quiet. An approval or a question it asks in that time waits for you
however long you take; waiting on you is not going quiet. After a background command, a reply shows **Response ready**
a few seconds after the agent's last words, the time Pocket gives it to start another step.

#### What Pocket will not do with it

Antigravity is attended only: every message is one a person sent. Pending [conversation notes](conversation-notes.md) automatically accompany the next message you send.

- No queue. There is no **After this reply** and no **Queue** panel on its conversations.
- No automatic retry after a usage limit. The reply ends with the reason and you send again later.
- Check-backs, job keys, Inbox Watch and coordination wakes never start an Antigravity reply (a job key can't be made for it), and a handoff
  to Antigravity starts only when you press **Start**.
- One Google account, the one signed in on the server. Pocket has no account switching for it.
- No API keys: Pocket removes `GEMINI_API_KEY`, `GOOGLE_API_KEY` and the Vertex switch from the CLI's
  environment so a reply cannot fall through to paid API billing.
- Extra arguments in `POCKET_AGY_ARGS` are passed to `agy acp`, except the two that would change who the
  client says it is or skip permissions, which Pocket drops and logs.

It also lacks what OpenRouter lacks: **Side chat**, **Branch**, **While you were away**, the
**Subagents** panel, the Gmail, Calendar and Drive connectors, Conductor starts, and picking up a reply
that was running when Pocket restarted. **Pause all** stops a running Antigravity reply like any other.

The conversation’s usage panel reads the Antigravity CLI’s **/usage** report on demand (CLI 1.1.11 or later). It shows the percentage used and reset times for the model’s shared quota group. If Pocket cannot match the model to a group or read the limits, the panel explains why.

## Claude Code, Codex, OpenRouter and Antigravity in Pocket

Since 1.86 every feature is built for every agent, and since 1.87 Codex has what it lacked against Claude Code.
What still differs is what an agent itself cannot do, or what Pocket holds back on purpose (Antigravity's
unattended work); Pocket hides those on its conversations.

| | Claude Code | Codex | OpenRouter | Antigravity |
|---|---|---|---|---|
| Where conversations live | Transcripts in `~/.claude/projects/<folder>/<id>.jsonl` | Codex's own store under `CODEX_HOME` (`~/.codex`), read through `codex app-server` | OpenCode's own store, read through `opencode acp` | The Antigravity CLI's own store, read through `agy acp` |
| Id in Pocket links | The session UUID (`#/chat/<uuid>`) | `cx:` plus the thread id | `acp:` plus OpenCode's session id | `agy:` plus the CLI's session id |
| Process kept between replies | One `claude` process | One app-server, which holds the thread's writer lock | One `opencode acp`, closed after 20 minutes idle | One `agy acp`, closed after 20 minutes idle |
| Same conversation open elsewhere | Pocket refuses to send for 45 seconds after another app wrote to it | Pocket cannot send while code-server or a terminal holds the thread; release it there first | — | — |
| Models | Pocket's catalog, narrowed by Settings, `POCKET_CLAUDE_MODELS` and the managed policy | The CLI's own list | OpenRouter's live catalog of models that use tools | What your Google plan lists |
| Plan first | Not offered | Offered | Offered (OpenCode's plan mode) | Offered (the CLI's plan mode) |
| Automatic model choice (Assistant mode) | Yes | No | No | No |
| Auto-continue after a usage limit | Yes | Yes (1.87) | Yes, for OpenRouter's rate limits (1.87) | No: you send again |
| Under each reply | Its cost and time | Tokens used and time (Codex is billed by plan, not per token) | Its cost, time and cache share | Tokens used and time |
| Changed files | Before and after for each edit | Each edit's diff (1.87) | Before and after for each edit (1.87) | Before and after for each edit |
| Plan checklist | From TodoWrite | From Codex's plan updates, when it sends them (Codex 0.156 does not) | From OpenCode's plan | From the CLI's plan |
| `/` commands | Claude Code's (compact, context, recap, init, code review…) | compact, review, recap, context (1.87) | OpenCode's own commands and skills | The CLI's own commands |
| Steer | Yes | Yes | No | Yes |
| Side chat, Branch, While you were away, Subagents | Yes | Yes | No | No |
| Queue, check-backs, jobs and other unattended starts | Yes | Yes | Yes | No |
| Skill line inserted by the spark | `Use the /name skill.` | `Use the $name skill at <path>.` | `/name` | `/name` |
| Rename with name sync on | Written to the transcript as Claude Code's own rename record | Set as the thread's name | Pocket's name only | Pocket's name only |

Questions, approvals, trusted read-only actions (Review actions), attachments, the context meter, search,
titles, Results and file cards work for all four.

## How it works

### Sessions, transcripts and the list

Pocket keeps no chat database. The conversation record is the agent's own: Claude Code transcripts
(`POCKET_SESSION_ROOT` overrides the folder, for isolated tests) and Codex's thread store. That is why a
session started in a terminal or in code-server shows in the list, and why a conversation started in
Pocket can be continued there with `claude --resume`. When another app writes to a Claude transcript,
the conversation shows **Activity elsewhere** for 45 seconds and its replies stream into an open view.
Recent writes alone cannot prove that work is still running, so that state is marked unconfirmed. Only a
message counts: the bookkeeping the CLI adds when its process closes (its cost total, the last prompt) leaves
**Response ready** and the conversation's place in **Attention** as they were.

The list holds the 200 most recently updated conversations, plus every pinned, running, waiting or
queued one. It is checked every five seconds while the app is visible. If no fresh answer arrives for
15 seconds, the list says **Status unavailable. Showing the last saved list.**

Some transcripts are folded or left out:

- Older resume copies of a Claude session (same title, same workspace) fold into the newest one, unless
  pinned or running. Branches never fold.
- Transcripts with no message from you and no summary (hook runs, subagent scratch) are left out unless
  pinned or running.
- Conversations in `/tmp/` workspaces are left out unless pinned or running.
- Codex subagent threads are not listed.

OpenRouter conversations come from OpenCode's own list, which Pocket reads folder by folder (OpenCode answers only
the newest 100 of a folder's project). The read has bounds. The conversation list waits for it
at most 2 seconds, so a slow program holds up the Claude Code and Codex rows by no more than that; the read goes on and a later poll
shows its result. A read ends after 25 seconds, and a folder that did not answer by then keeps its last rows. Pocket
asks about 32 folders at most: folders with a process running now, your home folder and Pocket's own folder first, then
the rest, most recently used first. A conversation the program no longer has is dropped from the list when its folder
answered in full (or the answer reaches back past it), or when its folder is gone; it stays while its folder was not
read, or when a cut answer may simply not reach it. A session that was never used (OpenCode's default title,
*New session* and a time, with no change since) is not listed unless Pocket started it, so another program that makes
empty sessions in a folder does not fill the list (1.122.1). OpenCode still counts them in its own answer of 100 per
folder, so an older conversation in such a folder that Pocket did not start may not be reached. One more limit: a conversation started before 1.122.0 in a
folder inside a git repository that Pocket has not otherwise asked about stays out of the list until a new conversation
starts in that folder (it still opens from its link).

### Titles

A row's title is, first to last: your rename; Pocket's updated title; the agent's own title (Claude
Code's generated title, or the Codex thread's name); Pocket's generated title; the opening request (its first 300
characters; the conversation itself keeps all of it).
With **Sync names with code-server** on, a rename recorded in the Claude transcript (made in Pocket,
Claude Code or code-server) comes before all of them. A branch is titled *Branch: <instruction>* until it
has a generated title.

These settings are in **Settings → Conversations** and apply to the whole install:

| Setting | Default | What it does |
|---|---|---|
| **Sync names with code-server** | Off | Shares names with Claude Code itself. A rename in Claude Code or code-server shows in Pocket; a rename in Pocket is appended to the transcript as Claude Code's own rename record (or set as a Codex thread's name). Clearing a rename in Pocket clears only Pocket's name. |
| **Short titles** | On (`POCKET_AUTO_TITLES=0` starts it off) | Asks a small model for a 3 to 7 word title for conversations named only by their opening request, active in the last 14 days, one at a time. A conversation with no message to title keeps *(untitled conversation)*. |
| **Keep titles up to date** | On | After a reply run from Pocket ends, a conversation that grew by four of your messages or about 8,000 characters, at least ten minutes (`POCKET_LIVE_TITLE_GAP_MS`) after its last check, is shown to the same model, which keeps the title or writes a better one. A rename is never touched. |
| **Catch-up summary** | On | The While you were away summary. |
| **Model for titles and summaries** | Automatic | **Automatic: Claude first, then Codex**, **Claude · Haiku** (`claude -p --model haiku`, no tools, nothing saved) or **Codex · GPT-6-Luna** (`codex exec --ephemeral`, read-only). |

Calls run on that CLI's own sign-in. A Claude title costs about 400 tokens; Codex sends about 25k tokens
of built-in instructions with every call. `POCKET_TITLE_CLAUDE_MODEL` (default `haiku`) and
`POCKET_TITLE_CODEX_MODEL` (default `gpt-6-luna`) change the models. When the managed policy blocks the
Claude title model, the cheapest model the policy allows is used. Generated titles live in
`session-meta.json`, never in a transcript. Turning titles off also hides those already made.

### How search works

With [MemStem](https://github.com/Memstem/memstem) running beside Pocket (`POCKET_MEMSTEM_URL`, default
`http://127.0.0.1:7821`), search uses its keyword and meaning index of every Claude Code and Codex
session and returns up to 15 conversations. Results that match only by meaning say **Related**. The
section notes *Searched every conversation by wording and meaning (MemStem).* `POCKET_MEMSTEM=0` turns
this off.

Without a healthy MemStem, Pocket searches the listed conversations itself for the exact phrase, newest
first, for up to six seconds and up to 15 results, and says how many it covered (*Exact phrase in 120 of
the 200 most recent conversations, newest first.*).

Find in conversation (Ctrl/⌘ F) searches the open conversation's whole transcript, not only what is
rendered.

### Start links

A start link is a briefing handed to Pocket by an agent or a job. Opening `#/start/<id>` while signed in
opens an unsent conversation of its own (`#/new/<id>`) with the briefing in the box and the agent the link
names selected. The link's folder wins over the default workspace: it is selected when it is one of the
listed workspaces and filled in as a custom path when it is not. Nothing starts until you press Start. A
link that has expired shows *That start link has expired.*

A start link made from a web page in [Pocket for Chrome](browser-bridge.md#what-is-on-the-page) can come with the page's
text and a screenshot. They open as attachments on the unsent conversation, and you can remove either before Start.

On a computer each unsent conversation has a tab, named after the link's title or the briefing's first
line, so you can open several (**More options** on one Inbox alert, then on another) and send
them in any order. Starting another, or pressing the plus for a plain New conversation, never replaces
one you have not sent. Each keeps its own text, agent, workspace, model and attachments; it starts from
New conversation's model and effort. Sending it replaces the tab with the conversation's. Closing the
tab keeps what you typed: opening the same link again (from the Inbox, say) brings it back as you left
it. An Inbox alert's own sheet can also start its conversation directly, with your instruction, model and
effort, without the draft (see [Read the Inbox](inbox-watch.md#read-the-inbox)).

A [handoff](conversation.md#hand-off-to-a-fresh-conversation) is a start link an agent writes from a conversation. It shows as a card
in the reply, and it starts once.

Links last 7 days by default (1 to 30), hold up to 20,000 characters of text and a 160-character title,
and are kept in `starts.json`, at most 500, oldest dropped first. A `starts.json` that does not hold valid JSON
when Pocket starts (a hand edit, a file damaged by a power cut) is kept beside it as
`starts.json.corrupt-<time>` and named in the server log, and the list starts empty; to get the old links
back, stop Pocket, fix the kept copy and move it back to `starts.json`.

### Processes and limits

Each Claude conversation keeps a `claude` process and each Codex conversation an app-server between
replies, so working context and background jobs continue. A process closes after
`POCKET_IDLE_CLOSE_MS` with no reply and no background job (default one hour). At most
`POCKET_MAX_PROCESSES` (default 8) are kept; starting another closes the longest-idle one. When a message
needs a new Claude process (you picked another model, effort or permission mode, for example), the old one
is closed first, so that reply can take a few seconds longer to start. A reply with
no output, nothing waiting on you and no CPU use by its programs for `POCKET_STALL_MS` (default 30
minutes) is stopped. See [operations](../operations.md) for restarts and recovery.

On a Linux server Pocket can also hold what conversations run to a share of the computer (`POCKET_LIMITS=1`,
1.183; off by default), so a render or a build in one conversation leaves Pocket and the other conversations
responsive. All conversations share a CPU and a memory ceiling, and each has a memory ceiling of its own. Work
over the CPU ceiling slows down. A program over a memory ceiling is stopped (it ends with "Killed" or exit 137)
and the conversation stays open. See [operations](../operations.md#limits-on-what-conversations-run) for what is
covered and what it needs.

### Settings and environment

| Variable | Effect |
|---|---|
| `POCKET_DEFAULT_CWD` | Workspace New conversation preselects. |
| `POCKET_LOCK_CWD` | `1` starts every conversation in `POCKET_DEFAULT_CWD`. |
| `POCKET_CLAUDE_MODEL`, `POCKET_CLAUDE_EFFORT` | Pocket's Default for Claude replies (the model counts only while it is offered, and follows its family forward to the newest version). Unset: the CLI's own settings. A choice saved in **Settings → Agents → Default model and effort** wins over each of these. |
| `POCKET_CODEX_MODEL`, `POCKET_CODEX_EFFORT` | Pocket's Default for Codex replies; the model follows its family forward (`gpt-6-sol` runs GPT-6.1 Sol once Codex lists it). `POCKET_CODEX_EFFORT` takes `low`, `medium`, `high`, `xhigh`, `max` or `ultra`; `ultra` works only with a model that offers it. A choice saved in **Settings → Agents → Default model and effort** wins over each of these. |
| `POCKET_CLAUDE_MODELS` | Claude models offered until a list is saved in Settings. |
| `POCKET_CLAUDE_MANAGED_DIR` | Where to read Claude Code's managed settings, if not the system folder. |
| `POCKET_CODEX` | `0` hides Codex even when installed. |
| `CLAUDE_BIN`, `CODEX_BIN`, `CODEX_HOME` | The CLIs and Codex's home, if not found automatically. |
| `POCKET_RETRY_BUFFER_MS` | Wait after a usage-limit reset before auto-continuing. |
| `POCKET_APPROVAL_MODE`, `POCKET_ALLOW_FULL_ACCESS` | Default permissions, and whether Full access is allowed. |
| `POCKET_LIMITS` | `1` holds what conversations run to shared CPU and memory limits (Linux with systemd). |
| `POCKET_LIMIT_CPUS`, `POCKET_LIMIT_MEMORY_GB`, `POCKET_LIMIT_SESSION_MEMORY_GB` | The limits: CPUs and memory for all conversations together, and memory for one. Unset: 75% of the CPUs, 40% of the memory, and two thirds of that. |
| `POCKET_PUBLIC_URL` | Public address used for start-link URLs. Without it, the address you last signed in from. |

Files in `POCKET_DATA_DIR` (the Pocket Code directory unless set): `session-meta.json` (names, pins
and their order, reviewed markers, generated titles, last outcomes), `saved-prompts.json`,
`starts.json`, `mutes.json`, `pocket-settings.json` (title settings, the Claude model list),
`usage-state.json` and `codex-usage-state.json` (last observed usage). Tabs, split panes, filters,
hidden conversations, drafts and per-conversation chip choices stay in each browser. A `session-meta.json`
or `pocket-settings.json` that does not hold valid JSON when Pocket starts (a hand edit, a file damaged by
a power cut) is kept beside it as `<name>.corrupt-<time>` and named in the server log, and Pocket starts
without it: no names or pins, or the default settings. To get it back, stop Pocket, fix the kept copy and
move it back.

## For agents

There is no command to start, pin, rename or hide a conversation for the user; those are done in the
app. What an agent can do:

**Hand the user a briefed New conversation.** When a job or alert should end in the user starting work,
create a start link. It never starts anything by itself.

```bash
node scripts/pocket-start.mjs add --text "Review the failed backup on the web server and propose a fix." \
  --dir ~/projects/website --provider claude --title "Backup failed" --ttl-days 3
# prints https://pocket.example.com/#/start/3f9a1c0b2d4e (or /#/start/<id> when Pocket knows no public address)
node scripts/pocket-start.mjs add --file - --json < briefing.md   # briefing from stdin; JSON with id, path, url, expiresAt
node scripts/pocket-start.mjs show 3f9a1c0b2d4e                   # the stored briefing; exit 2 if expired
```

Run it from the Pocket Code directory, on the same machine as the server. It reads `cli-url` and
`cli-token` from the data directory and gives up after 30 seconds without an answer. `--dir` must be a
full path; `--provider` is `claude` or `codex`. Pair it with `pocket-notify --url /#/start/<id>` so a push
opens the briefing. The same request is `POST /api/start` with `{text, directory, provider, title,
ttlDays}` over loopback with `Authorization: Bearer <cli-token>`.

**Voice pilot.** An operator may configure an owner-approved integration using a
dedicated loopback capability and named workspaces. It requires a model and effort
for new work and starts in **Review actions**. If a live non-secret question needs
an answer, the integration can submit that answer to the waiting turn. Native
approval requests continue through [Questions and approvals](approvals.md).

**Explain where a conversation is.** A Claude conversation's transcript is
`~/.claude/projects/<folder>/<id>.jsonl`, where `<id>` is the id in the Pocket link; a Codex
conversation's id in Pocket is `cx:` plus the thread id. Link the user to `/#/chat/<id>`.

**Change models or titles only when asked.** The Claude model list, title settings and name sync apply
to every device. Point the user to **Settings → Agents** or **Settings → Conversations**, or,
for a provisioned install, set `POCKET_CLAUDE_MODELS` and restart Pocket.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| *Held until a background job finishes* | You switched Claude accounts while a job the agent left running (a build, a watcher) was still going, so its process kept the earlier sign-in. | Nothing to do: the message sends by itself on the new account when the job finishes. **Stop background jobs and send now** ends the job and sends it at once; the Queue shows the same choice. |
| *This conversation is being used in another app right now (code-server or a terminal).* | Another app wrote a Claude reply to this transcript in the last 45 seconds. | Wait for that reply to finish, then send again. |
| *This thread is open in another surface (code-server or a terminal). Close it there to send from Pocket.* | Another app holds the Codex thread's writer lock. | Close the thread there. In the other direction, use **Close conversation process** in Pocket before continuing in code-server. |
| *invalid project directory* or **Choose a workspace above** | The custom path is not an existing folder on the server. | Pick a listed workspace or enter a full server path. |
| *codex not available on this box* | Codex is not installed or `POCKET_CODEX=0`. | Install the Codex CLI (or set `CODEX_BIN`) and restart Pocket. |
| *Codex conversations are temporarily unavailable.* above the list | Pocket could not list Codex threads; Claude conversations still show. | Wait for the next check; if it persists, check the Codex CLI on the server. |
| A reply says the model *is not offered in Settings* or *is blocked by this computer's Claude Code policy* | The chosen model is not offered. | Choose another model, or offer it in **Settings → Agents**. |
| *Choose a Claude model from the model panel, then send again.* | An old tab sent a Codex model to Claude (or the reverse). | Pick a model from the model panel. |
| **Start request not yet confirmed** | The start was sent but the answer was lost. | **Retry start** (it cannot start a duplicate) or **Discard start**. |
| **Not sent:** and a reason, above the message box | The server could not start the conversation or the reply (a full disk, a missing folder). Nothing ran. | Fix what the reason names, then **Start** again; in a conversation, **Retry same message** or **Edit message**. |
| **Status unavailable** or **Status unconfirmed. Reconnecting…** | The list check failed or is older than 15 seconds. | Wait, or use **Refresh**; work on the server continues. |
| *Could not search inside conversations.* | The search request failed or timed out. | **Try again**. |
| No generated titles | Titles are off, or neither CLI is installed and signed in (Settings shows the reason). | Turn on **Short titles**, or sign the CLI in. |
