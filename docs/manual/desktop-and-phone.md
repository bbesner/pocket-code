<!-- manual
checked: 1.191.0
sources: public/split.js, public/workspace.js, public/tips.js, public/sidechat.js, docs/session-focus.md, public/sw.js, approval-push.mjs
-->
# Desktop and phone

Pocket Code is one web app that lays itself out for the screen it is on. On a computer it is a
workspace: a conversation rail, tabs, up to four conversations side by side and a panel for results,
the queue, Git and side chat. On a phone the same tools open full screen and as sheets, with the
message box and Send always in reach. There is nothing to turn on; this page explains what changes
with the width and how to move around.

The breakpoints, by window width:

| Width | Layout |
|---|---|
| Under 900 px (phones, narrow windows) | One column. No rail, tabs or split view; panels open as sheets. |
| 900 px and wider | The rail, open-conversation tabs and split view. Enter sends. |
| 1280 px and wider | Results, Queue, Git and Side chat open in a panel at the right instead of a sheet. |

## Use it on a desktop

### The rail

The rail on the left lists your conversations (see [Conversations](sessions.md#find-a-conversation)).
Its head holds:

- A switch between **Chats** and, when they are enabled, **Agents**, **Projects**, **Files**,
  **Tasks**, **Vault** and **Inbox**. The pressed entry is what the rail lists; a bar marks the
  entry the main area is showing, so a file opened in a tab is marked while the rail still lists
  chats. With five or more entries, each shows its icon over its name while the rail is at least
  300 px wide; on a narrower rail only the pressed entry shows its name. **Agents** carries a live
  count of running background agent runs (mirrored on each running agent's row), and **Projects**,
  **Tasks**, **Vault** and **Inbox** carry counts (due reminders and tasks, with a smaller red number for the past-due ones; Vault requests waiting,
  unread Inbox items) on every view. Selecting an agent opens its dashboard in a side pane when space
  allows (or a separate browser tab via the arrow beside its name or on a narrow screen).
- In Chats, **Search chats** shares the toolbar where space allows. **All**, **Active**, **Attention**
  and **Pinned** stay visible. Use the sliders to open **Workspace**, **Agent**, **New** and **Hidden**.
  The extra filters start closed. Pocket remembers your choice independently from **Tasks** and **Vault**,
  where the arrow folds the search box and sort button. **Clear filters** resets the filters without erasing your search.
- **More** (**⋯**, labelled *More: Pause all and unattended work*), which opens **Pause all** (it reads **Resume** while Pocket is
  paused) and **Unattended work settings** ([Automation](automation.md#pause-all)). With **More** present, **Filters** shows as an icon
  only; its name is still its label.
- **App settings** (the cog) and **New conversation** (the **+**).

Drag the divider beside the rail to resize it between 220 and 480 px, or focus the divider and press
Left or Right (20 px a step). The panel icon beside a conversation's title (**Show or hide the
conversation list**) hides the rail; the tabs stay. Both choices are saved on this browser.

### Tabs

Each conversation you open gets a tab above it. Pinned conversations come first, in their pinned order,
with the pin and the highlight colour; the rest follow in the order you opened them, until you move them.
This browser keeps 12 tabs (opening a 13th closes the one you opened longest ago), and other Pocket windows
of the same browser see the same tabs. Projects, files, tasks, the Vault and the Inbox can be tabs too, and so
can a conversation a [start link](sessions.md#start-links) opened that you have not sent yet.
A tab carries the conversation's current name, so a new conversation's tab takes its name as soon as the
list has it. Tabs for Pocket Agent conversations (and agent views) carry the agent icon and a subtle dashed frame so you can tell background agent tabs apart from the conversations you are driving yourself.

### What is on screen (1.191)

The rail and the tab strip mark what you are looking at:

| Where | Mark |
|---|---|
| Rail row of the main conversation | A lighter background and a bar in the highlight colour at its left edge |
| Rail row of a conversation open in a split pane | The same background and bar |
| Tab of the main area | A lighter tab with the bar underneath |
| Tab of something open in a split pane | The bar underneath, without the lighter background; hovering it adds **Open beside** |

The bar never moves, so it cannot be taken for the breathing ember, which means a reply is running. The open file
and the open project in the rail's **Files** and **Projects** lists carry the same bar. A pane that is hidden for lack
of room is not marked until it returns, and a pane still on **New conversation** has nothing to mark. Screen readers
hear the main conversation's row and tab as the current page and a pane's as current.

To move a tab, drag it along the strip; a clay bar shows where it will land, and the strip scrolls when you
reach either end. On a touch screen, hold the tab a moment, then drag. From the keyboard, press Alt Shift [
or Alt Shift ] on a tab. Pinned tabs stay ahead of the others: moving one changes the pinned order, in the
list and on every device. The other tabs keep the order you leave them in on this browser.

A mark before the title shows the conversation's state, matching its rail row:

| Mark | Meaning |
|---|---|
| Breathing ember | A reply is running |
| Dim ember | Working in background |
| Amber dot | Needs you: a question or approval |
| Green dot | A reply you have not opened |
| Red dot | The last reply failed |
| Ring | Activity elsewhere, or waiting (a paused queue, a usage reset) |
| Hourglass | A large prompt cache is about to expire |
| Snowflake | A large prompt cache has expired; the next reply writes it again |

Hover a tab to read its state (**Complete** for a reply that ended with a Complete card, **New mail** when its Inbox entry has had mail the conversation has not seen). Alt [ and Alt ] move to the previous and next tab. The X on a tab closes
the tab only; the conversation and any running work continue. Closing the tab you are on opens a new conversation, as the
plus does, rather than another tab, so a conversation waiting in Attention stays there until you choose to open it.

### Split view

**Split view** (the columns button in the conversation header) opens **Open beside**, a picker grouped
into **New and libraries**, **Conversations**, **Projects** and **Files**, most recent first. Type in
**Find a conversation, project or file** to search further. **Conversation options → Open beside**
opens another conversation next to the one you are reading.

- Up to four conversations show at once, the main one included. Only one unstarted New conversation
  pane can wait at a time.
- Each pane is a complete Pocket window: its own conversation, message box, draft, stream and dialogs.
- The rail marks every conversation that is showing, the main one and each pane's, so you can tell
  which rows are on screen (see [What is on screen](#what-is-on-screen-1191)).
- In a pane's header, the swap button (**Make this the main conversation. The two swap places.**)
  exchanges it with the main conversation, and the X (**Close this pane. The conversation keeps
  running.**) closes the view.
- Drag a divider, or focus it and press Left or Right (40 px a step), to resize. Double-click a divider
  to share the space equally again.
- Each conversation needs at least 380 px beside the rail, the panel and the dividers. Panes that do not
  fit hide in place, with a note: *1 pane is hidden at this width. Widen the window or hide the
  conversation list to restore split view.* They return when there is room. Below 900 px every pane
  hides. Hiding never reloads a pane, loses its draft or stops its work.

The arrangement is saved on this browser and comes back after a reload. Settings that open projects,
files and links **Beside the conversation** open them in a new pane; from inside a pane, the new pane
goes to its left.

### The panel: Results, Queue, Git and Side chat

The conversation header has **Results**, **Queue** and **Git**. At 1280 px and wider they open in a
panel at the right with tabs **Results**, **Queue**, **Git** and **Side chat**; below that width each
opens as a sheet. The panel you leave open is remembered on this browser and opens again with the next
conversation. Close it with its X (**Close workspace panel**), or Escape while the focus is inside it.
If the window narrows below 1280 px, the open panel turns into a sheet and keeps what you typed.

| Panel | What it shows |
|---|---|
| **Results & links** | Reports, files and links shared in the conversation, with **Find a result** and **Refresh**. |
| **Queued instructions** | Messages saved to run after the current reply, each as its own reply ([the queue](conversation.md#manage-the-queue)). Stopping the reply pauses the queue. |
| **Git workspace** | Read only: the branch, the changed files (the first 250) and a **Working tree** or **Staged** diff for each. [Worktrees](conversation.md#see-and-remove-worktrees) sit below the files. Hidden when the workspace is not a Git repository. |
| **Side chat** | A private question about the conversation that adds nothing to it ([side chat](conversation.md#ask-a-side-question-side-chat)). On a desktop it also opens from the **Side chat** chip above the message box, or Ctrl/⌘ ;. |

### Close views and processes

| Control | What happens |
|---|---|
| X on a tab | Removes the tab. The conversation and its work continue. |
| X on a conversation pane | Closes the view. The conversation continues on the server. |
| X on an unstarted New conversation pane | Keeps what you typed (1.124.8): the draft, attachments and choices move to **New conversation** in the main window, and the toast's **Open** shows them. If New conversation already holds a different draft, Pocket asks instead: **Keep the pane open**, or **Discard it and close**. A pane with nothing typed just closes. |
| **Conversation options → Close conversation process** | Ends the main conversation's server process. If a reply or background job is running, choose **Keep it running in the background** or **Stop the reply**. The first pane becomes the main view (bringing a New conversation pane's draft with it), else New conversation opens. A New conversation pane stays beside when the main window's own New conversation still holds a different unsent draft; that one opens instead, so neither is lost. |
| The **Complete** card under a reply, or the two-tap **X → Close?** on any at-rest **Attention** row | Closes the conversation: dismisses any waiting reply card, marks it reviewed on every device, closes its tab or pane, releases its server process and hands back any Chrome control. **Undo** for ten seconds. See [Close a finished conversation](conversation.md#close-a-finished-conversation-the-complete-card) and [Find a conversation](sessions.md#find-a-conversation). |
| **Stop** while a reply runs | Interrupts the reply and pauses the follow-up queue. |

No control deletes a conversation. Closing a browser or a tab leaves the work running.

### A view in its own window

Projects, files and links can open **In a new browser window** (**Settings → Features → Projects** and **Files**). That window shows the one view, without the rail, tabs or panes.

## Use it on a phone

Below 900 px Pocket shows one thing at a time.

- **Home** is the conversation list (in Assistant mode, the message box). Its header has the bell
  (**Notifications off for this device** or **on**), **More** (**⋯**: **Pause all** and **Unattended work settings**, see
  [Automation](automation.md#pause-all)) and Settings; **Your conversations** has chips to the
  Projects, Files, Tasks, Vault and Inbox libraries that are on, with their counts (**Tasks · 2 due**, or **Tasks · 2 due (1 past due)**,
  **Vault · 1 waiting**, **Inbox · 3 new**), and **Refresh**. The round **+** starts
  a conversation.
- **In a conversation** the header has Back, the title (tap it for **Conversation options**), the
  speech bubble for **Side chat**, **Find in conversation**, **⋯** and the header chevron. A second line
  holds **Conversations** (a sheet to switch), **Results**, **Queue** and **Git**, each opening as a
  sheet. **Changed files** is in Conversation options on a phone.
- **Long-press** a conversation row for its options, or a saved prompt chip to manage saved prompts.
- **The message box** keeps the paperclip, the context ring and Send beside the text. Enter adds a
  line; tap Send to send. When the chips above the box do not fit, arrow buttons (**Previous message
  settings**, **More message settings**) scroll them. The page follows the on-screen keyboard so the box
  stays visible.
- **Drafts and attachments** are kept on the device for each conversation, through reloads and app
  switches.

Pocket can be installed to the home screen as an app (see
[Put it on your phone](getting-started.md#put-it-on-your-phone)). The count of due tasks and reminders on the
app icon works only in the installed app.

## Collapse controls for more room

On touch screens under 900 px wide, conversations start with the header and message settings folded. The
chevron and sliders remember an explicit choice in this browser. Open **⋯ → Subagents** for background
activity and **⋯ → Review update** for routine update notices. Questions, approvals and delivery problems
stay visible. A successful send confirmation clears after four seconds.

These controls work at every width:

- **The header chevron** (**Collapse conversation header** / **Expand conversation header**). Collapsed,
  the header keeps the title, a short run status, the options and the chevron; question and approval
  banners below it stay too. On a computer the Subagents button stays visible. It hides the project name, the tabs,
  **Conversations**, **Results**, **Queue**, **Git**, **Find**, **Changed files** and the age of the last
  status check. Ctrl/⌘ F still opens Find. When Pocket is embedded in another page that allows it
  (`POCKET_FRAME_ANCESTORS`), the page around it is told so it can fold its own header too.
- **The sliders button beside the message box** (**Hide message settings** / **Show message
  settings**). It hides the chip row: agent, model and effort, permissions, Codex mode, **Alerts**,
  **Side chat**, **Branch**, **Handoff**, the project chip and **Add task**. The paperclip, the globe button
  (when [Connected browsers](browser-bridge.md) has an online browser), the context ring and Send
  stay, and so do attachments, upload problems, Stop, the steering choice, the Chrome Controlling strip and agent requests.
- The rail sliders and **Filters** on the conversation list fold the extra filters behind a summary line.
- **Settings → Conversations → Collapse steps** folds each run of agent steps behind a one-line summary.

Assistant mode (**Layout** at the top of Settings) hides the developer controls altogether: the chips,
Results, Queue, Git, split view and the cost line.

## Move around

- **Back** in a conversation returns to the conversation list (on a desktop the rail is there instead,
  so there is no Back). Escape does the same when no dialog, find bar or panel has the focus.
- **Back from a project, a file or a linked page** returns to where you opened it from: the
  conversation, Files with its filters and scroll position, Projects or Scheduled. The button says
  where (**Back to conversation**, **Back to Files**, **Back to Projects**, **Back to Scheduled**). Opened
  from a direct link, Back goes to its library. The browser's own Back and Forward follow the same path.
- **Returning to a view** restores its scroll position and which sections were open. A conversation
  reopens where you were reading.
- **Dialogs and sheets** keep the keyboard focus inside them, close with Escape or the X, and return the
  focus to the control that opened them. A page opened from Settings has **Back to Settings**; a
  Settings page has **All settings**, and a feature's own page has **Features**.
- **A library that fails to load** says so with **Retry**, keeping the last loaded list on screen when
  there is one. A library that is turned off says *Projects is off. Turn it on in Settings → Features.*
  with **Open Settings** (for Files, Tasks and the others alike); when Assistant mode is locked it says
  *Ask the person who runs this install to turn it on.* and has no button.

## Keyboard shortcuts

| Keys | Where | Action |
|---|---|---|
| Ctrl/⌘ K | Anywhere with a message box or the conversation list | Find a conversation (**Switch conversation**, whose first row is **Pause all**, or **Resume** while paused) |
| Ctrl/⌘ Shift L | Same | New conversation |
| Alt [ / Alt ] | With a conversation or view open | Previous / next tab |
| Alt Shift [ / Alt Shift ] | On a tab, or with a conversation or view open | Move the tab left / right |
| Ctrl/⌘ F | In a conversation | Find in conversation |
| Ctrl/⌘ ; | In a conversation | Open or close its side chat |
| Enter | Message box, New conversation, side chat (900 px and wider) | Send or start |
| Shift+Enter | Same | New line |
| Enter / Shift+Enter | Find in conversation | Next / previous match |
| Enter | Rename, saved prompt name | Save |
| Escape | Anywhere | Close the open dialog, the find bar or (with the focus in it) the panel; from a conversation, back to the list |
| Left / Right | Rail or pane divider | Resize |
| Up / Down | A pinned conversation's grip | Move the pin |
| Arrows, Home, End | Agent and workspace choices, the rail's Chats/Projects/Files switch | Move the selection |
| Tab | In a dialog | Cycles inside the dialog |
| Tab | First key on a page | Shows a skip link (**Skip to message**, **Skip to files**, …) that jumps past the rail |

On a phone, Enter in the message box adds a line. **Settings → Help & updates → Keyboard shortcuts**
shows the main shortcuts in the app.

## Tooltips

With a mouse, resting on an icon button for a moment shows what it does; with the keyboard, tabbing to
it does the same. Touch screens never show them. Buttons with a visible label have none. Escape,
scrolling or a click hides the tooltip.

An **ⓘ** button holds a longer explanation, such as the one beside each
[Conductor mode](projects.md#conductor-mode) choice. Its tooltip is wider and keeps its paragraphs, and a
click or a tap opens the same text on the page, so it also works on a touch screen.

## Text size

**Chat text size** is in **Conversation options** and **Settings → Display**: **Smaller**,
**Larger** and **Reset**, from 14 to 24 px (17 by default). It applies to every conversation on this
browser and keeps your reading position while it changes.

## Notifications on a phone and a computer

The settings themselves are described in [Settings](settings.md#notifications). Each browser
decides for itself. A phone and a computer signed in to the same Pocket each turn push on
or off and choose what they get:

- **Turn it on** with the bell on the conversation list or **Settings → Notifications → Push to
  this device**, then allow notifications when the browser asks. Notifications then reach the device
  even when Pocket is closed.
- **Choose what this device gets**: **Finished replies**, **Due tasks and reminders**, **Vault
  requests** (which include an agent's request to share or publish a file), **Inbox alerts**,
  **Check-backs and job results** and **Action approvals** (used only while **Answer approvals from
  notifications** is on in Features; until then approvals come with Finished replies). Finished replies
  and check-back results are sent at normal priority; the others are sent as urgent, which asks the
  phone to show them at once. How a given phone treats them while idle depends on the phone, and has not
  been checked for action approvals.
- **Allow button on this device** (1.126.0): with answers from notifications on, a device shows
  **Allow** on an approval's notification only after it passed a test: **Send a test notification**,
  then type the two codes the notification shows. Test each phone and computer on its own; one that was
  not tested gets **Don't allow** only. The steps and the rules are in
  [Answer from the notification](approvals.md#answer-from-the-notification).
- **Signing out turns push off.** **Sign out** in Settings stops notifications on that browser, and
  **Sign out everywhere** on every device, so a lost phone stops showing them (1.118). After you sign in
  again, turn push on again on the devices you keep.
- **Count on the app icon** shows how many tasks and reminders are due, on the installed app's icon.
- **Completion chime** plays a short sound when a reply finishes on screen, on this device.
- The **Alerts** chip above the message box (it reads **Muted** while muted) mutes or unmutes one conversation's
  notifications on every device.

A finished-reply notification is titled with the conversation and says what happened: **Ready ·
$0.07 · 14s** (cost and time; only **Ready** in Assistant mode and for Codex), **Something went
wrong. Tap to see what happened**, **Stopped**, or **Usage limit reached. Picks up again at …**. If Pocket could not save that continuation, the
notification adds that a restart before then cancels it, so send a message to carry on (1.124.8).
Tapping it opens the conversation.

A conversation that is open in a browser when its reply finishes sends no push; the chime plays there
instead. A reply you stopped sends none either. A Claude reply that leaves background jobs running holds its push; the
notification comes when the agent reports back after those jobs. A reply that asks you for a decision is the
exception: its push goes out at once and reads *Needs your answer. The rest of the work continues in the
background* (1.129.1). A reply that hands straight over to
a queued message sends no push; the last reply of the queue does.

Push needs the server's `VAPID_PUBLIC` and `VAPID_PRIVATE` keys and an HTTPS address; without the keys,
turning it on says *Push not configured on server*.

## How it works

Everything on this page is stored in the browser, not on the server: tabs, the split arrangement and
pane widths, the rail's width and whether it shows, which panel is open, the collapsed header, message
settings and filters, text size, drafts and reading positions. Clearing the browser's storage resets
them; another device keeps its own. Each split pane is the same app in a frame (`/?pane=<id>`); a view in
its own window is `/?solo=1`. Pins and their order, names and per-conversation mutes are on the server
and the same everywhere.

## For agents

Layout, tabs, panes and shortcuts are the user's own controls; there is no command for them. Explain
them with the labels on this page. To send the user somewhere, give a Pocket link: `/#/chat/<id>` for a
conversation, `/#/new` for New conversation, `/#/start/<id>` for a briefed start (see
[start links](sessions.md#start-links)). Do not turn on notifications or change Settings for the user;
both are per device and need the user's browser.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| No Split view button, rail or tabs | The window is under 900 px wide, or Assistant mode is on. | Widen the window, or switch to Developer mode in **Layout** at the top of Settings. |
| *Not enough room for another pane.* | The window cannot fit another 380 px conversation. | Hide the conversation list, close a pane or widen the window. |
| *Split view holds up to four conversations. Close a pane first.* | Four conversations already show. | Close a pane. |
| *N panes are hidden at this width.* | The window narrowed or the rail grew. | Widen the window or hide the conversation list; the panes come back as they were. |
| Results, Queue or Git open as a sheet on a computer | The window is under 1280 px wide. | Widen it to get the side panel. |
| No **Git** button | The workspace is not a Git repository. | None needed. |
| *Notifications blocked. Allow notifications in this site's browser settings.* | The browser's permission was refused. | Allow notifications for the site in the browser's settings, then turn push on again. |
| *Push not configured on server* | The server has no VAPID keys. | Set `VAPID_PUBLIC` and `VAPID_PRIVATE` and restart Pocket. |
| *Notifications unavailable. Reload the app and try again.* | The app's service worker is not ready. | Reload the page or the installed app. |
| Tabs or panes are gone on another device | They are kept per browser. | Open the conversations there; pins and names are shared. |

With [Pocket Agents](agents.md) enabled, **Agents** beside **Chats** switches the left list to the roster. Selecting a row opens that specialist's dashboard in a side pane when space allows. The arrow beside the name opens a separate browser tab. On a small screen, selecting the row also opens a browser tab. Choose **Ask an agent** in a conversation to open a separate discussion alongside your draft.
