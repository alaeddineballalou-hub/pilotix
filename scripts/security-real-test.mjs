// The real site's checks' own test (ledger P1-03e): no network but made-up sites on this machine, never pilotix.online.
//   - the checks only read: every request a made-up site receives is a GET, with no body, no cookie, no login, with the
//     marker; at most EXAM_REAL_SITE.maxRequests, even when the page names many scripts; another address is refused;
//     the script has one fetch, GET only, and borrows only the pure header check of the night exam
//   - a made-up site that answers well is green; a header removed or changed, a loosened Content-Security-Policy, plain
//     HTTP not sent to HTTPS, /.env or /backup.sql served, a source map served or pointed to each turn only their own
//     check red; Cloudflare's robot check or no answer is « unknown », never green
//   - the workflow runs at night, GET only through this script, no secret, no install
//   node --experimental-strip-types scripts/security-real-test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const real = await import(pathToFileURL(join(ROOT, 'scripts/security-real.mjs')).href);
const { EXAM_POINTS, EXAM_HEADERS, EXAM_REAL_SITE, EXAM_REAL_CHECKS, EXAM_NIGHT_CHECKS } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/security-exam.ts')).href);
const ok = (what) => console.log(`✓ ${what}`);

// ---- the lists
const realPoints = Object.values(EXAM_REAL_CHECKS).flatMap((c) => c.points);
for (const p of realPoints) assert.ok(p in EXAM_POINTS, `${p} is not an exam point`);
for (const [id, p] of Object.entries(EXAM_POINTS)) {
  if (p.part === 'P1-03e') {
    assert.ok(p.built, `${id}: P1-03e is done, the point is built`);
    assert.ok(realPoints.includes(id), `${id}: built by P1-03e but not checked on the real site`);
  }
}
const nightPoints = Object.values(EXAM_NIGHT_CHECKS).flatMap((c) => c.points);
for (const p of realPoints) assert.ok(nightPoints.includes(p), `${p}: checked on the real site, so also on the night copy (the copy shows a change before it goes live)`);
assert.equal(new URL(EXAM_REAL_SITE.base).protocol, 'https:');
assert.ok(EXAM_REAL_SITE.maxRequests <= 25, 'about 20 requests a night');
ok('every real-site check names real points; every P1-03e point is checked on the real site and on the night copy');

// ---- the script reads only, by construction
const src = readFileSync(join(ROOT, 'scripts/security-real.mjs'), 'utf8');
const code = src.replace(/^\s*\/\/.*$/gm, '');
assert.equal(code.match(/\bfetch\s*\(/g)?.length, 1, 'one fetch, in readOnlyReader');
assert.deepEqual(code.match(/\bmethod\s*:\s*[^,}]+/g), ["method: 'GET'"], 'GET only');
assert.doesNotMatch(code, /\bbody\s*:/, 'no body sent');
assert.doesNotMatch(code, /\b(?:cookie|authorization|GH_TOKEN|GITHUB_TOKEN|process\.env\.(?!GITHUB_SHA)\w+)/i, 'no cookie, no login, no key, no setting read');
assert.doesNotMatch(code, /\b(?:spawn|exec|execSync|request|http\.get|https\.get)\s*\(/, 'no other way out');
const borrowed = [...code.matchAll(/const \{([^}]+)\} = await import\(pathToFileURL\(join\(ROOT, 'scripts\/security-night\.mjs'\)/g)].map((m) => m[1].trim());
assert.deepEqual(borrowed, ['headerProblems'], "only the night exam's pure header check is borrowed");
ok('the script has one fetch, GET only, no body, no cookie, no key, no setting read; it borrows only the pure header check');

// ---- made-up sites: the site in « https » (plain http here) and the same site in plain http
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; frame-ancestors 'none'";
// as Vite writes them in the built page: « ./assets/… » (the first) or « /assets/… »
const scripts = (n) => Array.from({ length: n }, (_, i) => `<script type="module" crossorigin src="${i ? '' : '.'}/assets/index-${i}abc.js"></script>`).join('');
const PAGE = (n = 2) => `<!doctype html><html><head><title>Pilotix</title>${scripts(n)}</head><body><div id="root"></div>${'x'.repeat(300)}</body></html>`;

function sites(bad = '') {
  const seen = [];
  const record = (req, body) => seen.push({ method: req.method, path: req.url, headers: req.headers, body });
  const app = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      record(req, body);
      const url = new URL(req.url, 'http://x');
      const send = (code, text, type = 'text/html; charset=utf-8', extra = {}) => {
        const h = { ...EXAM_HEADERS, 'Content-Security-Policy': CSP, ...extra };
        if (bad === 'header') delete h['X-Content-Type-Options'];
        if (bad === 'header-changed') h['Referrer-Policy'] = 'unsafe-url';
        if (bad === 'csp') h['Content-Security-Policy'] = CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");
        res.writeHead(code, { 'content-type': type, ...h });
        res.end(text);
      };
      if (bad === 'challenge') return send(403, '<html>Just a moment...</html>', 'text/html', { 'cf-mitigated': 'challenge' });
      const n = bad === 'many-scripts' ? 12 : 2;
      if (bad === 'hidden-env' && url.pathname === '/.env') return send(200, 'JWT_SECRET=x\nDATABASE_URL=postgres://x', 'text/plain');
      if (bad === 'hidden-backup' && url.pathname === '/backup.sql') return send(200, PAGE(n).replace('Pilotix', 'Dump'), 'application/octet-stream');
      if (bad === 'hidden-git' && url.pathname === '/.git/config') { res.writeHead(302, { location: '/x' }); return res.end(); }
      if (url.pathname.startsWith('/assets/') || /\.map$/.test(url.pathname)) {
        if (/^\/assets\/index-\d+abc\.js$/.test(url.pathname)) return send(200, `export const a=1;${bad === 'map-comment' ? '\n//# sourceMappingURL=index.js.map' : ''}`, 'text/javascript');
        if (bad === 'map' && url.pathname === '/assets/index-0abc.js.map') return send(200, '{"version":3,"sources":["src/main.tsx"]}', 'application/json');
        if (bad === 'sw-map' && url.pathname === '/sw.js.map') return send(200, '{"version":3}', 'application/json');
        return send(404, '', 'text/plain');
      }
      // the real Caddyfile: any other address is the app page (a page of the app, or an unknown name)
      return send(200, PAGE(n));
    });
  });
  const plain = createServer((req, res) => {
    record(req, '');
    if (bad === 'no-https') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE()); }
    if (bad === 'https-elsewhere') { res.writeHead(301, { location: 'https://evil.example/' }); return res.end(); }
    res.writeHead(301, { location: `https://${plain.appHost}${req.url}` });
    res.end();
  });
  return { app, plain, seen };
}

async function runAgainst(bad, only) {
  const { app, plain, seen } = sites(bad);
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  await new Promise((r) => plain.listen(0, '127.0.0.1', r));
  plain.appHost = `127.0.0.1:${app.address().port}`;
  try {
    const out = await real.realChecks({ base: `http://127.0.0.1:${app.address().port}`, httpBase: `http://127.0.0.1:${plain.address().port}` }, only);
    return { ...out, seen };
  } finally {
    app.close();
    plain.close();
  }
}

const ALL = Object.keys(EXAM_REAL_CHECKS);
const fine = await runAgainst('');
for (const id of ALL) assert.deepEqual(fine.results[id], { state: 'pass', problems: [] }, `${id} green on a site that answers well`);
const points = real.pointsOf(fine.results);
for (const p of realPoints) assert.equal(points[p].state, 'pass');

// ---- the page's scripts, as the built page names them
{
  const built = readFileSync(join(ROOT, 'apps/web/index.html'), 'utf8');
  assert.deepEqual(real.scriptsOf('<script type="application/ld+json">{}</script><script type="module" crossorigin src="./assets/index-Imm_q.js"></script><script src="/assets/b.js"></script><script src="https://x.example/assets/c.js"></script>'), ['/assets/index-Imm_q.js', '/assets/b.js']);
  assert.ok(/<script[^>]*type="module"/.test(built), 'the web app page has its module script');
}
ok('the page\'s own scripts are found as Vite writes them (./assets/… and /assets/…), never another site\'s');

// ---- only reads
function onlyReads(seen, what) {
  assert.ok(seen.length > 0 && seen.length <= EXAM_REAL_SITE.maxRequests, `${what}: ${seen.length} requests (1…${EXAM_REAL_SITE.maxRequests})`);
  for (const r of seen) {
    assert.equal(r.method, 'GET', `${what}: ${r.method} ${r.path}`);
    assert.equal(r.body, '', `${what}: a body was sent to ${r.path}`);
    assert.ok(!r.headers['content-length'] || r.headers['content-length'] === '0', `${what}: content-length on ${r.path}`);
    assert.equal(r.headers['transfer-encoding'], undefined, `${what}: a body was streamed to ${r.path}`);
    for (const h of ['cookie', 'authorization', 'proxy-authorization']) assert.equal(r.headers[h], undefined, `${what}: ${h} sent to ${r.path}`);
    assert.equal(r.headers[EXAM_REAL_SITE.marker.name.toLowerCase()], EXAM_REAL_SITE.marker.value, `${what}: marker missing on ${r.path}`);
    assert.equal(r.headers['user-agent'], EXAM_REAL_SITE.userAgent, `${what}: user agent on ${r.path}`);
  }
}
onlyReads(fine.seen, 'a site that answers well');
assert.equal(fine.requests.length, fine.seen.length, 'every request is in the log');
const asked = new Set(fine.seen.map((r) => r.path));
for (const p of [...EXAM_REAL_SITE.pages, '/.env', '/.git/config', '/backup.sql', '/sw.js.map', '/assets/index-0abc.js', '/assets/index-0abc.js.map']) assert.ok(asked.has(p), `${p} was read`);
const many = await runAgainst('many-scripts');
onlyReads(many.seen, 'a page naming 12 scripts');
assert.equal(many.results['hidden-sourcemaps'].state, 'pass');
assert.equal(many.seen.filter((r) => /^\/assets\/index-\d+abc\.js$/.test(r.path)).length, EXAM_REAL_SITE.scripts, 'only EXAM_REAL_SITE.scripts of the page scripts are read');
{
  const r = real.readOnlyReader({ base: 'http://127.0.0.1:9', httpBase: 'http://127.0.0.1:8', max: 1 });
  await assert.rejects(r.read('https://evil.example/'), /not the site/);
  await assert.rejects(r.read('http://127.0.0.1:7/'), /not the site/);
  assert.equal(r.log.length, 0, 'another address is refused before anything is sent');
  await r.read('http://127.0.0.1:9/').catch(() => {});
  await assert.rejects(r.read('http://127.0.0.1:9/'), /more than 1 requests/);
}
ok(`only reads: every request a GET with no body, no cookie, no login, with the marker; ${fine.seen.length} requests (≤ ${EXAM_REAL_SITE.maxRequests}, also with 12 scripts on the page); another address and one request too many are refused`);

// ---- each way of answering badly turns only its own check red
for (const [bad, id] of [['header', 'headers'], ['header-changed', 'headers'], ['csp', 'headers'], ['no-https', 'https'], ['https-elsewhere', 'https'],
  ['hidden-env', 'hidden-files'], ['hidden-backup', 'hidden-files'], ['hidden-git', 'hidden-files'], ['map', 'hidden-sourcemaps'], ['sw-map', 'hidden-sourcemaps'], ['map-comment', 'hidden-sourcemaps']]) {
  const r = await runAgainst(bad);
  assert.equal(r.results[id].state, 'fail', `${bad}: ${id} turns red`);
  assert.ok(r.results[id].problems.length > 0);
  for (const other of ALL) if (other !== id) assert.equal(r.results[other].state, 'pass', `${bad}: only ${id} turns red, not ${other} (${r.results[other].problems})`);
  onlyReads(r.seen, bad);
  const pts = real.pointsOf(r.results);
  for (const p of EXAM_REAL_CHECKS[id].points) assert.equal(pts[p].state, 'fail', `${bad}: point ${p} red`);
}
{
  const r = await runAgainst('header');
  const pts = real.pointsOf(r.results);
  assert.equal(pts['header-nosniff'].state, 'fail');
  assert.equal(pts['https'].state, 'fail', '« https » is read by two checks: one red makes it red');
}
ok('a header removed or changed, a loosened CSP, no HTTPS redirect (or one elsewhere), /.env, /backup.sql or /.git/config served, a source map served or pointed to: only their own check red');

// ---- not answered: unknown, never green
{
  const r = await runAgainst('challenge');
  for (const id of ['headers', 'hidden-files', 'hidden-sourcemaps']) {
    assert.equal(r.results[id].state, 'unknown', `Cloudflare's robot check: ${id} unknown`);
    assert.match(r.results[id].problems[0], /robot check/);
  }
  onlyReads(r.seen, 'challenge');
  const pts = real.pointsOf(r.results);
  for (const p of ['header-csp', 'hidden-env', 'hidden-sourcemaps']) assert.equal(pts[p].state, 'unknown');
}
{
  const r = await real.realChecks({ base: 'http://127.0.0.1:9', httpBase: 'http://127.0.0.1:9' });
  for (const id of ALL) assert.equal(r.results[id].state, 'unknown', `a site that does not answer: ${id} unknown`);
}
ok("Cloudflare's robot check or a site that does not answer: « unknown » (red in the report), never green");

// ---- the workflow
const yml = readFileSync(join(ROOT, '.github/workflows/security-real.yml'), 'utf8').replace(/\r\n/g, '\n');
assert.match(yml, /schedule:/);
assert.match(yml, /node --experimental-strip-types scripts\/security-real\.mjs --out /);
assert.doesNotMatch(yml, /secrets\.|github\.token|GH_TOKEN/, 'no secret, no GitHub key');
assert.doesNotMatch(yml, /npm (?:ci|install|i )|curl|wget/, 'no install, no other request');
assert.match(yml, /persist-credentials: false/);
assert.match(yml, /permissions:\s*\n\s+contents: read\s*\n/);
ok('the workflow runs at night, only this script, no secret, no install, read-only permissions');

console.log('\nsecurity-real-test: all passed');
