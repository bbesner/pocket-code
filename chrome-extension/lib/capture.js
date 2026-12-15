// What is on the page you send: its visible text and a picture of what you can see of it. Both are read only when
// you press a send (in the popup or on the right-click menu) with "Include what's on the page" ticked; that click is
// what gives the extension the tab (activeTab), and only that tab, for a while.
//
// The text is document.body.innerText: what the page shows. It never includes what is typed in a form field, and
// nothing here reads one. The screenshot is the visible part of the tab, shrunk until it fits what Pocket takes.
//
// The pure parts (the text cleaner that runs in the page, the screenshot ladder, the payload, the words for what did
// not go) are exported for the unit tests (test/chrome-extension.test.mjs).
import { pageOf } from './pocket.js';

export const TEXT_MAX = 200_000;   // characters; Pocket takes up to 200,000
export const SHOT_MAX = 900_000;   // characters of the data: URL; Pocket takes up to 1,400,000, this leaves room for the text
// Widest first and best first; each step is smaller. A step never makes the picture wider than the tab was.
export const SHOT_LADDER = [
  { width: 1600, quality: 0.7 },
  { width: 1600, quality: 0.5 },
  { width: 1280, quality: 0.5 },
  { width: 1024, quality: 0.4 },
];

// ---- pure ----

// Runs inside the page: chrome.scripting sends this function's source there, so it uses nothing outside itself.
// innerText is what a person sees (not hidden elements, not form field values). Runs of blank lines become one.
export function visibleText(max) {
  const raw = String(document.body?.innerText || '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return raw.length > max ? { text: raw.slice(0, max), cut: true } : { text: raw, cut: false };
}

// The size to draw a w x h picture at for a ladder step: as wide as the step allows, never wider than it was.
export function shotSize(w, h, maxWidth) {
  if (!(w > 0 && h > 0)) return null;
  const scale = Math.min(1, maxWidth / w);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

// Walk the ladder until a step's data: URL fits. encode(width, height, quality) -> data: URL. null if none fits.
export async function fitShot(w, h, encode, { ladder = SHOT_LADDER, max = SHOT_MAX } = {}) {
  for (const step of ladder) {
    const size = shotSize(w, h, step.width);
    if (!size) return null;
    const url = await encode(size.width, size.height, step.quality);
    if (typeof url === 'string' && url.length <= max) return url;
  }
  return null;
}

// The page as it goes to Pocket. include off: the title and address (and a right-clicked selection), nothing read.
// include on: with the text (textCut when the page had more) and the screenshot. missed: what was wanted and could
// not be had. A page with no text at all is not a miss: there was nothing to read.
export function pageWith(page, { include, read, shot }) {
  if (!page || !include) return { page, missed: [] };
  const out = { ...page }, missed = [];
  if (!read) missed.push('text');
  else if (read.text) { out.text = read.text; if (read.cut) out.textCut = true; }
  if (shot) out.shot = shot; else missed.push('shot');
  return { page: out, missed };
}

// What did not arrive in the end: what could not be read, the screenshot left out after Pocket said the body was
// too big (res.dropped), and anything Pocket says it did not keep (data.carried) of what was sent.
export function missedAfter(missed, sent, res) {
  if (res?.data?.existing) return []; // the open task has the page already: nothing of it was meant to go again
  const out = new Set([...(missed || []), ...(res?.dropped || [])]);
  const carried = res?.data?.carried;
  if (carried) for (const k of ['text', 'shot']) if (sent?.[k] && carried[k] === false) out.add(k);
  return ['text', 'shot'].filter(k => out.has(k));
}

// A task send whose page (or, with no page, whose sentence) already made an open task goes to that task: Pocket answers
// `existing` (Pocket Code 1.155) and makes no second one. What to say then, or that it was added.
export const taskSaid = res => (res?.data?.existing ? 'Already in your Pocket tasks' : 'Added to your Pocket tasks');

// The words for it, for the result line and the badge's title. '' when everything went.
export function missedNote(missed) {
  const m = new Set(missed || []);
  if (m.has('text') && m.has('shot')) return 'This page can\'t be read, so only its address went.';
  if (m.has('shot')) return 'It went without a screenshot.';
  if (m.has('text')) return 'It went without the page\'s text.';
  return '';
}

// ---- reading the tab (Chrome) ----

// The page's visible text, { text, cut }, or null when it cannot be read (chrome:// pages, the Web Store, the PDF
// viewer, a page that is still loading or refuses scripts).
export async function readPage(tabId) {
  try {
    const [first] = await chrome.scripting.executeScript({ target: { tabId }, func: visibleText, args: [TEXT_MAX] });
    const r = first?.result;
    return r && typeof r.text === 'string' ? { text: r.text.slice(0, TEXT_MAX), cut: Boolean(r.cut) } : null;
  } catch {
    return null;
  }
}

const toDataUrl = async blob => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type};base64,${btoa(bin)}`;
};
const fromDataUrl = url => {
  const [head, b64] = url.split(',');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: /^data:([^;,]+)/.exec(head)?.[1] || 'image/jpeg' });
};

// What you can see of the active tab in window `windowId`, as a data:image/jpeg URL that fits SHOT_MAX, or null.
// createImageBitmap and OffscreenCanvas work in the service worker and the popup alike (no FileReader, no DOM).
export async function shootTab(windowId) {
  try {
    const raw = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 70 });
    const bitmap = await createImageBitmap(fromDataUrl(raw));
    try {
      return await fitShot(bitmap.width, bitmap.height, async (width, height, quality) => {
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, 0, 0, width, height);
        return toDataUrl(await canvas.convertToBlob({ type: 'image/jpeg', quality }));
      });
    } finally {
      bitmap.close?.();
    }
  } catch {
    return null;
  }
}

// The page in `tab` as it goes to Pocket: { page, missed } (pageWith). `page` defaults to the tab's title and address;
// the right-click menu passes its own (with the selected text).
export async function capturePage(tab, { include, page = pageOf(tab) } = {}) {
  if (!page || !include || !tab) return { page, missed: [] };
  const [read, shot] = await Promise.all([readPage(tab.id), shootTab(tab.windowId)]);
  return pageWith(page, { include, read, shot });
}
