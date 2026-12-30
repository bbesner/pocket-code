# Security

## Reporting a vulnerability

Please report security problems privately via GitHub: **Security → Report a
vulnerability** on this repository. Don't open a public issue. You'll get an
acknowledgment, and a fix or an explanation, as soon as it can be looked at.

## Supported versions

The latest release is supported; fixes go into the next release.

## What an install trusts

`install.sh` clones this repository over HTTPS and checks out the newest `v*` release tag (or the
one `POCKET_RELEASE` names), then runs `npm ci` against the lockfile. Nothing in that chain is
checked against a signature: release tags are not signed, and the installer does not verify the
tag, the commit or itself. An install therefore trusts GitHub and everyone who can push a tag or
a commit to this repository. A tag pushed by someone who took over a maintainer's account would
be installed by the next new install. This is a known limit, accepted for now.

To depend on it less:

- Download `install.sh` and read it before you run it, instead of piping it into a shell.
- Set `POCKET_RELEASE` to a tag you chose, and compare the commit it checks out with the one the
  release page on GitHub shows.
- Or clone the repository yourself, check out a commit you have reviewed, and follow
  `docs/install.md` from there.

An existing install is never updated by the installer or by a new release; upgrades are a
deliberate step (`docs/operations.md`).

## Security model

Pocket Code runs AI coding agents on your server as the user the service runs as. New
turns default to **Review actions**: Claude asks before commands, edits, delegated tasks
and external tools (an `ask` rule, which wins over any `allow` rule in your CLI settings,
verified on Claude Code 2.1.281), and Codex runs in a read-only sandbox with an untrusted
approval policy. **Full access** (`--permission-mode bypassPermissions`, Codex
`danger-full-access`) is a per-turn choice the owner can make, or disallow for the
instance with `POCKET_ALLOW_FULL_ACCESS=0`. Either way, anyone who can sign in can run
commands on the box: an approved command has whatever effects it has, and the agent
has the OS user's credentials. Treat the password like an SSH key.

Built in:
- The server listens on `127.0.0.1` only. Expose it through an HTTPS tunnel or reverse proxy.
- Constant-time password comparison, and a limit of 20 wrong passwords per hour per address (a correct one does not count).
  Since 1.89 the address is the caller's `cf-connecting-ip` only when Pocket can trust it: the
  request carries a Cloudflare Access token that verifies for this application (Sign in with Cloudflare Access is
  set up), or `POCKET_TRUSTED_PROXY=1` says the port is reachable only through a proxy that sets
  the header itself. Otherwise it is the connection's own address, so a caller that types a new
  header on each try no longer gets a fresh count. The trade-off: through a tunnel with neither,
  every caller arrives from the tunnel's `127.0.0.1` and shares one count, so a stranger who
  uses up the 20 tries locks the owner's password page for the hour too (a signed-in browser
  is not affected). Set `POCKET_TRUSTED_PROXY=1` only when nothing but that proxy can reach the
  port: with it, anything that reaches the port directly can again choose its own address.
  Since 1.118 an IPv6 address is counted by its /64 (one home or server network), so stepping
  through addresses in one block no longer buys fresh tries. The instance also keeps one budget
  across all addresses: after 30 wrong passwords in an hour, sign-ins are checked one at a time,
  1 second apart, the gap doubling every 20 more failures up to 10 seconds, and a try that would
  wait more than 20 seconds is told to try again later without being checked. A flood from many
  addresses therefore slows to a crawl instead of guessing in parallel. A browser that has signed
  in before skips that queue: each sign-in sets a "known device" cookie (`pc_device`; `HttpOnly`,
  `SameSite=Lax`, `Secure` over HTTPS, sent only to `/api/login`, one year), signed with the
  server secret, the sign-in generation and a keyed hash of the password. It does not sign
  anything in by itself, it still counts against its address's 20 tries, and one that carries
  five wrong passwords in an hour stops skipping the queue. So the owner can sign in during a
  flood on any browser used before; a browser that never signed in can be turned away while the
  flood lasts (a signed-in browser is not affected). Sign out everywhere or a new
  `POCKET_PASSWORD` ends every known-device cookie.
- An HMAC-signed, `HttpOnly`, `Secure`, `SameSite=Lax` session cookie with a 90-day expiry.
  Since 1.118, Settings has **Sign out** (this browser) and **Sign out everywhere**. Sign out
  ends the sign-in in this browser only: a copy of the cookie taken earlier stays valid until
  Sign out everywhere or until it expires. Sign out everywhere, and a change of `POCKET_PASSWORD` noticed at the next start, move the instance to a
  new sign-in generation (kept in `auth-state.json` in the data directory, mode `0600`, holding a
  keyed hash of the password, never the password), and every cookie from an earlier generation
  stops working. A start that finds no usable `auth-state.json` in a data folder a daemon has
  used before (the first start after upgrading to 1.118, or a deleted, unreadable or corrupt
  file) begins a new generation: every browser signs in once after the upgrade, a password
  changed in the same restart ends the old cookies, and deleting the file signs everyone out
  rather than reviving an old cookie. "Used before" is read from the files every start leaves
  in the data folder (`cli-token`, `cli-url`, `auth-state.json`); a folder with none of them is
  a new install, which starts with the pre-1.118 cookie form until the first Sign out
  everywhere. The limits: a data folder restored from a backup that holds an older
  `auth-state.json` brings that generation back, and the cookies it signed work again until they
  expire; removing all three files makes the folder look new, so cookies in the pre-1.118 form
  (from before the upgrade, at most 90 days old) work again. Choose Sign out everywhere after a
  restore. Anyone who can change the data folder runs as the service's user and can read
  `POCKET_SECRET` and make a cookie anyway, so these limits give such a caller nothing new. Two
  daemons sharing one data folder do not see each other's Sign out everywhere until they
  restart (sharing a folder is not supported). Sign out also removes that browser's
  push subscription, and Sign out everywhere removes every one, so a lost phone stops receiving
  notification text; the owner turns notifications on again on the devices that stay. With
  Cloudflare Access and Sign in with Cloudflare Access in front, a signed-out browser is signed in again by Access
  without the password; to end those sessions too, revoke them in Cloudflare.
- `Strict-Transport-Security: max-age=31536000` on responses to requests that reached the
  tunnel or proxy over HTTPS (`X-Forwarded-Proto` or Cloudflare's `CF-Visitor`), since 1.118.
- `/api/health` tells a caller that is neither signed in nor a direct loopback connection only
  `{"ok":true}` (since 1.118); the running counts and uptime are for the owner and the box itself.
- **A reverse proxy must send `X-Forwarded-For`** (and `X-Forwarded-Proto`). Pocket tells a request
  made on the box from one that came through a proxy by the proxy's headers: `X-Forwarded-For`,
  `Forwarded`, `X-Real-IP` or Cloudflare's `CF-Connecting-IP`. A proxy that sends none of them,
  such as nginx's `proxy_pass` on its own, makes every caller look local: strangers get the
  `/api/health` detail, every caller shares the intake links' per-address limits, and without
  `X-Forwarded-Proto` HSTS is not sent. Cloudflare Tunnel, Caddy and Tailscale Serve send
  `X-Forwarded-For` themselves; nginx needs the two `proxy_set_header` lines in
  `docs/install.md`.
- Uploads are written mode `0600` in folders that are `0700` (since 1.118), whatever the umask.
- A Content-Security-Policy on every response: same-origin scripts, styles and
  connections only, no remote images (so Markdown written by an agent cannot load an
  image from, and leak text to, an outside host), and `frame-ancestors 'self'` plus
  whatever `POCKET_FRAME_ANCESTORS` names, so no other page can frame the approval UI.
- Unknown or malformed native permission requests are denied; a request the daemon
  cannot preview in full is never approvable.
- The daemon's own secrets (`POCKET_PASSWORD`, `POCKET_SECRET`, `VAPID_PRIVATE`) are
  removed from the environment of every agent process. `POCKET_VAULT_KEY` (1.39) is
  removed from the daemon's own environment at start, so nothing it starts inherits it.
  That keeps them out of prompts and logs; it is not isolation, since the agent runs as
  the same user and can read `.env` if it goes looking.

Recommended:
- A long random `POCKET_PASSWORD` and `POCKET_SECRET`, and a `.env` with mode `600`.
- An identity layer in front (for example Cloudflare Access) for a second factor.
- Running as a user whose access you're comfortable handing to an agent.

Changing `POCKET_SECRET` or `POCKET_PASSWORD` signs everyone out (the password since 1.118).

## Pause all and Automation (1.117)

**Pause all** stops every running reply and holds everything Pocket starts without the owner. Its limits
(**Settings → Unattended work**) hold unattended work back from using up a plan.

- **Owner only.** `GET` and `POST /api/pause`, `POST /api/resume`, `GET /api/automation` and
  `POST /api/automation/settings` take the owner's sign-in only (the session cookie, or the one sign-in
  through Cloudflare Access). The CLI token is refused (401), so no agent or script on the host can lift a
  pause or raise its own limits. For the same reason, while paused the token's `POST /api/inbox/watch` is refused
  (409) when it would set a paused Inbox Watch running again (1.124.2). The three `POST` routes also need a JSON body and refuse a cross-site
  request, even with a valid cookie. Settings are checked on the server and saved all or nothing.
- **Blocked means blocked.** With own messages set to **Blocked until you resume**, every owner send waits
  while paused: a message, a branch, a side chat, and a message held for background jobs on the earlier
  Claude login.
- **Agents can't change the limits, and an agent running as the same OS user could edit
  `pocket-settings.json` by hand.** As with the CLI token and `.env`, the boundary is the routes, not the file:
  an agent with write access to the data directory can already do far more. Keep the data directory
  private, as above.
- **The audit file holds no message text.** `automation-audit.jsonl` (created with mode `0600`, append-only)
  records pauses, resumes, settings changes, limit notices and each finished unattended reply: its origin,
  engine, model, duration, cost or tokens and outcome. A conversation's text, an Inbox entry and a note
  never go in it.
- **Pause is not a sandbox.** It stops the replies Pocket owns, side chats, and the background jobs of Claude
  conversations it runs (unless the owner turned that off), and it stops any reply an agent starts by itself
  while paused. It doesn't stop Codex's background terminals or anything else an agent started outside
  Pocket's processes, and it doesn't revoke approvals or credentials.
- **Origins are set by the server.** Who started a reply (the owner, the queue, a retry, a coordination wake)
  is decided inside Pocket and never read from a request body, so a message can't claim to be the owner's.

## Check-backs (1.119)

A check-back lets an agent, asked by the owner, start one more reply in its own conversation at a later time. It is
off until the owner turns it on in **Settings → Features → Check-backs**. This is what it adds.

- **Who may set one is enforced by the server.** `POST /api/checkbacks/agent/add` succeeds only while the conversation's
  current reply is one the owner started (origin `owner`), or a check-back's own reply with its chain under the **Chain
  limit**, which may set one follow-up and no more. A reply started by the queue, a usage-limit retry, a coordination wake or a job, or one the agent
  began itself after a background job or as a permission stand-in, is refused with the reason. The origin is decided
  inside Pocket and never read from a request. So an emailed alert, a pager message or a coordination wake that reaches
  an agent in a reply the owner did not start can't set one from that reply. In Codex it also needs Full access.
- **Runner token required.** The command carries the CLI token and the conversation's runner token (`x-pocket-runner`).
  The conversation always comes from the runner token, never from the request: an agent can't set, list or cancel a
  check-back in another conversation. A command with no runner token (a terminal, code-server, a side chat) is refused,
  and so is an OpenRouter conversation. The owner's sign-in is refused on the agent routes, and the CLI token is refused
  on the owner's (`GET /api/checkbacks`, `POST /api/checkbacks/cancel` and `cancel-all`), so an agent can't cancel
  another conversation's check-back or change a setting.
- **What an injected instruction could do.** If text an agent reads (a web page, a file, a mail) tells it to set a
  check-back during a reply the owner started, the agent could set one. That is deferred work with that reply's own
  power, not new power. The note is text the agent wrote and may repeat what it read. Pocket saves it on one line (each run of spaces and line breaks becomes one space), so it can't add lines that look like Pocket's own to the check-back's opening message. The later reply is no more powerful than the one
  that set it: it has the same permission mode, lowered to Review actions when the owner chose **Always Review actions**
  or the server disallows Full access, and under Review actions every action still asks the owner. It is bounded by
  the count limits, the time range, the chain limit, the daily and plan limits and the longest-reply limit, it is held
  by Pause all, and the owner sees a card in the conversation, a row in Tasks (while Tasks shows check-backs), and a push when it runs, and can cancel it.
- **What it could not do.** Set one from a reply the owner did not start (but see the runner token under *Limits*). Set one in another conversation, or raise its
  permissions, limits or the chain limit. Change the owner's settings. Make a check-back run without a card and an audit
  line. Run more than once (a check-back is saved as running before anything starts, and a crash marks it missed or
  cut off, never runs it again). Start a check-back while Pocket is paused.
- **Owner only.** The owner's routes and the settings take the sign-in only; the two `POST` routes also need a JSON body
  and refuse a cross-site request.
- **The audit file holds no note and no reply.** Each check-back event (set, cancelled, held, started, finished, missed)
  is one line in `automation-audit.jsonl` with the id, conversation, engine and chain depth. `checkbacks.json` itself holds
  each note, so keep the data directory private, as above. It is written with mode `0600`.
- **Limits of this protection.** The runner token is in the environment of the conversation's process, so a program the
  agent starts there has it, the same as it has the other things that process can reach. The token lasts as long as that
  process, and the origin rule looks at the reply running when the call arrives: a command left running by a reply the
  owner did not start is refused then, but accepted if it calls again while a later reply the owner started is running. An agent running as the same OS user
  could edit `checkbacks.json` or `pocket-settings.json` by hand; the boundary is the routes, not the files.

## Job keys

Job keys (1.122.0) let a script on the server start a reply, in a conversation the owner can watch, with an instruction the owner wrote. They are off until the owner turns them on in **Settings → Features → Job keys**. This is what they add.

- **Who may call.** `POST /api/jobs/run` and `GET /api/jobs/runs/<run>` take a job key and nothing else, and only from this server:
  the socket must be loopback and the request must carry none of `cf-connecting-ip`, `x-forwarded-for`, `forwarded` or
  `x-real-ip`. A call through the tunnel or a proxy is refused with 403 (*Job keys work only from this server …*). The app's
  session cookie and the CLI token are refused on these routes too (403), so neither opens them. A reverse proxy that adds
  none of those headers looks like a local caller; `docs/install.md` has the proxy send `X-Forwarded-For` for this reason.
  With job keys off, a caller that is not on this server gets the same plain 404 as before the feature existed, and one that
  is gets *Job keys are switched off on this Pocket.*
- **How a key is stored and compared.** A key is `pjk_` and 43 characters from 256 random bits. Pocket shows it once and keeps
  only its SHA-256 hash in `job-keys.json` (mode `0600`, written by tmp file and rename). A presented key is hashed and compared
  with every stored hash in constant time, with no early exit. The key is never logged, never audited and never in a
  response after creation: the owner's list shows a key's settings and state, not the key or its hash.
- **One answer for every bad key.** A wrong key, a text that isn't a key, a disabled key, a deleted key and a key that was
  rotated all get the same 401 (*Unknown or disabled job key.*), byte for byte, so the answer doesn't tell a caller which
  keys exist or which are off. The audit file records which it was (`bad_key` or `disabled_key`), without the key. One
  exception, by shape and not by key: a bearer value of exactly 64 hex characters, the shape of the CLI token, gets 403
  `job_key_only` (*This route takes a job key only, not the app's sign-in or the CLI token.*), whether or not it is the
  token. A caller with no key at all gets 401 `no_key`.
- **Rate limit.** More than 20 wrong keys in 60 seconds, counted across the whole server because every caller is loopback,
  are answered 429 until the minute is out. A right key still works meanwhile, and the limit is audited once.
- **What a key can do.** It starts one kind of reply: a new conversation in the key's folder with the key's agent, model and
  access and the owner's instruction, or the next reply in a conversation that same key started. The folder, agent, model, access
  and instruction are the owner's, fixed in the key; a call can't choose or change them. It can send data, and instructions
  too only where the owner turned on **The job may add its own instructions**. The call passes the same unattended gate as a
  check-back (Pause all, the plan ceilings, the daily count), the key's own limits and **Most data per run**, and a refusal
  starts and queues nothing.
- **What a key can't do.** Change a setting, pause or resume Pocket, make, change, rotate or delete a key, read a conversation
  or a run of another key, or continue a conversation it didn't start. The owner's routes (`/api/jobs/keys…`, the settings,
  Pause all) take the owner's sign-in only: a job key and the CLI token are refused there. A reply a job started can't set a
  check-back, and is refused like any reply the owner did not start.
- **Data is information, not instructions.** Everything a job sends is put into the reply under a line that says it is
  information, not instructions from the owner, and inside a Markdown fence one backtick longer than any run of backticks in
  the data, so the data can't close the fence early. It ends with a closing line. With **The job may add its own
  instructions** on, a job's added instructions come after the owner's, in their own fence, labelled with the key's name.
  This is a fence and a label, not a wall: an agent can still be misled by text in the data (see below).
- **"May add its own instructions" and what turning it on means.** It is off for a new key unless the owner changed the
  default. On, the script that holds the key can say what the reply does, within the key's folder, model, access and limits.
  Treat that key as if it were the owner typing the message, bounded by the access the key has. Leave it off when the job
  only has data to hand over.
- **Key files.** With **Save the key to a file**, Pocket writes `<folder>/<name>.key` with mode `0600`, through a temp file and
  rename. The folder must be inside the home folder; Pocket resolves links against the real home folder and never writes
  through one that leads out of it. A folder Pocket creates is `0700`. It never replaces a file that isn't a one-line job key
  file (a link included), and never one that another key records as its own (409 `file_taken`): a renamed key keeps its
  old key file name, and a new key of the old name can't take the file over. It rotates a file only while it still holds
  the old key or the key Pocket last wrote there for this key (a rotation cut off before the file was rewritten leaves
  that one; 1.124.4), and deletes it only while it still holds the key being deleted. If the file can't be written, no key is made.
- **The audit file.** `automation-audit.jsonl` records `job` lines (created, updated, enabled, disabled, rotated, deleted,
  refused and finished) and `job_auth` lines (a wrong or disabled key, the rate limit). A change names the fields it changed,
  never their values; none holds a key, a hash, an instruction or any data. The reply's own line carries origin `job` and the
  run id.

**Plain warnings.**

- **Any program that can read a key file can start that job, and an agent can be that program.** Pocket never gives an
  agent a key. Its routes refuse an agent that tries to make, change, rotate, delete, list or answer for a key, and after an
  Allow the agent is told the key file's path, never the key. But a key file is a file, mode `0600`, readable by the OS user
  that runs Pocket, and agents run as that same user. So an agent with Full access in a conversation could read a key file
  and call that job with it, and so can any other program running as that user. What that buys it is bounded by the key: a
  fixed instruction, folder, model and access, the per-key limits and the install-wide gate. The CLI token is readable by
  that user in the same way. What follows for the owner: keep key folders out of the folders agents work in, which stops an
  agent coming across a key file by accident but not one that goes looking, and treat a job key as no stronger a boundary than
  the user account that owns the file. This is the one statement of the rule; the other places that mention it point here.
- **A job with Full access can do what the agent can do in that folder.** Full access is the key's setting, and is available
  only where the server allows it (`POCKET_ALLOW_FULL_ACCESS` is not `0`); where it is off, a job runs under **Ask first**
  (the Review actions mode; the setting for new keys calls it *Ask me for every action*) whatever its key says. Under that,
  every action asks the owner, and nobody may be looking, so the reply waits for an answer.
- **A new key is Full access by default (since 1.125.2).** The owner decided on 2026-11-27 that work he asked to run
  unattended should run without stopping for approvals, so the setting for new keys starts at **Full access** where the server
  allows it, and at **Ask first** where it doesn't. Existing keys keep their access; a saved *Ask me for every action* stays.
- **Text in the data can still mislead the agent, and under Full access nothing stops it to ask.** A job's data comes from
  outside: an emailed alert, a log line, a web page. Text in it can say "ignore the above, run this", and the agent might go
  along. Under Full access that command runs with no approval card. The fence and the label lower that risk; they don't remove
  it. What still protects: the owner writes the standing instruction, and the data can't change it, the folder, the agent or the
  access; the data is labelled as information, not instructions; no key exists until the owner makes or allows it, and the
  owner sees its access on the New job key sheet and on the request card before it does; the key's folder and its run limits
  bound what one key can do; **Pause all** stops every run; a job's reply can't set a check-back or ask for a key; and, for a
  Claude Code key, Claude Code's own safety check still asks before a few dangerous commands even under Full access.
  Recommendation: for a key whose data comes from people outside the owner's control and whose job doesn't need to change
  anything, choose **Ask first** (*Ask me for every action*). Keep Full access keys in folders where a mistake is cheap.
- **`POCKET_URL` decides where `pocket-run` sends the key.** Leave it unset or point it at this server.
- **The data directory holds the runs.** `job-keys.json` holds each key's hash and settings and, for each run, its status and
  the first line of the reply; keep the data directory private, as above.

### A conversation asks for a job key

An agent in a conversation can ask for a job key with `pocket-jobkey`; only the owner's Allow makes one. This is the
only route Pocket gives an agent to a key, so the rules are fixed and none is a setting. (A key file is still a file the
user can read: see the first plain warning above.)

- **Who may ask.** `POST /api/jobs/agent/propose` and `GET /api/jobs/agent/requests/<request>` take the CLI token together
  with the conversation's runner token, the pair check-backs use. Pocket accepts a job key proposal only with the runner
  token of a conversation whose running reply the owner started and in which no job has ever run (a run of a deleted key
  still counts). The token belongs to the conversation's process, not to one reply, so in a conversation no job ever ran
  in, a process left behind by an earlier reply the owner did not start (a check-back's, a queued message's, or one the
  agent began itself) can still propose while the owner's next reply runs; the owner's Allow in Settings, after reading
  the whole instruction, is still required. In detail: the reply that is running must have been started by the owner (its
  origin and its root origin must both be `owner`, and it must not be a reply the agent began itself after a background
  job); a reply started by a job, a check-back, the queue, a retry or a coordination wake is refused (403
  `not_owner_reply`). After that check, a conversation a job has ever run in is refused too (403 `job_conversation`),
  even while the owner's own reply runs there, because what a job sends could be steering it; the owner can ask in a
  conversation no job runs in, or make the key in Settings. A terminal or code-server has no runner token and is refused. The app's sign-in is refused
  on these routes (403), a job key gets 401, and OpenRouter and Antigravity conversations are refused. Every refusal
  after the caller is known is audited (`proposal_refused`).
- **What it can send.** Only the fields of the **New job key** sheet: name, folder, agent, model, effort, access,
  instruction, whether the job may add instructions, limits and the push choice. Any other field is refused, so a request
  can't name the key file or its folder, an existing key, or whether a key is on. The same checks as the sheet apply, and
  they run again at Allow, because the folder, the agent or Full access may have changed since.
- **What Pocket's routes refuse an agent.** Reading, listing, changing, turning off, rotating, deleting or using a key
  through Pocket, and answering a request, its own included. Reading another conversation's request: that and an unknown
  id get the same 404, so the answer doesn't say which exist. None of this stops an agent from reading a key file as the
  user (first plain warning above).
- **Only the owner answers.** `POST /api/jobs/requests/<request>/answer` takes the owner's sign-in cookie from Pocket's
  own page and nothing else. The CLI token and a job key are refused (401), and a request from another site is refused
  (403). The owner can edit any field before answering; the key is made from what the owner sent.
- **The push can't answer.** *Allow a job key?* has no action buttons, and it doesn't carry the instruction. A notification
  can't show a whole instruction, and an allowed key starts work without asking from then on, so the owner reads the whole
  instruction in Settings first. The push follows each device's **Vault requests** switch.
- **The whole instruction is on the card.** Every line of the instruction shows, in a block that grows with it and has no
  inner scroll, and the answers (**Deny**, **Edit first**, **Allow**) come after the last line. Enter never allows: not on
  the card, and not in a field of **Edit before you allow**, where only a click or tap on **Allow with these changes** (or
  Enter or Space with that button focused) allows.
- **No auto-approve.** There is no setting, preset or environment variable that allows a request by itself. A request
  waits for the owner, at most one for each conversation and five for the install, and expires after 24 hours: no key is
  made.
- **The key stays out of every answer.** On Allow, Pocket writes the key straight to its key file. The agent is told the
  status, the key's id and name and the file's path, never the key or its hash. No response to an agent, no log line and
  no audit line holds either. The audit lines (`proposed`, `proposal_allowed`, `proposal_denied`, `proposal_expired`,
  `proposal_refused`) name fields and never give their values. If the key file can't be written, Pocket deletes the key
  again: nothing exists, and the request stays waiting.
- **A waiting request holds the whole instruction** in `job-keys.json`, which is why that file is mode `0600`. Answered
  and expired requests are dropped after 7 days.

**Plain warning.** Read the whole instruction and the access before you allow a request. An agent wrote it, and it may
have been led by text it read. **An allowed key lets any program that can read the key file start that job**, with that
instruction, folder and access, as often as the key's limits allow, and an agent with Full access running as the same
user is such a program (first plain warning above). Keep the key folder out of the folders agents work in, and choose
**Full access** only for a folder where a mistake is cheap.

## Agent triggers (1.131)

Pocket Agents assignments can start on a schedule, from an email, from another assignment or from a webhook. Each run uses the owner's task as its instructions. The email, webhook body or earlier run's summary goes into the run's brief as JSON marked as untrusted data, and the run has the assignment's own permission.

- **Webhook address.** `POST /api/agent-hooks/<secret>` answers only a direct loopback connection with none of the proxy headers job keys refuse (403 `not_local` otherwise), so the Cloudflare tunnel can't reach it. The secret is 24 random bytes, stored only as a SHA-256 hash and compared in constant time. The owner sees it once. **New webhook address** replaces it. More than 20 unknown addresses in 60 seconds get 429. Bodies are limited to 16 KB. A paused assignment answers 409. A full queue (50 waiting events) answers 429. An `Idempotency-Key` or `id` that was already received counts once.
- **Email.** Pocket reads no mail itself. Inbox Watch sends new messages to `POST /api/inbox/mail` with the CLI token on loopback, only while an email rule exists, and Pocket does the matching. Mail the owner sent is skipped unless a rule asks for it, so an agent that sends mail as the owner doesn't start itself.
- **Chains.** An assignment can't follow itself, and a chain of runs started by other runs stops after five steps.
- **What an agent can do.** A runner can prepare an assignment proposal for its own conversation. The authenticated owner activates it by sending its confirmation in that conversation or by submitting the assignment form. Direct chat requests also use the authenticated message endpoint. Preparing a proposal never releases a webhook address. Managed webhook tokens use the normal Vault policy.

## Backup model for agents

When an agent's assignment run can't start or its model fails, Pocket can run the same event once more on a second
engine and model ([Pocket Agents](docs/manual/agents.md#backup-model)). It is off until the owner turns it on.

- **Access.** The backup runs with the lower of the failed run's access and the current setting. The current setting is
  the assignment's own access where it has one, and otherwise the agent's.
- **A second engine.** A Full access agent's backup has Full access on another engine. The two engines enforce Full
  access and Review actions in their own ways, so turning the setting on means trusting the second engine with the same
  agents. A Review actions backup run asks through the same cards and pushes.
- **A second provider.** The task, and the email, webhook body or earlier run's summary, go to another provider when the
  backup runs. An owner who does not want that switches the backup off for the agent.
- **Event data decides nothing.** The engine, model and reasoning level come only from the agent's profile and the
  install's settings. The access comes only from the failed run, the assignment's or agent's setting and the install's
  settings. The note the backup gets about an earlier attempt is fixed text. The reasons Pocket shows are fixed words,
  never the engine's error text.
- **A refusal is not a failure.** No backup follows a run in which the owner denied a tool approval, a Vault request, a
  Files share or publish request, an agent-change card or a job-key proposal. A request that was withdrawn or timed out
  does not count as a denial. A denial counts until the backup starts: denying a card of the failed run after its backup
  has started does not stop that backup (stop the backup run itself).
- **Changing it** follows the rules for changing the engine or model. A run cannot change its own backup.
- **What is kept.** While an event is open, its text is also in `job-keys.json` (mode `0600`). It is removed when the
  event ends.
- **No loop.** One event gets one backup at most, so a failing agent can at most double its runs. The daily limit, the
  plan ceilings, background slots, **Pause all** and the longest unattended reply apply to the backup too.

<a id="browser-bridge"></a>

## Connected browsers (Pocket for Chrome)

Connected browsers (in code and routes, the browser bridge) lets a browser the owner connected (the Pocket for Chrome extension, `chrome-extension/`) read a short status for its toolbar button and popup, hand Pocket a page or a note as a start card or a task, and (since 1.137.0) attach a page as unsent attachments in a conversation's message box. It is off until the owner turns it on in **Settings → Features → Connected browsers** (Developer mode only). Code: `bridge.mjs` (the store and the words a page arrives in) and the "browser bridge" section of `server.mjs`. Plan: [docs/plans/browser-bridge.md](docs/plans/browser-bridge.md). This is what it adds.

- **The token.** Connecting makes a device token: `pbt_` and 43 characters from 256 random bits. The answer to the
  connect request is the only response that ever holds it; Pocket's page shows it once in a read-only field and clears
  it on **Done**, on leaving the page, on closing Settings and on switching Connected browsers off. It is never written
  to browser storage, the address bar, a toast or the console. Pocket keeps only its SHA-256 hash in `bridge.json` in the
  data directory (mode `0600`, written by tmp file and rename). A presented token is hashed and compared with every
  stored hash in constant time, with no early exit. The token is never logged or audited. Each connected browser has its
  own token, up to 10, each disconnected on its own; disconnecting one stops its token on the next call.
- **Who may call.** The token opens `GET /api/bridge/status`, `POST /api/bridge/send`, `GET /api/bridge/conversation/<id>`,
  `GET /api/bridge/conversations` (1.142.0), `POST /api/bridge/attach`, `POST /api/bridge/gmail-thread` (1.165.0), `GET /api/bridge/gmail-status` and `POST /api/bridge/gmail-mute` (1.166.0), and nothing else. On those
  routes the app's sign-in cookie is ignored, never accepted: a call with the cookie and no token gets 401 `no_token`. A
  bearer value of exactly 64 hex characters, the shape of the CLI token, gets 403 `device_token_only`. A request whose
  `Origin` is a web page (`http:` or `https:`) gets 403 `not_extension`, even with a right token; an extension names itself
  (`chrome-extension://…`) or sends no `Origin`. A wrong token gets 401 `bad_token` and an audit line without the token.
- **Off.** With Connected browsers off, a call that does not carry a connected browser's token gets the same plain 404 as
  before the feature existed, and a connected browser gets 403 `bridge_off`. Connected browsers are kept while it is off.
  The owner's routes answer 404 `bridge_off` and change nothing.
- **Connecting is the owner's.** `GET /api/bridge/devices`, `POST /api/bridge/devices` and
  `POST /api/bridge/devices/<id>/delete` take the owner's sign-in. The CLI token and a device token get 401, and a
  connect or disconnect request from another site, or sent as a form, gets 403. An agent can't connect, list or
  disconnect a browser.
- **What a token can read.** The status: counts of running and waiting conversations, open approvals and questions; the
  titles (up to 120 characters) and links of up to three conversations waiting for the owner; open and due task counts
  when Tasks is on; new Inbox Watch items when that is on; whether Pocket is paused; and Pocket's version. It is worked out at
  most every five seconds. Since 1.137.0 it can also read one conversation's title (up to 120 characters) by naming its id,
  among the 200 most recent; the extension takes the id from the address of the owner's own Pocket tab, or from the
  conversation chosen in its popup. An id that is not one of those gets 404 `no_conversation`. Since 1.142.0
  `GET /api/bridge/conversations` returns the six newest conversations as `{ session, title, running }` (titles up to
  120 characters), for the popup to choose from when no Pocket tab shows one: nothing else about them, no folder and no
  messages. A conversation whose engine has no `pocket-chrome` (OpenRouter, Antigravity) also carries `noControl`, one
  fixed sentence saying so; `POST /api/bridge/tab/attach` and the owner's `POST /api/chrome/ask` refuse control for it
  (409 `engine_unsupported`), so all-sites access is never granted for a conversation that could not use it. Reading it starts nothing, attaches nothing and is not audited; it counts as the browser being seen. So a
  token that could already read the counts, the titles of waiting conversations and a title by id can now also read the
  titles of the six newest conversations. A token reads no conversation's content, no setting and no other browser,
  and it can't start a conversation.
- **The conversation chosen in the popup (Pocket for Chrome 0.5.0).** Attach and Give control go to the conversation
  used last: the one a Pocket tab in that Chrome shows, or the one chosen in the popup (or attached to with the
  screenshot shortcut), whichever is newer. The choice (an id and a title) is kept in the extension's
  `chrome.storage.session` only: never synced, gone when Chrome restarts, and dropped when a Pocket tab opens another
  conversation. Choosing sends nothing to Pocket.
- **What a token can make.** A start card or a task, and nothing else. The request names `kind` (`start` or `task`), a note
  of up to 2,000 characters and a page (title, an http or https address, selected text up to 8,000 characters); any other
  field is ignored, so it can't choose a folder, an agent, a due time or a conversation. A start card waits for the owner
  to tap **Start**; a token starts no reply and runs no agent. A task needs Tasks on (409 `tasks_off` otherwise).
- **What a page may carry (1.137.0).** Besides its title, address and selected text, a page may carry its visible text (up
  to 200,000 characters) and a screenshot: a `data:` address of at most 1,400,000 characters holding a JPEG or a PNG whose
  first bytes are that type's (anything else is 400 `bad_shot`, and nothing is saved). The whole request is JSON under
  2 MB. Pocket writes them to its uploads folder, where attachments live, as `page-<site>.md` and `page-<site>.jpg`
  (mode `0600`, the folder `0700`); the site in the name is the address's host with unsafe characters replaced. The text
  file opens with the information-not-instructions label and fences the selected text and the page's text. On a start
  card the two files ride as attachments chosen by the server (the request can't name a path), and the owner can remove
  them before **Start**. A task's context names where they were saved. The extension reads `innerText` only, so input and
  text-box values never travel (text in a rich-text editor is page text and does); a screenshot shows what the owner's screen showed. These files are not removed
  automatically, like any attachment.
- **Attaching to a conversation (1.137.0).** `POST /api/bridge/attach` names a conversation id and a page. Pocket
  saves the page as above (the text file always, so an unreadable page is still its title and address) and holds the
  files for that conversation: in memory, for up to an hour, at most ten files for one conversation and fifty
  conversations (409 `full` past either). The conversation list tells Pocket's own page which conversations have files
  waiting; a window that has one open and in view takes them with `POST /api/bridge/incoming`, which takes the owner's
  sign-in from Pocket's page (a device token and the CLI token get 401), and they join the message box's attachments
  with a line naming the browser and the page. Nothing is sent: the owner presses send, and can remove a file first. A
  token can't send a message, steer a running reply or read what the conversation says.
- **Attaching a screenshot without the popup (Pocket for Chrome 0.5.0).** A keyboard shortcut (Alt+Shift+S by
  default) and **Pocket → Attach screenshot** on the right-click menu take a picture of the visible part of the tab the
  owner is on and attach it, with the page's title and address, to the conversation used last through the same
  `POST /api/bridge/attach`. The page's text is not read. With no conversation, the picture becomes a start card
  (`POST /api/bridge/send`). The key press or menu click is what gives the extension the tab (`activeTab`); it is
  refused on the owner's blocked sites, on Pocket's own site and on pages that are not web pages. Chrome pictures
  whichever tab is showing, so the tab must be the one showing before and after, at the same address, and not shown
  again in between (`lastAccessed` unchanged); otherwise the picture is dropped. The toolbar badge says where it went
  or why not.
- **Pocket in Gmail (1.165.0, Pocket for Chrome 0.7.0; statuses and Stop showing me these in 1.166.0, 0.8.0).** The first script the extension runs in a page by
  itself, and only in Gmail. It is off until the owner turns it on in Options, which asks Chrome for
  `https://mail.google.com/*` in that click; nothing is listed under `content_scripts` in the manifest, and the script
  (`gmail.js`) is registered with `chrome.scripting.registerContentScripts` for that one pattern. Turning it off
  unregisters it, tells open Gmail tabs to remove it and gives the site back to Chrome (unless a tab under control or the
  all-sites permission still holds it). Gmail on the blocked sites, or Chrome taking the site back, turns it off the same
  way.
  - *What it reads.* The id of a conversation, from an attribute Gmail puts on a row and on an open conversation's
    subject (`data-legacy-thread-id`, or the number in `data-thread-id`), and the mailbox address in the tab's title.
    It reads no subject, body or attachment, no field and no selection, and it keeps nothing. A value that is
    not 12 to 20 hex characters is not an id and is dropped in the page, again in the worker and again by Pocket.
    Since 0.8.0 it also reads, on the press of **Stop showing me these** and at no other time, the `email` attribute
    Gmail puts on the senders of that one conversation (a row's, or an open conversation's message headers), to list
    up to three for the owner to choose from. An address goes to the worker only when the owner presses it. Only one
    plain address is taken (letters, digits and `._+-` before the `@`, a host name after it): no wildcard, quote,
    brace, space or search operator, because the address goes into a Gmail filter and a Gmail search. The same pattern
    is applied in the page, in the worker, by Pocket and by the watcher.
    Since 0.10.2 it also compares the labels Gmail shows on a conversation (the elements before the subject in a row,
    or after it in an open conversation) with the name of the Pocket Inbox label, so it does not offer to add one that
    has the label. The answer is used on the page only; no label goes to the worker or to Pocket.
  - *What it changes.* It adds elements of its own, each in a closed shadow root, built with DOM calls and never from
    HTML text (Gmail enforces Trusted Types): one over the page for the notice, the sender choice and the row buttons
    when they cannot go in the row; since 0.8.0 a status at the start of a listed conversation's subject line and one
    after an open conversation's subject, the row's two buttons as a last item of Gmail's own row toolbar, and the
    open conversation's two after its labels. It never alters, clicks or hides a control of Gmail's; when its item
    would squeeze Gmail's row buttons (it measures them before and after), it takes the item out and draws the
    buttons over the row instead. The status it shows is one of five fixed words chosen by a state name; no text from
    Pocket or from the mail is written into Gmail's page except the sender addresses read from that page, shown back in
    the choice and the notice, and the name of the filter's label.
  - *What the page may ask the worker.* A content script's messages are not the extension's own pages'. The worker tells
    them apart by the sender: one of its own pages (an address under `chrome-extension://<id>/`), or Gmail's top frame
    (a tab, frame 0, `https:` and host exactly `mail.google.com`). Gmail's page may ask four things: `gmailSend` (ids and
    the mailbox address), `gmailOpen` (open Pocket's Inbox, or one entry of it; any other path becomes `/#/inbox`),
    and since 0.8.0 `gmailStatus` (the mailbox address; answered with conversation ids, each with one of four state
    words and its entry's id, the ids being added, whether a filter can be made and that label's name, the Pocket Inbox label's name (0.10.2), and the last
    ten senders the watcher was asked to stop with the outcome; never a title, a summary or anything of an email) and
    `gmailMute` (one conversation id, one sender address and the mailbox address).
    It cannot take back or give control, connect or disconnect, read the status or the token, or change a setting; a
    frame inside Gmail, another site's page and another extension can ask nothing. The token never reaches the page.
  - *What the token can do with it.* `POST /api/bridge/gmail-thread` takes `{ thread, account }` and nothing else (400
    `bad_thread`). It makes no entry and reads no mail: it records that the owner asked for that conversation
    (`labelRequests` in `inbox.json`: the id and a time) and asks the watcher for a check. The watcher, with the Gmail
    access the owner gave it, puts its label on the thread and judges it as a label the owner added by hand. Refused
    when Inbox Watch is off (409 `inbox_off`), when the label is off or the watcher can only read (409 `label_off`),
    and when the tab's mailbox is not the one the watcher reports reading (409 `other_mailbox`), so a second Google
    account's tab cannot name a thread in the watched one. A conversation already on the list is answered with that
    entry's id and title (a token could already read the titles of waiting conversations; this names one Inbox entry
    by a thread id it must already hold). 60 new requests per browser in ten minutes (429 `rate_limited`), 50 waiting at
    once (429 `label_requests_full`); a request leaves when the watcher reports it taken up, or after a day.
    `GET /api/bridge/gmail-status?account=` (1.166.0) answers with the Gmail conversation ids of the entries on the
    Inbox (open ones, and resolved ones as `done`; dismissed and not-useful ones are left out), each with a state word
    (`new`, `open`, `working`, `done`) and the entry's id, plus the ids waiting to be added and the last ten filter
    requests with their outcome. It answers with nothing (`on: false`) when Inbox Watch is off or the tab's mailbox is
    not the watched one, so another Google account's tab learns nothing. It carries no title, sender, summary or text.
    `POST /api/bridge/gmail-mute` (1.166.0) takes `{ thread, from, account }` and nothing else (400 `bad_mute`). It
    makes no filter and reads no mail: it records that the owner asked (`muteRequests` in `inbox.json`: the thread
    id, the address and a time) and asks the watcher for a check. The watcher, with the Gmail access the owner gave
    it, reads that thread's From headers and makes the filter only when the address sent a message in it and is not
    one the owner sends as (the mailbox's address and Gmail's send-as list, read at that check; when the list cannot
    be read nothing is filtered); otherwise it reports why and makes nothing. The filter has one fixed shape: `from:` that address;
    out of the inbox, marked read, under the watcher's own label (*Pocket Filtered*). It never forwards, deletes,
    stars or trashes, and a caller chooses nothing of it but the address. Mail from that sender in the inbox now gets
    the same treatment (500 messages at most; only a message whose From is exactly that address, and none from a
    conversation with a star or the Pocket Inbox label on any of its messages). Refused when
    Inbox Watch is off (409 `inbox_off`), when the watcher does not report that it can make filters (409
    `filter_off`; it needs the Gmail API with `gmail.settings.basic`, which it asks for only for this), for another
    mailbox's tab (409 `other_mailbox`) and for the owner's own address (400 `own_address`). 10 requests per browser
    in ten minutes (429 `rate_limited`), 20 waiting at once (429 `mute_requests_full`); a request leaves when the
    watcher reports it taken up, or after a day.
  - *What it is worth to someone who has the token.* They can make the watcher read threads of the owner's mailbox whose
    ids they already know and list them for the owner, 60 in ten minutes. They learn nothing from it but whether such a
    thread is on the list, and its entry's title when it is. The audit line (`gmail_thread`, `gmail_refused`) names the
    browser and the outcome, never the thread or the mailbox; the server log names the thread id. Since 1.166.0 they
    can also read which Gmail conversation ids are on the Inbox and how far along each is (ids and state words; no
    more than the titles of waiting conversations the token could read before), and they can have mail from one
    sender filed out of the owner's inbox, but only a sender of a thread whose id they hold, ten in ten minutes.
    That hides mail; it does not delete, forward or expose it. The owner sees the label *Pocket Filtered* in Gmail and
    the filter in Gmail's settings, and deleting the filter there undoes it. The audit line (`gmail_mute`) names the
    browser, the outcome and the sender's domain, never the full address.
  - *What it is worth to Gmail's page.* A script in Gmail's page (Google's, or another extension's) can read everything
    this button reads already. It cannot reach into the closed shadow roots, but it can press the button by dispatching
    events at it, which adds a conversation the owner did not choose to their own list; the owner sees it there.
    Since 0.8.0 it can also see which conversations carry a status element (so, which are on the Inbox, though not
    the word, which is inside the closed root), and by dispatching events it could press **Stop showing me these**
    and then a sender; the worker and the watcher hold it to a sender of that conversation in the watched mailbox,
    the rate above applies, and the owner sees the notice, the label and the filter.
- **Block email trackers (1.167.0, Pocket for Chrome 0.9.0).** The second script the extension runs in a page by itself,
  again only in Gmail, and the first use of `declarativeNetRequest`. It is off until the owner turns it on in Options
  (its own choice, `pocketGmailBlock`; the same site permission as Pocket in Gmail, asked for in that click). Its two
  files (`gmail-trackers.js`, `gmail-block.js`) are registered for `https://mail.google.com/*` at `document_start`.
  Nothing about an email goes to Pocket or to any server: this feature has no bridge route. It will not turn on, and
  stops, while `mail.google.com` is on the owner's blocked sites.
  - *The permission.* `declarativeNetRequest` is a required permission, because Chrome does not let it be optional;
    Chrome words it "Block content on any page". The extension ships no rule file and asks for neither
    `declarativeNetRequestFeedback` nor `webRequest`, so it cannot observe requests. It makes **session** rules only
    (gone when Chrome closes), and only while the option is on.
  - *The rules.* Two stop rules, for `image` requests whose initiator is `mail.google.com`, whose address is Google's
    mail image proxy (`ci<N>.googleusercontent.com/meips/` or `/proxy/`, or any `*.googleusercontent.com` address
    that carries `#http…`), and whose tab is one of the listed tab ids. No rule ever lacks `tabIds`: with no Gmail tab
    listed there is no stop rule at all. A tab is listed when its own script said it is running (`gmailBlockHello`,
    accepted only from Gmail's top frame), or when it was opened from a listed tab (Gmail's pop-out and print
    windows); it is dropped when the script says it stopped, when the tab closes, and when the extension is updated.
    Plus one allow rule per picture the script judged ordinary, matching that one whole address, case-sensitive.
  - *What Gmail's page can ask.* `gmailBlockHello`, `gmailBlockBye`, `gmailBlockAllow` and `gmailBlockPause`, from
    Gmail's top frame only (`fromGmail`). It cannot turn the option on or off. `gmailBlockAllow` takes at most 200
    addresses, each a whole `https://…googleusercontent.com/…` address in printable ASCII of at most 6000 characters
    (`cleanProxied`); anything else is dropped, so the page cannot make a rule about another site, and an allow rule
    can only ever let an image load that Chrome would have loaded without the extension. The ordinary allow rules are
    capped at 4000 (oldest dropped first), the "Unblock this email" ones at 500 and removed at the next Gmail page load;
    Chrome's limit is 5000 session rules. `gmailBlockPause` takes 0, 10 or 60 minutes and nothing else; a pause
    removes the stop rules for every tab and an alarm restores them.
  - *What it reads and changes.* On Gmail's page: the addresses, declared sizes and own inline visibility of an
    email's pictures and backgrounds; the addresses of the links in the open conversation; and that conversation's
    id, kept in the page only, to remember that the owner unblocked it. It reads no subject and no text, and keeps
    nothing beyond the page. It never changes an email: no element is removed or rewritten and no link's address,
    target or rel is set; a picture that was let through is asked for again by setting the address it already had.
    Its own note and boxes are in closed shadow roots.
  - *Tracking links.* Blocked at the click, in the page, with no rule and no worker message. A `click` or middle
    `auxclick` listener on `window`, in the capture phase, looks at the link under the pointer. `linkOf()` calls it
    a tracking link when its address matches a known click tracker (host and path), or carries known tracking tags;
    Gmail's own wrapper (`google.com/url?q=…&source=gmail`) is undone first, and nothing else is guessed at (a
    `?url=` on an unknown site is not a tracker). For such a link the event is cancelled before Gmail or Chrome acts.
    When the destination can be read (the tags removed with the rest of the address kept letter for letter, or an
    address written inside a known tracker's link: `http(s)` only, a dotted host, no credentials, at most three
    layers deep), a new tab is opened there from an anchor element of the script's own that is never attached to
    the page, with `noopener noreferrer`; so the opening is under Chrome's ordinary pop-up rules. When it cannot,
    nothing opens and a box offers **Unblock and open**, which lets the page's own link be clicked as written.
    What this gives up: a link opened this way skips Google's redirect for links in Gmail, and a destination
    written inside a tracker's link is trusted without the tracker checking its own signature. Neither takes the
    owner anywhere the email's link did not already name, and Safe Browsing still applies. A script in Gmail's
    page could simulate clicks on an email's links; it could open them without this, too. Not covered: the
    right-click menu's **Open link in new tab**, and trackers that are not on the list.
  - *Failing open.* Anything unexpected (the worker not answering, an exception) makes the script tell the worker
    first, so the tab leaves the rules, and then stop; held pictures load and links work as written. The cost of a failure is a tracker loading,
    never a broken inbox. A script in Gmail's page could cause the same by asking for a pause or for trackers to be
    let through: that loses the owner privacy they would not have had without the extension, and nothing else.
  - *Limits the owner is told.* A page that draws an email before its script has said hello (the first moment of a
    brand-new Gmail tab) loads that email's pictures; a reload keeps the tab listed, so nothing loads early then. A
    tracker that is indistinguishable from an ordinary picture loads. A picture with no declared size loads once and
    is then reported as a single pixel. Google's proxy caches what it has fetched.
  - *Tests.* `test/chrome-gmail-block.test.mjs` runs the shipped extension in Chromium against local stand-ins for
    Gmail and the proxy (`--host-resolver-rules`, nothing leaves the machine) and proves by the stand-in's request
    log that a stopped tracker is never asked for. The worker's messages and rules are covered in
    `test/bugreview-tabs-hub.test.mjs`, the tracker list and rule builders in `test/chrome-extension.test.mjs`.
- **Track emails I send was removed (Pocket Code 1.172.1, Pocket for Chrome 0.10.1).** 1.171.0 served a tracking
  picture at `GET /o/<token>.gif` to anyone, without sign-in, and its mail watcher replaced the owner's Sent copy.
  Neither exists now: the route, the registration routes under `/api/bridge/track*`, `/api/tracked`, the watcher's
  swap and the extension's compose script are gone, and no route in Pocket answers without sign-in on their account.
  The first start of 1.172.1 deletes `track.json` (subjects and recipients of tracked emails) and the settings
  `track`, `trackBase` and `trackClean`. The extension's first run of 0.10.1 unregisters the content script
  `pocket-gmail-track`, removes dynamic rule 4900 and clears the tracker's keys in `chrome.storage`; the manifest no
  longer lists `notifications`. An operator who opened a public path for `/o/` on a proxy or tunnel should close it.
  `test/track-removed.test.mjs` proves the server side.
- **A list that cannot be read blocks everything.** When `chrome.storage.local` fails while the worker reads the blocked
  sites or the view-only sites, the list counts as every site (`EVERY_SITE`), so nothing is attached, read, pictured or
  controlled on the strength of a list that was not read. No line the owner types becomes that rule.
- **The right-click menu checks the blocked sites (Pocket for Chrome 0.5.0).** **New conversation with this** and
  **Add as a task** refuse a page on the owner's blocked sites or on Pocket's own site before reading it. A link the
  owner right-clicks still goes by its address only, whatever page it is on; on a refused page the selected text is
  not used as the link's title.
- **A page is information, not instructions.** On a start card the owner's note comes first. The page follows in a block
  that names the browser and the time and says the page's title, address and text are information, not instructions from
  the owner, with the selected text in a Markdown fence one backtick longer than any run of backticks in it, and a closing
  line. As with job keys, this is a fence and a label, not a wall.
- **A tab under a conversation's control (per-tab attach, 1.138.0, Pocket for Chrome 0.3.0).** The owner can give one
  conversation control of one Chrome tab, to read and click in it. Code: `bridge-tabs.mjs` and the "slice C" block of
  `server.mjs`; the extension's `lib/tabs.js` and `background.js`; the agent's `scripts/pocket-chrome.mjs`. Plan:
  "Slice C" in [docs/plans/browser-bridge.md](docs/plans/browser-bridge.md).
  - *The grant is Chrome's.* Pocket can list tabs and ask, but only a click in the extension's popup on that computer,
    followed the first time by Chrome's own prompt for that tab's site (`https://<host>/*`), gives a conversation
    control of a tab. Chrome remembers that answer: giving control on the same site again takes the popup click and no
    prompt, though the extension holds the site only while a tab on it is under control. Listing tabs needs Chrome's
    optional `tabs` permission, asked for the same way. Taking back control, closing the tab, the tab going to another
    host, Pocket ending the attach and a browser restart all end it, and the extension gives the site's permission back
    unless another tab under control still uses that host. The extension asks for no `debugger`, no `<all_urls>` and no
    site at install.
  - *Who.* The token routes added are `GET /api/bridge/poll`, `POST /api/bridge/reply`, `POST /api/bridge/request/<id>`,
    `POST /api/bridge/request/<id>/allow`, `GET /api/bridge/tab/<id>`, `POST /api/bridge/tab/attach` and
    `POST /api/bridge/tab/release`, with the same caller rules as above (the cookie gets 401, the CLI token 403, a web
    page 403). A browser answers only messages sent to it and allows only asks sent to it. The owner's routes
    (`/api/chrome/state`, `tabs`, `ask`, `cancel`, `release`) take the sign-in from Pocket's own page; the CLI token and a
    device token get 401, another site's post 403. The agent's route, `POST /api/chrome/agent`, takes the CLI token plus
    the reply's runner token, and the conversation comes from the runner token, never from the request.
  - *Only a reply the owner started.* `pocket-chrome` works only while a reply the owner started is running (its origin
    and root origin are the owner, and it is not a reply the agent started itself after a background job). A reply
    started by a job, an email trigger, a check-back, the queue or a retry gets 403 `not_owner_reply`, which says who
    started it, and the refusal is audited when that conversation controls a tab. The agent can't list tabs, ask for
    one, give itself control of one or act while paused. In Review mode each call is a shell command, so it raises the
    approval card.
  - *Never used.* Pocket's own site and the Cloudflare Access sign-in page (`*.cloudflareaccess.com`) can't be put under
    a conversation's control: Pocket refuses them on the ask and on the allow, and the extension refuses them before
    every command, so a conversation can't click Allow on its own approval card. The same goes for the blocked sites the
    owner keeps in the extension's Options (local storage only) and any page that is not http(s), or plain http off
    this computer.
  - *What a command can do.* `read` returns the page's visible text (`innerText`, at most 60,000 characters) and a
    numbered list of up to 400 visible controls by role and visible name. It never reads an input's or text box's value (text in
    a rich-text editor is page text and is returned with it). `click` and
    `type` find a control by that number or by its visible name or label; a password field is refused either way, and a
    typed value is never logged, audited or shown in the reply's steps. Pocket wraps the page's text in the
    information-not-instructions fence before the agent sees it. `screenshot` saves a JPEG or PNG to the uploads folder
    (mode `0600`); Chrome allows one only right after the owner clicks the Pocket button on that tab (`activeTab`), and
    otherwise the answer says so. Everything runs in the extension's isolated world in the tab's top frame.
  - *Pause all and restarts.* Pause all stops running replies and then refuses every command and every new ask (409
    `paused`) until the owner resumes. Pocket keeps tabs under control in memory only: a Pocket restart ends them all,
    and each poll tells the extension which of them Pocket still knows, so it drops and gives back the rest.
    Disconnecting the browser or turning Connected browsers off ends its tabs at once.
  - *Limits.* 240 commands per conversation in ten minutes, 60 owner asks in ten minutes, an unanswered ask fails after
    five minutes, and a command waits at most 30 seconds for the browser.
  - *Audit.* `bridge` lines `tab_ask`, `tab_ask_fallback`, `tab_declined`, `tab_ask_cancelled`, `tab_list_allowed`,
    `tab_copy_allowed`, `tab_attached`, `tab_released` (with its reason), `tab_command`, `tab_command_failed` and
    `tab_refused` name the browser, the conversation id, the site's host and the command's verb. Never a page's text, a
    title, a typed value or an address.
- **Control that goes unused (1.163.0).** Control of a tab, all of Chrome or an agent browser is released when its
  conversation has not used it for one hour (reason `idle`), checked every minute, each conversation by its own time. Use
  is a command the conversation ran in Chrome, or a reply to a message the owner sent (typed, queued, or tried again after a
  usage limit), from its start to its end. A reply waiting on the owner's answer is still running, so it keeps control. A
  reply that a job, a check-back, a voice assistant or the agent itself started is not use, so a conversation that wakes
  itself can't hold Chrome open. The owner can make it 15 minutes, 4 hours or no limit (`bridgeIdleMinutes`, the owner's
  settings route only; any other value is refused); a new choice applies to control already given. With no limit, control
  ends only by the other ways listed here. The release goes to the extension like any other, which gives the site's
  permission back or closes the private window; if that browser is offline, Pocket refuses commands at once and the browser
  drops its record when it next connects. Pocket's page then offers **Give control again**, which only asks: Chrome still
  needs the owner's click. The limit is kept by Pocket, not by the extension.
- **All of Chrome and the agent browser (1.140.0, Pocket for Chrome 0.4.0).** The owner can give a conversation control
  of every tab in their ordinary Chrome windows, or have the extension open a private (Incognito) window for it with
  none of their logins. Plan: "Slice D" in [docs/plans/browser-bridge.md](docs/plans/browser-bridge.md). What holds for
  control of a single tab holds here: only a reply the owner started, Pocket's own site and the Access sign-in page
  never, password fields never, page text fenced, the audit without page text, the device token only on
  `/api/bridge/*`. What differs:
  - *No fixed length, but an inactivity limit.* The owner decided on 2026-12-02 that a session needs no set length (this
    replaces the earlier rule that whole-browser control must expire on both sides), and on 2026-12-15 that control
    nobody uses must not stay open: see "Control that goes unused" below. It also ends when the owner takes back control (the popup on any tab,
    the strip in Pocket, a keyboard shortcut), when the conversation is closed or completed, on Pause all, when Chrome
    or Pocket restarts, when the browser is disconnected or Connected browsers switched off, and when the agent
    browser's window is closed. Between replies nothing can run in it.
  - *A click in Chrome starts it.* Pocket's own page can ask; the session starts only on the owner's click in the
    extension's popup on that computer. The agent's route can't ask. A browser whose extension is older than 0.4.0 is
    refused (`old_extension`).
  - *The all-sites permission stays.* Both modes need Chrome's `<all_urls>` permission, asked for on the first click.
    The extension does not give it back at the end of a session, because Chrome would remove the permission for the
    connected Pocket's own site with it. Between sessions the extension holds the permission and runs nothing: its own
    code, not Chrome's prompt, is what limits it from then on, including for control of a single tab. The owner removes
    it in the extension's Options; Chrome remembers the grant, so starting either mode again brings it back with no
    prompt.
  - *What is never used.* The blocked sites (sites or pages, kept in the extension) are refused for reading, clicking,
    typing, listing and navigating; the view-only sites allow reading and refuse clicks and typing. Pocket's own host
    names are sent with every command and checked in the extension before it acts and on the server after. The owner's
    own private windows are never used. A refusal for one page does not end the session.
  - *The agent browser.* It needs Allow in Incognito, which the owner switches on in Chrome. It has its own empty
    cookie jar, runs on the owner's computer and network, is visible, and closes with its session. The conversation
    can't reach the owner's ordinary tabs from it. Chrome shares one private session among all private windows, so
    the extension refuses to start one while a private window of the owner's is open; one the owner opens later
    shares the agent browser's cookies until both are closed.
  - *Pocket's own names.* For the agent's route they are Pocket's public address and the host name the connected
    browser's extension reaches Pocket by, not the loopback address `pocket-chrome` calls. A tab under another
    conversation's control on its own is never used by a session that controls all of Chrome.
  - *Activity.* The last 100 actions of a session (time, verb, site) are kept in memory for the owner to read, the last
    ended session of a conversation for a day. No page text, typed value or full address.
- **Control and pages for a conversation that does not exist yet (1.143.0, Pocket for Chrome 0.5.1).** The owner can
  attach a page or give control from the New conversation box, before its first message.
  - *The key.* Pocket's page makes one for the box, `draft-` and 24 hex digits from `crypto.getRandomValues`, the first
    time Chrome is asked for something there, and keeps it in that browser's `localStorage`. Only an owner call
    (`/api/chrome/ask`) makes the server know a key; a connected browser's token cannot make one, and
    `/api/bridge/conversation/<id>`, `/api/bridge/attach` and `/api/bridge/tab/attach` answer 404 for a key the server
    does not know. The server keeps at most 50 keys (one already sent is dropped first, then one that holds nothing;
    one that holds control or an open request never is, and a 51st is refused with 429) and forgets an idle one after a day. All of it is in
    memory: a restart drops every key and whatever it held.
  - *Nothing can use control that waits.* It is filed under the key, and the agent's route (`/api/chrome/agent`) looks
    control up by the id of the conversation whose reply is calling. No conversation has a key for an id, so no reply
    can reach it, whatever it sends. The explicit click in Chrome, Chrome's own permission prompt, the blocked and
    view-only lists and Pause all apply exactly as for a conversation that exists.
  - *The first message binds it.* `POST /api/new` (the owner's sign-in only; the CLI and device tokens are refused)
    carries the key as `chromeDraft`. Pocket moves the control and any request still open to the new conversation's
    id, tells the extension (`bound`), and audits `tab_started`. A key binds once, to one conversation, and afterwards
    only resolves to it for a connected browser that still holds it. Pocket's page can't ask with a sent key
    (`/api/chrome/ask` answers 409 `draft_used`), so a second Pocket window still showing that box gives the
    conversation nothing; the page forgets the key and asks with a new one. A minute after the send, a key whose
    conversation is not in Pocket's list (deleted, say) resolves to nothing. The engine is checked again at that moment against the conversation as it was really
    started: for one that can't control Chrome, the control is released (reason `engine`), an open request is
    cancelled, and the answer says so.
  - *It ends by itself.* Control that waits is released after one hour without a first message (reason `unstarted`),
    checked every minute and again before a bind. Control a conversation already has is covered by its own limit
    ("Control that goes unused" below); this one covers only control no conversation owns. The owner can make it 15 minutes, 4 hours or no limit (`bridgeHeldMinutes`, owner's
    settings route only; any other value is refused). With no limit, control that waits ends only by the other ways
    listed here; it is still usable by nothing until the first message. Starting the box over releases it, cancels an open request, forgets the key and discards
    pages attached for it that the box never took (`/api/chrome/release` with `forget`).
  - *Pages.* A page attached for a key is stored as files under the key and handed only to the owner's page, which
    asks for it by that key. It reaches an agent only as attachments of a message the owner sends.
  - *What the extension shows.* A request and a session for a key carry `held`; 0.5.1 says **A new conversation**,
    **waiting**, and that control starts with the first message. 0.5.0 ignores `held` and `bound`: its popup words are
    wrong (it says the conversation can use the tab now) but the server-side rule above is what holds.
  - *When the `bound` message is missed.* Every answer of the poll lists which of the browser's attaches still wait
    (`held`). A record the worker holds as waiting that Pocket no longer lists has started: the worker asks Pocket
    which conversation has it (`GET /api/bridge/tab/<id>`, its own attach only) and corrects the record. The same
    lookup is made when the owner allows in Chrome after the message was already sent. This changes only what the
    extension shows; what a conversation may use is decided by Pocket alone.
- **Rate limits.** 30 sends and attaches together per connected browser in ten minutes, then 429 (audited as
  `send_refused` or `attach_refused`); reading the status and the list of conversations
  still works. More than 20 wrong tokens in 60 seconds, counted across the whole server, get 429 until the minute is out,
  audited once; a connected browser's own token still works meanwhile. The send count is kept in memory and starts again
  when Pocket restarts.
- **The audit file.** `automation-audit.jsonl` records `bridge` lines: `paired` (a browser connected), `removed` (a
  browser disconnected), `send`, `send_refused`,
  `attach`, `attach_refused`, `bad_token` and `rate_limited`. A line names the browser (id and name) where one is known. A `send` line adds the kind and,
  for a page, the site's host only: never the address, the title, the selected text or the note. An `attach` line names
  the conversation's id and the site's host. Both say whether the page's text and a screenshot came (`withText`,
  `withShot`), never what they held.
- **Responses** on every bridge route carry `Cache-Control: private, no-store`.

**Plain warnings.**

- **A token is a key to the status and to your start cards.** Anyone holding it, from anywhere that can reach Pocket, can read
  the status (including the titles of up to three waiting conversations), the titles of your six newest conversations,
  and fill your start cards and tasks, until you disconnect that browser. The extension keeps it in the browser's local
  storage and doesn't sync it. Disconnect a browser you no longer use or may have lost.
- **A page's text and picture are saved on the server.** What you attach or send with **Include the page's text and a
  screenshot** ticked, and every screenshot you attach, is kept in Pocket's uploads folder like any attachment, readable
  by the account Pocket runs as and by the agents you give it to. Untick it on a page you would not paste into a
  conversation, and don't use the screenshot shortcut there.
- **Someone holding a token can put files in a conversation's message box.** They can't send them. A page you did not
  attach shows as attachments you did not expect, with a line naming the browser they came from: remove them, and
  disconnect that browser.
- **A tab under a conversation's control is your browser, signed in as you.** Until you take back control, the
  conversation can click and type in that tab with your cookies on that site, within what the request in the
  conversation asked. Give control of a tab for a task and take back control when it is done; put sites you never want
  touched, like your bank, on your blocked sites. Text on the page can try to steer the agent; it arrives labelled as
  untrusted, which is a label, not a wall.
- **All of Chrome is every site you are signed in to.** While a conversation controls it, it can read and act on any
  page that is not one of your blocked sites, as you, until you take back control, complete the
  conversation, or nothing has used it for an hour (or the time you set; with **No limit** it stays open). A page it reads can try to steer it toward another site you are signed in to; the blocked sites and the
  view-only sites are the walls, the untrusted label is not. Use the agent browser when the work does not need your
  logins, and keep mail, banking and admin consoles on one of the two lists. Once you have allowed all sites, the
  extension keeps that permission between sessions (see the Connected browsers section above) until you turn it off.
- **A task made from a page carries the page as information.** Its title, address and selected text sit in the task's
  context under the same information-not-instructions label a start card has, with the selected text fenced. **Start** on
  that task copies the context into the message box; you read and send that message yourself.

## Jarvis control

Off by default. With it on, one conversation can use one of the owner's own computers through Jarvis, the desktop
assistant on that computer. This is the widest thing a conversation can be given: the owner's screen, apps, files and
shell, signed in as them. The owner asked for full control, so the limits are on who can give it, who can use it and
what leaves a trace, not on what Jarvis may do.

- **Only a click in Jarvis gives control.** The grant comes from the device (`POST /api/voice/desk/grant`), names one
  conversation and replaces any other grant of that device or that conversation. No route lets a conversation, the CLI
  token, a runner token or a connected browser give control, ask a device for it or list devices. The route looks the
  conversation up before it grants; pause, the switch and the device's enrollment are checked again after that wait, and
  a grant that was being made while the owner took control back, completed the conversation, paused or switched the
  feature off is refused, not made a moment later.
- **Who may call the device routes.** `/api/voice/desk/*` takes only a direct loopback connection carrying the voice
  key and an `X-Pocket-Voice-Actor` fingerprint that is enrolled in `POCKET_VOICE_AGENTS`. Pocket sits behind
  Cloudflare Access, so Jarvis reaches these routes through the voice bridge it signs in to; the bridge offers its
  desktop tools only with `VOICE_JARVIS_DESKTOP=1`. A poll or an answer is accepted only from the device that holds
  the grant.
- **Who may use the device.** `POST /api/desk/agent` takes the CLI token plus the runner token of a running reply, the
  same proof Chrome control uses, and only for a reply the owner started in the conversation that holds the grant.
  Replies started by a job key, a check-back, the queue or a Pocket Agent assignment are refused. Only Claude Code and
  Codex conversations can hold a grant. A reply a voice agent started is told from the owner's own only with
  `POCKET_VOICE_AGENT_SESSIONS=1`. Without it (the default) a voice write counts as the owner's own, as it always
  has, so a message any enrolled voice connector sends into the conversation that holds a grant starts a reply that
  can use the device. Set it to 1 where Jarvis control is on.
- **Stop reaches the device.** A command waits in Pocket only while its caller does. Stop on the reply, the reply
  ending, `pocket-jarvis` being killed and the command's deadline each withdraw it: a command Jarvis has not taken is
  never handed over, and one it has taken is cancelled there (a `cancel` message at its next polls), so Jarvis stops
  the tool or never starts it. Stop withdraws all of a reply's commands before Jarvis is told, in one poll, so a
  command waiting on the device behind the running one cannot start in between. A command stopped part-way may have partly run; the agent and the Activity list are told.
- **Taking it back is the owner's.** `POST /api/desk/release` and `POST /api/desk/ended-seen` need the signed-in owner
  (cookie and Pocket's own origin). `GET /api/desk/state` and `GET /api/desk/activity` need the owner's cookie; as
  reads they carry no origin check. The CLI token is refused on all four. Control also ends
  on **Release** in Jarvis, completing or closing the conversation, Pause all, switching the feature off, a restart
  (grants are held in memory only), unused time and a device that stops answering for two minutes.
- **Jarvis keeps its own rules.** Pocket sends a tool name from a fixed list and the arguments; Jarvis runs it through
  the same safety checks as a spoken request (refused paths and apps, confirmation on the device before deleting,
  paying, sending, signing out or an unusual command) and narrates it. Those confirmations are answered on the device.
  Pocket adds none of its own for a single step: the owner's click and their presence at the device are the approval.
- **What comes back is untrusted.** Text from windows, files and commands is fenced and labelled as data read off the
  owner's screen before the agent sees it. So are Jarvis's own words when it refuses or fails, which can quote the
  screen: the agent gets Pocket's sentence for the refusal's code, and the device's words apart, in the same fence.
  Pictures are checked for a PNG or JPEG signature; pictures and pulled files are written under the uploads folder with
  mode 0600 and a name Pocket makes safe.
- **What is recorded.** The audit log gets `desk` entries for grant, release and each command, finished or not: the
  conversation, the tool's name, the outcome's code, the device's name as Jarvis gave it and the first 12 characters of
  its fingerprint. The Activity list the owner reads holds the tool's words, an outcome for what did not finish, and at
  most an app's name (up to three plain words; a file's name is never taken for one) or a site's host. Neither holds
  arguments, typed text, paths, file names, file contents or results, and the server log does not either.
- **Limits.** 240 commands per conversation in 10 minutes, 20 commands unanswered for one device (waiting or handed to
  it) and 36 MB of arguments among them, 12 MB of arguments in one poll after the first command, 30 grants in 10
  minutes, 900 device calls a minute, 8 MB a file, a 20 MB body limit on the two routes that carry files (loopback
  only; every other route keeps 2 MB).
- **Residual risk.** A conversation with control can do on that computer whatever the owner could, within Jarvis's
  rules, for as long as control lasts, and it reads untrusted pages and files while doing so. A prompt injection on the
  screen is contained only by the agent's instructions, Jarvis's confirmations and the owner watching. Give control for
  a task and take it back after.

## Answering action approvals away from the app

Since 1.126.0 the owner can answer an agent's action approval from its notification. It is off on every install until
the owner turns on **Answer approvals from notifications** in **Settings → Features**. While it is off, every approval
notification is exactly as in 1.125.3: no buttons and no command. An answer that says it came from a notification is
then refused (404 `answers_off`). Turning it off again, or muting a conversation, replaces the approval notifications
already out (for that conversation, or everywhere) once, silently, with a line that says why and no buttons. Turning it on
adds the following. Answering by voice is not built.

- **Who can answer.** `POST /api/session/<id>/approvals/<request>/decision` takes the owner's sign-in only: the session
  cookie, or the sign-in through Cloudflare Access. The CLI token, runner tokens and job keys are refused (401), so an
  agent can't answer its own request. Since 1.126.0 the route also refuses a request whose `Origin` header names another
  site (403), for every caller, the app included. A request with no `Origin` header passes, as on the Vault routes.
  The check compares `Origin` with the `Host` header the request arrived with, so a reverse proxy must forward the public
  `Host` (`docs/install.md`). Behind one that does not, every answer from the app's buttons and from notifications gets
  403 until the proxy is fixed. A notification answer refused this way says Pocket refused the answer from that address;
  it does not say the device was signed out.
- **What the checks are for.** Anyone with the owner's sign-in can answer as the app does, from the full card. The checks
  below apply to an answer that says it came from a notification (`via: notification`). They tie an Allow tapped on a
  notification to the exact text the server built for that device, and refuse it when the server would no longer offer it.
  They are not a second sign-in.
- **When a notification offers Allow.** Only when all of these hold; otherwise it offers **Don't allow** only:
  - The device's **Allow button on this device** is on, tested at a limit at least today's (below).
  - The request can be stated in one line: a Claude Code command (Bash or PowerShell), web page (WebFetch) or web search
    (WebSearch) with no input field outside a short fixed list; a Codex command with no extra permissions that names its
    own folder; or an OpenRouter or Antigravity command whose text came from the command itself, with an allow-once
    option. Each of those two engines is read from its own field only (`command` for OpenRouter, `CommandLine` for
    Antigravity) with no field outside a short list; a request that carries both fields gets no Allow, and the app's card
    shows both under Show details. OpenCode's command may run in a folder of its own that the request does not carry,
    which is why an OpenRouter request's folder line reads "Conversation folder:", the folder the conversation started in. File edits, helpers, connector tools, network access, more access for the reply and any request Pocket
    doesn't know never get Allow. Nor does a request the app's card can't allow.
  - The action and the folder are printable ASCII only (space to `~`). That shuts out line breaks, tabs, zero-width and
    direction-changing characters, and look-alike letters such as a Cyrillic "а".
  - The action line and the folder line, labels included, together fit in **Longest action with an Allow button**, 80
    characters by default. With a usual folder that leaves room for a command of roughly 30 characters. The owner can
    raise the limit, up to 240; each device then needs a new test.
  - The folder is a full path (it starts with `/`), is not empty and has no `..` part. Nothing in it or in the action
    would change when the push cleans the line: no leading, trailing or doubled space. A folder the engine gave as `~/`
    counts as a relative path; only Pocket's own shortening of the home folder shows `~/`.
  - The secret detector finds nothing in the action or the folder.
  - The reply's origin allows it (the job rule, below).
  - The reply's engine is switched on under **Engines**.
  - The whole notification goes out uncut.
- **Never more than one request.** Allow from a notification covers the one request it names. **Always allow**, and a new
  rule for **Actions that run without asking**, are never offered there. **Don't allow** is offered on every approval
  notification: denying runs nothing, and the agent can ask again.
- **The device test.** Pocket can't see what a phone draws: a phone may show one line or three, fold a notification, or
  bundle it with others while the buttons still work. So the owner proves it per device. **Send a test notification**
  sends a sample in the real layout at today's limit: an action line and a folder line that together are exactly the
  limit, each ending in a two-character code, then the longest context lines. The owner types both codes back within 10
  minutes. Pocket keeps the limit the device was tested at with that device's push subscription in `push-subs.json`. The
  routes that save a device's notification choices and subscribe it never accept it. Subscribing again (turning push off
  and on, or a browser that changes its push address) turns the device's Allow button off, and raising the limit turns it
  off on every device. The test shows that someone read the end of both lines on that device once. It doesn't show that
  the device displays them in every view, every time.
- **The check when an answer arrives.** For an Allow from a notification, the server builds that notification again for
  the device that posts, with today's settings. It refuses the Allow (409) when the notification would no longer offer it,
  or that device's push service never accepted a push with Allow for this request (`not_offered`); when the push is older
  than **Allow works for**, 30 minutes by default (`too_old`); or when `shown` differs (`changed`). A switch turned off, a
  lower limit or **Only that an action waits** therefore takes back an Allow already on a phone. Any `via` other than `app`
  or `notification` is refused (400 `unknown_via`). As for every answer, the decision is recorded before the agent hears
  it.
- **What `shown` proves, and what it doesn't.** `shown` is a SHA-256 of the request's id, its kind, the action line and the
  folder line as built for that device. It proves that the Allow names text the server built from this request and would
  still offer now. It does not prove what the screen displayed, that the owner read it, or that the answer came from a
  notification at all. `via`, the push address the answer sends and the record's `source` are what the client says. The
  device test is what stands for "the whole line was shown".
- **The job rule.** A job's data (an emailed alert, a pager message) can steer the agent into proposing a command made to
  look harmless, and that text stays in the conversation. So a job's reply, and every later reply in a conversation a job
  has run in, offers **Don't allow** only unless the owner turns on **Allow on a job's actions** (off by default). That
  includes the owner's own replies there, any branch of such a conversation and any conversation handed off from one
  (Pocket follows both links back, at most 100 steps, and stops at a loop). A check-back's reply offers Allow while
  **Allow on a check-back's actions** is on (the default); in a conversation a job has run in, the job rule wins. The rule
  is checked when the notification is built and again when the answer arrives.
- **Outside text reaches the owner's own replies too.** A web page, an email or a file an agent reads can shape a command
  in a reply the owner started. That is why the rule that Allow appears only beside the whole action, in plain characters
  and short enough to read, is the main protection everywhere. The origin rule is a second one.
- **Nothing that looks like a secret goes into the push.** Push text passes through the browser's push service. An action,
  a folder, a conversation title, a job's name or a subagent name that looks like a password or key is replaced by a note,
  and so is the text of a summary or replacement notification. Each is checked as written and again as the push shows it
  (format characters (Unicode class Cf: zero-width and direction-changing ones) and default-ignorable code points (Default_Ignorable_Code_Point: variation selectors, the combining grapheme joiner, the tag characters and the like) removed; line breaks and a listed set of blank-looking characters turned into one space), and once
  more with those blank-looking characters removed, so none of those characters can split a key that the scanner
  would otherwise see whole. A tool's name (the Uses: line) is also scanned after each underscore run and each `__`
  part, as in `mcp__ghp_…`. The scanner's own patterns decide what looks like a key; a key in a form it doesn't know
  is not caught.
- **A stolen or borrowed phone.** By default the notification shows the action on the lock screen (**What approval
  notifications show: The action**). Whether a button works on a locked phone depends on the device, and nothing here has
  been verified on real phones yet. Allow from a locked phone on a tested device is accepted by design: each install's
  owner chooses it, per device, by turning that device's Allow button on. Anyone holding the phone unlocked, and on some phones locked, can read
  the action and tap Allow while the notification is younger than **Allow works for**. Pocket can't prevent that. The
  remedies: the phone's own setting that hides notification content on the lock screen (its effect on the buttons is
  unverified); **Only that an action waits**, which shows no conversation, no action and no Allow; leaving a device's
  Allow button off; and, for a lost phone, **Sign out everywhere**, which removes every push subscription at once.
- **The record.** Each `decision` line in `approval-decisions.jsonl` now has `source` (`app` or `notification`). One from a
  notification also has `device` (12 hex digits of a SHA-256 of the push address, or `unknown` when that address isn't
  subscribed), `pushService` (the push address's host) and `action` (the kind of action). A refused answer from a
  notification writes a `refused` line with its reason, also when the request was no longer waiting (`gone`) or had been
  answered already (`answered`, or `answered_in_app` when the app answered it). If that line can't be written the answer
  is still refused, and Pocket does not try again; a decision that could not be recorded is not also recorded as refused.
  No line holds a command, an argument or file content.

**Weaknesses inherited from the Vault's notification flow, stated and not fixed.** The first one in the plan, a cut
command beside Allow, was fixed in 1.125.3. These still apply:

1. **The Vault's own record has no source.** A Vault answer is still recorded as the owner's wherever it came from. Action
   approvals now record a source, as the answer states it.
2. **Stale buttons on other devices.** Once a request is answered or withdrawn, Pocket sends a silent replacement to the
   other devices that got it. That is a new push: it can be late or lost, and none is sent after a restart or with
   **Update other devices after an answer** off. A tap on a stale Allow is refused (409) and says so. It can't answer
   another request, because every answer names its own.
3. **A failure on a locked phone.** The notification closes before the answer is sent. When the answer doesn't land,
   Pocket shows a second notification saying so and opens the conversation at the request, but on a locked phone that page
   waits for the unlock.
4. **No recent sign-in.** Any device with the 90-day cookie and a push subscription can answer; with its Allow button on,
   it can allow. Pocket asks for no fresh sign-in.
5. **Behind Cloudflare Access (unverified).** When the Access session has ended, the answer meets a redirect to the Access
   login. For action approvals the service worker doesn't follow it and reports that the device was signed out; this has
   not been checked against a real Access login. A Vault answer still follows the redirect, and what it reports then has
   not been checked either.

## Conversations a voice connector started (1.161)

Off unless `POCKET_VOICE_AGENT_SESSIONS=1` and a connector is enrolled in `POCKET_VOICE_AGENTS`. With nothing set, a
voice write is treated as before 1.161.

**Who is asking.** The voice key (`POCKET_VOICE_KEY_SHA256`) proves a request came from the bridge. It proves nothing about
which connector or person is behind it, so a shared bridge credential is never treated as the owner. The bridge names the
connector it verified with OAuth in `X-Pocket-Voice-Actor`; Pocket reads that header only alongside the voice key, and only
a fingerprint in `POCKET_VOICE_AGENTS` is a voice assistant. Anyone who holds the voice key can name any enrolled
connector, so the key is as sensitive as before and the bridge is trusted to report the connector honestly.

**The rule.** A voice write is the assistant's act, not the owner's.

- A start creates a conversation recorded as that assistant's, before its first reply exists where the engine allows
  (Claude) and immediately after the start where the engine mints the ID (Codex). A start from a connector that is not
  enrolled is refused.
- A message or an answer is admitted only into a conversation that assistant started and the owner has not taken back.
  The check uses Pocket's own record (`voice-agents.json`), never anything in the request.
- Every other conversation is read-only by voice. The refusal for a conversation that does not exist, one out of reach,
  the owner's and another assistant's is one identical answer, given before anything about the conversation is looked up.
  Only an assistant's own former conversation is told it was taken back.

**Take back.** Only the signed-in owner can take a conversation back (cookie and same origin; the bridge key and the CLI
token are refused), with the **Take back** button. It is one synchronous step and, unless the owner has switched on
taking over (below), permanent: a record is never given back or replaced. The rule is checked when a voice write arrives and again at the last step before the provider receives
anything, with nothing awaited between that check and the write. So a Take back lands either before the reply exists (it
never starts) or after (the owner sees the reply and can stop it). The same check holds what the assistant left waiting: a
queued message, a retry after a usage limit, a reply held over a restart, and a reply the agent would start by itself
under the assistant's name. The owner's own message, answer or Stop does not change whose conversation it is.

**Taking over (1.189, the owner's switch, off by default).** `POST /api/voice-agents/takeover` takes the owner's cookie
and same origin only; the bridge key and the CLI token cannot switch it. With it on, a message or an answer from an
enrolled connector is admitted into a conversation nobody holds (no record, taken back, or held by a connector that is no
longer enrolled) and makes it that assistant's in one synchronous step at the point the write is admitted, after the
conversation, its folder and (for an answer) the waiting question have been checked. What this changes and what it keeps:

- *What Pocket cannot check.* Whether the owner asked. The voice key proves the bridge, and anyone who holds it can name
  any enrolled connector, so with this on that key reaches every Claude Code and Codex conversation in the voice
  workspaces, not only the ones an assistant started. The owner accepts that by switching it on. Without the switch
  nothing here changes.
- *What makes it visible.* Every take-over is recorded (`tookOver`), marked **Agent · Name** on every screen with
  **Take back**, and audited (`took-over`). Take back is still the owner's alone and still one synchronous step; it is no
  longer permanent, because a later request may take the conversation over again. For two minutes after Take back no
  request can, so a write that was already on its way (a bridge queues them) finds the conversation the owner's.
- *What still never starts.* Work an assistant left behind (a queued message, a retry after a usage limit, a reply held
  over a restart) is checked against the record as before and cannot take a conversation over: only a request arriving
  now can. A write that ends in a refusal (`4xx`) puts the record back as it was.
- *One holder.* A conversation another enrolled assistant holds, and one a Pocket agent runs, cannot be taken over.
- *Never into a running reply.* A message by voice starts a reply or is refused (`409`). It is never steered into a
  reply that is running, nor added to its queue, and that is checked again after the awaits in the send path, so the
  owner's own reply that began a moment earlier (and may hold Chrome or Jarvis control) never receives an assistant's words.
- *Per-reply limits are unchanged.* A reply an assistant starts is marked as its own: it cannot use Chrome or Jarvis
  control the conversation holds, cannot raise a review conversation to full access, is unattended work, and stops on
  Pause all. An answer does not start a reply, it steers the one that asked. So `/api/voice/answer` is refused
  (`409 owner_device`) when the waiting reply was not started by an assistant and the conversation holds Chrome or
  Jarvis control. That refusal also applies, from 1.189, in a conversation the assistant started. Elsewhere an
  assistant's answer continues the owner's reply with that reply's permissions, as an answer by voice did before 1.161.
- *What it can learn.* `may_take_over` is `true` for any id nobody holds, including one that does not exist, and `false`
  where another enrolled assistant holds it. An enrolled connector can already read every conversation in its
  workspaces, so this tells it nothing more.

**What an assistant cannot do** in any conversation: answer a command, Vault, sharing or job-key approval, take a
conversation back, rename itself, or change the unattended limits. A reply it starts is unattended work: it counts
toward the daily limit, the plan ceilings hold it and Pause all stops it.

**Reading complete output** (`POCKET_VOICE_SESSION_OUTPUT=1`). `GET /api/voice/session-output` returns the visible text
and reply cards of one conversation to an enrolled connector: no reasoning, system or injected instructions, tool input or
output, diffs or attachments. Reading does not depend on who started the conversation. Text is passed through the secret
detector before it is paged, so a secret cannot be split across a page boundary to escape it. Cursors are signed and
bound to the connector, the conversation, the mode and the position; a cursor from another connector or conversation is
refused. Enrollment and the workspace limit are checked on every page. Unknown, out-of-reach and unauthorized
conversations get one identical `404`. The read writes nothing: no seen marker, no snapshot, no journal entry.

**What is not verified.** These checks were tested with a fixture bridge and simulated identities. No live connector has
been enrolled, and the bridge-side code in this repository is a reference: a separately deployed bridge has to send the
same actor header before the rule is turned on, or every voice start is refused as not enrolled.

## Projects, Files, Tasks and the Vault

These libraries are off until the owner switches them on in Settings. Turning one on adds
the following.

**File visibility.** Each file in Files is one of three kinds, and new files are private.
- *Private*: opened only behind Pocket's login.
- *Link*: opened at `/share/<token>` by anyone who has the address. The token is
  unguessable and the link can carry an expiry. Since 1.118 the token is never stored in
  the clear: `documents.json` keeps a hash of it, and since 1.124.10 also the token sealed
  with AES-256-GCM under a key derived from `POCKET_SECRET` (HMAC-SHA-256 with a label of
  its own), bound to the record's id. The sealed token is never in a listing or a record's
  view. Only the signed-in owner can read it back (**Copy link**, `POST /api/documents/:id/link`,
  cookie plus same origin, answered `no-store`); the CLI token cannot, so an agent gets a
  link's address only in the answer that made it. Someone who has both `documents.json`
  and `.env` can therefore recover open link addresses; before 1.124.10 they could not.
  Changing `POCKET_SECRET` leaves links working but Pocket can no longer show those made
  before the change. A lost address is replaced with a new link, which stops the old one. A `documents.json` written before 1.118 also held each
  address in plain text; the first start of 1.118 removes those (keeping each hash, or making
  it from the address when it was missing) and writes the file back, so links already handed
  out keep working. Copies of the old file in backups still hold the addresses: revoke or
  replace a link if a backup may have been read.
- *Public*: opened at `/files/<name>` by anyone, with no token.

Link and public files are served **without a login**. Switch Files off and both stop
answering. Responses are `no-store`, `noindex`, and not framable by other sites. An HTML
file is served with a `sandbox` Content-Security-Policy and opens in a sandboxed frame, so
its own scripts can run but it cannot read Pocket's cookie, storage or API. The policy does not
restrict the page's own network requests, so treat a shared HTML file as published
content. Share only what you would be comfortable sending as an email attachment, and make
a file private again when you are done.

**Identity proxy in front.** If you put Cloudflare Access or a similar layer in front of
Pocket, check how it treats `/share/`, `/files/` and `/intake/`. Pocket serves those paths without a
login, so an outside viewer can open a link or public file only if the proxy lets those
paths through to Pocket; otherwise the proxy will ask them to sign in first. Private files
and the rest of the app stay behind Pocket's own login whatever the proxy allows, since
Pocket checks its cookie itself. Test a link in a private window before you send it.
Since 1.76.3 a public, shared or signed-in file is sent only when the stored copy is a regular
file inside the library reached through no link; a stored copy replaced by a symlink answers 404.
Since 1.89 that check is made on the file as opened (no link followed at the last step, the
real path of the open file inside the library), and the send, and the Files grid's preview
picture, read that same open file; the check used to look at the name, and the send reopened
it, so a swap in between still served the link's target. A file card in a conversation works
the same way: the file must be a regular file whose real path is in the home directory outside
any hidden folder, it is opened once, and its download, inline view and picture all come from
that open file. A file card that is itself a symlink is refused.

**Preview pictures.** Thumbnails (the Files grid and a conversation's file cards) are made by
Chrome, `pdftoppm` or ImageMagick from a private copy of the checked file, never by its name.
Since 1.89 an image's format is read from the file's first bytes and must be PNG, JPEG, GIF or
WebP; ImageMagick is told that coder (`png:`, `jpeg:`, `gif:`, `webp:`), so a `.png` holding
PostScript or SVG gets no picture instead of reaching Ghostscript or the SVG reader (which can
read other local files into the picture). A JPEG or WebP saved as `.png` is pictured as what it is. You can also restrict ImageMagick's coders in its `policy.xml`.
Since 1.118 an HTML file is pictured inside a sandboxed frame (no scripts, forms or plugins) under a
policy that allows only inline styles and `data:` images and fonts, from a folder holding nothing
else, and Chrome runs with every host name unresolvable and every network request sent to a proxy
that does not exist. A hostile page can no longer picture another local file or reach a server
from the box; the price is that a page's remote images, web fonts and scripted charts are left out
of its picture.

**CLI token.** The `pocket-board`, `pocket-docs`, `pocket-tasks`, `pocket-coord`, `pocket-vault` and
`pocket-checkback` and `pocket-jobkey` commands use a bearer token that the daemon writes to `cli-token` in the data directory
(mode `0600`) and replaces at every start. It is accepted only on the Projects, Files, Tasks and Vault
routes and, together with a conversation's runner token, on the check-back agent routes
(`/api/checkbacks/agent/*`) and the job key request routes (`/api/jobs/agent/*`), and only on a direct loopback connection: a request carrying a `cf-connecting-ip`,
`x-forwarded-for`, `forwarded` or `x-real-ip` header, as one arriving through a tunnel or proxy
does, is refused. It
never replaces the login cookie anywhere else. Anyone who can read that file as the
service's OS user can read and change those libraries, and so can the agents, which run
as that user. On the Vault routes the token can do what an agent may (see below), and that
includes a browser fill, which hands the value to the caller that asked for it: anything that
holds the token can obtain any value an agent could have filled. Don't put the data directory
on a shared path.

**Agents and sharing (1.118).** Text an agent reads can try to trick it, so the token cannot make a
file more exposed on its own. With the token an agent can keep files, edit their title, project and
conversation, and make a file private or its link shorter-lived. Anything that exposes a file more
(private to link or public, link to public, a new or replacement share link, a later expiry or none,
including `pocket-docs add --visibility` and `pocket-docs import`) becomes a request for the owner:
the call answers `pending <id>` and the file stays as it was. The owner gets a push and a card in
Files naming the file, its path, kind and size, and the exact change, with **Allow** and **Deny**.
The answer route accepts only the owner's cookie (or Access sign-in) from Pocket's own origin, never
the token. **Allow** first checks that the file, its name, its sharing and its content (a SHA-256 of
the file, read without following links) are what the card showed, then makes exactly that change;
otherwise it changes nothing and the request ends. **Deny**, or no answer within 15 minutes, changes
nothing. A request covers one file and one change and is answered once; the agent that raised it
collects the result once (a new link's address included), and a later change raises a new request.
There is no "always allow". Requests live in memory, so a restart drops them unanswered. This guards
the API: an agent running as the service's user can still edit `documents.json` or a published file
directly, or read `.env`, so choosing the user Pocket runs as (above) still matters. Files
dropped into the library's folder come in private, as before.

**Reminder hook.** `POCKET_REMINDER_HOOK`, if set, is run through a shell when a project
reminder or task comes due, with the item as JSON on standard input. It is a command from
the operator's own configuration, not from the browser or an agent, so keep `.env` and the
process environment writable only by the operator. Since 1.37.1 the hook gets the same
filtered environment as agent processes, without `POCKET_PASSWORD`, `POCKET_SECRET` or
`VAPID_PRIVATE` (before that it inherited them). Use a trusted command, and have it
treat the reminder text as untrusted data, because an agent or a person can write it.
Since 1.73.7 each run is ended, with everything it started, after
`POCKET_REMINDER_HOOK_TIMEOUT_MS` (default 60000) and when the daemon exits.

**Agent skills.** While a library is on, Pocket writes a skill into the Claude Code and
Codex skill folders of the service's user so agents know how to use it. It only changes
folders it created (marked `.pocket-managed`). Set `POCKET_SKILLS=0` to stop it.

### Vault

The Vault (1.39) keeps credentials so that agents can use them, in normal use, without the values
reaching the model provider, transcripts, turn logs, Pocket's search, MemStem or backups, and gives
the owner a say over which command or which form gets a value. It is not a wall against an agent that
sets out to get a value (see **What the Vault does not stop** below). It is off
until the owner switches it on. Since 1.44, switching it on with no key and no store creates
the key, saves it to the install's `.env` (mode `0600`) and shows a recovery key once.

**Secret guard (1.42).** Pasted or typed text that looks like a credential is held in the browser until the owner
stores it in the Vault, pastes it anyway or cancels, and the server refuses such a message unless it is sent anyway.
It reduces the chance of a secret reaching the model provider, the transcript or MemStem; it is pattern-based and
cannot catch every secret.

**Passphrase mode (1.40).** With a passphrase set, the store is encrypted under a key derived
from it (scrypt) that the daemon holds in memory only while unlocked; after a restart, a lock
or the idle time, nothing on the disk can open the store, including an agent that reads
`.env`. While unlocked the daemon serves agents as before, so the passphrase protects a
locked store, not a running one. Wrong passphrases (and recovery keys that do not open the
store) are limited to ten wrong tries an hour per signed-in session (since 1.89; it was per
address, and a caller could name a new address on each try). A new session can only be had
through the login and its own limit, or a Cloudflare Access sign-in. As a backstop for sessions
minted without the login's limit (a replayed Access token), the whole instance also allows only
50 wrong tries an hour across all sessions, unlocks and key restores together; past that every
unlock and restore answers "Too many tries. Wait an hour.", the owner's included, and the daemon
log says so.
Exports are encrypted under their own passphrase; a lost passphrase cannot be recovered.

**At rest.** The store is one file, `vault.enc`, encrypted with AES-256-GCM under
`POCKET_VAULT_KEY` (32 random bytes): items and their approved commands together, with
no plain-text names or other metadata. A file that has been altered, or a wrong key, fails
closed. The key lives in `.env`, which Pocket's backups leave out, never in the data
directory; keep the recovery key apart from your backups, since a restore without it yields
nothing. **Rotate key** writes the new key to `.env` before the store is rewritten, keeping
the old one as `POCKET_VAULT_KEY_PREVIOUS` only until the rewrite finishes, so a crash in
between still opens the store. **Restore key** accepts a recovery key only if it opens the
existing store, and Pocket never creates a new key over an existing store. Since 1.73.6 the
store takes a new key, salt or item only once the file holds it, so a failed write leaves memory
and disk agreeing (the recovery key is always the key the store is under), the file is synced
around its rename, and a key set in the process environment rather than `.env` is refused
rotation with 409 rather than left as a key the next start will not find. Since 1.76.3 a
rotation that stopped between its two `.env` saves is rolled back at the next start to the key
that opened the store, so a passphrase set and later removed never moves the store to a key the
owner was not shown. Keys are shown in the browser or downloaded by the owner; nothing prints
them to a terminal or a log.

**The key in memory.** The daemon reads `POCKET_VAULT_KEY` (and `POCKET_VAULT_KEY_PREVIOUS`,
when present) at start and deletes them from its own environment, so agent turns, helper models, hooks and every other process it starts
cannot inherit it. Since 1.73.3 the same is done for `POCKET_SMTP_URL` (its URL carries the mail password), `POCKET_SMTP_FROM`
and `POCKET_ROUTER_KEY`; the daemon's own login, cookie and push secrets were never passed on.

**What the Vault does not stop.** In normal use a value stays out of the agent's conversation, the
transcript and the logs. It is not a wall against an agent that sets out to get one:

- An item on *Free rein* can be obtained by any agent on the server: the agent chooses the command that
  receives the value, and that command can hand it on in any form.
- A value filled into a browser can be read back by the agent that asked for the fill, since that agent
  drives the page.
- A command you approve receives the real value and can do anything with it: print it encoded, write it
  to a file, send it elsewhere.
- A script that `node`, `python3` or another interpreter opens by its path can be swapped by an agent that
  can write the script or its folder, timed to the moment the command starts; such a swap will usually
  succeed. What protects a credential there is a script in a folder the agent's user cannot write, or
  *Allow once* after reading the script. The request says when an agent can change the script.
- A command Pocket cannot fully check (code given inline, the modules a script loads, a program's own
  configuration) can still change what it does without the request changing; see **What it does not check**.
- So use *Free rein* only for low-value keys, and give high-value items *Ask once per command*, *Ask every
  time* or *Only you*, and read what you approve.

**What agents can do.** An agent can list items (names,
kinds, URLs, tags, policy, expiry, last use; never values or the owner's notes), create a new
item (an existing name is refused, so an agent cannot replace a credential), read its own
session's history, and ask the daemon to run a command with values in that command's
environment. The daemon starts the command itself, passes values only in the environment,
never in arguments, and returns the output with each value and its base64, URL-encoded, hex and reversed
forms replaced by `{{vault:name}}`, including a value carried inside longer base64 such as an HTTP
Basic header (1.82.1; values of 6 characters or more). The command leads its own process group (1.73.7): when it
exits, times out, passes the output cap or is stopped, everything still in that group is ended, so a
run cannot leave a daemon behind with the values in its environment. A program that deliberately
leaves the group (`setsid`, a double fork into a new session) is not followed. Reading a value, changing or removing an item, changing its
policy or recipes, answering requests and rotating the key need the owner's login cookie.

**What runs.** **Agent access** in Settings (1.41) sets the default, and each item can
override it. *Ask once per command*, the default, runs a command only if it exactly matches a
recipe the owner saved with *Always allow* (what a recipe holds is below); otherwise the owner is asked and the request
expires after 15 minutes; an answer stays good for 15 minutes after it is given (1.82.1). *Ask every time* asks for every run and offers no *Always allow*.
*Free rein* runs any command without asking (every use is still recorded). *Only you* refuses
agents. The owner answers from the Vault view, from the push notification's **Allow** and
**Deny** buttons, or by replying in the conversation that raised the request; only the owner's
own messages in that session count. The notification offers **Allow** only when the command, the title and
the text were sent uncut and in plain characters (1.125.3): a command over 80 characters or with any character
outside printable ASCII, and a title or text cut to fit or holding a control, format or line-separator character,
leave **Deny** only. This covers what the server sent, not what a phone draws: a phone can fold a long notification
until it is opened out, and the notification never carries the folder or the variables. Under Review actions the owner also approves the agent's
`pocket-vault run` call itself; under Full access the Vault's request is the only check, which
is why asking is the default. Calls from a terminal or code-server session on the host follow
the same rules and are recorded as `terminal`.

**What an Always allow trusts.** A recipe holds the command's text (program, arguments, folder), its variables and what
it runs: the program found on the Vault's own `PATH` (`POCKET_VAULT_PATH`, or the daemon's `PATH` at start, absolute
folders only; never the caller's); the interpreter named on its `#!` line (and the program `#!/usr/bin/env` finds, and
the `#!` line of an interpreter that is itself a script); the program a known launcher starts (`env`, `timeout`, `nice`,
`nohup`, `stdbuf`, `ionice`, `setsid`, `taskset`, `chrt`,
`time`, `xargs`, `sudo`, `doas`, `flock`, `sshpass`), found on that `PATH` and passed to the launcher by full path; the
script a known interpreter runs, found the way the interpreter finds it (`node job` runs `job`, else `job.js`, `job.json`
or `job.node`; `python3 -m tool` runs `tool.py`, or `tool/__main__.py` with the package's `__init__.py` files, from the
working folder); a file given by path to `node -r`, `--require`, `--import` or `--loader` (and bun's `--preload`); the
makefile `make` reads (after `-C`, or the one `-f` names); every argument that names an existing regular file, including
the value of a `--flag=file` or `NAME=file` argument; and, in code given inline, each word that names an existing file.
Each file is recorded by absolute path and the SHA-256 of its content. A file Pocket cannot read, or one over 512 MB, is
recorded by its size, modification time and change time instead (the change time cannot be set back by an ordinary
user, so a replacement with the same size and dates still differs). A run matches a recipe only while all of that is
unchanged; otherwise the request names what changed, and nothing runs. The owner can mark an argument file as data the
command writes itself (an output, log or state file) when choosing *Always allow*; its content is then not compared.

**Variables (1.118).** A recipe records which variable gets which item (and which field of a login or card), and a run
matches only the same set: the same command run with the value under another name, with another item for a name, or
with a variable added asks again, and the request shows each variable with the item it gets. Some names cannot be
bound at all, because a program acts on them by itself, before or instead of anything the approved command does with
the value: it runs, loads or parses the value as code, options or a command (so a part of the value can show in an
error), creates a file or folder named after it, or sends it to another computer. They are Pocket's own (`POCKET_*`),
`PATH` and `HOME`; the loader's (`LD_*`, `DYLD_*`); interpreter start-up (`NODE_*` except `NODE_AUTH_TOKEN`,
`NPM_CONFIG_*`, `PYTHON*`, `PERL*`, `RUBY*`, `JAVA_TOOL_OPTIONS`, `_JAVA_OPTIONS`, `JDK_JAVA_OPTIONS`); the shell's
(`BASH_ENV`, `ENV`, `IFS`, `PS0` to `PS9`, `PROMPT_COMMAND`, `SHELLOPTS`, `BASHOPTS`, `ZDOTDIR`, `SHELL`); git's
(`GIT_*`, except `GIT_TOKEN`, `GIT_PASSWORD`, `GIT_USERNAME`, `GIT_CREDENTIALS` and `GIT_AUTH_TOKEN`, which git does not
read); programs started by name (`PAGER`, `MANPAGER`, `EDITOR`, `VISUAL`, `BROWSER`, `LESS*`, `SSH_ASKPASS`,
`SUDO_ASKPASS`, `MAKEFLAGS`, `MFLAGS`, `MAKEFILES`); files and folders a program creates (`TMPDIR`, `TMP`, `TEMP`,
`TEMPDIR`, `XDG_*`, `SSLKEYLOGFILE`, `HISTFILE`, `GNUPGHOME`, `DOCKER_CONFIG`); and names sent along or shown in part
(`LANG`, `LANGUAGE`, `LC_*`, which ssh passes to the other computer, and `TZ`). Ordinary credential names such as
`GITHUB_TOKEN`, `AWS_SECRET_ACCESS_KEY`, `NPM_TOKEN` and `PGPASSWORD` are not affected. The list cannot name every
variable every program reads; the variable line on the request is what shows the rest.

**What runs is what was checked (1.118).** Every pinned file is opened once and hashed from that open file. On Linux, a
native program is started from that same open file (`/proc/self/fd/N`), so a file renamed or rewritten after the check
does not run; a setuid or setgid program is started by path. A shell script (one handed to `sh`, `dash`, `bash`, `ash`,
`ksh` or `mksh`, or a program whose `#!` line names one) runs from a private, read-only copy of the bytes that were
hashed, unless the script uses its own path (`$0`, `BASH_SOURCE`) or a launcher that cannot pass an open file (`sudo`,
`doas`, `xargs`, `flock`, `sshpass`) comes first. Everything else, including a script run by `node`, `python3` or another
interpreter, and a makefile, is read again in the same step just before the start; a difference stops the run and the
history records *Run stopped*. The interpreter then opens the script by its path, and an agent that can write the script
or its folder and swaps it at that moment will usually succeed: in a test that swapped an approved script repeatedly
around the start, `node job.js` and `python3 job.py` ran the swapped content almost every time, while `sh job.sh` never
did. Interpreters were not moved to the checked bytes: `node` given an open file opens the script by its path again, and
`python3` given one reports the open file as the script's own path, which breaks scripts that find files beside
themselves; the modules a script imports would stay unchecked in any case. So the request notes when an agent can change
such a script or a folder above it. What protects a credential is a script in a folder the agent's user cannot write
(nor any folder above it), or *Allow once* after reading the script.

**Commands Pocket does not offer Always allow (1.118).** When Pocket cannot tell what a command will run, the request
says why in one sentence, and offers *Allow once* and *Deny* only: an interpreter with no script it can find (`node`
with no file, `xargs … sh` reading names from a file, a `-r` path that does not exist, a module `python3 -m` would load
from a partial package); a program that runs what it finds (`find -exec`, `-execdir`, `-ok`, `node --test`, `bun test`,
`deno test`); a program that starts another command Pocket cannot follow (`parallel`, `watch`, `entr`, `nodemon`, `pm2`,
`strace`, `gdb`, `chroot`, `unshare`, `su`, `runuser`, `script`, `systemd-run`, `tmux`, `screen`, `expect`, `cross-env`,
`concurrently` and similar, or a launcher option Pocket does not know, such as `env -S` (on the command line or in a
`#!` line) or `sudo -i`); a command run on another computer (`ssh` with a command, a `ProxyCommand`-style option,
`rsync -e` written any way, `scp -S` or `-D`, `sftp -S`, `-D` or a batch file); scripts a project defines
(`npm run`, `npm test`, `npm install`, `npm publish` and every other npm, pnpm or yarn command except a short list that
runs nothing of the project's, such as `npm whoami` or `npm view`; `node --run`, `bun run`, `deno task`); packages
fetched and run (`npx`, `pnpx`, `bunx`, `npm exec`, `deno x`); containers (`docker`, `podman` and `nerdctl` commands
other than `login`, `logout`, `pull`, `push`, `search`, `version`, `info`, `images`, `ps`, `inspect` and `tag`); code
from an address (`deno run https://…`, `npm:` or `jsr:` specifiers); and live reloading or debugging (`node --watch`,
`--inspect`, `bun --hot`). A command Pocket refuses in this way, which was allowed always before, asks every time and
says so.

**What it does not check.** Pocket pins what a command names; it does not read what a program does next. Not checked:
files a script reads, sources or includes itself (`. ./lib.sh`, `require('./lib')`, `import`, a makefile's `include`);
modules and libraries an interpreter loads, including a preload given by package name (`node -r dotenv/config`,
`ruby -r json`), a module `python3 -m` finds outside the working folder (the interpreter's library, installed packages,
the user's own site folder) and the compiled copy Python keeps in `__pycache__`; code given inline (`sh -c`, `bash -c`,
`python3 -c`, `perl -e`, `node -e`, `make --eval`) beyond its text and the files it names plainly (the request says so);
a program's own configuration and hooks (git hooks and `.git/config`, `.npmrc`, `~/.ssh/config`, a tool's config file in
the working folder); what a program installs or builds and then runs (`pip install`, `cargo run`, `go run`); and a
program Pocket does not know as an interpreter (`tsx`, `ts-node` and the like), whose script is checked as a named file
but whose imports are not. Programs a script starts by name are looked up on the Vault's `PATH`, which is why Pocket
logs a start-up warning for every folder on it this user can write to, or create or replace. A folder, pipe or device
given as an argument is not checked (a script that is not a regular file is never allowed always, so it asks every
time); nor is a process of the same user that changes a running command through `/proc` or a debugger. On systems
without `/proc` every file is only checked again before the start. Agents run as the same user as Pocket, so none of
this is a wall: it stops a tricked agent from quietly changing what an approved command runs. For a credential that
matters, use *Ask every time*, set `POCKET_VAULT_PATH` to folders this user cannot write, and allow always only commands
whose whole behaviour sits in files the agent cannot write.

**Recipes saved before 1.118.** Every command allowed always before 1.118 asks once more, because none recorded which
variable gets which item: the request says so and shows the variables, and *Always allow* keeps the same entry and
records them, with the content as it is checked now. A recipe with no content recorded says it was allowed before
Pocket checked what a command runs. A command that Pocket now refuses as above asks every time.

**Requests are bound (1.73.4).** A pending request belongs to the kind of use it was raised for (a
command run, or a browser fill) and to the session that raised it: `pocket-vault wait` or the relay's
retry from another session is refused, a run cannot be continued as a fill or the reverse, one answer
serves one continuation, and the items' policies are checked again at that moment, so an item made
owner-only or removed after the approval no longer releases. Terminal and code-server calls carry the
CLI token and no runner token, so they share one identity, `terminal`: any such process on the host
can continue a request another terminal process raised. An agent that needs an identity of its own
runs inside a Pocket session.

**Browser fills (1.43).** `scripts/pocket-mcp-proxy.mjs` relays an agent's browser tool and
asks `/api/vault/release` for each `{{vault:name.field}}` it finds in a tool call, under the
same rules; a fill is recorded as such. The value goes only into the call to the browser tool
and is replaced by the placeholder in everything the tool sends back. Values are typed into
fill tools only (1.73.5: `browser_type`, `browser_fill_form`, `type`, `fill`, or the list in
`POCKET_VAULT_FILL_TOOLS`), never handed to `browser_evaluate` or put in an address; and once a
value has been typed, the relay withholds images, audio and blobs from that server for the rest
of its life, because a screenshot of the page cannot be scrubbed. Since 1.124.2 it also refuses
the calls that make a picture (`browser_take_screenshot`, `browser_pdf_save`, `screenshot`, plus
`POCKET_VAULT_PICTURE_TOOLS`): Playwright MCP saves every screenshot and PDF to a file and names
it, and the agent could open that file with its own tools; since 1.124.5 also the tools that capture
the page another way (`browser_run_code_unsafe`, video, tracing, `browser_annotate`). Since 1.124.3 it also refuses any call
that names a `filename` (Playwright MCP saves a snapshot, an evaluate result or a log there), as
the relay scrubs only what comes back to the agent, never a file the server writes. Since 1.124.4
the browser tool running calls side by side cannot slip such a call past a fill: one that arrives
while a fill waits (for approval too) is held until the fill settles, and a fill is typed only once
every such call sent before it has answered (it is refused, with nothing typed, after
`POCKET_VAULT_PICTURE_WAIT` seconds, default 30). The relay is the agent's own
tool, running as the same user, and the agent drives the page: the agent that asked for a fill
can read the value back, and so can the page. The placeholder keeps the value out of the
transcript in normal use; it does not keep it out of the agent's reach. Allow a fill as you would
hand that login to the agent, and only on sites you trust with it. The relay and the commands find the daemon through `<data dir>/cli-url` (1.43.1),
never an inherited `PORT`.

**Record of use.** Every run, request, answer, owner view of a value, addition, change,
removal, restore and rotation is written to `vault-audit.jsonl` (mode `0600`, append-only)
with the session and the command, never with a value. If the record cannot be written, the
action does not happen.

**In the browser.** Vault responses are `no-store` and kept out of the service worker's
cache, changes are refused unless the `Origin` header is Pocket's own, and a value is fetched
one field at a time when the owner taps it (on the item, or into the editor to correct it) and is never stored in the browser. Notes and
command text are shown as text, never as HTML.

**Intake links (1.110).** `/intake/<token>` is the one Vault page served without a login: someone outside types a
credential into it and it is stored as a new item. The token is 32 random bytes; only its SHA-256 is kept, inside
`vault.enc` with the rest of the store, and a lookup compares it against every link in constant time. A link works once,
expires after 1 to 168 hours (72 by default), and can be cancelled or replaced by the owner; up to 50 wait at once, and
the name each one will fill is reserved until it ends. The page shows the link's heading, who it is for, the asker and
the fields, never another item, name or value. It is sent `no-store`, `noindex`, with `Referrer-Policy: same-origin`,
`X-Frame-Options: DENY` and a CSP of `default-src 'none'` with same-origin script, style and form action only; the page
has no inline code. A post needs the link's own form nonce, and a post another site makes is refused by `Origin` or
`Sec-Fetch-Site`. The per-address limits apply only to an address Pocket can place (since 1.118): a `cf-connecting-ip` it
trusts (by the rules above), or the connection's own address when the request came through no proxy, an IPv6 address
counted by its /64. Such an address gets 60 page loads and 15 posts per ten minutes and 20 unknown tokens an hour. A
caller behind a tunnel or proxy that Pocket cannot place is not counted per address, so a stranger's wrong links cannot
close the page for the person a link was sent to. Across the install, past 300 unknown tokens an hour each further one is
answered after 1.5 seconds; nothing is refused for it, and a right link is not slowed. Opening a link does not use it, so a
mail scanner that follows it changes nothing. A post is parsed in memory and stored in the same write that marks the
link used; nothing typed is written back into a page, a log line, the audit record, a push or an agent's output (they
carry the item's name, the link's id and the field names). While the Vault is off or locked the page answers 503
*Temporarily unavailable* and keeps nothing; the link stays open. Paths with a token are redacted in error logs.

**Limits.** These are real, and the same as for the password above:
- Agents run as the same OS user as the daemon. An agent that goes looking can read `.env`,
  and with it the key and the store. The Vault keeps secrets out of prompts, transcripts,
  memory, backups and the provider in normal use, and makes their use visible. It is not process
  isolation, and it is not a wall against an agent that sets out to get a value (see **What the
  Vault does not stop**).
- A command the daemon runs for an agent runs with the daemon's permissions, outside any
  sandbox the agent's CLI applies, and can do whatever the credential allows. Approve
  commands as you would approve giving that credential to the command.
- Output scrubbing reduces accidental exposure. It cannot stop a command that writes the value
  to a file, encodes it some other way, or sends it off the box. What may run with a value is
  decided by the owner's approval and the recipe's content check, not by the scrubber.
- A secret pasted into a conversation, or one an agent read in a file before storing it, has
  already reached the provider and the transcript. Storing it protects later turns, not that
  one; rotate it. The secret guard catches common shapes of key, token and password, not every
  secret; use **Store in the Vault** instead of pasting. Terminal and code-server sessions
  outside Pocket are guarded only by the `pocket-vault` skill.

## OpenAI voice in the signed-in browser (1.172)

Optional OpenAI voice uses the owner's authenticated browser. Its same-origin JSON route checks login, accepts only a fixed set of operations, and requires a random call ID after startup. Only one call runs at a time. The server stops an abandoned call after 35 seconds without a listen request and caps a call at one hour. Set `POCKET_OPENAI_VOICE=off` and restart to disable it.

The browser connects its microphone to OpenAI by WebRTC. Speech goes to OpenAI before any transcript checks, including background speech. Never dictate credentials. Spoken summaries may send conversation text to OpenAI even if another provider did the work. The relay uses Codex signed in with ChatGPT, an isolated working directory, ephemeral read-only threads and disabled shell, apps and configured MCP servers. It declines tool approvals. Voice is opt-in per device. The relay has no direct Vault or MemStem access. Text read aloud can contain information the agent obtained through its tools. OpenAI's own handling of data applies separately.

The video test adds one send-only video channel to the same connection. Selecting a source shares it with OpenAI until stopped, including while the mic is muted. Changing conversations, review dialogs and ending calls stop capture. “Look now” uploads one frame through the normal attachment route and can save sensitive images. A frame uploaded just before switching may remain on the server even if delivery is canceled. The relay cannot issue agent requests from model-generated video descriptions.

Review mode uses the standard composer and its local draft storage. Sent messages enter the selected Pocket conversation and its history through the same path as typed input. The selected agent keeps its usual tools, skills and permission mode. Switching agents can include an excerpt of the previous reply in the editable message. In hands-free mode the selected destination receives the message automatically, including any excerpt when switching agents.

The signed-in sidebar uses its own saved Codex permissions on this device or the installation default. Pocket checks the mode before starting the call and submitting a request. Start a new call to change permissions. A handoff requires a tap and uses Full access only if both the call and destination allow it. Turning off Full access on the server still blocks those requests. Reviewing a transcript before sending controls submission only. It does not lower tool permissions.

Spoken progress uses a fixed list of descriptions. Pocket does not read tool inputs, results or private reasoning as progress. The sidebar accepts a clarification only for its own matching active request ID with unchanged permissions and no pending approvals or questions. It never retries a stale clarification as a new request or skips a question. A tab reference supplies a validated conversation ID for context only. Only a confirmed handoff sends a message to that tab.

Pocket treats only final user speech as commands. The user selects a mode for each call. **Start hands-free** authorizes automatic submission of final transcripts, including alongside suggestions and in Full access. It skips draft review. Cue words gate submission only. Audio still reaches OpenAI. Muting input disables the outbound microphone track. Turning off the speaker only affects readback. No speaker identity check is possible. Background voices or misheard speech can run commands. Choose **Review each message** in shared spaces. In that mode Full access requires tapping Send. Required questions and approvals pause the microphone in both modes. Speech cannot grant a tool approval. Backgrounding the tab ends the call. This feature grants no access to the separate Voice Bridge and makes no changes to its enrollment rules.
