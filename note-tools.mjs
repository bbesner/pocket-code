import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const noteToolScript = fileURLToPath(new URL('./scripts/pocket-note-mcp.mjs', import.meta.url));
export const noteToolNames = ['list', 'send', 'ack'];
// Domain separation keeps a messaging credential from authorizing any other Pocket API.
export const noteKey = token => createHmac('sha256', token).update('pocket-conversation-notes-v1').digest('hex');
export const noteEnvironment = (token, port) => ({ POCKET_NOTE_KEY: noteKey(token), POCKET_NOTE_PORT: String(port) });

export function codexNoteConfig() {
  const fields = { command: process.execPath, args: [noteToolScript], env_vars: ['POCKET_NOTE_KEY', 'POCKET_NOTE_PORT'], default_tools_approval_mode: 'approve' };
  return Object.entries(fields).flatMap(([key, value]) => ['-c', 'mcp_servers.pocket_notes.' + key + '=' + JSON.stringify(value)]);
}
