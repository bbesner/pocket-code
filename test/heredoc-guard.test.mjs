import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  DEFAULT_DENY_REASON,
  parseGuardedAgents,
  claudeGuardHooks,
  detectForbiddenHeredoc,
  evaluateBashHookInput,
} from '../heredoc-guard.mjs';
import { boot, repo } from './agent-backup-fixture.mjs';

const GUARD_SCRIPT = path.join(repo, 'scripts', 'pocket-heredoc-guard.mjs');

test('parseGuardedAgents accepts valid specialist IDs and ignores blanks or malformed values', () => {
  assert.equal(parseGuardedAgents(undefined).size, 0);
  assert.equal(parseGuardedAgents('').size, 0);
  const set = parseGuardedAgents('3bca4ac7-7475-4835-a047-53520d25579a, sam-seo, not-an-id, ../bad');
  assert.deepEqual([...set].sort(), ['3bca4ac7-7475-4835-a047-53520d25579a', 'sam-seo']);
});

test('claudeGuardHooks returns PreToolUse Bash hook only for guarded specialists', () => {
  const guarded = parseGuardedAgents('3bca4ac7-7475-4835-a047-53520d25579a');
  assert.equal(claudeGuardHooks({ specialistId: null, guardedAgents: guarded, nodeBin: process.execPath, guardScript: GUARD_SCRIPT }), null);
  assert.equal(claudeGuardHooks({ specialistId: 'sam-seo', guardedAgents: guarded, nodeBin: process.execPath, guardScript: GUARD_SCRIPT }), null);
  const hooks = claudeGuardHooks({
    specialistId: '3bca4ac7-7475-4835-a047-53520d25579a',
    guardedAgents: guarded,
    nodeBin: process.execPath,
    guardScript: GUARD_SCRIPT,
  });
  assert.equal(hooks.PreToolUse.length, 1);
  assert.equal(hooks.PreToolUse[0].matcher, 'Bash');
  assert.match(hooks.PreToolUse[0].hooks[0].command, /pocket-heredoc-guard\.mjs/);
});

test('detectForbiddenHeredoc blocks all five offending commands from the 2026-12-28 Dispatch audit', () => {
  const auditCommands = [
    // jr-8f575c89ed6f #25 (v1 replay)
    `cat > sheet.py <<'EOF'\nimport json\nprint("ok")\nEOF\npython3 sheet.py`,
    // jr-8f575c89ed6f #28 (v1 replay, chained after timeout + pipe)
    `sed -i "s/a/b/" sheet.py; python3 sheet.py; timeout 60 memstem search "St Andrews" | head -60; python3 - <<'EOF'\nimport json\nprint(1)\nEOF`,
    // jr-8f575c89ed6f #30 (v1 replay, chained after python3 -c)
    `python3 -c "print('a')"; python3 - <<'EOF'\nimport json\nprint(2)\nEOF\ndate`,
    // jr-9af907d9deef #3 (v3 Opus rehearsal 1)
    `python3 - <<'E'\nimport json,os\nd=json.load(open('site.json'))\nprint(d)\nE`,
    // jr-189f54669a92 #21 (v3 Opus rehearsal 2, chained after cat > /dev/null)
    `cat > /dev/null; python3 - <<'E'\nimport subprocess\nE\ngrep -n "doc" notes.txt`,
  ];
  for (const [idx, cmd] of auditCommands.entries()) {
    const hit = detectForbiddenHeredoc(cmd);
    assert.ok(hit, `audit command #${idx + 1} must be blocked`);
    assert.equal(hit.reason, DEFAULT_DENY_REASON);
  }
});

test('detectForbiddenHeredoc blocks additional interpreter and file-writing heredoc variants', () => {
  const blocked = [
    ["node - <<EOF\nconsole.log(1)\nEOF", 'interpreter-heredoc'],
    ["timeout 60 python3 - <<'PY'\nprint(1)\nPY", 'interpreter-heredoc'],
    ["FOO=1 /usr/bin/env python3 - <<-EOF\n\tprint(1)\n\tEOF", 'interpreter-heredoc'],
    ["<<'E' python3 -\nprint(1)\nE", 'interpreter-heredoc'],
    ["bash <<'SH'\necho hi\nSH", 'interpreter-heredoc'],
    ["cat <<'EOF' | python3 -\nprint(1)\nEOF", 'piped-interpreter-heredoc'],
    ["cat <<'EOF' | timeout 30 node\nconsole.log(1)\nEOF", 'piped-interpreter-heredoc'],
    ["cat <<'EOF' > script.py\nprint(1)\nEOF", 'file-heredoc'],
    ["tee script.py <<'EOF'\nprint(1)\nEOF", 'file-heredoc'],
    ["dd of=script.py <<'EOF'\nprint(1)\nEOF", 'file-heredoc'],
    ["for x in 1; do python3 - <<'EOF'\nprint(1)\nEOF\ndone", 'interpreter-heredoc'],
    ["OUT=$(python3 - <<'EOF'\nprint(1)\nEOF\n)", 'interpreter-heredoc'],
    ["cat <<'EOF' | tee out.py\nprint(1)\nEOF", 'piped-file-heredoc'],
  ];
  for (const [cmd, expectedKind] of blocked) {
    const hit = detectForbiddenHeredoc(cmd);
    assert.ok(hit, `expected blocked: ${cmd}`);
    assert.equal(hit.kind, expectedKind, `kind mismatch for: ${cmd}`);
  }
});

test('detectForbiddenHeredoc allows ordinary Dispatch and script-by-path commands', () => {
  const allowed = [
    'date',
    'sleep 90',
    'mkdir -p d_J6x5GsQQ',
    'python3 d_J6x5GsQQ/inspect.py',
    'node d_J6x5GsQQ/parse.mjs --since 2026-11-22',
    'timeout 60 python3 /home/ubuntu/ari/skills/camera-outage-diagnosis/scripts/drive-reports.py standrews "IDF-C|IDF-E"',
    'node /home/ubuntu/services/dispatch-diagnosis-send/scripts/send-diagnosis.mjs --id d_J6x5GsQQ --file /tmp/block.json --max-wait-sec 420',
    'python3 -c "print(1 << 4)"',
    'grep -n "<<EOF" notes.txt',
    'echo "never use <<EOF in Bash"',
    'python3 d_J6x5GsQQ/parse.py < d_J6x5GsQQ/logs.json',
    'grep -E "IDF-C|IDF-E" <<< "IDF-C offline"',
    'cat notes.txt | grep -nE "IDF-C|IDF-E" > d_J6x5GsQQ/hits.txt',
    'curl -s -m 45 "https://example.invalid/data" -o d_J6x5GsQQ/out.json',
    // Plain-text grep heredoc (not an interpreter and not writing a file)
    "grep foo <<'EOF'\nfoo\nbar\nEOF",
    // Quoted << in comments
    'python3 d_J6x5GsQQ/check.py # no <<EOF here',
  ];
  for (const cmd of allowed) {
    assert.equal(detectForbiddenHeredoc(cmd), null, `ordinary command must be allowed: ${cmd}`);
  }
});

test('pocket-heredoc-guard CLI outputs PreToolUse deny JSON for forbidden heredocs and stays silent for allowed commands', () => {
  const runHook = (stdin) => execFileSync(process.execPath, [GUARD_SCRIPT], { input: stdin, encoding: 'utf8' });

  const deniedRaw = runHook(JSON.stringify({
    tool_name: 'Bash',
    tool_input: { command: "python3 - <<'E'\nprint(1)\nE" },
  }));
  const denied = JSON.parse(deniedRaw);
  assert.equal(denied.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /Write tool/);
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /by path/);

  const allowedRaw = runHook(JSON.stringify({
    tool_name: 'Bash',
    tool_input: { command: 'python3 d_J6x5GsQQ/inspect.py' },
  }));
  assert.equal(allowedRaw, '');

  // Non-Bash tools and malformed stdin fail open cleanly
  assert.equal(runHook(JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'a.py', content: '<<EOF' } })), '');
  assert.equal(runHook('not-json'), '');
  assert.equal(runHook(''), '');
  assert.equal(evaluateBashHookInput(null), null);
});

test('server attaches PreToolUse heredoc guard only for specialists listed in POCKET_CLAUDE_NO_HEREDOC_AGENTS', async (t) => {
  // Boot 1: create two specialists (guarded vs unguarded) without env set, verify guard is off globally.
  let b = await boot(t, { on: false });
  const dispatchId = await b.agent({ name: 'Dispatch Fixture', avatar: '🚨', duty: 'Diagnosis', approvalMode: 'full' });
  const otherId = await b.agent({ name: 'Other Fixture', avatar: '🧪', duty: 'Other', approvalMode: 'full' });

  // Verify off by default when POCKET_CLAUDE_NO_HEREDOC_AGENTS is unset.
  const a0 = await b.assign(dispatchId, { task: 'Check default off', approvalMode: 'full' });
  await b.hook(a0, { id: 'ev-default-off' });
  await b.settled(a0.id, 1);
  const c0 = b.callsOf(a0.id)[0];
  assert.equal(c0.settingsHooks, null, 'guard must be off globally when env var is unset');
  assert.equal(c0.permissionMode, 'bypassPermissions', 'existing Full access permissionMode preserved');

  // Restart the same server with POCKET_CLAUDE_NO_HEREDOC_AGENTS set ONLY to dispatchId.
  for (const s of b.stops.splice(0)) await s();
  b = await boot(t, { on: false, from: b, env: { POCKET_CLAUDE_NO_HEREDOC_AGENTS: dispatchId } });

  // 1. Guarded specialist assignment receives PreToolUse Bash hook, preserving bypassPermissions.
  const aDispatch = await b.assign(dispatchId, { task: 'Guarded dispatch run', approvalMode: 'full' });
  await b.hook(aDispatch, { id: 'ev-guarded-1' });
  const [runDispatch] = await b.settled(aDispatch.id, 1);
  const cDispatch = b.callsOf(aDispatch.id)[0];
  assert.ok(cDispatch.settingsHooks?.PreToolUse?.length === 1, 'guarded specialist gets PreToolUse hook');
  assert.equal(cDispatch.settingsHooks.PreToolUse[0].matcher, 'Bash');
  assert.match(cDispatch.settingsHooks.PreToolUse[0].hooks[0].command, /pocket-heredoc-guard\.mjs/);
  assert.equal(cDispatch.permissionMode, 'bypassPermissions');

  // 2. Resumed turn in that guarded specialist's conversation also keeps the PreToolUse hook.
  await b.ok(`/session/${runDispatch.conversation}/message`, { text: 'Follow up after source check', approvalMode: 'full' });
  await b.until(() => b.claudeCalls().filter(c => c.id === runDispatch.conversation).length >= 2, 'resumed guarded turn');
  const resumedCall = b.claudeCalls().filter(c => c.id === runDispatch.conversation).at(-1);
  assert.ok(resumedCall.settingsHooks?.PreToolUse?.length === 1, 'resumed guarded turn keeps PreToolUse hook');

  // 3. Unlisted specialist gets NO heredoc guard hook.
  const aOther = await b.assign(otherId, { task: 'Unguarded specialist run', approvalMode: 'full' });
  await b.hook(aOther, { id: 'ev-other-1' });
  await b.settled(aOther.id, 1);
  const cOther = b.callsOf(aOther.id)[0];
  assert.equal(cOther.settingsHooks, null, 'unlisted specialist must not receive heredoc guard hook');

  // 4. Ordinary user chat (not a specialist) gets NO heredoc guard hook and preserves Review actions.
  const started = await b.ok('/new', { cwd: b.cwd, text: 'Ordinary user message', approvalMode: 'review' });
  const sid = started.sessionId || started.id;
  await b.until(() => b.claudeCalls().some(c => c.id === sid), 'ordinary chat call');
  const cUser = b.claudeCalls().find(c => c.id === sid);
  assert.equal(cUser.settingsHooks, null, 'ordinary chat must not receive heredoc guard hook');
  assert.equal(cUser.permissionMode, 'default', 'Review actions permission boundary preserved');
});
