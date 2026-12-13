// SAV (after-sales tickets): the customer got the order and comes back with a problem.
// A ticket is "En attente"; it is settled by an exchange (same item, other variant, other product, parts) or a refund.
// The exchange order goes straight to the depot ("À préparer"); the ticket becomes "Livré" by itself once delivered.
import { EXCHANGE_KINDS, SAV_FAULT_ALL, SAV_LIMITS, SAV_MISSING_LIMITS, SAV_STATUSES, SAV_TYPES, SAV_WISHES, SQL_FOLLOW_BACK, SQL_FOLLOW_DELIVERED, SQL_FOLLOW_ON_ROAD, SQL_FOLLOW_TO_PREPARE, FOLLOW_DELIVERED, FOLLOW_FINAL } from '@pilotix/shared';
import type { Order, Page, SavMissingLine } from '@pilotix/shared';
import { z } from 'zod';
import { Db, iso, isoOrNull, num, numOrNull, Where } from '../db';
import { AppError, bad, Ctx, forbidden, hasRole, notFound, proc, withActionLock } from '../rpc';
import { addEvent, createOrder, deliveredReport, getOrder, lineGrids, OrderNoteInput, saveOrderNote } from './orders';
import { agencyLead, agencyOf, ownRowSql, ownTicketSql } from './agencyscope';
import { clientFee, getSetting } from '../settings';
import { effectiveGrid } from '../newwilayas';
import { tellAgency, tellDelegated } from './agencybell';
import { settleTickets } from './tickets';
import { saveSavFault, savFaultPreview, savFaultsOf, type Decision } from './faults';
import { boxAtLock } from './ordermanagers';
import { can } from './rights';
import { sideSql } from './routing';

const id = z.number().int().positive();
const SAV_ROLES = ['confirmation', 'suivi', 'depot', 'sav'] as const;

const originalProduct = (order: string) => `(SELECT product_id FROM order_items WHERE order_id = ${order} ORDER BY id LIMIT 1)`;
/** Does this agency do the SAV of the store ($n: the agency)? It does it on every product (routing.ts). */
const doesSav = (agency: string) => `EXISTS (SELECT 1 FROM agency_routes WHERE task = 'sav' AND agency_id = ${agency})`;
/**
 * The agency doing the SAV of an order: the seller's own choice for this order (0: his own team), else the side that
 * confirmed it (owner's rule, 26 Nov 2026, routing.ts: an agency doing the SAV of the orders it confirmed; one doing the
 * SAV without the confirmation, of the landing pages' orders). The product no longer decides.
 */
export const routedSav = (order: string) => `(SELECT CASE
  WHEN sav_order.sav_agency_override = 0 THEN NULL
  WHEN EXISTS (SELECT 1 FROM agency_routes r WHERE r.task = 'sav' AND r.agency_id = sav_order.sav_agency_override) THEN sav_order.sav_agency_override
  ELSE ${sideSql('sav', 'sav_order')}
  END FROM orders sav_order WHERE sav_order.id = ${order})`;

function savProductScope(ctx: Ctx, order: string) {
  const ids = ctx.session.profile.agencyProducts?.filter((id) => Number.isSafeInteger(id) && id > 0);
  return ids ? (ids.length ? ` AND ${originalProduct(order)} IN (${ids.join(',')})` : ' AND false') : '';
}

function savTicketScope(ctx: Ctx) {
  const agency = agencyOf(ctx);
  if (agency === null) return ownTicketSql(ctx);
  const me = Number(ctx.session.profile.id);
  const own = agencyLead(ctx) ? '' : ` AND (c.assigned_to = ${me} OR (c.assigned_to IS NULL AND c.created_by = ${me}))`;
  return ctx.session.roles.includes('sav')
    ? `c.sav_agency_id = ${agency} AND ${doesSav(String(agency))}${savProductScope(ctx, 'c.order_id')}${own}`
    : 'false';
}

async function ticketAgency(ctx: Ctx, id: number, mutate = false, db = ctx.db) {
  const scope = savTicketScope(ctx);
  const row = (await db.query(`SELECT sav_agency_id FROM complaints c WHERE c.id = $1${scope ? ` AND ${scope}` : ''}${db === ctx.db ? '' : ' FOR UPDATE OF c'}`, [id]))[0];
  if (!row) throw notFound('Ticket introuvable');
  const agency = numOrNull(row.sav_agency_id);
  if (mutate && agency !== agencyOf(ctx)) throw forbidden('Le ticket est géré par son équipe SAV');
  return agency;
}

async function savAssignee(db: Db, person: number, agency: number | null, order: number | null) {
  const row = (await db.query(
    `SELECT name FROM profiles p WHERE id = $1 AND active AND agency_id IS NOT DISTINCT FROM $2
      AND ($2::integer IS NULL OR ('sav' = ANY(roles) AND (agency_products IS NULL OR ${originalProduct('$3')} = ANY(agency_products))))`,
    [person, agency, order],
  ))[0];
  if (!row) throw bad('Responsable introuvable dans cette équipe SAV');
  return row.name as string;
}

export const SAV_VIEWS = ['todo', 'all', 'attente', 'depot', 'livraison', 'livres', 'annules', 'satisfaction', 'termines'] as const;
/** How the customer felt: 1 Pas content · 2 Moyen · 3 Content · 4 Très content (1 and 2 come with the reason). */
export const SAV_SETTLE = ['explain', 'gesture', 'changed', 'other'] as const;
const SETTLE_FR: Record<string, string> = { explain: 'Explication / conseil', gesture: 'Geste commercial', changed: 'Le client a changé d’avis', other: 'Autre' };
const SAT_FR = ['', 'Pas content', 'Moyen', 'Content', 'Très content'];
/** after this many calls without an answer, the ticket stops asking */
export const SAT_MAX_TRIES = 3;
export type SavView = (typeof SAV_VIEWS)[number];

export interface SavNote {
  at: string;
  userId: number | null;
  userName?: string | null;
  text: string;
  status?: string | null;
}

export interface SavTicket {
  id: number;
  ref: string;
  orderId: number | null;
  orderRef: string | null;
  customerName: string | null;
  phone: string | null;
  type: (typeof SAV_TYPES)[number];
  wish: (typeof SAV_WISHES)[number] | null;
  details: string;
  status: (typeof SAV_STATUSES)[number];
  assignedTo: number | null;
  assignedName: string | null;
  exchangeOrderId: number | null;
  exchangeRef: string | null;
  exchangeFollow: string | null;
  exchangeKind: string | null;
  /** « Ce qui manque » (a « Pièce ou article manquant » ticket): as the person who made the ticket typed it */
  missing: SavMissingLine[] | null;
  notes: SavNote[];
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  /** 'phone': settled during the call, no parcel */
  resolution: string | null;
  settleReason: string | null;
  satisfaction: number | null;
  satisfactionNote: string | null;
  satisfactionAt: string | null;
  satTries: number;
}

const SELECT = `SELECT c.*, o.ref AS order_ref, ex.ref AS exchange_ref, ex.follow_status AS exchange_follow, a.name AS assigned_name, cb.name AS created_by_name
  FROM complaints c
  LEFT JOIN orders o ON o.id = c.order_id
  LEFT JOIN orders ex ON ex.id = c.exchange_order_id
  LEFT JOIN profiles a ON a.id = c.assigned_to
  LEFT JOIN profiles cb ON cb.id = c.created_by`;

function toTicket(r: any): SavTicket {
  const notes = typeof r.notes === 'string' ? JSON.parse(r.notes) : r.notes ?? [];
  return {
    id: num(r.id),
    ref: r.ref,
    orderId: numOrNull(r.order_id),
    orderRef: r.order_ref ?? null,
    customerName: r.customer_name ?? null,
    phone: r.phone ?? null,
    type: r.type,
    wish: r.wish ?? null,
    details: r.details ?? '',
    status: r.status,
    assignedTo: numOrNull(r.assigned_to),
    assignedName: r.assigned_name ?? null,
    exchangeOrderId: numOrNull(r.exchange_order_id),
    exchangeRef: r.exchange_ref ?? null,
    exchangeFollow: r.exchange_follow ?? null,
    exchangeKind: r.exchange_kind ?? null,
    missing: (typeof r.missing === 'string' ? JSON.parse(r.missing) : r.missing) ?? null,
    notes,
    createdBy: numOrNull(r.created_by),
    createdByName: r.created_by_name ?? null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    resolvedAt: isoOrNull(r.resolved_at),
    resolution: r.resolution ?? null,
    settleReason: r.settle_reason ?? null,
    satisfaction: numOrNull(r.satisfaction),
    satisfactionNote: r.satisfaction_note ?? null,
    satisfactionAt: isoOrNull(r.satisfaction_at),
    satTries: num(r.sat_tries ?? 0),
  };
}

const ACTIVE = `c.status IN ('open','progress')`;
// a parcel coming back ("Retour en cours") always goes back to the depot, where it is scanned
const AT_DEPOT = `ex.follow_status IN ('to_prepare','prepared','returning')`;
const ON_ROAD = `ex.follow_status IN (${SQL_FOLLOW_ON_ROAD})`;

// delivered tickets whose customer has not been asked yet how it went
// (tickets finished more than 30 days ago are not asked any more)
const SAT_WAIT = `c.status = 'resolved' AND c.satisfaction IS NULL AND c.sat_tries < ${SAT_MAX_TRIES} AND c.resolved_at >= now() - interval '30 days'`;
const DONE = `(c.status = 'closed' OR (c.status = 'resolved' AND NOT (${SAT_WAIT})))`;

const settleDelivered = (db: Db, userId: number | null) => settleTickets(db, userId);

function viewWhere(w: Where, v: SavView) {
  switch (v) {
    case 'todo':
      w.add(ACTIVE);
      break;
    case 'attente':
      w.add(`${ACTIVE} AND (ex.id IS NULL OR ex.follow_status IS NULL OR ex.follow_status = 'cancelled')`);
      break;
    case 'depot':
      w.add(`${ACTIVE} AND ${AT_DEPOT}`);
      break;
    case 'livraison':
      w.add(`${ACTIVE} AND ${ON_ROAD}`);
      break;
    case 'livres':
      w.add(`c.status = 'resolved'`);
      break;
    case 'annules':
      w.add(`c.status = 'closed'`);
      break;
    case 'satisfaction':
      w.add(SAT_WAIT);
      break;
    case 'termines':
      w.add(DONE);
      break;
    case 'all':
      break;
  }
}

const ListInput = z.object({
  view: z.enum(SAV_VIEWS).default('todo'),
  q: z.string().max(100).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(500).default(100),
  /** me: the tickets I am responsible for · none: nobody's yet */
  owner: z.enum(['all', 'me', 'none']).default('all'),
  /** the filters: the person responsible, the product of the order (its variant), when the ticket was opened */
  agentId: z.number().int().positive().optional(),
  /** the tickets this agency handles (the seller's agency line of « Responsable ») */
  agencyId: z.number().int().positive().optional(),
  productId: z.number().int().positive().optional(),
  variantId: z.number().int().positive().optional(),
  from: z.string().min(10).max(40).optional(),
  to: z.string().min(10).max(40).optional(),
});

async function listTickets(
  ctx: Ctx,
  f: z.infer<typeof ListInput>,
): Promise<Page<SavTicket & { fault: SavFaultShown | null }> & { counts: { todo: number; all: number; mine: number; nobody: number; view: number } }> {
  if (agencyOf(ctx) === null) await settleDelivered(ctx.db, ctx.session.profile.id);
  const me = ctx.session.profile.id;
  const w = new Where();
  viewWhere(w, f.view);
  if (f.q?.trim()) {
    const q = f.q.trim();
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 4 && digits.length === q.replace(/[\s+.-]/g, '').length) w.add(`(c.phone LIKE '%' || ? || '%' OR c.ref ILIKE '%' || ? || '%')`, digits.slice(-9), digits);
    else w.add(`(c.ref ILIKE '%' || ? || '%' OR upper(o.ref) = upper(?) OR c.customer_name ILIKE '%' || ? || '%' OR o.tracking = ? OR upper(o.own_tracking) = upper(?))`, q, q, q, q, q);
  }
  if (f.agentId) w.add('c.assigned_to = ?', f.agentId);
  if (f.agencyId) w.add('c.sav_agency_id = ?', f.agencyId);
  if (f.variantId) w.add('EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = c.order_id AND oi.variant_id = ?)', f.variantId);
  else if (f.productId) w.add('EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = c.order_id AND oi.product_id = ?)', f.productId);
  if (f.from) w.add('c.created_at >= ?', f.from);
  if (f.to) w.add('c.created_at < ?', f.to);
  // the store's own confirmation agent: the tickets of his orders, given to him or made by him
  const mineOnly = savTicketScope(ctx);
  if (mineOnly) w.add(mineOnly);
  const from = `FROM complaints c LEFT JOIN orders o ON o.id = c.order_id LEFT JOIN orders ex ON ex.id = c.exchange_order_id`;
  // Moi / Personne / Tous, counted on the same view and search
  const oc = (await ctx.db.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE c.assigned_to = ${Number(me)})::int AS mine, count(*) FILTER (WHERE c.assigned_to IS NULL)::int AS nobody ${from} ${w.sql}`, w.params))[0];
  if (f.owner === 'me') w.add('c.assigned_to = ?', me);
  if (f.owner === 'none') w.add('c.assigned_to IS NULL');
  const total = num((await ctx.db.query(`SELECT count(*)::int AS n ${from} ${w.sql}`, w.params))[0]?.n);
  const lim = w.p(f.pageSize);
  const off = w.p((f.page - 1) * f.pageSize);
  const order = f.view === 'livres' || f.view === 'annules' || f.view === 'termines' ? 'c.updated_at DESC' : f.view === 'satisfaction' ? 'c.resolved_at ASC NULLS LAST' : 'c.created_at DESC';
  const rows = await ctx.db.query(`${SELECT} ${w.sql} ORDER BY ${order}, c.id DESC LIMIT ${lim} OFFSET ${off}`, w.params);
  const c = (await ctx.db.query(`SELECT count(*) FILTER (WHERE ${ACTIVE})::int AS todo, count(*)::int AS all FROM complaints c${mineOnly ? ` WHERE ${mineOnly}` : ''}`))[0];
  const tickets = rows.map(toTicket);
  // « Erreur de » of each ticket: its order's line after delivery (a name only where this user may see it); on the row,
  // so an agency's « Tous les vendeurs » (fanout.ts) keeps it with its seller
  const fl = await savFaultsOf(ctx, tickets.filter((x) => x.orderId).map((x) => ({ ticketId: x.id, type: x.type })));
  return {
    rows: tickets.map((x) => ({ ...x, fault: fl.get(x.id) ?? null })),
    total,
    page: f.page,
    pageSize: f.pageSize,
    counts: { todo: num(c.todo), all: num(c.all), mine: num(oc.mine), nobody: num(oc.nobody), view: num(oc.n) },
  };
}
type SavFaultShown = NonNullable<ReturnType<Awaited<ReturnType<typeof savFaultsOf>>['get']>>;

/**
 * The menu's SAV number: the open tickets this person's SAV page shows (its « À traiter ») — a store's agent her own,
 * an agency's SAV agent his own (its chiefs every one of the agency's), the owner, the managers and the dépôt every
 * one (owner's ask, 26 Nov 2026: each agent's number counts only her tickets).
 */
export async function savMenuCount(ctx: Ctx): Promise<number> {
  const scope = savTicketScope(ctx);
  return num((await ctx.db.query(`SELECT count(*)::int AS n FROM complaints c WHERE ${ACTIVE}${scope ? ` AND ${scope}` : ''}`))[0]?.n);
}

export async function getTicket(db: Db, tid: number): Promise<SavTicket> {
  const r = (await db.query(`${SELECT} WHERE c.id = $1`, [tid]))[0];
  if (!r) throw notFound('Ticket introuvable');
  const t = toTicket(r);
  const uids = [...new Set(t.notes.map((n) => n.userId).filter((x): x is number => !!x))];
  if (uids.length) {
    const names = new Map((await db.query('SELECT id, name FROM profiles WHERE id = ANY($1)', [uids])).map((p: any) => [num(p.id), p.name as string]));
    t.notes = t.notes.map((n) => ({ ...n, userName: n.userId ? names.get(n.userId) ?? null : null }));
  }
  return t;
}

export async function savKpis(ctx: Ctx) {
  if (agencyOf(ctx) === null) await settleDelivered(ctx.db, ctx.session.profile.id);
  const r = (
    await ctx.db.query(
      `SELECT
         count(*) FILTER (WHERE ${ACTIVE} AND (ex.id IS NULL OR ex.follow_status IS NULL OR ex.follow_status = 'cancelled'))::int AS attente,
         count(*) FILTER (WHERE ${ACTIVE} AND (ex.id IS NULL OR ex.follow_status IS NULL OR ex.follow_status = 'cancelled') AND c.created_at < now() - interval '48 hours')::int AS attente_late,
         count(*) FILTER (WHERE ${ACTIVE} AND ex.follow_status = 'returning')::int AS returning,
         count(*) FILTER (WHERE c.status = 'closed' AND ex.follow_status = 'returned')::int AS annules_retour,
         count(*) FILTER (WHERE ${ACTIVE} AND ${AT_DEPOT})::int AS depot,
         count(*) FILTER (WHERE ${ACTIVE} AND ${ON_ROAD})::int AS livraison,
         count(*) FILTER (WHERE ${ACTIVE} AND c.created_at < now() - interval '48 hours')::int AS late,
         count(*) FILTER (WHERE c.status = 'resolved' AND c.resolved_at >= now() - interval '7 days')::int AS livres7,
         avg(extract(epoch FROM (c.resolved_at - c.created_at))) FILTER (WHERE c.status = 'resolved' AND c.resolved_at >= now() - interval '7 days') AS avg_s,
         count(*) FILTER (WHERE c.status = 'closed')::int AS annules,
         count(*) FILTER (WHERE c.status = 'resolved')::int AS livres,
         count(*) FILTER (WHERE ${SAT_WAIT})::int AS satisfaction,
         count(*) FILTER (WHERE ${DONE})::int AS termines
       FROM complaints c LEFT JOIN orders ex ON ex.id = c.exchange_order_id${savTicketScope(ctx) ? ` WHERE ${savTicketScope(ctx)}` : ''}`,
    )
  )[0];
  return {
    attente: num(r.attente),
    depot: num(r.depot),
    livraison: num(r.livraison),
    late: num(r.late),
    attenteLate: num(r.attente_late),
    returning: num(r.returning),
    annulesRetour: num(r.annules_retour),
    livres7: num(r.livres7),
    avgMs: r.avg_s === null || r.avg_s === undefined ? null : Math.round(Number(r.avg_s) * 1000),
    livres: num(r.livres),
    annules: num(r.annules),
    satisfaction: num(r.satisfaction),
    termines: num(r.termines),
  };
}

const SAV_STATUS_FR: Record<string, string> = { open: 'En attente', progress: 'En traitement', resolved: 'Livré', closed: 'Annulé' };
const KIND_FR: Record<string, string> = { same: 'Même article (neuf)', variant: 'Autre couleur / taille', other_product: 'Autre produit', parts: 'Pièce ou article manquant' };

const M = SAV_MISSING_LIMITS;
const PartInput = z.object({ name: z.string().trim().min(1).max(M.partNameMax), qty: z.number().int().min(1).max(M.partQtyMax) });
/**
 * « Ce qui manque », one line of the order (the owner, 12 Dec 2026: « we never guess so the one who entered the ticket
 * should enter the qty and choose the original variant product for that part »): the whole article (`whole`: how many)
 * or its parts, every quantity typed by the person — nothing is filled in for him.
 */
const MissingLineInput = z.object({
  itemId: id,
  whole: z.number().int().min(1).max(999).nullable().optional(),
  parts: z.array(PartInput).max(M.partsMax).default([]),
});
const MissingInput = z.array(MissingLineInput).min(1).max(M.linesMax);

/** Checks « Ce qui manque » against the order's lines; each keeps its product and variant (what the depot reads). */
function missingOf(o: Order, lines: z.infer<typeof MissingLineInput>[]): SavMissingLine[] {
  const byId = new Map(o.items.filter((i) => i.id).map((i) => [i.id as number, i]));
  const seen = new Set<number>();
  return lines.map((l) => {
    const it = byId.get(l.itemId);
    if (!it) throw bad('Ce qui manque : choisissez un article de cette commande');
    const label = `${it.name}${it.variantTitle ? ` ${it.variantTitle}` : ''}`;
    if (seen.has(l.itemId)) throw bad(`Ce qui manque : « ${label} » est choisi deux fois`);
    seen.add(l.itemId);
    const whole = l.whole ?? null;
    const parts = (l.parts ?? []).map((p) => ({ name: p.name.trim(), qty: p.qty }));
    if (whole !== null && parts.length) throw bad(`${label} : l’article entier ou ses pièces, pas les deux`);
    if (whole === null && !parts.length) throw bad(`${label} : choisissez « Article entier » ou les pièces, avec leur quantité`);
    if (whole !== null && whole > it.qty) throw bad(`${label} : ${whole} manquant(s), mais ${it.qty} commandé(s)`);
    const names = new Set(parts.map((p) => p.name.toLowerCase()));
    if (names.size !== parts.length) throw bad(`${label} : une pièce est écrite deux fois`);
    return { itemId: l.itemId, productId: it.productId, variantId: it.variantId, name: it.name, variantTitle: it.variantTitle ?? '', whole, parts };
  });
}

/** « velo standard 16P / Gris : 1 × Guidon, 1 × Frein » · « 2 × velo standard 16P / Gris (article entier) » */
export function missingText(lines: SavMissingLine[]) {
  return lines
    .map((l) => {
      const label = `${l.name}${l.variantTitle ? ` ${l.variantTitle}` : ''}`;
      return l.whole !== null ? `${l.whole} × ${label} (article entier)` : `${label} : ${l.parts.map((p) => `${p.qty} × ${p.name}`).join(', ')}`;
    })
    .join(' · ');
}

/** The depot's line for the parts of one article: « 16P / Gris — Pièces : 1 × Guidon, 1 × Frein » (with the product). */
const partsLine = (l: SavMissingLine) => `${l.variantTitle ? `${l.variantTitle} — ` : ''}Pièces : ${l.parts.map((p) => `${p.qty} × ${p.name}`).join(', ')}`;

/** The parts list of each product of an order (Produits › Pièces), to pick the missing parts from. */
async function partsOf(db: Db, order: Order | null) {
  const pids = order ? [...new Set(order.items.map((i) => i.productId))] : [];
  const rows = pids.length ? await db.query('SELECT id, parts FROM products WHERE id = ANY($1)', [pids]) : [];
  return Object.fromEntries(rows.map((p: any) => [num(p.id), ((typeof p.parts === 'string' ? JSON.parse(p.parts) : p.parts) ?? []) as { name: string; max?: number }[]]));
}

async function pushNote(db: Db, tid: number, note: SavNote) {
  const cur = (await db.query('SELECT notes FROM complaints WHERE id = $1', [tid]))[0];
  const notes = (typeof cur?.notes === 'string' ? JSON.parse(cur.notes) : cur?.notes) ?? [];
  notes.push(note);
  await db.query('UPDATE complaints SET notes = $2, updated_at = now() WHERE id = $1', [tid, JSON.stringify(notes)]);
}

const CreateInput = z.object({
  orderId: id.nullable().optional(),
  customerName: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(20).nullable().optional(),
  type: z.enum(SAV_TYPES),
  wish: z.enum(SAV_WISHES).nullable().optional(),
  details: z.string().max(SAV_LIMITS.detailsMax).default(''),
  assignedTo: id.nullable().optional(),
  takeWhenOwned: z.boolean().optional(),
  /** « Ce qui manque »: required on a « Pièce ou article manquant » ticket of an order (missingOf) */
  missing: MissingInput.optional(),
  /** « Pièce ou article manquant »: the delivery the customer pays for the parcel that leaves at once (default: the SAV
   *  price of the wilaya, sav.orderInfo) */
  deliveryFee: z.number().int().min(0).max(100_000).optional(),
  /** « Erreur de qui ? » (design 2 + 5, the owner's choice, 12 Dec 2026): the answer to its problem's one question, given
   *  during the call; Pilotix decides who with it (faults.ts › saveSavFault). Asked on screen; an older screen sends none
   *  (answered later on the ticket). */
  fault: z.enum(SAV_FAULT_ALL).optional(),
  /** the customer's photo with that answer (optional, the owner's « 4 », 12 Dec 2026): a small JPEG, data URL */
  faultPhoto: z.string().max(900_000).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/).optional(),
  /** settled during the call: no parcel, the ticket is born finished */
  settle: z
    .object({ reason: z.enum(SAV_SETTLE), note: z.string().trim().max(SAV_LIMITS.settleNoteMax).default(''), satisfaction: z.number().int().min(1).max(4), satisfactionNote: z.string().trim().max(SAV_LIMITS.satisfactionNoteMax).default('') })
    .optional(),
});

const SatInput = z.object({ satisfaction: z.number().int().min(1).max(4), satisfactionNote: z.string().trim().max(SAV_LIMITS.satisfactionNoteMax).default('') });
/** Pas content / Moyen: the reason is required */
function checkSat(s: { satisfaction: number; satisfactionNote: string }) {
  if (s.satisfaction <= 2 && !s.satisfactionNote.trim()) throw bad('Client pas satisfait : écrivez pourquoi');
}
const satText = (s: { satisfaction: number; satisfactionNote: string }) => `Satisfaction : ${SAT_FR[s.satisfaction]}${s.satisfactionNote.trim() ? ` — ${s.satisfactionNote.trim()}` : ''}`;

/** "Réglé au téléphone" on an open ticket. */
async function settleTicket(ctx: Ctx, tx: Db, tid: number, s: { reason: string; note: string; satisfaction: number; satisfactionNote: string }) {
  const me = ctx.session.profile.id;
  const nowIso = new Date(ctx.now()).toISOString();
  await tx.query(
    `UPDATE complaints SET status='resolved', resolution='phone', settle_reason=$2, resolved_at=$3::timestamptz,
       satisfaction=$4, satisfaction_note=NULLIF($5,''), satisfaction_at=$3::timestamptz, satisfaction_by=$6, updated_at=now() WHERE id=$1`,
    [tid, s.reason, nowIso, s.satisfaction, s.satisfactionNote.trim(), me],
  );
  await pushNote(tx, tid, { at: nowIso, userId: me, text: `Réglé au téléphone (${SETTLE_FR[s.reason]})${s.note.trim() ? ` : ${s.note.trim()}` : ''} · ${satText(s)}`, status: 'resolved' });
}

const UpdateInput = z.object({
  id,
  status: z.enum(SAV_STATUSES).optional(),
  assignedTo: id.nullable().optional(),
  wish: z.enum(SAV_WISHES).nullable().optional(),
  note: z.string().max(SAV_LIMITS.noteMax).optional(),
});

const ExchangeInput = z.object({
  id,
  kind: z.enum(EXCHANGE_KINDS),
  /** the lines of the original order concerned (item ids) with the quantity to exchange */
  lines: z
    .array(
      z.object({
        itemId: id,
        qty: z.number().int().min(1).max(999),
        /** new variant (variant / other_product kinds) */
        variantId: id.nullable().optional(),
        /** new product (other_product kind) */
        productId: id.nullable().optional(),
        /** « Pièce ou article manquant » (parts kind): the whole article is missing — `qty` of it leave */
        whole: z.boolean().optional(),
        /** « Pièce ou article manquant » (parts kind): this article's missing parts, each with its typed quantity */
        parts: z.array(PartInput).max(M.partsMax).optional(),
      }),
    )
    .min(1)
    .max(50),
  /** an older screen's parts (parts kind): one list for every line it ticked — today each line names its own (lines › parts) */
  parts: z.array(z.object({ name: z.string().min(1).max(120), qty: z.number().int().min(1).max(99) })).max(30).default([]),
  /** delivery paid by the customer */
  deliveryFee: z.number().int().min(0).max(100_000).default(0),
  note: z.string().max(SAV_LIMITS.exchangeNoteMax).nullable().optional(),
});

export async function createExchange(ctx: Ctx, input: z.infer<typeof ExchangeInput>) {
  // a double click never makes two exchange parcels (two shipments, two products out of stock)
  return withActionLock(ctx.db, `exchange:${input.id}`, ctx.session.profile.id, 'Échange déjà en cours de création', () => createExchangeLocked(ctx, input));
}

async function createExchangeLocked(ctx: Ctx, input: z.infer<typeof ExchangeInput>) {
  await ticketAgency(ctx, input.id, true);
  const t = await getTicket(ctx.db, input.id);
  if (!t.orderId) throw bad('Ce ticket n’est lié à aucune commande');
  if (t.status === 'resolved' || t.status === 'closed') throw bad('Ticket déjà clôturé');
  if (t.exchangeOrderId && t.exchangeFollow !== 'cancelled') throw bad(`Un échange existe déjà : ${t.exchangeRef}`);
  const o: Order = await getOrder(ctx, t.orderId, ctx.db, 'sav');
  // the customer has the article: delivered (or already exchanged once) — a parcel on the road, refused or returned is
  // not exchanged (a claim or a new order instead)
  if (!(FOLLOW_DELIVERED as readonly string[]).includes(o.followStatus ?? '')) throw bad(`${o.ref} n’est pas livrée : un échange se fait sur une commande que le client a reçue.`);
  const me = ctx.session.profile.id;
  const byId = new Map(o.items.map((i) => [i.id, i]));
  const items: { productId: number; variantId: number | null; qty: number; unitPrice: number; part?: boolean }[] = [];
  // « Pièce ou article manquant »: each line names its whole article or its parts, with the quantities the person typed
  // (the owner, 12 Dec 2026: « we never guess »); an older screen sent one list of parts for every line it ticked
  const perLine = input.kind === 'parts' && !input.parts.length;
  const missing = perLine ? missingOf(o, input.lines.map((l) => ({ itemId: l.itemId, whole: l.whole ? l.qty : null, parts: l.parts ?? [] }))) : null;
  /** the depot's line of each item pushed: its parts and the article they belong to (null: the item's own variant) */
  const titles: (string | null)[] = [];
  if (missing)
    for (const m of missing) {
      // a whole article leaves the depot like any article (its stock moves); parts leave without the article's variant,
      // so its stock does not move — the line keeps the variant's name for the depot (« 16P / Gris — Pièces : … »)
      if (m.whole !== null) items.push({ productId: m.productId, variantId: m.variantId, qty: m.whole, unitPrice: 0 });
      else items.push({ productId: m.productId, variantId: null, qty: 1, unitPrice: 0, part: true });
      titles.push(m.whole !== null ? null : partsLine(m));
    }
  else for (const l of input.lines) {
    const it = byId.get(l.itemId);
    if (!it) throw bad('Ligne introuvable dans la commande d’origine');
    if (l.qty > it.qty) throw bad(`Quantité trop élevée pour ${it.name}`);
    if (input.kind === 'same') {
      items.push({ productId: it.productId, variantId: it.variantId, qty: l.qty, unitPrice: 0 });
    } else if (input.kind === 'parts') {
      // only parts leave: no variant, so the article's stock does not move (never filled in for them)
      items.push({ productId: it.productId, variantId: null, qty: 1, unitPrice: 0, part: true } as (typeof items)[number]);
    } else {
      const vid = l.variantId ?? null;
      let pid = input.kind === 'variant' ? it.productId : l.productId ?? null;
      if (vid) {
        const v = (await ctx.db.query('SELECT product_id FROM product_variants WHERE id = $1', [vid]))[0];
        if (!v) throw bad('Variante inconnue');
        if (input.kind === 'variant' && num(v.product_id) !== it.productId) throw bad('Choisissez une variante du même produit');
        pid = num(v.product_id);
      }
      if (!pid) throw bad('Choisissez le nouveau produit');
      const agency = agencyOf(ctx);
      const allowed = ctx.session.profile.agencyProducts;
      if (agency !== null && pid !== it.productId && allowed && !allowed.includes(pid))
        throw forbidden('Ce produit n’est pas confié à votre agence pour le SAV');
      if (input.kind === 'variant' && (!vid || vid === it.variantId)) throw bad('Choisissez une autre couleur / taille');
      const p = (await ctx.db.query('SELECT p.price, v.price AS vprice FROM products p LEFT JOIN product_variants v ON v.id = $2 WHERE p.id = $1', [pid, vid]))[0];
      if (!p) throw bad('Produit inconnu');
      const price = num(p.vprice ?? p.price);
      // the customer only pays the difference when the new item costs more
      items.push({ productId: pid, variantId: vid, qty: l.qty, unitPrice: Math.max(0, price - it.unitPrice) });
    }
  }
  // what comes back to the depot: the exchanged lines only (parts or a missing article: nothing, the customer keeps
  // what he has — tickets.ts › nothingBackSql)
  const back =
    input.kind === 'parts'
      ? []
      : input.lines.map((l) => ({ variantId: byId.get(l.itemId)!.variantId, qty: l.qty })).filter((b): b is { variantId: number; qty: number } => !!b.variantId);
  const partsText = missing ? missingText(missing) : input.parts.map((p) => `${p.qty} × ${p.name}`).join(', ');
  const kindText = KIND_FR[input.kind];
  const nowIso = new Date(ctx.now()).toISOString();

  const res = await ctx.db.tx(async (tx) => {
    await ticketAgency(ctx, t.id, true, tx);
    const lockd = (await tx.query('SELECT c.exchange_order_id, o.follow_status FROM complaints c LEFT JOIN orders o ON o.id = c.exchange_order_id WHERE c.id = $1 FOR UPDATE OF c', [t.id]))[0];
    if (lockd?.exchange_order_id && lockd.follow_status !== 'cancelled') throw bad('Un échange existe déjà pour ce ticket');
    const ex = await createOrder(
      ctx,
      {
        customerName: o.customerName,
        phone: o.phone,
        phone2: o.phone2,
        wilayaId: o.wilayaId,
        commune: o.commune,
        address: o.address,
        isStopdesk: o.isStopdesk,
        stopdeskId: o.stopdeskId,
        companyId: o.companyId,
        channel: o.channel,
        source: 'sav',
        items,
        deliveryFee: input.deliveryFee,
        discount: 0,
        customerNote: o.customerNote,
        deliveryNote: [input.kind === 'parts' ? `${missing ? '' : 'Pièces : '}${partsText} — rien à reprendre au client` : 'Échange : reprendre l’ancien article', input.note].filter(Boolean).join(' · ').slice(0, 1000),
        internalNote: `SAV ${t.ref} — ${kindText}${partsText ? ` : ${partsText}` : ''}`.slice(0, 1000),
        confirm: false,
        isExchange: true,
        originalOrderId: o.id,
      },
      tx,
      { savAccess: 'sav' },
    );
    // the parts line says which parts leave and the article they belong to (the depot packs them, not the article)
    const lines = input.kind === 'parts' ? await tx.query('SELECT id FROM order_items WHERE order_id = $1 ORDER BY id', [ex.id]) : [];
    if (missing && lines.length === titles.length) {
      // part_variant_id: the article the parts belong to — its photo on the depot's list, never a stock line
      for (const [k, r] of lines.entries())
        if (titles[k]) await tx.query(`UPDATE order_items SET variant_id = NULL, variant_title = $2, part_variant_id = $3 WHERE id = $1`, [r.id, titles[k]!.slice(0, 200), missing[k].variantId]);
    } else if (input.kind === 'parts')
      await tx.query(`UPDATE order_items SET variant_id = NULL, variant_title = $2 WHERE order_id = $1 AND variant_id IS NULL`, [ex.id, `Pièces : ${partsText}`.slice(0, 200)]);
    // SAV exchanges skip the call queue: straight to the depot, "À préparer".
    // the parcel keeps its ticket, its kind and what comes back (164_exchange_tickets): the depot's scan of the old
    // product reads them even once the ticket is reopened or makes another exchange
    await tx.query(
      `UPDATE orders SET conf_status='confirmed', confirmed_at=$2::timestamptz, agent_id=COALESCE(agent_id,$3), assigned_at=COALESCE(assigned_at,$2::timestamptz),
         follow_status='to_prepare', sav_ticket_id=$4, sav_ex_kind=$5, sav_ex_back=$6::jsonb, updated_at=now() WHERE id=$1`,
      [ex.id, nowIso, me, t.id, input.kind, JSON.stringify(back)],
    );
    await addEvent(tx, ex.id, me, 'conf_status', ex.confStatus, 'confirmed', `SAV ${t.ref} — ${kindText.toLowerCase()} envoyé au dépôt`);
    await addEvent(tx, ex.id, me, 'follow_status', null, 'to_prepare', `SAV ${t.ref}`);
    await addEvent(tx, o.id, me, 'note', null, 'event', `Échange ${ex.ref} créé (SAV ${t.ref} — ${kindText})`);
    await tx.query(
      `UPDATE complaints SET exchange_order_id=$2, exchange_kind=$3, exchange_back=$4::jsonb, status='progress', wish=COALESCE(wish, 'exchange'),
         missing=COALESCE($5::jsonb, missing), updated_at=now() WHERE id=$1`,
      [t.id, ex.id, input.kind, JSON.stringify(back), missing ? JSON.stringify(missing) : null],
    );
    await pushNote(tx, t.id, { at: nowIso, userId: me, text: `${kindText} ${ex.ref} créé → Dépôt « À préparer »${missing ? ` : ${partsText}` : ''}`, status: 'progress' });
    return ex.id;
  });
  // sent to the depot confirmed: its agent's chef goes into its agent manager box now, as at any confirmation
  // (ordermanagers.ts › boxAtLock — second-model review of 13 Dec 2026)
  await boxAtLock(ctx, [res], 'conf').catch((e) => console.error(`[agent manager] box of an exchange: ${(e as Error)?.message ?? e}`));
  ctx.emit({ type: 'sav', id: t.id });
  ctx.emit({ type: 'orders' });
  return { ticket: await getTicket(ctx.db, t.id), order: await getOrder(ctx, res, ctx.db, 'sav') };
}

/** Orders by partial ref (PX12…), partial phone, tracking or name — newest first. */
export async function findOrders(ctx: Ctx, q: string, limit = 8, extra?: (w: Where) => void, orderBy = 'o.created_at DESC', access?: 'sav' | 'swap'): Promise<Order[]> {
  const w = new Where();
  const digits = q.replace(/\D/g, '');
  if (digits.length >= 4 && digits.length === q.replace(/[\s+.-]/g, '').length) w.add(`(o.phone LIKE '%' || ? || '%' OR o.phone2 LIKE '%' || ? || '%' OR o.tracking ILIKE '%' || ? || '%')`, digits.slice(-9), digits.slice(-9), digits);
  else w.add(`(upper(o.ref) LIKE upper(?) || '%' OR o.tracking ILIKE ? || '%' OR o.customer_name ILIKE '%' || ? || '%')`, q.trim(), q.trim(), q.trim());
  extra?.(w);
  // the store's own confirmation agent finds only his own orders (a suivi agent's swap: any of the shop, getOrder)
  const own = access === 'swap' && hasRole(ctx.session, 'suivi') ? '' : ownRowSql(ctx);
  if (own) w.add(own);
  const rows = await ctx.db.query(`SELECT o.id FROM sales o ${w.sql} ORDER BY ${orderBy} LIMIT ${w.p(limit)}`, w.params);
  const out: Order[] = [];
  for (const r of rows) out.push(await getOrder(ctx, num(r.id), ctx.db, access));
  return out;
}


const dateStr = z.string().min(10).max(40);

/** SAV statistics, apart from orders: tickets (created, delivered, cancelled), their parcels (delivery rate, returns) and their money. */
export async function savStats(ctx: Ctx, from: string, to: string) {
  if (agencyOf(ctx) === null) await settleDelivered(ctx.db, ctx.session.profile.id);
  const t = (
    await ctx.db.query(
      `SELECT count(*) FILTER (WHERE c.created_at >= $1 AND c.created_at < $2)::int AS created,
              count(*) FILTER (WHERE c.status = 'resolved' AND c.resolved_at >= $1 AND c.resolved_at < $2)::int AS delivered,
              count(*) FILTER (WHERE c.status = 'closed' AND COALESCE(c.resolved_at, c.updated_at) >= $1 AND COALESCE(c.resolved_at, c.updated_at) < $2)::int AS cancelled,
              count(*) FILTER (WHERE ${ACTIVE})::int AS open,
              avg(extract(epoch FROM (c.resolved_at - c.created_at))) FILTER (WHERE c.status = 'resolved' AND c.resolved_at >= $1 AND c.resolved_at < $2) AS avg_s
       FROM complaints c`,
      [from, to],
    )
  )[0];
  const byType = await ctx.db.query(`SELECT type AS k, count(*)::int AS n FROM complaints WHERE created_at >= $1 AND created_at < $2 GROUP BY 1 ORDER BY 2 DESC`, [from, to]);
  const byKind = await ctx.db.query(
    `SELECT COALESCE(c.exchange_kind, 'none') AS k, count(*)::int AS n FROM complaints c WHERE c.created_at >= $1 AND c.created_at < $2 GROUP BY 1 ORDER BY 2 DESC`,
    [from, to],
  );
  const p = (
    await ctx.db.query(
      `SELECT count(*) FILTER (WHERE shipped_at >= $1 AND shipped_at < $2)::int AS shipped,
              count(*) FILTER (WHERE follow_status = 'delivered' AND delivered_at >= $1 AND delivered_at < $2)::int AS delivered,
              count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_BACK}) AND COALESCE(returned_at, updated_at) >= $1 AND COALESCE(returned_at, updated_at) < $2)::int AS returned,
              count(*) FILTER (WHERE follow_status = 'cancelled' AND updated_at >= $1 AND updated_at < $2)::int AS cancelled,
              count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_TO_PREPARE}))::int AS at_depot,
              count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_ON_ROAD}))::int AS on_road,
              COALESCE(sum(delivery_fee) FILTER (WHERE follow_status = 'delivered' AND delivered_at >= $1 AND delivered_at < $2), 0)::bigint AS fees_paid,
              COALESCE(sum(subtotal) FILTER (WHERE follow_status = 'delivered' AND delivered_at >= $1 AND delivered_at < $2), 0)::bigint AS diff_paid,
              count(*) FILTER (WHERE follow_status = 'delivered' AND delivered_at >= $1 AND delivered_at < $2 AND total = 0)::int AS free
       FROM ticket_parcels`,
      [from, to],
    )
  )[0];
  const money = await deliveredReport(ctx, { from, to }, 'ticket_parcels');
  // satisfaction: what the customers answered in the period, before (same length) to compare, by agent, by ending
  const span = Date.parse(to) - Date.parse(from);
  const prevFrom = new Date(Date.parse(from) - span).toISOString();
  const sat = (
    await ctx.db.query(
      `SELECT count(*) FILTER (WHERE satisfaction = 1)::int AS s1, count(*) FILTER (WHERE satisfaction = 2)::int AS s2,
              count(*) FILTER (WHERE satisfaction = 3)::int AS s3, count(*) FILTER (WHERE satisfaction = 4)::int AS s4
       FROM complaints WHERE satisfaction IS NOT NULL AND satisfaction_at >= $1 AND satisfaction_at < $2`,
      [from, to],
    )
  )[0];
  const prev = (await ctx.db.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE satisfaction >= 3)::int AS ok FROM complaints WHERE satisfaction IS NOT NULL AND satisfaction_at >= $1 AND satisfaction_at < $2`, [prevFrom, from]))[0];
  const satAgents = await ctx.db.query(
    `SELECT p.id, p.name, count(*)::int AS n, count(*) FILTER (WHERE c.satisfaction >= 3)::int AS ok FROM complaints c
     JOIN profiles p ON p.id = COALESCE(c.assigned_to, c.created_by)
     WHERE c.satisfaction IS NOT NULL AND c.satisfaction_at >= $1 AND c.satisfaction_at < $2 GROUP BY p.id, p.name ORDER BY n DESC LIMIT 20`,
    [from, to],
  );
  const satEnd = await ctx.db.query(
    `SELECT CASE WHEN resolution = 'phone' THEN 'phone' ELSE 'exchange' END AS k, count(*)::int AS n, count(*) FILTER (WHERE satisfaction >= 3)::int AS ok
     FROM complaints WHERE satisfaction IS NOT NULL AND satisfaction_at >= $1 AND satisfaction_at < $2 GROUP BY 1`,
    [from, to],
  );
  const satReasons = await ctx.db.query(
    `SELECT c.ref, c.satisfaction, c.satisfaction_note, c.satisfaction_at, c.customer_name FROM complaints c
     WHERE c.satisfaction <= 2 AND c.satisfaction_at >= $1 AND c.satisfaction_at < $2 ORDER BY c.satisfaction_at DESC LIMIT 10`,
    [from, to],
  );
  const satN = num(sat.s1) + num(sat.s2) + num(sat.s3) + num(sat.s4);
  const prevN = num(prev.n);
  const delivered = num(p.delivered);
  const returned = num(p.returned);
  return {
    tickets: {
      created: num(t.created),
      delivered: num(t.delivered),
      cancelled: num(t.cancelled),
      open: num(t.open),
      avgMs: t.avg_s === null || t.avg_s === undefined ? null : Math.round(Number(t.avg_s) * 1000),
    },
    byType: byType.map((r: any) => ({ key: r.k as string, n: num(r.n) })),
    byKind: byKind.map((r: any) => ({ key: r.k as string, n: num(r.n) })),
    parcels: {
      shipped: num(p.shipped),
      delivered,
      returned,
      cancelled: num(p.cancelled),
      atDepot: num(p.at_depot),
      onRoad: num(p.on_road),
      deliveryRate: delivered + returned ? delivered / (delivered + returned) : null,
      free: num(p.free),
    },
    money: {
      collected: money.total.amount,
      feesPaid: num(p.fees_paid),
      diffPaid: num(p.diff_paid),
      courierFees: money.total.fees + money.total.overweight,
      // (a parcel given to another customer by a swap: its swap fee, like a return fee)
      returnFees: money.total.returnFees + money.total.returnOverweight + money.total.swapFees,
      cashed: money.total.cashed,
      uncashed: money.total.uncashed,
      netToReceive: money.total.netToReceive,
      result: money.total.amount - (money.total.fees + money.total.overweight) - (money.total.returnFees + money.total.returnOverweight + money.total.swapFees),
    },
    satisfaction: {
      n: satN,
      counts: [num(sat.s1), num(sat.s2), num(sat.s3), num(sat.s4)],
      rate: satN ? (num(sat.s3) + num(sat.s4)) / satN : null,
      prevRate: prevN ? num(prev.ok) / prevN : null,
      agents: satAgents.map((r: any) => ({ id: num(r.id), name: r.name as string, n: num(r.n), rate: num(r.n) ? num(r.ok) / num(r.n) : 0 })),
      ends: satEnd.map((r: any) => ({ key: r.k as string, n: num(r.n), rate: num(r.n) ? num(r.ok) / num(r.n) : 0 })),
      unhappy: satReasons.map((r: any) => ({ ref: r.ref as string, satisfaction: num(r.satisfaction), note: (r.satisfaction_note as string) ?? '', at: iso(r.satisfaction_at), customerName: (r.customer_name as string) ?? '' })),
    },
    companies: money.companies.map((c) => ({ companyId: c.companyId, name: c.name, delivered: c.n, returns: c.returns, amount: c.amount, fees: c.fees + c.overweight + c.returnFees + c.returnOverweight + c.swapFees })),
  };
}

/** Where the delivery price an SAV parcel suggests comes from (savParcelFee). */
export type SavFeeFrom = 'sav' | 'product' | 'basic' | 'none';

/**
 * What the customer pays for an SAV parcel, pre-filled and editable (the owner, 12 Dec 2026: « SAV depend on the
 * product in prix de livraison but if no price use basic »): the SAV tariff of the wilaya when the boutique gave one
 * (SAV › Réglages › Prix d’un échange), else the delivery price of the order's products in Prix de livraison (a size's
 * own grid, else its product's; the highest of them, as for an order), else the basic grid's. A grid without a price
 * for the wilaya counts as none; a wilaya whose SAV tariff is 0 at home and 0 at the stop desk has none (SAV ›
 * Réglages counts it so).
 */
export async function savParcelFee(db: Db, order: Pick<Order, 'wilayaId' | 'isStopdesk' | 'items'>): Promise<{ fee: number; from: SavFeeFrom }> {
  const sav = effectiveGrid(await getSetting(db, 'savFees'))[String(order.wilayaId)];
  if (sav && (num(sav.home) || num(sav.desk))) return { fee: num(order.isStopdesk ? sav.desk : sav.home), from: 'sav' };
  const lines = (order.items ?? []).filter((i) => i.productId);
  const grids = lines.length ? await lineGrids(db, lines.map((i) => ({ productId: i.productId, variantId: i.variantId ?? null }))) : [null];
  const basic = await clientFee(db, order.wilayaId, order.isStopdesk, null);
  let best: { fee: number; from: SavFeeFrom } | null = null;
  for (const g of new Set(grids)) {
    const own = g ? await clientFee(db, order.wilayaId, order.isStopdesk, g) : null;
    const c = own !== null ? { fee: num(own), from: 'product' as const } : basic !== null ? { fee: num(basic), from: 'basic' as const } : null;
    if (c && (!best || c.fee > best.fee)) best = c;
  }
  return best ?? { fee: 0, from: 'none' };
}

/** sav.create: a new ticket (and, for « Pièce ou article manquant », its parcel to the depot at once). */
const FAULT_TEAM_FR: Record<string, string> = {
  depot: 'Dépôt',
  confirmation: 'Confirmation',
  societe: 'Société de livraison',
  produit: 'Fournisseur',
  livreur: 'Livreur',
  suivi: 'Suivi',
  pub: 'Pub',
  pilotix: 'Pilotix',
  client: 'personne (le client)',
  unknown: 'à préciser',
};
const faultNote = (d: Decision) => `Erreur de qui ? ${FAULT_TEAM_FR[d.team] ?? d.team}`;

/** The order of a SAV screen, for an agency's agent: only one its agency handles for the SAV. */
async function savOrderOfAgency(ctx: Ctx, orderId: number) {
  const agency = agencyOf(ctx);
  if (agency === null) return;
  const r = (await ctx.db.query(`SELECT ${routedSav('o.id')} AS agency FROM orders o WHERE o.id = $1${savProductScope(ctx, 'o.id')}`, [orderId]))[0];
  if (!r || numOrNull(r.agency) !== agency || !ctx.session.roles.includes('sav')) throw forbidden('Cette commande n’est pas confiée à votre agence pour le SAV');
}

async function createTicket(ctx: Ctx, i: z.infer<typeof CreateInput>) {
  const me = ctx.session.profile.id;
  let name = i.customerName ?? null;
  let phone = i.phone ?? null;
  if (!i.orderId && !name && !phone) throw bad('Choisissez la commande, ou indiquez le nom ou le téléphone du client');
  if (i.settle) checkSat(i.settle);
  const nowIso = new Date(ctx.now()).toISOString();
  const notes: SavNote[] = [{ at: nowIso, userId: me, text: i.details.trim() ? `Ticket créé : ${i.details.trim()}` : 'Ticket créé', status: 'open' }];
  const actorAgency = agencyOf(ctx);
  const created = await ctx.db.tx(async (tx) => {
    const order = i.orderId ? (await tx.query(`SELECT ${routedSav('o.id')} AS agency FROM orders o WHERE o.id = $1${savProductScope(ctx, 'o.id')}`, [i.orderId]))[0] : null;
    const agency = numOrNull(order?.agency);
    if (actorAgency !== null && (agency !== actorAgency || !ctx.session.roles.includes('sav'))) throw forbidden('Cette commande n’est pas confiée à votre agence pour le SAV');
    let missing: SavMissingLine[] | null = null;
    let where: { wilayaId: number; isStopdesk: boolean; fee: number } | null = null;
    if (i.orderId) {
      const o = await getOrder(ctx, i.orderId, tx, 'sav');
      name = o.customerName;
      phone = o.phone;
      // « Pièce ou article manquant »: what is missing is said by the person who makes the ticket — the article of the
      // order (its variant) and every quantity — never guessed later (the owner, 12 Dec 2026); it then goes to the
      // depot at once (below), so the order must be one the customer received, and it is never « Réglé au téléphone »
      if (i.type === 'missing') {
        if (!i.missing?.length) throw bad('Ce qui manque : choisissez l’article de la commande, puis « Article entier » ou ses pièces, avec chaque quantité');
        if (i.settle) throw bad('Pièce ou article manquant : ce qui manque part au dépôt, pas de « Réglé au téléphone »');
        if (!(FOLLOW_DELIVERED as readonly string[]).includes(o.followStatus ?? '')) throw bad(`${o.ref} n’est pas livrée : ce qui manque part au dépôt une fois la commande reçue par le client.`);
        missing = missingOf(o, i.missing);
        // the same missing parts of the same order, still open: already done (a retry, a second agent on the call)
        const same = (await tx.query(`SELECT ref FROM complaints WHERE order_id = $1 AND type = 'missing' AND status IN ('open', 'progress') AND missing = $2::jsonb ORDER BY id DESC LIMIT 1`, [i.orderId, JSON.stringify(missing)]))[0];
        if (same) throw new AppError('conflict', `Déjà fait : ${same.ref} est ouvert pour ce même manquant de ${o.ref}. Ouvrez-le.`);
        where = { wilayaId: o.wilayaId, isStopdesk: o.isStopdesk, fee: (await savParcelFee(tx, o)).fee };
        notes.push({ at: nowIso, userId: me, text: `Ce qui manque : ${missingText(missing)}` });
      }
    }
    const assignedTo = i.assignedTo ?? (i.takeWhenOwned && agency === null && actorAgency === null ? me : null);
    if (assignedTo || i.settle) {
      if (agency !== actorAgency) throw forbidden('Le ticket est géré par son équipe SAV');
      if (assignedTo) {
        if (agency !== null && !agencyLead(ctx)) throw forbidden('Votre agence décide de l’affectation du ticket');
        const name = await savAssignee(tx, assignedTo, agency, i.orderId ?? null);
        notes.push({ at: nowIso, userId: me, text: `Confié à ${name}` });
      }
    }
    const r = (
      await tx.query(
        `INSERT INTO complaints (ref, order_id, customer_name, phone, type, wish, details, status, assigned_to, created_by, notes, created_at, updated_at, sav_agency_id, missing)
         VALUES ('SAV-' || lpad(nextval('complaint_ref_seq')::text, 4, '0'),$1,$2,$3,$4,$5,$6,'open',$7,$8,$9,$10,$10,$11,$12::jsonb) RETURNING id, ref`,
        [i.orderId ?? null, name, phone, i.type, i.wish ?? null, i.details, assignedTo, me, JSON.stringify(notes), nowIso, agency, missing ? JSON.stringify(missing) : null],
      )
    )[0];
    if (i.orderId) await addEvent(tx, i.orderId, me, 'note', null, 'event', `Ticket SAV ${r.ref} : ${i.details}`.slice(0, 200));
    // « Erreur de qui ? »: the ticket is born with its error (the person's name stays out of its history: who sees it)
    if (i.orderId && i.fault) {
      const d = await saveSavFault(tx, me, i.orderId, num(r.id), i.type, i.fault, i.faultPhoto ?? null);
      if (d) await pushNote(tx, num(r.id), { at: nowIso, userId: me, text: faultNote(d) });
    }
    if (i.settle) await settleTicket(ctx, tx, num(r.id), i.settle);
    return { id: num(r.id), agency, missing, where };
  });
  ctx.emit({ type: 'sav', id: created.id });
  if (created.agency && i.orderId) await tellDelegated(ctx, created.agency, 'sav', i.orderId).catch(() => {});
  // « Pièce ou article manquant »: what is missing goes to the depot at once, as its maker typed it (the owner, 12 Dec
  // 2026: « if ticket created it goes to depo automatically »), the customer paying the delivery (the SAV price of
  // the wilaya unless typed); the ticket then follows its parcel. A ticket its own team does not handle (an agency's)
  // waits for that team. Refused (an article switched off…): the ticket stays « En attente », the reason in its history.
  let exchangeError: string | null = null;
  if (created.missing && created.where && created.agency === actorAgency) {
    // the same right as « Échange → dépôt » (Utilisateurs › Rôles): without it, the ticket waits for someone who has it
    if (!(await can(ctx, 'act:sav.exchange'))) {
      exchangeError = 'votre rôle n’a pas le droit « Échange → dépôt » (Utilisateurs › Rôles) : un responsable l’envoie depuis le ticket';
      await pushNote(ctx.db, created.id, { at: new Date(ctx.now()).toISOString(), userId: me, text: `Pas parti au dépôt : ${exchangeError}` });
    } else try {
      const fee = i.deliveryFee ?? created.where.fee;
      const lines = created.missing.map((m) => (m.whole !== null ? { itemId: m.itemId, qty: m.whole, whole: true } : { itemId: m.itemId, qty: 1, parts: m.parts }));
      await createExchange(ctx, { id: created.id, kind: 'parts', lines, parts: [], deliveryFee: fee, note: null });
    } catch (e: any) {
      exchangeError = String(e?.message ?? 'Erreur');
      await pushNote(ctx.db, created.id, { at: new Date(ctx.now()).toISOString(), userId: me, text: `Pas parti au dépôt : ${exchangeError}` });
    }
  }
  return { ...(await getTicket(ctx.db, created.id)), exchangeError };
}

export const savProcs = {
  'sav.list': proc([...SAV_ROLES], ListInput, (ctx, f) => listTickets(ctx, f)),
  'sav.kpis': proc([...SAV_ROLES], z.object({}), (ctx) => savKpis(ctx)),
  'sav.stats': proc([...SAV_ROLES, 'agent_manager', 'vendeur'], z.object({ from: dateStr, to: dateStr }), (ctx, i) => savStats(ctx, i.from, i.to)),

  'sav.get': proc([...SAV_ROLES], z.object({ id }), async (ctx, { id }) => {
    await ticketAgency(ctx, id);
    const t = await getTicket(ctx.db, id);
    const order = t.orderId ? await getOrder(ctx, t.orderId, ctx.db, 'sav') : null;
    const exchange = t.exchangeOrderId ? await getOrder(ctx, t.exchangeOrderId, ctx.db, 'sav') : null;
    // what the exchange form needs: variants of the products in the order, product parts
    const parts = await partsOf(ctx.db, order);
    return {
      ticket: t,
      order,
      exchange,
      /** « Erreur de qui ? »: its order's line after delivery, as this user may see it (a name only where allowed) */
      fault: t.orderId ? (await savFaultsOf(ctx, [{ ticketId: t.id, type: t.type }], true)).get(t.id) ?? null : null,
      /** what the customer pays for the exchange (pre-filled, editable) and where it comes from (savParcelFee) */
      ...(order ? await savParcelFee(ctx.db, order).then((f) => ({ suggestedFee: f.fee, feeFrom: f.from })) : { suggestedFee: 0, feeFrom: 'none' as SavFeeFrom }),
      parts,
    };
  }),

  /**
   * A new « Pièce ou article manquant » ticket: the parts list of each product of the order (Produits › Pièces), to pick
   * the missing parts from, and what the customer pays for its parcel (savParcelFee: pre-filled, editable).
   */
  'sav.orderInfo': proc([...SAV_ROLES], z.object({ orderId: id }), async (ctx, { orderId }) => {
    await savOrderOfAgency(ctx, orderId);
    const order = await getOrder(ctx, orderId, ctx.db, 'sav');
    const f = await savParcelFee(ctx.db, order);
    return { parts: await partsOf(ctx.db, order), suggestedFee: f.fee, feeFrom: f.from };
  }),

  /** Products and variants to pick a replacement from. */
  'sav.orderNote': proc([...SAV_ROLES], OrderNoteInput.extend({ id, orderId: id }), async (ctx, { id: ticketId, orderId, ...note }) => {
    await ticketAgency(ctx, ticketId);
    const ticket = await getTicket(ctx.db, ticketId);
    if (ticket.orderId !== orderId) throw notFound('Commande introuvable');
    return saveOrderNote(ctx, orderId, note, 'sav');
  }),

  'sav.catalog': proc([...SAV_ROLES], z.object({}), async (ctx) => {
    const agency = agencyOf(ctx);
    const products = ctx.session.profile.agencyProducts ?? null;
    const scope = agency === null ? '' : ` AND ${doesSav('$1')} AND ($2::bigint[] IS NULL OR p.id = ANY($2))`;
    const rows = await ctx.db.query(
      `SELECT v.id AS variant_id, v.title, p.id AS product_id, p.name, COALESCE(v.price, p.price) AS price FROM product_variants v JOIN products p ON p.id = v.product_id
       WHERE p.active AND v.active AND NOT p.is_service${scope} ORDER BY p.name, v.id`,
      agency === null ? [] : [agency, products],
    );
    return rows.map((r: any) => ({ variantId: num(r.variant_id), productId: num(r.product_id), name: r.name as string, title: r.title as string, price: num(r.price) }));
  }),

  // « Pièce ou article manquant » sends a parcel at once: one at a time per order (a double click, a retry, two agents on
  // the same call), and the same one never twice while it is open (createTicket)
  'sav.create': proc([...SAV_ROLES], CreateInput, (ctx, i) =>
    i.type === 'missing' && i.orderId
      ? withActionLock(ctx.db, `sav-missing:${i.orderId}`, ctx.session.profile.id, 'Ce ticket « Pièce ou article manquant » est déjà en cours de création', () => createTicket(ctx, i))
      : createTicket(ctx, i),
  ),

  'sav.update': proc([...SAV_ROLES], UpdateInput, async (ctx, i) => {
    const agency = await ticketAgency(ctx, i.id, true);
    const t = await getTicket(ctx.db, i.id);
    const me = ctx.session.profile.id;
    // closed by hand (« Livré », « Annulé ») while its exchange parcel still goes: the parcel would leave anyway (stock,
    // fees) — it is cancelled first, or the ticket closes by itself when it is delivered
    if ((i.status === 'resolved' || i.status === 'closed') && i.status !== t.status && t.exchangeOrderId && t.exchangeFollow && !(FOLLOW_FINAL as readonly string[]).includes(t.exchangeFollow))
      throw bad(`L’échange ${t.exchangeRef} est encore en cours : annulez-le d’abord (ou attendez sa livraison, le ticket se clôt alors tout seul).`);
    const parts: string[] = [];
    if (i.status && i.status !== t.status) parts.push(`Statut : ${SAV_STATUS_FR[i.status]}`);
    // reopened by hand (« Livré » / « Annulé » back to « En attente » / « En traitement »): it starts again, like
    // « Rouvrir le ticket » — its old ending (« Réglé au téléphone ») and the satisfaction given with it go, so the
    // ticket is handled and asked again; the history keeps them (the owner, 12 Dec 2026: SAV-0001 was « Réglé au
    // téléphone » the minute it was made, its parts never went to the depot)
    const reopened = (i.status === 'open' || i.status === 'progress') && (t.status === 'resolved' || t.status === 'closed');
    if (reopened) parts.push('Ticket rouvert');
    // its exchange parcel already finished (delivered, back, cancelled): it is let go, like « Rouvrir le ticket » (sav.rate)
    // does — kept, the ticket closed again by itself the next time a SAV page was read (settleTickets) and a new exchange
    // was refused (the audit of 12 Dec 2026); the history keeps its ref. The parcel keeps its own link to the ticket, its
    // kind and what comes back (164_exchange_tickets): the depot's scan of the old product still knows what comes back.
    const unlink = reopened && !!t.exchangeOrderId && (FOLLOW_FINAL as readonly string[]).includes(t.exchangeFollow ?? '');
    if (unlink) parts.push(`L’échange ${t.exchangeRef} reste dans l’historique`);
    if (i.assignedTo !== undefined && (i.assignedTo ?? null) !== t.assignedTo) {
      if (agency !== null && !agencyLead(ctx)) throw forbidden('Votre agence décide de l’affectation du ticket');
      const name = i.assignedTo ? await savAssignee(ctx.db, i.assignedTo, agency, t.orderId) : 'personne';
      parts.push(`Confié à ${name}`);
    }
    if (i.wish !== undefined && (i.wish ?? null) !== t.wish) parts.push('Souhait du client modifié');
    if (i.note?.trim()) parts.push(i.note.trim());
    if (!parts.length) return t;
    await ctx.db.tx(async (tx) => {
      await ticketAgency(ctx, i.id, true, tx);
      await tx.query(
        `UPDATE complaints SET status=$2, assigned_to=$3, wish=$4,
           resolved_at = CASE WHEN $2 IN ('resolved','closed') THEN COALESCE(resolved_at, now()) ELSE NULL END,
           resolution = CASE WHEN $5::boolean THEN NULL ELSE resolution END, settle_reason = CASE WHEN $5::boolean THEN NULL ELSE settle_reason END,
           satisfaction = CASE WHEN $5::boolean THEN NULL ELSE satisfaction END, satisfaction_note = CASE WHEN $5::boolean THEN NULL ELSE satisfaction_note END,
           satisfaction_at = CASE WHEN $5::boolean THEN NULL ELSE satisfaction_at END, satisfaction_by = CASE WHEN $5::boolean THEN NULL ELSE satisfaction_by END,
           sat_tries = CASE WHEN $5::boolean THEN 0 ELSE sat_tries END,
           exchange_order_id = CASE WHEN $6::boolean THEN NULL ELSE exchange_order_id END, updated_at=now() WHERE id=$1`,
        [i.id, i.status ?? t.status, i.assignedTo !== undefined ? i.assignedTo : t.assignedTo, i.wish !== undefined ? i.wish : t.wish, reopened, unlink],
      );
      await pushNote(tx, i.id, { at: new Date(ctx.now()).toISOString(), userId: me, text: parts.join(' · '), status: i.status ?? null });
    });
    ctx.emit({ type: 'sav', id: i.id });
    if (agency !== null && i.assignedTo && i.assignedTo !== t.assignedTo && i.assignedTo !== me) {
      const recipient = (await ctx.db.query('SELECT agency_profile_id FROM profiles WHERE id = $1 AND agency_id = $2', [i.assignedTo, agency]))[0];
      if (recipient?.agency_profile_id) await tellAgency(ctx, agency, 'savAssigned', '#/sav/tickets', { people: [num(recipient.agency_profile_id)] });
    }
    return getTicket(ctx.db, i.id);
  }),

  'sav.exchange': proc([...SAV_ROLES], ExchangeInput, (ctx, i) => createExchange(ctx, i)),

  /** « Erreur de qui ? » before the ticket is made: what Pilotix decides with this answer (the call shows it at once). */
  'sav.faultPreview': proc([...SAV_ROLES], z.object({ orderId: id, type: z.enum(SAV_TYPES), choice: z.enum(SAV_FAULT_ALL) }), async (ctx, i) => {
    await savOrderOfAgency(ctx, i.orderId);
    await getOrder(ctx, i.orderId, ctx.db, 'sav');
    return savFaultPreview(ctx, i.orderId, i.type, i.choice);
  }),

  /** « Erreur de qui ? » answered or changed on the ticket (« Je ne sais pas » at the call, a wrong answer). The admin
   *  already decided the order's line: refused, his decision stands. */
  'sav.fault': proc(
    [...SAV_ROLES],
    z.object({ id, choice: z.enum(SAV_FAULT_ALL), photo: z.string().max(900_000).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/).optional() }),
    async (ctx, i) => {
    await ticketAgency(ctx, i.id, true);
    const t = await getTicket(ctx.db, i.id);
    if (!t.orderId) throw bad('Ce ticket n’a pas de commande : pas d’erreur à dire');
    await getOrder(ctx, t.orderId, ctx.db, 'sav');
    const me = ctx.session.profile.id;
    const d = await ctx.db.tx(async (tx) => {
      // this ticket's own line (165_fault_per_ticket)
      const cur = (await tx.query('SELECT decided_at FROM order_faults WHERE ticket_id = $1', [t.id]))[0];
      if (cur?.decided_at) throw bad('L’admin a déjà décidé pour ce ticket : rien ne change');
      const d = await saveSavFault(tx, me, t.orderId as number, t.id, t.type, i.choice, i.photo ?? null);
      if (!d) throw bad('Rien à dire pour ce problème');
      await pushNote(tx, t.id, { at: new Date(ctx.now()).toISOString(), userId: me, text: faultNote(d) });
      return d;
    });
    ctx.emit({ type: 'sav', id: t.id });
    return { team: d.team, fault: (await savFaultsOf(ctx, [{ ticketId: t.id, type: t.type }], true)).get(t.id) ?? null };
    },
  ),

  /** "Réglé au téléphone": the problem was solved by talking, no parcel; the customer's satisfaction comes with it. */
  'sav.settle': proc(
    [...SAV_ROLES],
    z.object({ id, reason: z.enum(SAV_SETTLE), note: z.string().trim().max(SAV_LIMITS.settleNoteMax).default('') }).merge(SatInput),
    async (ctx, i) => {
      checkSat(i);
      await ticketAgency(ctx, i.id, true);
      const t = await getTicket(ctx.db, i.id);
      if (t.status === 'resolved' || t.status === 'closed') throw bad('Ticket déjà clôturé');
      if (t.exchangeOrderId && t.exchangeFollow !== 'cancelled') throw bad(`Un échange est en cours : ${t.exchangeRef}`);
      await ctx.db.tx(async (tx) => {
        await ticketAgency(ctx, i.id, true, tx);
        await settleTicket(ctx, tx, i.id, i);
      });
      ctx.emit({ type: 'sav', id: i.id });
      return getTicket(ctx.db, i.id);
    },
  ),

  /** After the exchange was delivered: the customer's satisfaction, "Pas répondu", or reopen the ticket (not satisfied). */
  'sav.rate': proc(
    [...SAV_ROLES],
    z.object({
      id,
      satisfaction: z.number().int().min(1).max(4).nullable().default(null),
      satisfactionNote: z.string().trim().max(SAV_LIMITS.satisfactionNoteMax).default(''),
      noAnswer: z.boolean().default(false),
      reopen: z.boolean().default(false),
    }),
    async (ctx, i) => {
      await ticketAgency(ctx, i.id, true);
      const t = await getTicket(ctx.db, i.id);
      const me = ctx.session.profile.id;
      const nowIso = new Date(ctx.now()).toISOString();
      if (t.status !== 'resolved') throw bad('Le ticket n’est pas terminé');
      await ctx.db.tx(async (tx) => {
        await ticketAgency(ctx, i.id, true, tx);
        if (i.noAnswer) {
          const n = t.satTries + 1;
          await tx.query('UPDATE complaints SET sat_tries = $2, updated_at = now() WHERE id = $1', [i.id, n]);
          await pushNote(tx, i.id, { at: nowIso, userId: me, text: n >= SAT_MAX_TRIES ? `Pas répondu (${n}e appel) — on ne demande plus` : `Appel satisfaction : pas répondu (${n}e appel)` });
          return;
        }
        if (!i.satisfaction) throw bad('Choisissez la satisfaction du client');
        const s = { satisfaction: i.satisfaction, satisfactionNote: i.satisfactionNote };
        checkSat(s);
        if (i.reopen) {
          // not satisfied: the ticket starts again (a new exchange can be made); the answer stays in the history
          await tx.query(
            `UPDATE complaints SET status='open', resolved_at=NULL, resolution=NULL, settle_reason=NULL, exchange_order_id=NULL,
               satisfaction=NULL, satisfaction_note=NULL, satisfaction_at=NULL, satisfaction_by=NULL, sat_tries=0, updated_at=now() WHERE id=$1`,
            [i.id],
          );
          await pushNote(tx, i.id, { at: nowIso, userId: me, text: `${satText(s)} · ticket rouvert`, status: 'open' });
          return;
        }
        await tx.query(`UPDATE complaints SET satisfaction=$2, satisfaction_note=NULLIF($3,''), satisfaction_at=$4::timestamptz, satisfaction_by=$5, updated_at=now() WHERE id=$1`, [
          i.id,
          s.satisfaction,
          s.satisfactionNote.trim(),
          nowIso,
          me,
        ]);
        await pushNote(tx, i.id, { at: nowIso, userId: me, text: satText(s) });
      });
      ctx.emit({ type: 'sav', id: i.id });
      return getTicket(ctx.db, i.id);
    },
  ),

  /** Find the order of a new ticket (any status). */
  'sav.findOrder': proc([...SAV_ROLES], z.object({ q: z.string().min(2).max(100), deliveredFirst: z.boolean().default(false) }), (ctx, { q, deliveredFirst }) => {
    const agency = agencyOf(ctx);
    const scope = agency === null ? undefined : (w: Where) => w.add(`${routedSav('o.id')} = ?${savProductScope(ctx, 'o.id')}`, agency);
    return deliveredFirst ? findOrders(ctx, q, 12, scope, `COALESCE(o.follow_status IN (${SQL_FOLLOW_DELIVERED}), false) DESC, (o.shipped_at IS NOT NULL) DESC, o.created_at DESC`, 'sav') : findOrders(ctx, q, 8, scope, undefined, 'sav');
  },
  ),
};
