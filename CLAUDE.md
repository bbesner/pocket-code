# CLAUDE.md — Pocket Code

Working rules for contributors and AI agents developing Pocket Code. Read `PRODUCT.md` and `DESIGN.md` before changing the UI, and `SECURITY.md` before changing auth, Vault, Automation, or browser bridge paths.

## Standing Product Rules

### 1. Every approval shows inline in the session
When an agent or feature needs the owner's approval for something triggered from a conversation — tool actions, Vault secret use, File share/publish, Job key proposals, Pocket Agents assignments or changes, or any future feature — **render an interactive approval card directly inside that conversation**.

- Do not require the user to navigate away to **Agents**, **Settings**, **Files**, or **Vault** just to click Approve/Allow or Deny.
- Surface pending requests through `GET /api/session/:id/pending-approvals` (and `/api/session/:id/approvals` for native tool requests) and render them in `public/session-approvals.js`.
- Keep the existing management pages (Agents, Vault, Files, Settings → Job keys) working as full views, but never make leaving the conversation the only approval path.
- Show clear, untruncated plain-language details (and an inline Expand/Details or Edit option when fields can be adjusted), with `Allow` / `Deny` right on the card.
- Preserve all security invariants: only the signed-in owner (cookie + same-origin) may approve; CLI/runner tokens may never approve their own requests; Enter never silently approves.

### 2. Every approval pushes to notifications
Every approval request must send an urgent push notification to subscribed devices with actionable `Allow` / `Deny` buttons whenever the request can be shown safely uncut in plain characters:

- Route approval pushes through `pushRaw` (so `push-text.mjs`'s `pushShape` automatically strips `Allow` if anything is truncated or contains control/unusual characters) or `approval-push.mjs` (for native tool approvals).
- Handle every approval push's notification button click in `public/sw.js` and fall back to opening the conversation (`/#/chat/<session>`) if the answer cannot land (signed out, expired, offline, changed).
- When a push opens the app, land on the conversation's inline approval card (falling back to the subsystem view only when no session owns the request).

### 3. Versioned What's new on every release
Every release adds a dated `## [x.y.z] — YYYY-MM-DD · build N` entry at the top of `CHANGELOG.md` in plain user-facing language, which drives `GET /api/changelog` and **Settings → Help & updates → What's new**. Keep `package.json`, `package-lock.json`, `public/release.json`, `server.mjs` (`RELEASE_NOTES`), `public/index.html`, `public/sw.js`, and `README.md` in sync (`npm run check:release`).

## Verification & Hygiene

- Build in a worktree under `~/dev/worktrees/pocket-claude/<name>` on a feature branch; never commit directly to `main`.
- Always run `npm run check:release`, `npm run check:manual`, targeted `node --test` suites, and browser checks before opening a PR.
- For UI changes, follow `DESIGN.md` tokens (44px touch targets, 36px inside `@media (pointer: fine)`, warm-ink palette, no new fonts or eyebrow kickers) and run the Impeccable detector against a rendered preview.
- Any private test server must use an isolated temp `POCKET_DATA_DIR` and `POCKET_DOCUMENTS_DIR` (never inherit the live owner's folders).
