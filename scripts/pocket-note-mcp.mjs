#!/usr/bin/env node
import readline from 'node:readline';
import { noteToolNames } from '../note-tools.mjs';

const string = { type: 'string' };
const schema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const tools = [
  { name: 'list', description: 'Find other Pocket conversations by title, engine and workspace, and read incoming notes. Optionally filter by a title, engine or workspace fragment.', inputSchema: schema({ query: string }, []) },
  { name: 'send', description: 'Send an informational note to one Pocket conversation. Reuse the same key for retries.', inputSchema: schema({ to: string, text: string, key: string, replyTo: string }, ['to', 'text', 'key']) },
  { name: 'ack', description: 'Acknowledge a received note by its ID.', inputSchema: schema({ note: string }, ['note']) },
];
const respond = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
const error = (id, code, message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');

async function call(name, args) {
  const port = Number(process.env.POCKET_NOTE_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !process.env.POCKET_NOTE_KEY) throw Error('Pocket conversation unavailable.');
  const base = 'http://127.0.0.1:' + port + '/api/conversation-notes/me';
  const url = new URL(base + (name === 'list' ? '' : '/' + name));
  if (name === 'list' && typeof args?.query === 'string') url.searchParams.set('query', args.query);
  const response = await fetch(url, {
    method: name === 'list' ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(35000),
    headers: { 'content-type': 'application/json', 'x-pocket-note-key': process.env.POCKET_NOTE_KEY },
    body: name === 'list' ? undefined : JSON.stringify(args || {}),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Pocket refused the note request.');
  return JSON.stringify(data);
}

readline.createInterface({ input: process.stdin }).on('line', async line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return error(null, -32700, 'Invalid JSON'); }
  if (msg?.id === undefined) return;
  if (msg.method === 'initialize') return respond(msg.id, { protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'pocket_notes', version: '1' } });
  if (msg.method === 'ping') return respond(msg.id, {});
  if (msg.method === 'tools/list') return respond(msg.id, { tools });
  if (msg.method !== 'tools/call') return error(msg.id, -32601, 'Unknown method');
  if (!noteToolNames.includes(msg.params?.name)) return error(msg.id, -32602, 'Unknown note tool');
  try { respond(msg.id, { content: [{ type: 'text', text: await call(msg.params.name, msg.params.arguments) }] }); }
  catch (e) { respond(msg.id, { isError: true, content: [{ type: 'text', text: e.message }] }); }
});
