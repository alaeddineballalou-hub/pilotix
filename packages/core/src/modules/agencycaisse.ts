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
//     · a chef d'équipe (owner's choice 1, 7 Dec 2026): his own gains and his team's fees — never a seller's price, never
//       the profit (`chefCaisse`);
//     · a plain agent has « Mes gains » (pay.mine), not this page.
import { z } from 'zod';
import { num } from '../db';
import { bad, Ctx, forbidden, proc } from '../rpc';
import { getSetting } from '../settings';
import { agencyOrderPrices, monthNow } from './agencies';
import { jobOf, jobSetup } from './agencyjobs';
import { PAY_PARTS, payPartOf, payRows, paySpace, termsOf, type PayPart } from './pay';
import { treeOf } from './teamtree';

const Id = z.number().int().positive();
export const CaisseIn = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois invalide (AAAA-MM)'),
  sellerId: Id.optional(),
  /** a chef's view: `${storeId}:${product name}` (the admin's view has its « Produits » tab instead) */
  product: z.string().max(300).optional(),
  /** a chef's view: one of his people (the admin's view has its « Personnes » tab instead) */
  agentId: Id.optional(),
  /** a team's id (Équipe › Répartition), or « none » for the agents in no team */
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

// ---------------------------------------------------------------- a chef d'équipe: his gains and his team's fees

export interface CaisseLine {
  key: string;
  name: string;
  /** the seller (products) */
  sub?: string | null;
  orders: number;
  fees: number;
}

/** One fee of the chef's team: an agent's pay row. */
interface Fee {
  storeId: number | null;
  orderKey: string | null;
  product: string | null;
  agentId: number;
  amount: number;
}

async function chefCaisse(ctx: Ctx, i: In) {
  const me = ctx.session.profile.id;
  const now = ctx.now();
  const seller = typeof ctx.seller === 'number' ? ctx.seller : (i.sellerId ?? null);
  const { from, to } = monthSpan(i.month, now);

  const teams = (await getSetting(ctx.db, 'teams')).map((t) => ({ id: t.id, name: t.name, managerId: t.managerId, agentIds: t.agentIds }));
  const teamOfAgent = new Map<number, string>();
  for (const t of teams) {
    for (const a of t.agentIds) if (!teamOfAgent.has(a)) teamOfAgent.set(a, t.id);
    if (t.managerId && !teamOfAgent.has(t.managerId)) teamOfAgent.set(t.managerId, t.id);
  }
  // his team and the teams of the chefs under him, everyone under him down the tree (team levels, 8 Dec 2026)
  const mine = new Set(treeOf(teams, me));
  const myTeams = teams.filter((t) => t.managerId !== null && mine.has(Number(t.managerId)));
  const { stores, idByName, choices } = await sellersOf(ctx);

  const people = (await ctx.db.query(`SELECT p.id, p.name FROM profiles p WHERE p.agency_id IS NULL AND EXISTS (SELECT 1 FROM pay_plan_terms t WHERE t.profile_id = p.id) ORDER BY p.name`))
    .map((r: any) => ({ id: num(r.id), name: String(r.name) }))
    .filter((p) => mine.has(p.id));
  const names = new Map(people.map((p) => [p.id, p.name]));
  const terms = await termsOf(ctx.db, people.map((p) => p.id));
  const fees: Fee[] = [];
  const salaries = new Map<number, number>();
  let myGains = 0;
  for (const p of people) {
    for (const r of await payRows(ctx.db, p.id, terms.get(p.id) ?? [], from, to, { now })) {
      if (p.id === me) myGains += r.amount;
      // a monthly line, not an order's: the salary, and a Directeur's share of the month before's profit (agencyprofit.ts)
      if (r.kind === 'salary' || r.kind === 'profit') {
        salaries.set(p.id, (salaries.get(p.id) ?? 0) + r.amount);
        continue;
      }
      const sid = r.agent === null ? null : (idByName.get(r.agent) ?? null);
      if (seller !== null && sid !== seller) continue;
      fees.push({ storeId: sid, orderKey: sid !== null && r.orderId ? `${sid}:${r.orderId}` : null, product: r.product || null, agentId: p.id, amount: r.amount });
    }
  }

  const teamKey = (a: number) => teamOfAgent.get(a) ?? NO_TEAM;
  const productKey = (x: Fee) => `${x.storeId ?? 0}:${x.product ?? '?'}`;
  const keep = (x: Fee) => (!i.product || productKey(x) === i.product) && (!i.agentId || x.agentId === i.agentId) && (!i.teamId || teamKey(x.agentId) === i.teamId);
  const shown = fees.filter(keep);

  const group = (keyOf: (x: Fee) => string, nameOf: (k: string, x: Fee) => { name: string; sub?: string | null }): CaisseLine[] => {
    const m = new Map<string, CaisseLine & { set: Set<string> }>();
    for (const x of shown) {
      const k = keyOf(x);
      let g = m.get(k);
      if (!g) m.set(k, (g = { key: k, ...nameOf(k, x), orders: 0, fees: 0, set: new Set() }));
      g.fees += x.amount;
      if (x.orderKey) g.set.add(x.orderKey);
    }
    return [...m.values()].map(({ set, ...g }) => ({ ...g, orders: set.size })).sort((a, b) => b.fees - a.fees);
  };
  const teamName = (k: string) => (k === NO_TEAM ? 'Sans équipe' : (teams.find((t) => t.id === k)?.name ?? '?'));
  const by = {
    seller: group((x) => String(x.storeId ?? 0), (k) => ({ name: stores.get(Number(k)) ?? '?' })),
    product: group(productKey, (_k, x) => ({ name: x.product ?? '?', sub: x.storeId ? (stores.get(x.storeId) ?? null) : null })),
    agent: group((x) => String(x.agentId), (k) => ({ name: names.get(Number(k)) ?? '?' })),
    team: group((x) => teamKey(x.agentId), (k) => ({ name: teamName(k) })),
  };

  // the salaries: shown when no filter splits them away (per agent and team too, never per product or seller)
  const salaryShown = !i.product && seller === null ? [...salaries.entries()].filter(([a]) => (!i.agentId || a === i.agentId) && (!i.teamId || teamKey(a) === i.teamId)).reduce((n, [, v]) => n + v, 0) : 0;
  return {
    view: 'chef' as const,
    month: i.month,
    current: monthNow(now),
    myGains,
    totals: { fees: shown.reduce((n, x) => n + x.amount, 0) + salaryShown, salaries: salaryShown },
    by,
    // the filter choices: his own teams and people
    choices: {
      sellers: choices,
      agents: people.map((p) => ({ id: p.id, name: p.name })),
      teams: myTeams.map((t) => ({ id: t.id, name: t.name })),
      products: by.product.map((p) => ({ key: p.key, name: p.name, sub: p.sub ?? null })),
    },
  };
}

export async function agencyCaisse(ctx: Ctx, i: In) {
  if (!ctx.t || ctx.shop?.kind !== 'agency') throw forbidden('Réservé aux agences de confirmation');
  const profit = await seesProfit(ctx);
  if (!profit && !ctx.session.roles.includes('agent_manager')) throw forbidden('Votre caisse est dans « Mes gains »');
  if (i.month > monthNow(ctx.now())) throw bad('Ce mois n’est pas encore commencé');
  paySpace(ctx);
  return profit ? await agencyProfit(ctx, i) : await chefCaisse(ctx, i);
}

export const agencyCaisseProcs = {
  /** Caisse agence: the admin's and the Directeur's money (each one's pay, the sellers' price, the profit), or a chef
   *  d'équipe's team fees; per person, team, product and seller. */
  'agency.caisse': proc(['agent_manager'], CaisseIn, agencyCaisse),
};
