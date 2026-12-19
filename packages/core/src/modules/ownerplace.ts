// One login that owns both sides (the owner, 19 Dec 2026: « yes but only if … the ownership is mine », « the same rules
// stay, the utilisateurs stay different, nothing gets mixed », « we can see them as long as the agency is mine: in the
// agency account it's like any account, when I press I can see everything in that account »). Each account is alone: the
// agency shows all its sellers, his own boutiques too; « Toutes les boutiques » puts together his boutiques and never an
// agency (« each one alone … I will be seeing things in double »; boutiquework.ts), so no list counts an order twice.
// - A person owns a store and the confirmation agency (or the marketer's space) that works for it; or both partners that
//   work for another seller's store. An e-mail has one place per store (profiles.email is unique there) and theirs is
//   taken: until now the partner's owner was left out of that store (« a déjà un compte dans … »).
// - The partner's owner now gets a second place in that store, beside the first: an account of its own there, the
//   partner's (agency_id), with the limits of any chief of a partner (agencyscope.ts). It never has the seller's rights,
//   and the seller's own place is not touched: two people as far as the store's lists, orders and money go.
// - Only the owner, and only while the same Pilotix account owns the other side: anyone else is refused as before, and
//   the second place is closed as soon as one of the two changes owner (platform/owner.ts syncs the links again).
// - The second place's e-mail is « <e-mail>#<partner's id>@pilotix.invalid »: the closed accounts' domain, so it is no
//   login, no Pilotix account and no place of the plan (the platform.logins trigger, accounts.ts › NO_ACCOUNT). The
//   person's e-mail stays in front: the partner's space knows its people in a store by it (personMailSql).
import { Db, num } from '../db';

/** The second place's e-mail in a store, for this partner. */
export const placeMail = (email: string, partnerId: number) => `${email.toLowerCase()}#${partnerId}@pilotix.invalid`;

/** The person's own e-mail, from the e-mail of their account in a store (a second place: what is before « # »). */
export const personMail = (mail: string) => mail.replace(/#\d+@pilotix\.invalid$/i, '');
/** The same in SQL, lower case, for a column of a store's profiles (never a value typed by someone). */
export const personMailSql = (col = 'email') => `regexp_replace(lower(${col}), '#[0-9]+@pilotix[.]invalid$', '')`;

/** A second place never opens anything by itself: no password fits it (accounts.ts › isUnusableHash). */
export const NO_PASSWORD = '!second-place';

/** A person's place in a store for a partner: the account they have there (null: to open), and the e-mail it carries. */
export interface PartnerPlace {
  id: number | null;
  email: string;
  second: boolean;
}

/**
 * The place this person of a partner has (or gets) in a store: theirs, under their own e-mail; a second one when the
 * e-mail is taken there by a side the same account owns too; null when it is someone else's side (refused).
 * `profileId`: their id in the partner's space, to find their place after their e-mail changed (null: by e-mail only).
 */
export async function partnerPlace(db: Db, o: { partnerId: number; storeId: number; email: string; profileId: number | null }): Promise<PartnerPlace | null> {
  const held = (await db.query('SELECT id, agency_id, active FROM profiles WHERE lower(email) = $1', [o.email]))[0];
  if (held && num(held.agency_id) === o.partnerId) return { id: num(held.id), email: o.email, second: false };
  const second = !!held;
  const email = second ? placeMail(o.email, o.partnerId) : o.email;
  if (second && !(await ownsBoth(db, o, { partnerId: held.agency_id === null || held.agency_id === undefined ? null : num(held.agency_id), active: !!held.active }, email))) return null;
  const mine = (
    await db.query('SELECT id FROM profiles WHERE agency_id = $1 AND (lower(email) = $2 OR agency_profile_id = $3) ORDER BY (lower(email) = $2) DESC, id LIMIT 1', [o.partnerId, email, o.profileId])
  )[0];
  return { id: mine ? num(mine.id) : null, email, second };
}

/**
 * Does this e-mail's account own the partner and the side that holds its e-mail in the store? That side: the store (its
 * own team, `partnerId` null) or another partner. The owner who gave that other partner away keeps the second place
 * (`second`, its e-mail) already opened there for this one: the other partner closed its own, and they do not lose their
 * sellers of this one. Nobody else gets one.
 */
async function ownsBoth(db: Db, o: { partnerId: number; storeId: number; email: string }, held: { partnerId: number | null; active: boolean }, second: string): Promise<boolean> {
  const r = (
    await db.query(
      `SELECT other.owner_account_id IS NOT NULL AND other.owner_account_id = me.owner_account_id AS both
         FROM platform.shops me
         JOIN platform.accounts a ON a.id = me.owner_account_id
         LEFT JOIN platform.shops other ON other.id = $2
        WHERE me.id = $1 AND lower(a.email) = $3`,
      [o.partnerId, held.partnerId ?? o.storeId, o.email],
    )
  )[0];
  // not the partner's owner
  if (!r) return false;
  if (r.both === true) return true;
  if (held.partnerId === null || held.active) return false;
  return !!(await db.query('SELECT 1 FROM profiles WHERE agency_id = $1 AND lower(email) = $2', [o.partnerId, second]))[0];
}
