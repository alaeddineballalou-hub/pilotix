// Affectation « chefs first » (the owner, 9 Dec 2026: « THE ORDER SHOULD BE ASSIGNED AUTO TO CHEF D EQUIPE … THEN CHEF
// D EQUIPE ASSIGN ORDER TO HIS TEAM SO WE GIVE HIM TO DO THE AFFECTATION AUTO AS WELL FOR HIS TEAM », then « 1 »: Tour de
// rôle between chefs). A new order goes to a top chef in turn (×2: two in a row); on his own Manuel he keeps it, on
// Tour de rôle / Moins chargé it goes to one of his people — never to someone of another team; a chef who can take
// nothing now is skipped.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, seedBase, shopCtx, shopStatus, Tenancy } from '../index';
import { confirmSignup, loadShop, startSignup } from '../platform';
import { getSetting, setSetting } from '../settings';
import { runArea } from '../modules/assign';

const PW = 'Agent-Password-1';
let phoneN = 500;
const tph = () => `078${String(++phoneN).padStart(7, '0')}`;

async function as(t: Tenancy, shopId: number, email: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

test('chefs first: in turn between chefs, then each chef’s own split, only inside his team', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const mail: any = await startSignup(t, { name: 'Boss', email: 'boss@chefs.dz', phone: tph(), password: PW, storeName: 'Store Chefs', language: 'fr', terms: true }, null);
  const shopId = ((await confirmSignup(t, mail.token)) as any).shop.id as number;
  const boss = await as(t, shopId, 'boss@chefs.dz');
  const db = boss.db;
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Lampe', 'LAMPE', 5000) RETURNING id`))[0].id);
  const person = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', boss, { name, email, phone: tph(), password: PW, roles })) as any).id);
  const R = await person('Rayan', 'r@chefs.dz', ['agent_manager']);
  const B = await person('Bilal', 'b@chefs.dz', ['agent_manager']);
  const S = await person('Samira', 's@chefs.dz', ['confirmation']);
  const N = await person('Nadia', 'n@chefs.dz', ['confirmation']);
  const L = await person('Lyes', 'l@chefs.dz', ['confirmation']);
  const X = await person('Xavier', 'x@chefs.dz', ['confirmation']); // in no team
  await call('teams.place', boss, { id: R, boss: null, people: [S, N] });
  await call('teams.place', boss, { id: B, boss: null, people: [L] });
  const online = (ids: number[]) => db.query(`UPDATE profiles SET last_seen_at = now(), presence = 'online' WHERE id = ANY($1)`, [ids]);
  await online([R, B, S, N, L, X]);

  // the administrator turns « chefs first » on (his own split stays on Manuel); Rayan ×2
  const cfg: any = await getSetting(db, 'autoAssign');
  await setSetting(db, 'autoAssign', { ...cfg, conf: { ...cfg.conf, mode: 'manual', chefs: true, speedFirst: false, sameClient: false }, agents: { [String(R)]: { weight: 2 } } });

  // Rayan's split: Moins chargé; Bilal's: Manuel (he keeps them)
  const rayan = await as(t, shopId, 'r@chefs.dz');
  const bilal = await as(t, shopId, 'b@chefs.dz');
  await call('assign.chef.set', rayan, { mode: 'load', out: [] });
  const mine: any = await call('assign.chef.get', rayan, {});
  assert.equal(mine.on, true);
  assert.equal(mine.mode, 'load');
  assert.deepEqual(mine.people.map((p: any) => p.id).sort(), [S, N].sort());
  // a chef never sets another chef's split
  await assert.rejects(call('assign.chef.set', bilal, { chefId: R, mode: 'manual', out: [] }), /administrateur/);

  let n = 0;
  const order = async () => Number(((await call('orders.create', boss, { customerName: `C${++n}`, phone: `0663${String(n).padStart(6, '0')}`, wilayaId: 16, commune: 'Kouba', address: 'Rue', items: [{ productId: pid, variantId: null, qty: 1 }] })) as any).id);
  const ids = [await order(), await order(), await order(), await order(), await order(), await order()];
  await db.query(`UPDATE orders SET agent_id = NULL WHERE id = ANY($1)`, [ids]);
  await runArea(boss, 'conf');
  const got = new Map<number, { a: number | null; m: number | null }>(
    (await db.query(`SELECT id, agent_id, conf_manager_id FROM orders WHERE id = ANY($1) ORDER BY id`, [ids])).map((r: any) => [
      Number(r.id),
      { a: r.agent_id == null ? null : Number(r.agent_id), m: r.conf_manager_id == null ? null : Number(r.conf_manager_id) },
    ]),
  );
  const to = ids.map((i) => got.get(i)!);
  // Rayan ×2 then Bilal, in turn: R R B R R B — Rayan's go to Samira / Nadia (fewest open), Bilal keeps his in his box:
  // never as their agent (the owner, 10 Dec 2026: « when we assign to the agent manager we do not assign him as agent »)
  const byTeam = to.map((x) => (x.a === S || x.a === N ? 'R' : x.a === null && x.m === B ? 'B' : `?${JSON.stringify(x)}`));
  assert.deepEqual(byTeam, ['R', 'R', 'B', 'R', 'R', 'B']);
  assert.ok(to.filter((x) => x.a !== null).every((x) => x.m === R), 'Rayan’s: Rayan in their manager box');
  const rs = to.filter((x) => x.a === S || x.a === N).map((x) => x.a);
  assert.equal(rs.filter((a) => a === S).length, 2, 'moins chargé: Samira and Nadia get two each');
  assert.ok(!to.some((x) => x.a === X), 'nobody outside a chef’s team');
  assert.ok(!to.some((x) => x.a === L || x.a === B), 'Bilal on Manuel keeps them in his box: neither he nor Lyes is their agent');
  const why = (await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'assign' ORDER BY id DESC LIMIT 1`, [ids[0]]))[0]?.note;
  assert.match(String(why), /tour de rôle · Rayan/);

  // Rayan's team all off line: his turn is skipped, the order goes to Bilal
  await db.query(`UPDATE profiles SET last_seen_at = now() - interval '1 hour' WHERE id = ANY($1)`, [[S, N]]);
  const o7 = await order();
  await db.query(`UPDATE orders SET agent_id = NULL WHERE id = $1`, [o7]);
  await runArea(boss, 'conf');
  const r7 = (await db.query(`SELECT agent_id, conf_manager_id FROM orders WHERE id = $1`, [o7]))[0];
  assert.equal(r7.agent_id, null, 'Bilal is not its agent');
  assert.equal(Number(r7.conf_manager_id), B, 'it waits in Bilal’s box');

  // Bilal on Tour de rôle: his order goes to Lyes; with everyone off line, the order waits
  await call('assign.chef.set', bilal, { mode: 'turn', out: [] });
  await online([S, N]);
  const o8 = await order();
  const o9 = await order();
  await db.query(`UPDATE orders SET agent_id = NULL WHERE id = ANY($1)`, [[o8, o9]]);
  await runArea(boss, 'conf');
  const after = (await db.query(`SELECT agent_id FROM orders WHERE id = ANY($1) ORDER BY id`, [[o8, o9]])).map((r: any) => Number(r.agent_id));
  assert.ok(after.every((a: number) => [S, N, L].includes(a)), JSON.stringify(after));
  await db.query(`UPDATE profiles SET last_seen_at = now() - interval '1 hour' WHERE id = ANY($1)`, [[R, B, S, N, L]]);
  const o10 = await order();
  await db.query(`UPDATE orders SET agent_id = NULL WHERE id = $1`, [o10]);
  await runArea(boss, 'conf');
  assert.equal((await db.query(`SELECT agent_id FROM orders WHERE id = $1`, [o10]))[0].agent_id, null);

  // a chef takes out one of his people: no more for him; never someone of another team
  await online([R, B, S, N, L]);
  await call('assign.chef.set', rayan, { mode: 'turn', out: [N, L] });
  assert.equal(((await getSetting(db, 'autoAssign')) as any).agents[String(L)]?.out ?? false, false, 'Lyes is Bilal’s: Rayan cannot take him out');
  assert.equal(((await getSetting(db, 'autoAssign')) as any).agents[String(N)].out, true);
});

// One level at a time (his picture of The Closer, 9 Dec 2026): directeur → managers → superviseur → agents. A chef gives
// only to the people right under him; a chef there passes it on with his own split.
test('levels: each chef gives only one step down, a chef under him passes it on', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const mail: any = await startSignup(t, { name: 'Boss', email: 'boss@levels.dz', phone: tph(), password: PW, storeName: 'Store Levels', language: 'fr', terms: true }, null);
  const shopId = ((await confirmSignup(t, mail.token)) as any).shop.id as number;
  const boss = await as(t, shopId, 'boss@levels.dz');
  const db = boss.db;
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Lampe', 'LAMPE', 5000) RETURNING id`))[0].id);
  const person = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', boss, { name, email, phone: tph(), password: PW, roles })) as any).id);
  const D = await person('Directeur', 'd@levels.dz', ['agent_manager']);
  const M = await person('Manager', 'm@levels.dz', ['agent_manager']);
  const S = await person('Superviseur', 's@levels.dz', ['agent_manager']);
  const A1 = await person('Agent1', 'a1@levels.dz', ['confirmation']);
  const A2 = await person('Agent2', 'a2@levels.dz', ['confirmation']);
  const A3 = await person('Agent3', 'a3@levels.dz', ['confirmation']); // right under the manager, beside the superviseur
  await call('teams.place', boss, { id: D, boss: null, people: [M] });
  await call('teams.place', boss, { id: M, boss: D, people: [S, A3] });
  await call('teams.place', boss, { id: S, boss: M, people: [A1, A2] });
  await db.query(`UPDATE profiles SET last_seen_at = now(), presence = 'online' WHERE id = ANY($1)`, [[D, M, S, A1, A2, A3]]);
  const cfg: any = await getSetting(db, 'autoAssign');
  await setSetting(db, 'autoAssign', { ...cfg, conf: { ...cfg.conf, mode: 'manual', chefs: true, speedFirst: false, sameClient: false } });
  for (const [email, mode] of [['d@levels.dz', 'turn'], ['m@levels.dz', 'turn'], ['s@levels.dz', 'turn']] as const) await call('assign.chef.set', await as(t, shopId, email), { mode, out: [] });
  // the directeur's card shows only the people right under him
  const dcard: any = await call('assign.chef.get', await as(t, shopId, 'd@levels.dz'), {});
  assert.deepEqual(dcard.people.map((p: any) => p.id), [M]);
  let n = 0;
  const order = async () => Number(((await call('orders.create', boss, { customerName: `C${++n}`, phone: `0664${String(n).padStart(6, '0')}`, wilayaId: 16, commune: 'Kouba', address: 'Rue', items: [{ productId: pid, variantId: null, qty: 1 }] })) as any).id);
  const ids = [await order(), await order(), await order(), await order()];
  await db.query(`UPDATE orders SET agent_id = NULL WHERE id = ANY($1)`, [ids]);
  await runArea(boss, 'conf');
  const to = (await db.query(`SELECT agent_id FROM orders WHERE id = ANY($1) ORDER BY id`, [ids])).map((r: any) => Number(r.agent_id));
  // the manager in turn between his superviseur and Agent3; the superviseur in turn between Agent1 and Agent2
  assert.ok(to.every((a: number) => [A1, A2, A3].includes(a)), JSON.stringify(to));
  assert.equal(to.filter((a: number) => a === A3).length, 2, 'Agent3 (right under the manager) gets every other one');
  assert.equal(to.filter((a: number) => a === A1).length, 1);
  const why = (await db.query(`SELECT note FROM order_events WHERE order_id = ANY($1) AND kind = 'assign' AND note LIKE '%Superviseur%' LIMIT 1`, [ids]))[0]?.note;
  assert.match(String(why), /Directeur → Manager → Superviseur/);
  // the superviseur on Manuel: what reaches him stays with him
  await call('assign.chef.set', await as(t, shopId, 's@levels.dz'), { mode: 'manual', out: [] });
  const more = [await order(), await order()];
  await db.query(`UPDATE orders SET agent_id = NULL WHERE id = ANY($1)`, [more]);
  await runArea(boss, 'conf');
  const to2 = (await db.query(`SELECT agent_id, conf_manager_id FROM orders WHERE id = ANY($1) ORDER BY id`, [more])).map((r: any) => [r.agent_id == null ? null : Number(r.agent_id), Number(r.conf_manager_id)]);
  // one waits in the superviseur's box (no agent), the other goes to Agent3 with the manager in its box
  assert.deepEqual([...to2].sort(), [[null, S], [A3, M]].sort());
});

// Admin → agents managers, its own choice (the owner, 10 Dec 2026: « three types of affectation … each one has his
// own affectation auto »): Tour de rôle (as before), Moins chargé — the manager whose whole team holds the fewest open
// orders, what waits in his box counted — or Manuel: nothing goes by itself, the admin gives them (« Assigner un
// manager ») and the manager's own split takes it from there.
test('admin → managers: Moins chargé to the lightest team, Manuel waits for the admin', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const mail: any = await startSignup(t, { name: 'Boss', email: 'boss@lighter.dz', phone: tph(), password: PW, storeName: 'Store Lighter', language: 'fr', terms: true }, null);
  const shopId = ((await confirmSignup(t, mail.token)) as any).shop.id as number;
  const boss = await as(t, shopId, 'boss@lighter.dz');
  const db = boss.db;
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Lampe', 'LAMPE', 5000) RETURNING id`))[0].id);
  const person = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', boss, { name, email, phone: tph(), password: PW, roles })) as any).id);
  const R = await person('Rayan', 'r@lighter.dz', ['agent_manager']);
  const B = await person('Bilal', 'b@lighter.dz', ['agent_manager']);
  const S = await person('Samira', 's@lighter.dz', ['confirmation']);
  const L = await person('Lyes', 'l@lighter.dz', ['confirmation']);
  await call('teams.place', boss, { id: R, boss: null, people: [S] });
  await call('teams.place', boss, { id: B, boss: null, people: [L] });
  await db.query(`UPDATE profiles SET last_seen_at = now(), presence = 'online' WHERE id = ANY($1)`, [[R, B, S, L]]);
  await call('assign.chef.set', await as(t, shopId, 'r@lighter.dz'), { mode: 'turn', out: [] });
  await call('assign.chef.set', await as(t, shopId, 'b@lighter.dz'), { mode: 'turn', out: [] });
  let n = 0;
  const order = async () => {
    const id = Number(((await call('orders.create', boss, { customerName: `C${++n}`, phone: `0665${String(n).padStart(6, '0')}`, wilayaId: 16, commune: 'Kouba', address: 'Rue', items: [{ productId: pid, variantId: null, qty: 1 }] })) as any).id);
    await db.query(`UPDATE orders SET agent_id = NULL, conf_manager_id = NULL WHERE id = $1`, [id]);
    return id;
  };
  const who = async (id: number) => {
    const r = (await db.query(`SELECT agent_id, conf_manager_id FROM orders WHERE id = $1`, [id]))[0];
    return { a: r.agent_id == null ? null : Number(r.agent_id), m: r.conf_manager_id == null ? null : Number(r.conf_manager_id) };
  };
  // Rayan's team holds 3 open orders, Bilal's 1 — and one waits in Bilal's box: 2 against 3
  for (let i = 0; i < 3; i++) await db.query(`UPDATE orders SET agent_id = $2, assigned_at = now() WHERE id = $1`, [await order(), S]);
  await db.query(`UPDATE orders SET agent_id = $2, assigned_at = now() WHERE id = $1`, [await order(), L]);
  await db.query(`UPDATE orders SET conf_manager_id = $2 WHERE id = $1`, [await order(), B]);

  // the admin: « D'abord aux chefs d'équipe », Moins chargé between them (his own split stays on Manuel)
  const cfg: any = await getSetting(db, 'autoAssign');
  const save = (chefsMode: string) => setSetting(db, 'autoAssign', { ...cfg, conf: { ...cfg.conf, mode: 'manual', chefs: true, chefsMode, speedFirst: false, sameClient: false } });
  await save('load');
  const a = await order();
  await runArea(boss, 'conf');
  // the box order went to Lyes first (Bilal's own split), then the new one: Bilal's team 2 · Rayan's 3 → Bilal again
  assert.deepEqual(await who(a), { a: L, m: B });
  const why = (await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'assign' ORDER BY id DESC LIMIT 1`, [a]))[0]?.note;
  assert.match(String(why), /moins chargé · Bilal/);
  // two more: Bilal's team now 3 = Rayan's 3 → the lower id (Rayan), then Rayan 4 · Bilal 3 → Bilal
  const [b, c] = [await order(), await order()];
  await runArea(boss, 'conf');
  assert.deepEqual([await who(b), await who(c)], [{ a: S, m: R }, { a: L, m: B }]);

  // Manuel: a new order stays free — the admin gives it to Rayan, and Rayan's own split gives it to Samira at once
  await save('manual');
  const d = await order();
  await runArea(boss, 'conf');
  assert.deepEqual(await who(d), { a: null, m: null }, 'nothing goes by itself');
  await call('orders.assignManager', boss, { ids: [d], managerId: R });
  assert.deepEqual(await who(d), { a: S, m: R });
  // the settings keep the choice (the Affectation page's input)
  const set: any = await call('assign.get', boss, {});
  assert.equal(set.cfg.conf.chefsMode, 'manual');
});
