// Google reporting only. Credentials arrive from Pocket Vault and never leave this process.
import { createSign } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ADS_VERSION = 'v26';
const day = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().startsWith(value);

function reportDates(startDate, endDate) {
  if (!day(startDate) || !day(endDate) || startDate > endDate)
    throw Error('Enter a start and end date in YYYY-MM-DD format.');
  return { startDate, endDate };
}

async function googleJson(request, url, body, label, headers = {}) {
  const res = await request(url, { method: 'POST', signal: AbortSignal.timeout(20_000), body, headers });
  if (!res.ok) {
    const value = await res.json().catch(() => null);
    const details = value?.error?.details;
    const code = Array.isArray(details) && details.flatMap(item => item.errors || [])
      .flatMap(item => Object.values(item.errorCode || {})).find(item => /^[A-Z][A-Z0-9_]{1,80}$/.test(item));
    throw Error(`${label} failed (HTTP ${res.status}${code ? `, ${code}` : ''}). Check the configured access.`);
  }
  return res.json();
}

async function token(request, fields, label) {
  const result = await googleJson(request, TOKEN_URL, new URLSearchParams(fields), label);
  if (!result.access_token) throw Error(`${label} did not issue an access token.`);
  return result.access_token;
}

function jsonHeaders(access) {
  return { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' };
}

export async function ga4Report({ property, startDate, endDate, email, key, subject, now = Date.now(), request = fetch }) {
  if (!/^properties\/[0-9]+$/.test(property)) throw Error('Enter the GA4 property as properties/123456789.');
  const dates = reportDates(startDate, endDate);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const iat = Math.floor(now / 1000);
  const assertion = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({
    iss: email, scope: 'https://www.googleapis.com/auth/analytics.readonly', aud: TOKEN_URL,
    iat, exp: iat + 3600, ...(subject ? { sub: subject } : {}),
  });
  const access = await token(request, { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: assertion + '.' + createSign('RSA-SHA256').update(assertion).sign(key, 'base64url') }, 'Google Analytics authorization');
  const dimensions = [{ name: 'sessionDefaultChannelGroup' }];
  const names = ['sessions', 'engagedSessions', 'totalUsers', 'keyEvents'];
  const response = await googleJson(request, `https://analyticsdata.googleapis.com/v1beta/${property}:runReport`, JSON.stringify({
    dateRanges: [dates], dimensions, metrics: names.map(name => ({ name })), limit: 100,
  }), 'Google Analytics report', jsonHeaders(access));
  return {
    source: 'Google Analytics 4', property, ...dates, query: 'Sessions and key events by session default channel group',
    ...(response.metadata?.timeZone ? { timeZone: response.metadata.timeZone } : {}),
    ...(response.metadata?.subjectToThresholding ? { subjectToThresholding: true } : {}),
    rows: (response.rows || []).map(row => ({ channel: row.dimensionValues[0].value,
      ...Object.fromEntries(names.map((name, index) => [name, Number(row.metricValues[index].value)])) })),
  };
}

export async function paidSearchReport({ customer, startDate, endDate, clientId, clientSecret, refreshToken,
  developerToken, manager, request = fetch }) {
  if (!/^\d{10}$/.test(customer)) throw Error('Enter the 10-digit Google Ads customer ID.');
  if (manager && !/^\d{10}$/.test(manager)) throw Error('The Google Ads manager ID must have 10 digits.');
  const dates = reportDates(startDate, endDate);
  const access = await token(request, { grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret,
    refresh_token: refreshToken }, 'Google Ads authorization');
  const query = [
    'SELECT campaign.id, campaign.name, customer.currency_code, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions',
    'FROM campaign',
    "WHERE campaign.advertising_channel_type = 'SEARCH'",
    `AND segments.date BETWEEN '${startDate}' AND '${endDate}'`,
    'ORDER BY metrics.impressions DESC LIMIT 100',
  ].join(' ');
  const response = await googleJson(request, `https://googleads.googleapis.com/${ADS_VERSION}/customers/${customer}/googleAds:search`,
    JSON.stringify({ query }), 'Google Ads report', {
      ...jsonHeaders(access), 'developer-token': developerToken, ...(manager ? { 'login-customer-id': manager } : {}),
    });
  return {
    source: 'Google Ads', customer, ...dates, query, channel: 'Paid Search',
    rows: (response.results || []).map(row => ({ campaignId: row.campaign.id, campaign: row.campaign.name,
      currency: row.customer.currencyCode, impressions: Number(row.metrics?.impressions || 0), clicks: Number(row.metrics?.clicks || 0),
      costMicros: row.metrics?.costMicros || '0', conversions: Number(row.metrics?.conversions || 0) })),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [source, property, startDate, endDate, subject, ...rest] = process.argv.slice(2);
    if (!endDate || rest.length || (subject && source !== 'ga4')) throw Error('Usage: seo-performance.mjs ga4|ads PROPERTY_OR_CUSTOMER START_DATE END_DATE');
    const env = process.env;
    let result;
    if (source === 'ga4') result = await ga4Report({ property, startDate, endDate,
      email: env.SEO_GA_EMAIL, key: env.SEO_GA_KEY, subject });
    else if (source === 'ads') result = await paidSearchReport({ customer: property, startDate, endDate,
      clientId: env.SEO_ADS_ID, clientSecret: env.SEO_ADS_SECRET, refreshToken: env.SEO_ADS_REFRESH,
      developerToken: env.SEO_ADS_DEV, manager: env.SEO_ADS_MANAGER?.replaceAll('-', '') });
    else throw Error('Choose ga4 or ads.');
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
