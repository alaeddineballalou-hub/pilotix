// An agency's jobs (the owner, 9 Dec 2026): the agency's administrator turns each job on or off; a job sets the one
// role the server checks (the Directeur and the Client manager lead as Chef d'équipe, Agent réclamation works in SAV); a
// Client manager works for exactly one client; the « Bientôt » jobs (cold calls, CM seller) are never given.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { confirmSignup, loadShop, passwordFromLink, startSignup } from '../platform';

let phoneN = 0;
const tph = () => `073${String(++phoneN).padStart(7, '0')}`;
const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };
const PW = 'Agence-Password-1';
const PRICES = { perConfirmed: 0, perDelivered: 150, perUpsell: 50, monthly: 0, bonusRate: { min: 70, amount: 20 }, bonusVolume: { above: 0, amount: 0 } };

async function as(t: Tenancy, shopId: number, email: string, password: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, password), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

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
  const stores: number[] = [];
  for (const [i, name] of ['Boutique A', 'Boutique B'].entries()) {
    const made = await p('p.shops.create', { name, ownerName: 'Karim', ownerEmail: `seller-jobs-${i}@example.dz`, planId: biz.id, trialDays: 14 });
    if (made.mail?.token) await passwordFromLink(t, made.mail.token, PW);
    stores.push(Number(made.id));
  }
  const mail = await startSignup(t, { name: 'Hamza', email: 'chief-jobs@closer.dz', phone: tph(), password: PW, storeName: 'The Closer', language: 'fr', terms: true, kind: 'agency' }, null);
  const ag: any = await confirmSignup(t, (mail as any).token);
  const A = Number(ag.shop.id);
  await p('p.agencies.verify', { id: A, verified: true });
  const chief = await as(t, A, 'chief-jobs@closer.dz', PW);
  await call('agency.prices', chief, { prices: PRICES });
  for (const [i, id] of stores.entries()) {
    const seller = await as(t, id, `seller-jobs-${i}@example.dz`, PW);
    const link = (await call('partners.request', seller, { agencyId: A, tasks: ['confirmation', 'suivi'], products: null })) as { id: number };
    await call('agency.answer', chief, { id: link.id, accept: true });
  }
  return { t, A, chief, stores, adb: t.shop(ag.shop.schema) };
}

test('a job sets the role the server checks; a Client manager works for one client; Bientôt jobs are never given', async () => {
  const { chief, stores, adb } = await setup();
  const person = (name: string, job: string, extra: object = {}) =>
    call('users.create', chief, { phone: tph(), name, email: `${name.toLowerCase()}@closer.dz`, password: PW, roles: ['admin'], job, ...extra }) as Promise<any>;
  const rolesOf = async (id: number) => (await adb.query('SELECT roles FROM profiles WHERE id = $1', [id]))[0].roles;

  // whatever roles the form sends, the job decides: never an administrator by the back door
  const dir = await person('Yacine', 'directeur');
  assert.deepEqual(await rolesOf(dir.id), ['agent_manager']);
  const rec = await person('Sara', 'reclamation');
  assert.deepEqual(await rolesOf(rec.id), ['sav'], 'Agent réclamation works in SAV');

  // a Client manager: exactly one client
  await assert.rejects(person('Sofiane', 'client_manager'), /un seul client/);
  await assert.rejects(person('Sofiane', 'client_manager', { sellers: stores.map((s) => ({ store: s, products: null })) }), /un seul client/);
  const cm = await person('Sofiane', 'client_manager', { sellers: [{ store: stores[0], products: null }] });
  assert.deepEqual(await rolesOf(cm.id), ['agent_manager']);
  await assert.rejects(call('users.update', chief, { id: cm.id, sellers: null }), /un seul client/, 'all clients: refused');

  // « Bientôt »: never given, never turned on
  await assert.rejects(person('Nour', 'cold_calls'), /bientôt/);
  await assert.rejects(person('Meriem', 'cm_seller'), /bientôt/);
  await assert.rejects(call('agency.jobs.turn', chief, { job: 'cold_calls', on: true }), /bientôt/);

  const jobs: any = await call('agency.jobs.get', chief, {});
  assert.equal(jobs.people[String(dir.id)], 'directeur');
  assert.equal(jobs.people[String(rec.id)], 'reclamation');
  assert.equal(jobs.count.client_manager, 1);
  assert.deepEqual(jobs.soon, ['cold_calls', 'cm_seller']);
});

test('the agency administrator turns a job off once nobody holds it; others may not', async () => {
  const { t, A, chief, adb } = await setup();
  const sav: any = await call('users.create', chief, { phone: tph(), name: 'Hichem', email: 'hichem@closer.dz', password: PW, roles: ['sav'], job: 'sav' });
  await assert.rejects(call('agency.jobs.turn', chief, { job: 'sav', on: false }), /Hichem/);
  await call('users.update', chief, { id: sav.id, job: 'reclamation' });
  assert.equal(((await call('agency.jobs.get', chief, {})) as any).people[String(sav.id)], 'reclamation');
  await call('agency.jobs.turn', chief, { job: 'sav', on: false });
  await assert.rejects(call('users.create', chief, { phone: tph(), name: 'Lina', email: 'lina@closer.dz', password: PW, roles: ['sav'], job: 'sav' }), /désactivé/);
  await call('agency.jobs.turn', chief, { job: 'sav', on: true });

  // a Chef d'équipe is not the agency's administrator: he turns nothing
  await call('users.create', chief, { phone: tph(), name: 'Karim', email: 'karim@closer.dz', password: PW, roles: ['agent_manager'], job: 'superviseur' });
  const { attachProfile } = await import('../platform');
  await attachProfile(t, (await loadShop(t, { id: A }))!.schema, Number((await adb.query(`SELECT id FROM profiles WHERE email = 'karim@closer.dz'`))[0].id));
  const karim = await as(t, A, 'karim@closer.dz', PW);
  await assert.rejects(call('agency.jobs.turn', karim, { job: 'suivi', on: false }));

  // roles changed without a job: the person reads as the job of the new role
  await call('users.update', chief, { id: sav.id, roles: ['suivi'] });
  assert.equal(((await call('agency.jobs.get', chief, {})) as any).people[String(sav.id)], 'suivi');
});

test('jobs belong to agencies only', async () => {
  const { t, stores } = await setup();
  const seller = await as(t, stores[0], 'seller-jobs-0@example.dz', PW);
  await assert.rejects(call('agency.jobs.get', seller, {}));
  await assert.rejects(call('users.create', seller, { phone: tph(), name: 'Ali', email: 'ali@boutique.dz', password: PW, roles: ['confirmation'], job: 'confirmation' }), /agence/);
});

// the independent review (9 Dec 2026): every other path keeps the rules
test('review: no back door around a Client manager’s one client or a job turned off', async () => {
  const { t, A, chief, stores, adb } = await setup();
  const cm: any = await call('users.create', chief, { phone: tph(), name: 'Sofiane', email: 'sofiane@closer.dz', password: PW, roles: ['agent_manager'], job: 'client_manager', sellers: [{ store: stores[0], products: null }] });
  // Vendeurs › « Qui travaille pour ce vendeur »: taking his client away (0) or adding a second (2) is refused, nothing written
  const links = (await t.platform.query('SELECT id, store_id FROM platform.agency_links WHERE agency_id = $1 ORDER BY id', [A])).map((r: any) => ({ id: Number(r.id), store: Number(r.store_id) }));
  const sellersOf = async () => (await adb.query('SELECT agency_sellers FROM profiles WHERE id = $1', [cm.id]))[0].agency_sellers;
  const before = JSON.stringify(await sellersOf());
  await assert.rejects(call('agency.setAgents', chief, { id: links[0].id, people: [] }), /Sofiane est Client manager/);
  await assert.rejects(call('agency.setAgents', chief, { id: links[1].id, people: [cm.id] }), /Sofiane est Client manager/);
  assert.equal(JSON.stringify(await sellersOf()), before);

  // a job turned off: roles sent without a job do not bring it back, nor does opening a closed holder again
  const sav: any = await call('users.create', chief, { phone: tph(), name: 'Hichem', email: 'hichem2@closer.dz', password: PW, roles: ['sav'], job: 'sav' });
  await call('users.update', chief, { id: sav.id, active: false });
  await call('agency.jobs.turn', chief, { job: 'sav', on: false });
  await assert.rejects(call('users.create', chief, { phone: tph(), name: 'Lina', email: 'lina2@closer.dz', password: PW, roles: ['sav'] }), /désactivé/);
  await assert.rejects(call('users.update', chief, { id: sav.id, active: true }), /désactivé/);
  // given another job, he opens again
  await call('users.update', chief, { id: sav.id, active: true, job: 'reclamation' });

  // a holder of a job turned off since still saves his form (the same job is sent back)
  const rec: any = await call('users.create', chief, { phone: tph(), name: 'Sara', email: 'sara2@closer.dz', password: PW, roles: ['sav'], job: 'reclamation' });
  await call('agency.jobs.turn', chief, { job: 'reclamation', on: true });
  const { attachProfile } = await import('../platform');
  const schema = (await loadShop(t, { id: A }))!.schema;
  // nobody may turn off a job two people hold; the holders still save
  await assert.rejects(call('agency.jobs.turn', chief, { job: 'reclamation', on: false }), /Hichem|Sara/);
  await call('users.update', chief, { id: rec.id, name: 'Sara B', job: 'reclamation' });

  // an agent reads no pyramid
  await attachProfile(t, schema, rec.id);
  const sara = await as(t, A, 'sara2@closer.dz', PW);
  await assert.rejects(call('agency.jobs.get', sara, {}));
});

// choice 5 (9 Dec 2026): each job sits under the job right above it, checked by the server when a chef is set
test('the pyramid: a job sits only under the jobs above it', async () => {
  const { chief, stores } = await setup();
  const mk = (name: string, job: string, extra: object = {}) => call('users.create', chief, { phone: tph(), name, email: `${name.toLowerCase()}@closer.dz`, password: PW, roles: ['confirmation'], job, ...extra }) as Promise<any>;
  const dir = await mk('Yacine', 'directeur');
  const cm = await mk('Sofiane', 'client_manager', { sellers: [{ store: stores[0], products: null }] });
  const sup = await mk('Riad', 'superviseur');
  const agent = await mk('Nora', 'confirmation');
  await call('teams.place', chief, { id: cm.id, boss: dir.id, people: null });
  await call('teams.place', chief, { id: sup.id, boss: cm.id, people: null });
  await call('teams.place', chief, { id: agent.id, boss: sup.id, people: null });
  await assert.rejects(call('teams.place', chief, { id: agent.id, boss: dir.id, people: null }), /ne peut pas être sous/, 'an agent never right under the Directeur');
  await assert.rejects(call('teams.place', chief, { id: dir.id, boss: cm.id, people: null }), /ne peut pas être sous/, 'the Directeur under nobody');
  await assert.rejects(call('teams.place', chief, { id: sup.id, boss: null, people: [dir.id] }), /ne peut pas être sous/, 'nobody above his job under him');
});

test('one Directeur per agency', async () => {
  const { chief } = await setup();
  const mk = (name: string, job: string) => call('users.create', chief, { phone: tph(), name, email: `${name.toLowerCase()}@closer.dz`, password: PW, roles: ['confirmation'], job }) as Promise<any>;
  const dir = await mk('Yacine', 'directeur');
  await assert.rejects(mk('Karim', 'directeur'), /déjà un Directeur \(Yacine\)/);
  const other = await mk('Karim', 'superviseur');
  await assert.rejects(call('users.update', chief, { id: other.id, job: 'directeur' }), /un seul Directeur/);
  // the Directeur himself still saves; once he is another job, someone else may be Directeur
  await call('users.update', chief, { id: dir.id, name: 'Yacine B', job: 'directeur' });
  await call('users.update', chief, { id: dir.id, job: 'superviseur' });
  await call('users.update', chief, { id: other.id, job: 'directeur' });
});
