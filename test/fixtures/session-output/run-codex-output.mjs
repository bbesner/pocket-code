// Test-only: runs codex.mjs readCodexOutput against the fake app-server named by argv[2] and prints what it read and
// what session-output's Codex adapter made of it. A process of its own, because codex.mjs keeps one shared reader.
const codex = await import('../../../codex.mjs');
const { codexOutputRecords } = await import('../../../session-output.mjs');
codex.setCodexBinary(process.argv[2]);
try {
  const raw = await codex.readCodexOutput('thread-1');
  const out = await codexOutputRecords('thread-1', codex);
  process.stdout.write(JSON.stringify({ raw, out }));
  process.exit(0);
} catch (e) {
  process.stdout.write(JSON.stringify({ error: e.message }));
  process.exit(1);
}
