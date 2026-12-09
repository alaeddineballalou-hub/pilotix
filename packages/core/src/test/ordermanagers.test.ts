// « Agent manager » (the owner, 9 Dec 2026, design 1: « we affect the order to the agent manager and he affects it to
// his agent de confirmation, and the same for alerts »): each order of Confirmation's and Suivi's lists carries its
// manager — the chef d'équipe holding it (« à donner »), or its agent's chef — and « Assigner un manager » lists the
// chefs (a chef: the chefs under him). The admin gives an order to a chef, the chef gives it to his agent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, seedBase, shopCtx, shopStatus, Tenancy } from '../index';
import { confirmSignup, loadShop, startSignup } from '../platform';
import { getSetting, setSetting } from '../settings';
import { runArea } from '../modules/assign';
import { managerTeam, withFollowManagers } from '../modules/ordermanagers';

const PW = 'Agent-Password-1';
let phoneN = 700;
const tph = () => `078${String(++phoneN).padStart(7, '0')}`;

async function as(t: Tenancy, shopId: number, email: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

test('agent manager: the admin gives to a chef, the chef to his agent; each row says who', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const mail: any = await startSignup(t, { name: 'Boss', email: 'boss@mgr.dz', phone: tph(), password: PW, storeName: 'Store Managers', language: 'fr', terms: true }, null);
  const shopId = ((await confirmSignup(t, mail.token)) as any).shop.id as number;
  const boss = await as(t, shopId, 'boss@mgr.dz');
  const db = boss.db;
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Lampe', 'LAMPE', 5000) RETURNING id`))[0].id);
  const person = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', boss, { name, email, phone: tph(), password: PW, roles })) as any).id);
  const M = await person('Moh', 'm@mgr.dz', ['agent_manager']);
  const K = await person('Kamel', 'k@mgr.dz', ['agent_manager']);
  const S = await person('Samira', 's@mgr.dz', ['confirmation']);
  const N = await person('Nadia', 'n@mgr.dz', ['confirmation']);
  const X = await person('Xavier', 'x@mgr.dz', ['confirmation']); // in no team
  await call('teams.place', boss, { id: M, boss: null, people: [S, N] });
  await call('teams.place', boss, { id: K, boss: M, people: [] });

  let n = 0;
  const order = async () => Number(((await call('orders.create', boss, { customerName: `C${++n}`, phone: `0664${String(n).padStart(6, '0')}`, wilayaId: 16, commune: 'Kouba', address: 'Rue', items: [{ productId: pid, variantId: null, qty: 1 }] })) as any).id);
  const [a, b, c] = [await order(), await order(), await order()];
  await db.query(`UPDATE orders SET agent_id = NULL WHERE id = ANY($1)`, [[a, b, c]]);

  // « Assigner un manager »: the admin sees every chef; Moh sees the chef under him only (never himself)
  const meta: any = await call('confirmation.meta', boss, {});
  assert.deepEqual(meta.managers.map((p: any) => p.id).sort(), [M, K].sort());
  const moh = await as(t, shopId, 'm@mgr.dz');
  const mine: any = await call('confirmation.meta', moh, {});
  assert.deepEqual(mine.managers.map((p: any) => p.id), [K]);

  // the admin gives a and b to Moh (the manager), c to Xavier (no chef)
  await call('orders.assignAgent', boss, { ids: [a, b], agentId: M });
  await call('orders.assignAgent', boss, { ids: [c], agentId: X });
  // Moh gives b to Samira, one of his agents
  await call('orders.assignAgent', moh, { ids: [b], agentId: S });

  const rows = new Map<number, any>(((await call('confirmation.list', boss, { sub: 'nouvelles', page: 1, pageSize: 50 })) as any).rows.map((r: any) => [r.id, r]));
  // a: with Moh, not given yet; b: Samira, whose manager is Moh; c: Xavier, no manager
  assert.equal(rows.get(a).managerName, 'Moh');
  assert.equal(rows.get(a).agentIsManager, true);
  assert.equal(rows.get(b).managerName, 'Moh');
  assert.equal(rows.get(b).agentIsManager, false);
  assert.equal(rows.get(b).agentName, 'Samira');
  assert.equal(rows.get(c).managerName, null);
  assert.equal(rows.get(c).agentIsManager, false);

  // Moh's own list shows his orders with himself as their manager
  const his = new Map<number, any>(((await call('confirmation.list', moh, { sub: 'nouvelles', page: 1, pageSize: 50 })) as any).rows.map((r: any) => [r.id, r]));
  assert.ok(his.has(a) && his.has(b) && !his.has(c), 'Moh sees his team’s orders only');
  assert.equal(his.get(a).managerName, 'Moh');
  // and he never gives one to someone outside his team
  await assert.rejects(call('orders.assignAgent', moh, { ids: [a], agentId: X }), /équipe/);

  // « Agent manager » filter: Moh's orders and his team's, never Xavier's
  const kept = ((await call('confirmation.list', boss, { sub: 'nouvelles', page: 1, pageSize: 50, managerId: M })) as any).rows.map((r: any) => r.id);
  assert.ok(kept.includes(a) && kept.includes(b), 'held by Moh, or by Samira under him');
  assert.ok(!kept.includes(c), 'Xavier is in nobody’s team');
});

test('Suivi: an alert goes to a chef first too (his split gives it to his suivi agent); its row says who', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const mail: any = await startSignup(t, { name: 'Boss', email: 'boss@sv.dz', phone: tph(), password: PW, storeName: 'Store Suivi', language: 'fr', terms: true }, null);
  const shopId = ((await confirmSignup(t, mail.token)) as any).shop.id as number;
  const boss = await as(t, shopId, 'boss@sv.dz');
  const db = boss.db;
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Lampe', 'LAMPE', 5000) RETURNING id`))[0].id);
  const person = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', boss, { name, email, phone: tph(), password: PW, roles })) as any).id);
  const M = await person('Moh', 'm@sv.dz', ['agent_manager']);
  const S = await person('Sofia', 's@sv.dz', ['suivi']);
  const T = await person('Tarek', 't@sv.dz', ['suivi']); // in no team
  await call('teams.place', boss, { id: M, boss: null, people: [S] });
  await db.query(`UPDATE profiles SET last_seen_at = now(), presence = 'online' WHERE id = ANY($1)`, [[M, S, T]]);

  let n = 0;
  const order = async () => Number(((await call('orders.create', boss, { customerName: `C${++n}`, phone: `0665${String(n).padStart(6, '0')}`, wilayaId: 16, commune: 'Kouba', address: 'Rue', items: [{ productId: pid, variantId: null, qty: 1 }] })) as any).id);
  const ids = [await order(), await order()];
  await db.query(`UPDATE orders SET agent_id = NULL, conf_status = 'confirmed', shipped_at = now(), follow_status = 'alert', follow_agent_id = NULL WHERE id = ANY($1)`, [ids]);

  // the administrator turns « chefs first » on for Suivi (his own way stays Manuel); Moh's split: Tour de rôle
  const cfg: any = await getSetting(db, 'autoAssign');
  await setSetting(db, 'autoAssign', { ...cfg, follow: { ...cfg.follow, mode: 'manual', chefs: true, when: 'alert', sameClient: false } });
  const moh = await as(t, shopId, 'm@sv.dz');
  await call('assign.chef.set', moh, { mode: 'turn', out: [] });
  await runArea(boss, 'follow');
  const got = (await db.query(`SELECT follow_agent_id FROM orders WHERE id = ANY($1) ORDER BY id`, [ids])).map((r: any) => Number(r.follow_agent_id));
  assert.deepEqual(got, [S, S], 'Moh’s only suivi agent gets them, never Tarek');

  // Moh on Manuel: the next alert stays with him (« à donner »)
  await call('assign.chef.set', moh, { mode: 'manual', out: [] });
  const z = await order();
  await db.query(`UPDATE orders SET agent_id = NULL, conf_status = 'confirmed', shipped_at = now(), follow_status = 'alert', follow_agent_id = NULL WHERE id = $1`, [z]);
  await runArea(boss, 'follow');
  assert.equal(Number((await db.query('SELECT follow_agent_id FROM orders WHERE id = $1', [z]))[0].follow_agent_id), M);

  // the rows: Sofia's alerts show Moh as their manager; Moh's own shows him, « à donner »
  const rows = await withFollowManagers(boss, (await db.query('SELECT id, follow_agent_id, follow_agency_id FROM orders WHERE id = ANY($1) ORDER BY id', [[...ids, z]])).map((r: any) => ({ id: Number(r.id), followAgentId: Number(r.follow_agent_id), followAgencyId: null })));
  assert.deepEqual(rows.map((r) => [r.followManagerName, r.followAgentIsManager]), [['Moh', false], ['Moh', false], ['Moh', true]]);
  // « Agent manager » in Suivi: Moh's team only
  assert.deepEqual((await managerTeam(boss, M)).sort(), [M, S].sort());
});
