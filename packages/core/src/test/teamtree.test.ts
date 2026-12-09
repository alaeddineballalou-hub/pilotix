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
  // Confirmation: never the free order — the administrator gives it to a chef first (the owner, 8 Dec 2026)
  const conf = async (c: Ctx) => ((await call('confirmation.list', c, { sub: 'nouvelles' })) as any).rows.map((r: any) => Number(r.id)).sort((a: number, b: number) => a - b);
  assert.deepEqual(await conf(kc), [oS]);
  // « Assigner un agent » lists only his tree; the owner's lists everyone
  const listed = async (c: Ctx) => ((await call('confirmation.meta', c, {})) as any).agents.map((a: any) => a.id).sort((a: number, b: number) => a - b);
  assert.deepEqual(await listed(kc), [K, L, S].sort((a, b) => a - b));
  assert.ok((await listed(boss)).includes(N));
  // a chef gives only inside his tree: Karim cannot take the free one nor give to Omar's Nadia
  await assert.rejects(call('orders.assignAgent', kc, { ids: [oFree], agentId: S }), /pas à votre équipe/);
  await assert.rejects(call('orders.assignAgent', kc, { ids: [oS], agentId: N }), /votre équipe/);
  // the administrator gives the free one to Karim: he sees it and gives it two levels down
  await call('orders.assignAgent', boss, { ids: [oFree], agentId: K });
  await boss.db.query('UPDATE orders SET locked_by = NULL, locked_until = NULL');
  assert.deepEqual(await conf(kc), [oS, oFree].sort((a, b) => a - b));
  await call('orders.assignAgent', kc, { ids: [oFree], agentId: S });
  assert.deepEqual(await conf(await as(t, shopId, 's@tree.dz')), [oS, oFree].sort((a, b) => a - b));

  // « Envoyer comme nouvelle » (the owner, 8 Dec 2026): Samira tried once; Karim moves it to Lina as new — « Nouvelle »,
  // tries back to 0, the old lines hidden from everyone but the owner
  const sc = await as(t, shopId, 's@tree.dz');
  await call('orders.setConf', sc, { ids: [oFree], status: 'no_answer' });
  const row = async () => (await boss.db.query('SELECT conf_status, attempts, agent_id FROM orders WHERE id = $1', [oFree]))[0];
  assert.equal((await row()).conf_status, 'no_answer');
  assert.equal(Number((await row()).attempts), 1);
  await assert.rejects(call('orders.assignAgent', sc, { ids: [oFree], agentId: S, asNew: true }), /chef d’équipe ou l’administrateur/);
  await assert.rejects(call('orders.assignAgent', oc, { ids: [oFree], agentId: N, asNew: true }), /votre équipe/);
  await call('orders.assignAgent', kc, { ids: [oFree], agentId: L, asNew: true });
  const r = await row();
  assert.deepEqual([r.conf_status, Number(r.attempts), Number(r.agent_id)], ['new', 0, L]);
  const kinds = async (c: Ctx) => ((await call('orders.events', c, { id: oFree })) as any[]).map((e: any) => `${e.kind}:${e.toValue ?? ''}`);
  assert.ok(!(await kinds(await as(t, shopId, 'l@tree.dz'))).includes('conf_status:no_answer'), 'Lina never sees the old call');
  assert.ok(!(await kinds(kc)).includes('conf_status:no_answer'), 'the chef neither');
  assert.ok((await kinds(boss)).includes('conf_status:no_answer'), 'the owner still sees it');
  // « À vérifier » keeps its fake check when sent as new
  const oChk = await order(S);
  await boss.db.query(`UPDATE orders SET conf_status = 'to_check', attempts = 1 WHERE id = $1`, [oChk]);
  await call('orders.assignAgent', kc, { ids: [oChk], agentId: L, asNew: true });
  assert.deepEqual(Object.values((await boss.db.query('SELECT conf_status, attempts::int AS a FROM orders WHERE id = $1', [oChk]))[0]), ['to_check', 0]);
  // someone is on it (on a call): the chef waits, only the owner takes it (the owner, 9 Dec 2026)
  await boss.db.query(`UPDATE orders SET locked_by = $2, locked_until = now() + interval '10 minutes' WHERE id = $1`, [oChk, L]);
  await assert.rejects(call('orders.assignAgent', kc, { ids: [oChk], agentId: S, asNew: true }), /Lina est sur/);
  await call('orders.assignAgent', boss, { ids: [oChk], agentId: S, asNew: true });
  // by its number, a chef never reaches another team's order in Confirmation: open, status, hold, edit (9 Dec 2026)
  await assert.rejects(call('orders.get', kc, { id: oN }), /pas à votre équipe/);
  await assert.rejects(call('orders.setConf', kc, { ids: [oN], status: 'busy' }), /pas à votre équipe/);
  await assert.rejects(call('confirmation.hold', kc, { id: oN }), /pas à votre équipe/);
  await assert.rejects(call('orders.update', kc, { id: oN, address: 'Ailleurs' }), /pas à votre équipe/);
  // Suivi is unchanged (locked): a chef without the suivi role still sees the alert of a free order on the road
  const oAlert = await order(null);
  await boss.db.query(`UPDATE orders SET conf_status = 'confirmed', shipped_at = now(), follow_status = 'alert' WHERE id = $1`, [oAlert]);
  const alertsOf = async (c: Ctx) => ((await call('suivi.list', c, { tab: 'alertes' })) as any).rows?.map((r: any) => Number(r.id)) ?? [];
  assert.ok((await alertsOf(kc)).includes(oAlert), 'Karim still sees the free alert in Suivi');
  assert.ok((await call('orders.get', kc, { id: oAlert })) as any, 'and opens it');

  // only an order still being confirmed starts again
  await boss.db.query(`UPDATE orders SET conf_status = 'confirmed' WHERE id = $1`, [oS]);
  await assert.rejects(call('orders.assignAgent', kc, { ids: [oS], agentId: L, asNew: true }), /plus en confirmation/);

  // a chef given « Peut créer des comptes » places only his own people
  await boss.db.query('UPDATE profiles SET can_manage_users = true WHERE id = $1', [L]);
  const lc2 = await as(t, shopId, 'l@tree.dz');
  await assert.rejects(call('teams.place', lc2, { id: N, boss: L, people: null }), /autre équipe|votre équipe/);
  await assert.rejects(call('teams.place', lc2, { id: L, boss: null, people: null }), /votre équipe/);
});
