// One parcel at its courier (ZR Express), seen and changed from Pilotix: the courier's journey (each status, hub, who),
// the SMS it sent the customer, its livreur, the customer's return risk, and modification requests — price, home ↔
// stop desk, address / commune, phone — sent to the courier, followed, and applied to the order once the courier
// accepts. In the browser preview the courier is simulated from Pilotix's own data.
import { CourierKind, FOLLOW_DELIVERED, FOLLOW_FINAL, FollowStatus, normalizePhone, ORDER_LIMITS, ORDER_TEAM, origOf, PARCEL_LIMITS, PARCEL_TEAM, WILAYAS } from '@pilotix/shared';
import { z } from 'zod';
import { word } from '../couriers/demo';
import { KINDS } from '../couriers/kinds';
import type { ChangeInput, ChangeState, ParcelInfo } from '../couriers/types';
import { Db, iso, isoOrNull, num, numOrNull } from '../db';
import { bad, Ctx, forbidden, hasRole, notFound, proc, withActionLock } from '../rpc';
import { ownAlertCtx } from './agencyscope';
import { addEvent, FollowInput, readOrig, serviceIds, setCourierCost, setFollow, upsellFor } from './orders';
import { reportWrongQty } from './faults';
import { SUB_MODIFIED } from '../couriers/alertstart';
import { refuseHeld } from './held';

const id = z.number().int().positive();
const isDemo = (ctx: Ctx) => !ctx.server;
const courier = (ctx: Ctx, action: string, args: Record<string, unknown>) => ctx.server!.courier(action, args, ctx);
const parseJson = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v ?? {});
const wilayaName = (w: number | null | undefined) => (w ? WILAYAS[w - 1] ?? String(w) : '');

export type ChangeKind = 'amount' | 'delivery' | 'address' | 'phone';
/** What a request changes, as shown (and applied to the order once accepted). */
export interface ChangeValues {
  amount?: number;
  stopdesk?: boolean;
  stopdeskId?: number | null;
  stopdeskName?: string | null;
  wilayaId?: number;
  commune?: string;
  address?: string;
  phone?: string;
  phone2?: string | null;
  /** « Mauvaise quantité »: the order's lines and their pieces (before: what was sent on the order; after: what the
   *  customer got — 0 takes the line off) */
  items?: { id: number; name: string; qty: number }[];
}
export interface ParcelChange {
  id: number;
  kind: ChangeKind;
  old: ChangeValues;
  new: ChangeValues;
  /** pending (waiting for the courier) · approved (applied to the order) · refused · cancelled · failed (not sent) */
  status: 'pending' | 'approved' | 'refused' | 'cancelled' | 'failed';
  answer: string | null;
  error: string | null;
  note: string | null;
  createdAt: string;
  createdBy: string | null;
  decidedAt: string | null;
}

const toChange = (r: any): ParcelChange => ({
  id: num(r.id),
  kind: r.kind,
  old: parseJson(r.old),
  new: parseJson(r.new),
  status: r.status,
  answer: r.answer ?? null,
  error: r.error ?? null,
  note: r.note ?? null,
  createdAt: iso(r.created_at),
  createdBy: r.created_by_name ?? null,
  decidedAt: isoOrNull(r.decided_at),
});
const CHANGES_SQL = `SELECT ch.*, p.name AS created_by_name FROM parcel_changes ch LEFT JOIN profiles p ON p.id = ch.created_by`;

/** The order and its courier, when the courier gives its services from Pilotix (ZR) and the parcel was sent to it. */
async function parcelOf(db: Db, orderId: number) {
  const o = (
    await db.query(
      `SELECT o.id, o.ref, o.tracking, o.ext_id, o.ext_status, o.ext_status_at, o.follow_status, o.company_id, o.phone, o.phone2, o.wilaya_id, o.commune,
         o.address, o.is_stopdesk, o.stopdesk_id, o.subtotal, o.delivery_fee, o.discount, o.total, o.shipped_at, o.taken_at, o.created_at, o.customer_name,
         c.kind, c.name AS company_name, c.credentials, sd.name AS sd_name, sd.ext_id AS sd_ext
       FROM orders o LEFT JOIN delivery_companies c ON c.id = o.company_id LEFT JOIN stopdesks sd ON sd.id = o.stopdesk_id WHERE o.id = $1`,
      [orderId],
    )
  )[0];
  if (!o) throw notFound('Commande introuvable');
  return o;
}
const servesFrom = (o: any) => !!o.tracking && !!o.company_id && !!(KINDS[o.kind as CourierKind]?.zr || KINDS[o.kind as CourierKind]?.parcel);
/** ZR's state can say « not locked » for a parcel it already has (out for delivery, « Commune erronée »: PX1312,
 *  27 Nov 2026): once ZR said it has the parcel (taken_at), never « Pas encore enlevé » — a change then goes as a
 *  modification request (couriers/zr.ts › changeRequest), with its quota shown — and its wilaya kept (zrOtherWilaya). */
export const takenNotDirect = <T extends { direct?: boolean; sameWilayaOnly?: boolean }>(o: { kind?: unknown; taken_at?: unknown }, info: T): T =>
  info.direct && o.taken_at && KINDS[o.kind as CourierKind]?.zr ? { ...info, direct: false, sameWilayaOnly: true } : info;
/** What else can be done from Pilotix with this parcel's courier (buttons of the parcel page). */
const capsOf = (o: any) => {
  const k = o.kind ? KINDS[o.kind as CourierKind] : undefined;
  const on = !!o.tracking && !!o.company_id && !!k?.api;
  return { askReturn: on && !!k?.askReturn, retry: on && !!k?.retry, note: on && !!k?.note, cancel: on && !!k?.cancel, zr: on && !!k?.zr };
};

// ---------------------------------------------------------------- the preview: ZR simulated from Pilotix's data
const LIVREURS = [
  ['Rachid', 'Benali', '0555 41 22 87'],
  ['Yacine', 'Hamadi', '0661 30 18 54'],
  ['Sofiane', 'Merabet', '0770 92 45 13'],
  ['Walid', 'Kaci', '0557 64 08 39'],
];
const STEP_COLOR: Partial<Record<FollowStatus, string>> = { prepared: '#94a3b8', shipped: '#3b82f6', out_for_delivery: '#f59e0b', failed: '#ef4444', alert: '#ef4444', delivered: '#16a34a', returning: '#ef4444', returned: '#7c3aed' };

async function demoInfo(db: Db, o: any): Promise<ParcelInfo> {
  const kind = o.kind as CourierKind;
  const isZr = !!KINDS[kind]?.zr;
  const co = String(o.company_name ?? 'la société');
  const ev = await db.query(`SELECT kind, to_value, note, at FROM order_events WHERE order_id = $1 AND kind IN ('follow_status','company') ORDER BY at`, [o.id]);
  const f = o.follow_status as FollowStatus | null;
  const hub = (w: number) => (isZr ? `Agence ZR ${wilayaName(w)}` : `${co} ${wilayaName(w)}`);
  const history: ParcelInfo['history'] = [];
  const sent = ev.find((e: any) => e.kind === 'company' && /suivi/.test(e.note ?? ''));
  if (sent) history.push({ at: iso(sent.at), status: word(kind, 'prepared'), color: STEP_COLOR.prepared!, hub: null, by: null, comment: null, situations: [] });
  for (const e of ev.filter((x: any) => x.kind === 'follow_status' && ['shipped', 'out_for_delivery', 'failed', 'delivered', 'returning', 'returned'].includes(x.to_value))) {
    const s = e.to_value as FollowStatus;
    const at = iso(e.at);
    history.push({
      at,
      status: word(kind, s).split(' · ')[0],
      color: STEP_COLOR[s] ?? null,
      hub: s === 'shipped' ? (isZr ? 'Centre de tri ZR Alger' : `${co} Alger`) : hub(num(o.wilaya_id)),
      by: s === 'out_for_delivery' || s === 'failed' || s === 'delivered' ? LIVREURS[num(o.id) % LIVREURS.length].slice(0, 2).join(' ') : null,
      comment: s === 'failed' ? e.note ?? null : null,
      situations: s === 'failed' ? [{ name: 'Client injoignable', at: new Date(Date.parse(at) + 15 * 60_000).toISOString() }] : [],
    });
  }
  history.sort((a, b) => b.at.localeCompare(a.at));
  // what Pilotix knows of the customer across its orders: the courier's return meter, in the preview
  const past = (await db.query(`SELECT follow_status FROM orders WHERE phone = $1 AND id <> $2 AND follow_status = ANY($3)`, [o.phone, o.id, ['delivered', 'returned', 'returning', 'exchanged']])).map((r: any) => r.follow_status);
  const returns = past.filter((s: string) => s === 'returned' || s === 'returning').length;
  const orders = past.length + 1;
  const score = Math.round((returns / orders) * 100);
  const onRoad = !!f && !FOLLOW_FINAL.includes(f) && f !== 'returning';
  const changes = await db.query(`SELECT kind, status FROM parcel_changes WHERE order_id = $1`, [o.id]);
  const lv = LIVREURS[num(o.id) % LIVREURS.length];
  const shippedAt = o.shipped_at ? Date.parse(new Date(o.shipped_at).toISOString()) : null;
  // the preview: the office holding it is one of the company's bureaus of its wilaya (« Modifier » marks it « le colis y est »)
  const desk = (await db.query('SELECT ext_id, name FROM stopdesks WHERE company_id = $1 AND wilaya_id = $2 AND gone_at IS NULL ORDER BY name LIMIT 1', [o.company_id, num(o.wilaya_id)]))[0];
  const sms: ParcelInfo['sms'] = [];
  if (!isZr) {
    // another company in the preview: its journey and what can still be changed (directly, before pickup)
    const before = !f || f === 'prepared' || f === 'to_prepare';
    const words = (o.ext_status && o.ext_status !== f ? String(o.ext_status) : f ? word(kind, f) : '').split(' · ');
    return {
      state: words[0] || null,
      color: f ? STEP_COLOR[f] ?? null : null,
      situation: words[1] ?? null,
      livreur: null,
      risk: null,
      canModify: before && !!KINDS[kind]?.change,
      canChangePhone: before && !!KINDS[kind]?.change,
      direct: true,
      pendingChange: false,
      modifications: null,
      modificationLimit: null,
      phoneChanges: null,
      phoneChangeLimit: null,
      phoneChangePrice: null,
      delivery: { type: o.is_stopdesk ? 'pickup-point' : 'home', hub: o.is_stopdesk ? o.sd_name ?? null : null, city: wilayaName(num(o.wilaya_id)), district: o.commune ?? null, street: o.address ?? null },
      amount: num(o.total),
      deliveryPrice: null,
      returnPrice: null,
      swap: null,
      history,
      sms: [],
    };
  }
  if (shippedAt) sms.push({ at: new Date(shippedAt + 40 * 60_000).toISOString(), phone: o.phone, message: `ZR Express : votre commande ${o.ref} est en route. Suivi ${o.tracking}.`, status: 'delivered' });
  const out = ev.find((e: any) => e.kind === 'follow_status' && e.to_value === 'out_for_delivery');
  if (out) sms.push({ at: iso(out.at), phone: o.phone, message: `ZR Express : votre colis ${o.tracking} arrive aujourd’hui. Livreur ${lv[0]} : ${lv[2]}.`, status: 'delivered' });
  sms.sort((a, b) => b.at.localeCompare(a.at));
  // the courier's words, « state · situation » (a word that is only our status, as « alert », is not the courier's)
  const words = (o.ext_status && o.ext_status !== f ? String(o.ext_status) : f ? word(kind, f) : '').split(' · ');
  return {
    state: words[0] || null,
    color: f ? STEP_COLOR[f] ?? null : null,
    situation: words[1] ?? (f === 'failed' || f === 'alert' ? 'Client injoignable' : null),
    livreur: f && ['out_for_delivery', 'failed', 'delivered', 'alert'].includes(f) ? { name: `${lv[0]} ${lv[1]}`, phone: lv[2], hub: hub(num(o.wilaya_id)) } : null,
    // the office holding it (the preview: its wilaya's, with a made-up number)
    office: f && (OFFICE_WHEN as readonly string[]).includes(f) ? { name: desk?.name ?? hub(num(o.wilaya_id)), phones: [`0555${String(100000 + num(o.wilaya_id) * 1111).slice(-6)}`], hubId: desk?.ext_id ?? null } : null,
    risk: { score, level: score >= 40 ? 'high' : score >= 15 ? 'medium' : 'low', orders, returns },
    canModify: onRoad,
    canChangePhone: onRoad,
    // ZR's requests keep the parcel's wilaya (couriers/zr.ts › zrOtherWilaya)
    sameWilayaOnly: onRoad,
    pendingChange: changes.some((c: any) => c.status === 'pending' && c.kind !== 'phone'),
    modifications: changes.filter((c: any) => c.kind !== 'phone' && ['pending', 'approved'].includes(c.status)).length,
    modificationLimit: 2,
    phoneChanges: changes.filter((c: any) => c.kind === 'phone' && c.status === 'approved').length,
    phoneChangeLimit: 1,
    phoneChangePrice: 50,
    delivery: { type: o.is_stopdesk ? 'pickup-point' : 'home', hub: o.is_stopdesk ? o.sd_name ?? null : null, city: wilayaName(num(o.wilaya_id)), district: o.commune ?? null, street: o.address ?? null },
    amount: num(o.total),
    deliveryPrice: null,
    returnPrice: null,
    // the preview: the prices shown in Livraison › ZR Express; a parcel can be given to someone else until it is back
    swap: { eligible: f !== 'delivered' && f !== 'returned' && f !== 'exchanged', count: 0, sameCityPrice: 50, differentCityPrice: 100 },
    history,
    sms,
  };
}

/** Where an exchange's return parcel is (the old product coming back). The preview: it leaves with the livreur once
 *  the new product is delivered. */
async function returnLeg(ctx: Ctx, o: any, back: { tracking: string; ext_id: string | null }): Promise<ReturnLeg> {
  if (isDemo(ctx)) {
    const done = (FOLLOW_DELIVERED as readonly string[]).includes(o.follow_status);
    return done
      ? { state: 'Retour vers vendeur', color: STEP_COLOR.returning!, situation: null, waiting: false }
      : { state: 'En attente', color: STEP_COLOR.prepared!, situation: null, waiting: true };
  }
  try {
    const r = (await courier(ctx, 'parcel', { companyId: num(o.company_id), item: { id: num(o.id), tracking: back.tracking, extId: back.ext_id ?? null } })) as ParcelInfo;
    return { state: r.state, color: r.color, situation: r.situation, waiting: false };
  } catch {
    return { state: null, color: null, situation: null, waiting: false };
  }
}
export interface ReturnLeg {
  state: string | null;
  color: string | null;
  situation: string | null;
  /** not on its way yet: it leaves when the new product is delivered */
  waiting: boolean;
}

// ---------------------------------------------------------------- applying an accepted request to the order
/** The order's new values once the courier accepted (its total, place or phone), with a line in its history. */
async function applyChange(ctx: Ctx, ch: any) {
  const n = parseJson(ch.new) as ChangeValues;
  await ctx.db.tx(async (tx) => {
    const o = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [ch.order_id]))[0];
    if (!o) return;
    const sets: string[] = [];
    const vals: unknown[] = [];
    const put = (col: string, v: unknown) => {
      vals.push(v);
      sets.push(`${col} = $${vals.length + 1}`);
    };
    // « Mauvaise quantité »: the pieces the customer got (a line at 0 leaves the order), then the products' price again
    let s = num(o.subtotal);
    let oldLines: any[] = [];
    if (n.items?.length) {
      oldLines = await tx.query('SELECT id, product_id, variant_id, qty, unit_price, is_upsell FROM order_items WHERE order_id = $1 ORDER BY id', [o.id]);
      for (const it of n.items) {
        if (it.qty <= 0) await tx.query('DELETE FROM order_items WHERE id = $1 AND order_id = $2', [it.id, o.id]);
        else await tx.query('UPDATE order_items SET qty = $3 WHERE id = $1 AND order_id = $2', [it.id, o.id, it.qty]);
      }
      s = num((await tx.query('SELECT coalesce(sum(qty * unit_price), 0)::int AS s FROM order_items WHERE order_id = $1', [o.id]))[0]?.s);
      put('subtotal', s);
    }
    let discount = num(o.discount);
    if (n.amount != null && (n.amount !== num(o.total) || n.items?.length)) {
      // a lower price is a discount; a higher one goes on the delivery fee
      const fee = num(o.delivery_fee);
      if (n.amount <= s + fee) put('discount', (discount = s + fee - n.amount));
      else {
        put('discount', (discount = 0));
        put('delivery_fee', n.amount - s);
      }
      put('total', n.amount);
    }
    if (n.items?.length) {
      // the upsell against what the customer first ordered: only the pieces delivered are paid (the owner's choice,
      // 30 Nov 2026); what he first ordered is kept once (an older order: its lines as they were sent)
      const nowLines = await tx.query('SELECT id, product_id, variant_id, qty, unit_price FROM order_items WHERE order_id = $1 ORDER BY id', [o.id]);
      const line = (r: any) => ({ productId: num(r.product_id), variantId: numOrNull(r.variant_id), qty: num(r.qty), unitPrice: num(r.unit_price) });
      const kept = readOrig(o.orig_items);
      const orig = kept ?? origOf(oldLines.map((r) => ({ ...line(r), isUpsell: !!r.is_upsell })));
      const up = upsellFor(!!o.is_exchange, orig, kept ? num(o.orig_discount) : num(o.discount), nowLines.map(line), discount, await serviceIds(tx));
      put('has_upsell', up.value > 0);
      put('upsell_value', up.value);
      for (const [k, r] of nowLines.entries()) await tx.query('UPDATE order_items SET is_upsell = $2 WHERE id = $1', [r.id, up.flags[k] ?? false]);
      if (!kept) await tx.query('UPDATE orders SET orig_items = $2::jsonb, orig_discount = $3 WHERE id = $1 AND orig_items IS NULL', [o.id, JSON.stringify(orig), num(o.discount)]);
    }
    if (ch.kind === 'delivery' || ch.kind === 'address') {
      if (n.stopdesk !== undefined) {
        put('is_stopdesk', !!n.stopdesk);
        put('stopdesk_id', n.stopdesk ? n.stopdeskId ?? null : null);
      }
      if (n.wilayaId) put('wilaya_id', n.wilayaId);
      if (n.commune !== undefined) put('commune', n.commune);
      if (n.address !== undefined) put('address', n.address);
    }
    if (ch.kind === 'phone' && n.phone) {
      put('phone', n.phone);
      if (n.phone2 !== undefined) put('phone2', n.phone2);
    }
    if (sets.length) await tx.query(`UPDATE orders SET ${sets.join(', ')}, updated_at = now(), version = version + 1 WHERE id = $1`, [ch.order_id, ...vals]);
    // home ↔ bureau or another wilaya: the courier's fee changes too
    if (ch.kind === 'delivery' || ch.kind === 'address') await setCourierCost(tx, [num(ch.order_id)], true);
    await tx.query('UPDATE parcel_changes SET applied_at = now() WHERE id = $1', [ch.id]);
    await addEvent(tx, num(ch.order_id), ctx.session.profile.id, 'edit', null, null, `Modification acceptée par ${ch.company_name ?? 'la société'} : ${describe(ch.kind, parseJson(ch.old), n)}`);
  });
  ctx.emit({ type: 'order', id: num(ch.order_id) });
}

const da = (v: number | undefined) => (v == null ? '—' : `${new Intl.NumberFormat('fr-FR').format(v)} DA`);
/** "Thermomètre frontal 2 → 1" (each line whose pieces change) */
const qtyText = (o: ChangeValues, n: ChangeValues) =>
  (n.items ?? []).map((it) => `${it.name} ${o.items?.find((x) => x.id === it.id)?.qty ?? '?'} → ${it.qty}`).join(', ');
/** "Prix 5 150 DA → 4 800 DA", "Domicile → Stop desk ZR Kouba"… (French: the order's history). */
export function describe(kind: ChangeKind, o: ChangeValues, n: ChangeValues): string {
  const place = (v: ChangeValues) =>
    v.stopdesk ? `Stop desk ${v.stopdeskName ?? ''}`.trim() : `Domicile ${[wilayaName(v.wilayaId), v.commune, v.address].filter(Boolean).join(', ')}`.trim();
  const amount = n.amount != null && n.amount !== o.amount ? ` · prix ${da(o.amount)} → ${da(n.amount)}` : '';
  if (n.items?.length) return `mauvaise quantité : ${qtyText(o, n)}${n.amount != null && n.amount !== o.amount ? ` · prix ${da(o.amount)} → ${da(n.amount)}` : ''}`;
  if (kind === 'amount') return `prix ${da(o.amount)} → ${da(n.amount)}`;
  if (kind === 'phone') return `téléphone ${o.phone ?? '—'} → ${n.phone ?? '—'}${n.phone2 ? ` (2e : ${n.phone2})` : ''}`;
  if (kind === 'delivery') return `${place(o)} → ${place(n)}${amount}`;
  return `adresse ${[wilayaName(o.wilayaId), o.commune, o.address].filter(Boolean).join(', ')} → ${[wilayaName(n.wilayaId), n.commune, n.address].filter(Boolean).join(', ')}${amount}`;
}

/**
 * « Modifier » on an alert (the owner, 1 Dec 2026: « if we modify it goes directly back to en livraison without
 * réclamation; if delivered we put as sauvé »): once the company took the request, the parcel is back on the road, by the
 * person who asked — alerttouch.ts reads that line as « Relivrer »: « Sauvé », and the suivi pay, once delivered.
 */
async function backOnRoad(ctx: Ctx, orderId: number, what: string) {
  const o = (await ctx.db.query('SELECT follow_status FROM orders WHERE id = $1', [orderId]))[0];
  if (o?.follow_status !== 'alert') return;
  try {
    await setFollow(ctx, FollowInput.parse({ ids: [orderId], status: 'out_for_delivery', subStatus: SUB_MODIFIED, note: `Modifié · ${what}`.slice(0, 1000) }));
  } catch (e) {
    // the request already reached the company: never an error for it — said in the parcel's history, the alert stays
    await addEvent(ctx.db, orderId, ctx.session.profile.id, 'note', null, null, `Modification envoyée, mais le colis reste en alerte : ${(e as Error)?.message ?? e}`.slice(0, 300));
  }
}

/** The company refused the change that sent the alert back on the road: an alert again (its own words, not a person's). */
async function modifyRefused(ctx: Ctx, orderId: number, company: string, why: string | null) {
  const o = (await ctx.db.query('SELECT follow_status, sub_status FROM orders WHERE id = $1', [orderId]))[0];
  if (!o || o.sub_status !== SUB_MODIFIED || !['out_for_delivery', 'shipped', 'failed'].includes(o.follow_status)) return;
  const note = `${company} : Modification refusée${why?.trim() ? ` — ${why.trim()}` : ''}`.slice(0, 300);
  const sys: Ctx = { ...ctx, session: { ...ctx.session, roles: [...ctx.session.roles, 'admin'], isAdmin: true } };
  await setFollow(sys, FollowInput.parse({ ids: [orderId], status: 'alert', subStatus: null, note }), { system: true, courier: true, by: company, expect: new Map([[orderId, o.follow_status]]) });
}

/** The courier's answers to the requests still waiting (one order, or all); accepted ones are applied to the order.
 *  The preview accepts a request half a minute after it was sent. */
async function syncChanges(ctx: Ctx, orderId?: number) {
  const pending = await ctx.db.query(
    `SELECT ch.*, c.name AS company_name FROM parcel_changes ch JOIN delivery_companies c ON c.id = ch.company_id
     WHERE ch.status = 'pending' ${orderId ? 'AND ch.order_id = $1' : ''} ORDER BY ch.created_at LIMIT 200`,
    orderId ? [orderId] : [],
  );
  let changed = 0;
  const byCompany = new Map<number, any[]>();
  for (const p of pending) byCompany.set(num(p.company_id), [...(byCompany.get(num(p.company_id)) ?? []), p]);
  for (const [companyId, list] of byCompany) {
    let states: ChangeState[];
    if (isDemo(ctx)) states = list.filter((p) => Date.now() - Date.parse(iso(p.created_at)) > 30_000).map((p) => ({ extId: p.ext_id, approved: true, answer: null, at: new Date().toISOString() }));
    else {
      try {
        states = (await courier(ctx, 'changeStates', { companyId, extIds: list.filter((p) => p.ext_id).map((p) => p.ext_id) })) as ChangeState[];
      } catch {
        continue;
      }
    }
    for (const s of states) {
      const p = list.find((x) => x.ext_id === s.extId);
      if (!p) continue;
      await ctx.db.query('UPDATE parcel_changes SET synced_at = now() WHERE id = $1', [p.id]);
      if (s.approved === null) continue;
      changed++;
      await ctx.db.query(`UPDATE parcel_changes SET status = $2, answer = $3, decided_at = COALESCE($4::timestamptz, now()) WHERE id = $1`, [p.id, s.approved ? 'approved' : 'refused', s.answer, s.at]);
      if (s.approved) await applyChange(ctx, p);
      else {
        await addEvent(ctx.db, num(p.order_id), ctx.session.profile.id, 'note', null, null, `Modification refusée par ${p.company_name}${s.answer ? ` : ${s.answer}` : ''} (${describe(p.kind, parseJson(p.old), parseJson(p.new))})`);
        await modifyRefused(ctx, num(p.order_id), String(p.company_name ?? 'La société'), s.answer);
      }
    }
  }
  return { changed };
}
export { syncChanges };

const ChangeIn = z.object({
  orderId: id,
  kind: z.enum(['amount', 'delivery', 'address', 'phone']),
  amount: z.number().int().min(0).max(10_000_000).optional(),
  stopdesk: z.boolean().optional(),
  stopdeskId: id.nullable().optional(),
  wilayaId: z.number().int().min(1).max(69).optional(),
  commune: z.string().trim().max(ORDER_LIMITS.communeMax).optional(),
  address: z.string().trim().max(ORDER_LIMITS.addressMax).optional(),
  phone: z.string().trim().max(PARCEL_LIMITS.changePhoneMax).optional(),
  phone2: z.string().trim().max(PARCEL_LIMITS.changePhoneMax).nullable().optional(),
  note: z.string().trim().max(PARCEL_LIMITS.changeNoteMax).nullable().optional(),
});

/** Sends one modification request (amount, place, phone) to the courier. */
async function requestChange(ctx: Ctx, i: z.infer<typeof ChangeIn>) {
  const o = await parcelOf(ctx.db, i.orderId);
  if (!servesFrom(o)) throw bad('Ce colis n’est pas chez une société qui accepte les demandes de modification depuis Pilotix');
  if (o.follow_status && FOLLOW_FINAL.includes(o.follow_status)) throw bad('Colis terminé : plus de modification possible');
  // « Bloqué » (Suivi, 2 Dec 2026): the company answers its « Livré mais annulé » réclamation first (« Modifier » too)
  await refuseHeld(ctx.db, num(o.id));
  if (i.kind !== 'phone' && (await ctx.db.query(`SELECT 1 FROM parcel_changes WHERE order_id = $1 AND status = 'pending' AND kind <> 'phone'`, [o.id]))[0])
    throw bad('Une demande attend déjà la réponse de la société pour ce colis');
  const old: ChangeValues = {
    amount: num(o.total),
    stopdesk: !!o.is_stopdesk,
    stopdeskId: numOrNull(o.stopdesk_id),
    stopdeskName: o.sd_name ?? null,
    wilayaId: num(o.wilaya_id),
    commune: o.commune ?? '',
    address: o.address ?? '',
    phone: o.phone,
    phone2: o.phone2 ?? null,
  };
  const next: ChangeValues = {};
  const input: ChangeInput = { item: { id: num(o.id), tracking: o.tracking, extId: o.ext_id ?? null }, kind: i.kind };
  /** what is sent (« Livraison » kept at Domicile with another commune: an address change) */
  let kind: ChangeKind = i.kind;
  if (i.kind === 'amount') {
    if (i.amount == null) throw bad('Le nouveau montant manque');
    if (i.amount === num(o.total)) throw bad('C’est déjà le montant à encaisser');
    next.amount = input.amount = i.amount;
  } else if (i.kind === 'phone') {
    const phone = normalizePhone(i.phone ?? '');
    if (!phone) throw bad('Numéro de téléphone algérien invalide');
    const phone2 = i.phone2 ? normalizePhone(i.phone2) : null;
    if (i.phone2 && !phone2) throw bad('Deuxième numéro invalide');
    next.phone = input.phone = phone;
    next.phone2 = input.phone2 = phone2;
  } else {
    const stopdesk = i.kind === 'delivery' ? !!i.stopdesk : !!o.is_stopdesk;
    if (i.kind === 'address' && stopdesk) throw bad('Colis livré en stop desk : changez plutôt le bureau (Domicile ↔ Stop desk)');
    if (stopdesk) {
      const sd = i.stopdeskId ? (await ctx.db.query('SELECT id, name, ext_id, wilaya_id, commune FROM stopdesks WHERE id = $1 AND company_id = $2', [i.stopdeskId, o.company_id]))[0] : null;
      if (!sd) throw bad('Choisissez le bureau (stop desk)');
      if (!isDemo(ctx) && !sd.ext_id) throw bad(`Ce bureau n’a pas d’identifiant chez ${o.company_name} : réimportez ses stop desks`);
      Object.assign(next, { stopdesk: true, stopdeskId: num(sd.id), stopdeskName: sd.name, wilayaId: num(sd.wilaya_id), commune: sd.commune ?? '' });
      Object.assign(input, { stopdesk: true, hubExtId: sd.ext_id ?? null, wilayaId: num(sd.wilaya_id), commune: sd.commune ?? '' });
    } else {
      if (!i.wilayaId || !i.commune) throw bad('Choisissez la wilaya et la commune');
      Object.assign(next, { stopdesk: false, stopdeskId: null, wilayaId: i.wilayaId, commune: i.commune, address: i.address ?? '' });
      Object.assign(input, { stopdesk: false, wilayaId: i.wilayaId, commune: i.commune, address: i.address ?? '' });
    }
    if (i.amount != null && i.amount !== num(o.total)) next.amount = input.amount = i.amount;
    if (i.kind === 'delivery' && stopdesk && !!o.is_stopdesk && num(o.stopdesk_id) === next.stopdeskId) throw bad('C’est déjà ce bureau : rien à changer');
    // Domicile → Domicile from « Livraison »: another commune or address (a « Commune erronée » to fix) is an address
    // change; the very same place, nothing to send — said plainly (it said « Le colis est déjà livré à domicile », read as
    // « delivered » on PX1312, the owner, 27 Nov 2026)
    if (i.kind === 'delivery' && !stopdesk && !o.is_stopdesk) {
      const same = (a: unknown, b: unknown) => String(a ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === String(b ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
      const samePlace = num(o.wilaya_id) === next.wilayaId && same(o.commune, next.commune) && same(o.address, next.address);
      if (samePlace && next.amount === undefined) throw bad('Il va déjà à domicile, à cette adresse : rien à changer. Pour corriger la commune, changez-la ici.');
      kind = input.kind = samePlace ? 'amount' : 'address';
    }
  }
  let extId: string | null = null;
  let approved: boolean | null = null;
  let direct = false;
  if (isDemo(ctx)) {
    extId = `demo-change-${Date.now()}`;
    approved = kind === 'phone' ? true : null;
  } else {
    const r = (await courier(ctx, 'change', { companyId: num(o.company_id), orderId: num(o.id), change: input })) as { extId: string; approved: boolean | null; direct?: boolean };
    extId = r.extId;
    approved = r.approved;
    direct = !!r.direct;
  }
  const ins = await ctx.db.query(
    `INSERT INTO parcel_changes (order_id, company_id, ext_id, kind, old, new, status, note, created_by, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [o.id, o.company_id, extId, kind, JSON.stringify(old), JSON.stringify(kind === 'amount' ? { amount: next.amount } : next), approved ? 'approved' : 'pending', i.note ?? null, ctx.session.profile.id, approved ? new Date().toISOString() : null],
  );
  const row = { ...ins[0], company_name: o.company_name };
  await addEvent(ctx.db, num(o.id), ctx.session.profile.id, 'note', null, null, `${direct ? `Modifié directement chez ${o.company_name} (colis pas encore enlevé)` : `Demande de modification envoyée à ${o.company_name}`} : ${describe(kind, old, next)}${i.note ? ` (${i.note})` : ''}`);
  if (approved) await applyChange(ctx, row);
  await backOnRoad(ctx, num(o.id), describe(kind, old, next));
  ctx.emit({ type: 'order', id: num(o.id) });
  return toChange((await ctx.db.query(`${CHANGES_SQL} WHERE ch.id = $1`, [row.id]))[0]);
}

const WrongQtyIn = z.object({
  orderId: id,
  /** the lines whose pieces the customer did not all get: how many he got (0: none of that line) */
  items: z.array(z.object({ id, qty: z.number().int().min(0).max(100_000) })).min(1).max(100),
  /** what the courier collects now (Pilotix proposes the total less the missing pieces; the agent can change it) */
  amount: z.number().int().min(0).max(10_000_000),
  note: z.string().trim().max(PARCEL_LIMITS.wrongQtyNoteMax).nullable().optional(),
});

/**
 * « Mauvaise quantité » (Suivi › Modifier, the owner, 30 Nov 2026: « mark if something was sent with a wrong quantity:
 * we minus the qty and the price so we do not mismatch the calculation in Pilotix »). The customer got fewer pieces than
 * the order says:
 *  1. the new amount goes to the delivery company as a price change (nothing is written if it refuses);
 *  2. the fault (« Mauvaise quantité ») is written while the order still says what was sent: the rule then names the
 *     Dépôt (who prepared it) — Dépôt › Erreurs de livraison;
 *  3. the depot is asked to count each product again (the pieces never left, but the stock took them out when the
 *     parcel left): Dépôt › Erreurs de livraison, « Recompter » (his choice: « it goes to errors and asks to
 *     recalculate the qty »);
 *  4. when the company accepts the new price, the order's pieces and price change together (applyChange): the caisse,
 *     the stats and the pay (only the pieces delivered are paid: his choice) then match what was delivered.
 * Only for a company that accepts changes from Pilotix once it has the parcel (ZR); our own livreur's parcel: not here.
 */
async function wrongQty(ctx: Ctx, i: z.infer<typeof WrongQtyIn>) {
  const o = await parcelOf(ctx.db, i.orderId);
  if (!servesFrom(o)) throw bad('Ce colis n’est pas chez une société qui accepte les demandes de modification depuis Pilotix');
  if (!o.shipped_at) throw bad('Le colis n’est pas encore parti du dépôt : corrigez la commande avant son départ');
  if (o.follow_status && FOLLOW_FINAL.includes(o.follow_status)) throw bad('Colis terminé : une mauvaise quantité se règle au SAV');
  if ((await ctx.db.query(`SELECT 1 FROM parcel_changes WHERE order_id = $1 AND status = 'pending' AND kind <> 'phone'`, [o.id]))[0])
    throw bad('Une demande attend déjà la réponse de la société pour ce colis');
  const lines = await ctx.db.query(
    `SELECT i.id, i.name, i.variant_title, i.variant_id, i.qty, i.unit_price, p.is_service FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = $1 ORDER BY i.id`,
    [o.id],
  );
  const got = new Map<number, number>();
  for (const it of i.items) {
    const l = lines.find((x: any) => num(x.id) === it.id);
    if (!l) throw bad('Ce produit n’est pas dans la commande');
    if (l.is_service) throw bad(`« ${l.name} » est un service : pas de pièce à compter`);
    if (it.qty > num(l.qty)) throw bad(`« ${l.name} » : le client ne peut pas en avoir reçu plus que la commande (${num(l.qty)})`);
    got.set(it.id, it.qty);
  }
  const changed = lines.filter((l: any) => got.has(num(l.id)) && got.get(num(l.id))! < num(l.qty));
  if (!changed.length) throw bad('Rien ne manque : le client a reçu toutes les pièces de la commande');
  const pieces = lines.reduce((t: number, l: any) => t + (got.get(num(l.id)) ?? num(l.qty)), 0);
  if (pieces < 1) throw bad('Il doit rester au moins une pièce : un colis vide n’est pas une mauvaise quantité');
  const total = num(o.total);
  if (i.amount > total) throw bad('Moins de pièces : le montant à encaisser ne peut pas monter');
  // pieces that cost something are missing: the price goes down (only a free piece, a gift, leaves it as it is)
  const missingValue = changed.reduce((t: number, l: any) => t + (num(l.qty) - got.get(num(l.id))!) * num(l.unit_price), 0);
  if (i.amount === total && missingValue > 0) throw bad('Des pièces manquent : le montant à encaisser doit baisser');
  // the new price is the pieces received + the delivery, less a discount (applyChange): never more than that (the
  // delivery fee is kept as it is), never under the delivery itself (the products at 0 at most) — unless the order
  // already asked less than its delivery (a discount larger than the products): then any lower price
  const fee = num(o.delivery_fee);
  const newSub = lines.reduce((t: number, l: any) => t + (got.get(num(l.id)) ?? num(l.qty)) * num(l.unit_price), 0);
  if (i.amount > newSub + fee) throw bad(`Le montant ne peut pas dépasser les pièces reçues + la livraison (${da(newSub + fee)})`);
  if (total >= fee && i.amount < fee) throw bad(`Le montant ne peut pas être plus bas que la livraison (${da(fee)})`);
  const nameOf = (l: any) => (l.variant_title ? `${l.name} ${l.variant_title}` : String(l.name));
  const old: ChangeValues = { amount: total, items: changed.map((l: any) => ({ id: num(l.id), name: nameOf(l), qty: num(l.qty) })) };
  const next: ChangeValues = { amount: i.amount, items: changed.map((l: any) => ({ id: num(l.id), name: nameOf(l), qty: got.get(num(l.id))! })) };
  // 1. the company first: it collects the new amount (nothing written if it refuses)
  let extId: string | null = null;
  let approved: boolean | null = null;
  let direct = false;
  if (i.amount === total) approved = true;
  else if (isDemo(ctx)) extId = `demo-change-${Date.now()}`;
  else {
    const input: ChangeInput = { item: { id: num(o.id), tracking: o.tracking, extId: o.ext_id ?? null }, kind: 'amount', amount: i.amount };
    const r = (await courier(ctx, 'change', { companyId: num(o.company_id), orderId: num(o.id), change: input })) as { extId: string; approved: boolean | null; direct?: boolean };
    extId = r.extId;
    approved = r.approved;
    direct = !!r.direct;
  }
  const me = ctx.session.profile.id;
  const wh = numOrNull((await ctx.db.query('SELECT warehouse_id FROM orders WHERE id = $1', [o.id]))[0]?.warehouse_id);
  const row = await ctx.db.tx(async (tx) => {
    const ins = (
      await tx.query(
        `INSERT INTO parcel_changes (order_id, company_id, ext_id, kind, old, new, status, note, created_by, decided_at) VALUES ($1,$2,$3,'amount',$4,$5,$6,$7,$8,$9) RETURNING *`,
        [o.id, o.company_id, extId, JSON.stringify(old), JSON.stringify(next), approved ? 'approved' : 'pending', i.note ?? null, me, approved ? new Date().toISOString() : null],
      )
    )[0];
    // 2. the fault, while the order still says what was sent
    await reportWrongQty(tx, me, num(o.id), pieces, i.note ?? null);
    // 3. the depot counts each product again (a parcel whose depot is not known: nothing to count). One line per order
    //    line: a new report on it (another price after a refusal or a withdrawal) updates it; a count already done stays
    //    done (it is what the shelf had)
    if (wh)
      for (const l of changed) {
        if (!l.variant_id) continue;
        const miss = num(l.qty) - got.get(num(l.id))!;
        const had = (await tx.query('SELECT id FROM stock_recounts WHERE order_id = $1 AND item_id = $2 ORDER BY id DESC LIMIT 1 FOR UPDATE', [o.id, l.id]))[0];
        if (had)
          await tx.query('UPDATE stock_recounts SET variant_id = $2, warehouse_id = $3, ordered = $4, missing = $5 WHERE id = $1', [had.id, l.variant_id, wh, num(l.qty), miss]);
        else
          await tx.query('INSERT INTO stock_recounts (order_id, item_id, variant_id, warehouse_id, ordered, missing, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [o.id, l.id, l.variant_id, wh, num(l.qty), miss, me]);
      }
    const asked = i.amount === total ? 'prix inchangé' : `${direct ? `modifié directement chez ${o.company_name}` : `demande envoyée à ${o.company_name}`} : prix ${da(total)} → ${da(i.amount)}`;
    // real work on an alert (alerttouch.ts: « En cours »)
    await addEvent(tx, num(o.id), me, 'note', null, null, `Mauvaise quantité : ${qtyText(old, next)} · ${asked}${i.note ? ` (${i.note})` : ''} · dépôt prévenu (recompter)`.slice(0, 300), { acted: true });
    return { ...ins, company_name: o.company_name };
  });
  // 4. the company already took it (or the price stays): the order changes now; else when it accepts (syncChanges)
  if (approved) await applyChange(ctx, row);
  await backOnRoad(ctx, num(o.id), `Mauvaise quantité : ${qtyText(old, next)}`);
  ctx.emit({ type: 'order', id: num(o.id) });
  return toChange((await ctx.db.query(`${CHANGES_SQL} WHERE ch.id = $1`, [row.id]))[0]);
}

/** A parcel still with its company (on its way, an alert, coming back): its office, with its phones, is worth showing —
 *  never once delivered or back at the shop (the owner, 2 Dec 2026: « the ZR office where it is »). */
export const OFFICE_WHEN = ['shipped', 'out_for_delivery', 'failed', 'alert', 'returning'] as const;

export const parcelsProcs = {
  /** The parcel at its courier: journey, SMS, livreur, return risk, what can still change, and the requests made. */
  'parcel.info': proc([...ORDER_TEAM], z.object({ orderId: id }), async (ctx, { orderId }) => {
    const o = await parcelOf(ctx.db, orderId);
    const changes = (await ctx.db.query(`${CHANGES_SQL} WHERE ch.order_id = $1 ORDER BY ch.created_at DESC`, [orderId])).map(toChange);
    const back = (await ctx.db.query('SELECT tracking, ext_id FROM parcel_returns WHERE order_id = $1', [orderId]))[0];
    const base = { companyId: numOrNull(o.company_id), companyName: (o.company_name as string | null) ?? null, returnTracking: (back?.tracking as string | undefined) ?? null, changes, caps: capsOf(o) };
    if (!servesFrom(o)) return { ...base, supported: false, info: null as ParcelInfo | null, returnInfo: null as ReturnLeg | null, error: null as string | null };
    const returnInfo = back ? await returnLeg(ctx, o, back) : null;
    if (isDemo(ctx)) return { ...base, supported: true, info: takenNotDirect(o, await demoInfo(ctx.db, o)), returnInfo, error: null };
    try {
      // the office holding it, with its phones (the opened alert's « Bureau ZR »): only a parcel still with the company
      const office = (OFFICE_WHEN as readonly string[]).includes(String(o.follow_status ?? ''));
      const info = (await courier(ctx, 'parcel', { companyId: num(o.company_id), item: { id: num(o.id), tracking: o.tracking, extId: o.ext_id ?? null }, office })) as ParcelInfo;
      return { ...base, supported: true, info: takenNotDirect(o, info), returnInfo, error: null };
    } catch (e: any) {
      return { ...base, supported: true, info: null, returnInfo, error: (e?.message as string) ?? 'Erreur' };
    }
  }),

  /** Sends a modification request to the courier (a phone change is applied at once). */
  // (« Modifier »: an agent manager on an alert given to him only — agencyscope.ts › ownAlertCtx)
  'parcel.change': proc(['suivi', 'agent_manager'], ChangeIn, async (ctx0, i) => {
    const ctx = await ownAlertCtx(ctx0, i.orderId);
    // one request at a time per parcel: a double click never sends (and pays) the same change twice
    return withActionLock(ctx.db, `parcelchange:${i.orderId}`, ctx.session.profile.id, 'Une demande de modification est déjà en cours d’envoi pour ce colis', () => requestChange(ctx, i));
  }),

  /** « Mauvaise quantité »: fewer pieces than the order says — the new price to the company, the fault, the depot's
   *  recount; the order's pieces and price change when the company accepts. */
  'parcel.wrongQty': proc(['suivi', 'agent_manager'], WrongQtyIn, async (ctx0, i) => {
    const ctx = await ownAlertCtx(ctx0, i.orderId);
    return withActionLock(ctx.db, `parcelchange:${i.orderId}`, ctx.session.profile.id, 'Une demande de modification est déjà en cours d’envoi pour ce colis', () => wrongQty(ctx, i));
  }),

  /** The courier's answers to the requests still waiting (one order, or every one). */
  'parcel.changeSync': proc([...PARCEL_TEAM, 'agent_manager'], z.object({ orderId: id.optional() }), async (ctx, i) => {
    // an agent manager: the answers on an alert given to him only
    if (!hasRole(ctx.session, ...PARCEL_TEAM) && !i.orderId) throw forbidden('Réservé au suivi');
    return syncChanges(i.orderId ? await ownAlertCtx(ctx, i.orderId, PARCEL_TEAM) : ctx, i.orderId);
  }),

  /** Asks the courier for a return, a new delivery try, or leaves a note for its agents (from Pilotix, no courier site). */
  'parcel.action': proc(['suivi'], z.object({ orderId: id, action: z.enum(['askReturn', 'retry', 'note']), text: z.string().trim().max(PARCEL_LIMITS.actionTextMax).default('') }), async (ctx, i) =>
    withActionLock(ctx.db, `parcelaction:${i.orderId}`, ctx.session.profile.id, 'Une demande est déjà en cours pour ce colis', async () => {
      const o = await parcelOf(ctx.db, i.orderId);
      const caps = capsOf(o);
      if (!caps[i.action]) throw bad(`${o.company_name ?? 'Cette société'} : pas disponible depuis Pilotix pour ce colis`);
      if (o.follow_status && FOLLOW_FINAL.includes(o.follow_status)) throw bad('Colis terminé');
      // « Bloqué »: no return and no new try asked while its « Livré mais annulé » réclamation is open (a note may go)
      if (i.action !== 'note') await refuseHeld(ctx.db, num(o.id));
      if (i.action === 'note' && !i.text) throw bad('Écrivez la note');
      if (!isDemo(ctx)) await courier(ctx, i.action, { companyId: num(o.company_id), item: { id: num(o.id), tracking: o.tracking, extId: o.ext_id ?? null }, text: i.text });
      const what = i.action === 'askReturn' ? 'Retour demandé' : i.action === 'retry' ? 'Nouvelle tentative demandée' : 'Note envoyée';
      // a request to the company is real work on an alert (alerttouch.ts: « En cours »)
      await addEvent(ctx.db, num(o.id), ctx.session.profile.id, 'note', null, null, `${what} à ${o.company_name}${i.text ? ` : ${i.text}` : ''}`, { acted: true });
      ctx.emit({ type: 'order', id: num(o.id) });
      return { ok: true };
    }),
  ),

  /** Withdraws a request the courier has not answered yet. */
  'parcel.changeCancel': proc(['suivi', 'agent_manager'], z.object({ id }), async (ctx0, i) => {
    const ch = (await ctx0.db.query(`SELECT ch.*, c.name AS company_name FROM parcel_changes ch JOIN delivery_companies c ON c.id = ch.company_id WHERE ch.id = $1`, [i.id]))[0];
    if (!ch) throw notFound('Demande introuvable');
    // an agent manager: a request on an alert given to him only
    const ctx = await ownAlertCtx(ctx0, num(ch.order_id));
    if (ch.status !== 'pending') throw bad('La société a déjà répondu à cette demande');
    if (!isDemo(ctx) && ch.ext_id) await courier(ctx, 'changeCancel', { companyId: num(ch.company_id), extId: ch.ext_id });
    await ctx.db.query(`UPDATE parcel_changes SET status = 'cancelled', decided_at = now() WHERE id = $1`, [ch.id]);
    // (« Mauvaise quantité »: the report stays — the pieces still never left; the depot's count and « Pas moi » settle it)
    await addEvent(ctx.db, num(ch.order_id), ctx.session.profile.id, 'note', null, null, `Demande de modification retirée (${describe(ch.kind, parseJson(ch.old), parseJson(ch.new))})`);
    ctx.emit({ type: 'order', id: num(ch.order_id) });
    return { ok: true };
  }),
};
