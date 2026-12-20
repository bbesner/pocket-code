import express from 'express';

export function conversationNoteRoutes({ notes, caller, sameOrigin, validId, exists, directory, describe, deliver, maySend, containsSecret, sendIfChanged }) {
  const routes = express.Router();
  const error = (message, status) => Object.assign(new Error(message), { status });
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(e =>
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Pocket could not update conversation notes.' }));

  routes.use(sameOrigin);
  routes.use('/:id', (req, res, next) => {
    const who = caller(req);
    if (who.actor === 'owner' && validId(req.params.id)) req.noteSession = req.params.id;
    else if (who.actor === 'agent' && req.params.id === 'me') req.noteSession = who.session;
    else return res.status(403).json({ error: 'Use the signed-in conversation or its own Pocket runner.' });
    req.noteAuthor = who.actor;
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  routes.get('/:id', handle(async (req, res) => {
    const id = req.noteSession;
    if (req.query.timeline === '1' && req.noteAuthor === 'owner') {
      const peers = new Map();
      const peer = session => {
        if (!peers.has(session)) {
          const { id, title, engine } = describe(session);
          peers.set(session, { id, title, engine });
        }
        return peers.get(session);
      };
      const history = notes.history(id);
      return sendIfChanged(req, res, { notes: history.map(({ id: noteId, from, to, author, text, status, at }) => ({
        id: noteId, from, to, author, text, status, at, peer: peer(from === id ? to : from),
      })) });
    }
    if (req.query.summary === '1') {
      const history = notes.history(id);
      const n = history.at(-1);
      return res.json({ latest: n ? { ...n, source: describe(n.from), recipient: describe(n.to) } : null });
    }
    const peers = await directory(id);
    const query = String(req.query.query || '').trim().toLowerCase().slice(0, 250);
    const matches = query ? peers.filter(p => [p.id, p.title, p.engine, p.workspace, p.project].some(v => v?.toLowerCase().includes(query))) : peers;
    const agent = req.noteAuthor === 'agent';
    // A running agent can read its own mailbox as a tool result, even on an attended turn.
    // Reserve before replying, just like provider input. A disconnected response stays unconfirmed.
    const read = agent && maySend(id) ? notes.reserve(id) : [];
    if (read.length) res.once('finish', () => {
      try { notes.transition(read, 'unconfirmed', 'delivered'); } catch { /* An interrupted receipt remains unconfirmed. */ }
    });
    const history = notes.history(id);
    const recent = new Set([...history.slice(-30), ...history.filter(n => read.some(row => row.id === n.id))]);
    const activityCounts = { running: 0, unattended: 0, input: 0 };
    for (const peer of matches) if (Object.hasOwn(activityCounts, peer.activity)) activityCounts[peer.activity]++;
    res.json({ id, peers: agent ? matches.slice(0, 50) : matches, totalPeers: matches.length, activityCounts, notes: (agent ? [...recent] : history).map(n => ({
      ...n, source: describe(n.from), recipient: describe(n.to),
    })) });
  }));
  routes.post('/:id/send', handle(async (req, res) => {
    const from = req.noteSession;
    if (req.noteAuthor === 'agent' && !maySend(from)) throw error('Send from an active conversation while Pocket is running.', 403);
    const { to, text, key, replyTo } = req.body || {};
    if (!validId(to) || to === from) throw error('Choose a different Pocket conversation.', 400);
    if (!await exists(to)) throw error('Recipient conversation not found.', 404);
    if (typeof text !== 'string' || text.length > 1600) throw error('Write a note of 1–1600 characters.', 400);
    if (containsSecret(text)) throw error('This note may contain a secret. Use a Vault name instead.', 422);
    const note = notes.send({ from, to, author: req.noteAuthor, text, key, replyTo });
    if (note.status === 'waiting') await deliver(to);
    res.json({ note: notes.notes.find(n => n.id === note.id) });
  }));
  routes.post('/:id/ack', handle((req, res) => {
    if (req.noteAuthor !== 'agent') throw error('Only the receiving agent can acknowledge its note.', 403);
    notes.acknowledge(req.noteSession, req.body?.note);
    res.json({ ok: true });
  }));
  return routes;
}
