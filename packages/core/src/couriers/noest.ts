// NOEST Express. Auth: Authorization: Bearer <api_token> + api_token and user_guid in each POST body
// (NOEST space → API). Base https://app.noest-dz.com/api/public.
// Ported from the original Pilotix adapter. Endpoints: POST create/order, POST valid/order, POST get/trackings/info, POST delete/order,
// GET get/order/label?tracking= (PDF), GET desks.
// Parcel page: POST get/trackings/info (OrderInfo + activity). Changes: POST update/order {tracking, client, phone, phone_2, adresse,
// wilaya_id, commune, montant, stop_desk, station_code} (only before pickup). POST ask/return, POST ask/new-tentative, POST add/maj
// {tracking, content}. Exchange: type_id 2 at creation (NOEST docs: 1 Livraison, 2 Échange, 3 Pick up — vargo guesses 3 = exchange
// « based on common usage » and 2 = fragile; we keep 2, the documented value).
// BEST GUESS (check with real keys): canModify = no activity yet past upload / customer_validation; station_code on update/order
// (vargo's update rules do not list it); the OrderInfo field names (tarif, stop_desk, station_code).
// Prices and communes, from NOEST's own API documentation (v2.4, its NOEST space › API, read 2 Dec 2026):
//  - § 13 GET fees: { tarifs: { delivery: { "<wilaya>": { tarif, tarif_stopdesk } }, return: { "<wilaya>": { tarif,
//    tarif_stopdesk } } } } — `tarif` at home, `tarif_stopdesk` at a bureau, in DA, as strings. Until then Pilotix asked
//    with a POST and looked for the bureau price in the wrong place, so NOEST's prices never came in.
//  - § 14 GET get/communes/{wilaya_id} (1–58): [{ nom, wilaya_id, code_postal, is_active }] — the communes it delivers to.
// Payments: NOEST has no payment API, but it writes each payment on the parcels it pays — finance lines inside the
// tracking feed, not delivery steps (dzship's NOEST guide): « verssement_admin_cust » when it pays the shop,
// « verssement_admin_cust_canceled » when it takes that payment back (vargo's NoestPackagesStatus, NOEST's own
// spelling). Seen with real keys on 14 Dec 2026; « validation_reception_cash_by_partener » (« Montant reçu par le
// partenaire ») is the shop confirming it received that money: the payment then goes into the caisse by itself (the
// owner, 15 Dec 2026: « i do not wanna tap i want it to be automatically »). Its return fees: in the first payment
// after « Retour transmis au partenaire » (return_dispatched_to_partenaire, noestBack, `handedBack`), as its payment slip
// shows. Keys and words as in NOEST's API doc (copies in public integrations) and on PX2063 / PX2011.
import { cacheKeyOf } from './types';
import type { BackParcel, ChangeInput, CourierAdapter, CourierCompany, FeeRow, Helpers, PaidParcel, Parcel, ParcelInfo } from './types';
import { baseUrl, chunks, CourierError, cut, errText, flag, http, HttpOpts, humanize, needKeys, sleep, timeUp, weighed } from './util';

// « Colis Ramassé » (validation_collect_colis): NOEST's driver took the parcel, it has left the depot — out of Dépôt ›
// Dispatchées (the owner, 8 Dec 2026, PX2003 and PX2109 stuck there for days: « fix it for this courier »).
const STATUSES: CourierAdapter['statuses'] = {
  upload: null, customer_validation: null, validation_collect_colis: 'shipped', pickedup: 'shipped', validation_reception_admin: 'shipped', validation_reception: 'shipped',
  fdr_activated: 'out_for_delivery', sent_to_redispatch: 'shipped', nouvel_tentative_asked_by_customer: 'failed', colis_suspendu: 'alert', livre: 'delivered',
  livred: 'delivered', non_livre: 'failed', livraison_echoue_recu: 'returning', return_asked_by_customer: 'returning', return_asked_by_hub: 'returning',
  retour_dispatched_to_partenaires: 'returning', return_dispatched_to_partenaire: 'returning', colis_retour_transmit_to_partner: 'returning',
  return_validated_by_partener: 'returned', return_redispatched_to_livraison: 'shipped', return_dispatched_to_warehouse: 'returning',
};
const url = (c: CourierCompany, p: string) => baseUrl(c, 'https://app.noest-dz.com', '/api/public') + p;
const auth = (c: CourierCompany) => ({ Authorization: `Bearer ${String(c.secret.api_token ?? '').trim()}` });

async function api(c: CourierCompany, path: string, body?: Record<string, unknown>, o: HttpOpts = {}) {
  const r = await http(c.name, url(c, path), {
    method: body ? 'POST' : 'GET',
    ...o,
    headers: auth(c),
    ...(body ? { json: { api_token: String(c.secret.api_token ?? '').trim(), user_guid: String(c.secret.user_guid ?? '').trim(), ...body } } : {}),
  });
  await sleep(400);
  if (r && r.success === false) throw new CourierError(`${c.name} : ${errText(r.errors || r.message) || 'refusé'}`);
  return r;
}

/** NOEST's payment lines (a spelling with one « s » too, in case it fixes it): paid, or `_canceled` taken back. */
const PAY_RE = /^ver+s+ement_admin_cust(_cancel+ed)?$/i;

/** The shop confirming it received that money (« Montant reçu par le partenaire », NOEST's API doc: its PV de caisse code,
 *  14 Dec 2026 on PX2063 the same minute as « Montant transmis au partenaire »). */
const GOT_RE = /^validation_reception_cash_by_partener$/i;
const GOT_WORDS = /montant\s+re[çc]u\s+par\s+le\s+partenaire/i;

/**
 * Whether NOEST says it paid this parcel, from one parcel of « get/trackings/info »: its last payment line (its history
 * is oldest first, as `track` reads it) — paid at that time, or `cancelled` when that line takes the payment back;
 * `received`: when the shop confirmed it received that money after it (null: not confirmed yet).
 * null: no payment line on it.
 */
export function noestPaid(x: unknown): { at: string | null; cancelled: boolean; received: string | null } | null {
  const acts: any[] = Array.isArray((x as any)?.activity) ? (x as any).activity : [];
  let k = -1;
  acts.forEach((a, i) => {
    if (a && PAY_RE.test(String(a.event_key ?? '').trim())) k = i;
  });
  if (k < 0) return null;
  const last = acts[k];
  const at = String(last.date ?? last.created_at ?? '').trim();
  const cancelled = /_cancel+ed$/i.test(String(last.event_key).trim());
  const when = (a: any) => String(a?.date ?? a?.created_at ?? '').trim();
  const isGot = (a: any) => !!a && (GOT_RE.test(String(a.event_key ?? '').trim()) || GOT_WORDS.test(String(a.event ?? '')));
  // after that payment line (or written the same second before it: both come at the PV de caisse)
  const got = cancelled ? undefined : acts.find((a, i) => i !== k && isGot(a) && (i > k || (!!at && when(a) >= at)));
  return { at: at || null, cancelled, received: got ? when(got) || at || null : null };
}

/**
 * NOEST handing a return back to the shop (« Retour transmis au partenaire », the return slip of « Retours reçus »;
 * « Colis retour transmis au partenaire » and an older spelling too), and taking that back (« Annulation retour
 * transmis »). Its payment slip takes a return's fee in the first payment after that moment (« Retour transféré le »):
 * transaction 686503 of 14 Dec 2026 11:53 took two returns handed back on 18 Oct, none of the four handed back at 12:01.
 */
const BACK_RE = /^(return_dispatched_to_partenaire|colis_retour_transmit_to_partner|retour_dispatched_to_partenaires)$/i;
const BACK_UNDO_RE = /^cancel_return_dispatched_to_partenaire$/i;
// its words too (the keys come from public integrations — vargo, Wocart, dz-delivery —; the words are what Pilotix shows
// on PX2011, 14 Dec 2026: « Retour transmis au partenaire »)
const BACK_WORDS = /retour\s+transmis\s+au\s+partenaire/i;
const BACK_UNDO_WORDS = /annulation\s+(du\s+)?retour\s+transmis/i;

/** When NOEST handed this return back to the shop (its last handover not taken back since), from one parcel of
 *  « get/trackings/info »; null: not handed back. */
export function noestBack(x: unknown): string | null {
  const acts: any[] = Array.isArray((x as any)?.activity) ? (x as any).activity : [];
  let at: string | null = null;
  for (const a of acts) {
    const key = String(a?.event_key ?? '').trim();
    const words = String(a?.event ?? '').trim();
    if (BACK_UNDO_RE.test(key) || BACK_UNDO_WORDS.test(words)) at = null;
    else if (BACK_RE.test(key) || BACK_WORDS.test(words)) at = String(a.date ?? a.created_at ?? '').trim() || null;
  }
  return at;
}

/** « get/trackings/info » for many parcels, 100 at a time (as long as the job has time): tracking → its answer. */
async function infos(c: CourierCompany, items: { tracking: string }[]) {
  const out = new Map<string, unknown>();
  for (const group of chunks(items, 100)) {
    if (timeUp()) break;
    const r = await api(c, '/get/trackings/info', { trackings: group.map((g) => g.tracking) });
    for (const g of group) if (r?.[g.tracking] !== undefined) out.set(g.tracking, r[g.tracking]);
  }
  return out;
}

/** NOEST wants 9–10 digit local numbers (0661…). */
const localPhone = (v: string | null | undefined) => {
  const d = String(v ?? '').replace(/\D/g, '').replace(/^00/, '').replace(/^213/, '');
  return d ? (d.startsWith('0') ? d : `0${d}`) : '';
};
/** Events before the driver picks the parcel up: NOEST still accepts update/order. */
const PRE_PICKUP = new Set(['upload', 'customer_validation']);

// ---------------------------------------------------------------- prices, communes (API doc v2.4 § 13–14)

/** A NOEST price as Pilotix keeps it: whole DA, 0 or nothing = none there. */
const price = (v: unknown) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * NOEST's answer to « GET fees » as Pilotix keeps it: one row per wilaya it delivers to (home, bureau, return at home).
 * A wilaya NOEST does not list has no row: it does not deliver there.
 */
export function noestFees(r: unknown): FeeRow[] {
  const t = (r as any)?.tarifs ?? (r as any)?.data?.tarifs;
  if (!t || typeof t !== 'object' || !t.delivery || typeof t.delivery !== 'object') throw new CourierError('NOEST n’a pas renvoyé sa liste de prix');
  const back = (t.return ?? t.retour ?? {}) as Record<string, any>;
  // without its return prices every return would cost 0 in the profit and the caisse: refused (the old prices stay)
  if (!back || typeof back !== 'object' || !Object.keys(back).length) throw new CourierError('NOEST n’a pas renvoyé ses prix de retour');
  const rows = new Map<number, FeeRow>();
  for (const [k, x] of Object.entries(t.delivery as Record<string, any>)) {
    const w = Number(x?.wilaya_id ?? k);
    if (!Number.isInteger(w) || w < 1 || w > 69) continue;
    const row = { wilayaId: w, home: price(x?.tarif), desk: price(x?.tarif_stopdesk), returnFee: price((back[k] ?? back[String(w)])?.tarif) };
    if (row.home !== null || row.desk !== null) rows.set(w, row);
  }
  return [...rows.values()].sort((a, b) => a.wilayaId - b.wilayaId);
}

/** One commune of NOEST's list: its postal code as its id (else its name). */
interface NoestCommune {
  id: string;
  name: string;
}
/** NOEST's answer to « GET get/communes/{wilaya} »: the communes of that wilaya it delivers to (is_active). */
export function noestCommuneList(r: unknown, wilayaId: number): NoestCommune[] {
  const box = r as any;
  const raw: any[] = Array.isArray(r) ? r : Array.isArray(box?.data) ? box.data : Array.isArray(box?.communes) ? box.communes : Object.values(r ?? {}).filter((x) => !!x && typeof x === 'object');
  // only a commune NOEST says is off is left out (0, « 0 », false, « false »): another way of saying « on » keeps it
  const off = (v: unknown) => v === false || v === 0 || ['0', 'false', 'non', 'no'].includes(String(v ?? '').trim().toLowerCase());
  return raw
    .filter((x) => x && String(x.nom ?? x.name ?? '').trim())
    .filter((x) => !off(x.is_active))
    .filter((x) => x.wilaya_id === undefined || x.wilaya_id === null || Number(x.wilaya_id) === wilayaId)
    .map((x) => {
      const name = String(x.nom ?? x.name).trim();
      return { id: String(x.code_postal ?? '').trim() || name, name };
    });
}
/** NOEST's communes of one of its wilayas (1–58: a new wilaya of 2026 comes as its old one, couriers/newwilayas). */
async function noestCommunes(c: CourierCompany, wilayaId: number): Promise<NoestCommune[]> {
  needKeys(c, 'api_token', 'user_guid');
  const w = Math.trunc(Number(wilayaId) || 0);
  if (w < 1) return [];
  return noestCommuneList(await api(c, `/get/communes/${w}`), w);
}
/** The parcel's commune as NOEST writes it (its link, else the same name or sound), for a parcel at home. */
async function noestCommuneOf(c: CourierCompany, p: Parcel, h: Helpers): Promise<string> {
  const com = await h.communeName(p, (w) => noestCommunes(c, w), `noest:${cacheKeyOf(c)}`);
  if (!com) throw new CourierError(`Commune « ${p.commune || '?'} » introuvable chez ${c.name} : corrigez la commune`);
  return com.name;
}

async function parcelInfo(c: CourierCompany, tracking: string): Promise<ParcelInfo> {
  needKeys(c, 'api_token', 'user_guid');
  const r = await api(c, '/get/trackings/info', { trackings: [tracking] });
  const x = r?.[tracking] ?? (Object.values(r ?? {}).find((v: any) => v && typeof v === 'object' && (v.OrderInfo?.tracking === tracking || v.activity)) as any);
  if (!x) throw new CourierError(`Colis ${tracking} introuvable chez ${c.name}`);
  const o = x.OrderInfo ?? {};
  const acts: any[] = (Array.isArray(x.activity) ? x.activity : []).filter((a: any) => a && (a.event_key || a.event));
  const known = acts.filter((a) => a.event_key in STATUSES);
  const last = (known.length ? known : acts).at(-1);
  const can = acts.every((a) => PRE_PICKUP.has(String(a.event_key)));
  const n = (v: unknown) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
  const desk = Number(o.stop_desk) === 1;
  return {
    state: last ? last.event || humanize(String(last.event_key)) : null,
    color: null,
    situation: null,
    livreur: null,
    risk: null,
    canModify: can,
    canChangePhone: can,
    direct: can,
    pendingChange: false,
    modifications: null,
    modificationLimit: null,
    phoneChanges: null,
    phoneChangeLimit: null,
    phoneChangePrice: null,
    delivery: {
      type: x.OrderInfo ? (desk ? 'Stop desk' : 'Domicile') : null,
      hub: desk ? (o.station_code ?? o.station ?? null) : null,
      city: o.wilaya ?? (o.wilaya_id ? `Wilaya ${o.wilaya_id}` : null),
      district: o.commune ?? null,
      street: o.adresse ?? null,
    },
    amount: n(o.montant),
    deliveryPrice: n(o.tarif ?? o.tarif_livraison),
    returnPrice: n(o.tarif_retour),
    swap: null,
    history: acts
      .map((a) => ({
        at: String(a.date ?? a.created_at ?? ''),
        status: String(a.event || humanize(String(a.event_key))),
        color: null,
        hub: a.location ?? a.station ?? null,
        by: a.by ?? a.causer ?? a.driver ?? null,
        comment: a.remarque ?? a.comment ?? null,
        situations: [],
      }))
      .filter((a) => a.at)
      .sort((a, b) => b.at.localeCompare(a.at)),
    sms: [],
  };
}

/** Changes a parcel straight at NOEST (update/order), before pickup. */
async function changeDirect(c: CourierCompany, i: ChangeInput, p: Parcel | null, h?: Helpers) {
  needKeys(c, 'api_token', 'user_guid');
  const body: Record<string, unknown> = { tracking: i.item.tracking };
  if (i.kind === 'amount') {
    if (i.amount == null || !(i.amount >= 0)) throw new CourierError('Le nouveau montant manque');
    body.montant = Math.round(i.amount);
  } else if (i.kind === 'phone') {
    if (!i.phone) throw new CourierError('Le nouveau numéro manque');
    body.phone = localPhone(i.phone);
    if (i.phone2) body.phone_2 = localPhone(i.phone2);
  } else {
    if (!p) throw new CourierError('Commande introuvable');
    const toDesk = i.kind === 'delivery' ? !!i.stopdesk : p.is_stopdesk;
    if (i.kind === 'address' && toDesk) throw new CourierError('Colis livré en stop desk : changez plutôt le bureau (Domicile ↔ Stop desk)');
    const station = toDesk ? (i.kind === 'delivery' ? (i.hubExtId ?? null) : p.stopdesk_ext_id) : null;
    if (toDesk && !station) throw new CourierError('Choisissez le bureau NOEST (stop desk)');
    // at home: the commune as NOEST writes it (the new commune's own link), like a new parcel
    const atHome = { ...p, wilaya_id: i.wilayaId ?? p.wilaya_id, commune: i.commune ?? p.commune, is_stopdesk: false };
    const commune = !toDesk && h ? await noestCommuneOf(c, atHome, h) : (i.commune ?? p.commune ?? p.stopdesk_commune ?? '');
    Object.assign(body, {
      adresse: cut(i.address ?? p.address ?? i.commune ?? p.commune ?? '-', 250),
      wilaya_id: i.wilayaId ?? (station ? parseInt(String(station), 10) || p.wilaya_id : p.wilaya_id),
      commune,
      stop_desk: toDesk ? 1 : 0,
      station_code: station ?? undefined,
    });
    if (i.amount != null && i.amount >= 0) body.montant = Math.round(i.amount);
  }
  try {
    await api(c, '/update/order', body);
  } catch (e: any) {
    if (e instanceof CourierError && !/refuse les clés|ne répond pas|trop de demandes/.test(String(e.message))) {
      throw new CourierError(`${c.name} refuse la modification (colis sans doute déjà ramassé) : ${String(e.message).replace(`${c.name} : `, '')}`);
    }
    throw e;
  }
  return { extId: i.item.tracking, approved: true, direct: true };
}

export const noest: CourierAdapter = {
  statuses: STATUSES,
  async test(c) {
    needKeys(c, 'api_token', 'user_guid');
    await api(c, '/get/trackings/info', { trackings: [] }).catch(async (e) => {
      if (String(e.message).includes('refuse les clés')) throw e;
      await api(c, '/desks');
    });
    return { ok: true, message: `Connexion réussie à ${c.name} (NOEST).` };
  },
  async create(c, p, helpers) {
    needKeys(c, 'api_token', 'user_guid');
    if (p.is_stopdesk && !p.stopdesk_ext_id) throw new CourierError('Choisissez le bureau NOEST (stop desk) de la commande');
    // at home: the commune as NOEST writes it (its link); at a bureau NOEST needs the bureau only (API doc v2.4)
    const commune = p.is_stopdesk ? p.commune || p.stopdesk_commune || '' : await noestCommuneOf(c, p, helpers);
    const r = await api(c, '/create/order', {
      reference: p.ref,
      client: cut(p.customer_name || 'Client', 100),
      phone: p.phone,
      phone_2: p.phone2 || undefined,
      adresse: cut(p.address || p.commune || '-', 250),
      wilaya_id: p.wilaya_id,
      commune,
      montant: Math.round(p.total),
      remarque: cut(p.delivery_note, 250) || '',
      produit: cut(p.products, 250),
      type_id: p.is_exchange ? 2 : 1,
      poids: Math.max(1, Math.round(p.weight || 1)),
      stop_desk: p.is_stopdesk ? 1 : 0,
      station_code: p.is_stopdesk ? p.stopdesk_ext_id : undefined,
      stock: 0,
      can_open: flag(c, 'can_open', false) ? 1 : 0,
    });
    if (!r?.tracking) throw new CourierError(`${c.name} : pas de numéro de suivi`);
    if (flag(c, 'validate', true)) await api(c, '/valid/order', { tracking: r.tracking });
    return { tracking: r.tracking, extId: null, labelUrl: null };
  },
  async track(c, items) {
    const out = [];
    for (const group of chunks(items, 100)) {
      if (timeUp()) break;
      const r = await api(c, '/get/trackings/info', { trackings: group.map((g) => g.tracking) });
      for (const it of group) {
        const x = r?.[it.tracking];
        if (!x) continue;
        const acts = (x.activity ?? []).filter((a: any) => a?.event_key);
        const known = acts.filter((a: any) => a.event_key in STATUSES);
        const last = (known.length ? known : acts).at(-1);
        if (last) out.push({ id: it.id, key: last.event_key, status: last.event || humanize(last.event_key), at: last.date ?? null, ...weighed(x.OrderInfo, x.order_info, x) });
      }
    }
    return out;
  },
  /** The parcels NOEST says it paid (its « versement » line), 100 per call like `track`. */
  async paidParcels(c, items) {
    needKeys(c, 'api_token', 'user_guid');
    const out: PaidParcel[] = [];
    const got = await infos(c, items);
    for (const it of items) {
      const p = noestPaid(got.get(it.tracking));
      if (p) out.push({ id: it.id, tracking: it.tracking, ...p });
    }
    return out;
  },
  async handedBack(c, items) {
    needKeys(c, 'api_token', 'user_guid');
    const out: BackParcel[] = [];
    const got = await infos(c, items);
    // every parcel NOEST answered for (handed back or not): one it did not answer for (time up) stays as Pilotix had it
    for (const it of items) if (got.has(it.tracking)) out.push({ id: it.id, tracking: it.tracking, at: noestBack(got.get(it.tracking)) });
    return out;
  },
  async cancel(c, it) {
    await api(c, '/delete/order', { tracking: it.tracking });
  },
  async label(c, it) {
    return http(c.name, url(c, `/get/order/label?tracking=${encodeURIComponent(it.tracking)}`), { headers: auth(c), binary: true });
  },
  async stopdesks(c) {
    needKeys(c, 'api_token', 'user_guid');
    const r = await api(c, '/desks');
    return Object.values(r ?? {})
      .filter((d: any) => d && d.code)
      .map((d: any) => ({ extId: String(d.code), name: d.name || d.code, wilayaId: parseInt(String(d.code), 10) || null, commune: d.commune ?? null, address: d.address ?? null }));
  },
  /** NOEST's prices for this shop (GET fees, its NOEST space › Tarifs): at home, at a bureau, the return. */
  async fees(c) {
    needKeys(c, 'api_token', 'user_guid');
    return noestFees(await api(c, '/fees'));
  },
  /** NOEST's own communes of one wilaya: the confirmation checks the order's commune is one of them (like ZR), and the
   *  parcel leaves with NOEST's own spelling (modules/communelinks). */
  async communes(c, wilayaId) {
    return noestCommunes(c, wilayaId);
  },
  parcel(c, it) {
    return parcelInfo(c, it.tracking);
  },
  change(c, i, helpers, p) {
    return changeDirect(c, i, p, helpers);
  },
  async askReturn(c, it, note) {
    needKeys(c, 'api_token', 'user_guid');
    await api(c, '/ask/return', { tracking: it.tracking });
    if (String(note ?? '').trim()) await api(c, '/add/maj', { tracking: it.tracking, content: cut(String(note).trim(), 255) }).catch(() => undefined);
  },
  async retry(c, it, note) {
    needKeys(c, 'api_token', 'user_guid');
    await api(c, '/ask/new-tentative', { tracking: it.tracking });
    if (String(note ?? '').trim()) await api(c, '/add/maj', { tracking: it.tracking, content: cut(String(note).trim(), 255) }).catch(() => undefined);
  },
  async note(c, it, text) {
    needKeys(c, 'api_token', 'user_guid');
    const content = cut(String(text ?? '').trim(), 255);
    if (!content) throw new CourierError('La note est vide');
    await api(c, '/add/maj', { tracking: it.tracking, content });
  },
};
