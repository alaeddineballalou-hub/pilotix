// Marketing › Publicité (18 Dec 2026): one advice per ad set, the same everywhere (« Que faire ? », the Diagnosis column,
// Pilote auto); an ad set that sells several products judged on all of them; « Tout arrêter » and Pilote auto on the
// shop's own ad account only; « Augmenter » on the right ad set; suggestions that follow the budget.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { adsDeliveryRate, budgetUsed } from '@pilotix/shared';
import { call, Ctx, Db, setSetting } from '../index';
import { META_TOKEN_KEY, setRaw } from '../modules/admin';
import { addDays, adsetDiagnostic, setVerdict, type DayRow } from '../modules/ads';
import { pilotRun, syncStructure } from '../modules/adsmgr';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let P: number[] = [];
const today = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
const MAIN = '111111';
const OTHER = '222222';
before(async () => {
  ({ db, as } = await setup(60));
  await setRaw(db, META_TOKEN_KEY, 'tok');
  await setSetting(db, 'meta', { adAccountId: MAIN, adAccountIds: [MAIN, OTHER], hasToken: true });
  // one dollar rate, of an older month
  await db.query('DELETE FROM fx_rates');
  await db.query(`INSERT INTO fx_rates (ym, rate) VALUES ('2026-01', 250)`);
  P = (await db.query('SELECT id FROM products ORDER BY id LIMIT 4')).map((r: any) => Number(r.id));
});
beforeEach(async () => {
  // only this file's ad sets, and no order before each test's own
  for (const t of ['ad_suggestions', 'ad_actions', 'ad_daily', 'ad_insights', 'ads']) await db.query(`DELETE FROM ${t}`);
  await db.query('DELETE FROM adsets');
  await db.query(`UPDATE orders SET created_at = '2025-01-01T10:00:00Z', utm = NULL, adset_id = NULL`);
  await db.query(`DELETE FROM settings WHERE key IN ('ads_reach', 'pilot_ads')`);
});

/** Meta gives nothing new: the tables are what this test wrote */
const quiet: Ctx['server'] = {
  courier: async () => ({}),
  hashPassword: async (p) => p,
  meta: async (action: string, args: any) => {
    if (action === 'insights') return { adsets: [], ads: [], adsetDays: [], adDays: [], failed: [MAIN] };
    if (action === 'structure') return { accounts: [], campaigns: [], adsets: [] };
    if (action === 'reach') throw new Error('not asked here');
    if (action === 'update') return { status: args.status ?? 'ACTIVE', dailyBudgetCents: args.dailyBudgetCents ?? null };
    return {};
  },
};
const owner = (server: Ctx['server'] = quiet) => as(EMAILS.vendeur, server);
interface SetIn {
  id: string;
  products: number[];
  account?: string;
  status?: string;
  /** dollars a day */
  budget?: number | null;
  /** dollars spent each of its last days (today first) */
  spend?: number[];
  purchases?: number;
  /** its ads: name → the product its page sells (null: not known), and its share of the spend */
  ads?: { id: string; product: number | null; share?: number; status?: string; video3s?: number }[];
}
async function adset(x: SetIn) {
  await db.query(`INSERT INTO adsets (id, name, campaign, product_ids, status, account_id, daily_budget_cents, currency) VALUES ($1, $2, 'C', $3, $4, $5, $6, 'USD')`, [x.id, `Ad set ${x.id}`, x.products, x.status ?? 'ACTIVE', x.account ?? MAIN, x.budget === null ? null : (x.budget ?? 10) * 100]);
  const ads: NonNullable<SetIn['ads']> = x.ads ?? x.products.map((p, k) => ({ id: `${x.id}-ad${k}`, product: p, share: 1 / x.products.length }));
  for (const a of ads) await db.query(`INSERT INTO ads (id, adset_id, name, status, is_video, link_product_id) VALUES ($1, $2, $1, $3, true, $4)`, [a.id, x.id, a.status ?? 'ACTIVE', a.product]);
  for (const [k, usd] of (x.spend ?? [10, 10, 10, 10, 10, 10, 10, 10, 10, 10]).entries()) {
    const day = addDays(today, -k);
    await db.query(`INSERT INTO ad_insights (day, adset_id, spend_cents, impressions, reach, clicks, lpv, purchases, video_3s, thruplays) VALUES ($1, $2, $3, 1000, 900, 20, 15, $4, 400, 200)`, [day, x.id, Math.round(usd * 100), x.purchases ?? 2]);
    for (const a of ads) await db.query(`INSERT INTO ad_daily (day, ad_id, adset_id, spend_cents, impressions, reach, clicks, lpv, purchases, video_3s, thruplays) VALUES ($1, $2, $3, $4, 1000, 900, 20, 15, 1, $5, 200)`, [day, a.id, x.id, Math.round(usd * 100 * (a.share ?? 1 / ads.length)), a.video3s ?? 400]);
  }
}
let used = 0;
/** orders of a product, received yesterday: delivered at this price (or returned, or refused on the phone) */
async function orders(pid: number, n: number, o: { delivered: number; returned?: number; refused?: number; adset?: string; price?: number; gone?: number }) {
  const ids = (await db.query('SELECT id FROM orders ORDER BY id OFFSET $1 LIMIT $2', [used, n])).map((r: any) => Number(r.id));
  assert.equal(ids.length, n, 'the demo has enough orders');
  used = (used + n) % 40;
  const v = Number((await db.query('SELECT id FROM product_variants WHERE product_id = $1 ORDER BY id LIMIT 1', [pid]))[0].id);
  await db.query('DELETE FROM order_items WHERE order_id = ANY($1)', [ids]);
  await db.query(`DELETE FROM order_events WHERE kind = 'conf_status' AND order_id = ANY($1)`, [ids]);
  for (const id of ids) await db.query('INSERT INTO order_items (order_id, variant_id, product_id, name, qty, unit_price, purchase_price) VALUES ($1, $2, $3, $4, 1, $5, 1000)', [id, v, pid, 'x', o.price ?? 6000]);
  const at = new Date(Date.parse(`${addDays(today, -1)}T10:00:00Z`)).toISOString();
  const put = (list: number[], conf: string, follow: string | null) =>
    db.query(`UPDATE orders SET created_at = $2, conf_status = $3, follow_status = $4, total = $5, delivery_cost = 500, utm = $6, courier_fees = NULL, has_upsell = false WHERE id = ANY($1)`, [list, at, conf, follow, o.price ?? 6000, o.adset ? JSON.stringify({ adset_id: o.adset }) : null]);
  let k = 0;
  const take = (c: number) => ids.slice(k, (k += c));
  await put(take(o.delivered), 'confirmed', 'delivered');
  await put(take(o.returned ?? 0), 'confirmed', 'returned');
  await put(take(o.gone ?? 0), 'confirmed', 'cancelled');
  await put(take(o.refused ?? 0), 'cancelled', null);
  await put(ids.slice(k), 'confirmed', 'shipped');
}
const month = { from: addDays(today, -29), to: today };
const see = async (o: object = {}): Promise<any> => call('ads.overview', await owner(), { ...month, ...o });
const setOf = (ov: any, id: string) => ov.adsets.find((x: any) => x.id === id);

// ---------------------------------------------------------------- the rules alone
const day = (o: Partial<DayRow> = {}): DayRow => ({ day: '2026-10-01', adsetId: 'x', spendCents: 1000, impressions: 1000, reach: 800, clicks: 20, lpv: 15, purchases: 1, video3s: 300, thruplays: 80, ...o });
const week = (o: Partial<DayRow> = {}) => Array.from({ length: 7 }, () => day(o));

test('one ad set: its first two days are not judged, photos have no hook, the real frequency, a raise only when the budget is spent', () => {
  assert.equal(adsetDiagnostic(week({ purchases: 0 }), [], 'cut', 5, { daysOn: 1, judgeDays: 2 }).k, 'wait');
  assert.equal(adsetDiagnostic(week({ purchases: 0 }), [], 'cut', 5, { daysOn: 2, judgeDays: 2 }).k, 'cut');
  // Meta counts 3 s views on photos too: an ad set of photos never has a « hook faible »
  assert.equal(adsetDiagnostic(week({ video3s: 10 }), week({ video3s: 10 }), null, null).k, 'hook', 'on its days alone, as before');
  assert.equal(adsetDiagnostic(week({ video3s: 10 }), week({ video3s: 10 }), null, null, { video: null }).k, 'ok');
  // 1 400 views of 3 s by 5 000 people: 28 %, not the 19 % of the impressions
  const video = { v3: 1400, imp: 7400, reach: 5000, prevV3: 1400, prevImp: 7400 };
  assert.equal(adsetDiagnostic(week(), week(), null, null, { video }).k, 'ok');
  assert.equal(adsetDiagnostic(week(), week(), null, null, { video: { ...video, v3: 900, prevV3: 900 } }).k, 'hook');
  // the days' reach adds up to 5 600 (frequency 1.25); the week's is 2 500 (2.8): always the same people
  const dear = week({ spendCents: 1400 });
  assert.equal(adsetDiagnostic(dear, week(), null, null).k, 'ok');
  assert.equal(adsetDiagnostic(dear, week(), null, null, { reach: 2500 }).k, 'audience');
  assert.equal(adsetDiagnostic(dear, week(), null, null, { reach: null }).k, 'ok', 'not known: no rule reads it');
  // a product that earns well: « raise », never « its hook is bad » nor « its page is bad » beside it
  const good = week({ video3s: 100, lpv: 30, purchases: 0, spendCents: 300 });
  assert.equal(adsetDiagnostic(good, good, 'scale', null).k, 'scale');
  assert.equal(adsetDiagnostic(good, good, 'scale', null, { used: false }).k, 'ok', 'its budget is not spent: raising it changes nothing');
  assert.equal(adsetDiagnostic(week({ purchases: 2 }), week(), null, null, { used: false }).k, 'ok');
});

test('an ad set that sells several products: all of them lose, some of them, all of them earn', () => {
  const p = (productId: number, advice: any, share: number) => ({ productId, advice, share });
  assert.deepEqual(setVerdict([p(1, 'cut', 0.5), p(2, 'loss', 0.5)]), { product: 'cut', losers: [] });
  assert.deepEqual(setVerdict([p(1, 'scale', 0.6), p(2, 'cutdel', 0.4)]), { product: null, losers: [2] });
  assert.deepEqual(setVerdict([p(1, 'scale', 0.6), p(2, 'scale', 0.4)]), { product: 'scale', losers: [] });
  assert.deepEqual(setVerdict([p(1, 'scale', 0.6), p(2, 'keep', 0.4)]), { product: null, losers: [] });
  assert.deepEqual(setVerdict([p(1, 'scale', 0.95), p(2, 'cut', 0.05)]), { product: 'scale', losers: [] }, 'one it barely spends on does not count');
  assert.deepEqual(setVerdict([p(1, 'cut', 0), p(2, null, 0)]), { product: null, losers: [1] });
  assert.deepEqual(setVerdict([]), { product: null, losers: [] });
  const d = adsetDiagnostic(week(), week(), null, null, { losers: ['Gigoteuse'] });
  assert.deepEqual([d.k, d.tone, d.names], ['part', 'bad', ['Gigoteuse']]);
});

test('the delivery rate, one formula everywhere; a budget « nearly all spent »', () => {
  assert.equal(adsDeliveryRate({ d: 8, c: 13, run: 2 }), 8 / 11, 'those on the road are not counted yet');
  assert.equal(adsDeliveryRate({ d: 0, c: 4, run: 4 }), null);
  assert.equal(adsDeliveryRate({ d: 5, c: 10 }), 0.5);
  assert.deepEqual([budgetUsed(8, 10), budgetUsed(7.9, 10), budgetUsed(null, 10), budgetUsed(3, null)], [true, false, true, true]);
});

// ---------------------------------------------------------------- the page
test('the page: an ad set of two products is judged on both, with the ads of each one; a paused one is not judged', async () => {
  const [a, b] = P;
  await adset({ id: 'both', products: [a, b], ads: [{ id: 'ad-a', product: a, share: 0.5 }, { id: 'ad-b', product: b, share: 0.5 }, { id: 'ad-off', product: b, share: 0, status: 'PAUSED' }, { id: 'ad-x', product: null, share: 0 }] });
  await adset({ id: 'off', products: [a], status: 'PAUSED', spend: [1] });
  await orders(a, 20, { delivered: 18 });
  await orders(b, 20, { delivered: 6, returned: 14, price: 1200 });
  const ov = await see();
  const row = (p: number) => ov.products.find((x: any) => x.productId === p).advice.k;
  assert.deepEqual([row(a), row(b)], ['scale', 'loss']);
  const s = setOf(ov, 'both');
  const name = (await db.query('SELECT name FROM products WHERE id = $1', [b]))[0].name;
  assert.deepEqual([s.diag.k, s.diag.names], ['part', [name]]);
  assert.deepEqual(s.adsOn.map((x: any) => [x.id, x.productId]), [['ad-a', a], ['ad-b', b], ['ad-x', null]], 'its ads still on, each with its page’s product');
  assert.deepEqual([setOf(ov, 'off').diag.k, setOf(ov, 'off').diag.tone, setOf(ov, 'off').adsOn], ['off', 'off', null]);
});

test('« Augmenter »: the ad set that spends on this product and all its budget, never another product’s campaign', async () => {
  const [a, b] = P;
  // the biggest budget is a shared ad set that does not spend half of it; its own one spends it all
  await adset({ id: 'big', products: [a, b], budget: 200, spend: Array(10).fill(80) });
  await adset({ id: 'own', products: [a], budget: 20, spend: Array(10).fill(19) });
  await orders(a, 20, { delivered: 18, price: 40_000 });
  await orders(b, 20, { delivered: 18, price: 40_000 });
  let ov = await see();
  const raise = (p: number) => ov.products.find((x: any) => x.productId === p).raise;
  assert.deepEqual(raise(a), { adsetId: 'own', why: null, diag: null });
  assert.deepEqual(raise(b), { adsetId: null, why: 'room', diag: null }, 'Meta does not spend the budget it has');
  // the shared one spends all its budget: it is the only one for B, and A keeps its own
  await db.query(`UPDATE ad_insights SET spend_cents = 19500 WHERE adset_id = 'big'`);
  ov = await see();
  assert.deepEqual([raise(a).adsetId, raise(b).adsetId], ['own', 'big']);
  await db.query(`UPDATE adsets SET status = 'PAUSED'`);
  ov = await see();
  assert.deepEqual(raise(a), { adsetId: null, why: 'off', diag: null });
});

test('« Confirmées » and « Retour »: the orders confirmed then cancelled are counted, apart', async () => {
  await adset({ id: 'one', products: [P[0]] });
  await orders(P[0], 20, { delivered: 8, returned: 3, gone: 4 });
  const m = (await see()).products.find((x: any) => x.productId === P[0]).money;
  assert.deepEqual([m.c, m.d, m.r, m.gone, m.run], [20, 8, 3, 4, 5]);
  assert.equal(m.d + m.r + m.gone + m.run, m.c, 'every confirmed order is somewhere');
});

test('the month’s dollar rate: the page knows when it is borrowed from another month', async () => {
  assert.deepEqual([(await see()).fx.own, (await see()).fx.rate > 0], [false, true]);
  await call('ads.setFx', await owner(), { ym: today.slice(0, 7), rate: 255 });
  assert.deepEqual([(await see()).fx.own, (await see()).fx.rate], [true, 255]);
  await db.query('DELETE FROM fx_rates WHERE ym = $1', [today.slice(0, 7)]);
});

// ---------------------------------------------------------------- the buttons and Pilote auto
test('« Tout arrêter » pauses the shop’s own ad account, never the others', async () => {
  await adset({ id: 'mine-1', products: [P[0]] });
  await adset({ id: 'mine-2', products: [P[1]] });
  await adset({ id: 'theirs', products: [P[0]], account: OTHER });
  const st: any = await call('ads.ctl.state', await owner(), {});
  assert.deepEqual([st.stops.n, st.stops.others], [2, 1], 'the window says it before');
  const r: any = await call('ads.ctl.stopAll', await owner(), { on: true });
  assert.equal(r.paused, 2);
  const status = async () => Object.fromEntries((await db.query('SELECT id, status FROM adsets')).map((x: any) => [x.id, x.status]));
  assert.deepEqual(await status(), { 'mine-1': 'PAUSED', 'mine-2': 'PAUSED', theirs: 'ACTIVE' });
  const back: any = await call('ads.ctl.stopAll', await owner(), { on: false });
  assert.equal(back.resumed, 2);
  assert.deepEqual(await status(), { 'mine-1': 'ACTIVE', 'mine-2': 'ACTIVE', theirs: 'ACTIVE' });
  // a marketer does not see it
  assert.equal(((await call('ads.ctl.state', await as(EMAILS.marketer, quiet), {})) as any).stops, null);
});

test('Pilote auto: the shop’s ad account only, and the page says the same words', async () => {
  // both lose money on the week: an order costs far more than it leaves
  await adset({ id: 'mine', products: [P[0]], budget: 50, spend: Array(10).fill(49) });
  await adset({ id: 'theirs', products: [P[0]], account: OTHER, budget: 50, spend: Array(10).fill(49) });
  await orders(P[0], 20, { delivered: 15, adset: 'mine', price: 6000 });
  await pilotRun(await owner());
  const open = async () => db.query(`SELECT rule_key, object_id, value::float8 AS value, why FROM ad_suggestions WHERE status = 'open' ORDER BY object_id`);
  const [s, ...more] = await open();
  assert.deepEqual([s.rule_key, s.object_id, s.value, more.length], ['trim', 'mine', 40, 0]);
  const row = setOf(await see(), 'mine');
  assert.deepEqual([row.diag.k, row.diag.tone, row.pilot.rule, row.pilot.value], ['trim', 'mid', 'trim', 40]);
  // the marketer's page too
  assert.equal(((await call('mk.adset', await owner(), { id: 'mine' })) as any).diag.k, 'trim');
});

test('a suggestion follows the budget: today’s numbers at each check, never applied over another budget', async () => {
  await adset({ id: 'mine', products: [P[0]], budget: 50, spend: Array(10).fill(49) });
  await orders(P[0], 20, { delivered: 15, adset: 'mine', price: 6000 });
  await pilotRun(await owner());
  const one = async () => (await db.query(`SELECT id, value::float8 AS value, why FROM ad_suggestions WHERE object_id = 'mine' AND status = 'open'`))[0];
  const first = await one();
  assert.deepEqual([first.value, first.why.from], [40, 50]);
  // the budget changed in Meta meanwhile (25 $): « 50 → 40 » would raise it
  await db.query(`UPDATE adsets SET daily_budget_cents = 2500 WHERE id = 'mine'`);
  await assert.rejects(call('ads.pilot.decide', await owner(), { id: Number(first.id), apply: true }), /a changé depuis/);
  assert.equal((await db.query(`SELECT daily_budget_cents FROM adsets WHERE id = 'mine'`))[0].daily_budget_cents, 2500);
  // « Vérifier maintenant »: the same suggestion, up to date
  await pilotRun(await owner());
  const now = await one();
  assert.deepEqual([Number(now.id), now.value, now.why.from], [Number(first.id), 20, 25]);
  const r: any = await call('ads.pilot.decide', await owner(), { id: Number(now.id), apply: true });
  assert.equal(r.status, 'applied');
  assert.equal((await db.query(`SELECT daily_budget_cents FROM adsets WHERE id = 'mine'`))[0].daily_budget_cents, 2000);
  // just lowered: left alone 72 h
  await pilotRun(await owner());
  assert.equal(await one(), undefined);
});

test('« Ignorer » holds 72 h (the same suggestion came back 15 minutes later)', async () => {
  await adset({ id: 'mine', products: [P[0]], budget: 50, spend: Array(10).fill(49) });
  await orders(P[0], 20, { delivered: 15, adset: 'mine', price: 6000 });
  await pilotRun(await owner());
  const id = Number((await db.query(`SELECT id FROM ad_suggestions WHERE status = 'open'`))[0].id);
  await call('ads.pilot.decide', await owner(), { id, apply: false });
  await pilotRun(await owner());
  const open = async () => (await db.query(`SELECT count(*)::int AS n FROM ad_suggestions WHERE status = 'open'`))[0].n;
  assert.equal(await open(), 0);
  await db.query(`UPDATE ad_suggestions SET decided_at = now() - interval '73 hours' WHERE id = $1`, [id]);
  await pilotRun(await owner());
  assert.equal(await open(), 1);
});

test('a budget changed in the Ads Manager is a change too: Pilote auto waits 72 h', async () => {
  await adset({ id: 'mine', products: [P[0]], budget: 10 });
  await db.query(`UPDATE adsets SET changed_at = now() - interval '9 days'`);
  const meta = (cents: number): Ctx['server'] => ({ ...quiet!, meta: async (action: string) => (action === 'structure' ? { accounts: [], campaigns: [], adsets: [{ id: 'mine', name: 'x', accountId: MAIN, campaignId: '', status: 'ACTIVE', dailyBudgetCents: cents }] } : {}) });
  const hours = async () => Number((await db.query(`SELECT extract(epoch FROM now() - changed_at) / 3600 AS h FROM adsets WHERE id = 'mine'`))[0].h);
  await syncStructure(await owner(meta(1000)), true);
  assert.ok((await hours()) > 200, 'the same budget: no change');
  await syncStructure(await owner(meta(1500)), true);
  assert.ok((await hours()) < 1);
});

test('the launch window promises only what Pilote auto does', async () => {
  assert.equal(((await call('ads.launch.options', await owner(), {})) as any).stopRule, 'suggest');
  await call('ads.pilot.save', await owner(), { rules: { stop: 'auto' } });
  assert.equal(((await call('ads.launch.options', await owner(), {})) as any).stopRule, 'auto');
  await call('ads.pilot.save', await owner(), { rules: { stop: 'off' } });
  assert.equal(((await call('ads.launch.options', await owner(), {})) as any).stopRule, 'off');
});
