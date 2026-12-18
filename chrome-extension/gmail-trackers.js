// Pocket for Chrome 0.9.0: Block email trackers. What counts as a tracker, with no page and no chrome.* in it, so it
// can be tested on its own. Chrome runs this in Gmail just before gmail-block.js, which is the only thing that uses it.
//
// Gmail does not load an email's pictures from the sender. It loads them from Google's own image proxy, at an address
// that carries the sender's address after a "#":
//   https://ci3.googleusercontent.com/meips/<Google's token>#https://sender.example/picture.png
// A tracker is a picture whose only job is to tell the sender the email was opened: Google asks the sender for it when
// the email is first shown. The extension's worker stops Chrome asking for any proxied picture in a Gmail tab until
// gmail-block.js has looked at it (lib/gmail.js, blockRules); what is here decides which ones stay stopped:
//   - a picture from a known open tracker (the list below),
//   - a picture the email itself sizes at nothing or about a pixel, or makes invisible.
// Everything else is let through. Links are not looked at and never changed.
(() => {
  'use strict';

  // Google's proxy address for one of an email's pictures, or null for anything else (an avatar, an attachment's
  // preview, a picture of Gmail's own). The same two shapes as the worker's rules: one must never stop what the
  // other does not see.
  function proxied(href) {
    let u;
    try { u = new URL(String(href || '')); } catch { return null; }
    if (u.protocol !== 'https:' || !/\.googleusercontent\.com$/i.test(u.hostname)) return null;
    const carries = /^#https?:/i.test(u.hash);
    const mail = /^ci\d+\.googleusercontent\.com$/i.test(u.hostname) && /^\/(meips|proxy)\//i.test(u.pathname);
    if (!carries && !mail) return null;
    let original = '', host = '', path = '', query = '';
    if (carries) {
      original = u.hash.slice(1);
      try { const o = new URL(original); host = o.hostname.toLowerCase().replace(/^www\./, ''); path = o.pathname; query = o.search; } catch { }
    }
    return { url: u.href, original, host, path, query };
  }

  // Known open trackers: [name, host or '' for any host, what the path starts with or matches]. A host matches itself
  // and anything under it. Kept to addresses that are only ever a tracker: a mail service's ordinary picture hosts are
  // not here, or its emails would lose their pictures.
  const KNOWN = [
    ['Mailchimp', 'list-manage.com', /^\/track\/open\.php/i],
    ['Mandrill', 'mandrillapp.com', /^\/track\/open\.php/i],
    ['SendGrid', '', /^\/wf\/open\b/i],
    ['HubSpot', 'hubspot.com', /^\/__ptq\.gif/i],
    ['HubSpot', '', /^\/e[123]t\/(C?to|Bto|o)\//],
    ['Mailgun', '', /^\/o\/eJ[\w-]{20,}/],
    ['Amazon SES', 'awstrack.me', null],
    ['Salesforce', '', /^\/open\.aspx$/i],
    ['Salesforce Pardot', '', /^\/r\/[\w-]+\/[\w-]+\/[\w-]+\/open\/1$/i],
    ['Marketo', '', /^\/trk$/i, /[?&]t=1(&|$)/],
    ['Eloqua', '', /^\/e\/FooterImages\/FooterImage1/i],
    ['Klaviyo', 'klclick.com', /^\/o\//i],
    ['Klaviyo', 'klclick1.com', /^\/o\//i],
    ['Klaviyo', 'klclick2.com', /^\/o\//i],
    ['Klaviyo', 'klclick3.com', /^\/o\//i],
    ['Constant Contact', 'rs6.net', /^\/on\.jsp/i],
    ['Campaign Monitor', '', /^\/t\/[\w-]+-o-[\w-]+\/o\.gif/i],
    ['Brevo', '', /^\/tr\/op\//i],
    ['ActiveCampaign', '', /^\/lt\.php$/i, /[?&]l=open(&|$)/i],
    ['Customer.io', '', /^\/e\/o\/eyJ/],
    ['Postmark', 'pstmrk.it', /^\/open\b/i],
    ['SparkPost', 'sparkpostmail.com', /^\/q\//i],
    ['Intercom', 'intercom.io', /^\/o$/i],
    ['Intercom', 'intercom-mail.com', /^\/(via\/)?o$/i],
    ['Front', 'frontapp.com', /\/seen\//i],
    ['Mailtrack', 'mailtrack.io', null],
    ['Mailtrack', 'mltrk.io', null],
    ['cloudHQ', '', /^\/mail_track\//i],
    ['Yesware', 'yesware.com', /^\/t\//i],
    ['Streak', 'mailfoogae.appspot.com', null],
    ['Mixmax', 'mixmax.com', /^\/api\/track\//i],
    ['Superhuman', 'r.superhuman.com', null],
    ['Bananatag', 'bl-1.com', null],
    ['GetNotify', 'email81.com', null],
    ['ContactMonkey', 'contactmonkey.com', /^\/api\/v1\/tracker/i],
    ['Cirrus Insight', 'tracking.cirrusinsight.com', null],
    ['Mailbutler', 'mailbutler.io', /^\/tracking\//i],
    ['Polymail', 'polymail.io', /^\/v2\/z\//i],
    ['Newton', 'tr.cloudmagic.com', null],
    ['Mailspring', 'getmailspring.com', /^\/open\//i],
    ['Saleshandy', 'saleshandy.com', /countopened/i],
    ['lemlist', '', /^\/api\/track\/open\//i],
    ['LinkedIn', 'linkedin.com', /^\/emimp\//i],
    ['Facebook', 'facebook.com', /^\/email_open_log_pic\.php/i],
    ['X', 'twitter.com', /^\/scribe\/ibis/i],
    ['Microsoft', 'mucp.api.account.microsoft.com', /^\/m\/v2\/v$/i],
    ['Zendesk Sell', 'futuresimple.com', /^\/api\/v1\/sprite\.png/i],
    ['Close', 'close.com', /^\/email_opened\//i],
    ['Freshworks', '', /^\/track\/v2\/open\b/i],
    ['Zoho', '', /^\/(crm\/)?EmailTrack(ing)?\b/],
    ['Litmus', 'emltrk.com', null],
    ['Email on Acid', 'eoapxl.com', null],
    ['Return Path', 'returnpath.net', /^\/pixel\.gif/i],
    ['Movable Ink', 'movable-ink-6710.com', /^\/p\/rp\//i],
  ];
  const under = (host, of) => host === of || host.endsWith('.' + of);
  // The name of the known tracker a picture's own address belongs to, or ''.
  function trackerOf(p) {
    if (!p || !p.host) return '';
    for (const [name, host, path, query] of KNOWN) {
      if (host && !under(p.host, host)) continue;
      if (path && !path.test(p.path)) continue;
      if (query && !query.test(p.query)) continue;
      return name;
    }
    return '';
  }

  // A size an email wrote on a picture ("1", "1px", "0"), in pixels, or null when it gave none (or a share: "100%").
  function px(v) {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(px)?\s*$/i.exec(String(v ?? ''));
    return m ? Number(m[1]) : null;
  }
  // Nothing to see at the size the email gave it: nothing at all, about a pixel both ways, or a pixel one way and no
  // other size given. (A line one pixel high and 600 wide is drawn, and is not this.)
  function tiny(w, h) {
    if (w === null && h === null) return false;
    if (w === 0 || h === 0) return true;
    if (w !== null && h !== null) return w <= 3 && h <= 3;
    return (w ?? h) <= 1;
  }
  // An old layout trick, not a tracker: one shared see-through picture ("spacer.gif") used to push things apart. It says
  // nothing about who opened the email when its address is the same for everyone: no "?" and no long code in it.
  function spacerLike(p) {
    if (!p || !p.host || p.query) return false;
    if (p.path.length > 90 || /[\w-]{24,}/.test(p.path)) return false;
    return /(^|[\/_.-])(spacer|blank|clear|transparent|trans|shim|dot|pixel|1x1|empty|space|s)\.(gif|png)$/i.test(p.path);
  }

  // What to do with one of an email's pictures. `p` is proxied()'s answer; `w` and `h` the sizes the email wrote on it
  // (px(), null when it wrote none); `unseen` true when the email's own style on it makes it invisible.
  //   { block: false }                                  let it load
  //   { block: true, kind: 'tracker', name }            a known open tracker
  //   { block: true, kind: 'tiny' | 'unseen', name }    nothing to see: name is where it is from
  //   { block: true, kind: 'spacer' }                   stopped, and not counted as a tracker
  function judge(p, { w = null, h = null, unseen = false } = {}) {
    if (!p) return { block: false };
    const name = trackerOf(p);
    if (name) return { block: true, kind: 'tracker', name };
    const small = tiny(w, h);
    if (small && spacerLike(p)) return { block: true, kind: 'spacer' };
    if (small) return { block: true, kind: 'tiny', name: p.host };
    if (unseen) return { block: true, kind: 'unseen', name: p.host };
    return { block: false };
  }

  // Every address inside url(...) in a piece of CSS (an element's style, or an email's style sheet).
  function cssUrls(text) {
    const out = [], re = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)'"\s][^)]*?))\s*\)/gi;
    for (let m; (m = re.exec(String(text || ''))) && out.length < 200;) {
      const v = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\\(.)/g, '$1').trim();
      if (v) out.push(v);
    }
    return out;
  }
  // Every address in a picture's srcset.
  function srcsetUrls(text) {
    return String(text || '').split(/,\s+|,(?=https?:)/i).map(s => s.trim().split(/\s+/)[0]).filter(Boolean).slice(0, 20);
  }

  // What the note in Gmail says: its few words, and one line for each kind of thing that was stopped.
  // `held` is [{ kind, name }], one for each stopped picture that counts.
  function wordsFor(held) {
    const n = held.length, by = new Map();
    for (const h of held) {
      const key = h.kind === 'tracker' ? `${h.name} open tracker` : h.kind === 'tiny' ? `Hidden one-pixel picture from ${h.name || 'the sender'}` : `Invisible picture from ${h.name || 'the sender'}`;
      by.set(key, (by.get(key) || 0) + 1);
    }
    const lines = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([text, count]) => (count > 1 ? `${text} (${count})` : text));
    return { count: n, short: n === 1 ? '1 tracker blocked' : `${n} trackers blocked`, lines };
  }

  globalThis.pocketTrackers = Object.freeze({ proxied, trackerOf, px, tiny, spacerLike, judge, cssUrls, srcsetUrls, wordsFor, KNOWN: KNOWN.length });
})();
