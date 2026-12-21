// The night exam's own test (ledger P1-03d): no database, no Caddy, no network but a made-up server on this machine.
//   - every night check and scoreboard line names real exam points, and every job / step it reads exists in build.yml
//   - a removed or changed security header, a loosened Content-Security-Policy turn the exam red
//   - a made-up copy that answers well passes every live check; each way of answering badly (header gone, a hidden
//     file served, another site allowed, a login taken from a cookie, a platform door open, a stack trace shown) is red
//   - weak password hashes, a key in a built file, a server that starts with a bad setting are red
//   - the scoreboard reads the newest run where the step ran (a skipped step reads an older run), never guesses
//   node --experimental-strip-types scripts/security-night-test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const night = await import(pathToFileURL(join(ROOT, 'scripts/security-night.mjs')).href);
const { EXAM_POINTS, EXAM_HEADERS, EXAM_NIGHT_CHECKS, EXAM_SCOREBOARD } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/security-exam.ts')).href);
const ok = (what) => console.log(`✓ ${what}`);

// ---- the lists
const nightPoints = Object.values(EXAM_NIGHT_CHECKS).flatMap((c) => c.points);
for (const p of [...nightPoints, ...Object.keys(EXAM_SCOREBOARD)]) assert.ok(p in EXAM_POINTS, `${p} is not an exam point`);
for (const [id, p] of Object.entries(EXAM_POINTS)) {
  if (p.part === 'P1-03d') {
    assert.ok(p.built, `${id}: P1-03d is done, the point is built`);
    assert.ok(nightPoints.includes(id) || id in EXAM_SCOREBOARD, `${id}: built by P1-03d but checked nowhere at night`);
  }
  if (p.built) assert.ok(nightPoints.includes(id) || id in EXAM_SCOREBOARD || id === 'key-replacement', `${id}: built but not read by the night exam`);
}
for (const id of Object.keys(EXAM_SCOREBOARD)) assert.ok(!nightPoints.includes(id), `${id}: tested at night AND read from CI (fix 7: never both)`);
const yml = readFileSync(join(ROOT, '.github/workflows/build.yml'), 'utf8').replace(/\r\n/g, '\n');
const names = new Set([...yml.matchAll(/^\s+(?:- )?name: (.+)$/gm)].map((m) => m[1].trim()));
for (const [point, scores] of Object.entries(EXAM_SCOREBOARD)) {
  for (const s of scores) {
    assert.ok(names.has(s.job), `${point}: job « ${s.job} » is not in build.yml`);
    if (s.step) assert.ok(names.has(s.step), `${point}: step « ${s.step} » is not in build.yml`);
  }
}
const nightYml = readFileSync(join(ROOT, '.github/workflows/security-night.yml'), 'utf8');
assert.match(nightYml, /schedule:/);
assert.match(nightYml, /security-night\.mjs[^\n]*--scoreboard github/);
assert.doesNotMatch(nightYml, /pilotix\.online/, 'the night exam never calls the real site');
assert.doesNotMatch(nightYml, /secrets\./, 'the night exam uses no secret');
ok('night checks and scoreboard name real points; every job and step read exists in build.yml; the workflow runs at night, no secret, never the real site');

// ---- headers: a removed or changed header turns it red
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data:";
const good = () => new Headers({ ...EXAM_HEADERS, 'Content-Security-Policy': CSP });
assert.deepEqual(night.headerProblems(good()), []);
for (const name of Object.keys(EXAM_HEADERS)) {
  const h = good(); h.delete(name);
  assert.ok(night.headerProblems(h).some((p) => p.includes(name)), `${name} removed: red`);
  const c = good(); c.set(name, 'something-else');
  assert.ok(night.headerProblems(c).some((p) => p.includes(name)), `${name} changed: red`);
}
{ const h = good(); h.delete('Content-Security-Policy'); assert.ok(night.headerProblems(h).length, 'CSP removed: red'); }
for (const bad of [CSP.replace("object-src 'none'; ", ''), CSP.replace("frame-ancestors 'none'", "frame-ancestors *"),
  CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"), CSP.replace("script-src 'self'", "script-src 'self' https:"),
  CSP.replace("script-src 'self' 'wasm-unsafe-eval'; ", '').replace("default-src 'self'", "default-src 'self' 'unsafe-eval'"),
  `${CSP}; script-src-attr 'unsafe-inline'`, "object-src 'none'; frame-ancestors 'none'"]) {
  assert.ok(night.cspProblems(bad).length, `loosened CSP is red: ${bad}`);
}
ok('a removed or changed security header, or a loosened Content-Security-Policy, turns the exam red');

// ---- stack traces
for (const s of ['Error: x\n    at Object.<anonymous> (/app/apps/server/dist/api.js:12:5)', '{"message":"boom","stack":"Error\\n    at f (file:///srv/x.js:1:2)"}',
  'TypeError at /home/runner/work/pilotix/packages/core/dist/modules/orders.js', 'C:\\pilotix\\node_modules\\pg\\lib\\client.js', 'at async run (node:internal/process/task_queues:95:5)']) {
  assert.equal(night.stackProblem(s, 'x').length, 1, `stack shown: ${s}`);
}
for (const s of ['{"statusCode":400,"message":"Email ou mot de passe manquant"}', '{"message":"Erreur du serveur"}', 'Réessayez à 10:30', '{"message":"Action inconnue : no.such.action"}']) {
  assert.deepEqual(night.stackProblem(s, 'x'), [], `short message: ${s}`);
}
ok('a stack trace or a server file in an answer is red; a short message is not');

// ---- password hashes
const h12 = '$2b$12$' + 'a'.repeat(53);
assert.deepEqual(night.hashProblems([{ table: 'platform.accounts', hash: h12 }, { table: 's.users', hash: '$2a$13$' + 'b'.repeat(53) }]), []);
assert.ok(night.hashProblems([{ table: 's.users', hash: '$2b$10$' + 'a'.repeat(53) }])[0].includes('cost 10'));
assert.ok(night.hashProblems([{ table: 's.users', hash: 'plain-password' }])[0].includes('not bcrypt'));
assert.ok(night.hashProblems([])[0].includes('nothing checked'));
ok('a bcrypt hash below cost 12, a password not hashed, or no hash read at all is red');

// ---- keys in built files (the fake key made here, so this file carries none)
const tmp = mkdtempSync(join(tmpdir(), 'night-'));
try {
  const dist = join(tmp, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(dist, 'assets/index-abc.js'), 'export const a=1;'.repeat(3000));
  assert.deepEqual(night.keysIn(dist).problems, []);
  const fake = ['AK', 'IA', 'Z7QW', 'ERTY', 'UIOP', 'ASDF'].join('');
  writeFileSync(join(dist, 'assets/vendor-def.js'), `${'var x=1;'.repeat(4000)}const k="${fake}";${'var y=2;'.repeat(4000)}`);
  const k = night.keysIn(dist).problems;
  assert.equal(k.length, 1, 'a key inside a one-line bundle of 64 000 characters is found');
  assert.ok(!k[0].includes(fake), 'never printed whole');
  assert.ok(night.keysIn(join(tmp, 'none')).problems[0].includes('does not exist'));
  ok('a key shape in a built file (even a long one-line bundle) is red, never printed whole; no build is red');

  // ---- env-vars: a made-up server that refuses a bad setting passes, one that starts anyway is red
  const strict = join(tmp, 'strict.mjs');
  writeFileSync(strict, `const s=process.env.JWT_SECRET;if(!process.env.DATABASE_URL){console.error('Missing environment variable DATABASE_URL');process.exit(1)}
if(!s||s.length<32||/change-me|dev-only|example|ci-only/.test(s)){console.error('Error: JWT_SECRET must be set');process.exit(1)}
if(process.env.DATA_KEY==='ci-data-key'){console.error('Error: DATA_KEY is the CI value');process.exit(1)}
setInterval(()=>{},1000);`);
  const ci = { JWT_SECRET: ['ci-only-secret-0123456789abcdefghijklmnop'], DATA_KEY: ['ci-data-key'] };
  assert.deepEqual(await night.envVarProblems(strict, { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(40) }, ci), []);
  const lax = join(tmp, 'lax.mjs');
  writeFileSync(lax, `if(!process.env.DATABASE_URL){console.error('Missing environment variable DATABASE_URL');process.exit(1)}
setTimeout(()=>process.exit(0),300);`);
  const lp = await night.envVarProblems(lax, { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(40) }, ci);
  assert.equal(lp.length, 5, `the four JWT_SECRET cases and the CI DATA_KEY are red: ${lp.join(' | ')}`);
  const mute = join(tmp, 'mute.mjs');
  writeFileSync(mute, 'process.exit(1);');
  assert.equal((await night.envVarProblems(mute, {}, ci)).length, 6, 'stopping without naming the setting is red');
  assert.ok((await night.envVarProblems(join(tmp, 'gone.js'), {}))[0].includes('not found'));
  ok('a server that starts with a short, example, CI or missing secret, or stops without naming it, is red');

  // ---- the CI's secrets written in clear in build.yml are the ones the server refuses in production (issues L4, P1-07a)
  const built = night.ciOnlySecrets();
  assert.equal(built.JWT_SECRET.length, 1, 'build.yml gives the CI server one JWT_SECRET');
  assert.equal(built.DATA_KEY.length, 1, 'build.yml gives the CI server one DATA_KEY');
  const conf = readFileSync(join(ROOT, 'apps/server/src/config.ts'), 'utf8');
  const list = conf.slice(conf.indexOf('export const CI_ONLY_SECRETS'), conf.indexOf('};', conf.indexOf('export const CI_ONLY_SECRETS')));
  for (const v of [...built.JWT_SECRET, ...built.DATA_KEY]) assert.ok(list.includes(`'${v}'`), `config.ts › CI_ONLY_SECRETS lists build.yml's ${v.slice(0, 8)}…`);
  ok("build.yml's CI secrets are in config.ts › CI_ONLY_SECRETS (refused in production)");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// ---- the live checks against a made-up copy of the site
const TOKEN = 'demo-token-123';
const PAGE = '<!doctype html><html><head><title>Pilotix</title></head><body><div id="root"></div><!-- the app page, long enough to be recognised --> ' + 'x'.repeat(300) + '</body></html>';
function fakeSite(bad = '') {
  return createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const h = { ...EXAM_HEADERS, 'Content-Security-Policy': CSP };
      if (bad === 'header') delete h['X-Frame-Options'];
      for (const [k, v] of Object.entries(h)) res.setHeader(k, v);
      const origin = req.headers.origin;
      if (origin && (origin === 'http://localhost:5173' || bad === 'cors')) res.setHeader('Access-Control-Allow-Origin', origin);
      const send = (code, text, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(text); };
      const auth = req.headers.authorization === `Bearer ${TOKEN}` || (bad === 'cookie' && String(req.headers.cookie || '').includes(TOKEN));
      if (req.method === 'OPTIONS') return send(204, '');
      if (url.pathname === '/api/auth/login') {
        try { const b = JSON.parse(body); if (b.password === 'demo-pilotix') return send(200, JSON.stringify({ token: TOKEN })); } catch {
          return send(400, bad === 'stack' ? JSON.stringify({ message: 'Unexpected end', stack: 'SyntaxError\n    at JSON.parse (<anonymous>)\n    at parse (/app/apps/server/dist/main.js:10:3)' }) : '{"message":"Requête invalide"}');
        }
        return send(401, '{"message":"Email ou mot de passe incorrect"}');
      }
      if (url.pathname.startsWith('/api/platform/')) return bad === 'platform' && auth ? send(200, '{}') : send(401, '{"message":"Non connecté"}');
      if (url.pathname.startsWith('/api/rpc/')) {
        if (!auth) return send(401, '{"message":"Non connecté"}');
        // the real server answers a shop action with 201 (NestJS's answer to a POST); 'answers-200' checks 200 is fine too
        if (url.pathname === '/api/rpc/orders.list') return bad === 'action-refused' ? send(403, '{"message":"Accès refusé"}') : send(bad === 'answers-200' ? 200 : 201, '{"rows":[]}');
        return send(400, '{"message":"Requête invalide"}');
      }
      if (url.pathname === '/' || url.pathname === '/orders') return send(200, PAGE, 'text/html');
      // the real Caddyfile: an unknown path gets the app page itself (200); a file under /assets that is not there: 404
      if (bad === 'hidden' && url.pathname === '/.env') return send(200, 'JWT_SECRET=night\nDATABASE_URL=postgres://x', 'text/plain');
      if (bad === 'hidden-other' && url.pathname === '/backup.sql') return send(200, PAGE.replace('Pilotix', 'Other'), 'text/html');
      if (bad === 'hidden-redirect' && url.pathname === '/.git/config') { res.writeHead(302, { location: '/x' }); return res.end(); }
      if (!url.pathname.startsWith('/assets/') && !url.pathname.startsWith('/api/')) return send(200, PAGE, 'text/html');
      return send(404, 'not found', 'text/plain');
    });
  });
}
const LIVE = ['headers', 'hidden-files', 'cors', 'csrf', 'admin-doors', 'debug-off'];
async function runAgainst(bad) {
  const srv = fakeSite(bad);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    return await night.nightChecks({ base: `http://127.0.0.1:${srv.address().port}`, allowedOrigin: 'http://localhost:5173' }, LIVE);
  } finally {
    srv.close();
  }
}
const fine = await runAgainst('');
for (const id of LIVE) assert.deepEqual(fine[id], [], `${id} green on a copy that answers well`);
const fine200 = await runAgainst('answers-200');
for (const id of LIVE) assert.deepEqual(fine200[id], [], `${id} green on a copy whose actions answer 200 instead of 201`);
for (const [bad, id] of [['header', 'headers'], ['hidden', 'hidden-files'], ['hidden-other', 'hidden-files'], ['hidden-redirect', 'hidden-files'], ['cors', 'cors'], ['cookie', 'csrf'], ['action-refused', 'csrf'], ['platform', 'admin-doors'], ['stack', 'debug-off']]) {
  const r = await runAgainst(bad);
  assert.ok(r[id].length > 0, `${bad}: ${id} turns red`);
  for (const other of LIVE) if (other !== id) assert.deepEqual(r[other], [], `${bad}: only ${id} turns red, not ${other} (${r[other]})`);
}
{ const r = await night.nightChecks({ base: 'http://127.0.0.1:9', allowedOrigin: 'http://localhost:5173' }, ['headers']); assert.ok(r.headers[0].startsWith('could not run'), 'a copy that does not answer is red'); }
ok('the live checks pass on a copy that answers well (an action answering 201 or 200); a header gone, /.env served, another site allowed, a cookie login, the real login refused, an open platform door, a stack trace each turn only their own check red; no answer is red');

// ---- scoreboard
const step = (name, conclusion) => ({ name, conclusion });
const run = (sha, steps, coreJob = 'success') => ({ head_sha: sha, html_url: `https://x/${sha}`, jobs: [
  { name: 'Secret scan (no key in the code)', conclusion: 'success', steps: [step("The scan's own test (planted fake keys fail it)", 'success'), step('No key in the files or the new commits', steps.secret ?? 'success')] },
  { name: 'Security exam (quick checks)', conclusion: 'success', steps: [step('Quick checks (raw HTML, security headers, files never served)', steps.quick ?? 'success')] },
  { name: 'Core rules (tests on PostgreSQL in-process)', conclusion: coreJob, steps: [] },
] });
const board = { 'git-history': EXAM_SCOREBOARD['git-history'], 'text-not-script': EXAM_SCOREBOARD['text-not-script'], doors: EXAM_SCOREBOARD.doors, 'login-lockout': EXAM_SCOREBOARD['login-lockout'] };
const s = night.readScoreboard([run('aaa', { quick: 'skipped', secret: 'failure' }, 'cancelled'), run('bbb', {})], board);
assert.equal(s['git-history'].state, 'fail', 'the newest run where it ran failed');
assert.match(s['git-history'].detail, /aaa/);
assert.equal(s['text-not-script'].state, 'pass', 'skipped on the newest run (docs only): the older run is read');
assert.match(s['text-not-script'].detail, /bbb/);
assert.equal(s.doors.state, 'pass', 'a cancelled job counts for nothing');
assert.equal(s['login-lockout'].state, 'unknown', 'never ran: unknown, not pass');
assert.equal(night.readScoreboard([], board)['git-history'].state, 'unknown');
const line = night.scoreLine({ a: { state: 'pass' }, b: { state: 'fail' }, c: { state: 'pass' } });
assert.equal(line.line, `2 of ${Object.keys(EXAM_POINTS).length} known checks passed — not a guarantee`);
ok('the scoreboard reads the newest run where each step ran, a failure is red, never-run is unknown; the score says « not a guarantee »');

console.log('\nsecurity-night-test: all passed');
