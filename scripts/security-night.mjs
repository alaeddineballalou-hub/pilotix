// Security exam, the night run (ledger P1-03d, fixes 1 and 7 of P1-03, ROADMAP Phase 1 item 10): once a night, on a
// local test copy with the synthetic demo shop and the real deploy/Caddyfile in front of it, never on pilotix.online
// (that is P1-03e) and never with a real key. A plain system, no AI. What each check expects lives in one place,
// packages/shared/src/security-exam.ts (EXAM_NIGHT_CHECKS, EXAM_SCOREBOARD and the lists they read), read here by Node.
//
// Two halves:
//   night checks  run here against the test copy (EXAM_NIGHT_CHECKS): headers, hidden files, CORS, forged forms (CSRF),
//                 admin doors, debug off, environment variables, password storage, keys only on the server
//   scoreboard    points that Phase 1's own tests already check are never tested again: their latest result on main
//                 is read from Pilotix CI (EXAM_SCOREBOARD), like a scoreboard
//
//   node --experimental-strip-types scripts/security-night.mjs --make-caddy <folder>
//        the real Caddyfile for the test copy (<folder>/Caddyfile): plain HTTP on localhost:8080, the server at
//        localhost:3000; every rule of the app's block (« platform ») is the real one
//   BASE=http://localhost:8080 DATABASE_URL=… node --experimental-strip-types scripts/security-night.mjs [--scoreboard github|<runs.json>] [--out <file>]
//        the exam; --scoreboard github reads build.yml's runs on main (GITHUB_REPOSITORY, GH_TOKEN; workflow
//        permission actions: read); without --scoreboard the scoreboard is not read (a local run)
// A red point: what and where, exit 1 (the workflow turns red). The report (--out, JSON) says each point's state and
// « N of 27 known checks passed — not a guarantee » (read by P1-03f). Rollback: delete .github/workflows/security-night.yml.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const exam = await import(pathToFileURL(join(ROOT, 'packages/shared/src/security-exam.ts')).href);
const { findSecrets } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/secret-scan.ts')).href);
const { EXAM_POINTS, EXAM_HEADERS, EXAM_HIDDEN_FILES, EXAM_CSP_REQUIRED, EXAM_CSP_SCRIPT_REFUSED, EXAM_NIGHT_CHECKS, EXAM_SCOREBOARD } = exam;

/** The demo shop's administrator (apps/server seed:demo; synthetic, the same as scripts/smoke-test.sh). */
export const DEMO_LOGIN = { email: 'admin@demo.pilotix.dz', password: 'demo-pilotix' };
/** An address that is never allowed to call the API from a browser. */
export const OTHER_SITE = 'https://evil.example';
/** What a stack trace or a server file looks like in an answer. */
export const STACK = /(?:^|\n|\\n)\s*at\s+(?:async\s+)?[\w$.<>\[\] ]*\(?(?:file:\/\/|\/|[A-Za-z]:\\|node:)[^\s()]*:\d+:\d+|node_modules[\\/]|[\\/](?:apps|packages)[\\/][\w./\\-]+\.(?:ts|js|mjs|cjs)\b|\.(?:ts|js|mjs|cjs):\d+:\d+/;

// ---------------------------------------------------------------------------------------------- pure checks (tested)

/** The Content-Security-Policy's problems: a required part missing, a refused script source allowed. */
export function cspProblems(csp) {
  if (!csp) return ['no Content-Security-Policy'];
  const out = [];
  const dirs = new Map();
  for (const part of String(csp).split(';')) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    if (words.length) dirs.set(words[0].toLowerCase(), words.slice(1));
  }
  for (const req of EXAM_CSP_REQUIRED) {
    const [name, ...vals] = req.split(/\s+/);
    const have = dirs.get(name) || [];
    if (!vals.every((v) => have.includes(v))) out.push(`Content-Security-Policy without « ${req} »`);
  }
  const scriptDirs = ['script-src', 'script-src-elem', 'script-src-attr'].filter((d) => dirs.has(d));
  if (!dirs.has('script-src')) scriptDirs.push(dirs.has('default-src') ? 'default-src' : 'none');
  for (const d of scriptDirs) {
    if (d === 'none') { out.push('Content-Security-Policy without script-src or default-src (any script allowed)'); continue; }
    for (const v of dirs.get(d)) {
      const low = v.toLowerCase();
      if (EXAM_CSP_SCRIPT_REFUSED.includes(low)) out.push(`${d} allows ${v}`);
    }
  }
  return out;
}

/** The security headers' problems in one answer (`get(name)` of fetch's Headers). */
export function headerProblems(headers) {
  const out = [];
  for (const [name, value] of Object.entries(EXAM_HEADERS)) {
    const got = headers.get(name);
    if (got == null) out.push(`${name} missing`);
    else if (got.trim() !== value) out.push(`${name}: « ${got} », expected « ${value} »`);
  }
  out.push(...cspProblems(headers.get('content-security-policy')));
  return out;
}

/** A stack trace or a server file in an answer's body. */
export function stackProblem(body, what) {
  const m = STACK.exec(String(body ?? ''));
  return m ? [`${what}: the answer shows the server's code (« ${m[0].trim().slice(0, 60)} »)`] : [];
}

/** Password hashes of the database: each bcrypt of cost 12 or more; none at all is a problem too (nothing was read). */
export function hashProblems(rows) {
  if (!rows.length) return ['no password hash found in the database (nothing checked)'];
  const out = [];
  for (const r of rows) {
    const m = /^\$2[aby]\$(\d\d)\$[./A-Za-z0-9]{53}$/.exec(String(r.hash ?? ''));
    if (!m) out.push(`${r.table}: a password_hash that is not bcrypt`);
    else if (Number(m[1]) < 12) out.push(`${r.table}: a bcrypt hash of cost ${m[1]} (12 or more expected)`);
  }
  return [...new Set(out)];
}

/** Key shapes in a folder of built files (one-line bundles read in pieces: secret-scan skips lines over 20 000). */
export function keysIn(dir) {
  if (!existsSync(dir)) return { files: 0, problems: [`${relative(ROOT, dir) || dir} does not exist (web app not built)`] };
  const out = [];
  let files = 0;
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(?:js|mjs|cjs|css|html|json|webmanifest|txt|map|svg|xml)$/i.test(name)) continue;
      files++;
      const text = readFileSync(p, 'utf8').replace(/[;,{}]/g, '\n');
      for (const f of findSecrets(text, relative(ROOT, p).split('\\').join('/'))) out.push(`${relative(ROOT, p)}: ${f.label} (${f.hint})`);
    }
  };
  walk(dir);
  if (!files) out.push(`${dir}: no built file to read`);
  return { files, problems: out };
}

/**
 * The scoreboard: for each point of `board`, the newest run (runs newest first) where every listed job / step ran
 * (success or failure; skipped, cancelled or missing counts for nothing). All success → pass, any failure → fail, no
 * such run → unknown.
 */
export function readScoreboard(runs, board = EXAM_SCOREBOARD) {
  const out = {};
  for (const [point, scores] of Object.entries(board)) {
    out[point] = { state: 'unknown', detail: 'no run of Pilotix CI on main where it ran' };
    for (const run of runs) {
      const got = scores.map((s) => {
        const job = (run.jobs || []).find((j) => j.name === s.job);
        if (!job) return null;
        const c = s.step ? (job.steps || []).find((st) => st.name === s.step)?.conclusion : job.conclusion;
        return c === 'success' || c === 'failure' ? c : null;
      });
      if (got.some((c) => c == null)) continue;
      const failed = scores.filter((_, i) => got[i] === 'failure').map((s) => s.step || s.job);
      out[point] = failed.length
        ? { state: 'fail', detail: `failed on ${String(run.head_sha || '').slice(0, 9)}: ${failed.join('; ')}`, run: run.html_url }
        : { state: 'pass', detail: `Pilotix CI on ${String(run.head_sha || '').slice(0, 9)}`, run: run.html_url };
      break;
    }
  }
  return out;
}

/** The score line (P1-03f shows it in Doctor). */
export function scoreLine(points) {
  const total = Object.keys(EXAM_POINTS).length;
  const passed = Object.values(points).filter((p) => p.state === 'pass').length;
  return { passed, total, line: `${passed} of ${total} known checks passed — not a guarantee` };
}

// ------------------------------------------------------------------------------------------ the night checks (I/O)

async function get(url, init = {}) {
  const r = await fetch(url, { redirect: 'manual', ...init, signal: AbortSignal.timeout(15_000) });
  return { status: r.status, headers: r.headers, body: await r.text() };
}
const json = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function login(base) {
  const r = await get(`${base}/api/auth/login`, json(DEMO_LOGIN));
  let token = null;
  try { token = JSON.parse(r.body).token; } catch {}
  if (!token) throw new Error(`the demo administrator could not log in (${r.status})`);
  return token;
}

/**
 * The night checks, each a list of problems (empty: green). `opts`: base (Caddy in front of the copy), allowedOrigin,
 * serverMain (the built server, for env-vars), databaseUrl, webDist. `only`: the checks to run (all by default).
 */
export async function nightChecks(opts, only = Object.keys(EXAM_NIGHT_CHECKS)) {
  const base = String(opts.base).replace(/\/+$/, '');
  let token;
  const tok = async () => (token ??= await login(base));
  const checks = {
    async headers() {
      const out = [];
      for (const path of ['/', '/orders']) {
        const r = await get(base + path);
        if (r.status !== 200) out.push(`${path}: answered ${r.status}, not the app page`);
        out.push(...headerProblems(r.headers).map((p) => `${path}: ${p}`));
      }
      return out;
    },
    async 'hidden-files'() {
      const out = [];
      const page = await get(base + '/');
      for (const path of [...EXAM_HIDDEN_FILES, '/assets/index.js.map', '/sw.js.map']) {
        const r = await get(base + path);
        // the real Caddyfile answers an unknown path with the app page itself (200, the same body as « / »): nothing of
        // the file is served then. Anything else but « not found » (another body, a redirect, an error) is red.
        if (r.status === 404 || r.status === 403 || r.status === 410) continue;
        if (r.status === 200 && page.status === 200 && page.body.length > 200 && r.body === page.body) continue;
        out.push(`${path}: answered ${r.status}${r.status === 200 ? ' with something else than the app page' : ''}, « not found » or the app page expected`);
      }
      return out;
    },
    async cors() {
      const pre = (origin) => get(`${base}/api/rpc/orders.list`, {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' },
      });
      const out = [];
      const other = await pre(OTHER_SITE);
      const allow = other.headers.get('access-control-allow-origin');
      if (allow === '*' || allow === OTHER_SITE) out.push(`another site (${OTHER_SITE}) may call the API: Access-Control-Allow-Origin « ${allow} »`);
      const real = await get(`${base}/api/rpc/orders.list`, { method: 'POST', headers: { origin: OTHER_SITE, authorization: `Bearer ${await tok()}`, 'content-type': 'application/json' }, body: '{}' });
      const allow2 = real.headers.get('access-control-allow-origin');
      if (allow2 === '*' || allow2 === OTHER_SITE) out.push(`another site's request is answered with Access-Control-Allow-Origin « ${allow2} »`);
      const mine = await pre(opts.allowedOrigin);
      if (mine.headers.get('access-control-allow-origin') !== opts.allowedOrigin) out.push(`the allowed address ${opts.allowedOrigin} gets no Access-Control-Allow-Origin (the check would prove nothing)`);
      return out;
    },
    async csrf() {
      const t = await tok();
      const cookie = ['token', 'pilotix_token', 'auth', 'session', 'jwt', 'access_token', 'Authorization'].map((n) => `${n}=${t}`).join('; ');
      const out = [];
      const forged = await get(`${base}/api/rpc/orders.list`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' });
      if (forged.status !== 401) out.push(`a shop action with the login in a cookie only answered ${forged.status}, 401 expected`);
      const real = await get(`${base}/api/rpc/orders.list`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: '{}' });
      // a success is any 2xx: Pilotix's actions answer 201, NestJS's own answer to a POST (the exam was red every night
      // from 14 Dec 2026 because it wanted 200 only)
      if (real.status < 200 || real.status > 299) out.push(`the same login in the Authorization header answered ${real.status}, a success (2xx) expected (the check would prove nothing)`);
      return out;
    },
    async 'admin-doors'() {
      const out = [];
      for (const [who, headers] of [['no session', {}], ["a shop administrator's session", { authorization: `Bearer ${await tok()}` }]]) {
        for (const name of ['shops.list', 'doctor']) {
          const path = name === 'doctor' ? '/api/platform/doctor' : `/api/platform/rpc/${name}`;
          const r = await get(base + path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' });
          if (r.status !== 401 && r.status !== 403) out.push(`${path} with ${who} answered ${r.status}, 401 or 403 expected`);
        }
      }
      return out;
    },
    async 'debug-off'() {
      const out = [];
      const broken = await get(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"email":' });
      out.push(...stackProblem(broken.body, 'a broken request body'));
      const t = await tok();
      for (const [name, body] of [['no.such.action', '{}'], ['orders.get', '{"id":"not-a-number"}'], ['orders.list', '{"page":{"x":[1,2]}}']]) {
        const r = await get(`${base}/api/rpc/${name}`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body });
        out.push(...stackProblem(r.body, `${name} with a wrong body`));
      }
      const wrong = await get(`${base}/api/auth/login`, json({ email: 'nobody@demo.pilotix.dz', password: 'wrong-password' }));
      out.push(...stackProblem(wrong.body, 'a wrong login'));
      return out;
    },
    async 'env-vars'() {
      return envVarProblems(opts.serverMain, opts.env || process.env);
    },
    async 'password-storage'() {
      if (!opts.databaseUrl) return ['DATABASE_URL not given (nothing checked)'];
      const require = createRequire(join(ROOT, 'packages/core/package.json'));
      const { Client } = require('pg');
      const c = new Client({ connectionString: opts.databaseUrl });
      await c.connect();
      try {
        const cols = (await c.query(`SELECT table_schema, table_name FROM information_schema.columns WHERE column_name = 'password_hash' AND table_schema NOT IN ('pg_catalog', 'information_schema')`)).rows;
        const rows = [];
        for (const { table_schema: s, table_name: t } of cols) {
          const q = `SELECT password_hash AS hash FROM "${s.replace(/"/g, '""')}"."${t.replace(/"/g, '""')}" WHERE password_hash IS NOT NULL`;
          for (const r of (await c.query(q)).rows) rows.push({ table: `${s}.${t}`, hash: r.hash });
        }
        return hashProblems(rows);
      } finally {
        await c.end();
      }
    },
    async 'keys-server-only'() {
      return keysIn(opts.webDist || join(ROOT, 'apps/web/dist')).problems;
    },
  };
  const results = {};
  for (const id of only) {
    try {
      results[id] = await checks[id]();
    } catch (e) {
      results[id] = [`could not run: ${e?.message || e}`];
    }
  }
  return results;
}

/** The secrets the CI's own server uses, written in clear in build.yml (public: production refuses them, P1-07a). */
export function ciOnlySecrets(root = ROOT) {
  const yml = readFileSync(join(root, '.github/workflows/build.yml'), 'utf8');
  const one = (name) => [...yml.matchAll(new RegExp(`^\\s+${name}: *(\\S+)[ \\t\\r]*$`, 'gm'))].map((m) => m[1]);
  return { JWT_SECRET: one('JWT_SECRET'), DATA_KEY: one('DATA_KEY') };
}

/** The built server started in production with a bad setting stops before it listens, and names the setting. */
export async function envVarProblems(serverMain, env, ci = ciOnlySecrets()) {
  if (!serverMain || !existsSync(serverMain)) return [`${serverMain || 'the built server'} not found (server not built)`];
  const cases = [
    ['JWT_SECRET too short', 'JWT_SECRET', { JWT_SECRET: 'short-secret' }],
    ['JWT_SECRET the example value', 'JWT_SECRET', { JWT_SECRET: 'dev-only-secret-change-me-0123456789abcdef' }],
    ['JWT_SECRET missing', 'JWT_SECRET', { JWT_SECRET: undefined }],
    ['DATABASE_URL missing', 'DATABASE_URL', { DATABASE_URL: undefined }],
    ...ci.JWT_SECRET.map((v) => ['JWT_SECRET the CI value of build.yml', 'JWT_SECRET', { JWT_SECRET: v }]),
    ...ci.DATA_KEY.map((v) => ['DATA_KEY the CI value of build.yml', 'DATA_KEY', { DATA_KEY: v }]),
  ];
  const out = [];
  let port = 3990;
  for (const [what, name, change] of cases) {
    const e = { ...env, NODE_ENV: 'production', PORT: String(port++), ...change };
    delete e.GH_TOKEN; // the scoreboard's read-only key never reaches the server started here
    delete e.GITHUB_TOKEN;
    for (const [k, v] of Object.entries(change)) if (v === undefined) delete e[k];
    const r = await new Promise((resolve) => {
      const p = spawn(process.execPath, [serverMain], { env: e, stdio: ['ignore', 'pipe', 'pipe'] });
      let text = '';
      p.stdout.on('data', (d) => { text += d; });
      p.stderr.on('data', (d) => { text += d; });
      const timer = setTimeout(() => { p.kill('SIGKILL'); resolve({ code: 'still running', text }); }, 20_000);
      p.on('exit', (code) => { clearTimeout(timer); resolve({ code, text }); });
    });
    if (r.code === 0 || r.code === 'still running') out.push(`${what}: the server ${r.code === 0 ? 'stopped without an error' : 'started anyway'}`);
    else if (!r.text.includes(name)) out.push(`${what}: the server stopped (${r.code}) but did not name ${name}`);
  }
  return out;
}

// --------------------------------------------------------------------------------------------------- scoreboard I/O

async function runsFromGithub() {
  const repo = process.env.GITHUB_REPOSITORY;
  const key = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!repo || !key) throw new Error('GITHUB_REPOSITORY and GH_TOKEN are needed to read the scoreboard');
  const api = (path) => fetch(`https://api.github.com/repos/${repo}/${path}`, {
    headers: { authorization: `Bearer ${key}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    signal: AbortSignal.timeout(20_000),
  }).then((r) => { if (!r.ok) throw new Error(`GitHub ${path}: ${r.status}`); return r.json(); });
  const { workflow_runs: list } = await api('actions/workflows/build.yml/runs?branch=main&event=push&status=completed&per_page=15');
  const runs = [];
  for (const run of list) {
    const { jobs } = await api(`actions/runs/${run.id}/jobs?per_page=100`);
    runs.push({ id: run.id, head_sha: run.head_sha, html_url: run.html_url, jobs: jobs.map((j) => ({ name: j.name, conclusion: j.conclusion, steps: (j.steps || []).map((s) => ({ name: s.name, conclusion: s.conclusion })) })) });
  }
  return runs;
}

// ------------------------------------------------------------------------------------------------------------- main

function makeCaddy(dir) {
  const real = readFileSync(join(ROOT, 'deploy/Caddyfile'), 'utf8');
  const site = '{$DOMAIN}, www.{$DOMAIN} {';
  const upstream = 'reverse_proxy server:3000';
  if (!real.includes(site) || !real.includes(upstream) || !real.includes('root * /srv')) throw new Error('deploy/Caddyfile changed: update scripts/security-night.mjs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'Caddyfile'), real.replace(site, 'http://localhost:8080 {').split(upstream).join('reverse_proxy localhost:3000'));
  console.log(`the real Caddyfile for the test copy: ${join(dir, 'Caddyfile')} (site at http://localhost:8080, server at localhost:3000)`);
}

async function main() {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  if (arg('--make-caddy')) return makeCaddy(arg('--make-caddy'));

  const opts = {
    base: process.env.BASE || 'http://localhost:8080',
    allowedOrigin: process.env.ALLOWED_ORIGIN || 'http://localhost:5173',
    serverMain: join(ROOT, 'apps/server/dist/main.js'),
    databaseUrl: process.env.DATABASE_URL,
    webDist: join(ROOT, 'apps/web/dist'),
  };
  const points = {};
  for (const [id, p] of Object.entries(EXAM_POINTS)) points[id] = { state: p.built ? 'not-read' : 'later', detail: p.built ? 'checked by the build' : `built by ${p.part}` };

  console.log('== night checks (local test copy, synthetic data)');
  const night = await nightChecks(opts);
  for (const [id, problems] of Object.entries(night)) {
    console.log(`${problems.length ? '✗' : '✓'} ${id}${problems.length ? '' : ''}`);
    for (const p of problems) console.log(`    ${p}`);
    for (const point of EXAM_NIGHT_CHECKS[id].points) {
      const prev = points[point];
      const fail = problems.length > 0 || prev.state === 'fail';
      points[point] = { state: fail ? 'fail' : 'pass', detail: fail ? [prev.state === 'fail' ? prev.detail : '', ...problems].filter(Boolean).join('; ') : `night check « ${id} »` };
    }
  }

  const sb = arg('--scoreboard');
  if (sb) {
    console.log('== scoreboard (Phase 1\'s own tests on main, read, not repeated)');
    let runs = [];
    let why = '';
    try {
      runs = sb === 'github' ? await runsFromGithub() : JSON.parse(readFileSync(sb, 'utf8'));
    } catch (e) {
      why = `the scoreboard could not be read: ${e?.message || e}`;
      console.log(`✗ ${why}`);
    }
    for (const [point, r0] of Object.entries(readScoreboard(runs))) {
      const r = why ? { state: 'unknown', detail: why } : r0;
      points[point] = r;
      console.log(`${r.state === 'pass' ? '✓' : '✗'} ${point}: ${r.detail}`);
    }
  }

  const score = scoreLine(points);
  const red = Object.entries(points).filter(([, p]) => p.state === 'fail' || p.state === 'unknown');
  const report = { at: new Date().toISOString(), sha: process.env.GITHUB_SHA || null, ...score, red: red.map(([id]) => id), points };
  const out = arg('--out');
  if (out) writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${score.line}${red.length ? ` — red: ${red.map(([id]) => id).join(', ')}` : ''}`);
  if (red.length) process.exit(1);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
