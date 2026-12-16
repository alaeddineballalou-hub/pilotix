#!/usr/bin/env node
// Android on a small phone (ledger P4-05), on LOCAL STAGING ONLY: how long an agent waits on a low-end phone with a slow
// connection, for the three moments of the day: the app opens, the Confirmation list shows, an order is confirmed.
// Never on pilotix.online.
//
//   bash scripts/staging-local.sh --big --keep          staging with P4-01's big made-up data, server on :3100
//   (cd apps/web && MSYS_NO_PATHCONV=1 VITE_API_URL=http://pilotix.localhost:3200 VITE_BASE=/ VITE_DEMO=0 npx vite build --outDir ../../.staging/web)
//   node scripts/phone-perf.mjs                         5 runs per connection, writes .staging/phone-<time>.json, prints the table
//   bash scripts/staging-local.sh --down                afterwards
//
// The phone app (mobile/, Capacitor) is a window on the website: its start page opens https://pilotix.online and from
// then on it is the website inside Android's Chrome WebView. So the phone is measured here as that website in Chrome,
// with Chrome's own phone emulation: a small screen (360 × 640, 2×, touch, an Android Chrome user agent; without the
// app's « PilotixApp » mark: Chrome has no Android bridge, so the site would take it for an app too old to update itself
// and cover the screen with « Nouvelle app Pilotix à installer »), the processor slowed CPU times (default 6: a low-end Android phone against this PC, Lighthouse's
// figure for a slow phone is 4) and the network held to a fixed speed and delay (Chrome DevTools' own throttling). This
// script serves the built website itself at http://pilotix.localhost:3200 the way the live web box does (gzip, the
// same cache rules: files with a fingerprint kept a year, the page always asked again) and passes /api and /socket.io
// to the staging server, so the browser sees one address, as on pilotix.online.
//
// Per connection and per run, a new browser profile (empty cache, like a first open after installing the app):
//   1. « first open »     the start page → the login form ready (empty cache)
//   2. « login »          the agent's email and password sent → the first screen ready: Accueil (its « À appeler »
//                         tile) or the Confirmation list itself (where an agent of a shop with Confirmation lands)
//   3. « list »           from Accueil only: the tile pressed → the list's first order card (else left empty)
//   4. « reopen »         the app opened again (cache kept, still logged in) → the first screen ready; then 3 again
//   5. « confirm »        an order opened, « Confirmer la commande » pressed → the server's answer and « <ref>
//                         confirmée » on the screen (orders the card refuses as they are, e.g. a stop-desk with no
//                         office, and « Client risqué » customers, who get a warning first, are skipped: not timed)
// Each moment also records the bytes downloaded. The table gives the median of the runs, and the lowest and highest.
//
// Options: AGENT_FROM (1: agent number to start from; each run confirms one order of its agent), RUNS (5), CPU (6), NETS (comma list of the names below, default all), AGENT (one account for every run; default agent1…agent40@load-1.pilotix.test in turn),
// CHROME (path to Chrome or Edge; default the usual Windows / Linux places), HEADED=1 to watch it.
import { createServer, request as httpRequest } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import os from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, '.staging', 'web');
const API_HOST = '127.0.0.1';
const API_PORT = Number(process.env.API_PORT || 3100);
const PORT = 3200;
const ORIGIN = `http://pilotix.localhost:${PORT}`;
const RUNS = Number(process.env.RUNS || 5);
const CPU = Number(process.env.CPU || 6);
const AGENT = process.env.AGENT || ''; // default: a different made-up agent of load-1 each run
const PASS = 'demo-pilotix';
const HEADED = process.env.HEADED === '1';
const STEP_TIMEOUT = 180_000;

// Connections: download / upload in kbit/s, delay (round trip) in ms. « 4G faible »: Lighthouse's slow 4G. « 3G »: an
// ordinary 3G cell far from the town. « 3G lent »: Chrome DevTools' « Slow 3G » numbers (400 kbit/s, 400 ms).
const NETWORKS = {
  '4g-faible': { down: 1600, up: 750, rtt: 150 },
  '3g': { down: 780, up: 330, rtt: 300 },
  '3g-lent': { down: 400, up: 400, rtt: 400 },
};
const NETS = (process.env.NETS || Object.keys(NETWORKS).join(',')).split(',').map((s) => s.trim()).filter(Boolean);
for (const n of NETS) if (!NETWORKS[n]) { console.error(`unknown connection ${n} (${Object.keys(NETWORKS).join(', ')})`); process.exit(2); }

// Only local staging: the API it passes requests to is this PC, and the site it measures is the one it serves itself.
if (!['127.0.0.1', 'localhost'].includes(API_HOST)) { console.error('refused: not local staging'); process.exit(2); }
if (!existsSync(join(WEB, 'index.html'))) {
  console.error(`no website in ${WEB}: build it first (see the top of this file)`);
  process.exit(2);
}
// The website must talk to this box (its address written into one of its scripts) and load its files from « / »
// (Git Bash turns a bare VITE_BASE=/ into C:/Program Files/Git/: build with MSYS_NO_PATHCONV=1 there).
const built = readdirSync(join(WEB, 'assets')).filter((f) => f.endsWith('.js')).some((f) => readFileSync(join(WEB, 'assets', f), 'utf8').includes('pilotix.localhost:3200'));
if (!built || !/src="\/assets\//.test(readFileSync(join(WEB, 'index.html'), 'utf8'))) {
  console.error('the website in .staging/web was not built with VITE_API_URL=http://pilotix.localhost:3200 VITE_BASE=/ (see the top of this file)');
  process.exit(2);
}

// ---------------------------------------------------------------- the web box (as deploy/Caddyfile)
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};
const SQUEEZE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest', '.txt']);
const box = createServer((req, res) => {
  const url = new URL(req.url, ORIGIN);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) {
    const p = httpRequest({ host: API_HOST, port: API_PORT, path: req.url, method: req.method, headers: { ...req.headers, host: `${API_HOST}:${API_PORT}` } }, (r) => {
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
box.on('upgrade', (req, sock, head) => {
  const up = connect(API_PORT, API_HOST, () => {
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries({ ...req.headers, host: `${API_HOST}:${API_PORT}` }).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
    if (head?.length) up.write(head);
    sock.pipe(up).pipe(sock);
  });
  up.on('error', () => sock.destroy());
  sock.on('error', () => up.destroy());
});

// ---------------------------------------------------------------- the phone
function chromePath() {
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
const PHONE = {
  viewport: { width: 360, height: 640 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 11; Go Edition) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  locale: 'fr-FR',
  timezoneId: 'Africa/Algiers',
};

async function slowDown(page, net) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: net.rtt,
    downloadThroughput: (net.down * 1000) / 8,
    uploadThroughput: (net.up * 1000) / 8,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  let bytes = 0;
  cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength || 0; });
  return { take: () => { const b = bytes; bytes = 0; return b; } };
}

// the phone draws the Confirmation list as cards (PhoneList.tsx › .pxp-card), a computer as a table
const ROW = '.pxp-list .pxp-card, table.qtbl tbody tr';
const rows = (page) => page.locator(ROW).first();
async function timed(fn) {
  const t0 = performance.now();
  await fn();
  return Math.round(performance.now() - t0);
}

// The app's first screen for an agent: Accueil (its « À appeler » tile) or, when it comes back on it, the Confirmation
// list itself. The made-up agents of seed:load may be asked for a number at first login (staging has no WhatsApp code):
// a made-up 0699… number is typed, as a person does once.
const HOME = 'a.kpi[href$="/confirmation"]'; // Accueil's « À appeler » tile
async function ready(page, askPhone = false) {
  const wait = (l, v) => l.waitFor({ timeout: STEP_TIMEOUT }).then(() => v);
  const at = await Promise.race([
    wait(page.locator(HOME).first(), 'home'),
    wait(rows(page), 'list'),
    ...(askPhone ? [wait(page.locator('input[type="tel"]:visible').first(), 'phone')] : []),
  ]);
  if (at !== 'phone') return at;
  await page.locator('input[type="tel"]:visible').first().fill(`0699${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`);
  await page.keyboard.press('Enter');
  return ready(page);
}
// Accueil → the Confirmation list, the agent's way: the tile, no page reload. Already on the list: nothing to time.
async function toList(page, at) {
  if (at !== 'home') return null;
  return timed(async () => {
    await page.locator(HOME).first().click();
    await rows(page).waitFor({ timeout: STEP_TIMEOUT });
  });
}

let agentNo = Number(process.env.AGENT_FROM || 1) - 1; // AGENT_FROM: the first agent's number (after a run used some up)
async function oneRun(browser, netName) {
  const net = NETWORKS[netName];
  const ctx = await browser.newContext(PHONE);
  const page = await ctx.newPage();
  const meter = await slowDown(page, net);
  // each run its own made-up agent (agent1…agent40 of load-1), so every run finds orders still to call
  const agent = AGENT || `agent${(agentNo++ % 40) + 1}@load-1.pilotix.test`;
  const r = { net: netName, agent };
  const kb = (m) => Math.round(m.take() / 1024);

  // 1. first open: empty cache → login form ready
  r.firstOpen = await timed(async () => {
    await page.goto(`${ORIGIN}/`, { waitUntil: 'commit', timeout: STEP_TIMEOUT });
    await page.locator('#login-email').waitFor({ timeout: STEP_TIMEOUT });
  });
  r.firstOpenKB = kb(meter);

  // 2. login → the first screen ready (Accueil, or the Confirmation list)
  await page.fill('#login-email', agent);
  await page.fill('#login-password', PASS);
  let at = '';
  r.login = await timed(async () => {
    await page.locator('button.pxa-submit').click();
    at = await ready(page, true);
  });
  r.loginAt = at;
  r.loginKB = kb(meter);

  // 3. Accueil → Confirmation list (first time: its code and data downloaded)
  r.list = await toList(page, at);
  r.listKB = r.list === null ? null : kb(meter);

  // 4. the app opened again (cache kept, still logged in) → first screen ready, then → Confirmation list
  const page2 = await ctx.newPage();
  const meter2 = await slowDown(page2, net);
  await page.close();
  r.reopen = await timed(async () => {
    await page2.goto(`${ORIGIN}/`, { waitUntil: 'commit', timeout: STEP_TIMEOUT });
    at = await ready(page2);
  });
  r.reopenAt = at;
  r.reopenKB = kb(meter2);
  r.reopenList = await toList(page2, at);
  r.reopenListKB = r.reopenList === null ? null : kb(meter2);

  // 5. confirm the first order of the list
  r.confirm = await confirmFirst(page2);
  r.confirmKB = r.confirm === null ? null : kb(meter2);

  await ctx.close();
  return r;
}

// The agent's own way: the order's card opens it, « Confirmer la commande » is pressed; done when the server has
// answered and the screen says « <ref> confirmée ». A made-up order the app does not let confirm as it is (e.g. a
// stop-desk in a wilaya with no office: the button stays off) is left, back to the list, and the next card tried.
async function confirmFirst(page) {
  for (const tab of [null, 'En cours']) {
  if (tab) {
    // nothing confirmable in « Nouvelles »: the agent's « En cours » tab (Nouvelles › En cours › Confirmées)
    await page.getByText(tab, { exact: true }).first().click();
    if (!(await rows(page).waitFor({ timeout: 30_000 }).then(() => true, () => false))) break;
  }
  for (let i = 0; i < 8; i++) {
    const card = page.locator(ROW).nth(i);
    if (!(await card.count())) break;
    const ref = ((await card.innerText()).match(/\b[A-Z]{2,4}\d{3,}\b/) || [])[0];
    const check = page.waitForResponse((res) => /\/api\/rpc\/orders\.confirmCheck\b/.test(res.url()), { timeout: STEP_TIMEOUT }).catch(() => null);
    await card.click();
    const btn = page.locator('button.qd6-cta').first(); // « Confirmer la commande » (Detail.tsx)
    await btn.waitFor({ timeout: STEP_TIMEOUT });
    await check;
    await page.waitForTimeout(300);
    if (ref && (await btn.isEnabled()) && !(await btn.getAttribute('class'))?.includes('sans') && !(await page.getByText('Aucun bureau pour cette wilaya').count())) {
      let refused = '';
      const t = await timed(async () => {
        const answer = page.waitForResponse((res) => /\/api\/rpc\/orders\.setConf\b/.test(res.url()) && res.request().method() === 'POST', { timeout: STEP_TIMEOUT });
        // the card may refuse it on the screen (a detail missing): then no call to the server at all
        const err = page.locator('.form-err:visible, .qd6 .err:visible').first().waitFor({ timeout: STEP_TIMEOUT }).then(async () => (refused = await page.locator('.form-err:visible, .qd6 .err:visible').first().innerText()), () => {});
        // a « Client risqué » customer: the card asks first (askRisk); not an ordinary confirm, so « Ne pas confirmer »
        const risky = page.getByRole('button', { name: 'Ne pas confirmer' }).first();
        const ask = risky.waitFor({ timeout: STEP_TIMEOUT }).then(() => (refused = 'Client risqué: asks first'), () => {});
        // a possible « Doublon »: its own window to compare the orders (askDoublon), also not an ordinary confirm
        const dlg = page.locator('[role="dialog"]:visible, dialog[open]').filter({ hasText: /doublon/i }).first();
        const other = dlg.waitFor({ timeout: STEP_TIMEOUT }).then(() => (refused ||= 'Doublon: its window asks first'), () => {});
        await btn.click();
        const res = await Promise.race([answer, err, ask, other]);
        if (refused) {
          if (await risky.isVisible().catch(() => false)) await risky.click();
          else if (await dlg.isVisible().catch(() => false)) await page.keyboard.press('Escape');
          return;
        }
        if (!res.ok()) throw new Error(`confirm ${ref} answered ${res.status()} ${(await res.text()).slice(0, 200)}`);
        await page.getByText(`${ref} confirmée`).first().waitFor({ timeout: STEP_TIMEOUT });
      });
      if (!refused) return t;
      console.error(`  ${ref} not confirmable as it is (« ${refused.slice(0, 80)} »): next order`);
    }
    // back to the list (a window closed with Escape may already have brought the agent back there)
    await page.waitForTimeout(500);
    if (!(await rows(page).isVisible().catch(() => false))) await page.goBack();
    await rows(page).waitFor({ timeout: STEP_TIMEOUT });
  }
  }
  console.error('  no order of this agent could be confirmed as it is: no time for this run');
  return null;
}

const STEPS = [
  ['firstOpen', 'First open → login form (empty cache)'],
  ['login', 'Login → first screen (Accueil or the Confirmation list)'],
  ['list', 'Accueil → Confirmation list (first time)'],
  ['reopen', 'App opened again → first screen (cache kept, logged in)'],
  ['reopenList', 'Accueil → Confirmation list (again)'],
  ['confirm', 'Confirm an order → « … confirmée » shown'],
];
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };

await new Promise((ok) => box.listen(PORT, '127.0.0.1', ok));
if (process.env.SERVE === '1') {
  // only the web box, to look at the site by hand (Ctrl+C to stop)
  console.log(`serving ${ORIGIN} (open it in Chrome with --host-resolver-rules="MAP pilotix.localhost 127.0.0.1")`);
  await new Promise(() => {});
}
const browser = await chromium.launch({ executablePath: chromePath(), headless: !HEADED, args: ['--host-resolver-rules=MAP pilotix.localhost 127.0.0.1'] });
const version = browser.version();
const results = [];
try {
  for (const n of NETS) {
    for (let i = 1; i <= RUNS; i++) {
      const r = await oneRun(browser, n).catch(async (e) => {
        // what the phone showed when it stopped: a picture and the page's address, in .staging (not in git)
        for (const c of browser.contexts()) for (const p of c.pages()) {
          await p.screenshot({ path: join(ROOT, '.staging', 'phone-fail.png') }).catch(() => {});
          console.error(`stopped on ${p.url()}: ${(await p.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400)}`);
        }
        throw e;
      });
      console.log(`${n} run ${i}: ` + STEPS.filter(([k]) => r[k] !== null).map(([k, label]) => `${label.split(' (')[0]} ${r[k]} ms (${r[`${k}KB`]} KB)`).join(' · ') + ` · ${r.agent}, first screen ${r.loginAt}, reopened on ${r.reopenAt}`);
      results.push(r);
    }
  }
} finally {
  await browser.close();
  box.close();
}

const lines = [];
lines.push(`| Moment | ${NETS.map((n) => `${n} (${NETWORKS[n].down}/${NETWORKS[n].up} kbit/s, ${NETWORKS[n].rtt} ms)`).join(' | ')} |`);
lines.push(`|---|${NETS.map(() => '---').join('|')}|`);
for (const [k, label] of STEPS) {
  lines.push(`| ${label} | ${NETS.map((n) => {
    const mine = results.filter((r) => r.net === n && r[k] !== null);
    if (!mine.length) return k === 'confirm' ? '— (no order confirmable)' : '— (first screen was the list)';
    const v = mine.map((r) => r[k]);
    const kb = med(mine.map((r) => r[`${k}KB`]));
    return `**${(med(v) / 1000).toFixed(1)} s** (${(Math.min(...v) / 1000).toFixed(1)}–${(Math.max(...v) / 1000).toFixed(1)}) · ${kb} KB`;
  }).join(' | ')} |`);
}
console.log(`\nChrome ${version}, CPU ×${CPU} slower, ${RUNS} runs each: median (lowest–highest) · KB downloaded (median); a run that came back straight on the list has no « Accueil → list » time\n`);
console.log(lines.join('\n'));
mkdirSync(join(ROOT, '.staging'), { recursive: true });
const out = join(ROOT, '.staging', `phone-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), chrome: version, cpu: CPU, runs: RUNS, networks: Object.fromEntries(NETS.map((n) => [n, NETWORKS[n]])), pc: `${os.cpus()[0]?.model} · ${os.cpus().length} threads · ${Math.round(os.totalmem() / 2 ** 30)} GB`, results }, null, 2));
console.log(`\nraw results: ${out}`);
