// Local, read-only search included in a cold handoff. Reads the parent transcript without resuming it.
import { searchHistory } from '../cold-handoff.mjs';
const [provider, file, ...words] = process.argv.slice(2);
try {
  if (!['claude', 'codex'].includes(provider) || !file) throw new Error('Expected provider, transcript file and search words.');
  const hits = await searchHistory(file, provider, words.join(' '));
  console.log(hits.length ? hits.join('\n\n') : 'No matching messages.');
} catch (error) { console.error(error.message); process.exitCode = 1; }
