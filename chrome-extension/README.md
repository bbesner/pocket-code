# Pocket for Chrome

A Chrome extension that connects one browser to your own Pocket Code. Version 0.4.1.

It does eight things:

- **Toolbar badge.** The Pocket button shows what needs you: the number of conversations waiting on you plus tasks
  that are due, a pause mark while Pocket is paused, or `!` when it cannot reach Pocket. When nothing needs you it
  shows nothing. Hover the button for the same thing in words.
- **Popup.** Click the button for Pocket's status: conversations waiting (with their titles) and running, tasks
  due, new in Inbox, each a link that opens that place in Pocket where Pocket is already open.
- **Send this page.** From the popup, with an optional note, as a **Conversation** (a start card opens in Pocket;
  nothing runs until you tap Start) or as a **Task**. Right-click a page, a link or selected text for **Send to
  Pocket → Start a conversation about it / Add as a task**. With **Include the page's text and a screenshot**
  ticked (the default), the page's visible text and a screenshot go with it.
- **Add to open conversation.** When a Pocket tab shows a conversation, the popup offers to add this page to it.
  The page lands in that conversation's message box as attachments; you press send there.
- **Quick note.** Type a note in the popup; it becomes a Pocket task. The first line is the task, the rest its
  details.
- **Lend a tab (0.3.0).** Let one Pocket conversation read and click in one tab until you take it back: **Lend**
  beside **This tab** in the popup, or a request from Pocket's **Use Chrome** (globe) button that you allow here with
  **Let it use this tab**. The button on that tab reads **ON** while it is lent, and **ASK** when Pocket is asking for
  it. Chrome asks you to allow that one site the first time you lend it; later the click in the popup is enough,
  because Chrome remembers its answer. The extension gives the site back when the tab is taken back, closed or goes
  to another site.
- **Lend all of Chrome (0.4.0).** Let one conversation use every tab in your ordinary windows, with your logins:
  **Lend** beside **All of Chrome** in the popup, or **Let it use all of Chrome** when Pocket asks. It can list tabs,
  switch, open new ones and go to other sites. There is no timer: it ends when you choose **Take it back** (in the
  popup on any tab, in Options, in Pocket, or with Alt+Shift+K), when you complete the conversation or pause Pocket,
  and when Chrome restarts. The button reads **ON** on every tab meanwhile, and the popup shows the last things the
  conversation did.
- **Agent browser (0.4.0).** **Start** beside **An agent browser** in the popup (or **Start an agent browser** when
  Pocket asks) opens a private (Incognito) window for one conversation: none of your logins, on your computer and
  network. It closes when the session ends. Switch on **Allow in Incognito** for the extension once (**Set up** in the
  popup opens the page). Chrome shares one private session among private windows, so it will not start while you have
  a private window of your own open.

### The popup's lending blocks

Under Pocket's status the popup has up to three blocks, in this order:

- **What Pocket is using now.** **Using all of Chrome**, **Agent browser open** or **Using this tab**, each with the
  conversation's name (a link to it), since when, how many actions, and the last three things it did, and **Take it
  back** (**Close it** for the agent browser). **Take everything back** shows when more than one thing is lent. A
  lent tab that went to another site shows as **Stopped: this tab left <site>**.
- **What a conversation is asking for.** For example "<conversation> asks to use all of Chrome", with **Let it use all
  of Chrome** (or **Start an agent browser**, **Let it use this tab**, **Attach a copy**, **Allow** for the tab list)
  and **Not now**.
- **Lend to <conversation>**, for the conversation open in Pocket: **This tab** (**Lend**), **All of Chrome**
  (**Lend**) and **An agent browser** (**Start**, or **Set up** while Allow in Incognito is off). A row is left out
  while that thing is already lent, and **This tab** while all of Chrome is.

### Options

**Pocket Code** (pairing), **Lent right now** (each thing this browser has lent, with **Take it back** or **Close it**,
and **Take everything back**), **What Chrome lets Pocket do** (one row each, with its current state and a button:
**List my open tabs**, **Reach all sites**, **Use private windows**, **Shortcut to take everything back**), **Sites with
limits** (the **Block list** and **Look, don’t touch**) and **What it keeps and sends**.

### Where a send opens

A start card (and every link in the popup) opens where Pocket already is. If you use Pocket as an installed app,
its window is used first; otherwise the Pocket tab you used last. The tab is taken to the card by a change of its
`#/…` address, so Pocket is not reloaded, and its window comes forward. Only when no Pocket tab is open does a new
tab open, beside the page you sent. Ctrl-click or middle-click on a popup link still opens a new tab.

### What is read from a page, and when

Nothing is read until you press a send (in the popup, or a Send to Pocket menu item), and only from the tab you
sent. That click is what lets the extension into the tab (`activeTab`); the permission lapses when you leave the page.

With **Include the page's text and a screenshot** ticked:

- **Text:** what the page shows (`document.body.innerText`), blank lines run together, up to 200,000 characters
  (Pocket is told when the page had more). A form field's value is never read: `innerText` leaves out what is typed in
  an input or text box, and the extension does not look. Text in a rich-text editor (an editable area such as an email
  draft or a notes page) is part of the page, so it is read like the rest. Only the top page, not frames inside it.
- **Screenshot:** the visible part of the tab as a JPEG, shrunk until it is at most about 900 KB as text: 1600 px
  wide at quality 0.7, then 0.5, then 1280 px at 0.5, then 1024 px at 0.4. Never enlarged. If none of those fits, no
  screenshot goes.
- If Pocket answers that the whole send is too big (413), it goes again once without the screenshot.

Unticked, only the title and address go (and, from the right-click menu, the text you selected), as in 0.1.0. The
setting is kept in this browser (`chrome.storage.local`) and the right-click menu follows it too. A right-click on a
**link** always sends just that link's address: the page behind the link is not the one you are on.

Some pages cannot be read: Chrome's own pages, the Chrome Web Store, the PDF viewer. A send from such a page still
goes, and the result says what was left out: "This page can't be read, so only its address went.", "It went without
a screenshot." or "It went without the page's text." In the popup that is the result line (for a task); when Pocket
comes forward and the popup closes (a conversation, or Add to open conversation), the badge flashes it in its hover
title for 30 seconds, as it does for a right-click send.

### Add to open conversation

The popup looks for a Pocket tab whose address is `#/chat/<id>` (the one used last, if several), asks Pocket for that
conversation's title and shows **Add to open conversation** with the title under it. With none open, or one Pocket
no longer has, it says "Open a conversation in Pocket to add this page to it." The page is captured as for a send
(the same checkbox), Pocket saves it as files that appear as attachment chips in that conversation's message box
within a few seconds, and the Pocket window comes forward on that conversation (its address is not changed). The
token cannot send a message or start a reply: you press send in Pocket.

It has no New Tab page, no bookmarks and no AI of its own. Open-tab search and tab stashes are the Ultra Bookmarks
extension's job, which has no Pocket code.

## Install (unpacked)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked** and choose this `chrome-extension` folder.
3. Pin the extension so the badge is visible.

The `tools/` folder is for development only; leave it out of any packaged copy (`zip -r pocket-for-chrome.zip .
-x 'tools/*'` from inside this folder). Chrome 116 or later.

## Pairing

1. In Pocket Code: **Settings → Features → Browser bridge**. Turn it on, name the browser and press **Pair a
   browser**. Pocket shows a token starting `pbt_` once.
2. In the extension's **Options** (the gear in the popup, or right-click the button → Options): enter your Pocket
   address and paste the token, then **Connect**.
3. Chrome asks to let the extension reach that one address. Allow it. The extension then checks the token against
   Pocket and keeps the pairing only if Pocket accepts it.

**Check the connection** re-reads Pocket. **Disconnect** forgets the address and token and gives back the site
permission. To stop the token working at all, remove the browser in Pocket's Browser bridge list too; after that the
extension is refused at once and says so.

If Pocket sits behind a sign-in page (Cloudflare Access, for example), sign in to it in this browser first. A
redirect to a sign-in page shows as "Sign in to Pocket".

## Permissions, and why

| Permission | Why |
|---|---|
| `storage` | Keeps the pairing (`chrome.storage.local`) and the last status read (`chrome.storage.session`). |
| `alarms` | Re-reads Pocket's status about once a minute while paired, so the badge stays current after Chrome puts the worker to sleep. No alarm while not paired. |
| `contextMenus` | The right-click **Send to Pocket** menu, shown only while paired. |
| `activeTab` | Lets the extension into the one tab you clicked the toolbar button or a menu item on: its title and address, and (with Include ticked) its text and a screenshot. Nothing about the page is read until you click. |
| `scripting` | Reads the page's visible text. It works only in a tab `activeTab` has opened to it; on its own it reaches no site. Added in 0.2.0; it adds no install or update warning. |
| Optional `tabs` (0.3.0) | Only when you allow Pocket to list your tabs (**Allow** in the **List my open tabs** row of Options, or when Pocket's **Use Chrome** button asks). Chrome calls it "Read your browsing history". The list's titles and sites go to Pocket only while its Chrome sheet shows the list. |
| Optional host: a lent tab's site (0.3.0) | Asked for when you lend a tab (**Lend** beside **This tab**, or **Let it use this tab**) or choose **Attach a copy**, for that site only (`https://<host>/*`). Given back when the tab is taken back, closed, goes to another site, or Chrome restarts. It lets the extension read the page's visible text and click and type in it when the conversation asks. |
| Optional host: all sites, `<all_urls>` (0.4.0) | Asked for the first time you lend all of Chrome or start an agent browser (or choose **Allow** in the **Reach all sites** row of Options). Chrome words it "Read and change all your data on all websites". **It stays once given**, also between sessions: Chrome removes every site a removed pattern covers, so giving it back would also take away the permission for your Pocket's own site. While nothing is lent the extension uses it for nothing; a command runs only inside something you started with a click, and never on the block list. Remove it in Options with **Turn off** in the **Reach all sites** row; your Pocket stays connected (**Reconnect** shows if Chrome did not give its site back), and Chrome gives all sites back without asking the next time you start either mode. |
| Allow in Incognito (0.4.0) | A switch in Chrome's settings for the extension, not a manifest permission (Options shows it as **Use private windows**, with a button to Chrome's page). Needed only for the agent browser, which is a private window. Your own private windows are never listed or used. |
| `commands` (0.4.0) | One keyboard shortcut, Alt+Shift+K by default: take back everything lent. The **Shortcut to take everything back** row of Options shows the keys Chrome set, or **Not set** when Chrome kept them for something else; **Change** there picks others. No permission warning. (0.4.0 asked for Alt+Shift+P, which Chrome on Windows and Linux uses to start a tab group and never hands to an extension.) |
| Optional host: your Pocket's address only | Asked for when you press Connect, for that one origin (`https://*/*`, `http://localhost/*` and `http://127.0.0.1/*` are the patterns it may ask within). Removed on Disconnect, and when a Connect does not go through. It is also what lets the extension see which of your tabs are Pocket's (and which conversation one shows), so a send can open there; no other tab's address is visible to it. |

It does not ask for `history`, `bookmarks` or `debugger`, nor for `tabs` or any site at install. The popup does not read text you
have selected; to send a selection, right-click it and use **Send to Pocket**, which gets the selected text from
Chrome's menu event.

## The toolbar badge

Worked out in `lib/badge.js` (`badgeFor`), first match wins:

| State | Badge | Hover title |
|---|---|---|
| Just sent from the right-click menu, or from the popup when part of the page did not go (30 seconds, while paired) | `✓` green, or `!` red if Pocket refused it | "Added to your Pocket tasks", "Start card opened in Pocket", "Added to your open conversation in Pocket" (with what was left out, if anything), or "Not sent to Pocket: …" |
| Not paired | nothing | "Pocket for Chrome: not connected. Click to connect." |
| Paired, not read yet | nothing | "Pocket: checking…" |
| Pocket could not be read (signed out, pairing removed, bridge off, not answering, permission gone) | `!` red | "Pocket: " and the reason |
| Pocket is paused | `\|\|` grey | "Pocket is paused" and the counts |
| Conversations waiting on you + tasks due > 0 | that number (`99+` from 100) amber | "Pocket: 2 waiting for you, 3 tasks due", for example |
| Otherwise | nothing | "Pocket: 2 running", or "Pocket: all quiet" |

Running conversations and new Inbox items appear in the title and the popup, not the number: they don't need you.

## Privacy

- The token and address live in `chrome.storage.local` on this computer only, never in `chrome.storage.sync`. The
  status copy kept in session storage never holds the token.
- The extension talks to your Pocket and nothing else: no other server, analytics, remote code or updater.
- Page details (title, address, the selected text you right-clicked, and with Include ticked the page's visible text
  and a screenshot) are read and sent only when you press a send or pick a Send to Pocket menu item. The status check
  sends nothing about your browsing. Opening the popup looks at your Pocket tabs only (to find an open conversation).
- Pocket labels anything sent this way as information from a web page, not instructions, before an agent sees it.
- A screenshot shows whatever is on screen in that tab. Untick Include before sending a page with something private
  on it.
- A lent tab (0.3.0): the extension reads its visible text and clicks or types in it only when the conversation asks,
  and only while it is lent. It never reads what is typed in a field and never types into a password field. Pocket's
  own site, its sign-in page and the sites and pages on your block list (Options, kept on this computer only) are
  never used. Chrome takes a screenshot of a lent tab only right after you click the Pocket button on it.
- All of Chrome and the agent browser (0.4.0): the same rules, across every tab in your ordinary windows or in the
  agent browser's window. Tab titles and addresses go to Pocket only when the conversation lists the tabs, and tabs on
  the block list are left out. A page on your look-only list is read and never clicked or typed in. Your own private
  windows are never used. Pocket keeps a list of what was done (the action and the site, never page text) for you to
  read. The all-sites permission stays between sessions; see Permissions.

## Limits

| What | Limit |
|---|---|
| Page text | 200,000 characters (cut, and marked as cut) |
| Screenshot | about 900 KB as a data URL after shrinking (Pocket takes up to 1.4 MB); none if it will not fit |
| A whole send | under 2 MB (Pocket's limit); a 413 goes again once without the screenshot |
| Time | 30 seconds for a send that carries text or a screenshot, 8 seconds otherwise and for the status |
| Sends | Pocket's own limit per browser (30 in ten minutes at the time of writing) |
| A lent tab's page text | 60,000 characters and 400 controls per read |

## Developing and testing

From the repository root:

```sh
POCKET_SKILLS=0 node --test test/chrome-extension.test.mjs   # unit tests: lib/, the badge rules, the manifest
node --test test/chrome-extension-page.test.mjs              # read, click and type in a lent tab, in real Chromium
node chrome-extension/tools/e2e.mjs                           # real Chromium against a throwaway Pocket
node chrome-extension/tools/e2e-wide.mjs                      # all of Chrome and the agent browser, the same way
node chrome-extension/tools/preview/serve.mjs 47952           # the pages with a stand-in chrome.*, for design work
node chrome-extension/tools/preview/shots.mjs <out dir>       # every popup and Options state, light and dark, at 2x
python3 chrome-extension/tools/icons.py                       # icons/ from public/icon-512.png
```

The end-to-end test starts this checkout's `server.mjs` on a free port with an empty data folder, pairs a browser
through the Options page, and checks: not paired, the real status in the popup and the badge (including a due task
giving `1`), quick note to a task, Send this page as a task and as a start card (labelled as information, no
conversation started, no agent run), that the send carried the page's text and a screenshot (Pocket's `carried`),
that a second start card opens in the Pocket tab already open, Add to open conversation on a conversation shown in
that tab, the pairing removed in Pocket (refused, popup and badge say so), storage contents, and Disconnect. Chrome
cannot grant a site permission without a click, so the test loads a copy of the extension whose manifest already
holds `http://127.0.0.1/*`. It needs Chromium (`CHROMIUM=<path>`, default the Playwright download in
`~/.cache/ms-playwright`). It is not part of `npm test` or CI. It does not cover an installed-app (PWA) window.

The preview's `?pocket=attention|quiet|paused|signin|unpaired|unreachable`, `?page=none`, `?tasks=off`,
`?chat=open|long`, `?include=off`, `?read=none`, `?attach=fail` and `?slow=1|read` pick the state to show
(`tools/preview/chrome-stub.js`).

## Code layout

| File | What it is |
|---|---|
| `manifest.json` | MV3 manifest. |
| `background.js` | Service worker: badge (and per-tab ASK/ON), refresh alarm, right-click menu, the long poll to Pocket, Pocket's asks, and the commands a conversation runs in a lent tab. |
| `lib/tabs.js` | Lent tabs: sites and permission patterns, the block list and the look-only list, the tab list, and the read, click and type functions that run in the page. |
| `lib/pocket.js` | The pairing, calls to Pocket (`call()`), the status read and its session copy, sending and attaching, finding Pocket's tabs (`openInPocket`, `openConversation`). |
| `lib/capture.js` | Reading a page for a send: its visible text, the screenshot and its size ladder, and the words for what was left out. |
| `lib/badge.js` | Badge and hover-title rules, and painting them. |
| `lib/dom.js` | Small element and icon helpers. |
| `popup.html`, `popup.js` | The toolbar popup: status, what is lent, asked for and can be lent, send this page, quick note. |
| `options.html`, `options.js` | Pairing, what is lent right now, what Chrome lets the extension do (the tab list, all sites, private windows, the shortcut), the block list and the look-only list. |
| `pocket.css` | Pocket Code's colours, type and shapes, light and dark from the system setting. |

## Later

Not built. The plan is in `docs/plans/browser-bridge.md`.

- **Real mouse and keyboard input, file uploads, full-page screenshots.** They need Chrome's `debugger` permission,
  which shows a banner on every tab and is a larger grant than this extension asks for.
- **An agent browser started from Pocket with no click in Chrome.**
- **A separate Chrome profile as the agent browser**, if a private window proves too limited.
