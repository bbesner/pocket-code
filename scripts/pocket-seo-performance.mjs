#!/usr/bin/env node
// Choose a fixed read-only report and bind the operator's existing Vault item.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
const [source] = args;
const ga4 = source === 'ga4';
const name = ga4 ? process.env.POCKET_GA4_VAULT : process.env.POCKET_GOOGLE_ADS_VAULT;
if (args.length !== 4 || !['ga4', 'ads'].includes(source)) {
  console.error('Usage: pocket-seo-performance.mjs ga4|ads PROPERTY_OR_CUSTOMER START_DATE END_DATE');
  process.exitCode = 2;
} else if (!name || !/^[a-z0-9][a-z0-9_-]*$/.test(name)) {
  console.error(`Configure ${ga4 ? 'POCKET_GA4_VAULT' : 'POCKET_GOOGLE_ADS_VAULT'} to use this report.`);
  process.exitCode = 2;
} else {
  const fields = ga4 ? { SEO_GA_EMAIL: 'client_email', SEO_GA_KEY: 'private_key' } : {
    SEO_ADS_ID: 'oauth_client_id', SEO_ADS_SECRET: 'oauth_client_secret', SEO_ADS_REFRESH: 'refresh_token',
    SEO_ADS_DEV: 'developer_token', ...(process.env.POCKET_GOOGLE_ADS_MANAGER === '1' ? { SEO_ADS_MANAGER: 'mcc_customer_id' } : {}),
  };
  const envArgs = Object.entries(fields).flatMap(([env, field]) => ['--env', `${env}=${name}.${field}`]);
  const subject = ga4 && process.env.POCKET_GA4_SUBJECT;
  const result = spawnSync(process.execPath, [path.join(import.meta.dirname, 'pocket-vault.mjs'), 'run', ...envArgs,
    '--', process.execPath, path.join(import.meta.dirname, 'seo-performance.mjs'), ...args, ...(subject ? [subject] : []),
  ], { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
}
