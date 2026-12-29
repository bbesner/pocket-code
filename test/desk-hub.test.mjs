// Jarvis control's hub (desk-hub.mjs), on its own: who may poll and answer, what a grant replaces, how commands wait
// and fail, what ends control by itself, and what is kept of what a conversation did (the tool's words only).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { DeskHub, DESK, TOOLS, GRANT_ID_RE, MSG_ID_RE, readDevice, readCommand, readReply, commandWords, fileName, grantView } from '../desk-hub.mjs';

// The hub's timers never keep a process alive (unref), so the tests hold the event loop open themselves.
const keep = setInterval(() => { }, 1000);
after(() => clearInterval(keep));
const PC = 'a'.repeat(64), LAPTOP = 'b'.repeat(64);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]).toString('base64');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 2)]).toString('base64');
function hub(limits = {}) {
  let t = 1_000_000;
  const h = new DeskHub({ now: () => t, limits: { ...DESK, ...limits } });
  return { h, tick: ms => { t += ms; } };
}
const give = (h, session = 'sess-one', device = PC, name = 'Home office PC') =>
  h.give({ session, conversation: 'Fix the report', device, deviceName: name, platform: 'win32', version: '0.4.18', tools: ['status', 'list_windows', 'take_screenshot', 'open', 'say', 'ask'] }).grant;

test('readDevice: a name, a platform and at least one tool Pocket knows', () => {
  const d = readDevice({ name: '  Home\u0000 office\nPC  ', platform: 'win32', version: '0.4.18', tools: ['open', 'open', 'format_disk', 'say'] });
  assert.deepEqual(d, { name: 'Home office PC', platform: 'win32', version: '0.4.18', tools: ['open', 'say'] });
  assert.equal(readDevice({ name: 'x'.repeat(90), platform: 'darwin', version: 'nightly; rm -rf', tools: ['say'] }).version, '');
  assert.equal(readDevice({ name: 'x'.repeat(90), platform: 'darwin', tools: ['say'] }).name.length, 40);
  for (const bad of [null, {}, { name: 'PC', platform: 'beos', tools: ['say'] }, { name: '', platform: 'win32', tools: ['say'] }, { name: 'PC', platform: 'win32', tools: ['format_disk'] }, { name: 'PC', platform: 'win32' }])
    assert.throws(() => readDevice(bad), e => e.status === 400 && e.code === 'bad_device');
});

test('readCommand: only a known tool, with an object of arguments of a sane size', () => {
  assert.deepEqual(readCommand({ tool: 'open', args: { target: 'https://example.com' } }), { tool: 'open', args: { target: 'https://example.com' } });
  assert.deepEqual(readCommand({ tool: 'list_windows' }), { tool: 'list_windows', args: {} });
  assert.throws(() => readCommand({ tool: 'format_disk', args: {} }), e => e.code === 'bad_tool');
  assert.throws(() => readCommand({ tool: 'constructor' }), e => e.code === 'bad_tool');
  for (const args of [[], 'x', 3]) assert.throws(() => readCommand({ tool: 'open', args }), e => e.code === 'bad_args');
  assert.throws(() => readCommand({ tool: 'write_file', args: { path: 'a', content: 'x'.repeat(300_000) } }), e => e.code === 'too_large');
  assert.throws(() => readCommand({ tool: 'say', args: { text: '  ' } }), e => e.code === 'bad_args');
  assert.throws(() => readCommand({ tool: 'ask', args: {} }), e => e.code === 'bad_args');
  assert.throws(() => readCommand({ tool: 'push_file', args: { path: 'a' } }), e => e.code === 'bad_args');
  assert.throws(() => readCommand({ tool: 'push_file', args: { path: 'a', data: 'not base64!' } }), e => e.code === 'bad_args');
  assert.equal(readCommand({ tool: 'push_file', args: { path: 'a', data: 'A'.repeat(400_000) } }).tool, 'push_file', 'a file is allowed to be larger than other arguments');
  assert.throws(() => readCommand({ tool: 'push_file', args: { path: 'a', data: 'A'.repeat(11_600_000) } }), e => e.code === 'too_large');
});

test('readReply: text is cleaned and cut, pictures must be what they say, a file gets a safe name, a refusal keeps its code', () => {
  const r = readReply({ ok: true, text: 'one\r\ntwo\u0000', images: [{ mime: 'image/jpeg', data: JPG }, { mime: 'image/png', data: PNG }], file: { name: '..\\..\\Users\\me\\.ssh\\id_rsa', data: Buffer.from('hello').toString('base64') } });
  assert.equal(r.text, 'one\ntwo');
  assert.deepEqual(r.images.map(i => i.ext), ['jpg', 'png']);
  assert.ok(Buffer.isBuffer(r.images[0].data));
  assert.equal(r.file.name, 'id_rsa'); assert.equal(r.file.data.toString(), 'hello');
  const long = readReply({ ok: true, text: 'x'.repeat(200_500) });
  assert.equal(long.text.length, 200_000); assert.equal(long.cut, true);
  assert.equal(readReply({ ok: true, images: Array(9).fill({ mime: 'image/jpeg', data: JPG }) }).images.length, 4);
  assert.throws(() => readReply({ ok: true, images: [{ mime: 'image/svg+xml', data: JPG }] }), e => e.code === 'bad_reply');
  assert.throws(() => readReply({ ok: true, images: [{ mime: 'image/png', data: JPG }] }), e => e.code === 'bad_reply', 'a JPEG called a PNG');
  assert.throws(() => readReply({ ok: true, text: { toString() { return 'x'; } } }), e => e.code === 'bad_reply');
  assert.throws(() => readReply({ ok: true, file: { name: 'a', data: 'A'.repeat(11_600_000) } }), e => e.code === 'too_large');
  assert.deepEqual(readReply({ ok: false, error: 'The owner said no.\nReally.', code: 'declined', text: 'what it printed', images: [{ mime: 'image/svg+xml', data: JPG }] }), { ok: false, text: 'what it printed', cut: false, images: [], file: null, error: 'The owner said no. Really.', code: 'declined' });
  assert.equal(readReply({ ok: false, code: 'DROP TABLE' }).code, 'refused');
  assert.equal(readReply({ ok: 'yes' }).ok, false, 'only true is a yes');
});

test('fileName: one safe path segment', () => {
  assert.equal(fileName('C:\\Users\\me\\Downloads\\Q3 report (final).pdf'), 'Q3 report (final).pdf');
  assert.equal(fileName('/etc/passwd'), 'passwd');
  assert.equal(fileName('.env'), 'env');
  assert.equal(fileName('a;rm -rf $HOME`x`.txt'), 'a_rm -rf _HOME_x_.txt');
  assert.equal(fileName(''), 'file'); assert.equal(fileName(null), 'file'); assert.equal(fileName('..'), 'file');
});

test('commandWords: never what was typed, a command line, a path or a file\'s contents', () => {
  assert.equal(commandWords('act_in_app', { target: 'Notepad', steps: [{ do: 'type', text: 'my secret' }, { do: 'key', key: 'enter' }] }), 'did 2 steps in Notepad');
  assert.equal(commandWords('act_in_app', { target: 'C:\\secret\\app.exe', steps: [{ do: 'click_text', text: 'Pay' }] }), 'did 1 step in an app');
  assert.equal(commandWords('open', { target: 'https://bank.example.com/accounts?id=991' }), 'opened bank.example.com');
  assert.equal(commandWords('open', { target: 'C:\\Users\\me\\taxes.xlsx' }), 'opened a file or an app');
  assert.equal(commandWords('open', { target: 'Notepad' }), 'opened Notepad');
  assert.equal(commandWords('open', { target: 'chrome.exe' }), 'opened chrome');
  // a file's name, a sentence or a long number is not an app's name
  for (const target of ['2025 tax return Dana.pdf', 'Dana 2025 return', 'resignation letter to Dana final', 'notes.txt', 'x'.repeat(31), '4111111111111111', 'mailto:a@b.c', 'front'])
    assert.equal(commandWords('open', { target }), 'opened a file or an app', target);
  assert.equal(commandWords('act_in_app', { target: 'my password is hunter2 ok', steps: [{ do: 'click' }] }), 'did 1 step in an app');
  assert.equal(commandWords('read_window', { target: 'Payroll 2026.xlsx' }), 'read a window');
  assert.equal(commandWords('run_command', { command: 'del /s secret' }), 'ran a command');
  assert.equal(commandWords('write_file', { path: 'C:\\x', content: 'secret' }), 'wrote a file');
  assert.equal(commandWords('say', { text: 'secret' }), 'said something aloud');
  for (const t of TOOLS) { const w = commandWords(t, { target: 'x', text: 'SECRET', command: 'SECRET', path: 'SECRET', question: 'SECRET', content: 'SECRET' }); assert.ok(w && !w.includes('SECRET'), t); }
});

test('a grant: one device per conversation and one conversation per device', () => {
  const { h } = hub();
  const g = give(h);
  assert.match(g.id, GRANT_ID_RE);
  assert.equal(h.grantFor('sess-one'), g); assert.equal(h.grantOf(PC), g); assert.equal(h.grant(g.id), g);
  assert.equal(h.grant('__proto__'), null); assert.equal(h.grant('dg_zzzzzzzzzzzz'), null);
  // the same device, given to another conversation: the first ends
  const second = h.give({ session: 'sess-two', conversation: 'Other', device: PC, deviceName: 'Home office PC', platform: 'win32', tools: ['say'] });
  assert.deepEqual(second.ended.map(e => [e.id, e.reason]), [[g.id, 'replaced']]);
  assert.equal(h.grantFor('sess-one'), null); assert.equal(h.grantOf(PC), second.grant);
  // another device, given to the same conversation: again the old one ends
  const third = h.give({ session: 'sess-two', conversation: 'Other', device: LAPTOP, deviceName: 'ThinkPad', platform: 'win32', tools: ['say'] });
  assert.deepEqual(third.ended.map(e => e.reason), ['replaced']);
  assert.equal(h.list().length, 1); assert.equal(h.grantOf(PC), null);
  const v = grantView(third.grant);
  assert.deepEqual(Object.keys(v).sort(), ['actions', 'conversation', 'deviceName', 'id', 'last', 'platform', 'session', 'since', 'version']);
  assert.ok(!JSON.stringify(v).includes(LAPTOP), 'the fingerprint is not shown');
});

test('poll: only the grant\'s own device, and a device is told when control ended and why', async () => {
  const { h } = hub();
  const g = give(h);
  assert.deepEqual(await h.poll(g.id, LAPTOP, 0).promise, { live: false, reason: 'restart', msgs: [] }, 'another device learns nothing of the grant');
  assert.deepEqual(await h.poll('dg_000000000000', PC, 0).promise, { live: false, reason: 'restart', msgs: [] });
  assert.deepEqual(await h.poll(g.id, PC, 0).promise, { live: true, msgs: [] });
  const held = h.poll(g.id, PC, 5000);
  h.release(g.id, 'owner');
  assert.deepEqual(await held.promise, { live: false, reason: 'owner', msgs: [] }, 'an open poll is answered at once');
  assert.deepEqual(await h.poll(g.id, PC, 0).promise, { live: false, reason: 'owner', msgs: [] }, 'and so is the next one');
  assert.deepEqual(await h.poll(g.id, LAPTOP, 0).promise, { live: false, reason: 'owner', msgs: [] });
});

test('send and reply: the command reaches an open poll, the answer reaches the sender, and only from that device for that grant', async () => {
  const { h } = hub();
  const g = give(h);
  const held = h.poll(g.id, PC, 5000);
  const sent = h.send(g.id, { tool: 'open', args: { target: 'https://example.com' } });
  const { msgs } = await held.promise;
  assert.equal(msgs.length, 1);
  assert.match(msgs[0].id, MSG_ID_RE);
  assert.deepEqual({ ...msgs[0], id: 0 }, { type: 'do', id: 0, tool: 'open', args: { target: 'https://example.com' } });
  assert.equal(h.reply(LAPTOP, g.id, msgs[0].id, { ok: true, text: 'stolen' }), false, 'another device cannot answer');
  assert.equal(h.reply(PC, 'dg_000000000000', msgs[0].id, { ok: true, text: 'x' }), false);
  assert.equal(h.reply(PC, g.id, 'dm_000000000000', { ok: true, text: 'x' }), false);
  assert.equal(h.reply(PC, g.id, msgs[0].id, { ok: true, text: 'Opened.' }), true);
  assert.equal((await sent).text, 'Opened.');
  assert.equal(h.reply(PC, g.id, msgs[0].id, { ok: true, text: 'again' }), false, 'once');
  // a refusal from Jarvis rejects with its code
  const no = h.send(g.id, { tool: 'run_command', args: { command: 'x' } });
  const m = (await h.poll(g.id, PC, 0).promise).msgs[0];
  h.reply(PC, g.id, m.id, { ok: false, error: 'The owner said no.', code: 'declined' });
  await assert.rejects(no, e => e.code === 'declined' && e.status === 409 && e.message === 'The owner said no.' && e.device === true, 'marked as the device\'s own words');
});

test('send: refused when the device is not asking, timed out when it does not answer, and failed when control ends meanwhile', async () => {
  const { h, tick } = hub();
  const g = give(h);
  tick(DESK.reachableMs + 1);
  await assert.rejects(h.send(g.id, { tool: 'say', args: { text: 'hi' } }), e => e.code === 'unreachable' && e.status === 503 && /Home office PC is not answering/.test(e.message));
  await assert.rejects(h.send('dg_000000000000', { tool: 'say', args: {} }), e => e.code === 'no_grant');
  await h.poll(g.id, PC, 0).promise;
  const slow = h.send(g.id, { tool: 'say', args: { text: 'hi' } }, 20);
  await assert.rejects(slow, e => e.code === 'timeout' && e.status === 504 && e.taken === false && /did not take the command in time, so it did not run/.test(e.message));
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, [], 'a command nobody waits for is never handed over');
  const cut = h.send(g.id, { tool: 'say', args: { text: 'hi' } });
  h.release(g.id, 'device');
  await assert.rejects(cut, e => e.code === 'released');
});

test('send: no more than the device may have unanswered, counted whether it took them or not, and by size', async () => {
  const { h } = hub({ queueMax: 2, waitingChars: 1000 });
  const g = give(h);
  const a = h.send(g.id, { tool: 'say', args: {} });
  assert.equal((await h.poll(g.id, PC, 0).promise).msgs.length, 1, 'the device took the first');
  const b = h.send(g.id, { tool: 'say', args: {} });
  await assert.rejects(h.send(g.id, { tool: 'say', args: {} }), e => e.code === 'rate_limited', 'one taken and one waiting is two');
  h.release(g.id, 'owner');
  await Promise.allSettled([a, b]);
  // by size: a large command is taken when nothing waits, and nothing more while it does
  const g2 = give(h);
  const big = h.send(g2.id, { tool: 'push_file', args: { path: 'a', data: 'A'.repeat(2000) } });
  await assert.rejects(h.send(g2.id, { tool: 'say', args: { text: 'hi' } }), e => e.code === 'rate_limited' && /Too much is waiting/.test(e.message));
  h.release(g2.id, 'owner');
  await Promise.allSettled([big]);
});

test('one poll carries the first command whatever its size, then only what fits', async () => {
  const { h } = hub({ pollChars: 1000 });
  const g = give(h);
  const sends = [h.send(g.id, { tool: 'push_file', args: { data: 'A'.repeat(900) } }), h.send(g.id, { tool: 'push_file', args: { data: 'B'.repeat(900) } }), h.send(g.id, { tool: 'say', args: { text: 'hi' } })];
  const first = (await h.poll(g.id, PC, 0).promise).msgs, second = (await h.poll(g.id, PC, 0).promise).msgs;
  assert.deepEqual([first.map(m => m.tool), second.map(m => m.tool)], [['push_file'], ['push_file', 'say']]);
  for (const m of [...first, ...second]) h.reply(PC, g.id, m.id, { ok: true, text: '' });
  await Promise.all(sends);
});

test('a withdrawn command: never handed over when the device had not taken it, cancelled there when it had', async () => {
  const { h, tick } = hub();
  const g = give(h);
  // not taken yet: it simply never reaches the device
  const stop = new AbortController();
  const waiting = h.send(g.id, { tool: 'run_command', args: { command: 'x' } }, DESK.commandMs, { signal: stop.signal });
  stop.abort();
  await assert.rejects(waiting, e => e.code === 'cancelled' && e.taken === false);
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, []);
  await assert.rejects(h.send(g.id, { tool: 'say', args: { text: 'x' } }, 1000, { signal: stop.signal }), e => e.code === 'cancelled', 'a caller already gone sends nothing');
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, []);

  // taken: the device is told at its next poll, and once more in case that poll's answer went to nobody
  const gone = new AbortController();
  const running = h.send(g.id, { tool: 'run_command', args: { command: 'slow' } }, DESK.commandMs, { signal: gone.signal });
  const m = (await h.poll(g.id, PC, 0).promise).msgs[0];
  const held = h.poll(g.id, PC, 20_000);
  gone.abort();
  await assert.rejects(running, e => e.code === 'cancelled' && e.taken === true);
  assert.deepEqual((await held.promise).msgs, [{ type: 'cancel', id: m.id }], 'the held poll is answered at once');
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, [], 'not again straight away');
  tick(DESK.resendMs);
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, [{ type: 'cancel', id: m.id }]);
  tick(DESK.resendMs);
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, [], 'twice, then no more');
  assert.equal(h.reply(PC, g.id, m.id, { ok: false, error: 'stopped', code: 'cancelled' }), false, 'nobody is waiting for its answer');
  assert.equal(h.withdraw(m.id), false);

  // a cancel handed to a dead connection goes out with the next poll
  const c = h.send(g.id, { tool: 'open', args: { target: 'x' } });
  const mc = (await h.poll(g.id, PC, 0).promise).msgs[0];
  h.withdraw(mc.id); await assert.rejects(c, e => e.code === 'cancelled');
  const lost = (await h.poll(g.id, PC, 0).promise).msgs;
  assert.deepEqual(lost, [{ type: 'cancel', id: mc.id }]);
  h.undeliver(g.id, lost);
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, [{ type: 'cancel', id: mc.id }]);
});

test('a command that ran out of time after the device took it is cancelled there, and says it may have run', async () => {
  const { h } = hub();
  const g = give(h);
  const slow = h.send(g.id, { tool: 'run_command', args: { command: 'x' } }, 30);
  const m = (await h.poll(g.id, PC, 0).promise).msgs[0];
  await assert.rejects(slow, e => e.code === 'timeout' && e.status === 504 && e.taken === true && /may have run or partly run there: look before you repeat it/.test(e.message));
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, [{ type: 'cancel', id: m.id }]);
});

test('withdrawFor: everything a conversation still waits for, and nobody else\'s', async () => {
  const { h } = hub();
  const g = give(h), other = give(h, 's2', LAPTOP, 'ThinkPad');
  const a = h.send(g.id, { tool: 'open', args: { target: 'x' } });
  const ma = (await h.poll(g.id, PC, 0).promise).msgs[0];
  const b = h.send(g.id, { tool: 'say', args: { text: 'x' } }), c = h.send(other.id, { tool: 'say', args: { text: 'x' } });
  assert.equal(h.withdrawFor('sess-one'), 2);
  await assert.rejects(a, e => e.code === 'cancelled' && e.taken === true);
  await assert.rejects(b, e => e.code === 'cancelled' && e.taken === false);
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, [{ type: 'cancel', id: ma.id }], 'only the one the device had');
  const mc = (await h.poll(other.id, LAPTOP, 0).promise).msgs[0];
  assert.equal(mc.tool, 'say', 'the other conversation\'s command still goes');
  h.reply(LAPTOP, other.id, mc.id, { ok: true, text: '' }); await c;
  assert.equal(h.withdrawFor('sess-one'), 0); assert.equal(h.withdrawFor('nobody'), 0);
});

test('no half of an emoji leaves Pocket: cuts and a command\'s own strings are made well formed', async () => {
  const half = '\ud83d', smile = '\ud83d\ude00';
  assert.equal(readDevice({ name: 'x'.repeat(79) + smile, platform: 'win32', version: '1', tools: ['open'] }).name.isWellFormed(), true);
  const c = readCommand({ tool: 'write_file', args: { path: 'a.txt', content: `fine ${smile} ${half}`, ['k' + half]: [half, { deep: half }], n: 3, yes: true, none: null } });
  assert.deepEqual(c.args, { path: 'a.txt', content: `fine ${smile} \ufffd`, 'k\ufffd': ['\ufffd', { deep: '\ufffd' }], n: 3, yes: true, none: null });
  assert.equal(JSON.stringify(c).isWellFormed(), true);
  const cutText = readReply({ ok: true, text: 'y'.repeat(199_999) + smile });
  assert.deepEqual([cutText.text.length, cutText.text.isWellFormed(), cutText.cut], [200_000, true, true]);
  const failed = readReply({ ok: false, code: 'failed', error: 'e'.repeat(499) + smile, text: 'o'.repeat(19_999) + smile });
  assert.deepEqual([failed.error.isWellFormed(), failed.text.isWellFormed()], [true, true]);
});

test('withdrawFor tells Jarvis of every command it holds in one poll, so none starts as another stops', async () => {
  const { h } = hub();
  const g = give(h);
  // Jarvis runs one at a time: the first is running there and the second waits behind it, on the device.
  const a = h.send(g.id, { tool: 'run_command', args: { command: 'slow' } }), b = h.send(g.id, { tool: 'run_command', args: { command: 'next' } });
  const took = (await h.poll(g.id, PC, 0).promise).msgs;
  assert.equal(took.length, 2);
  const held = h.poll(g.id, PC, 20_000);
  assert.equal(h.withdrawFor('sess-one'), 2);
  await assert.rejects(a, e => e.code === 'cancelled' && e.taken === true);
  await assert.rejects(b, e => e.code === 'cancelled' && e.taken === true);
  assert.deepEqual((await held.promise).msgs, took.map(m => ({ type: 'cancel', id: m.id })), 'both withdrawals in the poll that was held');
});

test('a failure keeps what it printed: one line of why, and the output apart, cut at its limit', async () => {
  const out = 'Exit 1\n' + 'line of output\n'.repeat(300);
  const r = readReply({ ok: false, code: 'failed', error: 'Exit 1 line of output', text: out + '\u0000' });
  assert.deepEqual([r.ok, r.code, r.error, r.text, r.cut], [false, 'failed', 'Exit 1 line of output', out, false]);
  const big = readReply({ ok: false, code: 'failed', error: 'x', text: 'y'.repeat(20_500) });
  assert.deepEqual([big.text.length, big.cut], [20_000, true]);
  assert.equal(readReply({ ok: false, code: 'declined', error: 'No.', text: { toString() { return 'x'; } } }).text, '', 'text that is not text is dropped');

  const { h } = hub();
  const g = give(h);
  const ran = h.send(g.id, { tool: 'run_command', args: { command: 'x' } });
  const m = (await h.poll(g.id, PC, 0).promise).msgs[0];
  h.reply(PC, g.id, m.id, big);
  await assert.rejects(ran, e => e.code === 'failed' && e.device === true && e.message === 'x' && e.said === 'y'.repeat(20_000) + '\n…(cut here)');
  const plain = h.send(g.id, { tool: 'run_command', args: { command: 'x' } });
  const m2 = (await h.poll(g.id, PC, 0).promise).msgs[0];
  h.reply(PC, g.id, m2.id, readReply({ ok: false, code: 'declined', error: 'You said no.' }));
  await assert.rejects(plain, e => e.code === 'declined' && e.said === '');
});

test('activity: the tool\'s words while control lasts, and the last grant\'s for a day after', () => {
  const { h, tick } = hub();
  const g = give(h);
  h.noteCommand(g.id, 'took a screenshot'); tick(1000); h.noteCommand(g.id, 'opened example.com');
  let a = h.activity('sess-one');
  assert.deepEqual([a.grant.actions, a.grant.last, a.log.map(l => l.did), a.last], [2, 'opened example.com', ['took a screenshot', 'opened example.com'], null]);
  h.release(g.id, 'owner');
  a = h.activity('sess-one');
  assert.equal(a.grant, null); assert.deepEqual(a.log, []);
  assert.deepEqual([a.last.reason, a.last.actions, a.last.deviceName, a.last.log.length], ['owner', 2, 'Home office PC', 2]);
  tick(24 * 3600_000 + 1);
  assert.equal(h.activity('sess-one').last, null);
  for (let i = 0; i < 130; i++) { const x = h.grantFor('s2') || give(h, 's2', LAPTOP, 'ThinkPad'); h.noteCommand(x.id, 'ran a command'); }
  assert.equal(h.activity('s2').log.length, 100); assert.equal(h.activity('s2').grant.actions, 130);
  // what did not finish is listed with its code, and is neither an action nor the last thing done
  const g3 = give(h, 's3', PC);
  h.noteCommand(g3.id, 'took a screenshot'); h.noteCommand(g3.id, 'ran a command', 'declined'); h.noteCommand(g3.id, 'wrote a file', 'Not A Code!');
  a = h.activity('s3');
  assert.deepEqual([a.grant.actions, a.grant.last, a.log.map(l => [l.did, l.failed || ''])], [1, 'took a screenshot', [['took a screenshot', ''], ['ran a command', 'declined'], ['wrote a file', 'failed']]]);
});

test('control ends by itself: unused past the limit (a running reply is use), and when the device stops asking', async () => {
  const { h, tick } = hub({ idleMs: 60_000, lostMs: 120_000 });
  const g = give(h);
  tick(59_000); assert.deepEqual(h.sweepIdle(), []);
  tick(2_000); assert.deepEqual(h.sweepIdle(s => s === 'sess-one'), [], 'a reply to the owner is running');
  tick(59_000); assert.deepEqual(h.sweepIdle(), [], 'its time started over');
  h.touch('sess-one'); tick(59_000); assert.deepEqual(h.sweepIdle(), []);
  tick(2_000);
  const ended = h.sweepIdle();
  assert.deepEqual(ended.map(e => [e.id, e.reason]), [[g.id, 'idle']]);
  assert.deepEqual([h.endedNotice('sess-one').reason, h.endedNotice('sess-one').deviceName], ['idle', 'Home office PC']);
  h.dismissEnded('sess-one'); assert.equal(h.endedNotice('sess-one'), null);
  // a device that stopped polling
  const g2 = give(h, 'sess-three', LAPTOP, 'ThinkPad');
  tick(119_000); assert.deepEqual(h.sweepLost(), []);
  const open = h.poll(g2.id, LAPTOP, 500_000); tick(200_000);
  assert.deepEqual(h.sweepLost(), [], 'a poll is open: the device is there');
  open.cancel(); assert.equal(await open.promise, null);
  tick(121_000);
  assert.deepEqual(h.sweepLost().map(e => e.reason), ['lost']);
  assert.equal(h.endedNotice('sess-three').reason, 'lost');
  // the owner taking it back leaves no notice
  const g3 = give(h, 'sess-four'); h.release(g3.id, 'owner'); assert.equal(h.endedNotice('sess-four'), null);
  // a new grant clears the old notice
  give(h, 'sess-three', LAPTOP, 'ThinkPad'); assert.equal(h.endedNotice('sess-three'), null);
});

test('reset ends everything, and the allowance counts inside its window', () => {
  const { h, tick } = hub();
  give(h); give(h, 'sess-two', LAPTOP, 'ThinkPad');
  assert.deepEqual(h.reset('paused').map(e => e.reason), ['paused', 'paused']);
  assert.equal(h.list().length, 0);
  assert.ok(h.allow('k', 2, 1000)); assert.ok(h.allow('k', 2, 1000)); assert.ok(!h.allow('k', 2, 1000));
  tick(1001); assert.ok(h.allow('k', 2, 1000));
});

test('a command a poll took and nobody answered is handed out again, and runs once', async () => {
  const { h, tick } = hub();
  const g = give(h);
  const first = h.poll(g.id, PC, 20_000);
  const sent = h.send(g.id, { tool: 'list_windows', args: {} });
  const got = (await first.promise).msgs;
  assert.equal(got.length, 1);
  // Jarvis dropped that poll before the answer reached it. It asks again at once: not yet, a moment later, yes.
  const soon = h.poll(g.id, PC, 0);
  assert.deepEqual((await soon.promise).msgs, []);
  tick(DESK.resendMs);
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, got, 'the same command, with the same id');
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, [], 'and not on every poll');
  // A poll whose connection was gone when the command came: the next poll takes it at once, ahead of newer ones.
  const second = h.send(g.id, { tool: 'open', args: { target: 'https://example.com' } });
  const lost = (await h.poll(g.id, PC, 0).promise).msgs;
  assert.deepEqual(lost.map(m => m.tool), ['open']);
  h.undeliver(g.id, lost);
  const third = h.send(g.id, { tool: 'say', args: { text: 'Done' } });
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs.map(m => m.tool), ['open', 'say']);
  // Answered once, it is never handed out again.
  for (const m of [...got, ...lost]) assert.ok(h.reply(PC, g.id, m.id, { ok: true, text: 'ok' }));
  const say = (await (tick(DESK.resendMs), h.poll(g.id, PC, 0)).promise).msgs;
  assert.deepEqual(say.map(m => m.tool), ['say']);
  assert.ok(h.reply(PC, g.id, say[0].id, { ok: true, text: 'ok' }));
  tick(DESK.resendMs * 3);
  assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, []);
  assert.equal(h.reply(PC, g.id, got[0].id, { ok: true, text: 'again' }), false, 'a second answer to the same command is not taken');
  await Promise.all([sent, second, third]);
});

test('a command that went to a poll Jarvis had left reaches the poll it is holding now, and is not sent over and over', async () => {
  const { h, tick } = hub({ resendMs: 40 });
  const g = give(h);
  // Jarvis answers a command: it let go of its poll to do so, but the bridge still holds that one open here
  const one = h.send(g.id, { tool: 'list_windows', args: {} });
  const m1 = (await h.poll(g.id, PC, 0).promise).msgs[0];
  const stale = h.poll(g.id, PC, 20_000);
  assert.ok(h.reply(PC, g.id, m1.id, { ok: true, text: 'ok' })); await one;
  assert.deepEqual(await stale.promise, { live: true, msgs: [] }, 'the poll held while Jarvis answered is let go');
  // so the next command, arriving before Jarvis's next poll, waits for that poll
  const two = h.send(g.id, { tool: 'open', args: { target: 'https://example.com' } });
  const m2 = (await h.poll(g.id, PC, 20_000).promise).msgs[0];
  assert.equal(m2.tool, 'open');
  // a command that did go to nobody (Jarvis left its poll for something else): the poll it holds now gets it when it is due
  const held = h.poll(g.id, PC, 20_000);
  let got = null; held.promise.then(r => { got = r; });
  await new Promise(r => setTimeout(r, 10)); assert.equal(got, null, 'not before it is due');
  tick(40);
  const again = await held.promise;
  assert.deepEqual(again.msgs.map(m => m.id), [m2.id], 'the held poll is answered by a timer, not at the poll after it');
  // twice at most, the second after four times as long, however long Jarvis takes
  tick(40); assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, []);
  tick(120); assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs.map(m => m.id), [m2.id]);
  tick(100_000); assert.deepEqual((await h.poll(g.id, PC, 0).promise).msgs, [], 'no third time');
  assert.ok(h.reply(PC, g.id, m2.id, { ok: true, text: 'ok' })); await two;
});
