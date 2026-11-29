import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { newAssignment, advance } from '../specialist.mjs';
import { rankings } from '../scripts/seo-rankings.mjs';

test('late schedules coalesce, exact queries retain missing observations', async () => {
  const next = '2026-06-01T12:00:00.000Z',
    at = Date.parse('2026-06-04T13:00:00Z');
  assert.equal(advance(next, 'daily', at), '2026-06-05T12:00:00.000Z');
  assert.equal(advance(next, 'once', at), null);
  assert.throws(() => newAssignment({ property: 'file:///etc', next, repeat: 'daily', keywords: 'lens' }, 0));
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const responses = [{ access_token: 'test' }, { rows: [{ position: 4, clicks: 2, impressions: 10 }] }, {}],
    calls = [];
  const result = await rankings({
    property: 'sc-domain:example.com',
    keywords: ['x', 'y'],
    email: 'g@example.com',
    key: privateKey,
    now: new Date(at),
    request: async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, json: async () => responses.shift() };
    },
  });
  assert.equal(result.rows[1].reported, false);
  assert.equal(result.rows[0].averagePosition, 4);
  assert.equal(JSON.parse(calls[1].opts.body).dimensionFilterGroups[0].filters[0].operator, 'equals');
  assert.deepEqual([result.startDate, result.endDate], ['2026-05-05', '2026-06-01']);
});
