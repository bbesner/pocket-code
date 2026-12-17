// 1.164.1: a conversation opens without waiting for the sign-in check, and its last view shows meanwhile.
import assert from 'node:assert/strict';

export async function runOpenFastRegressions({ browser, base, rows }) {
  const page = await browser.newPage(), [a, b] = rows.slice(0, 2).map(r => r.id);
  try {
    await page.setViewport({ width: 1440, height: 900 });
    const opened = id => page.waitForFunction(id => chatId === id && document.querySelector('#msgs')?.childElementCount && !document.querySelector('#msgs').inert && document.querySelector('#box'), {}, id);
    const go = id => page.evaluate(id => { location.hash = '#/chat/' + id; }, id);
    await page.goto(base + '/#/chat/' + a); await opened(a); await go(b); await opened(b);
    // Hold back the answers the app waits for: one gate for the check, one for the conversation.
    await page.evaluate(() => {
      window.__gate = {}; window.__asked = []; const real = window.fetch;
      const wait = k => new Promise(r => { window.__gate[k] = r; });
      const held = { me: wait('me'), chat: wait('chat') };
      window.fetch = async (u, o) => {
        const p = String(u), k = p.endsWith('/api/me') ? 'me' : /\/api\/session\/[^/?]+$/.test(p) ? 'chat' : null;
        if (k) { window.__asked.push(k); await held[k]; }
        return real(u, o);
      };
      window.__restore = () => { window.fetch = real; };
    });
    await go(a);
    await page.waitForFunction(id => chatId === id && document.querySelector('#msgs')?.childElementCount, { timeout: 3000 }, a);
    const held = await page.evaluate(() => ({ asked: [...window.__asked].sort(), inert: document.querySelector('#msgs').inert, busy: document.querySelector('#msgs').getAttribute('aria-busy'), text: document.querySelector('#msgs').textContent.length }));
    assert.deepEqual(held.asked, ['chat', 'me'], 'asked for at once and once each');
    assert.equal(held.inert, true, 'the last view cannot be pressed'); assert.equal(held.busy, 'true'); assert.ok(held.text > 0);
    await page.evaluate(() => window.__gate.chat()); await opened(a);            // the check is still held
    assert.equal(await page.evaluate(() => document.querySelector('#msgs').getAttribute('aria-busy')), null);
    await page.evaluate(() => window.__gate.me()); await page.evaluate(() => besideCheck); await opened(a);
    await page.evaluate(() => window.__restore());
    // The answer wins over the last view: what was only in the picture is gone once it is here.
    await page.evaluate(() => document.querySelector('#msgs').insertAdjacentHTML('beforeend', '<p id="only-in-picture">x</p>'));
    await go(b); await opened(b); await go(a); await opened(a);
    assert.equal(await page.$('#only-in-picture'), null);
    // Offline: the retry view, and Retry opens the same conversation.
    await page.evaluate(() => { const real = window.fetch; window.fetch = () => Promise.reject(new TypeError('Failed to fetch')); window.__restore = () => { window.fetch = real; }; });
    await go(b); await page.waitForSelector('[data-offline] #retry-route');
    assert.ok((await page.evaluate(() => location.hash)).endsWith(b));
    await page.evaluate(() => window.__restore()); await page.click('#retry-route'); await opened(b);
    // Signed out: nothing of a conversation stays in the page's memory.
    assert.equal(await page.evaluate(() => { const had = keptViews.size; renderLogin(); return had > 0 && keptViews.size === 0; }), true);
    console.log('Opening a conversation (1.164.1): asked for at once, the last view inert until the answer, offline retry, cleared at sign-in');
  } finally { await page.close(); }
}
