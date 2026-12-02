// « Changer le motif » (the owner, 2 Dec 2026: « HERE WE CAN PRESS AS WELL AND CHANGE IT TO ANOTHER REASON … LIKE FAKE
// ORDER CLIENT CANCEL NE REPOND PAS LIKE CLIENT NON SERIOUS », then « AS YOU SAY »): in the window of Confirmées ›
// Statistiques, the seller, the admins and the managers tap a lost order's reason and make it another — a real client's
// no (« Client non sérieux »…), « Client ne répond pas », a fake. Always with why (3 words). Never the agent. The change
// that lost the order keeps its day and its agent; « Annulées » never holds a fake (« ANULER DO NOT CONTIN FAKE ORDER »).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';
import { lostKind } from '../modules/leadkind';
import { CART_CAME } from '../modules/carts';

let db: Db;
let as: (email: string) => Promise<Ctx>;
let events: unknown[];

before(async () => {
  ({ db, as, events } = await setup(300));
});

const KF30 = { per: '30', basis: 'updated' } as const;
const WHY = 'il a confirmé au téléphone';

const lastConf = async (id: number) =>
  (await db.query(`SELECT id, at::text AS at, user_id, from_value, to_value, note, data FROM order_events WHERE order_id = $1 AND kind = 'conf_status' ORDER BY at DESC, id DESC LIMIT 1`, [id]))[0];

/** a lost order of the window (its status changed these 20 days), never sent, not a cart's */
async function lostOrder(where: string, skip: number[] = []) {
  const r = await db.query(
    `SELECT o.id, o.ref, o.conf_status, o.agent_id, o.version FROM orders o
      WHERE ${where} AND o.shipped_at IS NULL AND NOT o.is_exchange AND (o.came IS NULL OR NOT (o.came = ANY($1))) AND NOT (o.id = ANY($2))
        AND (o.follow_status IS NULL OR o.follow_status = 'cancelled')
        AND (SELECT e.at FROM order_events e WHERE e.order_id = o.id AND e.kind = 'conf_status' ORDER BY e.at DESC, e.id DESC LIMIT 1) >= now() - interval '20 days'
      ORDER BY o.id LIMIT 1`,
    [CART_CAME, skip],
  );
  return r[0] as { id: number; ref: string; conf_status: string; agent_id: number | null; version: number } | undefined;
}

/** the ids a set of the window lists (every page) */
async function setIds(ctx: Ctx, set: string) {
  const o: any = await call('confirmation.confirmeesOrders', ctx, { ...KF30, set, limit: 2000 });
  return new Set<number>(o.rows.map((r: any) => Number(r.id)));
}

test('a lost order changes reason: fake → « Client non sérieux » → « Ne répond pas » → faux numéro, day and agent kept', async () => {
  const owner = await as(EMAILS.vendeur);
  const o = await lostOrder(`o.conf_status = 'fake'`);
  assert.ok(o, 'the demo has a fake order');
  const ev0 = await lastConf(Number(o.id));
  const s0: any = await call('confirmation.confirmees', owner, KF30);
  assert.ok((await setIds(owner, 'fake')).has(Number(o.id)), 'it is in « Fake »');

  // fake → a real client's no
  events.length = 0;
  const r: any = await call('confirmation.lostFix', owner, { orderId: Number(o.id), to: 'not_serious', why: WHY });
  assert.equal(r.status, 'cancelled');
  assert.deepEqual(r.lost, { type: 'client', reason: 'not_serious' });
  const row = (await db.query(`SELECT conf_status, version FROM orders WHERE id = $1`, [o.id]))[0];
  assert.equal(row.conf_status, 'cancelled');
  assert.equal(Number(row.version), Number(o.version) + 1, 'the order’s version moves (no stale save over it)');
  const ev1 = await lastConf(Number(o.id));
  assert.equal(ev1.id, ev0.id, 'the change that lost it is corrected, no new change');
  assert.equal(ev1.at, ev0.at, 'its day is kept');
  assert.equal(String(ev1.user_id), String(ev0.user_id), 'its agent is kept');
  assert.equal(ev1.to_value, 'cancelled');
  assert.match(ev1.note, /^Client non sérieux — il a confirmé au téléphone · motif changé par .+ \(avant : Fausse commande\)$/);
  assert.equal(ev1.data.lostFix.from, 'fake');
  assert.deepEqual(lostKind('cancelled', ev1.note, null), { type: 'client', reason: 'not_serious' });
  const hist = await db.query(`SELECT user_id, note FROM order_events WHERE order_id = $1 AND kind = 'note' ORDER BY id DESC LIMIT 1`, [o.id]);
  assert.equal(String(hist[0].user_id), String(owner.session.profile.id));
  assert.equal(hist[0].note, `Motif changé : « Fausse commande » → « Client non sérieux » — ${WHY}`);
  assert.ok(events.some((e: any) => e?.type === 'orders' && e.orderIds?.includes(Number(o.id))), 'the screens refresh');

  // the numbers follow: one fake less, one more in « Annulées », the same leads; the window lists it there
  const s1: any = await call('confirmation.confirmees', owner, KF30);
  assert.equal(s1.sum.leads, s0.sum.leads);
  assert.equal(s1.sum.fake, s0.sum.fake - 1);
  assert.equal(s1.sum.cancelled, s0.sum.cancelled + 1);
  assert.ok(s1.sum.qualified === s0.sum.qualified + 1, 'a real client: a qualified lead');
  assert.ok(!(await setIds(owner, 'fake')).has(Number(o.id)));
  assert.ok((await setIds(owner, 'cancelled')).has(Number(o.id)));
  const why: any = await call('confirmation.confirmeesOrders', owner, { ...KF30, set: 'cancelled', kind: 'client', limit: 2000 });
  const mine = why.rows.find((x: any) => Number(x.id) === Number(o.id));
  assert.ok(mine, 'in the box « Client annule »');
  assert.equal(mine.lost.reason, 'not_serious');
  assert.equal(mine.lost.note, `${WHY} · motif changé par ${owner.session.profile.name} (avant : Fausse commande)`);

  // → « Client ne répond pas »: still in « Annulées », its box « Ne répond pas », no longer a qualified lead
  await call('confirmation.lostFix', owner, { orderId: Number(o.id), to: 'no_answer', why: WHY });
  const s2: any = await call('confirmation.confirmees', owner, KF30);
  assert.equal(s2.sum.cancelled, s1.sum.cancelled);
  assert.equal(s2.sum.qualified, s1.sum.qualified - 1);
  const na: any = await call('confirmation.confirmeesOrders', owner, { ...KF30, set: 'cancelled', kind: 'noAnswer', limit: 2000 });
  assert.ok(na.rows.some((x: any) => Number(x.id) === Number(o.id)), 'in the box « Ne répond pas »');
  assert.match((await lastConf(Number(o.id))).note, /\(avant : Client non sérieux\)$/);

  // → a wrong number: out of « Annulées », in « Fake »
  const r3: any = await call('confirmation.lostFix', owner, { orderId: Number(o.id), to: 'wrong_number', why: WHY });
  assert.equal(r3.status, 'wrong_number');
  const s3: any = await call('confirmation.confirmees', owner, KF30);
  assert.equal(s3.sum.cancelled, s2.sum.cancelled - 1);
  assert.equal(s3.sum.fake, s2.sum.fake + 1);
  assert.equal(s3.sum.leads, s0.sum.leads);
  assert.ok((await setIds(owner, 'fake')).has(Number(o.id)));
  const ev3 = await lastConf(Number(o.id));
  assert.equal(ev3.at, ev0.at, 'still its first day');
  assert.equal(String(ev3.user_id), String(ev0.user_id), 'still its agent');
});

test('« Changer le motif »: never the agent, a manager on his own team only, always with why, a lost order never sent', async () => {
  const owner = await as(EMAILS.vendeur);
  const agent = await as(EMAILS.conf);
  const used: number[] = [];
  const o = await lostOrder(`o.conf_status = 'cancelled'`);
  assert.ok(o, 'the demo has a cancelled order');
  used.push(Number(o.id));
  // the agent whose rate it is: never — nor the Suivi, the depot
  await assert.rejects(call('confirmation.lostFix', agent, { orderId: Number(o.id), to: 'fake', why: WHY }), /Accès refusé/);
  for (const who of [EMAILS.conf2, EMAILS.suivi, EMAILS.depot] as const)
    await assert.rejects(call('confirmation.lostFix', await as(who), { orderId: Number(o.id), to: 'fake', why: WHY }), /Accès refusé/, who);
  // why: 3 words at least
  await assert.rejects(call('confirmation.lostFix', owner, { orderId: Number(o.id), to: 'fake', why: 'non' }), /3 mots/);
  await assert.rejects(call('confirmation.lostFix', owner, { orderId: Number(o.id), to: 'fake', why: '   ' }), /3 mots/);
  // the reason it already has
  const was = lostKind('cancelled', (await lastConf(Number(o.id))).note, null);
  if (was.type === 'noAnswer') await assert.rejects(call('confirmation.lostFix', owner, { orderId: Number(o.id), to: 'no_answer', why: WHY }), /déjà le motif/);
  else if (was.type === 'client' && was.reason !== 'none') await assert.rejects(call('confirmation.lostFix', owner, { orderId: Number(o.id), to: was.reason as any, why: WHY }), /déjà le motif/);
  // not a lost order
  const conf = (await db.query(`SELECT id FROM orders WHERE conf_status = 'confirmed' ORDER BY id LIMIT 1`))[0];
  await assert.rejects(call('confirmation.lostFix', owner, { orderId: Number(conf.id), to: 'fake', why: WHY }), /n’est pas une commande annulée ou fake/);
  // a duplicate stays a duplicate
  const dup = (await db.query(`SELECT id FROM orders WHERE conf_status = 'duplicate' ORDER BY id LIMIT 1`))[0];
  if (dup) await assert.rejects(call('confirmation.lostFix', owner, { orderId: Number(dup.id), to: 'not_serious', why: WHY }), /n’est pas une commande annulée ou fake/);
  // an abandoned cart stays « Panier abandonné »
  const cart = await lostOrder(`o.conf_status = 'cancelled'`, used);
  assert.ok(cart);
  used.push(Number(cart.id));
  await db.query(`UPDATE orders SET came = $2 WHERE id = $1`, [cart.id, CART_CAME[0]]);
  await assert.rejects(call('confirmation.lostFix', owner, { orderId: Number(cart.id), to: 'fake', why: WHY }), /panier abandonné/);
  // a parcel already sent: its reason is the courier's story now
  const sent = await lostOrder(`o.conf_status = 'cancelled'`, used);
  assert.ok(sent);
  used.push(Number(sent.id));
  await db.query(`UPDATE orders SET follow_status = 'returning', shipped_at = now() WHERE id = $1`, [sent.id]);
  await assert.rejects(call('confirmation.lostFix', owner, { orderId: Number(sent.id), to: 'fake', why: WHY }), /déjà partie/);
  // nothing changed on the refused ones
  for (const id of used) assert.equal((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND kind = 'note' AND note LIKE 'Motif changé%'`, [id]))[0].n, 0);

  // a manager: his team's orders (and the free ones) only — never another manager's team
  const mgr = await as(EMAILS.manager);
  const teams = (await db.query(`SELECT value FROM settings WHERE key = 'teams'`))[0]?.value ?? [];
  const me = Number(mgr.session.profile.id);
  const mine = new Set<number>([me, ...teams.filter((t: any) => Number(t.managerId) === me).flatMap((t: any) => (t.agentIds ?? []).map(Number))]);
  const team = `ARRAY[${[...mine].map((x) => Math.trunc(x)).join(',')}]::bigint[]`;
  const other = await lostOrder(`o.conf_status IN ('cancelled','fake') AND o.agent_id IS NOT NULL AND NOT (o.agent_id = ANY(${team}))`, used);
  if (other) await assert.rejects(call('confirmation.lostFix', mgr, { orderId: Number(other.id), to: other.conf_status === 'fake' ? 'not_serious' : 'fake', why: WHY }), /introuvable/);
  const own = await lostOrder(`o.conf_status = 'fake' AND (o.agent_id IS NULL OR o.agent_id = ANY(${team}))`, used);
  if (own) {
    const r: any = await call('confirmation.lostFix', mgr, { orderId: Number(own.id), to: 'changed_mind', why: WHY });
    assert.deepEqual(r.lost, { type: 'client', reason: 'changed_mind' });
  }
  assert.ok(other || own, 'the demo gives the manager something to try');
});

test('a landing page’s order: Meta’s fake follows the new reason (marked as a fake, lifted when it is one no more)', async () => {
  const owner = await as(EMAILS.vendeur);
  const o = await lostOrder(`o.conf_status = 'cancelled' AND o.landing_id IS NOT NULL`);
  assert.ok(o, 'the demo has a cancelled order from a landing page');
  const q = async () => (await db.query(`SELECT status FROM meta_events WHERE order_id = $1 AND event_name = 'FakeOrder' ORDER BY id`, [o.id])).map((r: any) => r.status);
  const marks = async () => (await db.query(`SELECT lifted FROM fraud_marks WHERE order_id = $1`, [o.id])).map((r: any) => r.lifted);
  assert.deepEqual(await q(), []);
  // a fake now: Meta is told (the shop's pixel), its device is marked — as when an agent picks « Fausse commande »
  await call('confirmation.lostFix', owner, { orderId: Number(o.id), to: 'fake', why: WHY });
  assert.deepEqual(await q(), ['queued']);
  assert.deepEqual(await marks(), [false]);
  // a real client's no again: the fake is not sent, the mark is lifted
  await call('confirmation.lostFix', owner, { orderId: Number(o.id), to: 'price', why: WHY });
  assert.deepEqual(await q(), ['skipped']);
  assert.deepEqual(await marks(), [true]);
});

test('only the change that lost the order is corrected; never an exchange; the window says which orders can change', async () => {
  const owner = await as(EMAILS.vendeur);
  // an order whose status says « Annulée » but whose last change says something else: nothing is written over
  const c = (await db.query(
    `SELECT o.id FROM orders o WHERE o.conf_status = 'confirmed' AND NOT o.is_exchange AND o.shipped_at IS NULL AND (o.follow_status IS NULL OR o.follow_status IN ('to_prepare', 'prepared'))
        AND (SELECT e.to_value FROM order_events e WHERE e.order_id = o.id AND e.kind = 'conf_status' ORDER BY e.at DESC, e.id DESC LIMIT 1) = 'confirmed'
      ORDER BY o.id DESC LIMIT 1`,
  ))[0];
  assert.ok(c, 'the demo has a confirmed order not sent yet');
  await db.query(`UPDATE orders SET conf_status = 'cancelled' WHERE id = $1`, [c.id]);
  const ev0 = await lastConf(Number(c.id));
  await assert.rejects(call('confirmation.lostFix', owner, { orderId: Number(c.id), to: 'fake', why: WHY }), /pas de changement de statut à corriger/);
  assert.deepEqual(await lastConf(Number(c.id)), ev0, 'its last change is untouched');
  const rows: any = await call('confirmation.confirmeesOrders', owner, { ...KF30, set: 'cancelled', limit: 2000 });
  const mine = rows.rows.find((r: any) => Number(r.id) === Number(c.id));
  if (mine) assert.equal(mine.lost.fix, false, 'no button on it');
  assert.ok(rows.rows.some((r: any) => r.lost?.fix === true), 'the other lost orders have it');
  // an exchange: never in these numbers, never changed here
  const x = await lostOrder(`o.conf_status = 'cancelled'`, [Number(c.id)]);
  assert.ok(x);
  await db.query(`UPDATE orders SET is_exchange = true WHERE id = $1`, [x.id]);
  await assert.rejects(call('confirmation.lostFix', owner, { orderId: Number(x.id), to: 'fake', why: WHY }), /échange/);
  await db.query(`UPDATE orders SET is_exchange = false WHERE id = $1`, [x.id]);
});

test('« ↶ Annuler » after a new reason: the order goes back as before the cancel, its status and its change agree', async () => {
  const owner = await as(EMAILS.vendeur);
  const o = await lostOrder(`o.conf_status = 'cancelled'`);
  assert.ok(o);
  await call('confirmation.lostFix', owner, { orderId: Number(o.id), to: 'wrong_number', why: WHY });
  const ev = await lastConf(Number(o.id));
  assert.equal(ev.to_value, 'wrong_number');
  // (the owner undoes any change, named by its id)
  await call('orders.undo', owner, { id: Number(o.id), eventId: Number(ev.id) });
  const row = (await db.query(`SELECT conf_status FROM orders WHERE id = $1`, [o.id]))[0];
  assert.equal(row.conf_status, ev.from_value, 'back to what it was before it was lost');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE id = $1`, [ev.id]))[0].n, 0, 'the change is gone');
  // the history still says who changed the reason, and why
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND kind = 'note' AND note LIKE 'Motif changé%'`, [o.id]))[0].n, 1);
});

test('« Client ne répond pas » written by hand reads as « Ne répond pas », as the calls with no answer', () => {
  assert.deepEqual(lostKind('cancelled', 'Client ne répond pas', null), { type: 'noAnswer', reason: 'no_answer' });
  assert.deepEqual(lostKind('cancelled', 'Client ne répond pas — trois appels hier', null), { type: 'noAnswer', reason: 'no_answer' });
  assert.equal(lostKind('cancelled', 'Client ne répond pas toujours bien', null).type, 'client', 'only the words alone, or before « — »');
});
