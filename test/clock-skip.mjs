// Tests only: loaded into server.mjs with NODE_OPTIONS=--import, so a test need not wait for a limit of minutes. While the
// file CLOCK_SKIP_FILE exists, Date.now() is the number of milliseconds in it ahead. With CLOCK_MINUTE_MS, work done once a
// minute is done that often instead. Any other process is left alone.
import fs from 'node:fs';

if (/(^|\/)server\.mjs$/.test(process.argv[1] || '')) {
  const ctl = process.env.CLOCK_SKIP_FILE, minute = Number(process.env.CLOCK_MINUTE_MS);
  if (ctl) {
    const now = Date.now.bind(Date);
    Date.now = () => { try { return now() + (Number(fs.readFileSync(ctl, 'utf8')) || 0); } catch { return now(); } };
  }
  if (minute) {
    const every = globalThis.setInterval;
    globalThis.setInterval = (fn, ms, ...args) => every(fn, ms === 60_000 ? minute : ms, ...args);
  }
}
