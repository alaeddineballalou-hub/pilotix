// Affectation automatique (piece A): a new order gets its agent at once — tour de rôle (an agent ×2 gets two in a
// row), moins chargé, only agents on line and in their hours, under their maximum, allowed on the channel; a known
// customer goes back to his agent; a free agent before one on a call; an absent agent gives back what he never touched.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { createOrder } from '../modules/orders';
import { AGENT_DEFAULT, giveBack, type Agent } from '../modules/assign';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (e: string) => Promise<Ctx>;
let admin: Ctx;
let X: { productId: number; variantId: number };
let ids: number[] = [];
let base: any;

before(async () => {
  ({ db, as } = await setup(40));
  admin = await as(EMAILS.admin);
  const r = (await db.query(`SELECT p.id, v.id AS vid FROM products p JOIN product_variants v ON v.product_id = p.id AND v.active WHERE p.active AND NOT p.is_service ORDER BY p.id, v.id LIMIT 1`))[0];
  X = { productId: Number(r.id), variantId: Number(r.vid) };
  ids = (await db.query(`SELECT id FROM profiles WHERE active AND 'confirmation' = ANY(roles) AND agency_id IS NULL ORDER BY id`)).map((x: any) => Number(x.id));
  base = ((await call('assign.get', admin, {})) as any).cfg;
  // nothing waiting from the demo: only this test's orders get agents
  await db.query(`UPDATE orders SET agent_id = (SELECT min(id) FROM profiles WHERE 'confirmation' = ANY(roles)) WHERE agent_id IS NULL`);
});

let n = 0;
// a new order that came by itself (the shop's site): the Affectation gives it — one a person types stays his (routing.ts,
// owner's rule 26 Nov 2026)
const order = async (phone?: string, extra: object = {}) =>
  (await createOrder(
    admin,
    { customerName: `Client Auto ${++n}`, phone: phone ?? `0670${String(100000 + n).slice(-6)}`, wilayaId: 16, commune: 'Kouba', address: 'Rue 1', isStopdesk: false, channel: 'appel', items: [{ ...X, qty: 1 }], discount: 0, confirm: false, isExchange: false, ...extra } as any,
    admin.db,
    { came: 'site' },
  )) as any;
const online = (who: number[], presence = 'online') => db.query(`UPDATE profiles SET last_seen_at = now(), presence = $2 WHERE id = ANY($1)`, [who, presence]);
const offline = (who: number[], min = 30) => db.query(`UPDATE profiles SET last_seen_at = now() - make_interval(mins => $2) WHERE id = ANY($1)`, [who, min]);
const save = (conf: object, extra: object = {}) => call('assign.set', admin, { ...base, conf: { ...base.conf, ...conf }, ...extra });

test('manual by default: nobody is given anything', async () => {
  assert.equal(base.conf.mode, 'manual');
  const o = await order();
  assert.equal(o.agentId, null);
});

test('tour de rôle: one each in turn among the agents on line; ×2 gets two in a row', async () => {
  assert.ok(ids.length >= 3, 'three confirmation agents in the demo');
  const [a, b, c] = ids;
  await offline(ids);
  await online([a, b]);
  await save({ mode: 'turn', max: 0 }, { order: [a, b, c] });
  const got = [];
  for (let k = 0; k < 4; k++) got.push((await order()).agentId);
  assert.deepEqual(new Set(got), new Set([a, b]), 'never the agent not on line');
  assert.equal(got.filter((x) => x === a).length, 2);
  await save({ mode: 'turn', max: 0 }, { order: [a, b, c], agents: { [a]: { out: false, weight: 2, channels: [], products: [], from: null, to: null, langs: [], senior: false } } });
  const got2 = [];
  for (let k = 0; k < 6; k++) got2.push((await order()).agentId);
  assert.equal(got2.filter((x) => x === a).length, 4, 'a ×2 gets twice as many');
});

test('moins chargé, maximum, same customer, a free agent first', async () => {
  const [a, b] = ids;
  await offline(ids);
  await online([a, b]);
  await save({ mode: 'load', max: 0, speedFirst: true, sameClient: true });
  await db.query(`UPDATE orders SET agent_id = NULL WHERE agent_id = ANY($1) AND conf_status = 'new' AND created_at > now() - interval '1 hour'`, [[a, b]]);
  // a has 3 open orders, b none: b gets it
  for (let k = 0; k < 3; k++) await db.query(`UPDATE orders SET agent_id = $1 WHERE id = $2`, [a, (await order()).id]);
  await db.query(`UPDATE orders SET agent_id = $1 WHERE agent_id IS NULL AND created_at > now() - interval '1 hour'`, [a]);
  const o1 = await order('0671000001');
  assert.equal(o1.agentId, b);
  // the same customer orders again: the same agent, whatever the load
  const o2 = await order('0671000001');
  assert.equal(o2.agentId, b);
  // b on a call, a free: a (speed first)
  await online([b], 'call');
  const o3 = await order();
  assert.equal(o3.agentId, a);
  // a at his maximum: b, even on a call
  const load = Number((await db.query(`SELECT count(*)::int AS n FROM orders WHERE agent_id = $1 AND conf_status IN ('new','to_check','no_answer','busy','callback','postponed') AND shipped_at IS NULL`, [a]))[0].n);
  await save({ mode: 'load', max: load, speedFirst: true });
  const o4 = await order();
  assert.equal(o4.agentId, b);
  // everyone full: it waits
  await save({ mode: 'load', max: 1 });
  const o5 = await order();
  assert.equal(o5.agentId, null);
});

test('respect the channels; an absent agent gives back what he never touched', async () => {
  const [a, b] = ids;
  await offline(ids);
  await online([a, b]);
  const ag = (channels: string[]) => ({ out: false, weight: 1, channels, products: [], from: null, to: null, langs: [], senior: false });
  await save({ mode: 'load', max: 0, offlineMin: 15 }, { agents: { [a]: ag(['facebook']), [b]: ag([]) } });
  const o = await order(undefined, { channel: 'tiktok' });
  assert.equal(o.agentId, b, 'a only takes Facebook');
  // b leaves: his untouched order goes back to the queue, then to a — no, a only takes Facebook: it waits
  await offline([b], 20);
  const r = (await call('assign.run', admin, {})) as any;
  assert.ok(r.conf.back >= 1);
  assert.equal((await db.query('SELECT agent_id FROM orders WHERE id = $1', [o.id]))[0].agent_id, null);
  // the history says why
  const ev = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'note' ORDER BY at DESC LIMIT 1`, [o.id]);
  assert.match(ev[0].note, /agent absent/);
  // a now takes everything: it goes to him
  await save({ mode: 'load', max: 0 }, { agents: {} });
  await call('assign.run', admin, {});
  assert.equal(Number((await db.query('SELECT agent_id FROM orders WHERE id = $1', [o.id]))[0].agent_id), a);
});

test('Suivi: a new alert goes to a suivi agent on line', async () => {
  const s = (await as(EMAILS.suivi)).session.profile.id;
  await online([s]);
  await call('assign.set', admin, { ...base, follow: { ...base.follow, mode: 'load', max: 0 } });
  const o = (await db.query(`SELECT id FROM orders WHERE shipped_at IS NOT NULL AND follow_status = 'out_for_delivery' LIMIT 1`))[0];
  await db.query(`UPDATE orders SET follow_status = 'alert', follow_agent_id = NULL WHERE id = $1`, [o.id]);
  await call('assign.run', admin, {});
  const r = (await db.query('SELECT follow_agent_id FROM orders WHERE id = $1', [o.id]))[0];
  assert.ok(r.follow_agent_id !== null);
  await call('assign.set', admin, base);
});

test('Suivi « Sur alerte » waits for the alert; « Dès l\'expédition » takes the parcel at once; « à celui qui a confirmé »', async () => {
  const sv = (await as(EMAILS.suivi)).session.profile.id;
  await online([sv]);
  // a parcel on the road, no alert, nobody on it; the agent who confirmed it also does Suivi
  const o = (await db.query(`SELECT id FROM orders WHERE shipped_at IS NOT NULL AND follow_status = 'out_for_delivery' ORDER BY id DESC LIMIT 1`))[0];
  await db.query(`UPDATE orders SET follow_agent_id = NULL WHERE follow_agent_id IS NULL OR id = $1`, [o.id]);
  // nothing else on the road is free (only this test's parcel)
  await db.query(`UPDATE orders SET follow_agent_id = $1 WHERE follow_agent_id IS NULL AND id <> $2 AND follow_status IS NOT NULL`, [sv, o.id]);
  const who = async () => (await db.query('SELECT follow_agent_id FROM orders WHERE id = $1', [o.id]))[0].follow_agent_id;
  await call('assign.set', admin, { ...base, follow: { ...base.follow, mode: 'load', max: 0, when: 'alert' } });
  await call('assign.run', admin, {});
  assert.equal(await who(), null, '« Sur alerte »: no alert, nobody yet');
  await call('assign.set', admin, { ...base, follow: { ...base.follow, mode: 'load', max: 0, when: 'shipped' } });
  await call('assign.run', admin, {});
  assert.equal(Number(await who()), sv, '« Dès l\'expédition »: taken at once');
  // « à celui qui a confirmé »: the confirmer, made a Suivi agent too and on line, gets the alert
  const conf = ids[1];
  await db.query(`UPDATE profiles SET roles = array_append(roles, 'suivi') WHERE id = $1 AND NOT ('suivi' = ANY(roles))`, [conf]);
  await online([conf, sv]);
  await db.query(`UPDATE orders SET agent_id = $2, follow_agent_id = NULL, follow_status = 'alert' WHERE id = $1`, [o.id, conf]);
  await call('assign.set', admin, { ...base, follow: { ...base.follow, mode: 'load', max: 0, when: 'alert', toConfirmer: true } });
  await call('assign.run', admin, {});
  assert.equal(Number(await who()), conf);
  // he cannot take it (out of the split): another Suivi agent
  await db.query(`UPDATE orders SET follow_agent_id = NULL WHERE id = $1`, [o.id]);
  await call('assign.set', admin, { ...base, follow: { ...base.follow, mode: 'load', max: 0, when: 'alert', toConfirmer: true }, agents: { [conf]: { out: true, weight: 1, channels: [], products: [], from: null, to: null, langs: [], senior: false, shops: [], woman: false } } });
  await call('assign.run', admin, {});
  assert.notEqual(Number(await who()), conf);
  assert.notEqual(await who(), null);
  await db.query(`UPDATE profiles SET roles = array_remove(roles, 'suivi') WHERE id = $1`, [conf]);
  await call('assign.set', admin, base);
});

test('femmes avec femmes: a woman customer (first name or product for women) goes to a woman agent', async () => {
  const { isWomanName } = await import('@pilotix/shared');
  assert.ok(isWomanName('Fatima Zohra'));
  assert.ok(isWomanName('Benali Amina'), 'family name first');
  assert.ok(isWomanName('أمينة بن علي'));
  assert.ok(isWomanName('Mme Kaci'));
  assert.ok(!isWomanName('Mohamed Amine'));
  assert.ok(!isWomanName('Nour Eddine'));
  const [a, b] = ids;
  await offline(ids);
  await online([a, b]);
  const ag = (woman: boolean) => ({ out: false, weight: 1, channels: [], products: [], from: null, to: null, langs: [], senior: false, shops: [], woman });
  await save({ mode: 'load', max: 0, womenToWomen: true }, { agents: { [a]: ag(false), [b]: ag(true) } });
  // b is busier: a man customer goes to a, a woman to b anyway
  await db.query(`UPDATE orders SET agent_id = $1 WHERE agent_id = ANY($2)`, [ids[2], [a, b]]);
  await db.query(`UPDATE orders SET agent_id = $1 WHERE id IN (SELECT id FROM orders WHERE agent_id = $2 AND conf_status = 'new' AND shipped_at IS NULL LIMIT 3)`, [b, ids[2]]);
  assert.equal((await order(undefined, { customerName: 'Karim Haddad' })).agentId, a);
  const w = await order(undefined, { customerName: 'Amina Haddad' });
  assert.equal(w.agentId, b, 'a woman customer to the woman agent');
  const ev = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'assign' ORDER BY at DESC LIMIT 1`, [w.id]);
  assert.match(ev[0].note, /cliente → agente/);
  // a product for women
  await save({ mode: 'load', max: 0, womenToWomen: true }, { agents: { [a]: ag(false), [b]: ag(true) }, womenProducts: [X.productId] });
  assert.equal((await order(undefined, { customerName: 'Client Ali' })).agentId, b);
  // no woman agent on line: as usual
  await offline([b]);
  assert.equal((await order(undefined, { customerName: 'Samira Kaci' })).agentId, a);
  await save({ mode: 'manual' }, { agents: {}, womenProducts: [] });
});

test('only administrators and the people they ticked open the Affectation', async () => {
  const m = await as(EMAILS.manager);
  await assert.rejects(call('assign.get', m, {}), /administrateur/);
  await call('users.update', admin, { id: m.session.profile.id, canAffect: true });
  const m2 = await as(EMAILS.manager);
  assert.ok(((await call('assign.get', m2, {})) as any).cfg);
  // only the administrator gives that right
  await assert.rejects(call('users.update', m2, { id: (await as(EMAILS.conf)).session.profile.id, canAffect: true }));
  await call('users.update', admin, { id: m.session.profile.id, canAffect: false });
});

// 3 Dec 2026 — PX1272 was given back and given again 143 times (30 Nov – 2 Dec 2026), never called: its agent worked in his
// agency's space, so his account in the store looked absent 3 minutes after his last click (« Rendue à la file : agent
// absent depuis plus de 60 min »), and he got it back at once. Away is read where his presence is (Agent.seenAt).
test('an absent agent gives back only when away where he works: an agency’s agent at work in its space keeps his alerts', async () => {
  const p = (await as(EMAILS.suivi)).session.profile.id;
  // he never opens the store's own space: his account here was never seen
  await db.query('UPDATE profiles SET last_seen_at = NULL WHERE id = $1', [p]);
  const o = Number((await db.query(`SELECT id FROM orders WHERE shipped_at IS NOT NULL AND tracking IS NOT NULL AND NOT is_exchange ORDER BY id DESC LIMIT 1`))[0].id);
  await db.query(`UPDATE orders SET follow_status = 'alert', follow_agent_id = $2, locked_by = NULL, locked_until = NULL WHERE id = $1`, [o, p]);
  await db.query('DELETE FROM order_events WHERE order_id = $1 AND user_id = $2', [o, p]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'assign', NULL, $2, 'Affectation automatique (suivi) · a confirmé la commande', now() - interval '10 minutes')`, [o, String(p)]);
  const now = Date.now();
  const area = { ...base.follow, offlineMin: 60 };
  // as agencyPlan sees him: not on line this very minute (no click for 5 minutes), last seen in his agency's space
  const him = (seenMinutesAgo: number): Agent => ({
    id: p, name: 'Agent', agencyId: 1, agencyProducts: null, presence: 'online', online: false, free: false, cfg: { ...AGENT_DEFAULT },
    email: '', load: 1, elsewhere: 0, notHere: false, lastAt: now - 10 * 60_000, seenAt: now - seenMinutesAgo * 60_000,
  });
  const agentOf = async () => (await db.query('SELECT follow_agent_id FROM orders WHERE id = $1', [o]))[0].follow_agent_id;
  assert.equal(await giveBack(db, 'follow', area, [him(5)], now), 0, 'at work 5 minutes ago: nothing given back');
  assert.equal(Number(await agentOf()), p, 'still his');
  // really away for longer than « offlineMin »: back to the queue (with his other untouched alerts)
  assert.ok((await giveBack(db, 'follow', area, [him(61)], now)) >= 1);
  assert.equal(await agentOf(), null);
  const ev = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'note' ORDER BY at DESC, id DESC LIMIT 1`, [o]);
  assert.match(ev[0].note, /Rendue à la file : agent absent depuis plus de 60 min/);
});
