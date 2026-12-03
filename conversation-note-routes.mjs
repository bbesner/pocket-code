import express from 'express';

export function conversationNoteRoutes({ notes, caller, owner, sameOrigin, validId, exists, peers, describe, deliver, maySend, containsSecret }) {
  const routes = express.Router();
  const error = (message, status) => Object.assign(new Error(message), { status });
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(e =>
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Pocket could not update conversation notes.' }));

  routes.use(sameOrigin);
  routes.post('/:id/link', owner, handle(async (req, res) => {
    const { id } = req.params;
    const { peer, enabled } = req.body || {};
    if (!validId(id) || !validId(peer) || typeof enabled !== 'boolean') throw error('Choose two conversations and a link state.', 400);
    if (!(await exists(id)) || !(await exists(peer))) throw error('Conversation not found.', 404);
    notes.link(id, peer, enabled);
    res.json({ ok: true });
  }));

  routes.use('/:id', (req, res, next) => {
    const who = caller(req);
    if (who.actor === 'owner' && validId(req.params.id)) req.noteSession = req.params.id;
    else if (who.actor === 'agent' && req.params.id === 'me') req.noteSession = who.session;
    else return res.status(403).json({ error: 'Use the signed-in conversation or its own Pocket runner.' });
    req.noteAuthor = who.actor;
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  routes.get('/:id', handle((req, res) => {
    const id = req.noteSession;
    if (req.query.summary === '1') {
      const history = notes.history(id);
      const n = history.at(-1);
      return res.json({ latest: n ? { ...n, source: describe(n.from), recipient: describe(n.to) } : null,
        attended: id.startsWith('agy:') ? history.filter(row => row.to === id && row.status === 'waiting' && peers(id).has(row.from)).map(({ id, text }) => ({ id, text })) : [] });
    }
    res.json({ id, peers: [...peers(id)].map(describe), notes: notes.history(id).map(n => ({
      ...n, source: describe(n.from), recipient: describe(n.to),
    })), links: notes.links.filter(pair => pair.includes(id)).map(pair => pair.find(p => p !== id)) });
  }));
  routes.post('/:id/send', handle(async (req, res) => {
    const from = req.noteSession;
    if (req.noteAuthor === 'agent' && !maySend(from)) throw error('Send from an active conversation. A job or assignment can leave a note for the owner to forward.', 403);
    const { to, text, key, replyTo } = req.body || {};
    if (!peers(from).has(to)) throw error('Link these conversations or use a shared Pocket project first.', 403);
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
