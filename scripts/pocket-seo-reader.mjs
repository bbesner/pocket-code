#!/usr/bin/env node
// The reader and credential binding are fixed; properties and keywords are data arguments.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
const [property, ...keywords] = process.argv.slice(2);
const credential = process.env.POCKET_GSC_VAULT;
if (
  !credential ||
  !/^[a-z0-9][a-z0-9_-]*$/.test(credential) ||
  !property ||
  !keywords.length ||
  keywords.length > 20
) {
  console.error('Configure POCKET_GSC_VAULT and pass a Search Console property and 1–20 keywords.');
  process.exitCode = 2;
} else {
  const result = spawnSync(
    process.execPath,
    [
      path.join(import.meta.dirname, 'pocket-vault.mjs'),
      'run',
      '--env',
      'GSC_EMAIL=' + credential + '.client_email',
      '--env',
      'GSC_SIGNING_KEY=' + credential + '.private_key',
      '--',
      process.execPath,
      path.join(import.meta.dirname, 'seo-rankings.mjs'),
      ...(process.env.POCKET_GSC_EXISTING_GRANT === 'webmasters' ? ['--existing-webmasters-grant'] : []),
      ...(process.env.POCKET_GSC_SUBJECT ? ['--subject', process.env.POCKET_GSC_SUBJECT] : []),
      property,
      ...keywords,
    ],
    { stdio: 'inherit' },
  );
  process.exitCode = result.status ?? 1;
}
