// Recurring schedules for agent assignments (1.131): calendar rules in cron syntax, fixed intervals and an optional end.
// Every time is evaluated as a wall-clock time in the assignment's time zone, so 9:00 AM stays 9:00 AM across a clock change.
export const DAY = 86_400_000;
export const UNITS = { minute: 60_000, hour: 3_600_000, day: DAY, week: 7 * DAY };
export const LIMITS = { cronLines: 24, cronLength: 120, every: 100_000, searchDays: 366 * 5 };
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ORDINALS = ['', 'first', 'second', 'third', 'fourth', 'fifth'];

export function localClock(timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
  });
}
export function wallDateTime(clock, at) {
  const parts = Object.fromEntries(clock.formatToParts(at).map(p => [p.type, p.value]));
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${parts.fractionalSecond}`;
}
export function wallInstant(clock, local) {
  // Look at both offsets across a clock change. Use the earlier repeated time or, for a skipped time, move it forward by the gap.
  const wall = Date.parse(`${local}Z`);
  const candidates = [-DAY, DAY].map(delta => {
    const sample = wall + delta;
    return wall - (Date.parse(`${wallDateTime(clock, sample)}Z`) - sample);
  }).sort((a, b) => a - b);
  return candidates.find(at => wallDateTime(clock, at) >= local);
}
const pad = n => String(n).padStart(2, '0');
const isoDate = ms => new Date(ms).toISOString().slice(0, 10);
const fail = message => { throw Error(message); };

// ---- cron ----
function value(token, names, offset = 0) {
  const upper = token.toUpperCase();
  const named = names ? names.indexOf(upper) : -1;
  if (named >= 0) return named + offset;
  return /^\d{1,2}$/.test(token) ? Number(token) : NaN;
}
function range(text, min, max, names, offset) {
  const [base, stepText] = text.split('/');
  if (text.split('/').length > 2) return null;
  const step = stepText === undefined ? 1 : /^\d{1,3}$/.test(stepText) ? Number(stepText) : NaN;
  if (!(step >= 1)) return null;
  let from, to;
  if (base === '*' || base === '?') [from, to] = [min, max];
  else if (base.includes('-')) {
    const [a, b] = base.split('-');
    [from, to] = [value(a, names, offset), value(b, names, offset)];
  } else {
    from = value(base, names, offset);
    to = stepText === undefined ? from : max;
  }
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < min || to > max || from > to) return null;
  const out = [];
  for (let v = from; v <= to; v += step) out.push(v);
  return out;
}
function field(text, min, max, names, offset, label) {
  const values = new Set();
  for (const part of text.split(',')) {
    const r = range(part, min, max, names, offset);
    if (!r) fail(`Check the ${label} in the cron rule (“${text}”).`);
    r.forEach(v => values.add(v));
  }
  return values;
}
export function parseCron(expr) {
  const text = String(expr || '').trim().replace(/\s+/g, ' ');
  if (!text || text.length > LIMITS.cronLength) fail('Enter a cron rule of up to 120 characters.');
  const parts = text.split(' ');
  if (parts.length !== 5) fail(`A cron rule has five parts: minute hour day-of-month month weekday (“${text}”).`);
  const [m, h, dom, mon, dow] = parts;
  const spec = {
    minutes: [...field(m, 0, 59, null, 0, 'minute')].sort((a, b) => a - b),
    hours: [...field(h, 0, 23, null, 0, 'hour')].sort((a, b) => a - b),
    months: field(mon, 1, 12, MONTHS, 1, 'month'),
    dom: { any: dom === '*' || dom === '?', days: new Set(), last: false },
    dow: { any: dow === '*' || dow === '?', days: new Set(), last: new Set(), nth: [] },
  };
  if (!spec.dom.any) for (const part of dom.split(',')) {
    if (part.toUpperCase() === 'L') spec.dom.last = true;
    else field(part, 1, 31, null, 0, 'day of the month').forEach(v => spec.dom.days.add(v));
  }
  if (!spec.dow.any) for (const part of dow.split(',')) {
    const last = /^(\w+)L$/i.exec(part), nth = /^(\w+)#([1-5])$/.exec(part);
    const day = token => { const v = value(token, WEEKDAYS); return v === 7 ? 0 : v; };
    if (last && part.toUpperCase() !== 'L') {
      const d = day(last[1]);
      if (!(d >= 0 && d <= 6)) fail(`Check the weekday in the cron rule (“${dow}”).`);
      spec.dow.last.add(d);
    } else if (nth) {
      const d = day(nth[1]);
      if (!(d >= 0 && d <= 6)) fail(`Check the weekday in the cron rule (“${dow}”).`);
      spec.dow.nth.push({ d, n: Number(nth[2]) });
    } else field(part, 0, 7, WEEKDAYS, 0, 'weekday').forEach(v => spec.dow.days.add(v === 7 ? 0 : v));
  }
  return spec;
}
function dayMatches(spec, ms) {
  const date = new Date(ms);
  const y = date.getUTCFullYear(), mo = date.getUTCMonth() + 1, d = date.getUTCDate(), w = date.getUTCDay();
  if (!spec.months.has(mo)) return false;
  const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const domOk = spec.dom.days.has(d) || (spec.dom.last && d === lastDay);
  const dowOk = spec.dow.days.has(w) || (spec.dow.last.has(w) && d + 7 > lastDay) ||
    spec.dow.nth.some(x => x.d === w && Math.ceil(d / 7) === x.n);
  if (spec.dom.any && spec.dow.any) return true;
  if (spec.dom.any) return dowOk;
  if (spec.dow.any) return domOk;
  return domOk || dowOk; // standard cron: a restricted day of the month OR a restricted weekday
}
export function nextCron(spec, after, clock) {
  const start = wallDateTime(clock, after);
  const startDay = Date.parse(`${start.slice(0, 10)}T00:00:00.000Z`), startHM = start.slice(11, 16);
  for (let i = 0; i <= LIMITS.searchDays; i++) {
    const day = startDay + i * DAY;
    if (!dayMatches(spec, day)) continue;
    const date = isoDate(day);
    for (const h of spec.hours) for (const m of spec.minutes) {
      const hm = `${pad(h)}:${pad(m)}`;
      if (i === 0 && hm < startHM) continue;
      const at = wallInstant(clock, `${date}T${hm}:00.000`);
      if (at > after) return at;
    }
  }
  return null;
}

// ---- intervals ----
function minutesOf(hm) { const [, h, m] = HM.exec(hm); return Number(h) * 60 + Number(m); }
function nextInterval(s, after, clock) {
  const anchor = Date.parse(s.anchor);
  if (after < anchor) {
    // The first run is the start time, unless the start falls outside the chosen hours or days.
    if (!s.window && !s.days?.length) return anchor;
    return nextWindowed(s, anchor - 1, clock, anchor);
  }
  const unit = UNITS[s.unit];
  if (s.unit === 'minute' || s.unit === 'hour') {
    if (s.window || s.days?.length) return nextWindowed(s, after, clock, anchor);
    return anchor + (Math.floor((after - anchor) / (s.every * unit)) + 1) * s.every * unit;
  }
  // Days and weeks repeat at the start's local time of day.
  const anchorLocal = wallDateTime(clock, anchor), time = anchorLocal.slice(11);
  const stepDays = s.every * (s.unit === 'week' ? 7 : 1);
  const anchorDay = Date.parse(`${anchorLocal.slice(0, 10)}T00:00:00.000Z`);
  const afterDay = Date.parse(`${wallDateTime(clock, after).slice(0, 10)}T00:00:00.000Z`);
  let k = Math.max(0, Math.floor((afterDay - anchorDay) / DAY / stepDays));
  for (;; k++) {
    const at = wallInstant(clock, `${isoDate(anchorDay + k * stepDays * DAY)}T${time}`);
    if (at > after) return at;
  }
}
function nextWindowed(s, after, clock, anchor) {
  // Filter the anchor's wall-clock grid. Starting a new grid each day
  // changes both the phase and the frequency of intervals over midnight.
  const step = s.every * UNITS[s.unit];
  const anchorWall = Date.parse(wallDateTime(clock, anchor) + 'Z');
  const afterWall = Date.parse(wallDateTime(clock, after) + 'Z');
  const from = s.window ? minutesOf(s.window.from) : 0;
  const to = s.window ? minutesOf(s.window.to) : 1439;
  const first = Math.max(0, Math.floor((afterWall - anchorWall) / step));
  // The weekday and minute repeat when the grid returns to its first
  // position in a week. Include that position again for the strict cutoff.
  const week = 7 * DAY;
  const start = anchorWall + first * step;
  for (let wall = start; ; wall += step) {
    const date = new Date(wall);
    const minute = date.getUTCHours() * 60 + date.getUTCMinutes();
    if (minute >= from && minute <= to && (!s.days?.length || s.days.includes(date.getUTCDay()))) {
      const at = wall === anchorWall ? anchor : wallInstant(clock, date.toISOString().slice(0, -1));
      if (at > after && at >= anchor) return at;
    }
    if (wall > start && (wall - start) % week === 0) break;
  }
  return null;
}

// ---- validation and the next run ----
// A schedule is { cron: [lines] } or { every, unit, anchor, window?, days? }, optionally with until (ISO).
// An end given as a date (YYYY-MM-DD) means the end of that day; a time without an offset is a wall time; both in timeZone.
function endInstant(text, timeZone) {
  const value = String(text).trim();
  const date = /^(\d{4}-\d{2}-\d{2})$/.exec(value), wall = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?$/.exec(value);
  const clock = localClock(timeZone || 'UTC');
  if (date) return wallInstant(clock, `${date[1]}T23:59:59.999`);
  if (wall) return wallInstant(clock, `${wall[1]}T${wall[2]}${wall[3] || ':00'}.000`);
  return Date.parse(value);
}
export function cleanSchedule(input = {}, { anchor, timeZone }) {
  const until = input.until ? endInstant(input.until, timeZone) : null;
  if (input.until && !Number.isFinite(until)) fail('Choose a valid end date.');
  const out = {};
  const lines = Array.isArray(input.cron) ? input.cron : typeof input.cron === 'string' ? input.cron.split(/\n|;/) : [];
  const cron = lines.map(l => String(l).trim()).filter(Boolean);
  if (cron.length) {
    if (cron.length > LIMITS.cronLines) fail(`Use at most ${LIMITS.cronLines} schedule rules.`);
    cron.forEach(parseCron);
    out.cron = [...new Set(cron.map(l => l.replace(/\s+/g, ' ')))];
  } else if (input.every !== undefined && input.every !== '') {
    const every = Number(input.every);
    if (!Number.isInteger(every) || every < 1 || every > LIMITS.every) fail('Enter how often as a whole number, 1 or more.');
    if (!UNITS[input.unit]) fail('Choose minutes, hours, days or weeks.');
    Object.assign(out, { every, unit: input.unit, anchor: new Date(anchor).toISOString() });
    const short = input.unit === 'minute' || input.unit === 'hour';
    if (input.from || input.to) {
      if (!short) fail('Hours of the day apply to schedules in minutes or hours.');
      if (!HM.test(input.from || '') || !HM.test(input.to || '') || minutesOf(input.to) <= minutesOf(input.from))
        fail('Choose a start time before the end time, such as 08:00 to 18:00.');
      out.window = { from: input.from, to: input.to };
    }
    const days = (Array.isArray(input.days) ? input.days : String(input.days || '').split(',')).filter(d => d !== '' && d !== null)
      .map(Number);
    if (days.length) {
      if (!short) fail('Weekdays apply to schedules in minutes or hours. Use weekly for other days.');
      if (days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) fail('Choose weekdays from Sunday to Saturday.');
      if (days.length < 7) out.days = [...new Set(days)].sort();
    }
  } else fail('Choose when the assignment repeats.');
  if (until !== null) {
    if (until <= anchor) fail('Choose an end after the first run.');
    out.until = new Date(until).toISOString();
  }
  const first = nextRun(out, anchor - 1, timeZone);
  if (!first) fail('This schedule never runs. Check the days and times.');
  return out;
}
export function nextRun(schedule, after, timeZone) {
  const clock = localClock(timeZone || 'UTC');
  let at = null;
  if (schedule.cron) {
    for (const line of schedule.cron) {
      const t = nextCron(parseCron(line), after, clock);
      if (t !== null && (at === null || t < at)) at = t;
    }
  } else if (schedule.every) at = nextInterval(schedule, after, clock);
  if (at === null || (schedule.until && at > Date.parse(schedule.until))) return null;
  return at;
}

// ---- plain-language description ----
function clockTime(h, m) {
  const suffix = h < 12 ? 'AM' : 'PM', hour = h % 12 || 12;
  return `${hour}:${pad(m)} ${suffix}`;
}
const ordinal = n => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
function list(items) { return items.length < 3 ? items.join(' and ') : items.slice(0, -1).join(', ') + ' and ' + items.at(-1); }
function weekdays(days) {
  const sorted = [...days].sort();
  if (sorted.join() === '1,2,3,4,5') return 'weekdays';
  if (sorted.join() === '0,6') return 'weekends';
  if (sorted.length === 7) return 'every day';
  return list(sorted.map(d => SHORT_DAYS[d]));
}
function dayPhrase(parts) {
  const spec = parseCron(parts.join(' '));
  let text;
  if (spec.dom.any && spec.dow.any) text = 'every day';
  else {
    const pieces = [];
    if (!spec.dom.any) {
      const days = [...spec.dom.days].sort((a, b) => a - b).map(ordinal);
      if (spec.dom.last) days.push('last day');
      pieces.push('on the ' + list(days) + (spec.months.size === 12 ? ' of the month' : ''));
    }
    if (!spec.dow.any) {
      if (spec.dow.days.size) pieces.push(spec.dom.any ? weekdays(spec.dow.days) : 'on ' + weekdays(spec.dow.days));
      for (const d of spec.dow.last) pieces.push(`on the last ${DAY_NAMES[d]}`);
      for (const { d, n } of spec.dow.nth) pieces.push(`on the ${ORDINALS[n]} ${DAY_NAMES[d]}`);
    }
    text = pieces.join(' or ');
  }
  if (spec.months.size < 12) text += ' in ' + list([...spec.months].sort((a, b) => a - b).map(m => SHORT_MONTHS[m - 1]));
  return text;
}
function describeCron(lines) {
  const groups = new Map();
  for (const line of lines) {
    const parts = line.split(' ');
    const single = /^\d{1,2}$/;
    if (!single.test(parts[0]) || !single.test(parts[1])) {
      // Several runs an hour: describe the minute and hour fields as written.
      const spec = parseCron(line);
      const minutes = parts[0].startsWith('*/') ? `every ${parts[0].slice(2)} minutes` : parts[0] === '*' ? 'every minute' : `at minute ${list(spec.minutes.map(String))}`;
      const contiguous = spec.hours.at(-1) - spec.hours[0] + 1 === spec.hours.length;
      let hours = '';
      if (parts[1] !== '*') {
        hours = contiguous ? ` from ${clockTime(spec.hours[0], 0)} to ${clockTime(spec.hours.at(-1), 59)}`
          : ' during the hours beginning at ' + list(spec.hours.map(h => clockTime(h, 0)));
      }
      const key = dayPhrase(parts);
      groups.set(key + '#' + line, `${minutes[0].toUpperCase()}${minutes.slice(1)}${hours}, ${key}`);
      continue;
    }
    const key = dayPhrase(parts);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([Number(parts[1]), Number(parts[0])]);
  }
  return [...groups].map(([key, value]) => {
    if (typeof value === 'string') return value;
    const times = value.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([h, m]) => clockTime(h, m));
    return `${list(times)} ${key.startsWith('on ') || key.startsWith('every day') ? key : 'on ' + key}`;
  }).map(s => s[0].toUpperCase() + s.slice(1)).join('; ');
}
export function describeSchedule(schedule, timeZone) {
  if (!schedule) return '';
  let text;
  if (schedule.cron) {
    try { text = describeCron(schedule.cron); } catch { text = 'Custom: ' + schedule.cron.join('; '); }
  } else {
    const unit = schedule.unit + (schedule.every === 1 ? '' : 's');
    text = schedule.every === 1 ? `Every ${schedule.unit}` : `Every ${schedule.every} ${unit}`;
    if (schedule.unit === 'day' || schedule.unit === 'week') {
      const local = wallDateTime(localClock(timeZone || 'UTC'), Date.parse(schedule.anchor));
      const [h, m] = local.slice(11, 16).split(':').map(Number);
      text += (schedule.unit === 'week' ? ` on ${DAY_NAMES[new Date(`${local.slice(0, 10)}T00:00:00Z`).getUTCDay()]}` : '') + ` at ${clockTime(h, m)}`;
    }
    if (schedule.window) {
      const [fh, fm] = schedule.window.from.split(':').map(Number), [th, tm] = schedule.window.to.split(':').map(Number);
      text += `, ${clockTime(fh, fm)} to ${clockTime(th, tm)}`;
    }
    if (schedule.days?.length) text += `, ${weekdays(schedule.days)}`;
  }
  if (schedule.until) {
    const local = wallDateTime(localClock(timeZone || 'UTC'), Date.parse(schedule.until)).slice(0, 10);
    const [y, mo, d] = local.split('-').map(Number);
    text += ` · until ${SHORT_MONTHS[mo - 1]} ${d}, ${y}`;
  }
  return text;
}
