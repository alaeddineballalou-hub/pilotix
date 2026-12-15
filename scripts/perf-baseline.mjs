#!/usr/bin/env node
// Speed baseline (ledger P4-02), on LOCAL STAGING ONLY: how long the busy screens take on big made-up data, measured
// before anything is made faster (P4-03 and after compare against it). Never on pilotix.online.
//
//   bash scripts/staging-local.sh --big --keep          staging with P4-01's big made-up data (5 shops × 50,000 orders)
//   node scripts/perf-baseline.mjs                      5 runs, writes .staging/perf-<time>.json, prints the table
//   bash scripts/staging-local.sh --down                afterwards
//
// One person at a time (no load: that is R-08's load test), on the made-up shop load-1: its owner for the managers'
// screens, its first agent for the agent's own clicks. Each call is the one the page makes (same name, same input as the
// web app sends), so a number here is the server's answer time for that screen. Per run: WARMUP calls not counted, then
// SAMPLES calls one after the other; p50 / p95 per call. RUNS runs (default 5); the table gives the median of the runs'
// p95, and the lowest and highest. A call that answers an error is counted apart and kept out of the times.
// Options: RUNS (5), SAMPLES (20), WARMUP (3), SHOP (1), API (http://localhost:3100/api).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';

const API = (process.env.API || 'http://localhost:3100/api').replace(/\/+$/, '');
const host = new URL(API).hostname;
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
  console.error(`refused: ${host} is not local staging (this measure never runs on a live server)`);
  process.exit(2);
}
const RUNS = Number(process.env.RUNS || 5);
const SAMPLES = Number(process.env.SAMPLES || 20);
const WARMUP = Number(process.env.WARMUP || 3);
const SHOP = Number(process.env.SHOP || 1);
const PASS = 'demo-pilotix';
const TIMEOUT = 60_000;

const post = async (path, body) => {
  const r = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { r, j: await r.json().catch(() => ({})) };
};
// The made-up owners of seed:load have no number on their account: the login asks for it first (staging has no
// WhatsApp code, so a made-up number 0699… is saved and the login goes on), then the store when there are several.
async function login(email) {
  let { r, j } = await post('/auth/login', { email, password: PASS });
  if (r.ok && j.phone && j.ticket) ({ r, j } = await post('/auth/phone', { ticket: j.ticket, phone: `0699${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}` }));
  if (r.ok && j.pick && j.ticket && j.stores?.length) ({ r, j } = await post('/auth/pick', { ticket: j.ticket, shop: j.stores[0].id }));
  if (!r.ok || !j.token) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(j).slice(0, 200)} (did you run staging-local.sh --big?)`);
  return j.token;
}
async function call(tok, name, input) {
  const t0 = performance.now();
  try {
    const r = await fetch(`${API}/rpc/${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input ?? {}),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const body = await r.text();
    const ms = performance.now() - t0;
    let j = null;
    try { j = JSON.parse(body); } catch {}
    return { ok: r.ok, code: r.status, ms, j, body };
  } catch (e) {
    return { ok: false, code: e?.name === 'TimeoutError' ? 'timeout' : 'net', ms: performance.now() - t0, j: null, body: '' };
  }
}
const pct = (a, p) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)];
};
const median = (a) => pct(a, 0.5);

// ---------------------------------------------------------------- who, and the periods the pages send
const owner = await login(`owner@load-${SHOP}.pilotix.test`);
const agent = await login(`agent1@load-${SHOP}.pilotix.test`);
const now = new Date();
const from30 = new Date(now.getTime() - 30 * 86_400_000).toISOString();
// a new end each call (one millisecond later): the boards' short cache (board.ts › boardCache, 20 s on the server) keys
// on the input, so every call here is worked out, like a screen opened after the cache ran out
let tick = 0;
const range30 = () => ({ from: from30, to: new Date(now.getTime() + tick++).toISOString() });
const kf30 = { per: '30' };

// Orders the « common actions » work on: made-up orders of shop load-<SHOP> still to call (confirmed one by one) and
// any order to open. Read once, before the runs.
const fresh = await call(owner, 'confirmation.list', { sub: 'nouvelles', page: 1, pageSize: 3000 });
if (!fresh.ok) throw new Error(`confirmation.list: ${fresh.code} ${fresh.body.slice(0, 200)}`);
const toConfirm = (fresh.j?.rows ?? []).map((o) => o.id);
const anyList = await call(owner, 'orders.list', { page: 1, pageSize: 500 });
const toOpen = (anyList.j?.rows ?? []).map((o) => o.id);
if (!toOpen.length) throw new Error('no orders in the load shop (seed:load)');
const need = RUNS * (SAMPLES + WARMUP);
if (toConfirm.length < need) console.warn(`only ${toConfirm.length} orders still to call: orders.setConf measured on fewer samples`);
let ci = 0;
let oi = 0;

// ---------------------------------------------------------------- the screens: [page, label, who, call, input]
const DEPOT_LIST = { conf: ['confirmed'], dir: 'asc', page: 1, pageSize: 50, tickets: 'include' };
const CASES = [
  ['Confirmation', 'counts (the tabs)', owner, 'confirmation.counts', () => ({})],
  ['Confirmation', 'Nouvelles, 50 rows', owner, 'confirmation.list', () => ({ sub: 'nouvelles', sort: 'deadline', dir: 'asc', page: 1, pageSize: 50 })],
  ['Confirmation', 'En attente, 50 rows', owner, 'confirmation.list', () => ({ sub: 'attente', page: 1, pageSize: 50 })],
  ['Confirmation', 'Confirmées, 50 rows', owner, 'confirmation.list', () => ({ sub: 'confirmees', page: 1, pageSize: 50 })],
  ['Confirmation', 'Livrées, 50 rows', owner, 'confirmation.list', () => ({ sub: 'livrees', page: 1, pageSize: 50 })],
  ['Confirmation', 'search by phone', owner, 'confirmation.list', () => ({ sub: 'nouvelles', q: '0555', page: 1, pageSize: 50 })],
  ['Confirmation', 'meta', owner, 'confirmation.meta', () => ({})],
  ['Dépôt', 'counts (the tabs)', owner, 'depot.counts', () => ({})],
  ['Dépôt', 'À préparer (pick list)', owner, 'depot.pickList', () => ({})],
  ['Dépôt', 'Préparées, 50 rows', owner, 'orders.list', () => ({ ...DEPOT_LIST, follow: ['prepared'], sort: 'updated_at' })],
  ['Dépôt', 'Dispatchées, 50 rows', owner, 'orders.list', () => ({ ...DEPOT_LIST, follow: ['shipped'], taken: false, sort: 'shipped_at' })],
  ['Dépôt', 'Retours, 50 rows', owner, 'orders.list', () => ({ ...DEPOT_LIST, conf: undefined, follow: ['returning'], sort: 'updated_at' })],
  ['Statistiques', 'Tableau de bord: vue d’ensemble, 30 days', owner, 'stats.overview2', range30],
  ['Statistiques', 'Tableau de bord: confirmation, 30 days', owner, 'stats.board', () => ({ ...range30(), area: 'confirmation' })],
  ['Statistiques', 'Tableau de bord: dépôt, 30 days', owner, 'stats.board', () => ({ ...range30(), area: 'depot' })],
  ['Statistiques', 'Tableau de bord: suivi, 30 days', owner, 'stats.board', () => ({ ...range30(), area: 'suivi' })],
  ['Statistiques', 'Confirmation: overview, 30 days', owner, 'confirmation.overview', () => kf30],
  ['Statistiques', 'Confirmation: livraison, 30 days', owner, 'confirmation.delivery', () => ({ ...kf30, on: 'confirmed' })],
  ['Statistiques', 'Dépôt: statistiques, 30 days', owner, 'depot.stats', () => kf30],
  ['Common actions', 'open an order', owner, 'orders.get', () => ({ id: toOpen[oi++ % toOpen.length] })],
  ['Common actions', 'order counts (menu)', agent, 'orders.counts', () => ({})],
  ['Common actions', 'agent: next customer to call', agent, 'orders.next', () => ({ skip: [] })],
  ['Common actions', 'confirm an order', owner, 'orders.setConf', () => (ci < toConfirm.length ? { ids: [toConfirm[ci++]], status: 'confirmed' } : null)],
];

const commit = (() => {
  try {
    const sha = execFileSync('git', ['rev-parse', '--short=9', 'HEAD'], { encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--', 'apps', 'packages'], { encoding: 'utf8' }).trim();
    return dirty ? `${sha} (+ changes not committed under apps/ or packages/)` : sha;
  } catch {
    return 'unknown';
  }
})();
console.log(`speed baseline on ${API}, shop load-${SHOP}, commit ${commit}: ${RUNS} runs × ${SAMPLES} calls (${WARMUP} warm-up)`);

const result = CASES.map(([page, label, , name]) => ({ page, label, name, runs: [], errors: 0, firstError: null }));
for (let run = 1; run <= RUNS; run++) {
  for (let c = 0; c < CASES.length; c++) {
    const [, , tok, name, input] = CASES[c];
    const times = [];
    for (let k = 0; k < WARMUP + SAMPLES; k++) {
      const i = input();
      if (i === null) break;
      const r = await call(tok, name, i);
      if (r.ok && name === 'orders.next' && r.j?.id == null) result[c].empty = (result[c].empty || 0) + 1; // nothing to call: a cheap answer
      if (!r.ok) {
        result[c].errors++;
        result[c].firstError ??= `${r.code} ${r.body.slice(0, 160)}`;
        continue;
      }
      if (k >= WARMUP) times.push(r.ms);
    }
    result[c].runs.push({ n: times.length, p50: pct(times, 0.5), p95: pct(times, 0.95), max: times.length ? Math.max(...times) : null });
  }
  console.log(`run ${run}/${RUNS} done`);
}

const ms = (v) => (v == null ? '—' : `${Math.round(v)} ms`);
const lines = [
  `| Page | Screen / action | Call | p50 (median of runs) | p95 (median of runs) | p95 lowest – highest run | Calls counted | Errors |`,
  `|---|---|---|---|---|---|---|---|`,
];
for (const r of result) {
  const p95s = r.runs.map((x) => x.p95).filter((v) => v != null);
  const p50s = r.runs.map((x) => x.p50).filter((v) => v != null);
  r.p95 = median(p95s);
  r.p50 = median(p50s);
  r.p95min = p95s.length ? Math.min(...p95s) : null;
  r.p95max = p95s.length ? Math.max(...p95s) : null;
  lines.push(`| ${r.page} | ${r.label} | \`${r.name}\` | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.p95min)} – ${ms(r.p95max)} | ${r.runs.reduce((a, x) => a + x.n, 0)} | ${r.errors}${r.empty ? ` · ${r.empty} with nothing to call` : ""}${r.firstError ? ` (${r.firstError.replace(/\|/g, '/').slice(0, 80)})` : ''} |`);
}
mkdirSync('.staging', { recursive: true });
const file = `.staging/perf-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), api: API, shop: `load-${SHOP}`, commit, runs: RUNS, samples: SAMPLES, warmup: WARMUP, node: process.version, cpu: os.cpus()[0]?.model, cores: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30), result }, null, 2));
console.log(`\n${lines.join('\n')}\n\nsaved ${file}`);
