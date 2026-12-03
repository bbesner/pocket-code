# Plan: Versioned What's New, Unified Inline Session Approvals, and Push Notification Approvals

## Design Read, Dials, and Pinned Brief

- **Design Read:** Two Operate/Read refinements inside Pocket Code's existing warm-ink workbench — (1) a scannable versioned **What's new** changelog inside Settings and the post-upgrade toast, and (2) unified **inline session approval cards** plus matching **push-notification approvals** across Vault, File share/publish, Job key, and Pocket Agent requests.
- **Three Dials:** `VARIANCE: 3`, `MOTION: 2`, `DENSITY: 6`. Operate/Read precision; continuity with `DESIGN.md` tokens (`--surface`, `--line`, `--text`, `--dim`, `--clay`, `--ok`, `--warn`, `--err`), 44px touch targets (36px inside `@media (pointer: fine)`), no new colors, no new fonts, no eyebrow kickers, no colored left border > 1px, no nested cards.
- **Pinned Brief:** Preserve incumbent Pocket Code layout, tokens, typography, and accessible controls. Never break existing approval security boundaries or management views.

## Part 1: Versioned What's New (`changelog.mjs`, `/api/changelog`, Settings UI)

1. **`changelog.mjs`:** Parse `CHANGELOG.md` into structured release entries `{ version, date, build, items: [{ title, text }] }`, skipping developer-only notes (`Developer note:`, `For developers:`, `### Tests`, `### Not changed`, etc.) so users see clean, plain-language feature summaries per version.
2. **`GET /api/changelog`:** Authenticated endpoint returning `{ current, build, total, releases }` (supports `?limit=N` and `?q=search`, cached in memory at boot).
3. **Settings → Help & updates → What's new:**
   - Displays releases grouped by version (`v1.149.0`) and date (`Dec 3, 2026`), with a `New` marker on versions newer than the user's last-seen version (`pc-seen-version`).
   - Includes a live search filter box ("Filter versions or features…") and a "Show older versions" toggle after the first 6 releases (or all unread releases).
   - Falls back gracefully to `release.json` notes on older servers.
4. **Post-upgrade toast:** Shows the real semantic version (`Updated to 1.149.0`) with a clickable **What's new** action that opens Settings straight to `#s-notes` (expanded), instead of a non-clickable internal build number (`v264`).

## Part 2: Unified Inline Session Approval Cards (`GET /api/session/:id/pending-approvals`, `public/session-approvals.js`)

1. **`GET /api/session/:id/pending-approvals`:** Authenticated owner route returning all pending approvals belonging to conversation `:id`:
   - `vault`: pending Vault secret use/fill requests (`vault.snapshot().requests` matching `session === id`)
   - `document`: pending File share/publish requests (`docs.pendingRequests()` matching `session === id`)
   - `jobkey`: pending Job key proposals (`jobStore.pendingProposals()` matching `session === id`)
   - `agent-assignment`: pending Pocket Agent assignment proposals (`specialistStore.state.setupDrafts` matching `session === id && !done && !declined`)
   - `agent-change`: pending Pocket Agent profile/assignment change proposals (`specialistStore.state.changeProposals` matching `session === id && status === 'pending'`)
2. **Inline approval answers:**
   - `vault` → existing `POST /api/vault/act` (`once` / `always` / `deny`)
   - `document` → existing `POST /api/documents/requests/:id/answer` (`allow` / `deny`)
   - `jobkey` → existing `POST /api/jobs/requests/:id/answer` (`allow` / `deny`, plus inline **Edit first** button that opens the edit form over the session)
   - `agent-assignment` → new `POST /api/specialists/proposals/:code/answer` (`allow` / `deny`, owner cookie + same-origin, same safety guards as chat assignment)
   - `agent-change` → new `POST /api/specialists/agent/propose-change` (from `pocket-agent propose-change` or when an update needs owner approval) + `POST /api/specialists/changes/:id/answer` (`allow` / `deny`, owner cookie + same-origin)
   - Legacy `/#/agents?assign=1&...` links in chat messages → intercepted inside `#msgs` to open an inline approval sheet right over the session (with **Approve & Assign** and optional "Open in Agents") instead of navigating away.
3. **Inline UI (`public/session-approvals.js`):**
   - Renders `#session-approvals` inside the conversation view (below `#approvals-open` / `#questions-open`), showing each waiting approval as a clean native card with clear title, plain-language summary, expandable full details (or full job-key instruction), and **Deny** / **Allow** (or **Approve**) right in place.
   - Conversation rows in **Chats** / **Attention** surface pending session approvals (`pendingApprovals` count) so waiting approvals never go unnoticed.
   - Answering on the card updates it in place with the outcome, refreshes the session list, and never navigates away.

## Part 3: Push Notifications for Every Approval (`server.mjs`, `public/sw.js`)

1. **Job key proposals:** Push carries `jobRequest: p.id`, `actions: [{ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' }]` (subject to `pushShape` truncation/plain-character safety), and `url: '/#/chat/' + encodeURIComponent(p.session)` (falling back to `/#/settings/jobs/request/` if no session).
2. **Pocket Agent assignment & change proposals:** Push carries `agentProposal: { kind: 'assignment' | 'change', id, session }`, `actions: [{ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' }]` (subject to `pushShape`), and `url: '/#/chat/' + encodeURIComponent(session)`.
3. **Vault & File share/publish requests:** Keep existing `Allow` / `Deny` push actions and route taps to `/#/chat/<session>` when a session owns the request (falling back to Vault / Files when not session-owned).
4. **Service worker (`public/sw.js`):** Handles `data.jobRequest` and `data.agentProposal` action clicks directly in the background (`POST` with `credentials: 'same-origin'`), falling back to opening `/#/chat/<session>` on any error or refusal.
