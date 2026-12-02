// Suivi › Bloqué (the owner, 2 Dec 2026: « this in alert should go to new tab named blocked when something blocked we
// can't swap it until it's done annulé or done livré »): the customer received and paid, the company says « Annulé » or
// « En livraison », and the parcel's « Livré mais annulé » réclamation (delivpaid) is at the company, still open. One place
// for the list (suivi.ts) and for the actions that refuse such a parcel (suivi.ts, parcels.ts): the server says no, not
// only the screens.
import { Db } from '../db';
import { bad } from '../rpc';

/** a réclamation that is over: closed by the company, or by a person */
export const CLAIM_DONE = `('resolved', 'lost')`;

/** Where a parcel « Bloqué » can be: still with its company (on its way, an alert, coming back) */
export const HELD_FROM = ['shipped', 'out_for_delivery', 'failed', 'alert', 'returning', 'in_exchange'] as const;

/** its « Livré mais annulé » réclamation reached the company (its API took it, the note is on its parcel, or the team sent
 *  the message: `sent_at`) and is still open. One the company refused or never got blocks nothing: the parcel stays where
 *  it was (an alert stays an alert), like a « Relivrer » the company refused. */
export const HELD_SQL = (o: string) =>
  `EXISTS (SELECT 1 FROM claims hc WHERE hc.order_id = ${o}.id AND hc.reason = 'delivpaid' AND hc.sent_at IS NOT NULL AND hc.status NOT IN ${CLAIM_DONE})`;

/** An action on an alert (a call, « Relivrer », « Modifier », « Annuler », a swap, a request to the company) refuses a
 *  parcel « Bloqué »: its company answers the réclamation first (« Livré », or closed keeping « Annulé »). */
export async function refuseHeld(db: Db, id: number) {
  const r = (
    await db.query(
      `SELECT o.ref, co.name AS company FROM orders o LEFT JOIN delivery_companies co ON co.id = o.company_id
        WHERE o.id = $1 AND o.follow_status = ANY($2) AND ${HELD_SQL('o')}`,
      [id, [...HELD_FROM]],
    )
  )[0];
  if (r) throw bad(`${r.ref} est « Bloqué » : sa réclamation « Livré mais annulé » attend la réponse de ${r.company ?? 'la société'}. Rien d’autre tant qu’elle n’est pas finie (Suivi › Bloqué).`);
}
