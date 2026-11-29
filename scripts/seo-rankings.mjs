// Google Search Console accepts a service-account assertion with optional Workspace delegation.
// Invoke through the credential broker; only the measured data leaves this process.
import { createSign } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export async function rankings({
  property,
  keywords,
  email,
  key,
  subject,
  existingWebmastersGrant = false,
  now = new Date(),
  request = fetch,
}) {
  const endpoint = 'https://oauth2.googleapis.com/token',
    time = Math.floor(now.getTime() / 1000);
  const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
  const claims = {
    iss: email,
    scope:
      'https://www.googleapis.com/auth/' + (existingWebmastersGrant ? 'webmasters' : 'webmasters.readonly'),
    aud: endpoint,
    iat: time,
    exp: time + 3600,
    ...(subject ? { sub: subject } : {}),
  };
  const message = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode(claims);
  const signature = createSign('RSA-SHA256').update(message).sign(key, 'base64url');
  const token = await request(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: message + '.' + signature,
    }),
  });
  if (!token.ok) {
    const code = (await token.json().catch(() => ({}))).error;
    const reason = [
      'unauthorized_client',
      'invalid_grant',
      'invalid_client',
      'invalid_scope',
      'access_denied',
    ].includes(code)
      ? ' · ' + code
      : '';
    throw Error(
      'Google authorization failed (HTTP ' +
        token.status +
        reason +
        '). Check the read-only Search Console grant.',
    );
  }
  const { access_token } = await token.json();
  if (!access_token) throw Error('Google did not issue an access token.');
  const date = (offset) => new Date(now.getTime() - offset * 86400000).toISOString().slice(0, 10);
  const startDate = date(30),
    endDate = date(3);
  const rows = [];
  for (const keyword of keywords) {
    const res = await request(
      'https://www.googleapis.com/webmasters/v3/sites/' +
        encodeURIComponent(property) +
        '/searchAnalytics/query',
      {
        method: 'POST',
        signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startDate,
          endDate,
          dataState: 'final',
          dimensions: ['query'],
          dimensionFilterGroups: [
            { filters: [{ dimension: 'query', operator: 'equals', expression: keyword }] },
          ],
          rowLimit: 1,
        }),
      },
    );
    if (!res.ok)
      throw Error(
        'Search Console query failed (HTTP ' + res.status + '). Check access to the selected property.',
      );
    const row = (await res.json()).rows?.[0];
    rows.push(
      row
        ? { keyword, averagePosition: row.position, clicks: row.clicks, impressions: row.impressions }
        : { keyword, averagePosition: null, reported: false },
    );
  }
  return { property, startDate, endDate, rows };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const existingWebmastersGrant = args[0] === '--existing-webmasters-grant';
    if (existingWebmastersGrant) args.shift();
    const subject = args[0] === '--subject' ? args.splice(0, 2)[1] : undefined;
    const [property, ...keywords] = args;
    if (!property || !keywords.length || keywords.length > 20)
      throw Error('Expected a property and 1–20 keywords.');
    console.log(
      JSON.stringify(
        await rankings({
          property,
          keywords,
          email: process.env.GSC_EMAIL,
          key: process.env.GSC_SIGNING_KEY,
          subject,
          existingWebmastersGrant,
        }),
      ),
    );
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
