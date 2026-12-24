// The own test of « how much Cloudflare keeps » (ledger S-02b): made-up sites on this machine, never pilotix.online.
//   - it only reads: every request a GET with no body, cookie or login, marked, at most MAX_REQUESTS; no landing page
//   - what Cloudflare says is counted right: a copy, only fetched, not kept; a file not as docs/cdn.md says is named
//   - Cloudflare's robot check, a 404, no Cloudflare or no answer: « not measured », never counted as kept or not
//   - a photo given by hand: only the site's own photo and video doors; its shop never shows in the report
//   node --experimental-strip-types scripts/cdn-check-test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const cdn = await import(pathToFileURL(join(ROOT, 'scripts/cdn-check.mjs')).href);
const { EXAM_REAL_SITE } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/security-exam.ts')).href);
const ok = (what) => console.log(`✓ ${what}`);

const ASSET = '/assets/index-0abc.js';
/** A made-up site behind a made-up Cloudflare: keeps by the ending of the address, as docs/cdn.md says. */
async function against(bad, files = []) {
  const seen = [];
  const kept = new Set();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      seen.push({ method: req.method, path: req.url, headers: req.headers, body });
      const h = { 'content-type': 'text/plain' };
      if (bad === 'challenge' || (bad === 'challenge-page' && req.url === '/')) {
        res.writeHead(403, { ...h, 'cf-mitigated': 'challenge' });
        return res.end('Just a moment...');
      }
      if (bad === 'missing' && req.url === '/favicon.ico') { res.writeHead(404, { ...h, 'cf-cache-status': 'MISS' }); return res.end(); }
      const byEnding = /\.(?:js|ico|webp|jpg|png|gif|mp4)$/.test(req.url) && !(bad === 'video-not-kept' && req.url.endsWith('.mp4'));
      if (req.url === '/' || bad === 'pages') h['content-type'] = 'text/html; charset=utf-8';
      if (bad !== 'no-cloudflare') h['cf-cache-status'] = !byEnding ? 'DYNAMIC' : bad === 'never-hits' ? 'MISS' : bad === 'warm' || kept.has(req.url) ? 'HIT' : 'MISS';
      if (bad === 'odd-word') h['cf-cache-status'] = 'NONE/UNKNOWN';
      if (bad === 'api-only' && !req.url.startsWith('/api/')) { res.writeHead(403, { ...h, 'cf-mitigated': 'challenge' }); return res.end(); }
      kept.add(req.url);
      res.writeHead(200, h);
      res.end(req.url === '/' ? `<script type="module" src="./assets/index-0abc.js"></script><script src="/assets/b.js"></script>` : 'x');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return { ...(await cdn.measure({ base, files: files.map((f) => (f.startsWith('/') ? base + f : f)) })), seen };
  } finally {
    server.close();
  }
}
const row = (r, kind) => r.files.find((f) => f.kind === kind);

function onlyReads(seen, what) {
  assert.ok(seen.length > 0 && seen.length <= cdn.MAX_REQUESTS, `${what}: ${seen.length} requests`);
  for (const r of seen) {
    assert.equal(r.method, 'GET', what);
    assert.equal(r.body, '', what);
    assert.ok(!r.path.includes('?'), what);
    for (const h of ['cookie', 'authorization', 'transfer-encoding']) assert.equal(r.headers[h], undefined, `${what}: ${h}`);
    assert.equal(r.headers[EXAM_REAL_SITE.marker.name.toLowerCase()], EXAM_REAL_SITE.marker.value, what);
    assert.ok(r.path === '/' || r.path.startsWith('/assets/') || /^\/api\/(?:s\/[a-z0-9-]+\/)?lp\/(?:geo|icon|hd|pp|img|pic|vid|dp|spyvid)\//.test(r.path) || cdn.FILES.some((f) => f.path === r.path), `${what}: ${r.path} is no public file (a landing page would count a visit)`);
  }
}

// ---- the list names files that exist, and says of each what docs/cdn.md's rule says
for (const f of cdn.FILES) {
  if (!f.path.startsWith('/api/')) assert.ok(existsSync(join(ROOT, 'apps/web/public', f.path)), `${f.path} is a file of the app`);
  assert.equal(f.kept, /\.(?:ico|webp|mp4)$/.test(f.path), `${f.path}: kept by its ending`);
}
const code = readFileSync(join(ROOT, 'scripts/cdn-check.mjs'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
assert.doesNotMatch(code, /\bfetch\s*\(|\b(?:spawn|exec|request)\s*\(|method\s*:/, 'no way out but the read-only reader');
ok('the files read exist; the only way out is the read-only reader');

// ---- what Cloudflare says
{
  const r = await against('');
  onlyReads(r.seen, 'cold');
  assert.equal(r.files.length, cdn.FILES.length + 1);
  for (const f of r.files) assert.equal(f.state, f.kept ? 'copy' : 'not kept', f.kind);
  assert.ok(r.files.every((f) => f.asWritten && !f.first));
  assert.match(cdn.summary(r), /measured 6 of 6 files; to keep: 4 of 4 from Cloudflare's copy \(0 at the first read\).*2 of 2 not kept; those measured are as docs\/cdn\.md says$/);
  assert.equal(r.seen.filter((x) => x.path === ASSET).length, 2);
  const warm = await against('warm');
  assert.match(cdn.summary(warm), /4 of 4 from Cloudflare's copy \(4 at the first read\)/);
  const never = await against('never-hits');
  assert.match(cdn.summary(never), /0 of 4 from Cloudflare's copy \(0 at the first read\), 4 only fetched, 0 not kept/);
  const video = await against('video-not-kept');
  assert.equal(row(video, "app's video").state, 'not kept');
  assert.match(cdn.summary(video), /not as docs\/cdn\.md says: app's video$/);
  for (const [word, want] of [['hit', 'copy'], ['REVALIDATED', 'copy'], ['STALE', 'copy'], ['UPDATING', 'copy'], ['MISS', 'fetched'], ['EXPIRED', 'fetched'], ['BYPASS', 'not kept'], ['DYNAMIC', 'not kept'], ['NONE/UNKNOWN', null], ['anything', null], ['', null], [null, null]]) assert.equal(cdn.meaning(word), want);
}
ok('a copy, only fetched and not kept are counted right; a file not as docs/cdn.md says is named');

// ---- not measured
{
  for (const bad of ['challenge', 'no-cloudflare', 'odd-word', 'pages']) {
    const r = await against(bad);
    assert.ok(r.files.every((f) => f.state === 'unknown'), bad);
    assert.match(cdn.summary(r), /^nothing measured/, bad);
    onlyReads(r.seen, bad);
  }
  assert.match(cdn.summary(await against('challenge')), /robot check/);
  const page = await against('challenge-page');
  assert.equal(row(page, "app's file").state, 'unknown');
  assert.equal(row(page, 'icon').state, 'copy', 'the page closed to robots does not stop the files');
  assert.match(cdn.summary(page), /^measured 5 of 6 files/);
  const api = cdn.summary(await against('api-only'));
  assert.match(api, /^measured 2 of 6 files; not to keep: 2 of 2 not kept; .*; not measured: app's file \(.*robot check/);
  assert.doesNotMatch(api, /0 of 0/);
  const missing = await against('missing');
  assert.equal(row(missing, 'icon').state, 'unknown');
  assert.match(row(missing, 'icon').why, /answered 404/);
  const dead = await cdn.measure({ base: 'http://127.0.0.1:9' });
  assert.ok(dead.files.every((f) => f.state === 'unknown'));
}
ok("Cloudflare's robot check, no Cloudflare, a 404 or no answer: not measured, never counted");

// ---- a photo or video given by hand
{
  const files = ['/api/s/made-up-shop/lp/hd/12/480-ab1.webp', '/api/lp/vid/3/0123456789abcdef01234567.mov', '/api/s/made-up-shop/lp/img/4/320.webp'];
  const r = await against('', files);
  onlyReads(r.seen, 'by hand');
  assert.equal(row(r, 'hd .webp').state, 'copy');
  assert.equal(row(r, 'vid .mov').state, 'not kept');
  assert.ok(row(r, 'vid .mov').asWritten);
  for (const bad of ['', 'challenge']) {
    const one = { ...(await against(bad, files)), seen: undefined };
    const printed = cdn.lines(one, true);
    assert.match(printed.at(-1), /^::notice title=Cloudflare cache \(S-02b\)::/);
    assert.ok(!printed.some((l) => l.includes('\n')) && !cdn.lines(one).some((l) => l.startsWith('::')));
    assert.doesNotMatch(JSON.stringify([one, printed]), /made-up-shop|0123456789abcdef/, `${bad}: the report never names the shop or the key`);
  }
  for (const no of ['http://[zzz', 'https://evil.example/api/lp/img/1/320.webp', '/made-up-shop/a-page', '/api/lp/a-page', '/api/orders', '/api/lp/img/1/320.webp?x=1', '/api/lp/img/../../orders/x.webp']) await assert.rejects(against('', [no]), /--file/, no);
  await assert.rejects(against('', [...files, files[0]]), /3 at most/);
}
ok("a photo given by hand: only the site's photo and video doors, its shop never in the report");

// ---- the workflow
const yml = readFileSync(join(ROOT, '.github/workflows/cdn-check.yml'), 'utf8').replace(/\r\n/g, '\n');
assert.match(yml, /schedule:/);
assert.deepEqual(yml.match(/\brun: .*/g), ['run: node --experimental-strip-types scripts/cdn-check.mjs --out cdn-check.json'], 'only this script, no address given');
assert.equal(code.match(/console\.log\(/g)?.length, 1, 'the run prints lines() alone');
assert.doesNotMatch(yml, /secrets\.|github\.token|GH_TOKEN|npm (?:ci|install|i )|curl|wget/, 'no secret, no install, no other request');
assert.match(yml, /persist-credentials: false/);
assert.match(yml, /permissions:\s*\n\s+contents: read\s*\n/);
ok('the workflow: at night, only this script, no secret, no install, read-only permissions');

console.log('\ncdn-check-test: all passed');
