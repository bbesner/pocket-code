// 1.164.1: a Claude conversation's messages, kept between opens. The transcript is append-only and reaches 20 MB in a
// long conversation; it used to be read and parsed whole on every open. Now the newest messages are kept with the byte
// they were read to, and the next read parses only the lines added since. A file that was replaced, cut short or
// rewritten (another inode, smaller, or other bytes just before the mark) is read again from the start.
import fs from 'node:fs';
import fsp from 'node:fs/promises';

const NL = 10, MARK = 256;

// Calls onLine(text) for each complete line from byte `start`. Returns the byte after the last newline and whatever
// follows it (a line still being written). Pending chunks are joined once per line, so a long line costs its length once.
export async function readLinesFrom(file, start, onLine) {
  let offset = start, pending = [], held = 0;
  for await (const chunk of fs.createReadStream(file, { start, highWaterMark: 512 * 1024 })) {
    let from = 0, at;
    while ((at = chunk.indexOf(NL, from)) >= 0) {
      const piece = chunk.subarray(from, at);
      onLine((pending.length ? Buffer.concat([...pending, piece]) : piece).toString('utf8'));
      offset += held + piece.length + 1; pending = []; held = 0; from = at + 1;
    }
    if (from < chunk.length) { const rest = chunk.subarray(from); pending.push(rest); held += rest.length; }
  }
  return { offset, rest: Buffer.concat(pending).toString('utf8') };
}

async function bytesBefore(file, offset) {
  const n = Math.min(MARK, offset); if (!n) return '';
  const fh = await fsp.open(file, 'r');
  try { const b = Buffer.alloc(n); const { bytesRead } = await fh.read(b, 0, n, offset - n); return b.subarray(0, bytesRead).toString('latin1'); }
  finally { await fh.close(); }
}

// A caller may add to the blocks of the message it shows; the kept one stays as it was read.
const copy = m => m.blocks ? { ...m, blocks: [...m.blocks] } : { ...m };

export class TranscriptTail {
  constructor({ normalize, keep = 600, files = 24 }) {
    this.normalize = normalize; this.keep = keep; this.files = files;
    this.held = new Map();    // file -> { ino, offset, mark, msgs, total }
    this.reading = new Map(); // file -> the read under way; reads of one file run one after another
  }
  parse(line) { if (!line.trim()) return null; try { return this.normalize(JSON.parse(line)); } catch { return null; } }
  read(file, max) {
    const p = (this.reading.get(file) || Promise.resolve()).catch(() => { }).then(() => this.readNow(file, max));
    this.reading.set(file, p);
    p.catch(() => { }).finally(() => { if (this.reading.get(file) === p) this.reading.delete(file); });
    return p;
  }
  async readNow(file, max) {
    const st = await fsp.stat(file);
    let h = this.held.get(file);
    if (h && (h.ino !== st.ino || st.size < h.offset || await bytesBefore(file, h.offset) !== h.mark)) h = null;
    h ||= { ino: st.ino, offset: 0, mark: '', msgs: [], total: 0 };
    const fresh = []; let added = 0;
    const { offset, rest } = await readLinesFrom(file, h.offset, line => {
      const m = this.parse(line); if (!m) return;
      added++; fresh.push(m); if (fresh.length > this.keep * 2) fresh.splice(0, fresh.length - this.keep);
    });
    const next = { ino: st.ino, offset, mark: offset === h.offset ? h.mark : await bytesBefore(file, offset), msgs: added ? [...h.msgs, ...fresh].slice(-this.keep) : h.msgs, total: h.total + added };
    this.held.delete(file); this.held.set(file, next); // most recent last
    if (this.held.size > this.files) this.held.delete(this.held.keys().next().value);
    const last = this.parse(rest); // complete, but its newline is not written yet: shown now, counted when the line ends
    const msgs = last ? [...next.msgs, last] : next.msgs;
    return { msgs: msgs.slice(-max).map(copy), total: next.total + (last ? 1 : 0) };
  }
}
