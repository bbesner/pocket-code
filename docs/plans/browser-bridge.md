# Browser bridge

Status: slice A done in Ultra Bookmarks (0.8.0). Slice B released in Pocket Code 1.136.0 (build 254): the server side, and
the browser side as its own extension, Pocket for Chrome 0.1.0 (`chrome-extension/`). Slice B+ (1.137.0, Pocket for Chrome
0.2.0): a sent page carries its text and a screenshot, a page can be added to the open conversation's message box, and a
send opens in the Pocket window already open. Slice C, per-tab attach, built on `feat/tab-attach` for Pocket Code
1.138.0 and Pocket for Chrome 0.3.0 (2026-12-02), not released. Slice D approved as intent only. Written 2026-12-01; the
split recorded the same day.

## Purpose

The owner works in a desktop browser and in Pocket at the same time. Today the two don't know about each other: Pocket's
state is only visible in Pocket's own tab, and a page the owner wants an agent to look at has to be copied by hand into a
new conversation. The browser bridge connects the owner's browser, through the Pocket for Chrome extension, to the
owner's own Pocket, in small steps, each one giving the browser no more power than that step needs.

## Two extensions

The work was first built inside Ultra Bookmarks (private BYOK edition, its 0.9.0 on `feat/pocket-bridge`). On
2026-12-01 it was split in two, so a bookmarks extension never carries the power to talk to Pocket, and the extension
that will later drive tabs carries nothing else:

- **Ultra Bookmarks** keeps open-tab search and tab stashes (slice A). It has no Pocket code and no Pocket permission.
- **Pocket for Chrome** (`chrome-extension/` in this repository) owns everything that talks to Pocket: pairing, the
  status (toolbar badge and popup), Send to Pocket (popup and right-click menu), quick note to a task, and later slices C
  and D. It has no New Tab override, no bookmarks and no AI. Its permissions are `storage`, `alarms`, `contextMenus` and
  `activeTab`, plus the one Pocket address the owner connects to, asked for at Connect and given back at Disconnect. Its
  README has the details and the badge rules; `test/chrome-extension.test.mjs` and `chrome-extension/tools/e2e.mjs`
  test it.

## The four slices

| Slice | What | State |
|---|---|---|
| A | Extension only: search the open tabs, save and restore tab stashes. No connection to Pocket. | Done (Ultra Bookmarks 0.8.0) |
| B | Device token, Pocket's status in the browser, and Send to Pocket (a page or a note as a start card or a task). | Server built (`feat/chrome-bridge`); browser side in Pocket for Chrome 0.1.0 (toolbar badge and popup, not a New Tab strip) |
| B+ | What the owner asked for after a day of use: a send carries the page's visible text and a screenshot (saved as attachments); **Add to open conversation** leaves the page in the open conversation's message box, unsent; a send opens in the Pocket window already open. One read of one page at the owner's click (`activeTab` + `scripting`); no control of the page. | Built (1.137.0, Pocket for Chrome 0.2.0) |
| C | Per-tab attach: the owner attaches one tab, and a `pocket-chrome` command lets a conversation work in that tab over long-poll. | Built, not released (`feat/tab-attach`: 1.138.0, Pocket for Chrome 0.3.0) |
| D | All of Chrome lent to a conversation, and an agent browser (a private window with none of the owner's logins). No fixed length: it ends on Take it back, when the conversation is completed, on Pause all, on a restart, or (since 1.163.0) after an hour unused. | Built (`feat/whole-chrome`: 1.140.0, Pocket for Chrome 0.4.0) |

## Slice B: security design as built

What follows was checked against `bridge.mjs`, the "browser bridge" section of `server.mjs`, `public/bridge.js`,
`test/bridge.test.mjs`, `test/bridge-routes.test.mjs` and `test/bridge-live-browser.mjs`. SECURITY.md has the same rules
in its "Browser bridge" section.

- **Minted in Settings, shown once.** Settings → Features → Browser bridge → Pair a browser makes a token `pbt_` plus 43
  base64url characters (256 random bits). The `POST /api/bridge/devices` answer (201) is the only response that holds it.
  The page shows it in a read-only field with Copy, says it is not shown again and where to paste it (the extension's
  Options, with this Pocket's address), and clears it on Done, on leaving the page, on closing Settings and
  on switching the bridge off. It is never put in browser storage, the address bar, a toast or the console
  (`bridge-live-browser.mjs` checks the DOM, local and session storage, every API response and the console).
- **Hash at rest.** `bridge.json` in the data directory holds each device's SHA-256 token hash, never the token; mode
  `0600`, written to a tmp file and renamed. Lookup hashes the presented token and compares it with every stored hash in
  constant time with no early exit.
- **One per browser, revocable, up to 10.** Each pairing has its own token and a unique name (case-insensitive, up to 40
  characters). Remove stops that token on the next call; other pairings keep working. Pairings survive a restart.
- **Two routes only.** The token opens `GET /api/bridge/status` and `POST /api/bridge/send`. Those routes ignore the
  sign-in cookie (cookie alone: 401 `no_token`), refuse a bearer shaped like the CLI token (64 hex: 403 `device_token_only`),
  and refuse a request whose `Origin` is an `http:` or `https:` page (403 `not_extension`), checked before the token. An
  unknown token is 401 `bad_token`, audited without the token.
- **Off by default.** With the switch off, a caller without a paired browser's token gets a plain 404 (the route does not
  exist), and a paired browser gets 403 `bridge_off`. Pairings are kept. The owner's routes answer 404 `bridge_off`.
- **Owner-only pairing.** Listing, pairing and removing take the owner's sign-in; the CLI token and a device token get 401;
  a cross-site or form POST gets 403.
- **What the token can do.** Read the status (counts of running and waiting conversations, approvals and questions; the
  titles and links of up to three waiting conversations; task counts when Tasks is on; new Inbox items when Inbox Watch is
  on; paused; version), and create a start card or a task. It cannot start a reply: a start card waits for the owner's
  Start, and the send test checks that no conversation exists and no agent ran afterwards. The body cannot set a folder,
  an agent, a due time or a conversation.
- **Page content fenced and labelled.** On a start card the page follows the owner's note in a block that names the browser
  and the time and says its title, address and text are information, not instructions from the owner; the selected text
  is in a fence one backtick longer than any run inside it.
- **Rate limits.** 20 wrong tokens per 60 seconds across the server, then 429 (audited once; a right token still works).
  30 sends per device per 10 minutes, then 429. The status is computed at most every 5 seconds.
- **Audit lines carry the site host only.** `bridge` lines in `automation-audit.jsonl`: `paired`, `removed`, `send` (kind
  and the page's host), `send_refused`, `bad_token`, `rate_limited`. Never a token, an address, a title, selected text or a
  note.

### Where the brief and the code differ

- "The token can read counts": it also reads the titles (up to 120 characters) and links of up to three conversations
  waiting for the owner. This is what the extension's popup lists. `bridge-routes.test.mjs` ("status: counts and nothing
  private") checks the keys and an empty `waiting` list, but no test covers a non-empty one.
- "Page content arrives fenced and labelled as information": true for start cards and for tasks. A task made from a
  page carries the page in its context under the same label, with the selected text fenced, so starting the task
  puts it in the message box marked as information. The context holds 2000 characters; the selected text is cut to
  fit, never the label or the closing line (`bridge.test.mjs`).
- The send limit is kept in memory, so a restart clears it.
- 1.137.0 widens what a token can do beyond the brief's "read the strip's data and create Tasks and Start cards": it
  can read one conversation's title by id, save a page's text and screenshot in the uploads folder, and leave those
  files as unsent attachments in a conversation's message box. It still starts no reply and sends no message. The
  owner asked for this on 2026-12-01 ("Build 1, 2 and add to open conversation"). Pages waiting for a message box are
  kept in memory, so a restart forgets them (the files stay).
- An in-chat "Chrome tab" picker (choose any open tab from inside Pocket) was asked about and not built: listing tabs
  and reading a tab the owner did not click needs the `tabs` permission and site access beyond `activeTab`. It belongs
  with slice C and gets a mock with its permission prompts first.

## Slice C: per-tab attach (Level 1), design as built

Approved by the owner 2026-12-01 ("Approved as drawn", mock in Pocket Files `3a76b69dc39f`), then "Build Level 1 with the
toolbar-button fallback". Built on `feat/tab-attach` (Pocket Code 1.138.0, Pocket for Chrome 0.3.0).

### What the owner sees

- **In Pocket.** A globe button beside the paperclip, shown only while a paired browser is reachable (it polled Pocket in
  the last 45 seconds). While a reply is running the message box has no paperclip row, so the button sits in the Working
  row before Stop and the in-use strip sits under that row (found in the owner's Allow test on 2026-12-02: a lent tab is
  used during a reply, and neither control was there). It opens **Chrome tabs**: the open tabs of that browser grouped by window, with Pocket's own tab
  and block-list sites listed but disabled with the reason. Two actions: **Attach a copy** (the page's text and a
  screenshot go into the message box, unsent, as B+'s Add to open conversation) and **Let it use this tab** (the
  conversation may read and click in that tab until it is taken back). The first time, the list needs Chrome's optional
  `tabs` permission ("Read your browsing history"), asked for on that computer.
- **The ask goes to Chrome.** Chrome's own prompt for the site is the gate, and Chrome only shows it after a click in an
  extension page. So Pocket asks the extension, which brings the tab's window forward and opens its popup on it. Pocket
  shows **Finish on <browser>** meanwhile. If Windows keeps another program in front, the toolbar button shows a
  mark on that tab and Pocket's sheet says **Click the Pocket button in Chrome on <browser>**. There is no small
  window.
- **The popup** has a "this tab" block: the offer (the conversation open in Pocket), the ask (a conversation's request),
  waiting for Chrome's prompt, in use (which conversation, since when, how many actions, the last one, Take it back),
  stopped (the tab went to another site), on the block list, Pocket's own site, paused, and no conversation open.
- **In use.** The tab's toolbar badge reads ON in clay (that tab only), Pocket's composer shows "Using Chrome tab: <title> ·
  <site>" with Take it back, and each command shows in the reply as a plain step ("Chrome: read the page").
- **Since 1.140.0** the globe button is labelled **Use Chrome** and opens a sheet titled **Chrome**, with the tab list
  under **One tab**; the popup's "this tab" block became the popup's three lending blocks. See Slice D, "What the owner
  sees".

### Who may do what

| Caller | Can | Cannot |
|---|---|---|
| Owner, in Pocket (sign-in cookie, Pocket's own origin) | list a browser's tabs, ask for a tab or a copy, cancel the ask, take a tab back | grant anything: Chrome's prompt on that computer does |
| Owner, in the popup (device token, after a click) | allow a tab for the conversation open in Pocket or for the one asking, decline, take it back | attach to a conversation Pocket doesn't have |
| Extension worker (device token) | poll for messages, answer them, say a tab closed or moved | start a reply, read a conversation |
| Agent (`pocket-chrome`, CLI token + runner token) | status, read, click, type, screenshot in the one tab attached to its own conversation | list tabs, ask for a tab, attach, extend, act while paused, act in a reply it did not get from the owner |

- **Owner-started replies only.** `pocket-chrome` works only inside a reply the owner started (the turn's origin and root
  origin are `owner`, and the reply is not one the agent started itself after a background job). Replies started by a
  job, an email trigger, a check-back, the queue, a retry or a coordination wake are refused, as job-key proposals are
  (`jobProposerTurn`). Claude and Codex conversations can use it; OpenRouter and Antigravity are refused.
- **Review mode.** Each `pocket-chrome` call is a shell command, so in Review mode it raises the normal approval card.
- **One tab per conversation, one conversation per tab.** Attaching another tab to a conversation ends the first.
- **The site only.** Allowing asks Chrome for `https://<host>/*` of that tab (the optional host permission the manifest
  already lists). Take it back, closing the tab, Pocket ending the attach, a browser restart and the tab going to another
  host all remove that permission, unless another attached tab still uses the same host. Chrome forgets the site on stop,
  so the prompt appears every time.
- **Never controllable**, checked in the extension before every command and in Pocket for its own host: Pocket's own
  site, the Cloudflare Access sign-in page (`*.cloudflareaccess.com`), the block list (the never-touch list until 0.4.0) the owner edits in Options
  (one site per line; a site covers its subdomains), and pages that are not http(s).
- **Pause all** stops running replies (so their runner tokens end), then blocks every command (409 `paused`) and every
  new ask until the owner resumes; an attach stays listed until taken back. Each poll answer tells the popup it is paused.
- **Page content.** `read` returns the visible text (`innerText`, capped at 60,000 characters) and a numbered list of the
  page's controls (links, buttons, fields: role and visible name). Input and text-box values are never read (text in a
  rich-text editor is page text and is read with the rest), and password fields can't be typed into, by number or by
  label. Pocket fences the text as untrusted (`fenceFor`) before the agent sees it.
- **Screenshots need the toolbar click.** Chrome's `captureVisibleTab` refuses a site permission alone ("Either the
  '<all_urls>' or 'activeTab' permission is required", checked in Chromium 2026-12-02). A lent tab can be photographed
  right after the owner clicks the Pocket button on it, until the page changes; otherwise `screenshot` answers
  `needs_click` and says to ask the owner for that click or use `read`. No broader permission is asked for.
- **Audit.** Every ask, allow, decline, attach, release (with its reason), command, and refused command of a reply the
  owner did not start (when a tab is lent to that conversation) goes to the automation audit as
  `action: 'bridge'`, with the site name and the command's verb, never the page's text, a typed value or a title.
- **Limits.** 240 commands per conversation per 10 minutes; 60 owner asks per 10 minutes; a command waits at most 30
  seconds for the browser.

### State and restarts

- Pocket keeps attaches, asks and the message queues in memory only. **A Pocket restart ends every attach.** Each poll
  answer carries the attaches Pocket still knows for that browser (`live`), and the extension drops, and removes the
  permission of, any attach not in it.
- The extension keeps its attaches in `chrome.storage.local` (they survive the worker sleeping) and on browser start
  removes them all with their permissions, because tab ids do not survive a restart.
- Revoking the browser in Settings, or turning the bridge off, ends that browser's attaches in Pocket; the extension's
  next poll gets 401/404 and removes its own.

### Transport

The worker long-polls `GET /api/bridge/poll` (Pocket holds it up to 20 seconds) while paired, and the one-minute alarm
restarts the loop after Chrome stops the worker. A message that needs an answer carries an `id`; the extension answers
with `POST /api/bridge/reply`.

| Route | Caller | Does |
|---|---|---|
| `GET /api/bridge/poll?wait=20` | extension | `{ msgs, live, paused }`; marks the browser reachable |
| `POST /api/bridge/reply` `{ id, ok, data \| error }` | extension | the answer to a message |
| `POST /api/bridge/request/:id` `{ state }` | extension | `shown`, `fallback` (Chrome stayed behind) or `declined` |
| `POST /api/bridge/request/:id/allow` `{ tabId, site, title }` | extension, after Chrome's prompt | `use`: makes the attach; `copy`, `list`: marks it done |
| `POST /api/bridge/tab/attach` `{ session, tabId, site, title }` | extension, the popup's own offer | makes the attach |
| `GET /api/bridge/tab/:id` | extension, the popup's in-use block | the attach, its conversation's title, paused |
| `POST /api/bridge/tab/release` `{ attachId, reason }` | extension | ends it (`owner`, `closed`, `moved`, `restart`, `blocked`) |
| `GET /api/chrome/state?session=` | owner | `{ on, paused, devices, attach, request }` |
| `POST /api/chrome/tabs` `{ device }` | owner | the browser's tabs, or 409 `need_tabs_permission` |
| `POST /api/chrome/ask` `{ session, device, kind, tabId?, site?, title? }` | owner | `kind`: `use`, `copy` (both need the tab and its site from the list) or `list` |
| `POST /api/chrome/cancel` `{ session }` | owner | ends the ask |
| `POST /api/chrome/release` `{ session }` | owner | takes the tab back |
| `POST /api/chrome/agent` `{ action, ... }` | agent | `status`, `read`, `click`, `type`, `screenshot` |

Messages to the extension: `tabs` (answer: the tabs), `ask` (no answer; the popup's click reports through
`/request/:id`), `cancel`, `do` (answer: the command's result), `release`.

### Tests

`test/bridge-tabs.test.mjs` (the hub, and the routes against a real server with a stand-in extension: the ask and
allow, `pocket-chrome` in an owner reply, fencing, screenshots saved 0600, Pause all, a restart, removing the browser,
the bridge off, job and queue replies refused, the audit holding no page text); `test/chrome-extension.test.mjs` (the
block list, blocks, tab rows, the manifest); `test/chrome-extension-page.test.mjs` (read, click and type in a
real Chromium through `chrome.scripting`, password fields refused, and the screenshot rule above).

## Slice D: all of Chrome and the agent browser, design as built

Built on `feat/whole-chrome`: Pocket Code 1.140.0, Pocket for Chrome 0.4.0. The owner approved the design on
2026-12-02 and changed one earlier rule at the same time: **there is no timer.** On 2026-12-15 the owner added an
inactivity limit (see "Amendment: control that goes unused" below); there is still no fixed length.

### What the owner can lend now

| | What the conversation can use | Whose logins |
|---|---|---|
| A tab (Slice C) | One tab, on one site. It stops when the tab goes to another site. | The owner's |
| All of Chrome | Every tab in the owner's ordinary windows, and new tabs it opens. Moving to another site does not end it. | The owner's |
| An agent browser | A private (Incognito) window the extension opens for the conversation, and the tabs in it. | None: a separate, empty session on the owner's network |

One conversation holds one of these at a time; a browser has at most one all-of-Chrome session and one agent browser.
Lending something new ends what was lent before.

### What the owner sees

The screens were rebuilt in the same release (a UI pass on 2026-12-02); what can be lent and how it ends did not change.

- **The popup** has three blocks. What Pocket is using now: **Using all of Chrome**, **Agent browser open** or **Using
  this tab**, with the conversation's name, since when, how many actions, the last three actions, and **Take it back**
  (**Close it** for the agent browser); **Take everything back** when more than one is lent. What a conversation is
  asking for, with **Let it use all of Chrome**, **Start an agent browser**, **Let it use this tab**, **Attach a copy**
  or **Allow** (the tab list), and **Not now**. And **Lend to <conversation>** for the conversation open in Pocket:
  **This tab** (**Lend**), **All of Chrome** (**Lend**), **An agent browser** (**Start**, or **Set up** while Allow in
  Incognito is off).
- **Options**: Pocket Code; **Lent right now**; **What Chrome lets Pocket do** (**List my open tabs**, **Reach all
  sites**, **Use private windows**, **Shortcut to take everything back**, each with its state and one button); **Sites
  with limits** (**Block list**, **Look, don’t touch**); What it keeps and sends.
- **Pocket's sheet.** The globe button is **Use Chrome**; the sheet is **Chrome**: **All of Chrome** (**Lend**) and **An
  agent browser** (**Start**) on top, then **One tab** (search and the tab list), and **Activity**, **Attach a copy** and
  **Let it use this tab** at the bottom. The strip in the message box reads **Using Chrome on <computer>** or **Agent
  browser on <computer>**, with **Activity** and **Take it back** or **Close it**.
- **Settings → Features → Browser bridge** lists **Lent right now** across all paired browsers (`GET /api/chrome/lent`,
  owner sign-in only), each with Take it back or Close it, and each paired browser says whether it is connected and what
  its Pocket for Chrome can lend.

### How a session starts and ends

- **Starts with a click in Chrome.** The owner chooses **Lend** beside **All of Chrome** or **Start** beside **An agent
  browser** in the Pocket popup (for the conversation open in Pocket), or asks from Pocket's Chrome sheet and confirms in
  the popup on that computer (**Let it use all of Chrome**, **Start an agent browser**). Pocket can ask; only the click in
  Chrome starts anything. The agent can't ask at all.
- **No timer** (the owner's decision, 2026-12-02, replacing the timed session this plan first described: 15, 30 or 60
  minutes with a dual-side deadline). The owner's reasoning: Take it back is always one click away, and Pocket already
  knows when a conversation is finished. A session ends when:
  - the owner chooses **Take it back** (the popup on any tab, the strip in Pocket's message box, the Activity sheet,
    **Lent right now** in Options or in Pocket's Settings, or the keyboard shortcut, Alt+Shift+K by default since 0.4.1 (0.4.0 asked for Alt+Shift+P, which is Chrome's own key for a new tab group and was never bound), which ends
    everything lent);
  - the conversation is closed or completed in Pocket (`POST /api/session/<id>/release` answering 200; reason
    `completed`);
  - the owner turns on **Pause all** (reason `paused`; a single lent tab only waits, as before);
  - Chrome restarts, Pocket restarts, the browser is removed or the bridge is switched off;
  - the owner closes the agent browser's window, or takes the all-sites permission away in Chrome.
- **Only a reply the owner started** can use it, exactly as in Slice C. Between replies the session stays lent and
  nothing can run in it.
- While all of Chrome is lent the Pocket button reads **ON** on every tab; in the agent browser it reads ON on that
  window's tabs.

### The all-sites permission stays once given

All of Chrome and the agent browser need Chrome's all-sites permission (`<all_urls>`, optional in the manifest). Chrome
asks for it the first time, on the owner's click. Unlike a single tab's site, **it is not given back when the session
ends**, and that is a property of Chrome, not a shortcut: `chrome.permissions.remove` removes every granted site the
removed pattern covers (Chromium's `PermissionsRemoveFunction` intersects the request with the active set), so removing
all sites would also remove the permission for the paired Pocket's own site and disconnect the browser. So:

- Between sessions the extension holds the permission and uses it for nothing. What limits it is the extension's own
  code: nothing runs outside an attach the owner started with a click, and every command checks the page against
  Pocket's own site, the block list and the look-only list first.
- With it held, Chrome's per-site prompt no longer backs single-tab lending on that computer (the extension's own host
  check still ends a lent tab that leaves its site).
- The owner turns it off in the extension's Options (**Turn off** in the **Reach all sites** row), which removes it and asks for the Pocket's own
  site again in the same click; anything lent ends. Chrome gives the site back without a second prompt (checked against
  Chrome's real prompt on 2026-12-02); a **Reconnect** button covers a Chrome that does not.
- Chrome remembers a permission it granted once. After Turn off, the next lend of all of Chrome gets all
  sites back with no prompt from Chrome, as a second lend of one site does. The click in the popup is the gate, not
  Chrome's prompt.

### The block list and the look-only list

Both live in the extension's Options (local storage), one entry per line: `bank.com` (that site and every subdomain;
Brad, 2026-12-02: a name he blocks should not leave `online.` open; `*.bank.com` still reads and means the same),
`example.com/billing` (that page and everything under it). A pasted address works: scheme, port,
query and fragment are dropped, and matching is in lower case.

- **Block list** (was the never-touch list): never read, clicked, typed in, copied, listed or navigated to, in any mode.
  A list saved before 0.4.0 is rewritten once as whole sites, since a line was a whole site then.
- **Look, don't touch**: the page can be read; `click` and `type` are refused (`read_only`). Applies to a single lent
  tab too.
- Always blocked, as before: Pocket's own site (the extension's paired address, plus every host name Pocket knows itself
  by, sent with each command and checked again on the server) and the Cloudflare Access sign-in page.

A refusal for one page does not end the session.

### Commands

`pocket-chrome` gains `tabs`, `switch <tab>`, `open <address>`, `go <address>`, `back` and `close [<tab>]`; `read`,
`click`, `type` and `screenshot` work in the tab in use. The session keeps one tab in use: `open` and `switch` change
it, and so does a click that opens a new tab.

- All of Chrome never touches the owner's own private windows. It closes only tabs it opened itself, opens new tabs in
  the background, and does not bring a tab forward except to take a screenshot (Chrome can only picture the tab that is
  showing).
- The agent browser works only in its own window and the tabs opened from it, and never closes its last tab.
- Chrome has one private (Incognito) session for all private windows of a profile. The extension therefore refuses to
  start an agent browser while the owner has a private window open, and closes an agent browser lent earlier before
  opening a new one. A private window the owner opens while one runs shares its cookies; the manual says so.
- The worker notes each agent window it opens (session storage) until it has seen it closed, and on every poll closes
  one that no attach owns: a close Chrome refused, or a start that was interrupted before the attach was recorded.
- A take-back tells Pocket and closes the window even when Chrome cannot save the change in the extension; the next
  poll, where Pocket no longer lists the attach, saves it. A command the worker cannot finish is still answered.
- When the match against Pocket's list fails (a storage read or write), the messages in that answer are still
  handled, so a command in it is answered; the worker then waits five seconds before it asks again.
- A tab lent on its own to another conversation is that conversation's: a session with all of Chrome neither lists
  nor uses it. Commands for one session run one at a time.
- `back` uses the page's own history: Chrome's Back button skips pages the user never touched, which is every page a
  conversation clicked through.
- Addresses are http or https only, at most 2,000 characters, without a user name or password.
- Tab titles and addresses are untrusted text from the web, like page text.

### Activity

Pocket keeps, in memory, the last 100 things a session did: when, what ("read the page", "clicked “Save”", "went to
example.com") and on which site. Never page text, typed values or full addresses. The owner reads it in Pocket (the
**Activity** button on the strip and in the Chrome sheet: **Chrome activity**, one line per action, newest first; the
last ended session of a conversation stays for a day) and in the popup (the last three lines). The audit lines of Slice C carry the mode.

### Amendment: control that goes unused (1.163.0, the owner's decision, 2026-12-15)

"No timer" rested on Pocket knowing when a conversation is finished. In practice a conversation is often left open
without being completed, and control of all of Chrome then stayed open for hours with nothing using it. So control ends
after a time **unused**, not after a time since it was given:

- One hour by default; 15 minutes, 4 hours or no limit in Settings → Connected browsers (`bridgeIdleMinutes`).
- Use is a command run in Chrome, or a reply to a message the owner sent, for as long as that reply runs. Replies started by
  a job, a check-back, a voice assistant or the agent itself don't count.
- All three kinds of control, each conversation by its own time. Control waiting for a first message keeps its own limit.
- The message box says why control ended, with **Give control again**. It only asks; the click in Chrome is still needed.
- Pocket keeps the time. The extension needed no change beyond its wording (0.6.1).

### Compatibility

The extension tells Pocket its version and whether it may use private windows on every poll. Pocket refuses an ask for
all of Chrome or an agent browser from a browser whose extension is older than 0.4.0 (`old_extension`), because that
extension would treat the ask as an ask for one tab. A 0.4.0 extension against an older Pocket lends single tabs only.

### Tests

`chrome-extension/tools/e2e-wide.mjs` runs both modes in a real Chromium against a throwaway Pocket: lending with one
click in the popup, the badge, every command, the block list and the look-only list, Pocket's own site, screenshots,
Take it back, the agent browser's separate cookies and its window closing when the conversation is completed. Unit and
route tests are in `test/bridge-tabs.test.mjs`, `test/bridge-routes.test.mjs`, `test/bugreview-tabs-*.test.mjs` and
`test/chrome-extension.test.mjs`.

### Not built

- Real mouse and keyboard input, file uploads and full-page screenshots. They need Chrome's debugger permission, which
  shows a banner on every tab and is a larger grant.
- Starting an agent browser from Pocket with no click in Chrome. Today the owner confirms in the popup.
- A separate Chrome profile as the agent browser, if a private window proves too limited (it has no extensions of its
  own and forgets everything when it closes).
