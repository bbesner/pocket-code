/* Runs in <head>, before CSS and the app, including on login and in split panes.
   Keep this external: Pocket's CSP deliberately disallows inline scripts. */
(() => {
  'use strict';
  const root = document.documentElement;
  const modes = ['system', 'light', 'dark'];
  const accents = ['clay', 'blue', 'purple', 'custom'];
  const LEVEL_MAX = 5, CUSTOM_DEFAULT = '#35A99B';
  const media = matchMedia('(prefers-color-scheme: dark)');
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* This window still works without storage. */ } };

  /* ---------- highlight colour shades (1.182) ----------
     A highlight colour is four shades per colour mode: the accent itself (--clay: buttons, links, anything selected),
     the tint behind your own messages and selected chips (--clay-deep), the text on that tint (--bubble-text) and the
     text on an accent button (--on-accent, the mode's own). The three presets are hand-tuned in app.css; this table
     repeats them so Brightness can start from the same shades (test/theme.test.mjs keeps the two in step).
     A custom colour and every Brightness step are worked out here in OKLCH, then held to the contrast the presets
     keep: accent on the page, its surfaces and the tint at 4.5:1 or better, text on the tint at 7:1 or better. */
  const PAPER = {
    dark: { bg: '#131110', surface: '#1D1A18', raised: '#272322', text: '#EDE7E0', on: '#1A0F09' },
    light: { bg: '#FAF8F5', surface: '#F2EEE8', raised: '#E8E2DA', text: '#28221E', on: '#FFFFFF' },
  };
  const PRESETS = {
    clay: { dark: ['#D97757', '#3A241C', '#F3E5DD'], light: ['#9B3F23', '#F4E3DA', '#38281F'] },
    blue: { dark: ['#709FF8', '#15254A', '#F3E5DD'], light: ['#245CC0', '#DFE9FC', '#1D3155'] },
    purple: { dark: ['#BEABFF', '#2B203F', '#F3E5DD'], light: ['#6740AC', '#EBE2F7', '#37244F'] },
  };
  const AA = 4.5, AAA = 7;
  const cleanHex = value => { const m = /^#?([0-9a-f]{6})$/i.exec(String(value || '').trim()); return m ? '#' + m[1].toUpperCase() : null; };
  const clampLevel = value => { const n = Math.round(Number(value)); return Number.isFinite(n) ? Math.max(-LEVEL_MAX, Math.min(LEVEL_MAX, n)) : 0; };
  const toLinear = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const toGamma = c => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  const rgbOf = hex => [1, 3, 5].map(i => toLinear(parseInt(hex.slice(i, i + 2), 16)));
  const luminance = hex => { const [r, g, b] = rgbOf(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const toOklch = hex => {
    const [r, g, b] = rgbOf(hex);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return { L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, C: Math.hypot(A, B), h: Math.atan2(B, A) };
  };
  const linearOf = (L, C, h) => {
    const A = C * Math.cos(h), B = C * Math.sin(h);
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  };
  // The nearest colour a screen can show: keep the lightness and hue, give up chroma until it fits.
  const toHex = (L, C, h) => {
    L = Math.max(0, Math.min(1, L));
    const fits = c => linearOf(L, c, h).every(v => v >= -0.0005 && v <= 1.0005);
    let c = Math.max(0, C);
    if (!fits(c)) { let lo = 0, hi = c; for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; } c = lo; }
    return '#' + linearOf(L, c, h).map(v => toGamma(Math.max(0, Math.min(1, v))).toString(16).padStart(2, '0')).join('').toUpperCase();
  };
  // The lightness nearest `want`, between `from` and `to`, at which ok(hex) holds; ok is true at `to`.
  const settle = (want, from, to, C, h, ok) => {
    const start = Math.max(Math.min(from, to), Math.min(Math.max(from, to), want));
    if (ok(toHex(start, C, h))) return start;
    let bad = start, good = to;
    for (let i = 0; i < 18; i++) { const mid = (bad + good) / 2; if (ok(toHex(mid, C, h))) good = mid; else bad = mid; }
    return good;
  };
  function shades(mode, key, custom, level) {
    const dark = mode !== 'light', paper = PAPER[dark ? 'dark' : 'light'], preset = PRESETS[key]?.[dark ? 'dark' : 'light'];
    const t = clampLevel(level) / LEVEL_MAX;
    if (preset && !t) return { clay: preset[0], deep: preset[1], bubble: preset[2], on: paper.on };
    const pick = toOklch(preset ? preset[0] : cleanHex(custom) || CUSTOM_DEFAULT);
    // The accent: readable as text on the page and its surfaces, and under the mode's button text.
    const accentOk = hex => [paper.bg, paper.surface, paper.raised, paper.on].every(other => contrast(hex, other) >= AA);
    const edge = dark ? 0.85 : 0.3, safe = dark ? 1 : 0; // Brightness stops at `edge`; `safe` is where contrast always holds
    const limit = settle(dark ? 0 : 1, dark ? 0 : 1, safe, pick.C, pick.h, accentOk); // the nearest readable lightness to the page
    // Brightness in the middle is the colour as picked (a preset: as tuned), moved only as far as reading needs. On light
    // paper a custom colour also keeps a small margin from the limit, and turning Brightness up stops there, so the
    // tint has room to grow stronger. Up also adds colour, down takes some away: on dark paper the accent has little
    // room to get darker and on light paper little room to get lighter, so the colour carries the change there.
    const margin = dark ? limit : Math.max(edge, limit - 0.03);
    const rest = dark ? Math.max(limit, Math.min(edge, pick.L)) : Math.min(preset ? limit : margin, Math.max(edge, pick.L));
    const up = dark ? edge : Math.max(margin, rest), down = dark ? limit : edge;
    const accentL = t >= 0 ? rest + t * (up - rest) : rest + t * (rest - down);
    const accentC = pick.C * (1 + (t >= 0 ? 0.3 : 0.35) * t);
    const clay = toHex(settle(accentL, accentL, safe, accentC, pick.h, accentOk), accentC, pick.h);
    // The tint behind your own messages: a preset starts from its own, a custom colour from the same recipe.
    const base = preset ? toOklch(preset[1]) : { L: dark ? 0.28 : 0.928, C: dark ? Math.min(0.075, pick.C * 0.5) : Math.min(0.03, pick.C * 0.22), h: pick.h };
    const deepC = base.C * (dark ? (t >= 0 ? 1 + 1.3 * t : 1 + 0.6 * t) : (t >= 0 ? 1 + 2.4 * t : 1 + 0.7 * t));
    const deepL = dark ? base.L + (t >= 0 ? 0.1 : 0.05) * t : base.L - (t >= 0 ? 0.036 : 0.02) * t;
    const deepOk = hex => contrast(clay, hex) >= AA && contrast(paper.text, hex) >= AAA;
    const deep = toHex(settle(deepL, deepL, dark ? 0 : 1, deepC, base.h, deepOk), deepC, base.h);
    // Text on the tint: the preset's own while it still reads, else pushed toward white or black until it does.
    const ink = preset ? toOklch(preset[2]) : { L: dark ? 0.931 : 0.3, C: dark ? 0.019 : Math.min(0.07, pick.C * 0.45), h: pick.h };
    const bubble = toHex(settle(ink.L, ink.L, dark ? 1 : 0, ink.C, ink.h, hex => contrast(hex, deep) >= AAA), ink.C, ink.h);
    return { clay, deep, bubble, on: paper.on };
  }

  const initialMode = () => {
    const saved = read('pc-theme', null);
    if (modes.includes(saved)) return saved;
    // A browser used before appearance modes keeps its dark workbench. New browsers
    // follow the system. Persist once, before the app creates any other pc-* keys.
    let existing = false;
    try { existing = localStorage.getItem('pc-theme') === null && Object.keys(localStorage).some(key => key.startsWith('pc-') && key !== 'pc-theme'); } catch { }
    return existing ? 'dark' : 'system';
  };
  let preference = initialMode();
  let accent, custom, level;
  const readAccent = () => {
    accent = read('pc-accent', 'clay'); if (!accents.includes(accent)) accent = 'clay';
    custom = cleanHex(read('pc-accent-custom', null)) || CUSTOM_DEFAULT;
    level = clampLevel(read('pc-accent-level', 0));
  };
  readAccent();
  write('pc-theme', preference);
  const VARS = { clay: '--clay', deep: '--clay-deep', bubble: '--bubble-text', on: '--on-accent' };
  const apply = () => {
    const resolved = preference === 'system' ? (media.matches ? 'dark' : 'light') : preference;
    root.dataset.theme = resolved;
    root.dataset.accent = accent;
    // A preset at the middle Brightness is app.css alone, as before 1.182. Anything else sets the four shades here.
    const own = accent === 'custom' || level ? shades(resolved, accent, custom, level) : null;
    for (const [name, prop] of Object.entries(VARS)) { if (own) root.style.setProperty(prop, own[name]); else root.style.removeProperty(prop); }
    root.style.setProperty('--accent-custom', shades(resolved, 'custom', custom, 0).clay); // the Custom swatch in Settings
    // Matches --bg in app.css; set before the stylesheet loads to avoid chrome flicker.
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#131110' : '#FAF8F5');
    window.dispatchEvent(new Event('pocket-appearance-change'));
  };
  window.PocketTheme = Object.freeze({
    get preference() { return preference; },
    get resolved() { return root.dataset.theme; },
    get accent() { return accent; },
    get custom() { return custom; },
    get level() { return level; },
    levelMax: LEVEL_MAX,
    shades,
    setPreference(value) { if (modes.includes(value)) { preference = value; write('pc-theme', value); apply(); } },
    setAccent(value) { if (accents.includes(value)) { accent = value; write('pc-accent', value); apply(); } },
    setCustom(value) { const hex = cleanHex(value); if (hex) { custom = hex; accent = 'custom'; write('pc-accent-custom', hex); write('pc-accent', 'custom'); apply(); } },
    setLevel(value) { level = clampLevel(value); write('pc-accent-level', level); apply(); },
  });
  media.addEventListener('change', () => { if (preference === 'system') apply(); });
  // localStorage events reach other same-origin tabs, windows and pane iframes.
  // Apply in place: never rebuild a view or disturb its draft, scroll or stream.
  window.addEventListener('storage', event => {
    if (event.storageArea !== localStorage || (event.key !== null && !['pc-theme', 'pc-accent', 'pc-accent-custom', 'pc-accent-level'].includes(event.key))) return;
    const mode = read('pc-theme', 'system');
    preference = modes.includes(mode) ? mode : 'system';
    readAccent();
    apply();
  });
  window.addEventListener('pageshow', () => apply());
  apply();
})();
