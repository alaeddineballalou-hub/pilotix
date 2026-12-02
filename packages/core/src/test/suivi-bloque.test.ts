// Suivi › Bloqué (the owner, 2 Dec 2026): « for something encaissé but ZR said it's en livraison or annulé, do a
// réclamation », « this in alert should go to new tab named blocked: when something is blocked we can't swap it until
// it's done annulé or done livré », choice 5: the agent's « Livré mais annulé » button and Pilotix sending it by itself
// when ZR had the parcel « Encaissé ». A parcel whose « Livré mais annulé » réclamation (delivpaid) is open is in Bloqué
// only: never in Nouvelles alertes, Alertes en cours or Swap, until ZR says « Livré » or closes the réclamation.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { zrCashed } from '../modules/delivery';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let me: number;
let zr: number;

before(async () => {
  ({ db, as } = await setup(200));
  me = (await as(EMAILS.suivi)).session.profile.id;
  zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
});

let taken = 0;
/** confirmed orders with ZR, left the depot two days ago, in this status with these last words from ZR */
async function parcels(n: number, status: string, words: string): Promise<number[]> {
  const rows = await db.query(`SELECT id FROM orders WHERE conf_status = 'confirmed' AND NOT is_exchange ORDER BY id LIMIT $1 OFFSET $2`, [n, taken]);
  assert.equal(rows.length, n, 'enough confirmed orders in the demo');
  taken += n;
  const ids = rows.map((r: any) => Number(r.id));
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = $4, ext_status = $5, sub_status = NULL, tracking = 'ZR-BLK-' || id, ext_id = 'zr-uuid-' || id,
       shipped_at = now() - interval '2 days', taken_at = now() - interval '2 days', ext_status_at = now() - interval '1 hour',
       delivered_at = CASE WHEN $4 = 'delivered' THEN now() - interval '1 hour' END, returning_at = NULL, returned_at = NULL,
       livreur_id = NULL, follow_agent_id = $3, locked_by = NULL, cashed = false, fee_taken_at = NULL WHERE id = ANY($1)`,
    [ids, zr, me, status, words],
  );
  return ids;
}
/** ZR: its answers for the parcels, and the réclamations it is sent */
const sentClaims: any[] = [];
/** ZR's mock; `refuse`: its claims API answers with an error */
let refuse = false;
const zrSays = (words: [number, string, string][], email: string = EMAILS.suivi) =>
  as(email, {
    courier: async (action: string, args: any) => {
      if (action === 'track') return words.map(([id, key, status]) => ({ id, key, status, at: null }));
      if (action === 'claim') {
        if (refuse) throw new Error('ZR : catégorie refusée');
        return sentClaims.push(args.claim), { extId: `zr-claim-${sentClaims.length}`, extRef: args.claim.item.tracking, status: 'En attente de traitement', category: 'Mise à jour des situations' };
      }
      return [];
    },
    meta: async () => null,
    hashPassword: async (v: string) => v,
  } as any);
/** a suivi agent's « Actualiser » */
const sync = async (words: [number, string, string][]) => call('delivery.sync', await zrSays(words), { companyId: zr });
/** the server's own sync (the shop's admin) */
const serverSync = async (words: [number, string, string][]) => call('delivery.sync', await zrSays(words, EMAILS.admin), {});
const st = async (id: number) => (await db.query('SELECT follow_status FROM orders WHERE id = $1', [id]))[0].follow_status as string;
const listIds = async (tab: string) => (((await call('suivi.list', await as(EMAILS.suivi), { tab, page: 1, pageSize: 300 })) as any).rows as any[]).map((r) => Number(r.id));
const counts = async () => (await call('suivi.counts', await as(EMAILS.suivi), {})) as any;
const heldClaims = async (id: number) => db.query(`SELECT id, status, details, created_by FROM claims WHERE order_id = $1 AND reason = 'delivpaid' ORDER BY id`, [id]);

test('ZR had it « Encaissé », then says « Commande annulée »: the réclamation goes by itself, the parcel waits in Bloqué only', async () => {
  const [a] = await parcels(1, 'out_for_delivery', 'Sortie en livraison');
  await sync([[a, 'livre', 'Livré']]);
  await sync([[a, 'encaisse', 'Encaissé']]);
  assert.equal(await st(a), 'delivered');
  await sync([[a, 'sortie_en_livraison', 'Sortie en livraison · Commande annulée']]);
  assert.equal(await st(a), 'alert', 'it follows ZR, as every correction');
  // seen by an agent's « Actualiser »: its réclamation goes from the server's sync, in Pilotix's name (the review, 2 Dec)
  assert.deepEqual(await heldClaims(a), [], 'never in the name of the agent who pressed « Actualiser »');
  await serverSync([[a, 'sortie_en_livraison', 'Sortie en livraison · Commande annulée']]);
  const [c] = await heldClaims(a);
  assert.equal(c?.status, 'waiting', 'a « Livré mais annulé » réclamation, open');
  assert.equal(c.created_by, null, 'made by Pilotix, nobody’s work on the alert');
  // once per correction: the next syncs send nothing more
  await serverSync([[a, 'sortie_en_livraison', 'Sortie en livraison · Commande annulée']]);
  assert.equal((await heldClaims(a)).length, 1);
  // to ZR: its problem and the description only (the owner, 2 Dec 2026: « JUSTE DESCRIPTION »)
  const z = sentClaims[sentClaims.length - 1];
  assert.equal(z.reason, 'delivpaid');
  assert.equal(z.reasonText, 'Colis livré et payé');
  assert.match(z.description, /disait « Encaissé », puis « Sortie en livraison · Commande annulée »/);
  assert.doesNotMatch(z.description, /Commande PX|Client :|ZR-BLK/);
  // Bloqué only
  assert.ok((await listIds('held')).includes(a));
  for (const tab of ['alertes_new', 'alertes_encours', 'swap']) assert.ok(!(await listIds(tab)).includes(a), tab);
  assert.ok((await counts()).held >= 1);
  // ZR says « Livré » again: out of Bloqué, it is delivered
  await sync([[a, 'livre', 'Livré']]);
  assert.equal(await st(a), 'delivered');
  assert.ok(!(await listIds('held')).includes(a));
});

test('« Livré », then « Annulé » without « Encaissé »: no réclamation by itself (often the livreur’s mistake), a plain alert', async () => {
  const [b] = await parcels(1, 'out_for_delivery', 'Sortie en livraison');
  await sync([[b, 'livre', 'Livré']]);
  await sync([[b, 'sortie_en_livraison', 'Sortie en livraison · Commande annulée']]);
  assert.equal(await st(b), 'alert');
  await serverSync([[b, 'sortie_en_livraison', 'Sortie en livraison · Commande annulée']]);
  assert.deepEqual(await heldClaims(b), []);
  assert.ok(!(await listIds('held')).includes(b));
});

test('the agent’s « Livré mais annulé » on an alert: Bloqué until ZR closes it; kept « Annulé »: back with the alerts or in Swap', async () => {
  const [d] = await parcels(1, 'out_for_delivery', 'Sortie en livraison');
  await sync([[d, 'sortie_en_livraison', 'Sortie en livraison · Commande annulée']]);
  assert.equal(await st(d), 'alert');
  const before = new Set([...(await listIds('alertes_new')), ...(await listIds('alertes_encours')), ...(await listIds('swap'))]);
  assert.ok(before.has(d), 'an alert, or in Swap, before');
  const agent = await zrSays([]);
  const made: any = await call('suivi.claimCreate', agent, { orderId: d, reason: 'delivpaid', details: 'Le client a reçu le colis et l’a payé. J’ai appelé le bureau et le client.', message: 'Bonjour…' });
  assert.equal(made.reason, 'delivpaid');
  assert.equal(sentClaims[sentClaims.length - 1].description, 'Le client a reçu le colis et l’a payé. J’ai appelé le bureau et le client.');
  assert.ok((await listIds('held')).includes(d));
  for (const tab of ['alertes_new', 'alertes_encours', 'swap']) assert.ok(!(await listIds(tab)).includes(d), tab);
  // ZR closes it keeping « Annulé »: no longer blocked
  await db.query(`UPDATE claims SET status = 'resolved' WHERE id = $1`, [made.id]);
  assert.ok(!(await listIds('held')).includes(d));
  const after = new Set([...(await listIds('alertes_new')), ...(await listIds('alertes_encours')), ...(await listIds('swap'))]);
  assert.ok(after.has(d), 'back with the alerts, or in Swap');
});

test('the line of Bloqué: its réclamation, ZR’s state, and « late » after 48 h without an answer', async () => {
  const [e] = await parcels(1, 'alert', 'Sortie en livraison · Commande annulée');
  const made: any = await call('suivi.claimCreate', await zrSays([]), { orderId: e, reason: 'delivpaid', details: 'Payé au livreur', message: 'Bonjour…' });
  const res = (await call('suivi.list', await as(EMAILS.suivi), { tab: 'held', page: 1, pageSize: 300 })) as any;
  const x = res.extra[e];
  assert.equal(x.held.ref, made.ref);
  assert.equal(x.held.late, false);
  assert.equal(x.bucket, 'wait');
  await db.query(`UPDATE claims SET created_at = now() - interval '3 days', sent_at = now() - interval '3 days' WHERE id = $1`, [made.id]);
  const late = (await call('suivi.list', await as(EMAILS.suivi), { tab: 'held', page: 1, pageSize: 300, bucket: 'late' })) as any;
  assert.ok((late.rows as any[]).some((r) => Number(r.id) === e));
  assert.equal(late.extra[e].held.late, true);
});

test('only ZR’s own « Encaissé » / « Recouvert »: never another company’s « Livré non encaissé » (the review, 2 Dec 2026)', () => {
  assert.equal(zrCashed('zr', 'Encaissé'), true);
  assert.equal(zrCashed('zr', 'Recouvert'), true);
  assert.equal(zrCashed('zr', 'Livré'), false);
  assert.equal(zrCashed('ecotrack', 'Livre non encaissé'), false, 'EcoTrack: delivered, the money not collected yet');
  assert.equal(zrCashed('zr', 'Livre non encaissé'), false);
  assert.equal(zrCashed('procolis', 'Livrée [ Encaisser ]'), false);
  assert.equal(zrCashed('yalidine', 'Encaissé'), false, 'ZR only');
});

test('a « Livré mais annulé » ZR refused: nothing is blocked, the alert stays (like a « Relivrer » refused)', async () => {
  const [f] = await parcels(1, 'alert', 'Sortie en livraison · Commande annulée');
  refuse = true;
  try {
    const made: any = await call('suivi.claimCreate', await zrSays([]), { orderId: f, reason: 'delivpaid', details: 'Payé au livreur', message: 'Bonjour…' });
    assert.ok(made.extError, 'ZR’s refusal is kept on the réclamation');
  } finally {
    refuse = false;
  }
  assert.ok(!(await listIds('held')).includes(f), 'not Bloqué: ZR never got it');
  const alerts = new Set([...(await listIds('alertes_new')), ...(await listIds('alertes_encours')), ...(await listIds('swap'))]);
  assert.ok(alerts.has(f), 'still with the alerts (or in Swap)');
});

test('the server refuses every action on a parcel « Bloqué » (swap, Relivrer, a call, Annuler); « Alerte suivante » skips it', async () => {
  const [g] = await parcels(1, 'alert', 'Sortie en livraison · Commande annulée');
  // its alert the oldest of this agent's: « Alerte suivante » would give it first
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', 'Commande annulée', now() - interval '30 days')`, [g]);
  const alertsBefore = (await counts()).alertes;
  await call('suivi.claimCreate', await zrSays([]), { orderId: g, reason: 'delivpaid', details: 'Le client a payé', message: 'Bonjour…' });
  assert.ok((await listIds('held')).includes(g));
  assert.equal((await counts()).alertes, alertsBefore - 1, 'counted in Bloqué only, not in « Alertes »');
  const agent = await zrSays([]);
  // (any other order: the refusal comes before the new order is looked at)
  const to = Number((await db.query(`SELECT id FROM orders WHERE id <> $1 AND shipped_at IS NULL ORDER BY id DESC LIMIT 1`, [g]))[0].id);
  await assert.rejects(call('suivi.swap', agent, { fromId: g, toId: to }), /Bloqué/);
  await assert.rejects(call('suivi.resolve', agent, { id: g, outcome: 'resolved', motif: 'joint' }), /Bloqué/);
  await assert.rejects(call('suivi.resolve', agent, { id: g, outcome: 'lost', motif: 'refus', swapTo: to }), /Bloqué/);
  await assert.rejects(call('suivi.callResult', agent, { id: g, result: 'no_answer' }), /Bloqué/);
  await assert.rejects(call('suivi.act', agent, { id: g, action: 'cancel', by: 'client' }), /Bloqué/);
  assert.equal(await st(g), 'alert', 'nothing moved');
  const next: any = await call('suivi.next', agent, { skip: [] });
  assert.notEqual(next.id, g, '« Alerte suivante » never gives a parcel « Bloqué »');
  if (next.id) await call('suivi.release', agent, { id: next.id });
});
