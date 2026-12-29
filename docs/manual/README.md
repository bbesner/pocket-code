# Pocket Code manual

Pocket Code puts your Claude Code, Codex, OpenRouter and Antigravity conversations in a browser
and on your phone, running on your own server. This manual is the shared knowledgebase for Pocket
Code: it explains each feature — what it does, how to turn it on, how to use it, how it works
underneath and what to do when it misbehaves. It is written for the person using Pocket and for
the AI agents working beside them, and both read the same pages.

New here? Start with [Getting started](getting-started.md).

A *conversation* is one agent session that Pocket runs for you; the app and this manual say
conversation.

## Pages

| Page | What it covers |
|---|---|
| [Getting started](getting-started.md) | Install, sign in, add Pocket to a phone, Developer and Assistant mode, a first conversation |
| [Feature reference](features.md) | Every feature in one place: what it does, how it works, where it is controlled, the agent commands, the environment variables and a glossary |
| [Conversations](sessions.md) | Start, find, resume and close conversations; agent, workspace, model, effort and permissions; saved prompts; usage and limits |
| [Working in a conversation](conversation.md) | The message box, attachments, slash commands, reply buttons, results, changed files, Git, steering and the queue, side chat, Branch, subagents |
| [Questions and approvals](approvals.md) | Questions from the agent, Review actions and Full access, action approvals, trusted rules |
| [Desktop and phone](desktop-and-phone.md) | The desktop workspace, split view and dock, the phone layout, compact views, keyboard shortcuts |
| [Settings](settings.md) | Every section of Settings, the Layout switch, a page for each feature, usage, and where each preference is stored |
| [Projects](projects.md) | Project cards, checklists, reminders, Conductor mode (the top model leads a project's work) and the `pocket-board` command |
| [Files](files.md) | The Files library, sharing and publishing, and the `pocket-docs` command |
| [Tasks](tasks.md) | To-dos with due times, reminders and a Start button, and the `pocket-tasks` command |
| [Conversation notes](conversation-notes.md) | Send notes between conversations across engines and follow delivery |
| [Coordination](coordination.md) | Which conversation holds staging or a deploy, who is waiting, and the `pocket-coord` command |
| [Connected browsers (Pocket for Chrome)](browser-bridge.md) | Connect the Pocket for Chrome extension to see what is waiting, attach a page or a screenshot (`Alt+Shift+S`), give a conversation control of a tab, all of Chrome or an agent browser (including on a new conversation), and update the extension |
| [Jarvis control](jarvis-control.md) | Give one conversation control of one of your own computers through Jarvis, from the Pocket control button in Jarvis there; the strip in the message box, Activity, taking back control, and the `pocket-jarvis` command |
| [Agents](agents.md) | Build named specialists with their own instructions, model and workspace; chat beside your work; assign repeating schedules, email triggers, Inbox Watch triggers, webhooks and chained runs |
| [Automation](automation.md) | Pause all, check-backs (a conversation looks again later), job keys (a script on the server starts a reply, and a conversation can ask you to allow one), who started a reply, and limits on work that runs without you |
| [Inbox Watch](inbox-watch.md) | Alerts, digests and look-aheads from your mailbox, setup, and the `pocket-inbox` command |
| [Gmail, Calendar and Drive](google.md) | Using Google through each agent's connectors, and the drafts-first rule |
| [Vault](vault.md) | Credentials agents use by name, approvals, what the Vault does not stop, and the `pocket-vault` command |
| [Voice](voice.md) | GPT-Live calls, numbered tabs and video tests (beta) |
| [For agents](for-agents.md) | How Pocket runs agents, the instructions and skills it gives them, and the commands they can use |

Running a server rather than using one: [Install](../install.md) takes a machine to a running Pocket
Code, and [Operations](../operations.md) covers upgrades, restarts, backups and recovery.
[SECURITY.md](../../SECURITY.md) explains the security model and how to report a problem.

## Common questions

| Question | Answer |
|---|---|
| What can Pocket Code do, and where is each feature controlled? | [Feature reference](features.md#features-at-a-glance) |
| How do I turn on Projects, Files, Tasks, Inbox Watch or the Vault? | [Getting started](getting-started.md#turn-on-the-optional-features), then the feature's page |
| What do Review actions and Full access do? | [Questions and approvals](approvals.md#choose-review-actions-or-full-access) |
| How do I share a file by link? | [Files](files.md#share-a-file) |
| How do I have the top model plan a big job and hand the work to cheaper models? | [Projects](projects.md#conductor-mode) |
| When should I start Conductor and when Solo? | [Projects](projects.md#conductor-mode) |
| Why didn't a reminder or due task reach me? | [Tasks](tasks.md#troubleshooting) and [Projects](projects.md#troubleshooting) |
| How do I stop everything at once? | [Automation](automation.md#pause-all) |
| How do I keep unattended work from using up my plan? | [Automation](automation.md#limits-on-unattended-work) |
| How do I have an agent check on something later and tell me? | [Automation](automation.md#check-backs) |
| How do I let a script on my server start a conversation, such as a nightly check or an alert? | [Automation](automation.md#job-keys) |
| How do I ask a conversation to set up a job that runs by itself, and what do I allow? | [Automation](automation.md#let-a-conversation-set-one-up) |
| How do I set up Inbox Watch? | [Inbox Watch](inbox-watch.md#set-it-up) |
| How do I connect Gmail, Calendar or Drive? | [Gmail, Calendar and Drive](google.md#connect-gmail-calendar-and-drive) |
| How do I create a Pocket Agent or set up scheduled, email, webhook or chained work? | [Agents](agents.md) |
| What are good examples of how to use Pocket Agents? | [Agents](agents.md#what-people-use-pocket-agents-for) |
| How do I see what is waiting in Pocket from Chrome, attach a screenshot or give a conversation control of Chrome? | [Connected browsers](browser-bridge.md#connect-a-browser) |
| How do I update the Pocket for Chrome extension? | [Connected browsers](browser-bridge.md#update-the-chrome-extension) |
| How do I let a conversation use my own PC through Jarvis, and take it back? | [Jarvis control](jarvis-control.md#give-a-conversation-control) |
| How do I give an agent an API key without pasting it? | [Vault](vault.md#store-a-secret-from-a-conversation) |
| Where is a setting, and is it per device? | [Settings](settings.md) |

## For agents reading this

Pocket tells every agent it starts where this index is. When the user asks how something in Pocket works or
how to set it up, open the page for that feature from the table above and answer from it; don't read
the source unless the page doesn't cover the question. Each page's **For agents** section lists the
commands you can run and the rules for when to act and when to ask. The comment at the top of each page
names the release it was last checked against (`checked:`). If the user's Pocket is much newer than that
and the page seems wrong, say so and check the code.

## Keeping it current

Each page opens with a comment naming the release it was checked against and the source files it
describes. `npm run check:manual` lists the pages whose sources changed after the page did; see
[CONTRIBUTING.md](../../CONTRIBUTING.md#the-manual) for how pages are kept in step with releases.
