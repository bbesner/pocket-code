# Pocket Voice Bridge

Connect Claude or ChatGPT to your own Pocket Code instance, then use the same
account on your phone. Ask what is running or waiting, start work with a model
and reasoning effort you choose, or send a follow-up. If you use MemStem, you
can look up prior work and explicitly save summaries to your own vault.

This is an optional companion service for one owner. Start read-only, then
enable Pocket actions and MemStem saves separately for each connected app.
Every new Pocket turn started by the bridge uses **Review actions**. Existing
Pocket notifications tell you when a session needs input. You can ask the
voice app for status and relay your answer to an exact pending question.

## 1. Prepare one host

Use the Linux host running Pocket Code **1.157.7 or newer**, with systemd,
Python 3.12 (including venv), Node.js 22 available at `/usr/bin/node`, and
a dedicated HTTPS hostname you manage. Put the bridge and the existing Pocket
listener on the same host. If using MemStem, check the local daemon and its
vault path first. Use the actual Pocket loopback port and the data directory
that contains its `cli-token`. On a default install the port is 3610 and the
data directory is the Pocket checkout.

Clone Pocket Code into a separate, root-owned permanent checkout and pin it
to the reviewed bridge commit from the PR or release you are installing.
These commands assume a fresh install. Set `bridge_revision` to that full Git
commit before running them.

```sh
sudo install -d -m 0755 /opt/pocket-voice-bridge
sudo git clone https://github.com/bbesner/pocket-code.git /opt/pocket-voice-bridge/source
sudo git -C /opt/pocket-voice-bridge/source checkout --detach "$bridge_revision"
cd /opt/pocket-voice-bridge/source/integrations/voice-bridge
sudo python3.12 -m venv /opt/pocket-voice-bridge/venv
sudo /opt/pocket-voice-bridge/venv/bin/pip install -r requirements.txt
sudo groupadd --system pocket-voice-bridge  # once on this host; shared group, not a user
sudo install -d -m 0700 /etc/pocket-voice-bridge
sudo install -m 0600 deploy/bridge.env.example /etc/pocket-voice-bridge/bridge.env
sudo install -m 0644 deploy/*.service deploy/*.socket /etc/systemd/system/
```

Edit `/etc/pocket-voice-bridge/bridge.env` with your HTTPS bridge origin and
exact Google sign-in address. Set both Pocket loopback URLs to the actual
Pocket port, and set the public Pocket origin for returned conversation links.
To enable MemStem search, set `VOICE_MEMSTEM_ORIGIN` to its local HTTP origin.
Leave the write lists empty.

Create a status worker drop-in using
`sudo systemctl edit pocket-voice-bridge-status@.service` and enter the
following. Replace the path with the **live Pocket data directory**, then save.

```ini
[Service]
LoadCredential=cli-token:/absolute/pocket-data/cli-token
```

The worker accepts fixed, read-only status requests over a permission-restricted
local socket. It returns bounded excerpts and uses Pocket's secret detector.
The internet-facing bridge runs under a separate service identity and only
talks to this worker through its socket. If your system Node.js binary is
elsewhere, override the worker’s `ExecStart` to use the absolute binary path.

## 2. Configure Google sign-in and HTTPS

1. In Google Cloud, create an OAuth **Web application** client for this
   install. Add `https://YOUR-BRIDGE-HOST/auth/callback` as its authorized
   redirect URI. Configure the consent audience for your Google account.
   When using Google's External **Testing** mode, add your account as a test
   user and expect to reconnect when Google's test grant expires.
2. Download the client JSON and transfer it to the host using a private file
   transfer. Import it from a restricted local path:
   `sudo python3.12 deploy/credentials.py google /absolute/path/to/client.json`.
   The helper only saves the two fields the bridge needs, with mode 0600. Use
   the service credential file for the deployment and remove the extra
   downloaded copies after import.
3. Route the dedicated HTTPS hostname to `http://127.0.0.1:3976`. Use your
   existing TLS reverse proxy or tunnel. Forward the **whole hostname**,
   preserving the public host and scheme, because the bridge serves sign-in
   and OAuth discovery alongside `/mcp`. Keep ports 3976, Pocket and MemStem
   on loopback. Leave the bridge hostname reachable by the vendors’ cloud
   servers; the bridge handles OAuth. Keep any existing access policy on the
   Pocket hostname in place.
4. Run `sudo systemctl daemon-reload` and
   `sudo systemctl enable --now pocket-voice-bridge-status.socket pocket-voice-bridge.service`.
   Check both units with `systemctl is-active`. Fetch
   `https://YOUR-BRIDGE-HOST/.well-known/oauth-protected-resource/mcp` and
   confirm it advertises your HTTPS `/mcp` URL. An unauthenticated MCP request
   should receive HTTP 401. You can test read-only while Pocket keeps running.

For dated MemStem recaps, also add `VOICE_ACTIVITY_SOCKET` as shown in the
environment example. Create `/etc/pocket-voice-bridge/activity.env` with
`VOICE_MEMSTEM_INDEX=/var/lib/pocket-voice-index/index.db` and
`VOICE_MEMSTEM_TIMEZONE` set to your IANA zone. Use
`sudo systemctl edit pocket-voice-bridge-activity@.service` and bind-mount the
read-only index directory, including any SQLite WAL files:

```ini
[Service]
DynamicUser=no
User=YOUR_MEMSTEM_OWNER
BindReadOnlyPaths=/absolute/memstem-vault/_meta:/var/lib/pocket-voice-index
```

Enable `pocket-voice-bridge-activity.socket` and restart the bridge. The activity
tool reports data indexed for the selected local date.

## 3. Connect and test from the phone

- **Claude:** On the web, open **Customize → Connectors → Add custom
  connector** (or **Plugins → Add**). Paste your HTTPS `/mcp` URL, choose
  **OAuth → Automatic registration (DCR)**, and connect with your configured
  Google account. Team and Enterprise users may need a workspace owner to
  add the connector. [Claude connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- **ChatGPT:** On the web, open **Plugins → Add custom MCP server**. Enter the
  same `/mcp` URL and choose **OAuth**. Connect with the configured Google
  account. Full custom MCP writes require an eligible workspace. OpenAI
  documents custom read/fetch on Pro and full MCP on Business and
  Enterprise/Edu. In a December 2026 install, writes (MemStem saves and
  Pocket sessions) also worked on a Pro plan; test yours before relying on
  it. [ChatGPT custom MCP setup](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

Enable the connector in a fresh chat. Ask it to use **Pocket Voice Bridge**
to list running and waiting Pocket sessions. If MemStem is enabled, ask it
to look up a specific decision whose answer you know, with the receipt.
Repeat on the phone using the same account and workspace as on the web.
Client permission prompts can appear when a connector is used.

## 4. Enable only the actions you want

From a fresh chat in each signed-in app, ask **Pocket Voice Bridge** to run
`pocket_voice_options` and read the `connector_fingerprint` exactly. Copy it
from the tool output if the spoken or written answer abbreviated it. The write grant uses that exact fingerprint.
Reconnect and repeat enrollment if the app assigns a new connection ID.

### Start, message or answer Pocket sessions

1. In the checked-out bridge directory, run
   `sudo python3.12 deploy/credentials.py pocket`. Put its printed
   `POCKET_VOICE_KEY_SHA256` setting in your **live Pocket environment**.
   Only the hash goes into Pocket. Add one test workspace, for example
   `POCKET_VOICE_WORKSPACES='{"voice-test":"/absolute/path/to/voice-test"}'`.
   Follow your normal [Pocket restart procedure](../../docs/operations.md).
2. Load the key into the bridge using
   `sudo systemctl edit pocket-voice-bridge.service`:

   ```ini
   [Service]
   LoadCredential=pocket-voice-key:/etc/pocket-voice-bridge/pocket-voice-key
   ```

3. Set `VOICE_POCKET_WRITE_CONNECTORS` in `bridge.env` to the fingerprint
   from the app you want to use. Separate multiple fingerprints with spaces
   and quote the entire value. Restart the bridge, refresh the tools in the
   app and recheck `pocket_voice_options`. The Pocket actions field should
   now be true for the enrolled connection.
4. Ask the app to start a session in `voice-test` for a short read-only task.
   It should ask which model and reasoning effort you want if you omitted
   either. Check it returns a confirmed Pocket link, then ask for status.
   Use a harmless waiting question to test relaying an answer. Command
   approvals remain in Pocket.

### Optional: start voice sessions in Full access

By default every session started by voice runs in **Review actions**, so
Pocket asks before commands run. To have voice-started sessions run in
**Full access** instead, turn it on in both places. Writes go straight
through from the enrolled connections; there is no separate approval step.

1. In the **live Pocket environment**, set `POCKET_VOICE_ALLOW_FULL_ACCESS=1`.
   Full access must also be allowed on the server, so leave
   `POCKET_ALLOW_FULL_ACCESS` unset or `1`. Restart Pocket.
2. In `bridge.env`, set `VOICE_POCKET_FULL_ACCESS=1` and restart the bridge.
   The bridge refuses to start with this set unless
   `VOICE_POCKET_WRITE_CONNECTORS` lists at least one connection.
3. Refresh the tools in the app and run `pocket_voice_options`.
   `pocket_session_access` should now read `full`. It reads `review` when
   either side is off.
4. Start a short task in `voice-test` and check that the Pocket conversation
   shows Full access.

Only new sessions and new replies use Full access. A voice reply to a
conversation in Review actions stays in Review actions, and answering a
question never changes a session's mode. MemStem saves are unaffected. If you
turn the bridge setting off, any Full access request still waiting in the
queue is rejected rather than sent. Leave `POCKET_VOICE_APPROVAL_SOCKET`
unset; this bridge doesn't use it.

### Save summaries in MemStem

1. In `/etc/pocket-voice-bridge/memory.env`, set
   `VOICE_MEMSTEM_VAULT=/absolute/memstem-vault` and
   `VOICE_MEMSTEM_CLI=/absolute/path/to/memstem`. Use the vault served by the
   local daemon you checked. Check that its owner can run `memstem mcp --help`.
2. Run `sudo systemctl edit pocket-voice-bridge-memory@.service` and set:

   ```ini
   [Service]
   DynamicUser=no
   User=YOUR_MEMSTEM_OWNER
   ReadWritePaths=/absolute/memstem-vault
   ```

3. Enable `pocket-voice-bridge-memory.socket`. Set `VOICE_MEMORY_SOCKET`
   in `bridge.env` as shown in the example. Add the fingerprint to
   `VOICE_MEMSTEM_WRITE_CONNECTORS` and restart the bridge. Refresh tools
   and recheck `pocket_voice_options`. Ask the app to save a small labeled
   test summary, confirm the memory ID and search for it in MemStem.

### Optional: read Pocket projects

Ask "List my waiting projects" or "What's left on the website project?"
`list_pocket_projects` searches tracked project names and IDs and can filter
by `active`, `waiting` or `done`. `get_pocket_project` reads one card by the
exact ID the list returned: status, next step, waiting reason, completion
criteria, and pages of its steps, linked conversations, specialist
assignments, updates and reminders. Both tools are read-only. They never
change a card, queue a write or checkpoint the daily journal. Edit or complete
a project in Pocket.

This is off unless you turn it on, and it needs the Pocket session setup above.

1. In the **live Pocket environment**, set `POCKET_VOICE_PROJECT_READS=1`
   (Pocket Code **1.159.1 or newer**, with Projects enabled) and restart Pocket.
   `POCKET_VOICE_WORKSPACES` still limits which projects and linked
   conversations are visible.
2. In `bridge.env`, set `VOICE_PROJECT_READS=1` and restart the bridge.
   Only connections listed in `VOICE_POCKET_WRITE_CONNECTORS` can read
   projects. The bridge refuses to start with this set unless the Pocket key is
   loaded and that list has at least one connection.
3. Refresh the tools in each app, then ask for a project by name and for its
   next step.

To turn it off, set `VOICE_PROJECT_READS=0` (or remove it), restart the bridge
and refresh the tools. There is no data to migrate.

### Optional: read a conversation's complete output

Ask "Read me the last reply in that Pocket conversation." `pocket_session_status`
keeps returning its short clipped view. `read_pocket_session_output` returns
the whole thing for one exact conversation ID:

- `latest_final` (the default) returns every visible part of the newest
  finished reply, with its Markdown, tables, code fences and line breaks, and
  its reply card. If a newer turn is still running it says so and returns the
  previous finished reply. Before the first finished reply it answers
  `no_final_reply`. Progress notes and stopped replies are never returned as
  the final answer.
- `history` pages the conversation oldest first, 20 messages a page (50 at
  most), with each message labelled as the owner's, a progress note, a final
  reply or an interrupted one.

Each page is at most 32 KiB. A longer message is split at a character boundary
and continues with `next_cursor`. The same cursor returns the same page after a
restart or after new messages arrive. If the conversation was rewound or
compacted underneath it, the reply says the snapshot is no longer valid; start
again without a cursor. The tool returns visible text and reply cards only: no
reasoning, instructions, tool data, diffs or attachments, and anything that
looks like a key, token or password is replaced by a marker before paging. It
changes nothing in Pocket: no seen state, no read snapshot, no journal entry.

This is off unless you turn it on, and it needs the Pocket session setup above.

1. In the **live Pocket environment**, set `POCKET_VOICE_SESSION_OUTPUT=1` and
   enroll each connector that may read, by fingerprint, with the name Pocket
   shows for it: `POCKET_VOICE_SUPERVISORS='{"<fingerprint>":"Dot"}'`. Restart
   Pocket. `POCKET_VOICE_WORKSPACES` still limits which conversations are in
   reach.
2. In `bridge.env`, set `VOICE_POCKET_OUTPUT=1` and restart the bridge. It
   refuses to start with this set unless the Pocket key is loaded.
3. Refresh the tools in each app and ask for the last reply of a conversation
   by its exact ID.

The Pocket key proves the bridge, not the person. The bridge therefore names
the signed-in connector on every request, and Pocket checks that connector,
the workspace and the conversation on every page. A conversation that does not
exist and one the connector may not read get the same "unavailable" answer,
with no other detail.

### Optional: let an app supervise one conversation

Ask "Watch that Pocket conversation until the tests pass, and answer its
routine questions." The app calls `supervise_pocket_session` to ask for a
grant on one exact conversation ID, with the goal, the finish line, the
evidence to bring back, the exact decisions it may make, any idle
continuation text, what is excluded, and when the grant ends (4 hours unless
you name a time, 24 hours at most).

**Nothing starts until you allow it in Pocket Code.** The request appears as a
card in that conversation and as a notification, with every term shown in full
and Allow and Deny. A connector, in a chat or on a schedule, can ask for a
grant, use one and end one. It can never give itself one or renew one, and a
request left unanswered for 15 minutes lapses.

While a grant is active:

- `pocket_session_status` for that exact ID carries a `supervision` block: the
  grant, a revision of the conversation's actionable state, which question or
  reply card can be answered and with which permitted options, and a `fence`
  to pass back unchanged.
- `answer_pocket_question` and `send_pocket_message` take that fence as
  `supervision`. Pocket rechecks it when the request arrives and again just
  before the agent receives anything: the same connector, the same grant and
  version, not expired, not paused, the same question or the same idle state,
  and an answer the grant permits. A stale answer is refused, never sent as a
  message instead.
- Command, Vault and sharing approvals stay yours. So does any decision the
  grant does not name.
- The conversation shows "Supervised by Dot" with **Take back from Dot**.
  Sending a message, answering, pressing Stop or tapping Take back ends the
  grant at once; anything the app had queued is refused. Opening or reading
  the conversation changes nothing.
- An identical retry of a write returns the first receipt. A write whose
  outcome is not known is reported `uncertain` and is never retried for you.

The app is told to check about every 20 minutes, to act at most once per check
and to stop when the finish line is met, when you take the conversation back,
at expiry, on Pause all, or when something needs you. Pocket enforces the end
of a grant on every write whether or not the app is still checking.

This is off unless you turn it on, and it needs the Pocket session setup above.

1. In the **live Pocket environment**, enroll the connector as above
   (`POCKET_VOICE_SUPERVISORS`) and set `POCKET_VOICE_SUPERVISION` to the
   level you want: `read` (a grant lets the app read and report; it cannot
   answer or send), `answers` (it may also answer the waiting questions the
   grant permits) or `replies` (it may also answer reply cards and send the
   idle text). Unset or `off` refuses every grant and ends any that exist.
   Restart Pocket.
2. In `bridge.env`, set `VOICE_SUPERVISION=1` and restart the bridge. It
   refuses to start with this set unless the Pocket key is loaded and
   `VOICE_POCKET_WRITE_CONNECTORS` has at least one connection.
3. Refresh the tools, ask the app to watch a test conversation, and allow the
   card in Pocket. Rename the supervisor in Pocket under Settings; the name is
   only a label and gives no access.

To turn it off, set `POCKET_VOICE_SUPERVISION=off` in Pocket and restart it.
Every grant ends and Pocket works as before. Then set `VOICE_SUPERVISION=0`,
restart the bridge and refresh the tools. If the app reconnects and gets a new
fingerprint, it is a new connector: enroll the new fingerprint and ask again.

### Optional: read a full MemStem record

`search_memstem` results include each record's `record_id`, `type`, a short
`source` label when the record has a plain one, and for journal days and
sessions a `match_anchor`. `read_memstem_record` opens one of those records by
ID. With reads on, search makes one MemStem lookup and reads no record bodies
(a distillation's excerpt is the start of its summary; the read returns all of
it). With reads off, search makes the same lookups as before and a distillation
still shows its whole summary. In both cases excerpts and titles pass the same
filter as reads: anything that looks like a secret, and any injected
instruction block, is withheld, and a session snippet that is not conversation
text is replaced by a withheld marker. A read returns:

- A note, memory or decision returns its full text. A distillation is marked
  `"text": "summary"` because it summarizes other records.
- A journal day returns a list of entries (topic, time, source, first line),
  each with its own anchor. Pass an entry's anchor to open just that entry.
- A session returns the visible user and assistant messages around the match,
  three either side, with `before_cursor` and `after_cursor` to page further.
  Without a usable anchor it says so and reads from the first message.

Each response is at most 32 KiB. Long text is split at a character boundary and
continues with a cursor. A cursor works only for the connection and record it
came from. If the record changed since, the reply says `cursor_invalid` with
reason `record_changed`; open the record again. `created` is when the record
was made and `updated` is its last change.

The bridge returns visible prose only. It drops injected instruction blocks,
tool calls and results, and diffs, and replaces anything that looks like a key,
token, password or card number with `[sensitive text withheld]`. A session it
cannot recognise as a transcript is withheld rather than shown. A record of a
type you have not allowed, or from a source you withhold, gets the same "not
available" reply as a record that does not exist, both in search and in reads.

To turn it on, set `VOICE_MEMSTEM_READ=1` in `bridge.env` (it needs
`VOICE_MEMSTEM_ORIGIN`), restart the bridge and refresh the tools in each app.
`VOICE_MEMSTEM_READ_TYPES` limits the record types connectors may see (for
example `memory decision distillation daily session`; unset means every type
search already returns), and `VOICE_MEMSTEM_DENY_SOURCES` lists frontmatter
`source` values to withhold. Both apply to search whether or not reads are on.
The cursor signing key is
`memstem-read.key` beside `receipts.sqlite3`; deleting it ends every
outstanding anchor and cursor. To turn reads off, set `VOICE_MEMSTEM_READ=0`
and restart.

## Verify, revoke, or remove

Check `journalctl -u pocket-voice-bridge.service` and the matching worker unit
if a tool fails. A tool can return a queued receipt before Pocket or MemStem
confirms it. Check `voice_write_status` for the outcome. An interrupted dispatch is marked
uncertain. Check the destination before retrying.

To revoke one connection, remove its fingerprint from the corresponding write
lists and journal source map, then restart the bridge. For read-only access,
clear both write lists and the journal source map. This also drops queued
actions for revoked write grants before processing resumes. To remove the
integration, let accepted journal entries finish publishing, then stop and
disable the bridge service, sockets and journal timer. Remove its HTTPS
route and app connectors, then remove the Pocket bridge digest and workspace
settings at your next Pocket restart. Keep private state until you have
accounted for any unfinished delivery.

## Development checks

Run these from this directory. The tests use isolated state, an HTTP fixture
and simulated Google identities.

```sh
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m unittest
node --test test-pocket-status.mjs
```

## 5. Keep a daily MemStem journal

This optional feature keeps one journal per local calendar day, grouped by
topic across this owner's enrolled apps. The assistant sends a checkpoint
with each tool call. “Update the journal” and “Update MemStem” save the
remaining updates for that chat. Each chat keeps its own position, and new
chats can find today's existing topics. Content discussed after the last
tool call can be saved with the closing command.

1. Install the supplied `pocket-voice-bridge-journal*.service`, `.socket`,
   and `.timer` units from the reviewed checkout. Create the
   `pocket-voice-bridge-journal` system group. Add
   `SupplementaryGroups=pocket-voice-bridge-journal` in a dedicated bridge
   service drop-in. This gives the bridge access to the private journal socket.
2. Create `/etc/pocket-voice-bridge/journal.env` with
   `VOICE_MEMSTEM_TIMEZONE` set to your IANA zone, `VOICE_MEMSTEM_VAULT`
   set to your local vault, and `VOICE_MEMSTEM_CLI` set to the absolute
   executable path. Use the same time zone as dated MemStem activity.
   Set `DynamicUser=no` and `User=YOUR_MEMSTEM_OWNER` in drop-ins for
   both `pocket-voice-bridge-journal@.service` and
   `pocket-voice-bridge-journal-publish.service`. Both use the same private
   SQLite state directory. Add `ReadWritePaths=/absolute/memstem-vault`
   to the publish service only. Use the same vault as MemStem lookup.
3. Set `VOICE_JOURNAL_SOCKET=/run/pocket-voice-bridge-journal.sock` and
   `VOICE_JOURNAL_SOURCES={"fingerprint":"ChatGPT","another_fingerprint":"Claude"}`
   in the bridge configuration using the verified hashes from
   `pocket_voice_options`. Quote the entire environment value if editing a
   systemd drop-in. Use placeholders only in documentation. Journal
   enrollment is separate from both Pocket actions and manual MemStem saves.
   An empty map restores the original discovery schemas.
4. Reload systemd, enable and start `pocket-voice-bridge-journal.socket` and
   `pocket-voice-bridge-journal-publish.timer`, then restart the bridge.
   Refresh connector tools in the apps and start two fresh chats. Ask each
   to open today's journal and save an update under the same heading.
   Confirm MemStem search returns one daily record containing both entries.
5. Once configured, the discovered tool schemas include a required journal
   object. A call with no new content sends an empty entries list. A
   connection without journal enrollment can still use its authorized tools
   with an empty list. Only enrolled apps can read journal context or save
   updates. Use the handle returned by `journal_context` if the client
   supplies no stable chat ID. Preserve checkpoint IDs on retries, and use
   a separate stable action ID for any intended Pocket or manual save.
6. A save first returns an accepted checkpoint. The publisher indexes the
   latest journal revision about once a minute. Back up the journal state,
   the voice action receipts, and the vault. To roll back, clear the journal
   map, restart the bridge and refresh the tool list. Let pending entries
   publish before stopping the timer and socket. Keep the accepted data.
