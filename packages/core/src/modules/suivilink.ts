// Suivi › the customer the suivi cannot reach (the owner, 1 Dec 2026: « like confirmation after unsuccessful call in
// occupé or ne répond pas in suivi we send customized message … and after all the calls cancelled another message saying
// we cancel, if you wanna activate the order tick »).
// - Suivi › Réglages › « Messages au client »: the shop's two texts (suivi.messages.*). The agent sends the first one
//   from his own WhatsApp or SMS after the alert's first call without an answer (« Pas de réponse » or « Occupé »,
//   once), and the cancel one, with a one-time reactivation link, before the alert's last « Pas de réponse » cancels it
//   (suivi.callResult keeps the link's sha256 on the cancel's line).
// - The link tapped (the server's /r/<code>, after Confirmation's own links: reactivateSuiviLink): « relivrer if possible
//   if not open new order in confirmation ». ZR still has the parcel at its destination: the réclamation asks it to
//   deliver again, in the name of the agent who sent the link — delivered, the order is « Sauvé » and paid to him (« The
//   agent who sent it »), only when the message reached the company (the owner's locked rule). ZR no longer has it, ZR
//   refused, another company: a new order goes to Confirmation (« Réactivée par le client »), never held back as the
//   old one's twin while that one is coming back (orderduplicates.ts).
import {
  canSetFollow, CUSTOMER_MESSAGE_MAX, type CourierKind, customerMessageValues, DEFAULT_SUIVI_MESSAGES, fillCustomerMessage, isSwapSub, type Order,
  REACTIVATION_VAR, SWAP_API_KINDS, zrAtDestination,
} from '@pilotix/shared';
import { z } from 'zod';
import { anyUuid } from '../zodkit';
import { num } from '../db';
import { bad, Ctx, makeSession, proc, withActionLock } from '../rpc';
import { getSetting, setSetting } from '../settings';
import { KINDS } from '../couriers/kinds';
import { customerMessageOrder, messagePhoto, newReorderLink } from './noanswer';
import { ownAlertCtx } from './agencyscope';
import { addEvent, createOrder, FollowInput, getOrder, REORDER_CODE_RE, reorderHash, reorderLinkOrder, setFollow } from './orders';
import { getPrefs } from './prefs';
import { relanceClaim } from './suivi';
import { profileById } from './users';

const id = z.number().int().positive();
const Text = z.string().trim().min(1).max(CUSTOMER_MESSAGE_MAX);

/** What the customer's tap did: the company asked to deliver again ('relivre'), a new order in Confirmation ('order'),
 *  or nothing (`null`: not a Suivi link, a link already used, or one an earlier cancel's). */
export type SuiviLinkDone = { done: 'relivre' | 'order'; ref: string } | { done: null };

/** ZR still has the parcel at its destination and takes réclamations by its API: it can deliver it again. */
function stillThere(o: Order, kind: string | null): boolean {
  return (
    o.followStatus === 'returning' && !!o.shippedAt && !o.returnedAt && !!o.tracking && !isSwapSub(o.subStatus) &&
    !!kind && SWAP_API_KINDS.includes(kind) && !!KINDS[kind as CourierKind]?.claims && zrAtDestination(o.extStatus)
  );
}

/**
 * The customer tapped the link of Suivi's cancel message (see the top). Only the link of the parcel's last Suivi cancel
 * works, and only once.
 */
export async function reactivateSuiviLink(ctx: Ctx, code: string): Promise<SuiviLinkDone> {
  if (!REORDER_CODE_RE.test(code)) return { done: null };
  const orderId = await reorderLinkOrder(ctx.db, code);
  if (!orderId) return { done: null };
  const hash = await reorderHash(code);
  return withActionLock(ctx.db, `relink:${orderId}`, null, 'Réactivation déjà en cours', async () => {
    // the cancel that went with this link (its agent sent the message)
    const cancel = (
      await ctx.db.query(
        `SELECT id, user_id FROM order_events WHERE order_id = $1 AND kind = 'follow_status' AND data->>'reorderHash' = $2 ORDER BY id DESC LIMIT 1`,
        [orderId, hash],
      )
    )[0];
    if (!cancel) return { done: null };
    const newer = await ctx.db.query(
      `SELECT 1 FROM order_events WHERE order_id = $1 AND id > $2 AND kind = 'follow_status' AND data->>'reorderHash' IS NOT NULL LIMIT 1`,
      [orderId, cancel.id],
    );
    const used = await ctx.db.query(`SELECT 1 FROM order_events WHERE order_id = $1 AND data->>'relinkUsed' = $2 LIMIT 1`, [orderId, hash]);
    if (newer.length || used.length) return { done: null };
    const cur = await getOrder(ctx, orderId);
    const kind = cur.companyId ? ((await ctx.db.query('SELECT kind FROM delivery_companies WHERE id = $1', [cur.companyId]))[0]?.kind ?? null) : null;

    if (stillThere(cur, kind)) {
      // in the name of the agent who sent the message, when he still can act on it (else Pilotix's line: never paid)
      const agent = cancel.user_id ? await profileById(ctx.db, num(cancel.user_id)) : null;
      let actx: Ctx | null = agent ? { ...ctx, session: makeSession(agent) } : null;
      if (actx && !(canSetFollow(actx.session.roles, 'out_for_delivery') && (await getOrder(actx, orderId).then(() => true, () => false)))) actx = null;
      const said = `Le client a réactivé sa commande avec le lien du message${agent ? ` envoyé par ${agent.name}` : ''}`;
      const claim = await relanceClaim(actx ?? ctx, cur, 'Le client demande la livraison (il a réactivé sa commande)', '').catch(() => null);
      if (claim) {
        // the message reached the company: back on the road in the agent's name (« Sauvé » once delivered, his pay);
        // already a réclamation open there that the message could not go into: Pilotix's line, never « Sauvé »
        if (actx && claim.extId)
          await setFollow(actx, FollowInput.parse({ ids: [orderId], status: 'out_for_delivery', subStatus: 'alert_traitee', note: `${said} — à relivrer` }), { mark: { relink: true } });
        else
          await setFollow(
            ctx,
            FollowInput.parse({ ids: [orderId], status: 'out_for_delivery', subStatus: 'alert_traitee', note: `${said} — à relivrer${claim.extId ? '' : ` (${claim.companyName ?? 'la société'} : réclamation déjà ouverte, à vérifier depuis ${claim.ref})`}`.slice(0, 1000) }),
            { system: true, courier: true, by: 'Pilotix', expect: new Map([[orderId, 'returning']]) },
          );
        await addEvent(ctx.db, orderId, null, 'note', null, 'event', `${said} : ${claim.companyName ?? 'la société'} va le relivrer`.slice(0, 300), { relinkUsed: hash });
        ctx.emit({ type: 'order', id: orderId });
        return { done: 'relivre', ref: cur.ref };
      }
      // (the company did not take it: a new order, below)
    }

    // a new order in Confirmation: the same customer, the same products (« Dupliquer »'s copy), its prices of today
    const made = await createOrder(
      ctx,
      {
        customerName: cur.customerName, phone: cur.phone, phone2: cur.phone2, wilayaId: cur.wilayaId, commune: cur.commune, address: cur.address,
        isStopdesk: cur.isStopdesk, stopdeskId: cur.stopdeskId, companyId: cur.companyId, channel: cur.channel, source: cur.source,
        items: cur.items.map((i) => ({ productId: i.productId, variantId: i.variantId, qty: i.qty, unitPrice: i.unitPrice })),
        deliveryFee: cur.deliveryFee, discount: cur.discount, customerNote: cur.customerNote, deliveryNote: cur.deliveryNote,
        internalNote: `Réactivée par le client avec le lien du Suivi de ${cur.ref}`, confirm: false, isExchange: false,
      },
      ctx.db,
      { came: 'reactivated', by: 'Le client (lien du Suivi)', replaces: orderId },
    );
    await addEvent(ctx.db, made.id, null, 'note', null, 'event', `Le client a réactivé ${cur.ref} avec le lien du message du Suivi (son colis ne pouvait plus être relivré)`, { reactivatedFrom: orderId });
    await addEvent(ctx.db, orderId, null, 'note', null, 'event', `Le client a réactivé sa commande avec le lien du message : nouvelle commande ${made.ref} en Confirmation`, { relinkUsed: hash, reactivatedTo: made.id });
    ctx.emit({ type: 'order', id: orderId });
    return { done: 'order', ref: made.ref };
  });
}

/** The alert's message as the agent sends it (Suivi › Réglages' text with this parcel's values); the cancel one with a
 *  new one-time link, as Confirmation's (noanswer.ts › orders.customerMessage). */
async function suiviMessage(ctx: Ctx, orderId: number, kind: 'attempt' | 'cancel') {
  const o = await getOrder(ctx, orderId);
  if (o.followStatus !== 'alert') throw bad(`${o.ref} n’est pas en alerte`);
  const [texts, order] = await Promise.all([getSetting(ctx.db, 'suiviMessages'), customerMessageOrder(ctx.db, orderId)]);
  const values = customerMessageValues(order);
  const text = fillCustomerMessage(texts[kind] || DEFAULT_SUIVI_MESSAGES[kind], kind === 'attempt' ? { ...values, [REACTIVATION_VAR]: '' } : values);
  if (kind === 'attempt') return { text, token: null as string | null, path: null as string | null, url: null as string | null, photo: await messagePhoto(ctx, orderId) };
  const [link, photo] = await Promise.all([newReorderLink(ctx, orderId), messagePhoto(ctx, orderId)]);
  return { text, token: link.code as string | null, path: link.path as string | null, url: link.url, photo };
}

export const suiviLinkProcs = {
  /** Suivi › Réglages › « Messages au client »: the two texts, the calls before the cancel, the shop's name (preview). */
  'suivi.messages.get': proc([], z.object({}), async (ctx) => {
    const [texts, prefs, shop] = await Promise.all([getSetting(ctx.db, 'suiviMessages'), getPrefs(ctx.db), getSetting(ctx.db, 'shop')]);
    return {
      attempt: texts.attempt || DEFAULT_SUIVI_MESSAGES.attempt,
      cancel: texts.cancel || DEFAULT_SUIVI_MESSAGES.cancel,
      defaults: DEFAULT_SUIVI_MESSAGES,
      // (the first call without an answer)
      messageAtTry: 1,
      cancelAfterNoAnswer: prefs.suiviTries.calls,
      shopName: shop.name,
    };
  }),
  'suivi.messages.save': proc([], z.object({ attempt: Text, cancel: Text }), async (ctx, i) => {
    await setSetting(ctx.db, 'suiviMessages', { attempt: i.attempt, cancel: i.cancel }, ctx.session.profile.id);
    ctx.emit({ type: 'settings' });
    return { ok: true };
  }),
  /** One alert's message, as the suivi agent sends it from his own WhatsApp or SMS (see the top). */
  // (an agent manager: on an alert given to him only — agencyscope.ts › ownAlertCtx)
  'suivi.customerMessage': proc(['suivi', 'agent_manager'], z.object({ id, kind: z.enum(['attempt', 'cancel']), draft: anyUuid().optional() }), async (ctx, i) => suiviMessage(await ownAlertCtx(ctx, i.id), i.id, i.kind)),
  /** The cancel message's link tapped (apps/server, after Confirmation's links): read and run by the server only. */
  'suivi.reactivateLink': proc([], z.object({ code: z.string().max(20) }), (ctx, i) => reactivateSuiviLink(ctx, i.code)),
};
