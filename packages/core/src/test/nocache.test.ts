// S-03c (docs/ROADMAP.md idea 3): money, stock and order statuses are never answered from the server's memory. The one
// exception is the team boards (`stats.board`), late on purpose for up to 20 s.
//   1. With core's caches on, as on the live server: a number changed straight in the database (as another copy of the
//      server would do it, so nothing here hears of it) is in the very next answer; and each of these screens asked
//      twice asks the database twice.
//   2. What the code keeps in memory between two calls is written below, read from the files. Something new fails until
//      its line is added: a cache of Pilotix's own data goes in CACHE_MS (cachemeter.ts) and in CACHES, anything else in
//      KEPT under what it holds. Money, stock and order statuses go in neither. The files that talk to Redis: the same.
// Not seen by 2: a cache inside a function that keeps living (a closure whose maker's name says neither cache nor memo),
// a single number or text kept, a property put on the database object or on a function, an answer kept in Redis by a file
// that already talks to it, one saved in the database (the Pro marketers' numbers), a Cache-Control on an answer,
// a holder filled through another name or from another file. Such a cache is caught only on the screens of 1 (EXACT).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';
import ts from 'typescript';
import { boardCache, CACHE_MS, call, Ctx, Db } from '../index';
import { payModes } from '../modules/courierpay';
import { EMAILS, setup } from './harness';

/* ---------------------------------------- 1. the answers ---------------------------------------- */

let db: Db;
let admin: Ctx;
let watched: Ctx;
let agent: Ctx;
let asked: string[] = [];
const range = { from: new Date(Date.now() - 90 * 86_400_000).toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() };

before(async () => {
  let as: (email: string) => Promise<Ctx>;
  ({ db, as } = await setup(200));
  boardCache.ttlMs = CACHE_MS.boards; // on, as the server does (off in the other tests)
  admin = await as(EMAILS.admin);
  await payModes(admin); // the demo shop only: its first look at the Caisse makes its companies' made-up payments
  const watch = (d: Db): Db =>
    Object.create(d, {
      query: { value: (sql: string, params?: unknown[]) => (asked.push(sql), d.query(sql, params)) },
      tx: { value: (fn: (t: Db) => Promise<unknown>) => d.tx((t) => fn(watch(t))) },
    });
  watched = { ...admin, db: watch(db) };
  agent = { ...(await as(EMAILS.conf)), db: watch(db) };
});
after(() => {
  boardCache.ttlMs = 0;
});

const get = async (name: string, input: unknown = {}): Promise<any> => call(name as any, admin, input as any);
/** Reads twice (a cache would now hold it), changes the database, reads again; then puts it back and reads again. */
async function seen(read: () => Promise<Record<string, number | string>>, change: string, back: string, params: unknown[]) {
  await read();
  const was = await read();
  await db.query(change, params);
  const now = await read();
  await db.query(back, params);
  assert.deepEqual(await read(), was, 'put back: the first numbers again');
  return { was, now };
}
/** An order delivered by a company, its money not received yet. */
const deliveredOrder = async () =>
  (await db.query(`SELECT id, ref, total, company_id FROM orders WHERE conf_status = 'confirmed' AND follow_status = 'delivered' AND NOT cashed AND NOT is_exchange AND livreur_id IS NULL AND company_id IS NOT NULL ORDER BY id DESC LIMIT 1`))[0] as any;
const row = (list: any, id: number) => list.rows.find((o: any) => o.id === id);

// First in the file: a cache already filled by another test would answer both readings and not be seen.
/** The screens of money, stock and statuses (and their questions). Asked twice, each asks the database twice. */
const EXACT: [string, unknown?][] = [
  ['orders.list'], ['orders.counts'], ['confirmation.counts'], ['suivi.counts'], ['depot.counts'], ['confirmation.nouvelles'], ['depot.pickList'],
  ['catalog.stock'], ['catalog.alerts'], ['catalog.forecast'], ['catalog.movements'], ['purchases.list'],
  ['cash.due'], ['cash.livreurs'], ['cash.history'], ['caisse.overview'], ['caisse.mine'], ['caisse.settings'], ['admin.payroll', { month: new Date().toISOString().slice(0, 7) }],
  ['stats.now'], ['stats.overview', range], ['stats.agents', range], ['stats.livreurs', range], ['stats.dashDepot', range], ['stats.dashSuivi', range], ['stats.dashLivreurs', range],
  ['confirmation.list', { sub: 'nouvelles' }], ['suivi.list', { tab: 'enlivraison' }], ['caisse.view', { caisse: 'main' }],
];
/** The settings (and the rights, saved in them) may come from their caches (CACHE_MS); every other read counts. */
const SETTINGS = /\b(FROM|INTO) settings\b|^SELECT id, roles, agency_id, can_manage_users, can_assign, can_affect FROM profiles$/i;
/** The tables a background job keeps in step with another side: the companies' balances, Meta's figures, the network. */
const LATE_COPIES = /\b(courier_balances|courier_pay_requests|ad_insights|ad_daily|ad_audiences|pro_stats|cm_post_stats|cm_follow_days|fraud_reputation|protection_daily|protection_stores)\b/;
const dataReads = async (name: string, input: unknown = {}, who = watched) => {
  asked = [];
  await call(name as any, who, input as any);
  return asked.filter((s) => !SETTINGS.test(s));
};

test('every screen of money, stock and statuses asked again asks the database again', async () => {
  for (const [name, input] of EXACT) {
    const first = await dataReads(name, input);
    assert.ok(first.length > 0, `${name} reads the shop’s data`);
    assert.deepEqual(await dataReads(name, input), first, `${name}: the second answer came from memory`);
  }
  // nor a saved copy of another side's figures, late on purpose (docs/late-numbers.md)
  for (const [name, input] of EXACT) assert.deepEqual((await dataReads(name, input)).filter((s) => LATE_COPIES.test(s)), [], `${name} reads a late copy`);
  // an agent's own day (Accueil): theirs only, an administrator has none
  const mine = await dataReads('stats.me', range, agent);
  assert.ok(mine.length > 0, 'stats.me reads the shop’s data');
  assert.deepEqual(await dataReads('stats.me', range, agent), mine, 'stats.me: the second answer came from memory');
});

test('money: an order’s total changed is at once in the order, the list, the money outside and the Caisse', async () => {
  const o = await deliveredOrder();
  const id = Number(o.id);
  const read = async () => ({
    order: (await get('orders.get', { id })).total,
    list: row(await get('orders.list', { q: o.ref }), id).total,
    due: (await get('cash.due')).total,
    company: (await get('caisse.overview')).outside,
    now: (await get('stats.now')).moneyDue,
  });
  const { was, now } = await seen(read, 'UPDATE orders SET total = total + 1000 WHERE id = $1', 'UPDATE orders SET total = total - 1000 WHERE id = $1', [id]);
  for (const k of Object.keys(was)) assert.equal(now[k], Number(was[k]) + 1000, k);
});

test('money: a payment written in a caisse is at once in its balance', async () => {
  const balance = async () => ({ main: (await get('caisse.overview')).main.balance as number });
  const was = await balance();
  assert.deepEqual(await balance(), was);
  const h = (await db.query('SELECT id FROM cash_handovers ORDER BY id DESC LIMIT 1'))[0] as any;
  assert.ok(h, 'the demo has a payment received');
  const { now } = await seen(balance, 'UPDATE cash_handovers SET net = net + 700 WHERE id = $1', 'UPDATE cash_handovers SET net = net - 700 WHERE id = $1', [h.id]);
  assert.equal(now.main, was.main + 700);
});

test('statuses: a parcel come back leaves « Livrées » and the money outside at once, everywhere', async () => {
  const id = Number((await deliveredOrder()).id);
  const read = async () => {
    const c = await get('orders.counts');
    return {
      status: (await get('orders.get', { id })).followStatus,
      delivered: c.follow.delivered,
      returned: c.follow.returned,
      confirmation: (await get('confirmation.counts')).livrees,
      due: (await get('cash.due')).count,
      now: (await get('stats.now')).moneyDueCount,
    };
  };
  const { was, now } = await seen(read, `UPDATE orders SET follow_status = 'returned' WHERE id = $1`, `UPDATE orders SET follow_status = 'delivered' WHERE id = $1`, [id]);
  const n = was as Record<string, number>;
  assert.deepEqual(now, { status: 'returned', delivered: n.delivered - 1, returned: n.returned + 1, confirmation: n.confirmation - 1, due: n.due - 1, now: n.now - 1 });
});

test('statuses: a new order cancelled leaves the orders to call at once', async () => {
  const id = Number((await db.query(`SELECT id FROM orders WHERE conf_status = 'new' ORDER BY id LIMIT 1`))[0].id);
  const read = async () => ({
    status: (await get('orders.get', { id })).confStatus,
    fresh: (await get('orders.counts')).conf.new,
    nouvelles: (await get('confirmation.counts')).nouvelles,
    toCall: (await get('stats.now')).toCall,
  });
  const { was, now } = await seen(read, `UPDATE orders SET conf_status = 'cancelled' WHERE id = $1`, `UPDATE orders SET conf_status = 'new' WHERE id = $1`, [id]);
  const n = was as Record<string, number>;
  assert.deepEqual(now, { status: 'cancelled', fresh: n.fresh - 1, nouvelles: n.nouvelles - 1, toCall: n.toCall - 1 });
});

test('stock: pieces added are at once in the stock, what is available and what to order', async () => {
  const s = (await db.query('SELECT variant_id, warehouse_id FROM stock WHERE qty < 0 ORDER BY variant_id LIMIT 1'))[0] as any;
  assert.ok(s, 'the demo has a product under zero (an alert)');
  const params = [s.variant_id, s.warehouse_id];
  const mine = (rows: any[]) => rows.find((r) => r.variantId === Number(s.variant_id) && r.warehouseId === Number(s.warehouse_id));
  const read = async () => {
    const line = mine(await get('catalog.stock'));
    return { qty: line.qty, available: line.available, alert: mine(await get('catalog.alerts')) ? 'alert' : 'fine' };
  };
  const { was, now } = await seen(read, 'UPDATE stock SET qty = qty + 500 WHERE variant_id = $1 AND warehouse_id = $2', 'UPDATE stock SET qty = qty - 500 WHERE variant_id = $1 AND warehouse_id = $2', params);
  assert.equal(was.alert, 'alert');
  assert.deepEqual(now, { qty: Number(was.qty) + 500, available: Number(was.available) + 500, alert: 'fine' });
});

test('the one exception: a team board stays up to 20 s late, then is right', async () => {
  assert.equal(CACHE_MS.boards, 20_000);
  const board = { ...range, area: 'livreurs' };
  const uncashed = async () => (await get('stats.board', board)).team.uncashed as number;
  const o = (await db.query(`SELECT id FROM orders WHERE livreur_id IS NOT NULL AND follow_status = 'delivered' AND NOT cashed ORDER BY id LIMIT 1`))[0] as any;
  assert.ok(o, 'the demo has money still with a livreur');
  const start = Date.now();
  let at = start;
  const clock = mock.method(Date, 'now', () => at);
  try {
    const was = await uncashed();
    await db.query('UPDATE orders SET total = total + 1000 WHERE id = $1', [o.id]);
    assert.ok(!(await dataReads('stats.board', board)).some((q) => /\b(orders|sales)\b/.test(q)), 'answered from memory');
    at = start + 19_999;
    assert.equal(await uncashed(), was, 'late on purpose');
    at = start + 20_000;
    assert.equal(await uncashed(), was + 1000, 'right after 20 s');
  } finally {
    clock.mock.restore();
    await db.query('UPDATE orders SET total = total - 1000 WHERE id = $1', [o.id]);
  }
});

/* --------------------------------- 2. what the code keeps in memory --------------------------------- */

/** The caches of Pilotix's own data → their line in CACHE_MS. A new one: its line there, its noteCache, and here. */
const CACHES: Record<string, keyof typeof CACHE_MS> = {
  'apps/server/src/api.ts#cache': 'sessions',
  'apps/server/src/mcp.ts#people': 'sessions',
  'apps/server/src/platform.ts#staffCache': 'sessions',
  'apps/server/src/core.service.ts#cache': 'shops',
  'apps/server/src/core.service.ts#settingsCache': 'settings',
  'apps/server/src/core.service.ts#sys': 'system',
  'packages/core/src/modules/board.ts#boards': 'boards',
  'packages/core/src/modules/rights.ts#cache': 'rights',
};
/** What else stays in memory, by what it holds. Never a shop screen's money, stock or order status (the data check's alarms count problems). */
const KEPT: Record<string, string[]> = {
  'Counters and marks of the control room (Doctor, alarms, speeds, builds): how Pilotix runs, no shop’s numbers': [
    'apps/server/src/api.ts#submitTimes',
    'apps/server/src/apistats.ts#days',
    'apps/server/src/apistats.ts#known',
    'apps/server/src/appbuilds.ts#days',
    'apps/server/src/appbuilds.ts#seen',
    'apps/server/src/cachestats.ts#days',
    'apps/server/src/doctor.ts#breakers',
    'apps/server/src/doctor.ts#couriers',
    'apps/server/src/doctor.ts#docLast',
    'apps/server/src/doctor.ts#docPlacing',
    'apps/server/src/doctor.ts#docReading',
    'apps/server/src/doctor.ts#failDays',
    'apps/server/src/doctor.ts#failedJobs',
    'apps/server/src/doctor.ts#history',
    'apps/server/src/doctor.ts#jobs',
    'apps/server/src/doctor.ts#peerWatch',
    'apps/server/src/doctor.ts#siteWatches',
    'apps/server/src/doctor.ts#seen',
    'apps/server/src/doctor.ts#streaks',
    'apps/server/src/doctor.ts#versions',
    'apps/server/src/keychange.ts#last',
    'apps/server/src/offsite.ts#running',
    'apps/server/src/securityexam.ts#last',
    'apps/server/src/securityexam.ts#running',
    'apps/server/src/shields.ts#counts',
    'apps/server/src/shields.ts#list',
    'apps/server/src/shields.ts#t',
    'apps/server/src/shields.ts#watched',
    'apps/server/src/sourcemaps.ts#kept',
    'apps/server/src/sourcemaps.ts#missing',
    'apps/server/src/trap.ts#lastLine',
    'apps/server/src/trap.ts#seen',
    'apps/server/src/watchers.ts#alertMemory',
    'apps/server/src/watchers.ts#outside',
    'apps/server/src/watchers.ts#robot',
    'apps/server/src/watchers.ts#robotFailedBefore',
  ],
  'Limits, queues and work under way: who may ask again, what is being done, who is listening': [
    'apps/server/src/core.service.ts#domainFails',
    'apps/server/src/core.service.ts#listeners',
    'apps/server/src/core.service.ts#touched',
    'apps/server/src/courierWatch.ts#chain',
    'apps/server/src/hookqueue.ts#cmQueues',
    'apps/server/src/hookqueue.ts#conns',
    'apps/server/src/hookqueue.ts#latest',
    'apps/server/src/hookqueue.ts#running',
    'apps/server/src/hookqueue.ts#workers',
    'apps/server/src/integrity.ts#usedHere',
    'apps/server/src/jobs.ts#running',
    'apps/server/src/limits.ts#asked',
    'apps/server/src/limits.ts#attempts',
    'apps/server/src/limits.ts#clearedAt',
    'apps/server/src/mail.ts#failed',
    'apps/server/src/mail.ts#lines',
    'apps/server/src/mail.ts#waiting',
    'apps/server/src/mailqueue.ts#conns',
    'apps/server/src/mailqueue.ts#gone',
    'apps/server/src/ratelimit.ts#hits',
    'apps/server/src/turnstile.ts#running',
    'packages/core/src/breaker.ts#states',
    'packages/core/src/couriers/util.ts#answerWatchers',
    'packages/core/src/couriers/util.ts#refused',
    'packages/core/src/couriers/zrgate.ts#buckets',
    'packages/core/src/couriers/zrgate.ts#shared',
    'packages/core/src/modules/cm.ts#authorQueue',
    'packages/core/src/modules/communelinks.ts#freshAt',
  ],
  'Keys, tokens and ended sessions': [
    'apps/server/src/alertwa.ts#sender',
    'apps/server/src/core.service.ts#revoked',
    'apps/server/src/fcm.ts#access',
    'apps/server/src/fcm.ts#account',
    'apps/server/src/fcm.ts#asking',
    'apps/server/src/secretbox.ts#current',
    'apps/server/src/turnstile.ts#cache',
    'packages/core/src/dellal-server.ts#leadKeyCache',
    'packages/core/src/meta.ts#chatDatasets',
    'packages/core/src/modules/users.ts#dummy',
    'packages/core/src/platform/accounts.ts#dummy',
    'packages/core/src/platform/procs.ts#dummy',
    'packages/core/src/platform/reputation.ts#peppers',
  ],
  'The delivery companies’ own lists: wilayas, communes, bureaus, the names of their statuses (never a parcel’s)': [
    'packages/core/src/couriers/index.ts#COMMUNES_KEPT',
    'packages/core/src/couriers/load.ts#communeCache',
    'packages/core/src/couriers/maystro.ts#cache',
    'packages/core/src/couriers/mdm.ts#cache',
    'packages/core/src/couriers/near.ts#CODES',
    'packages/core/src/couriers/near.ts#STATUSES',
    'packages/core/src/couriers/near.ts#cache',
    'packages/core/src/couriers/util.ts#OTHER_NAMES',
    'packages/core/src/couriers/yalidine.ts#wcache',
    'packages/core/src/couriers/zimou.ts#cache',
    'packages/core/src/couriers/zr.ts#cache',
    'packages/core/src/couriers/zr.ts#hubsDown',
    'packages/core/src/couriers/zr.ts#kept',
    'packages/core/src/couriers/zr.ts#stateIds',
  ],
  'Things that do not depend on a shop’s data: programs, word lists, the calendar, other sites’ files, the latest app': [
    'apps/server/src/cuts.ts#isps',
    'apps/server/src/oldapp.ts#known',
    'packages/core/src/dellal-server.ts#sharpLib',
    'packages/core/src/photo-prepare.ts#sharpLib',
    'packages/core/src/modules/pilotlearn.ts#RX',
    'packages/core/src/modules/vocab.ts#mem',
    'packages/core/src/platform/appUpdate.ts#kept',
    'packages/core/src/spy-server.ts#robotsCache',
    'packages/shared/src/geo.ts#index',
    'packages/shared/src/sha256.ts#K',
    'packages/shared/src/social.ts#byYear',
  ],
  'The alarms of the control room’s data check (every 30 min): how many products under zero, wrong totals and double orders each store has, as a warning with its time; no shop screen reads it': [
    'apps/server/src/watchers.ts#data',
  ],
  'A person’s rights, as long as their session is kept (CACHE_MS.sessions), forgotten when a right changes': [
    'packages/core/src/modules/rights.ts#memo',
  ],
  'This call’s own work, or the browser preview': [
    'packages/core/src/db.ts#params',
    'packages/core/src/db.ts#parts',
    'packages/core/src/modules/pay.ts#SPACE',
    'packages/core/src/modules/social.ts#demo',
  ],
  'Counts late on purpose, no money, stock or status: the control room’s orders per store (1 min) and rows per store (30 min), the public page of the Pro marketers (1 min), the time of a store’s newest order (10 min, to let a sleeping store’s jobs rest)': [
    'apps/server/src/jobs.ts#newest',
    'packages/core/src/platform/procs.ts#usageCache',
    'packages/core/src/platform/dbsize.ts#kept',
    'apps/server/src/api.ts#prosCache',
  ],
};

const ROOT = join(__dirname, '..', '..', '..', '..'); // dist/test → repo root
const HOMES = ['packages/core/src', 'packages/shared/src', 'apps/server/src'];
const NOT_LIVE = new Set(['test', 'seeds', 'node_modules']);
const files = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (NOT_LIVE.has(e.name) ? [] : files(`${dir}/${e.name}`)) : e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [`${dir}/${e.name}`] : []));

/** Types that hold no answer: a number, a text, a date, a function, a connection, a timer. */
const PLAIN = /^(number|string|boolean|Date|null|undefined|IORedis|Promise<void>|Queue(<.*>)?|Worker(<.*>)?|Server|NodeJS\.Timeout|readonly number\[\])$/;
/** Things made once that hold no answer. */
const TOOLS = /^(RegExp|Date|Logger|Error|TextEncoder|TextDecoder|Intl\.\w+|AsyncLocalStorage(<.*>)?|URL|AbortController)$/;
const bare = (e?: ts.Expression): ts.Expression | undefined => (e && (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)) ? bare(e.expression) : e);

/** The names a file keeps between two calls and that can hold an answer: its own variables and its classes' fields. */
function keeps(text: string): string[] {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  // names filled later: `x.y = …`, `x[k] = …`, `x.set(…)`, `x.push(…)`
  const filled = new Set<string>();
  const root = (n: ts.Expression): string => {
    const b = bare(n)!;
    if ((ts.isPropertyAccessExpression(b) || ts.isElementAccessExpression(b)) && bare(b.expression)!.kind !== ts.SyntaxKind.ThisKeyword) return root(b.expression);
    return b.getText(sf);
  };
  const look = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && (ts.isPropertyAccessExpression(n.left) || ts.isElementAccessExpression(n.left))) filled.add(root(n.left.expression));
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^(set|add|push|unshift|splice)$/.test(n.expression.name.text)) filled.add(root(n.expression.expression));
    if (ts.isCallExpression(n) && n.expression.getText(sf) === 'Object.assign' && n.arguments.length) filled.add(root(n.arguments[0]));
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && /^\(*(globalThis|global)\b./.test(n.left.getText(sf))) out.push(n.left.getText(sf));
    ts.forEachChild(n, look);
  };
  look(sf);
  // a class written in this file: its own fields are read below
  const own = new Set(sf.statements.filter(ts.isClassDeclaration).filter((c) => !c.heritageClauses?.some((h) => h.token === ts.SyntaxKind.ExtendsKeyword)).map((c) => c.name?.text));
  const plainType = (t: ts.TypeNode): boolean => {
    if (ts.isParenthesizedTypeNode(t)) return plainType(t.type);
    if (ts.isFunctionTypeNode(t)) return true;
    if (ts.isUnionTypeNode(t)) return t.types.every(plainType);
    return ts.isLiteralTypeNode(t) || PLAIN.test(t.getText(sf));
  };
  const check = (d: ts.VariableDeclaration | ts.PropertyDeclaration | ts.ParameterDeclaration, fixed: boolean) => {
    const name = d.name.getText(sf);
    const v = bare(d.initializer);
    if (d.type && plainType(d.type)) return;
    if (v && (ts.isArrowFunction(v) || ts.isFunctionExpression(v))) return;
    const collection = !!v && ts.isNewExpression(v) && /^(Weak)?(Map|Set)$/.test(v.expression.getText(sf));
    const empty = !!v && ((collection && !(v as ts.NewExpression).arguments?.length) || (ts.isObjectLiteralExpression(v) && !v.properties.length) || (ts.isArrayLiteralExpression(v) && !v.elements.length));
    const holder = !!v && (collection || ts.isObjectLiteralExpression(v) || ts.isArrayLiteralExpression(v));
    // an object of a class (`new LRUCache(…)`), a bare object, or what a cache maker gives (`memoize(…)`)
    const made = !!v && !collection && ((ts.isNewExpression(v) && !TOOLS.test(v.expression.getText(sf)) && !own.has(v.expression.getText(sf))) || (ts.isCallExpression(v) && /cache|memo|lru|^ttl|^Object\.create$/i.test(v.expression.getText(sf))));
    const choice = !!v && ts.isConditionalExpression(v) && [v.whenTrue, v.whenFalse].some((x) => ts.isNewExpression(bare(x)!));
    if (fixed) {
      if (d.type && /^Readonly(Set|Map)</.test(d.type.getText(sf))) return;
      // a field given its value in the constructor
      if (made || choice || (!v && ts.isPropertyDeclaration(d)) || empty || (holder && (filled.has(name) || filled.has(`this.${name}`)))) out.push(name);
      return;
    }
    // may be replaced: anything but a number, a text or yes/no written there
    if (!d.type && v && (ts.isNumericLiteral(v) || ts.isPrefixUnaryExpression(v) || ts.isStringLiteral(v) || v.kind === ts.SyntaxKind.TrueKeyword || v.kind === ts.SyntaxKind.FalseKeyword || /^(Date\.now\(\)|[A-Z_]+)$/.test(v.getText(sf)))) return;
    out.push(name);
  };
  const has = (n: ts.PropertyDeclaration, k: ts.SyntaxKind) => !!n.modifiers?.some((m) => m.kind === k);
  const fields = (n: ts.Node): void => {
    if (ts.isPropertyDeclaration(n) && !has(n, ts.SyntaxKind.DeclareKeyword)) check(n, has(n, ts.SyntaxKind.ReadonlyKeyword));
    if (ts.isParameter(n) && n.initializer && ts.isParameterPropertyDeclaration(n, n.parent)) check(n, true);
    ts.forEachChild(n, fields);
  };
  const top = (list: readonly ts.Statement[]): ts.Statement[] => list.flatMap((x) => (ts.isBlock(x) ? top(x.statements) : ts.isModuleDeclaration(x) && x.body && ts.isModuleBlock(x.body) ? top(x.body.statements) : [x]));
  for (const s of top(sf.statements)) if (ts.isVariableStatement(s) && !s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) for (const d of s.declarationList.declarations) check(d, !!(s.declarationList.flags & ts.NodeFlags.Const));
  for (const s of sf.statements) if (ts.isExportAssignment(s) && ts.isNewExpression(bare(s.expression)!)) out.push('default');
  fields(sf);
  return out;
}

test('the reader sees a new cache, however it is written, and not what holds no answer', () => {
  const found = [
    'const stock = new Map<number, number>();',
    'const byShop = new WeakMap<object, { at: number; v: unknown }>();',
    'let due: { at: number; v: Due } | null = null;',
    'let asking: Promise<Due> | null = null;',
    'let last;',
    'const kept: Record<string, Due> = {};',
    'const one = { v: null as Due | null }; function f(d: Due) { one.v = d; }',
    'const some = new Map([[1, 2]]); function f() { some.set(3, 4); }',
    'export class A { private totals = new Map<number, number>(); }',
    'export class A { private static last: { at: number; v: Due } | null = null; }',
    'export class A { private readonly totals = { v: 0 }; f() { this.totals.v = 1; } }',
    'const stock = new LRUCache<number, number>({ max: 100 });',
    'const due = memoize(load, 20_000);',
    'const rows = ttlCache(20_000);',
    'const kept = Object.create(null);',
    'const list = new Array<Due>();',
    'const kept = { at: 0, rows: [] }; function f(d: Due) { Object.assign(kept, d); }',
    'export class A { constructor(private readonly due = new Map<number, Due>()) {} }',
    'export class A { private readonly due: Map<number, Due>; constructor() { this.due = new Map(); } }',
    'let all: ReadonlyMap<number, Due> = new Map();',
    'function f(d: Due) { globalThis.due = d; }',
    'const kept = { byShop: new Map() }; function f(d: Due) { kept.byShop.set(1, d); }',
    'const kept = { byShop: {} as any }; function f(d: Due) { kept.byShop[1] = d; }',
    'export class A { private kept = { byShop: new Map() }; f(d: Due) { this.kept.byShop.set(1, d); } }',
    'function f(d: Due) { (globalThis as any).due ??= d; }',
    'class Kept extends Map<number, Due> {} const due = new Kept();',
    'const due = process.env.X ? new Map<number, Due>() : null;',
    'export default new LRUCache({ max: 10 });',
    'namespace A { const due = new Map<number, Due>(); }',
    '{ const due = new Map<number, Due>(); }',
  ];
  for (const src of found) assert.equal(keeps(src).length, 1, src);
  const nothing = [
    'const NAMES = new Set(["a"]);', 'const RULES = { a: 1 };', 'let n = 0;', 'let on = false;', 'let redis: IORedis | null = null;', 'let timer: NodeJS.Timeout | null = null;',
    'let tell: ((x: number) => void) | null = null;', 'function f() { const m = new Map(); let x = null; }', 'export class A { private n = 0; f = () => 1; }',
  ];
  for (const src of nothing) assert.deepEqual(keeps(src), [], src);
});

test('nothing new stays in the server’s memory without its line: a cache in CACHE_MS, or what it holds', () => {
  const found = HOMES.flatMap(files).flatMap((f) => [...new Set(keeps(readFileSync(join(ROOT, f), 'utf8')))].map((n) => `${f}#${n}`)).sort();
  const known = [...Object.keys(CACHES), ...Object.values(KEPT).flat()].sort();
  assert.equal(new Set(known).size, known.length, 'each name is written once');
  assert.deepEqual(
    found.filter((x) => !known.includes(x)),
    [],
    'New in the server’s memory. Money, stock or an order’s status: never, read the database. Another cache of Pilotix’s data: its time in CACHE_MS (core/src/cachemeter.ts), noteCache at each read, its line in CACHES here. Anything else: its line in KEPT here.',
  );
  assert.deepEqual(known.filter((x) => !found.includes(x)), [], 'gone from the code: take its line out');
});

test('each cache keeps for its time of CACHE_MS and counts its reads', () => {
  assert.deepEqual([...new Set(Object.values(CACHES))].sort(), Object.keys(CACHE_MS).sort(), 'every line of CACHE_MS has its cache here');
  for (const [at, name] of Object.entries(CACHES)) {
    const src = readFileSync(join(ROOT, at.split('#')[0]), 'utf8');
    assert.match(src, new RegExp(`noteCache\\('${name}'`), `${at} counts its reads`);
    // the boards' time is set by the server (BOARD_CACHE_MS, else CACHE_MS.boards)
    const timed = name === 'boards' ? readFileSync(join(ROOT, 'apps/server/src/core.service.ts'), 'utf8') : src;
    assert.match(timed, new RegExp(`CACHE_MS\\.${name}\\b`), `${at} keeps for CACHE_MS.${name}`);
  }
});

/** The files that talk to Redis (queues, counters, words between the copies). None keeps a shop's money, stock or statuses there. */
const REDIS = ['apistats', 'appbuilds', 'bothlock', 'cacheclear', 'cachestats', 'doctor', 'doctorcopies', 'hookqueue', 'jobs', 'limits', 'liverelay', 'mailqueue', 'queuewait', 'ratelimit', 'zrshare'];
test('no new file talks to Redis without its line', () => {
  const found = HOMES.flatMap(files).filter((f) => /from ['"](ioredis|bullmq)['"]|(require|import)\(['"](ioredis|bullmq)['"]\)/.test(readFileSync(join(ROOT, f), 'utf8')));
  assert.deepEqual(found.sort(), REDIS.map((n) => `apps/server/src/${n}.ts`).sort(), 'a new file keeping answers in Redis is a cache too: never money, stock or statuses');
});
