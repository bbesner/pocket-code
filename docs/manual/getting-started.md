<!-- manual
checked: 1.190.0
sources: docs/install.md, scripts/pocket-init.mjs, access.mjs, public/manifest.webmanifest, public/sw.js, public/workspace.js
-->
# Getting started

Pocket Code is a browser and phone front end for the Claude Code and Codex sessions (and optional
OpenRouter and Antigravity sessions) on your own server. It drives the command-line tools you
already have installed and signed in, so a conversation keeps running when you close the browser,
lock the phone or switch devices. A conversation is one agent session. This page takes you from
install to a finished first conversation and shows where to switch on the optional features.

## Install it

Pocket Code runs on a Linux or macOS machine (on Windows, inside WSL2) with Node.js 20.11 or
newer, git, and Claude Code installed and signed in. Codex is optional. The short path is one
command:

```bash
curl -fsSL https://raw.githubusercontent.com/bbesner/pocket-code/main/install.sh | bash -s -- --yes --contact you@example.com
```

It clones the newest release into `~/pocket-code` (the Pocket Code directory), installs
dependencies and runs `pocket-init`, which writes `.env` with a generated password, cookie secret
and push keys, starts the daemon under PM2 and checks `/api/health`. The server listens only on
`127.0.0.1` (port 3610 by default), so you also need an HTTPS address in front of it: Tailscale
Serve, a Cloudflare Tunnel or a reverse proxy such as Caddy.

The full procedure, every check `pocket-init` runs, the HTTPS options and what to do when a step
fails are in [Install Pocket Code](../install.md). It is written so a Claude Code or Codex agent
can follow it for you.

## Sign in

Open the HTTPS address. The sign-in screen asks for one thing, the **Password**, then **Unlock**.

- The password is `POCKET_PASSWORD` in the `.env` file in the Pocket Code directory. On a terminal
  `pocket-init` prints it once; run by an agent, it leaves it in `.env` for you to read with
  `grep '^POCKET_PASSWORD=' ~/pocket-code/.env`.
- A successful sign-in keeps that browser signed in for 90 days, until you sign it out in
  [Settings → Accounts & sign-in → Sign out](settings.md#accounts--sign-in) (1.118), choose **Sign out everywhere**, or change the password.
- After 20 sign-in attempts from one address within an hour, further attempts get **Too many
  attempts. Wait an hour.** When many addresses fail at once, Pocket checks sign-ins one at a
  time and may answer **Too many sign-in attempts right now. Try again in a minute.** A browser
  that has signed in before is let through that queue (it still has its own address's 20 tries),
  so you can still sign in there while it lasts.
- There is one login for the whole install. Pocket Code is built for one owner; anyone who can
  sign in can run commands on the server as the user Pocket runs as. Read the
  [security model](../../SECURITY.md#security-model) before you share access.

**Signing in with Cloudflare Access.** If the address sits behind Cloudflare Access, Pocket can
accept the Access sign-in instead of asking for its own password as well. It checks Cloudflare's
signature, the team, the application's audience tag, the expiry and the email against your list,
and signs the browser in for at most a day. Set it up in **Settings → Accounts & sign-in → Sign in with
Cloudflare Access** (Team name, Application audience (AUD) tag, Who may sign in this way), or with `POCKET_ACCESS_TEAM`,
`POCKET_ACCESS_AUD` and `POCKET_ACCESS_EMAILS` in `.env`. Anything that does not pass the check
gets the normal password screen. See [Settings](settings.md#accounts--sign-in).

The `cli-token` file Pocket writes to its data directory is for the agent commands
(`pocket-board`, `pocket-docs` and the rest) on the server itself. It is not a browser login.

## Put it on your phone

Pocket Code is an installable web app (a PWA).

1. Open the HTTPS address in the phone's browser and sign in.
2. Add it to the home screen: on iPhone or iPad, Safari's **Share → Add to Home Screen**; on
   Android, the browser menu's **Install app** or **Add to Home screen**.
3. Open it from the new icon. It runs full screen, like an app. In Assistant mode the installed
   app is named **Pocket Assistant**.
4. Tap the bell at the top of the conversation list to turn on notifications for this device, or
   use **Settings → Notifications → Push to this device**. Then choose which kinds this
   device gets: **Finished replies**, **Due tasks and reminders**, **Vault requests**, **Inbox
   alerts**, **Check-backs and job results** and **Action approvals** (used only once you turn on
   answering approvals from the notification; see
   [Answer from the notification](approvals.md#answer-from-the-notification)).

Push needs HTTPS, the VAPID keys `pocket-init` wrote to `.env`, and the browser's permission. On
iPhone and iPad, web push works only from the installed app. The app caches its own screens, never
your conversations or files, so with no connection it opens and says **You're offline.** with
**Try again**; your drafts are kept.

## Developer mode or Assistant mode

Pocket has two faces over the same conversations, files, tasks and vault. Switch with **Layout** at the top of
**Settings**: the mode you are in is shown pressed. The choice applies to this Pocket on
every device.

| | Developer mode | Assistant mode |
|---|---|---|
| Opens on | The conversation list (on a desktop, the conversation rail beside the open conversation) | A message box, **What would you like done?**, with **Waiting for you** cards and your five **Recent** conversations below |
| Agent, model and effort | Chips above the message box: one for the agent, model and effort, then permissions and (Codex, OpenRouter, Antigravity) Plan first | Hidden. **Automatic model choice** picks one when it is set up, otherwise the default model runs. **Try harder** under a Claude reply asks for a more careful pass on a stronger model |
| Workbench | Tabs, split view, **Results**, **Queue**, **Git**, changed files, filters, cost and timing | Hidden |
| Steps | Each step in plain words, with the command or path beside it | Plain words only |
| Files from replies | Kept in Files when **Keep files from replies** is on | Always kept (when Files is on) |
| Settings | Every page | Display, Conversations (fewer rows), Notifications, Voice (beta), Accounts & sign-in (fewer rows), Features, Unattended work, Usage, Help & updates |
| Name | Pocket Code | Pocket Assistant |

Use Developer mode if you write code or run coding agents. Use Assistant mode if Pocket is your
assistant for office work (email, quotes, documents) and you never want to see the machinery.
Nothing is deleted when you switch; the same conversations are underneath.

An administrator can set the starting mode for an install with `POCKET_ASSISTANT_MODE=on` in
`.env`, or keep Assistant mode on with `POCKET_ASSISTANT_MODE=locked`. When it is locked, both
**Layout** options show disabled with the reason, and Settings cannot switch back. The install's features
then cannot be changed from Settings either: **Settings → Features** says what is on and to ask the person who runs the install.

## Turn on the optional features

Projects, Files, Tasks, Inbox Watch and the Vault are off on a new install. Each is switched on
for the whole install in **Settings → Features**, and its view then appears
in the rail (desktop) or as a chip on the home screen (phone). The same switches are in both
modes, with **Check-backs**, **Job keys** and **Automatic model choice** beside them. While the mode is locked,
**Features** says what is on in place of those switches, and the person who runs the install changes it.

| Feature | What it does | Page |
|---|---|---|
| **Projects** | A card per piece of work: where you left off, the next step, a checklist, reminders and the conversations that worked on it. In Developer mode a card can switch on Conductor mode, where the top model leads the project's conversations. **Start a project** on New conversation makes a card and its first conversation together | [Projects](projects.md) |
| **Files** | A library for the reports, PDFs, spreadsheets and pages agents produce, private until you share one | [Files](files.md) |
| **Tasks** | To-dos with an optional date, linked to the conversation they came from | [Tasks](tasks.md) |
| **Inbox Watch** | Reads your Gmail on a schedule and lists only what needs you, through the Gmail connector of Claude Code or Codex | [Inbox Watch](inbox-watch.md) |
| **Vault** | API keys, tokens and logins, encrypted on the server, that agents use by name, kept out of the conversation in normal use. Turning it on creates the key and shows a recovery key to save once | [Vault](vault.md) |
| **Connected browsers (Pocket for Chrome)** | Connects desktop Chrome so its toolbar badge shows what is waiting, attaches pages or screenshots (`Alt+Shift+S`) to any conversation unsent, and lets you give a conversation control of a tab, all of Chrome or a private agent browser. Developer mode only | [Connected browsers](browser-bridge.md) |
| **Jarvis control** | Lets one conversation use one of your own computers through Jarvis (screen, apps, files, commands), after you choose **Give Pocket control** in Jarvis there. Developer mode only | [Jarvis control](jarvis-control.md) |
| **Pocket Agents** | Named specialists with their own instructions, model, workspace and independent scheduled, email, Inbox Watch, webhook or chained assignments. Enabled with `POCKET_SPECIALISTS=1` in `.env` | [Agents](agents.md) |
| **Voice** (beta) | Enable GPT-Live 1.2 on this device in Settings → Voice (beta). Sign in to Codex with ChatGPT. | [Voice](voice.md) |

While a feature is on, Pocket installs its agent skill for Claude Code and Codex, so agents on the
server know how to use it. Conversations already running pick it up from their next reply.

## Your first ten minutes

### Start a conversation

1. Press **+** (**New conversation**): at the top of the rail on a desktop, at the bottom corner
   of the list on a phone. In Assistant mode the home screen is already a new conversation.
2. Type what you want done in the box under **What would you like done?**
3. Check the line above the box: it names the **Workspace**. Press **Edit setup** to choose a
   **Project** (a folder your recent conversations worked in), or type a full path under **Or a
   custom path**. On a new install the project list is empty, so type the path. The agent works in
   that folder. The agent, model and effort are on one chip above the box, for example **Codex ·
   GPT-6 Sol · High**; tap it to choose **Claude Code** or **Codex** (and the model and effort).
4. In Developer mode, the chips above the box set the agent, model and effort (one chip) and the
   permissions for this reply. Leave them on **Default** and **Review actions** for a first run.
5. Press the arrow (**Start conversation**). On a desktop, Enter sends and Shift+Enter adds a line.

The conversation opens and the reply streams in. You can leave: the work continues on the server,
and a push notification arrives when the reply finishes (if you turned push on).

### Answer it

The agent stops for you in three ways, each shown in the conversation:

- **Suggested replies.** When a reply ends with a choice, the options appear as buttons under it,
  the recommended one marked. Tap one to send it, or tap **X** to dismiss them and type your own.
- **A question.** A banner such as **Claude has a question for you** with **Answer** opens the
  question with its options and a box for your own answer. Typing in the message box instead
  skips the question.
- **An approval.** In **Review actions**, a banner **Waiting for your OK · Review** opens a card
  that says what the agent wants to run or change, with **Allow** and **Don't allow**. **Show
  details** shows the full request. See [Questions and approvals](approvals.md).

You can also type into the message box while the agent works, to steer the running reply or to
queue a follow-up for after it.

### Find the result

- The answer is in the conversation. A file the agent hands over (a PDF, a deck, a sheet, a page)
  appears as a card with **Open**, **Download** and, when Files is on, **Keep in Files**.
- In Developer mode, **Results** in the conversation header lists every report, file and link the
  conversation shared, with **Copy link** and **Keep in Files**.
- With Files on, kept files are in the **Files** view, linked back to the conversation.
- The conversation stays in the list. On a desktop the rail groups conversations as **Running**,
  **Working in background**, **Activity elsewhere**, **Needs attention**, **Waiting** and
  **Recent**; **Needs attention** collects questions, approvals and replies that did not finish.
  Coming back to a conversation with new work opens it at a **New since** line.

## For agents

When a user asks you to set up or explain Pocket Code:

- Install by following [Install Pocket Code](../install.md#running-it-as-an-agent): use
  `--yes --contact <email>`, verify with `curl -s http://127.0.0.1:3610/api/health`, and tell the
  user where the password is (`grep '^POCKET_PASSWORD=' <Pocket Code directory>/.env`). Never print
  or repeat the password.
- Settings are changed by the signed-in owner in the browser. The `/api/settings` route needs the
  owner's sign-in cookie and does not accept the agent commands' loopback token, so give the user
  the exact path to click, for example **Settings → Features → Tasks**.
- An agent command for a feature that is off fails with a message naming that path, for example
  `Tasks is off. Turn it on in Settings → Features.` Pass it on; do not try
  to switch the feature on yourself.
- Do not add settings to `.env` that the user did not ask for. Settings that exist only as
  environment variables need a restart from the Pocket Code directory:
  `pm2 restart ecosystem.config.cjs`.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The password is accepted but you land back on the sign-in screen | The sign-in cookie is marked `Secure`; over plain HTTP on a network address the browser drops it | Open Pocket through its HTTPS address |
| **Too many attempts. Wait an hour.** | More than 20 sign-in attempts from one address within an hour | Wait an hour, and check the password in `.env` |
| You changed `POCKET_PASSWORD` but other browsers are still signed in | Pocket reads the password at start, so the change takes effect at the next restart (before 1.118 a new password did not sign anyone out) | Restart Pocket; every browser has to sign in again. **Sign out everywhere** in Settings does the same without a restart |
| **Too many sign-in attempts right now. Try again in a minute.** | Many wrong passwords from many addresses within an hour, so Pocket checks sign-ins one at a time | Wait a minute; a browser that has signed in before is let through |
| Every browser had to sign in again after an upgrade | The first start of 1.118 begins a new sign-in generation, once | Sign in again; it does not repeat |
| **Push not configured on server** when you tap the bell | `VAPID_PUBLIC` and `VAPID_PRIVATE` are not set | Run `node scripts/pocket-init.mjs` again (it adds missing keys) or set them by hand, then restart |
| **Notifications blocked** | The browser's notification permission for the site is off | Allow notifications in the browser's site settings, then turn push on again |
| The **Agents** page, or a row you used to see, is missing from Settings | You are in Assistant mode, which hides the developer settings | Switch to Developer mode with **Layout** at the top of Settings, or use **Search settings** |
| **Features** shows a line in place of most switches | `POCKET_ASSISTANT_MODE=locked` on the server | Ask the person who runs the install |
| The **Layout** options are disabled | `POCKET_ASSISTANT_MODE=locked` on the server | Change it in `.env` and restart to allow Developer mode |
| No voice button | Check Settings → Voice (beta) and open Pocket directly over HTTPS | See [Voice](voice.md) |
| **You're offline.** or **The server didn't answer** | The phone has no connection, or the daemon or tunnel is down | **Try again**; on the server check `pm2 status` and `curl -s http://127.0.0.1:3610/api/health` |

On an installation with [Pocket Agents](agents.md) enabled, open **Agents** to create a specialist or start a chat. Pocket provisions the workspace.
