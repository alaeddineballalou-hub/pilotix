// Marketing › Publicité › Pro, the graph (the owner, 22 Dec 2026: « add KPI used is it hook rate, hold rate, confirmation
// rate, cost lead, cost, final cost… »): every number a day, a product, a campaign or a video can show, each worked out
// here from counts, by the same rule as the products table and its videos. Counts are added first and divided last, so a
// week's rate is right.
import { adsDeliveryRate } from './adsrates';

export interface KpiFacts {
  usd: number;
  dzd: number;
  imp: number;
  clicks: number;
  reach: number;
  vreach: number;
  v3: number;
  /** impressions and 3 s views of the ads whose people are known only: what is divided by `reach` and `vreach` */
  rimp: number;
  rv3: number;
  tp: number;
  pclicks: number;
  lpv: number;
  pn: number;
  n: number;
  dup: number;
  att: number;
  c: number;
  ref: number;
  d: number;
  r: number;
  run: number;
  ret: number;
  avant: number;
}
export const NO_KPI_FACTS = (): KpiFacts => ({ usd: 0, dzd: 0, imp: 0, clicks: 0, reach: 0, vreach: 0, v3: 0, rimp: 0, rv3: 0, tp: 0, pclicks: 0, lpv: 0, pn: 0, n: 0, dup: 0, att: 0, c: 0, ref: 0, d: 0, r: 0, run: 0, ret: 0, avant: 0 });
export function sumKpiFacts(list: Partial<KpiFacts>[]): KpiFacts {
  const f = NO_KPI_FACTS();
  for (const x of list) for (const k of Object.keys(f) as (keyof KpiFacts)[]) f[k] += x[k] ?? 0;
  return f;
}

export const ADS_KPIS = ['spend', 'leads', 'quality', 'cpl', 'hook', 'hold', 'freq', 'ctr', 'cpm', 'lpvRate', 'conv', 'confirmed', 'confRate', 'cpc', 'delivered', 'delRate', 'returns', 'cpd', 'finalRate', 'finalCost', 'net'] as const;
export type AdsKpi = (typeof ADS_KPIS)[number];

export interface KpiRule {
  /** its part of the funnel, as the products table's groups */
  group: 'sponsor' | 'video' | 'conf' | 'del' | 'final';
  /** dollars, dinars, a count, a share (%), a plain ratio */
  unit: 'usd' | 'da' | 'n' | 'pct' | 'x';
  /** more is good (1), bad (-1), or neither (0) */
  up: 1 | -1 | 0;
  /** where it comes from: Meta's counts of the ads, or the shop's orders (with the spend) */
  from: 'meta' | 'orders';
  /** not final while these orders are open: still to call, or on the road */
  waits: 'call' | 'road' | null;
  of: (f: KpiFacts) => number | null;
}
const div = (a: number, b: number) => (b > 0 ? a / b : null);
export const ADS_KPI: Record<AdsKpi, KpiRule> = {
  spend: { group: 'sponsor', unit: 'usd', up: 0, from: 'orders', waits: null, of: (f) => f.usd },
  leads: { group: 'sponsor', unit: 'n', up: 1, from: 'orders', waits: null, of: (f) => f.n },
  quality: { group: 'sponsor', unit: 'pct', up: 1, from: 'orders', waits: null, of: (f) => div(f.n - f.att, f.n + f.dup) },
  cpl: { group: 'sponsor', unit: 'da', up: -1, from: 'orders', waits: null, of: (f) => div(f.dzd, f.n) },
  hook: { group: 'video', unit: 'pct', up: 1, from: 'meta', waits: null, of: (f) => (f.rv3 ? div(f.rv3, f.vreach) : null) },
  hold: { group: 'video', unit: 'pct', up: 1, from: 'meta', waits: null, of: (f) => div(f.tp, f.v3) },
  freq: { group: 'video', unit: 'x', up: -1, from: 'meta', waits: null, of: (f) => div(f.rimp, f.reach) },
  ctr: { group: 'video', unit: 'pct', up: 1, from: 'meta', waits: null, of: (f) => div(f.clicks, f.imp) },
  cpm: { group: 'video', unit: 'usd', up: -1, from: 'meta', waits: null, of: (f) => (f.imp ? (f.usd / f.imp) * 1000 : null) },
  lpvRate: { group: 'video', unit: 'pct', up: 1, from: 'meta', waits: null, of: (f) => div(f.lpv, f.pclicks) },
  conv: { group: 'video', unit: 'pct', up: 1, from: 'meta', waits: null, of: (f) => div(f.pn, f.lpv) },
  confirmed: { group: 'conf', unit: 'n', up: 1, from: 'orders', waits: 'call', of: (f) => f.c },
  confRate: { group: 'conf', unit: 'pct', up: 1, from: 'orders', waits: 'call', of: (f) => div(f.c, f.c + f.ref) },
  cpc: { group: 'conf', unit: 'da', up: -1, from: 'orders', waits: 'call', of: (f) => div(f.dzd, f.c) },
  delivered: { group: 'del', unit: 'n', up: 1, from: 'orders', waits: 'road', of: (f) => f.d },
  delRate: { group: 'del', unit: 'pct', up: 1, from: 'orders', waits: 'road', of: (f) => adsDeliveryRate(f) },
  returns: { group: 'del', unit: 'n', up: -1, from: 'orders', waits: 'road', of: (f) => f.r },
  cpd: { group: 'del', unit: 'da', up: -1, from: 'orders', waits: 'road', of: (f) => div(f.dzd, f.d) },
  finalRate: { group: 'final', unit: 'pct', up: 1, from: 'orders', waits: 'road', of: (f) => div(f.d, f.n) },
  finalCost: { group: 'final', unit: 'da', up: -1, from: 'orders', waits: 'road', of: (f) => div(f.dzd + f.ret, f.d) },
  net: { group: 'final', unit: 'da', up: 1, from: 'orders', waits: 'road', of: (f) => f.avant - f.dzd },
};

/** The part of these orders that can still change a number: over a tenth of them open, it is not final. */
export const OPEN_SHARE = 0.1;
export function kpiOpen(k: AdsKpi, f: KpiFacts): boolean {
  const w = ADS_KPI[k].waits;
  if (!w) return false;
  const toCall = Math.max(0, f.n - f.c - f.ref - f.att);
  const calls = f.n > 0 && toCall / f.n > OPEN_SHARE;
  return w === 'call' ? calls : calls || (f.c > 0 && f.run / f.c > OPEN_SHARE);
}

/**
 * The line not to cross: the owner's own limits (hook 30 %, hold 40 %, quality 90 %, 9 Dec 2026), and for the cost of a
 * delivered order what one delivered order earns before ads: above it, the ads lose money. null: none, or too few
 * delivered to know (5, as the products' advice).
 */
export function kpiLimit(k: AdsKpi, whole: KpiFacts): number | null {
  if (k === 'hook') return 0.3;
  if (k === 'hold') return 0.4;
  if (k === 'quality') return 0.9;
  if (whole.d < 5) return null;
  if (k === 'cpd') return whole.avant > 0 ? whole.avant / whole.d : null;
  if (k === 'finalCost') return whole.avant + whole.ret > 0 ? (whole.avant + whole.ret) / whole.d : null;
  return null;
}
