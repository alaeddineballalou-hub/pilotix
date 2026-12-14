// The website's own server (deploy/Caddyfile), for real: a file that is there is sent as itself, a file that is not
// there answers « 404 » kept by nobody, and only the app's pages get the app's page (index.html), checked again each time.
// Why (30 Nov 2026): a missing file used to get the app's page with « 200, keep it a year »; Cloudflare kept that page
// under two Dépôt file names, and Dépôt stopped opening for everyone, even after a reload.
//
//   node scripts/caddy-test.mjs --make /tmp/caddytest     a made-up website (/tmp/caddytest/srv) and the real Caddyfile
//                                                          for it (/tmp/caddytest/Caddyfile, at http://localhost:8080)
//   caddy run --config /tmp/caddytest/Caddyfile           (in CI: the caddy:2-alpine image, srv mounted on /srv)
//   BASE=http://localhost:8080 node scripts/caddy-test.mjs
// The test copy changes only the site's name line (plain HTTP on port 8080: no certificate to get) and, with
// --root <folder>, where the website's files are; every rule of the website (the « platform » part) is the real one.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGE = '<!-- caddy-test: the app page -->';
const FILES = {
  'index.html': `<!doctype html><html><head><script type="module" src="/assets/index-Tst0000001.js"></script><link rel="stylesheet" href="/assets/index-Tst0000002.css"></head><body><div id="root"></div>${PAGE}</body></html>`,
  'assets/index-Tst0000001.js': 'export const app = 1;\n',
  'assets/index-Tst0000002.css': 'body { color: #1b2a47; }\n',
  'assets/Depot-Tst0000003.js': 'export const Depot = 1;\n',
  'assets/rubik-Tst0000004.woff2': 'wOF2-made-up-font',
  'favicon.ico': 'made-up-icon',
  'manifest.webmanifest': '{"name":"Pilotix"}\n',
  'sw.js': 'self.addEventListener("fetch", () => {});\n',
  'robots.txt': 'User-agent: *\nAllow: /\n',
  'mentions-legales.html': '<!doctype html><title>Mentions légales</title>',
  'couriers/zr.webp': 'RIFF-made-up-webp',
};
const MAP_FILES = {
  'assets/index-Tst0000001.js.map': '{"version":3,"sources":["../../src/main.tsx"],"mappings":"AAAA"}',
  'assets/notes.txt.map': 'SECRET',
  'secret.txt': 'SECRET',
};

if (process.argv[2] === '--make') {
  const dir = process.argv[3];
  if (!dir) throw new Error('--make <folder> [--root <folder the test server reads the files from>]');
  const at = process.argv.indexOf('--root');
  const root = at > 0 ? process.argv[at + 1] : '/srv';
  for (const [name, body] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, 'srv', name)), { recursive: true });
    writeFileSync(join(dir, 'srv', name), body);
  }
  // S-15e2: the web box's /maps (deploy/web.Dockerfile), with a file that must never be handed out
  for (const [name, body] of Object.entries(MAP_FILES)) {
    mkdirSync(dirname(join(dir, 'maps', name)), { recursive: true });
    writeFileSync(join(dir, 'maps', name), body);
  }
  const real = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../deploy/Caddyfile'), 'utf8');
  const site = '{$DOMAIN}, www.{$DOMAIN} {';
  if (!real.includes(site) || !real.includes('root * /srv')) throw new Error('deploy/Caddyfile changed: update scripts/caddy-test.mjs');
  writeFileSync(join(dir, 'Caddyfile'), real.replace(site, 'http://localhost:8080 {').replace('root * /srv', `root * ${root}`));
  console.log(`made-up website in ${join(dir, 'srv')}, its Caddyfile in ${join(dir, 'Caddyfile')} (files read from ${root})`);
  process.exit(0);
}

const BASE = (process.env.BASE || 'http://localhost:8080').replace(/\/+$/, '');

let failed = 0;
const check = (cond, label, extra) => {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${extra}` : ''}`);
  if (!cond) {
    failed++;
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=Caddy test::${label}${extra !== undefined ? ` — ${extra}` : ''}`);
  }
};
async function ask(path, method = 'GET') {
  const r = await fetch(BASE + path, { method, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  const text = method === 'HEAD' ? '' : await r.text();
  const h = (k) => r.headers.get(k) ?? '';
  return { status: r.status, text, type: h('content-type').split(';')[0], cache: h('cache-control'), h };
}
const show = (r) => `${r.status} « ${r.type || 'no type'} » « ${r.cache || 'no Cache-Control'} »${r.text.includes(PAGE) ? ' (the app page)' : ''}`;
const YEAR = /max-age=31536000/;
const HOUR = /^public, max-age=3600$/;
const NOCACHE = /^no-cache$/;

// the server is up (Caddy takes a moment to start and make its local certificate)
let up = false;
for (let i = 0; i < 60 && !up; i++) {
  up = await ask('/').then((r) => r.status === 200, () => false);
  if (!up) await new Promise((res) => setTimeout(res, 1000));
}
check(up, `the test website answers at ${BASE}`);
if (!up) process.exit(1);

// (the type is checked where the browser refuses a wrong one: scripts and style files; the others' types come from the
// server machine's list of types, the same before and after this change)
console.log('\nA file that is there: sent as itself');
for (const [path, type, cache] of [
  ['/assets/index-Tst0000001.js', /javascript/, YEAR],
  ['/assets/index-Tst0000002.css', /^text\/css$/, YEAR],
  ['/assets/Depot-Tst0000003.js', /javascript/, YEAR],
  ['/assets/rubik-Tst0000004.woff2', null, YEAR],
  ['/manifest.webmanifest', null, NOCACHE],
  ['/sw.js', /javascript/, NOCACHE],
  ['/favicon.ico', null, HOUR],
  ['/robots.txt', null, HOUR],
  ['/couriers/zr.webp', null, HOUR],
  ['/mentions-legales.html', /^text\/html$/, NOCACHE],
]) {
  const r = await ask(path);
  const how = cache === YEAR ? 'kept a year (its name changes with it)' : cache === HOUR ? 'kept an hour (same name in every version)' : 'checked again each time';
  check(r.status === 200 && (!type || type.test(r.type)) && cache.test(r.cache) && r.text === FILES[path.slice(1)], `${path}: 200, itself, ${how}`, show(r));
}
const versioned = await ask('/assets/index-Tst0000001.js');
check(/immutable/.test(versioned.cache), 'a file under /assets/ is never asked again (« immutable »)', versioned.cache);
for (const path of ['/sw.js', '/favicon.ico']) {
  const named = await ask(path);
  check(!YEAR.test(named.cache) && !/immutable/.test(named.cache), `a file that keeps its name (${path}) is never kept a year`, named.cache);
}

console.log('\nA file that is not there: « 404 », kept by nobody, never the app page');
for (const [path, method] of [
  ['/assets/index-b1ZlSFhK.js'], // the Dépôt file of 30 Nov 2026
  ['/assets/Users-D1WoJQ03.css'], // and its style file
  ['/assets/an-old-version-file.js?v=123'],
  ['/assets/deep/folder/missing-Tst.js'],
  ['/assets/missing.woff2'],
  ['/assets/missing.pgdata.wasm'],
  ['/assets/missing-Tst.js', 'HEAD'],
  ['/missing.js'],
  ['/missing-icon.png'],
  ['/missing.json'],
  ['/MISSING.JS'],
  ['/couriers/missing.webp'],
  ['/videos/missing.mp4'],
  ['/assets/'],
  ['/assets/index-Tst0000001.js/'],
  ['/couriers/'],
]) {
  const r = await ask(path, method);
  check(r.status === 404 && /no-store/.test(r.cache) && !YEAR.test(r.cache) && !r.text.includes(PAGE) && r.type !== 'text/html', `${method ? `${method} ` : ''}${path}: 404, kept by nobody`, show(r));
}

console.log('\nA page of the app: the app page, checked again at every visit');
// (a product's SKU is free text and can hold a dot: /<store>/produits/mouvements/<SKU>)
for (const path of ['/', '/index.html', '/baby-joy-dz/depot', '/baby-joy-dz/depot/dispatchees', '/baby-joy-dz/confirmation', '/conditions', '/platform', '/pro/MK-7K2Q', '/reset/a1b2c3d4e5f6', '/baby-joy-dz/produits/mouvements/BOX.ZIP', '/baby-joy-dz/produits/mouvements/velo-2.js']) {
  const r = await ask(path);
  check(r.status === 200 && r.type === 'text/html' && r.text.includes(PAGE) && /no-cache/.test(r.cache) && !YEAR.test(r.cache), `${path}: the app page, never kept`, show(r));
}

console.log('\nNot the app: the Pilotix server (none in CI: Caddy answers 502), never a file or the app page');
for (const path of ['/api/health', '/live/socket.io/', '/llms.txt', '/mcp', '/some-store/some-page']) {
  const r = await ask(path);
  check((r.status === 502 || r.type === 'application/json') && !r.text.includes(PAGE), `${path}: sent to the Pilotix server`, show(r));
}
const catalog = await ask('/ai-catalog.json');
check(catalog.status === 404 && !catalog.text.includes(PAGE), '/ai-catalog.json: still a plain 404', show(catalog));

console.log("\nThe app's safety headers stay on every answer, a 404 too");
for (const path of ['/', '/assets/index-Tst0000001.js', '/assets/index-b1ZlSFhK.js']) {
  const r = await ask(path);
  const ok = /default-src 'self'/.test(r.h('content-security-policy')) && r.h('x-frame-options') === 'DENY' && r.h('x-content-type-options') === 'nosniff';
  check(ok, `${path}: CSP, X-Frame-Options DENY, nosniff`, `${r.status} csp=${!!r.h('content-security-policy')} xfo=${r.h('x-frame-options')} nosniff=${r.h('x-content-type-options')}`);
}

// S-15e2: the site's source maps sit in /maps (outside /srv) and only port 8079 (the boxes' own network) hands them out
const MAPS = (process.env.MAPS_BASE || '').replace(/\/+$/, '');
if (MAPS) {
  console.log("\nThe site's source maps: never on the site, only on the boxes' own port, one kind of file");
  const pub = await ask('/assets/index-Tst0000001.js.map');
  check(pub.status === 404 && !pub.text.includes('mappings'), '/assets/…js.map on the site: 404 (not in /srv)', show(pub));
  const inner = async (path) => {
    const r = await fetch(MAPS + path, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    return { status: r.status, text: await r.text() };
  };
  const m = await inner('/assets/index-Tst0000001.js.map');
  check(m.status === 200 && m.text.includes('"mappings"'), 'port 8079: the map, for the Pilotix server', `${m.status}`);
  for (const path of ['/', '/index.html', '/assets/index-Tst0000001.js', '/secret.txt', '/assets/../secret.txt', '/assets/%2e%2e/secret.txt', '/assets/notes.txt.map']) {
    const r = await inner(path);
    check(r.status === 404 && !r.text.includes('SECRET'), `port 8079 ${path}: 404`, `${r.status}`);
  }
}

// P1-04c3: a webhook's key never stays in Caddy's log (deploy/Caddyfile › log default). With no Pilotix server here,
// each keyed request gets 502 and Caddy writes its error line (the line that carried `?key=` and the key headers);
// with CADDY_CONTAINER=<the test box's name> the box's log is read: the line is there, the keys are not.
const BOX = process.env.CADDY_CONTAINER;
if (BOX) {
  console.log("\nA webhook's key never stays in Caddy's log (the Pilotix server unreachable: 502 and an error line)");
  const KEY = (n) => `caddytestkey${n}x${Date.now()}`;
  const sent = [];
  await Promise.all(
    ['orders', 'courier', 'sms', 'tiktok', 'cron'].map(async (door, i) => {
      const keys = [KEY(`q${i}`), KEY(`r${i}`), KEY(`h${i}`), KEY(`p${i}`)];
      sent.push({ door, keys });
      const r = await fetch(`${BASE}/api/hooks/${door}?shop=7&key=${keys[0]}&key=${keys[1]}`, {
        method: door === 'cron' ? 'GET' : 'POST',
        headers: { 'x-webhook-key': keys[2], 'X-PILOTIX-KEY': keys[3], 'content-type': 'application/json' },
        body: door === 'cron' ? undefined : '{}',
        signal: AbortSignal.timeout(20_000),
      });
      await r.text();
      check(r.status === 502, `/api/hooks/${door}: 502 (no Pilotix server here)`, `${r.status}`);
    }),
  );
  // P1-04c4: Meta's check of a webhook carries the verify token in its address (`hub.verify_token`): the shop's door
  // (both addresses) and Pilotix's own Meta app. The token goes; the rest of the address (hub.challenge) stays.
  const metaSent = [];
  await Promise.all(
    ['/api/hooks/meta', '/api/s/caddyshop/hooks/meta', '/api/hooks/meta-app'].map(async (path, i) => {
      const token = KEY(`m${i}`);
      const challenge = `caddychallenge${i}x${Date.now()}`;
      metaSent.push({ path, token, challenge });
      const r = await fetch(`${BASE}${path}?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=${challenge}`, {
        signal: AbortSignal.timeout(20_000),
      });
      await r.text();
      check(r.status === 502, `${path}: 502 (no Pilotix server here)`, `${r.status}`);
    }),
  );
  await new Promise((ok) => setTimeout(ok, 500));
  const { spawnSync } = await import('node:child_process');
  const out = spawnSync('docker', ['logs', BOX], { encoding: 'utf8' });
  const log = `${out.stdout ?? ''}${out.stderr ?? ''}`;
  check(out.status === 0, `docker logs ${BOX}`, out.error?.message ?? out.status);
  for (const { door, keys } of sent) {
    const line = log.split('\n').find((l) => l.includes('http.log.error') && l.includes(`/api/hooks/${door}?shop=7`));
    check(!!line, `/api/hooks/${door}: Caddy wrote its error line (the address without the key)`);
    for (const k of keys) check(!log.includes(k), `/api/hooks/${door}: key ${k.slice(12, 14)} not in the log`);
  }
  for (const { path, token, challenge } of metaSent) {
    const line = log.split('\n').find((l) => l.includes('http.log.error') && l.includes(challenge));
    check(!!line, `${path}: Caddy wrote its error line (the address without the verify token)`);
    check(!log.includes(token), `${path}: the verify token not in the log`);
  }
}

console.log(failed ? `\n❌ ${failed} check(s) failed` : '\n✅ every case answers as it should');
process.exit(failed ? 1 : 0);
