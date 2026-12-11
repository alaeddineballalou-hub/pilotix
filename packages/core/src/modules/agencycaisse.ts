// Caisse agence (owner's rules, 7 Dec 2026): « prices is what the seller pays, fees is what the agent is paid, what's
// left is profit », live, split per seller, product, agent or team, with filters.
//   - Prices: each order's part of its seller's bill (agencies.ts › agencyOrderPrices, the same total as Facturation).
//     What no order carries (monthly fixed amount, bonuses) is « Fixe vendeurs ».
//   - Fees: the agents' pay (pay.ts › payRows, the same rows as « Mes gains » and Équipe › Paie). Fixed salaries belong
//     to no order: « Salaires fixes ».
//   - Who sees what (owner's choice 1, 7 Dec 2026): the admin everything; a chef d'équipe his own gains and his team's
//     fees (never a seller's price, never the profit); a plain agent has « Mes gains » (pay.mine), not this page.
import { z } from 'zod';
import { num } from '../db';
import { bad, Ctx, forbidden, proc } from '../rpc';
import { getSetting } from '../settings';
import { agencyOrderPrices, monthNow } from './agencies';
import { payRows, paySpace, termsOf } from './pay';
import { treeOf } from './teamtree';

const Id = z.number().int().positive();
export const CaisseIn = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois invalide (AAAA-MM)'),
  sellerId: Id.optional(),
  /** `${storeId}:${product name}` */
  product: z.string().max(300).optional(),
  agentId: Id.optional(),
  /** a team's id (Équipe › Répartition), or « none » for the agents in no team */
  teamId: z.string().max(100).optional(),
});
type In = z.infer<typeof CaisseIn>;

export interface CaisseLine {
  key: string;
  name: string;
  /** the seller (products) */
  sub?: string | null;
  orders: number;
  price: number;
  fees: number;
  profit: number;
}
const NO_TEAM = 'none';

/** One piece of money tied (or not) to an order: a seller's price part, or an agent's pay row. */
interface Piece {
  side: 'price' | 'fee';
  storeId: number | null;
  orderKey: string | null;
  product: string | null;
  agentId: number | null;
  amount: number;
}

export async function agencyCaisse(ctx: Ctx, i: In) {
  if (!ctx.t || ctx.shop?.kind !== 'agency') throw forbidden('Réservé aux agences de confirmation');
  const admin = ctx.session.isAdmin;
  const me = ctx.session.profile.id;
  if (!admin && !ctx.session.roles.includes('agent_manager')) throw forbidden('Votre caisse est dans « Mes gains »');
  if (i.month > monthNow(ctx.now())) throw bad('Ce mois n’est pas encore commencé');
  paySpace(ctx);
  const now = ctx.now();
  const seller = typeof ctx.seller === 'number' ? ctx.seller : (i.sellerId ?? null);
  const [y, m] = i.month.split('-').map(Number);
  const from = Date.UTC(y, m - 1, 1) - 3_600_000;
  const to = Math.min(Date.UTC(y, m, 1) - 3_600_000, now);

  // the teams: a chef sees his own teams only
  const teams = (await getSetting(ctx.db, 'teams')).map((t) => ({ id: t.id, name: t.name, managerId: t.managerId, agentIds: t.agentIds }));
  const teamOfAgent = new Map<number, string>();
  for (const t of teams) {
    for (const a of t.agentIds) if (!teamOfAgent.has(a)) teamOfAgent.set(a, t.id);
    if (t.managerId && !teamOfAgent.has(t.managerId)) teamOfAgent.set(t.managerId, t.id);
  }
  // a chef: his team and the teams of the chefs under him (team levels, 8 Dec 2026)
  const mine = new Set(treeOf(teams, me));
  const myTeams = teams.filter((t) => t.managerId !== null && mine.has(Number(t.managerId)));
  // a chef: everyone under him, down the tree (team levels, 8 Dec 2026)
  const allowed: Set<number> | null = admin ? null : new Set(treeOf(teams, me));

  // the sellers' prices, order by order (the admin only)
  const prices = admin ? await agencyOrderPrices(ctx.t, ctx.shop.id, i.month, now) : [];
  const stores = new Map<number, string>();
  const idByName = new Map<string, number>();
  const links = await ctx.t.platform.query(`SELECT DISTINCT s.id, s.name FROM platform.agency_links l JOIN platform.shops s ON s.id = l.store_id WHERE l.agency_id = $1 AND l.started_at IS NOT NULL`, [ctx.shop.id]);
  for (const r of links) {
    stores.set(num(r.id), String(r.name));
    if (!idByName.has(String(r.name))) idByName.set(String(r.name), num(r.id));
  }
  // product names of each seller's store
  const productName = new Map<string, string>();
  for (const p of prices) {
    if (!p.schema || !p.parts.length) continue;
    const ids = [...new Set(p.parts.map((x) => x.product))];
    for (const r of await ctx.t.shop(p.schema).query('SELECT id, name FROM products WHERE id = ANY($1)', [ids])) productName.set(`${p.storeId}:${num(r.id)}`, String(r.name));
  }

  const pieces: Piece[] = [];
  let sellerFixed = 0;
  for (const p of prices) {
    if (seller !== null && p.storeId !== seller) continue;
    sellerFixed += p.fixed;
    for (const x of p.parts) pieces.push({ side: 'price', storeId: p.storeId, orderKey: `${p.storeId}:${x.orderId}`, product: productName.get(`${p.storeId}:${x.product}`) ?? '?', agentId: null, amount: x.amount });
  }

  // the agents' pay, row by row (a chef: his team's people only)
  const people = (await ctx.db.query(`SELECT p.id, p.name FROM profiles p WHERE p.agency_id IS NULL AND EXISTS (SELECT 1 FROM pay_plan_terms t WHERE t.profile_id = p.id) ORDER BY p.name`))
    .map((r: any) => ({ id: num(r.id), name: String(r.name) }))
    .filter((p) => !allowed || allowed.has(p.id));
  const names = new Map(people.map((p) => [p.id, p.name]));
  const terms = await termsOf(ctx.db, people.map((p) => p.id));
  const salaries = new Map<number, number>();
  let myGains = 0;
  for (const p of people) {
    for (const r of await payRows(ctx.db, p.id, terms.get(p.id) ?? [], from, to, { now })) {
      if (p.id === me) myGains += r.amount;
      // a monthly line, not an order's: the salary, and a Directeur's share of the month before's profit (agencyprofit.ts)
      // (and the owner's corrections, « Corriger »: never an order's either)
      if (r.kind === 'salary' || r.kind === 'profit' || r.kind === 'adjust') {
        salaries.set(p.id, (salaries.get(p.id) ?? 0) + r.amount);
        continue;
      }
      const sid = r.agent === null ? null : (idByName.get(r.agent) ?? null);
      if (seller !== null && sid !== seller) continue;
      pieces.push({ side: 'fee', storeId: sid, orderKey: sid !== null && r.orderId ? `${sid}:${r.orderId}` : null, product: r.product || null, agentId: p.id, amount: r.amount });
    }
  }

  // the price of an order goes to the agent paid for it (confirmation first, else suivi): per agent, per team
  const agentOfOrder = new Map<string, number>();
  for (const x of pieces) if (x.side === 'fee' && x.orderKey && x.agentId !== null && !agentOfOrder.has(x.orderKey)) agentOfOrder.set(x.orderKey, x.agentId);
  for (const x of pieces) if (x.side === 'price' && x.orderKey) x.agentId = agentOfOrder.get(x.orderKey) ?? null;

  const teamKey = (a: number | null) => (a === null ? NO_TEAM : (teamOfAgent.get(a) ?? NO_TEAM));
  const productKey = (x: Piece) => `${x.storeId ?? 0}:${x.product ?? '?'}`;
  const keep = (x: Piece) =>
    (!i.product || productKey(x) === i.product) && (!i.agentId || x.agentId === i.agentId) && (!i.teamId || teamKey(x.agentId) === i.teamId);
  const shown = pieces.filter(keep);

  const group = (keyOf: (x: Piece) => string, nameOf: (k: string, x: Piece) => { name: string; sub?: string | null }): CaisseLine[] => {
    const m = new Map<string, CaisseLine & { set: Set<string> }>();
    for (const x of shown) {
      const k = keyOf(x);
      let g = m.get(k);
      if (!g) m.set(k, (g = { key: k, ...nameOf(k, x), orders: 0, price: 0, fees: 0, profit: 0, set: new Set() }));
      if (x.side === 'price') g.price += x.amount;
      else g.fees += x.amount;
      if (x.orderKey) g.set.add(x.orderKey);
    }
    return [...m.values()]
      .map(({ set, ...g }) => ({ ...g, orders: set.size, profit: g.price - g.fees, ...(admin ? {} : { price: 0, profit: 0 }) }))
      .sort((a, b) => b.price - a.price || b.fees - a.fees);
  };
  const teamName = (k: string) => (k === NO_TEAM ? 'Sans équipe' : (teams.find((t) => t.id === k)?.name ?? '?'));
  const by = {
    seller: group((x) => String(x.storeId ?? 0), (k) => ({ name: stores.get(Number(k)) ?? '?' })),
    product: group(productKey, (_k, x) => ({ name: x.product ?? '?', sub: x.storeId ? (stores.get(x.storeId) ?? null) : null })),
    agent: group((x) => String(x.agentId ?? 0), (k) => ({ name: Number(k) ? (names.get(Number(k)) ?? '?') : 'Sans agent payé' })),
    team: group((x) => teamKey(x.agentId), (k) => ({ name: teamName(k) })),
  };

  // fixed amounts: shown when no filter splits them away (salaries: per agent / team too)
  const noOrderFilter = !i.product;
  const salaryShown = noOrderFilter && seller === null ? [...salaries.entries()].filter(([a]) => (!i.agentId || a === i.agentId) && (!i.teamId || teamKey(a) === i.teamId)).reduce((n, [, v]) => n + v, 0) : 0;
  const sellerFixedShown = admin && noOrderFilter && !i.agentId && !i.teamId ? sellerFixed : 0;
  const priceOrders = shown.filter((x) => x.side === 'price').reduce((n, x) => n + x.amount, 0);
  const feeOrders = shown.filter((x) => x.side === 'fee').reduce((n, x) => n + x.amount, 0);
  const price = priceOrders + sellerFixedShown;
  const fees = feeOrders + salaryShown;
  return {
    month: i.month,
    current: monthNow(now),
    admin,
    myGains,
    totals: admin ? { price, fees, profit: price - fees, sellerFixed: sellerFixedShown, salaries: salaryShown } : { price: 0, fees, profit: 0, sellerFixed: 0, salaries: salaryShown },
    by,
    // the filter choices (a chef: his own teams and people)
    choices: {
      sellers: [...stores.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
      agents: people.map((p) => ({ id: p.id, name: p.name })),
      teams: (admin ? teams : myTeams).map((t) => ({ id: t.id, name: t.name })),
      products: by.product.map((p) => ({ key: p.key, name: p.name, sub: p.sub ?? null })),
    },
  };
}

export const agencyCaisseProcs = {
  /** Caisse agence: the admin's money (prices − fees = profit) and a chef d'équipe's team fees, per seller, product, agent, team. */
  'agency.caisse': proc(['agent_manager'], CaisseIn, agencyCaisse),
};
