// Courier payments (ZR first): only « Demander le paiement » asks the company to pay.
// Every payment the company makes is imported by itself — its details (parcels delivered / cancelled,
// refunds, labeling, office holding, storage) and its parcels — as one versement into a caisse: the parcels it pays are
// marked « argent reçu », and the versement's net is the company's own amount. Runs with the courier sync (every 30 min).
// A payment the company has not handed over yet waits as « à récupérer »: « Reçu » confirms it at ZR and imports it.
// A company without payment API that writes its payments on the parcels it pays (NOEST « versement ») gets the same
// payment « à récupérer », made by Pilotix from those parcels (linesRun), and the same « Reçu » (owner, 14 Dec 2026).
import { FOLLOW_ON_ROAD, SQL_FOLLOW_BACK, SQL_FOLLOW_DELIVERED } from '@pilotix/shared';
import { z } from 'zod';
import { ADAPTERS } from '../couriers/adapters';
import type { BackParcel, PaidParcel, PayBalance, PayLine, PayRequest, PayStatement } from '../couriers/types';
import { Db, iso, isoOrNull, num } from '../db';
import { bad, Ctx, notFound, proc, withActionLock } from '../rpc';
import { CAISSE_KEY_RE, CaisseKey, caisseLabelOf, cashOrders, checkCaisse, feesToTake, receive } from './cash';
import { addEvent, setFollow } from './orders';
import { applyPayFees } from './courierfees';

const isDemo = (ctx: Ctx) => !ctx.server;
const sys = (ctx: Ctx): Ctx => ({ ...ctx, session: { ...ctx.session, roles: [...ctx.session.roles, 'admin'], isAdmin: true } });
const parse = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v ?? {});
/**
 * The first day ZR pays on (its rule, the owner, 28 Nov 2026): asked before 14:00 (Algiers), the next day; from 14:00,
 * the day after. ZR refuses an earlier date (« RequestedDateMustBeInFuture »: 95 refusals for « tomorrow » on 27 Nov).
 */
export function firstPayDay(now: number) {
  const alg = new Date(now + 3_600_000); // Algiers is UTC+1 all year
  const days = alg.getUTCHours() < 14 ? 1 : 2;
  return { date: new Date(alg.getTime() + days * 86_400_000).toISOString().slice(0, 10), days };
}
const firstDay = (now: number) => firstPayDay(now).date;

export interface PayCfg {
  /** Retained for old clients; automatic payment requests are permanently disabled. */
  auto: boolean;
  /** caisse the payments go into */
  into: string;
}
const cfgOf = (config: unknown): PayCfg => {
  const p = (parse(config) as any).pay ?? {};
  return { auto: false, into: typeof p.into === 'string' && CAISSE_KEY_RE.test(p.into) ? p.into : 'main' };
};

const hasKeysOf = (credentials: unknown) => Object.values(parse(credentials) as Record<string, string>).some((v) => !!String(v ?? '').trim());
async function company(ctx: Ctx, id: number) {
  const c = (await ctx.db.query('SELECT id, name, kind, active, config, credentials FROM delivery_companies WHERE id = $1', [id]))[0];
  if (!c) throw notFound('Société introuvable');
  return { id: num(c.id), name: c.name as string, kind: c.kind as string, active: !!c.active, cfg: cfgOf(c.config), hasKeys: hasKeysOf(c.credentials) };
}
type Company = Awaited<ReturnType<typeof company>>;
/**
 * How a company's payments reach Pilotix: 'api' = its payment API (ZR: balance, requests, payments and their parcels),
 * 'lines' = the payment line it writes on each paid parcel (NOEST « versement »), made a payment « à récupérer » here;
 * null = neither (« Argent reçu » by hand only). In the browser preview, without keys too.
 */
export type PayMode = 'api' | 'lines';
export function payMode(ctx: Ctx, c: { kind: string; hasKeys: boolean; active: boolean }): PayMode | null {
  if (!c.active || !(c.hasKeys || isDemo(ctx))) return null;
  const a = (ADAPTERS as any)[c.kind];
  return a?.payments ? 'api' : a?.paidParcels ? 'lines' : null;
}
export const paySupported = (ctx: Ctx, c: { kind: string; hasKeys: boolean; active: boolean }) => payMode(ctx, c) !== null;

/** Each active company's payment mode, by id (the Caisse home: which payment boxes show). In the browser preview a
 *  company of 'lines' gets its first payment here, as ZR gets its own when its box opens. */
export async function payModes(ctx: Ctx): Promise<Map<number, PayMode>> {
  const out = new Map<number, PayMode>();
  for (const c of await ctx.db.query('SELECT id, kind, active, credentials FROM delivery_companies WHERE active ORDER BY id')) {
    const m = payMode(ctx, { kind: c.kind, active: !!c.active, hasKeys: hasKeysOf(c.credentials) });
    if (!m) continue;
    out.set(num(c.id), m);
    if (m === 'lines' && isDemo(ctx) && !(await ctx.db.query('SELECT 1 FROM courier_payments WHERE company_id = $1 LIMIT 1', [c.id]))[0]) await payRun(ctx, num(c.id));
  }
  return out;
}

const courier = (ctx: Ctx, action: string, args: Record<string, unknown>) => ctx.server!.courier(action, args, ctx);

// ---------------------------------------------------------------- browser preview: a ZR that pays
async function demoRun(ctx: Ctx, c: Company) {
  const del = await ctx.db.query(
    `SELECT o.id, o.tracking, o.customer_name, o.total, o.delivered_at FROM orders o
     WHERE o.company_id = $1 AND o.follow_status = 'delivered' AND NOT o.cashed AND o.tracking IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM courier_payments p WHERE p.company_id = $1 AND p.lines @> jsonb_build_array(jsonb_build_object('tracking', o.tracking)))
     ORDER BY o.delivered_at NULLS FIRST, o.id`,
    [c.id],
  );
  const fee = (t: number) => Math.min(t, 450);
  const ready = del.slice(0, Math.ceil(del.length / 2));
  const later = del.slice(ready.length);
  const sum = (l: any[]) => l.reduce((s, o) => s + num(o.total) - fee(num(o.total)), 0);
  // one payment waiting at the ZR office (made from the oldest parcels), if none waits yet
  const waiting = (await ctx.db.query('SELECT 1 FROM courier_payments WHERE company_id = $1 AND NOT done', [c.id]))[0];
  let pay = ready;
  if (!waiting && ready.length >= 3) {
    const take = ready.slice(0, Math.min(14, ready.length));
    pay = ready.slice(take.length);
    const lines: PayLine[] = take.map((o: any) => ({ tracking: o.tracking, customer: o.customer_name, type: 'Livré', amount: num(o.total) - fee(num(o.total)), costs: 0, comment: null }));
    const amount = lines.reduce((s, l) => s + l.amount, 0) - 150 * 2;
    const n = num((await ctx.db.query('SELECT count(*) AS n FROM courier_payments WHERE company_id = $1', [c.id]))[0].n) + 1;
    await ctx.db.query(
      `INSERT INTO courier_payments (company_id, ext_id, ref, amount, status, done, at, place, details, lines) VALUES ($1,$2,$3,$4,'Prêt',false,$5,$6,$7,$8)`,
      [c.id, `demo-${c.id}-${n}`, `PAY-${String(240 + n).padStart(5, '0')}`, amount, new Date(ctx.now() - 3_600_000).toISOString(), 'ZR Hub Alger', JSON.stringify({ parcelsDelivered: take.length, parcelsCancelled: 0, refundsCredited: 0, refundsDebited: 0, labelingItems: 2, labeling: 300, officeHoldingItems: 0, officeHolding: 0, storage: 0 }), JSON.stringify(lines)],
    );
  }
  await saveBalance(ctx, c.id, { paid: num((await ctx.db.query('SELECT COALESCE(sum(amount),0) AS v FROM courier_payments WHERE company_id = $1 AND done', [c.id]))[0].v), ready: sum(pay), delivered: sum(del), notReady: sum(later) });
  return { requested: false };
}

// ---------------------------------------------------------------- a company that writes its payments on its parcels (NOEST)
/** How far back its parcels not received yet are read, and at most how many. */
const LINES_DAYS = 120;
const LINES_MAX = 1000;
const LINE_PAID = 'Livré';
const LINE_RETURN = 'Retour';
const DAY_EXT = (day: string) => `v-${day}`;

/** A courier's time as an exact time: a plain one (NOEST « 2026-12-13 10:22:11 ») is Algiers time. */
export function courierTime(at: string | null): string | null {
  const s = String(at ?? '').trim().replace(' ', 'T');
  if (!s) return null;
  const t = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00+01:00` : `${s}+01:00`);
  return isNaN(t) ? null : new Date(t).toISOString();
}
/** The Algiers day (YYYY-MM-DD) of an exact time: Algiers is UTC+1 all year. */
const algDay = (isoAt: string) => new Date(Date.parse(isoAt) + 3_600_000).toISOString().slice(0, 10);

/**
 * A company without payment API that writes each payment on the parcels it pays (NOEST « versement », adapter
 * `paidParcels`): its delivered parcels not received yet are read (`read`: the full sync every 30 minutes and ↻; the
 * fast one only keeps the amounts right). The parcels it paid become one payment « à récupérer » per day it paid,
 * with the return fees waiting for its money (taken once, as with « Argent reçu »); « Reçu » puts it in a caisse
 * (importPayment, as ZR's), and a payment the shop confirmed it received there goes in by itself (linesAuto: the owner,
 * 15 Dec 2026, « i do not wanna tap i want it to be automatically »; before: « automatic + 1 tap Reçu like ZR »).
 * A return's fee goes only into the first payment the company made after handing that return back to the shop
 * (adapter `handedBack`, read with the parcels): NOEST's slip of 14 Dec 2026 (transaction 686503, 38 270 DA) took the
 * two returns it handed back on 18 Oct and none of the six Pilotix had put in (handed back at 12:01, after it, or not
 * yet) — Pilotix had counted 37 070 DA.
 */
async function linesRun(ctx: Ctx, c: Company, read: boolean) {
  let paid: PaidParcel[] = [];
  // the returns read this time: tracking → handed back at, or null (not handed back); 'keep': not read this time (the
  // fast sync), the return lines already placed stay; 'all': a company that does not say it (each waiting fee with its
  // oldest payment, as before)
  let back: Backs = (ADAPTERS as any)[c.kind]?.handedBack ? 'keep' : 'all';
  if (read) {
    const parcels = await ctx.db.query(
      `SELECT o.id, o.tracking FROM orders o WHERE o.company_id = $1 AND o.follow_status IN (${SQL_FOLLOW_DELIVERED}) AND NOT o.cashed
         AND o.tracking IS NOT NULL AND o.livreur_id IS NULL AND COALESCE(o.delivered_at, o.updated_at) > $2::timestamptz
       ORDER BY o.delivered_at NULLS FIRST, o.id LIMIT ${LINES_MAX}`,
      [c.id, new Date(ctx.now() - LINES_DAYS * 86_400_000).toISOString()],
    );
    const items = parcels.map((p: any) => ({ id: num(p.id), tracking: String(p.tracking), extId: null }));
    if (items.length) paid = isDemo(ctx) ? await demoPaid(ctx, c, items) : ((await courier(ctx, 'paidParcels', { companyId: c.id, items })) as PaidParcel[]);
    if (back === 'keep') {
      const rets = (await feesToTake(ctx.db)).filter((f) => f.companyId === c.id && f.kind === 'return' && f.tracking).slice(0, LINES_MAX);
      const items = rets.map((f) => ({ id: f.id, tracking: f.tracking!, extId: null }));
      const got: BackParcel[] = !items.length ? [] : isDemo(ctx) ? demoBack(ctx, items) : ((await courier(ctx, 'handedBack', { companyId: c.id, items })) as BackParcel[]);
      // tracking → handed back at (exact time), or null: not handed back; a return it did not answer for, or whose time
      // cannot be read: not in it (stays where it was)
      back = new Map(got.flatMap((b): [string, string | null][] => (!b.at ? [[b.tracking, null]] : courierTime(b.at) ? [[b.tracking, courierTime(b.at)]] : [])));
    }
  }
  const backs = back;
  // the moment payments start going into the caisse by themselves for this company (set on its first full read)
  const from = read ? await autoFrom(ctx, c) : null;
  // one read of this company at a time: its payments made right, then the received ones into the caisse (a second read
  // cannot change a payment between the two)
  return withActionLock(ctx.db, `paylines:${c.id}`, ctx.session.profile.id, 'Les versements de cette société sont déjà en cours de lecture', async () => {
    const res = await ctx.db.tx((tx) => applyPaid(tx, c, paid, ctx.now(), backs));
    return from ? { ...res, imported: await linesAuto(ctx, c, from) } : res;
  });
}

/**
 * Into the caisse by itself (the owner, 15 Dec 2026: « i do not wanna tap i want it to be automatically »): a payment
 * whose every parcel the shop confirmed it received at the company (NOEST « Montant reçu par le partenaire », its PV de
 * caisse code), at Pilotix's count, into the company's caisse — after each full read. Only money received since this
 * rule started for the company (`payAutoFrom`, an hour of margin for a payment taken before its first read): one received
 * before it (NOEST-20261214: 600 DA of two returns Pilotix never had; a company just connected: its old payments) waits
 * for « Reçu » and its « Montant reçu ». One payment that cannot go in (its caisse removed) does not stop the others.
 */
async function linesAuto(ctx: Ctx, c: Company, from: string) {
  const after = new Date(Date.parse(from) - AUTO_MARGIN).toISOString();
  const rows = await ctx.db.query(
    `SELECT id, lines FROM courier_payments WHERE company_id = $1 AND imported_at IS NULL AND handover_id IS NULL AND move_id IS NULL AND NOT done ORDER BY at, id`,
    [c.id],
  );
  let n = 0;
  const errors: string[] = [];
  for (const r of rows) {
    if (!allReceived(r.lines, after)) continue;
    try {
      if (await importPayment(ctx, num(r.id), c.cfg.into, undefined, { autoAfter: after })) n++;
    } catch (e: any) {
      // « Reçu » pressed at the same moment: it is that one's
      if (e?.code === 'conflict' || /déjà dans une caisse/.test(String(e?.message ?? ''))) continue;
      errors.push(String(e?.message ?? e));
    }
  }
  if (errors.length) throw bad(`${c.name} : ${errors.length} paiement${errors.length > 1 ? 's' : ''} pas mis en caisse tout seul — ${errors[0]}`);
  return n;
}
const AUTO_MARGIN = 3_600_000;
/** Every parcel of the payment received at the company, the last one at or after `after` (ISO). */
function allReceived(lines: unknown, after: string) {
  const l = parse(lines ?? null);
  const paidLines = (Array.isArray(l) ? (l as PayLine[]) : []).filter((x) => x.amount > 0);
  if (!paidLines.length || !paidLines.every((x) => !!x.received && !isNaN(Date.parse(x.received)))) return false;
  return Math.max(...paidLines.map((x) => Date.parse(x.received!))) >= Date.parse(after);
}

/** When a company's payments read on its parcels started going into the caisse by themselves: its first full read with
 *  this rule (kept in its config, `payAutoFrom`); the browser preview: always. */
async function autoFrom(ctx: Ctx, c: Company): Promise<string> {
  if (isDemo(ctx)) return '1970-01-01T00:00:00.000Z';
  const cfg = parse((await ctx.db.query('SELECT config FROM delivery_companies WHERE id = $1', [c.id]))[0]?.config ?? null) as any;
  if (typeof cfg?.payAutoFrom === 'string' && !isNaN(Date.parse(cfg.payAutoFrom))) return cfg.payAutoFrom;
  // set once (two first reads at the same moment: the first one's time stays)
  const now = new Date(ctx.now()).toISOString();
  await ctx.db.query(
    `UPDATE delivery_companies SET config = jsonb_set(COALESCE(config, '{}'::jsonb), '{payAutoFrom}', to_jsonb($2::text)) WHERE id = $1 AND (config IS NULL OR config->>'payAutoFrom' IS NULL)`,
    [c.id, now],
  );
  const again = parse((await ctx.db.query('SELECT config FROM delivery_companies WHERE id = $1', [c.id]))[0]?.config ?? null) as any;
  return typeof again?.payAutoFrom === 'string' && !isNaN(Date.parse(again.payAutoFrom)) ? again.payAutoFrom : now;
}
type Backs = Map<string, string | null> | 'keep' | 'all';

/** The browser preview: the oldest half of its returns handed back three hours ago (before its payment, an hour ago):
 *  their fees go with it; the others not yet. */
function demoBack(ctx: Ctx, items: { id: number; tracking: string }[]): BackParcel[] {
  const at = new Date(ctx.now() - 3 * 3_600_000).toISOString();
  const half = Math.ceil(items.length / 2);
  return items.map((p, k) => ({ id: p.id, tracking: p.tracking, at: k < half ? at : null }));
}

/** The browser preview: the company « paid » its oldest parcels not in a payment yet (14 at most, 3 at least) an hour
 *  ago — while none of its payments waits. */
async function demoPaid(ctx: Ctx, c: Company, items: { id: number; tracking: string }[]): Promise<PaidParcel[]> {
  if ((await ctx.db.query('SELECT 1 FROM courier_payments WHERE company_id = $1 AND imported_at IS NULL LIMIT 1', [c.id]))[0]) return [];
  const at = new Date(ctx.now() - 3_600_000).toISOString();
  const take = items.slice(0, 14);
  // the shop received it at the company the same minute (its PV de caisse): into the caisse by itself
  return take.length >= 3 ? take.map((p) => ({ id: p.id, tracking: p.tracking, at, cancelled: false, received: at })) : [];
}

/**
 * The company's payments still to take, made to match what it says (`paid`) and our orders now: new paid parcels added
 * to the payment of their day, parcels it took back or that left « livrée, pas reçue » (received by hand, corrected)
 * removed, the return fees still waiting added, every amount counted again as the company card counts it. A payment
 * « Reçu » or in a caisse is never touched; a payment left without a paid parcel is removed.
 */
async function applyPaid(db: Db, c: Company, paid: PaidParcel[], now: number, handed: Backs = 'all') {
  const pays = await db.query('SELECT id, ext_id, done, imported_at, handover_id, move_id, at, lines FROM courier_payments WHERE company_id = $1 ORDER BY id FOR UPDATE', [c.id]);
  const linesOf = (p: any): PayLine[] => {
    const l = parse(p.lines ?? null);
    return Array.isArray(l) ? (l as PayLine[]) : [];
  };
  type Open = { id: number | null; extId: string; at: string | null; lines: PayLine[]; was: string };
  const open: Open[] = pays
    .filter((p: any) => !p.imported_at && !p.handover_id && !p.move_id && !p.done)
    .map((p: any) => ({ id: num(p.id), extId: String(p.ext_id), at: isoOrNull(p.at), lines: linesOf(p), was: JSON.stringify([linesOf(p), isoOrNull(p.at)]) }));
  const extIds = new Set(pays.map((p: any) => String(p.ext_id)));
  // a parcel in any of its payments (to take, or taken) is never put in a second one
  const known = new Set(pays.flatMap((p: any) => linesOf(p).map((l) => l.tracking)).filter(Boolean) as string[]);
  // taken back by the company: out of the payment still to take
  const back = new Set(paid.filter((x) => x.cancelled).map((x) => x.tracking));
  for (const p of open) p.lines = p.lines.filter((l) => !(l.amount > 0 && l.tracking && back.has(l.tracking)));
  // newly paid: into the payment of the day it paid (a new one when that day has none still to take)
  const fresh = paid.filter((x) => !x.cancelled && !known.has(x.tracking));
  const orders = new Map((await cashOrders(db, fresh.map((x) => x.id))).map((o) => [o.id, o]));
  let added = 0;
  for (const x of fresh) {
    const o = orders.get(x.id);
    // still delivered, not received, the company's own, with money to receive (else it stays with « Argent reçu »)
    if (!o || o.cashed || o.livreurId || o.companyId !== c.id || o.net <= 0 || o.tracking !== x.tracking) continue;
    const at = courierTime(x.at) ?? new Date(now).toISOString();
    const day = algDay(at);
    let p = open.find((q) => q.extId === DAY_EXT(day) || q.extId.startsWith(`${DAY_EXT(day)}-`));
    if (!p) {
      let k = 1;
      while (extIds.has(k === 1 ? DAY_EXT(day) : `${DAY_EXT(day)}-${k}`)) k++;
      const extId = k === 1 ? DAY_EXT(day) : `${DAY_EXT(day)}-${k}`;
      extIds.add(extId);
      p = { id: null, extId, at: null, lines: [], was: '' };
      open.push(p);
    }
    p.lines.push({ tracking: o.tracking, customer: o.customerName, type: LINE_PAID, amount: o.net, costs: 0, comment: null, received: x.received ? courierTime(x.received) : null });
    if (!p.at || at > p.at) p.at = at;
    known.add(x.tracking);
    added++;
  }
  // every paid parcel still delivered and not received, at its amount now (the card's own count)
  const paidLines = open.flatMap((p) => p.lines.filter((l) => l.amount > 0 && l.tracking));
  const byTrack = new Map<string, number>();
  if (paidLines.length) {
    for (const r of await db.query('SELECT id, tracking FROM orders WHERE company_id = $1 AND tracking = ANY($2)', [c.id, paidLines.map((l) => l.tracking)])) byTrack.set(String(r.tracking), num(r.id));
  }
  const now_ = new Map((await cashOrders(db, [...byTrack.values()])).map((o) => [o.tracking, o]));
  // the return fees still waiting for this company's money: each one in one payment still to take
  const waits = new Map((await feesToTake(db)).filter((f) => f.companyId === c.id && f.kind === 'return' && f.tracking).map((f) => [f.tracking!, f]));
  const backAt = handed instanceof Map ? handed : null;
  const inOpen = new Set<string>();
  // what the company says now about each paid parcel's money handed over (a parcel not read this time keeps what it had)
  const got = new Map(paid.filter((x) => !x.cancelled).map((x) => [x.tracking, x.received ? courierTime(x.received) : null]));
  for (const p of open) {
    p.lines = p.lines.flatMap((l): PayLine[] => {
      if (!l.tracking) return [];
      if (l.amount > 0) {
        const o = now_.get(l.tracking);
        const received = got.has(l.tracking) ? got.get(l.tracking)! : (l.received ?? null);
        return o && !o.cashed && !o.livreurId && o.net > 0 ? [{ ...l, customer: o.customerName, amount: o.net, received }] : [];
      }
      // read this time (handed back or not): placed again below, by its handover; one not read stays where it was
      if (backAt?.has(l.tracking)) return [];
      const f = waits.get(l.tracking);
      if (!f || inOpen.has(l.tracking)) return [];
      inOpen.add(l.tracking);
      return [{ ...l, amount: -(f.fee + f.weight) }];
    });
  }
  const withPaid = open.filter((p) => p.lines.some((l) => l.amount > 0)).sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? ''));
  const place = (p: { lines: PayLine[] }, f: { tracking: string | null; fee: number; weight: number }) => {
    p.lines.push({ tracking: f.tracking, customer: null, type: LINE_RETURN, amount: -(f.fee + f.weight), costs: 0, comment: null });
    inOpen.add(f.tracking!);
  };
  if (backAt) {
    // the company takes a return's fee from the first payment it makes after handing that return back, never before
    // (NOEST, 14 Dec 2026); not handed back yet: in no payment, its fee waits
    for (const f of waits.values()) {
      const t = backAt.get(f.tracking!);
      if (!t || inOpen.has(f.tracking!) || f.fee + f.weight <= 0) continue;
      const p = withPaid.find((q) => q.at && Date.parse(q.at) >= Date.parse(t));
      if (p) place(p, f);
    }
  } else if (handed === 'all' && withPaid[0]) {
    // a company that does not say when it hands returns back: with the oldest payment still to take
    for (const f of waits.values()) if (!inOpen.has(f.tracking!) && f.fee + f.weight > 0) place(withPaid[0], f);
  }
  // the returns' customers (the payment's parcel list shows them)
  const noName = open.flatMap((p) => p.lines.filter((l) => l.amount < 0 && !l.customer && l.tracking).map((l) => l.tracking!));
  if (noName.length) {
    const names = new Map((await db.query('SELECT tracking, customer_name FROM orders WHERE company_id = $1 AND tracking = ANY($2)', [c.id, noName])).map((r: any) => [String(r.tracking), (r.customer_name ?? null) as string | null]));
    for (const p of open) p.lines = p.lines.map((l) => (l.amount < 0 && !l.customer && l.tracking && names.get(l.tracking) ? { ...l, customer: names.get(l.tracking)! } : l));
  }
  let removed = 0;
  let waiting = 0;
  const prefix = (c.name.trim().split(/\s+/)[0] || c.kind).toUpperCase();
  for (const p of open) {
    const n = p.lines.filter((l) => l.amount > 0).length;
    if (!n) {
      if (p.id) {
        await db.query('DELETE FROM courier_payments WHERE id = $1 AND imported_at IS NULL AND handover_id IS NULL AND move_id IS NULL AND NOT done', [p.id]);
        removed++;
      }
      continue;
    }
    waiting++;
    if (p.id && JSON.stringify([p.lines, p.at]) === p.was) continue;
    const amount = p.lines.reduce((s, l) => s + Math.round(num(l.amount)), 0);
    const details = { parcelsDelivered: n, parcelsCancelled: p.lines.length - n };
    if (p.id) await db.query('UPDATE courier_payments SET amount = $2, at = $3, details = $4, lines = $5 WHERE id = $1 AND imported_at IS NULL', [p.id, amount, p.at, JSON.stringify(details), JSON.stringify(p.lines)]);
    else {
      // « NOEST-20261213 », « NOEST-20261213-2 » for a second payment of that day
      const m = /^v-(\d{4})-(\d{2})-(\d{2})(?:-(\d+))?$/.exec(p.extId);
      const ref = m ? `${prefix}-${m[1]}${m[2]}${m[3]}${m[4] ? `-${m[4]}` : ''}` : `${prefix}-${p.extId}`;
      await db.query(
        `INSERT INTO courier_payments (company_id, ext_id, ref, amount, status, done, at, place, details, lines) VALUES ($1,$2,$3,$4,'Versement',false,$5,$6,$7,$8)
         ON CONFLICT (company_id, ext_id) DO NOTHING`,
        [c.id, p.extId, ref, amount, p.at, c.name, JSON.stringify(details), JSON.stringify(p.lines)],
      );
    }
  }
  return { waiting, added, removed };
}

// ---------------------------------------------------------------- the sync
async function saveBalance(ctx: Ctx, companyId: number, b: PayBalance, error: string | null = null) {
  await ctx.db.query(
    `INSERT INTO courier_balances (company_id, paid, ready, delivered, not_ready, error, at) VALUES ($1,$2,$3,$4,$5,$6,now())
     ON CONFLICT (company_id) DO UPDATE SET paid=$2, ready=$3, delivered=$4, not_ready=$5, error=$6, at=now()`,
    [companyId, b.paid, b.ready, b.delivered, b.notReady, error],
  );
}
const pendingRequest = async (ctx: Ctx, companyId: number) =>
  (await ctx.db.query(`SELECT id FROM courier_pay_requests WHERE company_id = $1 AND approved IS NULL AND (date IS NULL OR date >= (now() AT TIME ZONE 'Africa/Algiers')::date - 3) LIMIT 1`, [companyId]))[0];

/**
 * One company: read balance, existing requests and payments (new ones imported).
 * No synchronization path may initiate a payment request, regardless of stored configuration.
 */
export async function payRun(ctx: Ctx, companyId: number, o: { lines?: boolean } = {}) {
  const c = await company(ctx, companyId);
  const mode = payMode(ctx, c);
  if (!mode) return { company: c.name, imported: 0, requested: false };
  // a company that writes its payments on its parcels (NOEST): its payments « à récupérer », and into the caisse by itself once the shop confirmed it received them (linesAuto)
  if (mode === 'lines') return { company: c.name, imported: 0, requested: false, ...(await linesRun(ctx, c, o.lines !== false)) };
  let imported = 0;
  if (isDemo(ctx)) {
    const r = await demoRun(ctx, c);
    return { company: c.name, imported, requested: r.requested };
  }
  let bal: PayBalance;
  try {
    bal = (await courier(ctx, 'payBalance', { companyId })) as PayBalance;
  } catch (e: any) {
    await ctx.db.query(`INSERT INTO courier_balances (company_id, error) VALUES ($1,$2) ON CONFLICT (company_id) DO UPDATE SET error=$2, at=now()`, [companyId, String(e?.message ?? e).slice(0, 300)]);
    throw e;
  }
  await saveBalance(ctx, companyId, bal);
  const reqs = (await courier(ctx, 'payRequests', { companyId })) as PayRequest[];
  for (const r of reqs)
    await ctx.db.query(
      `INSERT INTO courier_pay_requests (company_id, ext_id, date, approved, comment, at) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (company_id, ext_id) DO UPDATE SET date=$3, approved=$4, comment=$5`,
      [companyId, r.extId, r.date, r.approved, r.comment, r.at],
    );
  const pays = (await courier(ctx, 'payments', { companyId })) as PayStatement[];
  for (const p of pays) {
    await ctx.db.query(
      `INSERT INTO courier_payments (company_id, ext_id, ref, amount, status, done, at, done_at, place, request_id, details) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (company_id, ext_id) DO UPDATE SET ref=$3, amount=$4, status=$5, done=courier_payments.done OR $6, done_at=COALESCE($8, courier_payments.done_at), place=$9, details=$11`,
      [companyId, p.extId, p.ref, p.amount, p.status, p.done, p.at, p.doneAt, p.place, p.requestId, JSON.stringify(p.details)],
    );
  }
  // still to pick up: its parcels known now, so each order shows « Payé par ZR · à récupérer » (the next run tries again)
  for (const w of await ctx.db.query('SELECT id, ext_id FROM courier_payments WHERE company_id = $1 AND NOT done AND lines IS NULL ORDER BY at DESC LIMIT 5', [companyId])) {
    try {
      const lines = (await courier(ctx, 'payLines', { companyId, extId: w.ext_id })) as PayLine[];
      await ctx.db.query('UPDATE courier_payments SET lines = $2 WHERE id = $1 AND lines IS NULL', [w.id, JSON.stringify(lines)]);
      // what ZR took on each parcel (its prices, its weight fee): the orders' fees are exact now
      await applyPayFees(ctx.db, companyId, lines, new Date(ctx.now()).toISOString());
    } catch {
      // not now
    }
  }
  // handed over and not in a caisse yet → imported now
  const todo = await ctx.db.query('SELECT id FROM courier_payments WHERE company_id = $1 AND done AND imported_at IS NULL ORDER BY at', [companyId]);
  for (const t of todo) {
    try {
      await importPayment(ctx, num(t.id), c.cfg.into);
      imported++;
    } catch (e: any) {
      // someone is importing it by hand right now: it is theirs
      if (e?.code === 'conflict') continue;
      throw e;
    }
  }
  return { company: c.name, imported, requested: false };
}

/** Every company that pays through its API or writes its payments on its parcels (called by the courier sync; `lines`:
 *  false in the fast sync every 5 minutes, which reads no parcel again — the full one every 30 minutes does). */
export async function payRunAll(ctx: Ctx, o: { lines?: boolean } = {}) {
  const rows = await ctx.db.query('SELECT id FROM delivery_companies WHERE active ORDER BY id');
  const out: { company: string; imported: number; requested: boolean; error?: string }[] = [];
  for (const r of rows) {
    const c = await company(ctx, num(r.id));
    if (!paySupported(ctx, c)) continue;
    try {
      out.push(await payRun(ctx, c.id, o));
    } catch (e: any) {
      out.push({ company: c.name, imported: 0, requested: false, error: e?.message ?? 'Erreur' });
    }
  }
  return out;
}

/**
 * A payment into a caisse: its parcels marked « argent reçu » (delivered first if we did not know yet), net = its amount
 * minus the parcels already received by hand (their money is already in a caisse: counted once, not twice).
 * One import at a time per payment (the « Reçu » click and the 30-minute job), and all or nothing: a crash halfway
 * leaves the payment not imported, never half in a caisse.
 * `received`: the money really handed over, typed on « Reçu » for a payment Pilotix counted itself (NOEST: no figure from
 * the company, and it does not say which returns it charged). The caisse gets exactly that; Pilotix's own count stays on
 * the payment (`details.counted`) (the owner, 15 Dec 2026: « 3 », a « Montant reçu » box on « Reçu »).
 */
async function importPayment(ctx: Ctx, payId: number, into: string, received?: number, o: { autoAfter?: string } = {}) {
  await checkCaisse(ctx.db, into);
  return withActionLock(ctx.db, `payimport:${payId}`, ctx.session.profile.id, 'Ce paiement est déjà en cours d’import', () =>
    ctx.db.tx((tx) => importPaymentTx({ ...ctx, db: tx }, payId, into, received, o)),
  );
}

/** `o.autoAfter`: put in by itself (linesAuto) — only if, locked, it is still a payment whose every parcel the shop
 *  received there (since that time); else nothing (null). */
async function importPaymentTx(ctx: Ctx, payId: number, into: string, received?: number, o: { autoAfter?: string } = {}) {
  const p = (await ctx.db.query('SELECT * FROM courier_payments WHERE id = $1 FOR UPDATE', [payId]))[0];
  if (!p) throw notFound('Paiement introuvable');
  if (o.autoAfter && (p.imported_at || p.done || !allReceived(p.lines, o.autoAfter))) return null;
  const live = p.handover_id && (await ctx.db.query('SELECT 1 FROM cash_handovers WHERE id = $1 AND cancelled_at IS NULL', [p.handover_id]))[0];
  const liveMove = p.move_id && (await ctx.db.query('SELECT 1 FROM cash_moves WHERE id = $1 AND cancelled_at IS NULL', [p.move_id]))[0];
  if (live || liveMove) throw bad('Ce paiement est déjà dans une caisse');
  const companyId = num(p.company_id);
  let lines = (parse(p.lines ?? null) as PayLine[] | null) ?? null;
  if (!Array.isArray(lines)) {
    lines = isDemo(ctx) ? [] : ((await courier(ctx, 'payLines', { companyId, extId: p.ext_id })) as PayLine[]);
    await ctx.db.query('UPDATE courier_payments SET lines = $2 WHERE id = $1', [payId, JSON.stringify(lines)]);
  }
  // what the company took on each parcel (its prices, its weight fee): exact on the orders before they are received
  await applyPayFees(ctx.db, companyId, lines, new Date(ctx.now()).toISOString());
  const tracks = [...new Set(lines.filter((l) => l.tracking && l.amount > 0).map((l) => l.tracking!))];
  const orders = tracks.length ? await ctx.db.query('SELECT id, tracking, follow_status, cashed, fee_taken, fee_payment_id FROM orders WHERE company_id = $1 AND tracking = ANY($2) FOR UPDATE', [companyId, tracks]) : [];
  const unpaid = orders.filter((o: any) => !o.cashed);
  // parcels already received by hand: their part of this payment is already in a caisse
  const cashedTracks = new Set(orders.filter((o: any) => o.cashed).map((o: any) => String(o.tracking)));
  const already = lines.filter((l) => l.tracking && l.amount > 0 && cashedTracks.has(l.tracking)).reduce((s, l) => s + Math.round(num(l.amount)), 0);
  // The returns and swaps whose fee the company took in this payment: a return has its own line, a swap's fee is on the
  // line of the parcel it gave to another customer. A fee an « Argent reçu » already took by hand is in a caisse already
  // (out of it): this payment gives it back, so it never comes out twice. The others are taken here, once.
  const allTracks = [...new Set(lines.filter((l) => l.tracking).map((l) => l.tracking!))];
  const retTracks = allTracks.filter((t) => !tracks.includes(t));
  const feeRows = allTracks.length
    ? await ctx.db.query(
        `SELECT o.id, o.follow_status, o.fee_taken_at, o.fee_taken, o.fee_payment_id, s.swap_to
         FROM orders o LEFT JOIN LATERAL (SELECT (e.data->>'swap_to')::bigint AS swap_to, e.data->>'tracking' AS swap_tracking FROM order_events e
             WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.data->>'swap_to' IS NOT NULL ORDER BY e.at DESC, e.id DESC LIMIT 1) s ON true
         WHERE o.company_id = $1 AND ((o.follow_status IN (${SQL_FOLLOW_BACK}) AND o.tracking = ANY($2))
            OR (o.follow_status = 'cancelled' AND o.sub_status = 'annule_swappe' AND (s.swap_tracking = ANY($3) OR s.swap_to = ANY($4))))
         FOR UPDATE OF o`,
        [companyId, retTracks, allTracks, orders.map((o: any) => num(o.id))],
      )
    : [];
  const byHand = (o: any) => o.fee_taken !== null && o.fee_taken !== undefined && !o.fee_payment_id;
  const cashedIds = new Set(orders.filter((o: any) => o.cashed).map((o: any) => num(o.id)));
  // (a swap whose parcel was received by hand: that parcel's line holds the swap fee already)
  const feesByHand =
    feeRows.filter((o: any) => byHand(o) && !(o.follow_status === 'cancelled' && cashedIds.has(num(o.swap_to)))).reduce((s: number, o: any) => s + num(o.fee_taken), 0) +
    // « En retour » parcels the company delivered after all: the return fee taken by hand comes back
    orders.filter((o: any) => byHand(o)).reduce((s: number, o: any) => s + num(o.fee_taken), 0);
  const feeTake = feeRows.filter((o: any) => !o.fee_taken_at).map((o: any) => num(o.id));
  // Pilotix's own count of this payment: kept from the first « Reçu » (a versement cancelled, then received again)
  const details = (parse(p.details ?? null) ?? {}) as Record<string, number>;
  const counted = details.counted !== undefined && details.counted !== null ? num(details.counted) : num(p.amount);
  const amount = received ?? num(p.amount);
  // what goes into the caisse: the money handed over, minus its parcels' money already put in a caisse by hand, plus
  // the return fees already taken out by hand (this payment takes them, once) — in all, the caisse holds `amount`
  if (received !== undefined && received - already + feesByHand < 0)
    throw bad(`Le montant tapé (${received} DA) est plus petit que l’argent de ses colis déjà reçu à la main (${already - feesByHand} DA) : vérifiez le montant`);
  const net = Math.max(0, amount - already + feesByHand);
  // ZR paid them: they were delivered, even if its status did not reach us yet
  // (« En retour » too: marked so by the Suivi, the company delivered it after all and paid it)
  const late = unpaid.filter((o: any) => o.follow_status !== 'delivered' && ([...FOLLOW_ON_ROAD, 'failed', 'alert', 'returning'] as string[]).includes(o.follow_status)).map((o: any) => num(o.id));
  if (late.length) {
    const by = (await ctx.db.query('SELECT name FROM delivery_companies WHERE id = $1', [companyId]))[0]?.name ?? null;
    await setFollow(sys(ctx), { ids: late, status: 'delivered', note: `Payé par la société (paiement ${p.ref ?? p.ext_id})` } as any, { system: true, courier: true, by });
  }
  const ids = unpaid.filter((o: any) => o.follow_status === 'delivered' || o.follow_status === 'exchanged' || late.includes(num(o.id))).map((o: any) => num(o.id));
  const byHandNote = [
    received !== undefined && received !== counted ? `${received} DA reçus, Pilotix comptait ${counted} DA` : '',
    already ? `dont ${already} DA déjà reçus à la main` : '',
    feesByHand ? `${feesByHand} DA de frais de retour déjà sortis à la main` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const note = `Paiement ${p.ref ?? String(p.ext_id).slice(0, 8)}${o.autoAfter ? ' (mis en caisse tout seul)' : ''}${byHandNote ? ` (${byHandNote})` : ''}`;
  let handoverId: number | null = null;
  let moveId: number | null = null;
  if (ids.length) {
    const r = await receive(sys(ctx), ids, note, false, into, { net });
    handoverId = r.handovers[0] ?? null;
  } else if (net > 0) {
    const m = await ctx.db.query(`INSERT INTO cash_moves (caisse, amount, kind, note, created_by) VALUES ($1,$2,'income',$3,$4) RETURNING id`, [into, net, note, ctx.session.profile.id]);
    moveId = num(m[0].id);
  }
  // the fees the company took in this payment: taken, once (cancelling its versement puts them back to take)
  if (feeTake.length) {
    await ctx.db.query('UPDATE orders SET fee_taken_at = now(), fee_taken = NULL, fee_payment_id = $2, fee_handover_id = $3 WHERE id = ANY($1)', [feeTake, payId, handoverId]);
    for (const o of feeTake) await addEvent(ctx.db, o, null, 'note', null, 'event', `Frais de retour pris par la société dans son paiement ${p.ref ?? String(p.ext_id).slice(0, 8)}`);
  }
  // a typed amount: the payment now says what was handed over, and keeps Pilotix's count beside it; « Reçu » (done) in
  // the same transaction as the money (a payment read on its parcels — NOEST — is done only once it is in a caisse)
  await ctx.db.query(
    'UPDATE courier_payments SET handover_id=$2, move_id=$3, caisse=$4, matched=$5, unmatched=$6, imported_at=now(), imported_by=$7, amount=COALESCE($8, amount), details=COALESCE($9::jsonb, details), done=true, done_at=COALESCE(done_at, now()) WHERE id=$1',
    [
      payId,
      handoverId,
      moveId,
      into,
      ids.length,
      tracks.length - orders.length,
      ctx.session.profile.id,
      received ?? null,
      received !== undefined ? JSON.stringify({ ...details, counted }) : null,
    ],
  );
  ctx.emit({ type: 'orders' });
  return { handoverId, moveId, matched: ids.length, alreadyCashed: already, feesByHand, feesTaken: feeTake.length, amount, counted };
}

const caisseLabel = (ctx: Ctx, key: string | null) => caisseLabelOf(ctx.db, key);

// ---------------------------------------------------------------- procedures (owner)
const id = z.number().int().positive();
export const courierPayProcs = {
  /** A company's money at the courier: balance, payment requests, payments (with where each one went). */
  'caisse.pay': proc([], z.object({ companyId: id }), async (ctx, i) => {
    const c = await company(ctx, i.companyId);
    const mode = payMode(ctx, c);
    if (!mode) return { supported: false as const, name: c.name };
    // the browser preview: the company's first figures (ZR) or payment (NOEST) when its box first opens
    if (isDemo(ctx) && !(await ctx.db.query(mode === 'api' ? 'SELECT 1 FROM courier_balances WHERE company_id = $1' : 'SELECT 1 FROM courier_payments WHERE company_id = $1 LIMIT 1', [c.id]))[0]) await payRun(ctx, c.id);
    const b = (await ctx.db.query('SELECT * FROM courier_balances WHERE company_id = $1', [c.id]))[0];
    const reqs = await ctx.db.query('SELECT * FROM courier_pay_requests WHERE company_id = $1 ORDER BY COALESCE(at, created_at) DESC LIMIT 8', [c.id]);
    const pays = await ctx.db.query(
      `SELECT p.*, (h.id IS NOT NULL AND h.cancelled_at IS NULL) OR (m.id IS NOT NULL AND m.cancelled_at IS NULL) AS in_caisse
       FROM courier_payments p LEFT JOIN cash_handovers h ON h.id = p.handover_id LEFT JOIN cash_moves m ON m.id = p.move_id
       WHERE p.company_id = $1 ORDER BY p.done, COALESCE(p.at, p.created_at) DESC LIMIT 40`,
      [c.id],
    );
    const names = new Map<string, string | null>();
    for (const p of pays) if (p.caisse && !names.has(p.caisse)) names.set(p.caisse, await caisseLabel(ctx, p.caisse));
    const first = firstPayDay(ctx.now());
    return {
      supported: true as const,
      name: c.name,
      /** 'api': the company's payment API (balance, « Demander le paiement »); 'lines': payments read on its parcels */
      mode,
      canAsk: mode === 'api',
      cfg: c.cfg,
      cfgName: await caisseLabel(ctx, c.cfg.into),
      /** the first day ZR pays on if asked now (« Pour demain » before 14:00, « Pour après-demain » from 14:00) */
      firstDay: first.date,
      firstIn: first.days,
      balance: b ? { paid: num(b.paid), ready: num(b.ready), delivered: num(b.delivered), notReady: num(b.not_ready), at: iso(b.at), error: (b.error ?? null) as string | null } : null,
      requests: reqs.map((r: any) => ({ id: num(r.id), date: r.date ? String(iso(r.date)).slice(0, 10) : null, approved: r.approved === null || r.approved === undefined ? null : !!r.approved, comment: (r.comment ?? null) as string | null, at: isoOrNull(r.at ?? r.created_at), auto: !!r.auto })),
      payments: pays.map((p: any) => ({
        id: num(p.id),
        ref: (p.ref ?? null) as string | null,
        amount: num(p.amount),
        /** Pilotix's own count, when the money handed over was typed on « Reçu » (NOEST); else null */
        counted: ((c) => (c === undefined || c === null ? null : num(c)))((parse(p.details) as Record<string, number>).counted),
        status: p.status as string,
        done: !!p.done,
        at: isoOrNull(p.at),
        doneAt: isoOrNull(p.done_at),
        place: (p.place ?? null) as string | null,
        details: parse(p.details) as Record<string, number>,
        inCaisse: !!p.in_caisse,
        caisse: p.in_caisse ? names.get(p.caisse) ?? null : null,
        matched: num(p.matched),
        unmatched: num(p.unmatched),
        importedAt: isoOrNull(p.imported_at),
        lines: Array.isArray(parse(p.lines ?? null)) ? (parse(p.lines) as PayLine[]).length : null,
      })),
    };
  }),

  /** « Actualiser » (↻): reads the company again and never asks for a payment. */
  'caisse.paySync': proc([], z.object({ companyId: id }), async (ctx, i) => payRun(ctx, i.companyId)),

  /** « Demander le paiement » by hand (ZR: before 14:00 for the next day, from 14:00 for the day after). */
  'caisse.payRequest': proc([], z.object({ companyId: id, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), async (ctx, i) => {
    const c = await company(ctx, i.companyId);
    if (payMode(ctx, c) !== 'api') throw bad(`${c.name} : pas de demande de paiement par API`);
    const first = firstDay(ctx.now());
    const date = i.date && i.date >= first ? i.date : first;
    return withActionLock(ctx.db, `payrequest:${c.id}`, ctx.session.profile.id, 'Une demande de paiement est déjà en cours', async () => {
      if (await pendingRequest(ctx, c.id)) throw bad('Une demande de paiement est déjà en attente');
      if (!isDemo(ctx)) {
        const remote = (await courier(ctx, 'payRequests', { companyId: c.id })) as PayRequest[];
        if (remote.some((r) => r.approved === null)) throw bad('Une demande de paiement est déjà en attente chez la société');
      }
      const extId = isDemo(ctx) ? `demo-req-${ctx.now()}` : ((await courier(ctx, 'payRequest', { companyId: c.id, date })) as { extId: string }).extId;
      await ctx.db.query('INSERT INTO courier_pay_requests (company_id, ext_id, date, at, auto) VALUES ($1,$2,$3,now(),false) ON CONFLICT (company_id, ext_id) DO NOTHING', [c.id, extId, date]);
      return { ok: true, date };
    });
  }),

  /** A payment request still waiting: another date (ZR's first day or later), at the courier too. */
  'caisse.payRequestDate': proc([], z.object({ id, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), async (ctx, i) => {
    const r = (await ctx.db.query('SELECT * FROM courier_pay_requests WHERE id = $1', [i.id]))[0];
    if (!r) throw notFound('Demande introuvable');
    if (r.approved !== null && r.approved !== undefined) throw bad('La société a déjà répondu à cette demande');
    if (i.date < firstDay(ctx.now())) throw bad('Trop tôt pour ZR : avant 14 h, demain au plus tôt ; après 14 h, après-demain au plus tôt');
    if (!isDemo(ctx)) await courier(ctx, 'payRequestDate', { companyId: num(r.company_id), extId: r.ext_id, date: i.date });
    await ctx.db.query('UPDATE courier_pay_requests SET date = $2 WHERE id = $1', [r.id, i.date]);
    return { ok: true, date: i.date };
  }),

  /** Withdraws a payment request still waiting (at the courier too). */
  'caisse.payRequestCancel': proc([], z.object({ id }), async (ctx, i) => {
    const r = (await ctx.db.query('SELECT * FROM courier_pay_requests WHERE id = $1', [i.id]))[0];
    if (!r) throw notFound('Demande introuvable');
    if (r.approved !== null && r.approved !== undefined) throw bad('La société a déjà répondu à cette demande');
    if (!isDemo(ctx)) await courier(ctx, 'payRequestCancel', { companyId: num(r.company_id), extId: r.ext_id });
    await ctx.db.query('DELETE FROM courier_pay_requests WHERE id = $1', [r.id]);
    return { ok: true };
  }),

  /** « Reçu »: the payment waiting at the courier was handed to us — confirmed at the courier, then into the caisse. */
  'caisse.payReceive': proc([], z.object({ id, into: CaisseKey.optional(), received: z.number().int().min(0).max(1_000_000_000).optional() }), async (ctx, i) => {
    const p = (await ctx.db.query('SELECT * FROM courier_payments WHERE id = $1', [i.id]))[0];
    if (!p) throw notFound('Paiement introuvable');
    const c = await company(ctx, num(p.company_id));
    // confirmed at the company when it has a payment API (ZR); a payment read on its parcels (NOEST) has none
    const viaApi = !!(ADAPTERS as any)[c.kind]?.payments;
    // the money really handed over is typed only for a payment Pilotix counted itself: ZR's amount is ZR's own statement
    if (i.received !== undefined && viaApi) throw bad(`Le montant de ce paiement vient de ${c.name} : il ne se change pas`);
    // ZR: confirmed at ZR first (its 30-minute job imports a confirmed payment if this import fails); NOEST: « done »
    // only with its money, in the import's own transaction — never imported later without the amount typed here
    if (!p.done && viaApi) {
      if (!isDemo(ctx)) await courier(ctx, 'payAccept', { companyId: c.id, extId: p.ext_id });
      await ctx.db.query('UPDATE courier_payments SET done = true, done_at = now() WHERE id = $1', [i.id]);
    }
    const r = await importPayment(ctx, i.id, i.into ?? c.cfg.into, i.received);
    if (!r) throw bad('Ce paiement est déjà dans une caisse');
    if (isDemo(ctx) && viaApi) await payRun(ctx, c.id); // the preview's balance follows
    return r;
  }),

  /** The parcels of a payment, with our order when we know it. */
  'caisse.payLines': proc([], z.object({ id }), async (ctx, i) => {
    const p = (await ctx.db.query('SELECT * FROM courier_payments WHERE id = $1', [i.id]))[0];
    if (!p) throw notFound('Paiement introuvable');
    let lines = parse(p.lines ?? null) as PayLine[] | null;
    if (!Array.isArray(lines)) {
      lines = isDemo(ctx) ? [] : ((await courier(ctx, 'payLines', { companyId: num(p.company_id), extId: p.ext_id })) as PayLine[]);
      await ctx.db.query('UPDATE courier_payments SET lines = $2 WHERE id = $1', [i.id, JSON.stringify(lines)]);
    }
    const tracks = lines.map((l) => l.tracking).filter(Boolean);
    const orders = tracks.length ? await ctx.db.query('SELECT id, ref, tracking, total FROM orders WHERE company_id = $1 AND tracking = ANY($2)', [num(p.company_id), tracks]) : [];
    const by = new Map(orders.map((o: any) => [o.tracking as string, o]));
    return lines.map((l) => {
      const o: any = l.tracking ? by.get(l.tracking) : null;
      return { ...l, orderId: o ? num(o.id) : null, ref: o ? (o.ref as string) : null, total: o ? num(o.total) : null };
    });
  }),

  /** Configure the destination caisse; legacy automatic-request settings are ignored. */
  'caisse.payConfig': proc([], z.object({ companyId: id, auto: z.boolean(), into: CaisseKey }), async (ctx, i) => {
    await checkCaisse(ctx.db, i.into);
    // Never persist an enabled automatic-request setting, even from an older client.
    await ctx.db.query(`UPDATE delivery_companies SET config = jsonb_set(COALESCE(config, '{}'::jsonb), '{pay}', $2::jsonb) WHERE id = $1`, [i.companyId, JSON.stringify({ autoAsk: false, into: i.into })]);
    return { ok: true };
  }),
};
