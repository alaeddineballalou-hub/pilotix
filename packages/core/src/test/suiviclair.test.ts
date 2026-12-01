// Suivi · « Clair » (the owner's design 1, 25 Nov 2026): the counters over each alert list (and the filter they make),
// « Pas de réponse » / « Occupé » = one call each, « Rappel » = « Plus tard », a réclamation sent = « Attend ZR »;
// « Relivrer » sends the parcel back on the road (out of En cours), Résolu fills itself when the company delivers, a new
// alert from the company is a new alert to do, and so is a « Relivrer » the company refuses; « Client annule » sends
// the parcel back (Annulés; Swap shows only what ZR can still swap, since 1 Dec 2026: suivi-swap-tab.test.ts).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let suivi: Ctx;

before(async () => {
  ({ db, as } = await setup(320));
  suivi = await as(EMAILS.suivi);
});

const used: number[] = [];
/** a parcel on the road that just became an alert (nobody acted on it yet) */
async function freshAlert(kind?: string): Promise<number> {
  const co = kind ? Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = $1 LIMIT 1`, [kind]))[0]?.id ?? 0) : 0;
  const o = (await db.query(`SELECT id FROM sales o WHERE follow_status IN ('shipped','out_for_delivery','failed') AND shipped_at IS NOT NULL AND locked_by IS NULL AND NOT (id = ANY($1)) ORDER BY id LIMIT 1`, [used]))[0];
  const id = Number(o.id);
  used.push(id);
  // (hers: a suivi agent's lists are her own parcels and nobody's)
  await db.query(`UPDATE orders SET follow_status = 'alert', sub_status = NULL, follow_agent_id = $2${co ? ', company_id = $3' : ''} WHERE id = $1`, co ? [id, suivi.session.profile.id, co] : [id, suivi.session.profile.id]);
  await db.query(
    // (just now: some demo events are planned for later, and what the test does next comes after it)
    `INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at)
     VALUES ($1, NULL, 'follow_status', 'shipped', 'alert', 'Numéro erroné', now() - interval '1 second')`,
    [id],
  );
  return id;
}
const list = async (tab: string, extra: Record<string, unknown> = {}) => (await call('suivi.list', suivi, { tab, pageSize: 500, ...extra })) as any;
const ids = async (tab: string, extra: Record<string, unknown> = {}) => (await list(tab, extra)).rows.map((r: any) => r.id);

test('Nouvelles alertes: three counters over the whole list, and each one filters', async () => {
  const id = await freshAlert();
  const l = await list('alertes_new');
  assert.deepEqual(Object.keys(l.buckets).sort(), ['late', 'ok', 'soon']);
  assert.equal(l.buckets.late + l.buckets.soon + l.buckets.ok, l.total);
  const b = l.extra[id]?.bucket;
  assert.ok(['late', 'soon', 'ok'].includes(b));
  const only = await list('alertes_new', { bucket: b });
  assert.ok(only.rows.length > 0 && only.rows.every((r: any) => only.extra[r.id].bucket === b));
  assert.ok(only.rows.some((r: any) => r.id === id));
  // the counters do not move with the filter: they always count the whole list
  assert.deepEqual(only.buckets, l.buckets);
});

/** the parcel's calls moved back in time, as if Préférences › « Rappeler après » (60 min) had passed since */
const waited = (id: number, minutes = 61) => db.query(`UPDATE order_events SET at = at - make_interval(mins => $2) WHERE order_id = $1 AND kind = 'call'`, [id, minutes]);

test('« Pas de réponse » and « Occupé » are one call each; the alert moves to En cours with its last result', async () => {
  const id = await freshAlert();
  assert.ok((await ids('alertes_new')).includes(id));
  // (its alert started an hour and a half ago: the calls moved back below stay after it)
  await db.query(`UPDATE order_events SET at = now() - interval '90 minutes' WHERE order_id = $1 AND kind = 'follow_status' AND to_value = 'alert'`, [id]);
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  assert.ok(!(await ids('alertes_new')).includes(id));
  const l = await list('alertes_encours');
  const x = l.extra[id];
  assert.ok(x, 'in progress');
  assert.equal(x.last.key, 'no_answer');
  assert.equal(x.tries.done, 1, 'the call counts as a try');
  // the next call waits « Rappeler après »: « Plus tard », with its hour (the owner, 1 Dec 2026)
  assert.equal(x.bucket, 'later');
  assert.equal(x.nextTryAt, x.tries.nextAt);
  const calls = (await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND kind = 'call'`, [id]))[0].n;
  assert.equal(calls, 1);
  await waited(id);
  assert.equal((await list('alertes_encours')).extra[id].bucket, 'call', 'its hour came: to call again, by itself');
  await call('suivi.callResult', suivi, { id, result: 'busy' });
  assert.equal((await list('alertes_encours')).extra[id].last.key, 'busy');
});

test('« Pas de réponse » is the next try at once; the last one cancels the alert by itself; « Occupé » keeps the try', async () => {
  // (the owner, 1 Dec 2026, PX1528: three « Pas de réponse » in a minute stayed « 1/3 » — « it does not go to tentative 2
  // auto, and it should be canceled after 3 calls auto as well »)
  const kind = (await db.query(`SELECT kind FROM delivery_companies WHERE kind NOT IN ('zr', 'own') ORDER BY id LIMIT 1`))[0].kind;
  const id = await freshAlert(kind);
  await db.query(`UPDATE order_events SET at = now() - interval '5 hours' WHERE order_id = $1 AND kind = 'follow_status' AND to_value = 'alert'`, [id]);
  const tries = async () => (await list('alertes_encours')).extra[id]?.tries;
  const r1: any = await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  assert.equal(r1.cancelled, null);
  assert.equal((await tries()).done, 1);
  assert.deepEqual([r1.tries.done, r1.tries.need], [1, 3], 'the screen is told the try and the next call\'s hour');
  assert.ok(Date.parse(r1.tries.nextAt) > Date.now() + 55 * 60_000);
  // « count now + wait 60 min » (the owner's choice, 1 Dec 2026): pressed again at once, refused with the hour — three
  // presses in a minute never cancel a parcel
  await assert.rejects(call('suivi.callResult', suivi, { id, result: 'no_answer' }), /trop tôt — l’appel 2 se fait à partir de \d\d:\d\d/);
  await assert.rejects(call('suivi.callResult', suivi, { id, result: 'busy' }), /trop tôt/);
  assert.equal((await tries()).done, 1);
  await waited(id);
  // « Occupé »: the customer is there — the same try (call back), as in Confirmation
  await call('suivi.callResult', suivi, { id, result: 'busy' });
  assert.equal((await tries()).done, 1);
  // the phone button alone (no result written): no try either
  await call('orders.logCall', suivi, { id });
  assert.equal((await tries()).done, 1);
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  const t2 = await tries();
  assert.equal(t2.done, 2, 'tentative 2 at once, once the wait is over');
  assert.ok(t2.nextAt, 'when to call again (Préférences › « Rappeler après »)');
  await waited(id);
  // the third: the alert cancelled by itself, « Perdu · Injoignable après les appels » in the agent's name
  const r3: any = await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  assert.deepEqual(r3.cancelled, { tries: 3, swap: false });
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [id]))[0].follow_status, 'returning');
  const m = (await db.query(`SELECT user_id, from_value, to_value FROM order_events WHERE order_id = $1 AND kind = 'suivi_motif' ORDER BY id DESC LIMIT 1`, [id]))[0];
  assert.deepEqual([Number(m.user_id), m.from_value, m.to_value], [suivi.session.profile.id, 'lost', 'unreachable']);
  const ev = (await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'follow_status' ORDER BY id DESC LIMIT 1`, [id]))[0];
  assert.match(String(ev.note), /Perdu · Injoignable après les appels — annulée automatiquement après 3 appels sans réponse/);
  assert.ok(!(await ids('alertes_encours')).includes(id));
  assert.ok((await ids('annules')).includes(id), 'in Annulés');
  // no longer an alert: nothing more to write
  await assert.rejects(call('suivi.callResult', suivi, { id, result: 'no_answer' }), /n’est pas en alerte/);
});

test('« Rappel » at a day and hour: « Plus tard » until then', async () => {
  const id = await freshAlert();
  await assert.rejects(call('suivi.callResult', suivi, { id, result: 'callback', at: null }), /rappel/i);
  const at = new Date(Date.now() + 3 * 3_600_000).toISOString();
  await call('suivi.callResult', suivi, { id, result: 'callback', at });
  const l = await list('alertes_encours', { bucket: 'later' });
  assert.ok(l.rows.some((r: any) => r.id === id));
  assert.equal(l.extra[id].last.key, 'callback');
  assert.equal(l.extra[id].callbackAt, at);
});

test('a réclamation sent on an alert: En cours › « Attend ZR » until the company answers', async () => {
  const kind = (await db.query(`SELECT kind FROM delivery_companies WHERE kind <> 'own' ORDER BY id LIMIT 1`))[0]?.kind;
  const id = await freshAlert(kind);
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  const c: any = await call('suivi.claimCreate', suivi, { orderId: id, reason: 'other', message: 'Merci de rappeler le client', viaApi: false });
  await db.query(`UPDATE claims SET created_at = now() + interval '2 minutes' WHERE id = $1`, [c.id]);
  const l = await list('alertes_encours', { bucket: 'zr' });
  assert.ok(l.rows.some((r: any) => r.id === id), '« Attend ZR »');
  assert.equal(l.extra[id].last.key, 'claim');
  assert.ok(l.extra[id].tries.done >= 1, 'its calls still show');
});

test('« Relivrer »: back on the road, out of En cours; delivered, it is in Résolu', async () => {
  const id = await freshAlert();
  await call('suivi.callResult', suivi, { id, result: 'busy' });
  assert.ok((await ids('alertes_encours')).includes(id));
  const motifs: any = await call('suivi.motifs', suivi, {});
  const m = motifs.resolved.find((x: any) => x.on && !x.date) ?? motifs.resolved.find((x: any) => x.on);
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await call('suivi.resolve', suivi, { id, outcome: 'resolved', motif: m.key, date: m.date ? date : null, relance: false });
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [id]))[0].follow_status, 'out_for_delivery');
  assert.ok(!(await ids('alertes_encours')).includes(id), 'relivrée: no longer in En cours');
  assert.ok(!(await ids('alertes_new')).includes(id));
  const c: any = await call('suivi.counts', suivi, {});
  // the two lists hold every alert, nothing else
  assert.equal(c.alertes_new + c.alertes_encours, c.alertes);
  assert.equal((await list('alertes_encours')).total, c.alertes_encours);
  // the company delivers it: a « Commande sauvée » by réclamation (its counter since 30 Nov 2026: Réclamation · Swap ·
  // Toutes), saved by the suivi agent — nobody pressed anything
  await db.query(`UPDATE orders SET follow_status = 'delivered', delivered_at = now(), sub_status = NULL WHERE id = $1`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, at) SELECT $1, NULL, 'follow_status', 'out_for_delivery', 'delivered', max(at) + interval '1 minute' FROM order_events WHERE order_id = $1`, [id]);
  const r = await list('resolus');
  assert.ok(r.rows.some((x: any) => x.id === id));
  assert.equal(r.extra[id].bucket, 'reclamation');
  assert.equal(r.extra[id].savedBy, suivi.session.profile.name);
  assert.equal(r.buckets.all, r.total);
  assert.ok((await ids('resolus', { bucket: 'reclamation' })).includes(id));
  assert.ok(!(await ids('alertes_encours')).includes(id));
});

test('relivrée, then the company cancels it again: a new alert to do (Nouvelles alertes), its tries from zero', async () => {
  const id = await freshAlert();
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  const motifs: any = await call('suivi.motifs', suivi, {});
  const m = motifs.resolved.find((x: any) => x.on && !x.date) ?? motifs.resolved.find((x: any) => x.on);
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await call('suivi.resolve', suivi, { id, outcome: 'resolved', motif: m.key, date: m.date ? date : null, relance: false });
  // the company's news: « Commande annulée » (the sync writes it with nobody's name)
  await db.query(`UPDATE orders SET follow_status = 'alert', sub_status = NULL WHERE id = $1`, [id]);
  await db.query(
    `INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) SELECT $1, NULL, 'follow_status', 'out_for_delivery', 'alert', 'Commande annulée', max(at) + interval '1 minute' FROM order_events WHERE order_id = $1`,
    [id],
  );
  const l = await list('alertes_new');
  assert.ok(l.rows.some((r: any) => r.id === id), 'a new alert');
  assert.equal(l.extra[id].tries.done, 0);
  assert.ok(!(await ids('alertes_encours')).includes(id));
});

test('ZR refuses « Relivrer » at once (its API says no): an error, and the parcel never left its alert (calls kept)', async () => {
  // (the owner, 1 Dec 2026: « the réclamation goes from here, only after that it goes back to en livraison » — before,
  // the parcel left first and came back to Nouvelles alertes, its calls counted again)
  const id = await freshAlert('zr');
  await db.query(`UPDATE orders SET tracking = coalesce(tracking, 'ZR-REFUS-' || id) WHERE id = $1`, [id]);
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  // ZR's API answers no to the réclamation « relancer »
  const refusing = await as(EMAILS.suivi, { courier: async () => { throw new Error('Colis déjà clôturé chez ZR'); } } as any);
  const motifs: any = await call('suivi.motifs', suivi, {});
  const m = motifs.resolved.find((x: any) => x.on && !x.date) ?? motifs.resolved.find((x: any) => x.on);
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await assert.rejects(call('suivi.resolve', refusing, { id, outcome: 'resolved', motif: m.key, date: m.date ? date : null }), /n’a pas pris la réclamation : Colis déjà clôturé chez ZR\. Le colis reste en alerte/);
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [id]))[0].follow_status, 'alert');
  const l = await list('alertes_encours');
  assert.ok(l.rows.some((x: any) => x.id === id), 'still in Alertes en cours');
  assert.equal(l.extra[id].tries.done, 1, 'its call still counts');
  assert.ok(!(await ids('alertes_new')).includes(id));
  // ZR's answer is kept on the réclamation (the history says it)
  const c = (await db.query(`SELECT ext_id, ext_error FROM claims WHERE order_id = $1 AND reason = 'relivrer'`, [id]))[0];
  assert.equal(c.ext_id, null);
  assert.match(String(c.ext_error), /clôturé/);
});

test('a « Relivrer » réclamation marked « Perdue » (the company said no): the parcel is an alert again', async () => {
  const kind = (await db.query(`SELECT kind FROM delivery_companies WHERE kind NOT IN ('zr', 'own') ORDER BY id LIMIT 1`))[0]?.kind;
  const id = await freshAlert(kind);
  await call('suivi.callResult', suivi, { id, result: 'busy' });
  const motifs: any = await call('suivi.motifs', suivi, {});
  const m = motifs.resolved.find((x: any) => x.on && !x.date) ?? motifs.resolved.find((x: any) => x.on);
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  // « Relivrer » made its réclamation itself (since 1 Dec 2026: always)
  const r: any = await call('suivi.resolve', suivi, { id, outcome: 'resolved', motif: m.key, date: m.date ? date : null });
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [id]))[0].follow_status, 'out_for_delivery');
  assert.ok(r.claim?.id, 'its réclamation');
  await call('suivi.claimUpdate', suivi, { id: r.claim.id, status: 'lost', note: 'La société refuse de relivrer' });
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [id]))[0].follow_status, 'alert');
  const l = await list('alertes_new');
  assert.ok(l.rows.some((x: any) => x.id === id), 'a new alert to do');
  assert.match(l.extra[id].alertReason, /Relance refusée — La société refuse de relivrer/);
  // another réclamation lost on a parcel already an alert, or delivered: nothing moves
  const c2: any = await call('suivi.claimCreate', suivi, { orderId: id, reason: 'late', message: 'Colis en retard', viaApi: false });
  await call('suivi.claimUpdate', suivi, { id: c2.id, status: 'lost' });
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [id]))[0].follow_status, 'alert');
});

test('« Client annule » with a company that has no swap API: the parcel goes back — in Annulés « Client annulé », never in Swap', async () => {
  const kind = (await db.query(`SELECT kind FROM delivery_companies WHERE kind NOT IN ('zr') ORDER BY id LIMIT 1`))[0]?.kind;
  const id = await freshAlert(kind);
  await call('suivi.act', suivi, { id, action: 'cancel', by: 'client' });
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [id]))[0].follow_status, 'returning');
  // Swap: only what ZR can still swap (the owner, 1 Dec 2026); a swap by hand of a parcel coming back is « bientôt »
  const s = await list('swap');
  assert.ok(!s.rows.some((r: any) => r.id === id), 'not in Swap');
  assert.equal(s.buckets.all, s.total);
  // Suivi › Annulés: « Client annulé »
  const a = await list('annules');
  assert.ok(a.rows.some((r: any) => r.id === id), 'in Annulés');
  assert.equal(a.extra[id].cancelBy, 'client');
  assert.ok((await ids('annules', { bucket: 'client' })).includes(id));
});
