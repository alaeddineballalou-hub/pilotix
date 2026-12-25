// The website of local staging in a real browser: the built web app served at http://pilotix.localhost:3200 the way the
// live web box does (deploy/Caddyfile), /api and /socket.io passed to the staging server, and where Chrome is. Used by
// scripts/phone-perf.mjs (P4-05) and scripts/browser-journeys.mjs (R-09). LOCAL ONLY: it listens on this PC alone.
//
// The website is built for it first:
//   (cd apps/web && MSYS_NO_PATHCONV=1 VITE_API_URL=http://pilotix.localhost:3200 VITE_BASE=/ VITE_DEMO=0 npx vite build --outDir ../../.staging/web)
import { createServer, request as httpRequest } from 'node:http';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';
import { createGzip } from 'node:zlib';

export const PORT = 3200;
export const ORIGIN = `http://pilotix.localhost:${PORT}`;

/** Stops the script when `web` is not a website built for this box. */
export function checkBuild(WEB) {
  if (!existsSync(join(WEB, 'index.html'))) {
    console.error(`no website in ${WEB}: build it first (see the top of scripts/webbox.mjs)`);
    process.exit(2);
  }
  // The website must talk to this box (its address written into one of its scripts) and load its files from « / »
  // (Git Bash turns a bare VITE_BASE=/ into C:/Program Files/Git/: build with MSYS_NO_PATHCONV=1 there).
  const built = readdirSync(join(WEB, 'assets')).filter((f) => f.endsWith('.js')).some((f) => readFileSync(join(WEB, 'assets', f), 'utf8').includes('pilotix.localhost:3200'));
  if (!built || !/src="\/assets\//.test(readFileSync(join(WEB, 'index.html'), 'utf8'))) {
    console.error('the website in .staging/web was not built with VITE_API_URL=http://pilotix.localhost:3200 VITE_BASE=/ (see the top of scripts/webbox.mjs)');
    process.exit(2);
  }
}

// ---------------------------------------------------------------- the web box (as deploy/Caddyfile)
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};
const SQUEEZE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest', '.txt']);
export function openWebBox({ web: WEB, apiHost: API_HOST = '127.0.0.1', apiPort: API_PORT, squeezeApi = false }) {
  const box = createServer((req, res) => {
    const url = new URL(req.url, ORIGIN);
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) {
      const p = httpRequest({ host: API_HOST, port: API_PORT, path: req.url, method: req.method, headers: { ...req.headers, host: `${API_HOST}:${API_PORT}` } }, (r) => {
        // squeezeApi: the answers compressed too, as the live web box does (off by default: the older measures ran without)
        if (squeezeApi && /json/.test(r.headers['content-type'] || '') && !r.headers['content-encoding'] && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
          const { 'content-length': _size, ...headers } = r.headers;
          res.writeHead(r.statusCode, { ...headers, 'content-encoding': 'gzip' });
          r.pipe(createGzip()).pipe(res);
          return;
        }
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      p.on('error', () => { res.writeHead(502); res.end(); });
      req.pipe(p);
      return;
    }
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end(); return; }
    let file = normalize(join(WEB, path));
    if (!file.startsWith(WEB + sep) && file !== WEB) { res.writeHead(404); res.end(); return; }
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(WEB, 'index.html');
    const ext = extname(file);
    const versioned = /\/assets\/.+-[A-Za-z0-9_-]{10}\.[a-z0-9.]+$/.test(file.split(sep).join('/'));
    const headers = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : 'no-cache' };
    const gz = SQUEEZE.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (gz) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    const s = createReadStream(file);
    (gz ? s.pipe(createGzip()) : s).pipe(res);
  });
  // live updates (Socket.IO) open a websocket: pass it through untouched
  const live = new Set();
  box.on('upgrade', (req, sock, head) => {
    live.add(sock);
    sock.on('close', () => { live.delete(sock); up.destroy(); });
    const up = connect(API_PORT, API_HOST, () => {
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries({ ...req.headers, host: `${API_HOST}:${API_PORT}` }).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      if (head?.length) up.write(head);
      sock.pipe(up).pipe(sock);
    });
    up.on('error', () => sock.destroy());
    sock.on('error', () => up.destroy());
  });
  /** closes the box and what still hangs on it, the websockets too (server.close() waits for them forever) */
  box.stop = () => { for (const s of live) s.destroy(); box.closeAllConnections(); box.close(); };
  return new Promise((ok, ko) => box.once('error', ko).listen(PORT, '127.0.0.1', () => ok(box)));
}

/** Chrome (or Edge) of this computer; CHROME gives another path. */
export function chromePath() {
  if (process.env.CHROME) return process.env.CHROME;
  const c = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ];
  const f = c.find((p) => existsSync(p));
  if (!f) { console.error('no Chrome or Edge found: give its path in CHROME'); process.exit(2); }
  return f;
}
