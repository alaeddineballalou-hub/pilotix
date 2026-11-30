// The « Agent » filter of every list (Confirmation, Commandes, Terminé, Suivi, SAV) — the owner's rule, 30 Nov 2026,
// the same as the orders each one sees: the seller picks in his own people and his agency (one line, never its people),
// an agent manager in his team and himself, an agency's chiefs in the agency's people (« Tous les vendeurs » too), an
// agent has no « Agent » filter. And each pick filters the lists.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { DEMO_PARTNER_ACCOUNTS, DEMO_PASSWORD } from '@pilotix/shared';
import { call, Ctx, loadShops, login, migrate, pgliteTenancy, platformSettings, seedDemo, seedDemoPartners, shopCtx, shopStatus, Tenancy } from '../index';

let t: Tenancy;
let agencyId: number;
let agencySchema: string;

async function as(schema: string, email: string, extra: Partial<Ctx> = {}): Promise<Ctx> {
  const s = (await loadShops(t)).find((x) => x.schema === schema)!;
  const db = t.shop(schema);
  const st = shopStatus(s, Date.now(), (await platformSettings(t)).trial.graceDays);
  return { db, session: await login(db, email, DEMO_PASSWORD), now: () => Date.now(), emit: () => {}, t, shop: shopCtx(s, st), ...extra };
}
type Options = { agentFilter: { agents: { id: number; name: string }[]; agencies: { id: number; name: string; tasks: string[] }[] } | null };
const options = async (c: Ctx) => (await call('filters.options', c, {})) as Options;
const names = (o: Options) => o.agentFilter!.agents.map((a) => a.name).sort();

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedDemo(t.shop('public'), { orders: 400 });
  agencyId = (await seedDemoPartners(t)).agencyId;
  agencySchema = (await loadShops(t)).find((s) => s.id === agencyId)!.schema;
});

test('« Agent »: the seller his own people and his agency as one line, a manager his team and himself, an agent none', async () => {
  const db = t.shop('public');
  // the seller (and an administrator): the store's own people, never the agency's; the agency once
  for (const email of ['vendeur@demo.pilotix.dz', 'admin@demo.pilotix.dz']) {
    const o = await options(await as('public', email));
    const own = (await db.query(`SELECT name FROM profiles WHERE agency_id IS NULL AND roles && '{confirmation,agent_manager}'::text[]`)).map((r: any) => r.name);
    for (const n of own) assert.ok(names(o).includes(n), `${email}: ${n}`);
    const theirs = (await db.query('SELECT name FROM profiles WHERE agency_id = $1', [agencyId])).map((r: any) => r.name);
    assert.ok(theirs.length > 0);
    for (const n of theirs) assert.ok(!names(o).includes(n), `${email}: never the agency's ${n}`);
    assert.deepEqual(o.agentFilter!.agencies.map((a) => [a.id, a.name]), [[agencyId, DEMO_PARTNER_ACCOUNTS[0].shop]]);
    assert.ok(o.agentFilter!.agencies[0].tasks.includes('confirmation'));
  }
  // an agent manager: his team and himself, no agency
  const yacine = await as('public', 'yacine@demo.pilotix.dz');
  const teams = (await db.query(`SELECT value FROM settings WHERE key = 'teams'`))[0].value as { managerId: number; agentIds: number[] }[];
  const mine = teams.filter((x) => Number(x.managerId) === yacine.session.profile.id).flatMap((x) => x.agentIds.map(Number));
  assert.ok(mine.length > 0);
  const team = (await db.query('SELECT name FROM profiles WHERE id = ANY($1::bigint[])', [[yacine.session.profile.id, ...mine]])).map((r: any) => r.name).sort();
  const y = await options(yacine);
  assert.deepEqual(names(y), team);
  assert.ok(!names(y).includes('Imane'), 'another manager’s agent');
  assert.deepEqual(y.agentFilter!.agencies, []);
  // an agent: no « Agent » filter (her own orders only)
  assert.equal((await options(await as('public', 'samira@demo.pilotix.dz'))).agentFilter, null);
  assert.equal((await options(await as('public', 'nadia@demo.pilotix.dz'))).agentFilter, null);
});

test('« Agent »: an agency’s chief picks in its people (one seller, « Tous les vendeurs »), its agents in nobody', async () => {
  const [AG] = DEMO_PARTNER_ACCOUNTS;
  const chief = await as(agencySchema, AG.email);
  const people = (await t.shop(agencySchema).query(`SELECT id, name FROM profiles WHERE 'confirmation' = ANY(roles) ORDER BY name`)) as { id: number; name: string }[];
  assert.ok(people.length >= 2);
  for (const seller of ['all', (await loadShops(t)).find((s) => s.schema === 'public')!.id] as const) {
    const o = await options({ ...chief, seller });
    for (const p of people) assert.ok(names(o).includes(p.name), `${seller}: ${p.name}`);
    assert.ok(!names(o).includes('Samira'), `${seller}: never the seller's own agent`);
    assert.deepEqual(o.agentFilter!.agencies, []);
  }
  // « Tous les vendeurs »: each person once, by their id in the agency
  const all = await options({ ...chief, seller: 'all' });
  assert.deepEqual(all.agentFilter!.agents.filter((a) => people.some((p) => p.name === a.name)).map((a) => [a.name, a.id]).sort(), people.map((p) => [p.name, Number(p.id)]).sort());
  // an agency's agent: none
  const nora = await as(agencySchema, 'nora.agence@demo.pilotix.dz');
  assert.equal((await options({ ...nora, seller: 'all' })).agentFilter, null);
});

test('« Agent »: the agency’s line lists the orders given to it; a chief’s person over every seller her orders only', async () => {
  const seller = await as('public', 'vendeur@demo.pilotix.dz');
  // Confirmation and Commandes: the agency's line
  for (const [name, input] of [
    ['confirmation.list', { sub: 'nouvelles' }],
    ['orders.list', {}],
  ] as const) {
    const every: any = await call(name, seller, input);
    const given: any = await call(name, seller, { ...input, confAgencyId: agencyId });
    assert.ok(given.total > 0 && given.total < every.total, `${name}: ${given.total} of ${every.total}`);
    assert.ok(given.rows.every((r: any) => r.confAgencyId === agencyId), name);
  }
  // « Tous les vendeurs »: Nora picked by her id in the agency — in each seller's store, her own account's orders
  const [AG] = DEMO_PARTNER_ACCOUNTS;
  const chief = await as(agencySchema, AG.email);
  const noraKey = Number((await t.shop(agencySchema).query(`SELECT id FROM profiles WHERE email = 'nora.agence@demo.pilotix.dz'`))[0].id);
  const hers = new Map<number, number>();
  for (const s of (await loadShops(t)).filter((x) => x.kind === 'store')) {
    const r = (await t.shop(s.schema).query('SELECT id FROM profiles WHERE agency_id = $1 AND agency_profile_id = $2', [agencyId, noraKey]))[0];
    if (r) hers.set(s.id, Number(r.id));
  }
  assert.ok(hers.size > 0);
  const every: any = await call('orders.list', { ...chief, seller: 'all' }, { pageSize: 3000 });
  const picked: any = await call('orders.list', { ...chief, seller: 'all' }, { agentId: noraKey, pageSize: 3000 });
  assert.ok(picked.total > 0 && picked.total < every.total, `${picked.total} of ${every.total}`);
  assert.ok(picked.rows.every((r: any) => hers.get(r.seller.id) === r.agentId), 'only Nora’s orders, in each seller');
});
