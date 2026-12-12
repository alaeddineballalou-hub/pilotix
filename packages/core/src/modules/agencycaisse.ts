// Caisse agence (owner's rules, 7 Dec 2026): « prices is what the seller pays, fees is what the agent is paid, what's
// left is profit », live, with filters.
//   - Prices: each order's part of its seller's bill (agencies.ts › agencyOrderPrices, the same total as Facturation).
//     What no order carries (monthly fixed amount, bonuses) is « Fixe vendeurs ».
//   - Fees: the agents' pay (pay.ts › payRows, the same rows as « Mes gains » and Équipe › Paie). Fixed salaries belong
//     to no order: « Salaires fixes ».
//   - Who sees what:
//     · the admin and the agency's Directeur (the owner, 12 Dec 2026, design 1 « Comme la Paie »: « visible only to the
//       admin and directeur »): Paie's table — each person's pay cut by job — plus what the sellers pay for the orders
//       he brought, the profit and the margin; per person, team, product or seller (`agencyProfit`);
//     · a chef d'équipe (the owner, 12 Dec 2026: « next we do same for agent manager he see this view but only his profit
//       how much he made from each person », replacing his 7 Dec choice of his gains and his team's fees): the same
//       table, his own money only — what he earned from each person of his team (« Son équipe »), from his own work, his
//       salary; never a seller's price, the profit or someone else's pay (`chefGains`);
//     · a plain agent has « Mes gains » (pay.mine), not this page.
import { z } from 'zod';
import { num } from '../db';
import { bad, Ctx, forbidden, proc } from '../rpc';
import { getSetting } from '../settings';
import { agencyOrderPrices, monthNow } from './agencies';
import { jobOf, jobSetup } from './agencyjobs';
import { PAY_PARTS, payPartOf, payRows, paySpace, termsOf, type PayPart } from './pay';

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

/** May this person see the agency's prices and profit: its admin, or its Directeur (Équipe › Rôles). */
async function seesProfit(ctx: Ctx): Promise<boolean> {
  if (ctx.session.isAdmin) return true;
  return jobOf(await jobSetup(ctx.db), ctx.session.profile.id, ctx.session.roles) === 'directeur';
}

// ---------------------------------------------------------------- the admin and the Directeur: design 1 « Comme la Paie »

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

// ---------------------------------------------------------------- a chef d'équipe: what he earned, from each person

/**
 * One line of a chef's table: his own money only, in Paie's columns. `kind`: what he earned from one person of his team
 * (« person »: his « Son équipe » on that agent's orders), from his own work and his salary (« me »), from a product or
 * a seller — or what belongs to none of them, so that every tab adds up to his month: a team row whose agent is not
 * known (« unknown »), his salary (« salaries », no product, no seller).
 */
export interface ChefLine extends Record<PayPart, number> {
  key: string;
  kind: 'me' | 'person' | 'unknown' | 'product' | 'seller' | 'salaries';
  name: string;
  /** a person: his team; a product: its seller */
  sub: string | null;
  /** the orders that paid him here, each once (as Paie) */
  orders: number;
  /** the pay of the upsells, inside `total` */
  upsell: number;
  total: number;
}

async function chefGains(ctx: Ctx, i: In) {
  const me = ctx.session.profile.id;
  const now = ctx.now();
  const seller = typeof ctx.seller === 'number' ? ctx.seller : (i.sellerId ?? null);
  const { from, to } = monthSpan(i.month, now);
  // a person's team, as Paie says it: the one he leads, else the one he is in
  const teams = await getSetting(ctx.db, 'teams');
  const teamOf = new Map<number, string>();
  for (const x of teams) if (x.managerId !== null && !teamOf.has(x.managerId)) teamOf.set(x.managerId, x.name);
  for (const x of teams) for (const a of x.agentIds) if (!teamOf.has(a)) teamOf.set(a, x.name);
  const { stores, idByName, choices } = await sellersOf(ctx);
  const names = new Map<number, string>((await ctx.db.query('SELECT id, name FROM profiles WHERE agency_id IS NULL')).map((r: any) => [num(r.id), String(r.name)]));

  // his own pay only, row by row (the same rows as his Paie and « Mes gains »)
  const terms = (await termsOf(ctx.db, [me])).get(me) ?? [];
  const rows = terms.length && to > from ? await payRows(ctx.db, me, terms, from, to, { now }) : [];
  type Bit = { part: PayPart; storeId: number | null; product: string | null; agentId: number | null; order: string | null; amount: number; upsell: number };
  const bits: Bit[] = [];
  for (const r of rows) {
    const part = payPartOf(r);
    // a salary or a Directeur's share: monthly, of no order and no seller
    const monthly = part === 'salaire' || part === 'part';
    const storeId = monthly || !r.store ? null : (idByName.get(r.store) ?? null);
    if (seller !== null && storeId !== seller) continue;
    bits.push({
      part,
      storeId,
      product: monthly ? null : r.product || '?',
      agentId: part === 'equipe' ? (r.agentId ?? null) : null,
      // each store numbers its own orders (as Paie); a delivery taken back is not one more order
      order: r.kind === 'order' && r.orderId !== null ? `${r.store ?? ''}#${r.orderId}` : null,
      amount: r.amount,
      upsell: monthly ? 0 : r.upsell,
    });
  }

  type Head = Pick<ChefLine, 'kind' | 'name' | 'sub'>;
  const blank = (key: string, h: Head): ChefLine => ({ key, ...h, orders: 0, confirmation: 0, equipe: 0, suivi: 0, autres: 0, salaire: 0, part: 0, upsell: 0, total: 0 });
  const FIRST = new Set<ChefLine['kind']>(['me']);
  const LAST = new Set<ChefLine['kind']>(['unknown', 'salaries']);
  const group = (keyOf: (b: Bit) => string, head: (key: string, b: Bit) => Head): ChefLine[] => {
    const m = new Map<string, { g: ChefLine; set: Set<string> }>();
    for (const b of bits) {
      const k = keyOf(b);
      let x = m.get(k);
      if (!x) m.set(k, (x = { g: blank(k, head(k, b)), set: new Set() }));
      x.g[b.part] += b.amount;
      x.g.total += b.amount;
      x.g.upsell += b.upsell;
      if (b.order) x.set.add(b.order);
    }
    const rank = (g: ChefLine) => (FIRST.has(g.kind) ? 0 : LAST.has(g.kind) ? 2 : 1);
    return [...m.values()]
      .map(({ g, set }) => ({ ...g, orders: set.size }))
      .filter((g) => g.orders > 0 || PAY_PARTS.some((k) => g[k] !== 0))
      .sort((a, b) => rank(a) - rank(b) || b.total - a.total || a.name.localeCompare(b.name));
  };
  const other = (k: string): Head => ({ kind: k as ChefLine['kind'], name: '', sub: null });

  const total = blank('all', { kind: 'me', name: '', sub: null });
  const all = new Set<string>();
  for (const b of bits) {
    total[b.part] += b.amount;
    total.total += b.amount;
    total.upsell += b.upsell;
    if (b.order) all.add(b.order);
  }
  total.orders = all.size;

  return {
    view: 'chef' as const,
    month: i.month,
    current: monthNow(now),
    sellerLocked: typeof ctx.seller === 'number',
    totals: total,
    people: group(
      (b) => (b.part !== 'equipe' ? 'me' : b.agentId !== null ? `p${b.agentId}` : 'unknown'),
      (k, b) =>
        k === 'me'
          ? { kind: 'me', name: names.get(me) ?? ctx.session.profile.name, sub: null }
          : b.agentId !== null
            ? { kind: 'person', name: names.get(b.agentId) ?? '?', sub: teamOf.get(b.agentId) ?? null }
            : other('unknown'),
    ),
    products: group(
      (b) => (b.product !== null ? `${b.storeId ?? 0}:${b.product}` : 'salaries'),
      (k, b) => (b.product !== null ? { kind: 'product', name: b.product, sub: b.storeId !== null ? (stores.get(b.storeId) ?? null) : null } : other(k)),
    ),
    sellers: group(
      (b) => (b.product === null ? 'salaries' : b.storeId !== null ? `s${b.storeId}` : 's0'),
      (k, b) => (k === 'salaries' ? other(k) : { kind: 'seller', name: b.storeId !== null ? (stores.get(b.storeId) ?? '?') : '?', sub: null }),
    ),
    choices: { sellers: choices },
  };
}

export async function agencyCaisse(ctx: Ctx, i: In) {
  if (!ctx.t || ctx.shop?.kind !== 'agency') throw forbidden('Réservé aux agences de confirmation');
  const profit = await seesProfit(ctx);
  if (!profit && !ctx.session.roles.includes('agent_manager')) throw forbidden('Votre caisse est dans « Mes gains »');
  if (i.month > monthNow(ctx.now())) throw bad('Ce mois n’est pas encore commencé');
  paySpace(ctx);
  return profit ? await agencyProfit(ctx, i) : await chefGains(ctx, i);
}

export const agencyCaisseProcs = {
  /** Caisse agence: the admin's and the Directeur's money (each one's pay, the sellers' price, the profit), or what a
   *  chef d'équipe earned, from each person of his team; per person, team, product and seller. */
  'agency.caisse': proc(['agent_manager'], CaisseIn, agencyCaisse),
};
