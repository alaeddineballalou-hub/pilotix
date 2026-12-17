// Paie et tarifs (owner, 7 Dec 2026): « only admins or the admin give him access can do it ». Besides the admin, the
// people he chose manage the pay — fee templates, who is on which, paying, and (an agency) the sellers' prices — in a
// store and in an agency alike. One list in the settings, edited by the admin in Paie et tarifs › Accès.
import type { Db } from '../db';
import { forbidden, type Ctx } from '../rpc';
import { getRaw } from './admin';

export const PAY_MANAGERS_KEY = 'payManagers';
export const NOT_PAY_BOSS = 'Accès refusé : seul l’administrateur (ou une personne qu’il a choisie) gère la paie';

export async function payManagers(db: Db): Promise<number[]> {
  const v = await getRaw<unknown>(db, PAY_MANAGERS_KEY, []);
  return Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
}
/** The admin, or a person he chose (never a marketer's space). */
export async function canManagePay(ctx: Ctx): Promise<boolean> {
  // (a marketing agency pays its people too, the owner's choices of 17 Dec 2026)
  return ctx.session.isAdmin || (await payManagers(ctx.db)).includes(ctx.session.profile.id);
}
export async function payBoss(ctx: Ctx) {
  if (!(await canManagePay(ctx))) throw forbidden(NOT_PAY_BOSS);
}
