// S-05d: 2 copies of the website and the worker, the 8 critical journeys of scripts/critical-journeys.mjs asked over HTTP
// with each request going to the other copy (scripts/spread.mjs), what is SAVED checked in the database.
//   1. every journey twice: the second time each request lands on the copy it did not reach the first time
//   2. the same work sent to both copies at the very same moment: one effect
//   3. one copy killed while orders come in, then started again: no order lost, none twice, and it works as the other
//   4. the database connections, both copies and the worker pressed together: each stays in its pools (dbpools.ts › TWO_COPIES)
//   DATABASE_URL=… REDIS_URL=… JWT_SECRET=… MAILS_DIR=… node scripts/two-copies-test.mjs   (built server, after npm run
//   seed:demo, with scripts/smtp-sink.cjs running). Ports 3090 (shared), 3091, 3092; Redis database 13. Made-up data only.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staffLogin } from './mailbox.mjs';
import { openSpread } from './spread.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
if (!process.env.REDIS_URL || !process.env.DATABASE_URL) {
  console.error('REDIS_URL and DATABASE_URL are needed: two copies share them');
  process.exit(1);
}
const core = require('@pilotix/core');
const { RESERVED } = require('@pilotix/core/dist/modules/stockquery');
const { poolTenancy } = require(join(ROOT, 'apps/server/dist/core.service.js'));
const { COURIER_QUEUE } = require(join(ROOT, 'apps/server/dist/hookqueue.js'));
const { Queue } = require('bullmq');
const { Pool } = require('pg');
const IORedis = require('ioredis');
const bcrypt = require(createRequire(join(ROOT, 'packages/core/package.json')).resolve('bcryptjs'));

let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 500)}` : ''}`);
  if (!cond) failed++;
}
const same = (got, want, label) => check(JSON.stringify(got) === JSON.stringify(want), label, { got, want });
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return true;
  return false;
};

// ---------------------------------------------------------------- the processes
const SHARED = 3090;
const A = 3091;
const B = 3092;
const both = `http://localhost:${SHARED}/api`;
const only = (port) => `http://localhost:${port}/api`;
const u = new URL(process.env.REDIS_URL);
u.pathname = '/13';
const REDIS = u.toString();
const redis = new IORedis(REDIS, { maxRetriesPerRequest: 1 });
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
const t = poolTenancy(pool);
const courierDir = mkdtempSync(join(tmpdir(), 'pilotix-two-copies-'));
const procs = new Map();
let logs = '';
let stopping = false;
const { website, worker } = core.TWO_COPIES;
const start = (name, port, role, pools) => {
  const p = spawn(process.execPath, [join(ROOT, 'apps/server/dist/main.js')], {
    env: {
      ...process.env,
      REDIS_URL: REDIS,
      PROCESS_ROLE: role,
      PORT: String(port),
      PUBLIC_URL: `http://localhost:${SHARED}`,
      DB_POOL_MAX: String(pools.team),
      DB_PUBLIC_POOL_MAX: String(pools.customers),
      PGAPPNAME: `two-copies-${name}`, // its connections, counted apart in PostgreSQL
      TWO_COPIES_COURIER: courierDir,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require "${join(ROOT, 'scripts/two-copies-courier.cjs').replace(/\\/g, '/')}"`.trim(),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (logs += `[${name}] ${d}`));
  p.gone = new Promise((r) => p.on('exit', r));
  p.on('exit', (code) => !stopping && !p.wanted && check(false, `${name} stopped by itself (${code})`));
  procs.set(name, p);
  return p;
};
const kill = async (name) => {
  const p = procs.get(name);
  p.wanted = true;
  p.kill('SIGKILL');
  await p.gone;
};
const up = (port) => until(async () => (await fetch(`${only(port)}/health`).catch(() => null))?.ok, 60_000);

// ---------------------------------------------------------------- asking the server
const post = async (api, path, token, body = {}, headers = {}) => {
  const res = await fetch(api + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const rpcAt = async (api, token, name, body) => {
  const x = await post(api, `/rpc/${name}`, token, body);
  if (x.status >= 300) throw new Error(`${name}: ${x.status} ${JSON.stringify(x.data).slice(0, 300)}`);
  return x.data;
};
const login = async (email, password = 'demo-pilotix') => {
  let x = await post(both, '/auth/login', null, { email, password });
  if (x.data?.phone) x = await post(both, '/auth/phone', null, { ticket: x.data.ticket, phone: newPhone() }); // a new account gives its number first
  if (!x.data?.token) throw new Error(`login ${email}: ${x.status} ${JSON.stringify(x.data)}`);
  return x.data.token;
};
const today = () => ({ from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() });
let phone = 10_000_000 + (Date.now() % 80_000_000);
const newPhone = () => `06${String(++phone)}`;

let spread;
const undo = [];
try {
  await redis.flushdb();
  const shop = await core.loadShop(t, { primary: true });
  const db = t.shop(shop.schema);
  const one = async (sql, p = []) => (await db.query(sql, p))[0];
  const order = (id) => one('SELECT * FROM orders WHERE id = $1', [id]);
  const num = Number;

  step('2 websites + the worker, one address in front');
  start('a', A, 'web', website);
  start('b', B, 'web', website);
  start('worker', 0, 'worker', worker);
  check((await Promise.all([up(A), up(B)])).every(Boolean), 'both websites answer');
  check(await until(() => /\[worker\][^\n]*Worker ready/.test(logs), 60_000), 'the worker is ready');
  spread = await openSpread({ port: SHARED, copies: [A, B] });

  // the people of the demo shop, each logged in through the shared address
  const as = {};
  for (const [who, name] of Object.entries({ admin: 'admin', conf: 'samira', depot: 'karim', suivi: 'nadia' })) as[who] = await login(`${name}@demo.pilotix.dz`);
  const ask = (who, name, body) => rpcAt(both, as[who], name, body);

  // what a run cut before its end left (a new database has none)
  await db.query(`UPDATE delivery_companies SET active = false WHERE name IN ('Deux copies', 'Deux copies API')`);
  await pool.query(`UPDATE platform.staff SET active = false WHERE email LIKE 'tc-%@pilotix.test'`);

  // a company without an API, one with (its answers: two-copies-courier.cjs), and a product with enough pieces
  const KEY = `two-copies-${Date.now()}`;
  const manual = num((await one(`INSERT INTO delivery_companies (name, kind, active) VALUES ('Deux copies', 'manual', true) RETURNING id`)).id);
  await db.query('INSERT INTO delivery_fees (company_id, wilaya_id, home, desk) VALUES ($1, 16, 550, 350) ON CONFLICT DO NOTHING', [manual]);
  const zr = num((await one(`INSERT INTO delivery_companies (name, kind, active, credentials, config) VALUES ('Deux copies API', 'zr', true, $1, $2) RETURNING id`, [JSON.stringify({ api_key: 'made-up', tenant: 'made-up', webhook_key: KEY }), JSON.stringify({ settings: { base_url: 'https://two-copies.invalid' } })])).id); // (its address leads nowhere: another server on this database never asks the real company)
  undo.push(() => db.query('UPDATE delivery_companies SET active = false WHERE id = ANY($1)', [[manual, zr]]));
  // two colours of one product, so the exchange can swap one for the other
  const [v1, v2] = await db.query(`SELECT v.id, v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id AND p.active AND NOT p.is_service
    WHERE v.active AND (SELECT count(*) FROM product_variants x WHERE x.product_id = v.product_id AND x.active) >= 2 ORDER BY v.product_id, v.id LIMIT 2`);
  const pid = num(v1.product_id);
  const [old, fresh] = [num(v1.id), num(v2.id)];
  await db.query('UPDATE stock SET qty = qty + 200 WHERE variant_id = ANY($1)', [[old, fresh]]);

  const stock = async (v = old) => num((await one('SELECT COALESCE(sum(qty), 0) AS q FROM stock WHERE variant_id = $1', [v])).q);
  const reserved = async (v = old) => num((await one(`SELECT COALESCE(sum(n), 0) AS n FROM (${RESERVED}) r WHERE r.variant_id = $1`, [v])).n);
  const moves = async (id) => (await db.query('SELECT reason, delta FROM stock_movements WHERE order_id = $1 ORDER BY id', [id])).map((m) => `${m.reason}:${num(m.delta)}`);
  const input = (qty = 2, companyId = manual, tel = newPhone()) => ({ customerName: 'Deux Copies', phone: tel, wilayaId: 16, commune: 'Hydra', companyId, items: [{ productId: pid, variantId: old, qty }] });
  const make = async (qty, company) => num((await ask('conf', 'orders.create', input(qty, company))).id);
  const conf = (id, status, more = {}) => ask('conf', 'orders.setConf', { ids: [id], status, ...more });
  const follow = (who, id, status, more = {}) => ask(who, 'orders.setFollow', { ids: [id], status, ...more });
  let trk = 0;
  const run = Date.now().toString(36).toUpperCase();
  const ship = async (id) => {
    const tracking = `TC-${run}-${++trk}`;
    await follow('depot', id, 'prepared');
    await follow('depot', id, 'shipped', { tracking });
    return tracking;
  };
  const events = async (id, to) => num((await one(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND kind = 'follow_status' AND to_value = $2`, [id, to])).n);

  // another shop, with its own order, and the control room's owner (as cacheclear-test.mjs)
  const mark = `Autre ${run}`;
  const plan = num((await pool.query(`SELECT id FROM platform.plans WHERE code = 'essentiel'`)).rows[0].id); // has Scan
  const other = await core.provisionShop(t, { name: mark, kind: 'store', planId: plan, trialDays: 30, owner: { name: mark, email: `b-${run.toLowerCase()}@two-copies.test` }, password: 'Two-Copies-Password-1', verified: true });
  const bdb = t.shop(other.schema);
  const bOwner = await login(`b-${run.toLowerCase()}@two-copies.test`, 'Two-Copies-Password-1');
  await bdb.query(`INSERT INTO products (name, sku, price) VALUES ($1, 'TC', 5000)`, [mark]);
  const bProduct = num((await bdb.query(`SELECT id FROM products WHERE sku = 'TC'`))[0].id);
  const bOrder = num((await rpcAt(both, bOwner, 'orders.create', { customerName: mark, phone: newPhone(), wilayaId: 16, commune: 'Hydra', items: [{ productId: bProduct, variantId: null, qty: 1 }] })).id);
  // two administrators of the demo shop made for this test (the demo's own people have no list of boutiques: their
  // « another of my boutiques » is refused before anything is looked at)
  const person = async (name) => {
    const email = `${name}-${run.toLowerCase()}@two-copies.test`;
    await ask('admin', 'users.create', { phone: newPhone(), name: 'Deux Copies', email, password: 'Two-Copies-Password-1', roles: ['admin'], language: 'fr' });
    undo.push(() => db.query('UPDATE profiles SET active = false WHERE email = $1', [email]));
    return { email, token: await login(email, 'Two-Copies-Password-1') };
  };
  const ownerA = (await person('owner')).token;
  // an agency that works for the demo shop only
  const agencyMail = `ag-${run.toLowerCase()}@two-copies.test`;
  const agency = await core.provisionShop(t, { name: `Agence ${run}`, kind: 'agency', planId: null, trialDays: 0, owner: { name: 'Agence', email: agencyMail }, password: 'Two-Copies-Password-1', verified: true });
  await pool.query('UPDATE platform.shops SET agency_verified_at = now() WHERE id = $1', [agency.id]);
  const chief = await login(agencyMail, 'Two-Copies-Password-1');
  await rpcAt(both, chief, 'agency.prices', { prices: { perConfirmed: 0, perDelivered: 150, perUpsell: 0, monthly: 0, bonusRate: { min: 0, amount: 0 }, bonusVolume: { above: 0, amount: 0 } } });
  const link = await ask('admin', 'partners.request', { agencyId: agency.id, tasks: ['confirmation'], products: [pid] });
  await rpcAt(both, chief, 'agency.answer', { id: link.id, accept: true });
  undo.push(() => pool.query("UPDATE platform.agency_links SET status = 'ended', ended_at = now(), ended_by = 'store' WHERE id = $1", [link.id]));
  const staff = `tc-${run.toLowerCase()}@pilotix.test`;
  const staffId = (await pool.query(`INSERT INTO platform.staff (name, email, password_hash, role) VALUES ('Two Copies', $1, $2, 'owner') RETURNING id`, [staff, await bcrypt.hash('Staff-Password-1', 10)])).rows[0].id;
  undo.push(() => pool.query('UPDATE platform.staff SET active = false WHERE id = $1', [staffId]));
  const boss = (await staffLogin(both, staff, 'Staff-Password-1')).data?.token;
  check(!!boss, 'the control room: the password on one copy, the code on the other');

  // ---------------------------------------------------------------- 1. the journeys (the ids of critical-journeys.mjs)
  const JOURNEYS = {
    async confirm() {
      const r0 = await reserved();
      const id = await make(2);
      await conf(id, 'confirmed');
      const o = await order(id);
      same([o.conf_status, o.follow_status], ['confirmed', 'to_prepare'], 'a confirmed order goes to the depot');
      same((await ask('depot', 'orders.get', { id })).followStatus, 'to_prepare', 'the depot reads it on the other copy');
      same(await reserved(), r0 + 2, 'its 2 pieces reserved');
    },
    async 'whole-road'() {
      const [s0, r0, st0] = [await stock(), await reserved(), await ask('admin', 'stats.overview', today())];
      const id = await make(2);
      await conf(id, 'confirmed');
      await ship(id);
      same([await stock(), await reserved(), await moves(id)], [s0 - 2, r0, ['shipped:-2']], 'shipped: out of the stock once, no longer reserved');
      await follow('suivi', id, 'delivered');
      await ask('admin', 'cash.receive', { ids: [id], into: 'main' });
      const o = await order(id);
      const h = await one('SELECT collected, fees, net FROM cash_handovers WHERE id = $1', [o.handover_id]);
      same([o.follow_status, o.cashed, num(h.collected), num(h.net)], ['delivered', true, num(o.total), num(o.total) - num(h.fees)], "delivered, its money received: collected = the order's total");
      const st1 = await ask('admin', 'stats.overview', today());
      same(['received', 'confirmed', 'shipped', 'delivered', 'cashed'].map((k) => st1[k] - st0[k]), [1, 1, 1, 1, num(o.total)], 'the statistics count it once');
    },
    async cancelled() {
      const [s0, r0] = [await stock(), await reserved()];
      const id = await make(2);
      await conf(id, 'confirmed');
      await conf(id, 'cancelled', { reason: 'price', note: 'trop cher pour lui' });
      same([(await order(id)).conf_status, await reserved(), await stock(), await moves(id)], ['cancelled', r0, s0, []], 'cancelled: its pieces free again, no stock moved');
    },
    async returned() {
      const s0 = await stock();
      const id = await make(3);
      await conf(id, 'confirmed');
      await ship(id);
      await follow('suivi', id, 'returning', { note: 'client absent' });
      await follow('depot', id, 'returned');
      await post(both, '/rpc/orders.setFollow', as.depot, { ids: [id], status: 'returned' }); // again, on the other copy
      same([(await order(id)).follow_status, await stock(), await moves(id)], ['returned', s0, ['shipped:-3', 'returned:3']], 'returned twice: back in stock once');
    },
    async exchange() {
      const [o0, f0] = [await stock(old), await stock(fresh)];
      const first = await make(2);
      await conf(first, 'confirmed');
      await ship(first);
      await follow('suivi', first, 'delivered');
      const ticket = await ask('suivi', 'sav.create', { orderId: first, type: 'wrong', details: 'mauvaise couleur' });
      const item = num((await one('SELECT id FROM order_items WHERE order_id = $1', [first])).id);
      const ex = num((await ask('suivi', 'sav.exchange', { id: ticket.id, kind: 'variant', lines: [{ itemId: item, qty: 1, variantId: fresh }], deliveryFee: 300 })).order.id);
      await ship(ex);
      await follow('suivi', ex, 'delivered');
      const scan = () => ask('depot', 'depot.scan', { orderId: ex, code: '', mode: 'exchange' });
      const [back, again] = [await scan(), await scan()];
      same([back.kind, again.kind], ['ok', 'bad'], 'the old piece scanned back, refused the second time on the other copy');
      same([await stock(old), await stock(fresh), (await order(first)).follow_status], [o0 - 1, f0 - 1, 'exchanged'], '1 of the 2 pieces is back, the new one left');
    },
    async courier() {
      const s0 = await stock();
      const id = await make(2, zr);
      await conf(id, 'confirmed');
      const tracking = `TC-${run}-Z${++trk}`;
      // on the road with its company, its pieces not yet out of the stock: as the depot leaves a parcel the company took
      // before the depot's scan (replay-courier.test.ts)
      await db.query(`UPDATE orders SET follow_status = 'prepared', tracking = $2, ext_status_at = now() - interval '1 hour' WHERE id = $1`, [id, tracking]);
      writeFileSync(join(courierDir, 'calls'), '');
      writeFileSync(join(courierDir, 'says.json'), JSON.stringify({ want: 3, words: { [id]: ['livre', 'Livré'] } }));
      // the company calls twice (one call on each copy, worked by the worker) while both copies read it themselves too
      const hook = (port) => post(only(port), `/hooks/courier/${zr}?key=${KEY}`, null, { data: { trackingNumber: tracking } });
      const sync = (port) => post(only(port), '/rpc/delivery.sync', as.suivi, { companyId: zr });
      const got = await Promise.all([hook(A), hook(B), sync(A), sync(B)]);
      check(got.every((x) => x.status < 300), 'the company’s two calls and the two readings are taken', got);
      check(await until(async () => (await order(id)).follow_status === 'delivered'), 'delivered', await order(id));
      const readers = () => new Set(readFileSync(join(courierDir, 'calls'), 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ')[0]));
      await until(() => readers().size >= 3, 8000); // (the worker's own reading may end after)
      check([...'ab'].every((n) => readers().has(String(procs.get(n).pid))) && readers().has(String(procs.get('worker').pid)), 'read by copy A, copy B and the worker', [...readers()]);
      await sleep(1000);
      same([await stock(), await moves(id), await events(id, 'delivered')], [s0 - 2, ['shipped:-2'], 1], 'its pieces left the stock once, delivered once');
      rmSync(join(courierDir, 'says.json'));
    },
    async denied() {
      const state = async () => JSON.stringify([await bdb.query('SELECT * FROM orders ORDER BY id'), await bdb.query('SELECT * FROM products ORDER BY id'), await bdb.query('SELECT count(*)::int AS n FROM order_events')]);
      const was = await state();
      check(!(await order(bOrder)), "B's order number is nobody's in shop A");
      // the doors of shopisolation.test.ts: the owner of A alone, saying B is « another of my boutiques », « all of them »;
      // the agency of A on A, told to work on B, on « all its stores »
      const doors = [['A’s owner', ownerA], ['A’s owner, boutique B', ownerA, other.id], ['A’s owner, all boutiques', ownerA, 'all'], ['the agency on A', chief, shop.id], ['the agency on B', chief, other.id], ['the agency on all its stores', chief, 'all']];
      const tries = [
        ['orders.get', { id: bOrder }],
        ['orders.events', { id: bOrder }],
        ['orders.note', { id: bOrder, note: 'pas à moi' }],
        ['orders.setConf', { ids: [bOrder], status: 'confirmed' }],
        ['orders.list', { pageSize: 50 }],
        ['orders.list', { q: mark, pageSize: 50 }],
      ];
      const leaks = [];
      const lists = {};
      for (const port of [A, B])
        await Promise.all(doors.map(async ([who, token, seller]) => {
          for (const [name, body] of tries) {
            const x = await post(only(port), `/rpc/${name}`, token, body, seller ? { 'X-Seller': String(seller) } : {});
            if (JSON.stringify(x.data).includes(mark)) leaks.push([who, name, port]);
            if (name === 'orders.list' && !body.q) lists[`${who} ${port}`] = x.status;
          }
        }));
      check(!leaks.length, "nothing of B comes back, by 6 doors, from either copy", leaks);
      same(await state(), was, 'nothing of B changed');
      // the doors are real ones: they open on A, and those that name B are refused
      const st = (who) => [A, B].map((p) => lists[`${who} ${p}`] < 300);
      same(['A’s owner', 'A’s owner, all boutiques', 'the agency on A', 'the agency on all its stores', 'A’s owner, boutique B', 'the agency on B'].map((w) => st(w).join()), ['true,true', 'true,true', 'true,true', 'true,true', 'false,false', 'false,false'], 'each door opens on A, on both copies, and never on B');
      check((await rpcAt(both, bOwner, 'orders.get', { id: bOrder })).customerName === mark, 'B itself reads its order');
    },
    async 'scan-off'() {
      const has = async (port, token) => (await rpcAt(only(port), token, 'me.get', {})).shop.features.includes('scanner');
      const four = async () => [await has(A, bOwner), await has(B, bOwner), await has(A, as.admin), await has(B, as.admin)];
      same(await four(), [true, true, true, true], 'Scan on, in both shops, on both copies');
      const set = (off) => post(both, '/platform/rpc/p.shops.features', boss, { id: other.id, on: [], off });
      check((await set(['scanner'])).status < 300, 'switched off for one shop, on one copy');
      await until(async () => (await four()).join() === 'false,false,true,true', 1000);
      same(await four(), [false, false, true, true], 'its page closed on both copies at once, the other shop unchanged');
      check((await set([])).status < 300, 'switched on again');
      await until(async () => (await four()).every(Boolean), 1000);
      same(await four(), [true, true, true, true], 'back, on both copies');
    },
  };
  const { JOURNEYS: LIST } = await import('./critical-journeys.mjs');
  same(Object.keys(JOURNEYS), LIST.map((j) => j.id), 'every critical journey is here');
  for (const first of [0, 1])
    for (const [id, go] of Object.entries(JOURNEYS)) {
      step(`${id}, its first request on copy ${'AB'[first]}`);
      const before = { ...spread.state.given };
      spread.state.next = first;
      await go();
      const n = [A, B].map((p) => spread.state.given[p] - before[p]);
      if (n[0] + n[1] > 1) check(n[0] > 0 && n[1] > 0 && Math.abs(n[0] - n[1]) <= 1, `its shared requests: ${n[0]} on A, ${n[1]} on B`);
    }

  // ---------------------------------------------------------------- 2. the same moment
  step('the same work on both copies at the very same moment');
  const receipts = async () => num((await one('SELECT count(*)::int AS n FROM cash_handovers')).n);
  for (let i = 0; i < 5; i++) {
    const [s0, r0] = [await stock(), await reserved()];
    const id = await make(2);
    const twice = (who, name, body) => Promise.all([A, B].map((p) => post(only(p), `/rpc/${name}`, as[who], body)));
    await twice('conf', 'orders.setConf', { ids: [id], status: 'confirmed' });
    const held = (await reserved()) - r0;
    await follow('depot', id, 'prepared');
    await twice('depot', 'orders.setFollow', { ids: [id], status: 'shipped', tracking: `TC-${run}-S${i}` });
    await follow('suivi', id, 'delivered');
    const n0 = await receipts();
    await twice('admin', 'cash.receive', { ids: [id], into: 'main' });
    const o = await order(id);
    const h = await one('SELECT collected FROM cash_handovers WHERE id = $1', [o.handover_id]);
    same([held, (await stock()) - s0, await moves(id), (await receipts()) - n0, num(h.collected)], [2, -2, ['shipped:-2'], 1, num(o.total)], `try ${i + 1}: reserved once, out of the stock once, its money received once`);
  }

  // ---------------------------------------------------------------- 3. one copy stopped, then started again
  step('copy B killed while orders come in, then started again');
  const { email: agentMail, token: gone } = await person('agent');
  await rpcAt(only(B), gone, 'me.get', {}); // B keeps this session
  const sent = [];
  let more = true;
  const customer = async () => {
    while (more) {
      const tel = newPhone();
      const x = await post(both, '/rpc/orders.create', as.conf, input(1, manual, tel)).catch((e) => ({ status: 0, data: String(e) }));
      sent.push({ tel, status: x.status, at: Date.now() });
      await sleep(30);
    }
  };
  const crowd = Array.from({ length: 6 }, customer);
  await sleep(2000);
  const t0 = Date.now();
  await kill('b');
  const b0 = spread.state.given[B];
  await sleep(2500);
  check((await post(both, '/auth/logout', gone)).status < 300, 'someone logs out while B is stopped');
  const alone = sent.filter((x) => x.at > t0 + 500);
  check(alone.length > 5 && alone.every((x) => x.status < 300) && spread.state.given[B] === b0, `B stopped: ${alone.length} orders taken by A, none refused`, alone.filter((x) => x.status >= 300));
  start('b', B, 'web', website);
  check(await up(B), 'B answers again');
  await until(() => spread.state.given[B] > b0 + 10, 10_000);
  await sleep(500);
  more = false;
  await Promise.all(crowd);
  check(spread.state.given[B] > b0 + 10, 'B takes its share again', spread.state.given);
  const saved = new Map((await db.query('SELECT phone, count(*)::int AS n FROM orders WHERE phone = ANY($1) GROUP BY phone', [sent.map((x) => x.tel)])).map((r) => [r.phone, num(r.n)]));
  const ok = sent.filter((x) => x.status < 300);
  const cut = sent.filter((x) => x.status >= 300 || !x.status);
  check(ok.every((x) => saved.get(x.tel) === 1), `${ok.length} orders answered « saved »: each one there, once`, ok.filter((x) => saved.get(x.tel) !== 1));
  check(cut.every((x) => (saved.get(x.tel) ?? 0) <= 1) && cut.length <= 6, `${cut.length} cut by the stop (6 people at most): none there twice`, cut);
  const out = await post(only(B), '/rpc/me.get', gone);
  check(out.status === 401, 'the login ended while B was stopped is refused by B', out);
  // a change on A reaches the new B
  const tok = await login(agentMail, 'Two-Copies-Password-1');
  await rpcAt(only(B), tok, 'orders.counts', {});
  await rpcAt(only(A), as.admin, 'users.update', { id: num((await one('SELECT id FROM profiles WHERE email = $1', [agentMail])).id), active: false });
  check(await until(async () => (await post(only(B), '/rpc/orders.counts', tok)).status === 401, 1000), 'an account switched off on A is refused by the new B at once');

  // ---------------------------------------------------------------- 4. the database connections
  step('the database connections, everything pressed together');
  const max = {};
  let total = 0;
  let sampling = true;
  const limit = num((await pool.query('SHOW max_connections')).rows[0].max_connections);
  const sample = (async () => {
    while (sampling) {
      const rows = (await pool.query(`SELECT application_name AS a, count(*)::int AS n FROM pg_stat_activity WHERE application_name LIKE 'two-copies-%' GROUP BY 1`)).rows;
      for (const r of rows) max[r.a.slice(11)] = Math.max(max[r.a.slice(11)] ?? 0, r.n);
      total = Math.max(total, rows.reduce((s, r) => s + r.n, 0));
      await sleep(50);
    }
  })();
  const lp = (await one(`SELECT slug FROM landing_pages ORDER BY id LIMIT 1`).catch(() => null))?.slug;
  const answers = [];
  const press = async (port) => {
    for (let k = 0; k < 6; k++) {
      answers.push((await post(only(port), '/rpc/orders.counts', as.admin)).status);
      answers.push((await post(only(port), '/rpc/stats.overview', as.admin, today())).status);
      if (lp) answers.push((await fetch(`${only(port)}/lp/${lp}`)).status);
    }
  };
  // the worker: 400 calls of the company kept waiting, then let go while the websites are pressed; it works 25 at the
  // same time (hookqueue.ts), about parcels nobody knows
  const queue = new Queue(COURIER_QUEUE, { connection: redis });
  await queue.pause();
  const calls = async (port) => {
    for (let k = 0; k < 20; k++) answers.push((await post(only(port), `/hooks/courier/${zr}?key=${KEY}`, null, { data: { trackingNumber: `TC-${run}-NONE` } })).status);
  };
  await Promise.all([A, B].flatMap((p) => Array.from({ length: 10 }, () => calls(p))));
  const held = await queue.getJobCounts('paused', 'waiting');
  check(Object.values(held).reduce((s, n) => s + n, 0) === 400, 'the company’s 400 calls wait for the worker', held);
  const pressed = Promise.all([A, B].flatMap((p) => Array.from({ length: 60 }, () => press(p))));
  await sleep(500);
  await queue.resume();
  await pressed;
  check(await until(async () => Object.values(await queue.getJobCounts('waiting', 'active', 'delayed', 'failed')).every((n) => n === 0)), 'the worker did the 400 calls', await queue.getJobCounts());
  await queue.close();
  sampling = false;
  await sample;
  const room = { a: website.team + website.customers, b: website.team + website.customers, worker: worker.team + worker.customers };
  check(Object.entries(room).every(([k, n]) => (max[k] ?? 0) <= n), `each in its pools: A ${max.a} of ${room.a}, B ${max.b} of ${room.b}, the worker ${max.worker ?? 0} of ${room.worker}`, max);
  check(max.a > website.team && max.b > website.team && max.worker > 0, 'pressed hard enough: more than the team’s pool on both websites, the worker at work meanwhile', max); // (how many the worker opens depends on the moment)
  const most = core.connectionsOf([website, website, worker]);
  check(most <= limit && total <= most - core.DB_POOLS.reserved - core.DB_POOLS.others, `${total} seen together; ${most} at most, the others' included, for PostgreSQL's ${limit}`);
  const bad = answers.filter((s) => s >= 500);
  check(!bad.length && !/too many clients|remaining connection slots/.test(logs), `${answers.length} requests, no server error, no connection refused by PostgreSQL`, bad.slice(0, 5));
} catch (e) {
  check(false, `stopped: ${e.stack ?? e}`);
} finally {
  for (const f of undo.reverse()) await f().catch((e) => check(false, `put back: ${e.message}`));
  stopping = true;
  for (const p of procs.values()) p.kill();
  spread?.stop();
  await redis.flushdb().catch(() => null);
  redis.disconnect();
  await pool.end();
  rmSync(courierDir, { recursive: true, force: true });
  if (failed) console.log(logs.slice(-3000));
}
console.log(failed ? `\n✗ ${failed} check(s) failed` : '\n✓ S-05d: the critical journeys with 2 copies of the website, one stopped and started again');
process.exit(failed ? 1 : 0);
