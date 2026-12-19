// One login that owns both sides (the owner, 19 Dec 2026: « yes but only if … the ownership is mine », « the same rules
// stay, the utilisateurs stay different, nothing gets mixed »; modules/ownerplace.ts). A person who owns a store and its
// confirmation agency (or its marketer) opens the store from the partner's space too, as its chief: a second account in
// the store, the partner's, with the partner's limits. The seller's own account, the team lists, the logins and the plan's
// places do not move. Anyone who does not own both is refused as before, and a change of owner closes it at once. Each
// account is alone, and shows everything it has (« like any account, when I press I can see everything in that account »).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, REGISTRY, seedBase, sellerProcsOf, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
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

test('each account alone: the agency shows all its sellers, his own boutiques too; « Toutes les boutiques » only his boutiques; no list has an order twice', async () => {
  const { t, p } = await server();
  const joy = await signup(t, 'store', 'Baby joy', ME);
  const kids = await mine(t, 'store', 'kids joy');
  await t.shop(kids.schema).query(`INSERT INTO products (name, sku, price, cost) VALUES ('Vélo', 'VELO', 9000, 4000)`);
  const karim = await signup(t, 'store', 'Maison Karim', 'karim@oran.dz');
  const ag = await mine(t, 'agency', 'The Closer');
  for (const [s, who] of [[joy, ME], [kids, ME], [karim, 'karim@oran.dz']] as const) assert.deepEqual(await link(t, p, ag, ME, s, who), []);
  // the agency's orders: two of Baby joy, one of kids joy, one of another seller; one more is Baby joy's own
  for (const [s, who, phone, how] of [
    [joy, ME, '0661000001', 'form'],
    [joy, ME, '0661000002', 'form'],
    [joy, ME, '0661000003', 'site'],
    [kids, ME, '0661000004', 'form'],
    [karim, 'karim@oran.dz', '0661000005', 'form'],
  ] as const)
    await order(await as(t, s, who), phone, how);
  const phones = async (c: Ctx) => ((await call('confirmation.list', c, { sub: 'nouvelles' })) as any).rows.map((o: any) => o.phone).sort();
  const news = async (c: Ctx) => ((await call('orders.counts', c, {})) as any).conf.new;

  // « The Closer » pressed: every seller it works for, each order once, the same number as its Dashboard
  const agency = await as(t, ag, ME, 'all');
  assert.deepEqual(await phones(agency), ['0661000001', '0661000002', '0661000004', '0661000005']);
  assert.equal(await news(agency), 4);
  const now = Date.now();
  const dash: any = await call('agency.dash', agency, { from: new Date(now - 86_400_000).toISOString(), to: new Date(now + 86_400_000).toISOString() });
  assert.deepEqual(Object.fromEntries(dash.bySeller.map((x: any) => [x.name, x.received])), { 'Baby joy': 2, 'kids joy': 1, 'Maison Karim': 1 });
  // « Toutes les boutiques » pressed: his two boutiques, all their orders once; the agency and its other seller are not in it
  const stores = { ...(await as(t, joy, ME)), boutique: 'all' as const };
  assert.deepEqual(await phones(stores), ['0661000001', '0661000002', '0661000003', '0661000004']);
  assert.equal(await news(stores), 4);
  // one boutique pressed: its own
  assert.deepEqual(await phones(await as(t, kids, ME)), ['0661000004']);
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

  // a former agent of the agency (his account in the store is closed), who owns a marketer's space: refused too, he never
  // owned both
  const ads = await signup(t, 'marketer', 'Lyes Ads', 'lyes@ads.dz');
  const lyes: any = await call('users.create', chief, { phone: tph(), name: 'Lyes', email: 'lyes@ads.dz', password: PW, roles: ['confirmation'] });
  await attachProfile(t, ag.schema, lyes.id);
  for (const people of [[Number(chief.session.profile.id), lyes.id], [Number(chief.session.profile.id)]]) await call('agency.setAgents', chief, { id: linkId, people });
  assert.deepEqual((await places(t, store, 'lyes@ads.dz')).map((x) => [x.partner, x.active]), [[ag.id, false]]);
  const still = await link(t, p, ads, 'lyes@ads.dz', store, ME);
  assert.equal(still.length, 1);
  assert.match(still[0], REFUSED);
  assert.deepEqual((await places(t, store, 'lyes@ads.dz')).map((x) => [x.partner, x.active]), [[ag.id, false]]);
  assert.deepEqual(await sellers(t, ads, 'lyes@ads.dz'), []);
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

/** A small valid input for an action, from its schema: the order `id` where it wants an order, the partner's account (2) for a person. */
function sample(s: any, id: number, key = ''): unknown {
  if (!s) return null;
  if (s.const !== undefined) return s.const;
  if (s.enum) return s.enum[0];
  const one = (s.anyOf ?? s.oneOf ?? s.allOf)?.find((x: any) => x.type !== 'null');
  if (one) return sample(one, id, key);
  if (s.type === 'object') return Object.fromEntries((s.required ?? []).filter((k: string) => !('default' in (s.properties[k] ?? {}))).map((k: string) => [k, sample(s.properties[k], id, k)]));
  if (s.type === 'array') return [sample(s.items, id, key)];
  if (s.type === 'integer' || s.type === 'number') return /^(id|ids|orderId|orderIds)$/.test(key) ? id : /agent|profile|user|person|manager/i.test(key) ? 2 : Math.max(1, s.minimum ?? 1);
  if (s.type === 'boolean') return true;
  if (s.type === 'string') return /phone/i.test(key) ? '0555000111' : /month/i.test(key) ? '2026-12' : s.format === 'date' || /^(from|to|day|date)$/i.test(key) ? '2026-12-19' : 'abc'.padEnd(s.minLength ?? 3, 'a').slice(0, s.maxLength ?? 60);
  return undefined;
}

for (const kind of ['agency', 'marketer'] as const)
  test(`the same rules (${kind}): each of its actions in a store answers its owner the same, in his own store or in someone else’s`, async () => {
    const now = Date.now();
    // two servers made the same way; in the second one the same login owns the store and its partner
    const [theirs, his] = await Promise.all(
      [false, true].map(async (one) => {
        const { t, p } = await server();
        const store = await signup(t, 'store', 'Baby joy', ME);
        const chief = one ? ME : 'wolf@closer.dz';
        const partner = one ? await mine(t, kind, 'The Closer') : await signup(t, kind, 'The Closer', chief);
        assert.deepEqual(await link(t, p, partner, chief, store, ME), []);
        const me = await as(t, store, ME);
        // the first is the agency's (a landing page), the second the store's own (its site)
        for (const how of ['form', 'site'] as const) await order(me, `06610000${how === 'form' ? '01' : '02'}`, how);
        await me.db.query(`UPDATE orders SET created_at = $1`, [new Date(now).toISOString()]);
        assert.equal((await places(t, store, ME)).length, one ? 2 : 1);
        return { ask: async (seller: number | 'all') => ({ ...(await as(t, partner, chief, seller)), now: () => now }), store: store.id };
      }),
    );
    // what differs between two servers: the e-mails, the clock, the keys made at random
    const clean = (x: unknown) =>
      String(JSON.stringify(x))
        .replace(/wolf@(closer|example)\.dz/g, 'E')
        .replace(/\d{4}-\d\d-\d\d[T ][\d:.]+(Z|\+00(:00)?)?|\b1\d{12}\b/g, 'T')
        .replace(/[0-9a-f]{64}/g, 'K');
    const answer = (name: string, c: Ctx, i: unknown) => call(name, c, structuredClone(i)).then(clean, (e) => `${e.code}: ${clean(e.message)}`);
    const different: unknown[] = [];
    let answered = 0;
    for (const seller of ['one', 'all'] as const) {
      const [a, b] = await Promise.all([theirs, his].map((w) => w.ask(seller === 'one' ? w.store : 'all')));
      for (const name of sellerProcsOf(kind)) {
        const schema = z.toJSONSchema((REGISTRY as any)[name].input, { io: 'input', unrepresentable: 'any' });
        for (const i of new Set([1, 2].map((id) => JSON.stringify(sample(schema, id) ?? {})))) {
          const [x, y] = [await answer(name, a, JSON.parse(i)), await answer(name, b, JSON.parse(i))];
          if (x !== y) different.push({ name, seller, input: i, theirs: x, his: y });
          else if (!/^[a-z_]+: /.test(x)) answered++;
        }
      }
    }
    assert.deepEqual(different, []);
    assert.ok(answered > 20, `only ${answered} actions answered`);
  });

test('the second account’s e-mail: the person’s own in front, closed accounts’ domain; any other e-mail is left as it is', () => {
  assert.equal(placeMail('Wolf@Example.dz', 12), 'wolf@example.dz#12@pilotix.invalid');
  assert.equal(personMail('wolf@example.dz#12@pilotix.invalid'), 'wolf@example.dz');
  for (const mail of ['wolf@example.dz', 'deleted-12@pilotix.invalid', 'a#1@example.dz', 'admin@demo.pilotix.dz']) assert.equal(personMail(mail), mail);
});
