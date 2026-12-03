// Tiny element builder shared by the pages: el('a', { class: 'x', onclick: fn }, child, ...).
export function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false && kid !== '') node.append(kid);
  return node;
}

// Pocket's drawn icons (1.8px stroke, round caps), the few the popup uses.
const PATHS = {
  chevron: ['M9 6l6 6-6 6'],
  pause: ['M9 5v14', 'M15 5v14'],
  down: ['M6 9l6 6 6-6'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  out: ['M14 5h5v5', 'M19 5l-8 8', 'M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4'],
  // What a conversation can be given control of: one tab, every window (a plain pair of browser windows, not a
  // browser's own mark), an agent browser.
  tab: ['M5 4.5h14A2.5 2.5 0 0 1 21.5 7v10a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 17V7A2.5 2.5 0 0 1 5 4.5z', 'M21.5 9.5h-9v-5'],
  windows: ['M4.7 8.5h10.6a2.2 2.2 0 0 1 2.2 2.2v7.1a2.2 2.2 0 0 1-2.2 2.2H4.7a2.2 2.2 0 0 1-2.2-2.2v-7.1a2.2 2.2 0 0 1 2.2-2.2z', 'M2.5 12.5h15',
    'M6.5 8.5V6.2A2.2 2.2 0 0 1 8.7 4h10.6a2.2 2.2 0 0 1 2.2 2.2v7.1a2.2 2.2 0 0 1-2.2 2.2h-1.8'],
  agent: ['M12 8V4.5H8.5', 'M6.5 8h11a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-7A2.5 2.5 0 0 1 6.5 8z', 'M2 14h2', 'M20 14h2', 'M9 13v2.2', 'M15 13v2.2'],
};
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'i' + (name === 'chevron' ? ' go' : ''));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of PATHS[name] || []) { const p = document.createElementNS(ns, 'path'); p.setAttribute('d', d); svg.append(p); }
  return svg;
}
