// Reads companies and orders from the database in the shape the adapters need, and maps courier statuses to ours.
// Runs on the server and in the browser preview (no network here).
import { findCommune, FOLLOW_STATUSES, FollowStatus, WILAYAS, WILAYAS_AR } from '@pilotix/shared';
import type { CourierKind } from '@pilotix/shared';
import { Db, num } from '../db';
import { parcelWeightOf } from '../modules/courierfees';
import { nothingBackSql } from '../modules/tickets';
import { notFound } from '../rpc';
import { getSetting } from '../settings';
import { requiredKeys } from './kinds';
import type { CourierCompany, Parcel, TrackResult } from './types';
import { ASK_AGAIN_MS, bestMatch, CourierError, LIST_KEPT_MS, listClock, matchCommune, sameName, squash } from './util';

export async function loadCompany(db: Db, id: number): Promise<CourierCompany> {
  const r = (await db.query('SELECT * FROM delivery_companies WHERE id = $1', [id]))[0];
  if (!r) throw notFound('Société introuvable');
  const shop = await getSetting(db, 'shop');
  const cfg = typeof r.config === 'string' ? JSON.parse(r.config) : r.config ?? {};
  const cred = typeof r.credentials === 'string' ? JSON.parse(r.credentials) : r.credentials ?? {};
  const secret = Object.fromEntries(Object.entries(cred).map(([k, v]) => [k, String(v ?? '')]));
  const settings = cfg.settings ?? {};
  return {
    id: num(r.id),
    name: r.name,
    kind: r.kind as CourierKind,
    secret,
    settings,
    statusMap: cfg.statusMap ?? {},
    shop: { name: shop.name, fromWilayaId: shop.fromWilayaId, fromWilaya: WILAYAS[shop.fromWilayaId - 1] ?? '' },
    cacheKey: `${r.kind}:${fnv(JSON.stringify([Object.entries(secret).filter(([k]) => k !== 'webhook_key' && k !== 'webhook_secret').sort(), settings.base_url ?? '']))}`,
    parcelWeight: parcelWeightOf(cfg),
  };
}

/** A parcel with the weight its company is set to (« Tarifs › Poids écrit sur le colis »): 1 kg always, or its products' weight. */
export const withParcelWeight = (c: Pick<CourierCompany, 'parcelWeight'>, p: Parcel): Parcel => (c.parcelWeight === 'one' && p.weight !== 1 ? { ...p, weight: 1 } : p);

/** A short hash (FNV-1a, 2 × 32 bits) — only to name a cache, never to protect anything. */
function fnv(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ s.charCodeAt(i), 0x811c9dc5) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}

/** True when every key the kind needs is filled (manual / own: no keys needed). */
export function keysOk(kind: CourierKind, cred: Record<string, unknown>): boolean {
  if ((cred as any).demo) return true;
  const need = requiredKeys(kind);
  return need.every((k) => String(cred[k] ?? '').trim() !== '');
}

/** An SAV parts line (sav.ts: its title « 16P / Gris — Pièces : 1 × Guidon, 1 × Frein ») for a delivery company: the parts
 *  first, then the article and its variant. */
function partsFirst(i: { name: string; variant?: string | null }): string {
  const v = String(i.variant ?? '');
  const at = v.indexOf('Pièces : ');
  if (at < 0) return `${i.name} ${v}`.trim();
  const of = v.slice(0, at).replace(/\s*—\s*$/, '').trim();
  return `${v.slice(at).trim()} — ${i.name}${of ? ` ${of}` : ''}`;
}

export async function loadParcels(db: Db, ids: number[]): Promise<Parcel[]> {
  if (!ids.length) return [];
  const rows = await db.query(
    `SELECT o.*, sd.ext_id AS sd_ext, sd.name AS sd_name, sd.commune AS sd_commune, sd.wilaya_id AS sd_wilaya,
       (SELECT coalesce(json_agg(json_build_object('name', i.name, 'variant', i.variant_title, 'qty', i.qty, 'price', i.unit_price,
          'sku', CASE WHEN i.variant_id IS NULL AND o.is_exchange THEN NULL ELSE coalesce(v.sku, p.sku) END, 'w', p.weight_kg,
          'part', i.variant_id IS NULL AND o.is_exchange) ORDER BY i.id), '[]')
        FROM order_items i JOIN products p ON p.id = i.product_id LEFT JOIN product_variants v ON v.id = i.variant_id WHERE i.order_id = o.id) AS items_json,
       ${nothingBackSql('o')} AS nothing_back
     FROM orders o LEFT JOIN stopdesks sd ON sd.id = o.stopdesk_id WHERE o.id = ANY($1) ORDER BY o.id`,
    [ids],
  );
  return rows.map((r: any): Parcel => {
    const items = (typeof r.items_json === 'string' ? JSON.parse(r.items_json) : r.items_json ?? []) as any[];
    const wid = num(r.wilaya_id);
    return {
      id: num(r.id),
      ref: r.ref,
      customer_name: r.customer_name,
      phone: r.phone,
      phone2: r.phone2,
      wilaya_id: wid,
      wilaya: WILAYAS[wid - 1] ?? '',
      wilaya_ar: WILAYAS_AR[wid] ?? '',
      commune: r.commune ?? '',
      address: r.address ?? '',
      is_stopdesk: !!r.is_stopdesk,
      stopdesk_ext_id: r.sd_ext ?? null,
      stopdesk_name: r.sd_name ?? null,
      stopdesk_commune: r.sd_commune ?? null,
      stopdesk_wilaya_id: r.sd_wilaya ? num(r.sd_wilaya) : null,
      total: num(r.total),
      subtotal: num(r.subtotal),
      delivery_fee: num(r.delivery_fee),
      // an SAV parts line says the parts, then the article they belong to (« Pièces : 1 × Guidon, 1 × Frein — velo standard
      // 16P / Gris »): never « 1 × velo standard », the livreur would look for a bike. The bordereau prints this text, and
      // a delivery company may cut it (ZR: 100 characters): the parts come first, so they are never the part cut off.
      products: items.map((i) => (i.part ? partsFirst(i) : `${i.qty} × ${i.name}${i.variant ? ` (${i.variant})` : ''}`)).join(' + '),
      items: items.map((i) => ({ name: i.part ? partsFirst(i) : i.variant ? `${i.name} (${i.variant})` : i.name, sku: i.sku ?? null, price: num(i.price), qty: num(i.qty) })),
      pieces: items.reduce((s, i) => s + num(i.qty), 0),
      weight: Math.max(1, items.reduce((s, i) => s + Number(i.w || 0) * num(i.qty), 0)),
      delivery_note: r.delivery_note ?? '',
      // an exchange for the courier = « take the old product back »: never for parts or a missing article (tickets.ts)
      is_exchange: !!r.is_exchange && !r.nothing_back,
      tracking: r.tracking,
      ext_id: r.ext_id,
      retry: !!r.send_error,
    };
  });
}

/** Why a parcel does not leave for a commune that is not linked to the company's (shown on the order, in plain words). */
export function linkWhy(state: string, commune: string): string {
  if (state === 'check') return `Commune « ${commune} » pas encore reliée à la commune de la société : un responsable la relie une fois (Sociétés de livraison › Communes)`;
  if (state === 'gone') return `Commune « ${commune} » : la société n’a plus la commune où elle était reliée. Reliez-la de nouveau (Sociétés de livraison › Communes)`;
  if (state === 'unknown') return `Commune « ${commune} » hors de la liste officielle : choisissez la commune dans la liste`;
  return `Commune « ${commune} » : la société ne l’a pas dans sa liste (Sociétés de livraison › Communes)`;
}

/** Commune matching with a per-process cache: each company's list of a wilaya kept an hour, read again at once when the
 *  commune is not on it (the company may have just added it), at most once a minute. */
const communeCache = new Map<string, { at: number; list: unknown[] }>();
export const helpers = {
  async communeName<T extends { name: string; ar?: string | null }>(p: Parcel, load: (w: number, fresh?: boolean) => Promise<T[]>, cacheKey = ''): Promise<T | null> {
    const key = `${cacheKey}:${p.wilaya_id}`;
    let had = cacheKey ? communeCache.get(key) : undefined;
    if (!had || listClock.now() - had.at >= LIST_KEPT_MS) {
      had = { at: listClock.now(), list: await load(p.wilaya_id) };
      if (cacheKey) communeCache.set(key, had);
    }
    // the order's commune linked to the company's own (modules/communelinks): that one and nothing else. Only for the
    // very commune it was linked for (a change request to another commune brings that commune's own link).
    const l = p.link;
    if (l && !(p.is_stopdesk && p.stopdesk_commune) && (l.state === 'unknown' || findCommune(p.wilaya_id, p.commune)?.code === l.code)) {
      if (l.state !== 'ok') throw new CourierError(linkWhy(l.state, l.fr ?? p.commune));
      // its id and its name, else its name: never an id alone (Ecotrack's id is a postal code that two communes can
      // share — the one left with that id is another commune). A commune the company renamed is not found: refused
      // until a person links it again (the night guard says it is gone)
      const pick = (list: unknown[]) => {
        const xs = list as T[];
        const same = (x: T) => !!l.extName && squash(x.name) === squash(l.extName);
        return xs.find((x) => same(x) && l.extId != null && String((x as { id?: unknown }).id ?? '').trim() === l.extId) ?? xs.find(same);
      };
      // not in this list: a company that keeps it in another wilaya (ZR: a new wilaya's commune still in its old one)
      // looks there next; else the company has to say it no longer has it
      return pick(had.list) ?? (listClock.now() - had.at >= ASK_AGAIN_MS ? pick(await load(p.wilaya_id, true)) : undefined) ?? null;
    }
    // the same name, sound or Arabic name; never another commune's (couriers/util matchCommune)
    const want = p.is_stopdesk && p.stopdesk_commune ? p.stopdesk_commune : p.commune;
    const hit = matchCommune(want, had.list as T[], p.wilaya_id);
    if (hit || listClock.now() - had.at < ASK_AGAIN_MS) return hit;
    // not on the list kept in memory: the company may have just added it — read it again at once
    const fresh = { at: listClock.now(), list: await load(p.wilaya_id, true) };
    if (cacheKey) communeCache.set(key, fresh);
    return matchCommune(want, fresh.list as T[], p.wilaya_id);
  },
};

/** A courier status's own meaning from the adapter's defaults (key, then words, then fuzzy); undefined = unknown. */
function byDefaults(defaults: Record<string, FollowStatus | null>, r: Pick<TrackResult, 'key' | 'status'>): FollowStatus | null | undefined {
  for (const k of [r.key, r.status]) if (k && Object.prototype.hasOwnProperty.call(defaults, k)) return defaults[k];
  const base = r.status?.split(' · ')[0];
  if (base && Object.prototype.hasOwnProperty.call(defaults, base)) return defaults[base];
  const fuzzy = base ? bestMatch(base, Object.keys(defaults)) : null;
  return fuzzy ? defaults[fuzzy] : undefined;
}
/** Our statuses while the parcel is still on its way to the customer (a situation can turn them into an alert). */
const ON_THE_WAY: (FollowStatus | null | undefined)[] = [undefined, 'shipped', 'out_for_delivery', 'failed'];

/**
 * Courier status → our follow status. Order: the company's own mapping for this exact status, then the adapter's
 * `situations` (ZR's « Commande annulée » under any status, while the parcel is still on its way), then the company's own
 * mapping matched loosely, then the adapter's decision, then the adapter defaults (key, then words, then fuzzy).
 * undefined = unknown (no change); null = known but no change.
 */
export function resolveStatus(
  defaults: Record<string, FollowStatus | null>,
  own: Record<string, string>,
  r: Pick<TrackResult, 'key' | 'status' | 'mapped'>,
  situations?: Record<string, FollowStatus | null>,
): FollowStatus | null | undefined {
  const valid = (v: unknown): FollowStatus | null => (v && (FOLLOW_STATUSES as readonly string[]).includes(v as string) ? (v as FollowStatus) : null);
  for (const k of [r.status, r.key]) if (k && Object.prototype.hasOwnProperty.call(own, k)) return valid(own[k]);
  // « Sortie en livraison · Commande annulée » was taken for the seller's « Sortie en livraison » (or for no choice at
  // all) and stayed « En livraison » while ZR said the customer cancelled (PX1254, PX1276 on 24 Nov 2026)
  const sit = r.status?.split(' · ').slice(1).join(' · ');
  if (situations && sit && r.mapped === undefined) {
    const hit = Object.keys(situations).find((k) => sameName(k, sit));
    if (hit && ON_THE_WAY.includes(byDefaults(defaults, r))) return situations[hit];
  }
  const fuzzyOwn = r.status ? bestMatch(r.status, Object.keys(own)) : null;
  if (fuzzyOwn) return valid(own[fuzzyOwn]);
  if (r.mapped !== undefined) return r.mapped;
  return byDefaults(defaults, r);
}
