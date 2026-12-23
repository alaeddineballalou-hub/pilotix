#!/usr/bin/env node
// Android smoke test (ledger P3-07), the part that uses the app: the real Pilotix app, not changed, on Android's emulator,
// against this version of the server and of the website. Never the live site: scripts/app-smoke.sh makes the emulator
// (and only it) believe that pilotix.online is this computer, and stops when that is not so.
//
// This script plays the web box in front (https://pilotix.online on port 443: the built website, /api and /socket.io
// passed to the test server on API_PORT) and drives the app's own pages through Android's WebView debugging:
//   1. the app opens, its start page finds Pilotix, the login form shows
//   2. a confirmation agent of the demo shop logs in
//   3. the page talks to the app: its plugins are there, AppUpdate says its build, PilotixPush and CallRec answer
//   4. the Confirmation list shows, an order is opened and confirmed (the server says yes, the screen says « confirmée »)
//   5. the app is closed and opened again: still logged in
// Red too when the server answered 5xx to anything the app asked. BREAK=<part of an address, e.g. /api/auth/login>: that
// API answers as if it were gone (404): the test must then be red (scripts/app-smoke.sh proves it at each run).
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:https';
import { connect } from 'node:net';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = resolve(process.env.WEB_DIR || join(ROOT, 'apps/web/dist'));
const CERTS = process.env.CERT_DIR;
const OUT = resolve(process.env.OUT_DIR || join(ROOT, '.staging/app-smoke'));
const API_PORT = Number(process.env.API_PORT || 3000);
const BUILD = Number(process.env.APP_BUILD || 0);
const BREAK = process.env.BREAK || '';
const WAIT = Number(process.env.WAIT_MS || 120_000);
const APP = 'com.pilotix.app';
// the app's plugins the page must see. The published app (scripts/app-published.sh) gives its own list in APP_PLUGINS: one
// added since is not asked of it. A question to a plugin newer than that app goes behind the same check.
const PLUGINS = (process.env.APP_PLUGINS || 'AppUpdate WaShare PilotixPush CallRec AppErrors PlayIntegrity').split(' ').filter(Boolean);
const EMAIL = 'samira@demo.pilotix.dz';
const PASS = 'demo-pilotix'; // the made-up demo shop's password (seed:demo)
const DEBUG_PORT = 9333;
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', timeout: 60_000 }).trim();

// ---------------------------------------------------------------- the web box (as deploy/Caddyfile)
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
};
/** what the app asked the server: « POST /api/auth/login 200 », without anything after « ? » */
const asked = [];
const box = createServer({ key: readFileSync(join(CERTS, 'site.key')), cert: readFileSync(join(CERTS, 'site.pem')) }, (req, res) => {
  const path = new URL(req.url, 'https://pilotix.online').pathname;
  if (path.startsWith('/api/') || path.startsWith('/socket.io/')) {
    const note = (status) => asked.push({ method: req.method, path, status });
    if (BREAK && path.includes(BREAK)) {
      note(404);
      res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"message":"broken on purpose"}');
      return;
    }
    const p = httpRequest({ host: '127.0.0.1', port: API_PORT, path: req.url, method: req.method, headers: req.headers }, (r) => {
      note(r.statusCode);
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    p.on('error', () => { note(502); res.writeHead(502).end(); });
    req.pipe(p);
    return;
  }
  let file = normalize(join(WEB, decodeURIComponent(path)));
  if (!file.startsWith(WEB + sep) || !existsSync(file) || statSync(file).isDirectory()) file = join(WEB, 'index.html');
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  createReadStream(file).pipe(res);
});
box.on('upgrade', (req, sock, head) => {
  const up = connect(API_PORT, '127.0.0.1', () => {
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    if (head?.length) up.write(head);
    sock.pipe(up).pipe(sock);
  });
  up.on('error', () => sock.destroy());
  sock.on('error', () => up.destroy());
});

// ---------------------------------------------------------------- the app's page
let ws = null;
let seq = 0;
const calls = new Map();
async function attach() {
  ws?.close();
  ws = null;
  const pid = adb('shell', 'pidof', APP).split(/\s+/)[0];
  adb('forward', `tcp:${DEBUG_PORT}`, `localabstract:webview_devtools_remote_${pid}`);
  const page = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`, { signal: AbortSignal.timeout(5000) })).json()).find((t) => t.type === 'page');
  if (!page) throw new Error('the app has no page yet');
  const s = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { s.onopen = ok; s.onerror = () => no(new Error('the page did not answer')); });
  s.onmessage = (e) => { const m = JSON.parse(e.data); calls.get(m.id)?.(m); calls.delete(m.id); };
  s.onclose = () => { if (ws === s) ws = null; };
  ws = s;
}
async function send(method, params = {}) {
  if (!ws) await attach();
  const id = ++seq;
  const m = await new Promise((ok, no) => {
    const t = setTimeout(() => { calls.delete(id); no(new Error(`${method}: no answer`)); }, 20_000);
    calls.set(id, (x) => { clearTimeout(t); ok(x); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  if (m.error) throw new Error(`${method}: ${m.error.message}`);
  return m.result;
}
/** runs a function in the page and gives its (plain) answer */
async function inPage(fn, ...args) {
  const r = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
/** asks the page again until it says yes (the page may change or reload meanwhile) */
async function until(what, fn, ...args) {
  const end = Date.now() + WAIT;
  let last = '';
  while (Date.now() < end) {
    try {
      const v = await inPage(fn, ...args);
      if (v) return v;
      last = '';
    } catch (e) {
      last = ` (${e.message})`;
      ws?.close();
      ws = null;
    }
    await sleep(500);
  }
  throw new Error(`not seen in ${WAIT / 1000} s: ${what}${last}`);
}
async function type(selector, text) {
  await inPage((s) => { const e = document.querySelector(s); e.focus(); e.select(); }, selector);
  await send('Input.insertText', { text });
}
const step = (s) => console.log(`→ ${s}`);

// the phone draws the list as cards (PhoneList.tsx), Accueil has the « À appeler » tile (same marks as scripts/phone-perf.mjs)
const CARD = '.pxp-list .pxp-card, table.qtbl tbody tr';
const HOME = 'a.kpi[href$="/confirmation"]';
const firstScreen = () => until('Accueil or the Confirmation list', (card, home) => (document.querySelector(card) ? 'list' : document.querySelector(home) ? 'home' : ''), CARD, HOME);
const openApp = () => adb('shell', 'am', 'start', '-W', '-n', `${APP}/.MainActivity`);
/**
 * The app stopped and its own data gone, its login with it (adb is root here); red when anything is left. Never
 * `pm clear`: it answers « Success » while its order to stop the app still waits in Android's queue; on a phone that has
 * just started, that order then closed the app this test had just opened, and its page was never there (P3-07c).
 */
const DATA = `find /data/user/0/${APP} /data/user_de/0/${APP} -mindepth 1`;
const asNew = () => adb('shell', `am force-stop ${APP} && while pidof ${APP} >/dev/null; do sleep 0.2; done && ${DATA} -delete >/dev/null && [ -z "$(${DATA})" ]`);

async function confirmOne() {
  for (let i = 0; i < 10; i++) {
    await until('the Confirmation list', (card) => !!document.querySelector(card), CARD);
    const ref = await inPage((card, n) => {
      const c = document.querySelectorAll(card)[n];
      if (!c) return null;
      const r = (c.innerText.match(/\b[A-Z]{2,4}\d{3,}\b/) || [''])[0];
      c.click();
      return r;
    }, CARD, i);
    if (ref === null) break;
    await until(`the order ${ref} opened`, () => !!document.querySelector('button.qd6-cta'));
    await sleep(2500); // its checks (orders.confirmCheck) answered
    // an order the card does not let confirm as it is (a stop-desk with no office…) is left for the next one
    const pressed = await inPage(() => {
      const b = document.querySelector('button.qd6-cta');
      if (!b || b.disabled || b.classList.contains('sans')) return false;
      b.click();
      return true;
    });
    if (pressed && ref) {
      const end = Date.now() + 20_000;
      while (Date.now() < end) {
        if (await inPage((r) => document.body.innerText.includes(`${r} confirmée`), ref)) return ref;
        await sleep(300);
      }
      const refused = asked.filter((a) => a.path.endsWith('/orders.setConf') && a.status >= 400);
      if (refused.length) throw new Error(`the server refused to confirm ${ref}: ${refused.map((a) => a.status).join(', ')}`);
    }
    console.log(`  ${ref || 'an order'} is not confirmable as it is: next one`);
    await inPage(() => { location.reload(); });
    await sleep(2000);
    if ((await firstScreen()) === 'home') await inPage((h) => document.querySelector(h).click(), HOME);
  }
  throw new Error('no order could be confirmed');
}

async function main() {
  await new Promise((ok, no) => box.once('error', no).listen(443, '127.0.0.1', ok));
  asNew();
  adb('shell', 'pm', 'grant', APP, 'android.permission.POST_NOTIFICATIONS');

  step('the app opens and finds Pilotix: the login form');
  openApp();
  await until('the login form of pilotix.online', () => location.origin === 'https://pilotix.online' && !!document.querySelector('#login-email'));

  step(`${EMAIL} logs in`);
  await type('#login-email', EMAIL);
  await type('#login-password', PASS);
  await inPage(() => document.querySelector('button.pxa-submit').click());
  const at = await firstScreen();

  step('the page talks to the app');
  const app = await inPage(async () => {
    const c = window.Capacitor;
    const ask = (p, m) => Promise.race([c.nativePromise(p, m, {}), new Promise((_, no) => setTimeout(() => no(new Error(`${p}.${m}: no answer`)), 10_000))]);
    return { ua: navigator.userAgent, plugins: c.PluginHeaders.map((h) => h.name), build: Number((await ask('AppUpdate', 'info')).build), push: await ask('PilotixPush', 'state'), phone: !!(await ask('CallRec', 'facts')) };
  });
  for (const p of PLUGINS) if (!app.plugins.includes(p)) throw new Error(`the page does not see the app's plugin ${p}`);
  if (!/\bPilotixApp\b/.test(app.ua)) throw new Error('the app does not say it is PilotixApp');
  if (BUILD && app.build !== BUILD) throw new Error(`AppUpdate says build ${app.build}, the app is ${BUILD}`);

  step('an order is confirmed');
  if (at === 'home') await inPage((h) => document.querySelector(h).click(), HOME);
  const ref = await confirmOne();
  if (!asked.some((a) => a.path.endsWith('/orders.setConf') && a.status < 300)) throw new Error(`${ref}: the screen says confirmed, the server was not asked`);
  console.log(`  ${ref} confirmée`);

  step('the app closed and opened again: still logged in');
  await sleep(1500);
  adb('shell', 'am', 'force-stop', APP);
  ws?.close();
  ws = null;
  const before = asked.length;
  openApp();
  await firstScreen();
  if (asked.slice(before).some((a) => a.path === '/api/auth/login')) throw new Error('the app asked for the password again');

  const bad = asked.filter((a) => a.status >= 500);
  if (bad.length) throw new Error(`the server failed: ${[...new Set(bad.map((a) => `${a.method} ${a.path} ${a.status}`))].join(', ')}`);
}

let failed = '';
try {
  await main();
} catch (e) {
  failed = e.message;
  console.error(`::error::Android smoke test: ${failed}`);
  await inPage(() => `${location.origin}${location.pathname}\n${document.body.innerText.slice(0, 1200)}`).then((t) => console.error(`the page: ${t}`), () => {});
}
const name = BREAK ? 'broken' : 'app';
try { writeFileSync(join(OUT, `${name}.png`), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 50_000_000, timeout: 60_000 })); } catch { /* the picture is only a help */ }
const list = [...new Set(asked.map((a) => `${a.method} ${a.path} ${a.status}`))].sort();
writeFileSync(join(OUT, `${name}-asked.txt`), `${list.join('\n')}\n`);
console.log(failed ? 'RED' : `OK: ${list.length} different requests of the app answered`);
process.exit(failed ? 1 : 0);
