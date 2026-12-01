# Pocket for Chrome

A Chrome extension that connects one browser to your own Pocket Code. Version 0.1.0.

It does four things:

- **Toolbar badge.** The Pocket button shows what needs you: the number of conversations waiting on you plus tasks
  that are due, a pause mark while Pocket is paused, or `!` when it cannot reach Pocket. When nothing needs you it
  shows nothing. Hover the button for the same thing in words.
- **Popup.** Click the button for Pocket's status: conversations waiting (with their titles) and running, tasks
  due, new in Inbox, each a link that opens that place in Pocket, reusing a Pocket tab you already have open.
- **Send this page.** From the popup, with an optional note, as a **Conversation** (a start card opens in Pocket
  beside the page; nothing runs until you tap Start) or as a **Task**. Right-click a page, a link or selected text
  for **Send to Pocket → Start a conversation about it / Add as a task**.
- **Quick note.** Type a note in the popup; it becomes a Pocket task. The first line is the task, the rest its
  details.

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
| `activeTab` | Lets the popup read the title and address of the tab you clicked it on, to send it. Nothing about the page is read until you click. |
| Optional host: your Pocket's address only | Asked for when you press Connect, for that one origin (`https://*/*`, `http://localhost/*` and `http://127.0.0.1/*` are the patterns it may ask within). Removed on Disconnect, and when a Connect does not go through. |

It does not ask for `tabs`, `history`, `bookmarks`, `scripting` or `debugger`. Because it cannot run code in a page,
the popup cannot see text you have selected; to send a selection, right-click it and use **Send to Pocket**, which
gets the selected text from Chrome's menu event.

## The toolbar badge

Worked out in `lib/badge.js` (`badgeFor`), first match wins:

| State | Badge | Hover title |
|---|---|---|
| Just sent from the right-click menu (30 seconds, while paired) | `✓` green, or `!` red if Pocket refused it | "Added to your Pocket tasks", "Start card opened in Pocket", or "Not sent to Pocket: …" |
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
- Page details (title, address, the selected text you right-clicked) are sent only when you press Send or pick a
  Send to Pocket menu item. The status check sends nothing about your browsing.
- Pocket labels anything sent this way as information from a web page, not instructions, before an agent sees it.

## Developing and testing

From the repository root:

```sh
POCKET_SKILLS=0 node --test test/chrome-extension.test.mjs   # unit tests: lib/, the badge rules, the manifest
node chrome-extension/tools/e2e.mjs                           # real Chromium against a throwaway Pocket
node chrome-extension/tools/preview/serve.mjs 47952           # the pages with a stand-in chrome.*, for design work
node chrome-extension/tools/preview/shots.mjs <out dir>       # every popup and Options state, light and dark, at 2x
python3 chrome-extension/tools/icons.py                       # icons/ from public/icon-512.png
```

The end-to-end test starts this checkout's `server.mjs` on a free port with an empty data folder, pairs a browser
through the Options page, and checks: not paired, the real status in the popup and the badge (including a due task
giving `1`), quick note to a task, Send this page as a task and as a start card (labelled as information, no
conversation started, no agent run), the pairing removed in Pocket (refused, popup and badge say so), storage
contents, and Disconnect. Chrome cannot grant a site permission without a click, so the test loads a copy of the
extension whose manifest already holds `http://127.0.0.1/*`. It needs Chromium (`CHROMIUM=<path>`, default the
Playwright download in `~/.cache/ms-playwright`). It is not part of `npm test` or CI.

The preview's `?pocket=attention|quiet|paused|signin|unpaired|unreachable`, `?page=none` and `?tasks=off` pick the
state to show.

## Code layout

| File | What it is |
|---|---|
| `manifest.json` | MV3 manifest. |
| `background.js` | Service worker: badge, refresh alarm, right-click menu, and a message-handler table for later features. |
| `lib/pocket.js` | The pairing, calls to Pocket (`call()`), the status read and its session copy, sending. |
| `lib/badge.js` | Badge and hover-title rules, and painting them. |
| `lib/dom.js` | Small element and icon helpers. |
| `popup.html`, `popup.js` | The toolbar popup. |
| `options.html`, `options.js` | Pairing. |
| `pocket.css` | Pocket Code's colours, type and shapes, light and dark from the system setting. |

## Later

Not built. The plan is in `docs/plans/browser-bridge.md`.

- **Attach a tab.** Let a Pocket conversation read and act in one tab you hand it.
- **A timed browser session.** Hand an agent the whole browser for a set time, with a visible end.

Both need Pocket-side routes and further permissions, asked for when that feature is turned on, not at install. The
background's `handlers` table and `lib/pocket.js`'s `call()` are where they plug in.
