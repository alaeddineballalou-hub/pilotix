/** Payment rules, snapshotted when assigned to an agent or accepted by a seller. */
export type ManagementPlanKind = 'billing' | 'agent';
export type ManagementFeeMethod = 'none' | 'fixed' | 'percent' | 'tier';
export type ManagementUpsellMethod = 'double' | 'qty' | 'fixed' | 'percent';
/** The job a plan pays: confirming orders, following parcels, leading a team (its delivered orders), preparing parcels;
 *  in a marketing agency, running ads (the Agent sponsor). */
export type AgentPlanTask = 'confirmation' | 'suivi' | 'superviseur' | 'depot' | 'directeur' | 'client_manager' | 'sav' | 'reclamation' | 'sponsor';
/**
 * A marketing agency's plan (a marketer's space; the owner, 17 Dec 2026, choice 5: « you choose per person »): any mix
 * of the monthly salary (`monthly`), an amount per ad set judged « réussi » (`perSuccess`), a % of the net profit
 * (`profitRate`: the month's total, a loss carried to the next months, his choice 2) and a bonus once a month after N
 * réussis (`successBonus`). It pays no order: `method` 'none', paid at « delivered », no upsell, no order bonus.
 */
export interface MarketingSuccessBonus {
  /** réussis in the calendar month needed */
  after: number;
  /** DA, once that month */
  amount: number;
}
export interface EditablePriceBracket {from:number;to:number|null;amount:number}
export interface ManagementPlanConfig {
  /** Agent Pay only. Plans created before task selection belong to confirmation. */
  agentTask?: AgentPlanTask;
  method: ManagementFeeMethod;
  /** the event that pays: a dépôt plan pays each order the first time it is prepared */
  trigger: 'confirmed' | 'delivered' | 'prepared';
  rate: number;
  tiers: [number, number, number];
  /** Upper bounds of the first two price brackets (defaults preserve existing plans). */
  thresholds?: [number, number];
  /** Variable-length editable ranges; legacy plans use tiers+thresholds. */
  ranges?: EditablePriceBracket[];
  monthly: number;
  /**
   * An agency Directeur only (the owner, 9 Dec 2026: « salaire + 30 % from net profit after all charge »): this % of the
   * agency's net profit of each month (money received from the sellers − the team's pay and bonuses − the month's
   * charges), a loss carried to the next months; with a monthly salary, never per order. 0 / absent = none.
   */
  profitRate?: number;
  /**
   * A marketing agency's plan only (MarketingSuccessBonus): DA for each ad set of his judged « réussi » — his own (Agent
   * sponsor), his team's (Superviseur), the agency's at his seller (Client manager), all the agency's (Directeur). In a
   * marketing plan `profitRate` is the % of those ad sets' net profit (a Directeur's: the agency's, as above).
   */
  perSuccess?: number;
  /** A marketing agency's plan only: + amount once in a calendar month, when it reaches `after` ad sets réussis. */
  successBonus?: MarketingSuccessBonus | null;
  bonus: { enabled: boolean; threshold: number; amount: number };
  upsell: { enabled: boolean; method: ManagementUpsellMethod; rate: number; trigger: 'confirmed' | 'delivered'; ruleVersion?: 2 };
}
export const DEFAULT_MANAGEMENT_PLAN: ManagementPlanConfig = {
  method: 'fixed', trigger: 'confirmed', rate: 0, tiers: [0,0,0], thresholds: [10000,20000], monthly: 0,
  bonus: { enabled: false, threshold: 100, amount: 0 },
  upsell: { enabled: false, method: 'double', rate: 0, trigger: 'delivered', ruleVersion: 2 },
};
export interface ManagementSimulation {
  productPrice: number;
  operations: number;
  upsells: number;
  incrementalValue: number;
  /** The quantity on the first accepted order and the actual delivered line quantity. */
  originalQty?: number;
  deliveredQty?: number;
}
/**
 * Input limits of payment plans and bonuses, checked by the server (`management.planSave`, `management.bonus*`) and
 * repeated as hints and checks by the web plan editors. One place: change a limit here only.
 */
export const PLAN_LIMITS = {
  /** any amount in DA: rate, monthly, tier, bonus, upsell */
  amountMax: 10_000_000,
  /** a percent rate (main or upsell) */
  percentMax: 100,
  /** plan or bonus name length */
  nameMax: 100,
  /** price brackets of a tier plan */
  rangesMax: 100,
  /** orders needed for a bonus */
  bonusThresholdMax: 1_000_000,
} as const;
export const agentPlanTask = (p: ManagementPlanConfig): AgentPlanTask => p.agentTask ?? 'confirmation';
/** Does this plan use a marketing agency's pieces (per réussi, the bonus after N réussis)? */
export const isMarketingPlan = (p: ManagementPlanConfig) => (p.perSuccess ?? 0) > 0 || !!p.successBonus || p.agentTask === 'sponsor';
/**
 * A marketing agency's plan as the person earns it in one month (the plan editor's example, « Mes gains »): `wins` ad sets
 * réussis, `profit` the net profit its % applies to (already above any loss carried), the salary.
 */
export function marketingPlanMonth(p: ManagementPlanConfig, s: { wins: number; profit: number }) {
  const salary = Math.round(p.monthly || 0);
  const wins = Math.round((p.perSuccess ?? 0) * Math.max(0, Math.floor(s.wins)));
  const bonus = p.successBonus && p.successBonus.after > 0 && s.wins >= p.successBonus.after ? Math.round(p.successBonus.amount) : 0;
  const share = Math.round((Math.max(0, s.profit) * (p.profitRate ?? 0)) / 100);
  return { salary, wins, bonus, share, total: salary + wins + bonus + share };
}
export function planPriceBrackets(p: ManagementPlanConfig): EditablePriceBracket[] {
  if(p.ranges) return p.ranges;
  const [a,b]=p.thresholds??[10000,20000];
  return [{from:0,to:a-1,amount:p.tiers[0]},{from:a,to:b-1,amount:p.tiers[1]},{from:b,to:null,amount:p.tiers[2]}];
}
export function validatePriceBrackets(ranges: EditablePriceBracket[]): string|null {
  if(!ranges.length || ranges.length>PLAN_LIMITS.rangesMax) return 'Entre 1 et 100 tranches nécessaires';
  for(let i=0;i<ranges.length;i++){
    const r=ranges[i];
    if(!Number.isSafeInteger(r.from)||r.from<0||!Number.isFinite(r.amount)||r.amount<0||r.amount>PLAN_LIMITS.amountMax||
      (r.to!==null&&(!Number.isSafeInteger(r.to)||r.to<r.from)))return 'Tranche invalide';
    if(i===0&&r.from!==0)return 'La première tranche commence à 0';
    if(i>0){const prev=ranges[i-1];if(prev.to===null)return 'Une tranche sans limite doit être la dernière';
      if(r.from!==prev.to+1)return r.from<=prev.to?'Tranches chevauchantes':'Intervalle non couvert';}
    if(i===ranges.length-1&&r.to!==null)return 'La dernière tranche doit être sans limite';
  }
  return null;
}
/** The plan's amount for one order at this product price (rounded to the dinar), and the step (price bracket) it falls
 *  in. The one formula of the main commission: Paie (core/modules/pay.ts) and the plan simulator both read it (C-08). */
export function planFee(p: ManagementPlanConfig, price: number): { fee: number; step: number | null } {
  if (p.method === 'fixed') return { fee: Math.round(p.rate), step: null };
  if (p.method === 'percent') return { fee: Math.round((price * p.rate) / 100), step: null };
  if (p.method === 'tier') {
    const b = planPriceBrackets(p);
    const i = b.findIndex((r) => price >= r.from && (r.to === null || price <= r.to));
    return { fee: i >= 0 ? Math.round(b[i].amount) : 0, step: i >= 0 ? i : null };
  }
  return { fee: 0, step: null };
}

/** The least and the most of an amount: two people on two plans, or a % that moves with the price inside one step. */
export interface PlanSpan {
  min: number;
  max: number;
}
/** One price step of the product, and what one delivered order in it leaves a confirmation agency. */
export interface OrderProfitStep {
  /** the product's price without delivery, both ends in it (`to` null: no limit) */
  from: number;
  to: number | null;
  /** what the seller pays */
  price: PlanSpan;
  /** what each job is paid, in the order of `jobs` */
  fees: PlanSpan[];
  /** the price − every fee */
  profit: PlanSpan;
  /** the last step with a % plan in it: the amounts are the ones at `from` only, they go on moving above it */
  atFrom?: true;
}
/** The price marks shown when a plan is a % of the price (it has no step of its own). */
const PERCENT_MARKS = [5001, 10001, 20001];
/**
 * What one delivered order leaves a confirmation agency, price step by price step (the owner's « Plan de paie » sheet, its
 * LEFT column; 18 Dec 2026: « in agency account in pai and tarif we should see the profit »): what the seller pays (his
 * plan, `price`) − what each job is paid on it (`jobs`: for each job, the plans its people are on; two agents on two
 * plans give the least and the most). Both by `planFee`, the one formula of the bill and of the pay. Left out, being on
 * no single order: upsells, monthly amounts and salaries, bonuses.
 */
export function orderProfitSteps(price: ManagementPlanConfig, jobs: readonly (readonly ManagementPlanConfig[])[]): OrderProfitStep[] {
  const plans = [price, ...jobs.flat()];
  const starts = new Set([0]);
  for (const p of plans) {
    if (p.method === 'tier') for (const b of planPriceBrackets(p)) starts.add(b.from);
    if (p.method === 'percent') for (const m of PERCENT_MARKS) starts.add(m);
  }
  const froms = [...starts].sort((a, b) => a - b);
  const moves = plans.some((p) => p.method === 'percent' && p.rate > 0);
  const span = (xs: number[]): PlanSpan => ({ min: Math.min(...xs), max: Math.max(...xs) });
  const out: OrderProfitStep[] = [];
  froms.forEach((from, i) => {
    const to = i + 1 < froms.length ? froms[i + 1] - 1 : null;
    // both ends of the step: a % is not the same at each (the last step has no end: from its start)
    const at = to === null || to === from ? [from] : [from, to];
    // (nobody on a plan for a job: nothing is paid for it)
    const fees = at.map((x) => jobs.map((list) => (list.length ? span(list.map((p) => planFee(p, x).fee)) : { min: 0, max: 0 })));
    const prices = at.map((x) => planFee(price, x).fee);
    const step: OrderProfitStep = {
      from,
      to,
      price: span(prices),
      fees: jobs.map((_, j) => span(fees.flatMap((f) => [f[j].min, f[j].max]))),
      profit: span(prices.flatMap((v, k) => [v - fees[k].reduce((n, f) => n + f.max, 0), v - fees[k].reduce((n, f) => n + f.min, 0)])),
      ...(to === null && moves ? { atFrom: true as const } : {}),
    };
    // two steps in a row with the same amounts are one
    const last = out[out.length - 1];
    const amounts = (x: OrderProfitStep) => JSON.stringify([x.price, x.fees, x.profit]);
    if (last && !step.atFrom && amounts(last) === amounts(step)) last.to = to;
    else out.push(step);
  });
  return out;
}

export function simulateManagementPlan(p: ManagementPlanConfig, s: ManagementSimulation) {
  // A suivi plan cannot earn upsell, including old or forged configuration copies.
  if (p.agentTask === 'suivi') {
    if (p.trigger !== 'delivered') throw new Error('Un plan de suivi est rémunéré à la livraison');
    p = { ...p, upsell: { ...p.upsell, enabled: false, rate: 0 } };
  }
  // a dépôt plan pays each prepared order and never an upsell; a team leader is paid when his team's orders are delivered
  if (p.agentTask === 'depot') {
    if (p.trigger !== 'prepared') throw new Error('Un plan de dépôt est rémunéré à la préparation');
    p = { ...p, upsell: { ...p.upsell, enabled: false, rate: 0 } };
  }
  // an agency's Directeur, Client manager, SAV and réclamation agents: paid when the orders are delivered, never an upsell
  // (a marketing agency's Agent sponsor: no order at all, the same rule keeps his plan out of the order pieces)
  if (p.agentTask === 'directeur' || p.agentTask === 'client_manager' || p.agentTask === 'sav' || p.agentTask === 'reclamation' || p.agentTask === 'sponsor') {
    if (p.trigger !== 'delivered') throw new Error('Ce plan est rémunéré à la livraison');
    p = { ...p, upsell: { ...p.upsell, enabled: false, rate: 0 } };
  }
  if (p.agentTask === 'superviseur' && p.trigger !== 'delivered') throw new Error('Un plan de superviseur est rémunéré à la livraison des commandes de son équipe');
  if (p.agentTask !== 'depot' && p.trigger === 'prepared') throw new Error('Seul un plan de dépôt est rémunéré à la préparation');
  const nonnegative = (v: number) => Number.isFinite(v) && v >= 0;
  if (![s.productPrice,s.operations,s.upsells,s.incrementalValue,p.monthly,p.rate,...p.tiers,p.bonus.threshold,p.bonus.amount,p.upsell.rate,...(s.originalQty===undefined?[]:[s.originalQty]),...(s.deliveredQty===undefined?[]:[s.deliveredQty])].every(nonnegative)) throw new Error('Valeur invalide');
  if (!Number.isInteger(s.operations) || !Number.isInteger(s.upsells) || (s.originalQty!==undefined&&!Number.isInteger(s.originalQty)) || (s.deliveredQty!==undefined&&!Number.isInteger(s.deliveredQty))) throw new Error('Quantité invalide');
  if ((p.method === 'percent' && p.rate > 100) || (p.upsell.method === 'percent' && p.upsell.rate > 100)) throw new Error('Pourcentage invalide');
  const bounds = p.thresholds ?? [10000,20000];
  if (!p.ranges && (bounds.length !== 2 || !bounds.every(nonnegative) || bounds[0] <= 0 || bounds[1] <= bounds[0])) throw new Error('Tranches invalides : les seuils doivent être croissants');
  const brackets=planPriceBrackets(p);
  if(p.method==='tier'){const err=validatePriceBrackets(brackets);if(err)throw new Error(err);}
  const fee = p.method === 'fixed' ? p.rate : p.method === 'percent' ? s.productPrice*p.rate/100 : p.method === 'tier' ? (brackets.find(r=>s.productPrice>=r.from&&(r.to===null||s.productPrice<=r.to))?.amount??0) : 0;
  if (p.upsell.enabled && ['double','qty'].includes(p.upsell.method) && (p.method === 'none' || (!p.upsell.ruleVersion && p.trigger !== 'confirmed'))) throw new Error('Double confirmation ou QTY nécessite une commission principale');
  if (p.upsell.ruleVersion===2 && p.upsell.enabled && p.upsell.trigger!=='delivered') throw new Error('Upsell toujours à la livraison');
  const increase=(s.deliveredQty??0)-(s.originalQty??0);
  const eligible=p.upsell.ruleVersion===2 ? increase>0 : true;
  // New rules use the product UNIT price, never extended line or order totals.
  // QTY is the number of extra units; Double is capped at one extra base commission.
  const upsellFee = !p.upsell.enabled || !eligible ? 0 : p.upsell.method==='double' ? fee :
    p.upsell.method==='qty' ? fee*Math.max(0,increase) :
    p.upsell.method==='fixed' ? p.upsell.rate :
    p.upsell.ruleVersion===2 ? s.productPrice*p.upsell.rate/100 : s.incrementalValue*p.upsell.rate/100;
  const main = planFee(p, s.productPrice).fee*s.operations;
  const bonus = p.bonus.enabled && s.operations >= p.bonus.threshold ? p.bonus.amount : 0;
  const upsell = Math.round(upsellFee)*s.upsells;
  return { monthly:p.monthly, main, bonus, upsell, total:Math.round(p.monthly+main+bonus+upsell) };
}
