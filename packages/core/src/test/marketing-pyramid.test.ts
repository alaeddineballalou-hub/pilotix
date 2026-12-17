// A marketing agency's pyramid (the owner's choice 1, 17 Dec 2026: an agency account for marketers « same as agency
// confirmation »): a marketer's space has the jobs Directeur → Client manager (one per seller) → Superviseur (the ads
// team) → Agent sponsor (a media buyer), CM contenu « Bientôt »; a job sets its roles (its chefs lead as Chef d'équipe
// and keep the Marketeur role); people sit under the job right above theirs; in a seller's store a chef works on his own
// tree's ad sets, never the rest of the team's, and only the marketer's chief sees them all.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanJobSetup, fitsUnder, jobFromRoles, jobIsOpen, rolesOfJobIn } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { confirmSignup, loadShop, passwordFromLink, startSignup } from '../platform';

let phoneN = 0;
const tph = () => `074${String(++phoneN).padStart(7, '0')}`;
const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };
const PW = 'Marketer-Password-1';
const PRICES = { perConfirmed: 0, perDelivered: 200, perUpsell: 0, monthly: 0, bonusRate: { min: 0, amount: 0 }, bonusVolume: { above: 0, amount: 0 }, perSuccess: 15000, profitRate: 10 };

async function as(t: Tenancy, shopId: number, email: string, password: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, password), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

/** A store, a marketing agency (checked by Pilotix) working for it on its Vélo, and the agency's chief. */
async function setup() {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
  await migrateAll(t);
  const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
  const pctx: PCtx = { t, staff, now: () => Date.now() };
  const p = <T = any>(name: string, input: unknown = {}) => platformCall(name, pctx, input) as Promise<T>;
  const biz = (await p('p.plans.list')).find((x: any) => x.code === 'business');
  const made = await p('p.shops.create', { name: 'Boutique Oran', ownerName: 'Karim', ownerEmail: 'karim@oran.dz', planId: biz.id, trialDays: 14 });
  await passwordFromLink(t, made.mail.token, PW);
  const s = (await loadShop(t, { id: made.id }))!;
  const sdb = t.shop(s.schema);
  await sdb.query(`INSERT INTO products (name, sku, price) VALUES ('Vélo', 'VELO', 9000)`);
  const velo = Number((await sdb.query(`SELECT id FROM products WHERE sku = 'VELO'`))[0].id);
  const mail = await startSignup(t, { name: 'Yacine', email: 'chef@pyramide-ads.dz', phone: tph(), password: PW, storeName: 'Pyramide Ads', language: 'fr', terms: true, kind: 'marketer' }, null);
  const mk: any = await confirmSignup(t, (mail as any).token);
  const M = Number(mk.shop.id);
  await p('p.agencies.verify', { id: M, verified: true });
  const chief = await as(t, M, 'chef@pyramide-ads.dz', PW);
  await call('agency.prices', chief, { prices: PRICES });
  const admin = await as(t, s.id, 'karim@oran.dz', PW);
  const { id: linkId } = (await call('partners.request', admin, { agencyId: M, tasks: ['marketing'], products: [velo] })) as any;
  await call('agency.answer', chief, { id: linkId, accept: true });
  return { t, M, chief, admin, store: { id: s.id, db: sdb, velo }, linkId: Number(linkId), mdb: t.shop(mk.shop.schema) };
}

test('the marketing jobs: their roles, their pyramid, CM contenu « Bientôt » (shared rules)', () => {
  assert.deepEqual(rolesOfJobIn('marketer', 'sponsor'), ['marketer']);
  assert.deepEqual(rolesOfJobIn('marketer', 'superviseur'), ['marketer', 'agent_manager']);
  assert.deepEqual(rolesOfJobIn('marketer', 'directeur'), ['marketer', 'agent_manager']);
  // a confirmation agency's roles are unchanged
  assert.deepEqual(rolesOfJobIn('agency', 'superviseur'), ['agent_manager']);
  assert.deepEqual(rolesOfJobIn('agency', 'confirmation', ['suivi']), ['confirmation', 'suivi']);
  // people saved before jobs: a chef reads as Superviseur, a marketer as Agent sponsor (an agency's as before)
  assert.equal(jobFromRoles(['marketer'], 'marketer'), 'sponsor');
  assert.equal(jobFromRoles(['marketer', 'agent_manager'], 'marketer'), 'superviseur');
  assert.equal(jobFromRoles(['admin'], 'marketer'), null);
  assert.equal(jobFromRoles(['confirmation']), 'confirmation');
  // the pyramid: Directeur → Client manager → Superviseur → Agent sponsor; CM contenu and sponsors under a Client manager
  assert.ok(fitsUnder('directeur', null, 'marketer'));
  assert.ok(fitsUnder('client_manager', 'directeur', 'marketer'));
  assert.ok(fitsUnder('superviseur', 'client_manager', 'marketer'));
  assert.ok(fitsUnder('sponsor', 'superviseur', 'marketer'));
  assert.ok(fitsUnder('sponsor', 'client_manager', 'marketer'));
  assert.ok(fitsUnder('cm_contenu', 'client_manager', 'marketer'));
  assert.equal(fitsUnder('superviseur', 'sponsor', 'marketer'), false);
  assert.equal(fitsUnder('confirmation', 'superviseur', 'marketer'), false);
  // the confirmation agency's pyramid never takes a marketing job
  assert.equal(fitsUnder('sponsor', 'superviseur'), false);
  // each kind keeps its own jobs only
  const mixed = cleanJobSetup({ off: ['confirmation', 'superviseur'], people: { '7': 'confirmation', '8': 'sponsor' } }, 'marketer');
  assert.deepEqual(mixed, { off: ['superviseur'], people: { '8': 'sponsor' } });
  assert.deepEqual(cleanJobSetup({ off: ['sponsor'], people: { '8': 'sponsor' } }), { off: [], people: {} });
  assert.equal(jobIsOpen({ off: [], people: {} }, 'cm_contenu', 'marketer'), false, 'Bientôt');
  assert.equal(jobIsOpen({ off: [], people: {} }, 'sponsor', 'marketer'), true);
  assert.equal(jobIsOpen({ off: [], people: {} }, 'sponsor'), false, 'never in a confirmation agency');
});

test('a marketing agency gives jobs, places people in its pyramid, and its chefs see their own tree’s ad sets', async () => {
  const { M, chief, store, linkId, mdb } = await setup();
  const person = (name: string, job: string, extra: object = {}) =>
    call('users.create', chief, { phone: tph(), name, email: `${name.toLowerCase()}@pyramide-ads.dz`, password: PW, roles: ['admin'], job, ...extra }) as Promise<any>;
  const rolesOf = async (id: number) => (await mdb.query('SELECT roles FROM profiles WHERE id = $1', [id]))[0].roles;

  // its jobs: the marketing ones, CM contenu « Bientôt »
  const j0: any = await call('agency.jobs.get', chief, {});
  assert.deepEqual([j0.kind, j0.jobs, j0.soon], ['marketer', ['directeur', 'client_manager', 'superviseur', 'sponsor', 'cm_contenu'], ['cm_contenu']]);

  // the job decides the roles, whatever the form sends (never an administrator by the back door)
  const cm = await person('Kamel', 'client_manager', { sellers: [{ store: store.id, products: null }] });
  const sup = await person('Nadir', 'superviseur');
  const a = await person('Selma', 'sponsor');
  const b = await person('Rami', 'sponsor');
  assert.deepEqual(await rolesOf(cm.id), ['marketer', 'agent_manager']);
  assert.deepEqual(await rolesOf(sup.id), ['marketer', 'agent_manager']);
  assert.deepEqual(await rolesOf(a.id), ['marketer']);
  // a Client manager works for one seller; a confirmation job and a « Bientôt » one are never given here
  await assert.rejects(person('Lina', 'client_manager'), /un seul client/);
  await assert.rejects(person('Nora', 'confirmation'), /n’existe pas dans votre agence/);
  await assert.rejects(person('Amel', 'cm_contenu'), /bientôt/);
  const j1: any = await call('agency.jobs.get', chief, {});
  assert.deepEqual([j1.people[String(sup.id)], j1.people[String(a.id)], j1.count.sponsor], ['superviseur', 'sponsor', 2]);

  // the pyramid: each job under the job right above it
  await call('teams.place', chief, { id: sup.id, boss: cm.id, people: [a.id] });
  await assert.rejects(call('teams.place', chief, { id: cm.id, boss: sup.id, people: null }), /ne peut pas être sous/);
  const tree: any = await call('teams.of', chief, { id: sup.id });
  assert.deepEqual([tree.boss, tree.people], [cm.id, [a.id]]);
  assert.ok(tree.all.some((x: any) => x.id === a.id), 'the media buyers sit in the pyramid');

  // they all work for the store; their store accounts stay Marketeur, only the chief sees every ad set of the team
  await call('agency.setAgents', chief, { id: linkId, people: [cm.id, sup.id, a.id, b.id, chief.session.profile.id] });
  const inStore = async (email: string) => (await store.db.query('SELECT id, roles, agency_lead, agency_profile_id FROM profiles WHERE email = $1', [email]))[0];
  const [sNadir, sSelma, sRami, sChief] = [await inStore('nadir@pyramide-ads.dz'), await inStore('selma@pyramide-ads.dz'), await inStore('rami@pyramide-ads.dz'), await inStore('chef@pyramide-ads.dz')];
  assert.deepEqual([sNadir.roles, sNadir.agency_lead, Number(sNadir.agency_profile_id)], [['marketer'], false, sup.id]);
  assert.equal(sChief.agency_lead, true);

  // the store's ad sets: one each for Nadir, Selma (under him) and Rami (not in his tree)
  const day = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
  for (const [id, who] of [['AS-N', sNadir.id], ['AS-S', sSelma.id], ['AS-R', sRami.id]])
    await store.db.query(`INSERT INTO adsets (id, name, campaign, product_ids, marketer_id, status) VALUES ($1, $1, 'Vélos', $2, $3, 'ACTIVE')`, [id, [store.velo], who]);
  await store.db.query(`INSERT INTO ad_insights (day, adset_id, spend_cents, impressions, clicks, purchases) VALUES ($1, 'AS-N', 1000, 1000, 10, 1), ($1, 'AS-S', 1000, 1000, 10, 1), ($1, 'AS-R', 1000, 1000, 10, 1)`, [day]);
  const seen = async (ctx: Ctx) => {
    const c = { ...ctx, seller: store.id } as Ctx;
    const mk: any = await call('mk.overview', c, {});
    const pub: any = await call('ads.overview', c, { from: day, to: day });
    return { mk: mk.rows.map((r: any) => r.id).sort(), pub: pub.adsets.map((x: any) => x.id).sort(), people: mk.marketers.map((m: any) => m.name).sort() };
  };
  const nadir = await as(chief.t!, M, 'nadir@pyramide-ads.dz', PW);
  const selma = await as(chief.t!, M, 'selma@pyramide-ads.dz', PW);
  // the Superviseur: his own and Selma's, never Rami's
  assert.deepEqual(await seen(nadir), { mk: ['AS-N', 'AS-S'], pub: ['AS-N', 'AS-S'], people: ['Nadir', 'Selma'] });
  // the Agent sponsor: his own only
  assert.deepEqual((await seen(selma)).mk, ['AS-S']);
  // the chief: everyone's
  assert.deepEqual((await seen(chief)).mk, ['AS-N', 'AS-R', 'AS-S']);
  // the Client manager: his whole tree (Nadir and Selma under him)
  const kamel = await as(chief.t!, M, 'kamel@pyramide-ads.dz', PW);
  assert.deepEqual((await seen(kamel)).mk, ['AS-N', 'AS-S']);
  // a chef links a product to his team's ad set, never to another team's
  await store.db.query(`INSERT INTO adsets (id, name, product_ids, marketer_id, status) VALUES ('AS-S2', 'Test', '{}', $1, 'ACTIVE'), ('AS-R2', 'Test', '{}', $2, 'ACTIVE')`, [sSelma.id, sRami.id]);
  await call('ads.link', { ...nadir, seller: store.id } as Ctx, { adsetId: 'AS-S2', productIds: [store.velo] });
  await assert.rejects(call('ads.link', { ...nadir, seller: store.id } as Ctx, { adsetId: 'AS-R2', productIds: [store.velo] }), /pas à vous/);

  // Selma moves to Rami's side (no chef): Nadir no longer sees her ad sets
  await call('teams.place', chief, { id: sup.id, boss: cm.id, people: [] });
  assert.deepEqual((await seen(nadir)).mk, ['AS-N']);
  void sChief;
});

test('a confirmation agency never gives a marketing job', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
  await migrateAll(t);
  const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
  const p = <T = any>(name: string, input: unknown = {}) => platformCall(name, { t, staff, now: () => Date.now() }, input) as Promise<T>;
  const mail = await startSignup(t, { name: 'Hamza', email: 'chief@closer-mk.dz', phone: tph(), password: PW, storeName: 'The Closer', language: 'fr', terms: true, kind: 'agency' }, null);
  const ag: any = await confirmSignup(t, (mail as any).token);
  await p('p.agencies.verify', { id: Number(ag.shop.id), verified: true });
  const chief = await as(t, Number(ag.shop.id), 'chief@closer-mk.dz', PW);
  await assert.rejects(call('users.create', chief, { phone: tph(), name: 'Selma', email: 'selma@closer-mk.dz', password: PW, roles: ['confirmation'], job: 'sponsor' }), /n’existe pas dans votre agence/);
  const j: any = await call('agency.jobs.get', chief, {});
  assert.equal(j.kind, 'agency');
  assert.ok(!j.jobs.includes('sponsor'));
});
