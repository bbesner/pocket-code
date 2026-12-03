# Documentation image provenance

The **Pocket for Chrome** screenshots (`chrome-popup-attach.png`, `chrome-popup-controlling.png`) were recaptured on 2026-12-03 for **1.151.0 / build 268** (Pocket for Chrome 0.6.0) from the extension's synthetic preview stub (`chrome-extension/tools/preview/`, `?pocket=attention&chat=open&lists=1&inc=on`, with `&lent=chrome` for the second), dark theme, 360 pixels wide at 2x, with invented conversation and page titles substituted for the stub's and no production data or model calls.

The **Pocket Agents** screenshot (`agents-desktop.png`) was captured on 2026-12-03 for **1.144.0 / build 262** against an isolated fake-CLI Pocket Code server, using invented agent rosters, schedules and conversation titles with no production data or model calls.

The **desktop split** and **desktop Assistant home** screenshots were recaptured with the docs-only browser fixture on 2026-12-01 for **1.134.0 / build 252**. Both show the linked project names in the conversation rail. The split view also shows the project link below the running conversation title.

The previous set of workspace screenshots was recaptured from the **1.106.0 / build 198** frontend on
2026-11-15 with the docs-only browser mode, so the project card shows Conductor mode (the fixture switches it on for that one capture and off again). The set was last retaken before that at 1.73.0 / build 142 on 2026-10-20. They
show synthetic sessions, projects, files, tasks and Vault items supplied by the browser
test fixture, with no production data or model calls. Desktop captures are emulated Chromium
viewports (1600×1000 for the split view; 1440×900 for Files and the Vault, 1440×1260 for Projects, cropped to the
content area because the hero already shows the session rail); phone captures are
390×844 viewports, not physical devices.

| Image | Shows |
|---|---|
| `desktop-split.png` | The conversation rail (Chats, Projects, Files, Tasks, Vault) beside two conversations in split view |
| `mobile-workspace.png` | A conversation on a phone with the composer and message settings |
| `projects-desktop.png` | A project card with Conductor mode on (1.106): where we left off, next step, Done when, Works in, a checklist with a Passes when check, a due reminder, its conversation (1440×1260) |
| `files-desktop.png` | The Files library as a list, with kinds, sharing state and the project a file came from |
| `tasks-mobile.png` | Tasks on a phone: tasks and project reminders in one list (1.50), due first, one task carrying context from its session |
| `task-offer-mobile.png` | A reply ending with suggested-reply buttons, the first an agent's task offer (1.37) |
| `assistant-home-desktop.png` | Assistant mode at a desk (1.60): the message box, Waiting for you with an Inbox Watch alert, the library chips |
| `assistant-home-mobile.png` | Assistant mode's home on a phone |
| `inbox-mobile.png` | Inbox (1.69) on a phone: an unread alert, a digest and a look-ahead (invented entries) |
| `inbox-watch-rules-mobile.png` | Settings → Features → Inbox Watch (1.73) opening on Your rules |
| `inbox-watch-schedule-mobile.png` | Settings → Features → Inbox Watch (1.70): status, Pause, the default interval and a period |
| `inbox-watch-models-mobile.png` | The same sheet further down: the first pass and seven days of cost |
| `vault-desktop.png` | The Vault: an agent's waiting request with Deny, Always allow and Allow once, above five items with their kind, site and Agent access |
| `agents-desktop.png` | Pocket Agents: the Agents rail with five specialists beside one agent's email-triggered and weekday scheduled assignments (1440×900, dark mode) |
| `chrome-popup-attach.png` | Pocket for Chrome popup: the conversation dropdown, Give control for This tab, All of Chrome and Agent browser, Attach this page, and the In Pocket counts |
| `chrome-popup-controlling.png` | Pocket for Chrome popup while Controlling all of Chrome: Take back control and the last two things it did |

Projects, Files, Tasks and the Vault are switched on in the fixture for the capture only. Reproduce the
set from the repository root:

```bash
POCKET_DOCS_SCREENSHOTS="$PWD/docs/images" POCKET_DOCS_ONLY=1 node test/browser.mjs
```

Drop `POCKET_DOCS_ONLY=1` (or use `npm run test:browser` with `POCKET_DOCS_SCREENSHOTS`) to
capture and then run the entire browser suite. Set `PUPPETEER_EXECUTABLE_PATH` if Chrome is
not in the default location. The capture helper is `test/docs-screenshots.mjs`. Inspect the
images before committing them and keep alt text in the Markdown.

Other images in this directory are older release illustrations or screenshots retained
for historical design documents. They are not the current README screenshot set.

## Subagents previews (1.16.0 / build 49)

`subagents-mobile.png` (390×844) and `subagents-desktop.png` (1440×900) were captured
on 2026-10-06 by the Subagents regression in `test/ui-regressions.mjs`, using synthetic
tasks and the actual frontend. The phone shows a working agent; the desktop shows
its completed result. These are emulated Chromium views, not physical-device tests.
Capture with `POCKET_SCREENSHOTS=/tmp/pocket-preview npm run test:browser` and copy
those two images from that directory after inspecting them.

## Appearance modes (1.38.0 / build 84)

`appearance-light.png` and `appearance-dark.png` show the same synthetic conversation
at 1440×900 in light and dark mode with the orange accent. Captured 2026-10-11 from
`test/theme-browser.mjs`; no production data or model calls. Reproduce with:

```bash
POCKET_THEME_ONLY=1 POCKET_SCREENSHOTS=/tmp/pocket-themes node test/browser.mjs
```

Copy `theme-light-clay-chat-1440.png` and `theme-dark-clay-chat-1440.png` from that
directory after inspecting them. The suite also captures phone views and blue/purple
palettes. Emulated viewports do not replace installed-app checks on physical devices.
