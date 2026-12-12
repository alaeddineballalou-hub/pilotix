// SAV tickets follow their exchange parcel by themselves:
//  - parcel delivered (or exchanged)          → ticket "Livré"
//  - parcel came back and was scanned at the depot ("Retournée") → ticket "Annulé"
// Called after every delivery status change and before SAV pages read tickets.
import { Db } from '../db';

/**
 * The SAV parcels that bring nothing back: a « Pièce ou article manquant » exchange (kind `parts`) sends the parts or
 * the missing article, and the customer keeps what he has. One rule for all of Pilotix: the delivery company gets an
 * ordinary parcel (never its exchange, never « take the old product back »: on 12 Dec 2026 SAV-0001's parts would have
 * gone to ZR as an exchange of the 2 bikes), the depot prints no return label, the livreur brings nothing back.
 * `order`: the SQL name of the order row (`o`).
 */
/** A parts parcel brings nothing back: its own kind (164_exchange_tickets, kept when its ticket lets it go), else its
 *  ticket's (a parcel linked before that step). */
export const nothingBackSql = (order: string) =>
  `(${order}.sav_ex_kind = 'parts' OR EXISTS (SELECT 1 FROM complaints k WHERE k.exchange_order_id = ${order}.id AND k.exchange_kind = 'parts'))`;

const ACTIVE = `c.status IN ('open','progress')`;

export async function settleTickets(db: Db, userId: number | null) {
  const rows = await db.query(
    `SELECT c.id, c.notes, ex.ref, ex.follow_status FROM complaints c JOIN orders ex ON ex.id = c.exchange_order_id
     WHERE ${ACTIVE} AND ex.follow_status IN ('delivered','exchanged','returned')`,
  );
  for (const r of rows) {
    const done = r.follow_status === 'returned' ? 'closed' : 'resolved';
    const notes = typeof r.notes === 'string' ? JSON.parse(r.notes) : r.notes ?? [];
    notes.push({
      at: new Date().toISOString(),
      userId,
      text: done === 'resolved' ? `Échange ${r.ref} livré au client` : `Colis ${r.ref} retourné et scanné au dépôt : ticket annulé`,
      status: done,
    });
    await db.query(`UPDATE complaints SET status=$2, resolved_at=now(), updated_at=now(), notes=$3 WHERE id=$1`, [r.id, done, JSON.stringify(notes)]);
  }
  return rows.length;
}
