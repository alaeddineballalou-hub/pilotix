// Team levels (the owner, 8 Dec 2026, choice 1 « Dans la fiche »): a Manager is a chef d'équipe with chefs under him.
// He sees everyone under him down the tree; a chef sees only his own people; one boss each; never a loop; a chef with
// « Peut créer des comptes » places only people of his own tree.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, seedBase, shopCtx, shopStatus, Tenancy } from '../index';
import { confirmSignup, loadShop, startSignup } from '../platform';
import { deepTeams, place, underOf } from '../modules/teamtree';

const PW = 'Agent-Password-1';
let phoneN = 0;
const tph = () => `078${String(++phoneN).padStart(7, '0')}`;

async function as(t: Tenancy, shopId: number, email: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

test('the tree: down every level, one boss, no loop', () => {
  const names = new Map([[1, 'Karim'], [2, 'Lina'], [3, 'Samira'], [4, 'Omar'], [5, 'Nadia']]);
  let T = place([], 2, 1, [3], names); // Lina under Karim, Samira under Lina
  T = place(T, 4, 1, [5], names); // Omar under Karim, Nadia under Omar
  assert.deepEqual(underOf(T, 1).sort(), [2, 3, 4, 5]);
  assert.deepEqual(underOf(T, 2), [3]);
  assert.deepEqual(deepTeams(T).find((t) => t.managerId === 1)!.agentIds.sort(), [2, 3, 4, 5]);
  // one boss: Samira moved to Omar leaves Lina
  T = place(T, 3, 4, null, names);
  assert.deepEqual(underOf(T, 2), []);
  assert.deepEqual(underOf(T, 4).sort(), [3, 5]);
  // never a loop: Karim cannot go under Omar, who is under him
  assert.throws(() => place(T, 1, 4, null, names), /déjà sous/);
  assert.throws(() => place(T, 1, 1, null, names), /propre chef/);
  // a loop already in the data never hangs
  assert.deepEqual(underOf([{ id: 'a', name: 'a', managerId: 1, agentIds: [2] }, { id: 'b', name: 'b', managerId: 2, agentIds: [1] }], 1), [2]);
});

test('a manager sees his chefs’ agents; a chef only his own; a chef places only his tree', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const mail: any = await startSignup(t, { name: 'Boss', email: 'boss@tree.dz', phone: tph(), password: PW, storeName: 'Store Tree', language: 'fr', terms: true }, null);
  const shopId = ((await confirmSignup(t, mail.token)) as any).shop.id as number;
  const boss = await as(t, shopId, 'boss@tree.dz');
  const pid = Number((await boss.db.query(`INSERT INTO products (name, sku, price) VALUES ('Lampe', 'LAMPE', 5000) RETURNING id`))[0].id);
  const person = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', boss, { name, email, phone: tph(), password: PW, roles })) as any).id);
  const K = await person('Karim', 'k@tree.dz', ['agent_manager']);
  const L = await person('Lina', 'l@tree.dz', ['agent_manager']);
  const O = await person('Omar', 'o@tree.dz', ['agent_manager']);
  const S = await person('Samira', 's@tree.dz', ['confirmation']);
  const N = await person('Nadia', 'n@tree.dz', ['confirmation']);
  let n = 0;
  const order = async (agentId: number | null) => {
    const o: any = await call('orders.create', boss, { customerName: `C${++n}`, phone: `0663${String(n).padStart(6, '0')}`, wilayaId: 16, commune: 'Kouba', address: 'Rue', items: [{ productId: pid, variantId: null, qty: 1 }] });
    await boss.db.query('UPDATE orders SET agent_id = $1 WHERE id = $2', [agentId, o.id]);
    return Number(o.id);
  };
  const oS = await order(S);
  const oN = await order(N);
  const oFree = await order(null);

  // the owner builds it in « Modifier »: Lina under Karim with Samira; Omar alone with Nadia
  await call('teams.place', boss, { id: L, boss: K, people: [S] });
  await call('teams.place', boss, { id: O, boss: null, people: [N] });
  const of: any = await call('teams.of', boss, { id: K });
  assert.deepEqual(of.people, [L]);
  assert.deepEqual([...of.under].sort((a: number, b: number) => a - b), [L, S].sort((a, b) => a - b));
  // only a chef has people under him; a boss must be a chef
  await assert.rejects(call('teams.place', boss, { id: S, boss: null, people: [N] }), /chef/);
  await assert.rejects(call('teams.place', boss, { id: N, boss: S, people: null }), /chef/);

  const ids = async (c: Ctx) => ((await call('orders.list', c, {})) as any).rows.map((r: any) => Number(r.id)).sort((a: number, b: number) => a - b);
  const kc = await as(t, shopId, 'k@tree.dz');
  const lc = await as(t, shopId, 'l@tree.dz');
  const oc = await as(t, shopId, 'o@tree.dz');
  // Karim (Manager): Samira's order, two levels down; never Omar's team
  assert.deepEqual(await ids(kc), [oS]);
  assert.deepEqual(await ids(lc), [oS]);
  assert.deepEqual(await ids(oc), [oN]);
  // Confirmation: the free order too, to give it out
  const conf = async (c: Ctx) => ((await call('confirmation.list', c, { sub: 'nouvelles' })) as any).rows.map((r: any) => Number(r.id)).sort((a: number, b: number) => a - b);
  assert.deepEqual(await conf(kc), [oS, oFree].sort((a, b) => a - b));

  // a chef given « Peut créer des comptes » places only his own people
  await boss.db.query('UPDATE profiles SET can_manage_users = true WHERE id = $1', [L]);
  const lc2 = await as(t, shopId, 'l@tree.dz');
  await assert.rejects(call('teams.place', lc2, { id: N, boss: L, people: null }), /autre équipe|votre équipe/);
  await assert.rejects(call('teams.place', lc2, { id: L, boss: null, people: null }), /votre équipe/);
});
