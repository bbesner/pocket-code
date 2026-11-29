import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { ga4Report, paidSearchReport } from '../scripts/seo-performance.mjs';

const dates = { startDate: '2026-11-01', endDate: '2026-11-26' };
const json = value => new Response(JSON.stringify(value));

test('GA4 reports the exact property, date range, session channel, and read-only scope', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const calls = [];
  const ga4 = await ga4Report({ property: 'properties/1234', ...dates, email: 'owner@example.test', key: privateKey,
    now: Date.parse('2026-11-29T20:00:00Z'), subject: 'analyst@example.test', request: async (url, options) => {
      calls.push({ url, options });
      if (url === 'https://oauth2.googleapis.com/token') return json({ access_token: 'fixture-token' });
      return json({ metadata: { timeZone: 'America/New_York', subjectToThresholding: true }, rows: [
        { dimensionValues: [{ value: 'Organic Search' }], metricValues: ['830', '540', '800', '21'].map(value => ({ value })) },
        { dimensionValues: [{ value: 'Paid Search' }], metricValues: ['30', '22', '22', '2'].map(value => ({ value })) },
      ] });
    } });
  const assertion = calls[0].options.body.get('assertion');
  const claims = JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString());
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/analytics.readonly');
  assert.equal(claims.sub, 'analyst@example.test');
  assert.equal(calls[1].url, 'https://analyticsdata.googleapis.com/v1beta/properties/1234:runReport');
  assert.deepEqual(JSON.parse(calls[1].options.body).dateRanges, [dates]);
  assert.equal(ga4.source, 'Google Analytics 4');
  assert.equal(ga4.property, 'properties/1234');
  assert.equal(ga4.timeZone, 'America/New_York');
  assert.equal(ga4.subjectToThresholding, true);
  assert.deepEqual(ga4.rows, [
    { channel: 'Organic Search', sessions: 830, engagedSessions: 540, totalUsers: 800, keyEvents: 21 },
    { channel: 'Paid Search', sessions: 30, engagedSessions: 22, totalUsers: 22, keyEvents: 2 },
  ]);
});

test('Ads separates Search campaign metrics from organic results and labels the currency and query', async () => {
  const calls = [];
  const ads = await paidSearchReport({ customer: '1234567890', ...dates, clientId: 'fixture-client', clientSecret: 'fixture-secret',
    refreshToken: 'fixture-refresh', developerToken: 'fixture-dev', manager: '0987654321', request: async (url, options) => {
      calls.push({ url, options });
      if (url === 'https://oauth2.googleapis.com/token') return json({ access_token: 'fixture-token' });
      return json({ results: [{ campaign: { id: '33', name: 'Security Camera Installation' }, customer: { currencyCode: 'USD' },
        metrics: { impressions: '540', clicks: '21', costMicros: '16032500', conversions: 1.25 } }] });
    } });

  assert.equal(calls[0].options.body.get('grant_type'), 'refresh_token');
  assert.match(calls[1].url, /^https:\/\/googleads\.googleapis\.com\/v\d+\/customers\/1234567890\/googleAds:search$/);
  assert.equal(calls[1].options.headers['login-customer-id'], '0987654321');
  assert.equal(calls[1].options.headers['developer-token'], 'fixture-dev');
  const query = JSON.parse(calls[1].options.body).query;
  assert.match(query, /campaign\.advertising_channel_type = 'SEARCH'/);
  assert.match(query, /segments\.date BETWEEN '2026-11-01' AND '2026-11-26'/);
  assert.deepEqual(ads, { source: 'Google Ads', customer: '1234567890', ...dates, query, channel: 'Paid Search', rows: [
    { campaignId: '33', campaign: 'Security Camera Installation', currency: 'USD', impressions: 540,
      clicks: 21, costMicros: '16032500', conversions: 1.25 },
  ] });
});

test('SEO reports reject malformed identifiers and dates before authorization and keep Google errors scoped', async () => {
  const request = () => assert.fail('must validate before reading Google');
  await assert.rejects(ga4Report({ property: 'https://example.test/', ...dates, request }), /GA4 property/);
  await assert.rejects(paidSearchReport({ customer: "' OR true --", ...dates, request }), /customer ID/);
  await assert.rejects(paidSearchReport({ customer: '1234567890', ...dates, endDate: '2026-11-31', request }), /date/);
  await assert.rejects(paidSearchReport({ customer: '1234567890', ...dates, request: async url => {
    if (url === 'https://oauth2.googleapis.com/token') return json({ access_token: 'fixture-token' });
    return new Response(JSON.stringify({ error: { message: 'Private debug context', details: [
      { errors: [{ errorCode: { authorizationError: 'USER_PERMISSION_DENIED' } }] },
    ] } }), { status: 403 });
  } }), { message: 'Google Ads report failed (HTTP 403, USER_PERMISSION_DENIED). Check the configured access.' });
});
