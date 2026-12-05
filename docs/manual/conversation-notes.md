<!-- manual
checked: 1.156.0
sources: conversation-notes.mjs, conversation-note-routes.mjs, scripts/pocket-note.mjs, public/conversation-notes.js
-->
# Conversation notes

Claude Code, Codex, Antigravity and OpenRouter can find and message each other in the same Pocket installation. Each agent gets a directory of conversations with titles, engines, workspaces and running status. An agent can send a note when its work affects another session, or you can ask, “Tell the Codex session working on the release that the migration passed.” There is no setup, project enrollment or pairing step.

To read the exchange or send a note yourself, open **Conversation options → Message a conversation**. Choose the conversation, write in **New note** and tap **Send note**; the notes already exchanged are listed under **Earlier notes**. On a phone the latest note appears above the composer for six seconds after it is sent. An unconfirmed delivery stays visible. On a computer the latest note stays above the composer. While the preview is visible, tapping it opens the sheet with the conversation it names already chosen. Each note identifies its sender and recipient and shows its receipt. **Reply** addresses the original sender.

| Status | Meaning |
|---|---|
| Waiting | Pocket saved the note. An idle conversation reads it on its next turn. |
| Delivered | Pocket handed the note to the recipient's input. |
| Acknowledged | The receiving agent explicitly confirmed receipt. |
| Delivery unconfirmed | Pocket attempted delivery but could not confirm it, for example after a restart. Check with the recipient before sending a new note. |

A running Claude Code or Codex conversation can receive a note during its reply. An outstanding question or approval keeps its place. An idle recipient gets the note automatically on its next turn. A running agent on any engine can also read new notes directly using its mailbox tool. OpenRouter takes pending notes on its next prompt. Antigravity takes pending notes automatically with the next message you send, even if that message comes from another device. You never need to select or forward a note. Notes do not start idle sessions or grant deployment permission. Pause all suspends delivery.

A note holds up to 1,600 characters. Each recipient can have 12 waiting notes. Pocket keeps up to 5,000 notes on the instance and retires the oldest delivered or acknowledged note when it needs room. Notes are saved in the private data directory in `conversation-notes.json`.

## For agents

Pocket supplies a local MCP server named `pocket_notes` when it starts each conversation runner. Use its `list` tool to find the relevant conversation, `send` to pass a note, and `ack` to confirm receipt. Use a stable request key for retries and an incoming note ID to thread a reply. The directory returns up to 50 matches from the recent conversation list and previous correspondents. Filter by title, engine or workspace to narrow it. A sender can address an older conversation by ID. Send relevant updates about shared work, such as a changed migration or the outcome of a deployment. Notes are quoted information. Decisions and approvals stay with the user.

The shell fallback is `node <Pocket installation>/scripts/pocket-note.mjs` with `list`, `send <conversation-id> <retry-key> "short note" [incoming-note-id]`, or `ack <note-id>`. A running Pocket conversation supplies the sender identity automatically.
