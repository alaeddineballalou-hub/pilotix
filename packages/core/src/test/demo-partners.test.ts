// The in-browser demo's partners: a confirmation agency and a marketer made for the demo store the first time their
// pages open — their contracts, team accounts in the store, orders, ad sets and bills — so every page has something.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEMO_PARTNER_ACCOUNTS, DEMO_PASSWORD } from '@pilotix/shared';
import { call, Ctx, loadShop, loadShops, login, migrate, pgliteTenancy, platformSettings, seedDemo, seedDemoPartners, shopCtx, shopStatus, Tenancy } from '../index';

async function as(t: Tenancy, schema: string, email: string, extra: Partial<Ctx> = {}): Promise<Ctx> {
  const s = (await loadShops(t)).find((x) => x.schema === schema)!;
  const db = t.shop(schema);
  const st = shopStatus(s, Date.now(), (await platformSettings(t)).trial.graceDays);
  return { db, session: await login(db, email, DEMO_PASSWORD), now: () => Date.now(), emit: () => {}, t, shop: shopCtx(s, st), ...extra };
}

test('the demo store gets its agency and its marketer, each with work to show', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedDemo(t.shop('public'), { orders: 400 });
  const ids = await seedDemoPartners(t);
  // again: nothing new (the page opened twice)
  assert.deepEqual(await seedDemoPartners(t), ids);

  const shops = await loadShops(t);
  const [AG, MK] = DEMO_PARTNER_ACCOUNTS;
  const agency = shops.find((s) => s.id === ids.agencyId)!;
  const marketer = shops.find((s) => s.id === ids.marketerId)!;
  assert.deepEqual([agency.kind, agency.name, marketer.kind, marketer.name], ['agency', AG.shop, 'marketer', MK.shop]);
  assert.equal((await loadShop(t, { primary: true }))!.schema, 'public');

  // each chief is the owner of its space (its logo, in Réglages)
  for (const [s, who] of [[agency, AG], [marketer, MK]] as const) {
    const mine: any[] = await call('boutiques.list', await as(t, s.schema, who.email), {});
    assert.deepEqual(mine.map((b) => [b.name, b.owner, b.current]), [[who.shop, true, true]]);
  }

  // the store: both contracts, this month's numbers, last month's bills
  const owner = await as(t, 'public', 'admin@demo.pilotix.dz');
  const home: any = await call('partners.home', owner, {});
  assert.deepEqual(home.links.map((l: any) => [l.kind, l.status]).sort(), [['agency', 'active'], ['marketer', 'active']]);
  for (const l of home.links) assert.ok(l.agents.length >= 2, `${l.agency.name}: its people work here`);
  const agLink = home.links.find((l: any) => l.kind === 'agency');
  const mkLink = home.links.find((l: any) => l.kind === 'marketer');
  // the agency's orders: it has some since its contract, and « this month » counts exactly those made since the 1st
  // (Algiers time). Just after midnight on the 1st the demo has none yet: the month's number is checked, not assumed.
  const agencyOrders = async (from: string, to: string) =>
    Number(
      (
        await t
          .shop('public')
          .query(`SELECT count(*)::int AS n FROM orders WHERE conf_agency_id = $1 AND NOT is_exchange AND created_at >= $2 AND created_at < $3`, [ids.agencyId, from, to])
      )[0].n,
    );
  assert.ok((await agencyOrders('1970-01-01', '9999-12-31')) > 0, 'the agency has orders');
  const algiers = new Date(Date.now() + 3_600_000); // Algiers is UTC+1 all year
  const [y, m] = [algiers.getUTCFullYear(), algiers.getUTCMonth()];
  assert.equal(home.month, `${y}-${String(m + 1).padStart(2, '0')}`);
  const first = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 1) - 3_600_000).toISOString(); // the 1st, 00:00 Algiers
  assert.equal(home.counts[String(agLink.id)].received, await agencyOrders(first(y, m), first(y, m + 1)), 'this month: its orders made since the 1st');
  assert.ok(home.counts[String(mkLink.id)].adsets > 0, 'the marketer has ad sets this month');
  const agBills: any = await call('partners.link', owner, { id: agLink.id });
  assert.deepEqual(agBills.bills.map((b: any) => b.status), ['paid']);
  const mkBills: any = await call('partners.link', owner, { id: mkLink.id });
  assert.deepEqual(mkBills.bills.map((b: any) => b.status), ['requested']);
  // the store's Marketer page names the marketer's people
  const mk: any = await call('mk.overview', owner, {});
  assert.ok(mk.marketers.some((m: any) => m.partner?.name === MK.shop));

  // the agency's chief: its seller, its orders to call
  const chiefA = await as(t, agency.schema, AG.email);
  // its two sellers (« Tous les vendeurs » as with a real agency): the demo store and the owner's « Maison Fatima »
  assert.deepEqual(((await call('agency.sellers', chiefA, {})) as any[]).map((s) => s.name).sort(), ['Maison Fatima', 'Pilotix Démo']);
  const conf: any = await call('confirmation.list', { ...chiefA, seller: 'all' }, { sub: 'nouvelles' });
  assert.ok(conf.rows.length > 0, 'new orders to call');
  // each row keeps its own seller's tries (the store 3, Maison Fatima 6); the counters add both sellers up
  const att: any = await call('confirmation.list', { ...chiefA, seller: 'all' }, { sub: 'attente' });
  assert.deepEqual([...new Set(att.rows.map((r: any) => r.tries))].sort(), [3, 6]);
  assert.equal(Object.values(att.buckets as Record<string, number>).reduce((a, b) => a + b, 0), att.total);
  // the agency's pay: Nora earns from the store's orders she confirmed; Yasmine has no plan yet (the red alert)
  const nora = await as(t, agency.schema, 'nora.agence@demo.pilotix.dz');
  // her Terminé of an older month, both sellers together: the list shows its last 30 days, the number all of it
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const old: any = await call('orders.list', { ...nora, seller: 'all' }, { status: 'livre', from: day(Date.now() - 58 * 86_400_000), to: day(Date.now() - 27 * 86_400_000) });
  assert.ok(old.totalAll > old.total, `${old.totalAll} delivered that month, ${old.total} of them in the last 30 days`);
  const gains: any = await call('pay.mine', nora, {});
  assert.equal(gains.plans.length, 1);
  assert.ok(gains.owed > 0, 'Mes gains: money from the store\'s orders');
  const noPlan: any = await call('pay.noPlan', chiefA, {});
  assert.ok(noPlan.people.some((p: any) => p.name === 'Yasmine Kaci'));
  // the marketer's chief: his team's ad sets, one judged « réussi », and his bill
  const chiefM = await as(t, marketer.schema, MK.email);
  const rows: any = await call('mk.overview', { ...chiefM, seller: 'all' }, {});
  assert.equal(rows.rows.length, 3);
  assert.equal(rows.rows.filter((r: any) => r.final && r.ok).length, 1);
  const billing: any = await call('agency.billing', chiefM, {});
  // A new month can legitimately have spend and no earned commission yet.
  assert.ok(Number.isFinite(billing.rows[0].bill.total) && billing.rows[0].bill.total >= 0);
  const completed = mkBills.bills[0];
  assert.ok(completed.amount > 0, 'the completed demo month has an earned bill');
  const previous: any = await call('agency.billing', chiefM, { month: completed.month });
  assert.equal(previous.rows[0].bill.total, completed.amount, 'an issued bill keeps the saved amount');
});
