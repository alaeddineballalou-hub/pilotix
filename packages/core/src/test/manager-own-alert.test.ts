// An agent manager works an alert himself when nobody can (the owner, 10 Dec 2026: « agent manager he has thre plan
// superviseur of his team and confirmation and suivi for him when he do the job him so he cann assign order to himself if
// there is no one or somthing wrong »). Suivi › « Assigner un agent » lists him (it listed only the suivi agents: a chef
// saved with the agent manager role alone could not pick himself), he gives the alert to himself and calls the client.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { loadShop, passwordFromLink } from '../platform';
import { createOrder } from '../modules/orders';

let phoneN = 0;
const tph = () => `074${String(++phoneN).padStart(7, '0')}`;
const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };
const PW = 'Boutique-Password-1';

async function as(t: Tenancy, shopId: number, email: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

test('Suivi: an agent manager gives an alert to himself and works it', async () => {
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
    // his Suivi rights come with the job (shared › ROLE_INCLUDES)
    assert.ok(yacineC.session.roles.includes('suivi'));

    // a parcel on the road with an alert, the store's own
    const o = (await createOrder(admin, { customerName: 'Client', phone: '0662000001', wilayaId: 31, commune: 'Oran', address: '', isStopdesk: false, channel: 'landing', items: [{ productId: velo, variantId: null, qty: 1 }], discount: 0, confirm: false, isExchange: false } as any, admin.db, { came: 'form' })) as any;
    await sdb.query(`UPDATE orders SET conf_status = 'confirmed', follow_status = 'alert', shipped_at = now() - interval '1 day', conf_agency_id = NULL, follow_agency_id = NULL WHERE id = $1`, [o.id]);

    // « Assigner un agent »: himself and the suivi agents — never another agent manager as the agent
    const list: any = await call('suivi.giveTo', yacineC, {});
    const ids = list.agents.map((a: any) => a.id);
    assert.ok(ids.includes(yacine), 'the agent manager picks himself');
    assert.ok(ids.includes(nadia));
    assert.ok(!ids.includes(lina), 'another agent manager is not one of his agents');
    // a plain suivi agent gives nothing
    await assert.rejects(call('suivi.giveTo', await as(t, shopId, 'nadia@oran.dz'), {}), /Seul un manager/);

    // he gives it to himself and calls the client
    await call('suivi.assign', yacineC, { ids: [o.id], agentId: yacine });
    assert.equal(Number((await sdb.query('SELECT follow_agent_id FROM orders WHERE id = $1', [o.id]))[0].follow_agent_id), yacine);
    const r: any = await call('suivi.callResult', yacineC, { id: o.id, result: 'busy' });
    assert.equal(r.ok, true);
    const calls = await sdb.query(`SELECT user_id FROM order_events WHERE order_id = $1 AND kind = 'call'`, [o.id]);
    assert.deepEqual(calls.map((e: any) => Number(e.user_id)), [yacine]);
  } finally {
    await pg.close();
  }
});
