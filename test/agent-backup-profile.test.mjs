// What an agent's saved backup model may be, and what the pages and cards say about it (docs/plans/agent-backup-model.md):
// the switch off, which engines have a default, the same model by way of the CLI's own config, a change card whose agent
// moved, OpenRouter models, and the model of a backup still at work. On the real server.mjs with the fake CLIs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { boot, repo, ASTRA, SOL } from './agent-backup-fixture.mjs';

const SAME = "Choose a backup that differs from the agent's own model.";
const LISTED = 'openrouter/meta-llama/llama-4-scout'; // in the fake OpenCode's list
const save = (s, id, patch) => s.call(`/specialists/${id}/profile`, patch);
const profileOf = async (s, id) => (await s.ok('/specialists')).agents.find(a => a.id === id);
const claudeModel = async (s, re) => (await s.ok('/claude/models')).models.find(m => re.test(m.id)).id;
const codexRead = s => s.until(async () => (await s.ok('/codex/models')).models.length, 'the Codex list');
const setting = (s, on) => s.settings('agentBackup', { agentBackup: on });
const write = (s, file, text) => { const f = path.join(s.home, file); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

// A reply the owner started, still running: what pocket-agent runs in, and where change cards appear.
async function reply(s) {
  const { id } = await s.ok('/new', { provider: 'claude', cwd: s.cwd, text: 'work on the agents __HANG__', approvalMode: 'full' });
  const token = await s.until(() => s.claudeCalls().filter(c => c.id === id).at(-1)?.runnerToken, 'the runner token');
  const as = () => ({ ...s.bearer(), 'x-pocket-runner': token });
  return {
    update: body => s.call('/specialists/agent/update', body, as()),
    propose: body => s.call('/specialists/agent/propose-change', body, as()),
    card: async body => (await s.ok('/specialists/agent/propose-change', body, as())).proposal.id,
    answer: card => s.call(`/specialists/changes/${encodeURIComponent(card)}/answer`, { decision: 'allow' }),
    show: agent => new Promise(resolve => {
      const c = spawn(process.execPath, [path.join(repo, 'scripts/pocket-agent.mjs'), 'show', agent], { cwd: s.cwd, stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH, HOME: s.home, PORT: String(s.port), POCKET_DATA_DIR: s.data, POCKET_ENV_FILE: '', POCKET_RUNNER_TOKEN: token } });
      let out = ''; for (const stream of [c.stdout, c.stderr]) stream.on('data', d => { out += d; });
      c.on('close', () => resolve(out));
    }),
  };
}

test('With the switch off a saved backup blocks no save, pocket-agent update or change card; with it on it does', { timeout: 90_000 }, async t => {
  const s = await boot(t, { on: false }), opus = await claudeModel(s, /opus/), sonnet = await claudeModel(s, /sonnet/);
  await codexRead(s);
  await setting(s, true);
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(await s.agent({ model: opus, backup: 'custom', backupEngine: 'claude', backupModel: sonnet }));
  const r = await reply(s);
  const on = [await save(s, ids[0], { model: sonnet }), await r.update({ id: ids[1], model: sonnet }), await r.propose({ id: ids[2], model: sonnet })];
  for (const x of on) assert.deepEqual([x.status, x.body.error], [400, SAME]);

  await setting(s, false);
  const form = await save(s, ids[0], { model: sonnet });
  assert.equal(form.status, 200, JSON.stringify(form.body));
  const cli = await r.update({ id: ids[1], model: sonnet });
  assert.equal(cli.status, 200, JSON.stringify(cli.body));
  const card = await r.answer(await r.card({ id: ids[2], model: sonnet }));
  assert.equal(card.status, 200, JSON.stringify(card.body));

  // On again: the backup is still saved, and is simply the same model now.
  await setting(s, true);
  for (const id of ids) {
    const p = await profileOf(s, id);
    assert.deepEqual([p.model, p.backup, p.backupModel, p.backupResolved], [sonnet, 'custom', sonnet, { none: 'the backup is the same model' }]);
  }
});

test('A default backup depends on the other engine only: the form, the preview, pocket-agent and a real run agree', { timeout: 120_000 }, async t => {
  let s = await boot(t);
  assert.deepEqual((await s.ok('/specialists')).backupDefaults, { claude: true, codex: true });
  const mira = await s.agent({ engine: 'codex', effort: 'high' }), odo = await s.agent({ engine: 'claude' });
  const a = await s.assign(mira, { task: 'Count the sample shelves' }), b = await s.assign(odo, { task: 'Fail here __APIERR__' });
  s = await s.restart({ env: { POCKET_CODEX: '0' } });
  const opus = await claudeModel(s, /opus/), none = { none: 'the backup engine is not available' };
  assert.deepEqual((await s.ok('/specialists')).backupDefaults, { claude: false, codex: true });
  const preview = async engine => (await s.ok('/specialists/backup-preview', { engine })).backupResolved;
  assert.deepEqual([(await preview('codex')).engine, (await preview('codex')).model], ['claude', opus]);
  assert.deepEqual(await preview('claude'), none);
  assert.deepEqual(await preview('acp'), { none: 'this engine has no default backup' });
  assert.equal((await profileOf(s, mira)).backupResolved.model, opus);
  assert.deepEqual((await profileOf(s, odo)).backupResolved, none);
  const r = await reply(s);
  assert.match(await r.show(mira), /\nBackup: .*Opus.*, high \(default\)\n/);
  assert.match(await r.show(odo), /\nBackup: none \(the backup engine is not available\)\n/);

  await s.hook(a);
  const runs = await s.settled(a.id, 2), backup = runs.find(x => x.backupOf);
  assert.deepEqual([backup.engine, backup.model, backup.status], ['claude', opus, 'done']);
  await s.hook(b);
  const [only] = await s.settled(b.id, 1);
  assert.deepEqual([only.status, only.backup.state, only.backup.why], ['failed', 'none', 'engine_unavailable']);
});

test('A main model that only the CLI\'s own config names counts as the agent\'s own: refused on save, skipped at run time', { timeout: 90_000 }, async t => {
  const s = await boot(t), opus = await claudeModel(s, /opus/), sonnet = await claudeModel(s, /sonnet/);
  await codexRead(s);
  // Codex: saved while its config named nothing, and the config names it later.
  const mira = await s.agent({ engine: 'codex', backup: 'custom', backupEngine: 'codex', backupModel: SOL.id });
  write(s, '.codex/config.toml', `model = "${SOL.id}"\n\n[profiles.other]\nmodel = "made-up"\n`);
  assert.deepEqual((await profileOf(s, mira)).backupResolved, { none: 'the backup is the same model' });
  const a = await s.assign(mira, { task: 'Fail here __CODEX_FAIL__' });
  await s.hook(a);
  const [run] = await s.settled(a.id, 1);
  assert.deepEqual([run.backup.state, run.backup.why], ['none', 'same_model']);
  const odo = await s.agent({ engine: 'codex' });
  const refused = async (id, patch) => { const r = await save(s, id, patch); assert.deepEqual([r.status, r.body.error], [400, SAME], JSON.stringify(patch)); };
  await refused(odo, { backup: 'custom', backupEngine: 'codex', backupModel: SOL.id });
  assert.equal((await save(s, odo, { backup: 'custom', backupEngine: 'codex', backupModel: ASTRA.id })).status, 200);
  // Claude Code: a short name in its settings is the newest of that family.
  const bea = await s.agent({ engine: 'claude' });
  write(s, '.claude/settings.json', JSON.stringify({ model: 'opus' }));
  await refused(bea, { backup: 'custom', backupEngine: 'claude', backupModel: opus });
  await refused(bea, { backup: 'custom', backupEngine: 'claude' }); // the newest Opus
  assert.equal((await save(s, bea, { backup: 'custom', backupEngine: 'claude', backupModel: sonnet })).status, 200);
  // A model the agent names comes before the config.
  assert.equal((await save(s, bea, { model: sonnet, backupModel: opus })).status, 200);
});

test('The same model is refused before Codex has listed its models too', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: { FAKE_CODEX_MODELS: '[]' } });
  write(s, '.codex/config.toml', `model = "${SOL.id}"\n`);
  const id = await s.agent({ engine: 'codex' });
  const r = await save(s, id, { backup: 'custom', backupEngine: 'codex', backupModel: SOL.id });
  assert.deepEqual([r.status, r.body.error], [400, SAME]);
  assert.equal((await save(s, id, { backup: 'custom', backupEngine: 'codex', backupModel: ASTRA.id })).status, 200);
});

test('A card that changes the backup is stale once the agent\'s engine, model or effort moved', { timeout: 90_000 }, async t => {
  const s = await boot(t), r = await reply(s), sonnet = await claudeModel(s, /sonnet/);
  await codexRead(s);
  for (const [moved, label] of [[{ engine: 'codex', model: '', effort: '' }, 'Engine'], [{ model: sonnet }, 'Model'], [{ effort: 'low' }, 'Reasoning']]) {
    const id = await s.agent({ backup: 'off' }), card = await r.card({ id, backup: '' });
    assert.equal((await save(s, id, moved)).status, 200);
    const late = await r.answer(card);
    assert.deepEqual([late.status, late.body.code], [409, 'stale'], label);
    assert.ok(late.body.error.includes(`changed after this was proposed (${label})`), late.body.error);
    assert.equal((await profileOf(s, id)).backup, 'off', 'nothing was applied');
  }
  // Another change to the agent leaves the card good, and a card that is not about the backup is as before.
  const id = await s.agent({ backup: 'off' }), card = await r.card({ id, backup: '' }), duty = await r.card({ id, duty: 'Counts and totals' });
  assert.equal((await save(s, id, { instructions: 'Count twice.' })).status, 200);
  assert.equal((await r.answer(card)).status, 200);
  assert.equal((await profileOf(s, id)).backup, '');
  assert.equal((await save(s, id, { effort: 'low' })).status, 200);
  assert.equal((await r.answer(duty)).status, 200);
});

test('A chosen OpenRouter backup: an unknown model or level is refused by the form, pocket-agent and a change card', { timeout: 90_000 }, async t => {
  const s = await boot(t), r = await reply(s), id = await s.agent();
  await s.until(async () => (await save(s, id, { backup: 'custom', backupEngine: 'acp', backupModel: 'no/such-model' })).status === 400, 'the OpenRouter list');
  const unknown = { backupEngine: 'acp', backupModel: 'no/such-model' }, level = { backupEngine: 'acp', backupModel: LISTED, backupEffort: 'bananas' };
  for (const [fields, error] of [[unknown, 'OpenRouter does not offer this backup model here. Choose one from the OpenRouter model menu.'], [level, 'Choose a reasoning level supported by this engine.']])
    for (const x of [await save(s, id, { backup: 'custom', ...fields }), await r.update({ id, ...fields }), await r.propose({ id, ...fields })])
      assert.deepEqual([x.status, x.body.error], [400, error]);
  const good = await save(s, id, { backup: 'custom', backupEngine: 'acp', backupModel: LISTED, backupEffort: 'minimal' });
  assert.equal(good.status, 200, JSON.stringify(good.body));
});

test('Without an OpenRouter list a model is accepted as it is; an unknown level is still refused', { timeout: 60_000 }, async t => {
  const s = await boot(t, { env: { POCKET_ACP_ARGS: path.join(repo, 'test', 'no-such-program.mjs') } }), id = await s.agent();
  const chosen = { backup: 'custom', backupEngine: 'acp', backupModel: 'openrouter/example/model' };
  assert.equal((await save(s, id, { ...chosen, backupEffort: 'bananas' })).status, 400);
  assert.equal((await save(s, id, { ...chosen, backupEffort: 'high' })).status, 200);
});

test('A backup still working shows its model on its row', { timeout: 60_000 }, async t => {
  const s = await boot(t), opus = (await s.ok('/claude/models')).models.find(m => /opus/.test(m.id));
  await codexRead(s);
  const id = await s.agent({ engine: 'codex' }), a = await s.assign(id, { task: 'Count slowly __HANG__' });
  fs.writeFileSync(path.join(s.dir, 'codex-init-fail'), '1'); // the main run cannot start; the backup on Claude Code hangs
  await s.hook(a);
  await s.until(() => s.runsOf(a.id).find(r => r.backupOf && r.status === 'working'), 'the working backup');
  const row = (await s.view(id, a.id)).runs.find(r => r.backupOf);
  assert.deepEqual([row.status, row.modelLabel], ['working', opus.label]);
});
