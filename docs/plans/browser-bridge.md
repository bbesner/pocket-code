# Browser bridge

Status: slice A done in Ultra Bookmarks (0.8.0). Slice B released in Pocket Code 1.136.0 (build 254): the server side, and
the browser side as its own extension, Pocket for Chrome 0.1.0 (`chrome-extension/`). Slice B+ (1.137.0, Pocket for Chrome
0.2.0): a sent page carries its text and a screenshot, a page can be added to the open conversation's message box, and a
send opens in the Pocket window already open. Slices C and D approved as intent only, not built. Written 2026-12-01; the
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
| C | Per-tab attach: the owner attaches one tab, and a `pocket-chrome` command lets a conversation work in that tab over long-poll. | Not built (Pocket for Chrome) |
| D | A timed full-browser session for a conversation. | Not built (Pocket for Chrome) |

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

## Slices C and D: approved intent, not built

Only the intent the owner approved is recorded here. There is no design yet.

- **C, per-tab attach.** Control is granted by an explicit Attach click on one tab, and it grants that site only. A
  `pocket-chrome` command reaches the extension over long-poll.
- **D, a timed session.** A full-browser session lasts 15 minutes by default, with 30 or 60 minutes as options. The owner
  can extend it by a click only in its last 2 minutes; the agent can never extend it. Both sides keep the deadline as a
  duration. At expiry the extension removes Chrome's permission. A Pocket restart ends the session, and so does Pause all.
- **Both.** Only a reply the owner started may drive the browser. Pocket's own site, the Access sign-in page and a
  never-touch list can never be controlled. Password field values are never read.
