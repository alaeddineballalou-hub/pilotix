// Package guard (ledger P1-02a, AGENTS.md §3.11, owner 1 Dec 2026 — the « slopsquatting » video): every package or
// version that package-lock.json gains compared with a base version is checked on npm before the build goes on.
//   - a version new to the lock file: it exists on npm under that exact name and was published at least 7 days ago
//     (a security fix is never held back: when the version it replaces has a known advisory, the 7 days are waived)
//   - a package name new to the lock file: on npm for at least 30 days, at least 10,000 downloads a week, a public code
//     page (repository); fetched from the npm registry (a git link or another site: stopped)
//   - an install script (preinstall / install / postinstall): only the packages of INSTALL_SCRIPTS_ALLOWED
// Any doubt (npm does not answer, a field is missing): the build stops. The autopilot then drops the package and does
// the work without it (AGENTS.md §3.11), never a question for the owner. Nothing runs when the lock file did not change.
// Nothing is installed and no secret is read: plain reads of the public npm registry.
//   node scripts/package-guard.mjs [--base <git ref>]      (default: HEAD~1; CI gives the branch's base)
//   rollback: remove the « packages » job of .github/workflows/build.yml
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const RULES = { versionDays: 7, packageDays: 30, weeklyDownloads: 10_000 };
// packages whose install script runs today (the lock file's hasInstallScript, 13 Dec 2026): esbuild fetches its own
// program, fsevents (Mac only) and msgpackr-extract build their native part. A new one is added here only after the
// checks of AGENTS.md §3.11, in its own change.
export const INSTALL_SCRIPTS_ALLOWED = ['esbuild', 'fsevents', 'msgpackr-extract'];
const REGISTRY = 'https://registry.npmjs.org/';
const DAY = 86_400_000;

// name@version entries of a package-lock.json (v2/v3 « packages »): the workspaces' own folders and links are left out
export function lockEntries(lock) {
  const out = new Map();
  for (const [path, e] of Object.entries(lock?.packages ?? {})) {
    const at = path.lastIndexOf('node_modules/');
    if (at < 0 || e.link || e.inBundle) continue;
    const name = e.name ?? path.slice(at + 'node_modules/'.length);
    const key = `${name}@${e.version}`;
    if (!out.has(key)) out.set(key, { name, version: e.version, resolved: e.resolved ?? '', integrity: e.integrity ?? '', install: !!e.hasInstallScript, path });
  }
  return out;
}

// where a package is fetched from: the npm registry, or the origin of another site
export function siteOf(resolved) {
  if (!resolved) return '';
  if (resolved.startsWith(REGISTRY)) return 'npm';
  try { return new URL(resolved).origin; } catch { return resolved; }
}

// what the new lock file adds: versions not in the base, and among them the names the base never had
export function lockChanges(baseLock, headLock) {
  const base = lockEntries(baseLock);
  const baseNames = new Set([...base.values()].map((e) => e.name));
  const baseVersions = new Map();
  const baseSites = new Map();
  for (const e of base.values()) {
    (baseVersions.get(e.name) ?? baseVersions.set(e.name, []).get(e.name)).push(e.version);
    (baseSites.get(e.name) ?? baseSites.set(e.name, new Set()).get(e.name)).add(siteOf(e.resolved));
  }
  const added = [];
  for (const [key, e] of lockEntries(headLock)) {
    if (base.has(key)) continue;
    added.push({
      ...e, newName: !baseNames.has(e.name), replaces: baseVersions.get(e.name) ?? [],
      sameSite: !!baseSites.get(e.name)?.has(siteOf(e.resolved)),
    });
  }
  return added;
}

// 3 tries, 1.5 s then 3 s apart (a busy registry answering 429 or 5xx gets time; npm's Retry-After up to 10 s)
async function getJson(fetchFn, url, pauseMs = 1500) {
  let last;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((r) => setTimeout(r, Math.min(10_000, Math.max(pauseMs * i, last?.retry ?? 0))));
    try {
      const r = await fetchFn(url, { headers: { accept: 'application/json' } });
      if (r.status === 404) return { missing: true };
      if (r.ok) return { body: await r.json() };
      last = { text: `HTTP ${r.status}`, retry: r.status === 429 && pauseMs ? Number(r.headers?.get?.('retry-after')) * 1000 || 0 : 0 };
    } catch (e) {
      last = { text: String(e?.message ?? e) };
    }
  }
  return { error: last?.text };
}

const enc = (name) => name.replace('/', '%2f');

// every problem of the added entries, in plain words (empty = all good)
export async function checkChanges(added, { fetchFn = fetch, now = Date.now(), log = () => {}, pauseMs = 1500 } = {}) {
  const problems = [];
  const docs = new Map();
  const doc = async (name) => {
    if (!docs.has(name)) docs.set(name, await getJson(fetchFn, REGISTRY + enc(name), pauseMs));
    return docs.get(name);
  };
  for (const e of added) {
    const id = `${e.name}@${e.version}`;
    log(`  ${id}${e.newName ? ' (new package)' : ` (was ${e.replaces.join(', ')})`}`);
    if (e.install && !INSTALL_SCRIPTS_ALLOWED.includes(e.name)) {
      problems.push(`${id}: runs an install script and is not on the allowed list (INSTALL_SCRIPTS_ALLOWED)`);
    }
    if (siteOf(e.resolved) !== 'npm') {
      // a package already fetched from that same other site (SheetJS's own address): npm cannot judge it; any other
      // place than the npm registry (a git link, a new site, a package moved off npm) is stopped
      if (!e.newName && e.sameSite) { log(`    from ${siteOf(e.resolved)} as before: not on npm, not checked here`); continue; }
      problems.push(`${id}: not fetched from the npm registry (${e.resolved || 'no address'})`);
      continue;
    }
    const d = await doc(e.name);
    if (d.missing) { problems.push(`${id}: no package of that exact name on npm (a made-up name?)`); continue; }
    if (d.error) { problems.push(`${id}: npm did not answer (${d.error}): not checked, so not let in`); continue; }
    const time = d.body?.time ?? {};
    if (!d.body?.versions?.[e.version]) { problems.push(`${id}: npm has no version ${e.version}`); continue; }
    // the lock file's own words checked against npm: the same file (tarball address, fingerprint), and an install
    // script npm knows about even when the lock file does not say so
    const v = d.body.versions[e.version];
    if (v.dist?.tarball && e.resolved !== v.dist.tarball) problems.push(`${id}: the lock file fetches ${e.resolved}, npm gives ${v.dist.tarball}`);
    if (v.dist?.integrity && e.integrity && e.integrity !== v.dist.integrity) problems.push(`${id}: the lock file's fingerprint (integrity) differs from npm's`);
    const npmScript = v.hasInstallScript || ['preinstall', 'install', 'postinstall'].some((k) => v.scripts?.[k]);
    if (npmScript && !e.install && !INSTALL_SCRIPTS_ALLOWED.includes(e.name)) problems.push(`${id}: npm says it runs an install script (the lock file does not) and it is not on the allowed list`);
    const published = Date.parse(time[e.version]);
    const ageDays = (now - published) / DAY;
    if (!Number.isFinite(published)) problems.push(`${id}: npm gives no publication date`);
    else if (ageDays < RULES.versionDays) {
      const fix = await securityFix(fetchFn, e.name, e.replaces, e.version);
      if (fix === true) log(`    published ${ageDays.toFixed(1)} days ago, let in: it replaces a version with a known advisory and has none itself (security fix)`);
      else problems.push(`${id}: published ${ageDays.toFixed(1)} days ago, under ${RULES.versionDays} days${fix === null ? ' (advisories not readable)' : ''}`);
    }
    if (!e.newName) continue;
    const created = Date.parse(time.created);
    if (!Number.isFinite(created)) problems.push(`${id}: npm gives no creation date`);
    else if ((now - created) / DAY < RULES.packageDays) problems.push(`${id}: the package is ${((now - created) / DAY).toFixed(1)} days old, under ${RULES.packageDays} days`);
    const repo = d.body.repository ?? d.body.versions[e.version]?.repository;
    if (!(typeof repo === 'string' ? repo : repo?.url)) problems.push(`${id}: no public code page (no repository on npm)`);
    const dl = await getJson(fetchFn, `https://api.npmjs.org/downloads/point/last-week/${e.name}`, pauseMs);
    const n = dl.body?.downloads;
    if (typeof n !== 'number') problems.push(`${id}: weekly downloads not readable (${dl.error ?? (dl.missing ? 'not found' : 'no number')})`);
    else if (n < RULES.weeklyDownloads) problems.push(`${id}: ${n} downloads last week, under ${RULES.weeklyDownloads}`);
  }
  return problems;
}

// true = a replaced version has a known advisory on npm and the new version has none; false = not a security fix;
// null = npm did not say (then the 7 days stay)
async function securityFix(fetchFn, name, replaces, version) {
  if (!replaces.length) return false;
  const ask = async (versions) => {
    const r = await fetchFn(REGISTRY + '-/npm/v1/security/advisories/bulk', {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ [name]: versions }),
    });
    if (!r.ok) return null;
    const b = await r.json();
    return Array.isArray(b?.[name]) && b[name].length > 0;
  };
  try {
    const old = await ask(replaces);
    if (old !== true) return old;
    const now = await ask([version]);
    return now === null ? null : !now;
  } catch { return null; }
}

function gitLock(root, ref) {
  return JSON.parse(execFileSync('git', ['show', `${ref}:package-lock.json`], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }));
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const i = process.argv.indexOf('--base');
  let base = (i > 0 && process.argv[i + 1]) || '';
  // no base (a run by hand) or one git no longer has (a forced push): where this version left main, or the previous
  // main commit when it is main itself — never fewer commits than the branch carries
  const fallback = () => {
    const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
    let mb = '';
    try { mb = git('merge-base', 'HEAD', 'origin/main'); } catch {}
    return mb && mb !== git('rev-parse', 'HEAD') ? mb : 'HEAD~1';
  };
  if (!base || /^0+$/.test(base)) base = fallback();
  let baseLock;
  try { baseLock = gitLock(root, base); } catch {
    const fb = fallback();
    console.log(`base ${base} not readable; ${fb} used instead`);
    base = fb;
    baseLock = gitLock(root, base);
  }
  const headLock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const added = lockChanges(baseLock, headLock);
  console.log(`Package guard: ${added.length} package version(s) new since ${base}`);
  const problems = await checkChanges(added, { log: (s) => console.log(s) });
  if (!problems.length) { console.log('✓ every new package and version passes (AGENTS.md §3.11)'); return; }
  for (const p of problems) console.log(`✗ ${p}`);
  console.log(`::error title=Package guard::${problems.length} problem(s): ${problems.slice(0, 5).join(' | ')} — drop the package or wait (AGENTS.md §3.11)`);
  process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
