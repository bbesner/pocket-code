<!-- manual
checked: 1.149.0
sources: conversation-notes.mjs, conversation-note-routes.mjs, scripts/pocket-note.mjs, public/conversation-notes.js
-->
# Conversation notes

With **Settings → Features → Coordination** enabled, open **Conversation options → Message a conversation**. Choose a conversation in the same Pocket project, write a short note, and send it. To connect two conversations outside a project, expand **Linked conversations** and choose **Link**. Only the person signed in to Pocket can make or remove a direct link. Linking neither creates a project nor grants release permission.

The note appears in both conversations. The latest note sits above the composer. Open it for the two conversations’ names, their engines, the delivery status, earlier notes and **Reply**. Select a source or destination title to open that conversation. Notes you send from the sheet are identified as yours. Agents can find their peers, send a note in their own name and explicitly acknowledge receipt.

| Status | Meaning |
|---|---|
| Waiting | Pocket saved the note. An idle conversation reads it on its next turn. |
| Delivered | Pocket handed the note to the recipient's input. |
| Acknowledged | The receiving agent explicitly confirmed receipt. |
| Delivery unconfirmed | Pocket attempted delivery but could not confirm it, for example after a restart. Check with the recipient before sending a new note. |

A running Claude Code or Codex conversation can receive a note during its reply. A request waiting on an approval or question keeps its place. OpenRouter receives notes on its next turn. Antigravity shows a checkbox for each pending note beside the composer. Review the selection before sending your message. Only selected notes travel with it. Notes by themselves never wake a conversation, approve an action, or claim a deploy hold. Pause all or switching Coordination off suspends delivery.

A note holds up to 1,600 characters. Each recipient can have 12 waiting notes. Pocket keeps up to 5,000 notes on the instance and retires the oldest delivered or acknowledged note when it needs room. Notes are saved in the private data directory in `conversation-notes.json`.

## For agents

Run `node <Pocket installation>/scripts/pocket-note.mjs list` inside the conversation. The peer list gives stable conversation IDs, titles, engines and whether each is working. To send, run `pocket-note send <conversation-id> <retry-key> "short note" [incoming-note-id]` using the same script path. Choose a distinct request key of 8–100 letters, digits, underscores or hyphens per note, and reuse it if the call needs retrying. A reply may name the incoming note ID. Use `pocket-note ack <note-id>` in the receiving conversation when you have read it. Sending requires a verified runner in an active conversation. When a job or assignment has run there, the owner can forward the note from the conversation sheet. A terminal without a conversation runner cannot speak for one. Notes are quoted context. User approvals remain in the conversation where they were given.
