// Suivi › « Assigner un agent » with a confirmation agency doing the Suivi (the owner, 30 Nov 2026: « we can not assign
// order to not our agent, we can assign to the agency directly or our team agents »). The seller's list is his agency
// as one line, then his own people — never the agency's agents (Pilotix refused them: an error each time). The seller
// gives alerts to the agency, takes one back by giving it to one of his people, and « Désassigner » leaves the agency's
// alerts with it. The agency's chief gives the agency's alerts to its own suivi agents (refused before: « Pas dans
// l'espace d'une agence »).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { confirmSignup, loadShop, passwordFromLink, startSignup } from '../platform';
import { createOrder } from '../modules/orders';

let phoneN = 0;
const tph = () => `073${String(++phoneN).padStart(7, '0')}`;
const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };
const PW = 'Agence-Password-1';
const PRICES = { perConfirmed: 0, perDelivered: 150, perUpsell: 50, monthly: 0, bonusRate: { min: 70, amount: 20 }, bonusVolume: { above: 0, amount: 0 } };

async function server() {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
  await migrateAll(t);
  const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
  const pctx: PCtx = { t, staff, now: () => Date.now() };
  const p = <T = any>(name: string, input: unknown = {}) => platformCall(name, pctx, input) as Promise<T>;
  return { t, p };
}

async function as(t: Tenancy, shopId: number, email: string, password: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, password), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

// a landing page's order: confirmed and followed by the store's agency (routing.ts)
const order = (ctx: Ctx, productId: number, phone: string) =>
  createOrder(ctx, { customerName: 'Client', phone, wilayaId: 31, commune: 'Oran', address: '', isStopdesk: false, channel: 'landing', items: [{ productId, variantId: null, qty: 1 }], discount: 0, confirm: false, isExchange: false } as any, ctx.db, { came: 'form' }) as Promise<any>;

test('Suivi › « Assigner un agent »: the seller gives alerts to his agency or his own people, never to an agency’s agent', async () => {
  const { t, p } = await server();
  const biz = (await p('p.plans.list')).find((x: any) => x.code === 'business');
  const made = await p('p.shops.create', { name: 'Boutique Oran', ownerName: 'Karim', ownerEmail: 'karim@oran.dz', planId: biz.id, trialDays: 14 });
  await passwordFromLink(t, made.mail.token, PW);
  const shopId = made.id as number;
  const sdb = t.shop((await loadShop(t, { id: shopId }))!.schema);
  await sdb.query(`INSERT INTO products (name, sku, price) VALUES ('Vélo', 'VELO', 9000)`);
  const velo = Number((await sdb.query(`SELECT id FROM products WHERE sku = 'VELO'`))[0].id);

  // The Closer: the store's confirmation and Suivi
  const mail = await startSignup(t, { name: 'Samir', email: 'samir@closer.dz', phone: tph(), password: PW, storeName: 'The Closer', language: 'fr', terms: true, kind: 'agency' }, null);
  const ag = ((await confirmSignup(t, (mail as any).token)) as any).shop.id as number;
  await p('p.agencies.verify', { id: ag, verified: true });
  const chief = await as(t, ag, 'samir@closer.dz', PW);
  await call('agency.prices', chief, { prices: PRICES });
  const admin = await as(t, shopId, 'karim@oran.dz', PW);
  const { id: linkId } = (await call('partners.request', admin, { agencyId: ag, tasks: ['confirmation', 'suivi'], products: null })) as any;
  await call('agency.answer', chief, { id: linkId, accept: true });

  // the agency's suivi agent; the store's own suivi agent and agent manager
  await call('users.create', chief, { phone: tph(), name: 'Ali', email: 'ali@closer.dz', password: PW, roles: ['suivi'] });
  await call('users.create', admin, { phone: tph(), name: 'Nadia', email: 'nadia@oran.dz', password: PW, roles: ['suivi'] });
  await call('users.create', admin, { phone: tph(), name: 'Yacine', email: 'yacine@oran.dz', password: PW, roles: ['agent_manager'] });
  const here = async (email: string) => Number((await sdb.query('SELECT id FROM profiles WHERE email = $1', [email]))[0].id);
  const [ali, nadia] = [await here('ali@closer.dz'), await here('nadia@oran.dz')];
  const yacine = await as(t, shopId, 'yacine@oran.dz', PW);

  // four parcels on the road with an alert: two the agency follows, two the store's own team follows
  const [a1, a2, s1, s2] = [await order(admin, velo, '0662000001'), await order(admin, velo, '0662000002'), await order(admin, velo, '0662000003'), await order(admin, velo, '0662000004')].map((o) => o.id as number);
  await sdb.query('UPDATE orders SET conf_agency_id = NULL, follow_agency_id = NULL WHERE id = ANY($1)', [[s1, s2]]);
  await sdb.query(`UPDATE orders SET conf_status = 'confirmed', follow_status = 'alert', shipped_at = now() - interval '1 day' WHERE id = ANY($1)`, [[a1, a2, s1, s2]]);
  const side = async (oid: number) => {
    const r = (await sdb.query('SELECT follow_agency_id, follow_agent_id FROM orders WHERE id = $1', [oid]))[0];
    return { agency: r.follow_agency_id == null ? null : Number(r.follow_agency_id), agent: r.follow_agent_id == null ? null : Number(r.follow_agent_id) };
  };
  assert.deepEqual(await side(a1), { agency: ag, agent: null });

  // the seller's list: his agency as one line, then his own people — never the agency's
  const list: any = await call('suivi.giveTo', admin, {});
  assert.deepEqual(list.agencies, [{ id: ag, name: 'The Closer' }]);
  const names = list.agents.map((a: any) => a.name);
  assert.ok(names.includes('Nadia'));
  assert.ok(!names.includes('Ali') && !names.includes('Samir'), 'no agency agent in the seller’s list');
  // the store's agent manager: his own side only, no agency line (only the seller gives to the agency)
  const ylist: any = await call('suivi.giveTo', yacine, {});
  assert.deepEqual(ylist.agencies, []);
  assert.ok(!ylist.agents.some((a: any) => a.name === 'Ali'));
  // a plain agent gives nothing
  await assert.rejects(call('suivi.giveTo', await as(t, shopId, 'nadia@oran.dz', PW), {}), /Seul un manager/);

  // an agency's agent is never given an alert by the store
  await assert.rejects(call('suivi.assign', admin, { ids: [s1], agentId: ali }), /réservée à l’équipe qui gère le suivi/);

  // the seller gives his own alerts to the agency: the agency, none of its agents; Nadia's alert leaves her
  await call('suivi.assign', admin, { ids: [s1], agentId: nadia });
  assert.deepEqual(((await call('suivi.giveAgency', admin, { ids: [s1, s2], agencyId: ag })) as any).given, 2);
  assert.deepEqual(await side(s1), { agency: ag, agent: null });
  assert.deepEqual(await side(s2), { agency: ag, agent: null });
  // given twice: nothing moves
  assert.deepEqual(((await call('suivi.giveAgency', admin, { ids: [s1], agencyId: ag })) as any).given, 0);
  // only the seller gives to the agency, and only to one doing his Suivi
  await assert.rejects(call('suivi.giveAgency', yacine, { ids: [a1], agencyId: ag }));
  await assert.rejects(call('suivi.giveAgency', admin, { ids: [a1], agencyId: 999999 }), /ne fait pas le suivi/);

  // the agency's chief gives its alerts to its own suivi agent (his list: the agency's people only)
  const at = (c: Ctx): Ctx => ({ ...c, seller: shopId });
  const chiefC = at(chief);
  const clist: any = await call('suivi.giveTo', chiefC, {});
  assert.deepEqual(clist.agencies, []);
  assert.ok(clist.agents.some((a: any) => a.id === ali) && !clist.agents.some((a: any) => a.id === nadia));
  await call('suivi.assign', chiefC, { ids: [s1, a1], agentId: ali });
  assert.deepEqual(await side(s1), { agency: ag, agent: ali });
  assert.deepEqual(await side(a1), { agency: ag, agent: ali });
  // the history: the seller reads the agency where an agency's person acted or was given the alert, never the person
  // (the owner, 30 Nov 2026); the agency's people still read their own names
  const sellerNames: any = ((await call('orders.uiMeta', admin, {})) as any).names;
  assert.equal(sellerNames[String(ali)], 'The Closer');
  assert.equal(sellerNames[String(nadia)], 'Nadia');
  const given = ((await call('orders.events', admin, { id: a1 })) as any[]).filter((e) => e.kind === 'assign').pop();
  assert.equal(given.userName, 'The Closer');
  assert.equal(sellerNames[String(given.toValue)], 'The Closer');
  assert.equal((((await call('orders.uiMeta', chiefC, {})) as any).names)[String(ali)], 'Ali');
  assert.equal(((await call('orders.events', chiefC, { id: a1 })) as any[]).filter((e) => e.kind === 'assign').pop().userName, 'Samir');
  // never to the store's team; a plain agency agent never gives
  await assert.rejects(call('suivi.assign', chiefC, { ids: [a2], agentId: nadia }), /pas un agent de suivi de votre agence/);
  await assert.rejects(call('suivi.assign', at(await as(t, ag, 'ali@closer.dz', PW)), { ids: [a2], agentId: ali }), /chef de l’agence ou un chef d’équipe/);

  // « Désassigner » by the seller leaves the agency's alerts with it
  await call('suivi.assign', admin, { ids: [s1], agentId: null });
  assert.deepEqual(await side(s1), { agency: ag, agent: ali });
  // the agent manager does not take an alert back from the agency
  await assert.rejects(call('suivi.assign', yacine, { ids: [s1], agentId: nadia }), /seul le vendeur peut la reprendre/);
  // the seller takes it back by giving it to one of his people
  await call('suivi.assign', admin, { ids: [s1], agentId: nadia });
  assert.deepEqual(await side(s1), { agency: null, agent: nadia });
  const ev = await sdb.query(`SELECT from_value, to_value FROM order_events WHERE order_id = $1 AND note = 'Équipe responsable : suivi' ORDER BY id`, [s1]);
  assert.deepEqual(ev.map((e: any) => [e.from_value, e.to_value]), [[null, String(ag)], [String(ag), null]]);

  // a parcel no longer on the road stays where it is
  await sdb.query(`UPDATE orders SET follow_status = 'delivered' WHERE id = $1`, [s1]);
  await assert.rejects(call('suivi.giveAgency', admin, { ids: [s1], agencyId: ag }), /n’est plus en livraison/);
});

test('« Tous les vendeurs » of an agency: Suivi like the store’s admin — its suivi agents to give alerts to, filters seller by seller, « Modifier » its own parcels (1 Dec 2026)', async () => {
  // the owner, 1 Dec 2026 (« same as admin »): an agency's manager on « Tous les vendeurs » had no ticks, no « Assigner
  // un agent », three filters only, and an opened alert without « Réclamation » nor « Modifier » (Pilotix refused
  // « Modifier » to every agency: « Réservé à l’équipe de la boutique »). Only the orders are different.
  const { t, p } = await server();
  const biz = (await p('p.plans.list')).find((x: any) => x.code === 'business');
  const made = await p('p.shops.create', { name: 'Boutique Blida', ownerName: 'Karim', ownerEmail: 'karim@blida.dz', planId: biz.id, trialDays: 14 });
  await passwordFromLink(t, made.mail.token, PW);
  const shopId = made.id as number;
  const sdb = t.shop((await loadShop(t, { id: shopId }))!.schema);
  await sdb.query(`INSERT INTO products (name, sku, price) VALUES ('Vélo', 'VELO', 9000), ('Poussette', 'POUS', 12000)`);
  const pid = async (sku: string) => Number((await sdb.query('SELECT id FROM products WHERE sku = $1', [sku]))[0].id);
  const [velo, pous] = [await pid('VELO'), await pid('POUS')];

  const mail = await startSignup(t, { name: 'Samir', email: 'samir@closer2.dz', phone: tph(), password: PW, storeName: 'The Closer 2', language: 'fr', terms: true, kind: 'agency' }, null);
  const ag = ((await confirmSignup(t, (mail as any).token)) as any).shop.id as number;
  await p('p.agencies.verify', { id: ag, verified: true });
  const chief = await as(t, ag, 'samir@closer2.dz', PW);
  await call('agency.prices', chief, { prices: PRICES });
  const admin = await as(t, shopId, 'karim@blida.dz', PW);
  const { id: linkId } = (await call('partners.request', admin, { agencyId: ag, tasks: ['confirmation', 'suivi'], products: null })) as any;
  await call('agency.answer', chief, { id: linkId, accept: true });
  await call('users.create', chief, { phone: tph(), name: 'Ali', email: 'ali@closer2.dz', password: PW, roles: ['suivi'] });
  await call('users.create', admin, { phone: tph(), name: 'Nadia', email: 'nadia@blida.dz', password: PW, roles: ['suivi'] });
  const here = async (email: string) => Number((await sdb.query('SELECT id FROM profiles WHERE email = $1', [email]))[0].id);
  const ali = await here('ali@closer2.dz');

  // two alerts the agency follows, one the store's own team follows
  const [a1, a2, s1] = [await order(admin, velo, '0663000001'), await order(admin, velo, '0663000002'), await order(admin, velo, '0663000003')].map((o) => o.id as number);
  await sdb.query('UPDATE orders SET conf_agency_id = NULL, follow_agency_id = NULL WHERE id = $1', [s1]);
  await sdb.query(`UPDATE orders SET conf_status = 'confirmed', follow_status = 'alert', shipped_at = now() - interval '1 day' WHERE id = ANY($1)`, [[a1, a2, s1]]);

  // « Assigner un agent »: the agency's suivi agents, each with their account in the seller's store — never the store's
  const people: any[] = (await call('agency.givePeople', chief, { task: 'suivi' })) as any[];
  const aliP = people.find((x) => x.name === 'Ali');
  assert.equal(aliP?.at[shopId], ali);
  assert.ok(!people.some((x) => x.name === 'Nadia'), 'never the store’s people');
  // Confirmation's list stays its confirmation agents (no task: as before)
  assert.ok(!((await call('agency.givePeople', chief, {})) as any[]).some((x) => x.name === 'Ali'), 'Ali does the Suivi only');
  // a plain agent has no list
  await assert.rejects(call('agency.givePeople', await as(t, ag, 'ali@closer2.dz', PW), { task: 'suivi' }), /Accès refusé|refusé|forbidden/i);
  // an alert of « Tous les vendeurs » is given inside its own seller's store, to the person's account there
  await call('suivi.assign', { ...chief, seller: shopId }, { ids: [a1], agentId: aliP.at[shopId] });

  // the list over every seller: the agency's alerts only
  const all: Ctx = { ...chief, seller: 'all' };
  const listAll = async (i: Record<string, unknown> = {}) => ((await call('suivi.list', all, { tab: 'alertes_new', pageSize: 100, ...i })) as any).rows.map((o: any) => o.id).sort();
  assert.deepEqual(await listAll(), [a1, a2].sort());
  // a product is the seller's own: it goes to that seller only (byShop), the others are left out
  assert.deepEqual(await listAll({ byShop: { [String(shopId)]: { productId: velo } } }), [a1, a2].sort());
  assert.deepEqual(await listAll({ byShop: { [String(shopId)]: { productId: pous } } }), []);
  assert.deepEqual(await listAll({ byShop: { [String(shopId)]: null } }), []);
  // « Agent »: the person once for every seller, by their id in the agency (never a store's id seller by seller)
  assert.deepEqual(await listAll({ followAgentId: Number(aliP.key) }), [a1]);
  await assert.rejects(listAll({ byShop: { [String(shopId)]: { followAgentId: ali } } }), /un seul choix pour tous les vendeurs/);
  // each seller's own lists come with the agency's « Agent » list
  const opts: any = await call('filters.options', all, {});
  assert.deepEqual(opts.boutiques.map((b: any) => b.id), [shopId]);
  assert.ok(opts.boutiques[0].options.products.some((x: any) => x.id === pous));

  // « Modifier » on the agency's own parcel (given to Ali): past the agency's gate — this parcel has no delivery company,
  // and the action itself says so (before: « Réservé à l’équipe de la boutique » for every agency)
  const aliC: Ctx = { ...(await as(t, ag, 'ali@closer2.dz', PW)), seller: shopId };
  await assert.rejects(call('parcel.change', aliC, { orderId: a1, kind: 'phone', phone: '0661000000' }), /n’est pas chez une société/);
  // never on a parcel the agency does not follow, nor on the agency's alert given to nobody (a plain agent: his own)
  await assert.rejects(call('parcel.change', aliC, { orderId: s1, kind: 'phone', phone: '0661000000' }), /pas confiée à votre agence/);
  await assert.rejects(call('parcel.change', aliC, { orderId: a2, kind: 'phone', phone: '0661000000' }), /pas confiée à votre agence/);
  // withdrawing a request: its own parcel's only
  const zr = Number((await sdb.query(`INSERT INTO delivery_companies (name, kind, active, config) VALUES ('ZR', 'zr', true, '{}') RETURNING id`))[0].id);
  const ask = async (oid: number) => Number((await sdb.query(`INSERT INTO parcel_changes (order_id, company_id, kind) VALUES ($1, $2, 'phone') RETURNING id`, [oid, zr]))[0].id);
  const [c1, c3] = [await ask(a1), await ask(s1)];
  await assert.rejects(call('parcel.changeCancel', aliC, { id: c3 }), /pas confiée à votre agence/);
  await assert.rejects(call('parcel.changeCancel', aliC, { id: 999999 }), /pas confiée à votre agence/);
  await call('parcel.changeCancel', aliC, { id: c1 });
  assert.equal((await sdb.query('SELECT status FROM parcel_changes WHERE id = $1', [c1]))[0].status, 'cancelled');
});
