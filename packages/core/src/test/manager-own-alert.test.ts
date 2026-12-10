// An agent manager works an alert himself when nobody can (the owner, 10 Dec 2026: « agent manager he has thre plan
// superviseur of his team and confirmation and suivi for him when he do the job him so he cann assign order to himself if
// there is no one or somthing wrong »), and only that alert: the owner's « Only his own alerts » (same day, the option
// « He works only alerts given to him (call, Relivrer, Annuler, Modifier). No send/cancel at ZR, no livreurs' cash »).
// Suivi › « Assigner un agent » lists him, he gives the alert to himself and works it; the rest of the suivi's work stays
// closed to him (core agencyscope.ts › ownAlertCtx).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { loadShop, passwordFromLink } from '../platform';
import { createOrder } from '../modules/orders';

let phoneN = 0;
const tph = () => `074${String(++phoneN).padStart(7, '0')}`;
const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };
const PW = 'Boutique-Password-1';
const NOT_HIS = /seulement les alertes qui lui sont données/;

async function as(t: Tenancy, shopId: number, email: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

test('Suivi: an agent manager gives an alert to himself and works that one only', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  try {
    await migrate(t.shop('public'), (sql) => t.exec('public', sql));
    await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
    await migrateAll(t);
    const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
    const pctx: PCtx = { t, staff, now: () => Date.now() };
    const p = <T = any>(name: string, input: unknown = {}) => platformCall(name, pctx, input) as Promise<T>;
    const biz = (await p('p.plans.list')).find((x: any) => x.code === 'business');
    const made = await p('p.shops.create', { name: 'Boutique Oran', ownerName: 'Karim', ownerEmail: 'karim@oran.dz', planId: biz.id, trialDays: 14 });
    await passwordFromLink(t, made.mail.token, PW);
    const shopId = made.id as number;
    const sdb = t.shop((await loadShop(t, { id: shopId }))!.schema);
    await sdb.query(`INSERT INTO products (name, sku, price) VALUES ('Vélo', 'VELO', 9000)`);
    const velo = Number((await sdb.query(`SELECT id FROM products WHERE sku = 'VELO'`))[0].id);

    const admin = await as(t, shopId, 'karim@oran.dz');
    await call('users.create', admin, { phone: tph(), name: 'Nadia', email: 'nadia@oran.dz', password: PW, roles: ['suivi'] });
    await call('users.create', admin, { phone: tph(), name: 'Yacine', email: 'yacine@oran.dz', password: PW, roles: ['agent_manager'] });
    await call('users.create', admin, { phone: tph(), name: 'Lina', email: 'lina@oran.dz', password: PW, roles: ['agent_manager'] });
    const here = async (email: string) => Number((await sdb.query('SELECT id FROM profiles WHERE email = $1', [email]))[0].id);
    const [nadia, yacine, lina] = [await here('nadia@oran.dz'), await here('yacine@oran.dz'), await here('lina@oran.dz')];
    const yacineC = await as(t, shopId, 'yacine@oran.dz');
    // no Suivi role (« Only his own alerts »): his rights come alert by alert
    assert.ok(!yacineC.session.roles.includes('suivi'));

    // three parcels on the road with an alert, the store's own
    let n = 0;
    const alert = async () => {
      const o = (await createOrder(admin, { customerName: 'Client', phone: `066200000${++n}`, wilayaId: 31, commune: 'Oran', address: '', isStopdesk: false, channel: 'landing', items: [{ productId: velo, variantId: null, qty: 1 }], discount: 0, confirm: false, isExchange: false } as any, admin.db, { came: 'form' })) as any;
      await sdb.query(`UPDATE orders SET conf_status = 'confirmed', follow_status = 'alert', shipped_at = now() - interval '1 day', conf_agency_id = NULL, follow_agency_id = NULL WHERE id = $1`, [o.id]);
      return Number(o.id);
    };
    const [mine, nadias, free] = [await alert(), await alert(), await alert()];
    await call('suivi.assign', admin, { ids: [nadias], agentId: nadia });

    // « Assigner un agent »: himself and the suivi agents — never another agent manager as the agent
    const list: any = await call('suivi.giveTo', yacineC, {});
    const ids = list.agents.map((a: any) => a.id);
    assert.ok(ids.includes(yacine), 'the agent manager picks himself');
    assert.ok(ids.includes(nadia));
    assert.ok(!ids.includes(lina), 'another agent manager is not one of his agents');
    // a plain suivi agent gives nothing
    await assert.rejects(call('suivi.giveTo', await as(t, shopId, 'nadia@oran.dz'), {}), /Seul un manager/);

    // not given to him yet: no call
    await assert.rejects(call('suivi.callResult', yacineC, { id: mine, result: 'busy' }), NOT_HIS);
    // he gives it to himself and calls the client
    await call('suivi.assign', yacineC, { ids: [mine], agentId: yacine });
    assert.equal(Number((await sdb.query('SELECT follow_agent_id FROM orders WHERE id = $1', [mine]))[0].follow_agent_id), yacine);
    const r: any = await call('suivi.callResult', yacineC, { id: mine, result: 'busy' });
    assert.equal(r.ok, true);
    const calls = await sdb.query(`SELECT user_id FROM order_events WHERE order_id = $1 AND kind = 'call'`, [mine]);
    assert.deepEqual(calls.map((e: any) => Number(e.user_id)), [yacine]);

    // someone else's alert, or one given to nobody: closed to him
    await assert.rejects(call('suivi.callResult', yacineC, { id: nadias, result: 'busy' }), NOT_HIS);
    await assert.rejects(call('suivi.act', yacineC, { id: nadias, action: 'cancel', by: 'client' }), NOT_HIS);
    await assert.rejects(call('suivi.resolve', yacineC, { id: free, outcome: 'resolved', motif: 'autre' }), NOT_HIS);
    await assert.rejects(call('suivi.customerMessage', yacineC, { id: nadias, kind: 'attempt' }), NOT_HIS);
    await assert.rejects(call('parcel.changeSync', yacineC, { orderId: nadias }), NOT_HIS);
    await assert.rejects(call('parcel.change', yacineC, { orderId: free, kind: 'phone', phone: '0662999999' }), NOT_HIS);
    // the suivi's other work stays closed: the next alert, the courier's sending, every parcel's answers, « Recommander »,
    // a swap into another order, « Livré » / « Nouvelle alerte » by hand
    await assert.rejects(call('suivi.next', yacineC, {}), /Accès refusé/);
    await assert.rejects(call('delivery.send', yacineC, { ids: [mine] }), /Accès refusé/);
    await assert.rejects(call('suivi.reorder', yacineC, { id: mine }), /Accès refusé/);
    await assert.rejects(call('parcel.changeSync', yacineC, {}), /Réservé au suivi/);
    await assert.rejects(call('suivi.resolve', yacineC, { id: mine, outcome: 'lost', motif: 'autre', swapTo: free }), /Le swap reste au suivi/);
    await assert.rejects(call('suivi.act', yacineC, { id: mine, action: 'delivered' }), /Réservé au suivi/);

    // the suivi agent and the store's owner still read every request's answer at once
    await call('parcel.changeSync', admin, {});
    await call('parcel.changeSync', await as(t, shopId, 'nadia@oran.dz'), {});
    // a request to the company on Nadia's alert: not his to withdraw
    const co = Number((await sdb.query(`INSERT INTO delivery_companies (name) VALUES ('Société test') RETURNING id`))[0].id);
    const req = Number((await sdb.query(`INSERT INTO parcel_changes (order_id, company_id, kind) VALUES ($1, $2, 'phone') RETURNING id`, [nadias, co]))[0].id);
    await assert.rejects(call('parcel.changeCancel', yacineC, { id: req }), NOT_HIS);
    // an alert of the store's agency, even under his name: the agency's, not his
    await sdb.query('UPDATE orders SET follow_agent_id = $2, follow_agency_id = 999 WHERE id = $1', [free, yacine]);
    await assert.rejects(call('suivi.callResult', yacineC, { id: free, result: 'busy' }), NOT_HIS);
    await sdb.query('UPDATE orders SET follow_agent_id = NULL, follow_agency_id = NULL WHERE id = $1', [free]);

    // another alert given to him: the customer's message, the company's answers, then « Relivrer » (back on the road)
    const mine2 = await alert();
    await call('suivi.assign', yacineC, { ids: [mine2], agentId: yacine });
    const ref2 = (await sdb.query('SELECT ref FROM orders WHERE id = $1', [mine2]))[0].ref;
    const msg: any = await call('suivi.customerMessage', yacineC, { id: mine2, kind: 'attempt' });
    assert.ok(msg.text.includes(ref2), 'his message to the customer, with the order number');
    await call('parcel.changeSync', yacineC, { orderId: mine2 });
    const rel: any = await call('suivi.resolve', yacineC, { id: mine2, outcome: 'resolved', motif: 'reached' });
    assert.equal(rel.order.followStatus, 'out_for_delivery');

    // « Annuler » on his own alert (after his call): the customer cancels, the parcel comes back
    await call('suivi.act', yacineC, { id: mine, action: 'cancel', by: 'client' });
    assert.equal((await sdb.query('SELECT follow_status FROM orders WHERE id = $1', [mine]))[0].follow_status, 'returning');
    // no longer an alert: nothing more for him
    await assert.rejects(call('suivi.callResult', yacineC, { id: mine, result: 'busy' }), NOT_HIS);
    // the suivi agent works hers as before
    assert.equal(((await call('suivi.callResult', await as(t, shopId, 'nadia@oran.dz'), { id: nadias, result: 'busy' })) as any).ok, true);
  } finally {
    await pg.close();
  }
});
