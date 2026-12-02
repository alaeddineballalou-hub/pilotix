// What became of a lead: confirmed, refused by a real client, an attack, a duplicate, or still to call. One rule for
// Confirmation › Statistiques (confirmation.ts) and Publicité's « Qualité des leads » (ads.ts). A leaf module (only
// pilotlearn's reason words and carts' leaf): ads.ts is loaded while orders.ts is still loading, so it cannot read
// confirmation.ts. Also why an order was lost at the confirmation (Terminé › Annulé, lostKind).
import { reasonCode } from './pilotlearn';
import { CART_CAME } from './carts';
import { CONF_CONFIRMED, type LostType } from '@pilotix/shared';

/** written by setConf (orders.ts) when the shop cancels after N calls with no answer: the same French words everywhere */
export const AUTO_NO_ANSWER = /Annulée automatiquement après \d+ appels sans réponse/;
/**
 * « Client ne répond pas » picked by a person (Confirmées › Statistiques › « Changer le motif », the owner, 2 Dec 2026):
 * the same type as Pilotix's cancel after the calls. Its words come first in the note (confirmation.ts › fixLost).
 */
export const NO_ANSWER_HAND = /^\s*client ne répond pas(\s+[—–-]\s|\s*$)/i;
/** cancelled because the client never answered: after the calls (Pilotix), or said so by a person */
export const noAnswerNote = (note: string | null | undefined) => AUTO_NO_ANSWER.test(note ?? '') || NO_ANSWER_HAND.test(note ?? '');
export const CONFIRMED_LIKE: string[] = [...CONF_CONFIRMED];
export type Lead = 'pending' | 'confirmed' | 'refused' | 'attack' | 'duplicate';

/**
 * The kind of attack, or null. An attack is never the team's fault: a fake (also a cancel where the client says he never
 * ordered, or a competitor), a wrong number, or an order cancelled after N calls with no answer.
 */
export function attackOf(status: string, note: string | null | undefined): 'fake' | 'wrong' | 'noAnswer' | null {
  if (status === 'fake') return 'fake';
  if (status === 'wrong_number') return 'wrong';
  if (status !== 'cancelled') return null;
  if (noAnswerNote(note)) return 'noAnswer';
  const code = reasonCode(note);
  return code === 'not_ordered' || code === 'competitor' ? 'fake' : null;
}

/** What became of a lead. */
export function leadOf(status: string, note: string | null | undefined): Lead {
  if (CONFIRMED_LIKE.includes(status)) return 'confirmed';
  if (status === 'duplicate') return 'duplicate';
  if (attackOf(status, note)) return 'attack';
  if (status === 'cancelled') return 'refused';
  return 'pending';
}

/** pilotlearn's reason codes → the cancel reasons agents pick (CANCEL_REASONS); none → 'none' (no reason written) */
const REASON_OF: Record<string, string> = { price: 'price', fee: 'fee', elsewhere: 'elsewhere', not_ordered: 'not_ordered', slow: 'too_long', mind: 'changed_mind', not_serious: 'not_serious' };
/** The cancel reason an agent picked (CANCEL_REASONS, in any language: the label is the note's first words), or 'none'. */
export function cancelReason(note: string | null | undefined): string {
  const label = note?.split(' — ', 1)[0].trim();
  if (label && /^(panier abandonné|abandoned cart|سلة متروكة)$/iu.test(label)) return 'abandoned_cart';
  const code = reasonCode(note);
  return code === null ? 'none' : REASON_OF[code] ?? 'other';
}

/**
 * Why an order was lost at the confirmation, the owner's 4 types (1 Dec 2026), each with its reason (LOST_FAKE,
 * LOST_CLIENT): a duplicate stays a duplicate (its client's other order goes on); an abandoned cart is always
 * « Panier abandonné », whatever happened to it; a wrong number, « n'a pas commandé » and a competitor are « Fake »; an
 * order cancelled after the calls with no answer is « Client ne répond pas »; every other cancel is a real client who
 * said no (« Client annule »), with the reason he gave. Read from the order's status, the note of the change that put
 * it there (its first words are the reason picked, in any language) and where the order came from (`came`).
 */
export function lostKind(status: string, note: string | null | undefined, came: string | null | undefined): { type: LostType; reason: string } {
  if (status === 'duplicate') return { type: 'duplicate', reason: 'duplicate' };
  if (CART_CAME.includes(String(came ?? '')) || cancelReason(note) === 'abandoned_cart') return { type: 'cart', reason: 'abandoned_cart' };
  if (status === 'wrong_number') return { type: 'fake', reason: 'wrong_number' };
  // « 🕵️ Concurrent » starts with the spy in every language (FAKE_REASONS)
  const code = /^\s*🕵/u.test(note ?? '') ? 'competitor' : reasonCode(note);
  if (status === 'fake') return { type: 'fake', reason: code === 'competitor' || code === 'not_ordered' ? code : 'fake' };
  if (noAnswerNote(note)) return { type: 'noAnswer', reason: 'no_answer' };
  if (code === 'competitor' || code === 'not_ordered') return { type: 'fake', reason: code };
  return { type: 'client', reason: cancelReason(note) };
}

/**
 * What the team wrote when it cancelled: the note after the reason picked (« Autre — il a trouvé moins cher » → « il a
 * trouvé moins cher »). Nothing for a cancel after the calls with no answer: its words are Pilotix's (and the message
 * sent to the client), not the team's.
 */
export function teamNote(note: string | null | undefined): string | null {
  if (!note || AUTO_NO_ANSWER.test(note)) return null;
  const rest = note.split(' — ').slice(1).join(' — ').trim();
  return rest || null;
}
