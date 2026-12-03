<!-- manual
checked: 1.145.0
sources: chat-assignments.mjs, scripts/pocket-agent.mjs, skills/pocket-agents/SKILL.md, specialist.mjs, schedule.mjs, public/specialists.js, server.mjs, job-keys.mjs, inbox.mjs, inbox-watch/inbox_monitor/engine.py
-->
# Pocket Agents

On desktop, choose **Agents** beside **Chats** to show the roster while keeping your current work open. When an agent has active background runs, the count badge on **Agents** is mirrored on each running agent's row in both the rail and the full **All agents** roster, alongside a live running count, and inside that agent's **⋯** menu on **Assignments**. Select an agent to open its dashboard in a side pane. **Upcoming work** lists scheduled, event-triggered, held and paused assignments. Active runs link to their conversations. **Recent activity** shows the last five chats and finished runs, with **Full history** for older work. **Run settings** shows the engine, model, reasoning level and profile permissions. An assignment can override the profile’s permissions. Use **Open chat** to resume the latest conversation or your first-message draft. You can keep typing in the original session while the agent is open. The arrow beside each agent opens it in a separate browser tab. Its chat header shows the avatar selected in its settings. Agent-managed conversations are marked with the agent icon and an **Agent · Name** label in **Chats**, and with a dashed frame and the agent icon in the desktop tab bar so you can tell them apart from conversations you run yourself. If the agent has no conversations yet, type its first message. Pocket saves an unfinished first message on this device.

To add an agent, choose **Create agent**, or ask for one in a conversation (see [Ask a conversation to create one](#ask-a-conversation-to-create-one)). Give the agent a name, avatar, role and standing instructions. Choose an available engine, model, reasoning level and permission mode, or keep the defaults. The engine default is the first available in the install’s standard order. Model and reasoning defaults follow that engine’s normal Pocket settings. Pocket creates the workspace. You can edit these details later under **⋯ → Agent settings**. Links follow the agent across a rename.

Choose **Ask an agent** in an ordinary conversation to start a separate conversation with a specialist. On a phone or when the workspace has no room for another pane, the agent opens in a new browser tab. The **Ask an agent** button on workspace pages such as Inbox uses the same preference. To always use a browser tab on this device, choose **Settings → Agents → Open agents → In a new browser tab**. In the agent chat, **⋯** offers the dashboard, a new conversation, assignments, history and settings.

### Ask a conversation to create one

In a Claude Code or Codex conversation, ask for the agent you want ("make me an accounting agent that reviews past-due
invoices every morning"). The conversation writes its name, role and standing instructions, creates it with
`pocket-agent`, and proposes its first assignment as a link to the assignment form. Tap **Assign** to start it, or edit
it first. The agent shows under **Agents** at once; change anything later under **⋯ → Agent settings**.

- Only a message you sent can lead to an agent being created or changed. A reply started by a job, a check-back, the
  queue, a retry or a coordination wake is refused, and so is a terminal or code-server. So is a conversation that a job
  or an assignment has run in, because what it sent could be steering it.
- The agent never gets more access than the reply that created it. A conversation running with Review actions creates
  an agent with Review actions, even if the installation defaults to Full access. To edit an agent whose profile or assignments use Full access, use a Full access conversation or open the agent’s settings.
- One reply creates at most three agents, and a name already in use is refused.
- Creating an agent starts nothing: it runs when you write to it or tap **Assign**. Archiving and deleting stay with you.
- Each create and change is recorded in Pocket's automation log with the agent, the conversation and the field names,
  never the instructions.

## Assign work

Choose the agent and describe the task. A conversation can propose a recipient, task and schedule in a link. Review the form and choose **Assign** to authorize the work. The source conversation links to the assignment result. Each run has its own native conversation, so you can keep talking to the agent while it works.

You can set up work in the conversation. Ask the session to arrange the assignments. It can group up to three, explain what each does, and give you one **Assign work** reply. Send that reply, or type “set this up” when the latest reply has one assignment offer. Pocket saves the assignments using your signed-in message. If the chat says “Work assigned” and cannot confirm delivery of the reply, the assignment is already saved. Open the agent’s **Assignments** to check its status. A webhook goes straight into Vault under the name shown. For a lost address, ask the original conversation to reconnect the assignment, or give another conversation its exact task. This replaces the old address and preserves the assignment and its history. Each Vault item keeps the installation’s normal command-use policy.

For a single task in an open conversation, you can also give the complete instruction in one message, such as “Have Sam review the incoming report when a webhook arrives.” If two existing agents share a name, use the agent ID in place of the name. For a webhook, Pocket picks a Vault name and the session can look it up. For example, `Assign Sam now: Review last week’s search traffic.` Or use `Assign Sam by webhook search-review: Review the incoming report.` The latter stores the private address as the Vault token `search-review`.

### When it runs

Choose **When** in the form:

- **Run now** or **Once** at a time you pick.
- **On a repeating schedule.** Pick a start time and time zone, then one of these patterns:
  - **At set times on chosen days.** Add as many times as you like, for example 8:00 AM, 12:30 PM and 5:00 PM. Pick the days with the weekday buttons.
  - **Every few minutes, hours, days or weeks.** Choose any number. For minutes and hours you can limit runs to certain hours and weekdays, for example every 30 minutes from 8:00 AM to 6:00 PM on weekdays. Runs count from the start time, so every 2 weeks from a Tuesday runs on alternate Tuesdays.
  - **Monthly.** Choose dates (1, 15), the last day of the month, or a weekday such as the second Tuesday or the last Friday, at one or more times.
  - **Custom rule (cron).** Write one five-part cron rule per line: minute, hour, day of the month, month, weekday. `L` is the last day, `5L` the last Friday and `2#1` the first Tuesday. When both a date and a weekday are given, a run happens on either, as in standard cron.

  You can add an end date. The form shows the schedule in words and its next three runs as you type. Times follow the wall clock in the chosen time zone, so 9:00 AM stays 9:00 AM after a clock change. A time that a clock change skips, such as 2:30 AM in spring, runs an hour later that day. When the server was off, missed runs become one run at the next start, not a burst.
- **When an email arrives.** Fill in any of From, Subject contains, Subject or text contains, Sent to and Gmail label, and tick **Has an attachment** if you need one. Separate choices with commas, for example `billing@example.com, ap@example.com`. Every field you fill in must match, and the match ignores case. Mail you sent yourself is skipped unless you tick **Include mail I sent**. Inbox Watch reads the mail, so this needs Inbox Watch on, and a run starts after its next check. Only mail from the last two days that is not spam or trash counts. See [Email triggers](inbox-watch.md#email-triggers).
- **When Inbox Watch sends an entry.** Choose an entry kind and words that must occur together in its title. The match ignores case. A retry of the same event ID can appear as a fresh Inbox card after 24 hours and still counts as one event for the assignment. A different event ID can queue another run with the same title.
- **When another assignment finishes.** Choose any assignment of any agent, and whether to start when it finishes, when it fails, or either way. The new run receives the finished run's summary and a link to its conversation. An assignment cannot follow itself. A chain stops after five steps in a row, which also ends loops.
- **When a program calls its webhook.** When you save, Pocket shows a private address once, with a Copy button and an example `curl` command. A script, cron job or service on this server sends a `POST` to it, and what it sends (up to 16 KB of JSON) reaches the agent as data. Add an `Idempotency-Key` header or an `id` field and a repeated call counts once. The address works only from this server, the way a job key does. A service elsewhere can reach it through a relay you run on this server. **New webhook address** on the assignment replaces the address and stops the old one.

The owner's task supplies the instructions. An email, Inbox entry, webhook body or earlier run supplies the data, which the agent is told not to follow as instructions. Existing mailbox access and Vault policies apply. Each assignment queues up to 50 waiting events. When the queue is full, newer events are refused until runs catch up. A paused assignment ignores new events, and a webhook call to it gets `409`.

### Change an assignment

Choose **Edit** on an assignment to change its task, schedule, trigger, time zone or permission. Its history stays. Editing a completed **Run now** assignment keeps it complete. If a schedule has an exact cutoff, the form shows it in the schedule’s time zone. Keeping the same end date preserves that cutoff. When you change the trigger, events already waiting for the old one are dropped. A webhook keeps its address when you edit it.

Each agent has two background slots. The installation has four by default. A due occurrence waits while an assignment or all slots are busy. Missed scheduled starts coalesce. An approval or question appears in the run conversation. Use the assignment controls to pause future starts, resume, or cancel an active run. **Pause all** and the installation’s unattended limits govern manual and automatic runs. Antigravity supports owner chat only.

A conversation handoff starts with that conversation’s permission choice. The owner can override it or select the agent setting. The install-wide Full access restriction and each Vault item’s own policy still apply. Results and discussions use Pocket’s native transcript capture. Where MemStem is configured, agents can search and read previous runs.

Archiving an agent pauses its assignments and preserves history. Running conversations can finish. Active names must be unique when you create, rename or restore an agent. After restoring it, resume each assignment you want to enable.

## Installation and pilot migration

The operator enables this feature with `POCKET_SPECIALISTS=1`. `POCKET_SPECIALIST_INSTALL_SLOTS` sets the install-wide background slot limit. Use one daemon per data directory. Before upgrading a pilot installation, back up its private data, including `specialists.json`, the agents directory, job runs and session metadata. The new release atomically migrates Sam's profile, chats, assignments and permissions. Its stable ID and stored job keys keep existing history and links working. For a downgrade, stop scheduling and retain a copy of all new data before restoring the original pilot store with the earlier release. A locked-folder installation retains Sam's original folder. A separate agent requires its own permitted workspace.

Sam supports both general assignments and the [Search Console keyword check](automation.md#named-seo-agent-pilot). Existing pilot checks retain their saved next run. Daily checks created before time zones were recorded repeat every 24 hours.

For GA4 channel reports, bind `POCKET_GA4_VAULT` to the service account already authorized for the property. Optional delegation uses `POCKET_GA4_SUBJECT`. For paid Search campaign reports, bind `POCKET_GOOGLE_ADS_VAULT` to an existing Ads credential. Set `POCKET_GOOGLE_ADS_MANAGER=1` only when access uses that manager account. The reporting command takes explicit dates and a GA4 property or Ads customer. Google Ads spend and conversions come from the paid Search report. A dated rank observation should identify the keyword, location and device.
