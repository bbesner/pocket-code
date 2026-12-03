// Blind bug-review tests for Files deletion + thumbnail cleanup (1.145.1), written from the behaviour spec only.
// The two divergence tests (a thumbnail that cannot be removed; a retry after a failed save) are ruled on in
// docs/bug-review-decisions.md and are not kept here.
// Synthetic temp dirs; DocumentStore is driven directly; no server is started.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DocumentStore, LIMITS } from '../documents.mjs';
import { tmpDir, fakeClock } from './bugreview-faults.mjs';

const DAY = 86400000;
const THUMB_RE = /^([0-9a-f]{12})-\d+-\d+\.(?:jpg|png)$/;
const GOOD = id => [`${id}-10-20.jpg`, `${id}-11-21.png`, `${id}-10-22.jpg`]; // owned previews
const JUNK = id => [`${id}-extra.jpg`, `${id}-1-2.webp`]; // share the id prefix, must survive
const U = 'dddddddddddd-9-9.jpg'; // orphan preview of an unrelated id
const sorted = a => [...a].sort();
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const thrown = fn => { try { fn(); } catch (e) { return e; } return assert.fail('expected a throw'); };

function env() {
  const root = tmpDir('br-thumbs-');
  const docDir = path.join(root, 'docs');
  const metaFile = path.join(root, 'data', 'documents.json');
  const clock = fakeClock();
  const ctl = { fail: false, attempts: 0, last: null };
  const write = (file, data) => {
    ctl.attempts++; ctl.last = { file, data };
    if (ctl.fail) throw new Error('save failed');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  };
  const e = {
    root, docDir, metaFile, clock, ctl,
    thumbDir: path.join(docDir, '.thumbs'),
    open: (meta = metaFile) => new DocumentStore(docDir, meta, { now: clock.now, write }),
    trashPath: d => path.join(docDir, '.trash', `${d.id}-${d.file}`),
    livePath: d => path.join(docDir, d.file),
    J: () => (fs.existsSync(metaFile) ? sorted(JSON.parse(fs.readFileSync(metaFile, 'utf8')).documents.map(r => r.id)) : []),
    JRec: id => JSON.parse(fs.readFileSync(metaFile, 'utf8')).documents.find(r => r.id === id),
    T: () => { try { return sorted(fs.readdirSync(e.thumbDir)); } catch { return null; } },
    putThumbs(names) { fs.mkdirSync(e.thumbDir, { recursive: true }); for (const n of names) fs.writeFileSync(path.join(e.thumbDir, n), 'img'); },
    block(p) { fs.rmSync(p, { force: true, recursive: true }); fs.mkdirSync(p); },
    blockThumb(name) { e.block(path.join(e.thumbDir, name)); },
    // Run fn with .thumbs unreadable (chmod 000), always restoring it.
    locked(fn) { fs.chmodSync(e.thumbDir, 0o000); try { return fn(); } finally { fs.chmodSync(e.thumbDir, 0o755); } },
    // A restart: fresh store on the same paths, before any list(). Then list to find missing flags.
    restart() {
      const R = e.open();
      const before = sorted(R.documents.map(r => r.id));
      R.list({ trashed: true });
      const missing = sorted(R.documents.filter(r => r.missing).map(r => r.id));
      return { R, before, missing };
    },
    // Expected .thumbs listing: full = docs whose previews are intact, gone = docs whose owned previews were removed.
    expT(full, gone = [], extra = [U]) {
      return sorted([...extra, ...full.flatMap(d => [...GOOD(d.id), ...JUNK(d.id)]), ...gone.flatMap(d => JUNK(d.id))]);
    },
  };
  return e;
}
const ids = store => sorted(store.documents.map(r => r.id));
const idOf = ds => sorted(ds.map(d => d.id));

// A, B trashed; C active; each with previews (+ junk), plus orphan U. Saves counter reset after seeding.
function std(e) {
  const store = e.open();
  const mk = (name, trash) => {
    const d = store.addFromBuffer(name, Buffer.from('x'));
    if (trash) store.trash(d.id);
    e.putThumbs([...GOOD(d.id), ...JUNK(d.id)]);
    return d;
  };
  const A = mk('a.pdf', true), B = mk('b.pdf', true), C = mk('c.pdf', false);
  e.putThumbs([U]);
  e.ctl.attempts = 0;
  const rows = list => list.map(d => store.documents.find(r => r.id === d.id));
  return { store, A, B, C, rows };
}
const left = (e, d) => (e.T() || []).filter(n => n.startsWith(d.id + '-') && THUMB_RE.test(n));
const failMsg = d => new RegExp('^Could not delete ' + esc(d.file) + ': \\S');

// ------------------------------------------------------------------------------------------------ forget
describe('forget', () => {
  it('forget([]) returns [], saves nothing and visits no thumbnails', () => {
    const e = env(), s = std(e), before = e.T();
    assert.deepEqual(s.store.forget([]), []);
    assert.deepEqual(e.T(), before);
    assert.equal(e.ctl.attempts, 0);
    assert.deepEqual(ids(s.store), idOf([s.A, s.B, s.C]));
  });

  it('forget([]) with no .thumbs folder does not create one', () => {
    const e = env(), store = e.open();
    assert.deepEqual(store.forget([]), []);
    assert.equal(fs.existsSync(e.thumbDir), false);
  });

  it('success: files, records, owned previews removed; junk, other docs and orphan stay; no save', () => {
    const e = env(), s = std(e);
    assert.deepEqual(s.store.forget(s.rows([s.A, s.B])), []);
    assert.deepEqual(ids(s.store), [s.C.id]);
    assert.equal(fs.existsSync(e.trashPath(s.A)), false);
    assert.equal(fs.existsSync(e.trashPath(s.B)), false);
    assert.equal(fs.existsSync(e.livePath(s.C)), true);
    assert.deepEqual(e.T(), e.expT([s.C], [s.A, s.B]));
    assert.equal(e.ctl.attempts, 0, 'forget must not save');
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
  });

  it('forget never saves: restart finds A,B,C and lists A,B as missing', () => {
    const e = env(), s = std(e);
    s.store.forget(s.rows([s.A, s.B]));
    const { before, missing } = e.restart();
    assert.deepEqual(before, idOf([s.A, s.B, s.C]));
    assert.deepEqual(missing, idOf([s.A, s.B]));
  });

  it('ROW A unlink throws non-ENOENT: failure returned, A retained with previews, B forgotten, continues', () => {
    const e = env(), s = std(e);
    e.block(e.trashPath(s.A));
    const res = s.store.forget(s.rows([s.A, s.B]));
    assert.equal(res.length, 1);
    assert.equal(res[0].id, s.A.id);
    assert.match(res[0].error, failMsg(s.A));
    assert.equal(res[0].status, undefined);
    assert.deepEqual(ids(s.store), idOf([s.A, s.C]));
    assert.equal(fs.existsSync(e.trashPath(s.A)), true);
    assert.equal(fs.existsSync(e.trashPath(s.B)), false);
    assert.deepEqual(e.T(), e.expT([s.A, s.C], [s.B]));
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    const { before, missing } = e.restart();
    assert.deepEqual(before, idOf([s.A, s.B, s.C]));
    assert.deepEqual(missing, [s.B.id]);
  });

  it('ROW B unlink fails non-ENOENT after A succeeded: A cleaned, B retained with previews', () => {
    const e = env(), s = std(e);
    e.block(e.trashPath(s.B));
    const res = s.store.forget(s.rows([s.A, s.B]));
    assert.deepEqual(res.map(r => r.id), [s.B.id]);
    assert.match(res[0].error, failMsg(s.B));
    assert.deepEqual(ids(s.store), idOf([s.B, s.C]));
    assert.equal(fs.existsSync(e.trashPath(s.A)), false);
    assert.deepEqual(e.T(), e.expT([s.B, s.C], [s.A]));
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    const { before, missing } = e.restart();
    assert.deepEqual(before, idOf([s.A, s.B, s.C]));
    assert.deepEqual(missing, [s.A.id]);
  });

  it('every unlink fails: errors returned in input order, nothing removed, no thumbnails touched', () => {
    const e = env(), s = std(e);
    e.block(e.trashPath(s.A)); e.block(e.trashPath(s.B));
    const res = s.store.forget(s.rows([s.A, s.B]));
    assert.deepEqual(res.map(r => r.id), [s.A.id, s.B.id]);
    assert.deepEqual(ids(s.store), idOf([s.A, s.B, s.C]));
    assert.deepEqual(e.T(), e.expT([s.A, s.B, s.C]));
  });

  it('ROW A unlink ENOENT counts as success: no error, record and previews removed', () => {
    const e = env(), s = std(e);
    fs.rmSync(e.trashPath(s.A));
    assert.deepEqual(s.store.forget(s.rows([s.A, s.B])), []);
    assert.deepEqual(ids(s.store), [s.C.id]);
    assert.deepEqual(e.T(), e.expT([s.C], [s.A, s.B]));
  });

  it('ROW .thumbs unreadable: returns [] (no exception), records removed, previews unchanged', () => {
    const e = env(), s = std(e), before = e.T();
    const res = e.locked(() => s.store.forget(s.rows([s.A, s.B])));
    assert.deepEqual(res, []);
    assert.deepEqual(ids(s.store), [s.C.id]);
    assert.deepEqual(e.T(), before);
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
  });

  it('ROW .thumbs folder absent: returns [] and does not create it', () => {
    const e = env(), store = e.open();
    const a = store.addFromBuffer('a.pdf', Buffer.from('x')); store.trash(a.id);
    assert.deepEqual(store.forget([store.documents[0]]), []);
    assert.equal(store.documents.length, 0);
    assert.equal(fs.existsSync(e.thumbDir), false);
  });

  it('ROW one matching preview cannot be unlinked: the rest are removed, failure is silent', () => {
    const e = env(), s = std(e);
    e.blockThumb(`${s.A.id}-10-20.jpg`);
    const res = s.store.forget(s.rows([s.A, s.B]));
    assert.deepEqual(res, []);
    assert.deepEqual(ids(s.store), [s.C.id]);
    const exp = sorted([...e.expT([s.C], [s.A, s.B]), `${s.A.id}-10-20.jpg`]);
    assert.deepEqual(e.T(), exp);
  });

  it('forgets an active record by unlinking its live file', () => {
    const e = env(), s = std(e);
    assert.deepEqual(s.store.forget(s.rows([s.C])), []);
    assert.equal(fs.existsSync(e.livePath(s.C)), false);
    assert.deepEqual(ids(s.store), idOf([s.A, s.B]));
    assert.deepEqual(e.T(), e.expT([s.A, s.B], [s.C]));
  });
});

// ------------------------------------------------------------------------------------------------ dropThumbs
describe('dropThumbs name rules', () => {
  const ID1 = 'aaaaaaaaaaaa', ID2 = 'bbbbbbbbbbbb';
  const removed = [`${ID1}-1-2.jpg`, `${ID1}-1-3.png`, `${ID1}-100-999.jpg`, `${ID1}-5-5.jpg`, `${ID1}-5-5.png`];
  const kept = [
    `${ID2}-1-2.jpg`, `${ID1}-extra.jpg`, `${ID1}-1-2.webp`, `${ID1}-1-2.JPG`, `${ID1}-1-2.PNG`, 'AAAAAAAAAAAA-1-2.jpg',
    'aaaaaaaaaaa-1-2.jpg', `${ID1}-1-2.jpg.bak`, `.${ID1}-1-2.jpg`, `${ID1}-1-2-3.jpg`, `${ID1}--2.jpg`, `${ID1}-1-.jpg`,
    `${ID1}--1-2.jpg`, `${ID1}-1.5-2.jpg`, `${ID1}-1-2.jpeg`, 'aaaaaaaaaaaaa-1-2.jpg', `${ID1}-1 -2.jpg`, ` ${ID1}-1-2.jpg`,
    `x${ID1}-1-2.jpg`, 'notes.txt', `${ID1}.jpg`, `${ID1}-1-2`, `${ID1}-a-2.jpg`, `${ID1}-1-b.png`,
  ];

  it('removes every size/mtime/extension variant of the ID and nothing else; returns the count', () => {
    const e = env(); e.putThumbs([...removed, ...kept]);
    const store = e.open();
    assert.equal(store.dropThumbs(new Set([ID1])), removed.length);
    assert.deepEqual(e.T(), sorted(kept));
  });

  it('handles several ids in one Set and ignores ids with no record', () => {
    const e = env(); e.putThumbs([...removed, ...kept]);
    const store = e.open();
    assert.equal(store.dropThumbs(new Set([ID1, ID2])), removed.length + 1);
    assert.deepEqual(e.T(), sorted(kept.filter(n => n !== `${ID2}-1-2.jpg`)));
  });

  it('an uppercase id in the Set never matches a lowercase-only pattern', () => {
    const e = env(); e.putThumbs(['AAAAAAAAAAAA-1-2.jpg', `${ID1}-1-2.jpg`]);
    assert.equal(e.open().dropThumbs(new Set(['AAAAAAAAAAAA'])), 0);
    assert.deepEqual(e.T(), sorted(['AAAAAAAAAAAA-1-2.jpg', `${ID1}-1-2.jpg`]));
  });

  it('empty Set returns 0 and removes nothing', () => {
    const e = env(); e.putThumbs(removed);
    assert.equal(e.open().dropThumbs(new Set()), 0);
    assert.deepEqual(e.T(), sorted(removed));
  });

  it('missing .thumbs returns 0 and does not create the folder', () => {
    const e = env(), store = e.open();
    assert.equal(store.dropThumbs(new Set([ID1])), 0);
    assert.equal(fs.existsSync(e.thumbDir), false);
  });

  it('unreadable .thumbs returns 0', () => {
    const e = env(); e.putThumbs(removed);
    const store = e.open();
    assert.equal(e.locked(() => store.dropThumbs(new Set([ID1]))), 0);
    assert.deepEqual(e.T(), sorted(removed));
  });

  it('a matching entry that cannot be unlinked is skipped silently and not counted', () => {
    const e = env(); e.putThumbs(removed);
    e.blockThumb(`${ID1}-1-2.jpg`);
    const store = e.open();
    assert.equal(store.dropThumbs(new Set([ID1])), removed.length - 1);
    assert.deepEqual(e.T(), [`${ID1}-1-2.jpg`]);
  });

  it('does not read or write metadata', () => {
    const e = env(), store = e.open();
    const a = store.addFromBuffer('a.pdf', Buffer.from('x'));
    e.putThumbs(GOOD(a.id)); e.ctl.attempts = 0;
    const bytes = fs.readFileSync(e.metaFile);
    assert.equal(store.dropThumbs(new Set([a.id])), 3);
    assert.equal(e.ctl.attempts, 0);
    assert.ok(fs.readFileSync(e.metaFile).equals(bytes));
    assert.deepEqual(ids(store), [a.id], 'the record itself is untouched');
  });

  it('removal depends on id only, not on the record state (live record keeps its row)', () => {
    const e = env(), store = e.open();
    const a = store.addFromBuffer('a.pdf', Buffer.from('x'));
    e.putThumbs([...GOOD(a.id), ...JUNK(a.id)]);
    assert.equal(store.dropThumbs(new Set([a.id])), 3);
    assert.deepEqual(e.T(), sorted(JUNK(a.id)));
  });
});

// ------------------------------------------------------------------------------------------------ destroy
describe('destroy', () => {
  it('unknown id: 404 "That file does not exist."', () => {
    const e = env(), s = std(e);
    const err = thrown(() => s.store.destroy('0123456789ab'));
    assert.equal(err.status, 404);
    assert.equal(err.message, 'That file does not exist.');
    assert.equal(e.ctl.attempts, 0);
  });

  it('active record: 409, record, file and previews untouched', () => {
    const e = env(), s = std(e);
    const err = thrown(() => s.store.destroy(s.C.id));
    assert.equal(err.status, 409);
    assert.equal(err.message, 'Remove the file first. Only files in the trash can be deleted.');
    assert.equal(fs.existsSync(e.livePath(s.C)), true);
    assert.deepEqual(ids(s.store), idOf([s.A, s.B, s.C]));
    assert.deepEqual(e.T(), e.expT([s.A, s.B, s.C]));
  });

  it('success: returns {id,file,deleted:true}; saves the remaining list to the metadata path', () => {
    const e = env(), s = std(e);
    const r = s.store.destroy(s.A.id);
    assert.deepEqual(r, { id: s.A.id, file: s.A.file, deleted: true });
    assert.equal(e.ctl.attempts, 1);
    assert.equal(e.ctl.last.file, e.metaFile);
    assert.equal(e.ctl.last.data.version, 1);
    assert.deepEqual(sorted(e.ctl.last.data.documents.map(x => x.id)), idOf([s.B, s.C]));
    assert.deepEqual(e.J(), idOf([s.B, s.C]));
    assert.deepEqual(ids(s.store), idOf([s.B, s.C]));
    assert.equal(fs.existsSync(e.trashPath(s.A)), false);
    assert.deepEqual(e.T(), e.expT([s.B, s.C], [s.A]));
    assert.deepEqual(e.restart().before, idOf([s.B, s.C]));
  });

  it('save:false: no save, J keeps A, restart finds A and lists it missing', () => {
    const e = env(), s = std(e);
    const r = s.store.destroy(s.A.id, { save: false });
    assert.deepEqual(r, { id: s.A.id, file: s.A.file, deleted: true });
    assert.equal(e.ctl.attempts, 0);
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    assert.deepEqual(ids(s.store), idOf([s.B, s.C]));
    const { before, missing } = e.restart();
    assert.deepEqual(before, idOf([s.A, s.B, s.C]));
    assert.deepEqual(missing, [s.A.id]);
  });

  it('ROW trash file cannot be unlinked: 500 "Could not delete <file>: <code>", record + previews + J retained', () => {
    const e = env(), s = std(e);
    e.block(e.trashPath(s.A));
    const err = thrown(() => s.store.destroy(s.A.id));
    assert.equal(err.status, 500);
    assert.match(err.message, failMsg(s.A));
    assert.deepEqual(ids(s.store), idOf([s.A, s.B, s.C]));
    assert.deepEqual(e.T(), e.expT([s.A, s.B, s.C]));
    assert.equal(e.ctl.attempts, 0);
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    assert.deepEqual(e.restart().missing, [], 'A path still exists (a directory); nothing is missing');
  });

  it('ENOENT on the file is tolerated: record and previews still go', () => {
    const e = env(), s = std(e);
    fs.rmSync(e.trashPath(s.A));
    assert.equal(s.store.destroy(s.A.id).deleted, true);
    assert.deepEqual(e.J(), idOf([s.B, s.C]));
    assert.deepEqual(e.T(), e.expT([s.B, s.C], [s.A]));
  });

  it('ROW save throws after deletion: original error (no status); memory pruned, J stale, restart resurrects A as missing', () => {
    const e = env(), s = std(e);
    e.ctl.fail = true;
    const err = thrown(() => s.store.destroy(s.A.id));
    assert.equal(err.message, 'save failed');
    assert.equal(err.status, undefined);
    assert.deepEqual(ids(s.store), idOf([s.B, s.C]));
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    assert.equal(fs.existsSync(e.trashPath(s.A)), false);
    assert.deepEqual(e.T(), e.expT([s.B, s.C], [s.A]));
    e.ctl.fail = false;
    const { before, missing } = e.restart();
    assert.deepEqual(before, idOf([s.A, s.B, s.C]));
    assert.deepEqual(missing, [s.A.id]);
  });

  it('ROW same-instance retry after save failure gets 404 (spec-described behaviour)', () => {
    const e = env(), s = std(e);
    e.ctl.fail = true;
    thrown(() => s.store.destroy(s.A.id));
    e.ctl.fail = false;
    assert.equal(thrown(() => s.store.destroy(s.A.id)).status, 404);
  });

  it('ROW retry after restart tolerates ENOENT and saves the stale record away', () => {
    const e = env(), s = std(e);
    e.ctl.fail = true;
    thrown(() => s.store.destroy(s.A.id));
    e.ctl.fail = false;
    const R = e.open();
    assert.equal(R.destroy(s.A.id).deleted, true);
    assert.deepEqual(e.J(), idOf([s.B, s.C]));
  });

  it('ROW preview unlink failure is swallowed: success, J saved, other previews removed', () => {
    const e = env(), s = std(e);
    e.blockThumb(`${s.A.id}-11-21.png`);
    const r = s.store.destroy(s.A.id);
    assert.equal(r.deleted, true);
    assert.deepEqual(e.J(), idOf([s.B, s.C]));
    assert.deepEqual(e.T(), sorted([...e.expT([s.B, s.C], [s.A]), `${s.A.id}-11-21.png`]));
  });

  it('ROW .thumbs unreadable is swallowed: success, J saved, previews unchanged', () => {
    const e = env(), s = std(e), before = e.T();
    const r = e.locked(() => s.store.destroy(s.A.id));
    assert.equal(r.deleted, true);
    assert.deepEqual(e.J(), idOf([s.B, s.C]));
    assert.deepEqual(e.T(), before);
  });

  it('no .thumbs folder: deletion works and the folder is not created', () => {
    const e = env(), store = e.open();
    const a = store.addFromBuffer('a.pdf', Buffer.from('x')); store.trash(a.id);
    assert.equal(store.destroy(a.id).deleted, true);
    assert.equal(fs.existsSync(e.thumbDir), false);
    assert.deepEqual(e.J(), []);
  });

  it('several previews of one doc, junk with the same prefix: owned removed, junk stays, other docs stay', () => {
    const e = env(), s = std(e);
    assert.equal(s.store.destroy(s.B.id).deleted, true);
    assert.deepEqual(left(e, s.B), []);
    for (const n of JUNK(s.B.id)) assert.ok(e.T().includes(n), `${n} must stay`);
    for (const n of GOOD(s.A.id)) assert.ok(e.T().includes(n));
    assert.ok(e.T().includes(U));
  });
});

// ------------------------------------------------------------------------------------------------ trash (setup behaviour used by the spec)
describe('trash', () => {
  it('404 for unknown id; already trashed record returns without saving', () => {
    const e = env(), s = std(e);
    assert.equal(thrown(() => s.store.trash('0123456789ab')).status, 404);
    s.store.trash(s.A.id);
    assert.equal(e.ctl.attempts, 0);
  });

  it('removes no thumbnail', () => {
    const e = env(), s = std(e);
    s.store.trash(s.C.id);
    assert.deepEqual(e.T(), e.expT([s.A, s.B, s.C]));
    assert.equal(fs.existsSync(e.trashPath(s.C)), true);
  });

  it('save failure after the rename: old live record stays in memory and J; bytes are in .trash; restart lists it missing', () => {
    const e = env(), s = std(e);
    e.ctl.fail = true;
    const err = thrown(() => s.store.trash(s.C.id));
    assert.equal(err.message, 'save failed');
    assert.equal(err.status, undefined);
    assert.equal(s.store.documents.find(r => r.id === s.C.id).trashedAt, null);
    assert.equal(e.JRec(s.C.id).trashedAt, null);
    assert.equal(fs.existsSync(e.trashPath(s.C)), true);
    assert.equal(fs.existsSync(e.livePath(s.C)), false);
    e.ctl.fail = false;
    const { R, missing } = e.restart();
    assert.equal(R.documents.find(r => r.id === s.C.id).trashedAt, null);
    assert.ok(missing.includes(s.C.id));
  });
});

// ------------------------------------------------------------------------------------------------ list / scan
describe('scan and list', () => {
  it('never delete previews and never adopt .trash or .thumbs contents', () => {
    const e = env(), s = std(e);
    fs.writeFileSync(path.join(e.thumbDir, 'stray.pdf'), 'x');
    fs.writeFileSync(path.join(e.docDir, '.trash', 'stray.pdf'), 'x');
    const before = e.T();
    s.store.list(); s.store.list({ trashed: true });
    assert.deepEqual(e.T(), before);
    assert.deepEqual(ids(s.store), idOf([s.A, s.B, s.C]));
  });

  it('adopts a top-level supported file as a folder record with a fresh id', () => {
    const e = env(), s = std(e);
    fs.writeFileSync(path.join(e.docDir, 'new.pdf'), 'x');
    fs.writeFileSync(path.join(e.docDir, 'skip.exe'), 'x');
    fs.writeFileSync(path.join(e.docDir, '.hidden.pdf'), 'x');
    assert.equal(s.store.scan(), true);
    const added = s.store.documents.filter(r => ![s.A.id, s.B.id, s.C.id].includes(r.id));
    assert.equal(added.length, 1);
    assert.equal(added[0].file, 'new.pdf');
    assert.equal(added[0].addedBy, 'folder');
    assert.match(added[0].id, /^[0-9a-f]{12}$/);
    assert.equal(s.store.scan(), false);
  });
});

// ------------------------------------------------------------------------------------------------ bulk
describe('bulk', () => {
  it('unsupported action: 400 with the exact message', () => {
    const e = env(), s = std(e);
    const err = thrown(() => s.store.bulk('explode', [s.A.id]));
    assert.equal(err.status, 400);
    assert.equal(err.message, 'The action must be trash, restore or delete.');
    assert.equal(e.ctl.attempts, 0);
  });

  it('bad ids: 400 "Choose the files first." (empty, non-array, non-string member, over 5000)', () => {
    const e = env(), s = std(e);
    const cases = [[], null, undefined, 'abc', {}, [1], [s.A.id, 7], [null], Array.from({ length: 5001 }, (_, i) => String(i))];
    for (const ids_ of cases) {
      const err = thrown(() => s.store.bulk('delete', ids_));
      assert.equal(err.status, 400, JSON.stringify(ids_)?.slice(0, 40));
      assert.equal(err.message, 'Choose the files first.');
    }
    assert.deepEqual(ids(s.store), idOf([s.A, s.B, s.C]));
    assert.equal(e.ctl.attempts, 0);
  });

  it('exactly 5000 ids is accepted: unknown ids become failed rows, no save', () => {
    const e = env(), s = std(e);
    const many = Array.from({ length: 5000 }, (_, i) => i.toString(16).padStart(12, '0'));
    const r = s.store.bulk('delete', many);
    assert.equal(r.done.length, 0);
    assert.equal(r.failed.length, 5000);
    assert.equal(e.ctl.attempts, 0);
  });

  it('delete mixed: independent results, ONE save, exact failure text, previews of A,B gone', () => {
    const e = env(), s = std(e);
    const ghost = 'ffffffffffff';
    const r = s.store.bulk('delete', [s.A.id, s.C.id, ghost, s.B.id]);
    assert.deepEqual(r.done, [{ id: s.A.id, file: s.A.file, deleted: true }, { id: s.B.id, file: s.B.file, deleted: true }]);
    assert.deepEqual(r.failed, [
      { id: s.C.id, error: 'Remove the file first. Only files in the trash can be deleted.' },
      { id: ghost, error: 'That file does not exist.' },
    ]);
    assert.equal(e.ctl.attempts, 1);
    assert.deepEqual(e.J(), [s.C.id]);
    assert.deepEqual(ids(s.store), [s.C.id]);
    assert.deepEqual(e.T(), e.expT([s.C], [s.A, s.B]));
    assert.deepEqual(e.restart().before, [s.C.id]);
  });

  it('duplicates are processed once (no 404 for the repeat)', () => {
    const e = env(), s = std(e);
    const r = s.store.bulk('delete', [s.A.id, s.A.id, s.B.id, s.A.id]);
    assert.equal(r.done.length, 2);
    assert.deepEqual(r.failed, []);
    assert.equal(e.ctl.attempts, 1);
  });

  it('a second bulk delete of an id already deleted on the same instance reports 404 and does not save', () => {
    const e = env(), s = std(e);
    s.store.bulk('delete', [s.A.id]); e.ctl.attempts = 0;
    const r = s.store.bulk('delete', [s.A.id]);
    assert.deepEqual(r, { done: [], failed: [{ id: s.A.id, error: 'That file does not exist.' }] });
    assert.equal(e.ctl.attempts, 0);
  });

  it('ROW A unlink fails and nothing else succeeds: failed row, loop continues, no save, restart unchanged', () => {
    const e = env(), s = std(e);
    e.block(e.trashPath(s.A));
    const r = s.store.bulk('delete', [s.A.id, s.C.id]);
    assert.deepEqual(r.done, []);
    assert.equal(r.failed.length, 2);
    assert.equal(r.failed[0].id, s.A.id);
    assert.match(r.failed[0].error, failMsg(s.A));
    assert.equal(e.ctl.attempts, 0);
    assert.deepEqual(ids(s.store), idOf([s.A, s.B, s.C]));
    assert.deepEqual(e.T(), e.expT([s.A, s.B, s.C]));
    assert.deepEqual(e.restart().before, idOf([s.A, s.B, s.C]));
  });

  it('ROW B fails after A succeeded: failed adds B, final save persists B,C, previews of A gone / B present', () => {
    const e = env(), s = std(e);
    e.block(e.trashPath(s.B));
    const r = s.store.bulk('delete', [s.A.id, s.B.id]);
    assert.deepEqual(r.done.map(x => x.id), [s.A.id]);
    assert.equal(r.failed.length, 1);
    assert.equal(r.failed[0].id, s.B.id);
    assert.match(r.failed[0].error, failMsg(s.B));
    assert.equal(e.ctl.attempts, 1);
    assert.deepEqual(e.J(), idOf([s.B, s.C]));
    assert.deepEqual(e.T(), e.expT([s.B, s.C], [s.A]));
    assert.deepEqual(e.restart().before, idOf([s.B, s.C]));
  });

  it('ROW final save throws: original error, no result; memory C, J stale, restart A,B,C with A,B missing; retry = 404 rows', () => {
    const e = env(), s = std(e);
    e.ctl.fail = true;
    const err = thrown(() => s.store.bulk('delete', [s.A.id, s.B.id]));
    assert.equal(err.message, 'save failed');
    assert.equal(err.status, undefined);
    assert.deepEqual(ids(s.store), [s.C.id]);
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    assert.equal(fs.existsSync(e.trashPath(s.A)), false);
    assert.equal(fs.existsSync(e.trashPath(s.B)), false);
    assert.deepEqual(e.T(), e.expT([s.C], [s.A, s.B]));
    e.ctl.fail = false;
    const retry = s.store.bulk('delete', [s.A.id, s.B.id]);
    assert.deepEqual(retry.done, []);
    assert.deepEqual(retry.failed.map(f => f.error), ['That file does not exist.', 'That file does not exist.']);
    const { before, missing } = e.restart();
    assert.deepEqual(before, idOf([s.A, s.B, s.C]));
    assert.deepEqual(missing, idOf([s.A, s.B]));
  });

  it('ROW restart after the failed save, bulk retry tolerates ENOENT and persists', () => {
    const e = env(), s = std(e);
    e.ctl.fail = true;
    thrown(() => s.store.bulk('delete', [s.A.id, s.B.id]));
    e.ctl.fail = false;
    const R = e.open();
    const r = R.bulk('delete', [s.A.id, s.B.id]);
    assert.equal(r.done.length, 2);
    assert.deepEqual(e.J(), [s.C.id]);
  });

  it('preview unlink failure never enters failed', () => {
    const e = env(), s = std(e);
    e.blockThumb(`${s.A.id}-10-20.jpg`);
    const r = s.store.bulk('delete', [s.A.id]);
    assert.deepEqual(r.failed, []);
    assert.equal(r.done.length, 1);
  });

  it('trash: one save; then restore: one save; files move and records follow', () => {
    const e = env(), s = std(e);
    const t = s.store.bulk('trash', [s.C.id, 'ffffffffffff']);
    assert.equal(t.done.length, 1);
    assert.deepEqual(t.failed, [{ id: 'ffffffffffff', error: 'That file does not exist.' }]);
    assert.equal(e.ctl.attempts, 1);
    assert.equal(fs.existsSync(e.trashPath(s.C)), true);
    assert.notEqual(e.JRec(s.C.id).trashedAt, null);
    e.ctl.attempts = 0;
    const r = s.store.bulk('restore', [s.C.id, s.A.id]);
    assert.equal(r.done.length, 2);
    assert.equal(e.ctl.attempts, 1);
    assert.equal(e.JRec(s.C.id).trashedAt, null);
    assert.equal(e.JRec(s.A.id).trashedAt, null);
    assert.equal(fs.existsSync(e.livePath(s.C)), true);
    assert.equal(fs.existsSync(e.livePath(s.A)), true);
    assert.deepEqual(e.T(), e.expT([s.A, s.B, s.C]), 'trash and restore never touch previews');
  });

  it('restore of an already active record returns its view', () => {
    const e = env(), s = std(e);
    const r = s.store.bulk('restore', [s.C.id]);
    assert.equal(r.done.length, 1);
    assert.equal(r.done[0].id, s.C.id);
    assert.deepEqual(r.failed, []);
  });

  it('ROW bulk trash with a failing final save: throws original error; J stale; restart lists the file missing', () => {
    const e = env(), s = std(e);
    e.ctl.fail = true;
    const err = thrown(() => s.store.bulk('trash', [s.C.id]));
    assert.equal(err.message, 'save failed');
    assert.equal(e.JRec(s.C.id).trashedAt, null);
    assert.equal(fs.existsSync(e.trashPath(s.C)), true);
    e.ctl.fail = false;
    const { R, missing } = e.restart();
    assert.equal(R.documents.find(r => r.id === s.C.id).trashedAt, null);
    assert.ok(missing.includes(s.C.id));
  });
});

// ------------------------------------------------------------------------------------------------ emptyTrash
describe('emptyTrash', () => {
  it('nothing trashed: {done:[],failed:[]}, no save, orphan preview stays', () => {
    const e = env(), store = e.open();
    const c = store.addFromBuffer('c.pdf', Buffer.from('x'));
    e.putThumbs([...GOOD(c.id), U]); e.ctl.attempts = 0;
    const before = e.T();
    assert.deepEqual(store.emptyTrash(), { done: [], failed: [] });
    assert.equal(e.ctl.attempts, 0);
    assert.deepEqual(e.T(), before);
  });

  it('nothing trashed and no .thumbs: does not create the folder', () => {
    const e = env(), store = e.open();
    assert.deepEqual(store.emptyTrash(), { done: [], failed: [] });
    assert.equal(fs.existsSync(e.thumbDir), false);
  });

  it('ROW save succeeds: done [A,B], one save, M=J=[C], previews of A,B gone, junk + C + orphan stay', () => {
    const e = env(), s = std(e);
    const r = s.store.emptyTrash();
    assert.deepEqual(sorted(r.done), idOf([s.A, s.B]));
    assert.deepEqual(r.failed, []);
    assert.equal(e.ctl.attempts, 1);
    assert.deepEqual(ids(s.store), [s.C.id]);
    assert.deepEqual(e.J(), [s.C.id]);
    assert.equal(fs.existsSync(e.livePath(s.C)), true);
    assert.deepEqual(e.T(), e.expT([s.C], [s.A, s.B]));
    assert.deepEqual(e.restart().before, [s.C.id]);
  });

  it('ROW A fails, B succeeds: done [B], failed [A], saved; A retained with its previews; fresh R = A,C', () => {
    const e = env(), s = std(e);
    e.block(e.trashPath(s.A));
    const r = s.store.emptyTrash();
    assert.deepEqual(r.done, [s.B.id]);
    assert.equal(r.failed.length, 1);
    assert.equal(r.failed[0].id, s.A.id);
    assert.match(r.failed[0].error, failMsg(s.A));
    assert.equal(e.ctl.attempts, 1);
    assert.deepEqual(ids(s.store), idOf([s.A, s.C]));
    assert.deepEqual(e.J(), idOf([s.A, s.C]));
    assert.deepEqual(e.T(), e.expT([s.A, s.C], [s.B]));
    assert.deepEqual(e.restart().before, idOf([s.A, s.C]));
  });

  it('ROW every unlink fails: reports each failure, no save, nothing changes', () => {
    const e = env(), s = std(e);
    e.block(e.trashPath(s.A)); e.block(e.trashPath(s.B));
    const r = s.store.emptyTrash();
    assert.deepEqual(r.done, []);
    assert.deepEqual(sorted(r.failed.map(f => f.id)), idOf([s.A, s.B]));
    assert.equal(e.ctl.attempts, 0);
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    assert.deepEqual(e.T(), e.expT([s.A, s.B, s.C]));
  });

  it('ROW previews unreadable: no throw, still saves; previews left unchanged', () => {
    const e = env(), s = std(e), before = e.T();
    const r = e.locked(() => s.store.emptyTrash());
    assert.deepEqual(sorted(r.done), idOf([s.A, s.B]));
    assert.deepEqual(e.J(), [s.C.id]);
    assert.deepEqual(e.T(), before);
  });

  it('ROW one preview cannot be unlinked: swallowed; others removed; save runs', () => {
    const e = env(), s = std(e);
    e.blockThumb(`${s.B.id}-10-22.jpg`);
    const r = s.store.emptyTrash();
    assert.deepEqual(r.failed, []);
    assert.deepEqual(e.J(), [s.C.id]);
    assert.deepEqual(e.T(), sorted([...e.expT([s.C], [s.A, s.B]), `${s.B.id}-10-22.jpg`]));
  });

  it('ROW save throws: original error (no status); M=C, J stale, files and previews gone; restart A,B,C missing; same-instance retry is a no-op', () => {
    const e = env(), s = std(e);
    e.ctl.fail = true;
    const err = thrown(() => s.store.emptyTrash());
    assert.equal(err.message, 'save failed');
    assert.equal(err.status, undefined);
    assert.deepEqual(ids(s.store), [s.C.id]);
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    assert.equal(fs.existsSync(e.trashPath(s.A)), false);
    assert.deepEqual(e.T(), e.expT([s.C], [s.A, s.B]));
    e.ctl.fail = false;
    assert.deepEqual(s.store.emptyTrash(), { done: [], failed: [] });
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]), 'same-instance retry cannot repair J');
    const { before, missing } = e.restart();
    assert.deepEqual(before, idOf([s.A, s.B, s.C]));
    assert.deepEqual(missing, idOf([s.A, s.B]));
  });

  it('ROW after restart, emptyTrash tolerates ENOENT and repairs J', () => {
    const e = env(), s = std(e);
    e.ctl.fail = true;
    thrown(() => s.store.emptyTrash());
    e.ctl.fail = false;
    const R = e.open();
    const r = R.emptyTrash();
    assert.deepEqual(sorted(r.done), idOf([s.A, s.B]));
    assert.deepEqual(e.J(), [s.C.id]);
  });

  it('no .thumbs folder: works and does not create it', () => {
    const e = env(), store = e.open();
    const a = store.addFromBuffer('a.pdf', Buffer.from('x')); store.trash(a.id);
    assert.deepEqual(store.emptyTrash().done, [a.id]);
    assert.equal(fs.existsSync(e.thumbDir), false);
    assert.deepEqual(e.J(), []);
  });
});

// ------------------------------------------------------------------------------------------------ purge
describe('purge', () => {
  it('LIMITS.trashDays is 30', () => assert.equal(LIMITS.trashDays, 30));

  it('boundary: exactly 30 days old is retained; one millisecond older is eligible (strict <)', () => {
    const e = env(), store = e.open();
    const a = store.addFromBuffer('a.pdf', Buffer.from('x'));
    const t0 = e.clock.now();
    store.trash(a.id);
    e.putThumbs(GOOD(a.id)); e.ctl.attempts = 0;
    assert.equal(Date.parse(e.JRec(a.id).trashedAt), t0, 'fixture: trashedAt is the whole-second clock');
    assert.deepEqual(store.purge(t0 + 30 * DAY), []);
    assert.equal(e.ctl.attempts, 0);
    assert.deepEqual(ids(store), [a.id]);
    assert.equal(fs.existsSync(e.trashPath(a)), true);
    assert.deepEqual(e.T(), sorted(GOOD(a.id)));
    assert.deepEqual(store.purge(t0 + 30 * DAY + 1), [a.id]);
    assert.deepEqual(ids(store), []);
    assert.deepEqual(e.J(), []);
    assert.deepEqual(e.T(), []);
  });

  it('default clock: purge() with no argument uses now()', () => {
    const e = env(), s = std(e);
    assert.deepEqual(s.store.purge(), []);
    e.clock.advance(31 * DAY);
    assert.deepEqual(sorted(s.store.purge()), idOf([s.A, s.B]));
    assert.deepEqual(e.J(), [s.C.id]);
  });

  it('no eligible rows: [], no save, active/ineligible previews and orphan stay', () => {
    const e = env(), s = std(e), before = e.T();
    assert.deepEqual(s.store.purge(e.clock.now() + 29 * DAY), []);
    assert.equal(e.ctl.attempts, 0);
    assert.deepEqual(e.T(), before);
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
  });

  it('only expired rows go: a recently trashed row and active row keep file, record and previews', () => {
    const e = env(), s = std(e);
    e.clock.advance(31 * DAY);
    const D = s.store.addFromBuffer('d.pdf', Buffer.from('x')); s.store.trash(D.id);
    e.putThumbs([...GOOD(D.id), ...JUNK(D.id)]); e.ctl.attempts = 0;
    assert.deepEqual(sorted(s.store.purge()), idOf([s.A, s.B]));
    assert.equal(e.ctl.attempts, 1);
    assert.deepEqual(ids(s.store), idOf([s.C, D]));
    assert.deepEqual(e.J(), idOf([s.C, D]));
    assert.equal(fs.existsSync(e.trashPath(D)), true);
    assert.deepEqual(e.T(), e.expT([s.C, D], [s.A, s.B]));
  });

  it('ROW A unlink fails, B succeeds: returns [B] only, saves, A kept with previews', () => {
    const e = env(), s = std(e);
    e.clock.advance(31 * DAY);
    e.block(e.trashPath(s.A));
    assert.deepEqual(s.store.purge(), [s.B.id]);
    assert.equal(e.ctl.attempts, 1);
    assert.deepEqual(ids(s.store), idOf([s.A, s.C]));
    assert.deepEqual(e.J(), idOf([s.A, s.C]));
    assert.deepEqual(e.T(), e.expT([s.A, s.C], [s.B]));
  });

  it('ROW every unlink fails: [], no save, no throw', () => {
    const e = env(), s = std(e);
    e.clock.advance(31 * DAY);
    e.block(e.trashPath(s.A)); e.block(e.trashPath(s.B));
    assert.deepEqual(s.store.purge(), []);
    assert.equal(e.ctl.attempts, 0);
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    assert.deepEqual(e.T(), e.expT([s.A, s.B, s.C]));
  });

  it('ROW previews unreadable: swallowed, saves, returns [A,B]', () => {
    const e = env(), s = std(e), before = e.T();
    e.clock.advance(31 * DAY);
    const r = e.locked(() => s.store.purge());
    assert.deepEqual(sorted(r), idOf([s.A, s.B]));
    assert.deepEqual(e.J(), [s.C.id]);
    assert.deepEqual(e.T(), before);
  });

  it('ROW save throws: original error; M=C, J stale; restart A,B,C missing; same-instance retry returns []; restart retry repairs', () => {
    const e = env(), s = std(e);
    e.clock.advance(31 * DAY);
    e.ctl.fail = true;
    const err = thrown(() => s.store.purge());
    assert.equal(err.message, 'save failed');
    assert.equal(err.status, undefined);
    assert.deepEqual(ids(s.store), [s.C.id]);
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    assert.deepEqual(e.T(), e.expT([s.C], [s.A, s.B]));
    e.ctl.fail = false;
    assert.deepEqual(s.store.purge(), []);
    assert.deepEqual(e.J(), idOf([s.A, s.B, s.C]));
    const { before, missing } = e.restart();
    assert.deepEqual(before, idOf([s.A, s.B, s.C]));
    assert.deepEqual(missing, idOf([s.A, s.B]));
    assert.deepEqual(sorted(e.open().purge()), idOf([s.A, s.B]));
    assert.deepEqual(e.J(), [s.C.id]);
  });
});

// ------------------------------------------------------------------------------------------------ second store on the same documents folder
describe('second store on the same docs folder with its own records file', () => {
  function two() {
    const e = env(), s1 = e.open();
    const a = s1.addFromBuffer('a.pdf', Buffer.from('x'));
    const b = s1.addFromBuffer('b.pdf', Buffer.from('x')); s1.trash(b.id);
    e.putThumbs([...GOOD(a.id), ...JUNK(a.id), ...GOOD(b.id), ...JUNK(b.id), U]);
    const meta2 = path.join(e.root, 'other', 'documents.json');
    return { e, s1, a, b, meta2, s2: e.open(meta2) };
  }

  it('starts empty; purge and emptyTrash with no own rows remove no preview', () => {
    const { e, s2, a, b } = two();
    const before = e.T();
    assert.deepEqual(s2.documents, []);
    assert.deepEqual(s2.purge(e.clock.now() + 365 * DAY), []);
    assert.deepEqual(s2.emptyTrash(), { done: [], failed: [] });
    assert.deepEqual(e.T(), before);
    assert.ok(e.T().includes(GOOD(a.id)[0]) && e.T().includes(GOOD(b.id)[0]));
  });

  it('after list() adopts the active file under a fresh id, purge still removes no preview; list saves its own records file', () => {
    const { e, s2, a, meta2 } = two();
    const before = e.T();
    s2.list();
    assert.equal(s2.documents.length, 1);
    const X = s2.documents[0];
    assert.notEqual(X.id, a.id);
    assert.equal(X.file, 'a.pdf');
    assert.equal(JSON.parse(fs.readFileSync(meta2, 'utf8')).documents[0].id, X.id);
    assert.deepEqual(s2.purge(e.clock.now() + 365 * DAY), []);
    assert.deepEqual(e.T(), before);
  });

  it('deleting its own adopted record (emptyTrash) removes only its own previews', () => {
    const { e, s1, s2, a, b } = two();
    s2.list();
    const X = s2.documents[0];
    e.putThumbs([...GOOD(X.id), ...JUNK(X.id)]);
    s2.trash(X.id);
    const r = s2.emptyTrash();
    assert.deepEqual(r.done, [X.id]);
    const expected = sorted([...GOOD(a.id), ...JUNK(a.id), ...GOOD(b.id), ...JUNK(b.id), U, ...JUNK(X.id)]);
    assert.deepEqual(e.T(), expected);
    assert.ok(ids(s1).includes(a.id), 'first store still has its record');
  });

  it('deleting its own adopted record (purge) removes only its own previews', () => {
    const { e, s2, a, b } = two();
    s2.list();
    const X = s2.documents[0];
    e.putThumbs([...GOOD(X.id), ...JUNK(X.id)]);
    s2.trash(X.id);
    assert.deepEqual(s2.purge(e.clock.now() + 31 * DAY), [X.id]);
    const expected = sorted([...GOOD(a.id), ...JUNK(a.id), ...GOOD(b.id), ...JUNK(b.id), U, ...JUNK(X.id)]);
    assert.deepEqual(e.T(), expected);
  });

  it('deleting its own adopted record (destroy / bulk delete) removes only its own previews', () => {
    const { e, s2, a, b } = two();
    s2.list();
    const X = s2.documents[0];
    e.putThumbs([...GOOD(X.id), ...JUNK(X.id)]);
    s2.trash(X.id);
    const r = s2.bulk('delete', [X.id]);
    assert.equal(r.done.length, 1);
    const expected = sorted([...GOOD(a.id), ...JUNK(a.id), ...GOOD(b.id), ...JUNK(b.id), U, ...JUNK(X.id)]);
    assert.deepEqual(e.T(), expected);
  });

  it('first store deleting its trashed record leaves the second store ids untouched', () => {
    const { e, s1, s2, a, b } = two();
    s2.list();
    const X = s2.documents[0];
    e.putThumbs(GOOD(X.id));
    assert.equal(s1.destroy(b.id).deleted, true);
    assert.deepEqual(left(e, b), []);
    assert.deepEqual(sorted(e.T().filter(n => n.startsWith(X.id))), sorted(GOOD(X.id)));
    assert.deepEqual(left(e, a).length, 3);
  });
});
