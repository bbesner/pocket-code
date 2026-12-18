#!/usr/bin/env node
// Serves the extension's pages with a stand-in for chrome.* so they can be looked at, scanned and screenshotted in an
// ordinary browser:  node chrome-extension/tools/preview/serve.mjs [port]
//   /popup.html   /options.html   add ?pocket=attention|quiet|paused|signin|unpaired|unreachable (chrome-stub.js)
//   /__gmail      the button in Gmail, on a made-up mailbox (gmail-mock.html)
// Listens on 127.0.0.1 only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ext = path.resolve(import.meta.dirname, '../..');
const stub = path.join(import.meta.dirname, 'chrome-stub.js');
const port = Number(process.argv[2]) || 47952;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__chrome-stub.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(stub));
  // 0.7.0: a stand-in for Gmail's page, with gmail.js running in it as it does there (?view=open, ?answer=…).
  if (url.pathname === '/__gmail') return res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(fs.readFileSync(path.join(import.meta.dirname, 'gmail-mock.html')));
  const file = path.join(ext, path.normalize(url.pathname === '/' ? '/popup.html' : url.pathname));
  if (!file.startsWith(ext + path.sep) || file.includes(`${path.sep}tools${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end('not found');
  let body = fs.readFileSync(file);
  if (file.endsWith('.html')) body = String(body).replace('<script type="module"', '<script src="/__chrome-stub.js"></script>\n<script type="module"');
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
}).listen(port, '127.0.0.1', () => console.log(`preview on http://127.0.0.1:${port}/popup.html`));
