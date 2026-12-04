import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCron, nextRun, cleanSchedule, describeSchedule } from '../schedule.mjs';

const NY = 'America/New_York';
const local = (ms, timeZone = NY) => new Date(ms).toLocaleString('en-CA', { timeZone, hourCycle: 'h23', weekday: 'short',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function runs(schedule, from, count = 4, timeZone = NY) {
  const out = [];
  let t = Date.parse(from);
  for (let i = 0; i < count; i++) {
    t = nextRun(schedule, t, timeZone);
    if (t === null) break;
    out.push(local(t, timeZone));
  }
  return out;
}

test('several times a day, with different minutes, run in order and repeat the next day', () => {
  assert.deepEqual(runs({ cron: ['0 8 * * *', '30 12 * * *', '0 17 * * *'] }, '2026-11-30T15:00:00Z'), [
    'Mon, 2026-11-30, 12:30', 'Mon, 2026-11-30, 17:00', 'Tue, 2026-12-01, 08:00', 'Tue, 2026-12-01, 12:30']);
});

test('weekly, monthly by date or last day, nth and last weekdays, and quarterly rules', () => {
  assert.deepEqual(runs({ cron: ['0 9 * * MON,WED,FRI'] }, '2026-11-30T15:00:00Z', 3), [
    'Wed, 2026-12-02, 09:00', 'Fri, 2026-12-04, 09:00', 'Mon, 2026-12-07, 09:00']);
  assert.deepEqual(runs({ cron: ['0 7 1,15 * *', '0 7 L * *'] }, '2026-11-30T15:00:00Z', 4), [
    'Tue, 2026-12-01, 07:00', 'Tue, 2026-12-15, 07:00', 'Thu, 2026-12-31, 07:00', 'Fri, 2027-01-01, 07:00']);
  assert.deepEqual(runs({ cron: ['0 10 * * 2#2'] }, '2026-11-30T15:00:00Z', 2), ['Tue, 2026-12-08, 10:00', 'Tue, 2027-01-12, 10:00']);
  assert.deepEqual(runs({ cron: ['0 16 * * 5L'] }, '2026-11-30T15:00:00Z', 2), ['Fri, 2026-12-25, 16:00', 'Fri, 2027-01-29, 16:00']);
  assert.deepEqual(runs({ cron: ['0 6 1 */3 *'] }, '2026-11-30T15:00:00Z', 2), ['Fri, 2027-01-01, 06:00', 'Thu, 2027-04-01, 06:00']);
  // February 29th: years apart, still found
  assert.deepEqual(runs({ cron: ['0 9 29 2 *'] }, '2026-11-30T15:00:00Z', 1), ['Tue, 2028-02-29, 09:00']);
});

test('intervals: every N minutes from the start, within working hours on chosen days, and every N weeks', () => {
  assert.deepEqual(runs({ every: 90, unit: 'minute', anchor: '2026-11-30T14:00:00Z' }, '2026-11-30T15:00:00Z', 2), [
    'Mon, 2026-11-30, 10:30', 'Mon, 2026-11-30, 12:00']);
  assert.deepEqual(runs({ every: 2, unit: 'hour', anchor: '2026-11-30T13:00:00Z', window: { from: '08:00', to: '18:00' }, days: [1, 2, 3, 4, 5] },
    '2026-12-04T23:30:00Z', 3), ['Mon, 2026-12-07, 08:00', 'Mon, 2026-12-07, 10:00', 'Mon, 2026-12-07, 12:00']);
  assert.deepEqual(runs({ every: 2, unit: 'week', anchor: '2026-12-01T14:00:00Z' }, '2026-11-30T15:00:00Z', 3), [
    'Tue, 2026-12-01, 09:00', 'Tue, 2026-12-15, 09:00', 'Tue, 2026-12-29, 09:00']);
  assert.deepEqual(runs({ every: 1, unit: 'minute', anchor: '2026-11-30T15:00:00Z' }, '2026-11-30T15:00:30Z', 2), [
    'Mon, 2026-11-30, 10:01', 'Mon, 2026-11-30, 10:02']);
});

test('wall-clock times hold across clock changes; a skipped time moves forward by the gap', () => {
  assert.deepEqual(runs({ every: 1, unit: 'day', anchor: '2027-03-13T14:00:00Z' }, '2027-03-13T13:00:00Z', 3), [
    'Sat, 2027-03-13, 09:00', 'Sun, 2027-03-14, 09:00', 'Mon, 2027-03-15, 09:00']);
  assert.deepEqual(runs({ cron: ['30 2 * * *'] }, '2027-03-13T12:00:00Z', 2), ['Sun, 2027-03-14, 03:30', 'Mon, 2027-03-15, 02:30']);
  assert.deepEqual(runs({ cron: ['0 9 * * *'] }, '2027-11-06T15:00:00Z', 2), ['Sun, 2027-11-07, 09:00', 'Mon, 2027-11-08, 09:00']);
});

test('an end date stops the schedule; missed runs coalesce to the next one', () => {
  const schedule = { every: 1, unit: 'week', anchor: '2026-12-01T14:00:00Z', until: '2026-12-16T00:00:00Z' };
  assert.deepEqual(runs(schedule, '2026-11-30T15:00:00Z', 5), ['Tue, 2026-12-01, 09:00', 'Tue, 2026-12-08, 09:00', 'Tue, 2026-12-15, 09:00']);
  // A server that was down for three days resumes at the next slot, not three overdue ones.
  assert.equal(local(nextRun({ cron: ['0 8 * * *'] }, Date.parse('2026-12-04T20:00:00Z'), NY)), 'Sat, 2026-12-05, 08:00');
});

test('validation explains bad rules and refuses schedules that never run', () => {
  const at = { anchor: Date.parse('2026-12-01T14:00:00Z'), timeZone: NY };
  assert.throws(() => parseCron('0 8 * *'), /five parts/);
  assert.throws(() => parseCron('61 8 * * *'), /minute/);
  assert.throws(() => parseCron('0 8 * * FUNDAY'), /weekday/);
  assert.throws(() => cleanSchedule({ cron: '0 9 31 2 *' }, at), /never runs/);
  assert.throws(() => cleanSchedule({ every: 0, unit: 'hour' }, at), /whole number/);
  assert.throws(() => cleanSchedule({ every: 2, unit: 'fortnight' }, at), /minutes, hours/);
  assert.throws(() => cleanSchedule({ every: 1, unit: 'hour', from: '18:00', to: '08:00' }, at), /start time before/);
  assert.throws(() => cleanSchedule({ every: 1, unit: 'day', days: '1,2' }, at), /Weekdays apply/);
  assert.throws(() => cleanSchedule({ cron: '0 9 * * *', until: '2026-11-01' }, at), /end after/);
  assert.throws(() => cleanSchedule({}, at), /repeats/);
  assert.deepEqual(cleanSchedule({ cron: '0 8 * * 1-5; 30  16 * * 5' }, at), { cron: ['0 8 * * 1-5', '30 16 * * 5'] });
  assert.deepEqual(cleanSchedule({ every: '15', unit: 'minute', from: '08:00', to: '17:00', days: '1,2,3,4,5' }, at),
    { every: 15, unit: 'minute', anchor: '2026-12-01T14:00:00.000Z', window: { from: '08:00', to: '17:00' }, days: [1, 2, 3, 4, 5] });
});

test('schedules read in plain words', () => {
  assert.equal(describeSchedule({ cron: ['0 8 * * *', '30 12 * * *', '0 17 * * *'] }, NY), '8:00 AM, 12:30 PM and 5:00 PM every day');
  assert.equal(describeSchedule({ cron: ['0 9 * * 1-5'] }, NY), '9:00 AM on weekdays');
  assert.equal(describeSchedule({ cron: ['0 9 * * 1,3,5'] }, NY), '9:00 AM on Mon, Wed and Fri');
  assert.equal(describeSchedule({ cron: ['0 10 * * 2#2'] }, NY), '10:00 AM on the second Tuesday');
  assert.equal(describeSchedule({ cron: ['0 16 * * 5L'] }, NY), '4:00 PM on the last Friday');
  assert.equal(describeSchedule({ cron: ['0 7 1,15 * *'] }, NY), '7:00 AM on the 1st and 15th of the month');
  assert.equal(describeSchedule({ cron: ['*/30 8,17 * * 1-5'] }, NY), 'Every 30 minutes during the hours beginning at 8:00 AM and 5:00 PM, weekdays');
  assert.equal(describeSchedule({ cron: ['*/30 8-17 * * 1-5'] }, NY), 'Every 30 minutes from 8:00 AM to 5:59 PM, weekdays');
  assert.equal(describeSchedule({ every: 2, unit: 'hour', anchor: '2026-12-01T13:00:00Z', window: { from: '08:00', to: '18:00' }, days: [1, 2, 3, 4, 5] }, NY),
    'Every 2 hours, 8:00 AM to 6:00 PM, weekdays');
  assert.equal(describeSchedule({ every: 2, unit: 'week', anchor: '2026-12-01T14:00:00Z', until: '2027-01-15T05:00:00Z' }, NY),
    'Every 2 weeks on Tuesday at 9:00 AM · until Jan 15, 2027');
});

test('weekday and hour restrictions filter intervals from their original start', () => {
  const anchor = '2026-12-01T10:15:00.000Z';
  const next = s => new Date(nextRun({ ...s, anchor, days: [1,2,3,4,5] }, Date.parse(anchor), 'UTC')).toISOString();
  assert.equal(next({ every: 48, unit: 'hour' }), '2026-12-03T10:15:00.000Z');
  assert.equal(next({ every: 90, unit: 'minute', window: { from: '09:00', to: '18:00' } }), '2026-12-01T11:45:00.000Z');
  assert.equal(nextRun({ every: 168, unit: 'hour', anchor, days: [1] }, Date.parse(anchor), 'UTC'), null);
});
