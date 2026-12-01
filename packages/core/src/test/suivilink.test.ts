// Suivi › the customer the suivi cannot reach (the owner, 1 Dec 2026): the shop's message after the alert's first call
// without an answer (once), the cancel message with its reactivation link at the last « Pas de réponse », and the link
// tapped — « relivrer if possible if not open new order in confirmation », « Sauvé » paid to the agent who sent it.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { DEFAULT_SUIVI_MESSAGES, withReactivationLink } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { relivreSql, relivreurSql } from '../modules/alerttouch';
import { activeDuplicate, precedingDuplicate } from '../modules/orderduplicates';
import { reorderHash } from '../modules/orders';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let suivi: Ctx;
const used = new Set<number>();

before(async () => {
  ({ db, as } = await setup(300));
  suivi = await as(EMAILS.suivi);
});

const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p))[0];
const companyOf = async (kind: string) => Number((await one('SELECT id FROM delivery_companies WHERE kind = $1 ORDER BY id LIMIT 1', [kind])).id);
const st = async (id: number) => (await db.query('SELECT follow_status, sub_status FROM orders WHERE id = $1', [id]))[0];

/** A parcel at its destination that became an alert 4 hours ago, its company (ZR by default) saying `status`, followed
 *  by the suivi agent; no call, motif, réclamation or change yet. */
async function alertAt(status: string, kind = 'zr'): Promise<number> {
  const r = await one(
    `SELECT o.id FROM orders o WHERE o.shipped_at IS NOT NULL AND o.tracking IS NOT NULL AND NOT o.is_exchange AND o.follow_status IN ('shipped', 'out_for_delivery', 'failed')
       AND NOT (o.id = ANY($1)) AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id) AND NOT EXISTS (SELECT 1 FROM parcel_changes p WHERE p.order_id = o.id)
       AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id)
     ORDER BY o.id LIMIT 1`,
    [[...used]],
  );
  const id = Number(r.id);
  used.add(id);
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = $3, ext_id = $4, tracking = $5, cashed = false,
       is_stopdesk = false, stopdesk_id = NULL, livreur_id = NULL, delivered_at = NULL, returned_at = NULL, follow_agent_id = $6, locked_by = NULL, locked_until = NULL WHERE id = $1`,
    [id, await companyOf(kind), status, `zr-uuid-${id}`, `16-LNK${id}-ZR`, suivi.session.profile.id],
  );
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND (kind IN ('call', 'suivi_motif', 'chat') OR (kind = 'follow_status' AND to_value = 'alert'))`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', $2, now() - interval '4 hours')`, [id, `ZR : ${status}`]);
  return id;
}
async function deliver(id: number) {
  await db.query(`UPDATE orders SET follow_status = 'delivered', sub_status = NULL, delivered_at = now() WHERE id = $1`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'delivered', 'ZR : Livré', now() + interval '1 second')`, [id]);
}
const server = (answer: (action: string, args: any) => unknown) =>
  ({ courier: async (action: string, args: any) => answer(action, args), meta: async () => null, hashPassword: async (v: string) => v, publicUrl: 'https://pilotix.example' }) as any;
/** the server's own session (the link's public page), with ZR answering as told */
const tapper = (answer: (action: string, args: any) => unknown) => as(EMAILS.admin, server(answer));
const zrTakes = (action: string, _args?: unknown) => (action === 'claim' ? { extId: 'zr-claim-lnk', extRef: '16-LNK-R', status: 'En attente de traitement', category: null } : null);
/** the alert's line in Nouvelles alertes or En cours */
const extraOf = async (id: number) => {
  for (const tab of ['alertes_new', 'alertes_encours']) {
    const l: any = await call('suivi.list', suivi, { tab, pageSize: 500 });
    if (l.extra[id]) return l.extra[id];
  }
  return null;
};

/** The alert's calls up to the last one, which goes with the cancel message and its link; answers the link's code. */
async function cancelWithLink(id: number): Promise<string> {
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  const c: any = await call('suivi.customerMessage', suivi, { id, kind: 'cancel' });
  assert.match(c.token, /^[A-Za-z0-9]{10}$/);
  const r: any = await call('suivi.callResult', suivi, { id, result: 'no_answer', messageSentVia: 'whatsapp', note: withReactivationLink(c.text, `https://babyjoydz.net${c.path}`), reorderToken: c.token });
  assert.equal(r.cancelled?.tries, 3, 'the 3rd cancels it by itself');
  return c.token;
}

test('the message after the first call without an answer: the shop’s text with the parcel’s values, once per alert', async () => {
  const id = await alertAt('Sortie en livraison · Ne répond pas 1');
  const ref = (await one('SELECT ref FROM orders WHERE id = $1', [id])).ref;
  const m: any = await call('suivi.customerMessage', suivi, { id, kind: 'attempt' });
  assert.ok(m.text.includes(ref), 'the order number');
  assert.ok(!/\{[^}]+\}/.test(m.text), 'no {…} left for the customer');
  assert.equal(m.token, null, 'no link in the first message');
  assert.notEqual((await extraOf(id))?.msgSent, true);
  // « Occupé » with the message: the message is in the history, the next call goes without one
  await call('suivi.callResult', suivi, { id, result: 'busy', messageSentVia: 'whatsapp', note: m.text });
  const ev = await one(`SELECT from_value, to_value, note, user_id FROM order_events WHERE order_id = $1 AND kind = 'chat' AND to_value LIKE 'suivi_%' ORDER BY id DESC LIMIT 1`, [id]);
  assert.deepEqual([ev.from_value, ev.to_value, ev.note, Number(ev.user_id)], ['manual_whatsapp', 'suivi_attempt', m.text, suivi.session.profile.id]);
  assert.equal((await extraOf(id))?.msgSent, true);
  assert.equal((await extraOf(id))?.tries?.done, 0, '« Occupé » keeps the try (the locked rule)');
  // the shop writes its own texts (Suivi › Réglages); an agent cannot
  const admin = await as(EMAILS.admin);
  await call('suivi.messages.save', admin, { attempt: 'سلام {الاسم} {رقم_الطلب} {رابط_إعادة_التفعيل}', cancel: 'ألغي {رقم_الطلب}' });
  assert.ok(((await call('suivi.customerMessage', suivi, { id, kind: 'attempt' })) as any).text.endsWith(ref), 'a link written in the first message is left out');
  await assert.rejects(call('suivi.messages.save', suivi, { attempt: 'a', cancel: 'b' }));
  const got: any = await call('suivi.messages.get', admin, {});
  assert.equal(got.cancel, 'ألغي {رقم_الطلب}');
  assert.equal(got.defaults.cancel, DEFAULT_SUIVI_MESSAGES.cancel);
  await db.query(`DELETE FROM settings WHERE key = 'suiviMessages'`);
  // only on an alert
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery' WHERE id = $1`, [id]);
  await assert.rejects(call('suivi.customerMessage', suivi, { id, kind: 'attempt' }), /n’est pas en alerte/);
});

test('the last « Pas de réponse » goes with the cancel message and its link; a link that cannot work saves nothing', async () => {
  const id = await alertAt('Sortie en livraison · Ne répond pas 3');
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  const c: any = await call('suivi.customerMessage', suivi, { id, kind: 'cancel' });
  // the link left out of the text: refused, the call is not saved
  await assert.rejects(call('suivi.callResult', suivi, { id, result: 'no_answer', messageSentVia: 'sms', note: c.text, reorderToken: c.token }), /lien de réactivation/);
  assert.equal((await st(id)).follow_status, 'alert');
  assert.equal((await extraOf(id))?.tries?.done, 2);
  // another parcel's link: refused
  const other = await alertAt('Sortie en livraison · Ne répond pas 1');
  const o: any = await call('suivi.customerMessage', suivi, { id: other, kind: 'cancel' });
  await assert.rejects(call('suivi.callResult', suivi, { id, result: 'no_answer', messageSentVia: 'sms', note: `${c.text} ${o.path}`, reorderToken: o.token }), /nouveau lien/);
  const note = `${c.text}\nhttps://babyjoydz.net${c.path}`;
  const r: any = await call('suivi.callResult', suivi, { id, result: 'no_answer', messageSentVia: 'sms', note, reorderToken: c.token });
  assert.equal(r.cancelled?.tries, 3);
  const cancel = await one(`SELECT data->>'reorderHash' AS h, user_id FROM order_events WHERE order_id = $1 AND kind = 'follow_status' AND to_value = 'returning' ORDER BY id DESC LIMIT 1`, [id]);
  assert.equal(cancel.h, await reorderHash(c.token), 'the cancel keeps its link');
  assert.equal(Number(cancel.user_id), suivi.session.profile.id, 'in the agent’s name');
  assert.ok((await one('SELECT sent_at FROM reorder_links WHERE hash = $1', [cancel.h])).sent_at, 'the link went');
  const msg = await one(`SELECT from_value, to_value FROM order_events WHERE order_id = $1 AND kind = 'chat' AND to_value LIKE 'suivi_%' ORDER BY id DESC LIMIT 1`, [id]);
  assert.deepEqual([msg.from_value, msg.to_value], ['manual_sms', 'suivi_cancel']);
});

test('the link tapped while ZR still has the parcel: ZR is asked to deliver again; delivered, « Sauvé » paid to the agent who sent it', async () => {
  const id = await alertAt('Sortie en livraison · Ne répond pas 3');
  const ref = (await one('SELECT ref FROM orders WHERE id = $1', [id])).ref;
  const code = await cancelWithLink(id);
  assert.equal((await st(id)).follow_status, 'returning');
  const asked: string[] = [];
  const tap: any = await call('suivi.reactivateLink', await tapper((action, args) => (asked.push(action), zrTakes(action, args))), { code });
  assert.deepEqual(tap, { done: 'relivre', ref });
  assert.ok(asked.includes('claim'), 'the réclamation went to ZR');
  assert.deepEqual(await st(id), { follow_status: 'out_for_delivery', sub_status: 'alert_traitee' });
  const claim = await one(`SELECT reason, created_by FROM claims WHERE order_id = $1 ORDER BY id DESC LIMIT 1`, [id]);
  assert.deepEqual([claim.reason, Number(claim.created_by)], ['relivrer', suivi.session.profile.id], 'the réclamation in the agent’s name');
  // once
  assert.deepEqual(await call('suivi.reactivateLink', await tapper(zrTakes), { code }), { done: null });
  await deliver(id);
  const w = await one(`SELECT ${relivreSql('o')} AS back, ${relivreurSql('o')} AS paid FROM orders o WHERE o.id = $1`, [id]);
  assert.equal(w.back, true, '« Sauvé »');
  assert.equal(Number(w.paid), suivi.session.profile.id, 'paid to the agent who sent the link');
});

test('the link tapped when the parcel cannot be delivered again: a new order in Confirmation, not held back as its twin', async () => {
  // ZR sent it back already
  const id = await alertAt('Sortie en livraison · Ne répond pas 3');
  const old = await one('SELECT ref, phone FROM orders WHERE id = $1', [id]);
  const code = await cancelWithLink(id);
  await db.query(`UPDATE orders SET ext_status = 'Retour vers vendeur · Ne répond pas 3' WHERE id = $1`, [id]);
  const asked: string[] = [];
  const tap: any = await call('suivi.reactivateLink', await tapper((action, args) => (asked.push(action), zrTakes(action, args))), { code });
  assert.equal(tap.done, 'order');
  assert.ok(!asked.includes('claim'), 'nothing asked to ZR');
  const n = await one(`SELECT id, conf_status, came, internal_note, follow_status FROM orders WHERE ref = $1`, [tap.ref]);
  assert.deepEqual([n.conf_status, n.came, n.follow_status], ['new', 'reactivated', null]);
  assert.ok(String(n.internal_note).includes(old.ref));
  const products = (await db.query('SELECT product_id FROM order_items WHERE order_id = $1 AND product_id IS NOT NULL', [Number(n.id)])).map((r: any) => Number(r.product_id));
  assert.ok(products.length, 'the same products');
  assert.equal(await activeDuplicate(db, old.phone, products, Number(n.id)), null, 'the old parcel coming back is not its twin');
  assert.equal(await precedingDuplicate(db, Number(n.id)), null);
  // back on the road after all: the twin rule holds again
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery' WHERE id = $1`, [id]);
  assert.equal(await activeDuplicate(db, old.phone, products, Number(n.id)), old.ref);
  await db.query(`UPDATE orders SET follow_status = 'returning' WHERE id = $1`, [id]);
  // the order's path says where it came from
  const origin: any = await call('orders.origin', await as(EMAILS.admin), { id: Number(n.id) });
  assert.equal(origin.came, 'reactivated');
  assert.equal(origin.from?.ref, old.ref);
  // once
  assert.deepEqual(await call('suivi.reactivateLink', await tapper(zrTakes), { code }), { done: null });

  // ZR refuses the réclamation: a new order too, the old one keeps coming back
  const b = await alertAt('Sortie en livraison · Ne répond pas 3');
  const codeB = await cancelWithLink(b);
  const refused: any = await call(
    'suivi.reactivateLink',
    await tapper((action) => {
      if (action === 'claim') throw new Error('Colis déjà en retour');
      return null;
    }),
    { code: codeB },
  );
  assert.equal(refused.done, 'order');
  assert.equal((await st(b)).follow_status, 'returning');
});

test('a link that is not Suivi’s, or not sent: nothing happens', async () => {
  const id = await alertAt('Sortie en livraison · Ne répond pas 3');
  const c: any = await call('suivi.customerMessage', suivi, { id, kind: 'cancel' });
  // made, never sent with a cancel
  assert.deepEqual(await call('suivi.reactivateLink', await tapper(zrTakes), { code: c.token }), { done: null });
  assert.deepEqual(await call('suivi.reactivateLink', await tapper(zrTakes), { code: 'AAAAAAAAAA' }), { done: null });
  assert.equal((await st(id)).follow_status, 'alert');
  // the server only
  await assert.rejects(call('suivi.reactivateLink', suivi, { code: c.token }));
});
