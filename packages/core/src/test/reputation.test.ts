// Le réseau Pilotix: sellers share what they learned about fake orders — anonymously (hashes only, a count only), and
// only when two different businesses agree. A store's own history is never counted for it, one owner's several stores
// count once, a delivery after a refusal takes it back, the demo shop teaches nothing, and the network never blocks an
// order on its own: it sends it to a person.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ctx, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, staffLogin, Tenancy } from '../index';
import { algiersDayStart } from '@pilotix/shared';
import { FraudFacts, scoreOrder } from '../modules/fraud';
import { algeriaDay, protectionStats, qualityAlert, refreshReputation, sharedReputation, sharedSellersMany, takeQualityAlert } from '../platform/reputation';

const OWNER = { email: 'owner@reseau.dz', password: 'Owner-Password-1' };
const DAY = 86_400_000;
let phoneN = 0;

async function world() {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
  await migrateAll(t);
  const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
  const pctx: PCtx = { t, staff, now: () => Date.now() };
  const p = (name: string, input: unknown = {}) => platformCall(name, pctx, input) as Promise<any>;
  const pro = (await p('p.plans.list')).find((x: any) => x.code === 'pro');
  /** a store of its own owner (another business) */
  const store = async (name: string, email: string) => {
    const made = await p('p.shops.create', { name, ownerName: name, ownerEmail: email, ownerPhone: `055${String(++phoneN).padStart(7, '0')}`, planId: pro.id, trialDays: 14 });
    const s = (await t.platform.query(`SELECT id, schema_name FROM platform.shops WHERE id = $1`, [made.id]))[0];
    return { id: Number(s.id), schema: String(s.schema_name) };
  };
  return { t, store, p };
}

/** one finished order in a store: conf (the agent's verdict) / follow (the delivery), `daysAgo` days ago */
async function order(t: Tenancy, schema: string, phone: string, o: { conf?: string; follow?: string; daysAgo?: number }): Promise<number> {
  const db = t.shop(schema);
  const c = (await db.query(`INSERT INTO customers (phone, name, wilaya_id) VALUES ($1, 'Client Test', 16) ON CONFLICT (phone) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [phone]))[0];
  const r = await db.query(
    `INSERT INTO orders (ref, customer_id, customer_name, phone, wilaya_id, commune, conf_status, follow_status, subtotal, delivery_fee, discount, total, channel, created_at)
     VALUES ('T' || nextval('order_ref_seq'), $1, 'Client Test', $2, 16, 'Kouba', $3, $4, 1000, 0, 0, 1000, 'site', $5) RETURNING id`,
    [c.id, phone, o.conf ?? 'confirmed', o.follow ?? null, new Date(Date.now() - (o.daysAgo ?? 1) * DAY).toISOString()],
  );
  return Number(r[0].id);
}

/** an agent marks a device « 🕵️ Concurrent » in a store (its fingerprint, the same on every store's pages) */
const mark = (t: Tenancy, schema: string, fphash: string) =>
  t.shop(schema).query(`INSERT INTO fraud_marks (kind, value, reason, device, fphash) VALUES ('device', $1, 'competitor', $1, $2)`, [`d:${fphash}`, fphash]);

/** what a store asks the network about a new order */
const ask = (t: Tenancy, shopId: number, a: { phone?: string; fphash?: string }, demo = false) =>
  sharedReputation({ t, shop: { id: shopId, demo }, now: () => Date.now() } as unknown as Ctx, { phone: a.phone ?? null, fphash: a.fphash ?? null });

test('one seller is never enough; two different businesses are — and a store never counts itself', async () => {
  const { t, store } = await world();
  const a = await store('Boutique Alger', 'a@alger.dz');
  const b = await store('Boutique Oran', 'b@oran.dz');
  const c = await store('Boutique Sétif', 'c@setif.dz');
  const P = '0661112233';

  // A's agent found the order fake: for C, only one seller says so — not enough
  await order(t, a.schema, P, { conf: 'fake' });
  await refreshReputation(t);
  assert.deepEqual(await ask(t, c.id, { phone: P }), { sellers: 1 });

  // B's parcel to the same number was refused at the door: now two different businesses agree
  await order(t, b.schema, P, { follow: 'returned' });
  await refreshReputation(t);
  assert.deepEqual(await ask(t, c.id, { phone: P }), { sellers: 2 });
  // A itself only hears about B (its own result already weighs in its own score)
  assert.deepEqual(await ask(t, a.id, { phone: P }), { sellers: 1 });
  // a number nobody had trouble with
  assert.deepEqual(await ask(t, c.id, { phone: '0770998877' }), { sellers: 0 });

  // only hashes are kept: never the number, never the fingerprint
  const keys = (await t.platform.query(`SELECT key FROM platform.fraud_reputation`)).map((r: any) => String(r.key));
  assert.ok(keys.length >= 2);
  for (const k of keys) {
    assert.match(k, /^[0-9a-f]{64}$/);
    assert.ok(!k.includes('1112233'));
  }
});

test('one owner with several stores counts once; a delivery after the refusal takes it back', async () => {
  const { t, store } = await world();
  const a = await store('Mode Alger', 'owner@mode.dz');
  const a2 = await store('Mode Blida', 'other@mode.dz');
  const b = await store('Tech Oran', 'b@tech.dz');
  const c = await store('Bébé Sétif', 'c@bebe.dz');
  // the second store belongs to the same business as the first
  await t.platform.query(`UPDATE platform.shops SET owner_account_id = s.owner_account_id, owner_email = s.owner_email FROM platform.shops s WHERE s.id = $1 AND platform.shops.id = $2`, [a.id, a2.id]);

  const Q = '0552223344';
  await order(t, a.schema, Q, { conf: 'fake' });
  await order(t, a2.schema, Q, { conf: 'wrong_number' });
  await refreshReputation(t);
  assert.deepEqual(await ask(t, c.id, { phone: Q }), { sellers: 1 }, 'two stores of one owner are one seller');

  // B refused a parcel, then later received and paid one: B no longer holds anything against this number
  const R = '0773334455';
  await order(t, a.schema, R, { conf: 'fake', daysAgo: 3 });
  await order(t, b.schema, R, { follow: 'returned', daysAgo: 5 });
  await refreshReputation(t);
  assert.deepEqual(await ask(t, c.id, { phone: R }), { sellers: 2 });
  await order(t, b.schema, R, { follow: 'delivered', daysAgo: 2 });
  await refreshReputation(t);
  assert.deepEqual(await ask(t, c.id, { phone: R }), { sellers: 1 });
});

test('devices too; a lifted mark is forgotten; the demo shop is not in the network', async () => {
  const { t, store } = await world();
  const a = await store('Sport Alger', 'a@sport.dz');
  const b = await store('Sport Oran', 'b@sport.dz');
  const c = await store('Sport Annaba', 'c@sport.dz');
  const d = await store('Vitrine Essai', 'vitrine@essai.dz');
  await t.platform.query(`UPDATE platform.shops SET is_demo = true WHERE id = $1`, [d.id]);

  const F = 'fp7k2q9x4m1a8b3c5d6e7f8g';
  await mark(t, a.schema, F);
  await mark(t, b.schema, F);
  await mark(t, d.schema, F);
  await refreshReputation(t);
  // a new browser, a new number — but the same physical device, marked by two other sellers (the demo does not count)
  assert.deepEqual(await ask(t, c.id, { phone: '0669990001', fphash: F }), { sellers: 2 });

  // B's agent lifts the mark (a mistake): only A remains
  await t.shop(b.schema).query(`UPDATE fraud_marks SET lifted = true`);
  await refreshReputation(t);
  assert.deepEqual(await ask(t, c.id, { fphash: F }), { sellers: 1 });

  // the demo shop never asks the network; no network on a single-shop install / the preview
  assert.equal(await ask(t, d.id, { fphash: F }, true), null);
  assert.equal(await sharedReputation({ shop: { id: c.id, demo: false }, now: () => Date.now() } as unknown as Ctx, { phone: '0669990001', fphash: F }), null);
});

test('the network and the attacked ad send to a person — never a block on their own, never a paid customer', () => {
  const UA = 'Mozilla/5.0 (Linux; Android 13; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36';
  const base: FraudFacts = {
    name: 'Mohamed Amine Benali', phoneRaw: '0661445566', phone: '0661445566', qty: 1, honeypot: '', servedMs: 30_000, clientMs: 30_000, inputs: 30, pow: 'ok', userAgent: UA, webdriver: false,
    recent: { phone24h: 0, phoneSameProduct24h: 0, ip10m: 0, ip1h: 0, device1h: 0 }, history: { blacklisted: false, orders: 0, delivered: 0, returned: 0, cancelled: 0 }, ipCountry: null, ipWilaya: null, wilayaId: 16,
  };
  assert.equal(scoreOrder(base).verdict, 'allow');

  // two other sellers agree: a person calls first
  const two = scoreOrder({ ...base, shared: { sellers: 2 } });
  assert.equal(two.verdict, 'review');
  assert.ok(two.reasons.some((r) => r.code === 'shared_bad'));
  // one other seller alone: nothing
  assert.equal(scoreOrder({ ...base, shared: { sellers: 1 } }).verdict, 'allow');
  // a customer who already received and paid here is not bothered by what others say
  const paid = { ...base, history: { blacklisted: false, orders: 2, delivered: 2, returned: 0, cancelled: 0 } };
  assert.equal(scoreOrder({ ...paid, shared: { sellers: 3 } }).verdict, 'allow');

  // an order already suspicious (85 points) + the network: still a person, never the block list because of the network
  const shady = { ...base, servedMs: 5000, inputs: 0, userAgent: '' };
  assert.equal(scoreOrder(shady).verdict, 'review');
  assert.equal(scoreOrder({ ...shady, shared: { sellers: 3 } }).verdict, 'review');
  // …but a certain sign still blocks, network or not
  assert.equal(scoreOrder({ ...base, honeypot: 'http://x', shared: { sellers: 2 } }).verdict, 'block');

  // an ad set the agents found mostly fake lately: its orders go to a person
  assert.equal(scoreOrder({ ...base, campaign: { decided: 10, fake: 6 } }).verdict, 'review');
  // too few finished orders to tell, or mostly real customers: nothing
  assert.equal(scoreOrder({ ...base, campaign: { decided: 5, fake: 5 } }).verdict, 'allow');
  assert.equal(scoreOrder({ ...base, campaign: { decided: 20, fake: 4 } }).verdict, 'allow');
});

test('the control room sees the protection grow: the network, the stopped orders day by day, each store', async () => {
  const { t, store, p } = await world();
  const a = await store('Maison Alger', 'a@maison.dz');
  const b = await store('Maison Oran', 'b@maison.dz');
  const c = await store('Maison Sétif', 'c@maison.dz');
  // a fixed clock at least 10 minutes into the Algiers day (P3-02): the landings « 1 to 3 minutes ago » stay today and
  // « a day and 2 minutes ago » stays yesterday, even when the tests run just after midnight (00:00–00:03 was red)
  const now = Math.max(Date.now(), algiersDayStart(Date.now()) + 10 * 60_000);
  /** a landing order seen by the protection: its verdict and its reasons, `ago` ms ago */
  const submit = (schema: string, verdict: string, codes: string[], ago: number, o?: { order?: number; merged?: boolean }) =>
    t
      .shop(schema)
      .query(`INSERT INTO landing_submits (verdict, score, reasons, at, order_id, merged) VALUES ($1, 0, $2, $3, $4, $5)`, [verdict, JSON.stringify(codes.map((code) => ({ code, points: 30 }))), new Date(now - ago).toISOString(), o?.order ?? null, !!o?.merged]);
  // today at A: a real customer (confirmed, and sent again: one buyer), one held by the network (fake for the agent), one robot blocked
  const real = await order(t, a.schema, '0770000001', { conf: 'confirmed' });
  await submit(a.schema, 'allow', [], 60_000, { order: real });
  await submit(a.schema, 'allow', [], 50_000, { order: real, merged: true });
  await submit(a.schema, 'review', ['shared_bad'], 120_000, { order: await order(t, a.schema, '0770000002', { conf: 'fake' }) });
  await submit(a.schema, 'block', ['honeypot'], 180_000);
  // yesterday at B: one held because its ad was attacked (still waiting for the agent), one real customer (delivered)
  await submit(b.schema, 'review', ['campaign_bad'], DAY + 60_000, { order: await order(t, b.schema, '0770000003', { conf: 'new' }) });
  await submit(b.schema, 'allow', [], DAY + 120_000, { order: await order(t, b.schema, '0770000004', { conf: 'confirmed', follow: 'delivered' }) });
  // 10 days ago at C (the week before): a real buyer
  await submit(c.schema, 'allow', [], 10 * DAY, { order: await order(t, c.schema, '0770000005', { conf: 'confirmed', daysAgo: 10 }) });
  // A and B both ended badly with the same number: the network now knows it, and 2 businesses agree
  await order(t, a.schema, '0661557788', { conf: 'fake' });
  await order(t, b.schema, '0661557788', { follow: 'returned' });

  await refreshReputation(t, now);
  await refreshReputation(t, now); // run again: nothing is counted twice
  const s = await protectionStats(t, now, 7);

  // the 3 stores + shop #1; A's « fausse » taught the network one more number (only A says so: not agreed)
  assert.deepEqual(s.network, { stores: 4, sharing: 2, phones: 2, devices: 0, agreed: 1 });
  // 6 orders, 5 buyers (one sent twice): 2 real (confirmed, delivered), 2 fake (blocked, « fausse »), 1 still waiting
  assert.deepEqual(s.totals, { orders: 6, blocked: 1, review: 2, network: 1, campaign: 1, buyers: 5, good: 2, bad: 2 });
  // the week before, for the trend: C's real buyer
  assert.deepEqual(s.previous, { orders: 1, blocked: 0, review: 0, network: 0, campaign: 0, buyers: 1, good: 1, bad: 0 });
  assert.equal(s.days.length, 7);
  const today = s.days[6];
  assert.equal(today.day, algeriaDay(now));
  assert.deepEqual([today.orders, today.blocked, today.review, today.network, today.stores, today.agreed], [4, 1, 1, 1, 4, 1]);
  assert.deepEqual([today.buyers, today.good, today.bad], [3, 1, 2]);
  assert.deepEqual([today.sharing, today.phones, today.devices], [2, 2, 0]);
  // the network's size is only known from its first day on (no made-up zeros before), even on a day with orders
  assert.deepEqual([s.days[0].stores, s.days[0].phones, s.days[0].agreed], [null, null, null]);
  assert.deepEqual([s.days[5].orders, s.days[5].stores, s.days[5].phones], [2, null, null]);
  const sa = s.stores.find((x) => x.id === a.id)!;
  assert.deepEqual([sa.name, sa.orders, sa.blocked, sa.review, sa.network, sa.buyers, sa.good, sa.bad], ['Maison Alger', 4, 1, 1, 1, 3, 1, 2]);
  assert.ok(sa.shared >= 1);
  assert.deepEqual([s.stores.find((x) => x.id === c.id)?.orders, s.stores.find((x) => x.id === c.id)?.good], [1, 1]);
  assert.ok(s.lastRunAt);

  // the same, through the control room's own action
  const viaProc = await p('p.protection', { days: 7 });
  assert.deepEqual(viaProc.totals, s.totals);
});

test('the alert: the buyers’ quality fell by 5 points or more this week — the platform and each store — e-mailed once a week', async () => {
  const { t, store } = await world();
  const a = await store('Maison Tlemcen', 't@maison.dz');
  const b = await store('Maison Blida', 'b@blida.dz');
  const now = Date.now();
  let k = 0;
  /** n landing orders `daysAgo` days ago, all with this agent's verdict */
  const bulk = async (schema: string, n: number, conf: string, daysAgo: number) => {
    const db = t.shop(schema);
    const phone = `07709${String(++k).padStart(5, '0')}`;
    const at = new Date(now - daysAgo * DAY).toISOString();
    const c = (await db.query(`INSERT INTO customers (phone, name, wilaya_id) VALUES ($1, 'Client', 16) ON CONFLICT (phone) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [phone]))[0];
    await db.query(
      `WITH o AS (INSERT INTO orders (ref, customer_id, customer_name, phone, wilaya_id, commune, conf_status, subtotal, delivery_fee, discount, total, channel, created_at)
                  SELECT 'B' || nextval('order_ref_seq'), $1, 'Client', $2, 16, 'Kouba', $3, 1000, 0, 0, 1000, 'landing', $4 FROM generate_series(1, $5) RETURNING id)
       INSERT INTO landing_submits (verdict, score, reasons, at, order_id) SELECT 'allow', 0, '[]', $4, id FROM o`,
      [c.id, phone, conf, at, n],
    );
  };
  // Tlemcen: 80 % real buyers the week before, 40 % this week; Blida: 75 % both weeks
  await bulk(a.schema, 48, 'confirmed', 12);
  await bulk(a.schema, 12, 'cancelled', 12);
  await bulk(a.schema, 24, 'confirmed', 5);
  await bulk(a.schema, 36, 'cancelled', 5);
  await bulk(b.schema, 45, 'confirmed', 12);
  await bulk(b.schema, 15, 'cancelled', 12);
  await bulk(b.schema, 45, 'confirmed', 5);
  await bulk(b.schema, 15, 'cancelled', 5);
  // the last 3 days do not count (not finished): a flood of unconfirmed orders yesterday changes nothing
  await bulk(b.schema, 50, 'new', 1);

  await refreshReputation(t, now);
  const al = await qualityAlert(t);
  assert.ok(al);
  assert.equal(al!.week.to, algeriaDay(now - 3 * DAY));
  assert.equal(al!.week.from, algeriaDay(now - 9 * DAY));
  // all stores together: 77.5 % → 57.5 %; Tlemcen fell, Blida did not
  assert.deepEqual([Math.round(al!.network!.prev * 1000), Math.round(al!.network!.now * 1000), al!.network!.buyers], [775, 575, 120]);
  assert.deepEqual(
    al!.stores.map((s) => [s.name, Math.round(s.prev * 100), Math.round(s.now * 100)]),
    [['Maison Tlemcen', 80, 40]],
  );
  assert.ok((await protectionStats(t, now, 30)).alert, 'the control room shows it');
  // one e-mail, then none for a week, even if the check runs again
  assert.ok(await takeQualityAlert(t, now));
  await refreshReputation(t, now);
  assert.equal(await takeQualityAlert(t, now + 60_000), null);
  assert.ok(await takeQualityAlert(t, now + 8 * DAY));
});

test('many numbers at once (the Clients list): the same count as one by one', async () => {
  const { t, store } = await world();
  const a = await store('Boutique Annaba', 'a@annaba.dz');
  const b = await store('Boutique Bejaia', 'b@bejaia.dz');
  const c = await store('Boutique Chlef', 'c@chlef.dz');
  await order(t, a.schema, '0661220011', { conf: 'fake' });
  await order(t, b.schema, '0661220011', { conf: 'wrong_number' });
  await order(t, a.schema, '0661220022', { conf: 'fake' });
  await refreshReputation(t);
  const ctx = { t, shop: { id: c.id, demo: false }, now: () => Date.now() } as unknown as Ctx;
  const m = await sharedSellersMany(ctx, ['0661220011', '0661220022', '0661220033']);
  assert.deepEqual([m!.get('0661220011'), m!.get('0661220022'), m!.get('0661220033') ?? 0], [2, 1, 0]);
  assert.equal((await ask(t, c.id, { phone: '0661220011' }))?.sellers, 2);
  assert.equal(await sharedSellersMany({ ...ctx, shop: { id: c.id, demo: true } } as unknown as Ctx, ['0661220011']), null);
});
