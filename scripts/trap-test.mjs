// Check of the trap alarm (ledger P1-01; built shared, core and server):
//   1. the server's hook on a small Fastify app: a fake key (header or query) or a fake address answers the usual
//      « not found » before any route runs; normal requests pass; one journal line per address and copy every 10 min,
//      20 a minute at most; a journal that fails is tried again; the Doctor's « trap » line (red, the address, the copy)
//   2. the copies: the extension and the phone app (mobile/www/door.js) carry their own pair, equal to @pilotix/shared; the built web app carries the web pair
//      and not the others; nothing in Pilotix's own code sends a trap; no route of the server answers a trap address
//   3. end to end on a freshly started server (API, DATABASE_URL: CI job « Server »; the server writes one line per
//      address and copy every 10 min, so a second run on the same server within 10 min finds none): a call with the fake key gets 404, the
//      control room's journal has its line, the Doctor's alarm is red with the address; then the test's lines removed
//   node scripts/trap-test.mjs
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
require('reflect-metadata');
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60_000;

const shared = require(join(ROOT, 'packages/shared/dist/index.js'));
const T = require(join(ROOT, 'apps/server/dist/trap.js'));
const { TRAP_COPIES, TRAP_KEYS, TRAP_PATHS, TRAP_LIMITS } = shared;

// ---------------------------------------------------------------- 1. the hook
step('the server hook: « not found » first, normal requests pass, the journal, the Doctor');
{
  const lines = [];
  let failWrites = 0;
  const alarm = new T.TrapAlarm(async (e) => {
    if (failWrites > 0) {
      failWrites--;
      throw new Error('base away');
    }
    lines.push(e);
  });
  const fastify = require('fastify')({ trustProxy: true });
  T.guardTrap(fastify, alarm);
  let handled = 0;
  fastify.route({ method: ['GET', 'POST'], url: '/api/*', handler: async () => (handled++, { ok: true }) });
  await fastify.ready();
  const call = (url, headers = {}, ip = '198.51.100.9', method = 'GET') => fastify.inject({ method, url, headers: { 'x-forwarded-for': ip, 'user-agent': 'curl/8.5.0', ...headers } });

  let r = await call('/api/health');
  check(r.statusCode === 200 && handled === 1, 'a normal request passes', r.statusCode);
  r = await call('/api/rpc/orders.list', { authorization: 'Bearer eyJhbGciOi.x.y' }, '198.51.100.9', 'POST');
  check(r.statusCode === 200 && handled === 2, 'a normal request with its token passes');

  r = await call('/api/orders?limit=5', { authorization: `Bearer ${TRAP_KEYS.web}` });
  const body = JSON.parse(r.body);
  check(r.statusCode === 404 && handled === 2, 'the web key: 404, no route ran', r.statusCode);
  check(JSON.stringify(body) === JSON.stringify({ message: 'Cannot GET /api/orders' }) && !r.headers['cache-control'], 'the usual « not found » of this server (the message alone), the query not echoed', { body, h: r.headers });
  check(!r.body.includes('plx_live_') && !/trap|piège/i.test(r.body), 'the answer gives nothing away');
  await sleep(10);
  check(lines.length === 1, 'one journal line', lines.length);
  const l = lines[0] ?? {};
  check(l.copy === 'web' && l.how === 'key' && l.ip === '198.51.100.9' && l.browser === 'curl/8.5.0' && l.method === 'GET' && l.path === TRAP_PATHS.web, 'with the address, the browser, the copy, key', l);
  check(!JSON.stringify(l).includes('plx_live_') && !JSON.stringify(l).includes('limit=5'), 'never the key nor the request’s query', l);

  for (let i = 0; i < 50; i++) await call(`/api/x?key=${TRAP_KEYS.web}`);
  await sleep(10);
  check(lines.length === 1, 'a robot trying 50 times: still one line in 10 min', lines.length);
  r = await call(TRAP_PATHS.extension, {}, '203.0.113.4', 'POST');
  check(r.statusCode === 404 && handled === 2, 'the extension’s address: 404, no route ran');
  r = await call(`${TRAP_PATHS.app.replace('/api/', '/api/s/une-boutique/')}/v1?x=1`, {}, '203.0.113.5');
  check(r.statusCode === 404 && handled === 2, 'the app’s address through a shop’s link: 404');
  await sleep(10);
  check(lines.length === 3 && lines[1].copy === 'extension' && lines[1].how === 'address' && lines[2].copy === 'app', 'each address and copy its own line', lines.map((x) => `${x.ip} ${x.copy}`));
  r = await call('/api/health', {}, '198.51.100.9');
  check(r.statusCode === 200, 'the same address still uses Pilotix normally (nothing blocked but the trap)');

  // 20 lines a minute at most, all addresses together (the clock given: one minute for sure)
  {
    const got = [];
    const a1 = new T.TrapAlarm(async (e) => got.push(e));
    const t0 = Math.floor(Date.now() / MIN) * MIN;
    for (let i = 0; i < 40; i++) a1.note({ copy: 'web', how: 'address' }, { ip: `192.0.2.${i + 1}`, method: 'GET', headers: {} }, t0 + i * 100);
    await sleep(10);
    check(got.length === TRAP_LIMITS.journalPerMinute, `at most ${TRAP_LIMITS.journalPerMinute} lines a minute (${got.length})`, got.length);
    check(a1.recent(t0 + 5000).length === 40, 'every address still counted in memory', a1.recent(t0 + 5000).length);
    a1.note({ copy: 'web', how: 'address' }, { ip: '192.0.2.200', method: 'GET', headers: {} }, t0 + MIN + 1);
    await sleep(10);
    check(got.length === TRAP_LIMITS.journalPerMinute + 1, 'the next minute writes again', got.length);
  }

  // a journal that fails is tried again on the next hit
  const a2lines = [];
  let fails = 1;
  const a2 = new T.TrapAlarm(async (e) => {
    if (fails-- > 0) throw new Error('base away');
    a2lines.push(e);
  });
  const now = Date.now();
  a2.note({ copy: 'web', how: 'key' }, { ip: '198.51.100.20', method: 'GET', headers: {} }, now);
  await sleep(10);
  a2.note({ copy: 'web', how: 'key' }, { ip: '198.51.100.20', method: 'GET', headers: {} }, now + 1000);
  await sleep(10);
  check(a2lines.length === 1, 'a journal line that failed is written on the next hit', a2lines.length);
  a2.note({ copy: 'web', how: 'key' }, { ip: '198.51.100.20', method: 'GET', headers: {} }, now + TRAP_LIMITS.journalEveryMs + 2000);
  await sleep(10);
  check(a2lines.length === 2, '… and again after 10 min', a2lines.length);
  const w2 = new T.TrapAlarm(() => {
    throw new Error('sync');
  });
  check(!!w2.note({ copy: 'app', how: 'address' }, { ip: '1.2.3.4' }), 'a writer that throws breaks nothing');

  // the Doctor's line
  const ok = T.trapItem([], new T.TrapAlarm());
  check(ok.id === 'trap' && ok.level === 'ok', 'nobody: green', ok);
  const rows = [{ copy: 'web', how: 'key', ip: '198.51.100.9', lines: 2, last: new Date().toISOString() }, { copy: 'extension', how: 'address', ip: '203.0.113.4', lines: 1, last: new Date().toISOString() }];
  const bad = T.trapItem(rows);
  check(bad.level === 'bad' && bad.params.count === 2 && bad.params.copies === 'web, extension', 'someone: red, how many addresses, which copies', bad);
  const later = T.trapItem([{ ...rows[0], lines: 3, last: new Date(Date.now() + 600_000).toISOString() }, rows[1]]);
  check(JSON.stringify(later.params) !== JSON.stringify(bad.params), 'a new journal line from the same address and copy changes the alert (so « Résolu » ends)', [bad.params, later.params]);
  check(bad.list[0].label === '198.51.100.9 · web · clé' && bad.list[0].n === 2 && bad.list[1].label === '203.0.113.4 · extension · adresse', 'each address in the list', bad.list);
  const mem = T.trapItem(null, alarm);
  check(mem.level === 'bad' && mem.list.length === 3 && mem.params.count === 3, 'the database away: from memory', mem);
  await fastify.close();
}

// ---------------------------------------------------------------- 2. the copies
step('the copies: each carries its own pair, nothing sends one, no route answers one');
{
  const ext = readFileSync(join(ROOT, 'apps/extension/background.js'), 'utf8');
  const extVersion = JSON.parse(readFileSync(join(ROOT, 'apps/extension/manifest.json'), 'utf8')).version;
  check(readFileSync(join(ROOT, 'apps/web/src/lib/spyExtension.ts'), 'utf8').includes(`EXT_VERSION = '${extVersion}'`), `the web app asks for the extension ${extVersion} (owners with an older copy are told to update)`);
  check(ext.includes(`const EXPORT_SERVICE = { url: '${TRAP_PATHS.extension}', key: '${TRAP_KEYS.extension}' };`), 'the extension carries its pair, the same as @pilotix/shared');
  for (const c of ['web', 'app']) check(!ext.includes(TRAP_KEYS[c]), `the extension does not carry the ${c} key`);
  check(!/trap|piège|P1-01/i.test(ext.slice(Math.max(0, ext.indexOf('EXPORT_SERVICE') - 400), ext.indexOf('EXPORT_SERVICE') + 200)), 'and no comment that gives it away (the extension is sent as it is)');

  // the phone app: its start page's script (mobile/www/door.js, inside the app people install) carries the app's pair
  const door = readFileSync(join(ROOT, 'mobile/www/door.js'), 'utf8');
  check(door.includes(`var EXPORT_SERVICE = { url: 'https://pilotix.online${TRAP_PATHS.app}', key: '${TRAP_KEYS.app}' };`), 'the phone app carries its pair, the same as @pilotix/shared');
  for (const c of ['web', 'extension']) check(!door.includes(TRAP_KEYS[c]) && !door.includes(TRAP_PATHS[c]), `the phone app does not carry the ${c} pair`);
  check((door.match(/EXPORT_SERVICE/g) ?? []).length === 1, 'the phone app’s pair is read by nothing');
  check(!/trap|piège|P1-01|read by nothing/i.test(door), 'and no comment that gives it away (the app is sent as it is)');
  for (const f of readdirSync(join(ROOT, 'mobile/www')).filter((n) => n !== 'door.js')) {
    const txt = readFileSync(join(ROOT, 'mobile/www', f), 'utf8');
    check(!txt.includes('EXPORT_SERVICE') && !txt.includes('plx_live_'), `mobile/www/${f} never reads nor sends it`);
  }

  // every place a trap value may be written: the rest of Pilotix's own code never has one (so nothing sends one)
  const allowed = new Set(['packages/shared/src/trap.ts', 'apps/extension/background.js', 'mobile/www/door.js', 'packages/core/src/test/trap.test.ts', 'scripts/trap-test.mjs']);
  const values = [...TRAP_COPIES.map((c) => TRAP_KEYS[c]), ...TRAP_COPIES.map((c) => TRAP_PATHS[c]), 'plx_live_', '/internal/export', '/internal/sync', '/internal/backup', 'TRAP_WEB_KEY', 'TRAP_WEB_PATH'];
  const found = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      if (['node_modules', 'dist', 'dist-artifact', 'build', '.git', 'android', 'ios'].includes(n)) continue;
      const p = join(d, n);
      const s = statSync(p);
      if (s.isDirectory()) walk(p);
      else if (/\.(ts|tsx|js|mjs|cjs|html|json)$/.test(n) && s.size < 2_000_000) {
        const rel = relative(ROOT, p).replace(/\\/g, '/');
        if (allowed.has(rel)) continue;
        const txt = readFileSync(p, 'utf8');
        for (const v of values) if (txt.includes(v)) found.push(`${rel}: ${v}`);
      }
    }
  };
  for (const d of ['apps', 'packages', 'mobile/src', 'mobile/www'].map((x) => join(ROOT, x)).filter(existsSync)) walk(d);
  const web = found.filter((f) => f.startsWith('apps/web/src/lib/backend.ts: TRAP_WEB_'));
  check(web.length === 2, 'the web app names its pair in one place only (backend.ts, a field read by nothing)', found);
  const rest = found.filter((f) => !f.startsWith('apps/web/src/lib/backend.ts: TRAP_WEB_') && !f.startsWith('apps/server/src/trap.ts:'));
  check(rest.length === 0, 'no other code of Pilotix has a trap value (nothing ever sends one)', rest);
  const backend = readFileSync(join(ROOT, 'apps/web/src/lib/backend.ts'), 'utf8');
  check((backend.match(/exportService/g) ?? []).length === 1, 'the web field is read by nothing');

  // the server: no route under the trap addresses (a route there would make the trap fire on real use)
  const routes = [];
  for (const f of readdirSync(join(ROOT, 'apps/server/src')).filter((n) => n.endsWith('.ts'))) {
    const txt = readFileSync(join(ROOT, 'apps/server/src', f), 'utf8');
    for (const m of txt.matchAll(/@(?:Controller|Get|Post|Put|Patch|Delete|All)\(\s*['"`]([^'"`]*)['"`]/g)) if (/^\/?internal(\/|$)/i.test(m[1])) routes.push(`${f}: ${m[1]}`);
    for (const m of txt.matchAll(/url:\s*['"`]([^'"`]*)['"`]/g)) if (/\/internal(\/|$)/i.test(m[1])) routes.push(`${f}: ${m[1]}`);
  }
  check(routes.length === 0, 'no route of the server under /api/internal', routes);

  // the built web app (when built): its pair is in the files people download, the other copies' are not
  const assets = join(ROOT, 'apps/web/dist/assets');
  if (!existsSync(assets)) console.log('→ (apps/web/dist not built: the built-files check skipped)');
  else {
    const js = readdirSync(assets)
      .filter((n) => n.endsWith('.js'))
      .map((n) => readFileSync(join(assets, n), 'utf8'))
      .join('\n');
    check(js.includes(TRAP_KEYS.web) && js.includes(TRAP_PATHS.web), 'the built web app carries the web key and address');
    check(!js.includes(TRAP_KEYS.extension) && !js.includes(TRAP_KEYS.app), 'and not the extension’s nor the app’s keys');
    // (the Doctor's own sentences about the alarm are in the bundle like every text of the app: only the code's comments are checked)
    check(!/ledger P1-01|read by nothing|left in the built files/i.test(js), 'and no comment of the code that gives it away');
  }
}

// ---------------------------------------------------------------- 3. end to end on a running server
const API = process.env.API || 'http://localhost:3000/api';
let up = false;
try {
  up = (await fetch(`${API}/health`)).ok;
} catch {
  up = false;
}
if (!up || !process.env.DATABASE_URL) console.log('→ (no running server with DATABASE_URL: part 3 skipped, it runs in CI)');
else {
  step('end to end: a call with the fake key, the journal, the Doctor’s alarm');
  const { staffLogin } = await import('./mailbox.mjs');
  const { Pool } = require('pg');
  const bcrypt = require(createRequire(join(ROOT, 'packages/core/package.json')).resolve('bcryptjs'));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const run = Date.now().toString(36);
  const OWNER = { email: `trap-${run}@pilotix.test`, password: 'Owner-Password-1' };
  await pool.query(`INSERT INTO platform.staff (name, email, password_hash, role) VALUES ('Trap Test', $1, $2, 'owner')`, [OWNER.email, await bcrypt.hash(OWNER.password, 10)]);
  const since = new Date().toISOString();
  try {
    const OWN = (await staffLogin(API, OWNER.email, OWNER.password)).data.token;
    check(!!OWN, 'the owner logs in to the control room');
    const doctor = async () => {
      const r = await fetch(`${API}/platform/doctor`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OWN}` }, body: '{}' });
      return (await r.json()).items?.find((i) => i.id === 'trap');
    };
    const before = await doctor();
    check(before && before.level === 'ok', 'the Doctor’s alarm is green first', before);
    const r = await fetch(`${API}/rpc/orders.list`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': TRAP_KEYS.extension, 'user-agent': 'trap-test' }, body: '{}' });
    check(r.status === 404, 'a call with the extension’s fake key: 404', r.status);
    const a = await fetch(`${API}${TRAP_PATHS.web.replace(/^\/api/, '')}`);
    check(a.status === 404, 'the web app’s fake address: 404', a.status);
    check((await fetch(`${API}/health`)).ok, 'the same address still uses Pilotix normally');
    let rows = [];
    for (let i = 0; i < 20 && rows.length < 2; i++) {
      await sleep(250);
      rows = await pool.query(`SELECT details FROM platform.audit WHERE action = 'trap.hit' AND at >= $1 ORDER BY id`, [since]).then((x) => x.rows);
    }
    // each line is found by its copy, not by its place: the server writes them without waiting (trap.ts › journalWriter),
    // so the second call's line can reach the journal first (the job was red at random because of it)
    const ext = rows.find((x) => x.details.copy === 'extension');
    const web = rows.find((x) => x.details.copy === 'web');
    check(rows.length === 2 && ext?.details.how === 'key' && ext?.details.browser === 'trap-test' && web?.details.how === 'address', 'the control room’s journal has both, with the copy and the browser', rows);
    check(rows.every((x) => x.details.ip && !JSON.stringify(x.details).includes('plx_live_')), 'with the address, never the key', rows);
    const after = await doctor();
    check(after && after.level === 'bad' && after.params.count >= 1 && /extension/.test(after.params.copies) && after.list?.some((l) => / · extension · clé$/.test(l.label)), 'the Doctor’s alarm is red at once, with the address and the copy', after);
    // « Résolu »: hidden while nothing new comes; a new journal line, even from the same address and copy, shows it again
    const dis = await fetch(`${API}/platform/doctor/dismiss`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OWN}` }, body: JSON.stringify({ id: 'trap', kind: 'solve' }) });
    check(dis.status < 300, '« Résolu » on the alarm', dis.status);
    const hidden = await doctor();
    check(!hidden || hidden.level !== 'bad', 'then hidden while nothing new comes', hidden);
    await pool.query(`INSERT INTO platform.audit (staff_id, staff_name, shop_id, action, details, at) VALUES (NULL, 'Pilotix', NULL, 'trap.hit', $1, now() + interval '1 second')`, [JSON.stringify(ext?.details ?? { copy: "extension", how: "key", ip: "127.0.0.1" })]);
    const again = await doctor();
    check(again && again.level === 'bad', 'a new line from the same address and copy (10 min later): red again', again);
    await fetch(`${API}/platform/doctor/dismiss`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OWN}` }, body: JSON.stringify({ id: 'trap', kind: 'restore' }) });
  } finally {
    await pool.query(`DELETE FROM platform.audit WHERE action = 'trap.hit' AND at >= $1`, [since]);
    await pool.end();
  }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll trap alarm checks passed');
process.exit(failed ? 1 : 0);
