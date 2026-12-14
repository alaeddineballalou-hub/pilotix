// Security exam, the real site's checks (ledger P1-03e, fix 4 of P1-03, ROADMAP Phase 1 item 10): once a night, a few
// plain GET requests to pilotix.online, to see what anyone on the internet sees: the security headers of the app's pages,
// plain HTTP sent to HTTPS, and the files that must never be served (/.env, /.git/config, /backup.sql, source maps).
// A plain system, no AI. What each check expects lives in packages/shared/src/security-exam.ts (EXAM_REAL_SITE,
// EXAM_REAL_CHECKS and the lists they read), in one place with the night exam's (P1-03d).
//
// It only reads. Every request goes through readOnlyReader below: GET only, no body, no cookie, no login, no key,
// redirects never followed, each marked by EXAM_REAL_SITE.marker and userAgent, only the site's own address, at most
// EXAM_REAL_SITE.maxRequests in all. scripts/security-real-test.mjs proves it on a made-up site.
//
//   node --experimental-strip-types scripts/security-real.mjs [--out <file>]
// A red point: what and where, exit 1 (the workflow turns red). The report (--out, JSON) says each point's state
// (pass / fail / unknown: Cloudflare asked for a robot check or the site did not answer) for P1-03f.
// Rollback: delete .github/workflows/security-real.yml.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { EXAM_REAL_SITE, EXAM_REAL_CHECKS, EXAM_HIDDEN_FILES } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/security-exam.ts')).href);
const { headerProblems } = await import(pathToFileURL(join(ROOT, 'scripts/security-night.mjs')).href);

/** Cloudflare showed its robot check instead of the page: nothing was proven either way. */
class NotAnswered extends Error {}

/**
 * The only way this script reaches a site: GET, nothing sent but the marker, never a redirect followed, only `base`'s
 * and `httpBase`'s addresses, at most `max` requests. `log` keeps every path asked for.
 */
export function readOnlyReader({ base, httpBase, max = EXAM_REAL_SITE.maxRequests }) {
  const allowed = new Set([new URL(base).origin, new URL(httpBase).origin]);
  const log = [];
  async function read(url) {
    const u = new URL(url);
    if (!allowed.has(u.origin)) throw new Error(`${u.origin} is not the site (only ${[...allowed].join(', ')})`);
    if (log.length >= max) throw new Error(`more than ${max} requests: stopped`);
    log.push(u.origin + u.pathname);
    const r = await fetch(u.href, {
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      headers: { [EXAM_REAL_SITE.marker.name]: EXAM_REAL_SITE.marker.value, 'user-agent': EXAM_REAL_SITE.userAgent },
      signal: AbortSignal.timeout(20_000),
    });
    const body = await r.text();
    if (r.headers.get('cf-mitigated') === 'challenge') throw new NotAnswered(`${u.pathname}: Cloudflare asked for a robot check (${r.status})`);
    return { status: r.status, headers: r.headers, body };
  }
  return { read, log };
}

/** The app's own script files named by a page (`<script src="/assets/….js">` or `"./assets/…"`, as Vite writes it), in the page's order. */
export function scriptsOf(html) {
  const out = [];
  for (const m of String(html ?? '').matchAll(/<script\b[^>]*\bsrc=["'](?:\.\/|\/)(assets\/[^"'?#]+\.m?js)["']/gi)) if (!out.includes('/' + m[1])) out.push('/' + m[1]);
  return out;
}

const NOT_FOUND = new Set([403, 404, 410]);
/** « not found », or the app page itself (an HTML answer naming the same scripts as « / »): nothing of the file. */
function servesNothing(r, page) {
  if (NOT_FOUND.has(r.status)) return true;
  if (r.status !== 200 || page.status !== 200) return false;
  if (r.body === page.body && page.body.length > 200) return true;
  const sig = scriptsOf(page.body);
  return /text\/html/i.test(r.headers.get('content-type') || '') && sig.length > 0 && scriptsOf(r.body).join(' ') === sig.join(' ');
}

/**
 * The real site's checks (EXAM_REAL_CHECKS), each { state: pass | fail | unknown, problems }. `opts`: base (the site
 * in https), httpBase (the same site in plain http). `only`: the checks to run (all by default).
 */
export async function realChecks(opts, only = Object.keys(EXAM_REAL_CHECKS)) {
  const base = String(opts.base).replace(/\/+$/, '');
  const httpBase = String(opts.httpBase ?? base.replace(/^https:/, 'http:')).replace(/\/+$/, '');
  const reader = readOnlyReader({ base, httpBase, max: opts.max });
  const { read } = reader;
  let home;
  const page = async () => (home ??= await read(base + '/'));
  const checks = {
    async https() {
      const r = await read(httpBase + '/');
      const to = r.headers.get('location') || '';
      const want = `https://${new URL(base).host}/`;
      if (![301, 302, 307, 308].includes(r.status)) return [`${httpBase}/ answered ${r.status}, a redirect to ${want} expected`];
      if (!to.startsWith(want)) return [`${httpBase}/ sends to « ${to} », ${want} expected`];
      return [];
    },
    async headers() {
      const out = [];
      for (const path of EXAM_REAL_SITE.pages) {
        const r = path === '/' ? await page() : await read(base + path);
        if (r.status !== 200) out.push(`${path}: answered ${r.status}, not the app page`);
        out.push(...headerProblems(r.headers).map((p) => `${path}: ${p}`));
      }
      return out;
    },
    async 'hidden-files'() {
      const out = [];
      const p = await page();
      if (p.status !== 200) return [`/: answered ${p.status}, the app page is needed to compare`];
      for (const path of EXAM_HIDDEN_FILES) {
        const r = await read(base + path);
        if (!servesNothing(r, p)) out.push(`${path}: answered ${r.status}${r.status === 200 ? ' with something else than the app page' : ''}, « not found » or the app page expected`);
      }
      return out;
    },
    async 'hidden-sourcemaps'() {
      const out = [];
      const p = await page();
      if (p.status !== 200) return [`/: answered ${p.status}, the app page is needed to find its scripts`];
      const scripts = scriptsOf(p.body);
      if (!scripts.length) out.push('/: the app page names no script under /assets/ (nothing to compare)');
      const maps = [...EXAM_REAL_SITE.maps];
      for (const src of scripts.slice(0, EXAM_REAL_SITE.scripts)) {
        const r = await read(base + src);
        if (r.status !== 200) out.push(`${src}: named by the page but answered ${r.status}`);
        else if (/[#@]\s*sourceMappingURL\s*=/.test(r.body)) out.push(`${src}: points browsers to a source map (sourceMappingURL)`);
        if (!maps.includes(`${src}.map`)) maps.push(`${src}.map`);
      }
      for (const path of maps) {
        const r = await read(base + path);
        if (!servesNothing(r, p)) out.push(`${path}: answered ${r.status}, « not found » expected`);
      }
      return out;
    },
  };
  const results = {};
  for (const id of only) {
    try {
      const problems = await checks[id]();
      results[id] = { state: problems.length ? 'fail' : 'pass', problems };
    } catch (e) {
      results[id] = { state: 'unknown', problems: [e instanceof NotAnswered ? e.message : `could not run: ${e?.message || e}`] };
    }
  }
  return { results, requests: reader.log };
}

/** Each exam point's state from the checks that read it: one fail → fail; else one unknown → unknown; else pass. */
export function pointsOf(results) {
  const points = {};
  for (const [id, r] of Object.entries(results)) {
    for (const point of EXAM_REAL_CHECKS[id].points) {
      const prev = points[point] || { state: 'pass', detail: [] };
      const rank = { pass: 0, unknown: 1, fail: 2 };
      points[point] = {
        state: rank[r.state] > rank[prev.state] ? r.state : prev.state,
        detail: [...prev.detail, ...(r.problems.length ? r.problems : [`real site « ${id} »`])],
      };
    }
  }
  for (const p of Object.values(points)) p.detail = p.detail.join('; ');
  return points;
}

async function main() {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  console.log(`== the real site's checks (${EXAM_REAL_SITE.base}, GET only, marked « ${EXAM_REAL_SITE.marker.name}: ${EXAM_REAL_SITE.marker.value} »)`);
  const { results, requests } = await realChecks({ base: EXAM_REAL_SITE.base });
  for (const [id, r] of Object.entries(results)) {
    console.log(`${r.state === 'pass' ? '✓' : '✗'} ${id}${r.state === 'unknown' ? ' (unknown)' : ''}`);
    for (const p of r.problems) console.log(`    ${p}`);
  }
  const points = pointsOf(results);
  const red = Object.entries(points).filter(([, p]) => p.state !== 'pass').map(([id]) => id);
  const report = { at: new Date().toISOString(), site: EXAM_REAL_SITE.base, sha: process.env.GITHUB_SHA || null, requests: requests.length, red, points };
  const out = arg('--out');
  if (out) writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${requests.length} GET requests; ${red.length ? `red: ${red.join(', ')}` : 'every point green on the real site'}`);
  if (red.length) process.exit(1);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
