# Pocket for Chrome

A Chrome extension that connects one browser to your own Pocket Code. Version 0.10.0.

It does ten things:

- **Toolbar badge.** The Pocket button shows what needs you: the number of conversations waiting on you plus tasks
  that are due, a pause mark while Pocket is paused, or `!` when it cannot reach Pocket. When nothing needs you it
  shows nothing. Hover the button for the same thing in words.
- **Popup.** Click the button for the conversation that **Attach** and **Give control** go to (0.5.0): the one you
  used last, or one you choose from Pocket's six newest. At its foot, under **In Pocket**, are Pocket's counts:
  conversations waiting (hover **Waiting** for their titles) and running, tasks due, new in Inbox, each a link that
  opens that place in Pocket where Pocket is already open.
- **Attach this page.** From the popup: **Attach** puts the page in that conversation's message box, unsent, with its
  text and a screenshot while **Include the page's text and a screenshot** is ticked (the default); **Screenshot
  only** puts a picture of it there, without reading its text. You press send in Pocket.
- **Attach a screenshot (0.5.0).** Alt+Shift+S, or **Pocket → Attach screenshot** on the right-click menu: a picture
  of the tab goes into the message box of the conversation you used last, unsent, without opening the popup. With no
  conversation to attach to, it becomes a start card for a new conversation.
- **New conversation or task.** From the popup (**Or start with it: New conversation · New task**), with an optional
  note: **New conversation** opens a start card in Pocket (nothing runs until you tap Start), **New task** makes a
  task with **Add task**. On a tab that is not a web page the line reads **Without a page: New task**: a task of your
  words alone, the first line the task and the rest its details. Right-click a page, a link or selected text for
  **Pocket → New conversation with this / Add as a task**.
- **Control of a tab (0.3.0).** Give one Pocket conversation control of one tab, to read and click in it until you
  take back control: **This tab** under **Give control** in the popup, or **Give control of this tab** when Pocket's
  globe button asks. The button on that tab reads **ON** while Pocket controls it, and **ASK** when Pocket is asking
  for it. Chrome asks you to allow that one site the first time; later the click in the popup is enough, because Chrome
  remembers its answer. The extension gives the site back when you take back control, or the tab closes or goes to
  another site.
- **Control of all of Chrome (0.4.0).** Give one conversation control of every tab in your ordinary windows, with your
  logins: **All of Chrome** under **Give control** in the popup, or **Give control of all of Chrome** when Pocket
  asks. It can list tabs, switch, open new ones and go to other sites. It ends when you choose
  **Take back control** (in the popup on any tab, in Options, in Pocket, or with Alt+Shift+K), when you complete the
  conversation or pause Pocket, when Chrome restarts, and when the conversation has not used it for the time set in
  Pocket (Pocket Code 1.163.0 or later; an hour unless you change it). The button reads **ON** on every tab meanwhile, and the popup
  shows the last things the conversation did.
- **Agent browser (0.4.0).** **Agent browser** under **Give control** in the popup (or **Start an agent browser** when
  Pocket asks) opens a private (Incognito) window for one conversation: none of your logins, on your computer and
  network. **Take back control** closes it. Switch on **Allow in Incognito** for the extension once (until you do,
  **Agent browser** in the popup opens that page). Chrome shares one private session among private windows, so it will not start while you have a
  private window of your own open.
- **Pocket in Gmail (0.7.0).** In Gmail, **Add to Pocket Inbox** on a conversation, where each one stands in your
  Pocket Inbox, and **Stop showing me these**. Off until you turn it on in Options.
- **Block email trackers (0.9.0).** In Gmail, stops the hidden pictures that tell a sender you opened their email,
  and blocks tracking links. Ordinary pictures load, and the open email says what was blocked, with **Unblock this
  email** and **Pause for 10 minutes**. Off until you turn it on in Options.
- **Track emails I send (0.10.0).** In Gmail, tells you when an email you sent is opened: a notification, a note
  on the email, and **Tracked emails** in Pocket. A switch beside Send leaves one email out. Off until you turn
  it on in Pocket and in Options.

### The popup, top to bottom

Under the header the popup has these blocks, each shown only when it has something to say. It fits Chrome's 600px
popup height without scrolling.

- **What stops it working.** **Checking Pocket…**, **Not connected**, a problem reaching Pocket (signed out, no longer
  connected, not answering), or **Pocket is paused**. Connected and running, this block is empty and hidden.
- **What Pocket controls now.** **Controlling all of Chrome**, **Agent browser open** or **Controlling this tab**, each
  with the conversation's name (a link to it), since when, how many actions, and the last two things it did, and
  **Take back control** (for the agent browser it closes the window). **Take back everything** shows when Pocket
  controls more than one thing. A tab that went to another site shows as **Stopped: this tab left <site>**.
- **What a conversation is asking for.** For example "<conversation> asks to control all of Chrome", with **Give
  control of all of Chrome** (or **Start an agent browser**, **Give control of this tab**, **Attach this page**,
  **Allow** for the tab list) and **Not now**.
- **The conversation.** A dropdown that reads **For <title>**, or **Choose a conversation** when there is none. Click
  it for Pocket's six newest by title: the chosen one is ticked, one that is working is tagged **Running**, and one
  waiting on you **Waiting for you**. Choosing sends nothing. Down on the closed dropdown opens it, the arrow keys, Home
  and End move through it, and Escape or a click elsewhere closes it. It opens by itself only to say Pocket has no
  conversations, can't list them, or is too old to.
- **Give control**, for that conversation: three buttons, **This tab**, **All of Chrome** and **Agent browser**. One
  click gives control (or starts the agent browser). Point at a button, or move the keyboard to it, for what it means.
  A button that can't be given now is dashed and dimmed, and its description says why (not a web page, one of your
  blocked sites, another conversation controls it). While Allow in Incognito is off, **Agent browser** opens Chrome's
  settings. With no blocked sites yet, a line under the buttons says **No blocked sites yet: add your bank and the
  like.** with the link to Options. Give control is not offered while the conversation already controls something
  (take back control first, then give it something else) or while a conversation is asking (the ask has its own
  button). While another conversation controls something, it folds to its heading; click the heading to open it, which
  folds **Attach this page**.
- **Attach this page.** The page's title and site, **Include the page's text and a screenshot**, **Attach** and
  **Screenshot only**, and **Or start with it: New conversation · New task**. Each of those two opens a note box with
  its own button (**New conversation** or **Add task**) and **Cancel**. **New task** is left out when Tasks is off; on a
  tab that is not a web page the line reads **Without a page: New task**. Not shown on your blocked sites or on
  Pocket's own site. While a conversation is asking, it folds to its heading; click the heading to open it.
- **In Pocket.** One line of counts with **Opens Pocket**: **Waiting**, **Running**, **Tasks due** and **Inbox**, each
  a link to that place in Pocket (with one conversation waiting, **Waiting** opens it). A zero is dimmed. **Tasks due**
  and **Inbox** show only when those features are on in Pocket.

### The popup in 0.6.0

0.6.0 lays the popup out again so it fits Chrome's 600px popup height without scrolling (0.5.1 ran to about 930px).
The rows at the top ("2 waiting for you", "All quiet", the waiting conversations' titles) became the **In Pocket**
counts at the foot. The conversation is a dropdown, with no **Change** or **Choose**. **Give control** is three buttons
in place of **Give control**, **Start** and **Set up** beside each row. **Or start a new conversation or task with
it** became **Or start with it: New conversation · New task**. The **Add a task** block is gone: a task comes from
**New task**, the right-click menu, or Pocket itself. The activity list shows the last two things done, not three.
Colours, Options, the worker, permissions, the right-click menu, the shortcuts and the words of the asks are unchanged.

Every state is laid out to fit, and `test/chrome-extension-preview.test.mjs` measures each one. For a state that would
still run taller (a two-line refusal under an open note box, **Attach this page** opened by hand while a conversation
asks), the popup measures itself and what matters least there gives way, in this order: the line about blocked sites,
the **In Pocket** counts, the list of what the conversation in control last did. They come back when there is room.

### Pocket in Gmail (0.7.0; statuses and Stop showing me these in 0.8.0, Pocket Code 1.166.0)

Off until you turn it on in Options (**Gmail → Pocket in Gmail → Turn on**), which asks Chrome for
`https://mail.google.com/*`. Then `gmail.js` runs in Gmail's top frame and adds:

- **where a conversation stands in your Pocket Inbox** (0.8.0; 0.8.1 draws it on the subject line that shows, not in
  the copy of the row Gmail keeps out of sight for screen readers): a coloured word, first on its subject line in the list
  and straight after the subject of an open conversation. **New** (not read in Pocket yet), **In Pocket**, **Working**
  (a Pocket conversation was started on it), **Done** (finished in Pocket), and **Adding** while it is on its way.
  Press it to open that entry in Pocket. A conversation that is not in your Pocket Inbox shows nothing;
- on the row you point at, at the right-hand end of Gmail's own row buttons: **Stop showing me these** and, last,
  **Add to Pocket Inbox** (the `>_` mark). A row that is in your Pocket Inbox has no Add button, since its status is
  there instead; one you finished can be added again;
- in an open conversation, the same two after Gmail's labels on the subject line;
- **Alt+Shift+M**: add the ticked rows (up to 20), else the open conversation, else the row you are pointing at.

**Add to Pocket Inbox** asks your Pocket to put that conversation on your Inbox. Inbox Watch gives it the Pocket Inbox
label and judges it at a check it runs right away, as it does when you add the label by hand. A notice at the bottom of
Gmail says what happened (**Adding to your Pocket Inbox…**, **Already in your Pocket Inbox.**, or the reason it was
refused), with **Open Pocket**.

**Stop showing me these** (0.8.0) lists the people who sent mail in that conversation (up to three, never yourself)
and waits for you to choose one. Inbox Watch then makes an ordinary Gmail filter for that address: its mail skips the
inbox, is marked read and goes under the label **Pocket Filtered**, and what is in your inbox from them now moves
there too (a conversation you starred, or one in your Pocket Inbox, stays where it is). The notice says when it is done
and how many moved. The
button shows only when your watcher can make filters (the Gmail API with the `gmail.settings.basic` scope). To undo
it, delete the filter in Gmail's **Settings → Filters and blocked addresses**.

The statuses come from your Pocket, asked for with the mailbox address every minute while the Gmail tab is in view
(every few seconds for a short while after you press something). The script reads the conversation's id from Gmail's
page and the mailbox address from the tab's title, and, only when you press **Stop showing me these**, the addresses
of that conversation's senders. It reads no subject and no text of any email. It draws its own elements in closed
shadow roots and leaves Gmail's controls alone. Gmail's page is recognised by things Gmail has kept for years: rows
that carry `data-legacy-thread-id`, row buttons in a `role="toolbar"`, senders that carry an `email` attribute, and
the open conversation's subject as an `h2` with the row's attribute. When the row's toolbar has no room, or is not
there, the buttons are drawn over the row beside it instead. If Gmail changes these, the status or the buttons stop
appearing and nothing else breaks.

### Block email trackers (0.9.0, Pocket Code 1.167.0)

Off until you turn it on in Options (**Gmail → Block email trackers → Turn on**), which asks Chrome for
`https://mail.google.com/*` unless Pocket in Gmail already has it. It stops the hidden pictures some senders put in an
email to learn that you opened it, and when, and it blocks tracking links.

How it works. Gmail does not load an email's pictures from the sender: it loads them from Google's image proxy, at an
address that carries the sender's own address after a `#`
(`https://ci3.googleusercontent.com/meips/…#https://sender.example/picture.png`). Google asks the sender for the
picture when Chrome asks Google. So:

1. `gmail-trackers.js` and `gmail-block.js` run in Gmail's top frame from the start of the page. The script tells the
   worker it is running.
2. From then on, Chrome is told not to ask Google's proxy for any of an email's pictures **in that tab** (two session
   rules of `declarativeNetRequest`, for images asked for by `mail.google.com` only). A Gmail tab whose script is not
   running is in no rule, so its pictures load as they always did.
3. The script looks at each picture's address and size. An ordinary one is let through with a rule for that one
   address, and Chrome asks for it. A tracker stays stopped: it is never asked for, so the sender is told nothing.

What stays stopped:

- a picture from a known open tracker, by its own address (the list in `gmail-trackers.js`: Mailchimp, SendGrid,
  HubSpot, Mailgun, Amazon SES, Salesforce, Klaviyo, Mailtrack, cloudHQ, Yesware, Streak and about forty more), at
  any size, and also when it is a background;
- a picture the email itself sizes at nothing or about a pixel, or makes invisible.

A picture in a part of the email that is folded away or hidden is held until that part is shown, then judged the same
way. A shared spacer picture (`spacer.gif`, the same address for everyone) is stopped too, and not counted.

Tracking links. A tracking link tells the sender what you clicked. `linkOf()` in `gmail-trackers.js` knows two kinds:

- a link that goes to a known click tracker first, which notes the click and sends the browser on (Mailchimp,
  SendGrid, HubSpot, Mailgun, Amazon SES, Salesforce, Klaviyo, Substack, Mailtrack, cloudHQ and about twenty more);
- a link that leads where it says but has tracking tags added (`utm_source`, `mc_eid`, `_hsenc`, `mkt_tok`, `fbclid`,
  `gclid` and the like), which tell the page you land on which email, and often which person, the click came from.

Nothing happens to a link until you click it. On a click (the left or the middle button, or Enter):

- when the link itself shows where it leads (the destination is written inside a tracker's link, or the link only
  has tags), a new tab opens at that address, without the tracker and without the tags;
- when it hides where it leads, the click is stopped and a small box at the link says which tracker it is, with one
  button, **Unblock and open**. That link then works as it was sent until Gmail's page is next loaded. Esc, or a
  click elsewhere, leaves it blocked.

A link that tracks nothing is left to Gmail and Chrome.

In an open conversation a small note sits after the subject (after the Pocket status, when there is one):
**3 trackers, 12 links blocked**. Since 0.9.1 it is there when nothing was blocked too, reading **No trackers
found**, so that no note is never the answer; it says so only once the conversation has been on the page for a
moment (0.7 seconds), because Gmail draws a conversation in pieces, and it changes to a count if a tracker arrives
after that. It reads **No trackers blocked** instead when a picture that loaded turned out to be a single pixel.
Press it for what was stopped, how many pictures loaded and which kinds of tracking links the email has, and for:

- **Unblock this email**: asks for what was stopped in this conversation, and lets its links work as they were
  sent (for a link that has to carry your details through). It holds until Gmail's page is next loaded; the note
  reads **Trackers unblocked** meanwhile.
- **Pause for 10 minutes**: every picture loads as it comes and every link works as it was sent, in all your Gmail
  tabs. Blocking comes back by itself; **Turn blocking back on** in the same box ends the pause sooner. Options
  shows **Paused until …** meanwhile.

It never changes an email: no picture is removed, moved or rewritten, and no link is rewritten. A picture that was
let through is asked for again at the address it already had. A blocked click is stopped before Gmail or Chrome
acts on it, and the new tab is opened from a link of the extension's own that is never put on the page (no opener,
no referrer). If anything is not as the script expects, it tells the worker first (the tab leaves the rules), then
stops; the held pictures load and links work as they were sent. The rules live in Chrome's session only: closing
Chrome clears them, and an update of the extension clears them until the new scripts are running.

Limits. It works in Gmail in Chrome with the extension on, not in Gmail's phone app or another mail program. A tracker
that looks like an ordinary picture (full size, not on the list) loads; one the email gives no size for loads once,
and the box then says that one of the loaded pictures turned out to be a single pixel. A tracking link from a
service that is not on the list works as it was sent, and so does any link opened from the right-click menu
(**Open link in new tab**, **Copy link address**). A link opened without its tracker does not pass through Google's
own redirect for links in Gmail either; Chrome's Safe Browsing still checks the page. An email Gmail draws in the
first moment after a brand-new Gmail tab opens, before the script has said it is running, loads everything; a reload,
a later email, and Gmail's own pop-out and print windows are covered. Google's proxy keeps a copy of a picture it has
fetched, so a tracker loaded once may not reach the sender again; that is Google's doing, not this.

### Track emails I send (0.10.0, Pocket Code 1.171.0)

Off until it is on in two places: **Settings → Features → Connected browsers → Track emails I send** in Pocket, and
**Gmail → Track emails I send → Turn on** in Options, which asks Chrome for Gmail's site and for permission to show
notifications. Options shows **On**, **Off in Pocket** or **Off**. It turns itself off while Gmail is on your blocked
sites.

How it works:

1. `gmail-track.js` runs in Gmail's top frame once the page is idle. In each compose window and reply box it draws a
   round eye button after Send's group; the button is on for every new email and switches the picture off for one.
2. When you send (pointer up on Send, or Ctrl/Cmd+Enter) with the button on, the script makes a token of 22 random
   characters, puts a 1×1 picture addressed `<base>/o/<token>.gif` at the end of your text, before any quoted mail,
   and tells the worker the token, subject, recipients and conversation id. It never reads the body. The picture goes
   in on pointer up, not down, because a change to the page between the two can make Chrome drop the click.
3. The worker tells Pocket (`POST /api/bridge/track`). If that fails it keeps the entry in a queue (50 at most, three
   days each) and tries again, in order. Gmail's **Undo** tells Pocket the email was not sent after all.
4. Pocket counts an open when the picture is fetched. The worker learns of it through the long poll it already holds
   (the answer's `track` number), reads the new opens and shows a notification: who, the subject, and **First open**
   or **Opened N times**. The same email notifies at most once in ten minutes. A click opens the conversation in
   Gmail, or a search of Sent when Pocket does not know the conversation.
5. In an open conversation the script draws one note after the subject: **Opened once · last 2:14 PM**, **Opened N
   times · last …** (in clay) or **Not opened yet**.

Not counting you. One dynamic rule (id 4900, the only one the extension makes) blocks picture requests to
`<base>/o/` that Gmail's own page starts. Through Google's picture proxy your Chrome could still load it, so the
script reports your own pictures it sees in an open conversation and Pocket leaves those opens out. With **Block
email trackers** on as well, your own picture is held like any tracker and not listed as one. Your phone and other
computers are covered on the server: Pocket's mail watcher replaces your Sent copy with one without the picture.

Limits. An email scheduled with **Send later**, or sent from a phone or another mail program, is not tracked. If
Gmail changes how its compose window is built, the button does not appear and emails go out as usual. Recipients may
come back empty for a reply whose header is folded; the notification then says **Someone opened your email**.

### Options

**Pocket Code** (connecting), **Under Pocket’s control now** (each thing Pocket controls in this browser, with **Take
back control**, and **Take back everything**), **What Chrome lets Pocket do** (one row each, with its current state and
a button: **List my open tabs**, **Reach all sites**, **Use private windows**, **Shortcut to take back control**,
**Shortcut to attach a screenshot**), **Gmail** (0.7.0: **Pocket in Gmail** and the shortcut to add to your Pocket Inbox; 0.9.0: **Block email trackers**; 0.10.0: **Track emails I send**), **Sites with limits** (**Blocked sites** and **View-only sites**) and **What it
keeps and sends**.

### Where a start card opens

A start card (and every link in the popup) opens where Pocket already is. If you use Pocket as an installed app,
its window is used first; otherwise the Pocket tab you used last. The tab is taken to the card by a change of its
`#/…` address, so Pocket is not reloaded, and its window comes forward. Only when no Pocket tab is open does a new
tab open, beside the page it came from. Ctrl-click or middle-click on a popup link still opens a new tab.

### What is read from a page, and when

Nothing is read until you press **Attach**, **Screenshot only**, **New conversation** or **Add task** in the popup, pick a
**Pocket** item on the right-click menu or press the screenshot shortcut, and only from that tab. That click (or key)
is what lets the extension into the tab (`activeTab`); the permission lapses when you leave the page.

With **Include the page's text and a screenshot** ticked:

- **Text:** what the page shows (`document.body.innerText`), blank lines run together, up to 200,000 characters
  (Pocket is told when the page had more). A form field's value is never read: `innerText` leaves out what is typed in
  an input or text box, and the extension does not look. Text in a rich-text editor (an editable area such as an email
  draft or a notes page) is part of the page, so it is read like the rest. Only the top page, not frames inside it.
- **Screenshot:** the visible part of the tab as a JPEG, shrunk until it is at most about 900 KB as text: 1600 px
  wide at quality 0.7, then 0.5, then 1280 px at 0.5, then 1024 px at 0.4. Never enlarged. If none of those fits, no
  screenshot goes.
- If Pocket answers that the whole page is too big (413), it goes again once without the screenshot.

Unticked, only the title and address go (and, from the right-click menu, the text you selected), as in 0.1.0. The
setting is kept in this browser (`chrome.storage.local`) and the right-click menu's **New conversation with this** and
**Add as a task** follow it too. **Screenshot only**, **Attach screenshot** and the shortcut always take the picture
and never read the text. A right-click on a **link** always sends just that link's address: the page behind the link is
not the one you are on. From 0.5.0 the right-click menu refuses a page on your blocked sites or on Pocket's own site
(a link is still sent by its address, and by nothing else from that page). If Chrome cannot give the extension your
blocked sites, it treats every site as blocked until it can.

Some pages cannot be read: Chrome's own pages, the Chrome Web Store, the PDF viewer. The page still goes, and the
result says what was left out: "This page can't be read, so only its address went.", "It went without a screenshot."
or "It went without the page's text." In the popup that is the result line (for a task, or an attach to a conversation
no Pocket tab shows); when Pocket comes forward and the popup closes (a new conversation, or an attach to a
conversation a Pocket tab shows), the badge flashes it in its hover title for 30 seconds, as it does for the right-click
menu and the shortcut.

### The conversation Attach and Give control go to (0.5.0)

It is the one used last: the conversation a Pocket tab here shows (`#/chat/<id>`, the tab used last if several), or the
one chosen in the popup, attached to or given control of from it, or attached to with the shortcut, whichever is newer.
The choice is kept in `chrome.storage.session`, for this Chrome session only and never synced; opening another
conversation in a Pocket tab drops it. The popup asks Pocket for that conversation's title and shows **For <title>**.
With none, or one Pocket no longer has, it asks Pocket for its six newest conversations (`GET
/api/bridge/conversations`: ids, titles up to 120 characters, and whether each is running) and lists them in the
dropdown; choosing one sends nothing.

**Attach** captures the page as above (the same checkbox) and Pocket saves it as files that appear as attachment chips
in that conversation's message box within a few seconds. When a Pocket tab here shows the conversation, it comes
forward as it is (its address is not changed); otherwise the popup stays and says "Attached to <title>. It is in the
message box, unsent." with **Open it**. The token cannot send a message or start a reply: you press send in Pocket.

### A new conversation (0.5.1, Pocket Code 1.143.0)

Pocket's New conversation box can ask for a page or for control before the conversation exists. The request then names
**A new conversation** and carries `held`. The popup says "A new conversation asks to control this tab" with "Control
starts when you send the first message of that conversation in Pocket." After you allow it, the block reads **This
tab, waiting** (or **All of Chrome, waiting**, **Agent browser, waiting**), its mark is not lit, and the badge's hover
text says the same. Nothing can use it until then: Pocket files it under a key no conversation has.

When the first message is sent, Pocket sends `bound` with the conversation's id. The worker rewrites its record (and
an ask still open, and the conversation the popup is "for" when that was the key), and the popup then names the
conversation. The link on **A new conversation** opens `#/chat/<key>` in Pocket, which goes to the box that holds the
key or to the conversation it became. Pocket takes waiting control back after an hour without a message (the owner
can choose 15 minutes, 4 hours or no limit in Pocket's Settings), and when the
box is started over.

If `bound` does not arrive or cannot be saved (Chrome's storage refused, the message queue overflowed, the allow was
clicked after the message was already sent), the worker still finds out: each poll answer carries `held`, the ids of
this browser's attaches that still wait. A record marked waiting that is not in that list is looked up with
`GET /api/bridge/tab/<id>` and rewritten to name its conversation. A Pocket Code that sends no `held` list changes
nothing.

0.5.0 ignores `held` and `bound`, so with Pocket Code 1.143.0 it shows such control as already **Controlling** for "A
new conversation". Pocket still lets nothing use it until the message is sent.

It has no New Tab page, no bookmarks and no AI of its own. Open-tab search and tab stashes are the Ultra Bookmarks
extension's job, which has no Pocket code.

## Install (unpacked)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked** and choose this `chrome-extension` folder.
3. Pin the extension so the badge is visible.

The `tools/` folder is for development only; leave it out of any packaged copy (`zip -r pocket-for-chrome.zip .
-x 'tools/*'` from inside this folder). Chrome 116 or later.

## Updating an unpacked install

Open **Settings → Help & updates → Updates** in Pocket on the connected computer and follow **Show the steps**: find the folder under **Details → Source → Loaded from**, choose it in Pocket (or copy the ZIP's files into it), then click the round reload arrow in `chrome://extensions`. [Step-by-step directions](../docs/manual/browser-bridge.md#update-the-chrome-extension).

## Connecting

1. In Pocket Code: **Settings → Features → Connected browsers**. Turn it on, name the browser under **Connect a
   browser** and press **Connect**. Pocket shows a token starting `pbt_` once.
2. In the extension's **Options** (the gear in the popup, or right-click the button → Options): enter your Pocket
   address and paste the token, then **Connect**.
3. Chrome asks to let the extension reach that one address. Allow it. The extension then checks the token against
   Pocket and keeps the connection only if Pocket accepts it.

**Check the connection** re-reads Pocket. **Disconnect** forgets the address and token and gives back the site
permission. To stop the token working at all, disconnect the browser in Pocket's Connected browsers list too; after
that the extension is refused at once and says so.

If Pocket sits behind a sign-in page (Cloudflare Access, for example), sign in to it in this browser first. A
redirect to a sign-in page shows as "Sign in to Pocket".

## Permissions, and why

| Permission | Why |
|---|---|
| `storage` | Keeps the connection (`chrome.storage.local`), and the last status read and the conversation you chose (`chrome.storage.session`). |
| `alarms` | Re-reads Pocket's status about once a minute while connected, so the badge stays current after Chrome puts the worker to sleep. No alarm while not connected. |
| `contextMenus` | The right-click **Pocket** menu, shown only while connected. |
| `activeTab` | Lets the extension into the one tab you clicked the toolbar button or a menu item on, or pressed the screenshot shortcut in: its title and address, and (with Include ticked) its text and a screenshot. Nothing about the page is read until you click. |
| `scripting` | Reads the page's visible text. It works only in a tab `activeTab` has opened to it; on its own it reaches no site. Added in 0.2.0; it adds no install or update warning. |
| Optional `tabs` (0.3.0) | Only when you allow Pocket to list your tabs (**Allow** in the **List my open tabs** row of Options, or when Pocket's globe button asks). Chrome calls it "Read your browsing history". The list's titles and sites go to Pocket only while its Chrome sheet shows the list. |
| Optional host: the site of a tab under control (0.3.0) | Asked for when you give control of a tab (**This tab** under **Give control**, or **Give control of this tab**) or choose **Attach this page** when Pocket asks, for that site only (`https://<host>/*`). Given back when you take back control, the tab closes or goes to another site, or Chrome restarts. It lets the extension read the page's visible text and click and type in it when the conversation asks. |
| Optional host: all sites, `<all_urls>` (0.4.0) | Asked for the first time you give control of all of Chrome or start an agent browser (or choose **Allow** in the **Reach all sites** row of Options). Chrome words it "Read and change all your data on all websites". **It stays once given**, also between sessions: Chrome removes every site a removed pattern covers, so giving it back would also take away the permission for your Pocket's own site. While Pocket controls nothing the extension uses it for nothing; a command runs only inside something you gave control of with a click, and never on your blocked sites. Remove it in Options with **Turn off** in the **Reach all sites** row; your Pocket stays connected (**Reconnect** shows if Chrome did not give its site back), and Chrome gives all sites back without asking the next time you start either mode. |
| Allow in Incognito (0.4.0) | A switch in Chrome's settings for the extension, not a manifest permission (Options shows it as **Use private windows**, with a button to Chrome's page). Needed only for the agent browser, which is a private window. Your own private windows are never listed or used. |
| Optional host: Gmail, `https://mail.google.com/*` (0.7.0) | Asked for when you turn on **Pocket in Gmail** in Options. Chrome words it "Read and change your data on mail.google.com". The script reads a conversation's id and your mailbox address there and, when you press **Stop showing me these** (0.8.0), the addresses of that conversation's senders. It reads no subject and no text of an email. Given back when you turn it off. |
| `declarativeNetRequest` (0.9.0) | Lets the extension tell Chrome not to ask for a picture. Chrome words it "Block content on any page", and does not allow it to be optional. The extension makes rules only while **Block email trackers** is on, only for Gmail tabs whose script is running, only for images asked for by `mail.google.com` from Google's image proxy, and only for Chrome's current session. It ships no rule. It cannot read a page or see a request with it (that would be `declarativeNetRequestFeedback` or `webRequest`, which it does not ask for). |
| Optional: `notifications` (0.10.0) | Asked for when you turn on **Track emails I send** in Options, in the same click as Gmail's site. Used only to say that an email you sent was opened. Without it everything else about tracking still works. |
| `commands` (0.4.0) | Keyboard shortcuts. Alt+Shift+M by default (0.7.0): in Gmail, add the conversation to your Pocket Inbox. Alt+Shift+K by default: take back control of everything. Alt+Shift+S by default (0.5.0): attach a screenshot of this tab to the conversation used last. The **Shortcut to take back control** and **Shortcut to attach a screenshot** rows of Options show the keys Chrome set, or **Not set** when Chrome kept them for something else; **Change** there opens `chrome://extensions/shortcuts` to pick others. No permission warning. (0.4.0 asked for Alt+Shift+P, which Chrome on Windows and Linux uses to start a tab group and never hands to an extension.) |
| Optional host: your Pocket's address only | Asked for when you press Connect, for that one origin (`https://*/*`, `http://localhost/*` and `http://127.0.0.1/*` are the patterns it may ask within). Removed on Disconnect, and when a Connect does not go through. It is also what lets the extension see which of your tabs are Pocket's (and which conversation one shows), so a start card can open there and the popup knows the conversation; no other tab's address is visible to it. |

It does not ask for `history`, `bookmarks` or `debugger`, nor for `tabs` or any site at install. The popup does not read text you
have selected; to use a selection, right-click it and choose **Pocket**, which gets the selected text from Chrome's
menu event.

## The toolbar badge

Worked out in `lib/badge.js` (`badgeFor`), first match wins:

| State | Badge | Hover title |
|---|---|---|
| Just attached or sent from the right-click menu or the screenshot shortcut, or from the popup when part of the page did not go (30 seconds, while connected) | `✓` green, or `!` red if it was refused | "Added to your Pocket tasks" ("Already in your Pocket tasks" when it went to an open task), "Start card opened in Pocket", "Attached to <conversation> in Pocket" (with what was left out, if anything), or "Not attached: …" / "Not added to Pocket: …" |
| Not connected | nothing | "Pocket for Chrome: not connected. Click to connect." |
| Connected, not read yet | nothing | "Pocket: checking…" |
| Pocket could not be read (signed out, disconnected in Pocket, Connected browsers off, not answering, permission gone) | `!` red | "Pocket: " and the reason |
| Pocket is paused | `\|\|` grey | "Pocket is paused" and the counts |
| Conversations waiting on you + tasks due > 0 | that number (`99+` from 100) amber | "Pocket: 2 waiting for you, 3 tasks due", for example |
| Otherwise | nothing | "Pocket: 2 running", or "Pocket: all quiet" |

Running conversations and new Inbox items appear in the title and the popup, not the number: they don't need you.

## Privacy

- The token and address live in `chrome.storage.local` on this computer only, never in `chrome.storage.sync`. The
  status copy kept in session storage never holds the token. The conversation you chose in the popup (its id and
  title) is kept in session storage for this Chrome session only.
- The extension talks to your Pocket and nothing else: no other server, analytics, remote code or updater.
- Page details (title, address, the selected text you right-clicked, and with Include ticked the page's visible text
  and a screenshot) are read and sent only when you press **Attach**, **Screenshot only**, **New conversation** or
  **Add task**, pick a **Pocket** menu item, or press the screenshot shortcut. The status check sends nothing about your
  browsing. Opening the popup looks at your Pocket tabs only (to find the conversation open there), and reads the
  titles of your six newest conversations from Pocket when there is no conversation to name.
- Pocket labels anything attached or sent this way as information from a web page, not instructions, before an agent
  sees it.
- With **Add to Pocket Inbox in Gmail** on, the id of a conversation and your mailbox address go to your Pocket when
  you press the button or its shortcut, and at no other time. The extension reads nothing else in Gmail. Your inbox
  watcher reads the email, with the access you already gave it.
- With **Block email trackers** on (0.9.0), the extension reads the addresses and sizes of an email's pictures, and
  the addresses of its links, on Gmail's page, in your browser. Nothing about them goes to your Pocket or to any
  server, and nothing is kept after Chrome closes.
- With **Track emails I send** on (0.10.0), for an email you send with the switch beside Send on, your Pocket is
  told its subject, who it is to and the conversation's id, never its text or attachments. The extension keeps a
  short queue of what it could not tell Pocket yet, for at most three days. With the switch off, nothing about
  that email goes anywhere.
- A screenshot shows whatever is on screen in that tab. Untick Include before attaching a page with something private
  on it; **Screenshot only**, **Attach screenshot** and the shortcut always take the picture.
- A tab under a conversation's control (0.3.0): the extension reads its visible text and clicks or types in it only
  when the conversation asks, and only until you take back control. It never reads what is typed in a field and never
  types into a password field. Pocket's own site, its sign-in page and your blocked sites (Options, kept on this
  computer only) are never used. Chrome takes a screenshot of that tab only right after you click the Pocket button on
  it.
- All of Chrome and the agent browser (0.4.0): the same rules, across every tab in your ordinary windows or in the
  agent browser's window. Tab titles and addresses go to Pocket only when the conversation lists the tabs, and tabs on
  your blocked sites are left out. A page on one of your view-only sites is read and never clicked or typed in. Your
  own private windows are never used. Pocket keeps a list of what was done (the action and the site, never page text)
  for you to read. The all-sites permission stays between sessions; see Permissions.

## Limits

| What | Limit |
|---|---|
| Page text | 200,000 characters (cut, and marked as cut) |
| Screenshot | about 900 KB as a data URL after shrinking (Pocket takes up to 1.4 MB); none if it will not fit |
| A whole page | under 2 MB (Pocket's limit); a 413 goes again once without the screenshot |
| Time | 30 seconds for a page that carries text or a screenshot, 8 seconds otherwise and for the status |
| Attaches, start cards and tasks | Pocket's own limit per browser (30 in ten minutes, all together, at the time of writing) |
| Page text read in a tab under control | 60,000 characters and 400 controls per read |

## Developing and testing

From the repository root:

```sh
POCKET_SKILLS=0 node --test test/chrome-extension.test.mjs   # unit tests: lib/, the badge rules, the manifest
node --test test/chrome-extension-page.test.mjs              # read, click and type in a tab under control, in real Chromium
node --test test/chrome-gmail-preview.test.mjs               # the Gmail button on a stand-in for Gmail, in real Chromium
node --test test/chrome-gmail-block.test.mjs                 # Block email trackers: the real extension in real Chromium, on local
                                                              # stand-ins for Gmail and Google's image proxy (nothing leaves this machine)
node --test test/chrome-gmail-track.test.mjs                 # Track emails I send: the real extension in real Chromium against the
                                                              # real server and local stand-ins for Gmail and Google's proxy
node chrome-extension/tools/e2e.mjs                           # real Chromium against a throwaway Pocket
node chrome-extension/tools/e2e-wide.mjs                      # all of Chrome and the agent browser, the same way
node chrome-extension/tools/preview/serve.mjs 47952           # the pages with a stand-in chrome.*, for design work
                                                              # /__gmail there is the stand-in for Gmail (?view=open, ?answer=...)
                                                              # ?view=open&mail=newsletter&block=on draws a made-up newsletter with
                                                              # trackers. Its pictures point at Google's real proxy host with made-up
                                                              # names: open it only in a browser started with
                                                              # --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"
node chrome-extension/tools/preview/shots.mjs <out dir>       # every popup and Options state, light and dark, at 2x
python3 chrome-extension/tools/icons.py                       # icons/ from public/icon-512.png
```

The end-to-end test starts this checkout's `server.mjs` on a free port with an empty data folder, connects a browser
through the Options page, and checks: not connected, the real status in the popup and the badge (including a due task
giving `1`), a page made a task (with a note and without) and a start card (labelled as information, no conversation started, no
agent run), that the page carried its text and a screenshot (Pocket's `carried`), that a second start card opens in
the Pocket tab already open, Attach to a conversation shown in that tab, the browser disconnected in Pocket (refused,
popup and badge say so), storage contents, and Disconnect. Chrome cannot grant a site permission without a click, so
the test loads a copy of the extension whose manifest already holds `http://127.0.0.1/*`. It needs Chromium
(`CHROMIUM=<path>`, default the Playwright download in `~/.cache/ms-playwright`). It is not part of `npm test` or CI.
It does not cover an installed-app (PWA) window.

The preview's query parameters pick the state to show, for example `?pocket=attention|quiet|paused|signin|unpaired|unreachable`,
`?page=none`, `?tasks=off`, `?chat=open|long|url`, `?chosen=1`, `?pick=empty|fail`, `?include=off`, `?read=none`,
`?attach=fail`, `?slow=1|read`, `?lent=tab|chrome|agent` and `?site=blocked|look`; `tools/preview/chrome-stub.js`
lists them all.

## Code layout

| File | What it is |
|---|---|
| `manifest.json` | MV3 manifest. |
| `background.js` | Service worker: badge (and per-tab ASK/ON), refresh alarm, right-click menu, the screenshot shortcut, the long poll to Pocket, Pocket's asks, and the commands a conversation runs in what it controls. |
| `lib/tabs.js` | Control of tabs: sites and permission patterns, blocked sites and view-only sites, the tab list, and the read, click and type functions that run in the page. |
| `lib/pocket.js` | The connection, calls to Pocket (`call()`), the status read and its session copy, attaching and sending, the conversation Attach and Give control go to (`targetConversation`, `recentConversations`), finding Pocket's tabs (`openInPocket`, `openConversation`). |
| `gmail.js` | Pocket in Gmail (0.7.0; statuses and Stop showing me these in 0.8.0): a content script Chrome runs in `mail.google.com` only after you turn it on. A classic script with no imports. |
| `lib/gmail.js` | What the worker and Options share for it: the site pattern, cleaning the ids and the address, recognising Gmail's page as a sender, and the words of the notice. Since 0.9.0 also the blocker's rules: the two stop rules, the rule that lets one picture through, and which addresses a page may ask to let through. |
| `gmail-trackers.js` | Block email trackers (0.9.0): what counts as a tracker. Reads Google's proxy address for the sender's own, holds the lists of known open trackers and click trackers, judges a picture by address and size, and says what a link is and where it really leads. No page and no `chrome.*` in it. A classic script. |
| `gmail-block.js` | Block email trackers (0.9.0): the content script Chrome runs in `mail.google.com` after you turn it on. Looks at each of an email's pictures, asks the worker to let the ordinary ones through, blocks a click on a tracking link, and draws the note and its boxes. A classic script with no imports. |
| `gmail-track.js` | Track emails I send (0.10.0): the content script Chrome runs in `mail.google.com` after you turn it on. Draws the switch beside Send, adds the picture as the email is sent, tells the worker the subject and recipients, reports your own pictures it sees in an open conversation, and draws the note after the subject. |
| `lib/capture.js` | Reading a page: its visible text, the screenshot and its size ladder, and the words for what was left out. |
| `lib/badge.js` | Badge and hover-title rules, and painting them. |
| `lib/dom.js` | Small element and icon helpers. |
| `popup.html`, `popup.js` | The toolbar popup: status, what Pocket controls, what is asked for, the conversation, Give control, Attach this page, Pocket's counts. |
| `options.html`, `options.js` | Connecting, what Pocket controls now, what Chrome lets the extension do (the tab list, all sites, private windows, the two shortcuts), blocked sites and view-only sites. |
| `pocket.css` | Pocket Code's colours, type and shapes, light and dark from the system setting. |

## Later

Not built. The plan is in `docs/plans/browser-bridge.md`.

- **Real mouse and keyboard input, file uploads, full-page screenshots.** They need Chrome's `debugger` permission,
  which shows a banner on every tab and is a larger grant than this extension asks for.
- **An agent browser started from Pocket with no click in Chrome.**
- **A separate Chrome profile as the agent browser**, if a private window proves too limited.
