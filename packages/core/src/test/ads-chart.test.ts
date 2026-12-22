// Marketing › Publicité › Pro, the graph (the owner, 22 Dec 2026, his design « 1 » with every KPI): its days add up to the
// page's own totals, its rates are the table's, and a campaign or a video keeps only its own orders.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { ADS_KPI, ADS_KPIS, adsDeliveryRate, kpiLimit, kpiOpen, NO_KPI_FACTS, sumKpiFacts } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
let from: string;
let to: string;
before(async () => {
  ({ db, as } = await setup(400));
  // 30 days of ads and orders of the demo
  to = String((await db.query('SELECT max(day)::text AS d FROM ad_daily'))[0].d);
  from = new Date(Date.parse(to) - 29 * 86_400_000).toISOString().slice(0, 10);
});
const near = (a: number, b: number, by: number, what: string) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} / ${b}`);

test('the days of the graph add up to the page’s totals, for the whole page, a product and a marketer', async () => {
  const owner = await as(EMAILS.vendeur);
  const all: any = await call('ads.overview', owner, { from, to, accountId: 'all' });
  assert.ok(all.totals.n > 0 && all.totals.d > 0, 'the demo has orders');
  const pid = all.products.find((p: any) => p.money.n > 0).productId;
  const one: any = await call('ads.overview', owner, { from, to, accountId: 'all', productId: pid });
  const mine: any = await call('ads.overview', await as(EMAILS.marketer), { from, to, accountId: 'all' });
  for (const [who, o, exact] of [['page', all, true], ['product', one, true], ['marketer', mine, false]] as const) {
    const s = sumKpiFacts(o.days.map((d: any) => ({ ...d.facts, usd: d.spendUsd, dzd: d.spendDzd ?? 0 })));
    // a marketer's share is rounded product by product in the totals, never in the days
    const by = exact ? 0 : o.products.length + 1;
    for (const k of ['n', 'dup', 'att', 'c', 'ref', 'd', 'r', 'run'] as const) near(s[k], o.totals[k] ?? 0, by, `${who} ${k}`);
    near(s.ret, o.totals.ret, by, `${who} ret`);
    near(s.avant, o.totals.avant, by * 6, `${who} avant`);
    near(s.usd, o.totals.spendUsd, 0.01, `${who} spend`);
    near(s.dzd, o.totals.pub, o.days.length + o.products.length, `${who} pub`);
  }
});

test('a month’s row does not work out the graph', async () => {
  const months: any = await call('ads.months', await as(EMAILS.vendeur), { to, accountId: 'all' });
  assert.ok(months.length > 0);
});

test('ads.chart: a product’s ads carry the same numbers as its videos; a campaign and a video keep only theirs', async () => {
  const owner = await as(EMAILS.vendeur);
  const pid = Number((await db.query(`SELECT product_ids[1] AS p FROM adsets WHERE id = '120200001'`))[0].p);
  const ad = (await db.query(`SELECT id FROM ads WHERE adset_id = '120200001' ORDER BY id LIMIT 1`))[0].id as string;
  await db.query(`UPDATE orders SET utm = jsonb_build_object('ad_id', $1::text) WHERE id IN (SELECT id FROM orders WHERE created_at >= $2 AND created_at < $3 ORDER BY id LIMIT 12)`, [ad, `${from}T12:00:00Z`, `${to}T12:00:00Z`]);
  const r: any = await call('ads.chart', owner, { from, to, accountId: 'all', productId: pid });
  const v: any = await call('ads.productAds', owner, { productId: pid, from, to, accountId: 'all' });
  for (const a of r.ads) {
    const b = v.ads.find((x: any) => x.id === a.id);
    assert.ok(b, `${a.name} is one of the product's videos`);
    near(a.facts.usd, b.spendUsd, 0.001, 'usd');
    for (const k of ['n', 'dup', 'att', 'c', 'ref', 'd', 'r', 'run', 'ret', 'avant'] as const) assert.equal(a.facts[k], b.money[k] ?? 0, `${a.name} ${k}`);
    // the rates are the videos' own
    for (const [k, was] of [['hook', b.hook], ['hold', b.hold], ['freq', b.frequency], ['confRate', b.confRate], ['finalRate', b.money.n ? b.money.d / b.money.n : null]] as const) assert.equal(ADS_KPI[k].of(a.facts), was, `${a.name} ${k}`);
    if (!b.message) assert.equal(ADS_KPI.lpvRate.of(a.facts), b.lpvRate);
    assert.equal(ADS_KPI.delRate.of(a.facts), adsDeliveryRate(b.money));
  }
  assert.ok(r.ads.some((a: any) => a.facts.n > 0), 'an ad has orders');
  // its days are the ads chosen, added up
  const camp = r.ads.find((a: any) => a.id === ad).campaign;
  const c: any = await call('ads.chart', owner, { from, to, accountId: 'all', productId: pid, campaign: camp });
  const one: any = await call('ads.chart', owner, { from, to, accountId: 'all', productId: pid, adId: ad });
  // a choice never empties the lists it was made in
  for (const o of [c, one]) assert.deepEqual(o.ads, r.ads);
  for (const [o, pick] of [[r, () => true], [c, (a: any) => a.campaign === camp], [one, (a: any) => a.id === ad]] as [any, (a: any) => boolean][]) {
    const days = sumKpiFacts(o.days.map((d: any) => d.facts));
    const ads = sumKpiFacts(r.ads.filter(pick).map((a: any) => a.facts));
    for (const k of ['usd', 'dzd', 'imp', 'v3', 'lpv', 'n', 'c', 'd', 'avant'] as const) near(days[k], ads[k], 0.01, k);
  }
  // pressed: the very orders the number counts
  const f = r.ads.find((a: any) => a.id === ad).facts;
  const list: any = await call('ads.productOrders', owner, { productId: null, adId: ad, from, to, accountId: 'all', kind: 'leads' });
  assert.equal(list.total, f.n);
  const lc: any = await call('ads.productOrders', owner, { productId: pid, campaign: camp, from, to, accountId: 'all', kind: 'leads' });
  assert.equal(lc.total, sumKpiFacts(r.ads.filter((a: any) => a.campaign === camp).map((a: any) => a.facts)).n);
});

test('a day pressed with every product: the leads of the page that day', async () => {
  const owner = await as(EMAILS.vendeur);
  const o: any = await call('ads.overview', owner, { from, to, accountId: 'all' });
  const day = [...o.days].sort((a: any, b: any) => b.facts.n - a.facts.n)[0];
  const list: any = await call('ads.productOrders', owner, { productId: null, from: day.day, to: day.day, accountId: 'all', kind: 'leads' });
  assert.equal(list.total, day.facts.n);
  const m: any = await call('ads.productOrders', await as(EMAILS.marketer), { productId: null, from, to, accountId: 'all', kind: 'leads' });
  assert.equal(m.hidden, true);
});

test('a marketer sees only the ads of his ad sets', async () => {
  const id = Number((await db.query('SELECT id FROM profiles WHERE email = $1', [EMAILS.marketer]))[0].id);
  const own = new Set((await db.query('SELECT a.id FROM ads a JOIN adsets s ON s.id = a.adset_id WHERE s.marketer_id = $1', [id])).map((r: any) => String(r.id)));
  const r: any = await call('ads.chart', await as(EMAILS.marketer), { from, to, accountId: 'all' });
  assert.ok(r.ads.length > 0);
  for (const a of r.ads) assert.ok(own.has(a.id), a.name);
});

test('a rate is divided last, nothing is « — » and never 0, and an unfinished day is not final', () => {
  const day = (x: object) => ({ ...NO_KPI_FACTS(), ...x });
  const week = sumKpiFacts([day({ dzd: 1000, d: 1, n: 2, c: 2, ref: 0 }), day({ dzd: 1000, d: 9, n: 10, c: 9, ref: 1 })]);
  assert.equal(ADS_KPI.finalCost.of(week), 200);
  assert.equal(ADS_KPI.confRate.of(week), 11 / 12);
  const none = NO_KPI_FACTS();
  for (const k of ADS_KPIS) assert.equal(ADS_KPI[k].of(none), ADS_KPI[k].unit === 'n' || k === 'spend' || k === 'net' ? 0 : null, k);
  // an ad whose people Meta did not give: its views never count in the hook (100 % instead of 33 %, found in review)
  const some = sumKpiFacts([day({ v3: 10000, rv3: 10000, vreach: 30000, imp: 40000, rimp: 40000, reach: 30000 }), day({ v3: 20000, imp: 50000 })]);
  assert.equal(ADS_KPI.hook.of(some), 1 / 3);
  assert.equal(ADS_KPI.freq.of(some), 4 / 3);
  assert.equal(kpiOpen('finalCost', day({ n: 10, c: 10, run: 5, d: 5 })), true);
  assert.equal(kpiOpen('finalCost', day({ n: 10, c: 10, run: 1, d: 9 })), false);
  assert.equal(kpiOpen('confRate', day({ n: 10, c: 5, run: 5 })), true);
  assert.equal(kpiOpen('hook', day({ n: 10, run: 5 })), false);
  // what a delivered order earns before ads (its return fees given back, the final cost counts them)
  assert.equal(kpiLimit('finalCost', day({ d: 10, avant: 9000, ret: 1000 })), 1000);
  assert.equal(kpiLimit('cpd', day({ d: 10, avant: 9000, ret: 1000 })), 900);
  assert.equal(kpiLimit('finalCost', day({ d: 4, avant: 9000 })), null);
});
