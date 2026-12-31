# DESIGN.md — Pocket Code

**Mode:** Operate. The user completes tasks: open session → read → send → done.
Scanability and native feel outrank expression; brand lives in warm material and one accent.

**World: "warm ink workbench."** A quiet, warm near-black surface — paper-in-lamplight, not
terminal green-on-black. Chat reads like a document. The machine's activity (tool calls) is
visibly *machinery*: small monospace ledger lines, dim, truthful. One living element: the
clay ember that breathes while Claude works.

## On screen: the rail row and the tab (1.191, colleague request)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density unchanged; existing tokens only.
Read: someone with many conversations, some in split panes, looks at the rail to see which ones are in front of them.
The `--raised` background alone was easy to miss, and a conversation in a pane had no mark at all.

- **One mark, the clay bar**, the same idea as the rail switch's bar for the main area's view (1.76.2). A rail row that
  is on screen keeps `--raised` and gains a 3px `--clay` bar at its leading edge, inset 8px top and bottom, with the
  outer corners square and the inner ones 2px. A tab that is on screen gains a 2px `--clay` bar under its title, inset
  10px. No new colour, and the bar follows the owner's highlight colour.
- **Main and pane read the same in the rail** (`.cur`, `.beside`): both are on screen. In the tab strip the raised tab
  is the main area's and a bar alone is a pane's, because a tab click changes the main area only.
- **Still.** The ember is the only thing that moves and means a reply is running; the bar has no animation or
  transition, and state keeps its own words and colours.
- **Why a bar, not a tint.** The bar touches no text, so every title, state and pinned colour keeps the contrast it
  already had on `--raised`, in both themes and with a custom highlight colour. A clay-tinted row would have to be
  re-checked against each of them.
- **Detector note.** impeccable flags the bar as `side-tab` (a coloured stripe on one side of a card). Waived here: it
  is the current-item indicator of a navigation list, shown on at most four rows, not an accent on content cards.
- `aria-current="page"` on the main row and tab, `aria-current="true"` on a pane's; a pane's tab adds **Open beside**
  to its hover text. `forced-colors` draws the bar in `Highlight`.

## Pocket sessions and Reminders in Tasks (1.186)

Pinned Operate refinement (design-studio → impeccable): VARIANCE 3, MOTION 2, DENSITY 5; existing tokens and components,
no new colour, font, icon or motion. Read: what the owner needs to know about a task is whether to sit down and open a
conversation for it or to go and do it. Replaces 1.185's Work and Personal, which answered a question they did not have.

- **Two kinds.** A **Pocket session** is work the owner opens a conversation for. A **Reminder** they do themselves: a
  call, a deposit, an errand, for business or not. There are no tags, colours or custom kinds.
- **The filter** is the Files filter row (`.doc-filters` chips with counts): All, Reminders, Pocket sessions, above the
  list and in the rail, one choice per device for both. It shows once the list has both kinds. Because the rail then has
  a filter called **All**, its link to the full page reads **Full list** while the filter shows.
- **On the row**, under All, both kinds are named in the line's own dim ink: neither is the exception. Under one kind, or
  when the list has only one, the word is left out.
- **The sheet leads with what the kind calls for.** Pocket session: Start, Open the conversation, Mark done. Reminder:
  Mark done, Remind later, then Start and Open the conversation, so a reminder that turns into work is one tap away. One
  row changes the kind and says what the other one means.
- **Project reminders** show under Reminders. Check-backs and job keys are nothing the owner has to do, so they show
  under All only.
- **Counts.** The heading counts what is shown. The Tasks entry and the app icon keep counting everything due, because a
  filter left on must not hide a missed task.

Rendered checks (`test/tasks-kind-live-browser.mjs`): the list, rail, form and both sheets at 1280 and 390, dark and
light; touch targets, focus after a choice, overflow and axe.

## Past due in Tasks (1.179, colleague request)

Pinned Operate refinement (design-studio → impeccable polish): VARIANCE 2, MOTION 1, DENSITY 7; existing tokens and
components, no new colour, font, icon or motion. Read: the owner (and Damon, who asked) keeps a long dated list and
could not tell a task missed days ago from one that came due this morning, because both wore the amber **Due**. The
list and the count now say which is which without anyone reading dates.

- **The rule.** Past due is a due item (task or project reminder) whose day is before today on the device showing it.
  Due today stays amber however many hours ago its time was. It is worked out in the browser (`isLate` in
  `public/tasks.js`); the server's `due` flag, the announcements, the order and the app icon's count are unchanged.
- **Words first, colour second.** The row's date reads **Past due Dec 18 9:00 AM** in `--err` where a due one reads
  **Due Dec 22 9:00 AM** in `--warn` (`.due-label.late`), at the same size and weight. `--err` gains this one meaning
  beside "didn't finish": a date you missed. The task's sheet says the same. Nothing else on the row changes: no fill,
  no border, no icon, so a list that is all past due is still a calm list.
- **Counts in words.** The **To do** heading, workspace headings, the phone's Tasks chip and the tab say *4 due
  (3 past due)*; the brackets are there because the three are among the four. Only the bracketed part is `--err`
  (`.late-count`), at the heading's own weight.
- **The second count.** The Tasks segment keeps its amber count of everything due and gains a smaller `--err` one for
  the past-due part (`.badge.badge-late`, 15px against 18px, 14px against 16px on the icon; ink `--on-warn`, better
  than 6:1 in both themes). Where the entry has its name in a row (four entries or fewer, or the pressed entry of a narrow
  rail) the two sit side by side, 2px apart. Where the icon stands over its name (five or more entries) there is no
  room beside the count: side by side, the pair ran past the entry's own edge into the next entry, whose top corner
  the Vault's lock uses. So the past-due count takes the icon's other top corner, mirroring the due count, the way the Vault's
  lock already does. The segment's `title` and `aria-label` say both in words (*Tasks, 4 due, 3 past due*), since a
  colour and a size cannot be heard.
- **A narrow rail of named entries.** Four named entries and one count exactly fill a 320px rail, so while the second
  count shows the switch drops to icons-with-the-pressed-name at 343px instead of 319px (the fallback it already has).
- **Not changed.** Project cards and the Projects list keep their amber **Due**; they were not asked about and a card
  already shows its date. The app icon shows one number, because the system badge has no second.

Rendered checks (`test/tasks-late-live-browser.mjs`): the list, the sheet and the rail at 1280 and 390, dark and light,
with four entries and with five or more; no horizontal overflow; text and badge contrast measured; axe on the list and
the rail head; the day boundary
checked a minute either side of midnight.

## UI/UX test pass (1.124.5)

Pinned Operate audit (design-studio → impeccable): variance 3, motion 2, density 6; held to this file as written, no
redesign, no new tokens, no new pattern unless a flow was broken without one. 242 surfaces were swept at six widths in
both themes and 56 fragile flows were driven by hand. What the pass settled, so the next change does not reopen it:

- **Target sizes.** A control is 44px on touch and may drop to 36px only inside `@media (pointer: fine)`. This holds for
  chips inside cards and sheets too (Inbox entry actions, tab close, sheet close, the code block's Copy).
- **Sheet insets.** Every line of a sheet starts on its heading's text edge. A help line, a scope label or an environment
  block gets the 14px inset from one weak rule (`:where(.sheet) > .sheet-help`); a sheet that pads itself opts out by
  name. The layout sweep measures this (`inset`), so a new sheet that misses it fails the sweep.
- **A hidden chip is hidden.** `.chip[hidden]` is `display: none`; `display: inline-flex` no longer beats the attribute.
- **Conflicts are explained where the edit is.** Edit project and Edit task keep the sheet open after a refused Save, take
  the other side's values for fields the owner had not touched, keep the owner's edits, and say which is which in a
  `role="status"` note at the top of the form (`.project-stale`). No second message in a toast.
- **A task already on the list is named where it is being added (1.155).** New task keeps the sheet open when an open
  task already says the same: the same `role="status"` note (`.project-stale`) at the top of the form, the open task
  under it as a sheet option row (`.task-similar .opt`, the task's text and its date) that opens that task, and the
  submit button reads **Add anyway**. Focus goes to the open task, so Enter never adds a duplicate by itself. Editing
  the words clears the note. No toast, no second sheet, no new tokens.
- **"Not sent" is not "not confirmed".** When the server says for certain that nothing started, the line reads
  **Not sent:** with the server's reason, and offers Retry / Edit / Discard. "Delivery not confirmed" is kept for the
  case where Pocket cannot tell. A send on its way from another window of the same browser reads **Sending from another
  window…** with no Retry.
- **Sign-in over a sheet.** A sign-in that runs out while a sheet is open covers the sheet with the sign-in screen
  (`.login-over`, the same `.login` layout, titled **Sign in again**) and gives the sheet back after Unlock. It is the
  only layer between sheets (z 41-45) and banners (z 60).
- **Field errors sit on the field.** The sign-in box and the notification email box mark themselves `aria-invalid`,
  point at their message with `aria-describedby`, and the message is `role="alert"` in `--err`.
- **Code blocks.** The code keeps the Copy chip's width free on the right, so a line ends before the chip or scrolls
  clear of it.
- **Declined: `role="combobox"` on the message box.** ARIA does not allow it on a multi-line textarea; the / picker
  keeps `aria-controls` and `aria-activedescendant` on the box as it is.

**Colour of state, as built.** Clay is the working colour (the ember, the header's run status, a running row in the
list and on a tab) and the colour of anything a tap sends. Green (`--ok`) is finished, connected or on. Since
1.124.8 Assistant mode's home list follows it too (a running conversation's dot is clay, a ready one green); the 1.60
section below describes the earlier, reversed colours.

**Known drift, not changed in this pass.** Corner radii and font sizes have grown values between the tokens (radii of
5, 6, 8, 9, 10, 12, 14 and 16px; text from 11 to 17px in half steps). Each is locally reasoned, and changing them all
at once is a redesign, so they are listed here and left. New work uses 14px for surfaces and 10px for chips.

## Features rows: the name opens, the switch switches (1.176, colleague request)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 5; existing tokens, one new
control. Read: an owner who taps a feature's name expecting it to open, as every row on the Settings list does, and
was switching the feature off without noticing. The earlier row (1.124.9) was one full-width `.opt` that toggled, with
its state in a 20px dot and a dim **›** button beside it.

- **Two targets, two jobs.** A row is the feature's name and its one-line state on the left and a switch on the right.
  Where the feature has a page, one button (`.feature-open`) lies under the words and carries the Settings list's
  chevron at its right end; tapping anywhere on the words opens the page. A 28px `--line` hairline separates it from
  the switch. The words never turn a feature on or off.
- **The switch.** The feature's own button, 48px tall and 74px wide, with its `.dot` drawn as a 46 by 28px track and a
  16px thumb. Off: a 2px `--faint` outline with a `--faint` thumb at the left. On: a `--clay` track with an
  `--on-accent` thumb at the right, so the state reads from the thumb's position as well as the colour. Clay, not
  green, because these are the same switches as the `.opt` dots on every other Settings page, which are clay when on.
  Disabled is 55% opacity. The thumb slides in 120ms ease-out, and not at all under reduced motion.
- **No page, no button.** A feature with nothing to open (Coordination; Inbox Watch while it is off; a page that shows
  nothing in this mode) has no `.feature-open` and no chevron or hairline: the words are plain text beside the switch.
- **Names.** The switch's accessible name is the feature's name and it stays a pressed/not-pressed button. The row
  button is named "<feature> settings" and described by the state line. Hover tooltips skip the row button, since its
  words are on it.
- **Scope.** The Features list only. The `.opt` dot switches on the other Settings pages are unchanged: there the whole
  row is the switch and nothing else shares it, so there was nothing to mistake.

## Tab reorder (1.112)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 7; existing tokens, no new colour,
no added animation. Read: one operator with a dozen conversations open wants the strip in their own order, the way any
browser's tabs behave, without a grip cluttering a 220px tab. The whole tab is the handle. The held tab drops to 55%
opacity, the cursor reads `grabbing`, and a 2px inset `--clay` bar on the target's left or right edge marks where it
lands: the same vocabulary as the pinned-row drag in the list, turned sideways. Touch waits for a 350ms hold so a swipe
still scrolls the strip. Pinned tabs never mix with the rest. Alt Shift [ / ] is the keyboard path.

## Inbox news card and the three choices (1.115)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 5; existing tokens and classes
only (`--clay`, `--ok`, `--dim`, `--surface`, `--line`, `--warn`; `.opt`, `.chip`, the Complete card's pattern), no new
colour, no new font, no motion. Read: someone opening an Inbox entry that already has a conversation is deciding where
the new mail goes, and the 1.113 one-line offer lost that decision under the green Complete card. Two rules settle it.
**Clay means a tap sends a message; green (`--ok`) means finished.** And **a conversation that is behind its mail is not
finished**, so the two never show together.

- **The news card** (`.inbox-news`, a direct child of `#msgs`) replaces the Complete card while the conversation is
  behind. Same footprint and structure as `.done-card`, in clay instead of green: a clay wash and edge, a 32px clay
  badge with the Inbox icon (`.news-mark`), the title at 16px/650 in `--text` with the time in `--dim` beside it
  (`.news-title`, `.news-when`), the mail's first sentence (`.news-sum`), and, only when the conversation is large,
  one `--dim` line saying how large (`.news-size`). Actions in one row (`.news-acts`): **Bring it in** as the only
  filled control (`.news-bring`, clay, 44px), **New conversation** as a `.chip`, **Not now** as the quiet text button.
  On a phone the actions wrap under the text and Bring it in takes the full width.
- **Not now** puts the Complete card back until more mail arrives. The Handoff offer waits behind the news card: one
  decision at a time under a reply.
- **Behind reads the same everywhere**: the list row, the Home row, the tab dot and the header say **New mail** in
  `--warn` (`.state-news`, `.tab-news`, `[data-state=news]`), the colour already used for "needs you", and the list's
  one-tap close tick is hidden so a behind conversation cannot be closed without seeing the mail.
- **The entry sheet is the choice point.** When the entry's conversation is behind, three `.opt` rows in this order:
  **Continue the conversation** (sub-line: brings the new mail in, when it started, its size), **New conversation,
  hand-off from the last one**, **New conversation, separate subject**. Each sub-line says what happens in plain words;
  the size on the first row is the fact the second choice turns on. When it is not behind the rows are **Open the
  conversation**, the hand-off, **Start another conversation**.
- **New conversation** on the card opens a two-row sheet (**Hand-off from this one**, **Separate subject**) rather
  than two more buttons on the card: three equal buttons under a reply read as a form.

## Inbox catch-up line (1.113)

*Superseded in 1.115 by the news card above; kept for the reasoning.*

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 5; the Handoff offer's pattern,
classes and tokens, the existing Inbox rail icon, no new colour. Read: someone who started a conversation from an alert
should see, in that conversation, that more mail came on the story, and bring it in with one tap instead of starting a
second conversation. One line of `--dim` 13.5px text under the latest finished reply (after Try harder and the Handoff
offer when they show): *New mail on this story since you started: <title>, <time>.* (or *N updates…*, or the merge
wording), then the `.chip` **Bring it in** with the Inbox icon and the quiet text button **Not now**, both 44px. It is
`.inbox-news`, not `.handoff-offer`, so the Handoff repaint never removes it. Hidden while a reply runs (the server
steers the news in then). The entry sheet adds *New mail since then: it offers to bring it in* to Open the conversation's
sub-line, and Start another conversation's sub-line says the one above can catch up instead.

## Handoff offer (1.102)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 5; existing tokens, components and
the existing hand icon, no new colour. Read: someone deep in a long conversation should be able to move to a fresh one
in one tap, and be told once, quietly, when the size starts to cost them, without Pocket ever acting on its own.
**Handoff** is a toolbar chip beside Branch on a computer (`IC.hand`, icon-only when the row is narrow), an icon in the
Working row while a reply runs, and a choice under Branch in Conversation options. The offer is one line of `--dim`
13.5px text (max 60ch) under the latest finished reply, after Try harder when that shows, with the existing `.chip`
**Hand off** and a quiet text button **Not now**; both are 44px targets and wrap under the text on a phone. No card,
no border, no animation: it is a sentence, not a banner. It hides while anything is running, waiting for an answer or
typed, so it never competes with live work. Past the same threshold the context ring takes the existing amber level.
When the reply ends with suggested replies, the line gives way to one more button at the end of them, **Hand off first**:
the `.choice` shape in a quiet outline (`--line` border, `--dim` text, no fill, the hand icon), so it reads as a way
out rather than another answer, and the recommended reply stays the one filled button.

## A pin on every conversation row (1.94, colleague request)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 8; existing tokens and the
existing pin icon, no new colour. Read: someone who organizes by pinning should pin or unpin in one click, without the
⋯ sheet, and the list should not get louder for people who never pin. Each row's trailing controls read pin, grip
(pinned rows, from 900px) and ⋯. The pin is a 44px target (36×44 with a fine pointer, so a pinned row in the 320px
rail keeps its title room): the outline pin in `--faint` at 55% opacity when unpinned, full on hover or focus with the
`--surface` wash the ⋯ uses; the filled pin in `--clay` when pinned, `aria-pressed` carrying the state. It replaces
the pin mark in the meta line, so the pinned state is shown once. In the sheet, Pin/Unpin is the first choice.

## CLI updates (1.85)

Pinned Operate extension: variance 2, motion 1, density 5. The existing warm ink palette and
settings controls remain the visual authority. A full-width, 44px-minimum notice sits inside the
conversation surface, reserving space instead of covering controls. It never opens itself or sends
an overnight push. Review uses the existing sheet, two separated provider rows, native checkboxes,
publisher release links, and one **Upgrade selected** action. Progress, failures, partial success,
and older running sessions are text, with no speculative progress bar (1.180 adds the Pocket Code
update's own steps, below; they are the script's phases, still not an estimate). Each older process is named,
marked idle or working, and gets one explicit switch control. Stopping work requires confirmation
because a reply can be incomplete. Phone actions wrap; the sheet stays within 640px on desktop.
Closing it preserves the server job.

### Updating Pocket for Chrome (1.164)

Variance 2, motion 1, density 4. Read: one person doing this every few weeks, going back and forth between Pocket, Chrome
and a folder window. A native `<ol>` of three steps, each with a 16px heading, short paragraphs at 60ch and one picture
where Chrome's button is hard to find. Pictures are captures of Chrome's own page (`public/guide/`) with one clay ring,
an example path and real `alt` text; never a redrawn mock-up. They stay white in both themes with a `--line` edge. One
clay-outlined chip is the action; the ZIP is a closed `<details>`. The steps open by themselves only when nothing else has
an update. The two-second refresh changes text in place, so focus, scroll and open sections survive it. **Upgrade
selected** never updates Chrome; it is hidden when neither a CLI nor (1.180) Pocket Code can be installed from the sheet. An available version older than the installed one is
not shown.

### What still needs you in Updates (1.180, colleague request)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 5; existing tokens, no new colour,
font or component. Read: the owner of a self-run install pressed **Upgrade selected**, saw the button go, and took that
for done while Pocket Code and two conversations were still behind. The sheet now says what is left instead of leaving
it to be inferred from a missing button.

- **One amber mark** (`.update-badge`): `--warn` fill, `--on-warn` words, 12px/650, a 20px pill beside the row's name.
  It says **Update available** on Pocket Code, each CLI and each browser's Pocket for Chrome, and **Restart pending**
  on a conversation still running an earlier CLI. Amber already means *waiting on you* (the banners, 1.75.4), so it is
  not a new colour meaning. Always words; never a bare dot. It comes off a row the moment Pocket is installing it or
  has it queued, because then nothing is waiting on the owner. "Restart pending", not "required": an idle conversation
  switches by itself on its next turn, and the copy under it says so.
- **Switch now / Stop work & switch** are `chip set` (the clay outline), so the one action in that row does not read as
  a plain label. Still 44px (36px with a fine pointer comes from the chip itself).
- **What is left** (`#cli-left`): one 14px/600 line as the first row of the sticky action bar, with an 8px amber dot,
  naming what is still to update and how many conversations are on an earlier CLI. When nothing is, and the last check
  succeeded, it is green and says *Nothing left to do. Everything here is up to date.* It is a `role="status"` live
  region and its text changes in place. Empty while everything outstanding is already being installed.
- **Pocket Code is a checkbox** like the CLIs', ticked by default, and **Upgrade selected** installs everything ticked.
  Pocket Code goes last. One confirm names the order and the restart. No second primary button in the sheet.
- **Waiting** is a sentence in `--text` at 15px (`.update-now`), not a spinner: *Waiting for 2 replies to finish before
  Pocket Code can update.* beside a plain **Cancel update** chip.
- **Steps** (`.update-steps`): a native `<ol>`, *Check · Back up · Install · Restart*, 14px, on one line at 390px. Done
  steps are `--ok` with the tick; the current one is `--text` 650 with the ember (`aria-current="step"`), dimmed while
  it waits for replies; the rest are `--dim`. No bar and no percentage: the steps are the update script's real phases.
  The sentence under them carries the detail. The row is redrawn only when its content changes, so the ember does not
  restart and the checkbox keeps focus through the two-second refresh.
- The notice bar says *Pocket Code is waiting to update*, *is updating* or *was not updated* ahead of the routine
  wording, in the same bar.

### Pocket in Gmail (Pocket for Chrome 0.7.0, 0.8.0)

Variance 2, motion 2, density 8. Read: one heavy email user inside Gmail's dense list; the control is Gmail's guest and
must read as one of Gmail's own. It inherits Gmail's font and takes its neutrals from the page under it (the row's
background, Gmail's icon grey), so it sits in light, dark and themed Gmail alike. No Pocket surface, border or font is
brought into Gmail.

Placement follows the pointer (0.8.0). What a conversation already is sits first on the left: its status opens the line.
What can be done to it sits last on the right, where the pointer rests among Gmail's row buttons: **Stop showing me
these** (an eye with a stroke), then **Add to Pocket Inbox** (the `>_` mark in clay) as the last button. The row
buttons are Gmail's size, with Gmail's round hover wash. In an open conversation the status follows the subject and the
two actions follow Gmail's labels, as 28px pills. A conversation that carries the Pocket Inbox label has no Add, in the
list or open (0.10.2): the label already says it.

A status is an 18px pill, 11px/500, with the Pocket mark (a check when done), always a word and never colour alone. There are five, and no more:

| Status | Light | Dark | Form |
|---|---|---|---|
| New | `#b5502f` fill, white text | `#e58a6a` fill, `#1f1f1f` text | solid: the one that asks for attention |
| In Pocket | `#9a3f22` on a 10% tint of itself | `#f0a184` on a 10% tint | tint |
| Working | `#0b57d0` on a 10% tint | `#a8c7fa` on a 10% tint | tint (Gmail's own blue) |
| Done | `#146c2e` on a 10% tint | `#6dd58c` on a 10% tint | tint, with a check |
| Adding | `#444746` outline | `#c4c7c5` outline | outline, no fill |

Clay is Pocket's colour and marks what is Pocket's and waiting; blue and green are Gmail's own, so Working and Done read
as states and not as brands. Every pair passes 4.5:1 on Gmail's row backgrounds, read, unread or pointed at, light or
dark (the lowest is 4.67). A pill under the pointer gains a 1px ring of its own colour; its fill does not deepen, because a
deeper tint takes the word under 4.5:1 on Gmail's tinted rows.

The sender choice is a small Gmail-shaped menu (8px corners, the page's surface, one line of explanation, one plain
button per sender, **Cancel**). The notice is Gmail's own shape: bottom centre, the page's inverse, 4px corners, one
text action (**Open Pocket**: `#efa081` on the dark notice, `#9a3f22` on the light one). Nothing animates but the
notice's 150ms rise and the hover wash, and neither does under reduced motion.

## The / picker (1.83)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 7; existing tokens, no new colour.
Read: one person who knows the terminal's `/` list and wants the same reach on a phone and a computer. It stays the
`.slash` panel above the message box (`--surface`, hairline `--line`, `--shadow-menu`, radius 14px), now grouped:
**Claude Code**, **Pocket**, **Skills**, each a sticky 12.5px/600 `--dim` sentence-case heading over a hairline (not an
uppercase eyebrow). A command is the ledger mono in `--clay`, an optional argument in 13px mono `--faint` in brackets, the
description 13px `--faint` with an ellipsis. The selected row and hover are `--raised`. On a phone a row is two lines,
full width, at least 44px; from 900px the panel is a 640px menu at the box's left edge, one line per row (min 36px), names
in a 13ch column so the descriptions line up, up to 60vh. No motion: it appears with the text that summons it.
Detector on the open picker (1440, 390): the documented slash-menu shadow advisory, and text-occlusion reports for rows
past the panel's own scroll edge and for the message the open menu covers; both are reached by scrolling or closing it.

## Answer from the banner, and subagents in view (1.82)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 5; existing tokens and
components, no new colour. Read: a person on a phone who gets a permission request several times an hour and wants
it to be one tap, and who wants to know what the helpers are doing. The 1.75.4 banner keeps its material (`--warn`
hairline and 12% wash, the drawn mark, 15px/600 title, 13.5px `--dim` note) and becomes a group. With one item
waiting, the title is the request itself in plain words (the 1.59 phrasing), the note is the command or path in the
ledger mono clamped to two lines, and the actions sit where the single button was: **Don't allow** as a 36px
`--warn`-outlined button on `--surface`, **Allow** filled `--warn` in `--on-warn` ink, then **Details** in the cta
style with its chevron; a question's options are the same outlined buttons. Below 600px the actions take a second
row, right-aligned, so the title keeps its width. The asking subagent is one 13px/600 `--warn` line under the title
(**From subagent: Review imports**), repeated in the approval card. Sheets close themselves after the answer and say
what was sent in the toast, because the thing to do is done. The Subagents row keeps its 44px `--clay` text style and
gains the background jobs; inside a row, **Show activity** is a `.chip` and the transcript is the conversation's own
ledger lines and prose in a 48dvh box on `--bg` with a hairline, steps unfolded, the parent's instructions in
13.5px `--dim`. No new motion.

## Features in Assistant mode (1.81)

Pinned Operate refinement (variance 2, motion 1, density 5); existing tokens and components, no new colour. Read: a
non-developer who has to switch a feature on once and is told plainly when they cannot. **Settings → Features** sits
between Accounts and Notifications & voice. It moves the Developer category's own controls, so nothing is drawn twice:
a `.title-note` lead in the `.model-offer` block style, the five `.opt` switches (Projects, Files, Tasks, Inbox Watch,
Vault) with Inbox Watch's schedule button under its switch, then the Automatic model choice block unchanged. When the
mode is locked the panel is the lead alone, rewritten as a status line ("Projects and Tasks are on. Files, Inbox Watch
and Vault are off. To change them, ask the person who runs this install."); no switch is drawn, because a disabled one
would have nothing to say. A library that is off points to Features, or (locked) to the person who runs the install,
with no Open Settings button.

## Rail switch: named entries and the main area's mark (1.76.2)

Pinned Operate brief (variance 2, motion 1, density tight). With five or more entries the switch is a row of equal
columns, each a 20px glyph over an 11px/600 name, and takes the rail head's first row (actions wrap to the second);
idle entries in `--text` 72% over `--surface`, pressed in `--text` on `--raised`, hover a 55% `--raised` wash. One
silhouette per entry (bubble, flag, page, circle, lock, envelope; the flag since 1.76.4); the folder is the workspace
glyph, not Projects, and the paper clip means Attach, not Files.
Below 300px of rail it is icons with only the pressed entry named. Pressed = the rail's list; `aria-current` = the
main area's view, drawn as a 16×2px clay bar under the entry when the two differ. No new colour.

## How did we get here? (1.160)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 6; existing tokens, no new colour
and no new motion. Read: an owner (or a colleague new to the conversation) who comes back to a card that waits on an
answer after a long session and no longer knows how the conversation got there or why it is asking. They need the
thread back in a few lines, beside the question, without the card changing under them.

- **Type my own is gone** (added 1.158.0). The message box under the card already takes over from the buttons, and
  the X dismisses them: a third way to say the same thing was clutter.
- **The button.** One quiet `.choice-explain` at the end of the card's buttons (after Hand off first when both show;
  beside **Answer the questions** on a questions card; under the box on an answer card). It is not a reply, so it takes
  Hand off first's material, never the amber of an answer: no fill, 1px `--line`, `--dim` words, a 15px drawn route
  mark, 44px tall. `aria-expanded` says whether its recap is open. It is offered only once a conversation has some
  length (a second message of the owner's, or three steps of work): one short exchange is its own explanation, and a
  button that explains nothing is clutter.
- **The recap.** Opens above the card, inside the same reply, on the New since card's material (`--surface`, 1px
  `--line`, 14px radius, 68ch): a summary the helper model wrote looks the same wherever Pocket shows one. Title **How
  we got here** at 15px/600 with **Hide** opposite; two to four bullets; then two 13px/600 `--dim` labels, **Why it is
  asking** and **What each option does** (or **Why each question matters**), each option named in 600 exactly as its
  button names it, with one plain line under it; the 12.5px `--dim` source line last. The option names come from the
  card, never from the model.
- **Behaviour.** The card and its replies stay as they were. Typing your own answer hides the replies as before but not
  an open recap, since you may be answering from it. Written once per card: Hide or a second tap closes it and it
  reopens at once. Dismissing the card takes the recap with it. Loading says **Reading back through the conversation…**
  in a polite live region; a failure says so and the button tries again. With room for both, the view rests at the end
  with the replies on screen; on a phone the recap's first line comes to the top of the view.
- Not a modal and not a sheet: it is something to read beside the question, not an interruption. Not in the composer
  row: it explains a card, so it lives on the card, and the composer keeps its controls.

## Waiting-on-you banners (1.75.4)

The question and approval banners under the conversation header are a thing to do, not a notice. Same pinned Operate
brief (variance 2, motion 2, density unchanged). `--warn` carries it, because amber already means waiting on you (tab
mark, status bar): 1px `--warn` border, fill `--warn` 12% over `--surface` (18% on hover), a 22px drawn mark in `--warn`
(question mark; info mark for approvals), a 15px/600 title naming what is waiting with its count, a 13.5px `--dim` note
saying whether the reply is paused, and a 36px `--warn` button in `--on-warn` ink (**Answer**, **Answer all**,
**Review**, **Retry**) with a chevron. The whole banner is the control. Not clay-deep: that is your own message's
material, which is why the old banner read as one. Not green: `--ok` means finished or connected. Below 420px the mark goes.

## Your rules (1.73)

The first block of the Inbox Watch sheet, both modes: the set head *Your rules*, a lead that says they win and that Not
useful adds to them, a plain textarea (the field style of *Name*, 200px tall, vertical resize, three example rules as the
placeholder) and a character count as a `.title-note`. No new colour.

## Inbox: the sheet says what the mail asks and starts the conversation (1.190)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 5; the existing sheet, `.opt`,
`.chip`, `.primary` and `.voice-field` components and tokens only, no new colour, no new font, no kicker. Read: an owner
going through a work queue, phone first, who often already knows what he wants done and picks the model for the job.
Asked for by the owner after a colleague's prototype of a separate review view; the row and the sheet were improved
instead of adding a view.

- **The row.** Under the title an alert shows `ask`, the watcher's one or two sentences on what the mail asks or says,
  in place of the text's first sentence. It clamps at four lines. An open alert with a deadline adds `.due-label` to the
  facts (**Due Jan 8**, `--warn`; `--err` once past), the same mark Tasks uses, so a deadline reads the same everywhere.
- **The sheet's order.** Title, the facts on one wrapping line (the due label with weekday and time), `ask` at 16px
  `--text`, then **Suggested next step** (a 13px `--dim` label over 15px text, not an uppercase kicker). Both hold 64ch.
  Then the start block, the entry's other choices, and the decisions. The whole text moves under a `details` named
  **Full alert**, closed, only when there is an `ask`; an alert without one shows its text where it always did.
- **The start block** (`.inbox-start`) sits between two `--line` rules, the one place the sheet groups controls, because
  it is the one thing the sheet is for. Top to bottom: **Your instruction (optional)**, a two-row textarea that never
  takes focus when the sheet opens (a phone would raise its keyboard over the summary); one `.title-note` saying what an
  instruction changes; **Model** and **Effort** as native `select`s (the model list in `optgroup`s by agent, Effort hidden
  when the model has none; side by side on a desk, stacked at 480px and below so a model's name is never cut); then
  **Start conversation**, the sheet's only `.primary`, with **More options** beside it as a `.chip`.
- **One primary.** Before, starting was the second of several equal `.opt` rows. An entry that already has a
  conversation keeps **Open the conversation** as its first row and the start block stays closed behind **Start another
  conversation** (`aria-expanded`, `aria-controls`), so the sheet never shows two competing first actions.
- **States.** Start disables itself while the request is out and reads **Starting…**; a refusal the server is sure of
  shows under the buttons in `--err` (`role="alert"`); a start it could not confirm, and a draft the secret check held,
  open the full draft with a toast, where Retry already lives. No new motion: the block appears and the sheet's existing
  transition carries it.
- **Targets.** Selects, Start, More options and the Full alert summary are 44px (36px for the chip at `pointer: fine`).

Rendered checks: `test/inbox-start-browser.mjs` at 1280 and 390, dark and light, with axe on the sheet in each state,
and the Impeccable detector on the rendered list and sheet at both sizes.

## Inbox: the conversation badge (1.135.1)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 7; existing tokens and the existing
glyph, no new colour, no motion. Read: an owner scanning a dense list who must see at a glance which entries already
have a conversation, and that the bubble is the one-tap way into it. The 1.77 bubble was `--text` at 17px, the title's
own ink, and was missed. It keeps its meaning, shape and place, and becomes a badge: the 16px glyph at stroke 2 in a
28px circle washed 22% in its own colour (34% on hover), inside the same 44px link. The colour follows the 1.115 rule.
**Green (`--ok`)**: the entry is connected to a conversation that is up to date. **Clay**: that conversation has not had
the entry's latest mail, so a tap continues it and the news card there offers to bring the mail in; the link's name
says so (*Continue the conversation, new mail: …*), so the state is not carried by colour alone. Behind is never green.
The sheet's first option (**Open the conversation** / **Continue the conversation**) wears the same badge, pulled in
3px a side so its text keeps the other options' edge, and a digest card's **Open the conversation** chip has a green
glyph. The unread dot stays the stronger mark: filled clay at 16px against a washed badge. Asked for by a colleague.

## Inbox: the read dot and the started conversation (1.77)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 7; existing tokens and icons, no
new colour. Read: an owner scanning a dense list who needs to see at a glance what is unread and what is already being
handled. The 44px gutter (`.inbox-marks`) holds a 16px dot level with the title's first line: filled clay while unread,
a `--dim` 1.6 ring once read. The dot is its own control (mark read, mark unread) and never opens the entry; the eye of
1.75.2 read the same both ways and only repeated the row's tap. On a finished entry the ring is a plain mark, not a
button. When a conversation was started from the entry's briefing, the bubble glyph (`IC.chat`, 17px, `--text`) sits as
a 44px link right under the dot and opens it. The sheet leads with **Open the conversation** (the bubble, with when it
started) above **Start another conversation**. The 1.75.2 lesson stands: a mark keeps one meaning and one shape.

## Inbox: Open and Done, and keeping it tidy (1.71)

Same pinned Inbox brief (variance 2, motion 1, density 5). The chips read **Open · Unread · Done**: Open is the default
(everything still on the list), Done gathers what is finished. A finished row shows its note (why it was finished) in the
line where an open row shows the alert's first sentence, so Done reads as a log. The settings sheet gains *Keep the Inbox
tidy* after *Quiet hours and summaries*, in both modes: the set head, a one-line lead, an `.opt` switch and the *How often*
select in the pair grid; no new colour.

## Inbox Watch: schedule, models and cost (1.70)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 5 in Developer mode (3 / 2 / 3 in
Assistant mode); existing tokens, no new colour. Read: one person tuning their inbox watcher, phone first, set once and
glanced at after. One sheet (`.watch-sheet`, 640px on a desk) opened from Settings (*Schedule, models and cost*, an `.opt`
row under the Inbox Watch switch) and from a **Schedule** chip beside the Inbox search box. Top to bottom: a status
`.title-note` that says what is in force now and when the next check is; **Pause** as an `.opt` switch; then the 1.67
blocks (uppercase set head, lead, controls): *Schedule* (the rest-of-the-time `select`, one `.router-level` row per
period: name input with **Remove**, seven 44px day chips on one grid row with the filter-chip clay when pressed, *From*
/ *Until* time inputs and the interval, three across from 600px), *Quiet hours and summaries* (paired hour selects),
*Models* (the 1.67 level rows: name with what it is for, Model and Reasoning), *First pass* (an `.opt` switch, the
classifier and confidence selects as a pair), *Cost, last 7 days* (a plain table,
tabular figures, hairline rows, *Not recorded* in `--dim` before recording began, a bold total). **Save** is the one
primary; *Use the config file's settings* a chip beneath. Assistant mode drops Models and Cost: no model name or dollar
figure reaches a seat. Notes cap at 58ch with `text-wrap: pretty`.

## Automatic model choice and one sign-in in Settings (1.67)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 5; existing tokens, no new
colour. Read: an owner's switchboard, set once, explained where it says no. Both blocks sit in **Agents & instance**
after *Actions that run without asking*, built like *Claude models in the picker*: the uppercase set head, a
one-line lead, then controls. Automatic model choice: an `.opt` switch, the decision model `select`, a password key
field with **Save key** (the key is never shown again; the note says where the active key comes from), then one
row per level (name 15.5px/600 with what it is for at 13.5px `--dim`; Model and Effort selects side by side,
stacked under 520px; "Runs …" as a `.title-note`), the status note and *Use the server's settings*. One sign-in:
status line, three `.voice-field` inputs, a `--err` line, **Save**, **Turn off**, *Use the server's values*.

## Try harder (1.62)

Assistant mode's only model control, phrased as an outcome. A `.chip` labelled **Try harder**
sits just under the latest finished Claude reply (outside it, so copying or reading the reply
never includes it), hidden while a reply is running. No model name appears anywhere.

## Files in the conversation (1.61)

Pinned Operate refinement: variance 2, motion 1, density 5; existing tokens, no new colour. Read:
a file you were handed should look like a file, not a path. Under the reply that names it, a
`.file-card` on `--surface` with a hairline and 12px radius (max 640px): a 72×56 picture (the
PDF's first page, cover-fit to the top) or a type tile in the ledger mono at 12px `--dim`, the
name at 15.5px/600 in `--text`, the type at 13.5px `--dim`, then **Keep in Files** (or **In
Files** in `--ok`) and **Download** chips, right-aligned and wrapping under the name on a phone.
The card is one 56px link that opens like any link here (Settings → Open files and links).

## Assistant mode (1.60)

Pinned brief (design-studio → impeccable): variance 3, motion 2, density 3; existing tokens, no
new colour. Read: a calm assistant for office staff, leaning "well-made notes app", one obvious
next step on every screen. Plan: `docs/plans/assistant-mode.md`.

One class, `html.assistant`, carries it. It **hides**; it doesn't restyle the workbench, so
turning it off restores 1.59 exactly. Home is the New conversation pane with `.assistant-home`:
a dismissible `.assistant-intro` on `--raised` (promising "I'll ask before I send…" only when the
next turn is Review actions), **Waiting for you** cards (56px, 12px radius, a `--warn`-tinted
border, title 16px/600, the reason 14px `--dim`), **Recent** as 52px rows (a 8px state dot:
`--warn` needs you, `--ok` working, `--err` didn't finish, clay ready; title 16px; time 13.5px
`--dim`), **See all conversations** as a 44px clay link, then the library chips. Section heads are
13px uppercase `--dim`. On a wide screen with the list open, Recent is left to the list.
Hidden in Assistant mode: the composer chips and toggle, Choose a skill, Save as prompt, the cache
ring, alerts, the steer choice, Results / Queue / Git / changed files / split, the folder name, the
idle state, the cost line, the raw part of steps and the command block under an approval (the
full request stays in Show details), list filters, summary and footnote. The app name is
**Pocket Assistant**.

## Plain words, steps and approval cards (1.59)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 5;
existing tokens, no new colour. Read: the same workbench in words a non-developer can follow,
with nothing taken away from the developer. Plan: `docs/plans/assistant-mode.md`.

**Words.** Visible text says *conversation*, not *session*; *reply*, not *turn*. Ids, routes,
keys, file names and log lines keep the old words. Glossary for new text:

| Say | Not |
|---|---|
| Conversation, New conversation | Session, New session |
| Reply… (message box) | Message this session… |
| Allow / Don't allow | Allow once / Deny |
| Waiting for your OK | Action needs approval |
| Something went wrong. Tap to see what happened | Turn failed — tap to see why |
| Stopped | Turn ended |
| Nothing running | No confirmed runs |
| Chats (the sidebar switch only, where width is tight) | Sessions |

**Steps.** A tool call reads as a plain past-tense step in the UI font at 14px `--dim`
("Saved Proposal.pdf", "Checked Gmail", "Started a helper: Map the UI"), worded by
`public/phrases.js`. The raw call stays beside it in the ledger monospace at 12px `--faint`
only when it adds something (a full path, a command); a Bash description already is the step.
The fold summary reads "3 steps · Saved Proposal.pdf" in the UI font. **Settings → Conversation →
Describe steps in plain words** (this device, default on) off restores the pre-1.59 mono name and
detail everywhere, through `html.raw-steps`. Monospace stays reserved for machinery.

**Approval cards.** The title is the request as a question ("Save Proposal.pdf?", "Run: Convert
the deck to PDF?", "Make a Gmail draft?"). Under it, the folder in `--dim` and the whole
command, path or address in the mono block, never clipped. Broad grants (permissions, network)
keep their scope sentence in view. The full request sits behind **Show details** (44px summary),
open by default when Pocket can't summarise the request. Buttons: **Don't allow**, then the clay
**Allow**. The approval engine and audit are unchanged; only the words and order are.

## Actions that run without asking (1.56)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 5;
existing tokens, no new colour. Read: a short allow-list the owner edits rarely, explained where
it says no. **Settings → Agents & instance** gains the block under *Claude models in the picker*,
built the same way: the uppercase set head, a one-line `.title-note` lead, then one 52px row per
rule with the rule in the ledger monospace at 14px (it is a command, so mono is earned) and a
**Remove** chip, hairlines between rows. Below, *Add an action*: a mono field and an **Add** chip
in the email setting's field-and-chip arrangement; the server's reason for a refused rule sits under
the field in `--err`, the field takes `aria-invalid` and an `--err` border and keeps the text for
fixing. A dim syntax line follows, then the status note saying where the list comes from (chosen
here, or `POCKET_TRUSTED_ACTIONS` with any rules it skipped), and *Use the server's list* once a
list is saved. Removing a row moves focus to the row that takes its place, else to the field.
Rendered checks at 1440 and 390: axe clean, no horizontal overflow. The detector reports the
existing baseline (sheet shadow, system font, session footnote) and flags the 31-character
uppercase set head as all-caps body text; kept, since it is a one-line label in the established
set-head style and names the setting the way the request did.

## Connectors (1.53)

Pinned Operate refinement (design-studio → impeccable): variance 3, motion 2, density 5;
existing tokens, no new colour. Read: a place to check, once, that each agent can reach the
owner's Google account, and a way to the page that connects it. **Settings → Agents & instance**
gains a *Connectors* `.opt` row (globe icon) under Accounts & instance; it opens a sheet built
like Accounts: a `.sheet-help` lead, one `.provider-account` section per agent, then a list of
rows (15.5px label, 14px state line, 52px rows) with a **Connect**/**Reconnect** link chip on the
right only where action is needed, a *Manage on claude.ai / chatgpt.com* chip, and **Refresh
status**. States are words first; colour only repeats them (`--ok` connected, `--warn` needs
signing in again, `--err` could not connect, `--dim` otherwise). A provider that cannot use
connectors shows one sentence saying why, never a disabled button. Rendered checks at 390 and
1440: axe clean.

## Claude models in the picker (1.52)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 5;
existing tokens, no new colour. Read: a checklist for the whole install, explained where it
says no. **Settings → Agents & instance** gains a *Claude models in the picker* block under
Plan usage: the Vault's uppercase set head, then the catalog as the notification kinds' option
rows (15.5px, 10px padding, the clay dot for on), a `.title-note` status line saying where the
list comes from, and a *Use the server's list* chip once a choice is saved. A model this
computer's Claude Code policy blocks keeps its row: dashed ring, `--dim` label, the reason in
place of its description, `aria-disabled` so it stays focusable and explains itself in a toast.
The rows are drawn from the client's catalog before `/api/settings` answers, so the centered
desktop dialog does not grow under the pointer; the dashed ring is reserved for blocked rows,
not loading. Rendered checks at 1440 and 390: axe clean; the detector reports only the existing
sheet shadow and system font.

## Claude account switch control (1.51)

Pinned Operate refinement: variance 3, motion 1, density 5. The Claude Code account row
shows the active turn count with **Stop all Claude turns** beside **Switch account**; the
stop chip uses the existing error colour and stays disabled at zero. An inline second
step names the live count and the effect on child processes before any stop request.
After confirmation, the row reports progress until the count reaches zero, then directs
the owner to switch accounts. Codex stays a separate row. Phone and desktop checks cover
cancel, confirm, the zero state and accessibility without a new modal or visual language.
The rendered detector pass at 390 and 1440 found only the existing sheet's flat type scale
and wide dialog shadow; the new disabled stop chip's contrast finding was fixed.

## The due list and notification settings (1.50)

Pinned Operate refinement (design-studio → impeccable): variance 3, motion 2, density 5;
existing tokens, no new colour. Read: one place for everything with a time, and one place to
say how it reaches you. A project reminder in the Tasks list is a task row: the hourglass takes
the check's 44px slot and opens the reminder's options, the row is a link to the card, and the
status line reads due/date · project · step in the `--warn` due voice. Due items sort by time,
tasks and reminders together, so the list needs no second group. The badge moves, it does not
multiply: with Tasks on, the Tasks segment, chip, tab mark and the app icon carry the one
count, and the Projects segment goes quiet (a card and its tab still mark their own). Settings →
Notifications & voice keeps the `.opt` rows: *Push to this device*, then the three kinds as
indented rows (`.push-kinds`, 24px in, 15.5px), *Count on the app icon*, *Notice a day before*,
and the email address as a `.voice-field` with Save / Send a test chips in the Vault's
field-and-chips arrangement; the instance-wide rows sit under their own scope heading.
Rendered checks: the list at 1440 and 390 (no horizontal overflow), the Notifications panel;
axe clean on each; the detector reports only the app-shell baseline.

## Files: select and delete (1.45)

Pinned Operate refinement: variance 3, motion 2, density 6; existing tokens, no new colour.
Read: cleanup, not a file manager. **Select** is a chip beside Upload (the task-square icon);
pressed it reads **Done** in the pressed-filter clay state and Upload steps aside. In select
mode a row or card is a `<label>` for its 20px clay checkbox, with no link or options, so a
tap anywhere picks it: a picked row takes `--raised`, a picked card the `--clay` border, and
a card's checkbox sits on the picture in the same 40px translucent chip as its actions. A
bar sticks to the foot of the library (`--surface`, `--line` top hairline): the count as
status text, then *Select all N* / *Clear* and **Remove N** chips. The selection never
outlives what is shown. The Trash is a disclosure with ▸/▾ like the ledgers; each row has
*Restore* and the options button, whose sheet adds **Delete forever**. **Empty trash** sits
beside the Trash's help line. Delete forever and Empty trash are the only `--err` controls,
the saved-prompt *Delete for good* precedent, and each confirms once in the existing sheet.
Rendered checks: select mode in the list at 1440 and 390 (no horizontal overflow) and in the
grid, the open Trash; axe clean on each; the detector reports only the app-shell baseline.

## Vault (1.39)

Pinned Operate refinement: variance 3, motion 1, density 6; existing tokens, no new colour.
Read: the Vault is a fourth library in the session-row voice, not a password manager. Rows
carry the item's name in mono (it is what agents type), its kind, the policy in words
(*Ask*, *Auto*, *Owner*), expiry and last use. Values are absent by default: the item sheet
lists each field with **Show** and **Copy**, one field fetched per tap. Policy reuses `.opt`
rows; recipes read as mono command lines; the history is a collapsed ledger like a
project's.

A pending request is the one thing that needs attention: the item, the command in mono and
the session, with *Allow once*, *Always allow* and *Deny*, where *Always allow* says it saves
the exact command. The add sheet is a plain form whose value never reaches the draft, local
storage or the recent prompts. **Store in the Vault** is one more option in the composer's
attach sheet and a session's options, not a new toolbar button. Settings → Vault states the
key requirement in words with the generation command in mono, and shows a rotated key once.

Rendered checks: no horizontal overflow at 390 for the list, an item sheet and a request;
axe clean on each; the detector reports only the app-shell baseline.

**Finding and answering (1.93, colleague request).** Pinned Operate refinement: variance 2, motion 2,
density 6; existing tokens only. The list sorts **Newest first** (an **Order** select beside
**Search secrets** offers A–Z), reusing the Files toolbar (`.documents-tools`,
`.session-search`, `.voice-field`). A secret under a day old carries a small clay-outline
**New** pill, and its facts line leads with where it was added. A deep link marks its row
with `.vault-flash`: the raised surface and a 3px inset clay bar, fading over 2.6s (no
transition under reduced motion). A request reads as one sentence, *The agent in "…" wants to
use **name** for this command*, at body size with the who and the name in 650 weight; it is
the only place the Vault uses a filled accent button: **Allow once** is `--clay` with
`--on-accent` text, 44px tall, beside an outlined **Deny** of the same size, with *Always
allow* staying a chip between them. A notice that a notification's answer failed, or that a
request already ended, is a bordered `--warn` line, never a toast. A secret a conversation
stored gets a file card (`.vault-card`) with the kind icon in the thumbnail slot and "In the
Vault" where Files says "In Files".

**What Always allow checks (1.118).** Pinned Operate refinement: variance 2, motion 1, density unchanged; existing
tokens and classes only. A run request gains, under the command, a dim **Runs** line with the program's full path in
`.vault-path` mono (for a launcher, the program it starts). A note in body colour at 13.5px (`.vault-request-note`, no
border) says what Pocket cannot check: inline code, a launcher option it does not know, a file checked only by size and
dates, a script that is a pipe or folder. When *Always allow* is offered and the command names files, a borderless
fieldset, **Files that Always allow checks**, lists them as `.task-label` checkboxes (clay accent, 44px rows), ticked by
default, with one dim line of help: untick a file the command writes. The bordered `--warn` notice for a changed command
names the file that changed, in mono, instead of "the program or a file". Rendered checks: no horizontal overflow at 390
and 1280; the detector reports only the app-shell baseline (flat type hierarchy).

**Variables and what is never allowed always (1.118).** Same pinned refinement (variance 2, motion 1,
density unchanged), existing classes only. Under **Runs**, a dim **Variables** line in the same `.vault-request-where`
pattern gives each variable in `.vault-path` mono and the secret it gets in the `.vault-name` mono ("`TOKEN` gets
reports-api", a login or card field in brackets), one span per variable so a pair wraps whole on a phone, separated by
the folder line's dim dot. The bordered `--warn` notice covers three more cases in plain sentences: the variables changed
(naming what was allowed before), allowed before the variables were recorded, and no longer offered Always allow. Two
more `.vault-request-note` sentences: when Pocket cannot pin a command, one sentence says why and ends "Always allow is
not offered." (the chip is then absent, leaving Deny and Allow once at 44px); when an agent can change a script an
interpreter opens by its path, one says so and that Allow once is safer. Rendered checks at 390 and 1280, light and
dark: no overflow, every answer button 44px tall, and the detector reports nothing on the Vault page.

## Appearance modes (1.38)

Pinned Operate refinement: variance 3, motion 2, density 7. Preserve layouts, native type,
control vocabulary and accent choices. Dark remains warm ink; light is warm paper
(`#FAF8F5`) with ink text and darker accents. All palettes live in `public/app.css`.
`data-theme` chooses the mode and `data-accent` chooses orange, blue, purple or custom. Semantic
foregrounds cover accent buttons, warning badges and user bubbles; shadows and diff tints
also follow the mode. Blue and purple's dark pairs and error red are adjusted for contrast.

`theme.js` runs before CSS and body scripts, with no inline script or CSP exception.
`pc-theme` stores `system`, `light` or `dark`; `pc-accent` keeps its existing values. A new
browser defaults to System; a browser carrying older `pc-*` preferences retains Dark.
Storage failures fall back to an in-memory preference. Native controls use the resolved
`color-scheme`, and browser chrome follows `--bg`. Same-origin storage events synchronize
windows and panes in place; OS changes affect System only. Document iframes retain a
light canvas and may still implement their own theme internally. Media is not recoloured.

Settings → Display uses a labelled native select above text size and highlight colour.
No theme animation or screen rebuild: drafts, focus, scroll and active streams stay in place.
Installed launch screens and static icons remain manifest-controlled; verify them on devices.

## Highlight colour: custom and Brightness (1.182)

Pinned Operate refinement: variance 3, motion 2, density 5. The three presets stay one-tap
choices and stay hand-tuned in `public/app.css`. A fourth choice, Custom, opens the native
colour input, and a native range (Brightness, eleven steps, Standard in the middle, with the
step shown beside it and a Reset that appears off Standard) moves every accent shade together.

A highlight colour is four tokens per mode: `--clay` (accent), `--clay-deep` (the tint behind
the user's own messages and pressed chips), `--bubble-text` (text on that tint) and
`--on-accent`. A preset at Standard is `app.css` alone. For a custom colour or any other
Brightness step, `theme.js` works the four out in OKLCH and sets them on `:root`, per mode:
the accent keeps the picked hue and moves in lightness (dark paper) or lightness and chroma
(light paper, where it has no room to get lighter); the tint and its text follow. Every
result is held to the contrast the presets keep: accent against page, surface, raised
surface, button text and tint at 4.5:1 or better, text on the tint at 7:1 or better. A pick
that cannot meet that is shown as the nearest shade that does, so light and dark mode may
show one choice differently. `test/theme.test.mjs` checks the floors across hues, steps and
modes, and that the preset table in `theme.js` equals the tokens in `app.css`: change both
together. Never add a component colour that bypasses these four tokens for accent use.

Stored per browser: `pc-accent` (`clay`, `blue`, `purple`, `custom`), `pc-accent-custom`
(`#RRGGBB`) and `pc-accent-level` (−5 to 5). No motion beyond the existing token transitions.

## Sidebar header (1.33.1)

The resizable rail is an inline-size container. Navigation type, padding and mouse
actions compress with its available width, including a native scrollbar. Icon
actions stay 44px tall (and 44px wide on touch); if the two groups cannot fit,
Filters, Settings and New session wrap together. Never clip the New session action.

## Workspace consistency (1.33)

Pinned Operate refinement: variance 3, motion 2, density 4. Preserve the warm ink,
clay accent, native type and existing control vocabulary. Settings opens six plain
navigation rows with short descriptions; categories name device/instance scope,
keep their existing controls, and use All settings or Back to Settings for the parent.
Close exits the flow. Initial dialog focus targets a visible control.

New session uses the conversation's composer (1.58): settings chips (model, reasoning,
permissions, Codex mode) scroll above the box; attach, the settings toggle, a drawn spark
for Choose a skill and a bookmark for Save as prompt sit in its action cluster; mic,
headset and the clay Send (named Start session) on the right. Above it, the task heading,
saved prompts and one outlined setup disclosure naming workspace, agent and permissions;
inside, agent, project and custom path. The linked project keeps its own 44px context row.

Library Back restores its origin and scroll; load errors offer Retry and label cached
data. The rail uses button-group semantics with arrow/Home/End shortcuts. Split view
uses search and named groups, with a count when results are limited. Document filters,
preview actions and running-chat mute controls use 44px hit areas. Wide table cues
occupy a reserved margin so appearing text cannot shift a restored reading position.

## The library as a grid of previews (1.32)

Pinned Operate refinement: variance 3, motion 1, density 6; existing tokens. Read: on a wide
screen a library of reports is found by sight, so the default is a grid of pictures, with the
rows one click away and the only layout on a phone. A card is `--surface` with a `--line`
hairline and 12px radius: a 16:10 picture on `--raised` (object-fit cover, pinned to the top
so a report's title shows), then the row's words at list sizes (15px title clamped to two
lines, 12.5px `--faint` origin, the visibility badge and date). While the picture is loading
or when there is none the kind word sits in the middle of the picture area in its mono pill.
Hover or focus turns the border `--clay-deep`; the current document's card is `--clay`.
Copy link and the options button float on the picture, 40px, on a translucent `--bg` chip,
visible on hover or focus and always on a touch screen. The grid is `auto-fill, minmax(230px,
1fr)` with 14px gaps, which gives four columns beside the rail at 1440 and three on a tablet.
List and Grid are two 40px icon buttons beside Upload (the pressed one on `--raised`), hidden
under 700px. Motion: the picture fades in over 200ms when it arrives; nothing else moves.

Rendered checks: the grid at 1440 (with the rail) and 768, the phone list at 390 with no
horizontal overflow; axe clean on the grid; the source detector reports only the app-shell
baseline.

## Open modes, library filters and desktop dialogs (1.31)

Pinned Operate refinement (design-studio → impeccable): variance 3, motion 1, density 6;
existing tokens. Read: the library must work like a library (find, filter, copy a link in
one tap) and every view must open the way the reader wants (tab, pane, own window), while
the sheets stop looking like a phone drawer on a 1440px screen.

Desktop sheets (≥ 900px) are centred dialogs: `width: min(560px, 100vw - 48px)`
(760px for Results), a `--line` border, 16px radius, an offset soft shadow, and a 160ms
fade-and-settle in place of the drawer's rise; phones keep the bottom sheet. Link rows in a
sheet and link chips inherit the row's colour with no underline. The library's filter row
is `.chip`s with counts in `--faint` tabular numerals (the pressed one takes the existing
clay chip state), beside the Project and Kind `.voice-field` selects; each row's
visibility is a hairline badge in the `.project-status` voice (uppercase 11px, `--dim`;
`--clay` when Link or Public, the one accent) and a shared row gets a 44px link-icon copy
button beside its options. Options sheets group into Open · Share · Organize with the
existing `.opt-group` rule. Three new 24px icons in the one stroke weight: `external`
(arrow leaving a box), `link` (two chain links), `share` (three joined nodes). A solo window
(`?solo=1`) is the chatcol alone: the view's bar without back, rail or pane controls, and
the view's name as the document title.

Rendered checks: no horizontal overflow at 390 for the library and a document; axe clean on
the library, a document, the share sheet and the phone views (33 scans in the browser
suite); the source detector reports only the app-shell baseline (ember dot, radial halo).

## Documents (1.30)

Pinned Operate refinement: variance 3, motion 1, density 6; existing tokens. Read: the
library in the session-row voice with one small mono kind tag (`HTML`, `PDF`, `MD` … in a
`--raised` pill, 11px), the viewer as a frame under Pocket's bar with a row of chips above it
(Open in your viewer, Download, Share, Project, Session). No new colour: a shared document
says *Link* or *Public* in words; the Share chip takes the existing `.set` accent when the
document is not private. The HTML frame is white (the document's own canvas), PDFs use the
browser's viewer, Markdown reuses the reply typography (`.m-asst`), CSV becomes a sticky-
header table in tabular numerals. The share sheet reuses `.opt` rows for the three
visibilities, a mono read-only URL field with Copy, and the `.voice-field` select for
expiry. The rail head grows a third segment, *Docs*, kept short so Sessions · Projects ·
Docs fits the 320px rail. (Docs became *Files* in 1.34, and Tasks added a fourth segment in
1.36: the switch now reads Sessions | Projects | Files | Tasks.)

Rendered checks: no horizontal overflow at 390 for the library and an HTML document; axe
clean on the library, the HTML document and the phone view; the detector reports only the
app-shell baseline; the sandbox probe in the fixture dashboard reports isolation.

## Projects (1.29)

Pinned Operate refinement (design-studio → impeccable): variance 3, motion 1, density 6.
Read: the tracked-project board as part of the workbench, in the session-row voice, not a
dashboard. Existing tokens only; the rail switch is the only new control.

The list and Scheduled reuse `.session-item` rows: title, a two-line meta (the next step),
and a `.session-status` line with the project's linked-session marks (the same 7px marks
as tabs) and a due label in `--warn`. Groups are Active, Waiting and Done (a collapsed
`<details>`). The card is a document: a status word in a hairline chip (Active in `--ok`,
Waiting in `--warn`, Done in `--dim`; no fill), a mono meta line (updated, verified),
labelled sections with uppercase 13px `--dim` headings, the checklist as 44px rows with a
clay-accented checkbox and a reminder date in the row (under the step on phones), the
reminders, the linked sessions as session rows, a note form, history as a collapsed ledger,
and the actions as chips. Sheets reuse `.opt` rows and the `.voice-field` inputs; the
editor and the reminder picker are plain forms in a sheet.

Desktop: the rail head is a two-way `role=tablist` switch, Sessions · Projects (now a `role=group` of pressed buttons, Sessions | Projects | Files | Tasks, one segment per feature that is on), with a
`--warn` badge for due reminders; beside it the filter toggle drops its label (icon only)
so the head fits the 320px rail, and hides in the project list. A project view is a tab in
the open-session strip (title; `tab-due` mark in `--warn`) and a pane target like a session,
because panes are full Pocket instances keyed by route. Phone: the session home gets a
Projects chip (amber when something is due); views are full-screen with the ordinary bar.

Rendered checks: no horizontal overflow at 390; axe clean on the list, card, split and
phone card; the detector reports only the app-shell baseline. 44px targets throughout
(the 20px checkbox sits in a 44px label).

## Prompt cache warmth (1.28)

Pinned Operate refinement (design-studio → impeccable): variance 3, motion 2, density 7. Read:
a quiet countdown on the existing context ring, not a new surface. Existing tokens only.
The ring button gains a 12px mono label: minutes left (`51m`) in `--dim` while warm,
`--warn` in the last stretch (ten minutes of an hour, a fifth of a shorter lifetime), `cold`
in `--dim` once expired. Without an estimate (Codex, no usage yet) the label is empty and the
ring stays a 44px square. The label repaints every 30 s; no motion. The tooltip and accessible
name append one sentence with the expiry time in ET.

Usage gains a **Prompt cache** block under This session, reusing the `.usage-row-head` and
`.ctx-facts` patterns: status (mono, amber while cooling), Expires/Expired, Cached, Lifetime
("assumed" when the CLI did not report one), the dated last-turn line, and one note that this
is an estimate. The reply turn line appends "97% cached" or "cold start" in its mono ledger voice.

Tabs mark only sessions with 100k+ cached tokens that are cooling (hourglass) or cold
(branched snowflake), 13px, `--dim`, after the status mark, `role=img` with the label. The
plain six-spoke version read as an asterisk at tab size, so each spoke has a branch. No
colour, so a cache mark never competes with the clay/amber/green/red session status; warm,
small and unconfirmed sessions show nothing.

Rendered scans (isolated server, synthetic transcripts, 390 and 1440): axe 0; the impeccable
detector reports only the documented app-shell baseline (`#app`, `#ctitle`, `#chat-statebar`,
`#slash`, native font), nothing on the new elements.

1.28.1: cold turns the ring **ice blue** (`--ice: #9FD4F0`, 11.8:1 on `--bg`, 9.7:1 on the
`--raised` hover). The one new token, a cool note against the warm palette that reads as frozen without joining
the clay/amber/green/red status language. Cold tints the fill, the dotted track (65% mix, so a nearly
empty ring still reads blue) and the label, and wins over the context level colour; the fill length
still carries context. The Usage status "Cold" uses it too. Tab snowflakes stay `--dim`. No motion.

## Model selection (1.27.2)

Preserve the existing controls, typography and spacing.
Pinned Operate brief: variance 3, motion 1, density 6. Switching agents clears an
incompatible model before painting the button; existing sessions repair the same
saved-state problem. Unrecognized models show their ID, never a misleading default
label. The Codex sheet includes the full advertised list and retains its scrolling.

Rendered 390px/1440px checks have no accessibility violations or findings on the
model controls. Retain the existing app-shell overflow, native-font and compact
type-hierarchy detector exceptions; this fix changes neither layout nor styling.

## Tab status (1.27)

1.27.1: clay means work in progress, amber (`--warn`) means waiting on you. The still clay
needs-you dot was hard to tell from the ember at 7px, so the tab mark, the session-list
label and the conversation status bar use amber for questions and approvals.

Pinned Operate brief: variance 3, motion 2, density 8. Open-session tabs repeat the rail
row's state as a 7px mark before the title, with no new colors or motion. Running reuses
the ember at the rail's 7px size. Needs-you is a still `--warn` amber dot, an unread reply `--ok`,
a failure `--err`, and activity elsewhere or a paused queue a 1.5px `--dim` ring. Idle,
read and unconfirmed states show nothing, so a mark always means a confirmed state. The
mark is `role=img` with the state as its label and adds no text to the tab.

## Claude account switching (1.26)

Claude account switching (1.26) extends Accounts & instance with the existing sheet,
chip and primary-button styles. Pinned Operate brief: variance 2, motion 1, density 5.
Keep the warm ink palette and native type. One link opens Claude, an adjacent Copy
link button supports another browser, and a labelled password field accepts the
return code. Status and errors remain beside the form. No new motion or decoration.
The sheet has a 16px inset on phones. Rendered phone/desktop review and accessibility
checks cover the form; the retained detector exceptions concern the existing app
shell, title ellipsis, table containment, native font and compact type hierarchy.
1.26.1 keeps the same layout and clarifies that background jobs keep running and
may keep their earlier login. Only current Claude turns block starting sign-in.

## Tokens

| Token | Value | Use |
|---|---|---|
| `--bg` | `#131110` | page |
| `--surface` | `#1D1A18` | header, input bar, rows |
| `--raised` | `#272322` | pressed/selected, code blocks |
| `--line` | `#2E2A27` | hairlines |
| `--text` | `#EDE7E0` | primary text (13.9:1 on bg) |
| `--dim` | `#A99E93` | secondary (6.9:1 on bg) |
| `--faint` | `#AA9C91` | readable timestamps and ledger |
| `--clay` | `#D97757` | accent: send, ember, active dot, links |
| `--clay-deep` | `#3A241C` | user message surface |
| `--ok` | `#7FB069` | finished, connected, on (see "Colour of state" in the 1.124.5 section) |
| `--err` | `#E2685C` | errors |

Type: system-ui stack (Operate mode: native feel + zero font payload on mobile).
Chat body **17px/1.6**; session titles 16px/500; view titles 19px/650; ledger mono 12.5px
(`ui-monospace` — earned: it renders commands, paths, data). Radius: 14px surfaces, 10px chips.
Spacing: 8/16/24 rhythm; more air above headings than below.

## Motion — one identity

The **ember**: a 10px clay dot that breathes (scale 1→1.28, opacity .55→1, 1.6s ease-in-out
alternate) wherever Claude is working (session row, chat header, input bar). Messages and
ledger lines enter with a single 180ms ease-out rise (6px). Nothing else moves.

## Surfaces

- **Sessions:** grouped, hairline-separated rows with a two-line title, workspace/provider,
  explicit state and last activity. Search and filters share behavior across the home
  view, desktop rail and mobile switcher. Only confirmed runs show a running ember.
  Visible More buttons expose pin/rename; the bottom-right FAB starts a session.
- **Chat:** slim header (back chevron, 1-line title, project tag). User messages: right-aligned
  clay-deep chips, max-width 85%. Assistant: full-width document text. Tool calls: ledger lines
  `⌁ Bash  pm2 list` in mono/faint with drawn 14px stroke icons. Input bar pinned bottom,
  auto-growing textarea, clay circular send (arrow-up). While working: input stays usable-looking
  but disabled, ember + "working" in the bar.
- **New:** recent project dirs as radio rows + free path field, message box, single primary action.
- **Login:** centered, one field, one button.

Icons: authored inline SVG, 1.8px stroke, round caps — chevron-left, plus, arrow-up, folder,
terminal, doc, globe, gear (app settings, and the fallback tool icon), sliders (message settings,
permissions). No emoji as UI.

## Session workspace refinement (1.1)

Keep the warm charcoal/clay identity. Variance 4, motion 2, density 5. Status text
carries meaning without relying on color or animation. Dialogs contain keyboard
focus, close with Escape and restore focus. New toolbar targets are at least 44px.
Delivery errors preserve the message and show recovery actions beside the composer.

## Conversation workspace (1.2)

Reports retain document typography with real heading levels, nested lists and
quotes. Tables scroll in a named keyboard-focusable region without widening the
page. Results and Queue are visible next to the session switcher; phone sheets
use the available height, desktop sheets keep a bounded measure. New Session starts
with the task; skill discovery inserts editable instructions; workspace and agent setup
sit above the composer (1.58). Existing color/type identity stays pinned.

## Daily workspace (1.3)

Desktop retains a readable center conversation between the existing session rail
and an optional 350px Results/Queue/Git panel at 1280px+. Open-session tabs persist
locally; closing a tab never stops a turn. Phones use full-width sheets, and a
narrowed desktop panel moves into a dialog without discarding its fields. Workspace
and agent filters use native selects; all actions keep visible keyboard focus.
Question forms render only provider requests, have no preselected answers and
support free text. Git text is escaped and scroll-contained. Accounts display
identity metadata, never secrets. Existing warm charcoal/clay identity stays pinned.

Rendered phone/desktop scans and screenshots reviewed. Remaining flags are the
incumbent native font, intentional header/tab title ellipses, compact tool ledger,
existing slash-menu shadow and padded quote/message boxes. No low-contrast finding
on the new question form or workspace controls. Physical-device assistive-technology
certification is not claimed.

Source detector exceptions: the existing ember only pulses for confirmed owned
runs; it is functional state, not decorative liveness. The existing radial radio
selection fill is a control indicator. Both are retained from the pinned design.

## Compact desktop workspace (1.3.1)

Pinned refinement: variance 3, motion 1, density 8. Preserve the warm ink identity
and conversation typography. Reduce desktop chrome spacing on a 4px rhythm;
retain 44px targets. Independent disclosures hide tabs/subtitle or session filters,
keeping essential actions and warnings available. Active filters remain explained
and clearable. Change layout in place; preserve drafts, reading position and docks.
Desktop preferences do not hide phone controls.

Rendered desktop and mobile scans reviewed: native font, intentionally truncated
titles/tabs, existing table containment and compact header hierarchy are retained.
The existing slash-menu shadow is unchanged. Text-occlusion findings are report
paragraphs outside the conversation's scroll viewport, inspected with its composer
visible; they remain reachable by scrolling. No new contrast or touch-target
exceptions are introduced by the disclosures.

Conversation text has a per-browser 14–24px preference (17px default), exposed in
existing Session options and App Settings sheets to avoid extra permanent chrome.
Prose, report headings and tables scale together; table text has a 13px floor.
Code, tool ledgers and application controls keep their existing typography. The
14px prose minimum is an explicit user density preference; browser zoom remains
available. Both settings surfaces share one control with announced values, native
disabled bounds, a live sample and reset. Rendered phone/desktop scans at 24px have
only the existing ellipsis/table/shadow/native-font exceptions described above.

## Action approvals (1.4)

Pinned Operate brief: variance 3, motion 1, density 7. Keep the warm ink palette,
native text and existing sheet behavior. Pending-action banners are separate from
agent questions. Cards show complete escaped, scroll-contained details with explicit
Deny/Allow buttons, no preselected answer and no blanket permission shortcut. Native
turn-wide grants state their scope. Disabled uncertain replies direct users to review
and stop; closing a card never implies consent. Keep 44px targets and visible focus.
Rendered phone/desktop scans retain the existing title ellipsis, table containment,
native font, compact navigation and slash-menu shadow exceptions. Approval help copy
has a bounded measure and 16px outer padding.

## Responsive conversation workspace (1.5)

Pinned warm ink workbench; variance 3, motion 1, density 6. The conversation is one
continuous workspace across phone, Fold and desktop widths. Keep its flex columns
shrinkable and its composer outside the scrolling transcript, so viewport and keyboard
changes resize the existing DOM without losing the draft, selection or reading place.
At wider widths, the conversation and composer may span 1280px instead of the former
720px; narrower panes retain their own readable measure.

On phones, the 44px header controls remain reachable while optional status chrome
collapses. The composer stays in view, its text field has a bounded height, and its
single-row toolbar scrolls horizontally when actions do not fit. Attach opens a
choice between files and Paste screenshot; pasting an image directly into the
message field also attaches it. Plain text paste remains native.

Browser screenshots at closed Fold, open Fold and wide desktop widths preserve the
draft and visible composer. Compact layout increased the measured reading area by
93px (529px to 622px) in the test. These checks used emulated browser widths and a
synthetic visualViewport reduction; they do not certify behavior on a physical Fold.

The run-confirmation strip remains visible beneath the conversation header, including
in compact mode. It is28px tall with12px text, using existing status colors and a
non-animated check-age label. Only a fresh authenticated server response can confirm
a running turn; display age updates locally without renewing that confirmation.
Server checks occur every5seconds, become unconfirmed after failure or15seconds
without fresh proof, and distinguish waiting, finished and external activity.

## Split view and tooltips (1.6)

Pinned Operate brief: variance 3, motion 2, density 8; warm ink identity unchanged.
Desktop (900px+) shows up to four conversations side by side, like editor groups.
The main column keeps the rail, tabs and dock; each extra pane is a full Pocket window
in a frame, so streams, drafts, sheets, questions and approvals stay independent.
Panes share width equally (the main conversation gets the same share as a pane, after
the rail), with 5px hairline dividers matching the rail grip. Keyboard arrows resize;
double-click resets. Pane headers replace Back with Swap and add Close; nothing else
changes inside a pane. A new pane needs at least 380px per conversation. Phones never
show panes.

Tooltips explain icon-only and abbreviated controls on mouse hover (350ms) or keyboard
focus, never on touch. Raised surface, hairline border, 10px radius, 13px text, no
animation or shadow. Escape and pointer-down dismiss them. The control's accessible name
is unchanged; the tooltip is attached through aria-describedby while visible.
Split view lists New session first; a new pane shows the standard New session screen
with Close in place of Back and its own draft. Messages steered into a running turn
render immediately as ordinary user messages; no extra pending chrome.

## Session focus controls (1.7)

Pinned refinement: Operate, variance 3, motion 1, density 8. Preserve the warm ink
palette, chat typography and 44px controls. The header chevron hides secondary
navigation at every width; the same live status element moves below the title.
Its check timestamp returns when expanded. The composer gear independently hides
model, effort, permission, mode and alert settings. Attachment access stays beside
the input, and attached files, upload/delivery problems and active-turn controls
remain visible. Preferences persist per browser without rebuilding the conversation.

The dashboard wrapper hides its masthead only after its verified Pocket iframe reports
an active session with a restore control. Expanding the session restores the parent
navigation. Old clients and non-chat views retain the parent's own restore button.
Messages contain only visibility state; both sides check origin and source window.

Rendered phone and desktop scans preserve the existing native-font, compact type,
intentional title ellipsis, contained tables and slash-menu shadow exceptions.
Detector occlusion reports concern content outside the conversation scroll viewport;
that content remains reachable by scrolling. The clipped-container advisory is the
existing app shell. Compact controls retain 44px targets and readable contrast.

## Usage meters and main-pane close (1.7)

Pinned brief (design-studio to impeccable handoff): Operate, variance 3, motion 1,
density 8 - the same dials as 1.6/1.7's other refinements. Read: a utility meter/panel
addition to an existing tool, not a new surface; refine in place, don't redesign.

**Context meter.** A compact mono line next to the session state ("70k / 1M . 7%"),
reusing the ledger's ui-monospace treatment for numeric data. New `--warn` token
(#D9A94E, warm amber) added for the 70%+ state; `--err` marks 90%+. An "est." suffix
marks a value computed from a transcript tail rather than the CLI's own reported
window. Updates on session load and on each `usage` SSE event; native `title`
attribute carries the longer explanation rather than a registered tooltip, matching
the existing `#ctitle` pattern for plain (non-button) text.

**Plan-usage panel.** A sheet (the existing sheet/.opt component, not a new
primitive) reachable from the session's options menu (current session only) and from
App Settings, both natural per the surfaces listed in README.md's Housekeeping
section. Bars are a real labeled meter (percentage + reset time + "as of" text
alongside the fill), not a decorative sparkline - satisfies craft-floor's
content-stand-in ban because the data is genuine and fully labeled. One accent
(--clay) for normal usage, --warn/--err thresholds matching the context meter. Reset
times convert to America/New_York per the brief; values only refresh when a turn
runs, so the panel says so explicitly ("Only updates when a turn runs, not live.").

**Main-pane close.** Desktop (900px+, matching the existing .desk breakpoint) gets
an X in the main pane's header, visually identical to a split pane's existing Close.
Phone has no header room (chevron, title, search, options, collapse already fill it),
so Close lives in the session options menu instead, as the brief allows. Closing
reuses the existing session-options sheet() component for the "still running" choice
(Keep running / Stop) rather than inventing a new confirm dialog.

Detector run: `npx impeccable detect` against a rendered, authenticated snapshot of
both the chat view (context meter + close button) and the open plan-usage panel.
Zero findings on the chat view. One advisory on the usage panel - flat-type-hierarchy
(body/h1/h2/h3 all ~16px) - inherited from the app-wide .sheet h2 convention (13.5px
uppercase label, shared by every existing sheet: Settings, session options, rename,
skills); not introduced by this work and out of scope to change here without
redesigning every sheet's heading system.

Lead review after merge (2026-10-04): at 390px the counts in the context meter squeezed the
Sessions control to "Sessi…". Phones (≤600px) now show only the percentage, with the full
figure in the title and accessible name; values under 1% read `<1%` rather than `0%`; and
`#session-switch` takes twice the share of the status bar (all four controls had equal
`flex: 1`). Rendered detector scan of the 390/1440 conversation pages: 0 findings.


## UI/UX repair pass (1.7.1)

Pinned Operate refinement: variance 3, motion 2, density 8. The warm ink palette,
native typography, draft storage and persistent-session behavior are unchanged.

Split width budgeting includes the session rail, any workspace dock, 380px for
each conversation, and 5px for each visible divider. Excess panes hide in place
and return when space is available; their frames are never rebuilt or moved. A
desktop notice explains hidden panes. Divider values report actual rendered widths.

Settings opens before network or notification lookups. Each service owns its own
loading, error and retry state. Notification readiness has a bounded wait; version
failures cannot imply an up-to-date server. Settings destinations precede About
and What's new disclosures, which remain keyboard reachable inside the focus trap.
Replacement dialogs return focus to their original connected opener.

The session list exposes All, Active and Attention; a remembered Filters disclosure
contains Workspace, Agent, New, Pinned and Hidden. Applied secondary filters remain
visible in its summary with a Clear filters action. The desktop rail keeps its
existing independent disclosure.

Message toolbars show 44px previous/next scroll buttons only when contents exceed
the available width. Collapsing message settings hides the whole scroll wrapper;
attachments, draft and Send stay in place. Tab/pane X buttons close views only;
Close session process is a labelled Session options action on every screen size,
with the existing keep-running/stop choice when work is active.

Agent and workspace choices follow radio-group keyboard conventions. The rail
resize control, conversation controls, composer and workspace dock have named
landmarks, without nesting the main or banner landmarks. Skip links point to the
current view's real task/message field.

Verification: repository tests and the full Chromium browser suite pass, including
15 audit regressions, five axe scans without violations, and split transitions from
390px to 2560px. Rendered detector review retains the native-font, compact-hierarchy,
title-ellipsis, table/toolbar scroll containment and slash-menu-shadow exceptions.
Off-screen transcript paragraphs remain scroll-reachable; they are not inaccessible
content behind the composer. These checks do not certify physical-device IME,
OS push delivery, or assistive-technology behavior outside Chromium.

## Live voice (1.173)

Operate, variance 3, motion 2, density 6. Keep Settings at the top left. The open call occupies about 28% of the conversation rail, expandable to 42%. Keep search beside the toolbar where the workspace switch fills its own row. Show the four common shortcuts and fold the extra filters. The list scrolls separately. The small transcript belongs to the numbered destination. Number tabs in their displayed order. On a phone or with the rail closed, keep the waveform beside Send and dock active controls above the composer. The level meter tracks real microphone input without decorative motion. Use the existing accent and type.

## Contributed reading aids

Tool ledgers fold behind a one-line mono summary (count · latest call), so a turn reads
prose / fold / prose. The accent may be swapped per browser (Orange default, Blue,
Purple) by overriding `--clay` / `--clay-deep` only; nothing else in the palette moves.
Pinned sessions lead each group with a 2px accent rule. Rendered 360/390/1440 browser
screenshots and axe scans reviewed; source detector clean.

## Reply suggestions (1.11)

Pinned Operate refinement: variance 3, motion 2, density 6. Suggested replies sit under
the latest finished reply as 10px-radius buttons in your-side material (clay-deep fill,
clay hairline, primary text), so a tap reads as "send this as my message". 44px targets,
wrap on phones, a dim 44px X to dismiss that returns focus to the message box. They
appear only when nothing is running, nothing is pending and the box is empty; no motion
beyond the existing message entrance. Rendered 390px screenshot and axe scan reviewed.

**Recommended pick (1.17).** Pinned refinement: variance 3, motion 1, density 5. The option the agent
marks "(Recommended)" uses the app's primary-action material (clay fill, ink text, like Send) with a
12px "Recommended" tag beneath the label in the same ink, so it reads at a glance and is announced by
name. The other buttons are unchanged; nothing new moves. Ink on the clay fill measures 6.0:1 (computed
2026-10-06); the tag's .9 opacity keeps it above 5:1.

## Phone composer rows and Attention (1.12)

Up to 600px (phones and narrow split panes) the message box takes a full-width row and the
controls sit beneath it: settings left, voice controls and Send right, Steer now / After this
turn filling the space while a turn runs. Costs about 50px of reading height on phones in
exchange for a box that never collapses (it fell to "Stee…" in a 480px pane). Targets stay 44px.
Attention counts unopened Response ready replies with questions, approvals and failures.

## Context ring and hands-free confirmation (1.13)

Pinned Operate refinement: variance 3, motion 1, density 6. The state-bar text meter is
replaced by a 22px ring in a 44px button beside the composer's settings button (in the
working row while a turn runs): a dim track, a clay arc for the share used, amber at 70%,
red at 90%. The tooltip gives model · used of window (percent); the accessible name says
the same. A click opens a "Usage" sheet: this session's context (bar, window / used / free,
as-of, estimate note) above the provider's plan windows. The arc is the only change of state.
In hands-free the strip reads the instruction back ("Send this? …") with Send (clay outline),
Edit and Cancel at 44px. Rendered desktop/phone screenshots and axe scans reviewed.

## Mark as reviewed (1.15)

Pinned Operate refinement: variance 2, motion 0, density 6. Clearing Response ready without
opening a session reuses existing surfaces: a "Mark as reviewed" row (tick icon) at the top of
Session options when the session has an unopened reply or failed turn, and in Attention / New a
surface-toned bar above the groups — dim count left, a 44px chip right — that turns into
"Marked N as reviewed · Undo" for 10 seconds. No new colour, no motion; the status line is a
live region and focus moves to Undo. Rendered 390px screenshots reviewed. Reviewed state is
shared by all devices (server-kept markers); no visual change for that.

## Subagent activity (1.16)

Pinned Operate brief: variance 3, motion 1, density 7. Preserve the warm ink palette,
native type and existing sheets. A 44px text button appears below conversation
controls only when agents are recorded; it stays available with the header collapsed.
Session options always offers the sheet, including its empty state. Each disclosure row
names the agent and text status, then shows task, latest activity, available model and
usage. The sheet has 16px side padding; escaped provider text wraps within phone and
split-pane widths. Five-second refreshes retain open rows and focus. Failed or stale
checks say the status is unconfirmed and offer Retry. The sheet traps focus, closes
with Escape and returns focus to its opener.

Rendered phone and desktop screenshots reviewed. Verification: 80 repository tests,
39 browser regressions and 13 axe scans passed. The rendered detector found no new
Subagents issue; inherited findings concern app clipping, native font, type hierarchy,
title ellipses, compact navigation and the hidden slash-menu shadow. An independent
review found a backend replay-status bug; it was fixed with targeted tests and independently
reverified. Final review verdict: Pass. These browser checks do not certify a physical device or a
split-specific screenshot.

## Pinned tabs, pin order and voice mute (1.18)

Pinned Operate brief: variance 3, motion 1, density 7. Keep the warm ink palette, native
type and existing chrome. A pinned open-session tab reuses the rail's marks exactly: the
13px pin glyph and the clay title (6.0:1 on surface, 5.4:1 on the raised current tab),
with a visually hidden "Pinned:" prefix for screen readers. Nothing else on the tab strip
changes. Pinned rows gain a 44px grip (six-dot glyph, faint) before the options button on
desktop widths only; it drags with pointer events (touch-action none), answers the arrow
keys, and the drop target shows a 2px inset clay rule above or below. Session options adds
Move pin up / down with the existing arrow glyphs for phones and keyboards. The voice mute
is one control in two places: a chip beside Alerts in the idle composer and a bell-sized
icon in the working row, speaker and speaker-off glyphs in the authored 1.8px stroke, set
state in clay like the other set chips. It appears only when the server has voice.

## UI/UX audit fixes (1.19)

Pinned Operate refinement from the 2026-10-08 audit: variance 3, motion 1, density 6. Warm ink
palette, native type and every existing control unchanged; this pass is measure, quieter chrome
and clearer state.

Prose in a reply (paragraphs, lists, quotes, headings) stops at 68ch from 700px up; tables, code,
tool folds and the composer keep the 1280px frame, and the user's chip stops at 60ch. ch follows the
Chat text size setting. At 1440px a paragraph measured 127 characters per line before; the browser
regression now asserts 80 or fewer.

Up to 600px the run status joins the title bar's second line after the project name and a faint
middot, in short words (Idle, Running, Unconfirmed); the strip above the conversation is gone there,
returning 28px to reading. Wider screens keep the strip with its full wording. The check age moves
in 10-second and minute steps, so the ember stays the only thing that moves while nothing changes.

Scheduled runs sit in a closed `<details>` group at the end of All: the same group heading with a
drawn disclosure triangle (the tool-fold glyphs) and a dim "Scheduled runs" note; rows inside are
ordinary rows. A failed last turn ends the conversation with a hairline `--err` card: the reason in
`--err` (5.6:1 on the page) and two 44px chips in primary text. Session options gain hairline
separators between four groups; Chat text size moves into the last one. The New session hint under
Start uses `--err` at 14px, beside the action it explains.

Rendered phone and desktop scans: 20 axe scans clean; detector findings on the new views are the
documented exceptions (app-shell clip, title ellipsis, native font, compact hierarchy, slash-menu
shadow, off-screen rows under the sticky header). The one new finding, the failure card's buttons
under the composer, was fixed by scrolling it into view when you are reading at the end.

## Session title settings (1.20)

Pinned Operate refinement: variance 2, motion 0, density 6. One existing toggle row (dot, title, sub line)
directly under Sync names with code-server, then the Voice settings' native select ("Title model") indented
to the row text (50px) with a dim 13px status note. The sub line states the live situation in words (Off /
On, using Claude · Haiku / On, but nothing can make titles); unavailable providers stay listed but disabled
with "(unavailable)", and the note gives the reason. No new colour, icon or motion. The select is disabled
while titles are off. 44px targets; rendered phone screenshot and axe scan reviewed.

## Audit polish (1.20.1)

Pinned Operate refinement: variance 2, motion 0, density 6. A soft mask fades the message-settings row at a
scrolling edge instead of cutting a word; phone permission chip says Full / Review. The context ring track is
dotted (a gauge, not a radio). Rows in the default workspace drop "~ ·". Copy and toolbar arrows reach 44px.
Suggested-reply options wrap in their own group so the dismiss X stays on the first line.

## While you were away (1.21)

Pinned Operate refinement: variance 2, motion 1, density 6. The divider is the pin-divider's language at
reading size: a 1px clay hairline either side of a 13px/600 clay label ("New since 8:40 PM"), so "new" uses
the one accent the app already reserves for active markers. The summary card is an existing surface (surface
fill, hairline, 14px radius, 16px padding) with a 13px dim label, 15px text as a short list and a 12.5px dim
source line that names the model and points back to the messages; on wide screens it keeps the 68ch prose
measure. It enters with the existing 180ms rise; nothing else moves. The view anchors at the divider until
the first scroll, tap, key or send. Rendered phone/desktop screenshots and axe scans clean; detector findings
are the documented exceptions.

## While you were away at the end (1.25)

Pinned Operate refinement: variance 2, motion 1, density 6. The divider stays where it was; the summary card
moves to the end of the conversation, under the latest message and above its suggested replies, and its
label becomes the divider's own clay 13px/600 "New since 8:40 PM" line, so the one accent still means
"new to you" and the card reads as the divider's echo rather than a second voice. The only new control is
a 13px/600 dim text button, Read from there, on the label's right (36px tall, raised fill on hover), in the
session-switch language. The view opens at the end and holds there while the page settles; Read from there
hands the hold to the divider. No new colour, no new motion; the card keeps the existing 180ms rise.

## Search inside conversations (1.22)

Pinned Operate refinement: variance 2, motion 0, density 6. No new control: the existing session search box
also searches inside conversations. Results are a session group ("In conversations" + count) after the title
matches, in the session-row language: title, workspace · agent · age, then a three-line snippet in dim 14px with
the speaker in primary 600 ("You:", "Claude:", "Codex:", "Related:") and matched words in the find-highlight
mark. A 13px dim note states the scope honestly (MemStem: every conversation by wording and meaning; Pocket:
exact phrase in N recent conversations). Loading, empty and failure are plain lines; failure adds a Try again chip.

## Saved prompts (1.23)

Pinned Operate refinement: variance 2, motion 0, density 5. Saved prompts are the existing 44px chips in a
wrapping row between the task heading and the box; the applied chip takes the set-chip treatment (clay text,
clay border, clay-deep fill) and a dashed, dim "Manage" chip ends the row. Recent is a closed disclosure with
bordered rows like the project list (two-line text, 12.5px dim meta). Save and Manage are ordinary sheets:
name field, a dim summary of what will be set, the existing toggle row, one primary button; Manage rows carry
44px Up/Down icons and Edit/Delete chips, with Delete turning red and asking once more. No new colour or motion.

## Message times (1.24)

Pinned Operate refinement: variance 3, motion 1, density 6. Times are data, so they take the ledger's
mono voice at 12px: a reply carries its time on a line above the prose in `--dim` (6.9:1), and your own
message carries it on a line at the bottom-right inside the chip, tinted from the chip's own hue
(`color-mix` of the chip text and `--clay-deep`, about 6.5:1), never gray. The day divider is the quiet
sibling of the clay "New since" line: 12.5px `--dim` label between 1px `--line` rules, so the one
accent still means "new to you". Times are rendered from a `data-time` attribute by the stylesheet,
so Copy message, Find in conversation and the find marks never touch them. Settings adds one toggle row
in the existing style. No new colour, no motion.

1.24.1: a bubble from another day carries its date in the same 12px mono line ("Yesterday 3:05 PM",
"Oct 6, 3:05 PM"); today's keep the time alone, so the common case stays as quiet as before.

## Working in background (1.64)

Pinned Operate refinement (design-studio → impeccable): variance 3, motion 1, density 6;
existing tokens, no new colour. Read: a session whose reply ended while a background job or a
subagent still runs must look alive without claiming the agent is mid-reply. Running keeps the
clay ember and means "wait"; the new state reuses the same ember in `--dim` with a 2.6 s breath
(`.ember.dim`) and means "you may send, the session will wake on its own". It appears in the
session row (own group under Running, label `Working in background · 1 job`, detail line naming
the first job), the title bar lamp when the composer is free, and the open-session tabs at 7px.
Status text stays `--text`; the status bar shows `Background` in short form. No new motion.

**Side chat (1.78).** Pinned refinement: variance 3, motion 2, density 4. The dock's fourth panel (420px) on a
window at least 1280px wide, otherwise a tall sheet (full height on a phone, a 640px dialog on a desktop). It
reuses the conversation's own parts: `.m-user` bubbles, `.m-asst` documents with tool folds, the composer and the
clay `.primary` (**Ask**, which reads **Stop** in `--err` on `--raised` while an answer streams). The model and
running cost sit in the `.turnmeta` voice beside a **New side chat** chip. No new colours, type or motion.
1.78.2: on a desktop (≥900px) the opener is a **Side chat** chip leading the conversation chips (Side chat,
Project, Add task) under the message box, an icon in the Working row, `set` and `aria-pressed` while open; the
header's speech-bubble icon is phone-only, where the chip row scrolls.

**Side chat and Branch (1.79).** Pinned refinement: variance 3, motion 2, density 4. Two offshoots, kept apart by
name, icon and one shared sentence each (`SIDE_WHAT`, `BRANCH_WHAT` in sidechat.js) used in the chips' hover text,
Conversation options' sub-lines, the panel and the sheet: Side chat (speech bubble) asks without saving; Branch (a
fork glyph in the same 2px stroke) starts a saved conversation that can work. Each surface links to the other: the
side chat's help line ends in a clay text link, **Need work done? Branch instead**; the Branch sheet ends with a
hairline and **Use side chat instead** as a chip. The Branch sheet is a standard sheet: help line, a `--warn` line
only when the parent is working in the same folder, a labelled `queue-editor`, the settings it will use, the clay
**Start branch**. A branch's `.lineage` line sits at the top of the conversation controls in `--dim` 13.5px with
clay links: **Branch of …** on a branch, the first three branches on its parent. List rows add `· Branch` to the
provider label. No new colours, type or motion.

## Handoff card (1.96)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 7; existing tokens, no new colour. Read:
a reply offers to move the work to a fresh conversation, and the person decides in one look. `.handoff-card` is a sibling of
the file cards: `--surface`, `--line`, 12px radius, 640px at most, no side stripe. The head line is `--dim` beside the hand
(Lucide hand-helping, side-on; a raised palm reads as stop). Title `--text` semibold, then a `--dim` line with folder, agent
and permissions, then three lines of the briefing. **Start** is the one `--clay` `.primary`; **Review first** is a chip. Both
are 44px tall. A started card collapses to its head line with a link, an expired one to a sentence. A missing folder turns
Start off and adds a `--dim` note; nothing is `--warn` because nothing is wrong yet. The card is `role="group"`, not a
landmark, because a reply can hold two. No motion.

## Git panel folders (1.97)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 7; existing tokens, no new colour. Read:
the panel has to say which repository it is showing before anything else, because that is the question it was failing to
answer. The `h2` carries it: `Working in <folder> · <branch>`, wrapping anywhere so a long branch stays on the phone. A native
`select` in `.git-pick` appears only with two or more repositories (44px, `--surface`, `--line`), because a phone already has
the right control for this. `.git-also` is one `--dim` line with plain links. No `--warn`: two conversations in a folder is
worth knowing, not a fault. The Branch sheet adds `Starts in <folder>.` to its existing note. No motion.

## Worktrees (1.98)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 7; existing tokens, no new colour. Read:
the person is clearing old folders and wants to know what's safe in one look, so the groups carry the answer and each row
says why in plain words. `.git-trees` follows the changed files in the panel's own flow, with no card around it. Groups are
native `details`, open from 700px and closed on a phone with their counts showing, 44px rows. A row is name (semibold), then
`--dim` branch, date and reason; hairline `--line` between rows. **Remove** is a chip and only exists on a Ready row, so the
list has no destructive `--clay`. The confirm sheet `.git-remove` is the one place with `--clay` (**Remove folder**) and the
one place with `--warn`, on the line that names ignored files, because that is what's lost. **Keep it** is a chip. No motion:
groups fill in without animating.

## Coordination (1.99)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 7; existing tokens, no new colour. Read:
the person glances here to see whether something is in the way, and a stale claim is the only thing they act on. `#/coordination`
opens like Tasks, with no card around anything. `.coord-row` is a hairline row: from 700px, name (semibold), conversation link,
reason, age in the ledger mono and **Release**, with the waiting line under the conversation; on a phone the same parts stack
and the age stays beside the name. **Release** is a plain chip, not `--clay`: it's one tap, and the holder is only told, so the
view has no primary action and no `--warn`. A clash is never shown here, because the agent hits it. **Recent** uses the same
columns, with the empty action column kept so times line up. `Terminal session` is plain text, so an unverified holder has no
link. `.session-held` is one `--dim` underlined line above the list, only while something is held; a quiet day looks exactly
as it did. No badge, counter or motion: rows change when the 10-second check changes the words. Focus stays on a Release
button across a repaint. Assistant mode shows none of it.

## Conductor info, Start a project and the handoff start (1.107)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density as the rows and sheets it joins; existing
tokens, no new colour. Read: someone about to choose Conductor mode wants to know what it is and whether this work warrants it,
without leaving the control. `.info-tip` is a 44px `--dim` icon button (Lucide info) at the end of the row it explains
(`.mode-row`), always a sibling of the control and never inside it, so it cannot flip a switch or pick an option. Hover or
keyboard focus shows the text as a tooltip; a long tip takes `.tip.wide` (360px, paragraphs kept). A tap or click opens the
same text in `.conductor-about` under the row: `--raised`, 12px radius, 14px `--dim` with the two lead-ins in `--text`
semibold; the button turns `--clay` while it is open and carries `aria-expanded`. No motion. **Start a project** on New is an
ordinary chip with the plus, hidden once a project is linked; its window is the project form with the switch row from the
card. The handoff card names its project on a `--dim` line with the start as an ordinary chip (44px); Start stays the only
`--clay` control on the card.

## Vault intake page (1.110)

Pinned brief (design-studio → impeccable): a one-time credential page for someone outside, often a customer's IT contact
at a desk, who has never seen Pocket. Trust first; credibility outranks expression. Variance 2, motion 1, density 3.
It carries none of Pocket's chrome: `public/intake/intake.css` on its own, light only, system fonts. One centred card
(34rem, 12px radius, a soft two-layer shadow) on `--paper #f6f4f1`, the operator's logo above it, a 4px accent rule on
the top edge of the page. The operator's accent (`POCKET_INTAKE_ACCENT`, served as `/intake/theme.css`) fills the one
action, **Send securely** (52px, full width), and the focus ring; the server picks the button ink for contrast and
darkens the accent for its use as text (icons, Show) until it passes AA on white. The card reads top to bottom: heading
(the request's note), who asked whom, two assurance lines with line icons (where it goes, once and when it expires),
the fields (48px, 16px text so phones do not zoom), an optional note with a hint, the action, and a quiet footer for
someone not expecting it. Masked fields get a Show/Hide text button only once the script runs. An error is a plain
`--err` box above the action that names the field and says nothing typed was kept; the field is outlined and focused.
The notices (received, no longer active, temporarily unavailable, too many attempts) are the same card with one 32px
line icon, green only for received. No motion beyond a 120ms border and shadow change on focus; `text-wrap: pretty` on
body copy. In the app, **Ask someone** is an ordinary chip before **Add secret**, and **Links sent** is a row group
above the secrets in the session-row voice, its waiting state in `--text` semibold.

## Complete card (1.111, made unmistakable in 1.112)

1.112 (the owner: "it isn't obvious enough"; the hairline card on the reply's own surface read as one more line of the reply).
Pinned Operate refinement: variance 2, motion 1, density 5; existing tokens, no new colour. The card now wears the
finished colour that the tab dot, the list row and the push already use: an 11% `--ok` wash over `--surface` (17% on
hover) with a 1px edge of `--ok` mixed 55% into `--line`; the tick sits in a 32px filled `--ok` badge with the tick in
`--bg`; **Complete** is 16px 650 in `--ok`; the outcome line moves up from `--dim` to `--text`; **Close conversation**
is a filled `--ok` button (40px, 8px radius, `--bg` 650 text) instead of clay text behind a divider, and on a phone
it spans the card under the outcome. Still never clay (it does not send anything), still one button, still no motion:
the card repaints with the transcript and an entrance would replay. Contrast holds in both themes (axe), and the
impeccable detector flags nothing on the card at 1440 and 390. The 1.111 notes below describe the original layout.


Pinned Operate refinement (design-studio → impeccable): variance 3, motion 2, density 7; existing tokens and the existing
tick icon, no new colour. Read: someone running many conversations should see at a glance that one is finished, and
clear it in one tap, without reading the reply. The card sits where the reply buttons would, under the latest finished
reply, and shares their shape (10px radius, 44px tall or more), but not their material: reply buttons are your-side
clay because a tap sends a message; the card is the app's own surface with a hairline because it reports where the
conversation stands and offers a way out. A 20px `--ok` tick (success is what `--ok` is for), **Complete** in 600
weight, the agent's outcome line in `--dim` 14px, then **Close conversation** in clay 600 behind a hairline divider:
the one action, named. The whole card is a single button, so the target is as large as the message. Up to 600px
(phones, narrow panes) the action drops to its own line under the outcome. It is never shown beside reply buttons,
while anything runs or waits, or under an earlier reply. No motion beyond the existing message entrance.

In the list the row reads **Complete** in the existing `--ok` finished colour with the outcome line as its detail, and
carries an `--ok` tick button (44px, 36px with a fine pointer, like the pin) that closes it without opening it. The
closing toast carries **Undo** as a clay text button with a 44px target; a toast with an action sits above the message
box (190px) because it stays ten seconds. Rendered 1440px and 390px screenshots in light and dark, axe scans and the
impeccable detector reviewed: no finding on the new elements.

## Close from Attention in two taps (1.139)

The owner: "a simple X there to close it … two steps, one to get rid of it and the other to confirm." Pinned Operate
refinement (design-studio → impeccable): variance 2, motion 2, density 8; existing tokens and the existing `IC.x`, no new
colour. Read: someone scanning a long list of finished work should be able to clear what they can already judge from
the row, without opening it, and without a stray tap closing the wrong thing. `.row-close` takes the place of the 1.111
`--ok` tick and has the pin's footprint (44px, 36px wide with a fine pointer, 10px radius, `--surface` on hover, clay
focus ring). It is `--dim` at rest, a step above the pin's faint glyph because it is an action, not a state. The first
tap swaps the glyph for **Close?** in place: 14px 650 `--err` on a 10% `--err` wash with a hairline of `--err` mixed 55%
into `--line`. That makes it the only red on the row, and the confirm sits under the same finger. No sheet, no motion,
no timer bar. It disarms after four seconds, on Esc and on blur. The armed state is rendered from module state, so the
five-second list refresh keeps it and focus stays on it. A row shows the X only when it is in Attention and at rest.
Closing reuses the Complete toast (**Conversation closed** · **Undo**). Rendered 1440px and 390px views in light and
dark, axe on the row at rest and armed, and the impeccable URL scan: no findings.

## Antigravity as a fourth agent (1.120)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 6; existing rows, chips, sheets
and tokens, no new colour or motion. Read: someone who already picks between Claude Code, Codex and OpenRouter gets one
more row that behaves like the others, and is told plainly when it cannot run. **Antigravity** is a fourth `.row` in the
Agent radio group with the same terminal icon, shown only where the server has it on (`.projlist .row[hidden]` now hides
a row; the last row that shows drops its hairline). Its model and effort sheets are the existing ones: **Default** names
the model or level it resolves to, a model with no levels has no effort chip, and a pick the plan no longer lists goes
back to Default. Signed out, `.agent-note` sits under the Agent rows: one `.title-note` sentence in `--dim` with the
command in the mono ledger face on `--raised` (it is a command to type, so mono is earned), and **Check again** as an
ordinary chip; the setup card opens so the note is seen, and the model sheet's only row reads **Not signed in**. No
`--warn` or `--err`: it is a fact with one recovery, not a failure. A saved pick is kept while signed out and shows its
id. Where a person sends each message there is no **Steer now / After this reply** group and no **Queue** in the header
or the side panel; the placeholder stays *Add to what it's doing…*.

Rendered checks at 390px and 1440px (New, New signed out, a reply waiting on an approval): the detector reports only the
app-shell baseline (the radio dot's radial fill) and the custom-path placeholder's contrast, both from before this change.

## Pause all and Automation (1.117)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 7 in Settings; existing tokens,
rows, sheets and chips, no new colour. Read: someone away from the desk wants everything automatic to stop at once and
to see, every time they look, that it is still stopped. The banner is a fact, not an alarm: `.pause-banner` is a
`--raised` strip with a hairline under it, in the flow above the app (the page becomes a flex column, so the message
box stays at the bottom and nothing jumps), a `--dim` pause mark (hidden under 420px), one 15px `--text` line capped at
60ch, and **Resume** as an ordinary chip on the right. No `--warn`, no motion, no dismiss: it goes when Pocket resumes.
**Pause all** is an `.opt` row with the pause icon in the list header's and rail's ⋯ menu, the switcher and Settings →
Automation; it reads **Resume** while paused and can't be hidden. Its confirmation is an ordinary sheet: what will stop
in one plain sentence, what keeps running in `--dim`, then **Pause all** as the existing stop chip and **Keep running**.
Settings → Automation reuses the settings vocabulary: an uppercase group heading, `.opt` switches, a select in a
`.voice-field`, and number rows (`.automation-number`) with the input and its unit in one hairline box and a **No limit**
chip beside it. A limit that is off turns that chip `--warn` and puts one `--warn` line at the top of the panel, the
only colour on it; a refused value shows its reason under the field in `--err` and the old value comes back. Advanced
settings sit in a closed `.settings-details`. The origin of an automatic reply (“Started by job …”, “Queued message”) is a
`--dim` line under the list row's meta (13px) and under the conversation header (13.5px, hairline below); your own
replies have none.

## Check-backs (1.119)

Pinned Operate refinement (design-studio → impeccable): variance low, motion low, density medium-high; existing tokens,
rows, chips, sheets and settings rows, no new colour, font or component style. Read: someone who asked an agent to look
again later wants to see, in the conversation and in the list, that it is set and when, to cancel it in one tap, and to
find out afterwards what became of it, without a notification having to do the explaining. Nothing here is an alarm.

- **The card.** A small card in the conversation, under the reply that set it: the app's `--surface` with a `--line`
  hairline and the reply buttons' 10px radius, sized to its content (not full width), not a bubble and not the Complete
  card's wash. A 17px clock mark in `--dim`, the lead words (*Will check back at 2:30 PM*) in `--text` with tabular
  figures, the rest of the line (*· held while Pocket is paused*) in `--dim`. It changes in place, never by reload, and
  a refresh that changes nothing writes nothing to the page. One height whatever the state, so nothing below it moves:
  52px on touch, 44px with a fine pointer. Up to two lines; more ends in an ellipsis, with the whole line in the
  tooltip. On a phone (520px and narrower) the clock mark is dropped and the text is 14px, so the longest hold fits in
  two lines inside the same 52px. Waiting: *Will check back at 2:30 PM* (another day: *Will check back Nov 22, 9:00 AM*)
  with an ordinary **Cancel** chip. Held: the same line plus *· held while Pocket is paused*, *· waiting for the
  conversation to finish*, *· held by a plan ceiling* or *· held by the daily limit*, **Cancel** stays. Running:
  *Checking back now*, no button. Done: *Checked back 2:30 PM*, and for a reply that did not finish *· the reply didn't
  finish*, *· stopped*, *· hit a usage limit* or *· cut off by a restart*. Missed: *Missed: <reason>*. Cancelled:
  *Cancelled*. Times are in the device's zone, with the full date and zone in the tooltip. **Cancel** is 44px tall on
  touch and 36px with a fine pointer. Cards sit 10px under the reply and 6px apart; several set by one reply stay
  together, oldest first. No motion: the card repaints with the transcript, and an entrance would replay.
- **The row clock.** A 14px clock mark in `--dim` at the end of the row's state line while a check-back is waiting or
  running, with an accessible label that is also its tooltip (*Check-back at 2:30 PM*, *2 check-backs, next at 2:30 PM*,
  *2 check-backs, one running now, next at 2:30 PM*, *Checking back now*). It sits inside the state line, so the row
  doesn't resize. It is not a state colour: Pause all, Needs approval and Complete keep their meaning on the row.
- **The Tasks group.** In Tasks, a **Check-backs** group sits between the to-dos and **Done**, in the list's own row
  style: a `--dim` clock in the check's 44px slot, the note as the row's title, then one wrapping line of facts (the
  time · the conversation · what holds it, or *Checking back now*), and **Cancel** where the options button would be
  (44px tall), except while it runs. The row opens the conversation. It has no check button, no edit, no reminder
  control: it is a read-only mirror of what the conversations set, not a to-do.
- **Settings → Automation → Check-backs.** The settings vocabulary of 1.117: a group heading, the **Check-backs**
  switch first, `.opt` switches, number rows with their unit and no **No limit** chip (none of these may be off), a choice
  for **Permissions for a check-back**, **Advanced** in a closed disclosure and **Reset to defaults**. While the switch is
  off the rest of the group reads as inactive: its labels and switch dots turn `--dim` under the note *These apply when
  Check-backs is on.*, and it stays editable and keeps its values. Under it, past a `--line` rule, *N waiting* and a
  **Cancel all** chip (44px) appear only while the switch is on and any are waiting. **Cancel all** asks first in a sheet
  of its own that returns to Settings either way (*Cancel 3 check-backs?*, *They won't run. One that is running now
  finishes.*, **Cancel all** / **Keep it as it is**). **On Resume, run overdue check-backs** is one more row in the
  **Pause all** group.
- **Pause all.** The confirmation sheet says what stops and, in a second sentence, what is held, in the toast's pattern
  (*This stops 3 replies running (2 Claude, 1 Codex), 2 background jobs, Inbox Watch. It holds 1 usage-limit retry, 3
  check-backs.*; only held things: *This holds 1 check-back.*); the toast after pausing separates them the same way (*Held
  1 usage-limit retry, 3 check-backs.*), and the banner's held line includes them (*1 usage-limit retry and 3 check-backs are held.*). Resume's
  toast says how many run now and how many were marked missed (*2 overdue check-backs run now. 1 check-back was marked
  missed.*).
- **Notifications.** **Check-backs and job results** is one more per-device switch beside the other push kinds. It shows
  whether check-backs are on or off, because it also carries the 1.117 limit notice.
- **Feature off.** None of the card, clock, Tasks group or *N waiting* line exists; only the settings group (so it can
  be turned on), the Pause all row and the push switch remain.

## Job keys (1.122)

Pinned Operate refinement (design-studio → impeccable): variance low, motion low, density medium-high; existing tokens,
rows, chips, sheets and settings rows, no new colour, font or component style. Read: someone who lets a script start
a conversation wants to see which keys exist and what each can do, to make one without leaving Settings, to see the key
once and be sure it isn't kept, and to find out afterwards what each run did. Nothing here is an alarm, and the key
itself is the only thing that must never be left on the page.

- **Settings → Automation → Job keys.** The settings vocabulary of 1.117: a group heading, the **Job keys** switch first,
  `.opt` switches, number rows with their unit and a **No limit** chip where a limit may be off (runs per hour and per
  day), a choice for **Access for new keys**, **Advanced** in a closed disclosure and **Reset to defaults**. The order,
  top to bottom, is what the owner needs first: the switch and its help; **Waiting for you**, only while a request
  waits; the key list with **New job key**; then **Advanced**, closed, with every other setting of the group. The list
  comes before the settings because the settings are changed once and the list is read every time. While the switch
  is off the group is the switch and its help and nothing else. **Where Pocket offers to save new keys** is a text
  field in `.voice-field` (the `folder` setting type); a refused folder shows its reason under the field in `--err` and
  the old value comes back. While a request waits, the count shows beside the **Job keys** heading and on the
  **Automation** entry, in the existing badge style.
- **Waiting for you.** One card for each request a conversation has made for a job key, above the key list. It has the
  weight of a decision, not of an alarm: existing tokens and card styling only, the job's name as the title, and a `--dim`
  line naming the conversation (a link that opens it) and when it asked. Everything the
  key would be is on the card with no tap: folder, agent, model and effort, access, limits, whether the job may add
  its own instructions, whether it pushes, and when the request expires. **Full access** is marked with the existing
  bordered `--warn` notice treatment, not a new colour. **The whole instruction** is shown in a block that keeps its line
  breaks and wraps long words. The block has no height cap and no scroll of its own: it grows with the instruction, the
  card grows with it, and the sheet scrolls. It is never cut with an ellipsis or clamped, because reading it is what the
  owner is there to do, and the owner has to scroll past its last line to reach the buttons. Under it, one plain sentence
  says what Allow does: the key is made, saved to a file, the conversation gets the path and not the key, and from then
  on a script with that file can start the job. Three buttons, in this order: **Deny**, **Edit first**, **Allow**.
  **Allow** is the same filled clay button as **Allow** on a Vault request (`.vault-answer.vault-allow`, shared with the
  Vault card, so the two read as one kind of decision); **Deny** is its outlined twin and **Edit first** is a chip. **Allow** is not the pre-focused or the default button, and Enter anywhere on the card, on **Allow** included,
  does not press it: a click, a tap or Space does. Allowing is deliberate. **Deny** answers at once, with no second
  question, because it only keeps things as they were. A
  refusal from the server, such as an expired request or a key file that could not be written, shows in its own words on
  the card in `--err`, and the card stays. After an answer the card is replaced by one short line (the key file's path,
  or that no key was made), and the key list updates in place.
- **Edit before you allow.** **Edit first** opens the New job key sheet filled in with the request, titled **Edit before
  you allow**. Its primary button reads **Allow with these changes**, and **Cancel** returns to the card. A name that is
  taken, or any other refusal, shows under its field as the sheet already does. It is the same sheet, not a second form,
  so the owner sees the same fields in the same order on both paths. In this sheet no key press in a field allows: the
  button is `type="button"` and the form has no submit button, so Enter in Name, Folder or a limit does nothing, Enter in
  the instruction adds a line, and the Go key on a phone keyboard does nothing. Only a click or a tap on **Allow with these
  changes** allows, or Enter or Space once the owner has moved focus to that button. The owner's own New job key sheet and
  a key's sheet keep Enter as submit.
- **The link from the push.** The push *Allow a job key?* has no buttons. Its link opens Settings → Automation → Job keys
  with that request's card scrolled into view and marked with the focus ring; a request that is no longer there lands on
  the group with one line saying so. A conversation that has asked shows one quiet line, *Waiting for you: job key
  disk-check*, in its header area and on its row in the list; it opens the same request.
- **The key list.** Under **Waiting for you** (or under the switch when nothing waits), past a `--line` rule: one `.opt` row per key in a
  list with `--line` hairlines between the rows and no card around them. A 17px key mark in `--dim`, the name in `--text`
  at weight 500 (one line, ellipsis), then one `--dim` line of facts that does not wrap, in tabular figures: folder,
  agent and model, access (**Ask first** or **Full access**), state (**On**, **Off** or **Running**) and the last run
  (*Last run 2:30 PM*, *Never ran*). A row is the same height whatever its state, so nothing below it moves when a run
  starts. **Running** is words, not a colour. A list that did not change writes nothing to the page. Empty: one
  `--dim` sentence that says what a job key is, and **New job key**.
- **The sheets.** Ordinary sheets in the Vault's form vocabulary: `.vault-field-error` lines for a refusal, which
  appear under the field they name in the server's words, and `aria-invalid` borders in `--err`. **New job key** asks for
  the name, folder, agent, model and effort (side by side, stacked under 420px), access, the instruction in a text area,
  **The job may add its own instructions**, the limits and **Push when a job finishes**, then **Save the key to a file**
  with the folder shown. Full access is offered only where the server allows it. A key's sheet is the same form, with
  folder and agent read-only (with the reason) once the key has run, a 14px status line, and four chips of 44px:
  **Turn off** or **Turn on**, **Rotate key** and **Delete**. Rotate and Delete ask first in a sheet of their own that
  returns to the key's sheet either way (*Rotate the key for disk-check?*, *The old key stops working at once.*;
  *Delete disk-check?*, which says that a run already working is not stopped), with **Delete** in the destructive tone
  the Files library uses.
- **The key, shown once.** After **Create** and **Rotate key**, a sheet in the Vault key sheet's own form: the sentence
  *This is the only time the key is shown.*, the key in a read-only text area that selects on focus, **Copy**, where it
  was saved (*Saved to …, readable only by you.*, or why it wasn't), and the line to run it (*Run the job from a script
  on this server*) with its own **Copy**. The key lives only in that text area. When the sheet leaves the page, whichever
  way, the text area is emptied; the answer is not kept in a variable, `localStorage`, `sessionStorage` or the URL, and no
  other screen shows a key, a hash or a key's file contents. The browser suite searches the page and the stores for the
  key after the sheet closes.
- **Recent runs.** In a key's sheet, under a `--line` rule and the heading **Recent runs**: a list in the same hairline
  style. Each row is a link of at least 44px with the time and the status on one `--dim` line (*Working*, *Needs you*,
  *Done*, *Failed*), the status in `--text`, and under it the reply's first line, or for a failed run one plain
  sentence (*It could not start.*, *Stopped.*, *Cut off by a restart.*, *The reply ended with an error.*; a run that
  ended `limit` or `jobs_off` has none). *Needs you* is `--warn` and *Failed* is `--err`, the only colour on the list. The
  sheet lists the newest 20. A row opens the conversation. A refusal is not a run and is never listed.
- **In the conversation and the list.** A conversation a job started carries the 1.117 origin line (*Started by job
  disk-check*) in `--dim` under the list row's meta and under the header. Its push is titled with the job's name.
- **Pause all.** The confirmation sheet and the toast count running job replies beside the check-backs (*3 replies
  running (2 Claude, 1 Codex; 1 started by a job)*; with no other reply, *1 job reply running*).
- **Feature off.** None of **Waiting for you**, the key list, the sheets, the run lists or the line in a conversation
  exists; only the settings group with its switch and help (so it can be turned on), the Pause all row and the push
  switch remain. The keys are kept.

## Sort and search for Tasks and the Vault (1.125)

Pinned Operate refinement (design-studio → impeccable): VARIANCE 2, MOTION 1, DENSITY 7; existing tokens, rows, chips,
sheets and settings rows, no new colour, font or component style. Read: the owner (and Damon, who asked) has long lists
and wants to find one item fast, to see the list in the order that suits them, and to see which secrets agents can use
freely without opening each one. Design doc: `docs/plans/tasks-vault-sort-search.html`.

- **One order per list, on the server.** `tasksOrder` and `vaultOrder` in `pocket-settings.json`. Picking an order in a
  list makes it the default; **Settings → Features → Tasks › / Vault › → Default order** shows the same value. There is
  no separate "default" and "current" order, because two controls for one idea is the confusion we were asked to remove.
  The page header names the order (*To do, due first*; *Secrets, by who can use it*).
- **Full page.** A toolbar above the list: the search box (`.session-search` in `.documents-tools.list-tools`), a
  **Sort** select in `.voice-field`, and on the Vault a **Filter** chip. Bottom-aligned, so the labelled select lines up
  with the box and the chip. On a phone the toolbar wraps and every control is 44px tall.
- **Rail.** One compact row (`.rail-list-tools`): the search box and a 36px square sort button (44px on touch) that opens
  the existing `sheet()` with the order choices and a note saying the order applies on every device and lives in
  Settings. The rail's **Filters** toggle folds the row away (its label becomes *search and sort* off the Chats view).
  Under the box, while searching, the conversation filters' summary line: *N of M match* and **Clear**. The Vault filter
  is full-page only: the rail is too narrow for a second sheet's worth of state.
- **Search.** Every word must match, case-insensitive. Matched words are wrapped in `<mark>` with a clay wash and the text
  colour (never clay text, which means "a tap sends"). Typing never loses focus: search repaints only the rows, and full
  rebuilds restore focus and caret. Esc clears. Search is not saved.
- **Grouped orders.** Tasks by workspace, Vault by who can use it and by kind get `h3.list-group-head` headings with a
  `--dim` count. Groups that a search empties are hidden.
- **Who can use it, on the row.** A small dot plus words, first in the row's facts line (`.vault-who.who-<policy>`), not a
  filled pill: the words carry the meaning and the dot lets the eye scan. Existing tokens only: Free rein `--warn` amber
  (it "needs you" to notice it), Asks once per command `--accent-blue`, Asks every time `--accent-purple`, Only you
  `--ok` green with a square dot so it reads without colour. Sorting by who can use it lists the least protected first:
  Free rein, Asks once, Asks every time, Only you. On an install where every secret is Free rein, every dot is amber;
  that is the honest state, and the small dot keeps it from shouting.
- **Filter sheet.** `.opt` toggle rows (`aria-pressed`, the existing `.dot.on`) in two groups, **Who can use it** and
  **Kind**, each with its count; **Clear filter** and a primary **Done**. Changes apply live behind the sheet.

## Side chat note card (1.127)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 2, density 5; existing tokens, no new colour,
type or motion. Read: the side chat has drafted something that will become an instruction to a working agent, and the
person decides whether and when it goes. `.side-note` is the handoff card's sibling inside the side chat: `--surface`,
`--line`, 12px radius, 640px at most, no side stripe. The head line is `--dim` beside the up arrow (the Send glyph, so
the card reads as "this goes there"). The note is plain `--text` at 15.5px with its line breaks kept, never Markdown:
what is drawn is what is sent. It scrolls inside the card past 40dvh.

One `--clay` `.primary` per card, and the buttons name what the press does for the conversation as it is: **Send now**
(primary) and **After this reply** while it works, **Send and start a reply** (primary) when it does not. **Edit** is a
chip and swaps the text for the `.queue-editor` textarea in place; a note the person wrote has **Discard**. Every
button is 44px tall and the row wraps at 344px. When the conversation's state changes under the card the buttons are
redrawn and keyboard focus stays on the card; when the server says the press no longer fits, the line under the
buttons says so in `--err` and the right buttons replace the wrong ones.

A sent card drops its surface and its buttons and keeps one `--dim` line with the `--ok` tick and the time: a note goes
once, so nothing on it can be pressed again. The status line is `role="status"`; the card is `role="group"`, named
by its note (*Note for the conversation: Use the staging…*, *Your note for the conversation*, *…, sent*), because a
side chat can hold several. After a refusal the keyboard goes back to the card's first button, since the pressed one
was switched off while the note was on its way. A card the server can no longer vouch for (Pocket restarted) keeps its
text, says in `--err` that it was not sent, and has one chip, **Copy to a new note**. **Write a note** sits with **New side chat**
in the panel's foot; on a phone the model and cost beside them wrap to two lines rather than being cut.

In the conversation the note is the person's own bubble with *Sent from the side chat* above the text (`.m-user.from-side::before`,
12.5px, the bubble's time colour). It is CSS content, so Retry, Edit and copy carry only what was written.


## Agent schedules and triggers (1.131)

Pinned Operate refinement (design-studio → impeccable): variance 2, motion 1, density 5; existing tokens, no new colour,
type or motion. Read: an owner setting up work that will run without them, who needs to see exactly when it will run
before saying yes. The **When** select in **Assign work** grows from four choices to seven and each opens its own
`.specialist-schedule` fieldset in place, the way the Inbox Watch rule did; hidden fieldsets are disabled so nothing
in them is submitted.

**On a repeating schedule** keeps the start time and time zone row (its label reads *Starts*) and adds a **Repeats**
select with four patterns. Times are a list of `type="time"` fields, each with a **Remove** chip at its natural width
beside it and an **Add a time** chip under the list; removing the last one is refused with a toast rather than leaving
an empty schedule. Weekdays reuse Inbox Watch's `.watch-days` chips (44px, `aria-pressed`, clay when on) inside a
labelled `role="group"`. Intervals show **Only from / Until** hours and the weekday chips only for minutes and hours.
Monthly switches between a dates field with a **last day** checkbox and an ordinal + weekday pair. Custom rules are a
plain textarea with one `--dim` line of syntax help. Every pattern ends with an optional **Ends** date and a
`role="status"` `--dim` preview line: the schedule in words and the next three runs, refreshed 300ms after a change,
or the server's reason in plain words when the rule can't run. Help notes under fieldsets use `text-wrap: pretty`.

**When an email arrives** is five text fields in the two-column `.specialist-fields` grid plus two `.specialist-checkbox`
rows; **When another assignment finishes** is two selects; **When a program calls its webhook** is a note. After saving
a webhook, a second sheet shows the address once, job-key style: a read-only textarea that selects on focus with
**Copy address**, a `curl` example with **Copy command**, and one primary **Done**; both boxes are emptied when the sheet
leaves the page. **New webhook address** on the row asks first with `confirmSheet` because the old address dies.

Rows add one `--dim` line saying what starts the assignment (*Email from "billing@…" · with an attachment*, *After
Mira · Weekly counts finishes*, *When its webhook is called*) and the state line carries the schedule in words and the
queued count. **Edit** replaces **Reschedule** and opens the same sheet titled *Edit assignment* with the agent and
type fixed, the stored schedule decoded back into the simplest pattern that fits (custom rule otherwise).

**Backup model.** The agent form's group after **Run settings** is another `.specialist-fields` fieldset; its notes span
the grid. On a run row the model is words in the `--dim` meta line (*Backup: …* for a backup run), never a colour. A
note says why a backup ran or did not, and on a failed run it takes the summary's place, so engine error text never
shows on the row.

## Agent active-run badges and agent-managed tabs and rows

Pinned Operate refinement (design-studio → impeccable): VARIANCE 2, MOTION 1, DENSITY 7; existing warm-ink tokens,
`IC.agents` drawn SVG glyph, `.badge` and `.ember` vocabulary, no new colour, font or added animation. Read: one
operator managing interactive chats alongside autonomous Pocket Agents needs to see at a glance which agent owns the
active count on the **Agents** rail button, and tell agent-managed tabs and session rows apart from interactive work
without opening them.

- **Per-agent active-run indicators.** Each agent in the Agents rail and **All agents** roster mirrors the top-left
  **Agents** count badge (`.badge.specialist-run-badge`, right-aligned) and adds one clay running line (`.specialist-active`
  with the existing 8px `.ember` dot and *1 active run* / *N active runs*) when `activeRuns > 0`; idle agents stay
  quiet. The agent's **⋯** menu carries the same count on **Assignments**.
- **Agent-managed tabs and session rows.** One visual grammar across dark, light and all three accents (orange, blue,
  purple) without claiming another colour: a 1px dashed hairline border, recessed surface tint and the drawn `IC.agents`
  glyph. Open tabs for Pocket Agent conversations and agent views take `.open-session.agent-tab` with a 13px `.tab-agent`
  icon (`role="img"`, keeping link `textContent` strictly the title). Conversation rows in **Chats** take
  `.session-item.agent-session` with `.session-agent` (*Agent · Name*) below the title — the sibling slot to
  `.session-project`, never an eyebrow — and omit the raw agent UUID folder basename from `.meta` and `#cproj`.

## Files: Clean up (1.154)

Pinned Operate refinement (design-studio → impeccable): variance 3, motion 2, density 6; existing tokens, no new colour.
Built by a colleague; the takeover pass kept the build and brought it onto the system. Read: an owner tidying their own
library, who must see why each file is listed before anything moves.

**Clean up** is a chip beside Select with one new 24px glyph in the one stroke weight, `sweep` (a broom; the spark stays
*Choose a skill*). Its count is in the filter chips' voice, a `--faint` tabular numeral, and the button's name says it in
full (*Clean up: 5 files look finished with, 1 of them shared*). It is a count to act on when wanted, not an alert, so it
takes no clay. The sheet is the existing sheet (the drawer on a phone, the 560px dialog on a desktop): a help line, the
`.voice-field` select *Also list files not opened in*, then one group per reason. A group's heading is a 16px/600 label
for its own checkbox (it ticks or clears the group and reads mixed when some are ticked; 44px tall), with the count and
size beside it in `--faint`, dropping flush under the name when a phone has no room, and a help line bound 2px under
it. Rows are the library's pickable rows at 15px with one 13px `--faint` line: size, age and why. The select bar sticks
to the sheet's foot: the count as status text, then **Move N to the trash** as a plain chip. It takes `--err` only when
a shared file is ticked and it reads **Unshare N and move M to the trash**, because a link that stops cannot be brought
back; that case confirms once more, by name, in the existing sheet. A shared file is never ticked for the owner. In the
library a row carries *N older versions*, *older version* or *working file* as `--faint` marks in its status line, and
**Older versions** is a filter chip in the pressed-filter clay state.

Rendered checks, on a server with its own temporary data and files folders, at 390 and 1280, light and dark: no
horizontal overflow; axe clean on the library and the sheet; the 2px clay focus ring on every checkbox. The detector
reports `heading-rhythm` on a group whose help line runs to two lines or more (it measures the heading's own help line
as space below it; the name sits 30px under the row above and 2px over its help line) and the advisory
`flat-type-hierarchy` (the app's sheet scale, Operate density). Both are waived.

## Update notices (1.154)

Two notices tell the owner about a new build, and neither may hold the screen until it is acted on.

- **Newer build on the server** (`.stale-banner`). A clay bar above the new-conversation button, the one place `--clay`
  fills a notice, because it asks for the one thing that changes the running app. It is a group of two buttons, not one:
  the sentence reloads, and **×** (`aria-label` **Not now**) removes the bar. Both are 44px targets at every pointer, and
  the focus ring is `--on-accent`, inset, since a clay ring would vanish on the clay bar. Closing remembers the build for
  as long as the window stays open; a later build asks again. No confirmation and no toast after closing: Settings → Help
  & updates → About & updates keeps the refresh.
- **Updated to Pocket Code N** is the action toast with **What's new**, plus **Close** (`.toast-x`, the `x` glyph in
  `--dim`, 44px). An action toast takes its own width up to 88vw; before, the centred box could only be half the screen
  wide and a phone broke the sentence into single words. Other action toasts (Undo) carry no Close: they leave by
  themselves in ten seconds and there is nothing to ignore.
