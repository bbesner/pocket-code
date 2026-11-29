<!-- manual
checked: 1.130.3
sources: specialist.mjs, public/specialists.js, server.mjs, job-keys.mjs, inbox.mjs
-->
# Pocket Agents

On desktop, choose **Agents** beside **Chats** to show the roster while keeping your current work open. Select an agent to open its latest conversation in a side pane. You can keep typing in the original session while the agent is open. The arrow beside each agent opens it in a separate browser tab. Its chat header shows the avatar selected in its settings. If the agent has no conversations yet, type its first message. Pocket saves an unfinished first message on this device.

To add an agent, choose **Create agent**. Give the agent a name, avatar, role and standing instructions. Choose an available engine, model, reasoning level and permission mode, or keep the defaults. The engine default is the first available in the install’s standard order. Model and reasoning defaults follow that engine’s normal Pocket settings. Pocket creates the workspace. You can edit these details later under **⋯ → Agent settings**. Links follow the agent across a rename.

Choose **Ask an agent** in an ordinary conversation to start a separate conversation with a specialist. On a phone or when the workspace has no room for another pane, the agent opens in a new browser tab. The **Ask an agent** button on workspace pages such as Inbox uses the same preference. To always use a browser tab on this device, choose **Settings → Agents → Open agent chats → In a new browser tab**. In the agent chat, **⋯** offers a new conversation, assignments, history and settings.

## Assign work

Choose the agent and describe the task. A conversation can propose a recipient, task and schedule in a link. Review the form and choose **Assign** to authorize the work. The source conversation links to the assignment result. Each run has its own native conversation, so you can keep talking to the agent while it works.

Choose **Run now**, a one-time start, a daily time in the selected time zone, or an **Inbox Watch** event. For an event, choose an entry kind and words that must occur together in its title. The match ignores case. A matching worker delivery after the assignment is enabled queues one run. A retry of the same event ID can appear as a fresh Inbox card after 24 hours and still counts as one event for the assignment. A different event ID can queue another run with the same title. The owner’s task supplies the instructions. The delivered message supplies the data. Existing mailbox access and Vault policies apply.

Each agent has two background slots. The installation has four by default. A due occurrence waits while an assignment or all slots are busy. Missed daily starts coalesce. An approval or question appears in the run conversation. Use the assignment controls to pause future starts, resume, or cancel an active run. **Pause all** and the installation’s unattended limits govern manual and automatic runs. Antigravity supports owner chat only.

A conversation handoff starts with that conversation’s permission choice. The owner can override it or select the agent setting. The install-wide Full access restriction and each Vault item’s own policy still apply. Results and discussions use Pocket’s native transcript capture. Where MemStem is configured, agents can search and read previous runs.

Archiving an agent pauses its assignments and preserves history. Running conversations can finish. Restore the agent to chat again, then resume each assignment you want to enable.

## Installation and pilot migration

The operator enables this feature with `POCKET_SPECIALISTS=1`. `POCKET_SPECIALIST_INSTALL_SLOTS` sets the install-wide background slot limit. Use one daemon per data directory. Before upgrading a pilot installation, back up its private data, including `specialists.json`, the agents directory, job runs and session metadata. The new release atomically migrates Sam's profile, chats, assignments and permissions. Its stable ID and stored job keys keep existing history and links working. For a downgrade, stop scheduling and retain a copy of all new data before restoring the original pilot store with the earlier release. A locked-folder installation retains Sam's original folder. A separate agent requires its own permitted workspace.

Sam supports both general assignments and the [Search Console keyword check](automation.md#named-seo-agent-pilot). Existing pilot checks retain their saved next run. Daily checks created before time zones were recorded repeat every 24 hours.

For GA4 channel reports, bind `POCKET_GA4_VAULT` to the service account already authorized for the property. Optional delegation uses `POCKET_GA4_SUBJECT`. For paid Search campaign reports, bind `POCKET_GOOGLE_ADS_VAULT` to an existing Ads credential. Set `POCKET_GOOGLE_ADS_MANAGER=1` only when access uses that manager account. The reporting command takes explicit dates and a GA4 property or Ads customer. Google Ads spend and conversions come from the paid Search report. A dated rank observation should identify the keyword, location and device.
