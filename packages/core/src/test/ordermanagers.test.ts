// « Agent manager » (the owner, 9 Dec 2026, design 1), then two boxes (10 Dec 2026: « we have two affectations, to the
// agent manager and to the agent: when we assign to the agent manager we do not assign him as agent confirmation »):
// « Assigner un manager » puts the order in the manager's box, never his agent box; the manager gives it to his agent.
// His three rules: 1. a new manager keeps the order's agent when he is in his team, else it waits « à donner »;
// 2. an agent given an order straight away brings his chef into the box; 3. orders a manager held as their agent move
// into his box. The same in Suivi.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, seedBase, shopCtx, shopStatus, Tenancy } from '../index';
import { confirmSignup, loadShop, startSignup } from '../platform';
import { getSetting, setSetting } from '../settings';
import { runArea } from '../modules/assign';
import { managerTeam } from '../modules/ordermanagers';
import { DEFAULT_CALL_SETTINGS } from '@pilotix/shared';

const PW = 'Agent-Password-1';
let phoneN = 700;
const tph = () => `078${String(++phoneN).padStart(7, '0')}`;

async function as(t: Tenancy, shopId: number, email: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

async function store(tag: string) {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const mail: any = await startSignup(t, { name: 'Boss', email: `boss@${tag}.dz`, phone: tph(), password: PW, storeName: `Store ${tag}`, language: 'fr', terms: true }, null);
  const shopId = ((await confirmSignup(t, mail.token)) as any).shop.id as number;
  const boss = await as(t, shopId, `boss@${tag}.dz`);
  const db = boss.db;
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Lampe', 'LAMPE', 5000) RETURNING id`))[0].id);
  const person = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', boss, { name, email, phone: tph(), password: PW, roles })) as any).id);
  let n = 0;
  const order = async () => Number(((await call('orders.create', boss, { customerName: `C${++n}`, phone: `0664${String(n).padStart(6, '0')}`, wilayaId: 16, commune: 'Kouba', address: 'Rue', items: [{ productId: pid, variantId: null, qty: 1 }] })) as any).id);
  return { t, shopId, boss, db, person, order };
}

const boxOf = async (db: Ctx['db'], id: number, area: 'conf' | 'follow' = 'conf') => {
  const r = (await db.query(area === 'conf' ? 'SELECT agent_id AS a, conf_manager_id AS m FROM orders WHERE id = $1' : 'SELECT follow_agent_id AS a, follow_manager_id AS m FROM orders WHERE id = $1', [id]))[0];
  return { agent: r.a == null ? null : Number(r.a), manager: r.m == null ? null : Number(r.m) };
};

test('two boxes: « Assigner un manager » never makes him the agent; he gives it to his agent; rules 1 and 2', async () => {
  const { t, shopId, boss, db, person, order } = await store('mgr');
  const M = await person('Moh', 'm@mgr.dz', ['agent_manager']);
  const K = await person('Kamel', 'k@mgr.dz', ['agent_manager']);
  const S = await person('Samira', 's@mgr.dz', ['confirmation']);
  const N = await person('Nadia', 'n@mgr.dz', ['confirmation']);
  const X = await person('Xavier', 'x@mgr.dz', ['confirmation']); // in no team
  await call('teams.place', boss, { id: M, boss: null, people: [S, N] });
  await call('teams.place', boss, { id: K, boss: M, people: [] });
  const [a, b, c] = [await order(), await order(), await order()];
  await db.query(`UPDATE orders SET agent_id = NULL WHERE id = ANY($1)`, [[a, b, c]]);

  // « Assigner un manager »: the admin sees every chef; Moh sees the chef under him only
  assert.deepEqual(((await call('confirmation.meta', boss, {})) as any).managers.map((p: any) => p.id).sort(), [M, K].sort());
  const moh = await as(t, shopId, 'm@mgr.dz');
  assert.deepEqual(((await call('confirmation.meta', moh, {})) as any).managers.map((p: any) => p.id), [K]);

  // the admin gives a and b to Moh: into his box, never as their agent
  await call('orders.assignManager', boss, { ids: [a, b], managerId: M });
  assert.deepEqual(await boxOf(db, a), { agent: null, manager: M });
  assert.deepEqual(await boxOf(db, b), { agent: null, manager: M });
  // Moh sees them, « à donner », and gives b to Samira, one of his agents: Moh stays in its box
  const his = new Map<number, any>(((await call('confirmation.list', moh, { sub: 'nouvelles', page: 1, pageSize: 50 })) as any).rows.map((r: any) => [r.id, r]));
  assert.ok(his.has(a) && his.has(b), 'his box’s orders are in his list');
  assert.equal(his.get(a).managerName, 'Moh');
  assert.equal(his.get(a).agentId, null);
  await call('orders.assignAgent', moh, { ids: [b], agentId: S });
  assert.deepEqual(await boxOf(db, b), { agent: S, manager: M });
  // never to someone outside his team
  await assert.rejects(call('orders.assignAgent', moh, { ids: [a], agentId: X }), /équipe/);

  // rule 2: the admin gives c straight to Xavier (no chef): nobody in its box
  await call('orders.assignAgent', boss, { ids: [c], agentId: X });
  assert.deepEqual(await boxOf(db, c), { agent: X, manager: null });

  // the rows say who; the « Agent manager » filter keeps Moh's box and team, never Xavier's
  const rows = new Map<number, any>(((await call('confirmation.list', boss, { sub: 'nouvelles', page: 1, pageSize: 50 })) as any).rows.map((r: any) => [r.id, r]));
  assert.equal(rows.get(b).managerName, 'Moh');
  assert.equal(rows.get(b).agentName, 'Samira');
  assert.equal(rows.get(c).managerName, null);
  const kept = ((await call('confirmation.list', boss, { sub: 'nouvelles', page: 1, pageSize: 50, managerId: M })) as any).rows.map((r: any) => r.id);
  assert.ok(kept.includes(a) && kept.includes(b) && !kept.includes(c), JSON.stringify(kept));

  // rule 1: b to Kamel (Samira is not his): it waits « à donner » in Kamel's box; Moh gives a to Nadia — then the
  // admin gives a to Moh's box again: Nadia stays (she is his)
  await call('orders.assignManager', boss, { ids: [b], managerId: K });
  assert.deepEqual(await boxOf(db, b), { agent: null, manager: K });
  await call('orders.assignAgent', moh, { ids: [a], agentId: N });
  await call('orders.assignManager', boss, { ids: [a], managerId: M });
  assert.deepEqual(await boxOf(db, a), { agent: N, manager: M });
  // the ✕ on the manager empties his box, the agent stays
  await call('orders.assignManager', boss, { ids: [a], managerId: null });
  assert.deepEqual(await boxOf(db, a), { agent: N, manager: null });
  // rule 2 straight away: the admin gives a to Samira: her chef Moh comes into its box
  await call('orders.assignAgent', boss, { ids: [a], agentId: S });
  assert.deepEqual(await boxOf(db, a), { agent: S, manager: M });
  // only a chef is a manager
  await assert.rejects(call('orders.assignManager', boss, { ids: [c], managerId: X }), /agent manager/);
});

test('a manager’s own split gives his box; rule 3 moves what a manager held as its agent', async () => {
  const { t, shopId, boss, db, person, order } = await store('split');
  const M = await person('Moh', 'm@split.dz', ['agent_manager']);
  const S = await person('Samira', 's@split.dz', ['confirmation']);
  await call('teams.place', boss, { id: M, boss: null, people: [S] });
  await db.query(`UPDATE profiles SET last_seen_at = now(), presence = 'online' WHERE id = ANY($1)`, [[M, S]]);
  const moh = await as(t, shopId, 'm@split.dz');

  // rule 3: an order Moh held as its agent (the old way) moves into his box at the next run
  const old = await order();
  await db.query(`UPDATE orders SET agent_id = $2 WHERE id = $1`, [old, M]);
  await call('assign.chef.set', moh, { mode: 'manual', out: [] });
  await runArea(boss, 'conf');
  assert.deepEqual(await boxOf(db, old), { agent: null, manager: M });

  // Moh on Tour de rôle: what the admin puts in his box goes to Samira at once, Moh stays in its box
  await call('assign.chef.set', moh, { mode: 'turn', out: [] });
  const o1 = await order();
  await db.query(`UPDATE orders SET agent_id = NULL WHERE id = $1`, [o1]);
  await call('orders.assignManager', boss, { ids: [o1], managerId: M });
  assert.deepEqual(await boxOf(db, o1), { agent: S, manager: M });
  // and the older one waiting in his box goes too at the next run (the shop itself is on Manuel)
  await runArea(boss, 'conf');
  assert.deepEqual(await boxOf(db, old), { agent: S, manager: M });
});

test('Suivi: an alert goes to a chef first, into his box; the box is never its agent', async () => {
  const { t, shopId, boss, db, person, order } = await store('sv');
  const M = await person('Moh', 'm@sv.dz', ['agent_manager']);
  const S = await person('Sofia', 's@sv.dz', ['suivi']);
  const T = await person('Tarek', 't@sv.dz', ['suivi']); // in no team
  await call('teams.place', boss, { id: M, boss: null, people: [S] });
  await db.query(`UPDATE profiles SET last_seen_at = now(), presence = 'online' WHERE id = ANY($1)`, [[M, S, T]]);
  const alert = async () => {
    const id = await order();
    await db.query(`UPDATE orders SET agent_id = NULL, conf_status = 'confirmed', shipped_at = now(), follow_status = 'alert', follow_agent_id = NULL WHERE id = $1`, [id]);
    return id;
  };
  const ids = [await alert(), await alert()];
  // the administrator turns « chefs first » on for Suivi (his own way stays Manuel); Moh's split: Tour de rôle
  const cfg: any = await getSetting(db, 'autoAssign');
  await setSetting(db, 'autoAssign', { ...cfg, follow: { ...cfg.follow, mode: 'manual', chefs: true, when: 'alert', sameClient: false } });
  const moh = await as(t, shopId, 'm@sv.dz');
  await call('assign.chef.set', moh, { mode: 'turn', out: [] });
  await runArea(boss, 'follow');
  for (const id of ids) assert.deepEqual(await boxOf(db, id, 'follow'), { agent: S, manager: M });

  // Moh on Manuel: the next alert waits in his box — he is not its suivi agent
  await call('assign.chef.set', moh, { mode: 'manual', out: [] });
  const z = await alert();
  await runArea(boss, 'follow');
  assert.deepEqual(await boxOf(db, z, 'follow'), { agent: null, manager: M });
  // « Assigner un manager » in Suivi, then Moh gives it to Sofia; rule 2 for Tarek (no chef)
  const w = await alert();
  await call('suivi.assignManager', boss, { ids: [w], managerId: M });
  assert.deepEqual(await boxOf(db, w, 'follow'), { agent: null, manager: M });
  await call('suivi.assign', moh, { ids: [w], agentId: S });
  assert.deepEqual(await boxOf(db, w, 'follow'), { agent: S, manager: M });
  await call('suivi.assign', boss, { ids: [z], agentId: T });
  assert.deepEqual(await boxOf(db, z, 'follow'), { agent: T, manager: null });
  // « Agent manager » in Suivi: Moh's team
  assert.deepEqual((await managerTeam(boss, M)).sort(), [M, S].sort());

  // Moh (no Suivi role) sees an alert in his Suivi box even when someone outside his team confirmed it
  const C = await person('Chahra', 'c@sv.dz', ['confirmation']); // in no team
  const v = await alert();
  await db.query(`UPDATE orders SET agent_id = $2 WHERE id = $1`, [v, C]);
  const seen = async () => ((await call('suivi.list', moh, { tab: 'alertes', pageSize: 500 })) as any).rows.map((r: any) => r.id);
  assert.ok(!(await seen()).includes(v), 'not his before');
  await call('suivi.assignManager', boss, { ids: [v], managerId: M });
  assert.ok((await seen()).includes(v), 'in his Suivi box: in his list');
});

test('the shop’s own split leaves the box empty; a box’s order turns inside its manager’s team only', async () => {
  const { boss, db, person, order } = await store('rot');
  const M = await person('Moh', 'm@rot.dz', ['agent_manager']);
  const S = await person('Samira', 's@rot.dz', ['confirmation']);
  const N = await person('Nadia', 'n@rot.dz', ['confirmation']);
  const X = await person('Xavier', 'x@rot.dz', ['confirmation']); // in no team
  await call('teams.place', boss, { id: M, boss: null, people: [S, N] });
  const online = (who: number[]) => db.query(`UPDATE profiles SET last_seen_at = now(), presence = 'online' WHERE id = ANY($1)`, [who]);
  // the agent's time counts in the call hours: all day here
  await setSetting(db, 'calls', { ...DEFAULT_CALL_SETTINGS, slots: [{ key: 'all', from: 0, to: 24 }] });
  // the shop's own way (by load), no chefs first; rotation after 30 minutes without a call
  const cfg: any = await getSetting(db, 'autoAssign');
  await setSetting(db, 'autoAssign', { ...cfg, conf: { ...cfg.conf, mode: 'load', max: 0, chefs: false, sameClient: false, rotation: { on: true, statuses: ['new', 'no_answer', 'busy'], minutes: 30, noCall: true, toLeadAfter: 0, setStatus: '', target: null } } });

  // the shop's split gives an order to Samira: nobody in its box (the column still reads her chef from the tree)
  await online([S]);
  const a = await order();
  await db.query(`UPDATE orders SET agent_id = NULL, conf_manager_id = NULL WHERE id = $1`, [a]);
  await runArea(boss, 'conf');
  assert.deepEqual(await boxOf(db, a), { agent: S, manager: null });
  const row = ((await call('confirmation.list', boss, { sub: 'nouvelles', page: 1, pageSize: 50 })) as any).rows.find((r: any) => r.id === a);
  assert.equal(row.managerName, 'Moh');

  // an order in Moh's box that Samira did not call in time: to Nadia (his team), never to Xavier — even with Nadia busier
  await online([S, N, X]);
  for (let i = 0; i < 2; i++) {
    const busy = await order();
    await db.query(`UPDATE orders SET agent_id = $2, assigned_at = now() WHERE id = $1`, [busy, N]);
  }
  const b = await order();
  await db.query(`UPDATE orders SET agent_id = $2, conf_manager_id = $3, assigned_at = now() - interval '31 minutes' WHERE id = $1`, [b, S, M]);
  await db.query(`UPDATE orders SET assigned_at = now() WHERE id = $1`, [a]);
  await runArea(boss, 'conf');
  assert.deepEqual(await boxOf(db, b), { agent: N, manager: M });
  // Nadia late too: nobody else in his team, it stays with her (never Xavier)
  await db.query(`UPDATE orders SET assigned_at = now() - interval '31 minutes' WHERE id = $1`, [b]);
  await runArea(boss, 'conf');
  assert.deepEqual(await boxOf(db, b), { agent: N, manager: M });

  // a box whose manager leads nobody (Xavier is no chef): the order goes the usual way, its box emptied
  const c = await order();
  await db.query(`UPDATE orders SET agent_id = NULL, conf_manager_id = $2 WHERE id = $1`, [c, X]);
  await runArea(boss, 'conf');
  const got = await boxOf(db, c);
  assert.equal(got.manager, null);
  assert.ok(got.agent !== null, 'given by the shop’s split');
});
