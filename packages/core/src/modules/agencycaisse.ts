// Caisse agence (owner's rules, 7 Dec 2026): « prices is what the seller pays, fees is what the agent is paid, what's
// left is profit », live, with filters.
//   - Prices: each order's part of its seller's bill (agencies.ts › agencyOrderPrices, the same total as Facturation).
//     What no order carries (monthly fixed amount, bonuses) is « Fixe vendeurs ».
//   - Fees: the agents' pay (pay.ts › payRows, the same rows as « Mes gains » and Équipe › Paie). Fixed salaries belong
//     to no order: « Salaires fixes ».
//   - Who sees it: the agency's admin only (the owner, 12 Dec 2026: « each user see only his team or himself he can not
//     see the benefits or anything else he only see what is related to him after that do caisse only for admin and the
//     mes gain for the others »): Paie's table — each person's pay cut by job — plus what the sellers pay for the orders
//     he brought, the profit and the margin; per person, team, product or seller (`agencyProfit`). Everyone else has
//     « Mes gains » (pay.mine): his own pay only, and a chef what he earned from each person of his team (pay.ts ›
//     teamGains) — the same rows, so the same numbers as his line here.
//   - Paie et tarifs shows the same profit (the owner, 18 Dec 2026): the month's from `agency.caisse`, and what one order
//     leaves at each price step from `agency.orderProfit` — the admin's only too.
import { DEFAULT_MANAGEMENT_PLAN, type ManagementPlanConfig, orderProfitSteps, type OrderProfitStep, planPriceBrackets } from '@pilotix/shared';
import { z } from 'zod';
import { num } from '../db';
import { bad, Ctx, forbidden, proc } from '../rpc';
import { getSetting } from '../settings';
import { agencyOrderPrices, agencyPeople, LINK_SQL, monthNow, toLink, workFor } from './agencies';
import { PAY_PARTS, payPartOf, payPeople, payRows, paySpace, termAt, termsOf, type PayPart } from './pay';
import { json } from './planledger';

const Id = z.number().int().positive();
export const CaisseIn = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois invalide (AAAA-MM)'),
  sellerId: Id.optional(),
  /** the admin's view: a team's id (Équipe › Répartition), or « none » for the agents in no team */
  teamId: z.string().max(100).optional(),
});
type In = z.infer<typeof CaisseIn>;

const NO_TEAM = 'none';
const HOUR = 3_600_000;

/** The month asked, Algiers time: from its 1st to its end (the current month: to now). */
function monthSpan(month: string, now: number) {
  const [y, m] = month.split('-').map(Number);
  return { from: Date.UTC(y, m - 1, 1) - HOUR, to: Math.min(Date.UTC(y, m, 1) - HOUR, now) };
}

/** The agency's sellers (their stores' ids and names: a pay row names its seller's store). */
async function sellersOf(ctx: Ctx) {
  const stores = new Map<number, string>();
  const idByName = new Map<string, number>();
  const links = await ctx.t!.platform.query(`SELECT DISTINCT s.id, s.name FROM platform.agency_links l JOIN platform.shops s ON s.id = l.store_id WHERE l.agency_id = $1 AND l.started_at IS NOT NULL`, [ctx.shop!.id]);
  for (const r of links) {
    stores.set(num(r.id), String(r.name));
    if (!idByName.has(String(r.name))) idByName.set(String(r.name), num(r.id));
  }
  return { stores, idByName, choices: [...stores.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)) };
}

// ---------------------------------------------------------------- the admin: design 1 « Comme la Paie »

/**
 * One line of the table: what it cost (the pay, in Paie's columns) and what it brought (the sellers' price).
 * `kind`: a person, a team, a product or a seller — or a line that is none of them, so that every tab adds up to the same
 * total: the sellers' fixed amounts (« fixed »), the orders no agent of the agency brought (« noAgent »), the people in
 * no team (« noTeam »), the salaries and a Directeur's share, which belong to no product and no seller (« salaries »).
 */
export interface ProfitLine extends Record<PayPart, number> {
  key: string;
  kind: 'person' | 'team' | 'product' | 'seller' | 'fixed' | 'noAgent' | 'noTeam' | 'salaries';
  name: string;
  /** a person: his team; a product: its seller */
  sub: string | null;
  /** a person who leads his team (a chef d'équipe) */
  lead: boolean;
  /** the orders the sellers pay for here, each once */
  orders: number;
  /** the pay of the upsells, inside `pay` (as Paie) */
  upsell: number;
  /** what it cost (« Coût »): all the pay, every column added. Never a field named « cost »: the server keeps those
   *  from people who may not see purchase prices, a Directeur too (index.ts › withoutPurchaseCosts) */
  pay: number;
  /** what the sellers pay */
  price: number;
  profit: number;
}

/** One piece of the month's money: a seller's price (an order's part of his bill, or his fixed amount), or a pay row. */
interface Bit {
  side: 'price' | 'pay';
  storeId: number | null;
  /** `${storeId}:${orderId}` */
  order: string | null;
  /** the product's name */
  product: string | null;
  /** a price: who brought the order (null: no agent of the agency); a pay row: who is paid */
  person: number | null;
  /** a pay row: its column; a salary or a Directeur's share is monthly, tied to no order */
  part: PayPart | null;
  amount: number;
  upsell: number;
}

async function agencyProfit(ctx: Ctx, i: In) {
  const t = ctx.t!;
  const agencyId = ctx.shop!.id;
  const now = ctx.now();
  // one seller: picked at the top of the space (« Tous les vendeurs »), else in the filter
  const seller = typeof ctx.seller === 'number' ? ctx.seller : (i.sellerId ?? null);
  const { from, to } = monthSpan(i.month, now);

  // the teams, as Paie cuts them (pay.ts › pay.month): a person's team is the one he leads, else the one he is in
  const teams = (await getSetting(ctx.db, 'teams')).map((x) => ({ id: x.id, name: x.name, managerId: x.managerId, agentIds: x.agentIds }));
  const teamOf = new Map<number, string>();
  for (const x of teams) if (x.managerId !== null && !teamOf.has(x.managerId)) teamOf.set(x.managerId, x.id);
  for (const x of teams) for (const a of x.agentIds) if (!teamOf.has(a)) teamOf.set(a, x.id);
  const teamName = new Map(teams.map((x) => [x.id, x.name]));

  const { stores, idByName, choices } = await sellersOf(ctx);
  // the agency's own people: their names, and their e-mails (how a seller's store knows one of them without his id)
  const names = new Map<number, string>();
  const byMail = new Map<string, number>();
  for (const r of await ctx.db.query('SELECT id, name, lower(email) AS email FROM profiles WHERE agency_id IS NULL ORDER BY id')) {
    names.set(num(r.id), String(r.name));
    if (r.email && !byMail.has(String(r.email))) byMail.set(String(r.email), num(r.id));
  }
  const ours = (id: unknown, mail: unknown): number | null => {
    const x = id !== null && id !== undefined ? num(id) : mail ? (byMail.get(String(mail)) ?? null) : null;
    return x !== null && names.has(x) ? x : null;
  };

  const bits: Bit[] = [];
  // 1. what the sellers pay: each order's part of its seller's bill; the rest of the bill (monthly, bonuses) is fixed
  for (const p of await agencyOrderPrices(t, agencyId, i.month, now)) {
    if (seller !== null && p.storeId !== seller) continue;
    if (p.fixed) bits.push({ side: 'price', storeId: p.storeId, order: null, product: null, person: null, part: null, amount: p.fixed, upsell: 0 });
    if (!p.parts.length) continue;
    // its products' names, and who brought each order: the agency's agent who confirmed it, else its suivi agent
    const product = new Map<number, string>();
    const broughtBy = new Map<number, number>();
    if (p.schema) {
      const db = t.shop(p.schema);
      for (const r of await db.query('SELECT id, name FROM products WHERE id = ANY($1)', [[...new Set(p.parts.map((x) => x.product))]])) product.set(num(r.id), String(r.name));
      const rows = await db.query(
        `SELECT o.id, a.agency_profile_id AS a_id, lower(a.email) AS a_mail, f.agency_profile_id AS f_id, lower(f.email) AS f_mail
           FROM sales o
           LEFT JOIN profiles a ON a.id = o.agent_id AND a.agency_id = $2
           LEFT JOIN profiles f ON f.id = o.follow_agent_id AND f.agency_id = $2
          WHERE o.id = ANY($1)`,
        [[...new Set(p.parts.map((x) => x.orderId))], agencyId],
      );
      for (const r of rows) {
        const who = ours(r.a_id, r.a_mail) ?? ours(r.f_id, r.f_mail);
        if (who !== null) broughtBy.set(num(r.id), who);
      }
    }
    for (const x of p.parts)
      bits.push({ side: 'price', storeId: p.storeId, order: `${p.storeId}:${x.orderId}`, product: product.get(x.product) ?? '?', person: broughtBy.get(x.orderId) ?? null, part: null, amount: x.amount, upsell: 0 });
  }

  // 2. what the team is paid: everyone with a pay plan here (the ones who left too), row by row, as Paie › Mois
  const people = (await ctx.db.query(`SELECT p.id FROM profiles p WHERE p.agency_id IS NULL AND EXISTS (SELECT 1 FROM pay_plan_terms t WHERE t.profile_id = p.id) ORDER BY p.name, p.id`)).map((r: any) => num(r.id));
  const terms = await termsOf(ctx.db, people);
  for (const id of people) {
    const list = terms.get(id) ?? [];
    if (!list.length || to <= from) continue;
    for (const r of await payRows(ctx.db, id, list, from, to, { now })) {
      const part = payPartOf(r);
      // a salary or a Directeur's share: monthly, of no order and no seller
      const monthly = part === 'salaire' || part === 'part';
      const storeId = monthly || !r.store ? null : (idByName.get(r.store) ?? null);
      if (seller !== null && storeId !== seller) continue;
      bits.push({
        side: 'pay',
        storeId,
        order: storeId !== null && r.orderId !== null ? `${storeId}:${r.orderId}` : null,
        product: monthly ? null : r.product || '?',
        person: id,
        part,
        amount: r.amount,
        upsell: monthly ? 0 : r.upsell,
      });
    }
  }

  // one team: its people's pay, and the price of the orders they brought (never the sellers' fixed amounts)
  const inTeam = (person: number | null) => !i.teamId || (person !== null && (i.teamId === NO_TEAM ? !teamOf.has(person) : teamOf.get(person) === i.teamId));
  const shown = bits.filter((b) => inTeam(b.person));

  type Head = Pick<ProfitLine, 'kind' | 'name' | 'sub' | 'lead'>;
  const blank = (key: string, h: Head): ProfitLine => ({ key, ...h, orders: 0, confirmation: 0, equipe: 0, suivi: 0, autres: 0, salaire: 0, part: 0, upsell: 0, pay: 0, price: 0, profit: 0 });
  const add = (g: ProfitLine, set: Set<string>, b: Bit) => {
    if (b.side === 'price') {
      g.price += b.amount;
      if (b.order) set.add(b.order);
    } else {
      g[b.part!] += b.amount;
      g.pay += b.amount;
      g.upsell += b.upsell;
    }
  };
  const LAST = new Set<ProfitLine['kind']>(['noTeam', 'noAgent', 'fixed', 'salaries']);
  const group = (keyOf: (b: Bit) => string, head: (key: string, b: Bit) => Head): ProfitLine[] => {
    const m = new Map<string, { g: ProfitLine; set: Set<string> }>();
    for (const b of shown) {
      const k = keyOf(b);
      let x = m.get(k);
      if (!x) m.set(k, (x = { g: blank(k, head(k, b)), set: new Set() }));
      add(x.g, x.set, b);
    }
    return [...m.values()]
      .map(({ g, set }) => ({ ...g, orders: set.size, profit: g.price - g.pay }))
      // nothing at all this month: not listed (Paie: « people with 0 pay we do not show them »)
      .filter((g) => g.price !== 0 || g.orders > 0 || PAY_PARTS.some((k) => g[k] !== 0))
      .sort((a, b) => Number(LAST.has(a.kind)) - Number(LAST.has(b.kind)) || b.price - a.price || b.pay - a.pay || a.name.localeCompare(b.name));
  };
  const leads = (id: number) => teams.some((x) => x.managerId === id && teamOf.get(id) === x.id);
  // a line with no person: the orders no agent of the agency brought, or the sellers' fixed amounts
  const nobody = (b: Bit) => (b.order ? 'noAgent' : 'fixed');
  const other = (k: string): Head => ({ kind: k as ProfitLine['kind'], name: '', sub: null, lead: false });

  const total = blank('all', { kind: 'team', name: '', sub: null, lead: false });
  const all = new Set<string>();
  for (const b of shown) add(total, all, b);
  total.orders = all.size;
  total.profit = total.price - total.pay;

  return {
    view: 'profit' as const,
    month: i.month,
    current: monthNow(now),
    /** one seller picked at the top of the space: the « Vendeur » filter is that one */
    sellerLocked: typeof ctx.seller === 'number',
    totals: total,
    people: group(
      (b) => (b.person !== null ? `p${b.person}` : nobody(b)),
      (k, b) => {
        if (b.person === null) return other(k);
        const team = teamOf.get(b.person) ?? null;
        return { kind: 'person', name: names.get(b.person) ?? '?', sub: team ? (teamName.get(team) ?? null) : null, lead: leads(b.person) };
      },
    ),
    teams: group(
      (b) => (b.person === null ? nobody(b) : (teamOf.get(b.person) ?? NO_TEAM)),
      (k) => (k === NO_TEAM ? other('noTeam') : teamName.has(k) ? { kind: 'team', name: teamName.get(k)!, sub: null, lead: false } : other(k)),
    ),
    products: group(
      (b) => (b.product !== null ? `${b.storeId ?? 0}:${b.product}` : b.side === 'price' ? 'fixed' : 'salaries'),
      (k, b) => (b.product !== null ? { kind: 'product', name: b.product, sub: b.storeId !== null ? (stores.get(b.storeId) ?? null) : null, lead: false } : other(k)),
    ),
    sellers: group(
      (b) => (b.storeId !== null ? `s${b.storeId}` : b.side === 'pay' && (b.part === 'salaire' || b.part === 'part') ? 'salaries' : 's0'),
      (k, b) => (k === 'salaries' ? other(k) : { kind: 'seller', name: b.storeId !== null ? (stores.get(b.storeId) ?? '?') : '?', sub: null, lead: false }),
    ),
    choices: {
      sellers: choices,
      teams: teams.map((x) => ({ id: x.id, name: x.name })),
      /** someone paid here is in no team: « Sans équipe » can be picked */
      noTeam: bits.some((b) => b.person !== null && !teamOf.has(b.person)),
    },
  };
}

/** The agency's admin only (the owner, 12 Dec 2026: « caisse only for admin and the mes gain for the others »). */
function adminOnly(ctx: Ctx) {
  if (!ctx.t || ctx.shop?.kind !== 'agency') throw forbidden('Réservé aux agences de confirmation');
  if (!ctx.session.isAdmin) throw forbidden('Votre caisse est dans « Mes gains »');
  paySpace(ctx);
}

export async function agencyCaisse(ctx: Ctx, i: In) {
  adminOnly(ctx);
  if (i.month > monthNow(ctx.now())) throw bad('Ce mois n’est pas encore commencé');
  return agencyProfit(ctx, i);
}

// ---------------------------------------------------------------- the admin: what one order leaves (Paie et tarifs)
// Paie et tarifs › Prix vendeurs (the owner, 18 Dec 2026: « in agency account in pai and tarif we should see the profit
// »): each seller's price − what each job is paid on an order = the profit, price step by price step — his « Plan de
// paie » sheet, its LEFT column. The month's money itself is the Caisse's (agencyProfit above), never counted twice.

/** The jobs paid on every delivered order, in the order of his sheet (SAV and réclamation: on a saved order only). */
const ORDER_JOBS = ['confirmation', 'suivi', 'superviseur', 'client_manager', 'directeur'] as const;
export type OrderJob = (typeof ORDER_JOBS)[number];
/** What a job is paid per order: the different plans its people are on now. */
export interface OrderFee {
  task: OrderJob;
  plans: ManagementPlanConfig[];
}
/** One price of a seller (his plan, or a product's own), and what an order leaves at each price step. */
export interface SellerPlanProfit {
  /** null: the contract's price list (no plan) */
  name: string | null;
  /** the products it is for; null: all the others */
  products: string[] | null;
  /** what he pays every month, on no order */
  monthly: number;
  /** empty: he pays nothing per order */
  steps: OrderProfitStep[];
  /** empty because the plan pays at the confirmation, and his own team confirms (the agency has his suivi only) */
  confirmOnly?: true;
}

export async function agencyOrderProfit(ctx: Ctx) {
  adminOnly(ctx);
  const t = ctx.t!;
  const now = ctx.now();
  // who is paid what per order now: each person's plan on each job he does (a plan left on a job he no longer does, or a
  // salary alone, pays no order)
  const people = await payPeople(ctx.db);
  const terms = await termsOf(ctx.db, people.map((p) => p.id));
  const work = new Map((await agencyPeople(ctx.db)).map((p) => [p.id, p]));
  // (`on`: the people who work on some of these products of the store; null: they work on all of them)
  const feesFor = (store: number | null, jobs: readonly OrderJob[], on: (products: number[] | null) => boolean = () => true): OrderFee[] =>
    jobs.flatMap((task) => {
      const plans = new Map<string, ManagementPlanConfig>();
      for (const p of people) {
        if (!p.allowed.includes(task)) continue;
        // (the Directeur is paid on every seller's orders; the others on the sellers and the products they work for)
        if (store !== null && task !== 'directeur') {
          const w = workFor(work.get(p.id) ?? { sellers: [] }, store);
          if (!w || !on(w.products)) continue;
        }
        const c = termAt(terms.get(p.id) ?? [], task, now)?.config;
        if (c && c.method !== 'none') plans.set(JSON.stringify([c.method, c.rate, c.method === 'tier' ? planPriceBrackets(c) : null]), c);
      }
      return plans.size ? [{ task, plans: [...plans.values()] }] : [];
    });

  const links = (await t.platform.query(`${LINK_SQL} WHERE l.agency_id = $1 AND l.status = 'active' ORDER BY s.name, l.id`, [ctx.shop!.id])).map(toLink);
  const sellers: { id: number; name: string; jobs: OrderJob[]; plans: SellerPlanProfit[] }[] = [];
  for (const L of links) {
    const { store, tasks, prices } = L.info;
    // a confirmation is billed when the agency made it (planledger.ts › contractBill): never when his own team confirms
    const confirms = tasks.includes('confirmation');
    const jobs = feesFor(store.id, ORDER_JOBS.filter((k) => (k === 'confirmation' || k === 'superviseur' ? confirms : k === 'suivi' ? tasks.includes('suivi') : true))).map((f) => f.task);
    // one price and the people paid on its products (the columns stay the seller's jobs: nobody on one = nothing paid)
    const priced = (name: string | null, products: string[] | null, c: ManagementPlanConfig, on: (products: number[] | null) => boolean): SellerPlanProfit => {
      const never = c.method !== 'none' && c.trigger === 'confirmed' && !confirms;
      const steps = c.method === 'none' || never ? [] : orderProfitSteps(c, jobs.map((k) => feesFor(store.id, [k], on)[0]?.plans ?? []));
      return { name, products, monthly: c.monthly, steps, ...(never ? { confirmOnly: true as const } : {}) };
    };
    // the plans he accepted, the last one for each product (0: the contract's own), as his bill reads them (planledger.ts)
    const last = new Map<number, { name: string; config: ManagementPlanConfig | null }>();
    for (const r of await ctx.db.query(`SELECT product_id, name, configuration FROM management_billing_terms WHERE link_id = $1 AND status = 'accepted' AND effective_at <= $2 ORDER BY effective_at, id`, [L.info.id, new Date(now).toISOString()]))
      last.set(num(r.product_id), { name: String(r.name), config: r.configuration ? (json(r.configuration) as ManagementPlanConfig) : null });
    const own = last.get(0)?.config ?? null;
    // (no plan: the contract's price list — per confirmed and per delivered order)
    const listed = (confirms ? prices.perConfirmed : 0) + prices.perDelivered;
    const general = own ?? { ...DEFAULT_MANAGEMENT_PLAN, method: listed > 0 ? ('fixed' as const) : ('none' as const), trigger: 'delivered' as const, rate: listed, monthly: prices.monthly };
    // the products with a plan of their own, together when it is the same one
    const special = L.storeOk ? [...last].filter(([id, x]) => id !== 0 && x.config) : [];
    const apart = new Set(special.map(([id]) => id));
    const plans = [priced(own ? last.get(0)!.name : null, null, general, (ps) => !ps || ps.some((x) => !apart.has(x)))];
    if (special.length) {
      const names = new Map((await t.shop(L.storeSchema).query('SELECT id, name FROM products WHERE id = ANY($1)', [[...apart]])).map((r: any) => [num(r.id), String(r.name)]));
      const same = new Map<string, { name: string; config: ManagementPlanConfig; ids: number[] }>();
      for (const [id, x] of special) {
        const k = JSON.stringify([x.name, x.config]);
        const g = same.get(k) ?? { name: x.name, config: x.config!, ids: [] };
        g.ids.push(id);
        same.set(k, g);
      }
      for (const g of same.values()) plans.push(priced(g.name, g.ids.map((id) => names.get(id) ?? '?'), g.config, (ps) => !ps || ps.some((x) => g.ids.includes(x))));
    }
    sellers.push({ id: store.id, name: store.name, jobs, plans });
  }
  return {
    sellers,
    /** every seller together: what a price being written would leave (Prix vendeurs › a plan's editor) */
    fees: feesFor(null, ORDER_JOBS),
  };
}

export const agencyCaisseProcs = {
  /** Caisse agence, the admin's: each one's pay, the sellers' price, the profit; per person, team, product and seller. */
  'agency.caisse': proc([], CaisseIn, agencyCaisse),
  /** Paie et tarifs › Prix vendeurs, the admin's: what one delivered order leaves, per seller and price step. */
  'agency.orderProfit': proc([], z.object({}), agencyOrderProfit),
};
