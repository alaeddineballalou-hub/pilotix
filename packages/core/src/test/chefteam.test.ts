// « Affectation de mon équipe », each person of a chef's team (the owner, 10 Dec 2026: « add for affection hours work for
// each of his team … affect the plan of confirmation and apply the plans for his team and hours of work », then « Both »
// and his design 2 « Cartes »): a chef sets his own people's hours and part, and his own maximum per agent — never
// another team's — and his split follows them: « Moins chargé » per part (×2 holds twice as many), nobody past his
// maximum, nobody out of his hours. The pay plan goes through the pay's own access (pay-managers.test.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { algiersHour } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, seedBase, shopCtx, shopStatus, Tenancy } from '../index';
import { confirmSignup, loadShop, startSignup } from '../platform';
import { getSetting, setSetting } from '../settings';
import { runArea } from '../modules/assign';

const PW = 'Agent-Password-1';
let phoneN = 900;
const tph = () => `078${String(++phoneN).padStart(7, '0')}`;

async function as(t: Tenancy, shopId: number, email: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

test('a chef sets his people’s hours, part and his own maximum; his split follows them', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const mail: any = await startSignup(t, { name: 'Boss', email: 'boss@team.dz', phone: tph(), password: PW, storeName: 'Store Team', language: 'fr', terms: true }, null);
  const shopId = ((await confirmSignup(t, mail.token)) as any).shop.id as number;
  const boss = await as(t, shopId, 'boss@team.dz');
  const db = boss.db;
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Lampe', 'LAMPE', 5000) RETURNING id`))[0].id);
  const person = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', boss, { name, email, phone: tph(), password: PW, roles })) as any).id);
  const R = await person('Rayan', 'r@team.dz', ['agent_manager']);
  const B = await person('Bilal', 'b@team.dz', ['agent_manager']);
  const S = await person('Samira', 's@team.dz', ['confirmation']);
  const N = await person('Nadia', 'n@team.dz', ['confirmation']);
  const L = await person('Lyes', 'l@team.dz', ['confirmation']);
  await call('teams.place', boss, { id: R, boss: null, people: [S, N] });
  await call('teams.place', boss, { id: B, boss: null, people: [L] });
  const online = (ids: number[]) => db.query(`UPDATE profiles SET last_seen_at = now(), presence = 'online' WHERE id = ANY($1)`, [ids]);
  await online([R, S, N]);
  const cfg: any = await getSetting(db, 'autoAssign');
  await setSetting(db, 'autoAssign', { ...cfg, conf: { ...cfg.conf, mode: 'manual', chefs: true, speedFirst: false, sameClient: false } });
  const rayan = await as(t, shopId, 'r@team.dz');

  // his people's hours and part, his maximum: saved where the admin's Affectation keeps them
  await call('assign.chef.set', rayan, { mode: 'load', out: [], max: 2, people: { [S]: { from: 9, to: 17, weight: 2 } } });
  const agents: any = (await getSetting(db, 'autoAssign')).agents;
  assert.deepEqual([agents[String(S)].from, agents[String(S)].to, agents[String(S)].weight], [9, 17, 2]);
  assert.equal((await getSetting(db, 'chefMax'))[String(R)], 2);
  const mine: any = await call('assign.chef.get', rayan, {});
  assert.equal(mine.max, 2);
  assert.equal(mine.areaMax, cfg.conf.max);
  const s = mine.people.find((p: any) => p.id === S);
  assert.deepEqual([s.from, s.to, s.weight, s.conf], [9, 17, 2, true]);
  assert.equal(mine.canPay, false, 'no pay access given: the plans stay the admin’s');

  // never another team's person; hours that make sense
  await assert.rejects(call('assign.chef.set', rayan, { mode: 'load', out: [], people: { [L]: { from: null, to: null, weight: 2 } } }), /juste sous vous/);
  await assert.rejects(call('assign.chef.set', rayan, { mode: 'load', out: [], people: { [N]: { from: 10, to: 10, weight: 1 } } }), /pareilles/);
  await assert.rejects(call('assign.chef.set', rayan, { mode: 'load', out: [], people: { [N]: { from: 10, to: null, weight: 1 } } }), /début et la fin/);
  // a screen sending neither (an older one): both stay as they were
  await call('assign.chef.set', rayan, { mode: 'load', out: [] });
  assert.equal((await getSetting(db, 'chefMax'))[String(R)], 2);
  assert.equal(((await getSetting(db, 'autoAssign')).agents as any)[String(S)].weight, 2);

  let n = 0;
  const order = async () => {
    const id = Number(((await call('orders.create', boss, { customerName: `C${++n}`, phone: `0663${String(n).padStart(6, '0')}`, wilayaId: 16, commune: 'Kouba', address: 'Rue', items: [{ productId: pid, variantId: null, qty: 1 }] })) as any).id);
    await db.query(`UPDATE orders SET agent_id = NULL, conf_manager_id = NULL WHERE id = $1`, [id]);
    return id;
  };
  const holds = async (agent: number, k: number) => {
    for (let i = 0; i < k; i++) await db.query(`UPDATE orders SET agent_id = $2 WHERE id = $1`, [await order(), agent]);
  };
  const agentOf = async (id: number) => (await db.query(`SELECT agent_id FROM orders WHERE id = $1`, [id]))[0].agent_id;

  // « Moins chargé » per part: Samira ×2 holding 3 (3 ÷ 2 = 1.5) comes before Nadia ×1 holding 2
  await call('assign.chef.set', rayan, { mode: 'load', out: [], max: 0, people: { [S]: { from: null, to: null, weight: 2 } } });
  await holds(S, 3);
  await holds(N, 2);
  const o1 = await order();
  await runArea(boss, 'conf');
  assert.equal(Number(await agentOf(o1)), S, 'Samira ×2: 4 ÷ 2');

  // his maximum, 4: Samira (4) gets nothing more; Nadia gets two, then the next waits
  await call('assign.chef.set', rayan, { mode: 'load', out: [], max: 4 });
  const [o2, o3, o4] = [await order(), await order(), await order()];
  await runArea(boss, 'conf');
  assert.equal(Number(await agentOf(o2)), N);
  assert.equal(Number(await agentOf(o3)), N);
  assert.equal(await agentOf(o4), null, 'everyone at his maximum: it waits');

  // his hours: Nadia's are not now, Samira is out — the next one waits; Nadia all day — it is hers
  const h = Math.floor(algiersHour(Date.now()));
  await call('assign.chef.set', rayan, { mode: 'load', out: [S], max: 0, people: { [N]: { from: (h + 2) % 24, to: (h + 3) % 24, weight: 1 } } });
  await runArea(boss, 'conf');
  assert.equal(await agentOf(o4), null, 'Nadia out of her hours');
  await call('assign.chef.set', rayan, { mode: 'load', out: [S], max: 0, people: { [N]: { from: null, to: null, weight: 1 } } });
  await runArea(boss, 'conf');
  assert.equal(Number(await agentOf(o4)), N);
});
