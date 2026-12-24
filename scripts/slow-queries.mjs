#!/usr/bin/env node
// The slowest database queries of the busy screens (ledger S-06), on LOCAL STAGING ONLY, big made-up data (P4-01).
//
//   docker run … postgres:16-alpine -c shared_preload_libraries=pg_stat_statements     (docs/slow-queries.md)
//   bash scripts/staging-local.sh --big --keep
//   node scripts/slow-queries.mjs                 about 1 minute; writes .staging/slow-<time>.json and .md
//
// 1) pg_stat_statements emptied, then every screen of perf-baseline.mjs called CALLS times: the 20 queries that took the
//    most time per call. 2) auto_explain on for the app's connections and each screen called once more: the real plans
//    (ANALYZE, BUFFERS) with the app's own role and shop filter. 3) the indexes of orders / order_events never read.
// Options: CALLS (5), SHOP (1), TOP (20), API (http://localhost:3100/api), PG (container pilotix-staging-pg).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const API = (process.env.API || 'http://localhost:3100/api').replace(/\/+$/, '');
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(API).hostname)) {
  console.error('refused: not local staging (this measure never runs on a live server)');
  process.exit(2);
}
const PG = process.env.PG || 'pilotix-staging-pg';
const CALLS = Number(process.env.CALLS || 5);
const TOP = Number(process.env.TOP || 20);
const SHOP = Number(process.env.SHOP || 1);
const psql = (sql) => execFileSync('docker', ['exec', '-i', PG, 'psql', '-U', 'pilotix', '-d', 'pilotix', '-v', 'ON_ERROR_STOP=1', '-qtA'], { input: sql, encoding: 'utf8', maxBuffer: 1 << 28 }).trim();
const json = (sql) => JSON.parse(psql(`SELECT coalesce(json_agg(t), '[]') FROM (${sql}) t`));

const post = async (path, body, tok) => {
  const r = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  return { ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) };
};
async function login(email) {
  let a = await post('/auth/login', { email, password: 'demo-pilotix' });
  if (a.ok && a.j.phone && a.j.ticket) a = await post('/auth/phone', { ticket: a.j.ticket, phone: `0699${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}` });
  if (a.ok && a.j.pick && a.j.ticket && a.j.stores?.length) a = await post('/auth/pick', { ticket: a.j.ticket, shop: a.j.stores[0].id });
  if (!a.ok || !a.j.token) throw new Error(`login ${email}: ${a.status} ${JSON.stringify(a.j).slice(0, 200)}`);
  return a.j.token;
}
const owner = await login(`owner@load-${SHOP}.pilotix.test`);
const agent = await login(`agent1@load-${SHOP}.pilotix.test`);
const now = Date.now();
let tick = 0; // a new end each call: the boards' 20 s cache never answers
const range30 = () => ({ from: new Date(now - 30 * 86_400_000).toISOString(), to: new Date(now + tick++).toISOString() });
const depot = { conf: ['confirmed'], dir: 'asc', page: 1, pageSize: 50, tickets: 'include' };
const some = (await post('/rpc/orders.list', { page: 1, pageSize: 50 }, owner)).j.rows ?? [];
const calls = await post('/rpc/confirmation.list', { sub: 'nouvelles', page: 1, pageSize: 200 }, owner);
const toConfirm = (calls.j.rows ?? []).map((o) => o.id);
const phone = some[0]?.phone ?? '0555000000';
let oi = 0;
const CASES = [
  ['Confirmation: counts', owner, 'confirmation.counts', () => ({})],
  ['Confirmation: Nouvelles', owner, 'confirmation.list', () => ({ sub: 'nouvelles', sort: 'deadline', dir: 'asc', page: 1, pageSize: 50 })],
  ['Confirmation: En attente', owner, 'confirmation.list', () => ({ sub: 'attente', page: 1, pageSize: 50 })],
  ['Confirmation: Confirmées', owner, 'confirmation.list', () => ({ sub: 'confirmees', page: 1, pageSize: 50 })],
  ['Confirmation: Livrées', owner, 'confirmation.list', () => ({ sub: 'livrees', page: 1, pageSize: 50 })],
  ['Confirmation: search 0555', owner, 'confirmation.list', () => ({ sub: 'nouvelles', q: '0555', page: 1, pageSize: 50 })],
  ['Commandes: all', owner, 'orders.list', () => ({ page: 1, pageSize: 50 })],
  ['Commandes: search a phone', owner, 'orders.list', () => ({ q: phone, page: 1, pageSize: 50 })],
  ['Dépôt: counts', owner, 'depot.counts', () => ({})],
  ['Dépôt: pick list', owner, 'depot.pickList', () => ({})],
  ['Dépôt: Préparées', owner, 'orders.list', () => ({ ...depot, follow: ['prepared'], sort: 'updated_at' })],
  ['Dépôt: Dispatchées', owner, 'orders.list', () => ({ ...depot, follow: ['shipped'], taken: false, sort: 'shipped_at' })],
  ['Dépôt: Retours', owner, 'orders.list', () => ({ ...depot, conf: undefined, follow: ['returning'], sort: 'updated_at' })],
  ['Suivi: counts', owner, 'suivi.counts', () => ({})],
  ...['enlivraison', 'alertes', 'alertes_new', 'annules', 'livres', 'resolus'].map((tab) => [`Suivi: ${tab}`, owner, 'suivi.list', () => ({ tab, page: 1, pageSize: 50 })]),
  ['Suivi: statistiques', owner, 'suivi.stats', () => ({ per: '30' })],
  ['Stats: overview2', owner, 'stats.overview2', range30],
  ['Stats: board confirmation', owner, 'stats.board', () => ({ ...range30(), area: 'confirmation' })],
  ['Stats: board dépôt', owner, 'stats.board', () => ({ ...range30(), area: 'depot' })],
  ['Stats: board suivi', owner, 'stats.board', () => ({ ...range30(), area: 'suivi' })],
  ['Stats: confirmation.overview', owner, 'confirmation.overview', () => ({ per: '30' })],
  ['Stats: confirmation.delivery', owner, 'confirmation.delivery', () => ({ per: '30', on: 'confirmed' })],
  ['Stats: depot.stats', owner, 'depot.stats', () => ({ per: '30' })],
  ['Open an order', owner, 'orders.get', () => ({ id: some[oi++ % some.length].id })],
  ['Menu counts (agent)', agent, 'orders.counts', () => ({})],
  ['Next customer (agent)', agent, 'orders.next', () => ({ skip: [] })],
  ['Confirm an order', owner, 'orders.setConf', () => ({ ids: [toConfirm.shift()], status: 'confirmed' })],
];
const errors = [];
const times = {};
async function round(n) {
  for (const [label, tok, name, input] of CASES)
    for (let k = 0; k < n; k++) {
      const t = performance.now();
      const r = await post(`/rpc/${name}`, input(), tok);
      (times[label] ??= []).push(performance.now() - t);
      if (!r.ok) errors.push(`${label}: ${r.status} ${JSON.stringify(r.j).slice(0, 160)}`);
    }
}
await round(1); // warm
for (const k of Object.keys(times)) delete times[k];
psql('CREATE EXTENSION IF NOT EXISTS pg_stat_statements; SELECT pg_stat_statements_reset();');
await round(CALLS);
const top = json(`SELECT s.queryid::text id, s.calls, round(s.mean_exec_time::numeric, 1)::float ms, round(s.total_exec_time::numeric)::float total,
  round((s.rows / s.calls)::numeric)::float rows, ((s.shared_blks_hit + s.shared_blks_read) / s.calls)::float blocks, s.query
  FROM pg_stat_statements s WHERE s.query !~* 'pg_stat|^(BEGIN|COMMIT|SET|SELECT set_config)' ORDER BY s.mean_exec_time DESC LIMIT ${TOP}`);

// the real plans: auto_explain for the app's connections only while each screen is called once
const since = new Date(Date.now() - 1000).toISOString();
let log = '';
const settingsOff = () =>
  psql(`${['session_preload_libraries', 'auto_explain.log_min_duration', 'auto_explain.log_analyze', 'auto_explain.log_buffers', 'auto_explain.log_verbose', 'auto_explain.log_timing', 'compute_query_id'].map((k) => `ALTER DATABASE pilotix RESET ${k};`).join(' ')} SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'pilotix' AND pid <> pg_backend_pid();`);
// stopped by hand in the middle: the settings go too
process.on('SIGINT', () => {
  settingsOff();
  process.exit(130);
});
try {
  psql(`ALTER DATABASE pilotix SET session_preload_libraries = 'auto_explain'; ALTER DATABASE pilotix SET auto_explain.log_min_duration = 5;
    ALTER DATABASE pilotix SET auto_explain.log_analyze = on; ALTER DATABASE pilotix SET auto_explain.log_buffers = on; ALTER DATABASE pilotix SET compute_query_id = on;
    ALTER DATABASE pilotix SET auto_explain.log_verbose = on; ALTER DATABASE pilotix SET auto_explain.log_timing = off;
    SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'pilotix' AND pid <> pg_backend_pid();`);
  await new Promise((r) => setTimeout(r, 1500));
  await post('/rpc/orders.counts', {}, agent).catch(() => null); // the first call may meet a closed connection
  await round(1);
  log = execFileSync('sh', ['-c', `docker logs --since "$1" "$2" 2>&1`, 'x', since, PG], { encoding: 'utf8', maxBuffer: 1 << 29 });
} finally {
  settingsOff();
}
const plans = {};
for (const b of log.split(/(?=^\d{4}-\d\d-\d\d [\d:.]+ \w+ \[\d+\])/m)) {
  const id = b.match(/Query Identifier: (-?\d+)/)?.[1];
  if (id && !plans[id]) plans[id] = b;
}
const fullScans = {};
for (const [id, b] of Object.entries(plans)) {
  const hit = [...b.matchAll(/Seq Scan on public\.(orders|order_events)\b/g)].map((m) => m[1]);
  if (hit.length) fullScans[id] = [...new Set(hit)];
}
const indexes = json(`SELECT s.relname AS "table", s.indexrelname AS name, s.idx_scan::int scans, pg_relation_size(s.indexrelid)::float bytes, pg_get_indexdef(s.indexrelid) def, i.indisunique uniq
  FROM pg_stat_user_indexes s JOIN pg_index i USING (indexrelid) WHERE s.relname ~ '^(orders|order_events|order_items|customers)(_|$)' ORDER BY s.idx_scan, bytes DESC`);
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const screens = Object.entries(times).map(([label, a]) => ({ label, ms: Math.round(med(a.slice(0, CALLS))) }));
mkdirSync('.staging', { recursive: true });
const file = `.staging/slow-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(file, JSON.stringify({ calls: CALLS, screens, top: top.map((t) => ({ ...t, plan: plans[t.id] ?? null, fullScan: fullScans[t.id] ?? null })), plans, fullScans, indexes, errors }, null, 1));
console.log(screens.map((s) => `${String(s.ms).padStart(5)} ms  ${s.label}`).join('\n'));
console.log('\n   mean ms  calls  blocks   full scan          query');
for (const t of top) console.log(`${String(t.ms).padStart(10)} ${String(t.calls).padStart(6)} ${String(t.blocks).padStart(7)}   ${(fullScans[t.id] ?? (plans[t.id] ? ['-'] : ['?'])).join(',').padEnd(18)} ${t.query.replace(/\s+/g, ' ').slice(0, 130)}`);
if (errors.length) console.log(`\nerrors: ${errors.length}\n${errors.slice(0, 5).join('\n')}`);
console.log(`\nsaved ${file}`);
