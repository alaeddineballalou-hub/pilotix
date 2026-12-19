// One login that owns both sides (the owner, 19 Dec 2026: « yes but only if … the ownership is mine », « the same rules
// stay, the utilisateurs stay different, nothing gets mixed »; modules/ownerplace.ts). A person who owns a store and its
// confirmation agency (or its marketer) opens the store from the partner's space too, as its chief: a second account in
// the store, the partner's, with the partner's limits. The seller's own account, the team lists, the logins and the plan's
// places do not move. Anyone who does not own both is refused as before, and a change of owner closes it at once.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { accountByEmail, addStore, attachProfile, confirmSignup, loadShop, membershipsOf, setAccountPassword, startSignup, storeChoices } from '../platform';
import { hashPassword } from '../modules/users';
import { createOrder } from '../modules/orders';
import { personMail, placeMail } from '../modules/ownerplace';

let phoneN = 0;
const tph = () => `073${String(++phoneN).padStart(7, '0')}`;
const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };
const PW = 'One-Login-Password-1';
const ME = 'wolf@example.dz';
const PRICES = { perConfirmed: 0, perDelivered: 150, perUpsell: 50, monthly: 0, bonusRate: { min: 70, amount: 20 }, bonusVolume: { above: 0, amount: 0 } };
const ADS = { ...PRICES, perDelivered: 0, perUpsell: 0, bonusRate: { min: 0, amount: 0 }, perSuccess: 15000, profitRate: 10 };
const REFUSED = /a déjà un compte dans/;

type P = <T = any>(name: string, input?: unknown) => Promise<T>;
interface Space {
  id: number;
  schema: string;
}

async function server(): Promise<{ t: Tenancy; p: P }> {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
  await migrateAll(t);
  const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
  const pctx: PCtx = { t, staff, now: () => Date.now() };
  return { t, p: (name, input = {}) => platformCall(name, pctx, input) as any };
}

/** A logged-in person of a space, as the server builds it. */
async function as(t: Tenancy, s: Space, email: string, seller?: number | 'all'): Promise<Ctx> {
  const shop = (await loadShop(t, { id: s.id }))!;
  const db = t.shop(shop.schema);
  return { db, session: await login(db, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(shop, shopStatus(shop, Date.now(), 3)), t, ...(seller === undefined ? {} : { seller }) };
}

/** A person signs up with their first space (a store, an agency or a marketer). */
async function signup(t: Tenancy, kind: 'store' | 'agency' | 'marketer', name: string, email: string): Promise<Space> {
  const mail: any = await startSignup(t, { name: email.split('@')[0], email, phone: tph(), password: PW, storeName: name, language: 'fr', terms: true, kind }, null);
  const { shop }: any = await confirmSignup(t, mail.token);
  if (kind === 'store') await t.shop(shop.schema).query(`INSERT INTO products (name, sku, price, cost) VALUES ('Vélo', 'VELO', 9000, 4000)`);
  return { id: shop.id, schema: shop.schema };
}

/** « Créer mon agence » / « Créer mon espace marketer » / « Ajouter une boutique » from the account menu: the same login. */
async function mine(t: Tenancy, kind: 'store' | 'agency' | 'marketer', name: string, email = ME): Promise<Space> {
  const s = await addStore(t, (await accountByEmail(t, email))!, { name, kind });
  return { id: s.id, schema: s.schema };
}

/** The store asks the partner, its chief says yes: what could not be done. */
async function link(t: Tenancy, p: P, partner: Space, chief: string, store: Space, seller: string): Promise<string[]> {
  await p('p.agencies.verify', { id: partner.id, verified: true });
  const c = await as(t, partner, chief);
  const ads = c.shop!.kind === 'marketer';
  await call('agency.prices', c, { prices: ads ? ADS : PRICES });
  const s = await as(t, store, seller);
  const product = Number((await s.db.query('SELECT id FROM products LIMIT 1'))[0].id);
  const { id } = (await call('partners.request', s, { agencyId: partner.id, tasks: ads ? ['marketing'] : ['confirmation', 'suivi'], products: ads ? [product] : null })) as { id: number };
  return ((await call('agency.answer', c, { id, accept: true })) as { problems: string[] }).problems;
}

const sellers = async (t: Tenancy, partner: Space, email: string) => ((await call('agency.sellers', await as(t, partner, email), {})) as { id: number }[]).map((s) => s.id).sort((a, b) => a - b);
/** Every account of a person in a store: whose side, its e-mail there, open or not. */
const places = async (t: Tenancy, s: Space, email: string) =>
  ((await t.shop(s.schema).query('SELECT id, email, roles, active, agency_id FROM profiles ORDER BY id')) as any[])
    .filter((r) => personMail(String(r.email)) === email)
    .map((r) => ({ id: Number(r.id), email: String(r.email), roles: r.roles as string[], active: !!r.active, partner: r.agency_id === null ? null : Number(r.agency_id) }));
/** An order a landing page sent: the agency's, by its channel (routing.ts). `site`: the store's own. */
const order = async (c: Ctx, phone: string, how: 'form' | 'site' = 'form') =>
  createOrder(c, { customerName: 'Client', phone, wilayaId: 31, commune: 'Oran', address: '', isStopdesk: false, channel: how === 'form' ? 'landing' : 'site', items: [{ productId: Number((await c.db.query('SELECT id FROM products LIMIT 1'))[0].id), variantId: null, qty: 1 }], discount: 0, confirm: false, isExchange: false } as any, c.db, { came: how }) as Promise<any>;

test('the owner of a store and of its agency: both open with one login, each with its own account, nothing mixed', async () => {
  const { t, p } = await server();
  const store = await signup(t, 'store', 'Baby joy', ME);
  const ag = await mine(t, 'agency', 'The Closer');
  const before = (await places(t, store, ME))[0];
  const logins = async () => (await t.platform.query('SELECT email, shop_id FROM platform.logins ORDER BY email, shop_id')).map((r: any) => `${r.email} ${r.shop_id}`);
  const accounts = async () => Number((await t.platform.query('SELECT count(*)::int AS n FROM platform.accounts'))[0].n);
  const [l0, a0] = [await logins(), await accounts()];

  assert.deepEqual(await link(t, p, ag, ME, store, ME), [], 'nothing refused');
  assert.deepEqual(await sellers(t, ag, ME), [store.id], 'the agency opens the store');

  // two accounts in the store: the seller's, untouched, and the agency's, which is no login, no account, no password
  const [own, second, ...more] = await places(t, store, ME);
  assert.deepEqual(own, before);
  assert.deepEqual(more, []);
  assert.deepEqual([second.partner, second.active, second.email, [...second.roles].sort()], [ag.id, true, placeMail(ME, ag.id), ['confirmation', 'suivi']]);
  assert.deepEqual(await logins(), l0);
  assert.equal(await accounts(), a0);
  await assert.rejects(login(t.shop(store.schema), second.email, PW), /incorrect/);
  await assert.rejects(login(t.shop(store.schema), second.email, '!second-place'), /incorrect/);
  assert.deepEqual((await storeChoices(t, ME)).map((s) => [s.id, s.kind, s.owner]).sort(), [[store.id, 'store', true], [ag.id, 'agency', true]].sort());
  assert.deepEqual((await membershipsOf(t, ME)).map((m) => [m.shopId, m.agencyId]), [[store.id, null], [ag.id, null]]);

  // the teams stay apart: the store's « Utilisateurs » has the seller once, the agency's has its own people
  const me = await as(t, store, ME);
  assert.deepEqual(((await call('users.list', me, {})) as any[]).map((u) => [u.id, u.email, u.agencyId]), [[own.id, ME, null]]);
  assert.deepEqual(((await call('users.list', me, { agencies: true })) as any[]).map((u) => [u.email, u.agencyId]).sort(), [[ME, ag.id], [ME, null]].sort());
  assert.deepEqual(((await call('users.list', await as(t, ag, ME), {})) as any[]).map((u) => u.email), [ME]);

  // the rules: in the store every order; from the agency only its own, as its chief and never as the seller
  const its = await order(me, '0661000001');
  const stores = await order(me, '0661000002', 'site');
  assert.deepEqual([its.confAgencyId, stores.confAgencyId], [ag.id, null]);
  const rows = async (c: Ctx) => ((await call('confirmation.list', c, { sub: 'nouvelles' })) as any).rows.map((o: any) => o.id).sort();
  assert.deepEqual(await rows(me), [its.id, stores.id].sort());
  const chief = await as(t, ag, ME, store.id);
  assert.deepEqual(await rows(chief), [its.id]);
  assert.deepEqual(await rows(await as(t, ag, ME, 'all')), [its.id]);
  await assert.rejects(call('orders.get', chief, { id: stores.id }), /agence/);
  const bought = async (c: Ctx) => ((await call('orders.get', c, { id: its.id })) as any).items[0].purchasePrice;
  assert.deepEqual([await bought(me), await bought(chief)], [4000, undefined], 'the purchase price is the seller’s');

  // what he does there is the agency's: the order he takes is held by the agency's account, not the seller's
  await call('orders.assignAgent', chief, { ids: [its.id], agentId: second.id });
  const held = (await me.db.query('SELECT agent_id, conf_agency_id FROM orders WHERE id = $1', [its.id]))[0];
  assert.deepEqual([Number(held.agent_id), Number(held.conf_agency_id)], [second.id, ag.id]);
  await assert.rejects(call('orders.assignAgent', chief, { ids: [its.id], agentId: own.id }), 'never to the seller’s account');
});

test('not the owner: an administrator or an agent of the agency who has a store of his own is refused as before', async () => {
  const { t, p } = await server();
  const store = await signup(t, 'store', 'Baby joy', ME);
  const ag = await signup(t, 'agency', 'The Closer', 'chief@closer.dz');
  assert.deepEqual(await link(t, p, ag, 'chief@closer.dz', store, ME), []);
  // the agency's chief adds him as a second administrator: he opens the agency, never his store from it
  const chief = await as(t, ag, 'chief@closer.dz');
  const added: any = await call('users.create', chief, { phone: tph(), name: 'Wolf', email: ME, password: PW, roles: ['admin'] });
  await attachProfile(t, ag.schema, added.id);
  const linkId = Number((await t.platform.query('SELECT id FROM platform.agency_links'))[0].id);
  const out = (await call('agency.setAgents', chief, { id: linkId, people: [added.id, Number(chief.session.profile.id)] })) as { problems: string[] };
  assert.equal(out.problems.length, 1);
  assert.match(out.problems[0], REFUSED);
  assert.deepEqual((await places(t, store, ME)).map((x) => x.partner), [null]);
  assert.deepEqual(await sellers(t, ag, ME), []);
  assert.deepEqual(await sellers(t, ag, 'chief@closer.dz'), [store.id]);

  // the agency's owner who is only an employee of the store: refused too (he does not own the store)
  const other = await signup(t, 'store', 'Autre boutique', 'karim@oran.dz');
  const karim = await as(t, other, 'karim@oran.dz');
  const emp: any = await call('users.create', karim, { phone: tph(), name: 'Chief', email: 'chief@closer.dz', password: PW, roles: ['depot'] });
  await attachProfile(t, other.schema, emp.id);
  const refused = await link(t, p, ag, 'chief@closer.dz', other, 'karim@oran.dz');
  assert.equal(refused.length, 1);
  assert.match(refused[0], /chief@closer\.dz\) a déjà un compte dans Autre boutique/);
  assert.deepEqual((await places(t, other, 'chief@closer.dz')).map((x) => x.partner), [null]);
  assert.deepEqual(await sellers(t, ag, 'chief@closer.dz'), [store.id]);
});

test('« Changer le propriétaire »: the agency given to the store’s owner opens the store; given away, or the store given away, it closes', async () => {
  const { t, p } = await server();
  const store = await signup(t, 'store', 'Baby joy', ME);
  const ag = await signup(t, 'agency', 'The Closer', 'chief@closer.dz');
  await link(t, p, ag, 'chief@closer.dz', store, ME);
  const o = await order(await as(t, store, ME), '0661000001');

  await p('p.shops.setOwner', { id: ag.id, email: ME });
  assert.deepEqual(await sellers(t, ag, ME), [store.id]);
  const second = (await places(t, store, ME))[1];
  assert.deepEqual([second.partner, second.active], [ag.id, true]);
  assert.deepEqual((await places(t, store, 'chief@closer.dz')).map((x) => x.active), [false], 'the owner before is out');
  // his own password change, in one place: both still open, the second account still opens nothing by itself
  await setAccountPassword(t, (await accountByEmail(t, ME))!.id, await hashPassword(PW), { verify: true });
  assert.deepEqual(await sellers(t, ag, ME), [store.id]);
  await assert.rejects(login(t.shop(store.schema), second.email, PW), /incorrect/);

  // the agency given to someone else: closed in the store, the seller stays the seller; the order stays the agency's
  await p('p.shops.setOwner', { id: ag.id, email: 'next@closer.dz' });
  assert.deepEqual((await places(t, store, ME)).map((x) => [x.partner, x.active]), [[null, true], [ag.id, false]]);
  assert.equal(Number((await t.shop(store.schema).query('SELECT conf_agency_id AS a FROM orders WHERE id = $1', [o.id]))[0].a), ag.id);
  // back to him: the same account opens again
  await p('p.shops.setOwner', { id: ag.id, email: ME });
  assert.deepEqual((await places(t, store, ME)).map((x) => [x.id, x.active]), [[(await places(t, store, ME))[0].id, true], [second.id, true]]);

  // the store given to a buyer: he keeps the agency, and loses the store on both sides at once
  await p('p.shops.setOwner', { id: store.id, email: 'buyer@example.dz' });
  assert.deepEqual((await places(t, store, ME)).map((x) => x.active), [false, false]);
  assert.deepEqual(await sellers(t, ag, ME), []);
  assert.deepEqual((await membershipsOf(t, ME)).map((m) => m.shopId), [ag.id]);
});

test('the owner of an agency and of a marketer’s space: both open his store and another seller’s, for the same e-mail', async () => {
  const { t, p } = await server();
  const store = await signup(t, 'store', 'Baby joy', ME);
  const ag = await mine(t, 'agency', 'The Closer');
  const mk = await mine(t, 'marketer', 'Wesh Vision');
  const other = await signup(t, 'store', 'Autre boutique', 'karim@oran.dz');
  for (const [s, who] of [[store, ME], [other, 'karim@oran.dz']] as const)
    for (const x of [ag, mk]) assert.deepEqual(await link(t, p, x, ME, s, who), []);
  const both = [store.id, other.id].sort((a, b) => a - b);
  assert.deepEqual(await sellers(t, ag, ME), both);
  assert.deepEqual(await sellers(t, mk, ME), both);
  // in the other seller's store: one account for each of his two spaces, the first with his e-mail
  assert.deepEqual((await places(t, other, ME)).map((x) => [x.partner, x.email, x.roles]), [[ag.id, ME, ['confirmation', 'suivi']], [mk.id, placeMail(ME, mk.id), ['marketer']]]);
  // the marketer's chief sees the ad sets of his people there, the seller's « Utilisateurs » none of them
  assert.equal((await t.shop(other.schema).query('SELECT agency_lead FROM profiles WHERE agency_id = $1', [mk.id]))[0].agency_lead, true);
  assert.deepEqual(((await call('users.list', await as(t, other, 'karim@oran.dz'), {})) as any[]).map((u) => u.email), ['karim@oran.dz']);

  // he gives the agency away: the marketer's space he keeps does not lose the seller, even synced again
  await p('p.shops.setOwner', { id: ag.id, email: 'next@closer.dz' });
  await p('p.agencies.verify', { id: mk.id, verified: true });
  assert.deepEqual(await sellers(t, mk, ME), both);
  assert.deepEqual((await places(t, other, ME)).map((x) => [x.partner, x.active]), [[ag.id, false], [mk.id, true]]);
  // the contract ends: his account of that space closes there, and only there
  const l = (await t.platform.query(`SELECT id FROM platform.agency_links WHERE agency_id = $1 AND store_id = $2 AND status = 'active'`, [mk.id, store.id]))[0];
  await call('partners.end', await as(t, store, ME), { id: Number(l.id) });
  assert.deepEqual(await sellers(t, mk, ME), [other.id]);
  assert.equal((await places(t, store, ME))[0].active, true);
});

test('he also works in his agency: its split, its managers and « Attribuer » know his account in his own store', async () => {
  const { t, p } = await server();
  const store = await signup(t, 'store', 'Baby joy', ME);
  const ag = await mine(t, 'agency', 'The Closer');
  await link(t, p, ag, ME, store, ME);
  const chief = await as(t, ag, ME);
  const mineId = Number(chief.session.profile.id);
  // administrator, chef d'équipe and confirmation agent of his agency; Nora under him
  await call('users.update', chief, { id: mineId, roles: ['admin', 'agent_manager', 'confirmation'] });
  const nora: any = await call('users.create', chief, { phone: tph(), name: 'Nora', email: 'nora@closer.dz', password: PW, roles: ['confirmation'] });
  await call('teams.place', chief, { id: mineId, boss: null, people: [nora.id] });
  const second = (await places(t, store, ME))[1];
  const noraHere = (await places(t, store, 'nora@closer.dz'))[0];

  const people = (await call('agency.givePeople', await as(t, ag, ME, 'all'), {})) as { key: string; name: string; at: Record<number, number>; chef?: boolean }[];
  const him = people.find((x) => x.key === String(mineId))!;
  assert.deepEqual([him.at, him.chef], [{ [store.id]: second.id }, true]);

  // Nora's order shows her agent manager: him, by his account of the agency in the store
  const at = await as(t, ag, ME, store.id);
  const o = await order(await as(t, store, ME), '0661000001');
  await call('orders.assignAgent', at, { ids: [o.id], agentId: noraHere.id });
  assert.equal(Number((await at.t!.shop(store.schema).query('SELECT conf_manager_id AS m FROM orders WHERE id = $1', [o.id]))[0].m), second.id);

  // the agency's « Affectation » on « Tour de rôle », only him on line: the next order is given to that account
  await chief.db.query(`UPDATE profiles SET last_seen_at = now(), presence = 'online' WHERE id = $1`, [mineId]);
  const g: any = await call('agency.assign.get', chief, {});
  await call('agency.assign.set', chief, { ...g.cfg, conf: { ...g.cfg.conf, mode: 'turn', max: 0 } });
  const next = await order(await as(t, store, ME), '0661000002');
  assert.equal(next.agentId, second.id);
  const seen: any = await call('agency.assign.get', chief, {});
  assert.deepEqual(seen.conf.filter((x: any) => x.id === mineId).map((x: any) => [x.load, x.shops]), [[1, [store.id]]]);
});

test('the second account’s e-mail: the person’s own in front, closed accounts’ domain; any other e-mail is left as it is', () => {
  assert.equal(placeMail('Wolf@Example.dz', 12), 'wolf@example.dz#12@pilotix.invalid');
  assert.equal(personMail('wolf@example.dz#12@pilotix.invalid'), 'wolf@example.dz');
  for (const mail of ['wolf@example.dz', 'deleted-12@pilotix.invalid', 'a#1@example.dz', 'admin@demo.pilotix.dz']) assert.equal(personMail(mail), mail);
});
