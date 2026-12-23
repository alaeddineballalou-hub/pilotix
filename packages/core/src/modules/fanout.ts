// Answers of several shops put together: a partner's « Tous les vendeurs » (agencywork.ts) and a seller's « Toutes les
// boutiques » (boutiquework.ts). Each shop answers as the person's own account there; counts add up, lists are merged
// in their order and the page asked is cut, the next order to call is taken from the shop whose customer waits the most.
import { z } from 'zod';
import { type CallHours, LEVEL_RANK, type Order } from '@pilotix/shared';
import { num } from '../db';
import { bad, Ctx } from '../rpc';
import { CF_KINDS, type CfSet, DEFAULT_SORT } from './confirmation';
import { byCallFirst, byTurn, EC_FIRST, turnOf } from './encours';
import { peekNext } from './orders';
import { addNums as addSuiviNums } from './suiviTabStats';

/** Runs one action in a shop's ctx (index.ts: the registry, the gates). */
export type Runner = (ctx: Ctx, name: string, input: unknown) => Promise<unknown>;

/** The shop an answer came from: each row of a merged list says it (`seller`). */
export interface Source {
  id: number;
  name: string;
}
export type Part = { seller: Source; out: any };

/** One shop to ask: where its answer comes from, its ctx (made when asked), and its own input (default: the one asked). */
export interface Target {
  source: Source;
  ctx: () => Promise<Ctx>;
  input?: unknown;
}

/**
 * The shops a list over several of them keeps, and what is each shop's own (a product, a company, a livreur: each shop
 * has its own ids) — a seller's « Toutes les boutiques » and a partner's « Tous les vendeurs » alike.
 */
export const FanScope = z.object({
  /** these shops only */
  shops: z.array(z.number().int().positive()).max(100).optional(),
  /** each shop's own values (its person, product, company…); null: it has none, left out */
  byShop: z.record(z.string().regex(/^\d{1,10}$/), z.record(z.string(), z.unknown()).nullable()).optional(),
});

/** Numbers add up, objects key by key (counts of every shop). */
export function sumDeep(vals: any[]): any {
  const first = vals.find((v) => v !== undefined && v !== null);
  if (typeof first === 'number') return vals.reduce((s, v) => s + (typeof v === 'number' ? v : 0), 0);
  if (first && typeof first === 'object' && !Array.isArray(first)) {
    const keys = [...new Set(vals.flatMap((v) => (v && typeof v === 'object' ? Object.keys(v) : [])))];
    return Object.fromEntries(keys.map((k) => [k, sumDeep(vals.map((v) => v?.[k]))]));
  }
  return first ?? null;
}

export type Key = (r: any) => number | string | null;
/** Merges the rows of every shop in one order (nulls last), then cuts the page asked. */
type SellerRow = Order & { seller: Part['seller'] };

export function mergeRows(parts: Part[], key: Key, dir: 'asc' | 'desc', page: number, pageSize: number, add: (r: any, p: Part) => any = (r) => r, tie?: (a: SellerRow, b: SellerRow) => number) {
  const rows = parts.flatMap((p) => (p.out?.rows ?? []).map((r: any) => ({ ...add(r, p), seller: { id: p.seller.id, name: p.seller.name } })));
  const s = dir === 'desc' ? -1 : 1;
  rows.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x === y) return tie?.(a, b) ?? (String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.id - b.id);
    if (x === null) return 1;
    if (y === null) return -1;
    return (typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number)) * s;
  });
  const total = parts.reduce((n, p) => n + num(p.out?.total), 0);
  return { rows: rows.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize };
}

/** « Non affectées / Affectées » over every shop (null when no shop counted them: the switch is not shown) */
function sumAssign(parts: Part[]): { free: number; given: number } | null {
  const got = parts.map((p) => p.out?.assign).filter((a): a is { free: unknown; given: unknown } => !!a);
  return got.length ? { free: got.reduce((n, a) => n + num(a.free), 0), given: got.reduce((n, a) => n + num(a.given), 0) } : null;
}

/**
 * The counters over Nouvelles and En cours (En retard · À appeler vite · À temps…) over every shop: each shop counts its
 * own list, they add up (null when no shop counted them). Before 27 Nov 2026 the merged lists had none: « Tous les
 * vendeurs » (an agency) and « Toutes les boutiques » showed no counters at all.
 */
function sumBuckets(parts: Part[]): Record<string, number> | null {
  const got = parts.map((p) => p.out?.buckets).filter((b): b is Record<string, unknown> => !!b && typeof b === 'object');
  if (!got.length) return null;
  const out: Record<string, number> = {};
  for (const b of got) for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + num(v);
  return out;
}

/** The reasons of several shops in one top list (topReasons, orders.ts: the 6 most given, the others added up). */
function mergeReasons(list: any[]): { top: { reason: string; n: number }[]; others: number; none: number } {
  const m = new Map<string, number>();
  let others = 0;
  let none = 0;
  for (const r of list) {
    if (!r) continue;
    for (const x of r.top ?? []) m.set(String(x.reason), (m.get(String(x.reason)) ?? 0) + num(x.n));
    others += num(r.others);
    none += num(r.none);
  }
  const all = [...m.entries()].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n);
  return { top: all.slice(0, 6), others: others + all.slice(6).reduce((s, x) => s + x.n, 0), none };
}

/** Why the orders were lost at the confirmation (orders.ts › lostKinds) over several shops: each type and reason adds up. */
function mergeKinds(list: any[]): { type: string; n: number; reasons: { reason: string; n: number }[] }[] {
  const K = new Map<string, { n: number; reasons: Map<string, number> }>();
  for (const kinds of list)
    for (const k of Array.isArray(kinds) ? kinds : []) {
      const x = K.get(String(k.type)) ?? { n: 0, reasons: new Map<string, number>() };
      x.n += num(k.n);
      for (const r of k.reasons ?? []) x.reasons.set(String(r.reason), (x.reasons.get(String(r.reason)) ?? 0) + num(r.n));
      K.set(String(k.type), x);
    }
  return [...K.entries()].map(([type, x]) => ({
    type,
    n: x.n,
    reasons: [...x.reasons.entries()].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason)),
  }));
}

/**
 * Terminé › Annulé's report over every shop (an agency's « Tous les vendeurs », a seller's « Toutes les boutiques »):
 * the numbers and the reasons add up, the rates are made again from the totals. The tables by agent and by company stay
 * one shop's (their ids are each shop's own): pick one shop to see them. The money comes only when every shop sent it
 * (the Super admin view).
 */
export const CANCEL_REPORT_FAN: Fan = {
  merge: (parts) => {
    const outs = parts.map((p) => p.out).filter(Boolean);
    const C = outs.map((o) => o.conf ?? {});
    const R = outs.map((o) => o.returns ?? {});
    const add = (list: any[], k: string) => list.reduce((s, x) => s + num(x?.[k]), 0);
    const rate = (bad: number, good: number) => (bad + good > 0 ? bad / (bad + good) : null);
    const money = R.length > 0 && R.every((r) => r.fees !== null && r.fees !== undefined);
    const confN = add(C, 'n');
    const confirmed = add(C, 'confirmed');
    const backN = add(R, 'n');
    const delivered = add(R, 'delivered');
    const done = add(R, 'done');
    const SW = outs.map((o) => o.swapped ?? {});
    return {
      swapped: { n: add(SW, 'n'), fees: SW.length > 0 && SW.every((x) => x.fees !== null && x.fees !== undefined) ? add(SW, 'fees') : null },
      conf: { n: confN, amount: add(C, 'amount'), confirmed, rate: rate(confN, confirmed), byStatus: sumDeep(C.map((c) => c.byStatus)) ?? {}, reasons: mergeReasons(C.map((c) => c.reasons)), kinds: mergeKinds(C.map((c) => c.kinds)), agents: [] },
      returns: {
        n: backN,
        returning: add(R, 'returning'),
        returned: add(R, 'returned'),
        amount: add(R, 'amount'),
        fees: money ? add(R, 'fees') : null,
        swaps: add(R, 'swaps'),
        swapFees: money ? add(R, 'swapFees') : null,
        delivered,
        done,
        rate: done > 0 ? backN / done : null,
        reasons: mergeReasons(R.map((r) => r.reasons)),
        companies: [],
      },
    };
  },
};

/**
 * The red « Appels en retard » banner over every seller (an agency's agent, « Tous les vendeurs »): the numbers add up,
 * and the next customer to call is chosen the way each shop chooses its own (encours.ts › NextCall).
 */
export const BANNER_FAN: Fan = {
  merge: (parts) => {
    const outs = parts.map((p) => p.out).filter(Boolean);
    const add = (k: string) => outs.reduce((n, o) => n + num(o[k]), 0);
    const now = Date.now();
    const next = parts
      .flatMap((p) => (p.out?.next?.deadline ? [{ ...p.out.next, seller: { id: p.seller.id, name: p.seller.name } }] : []))
      .map((x) => ({ ...x, turn: x.turn ?? turnOf(x.deadline, false, now), t: Number(x.deadline.t), since: x.since ?? 0 }))
      .sort(byTurn)[0];
    return {
      late: add('late'),
      old: add('old'),
      oldHours: outs.find((o) => num(o.old) > 0)?.oldHours ?? outs[0]?.oldHours ?? 0,
      now: add('now'),
      fresh: add('fresh'),
      night: add('night'),
      firstLate: add('firstLate'),
      slot: outs.find((o) => o.slot)?.slot ?? null,
      nightFrom: outs[0]?.nightFrom ?? 9,
      next: next ?? null,
    };
  },
};

const lastCallKey: Key = (r) => r.lastRecordedCallAt ?? null;
const lastCallTie = (a: SellerRow, b: SellerRow) => b.id - a.id || a.seller.id - b.seller.id;

const CONF_KEY: Record<string, Key> = {
  last_recorded_call_at: lastCallKey,
  // (`rank`: the same clock, with the En cours orders over the shop's hours before every other: confirmation.ts › queueList)
  deadline: (r) => {
    if (typeof r.rank === 'number') return r.rank;
    const d = r.deadline;
    return d ? (d.m === 'start' ? d.e ?? d.t : d.t) : null;
  },
  created_at: (r) => r.createdAt ?? null,
  confirmed_at: (r) => r.confirmedAt ?? null,
  next_call_at: (r) => r.nextCallAt ?? null,
  total: (r) => r.total ?? null,
  score: (r: Order) => LEVEL_RANK[r.clientScore?.level ?? 'new'] * 1000 + (r.clientScore?.score ?? 60),
  customer_name: (r) => (r.customerName ? String(r.customerName).toLowerCase() : null),
};
const SUIVI_SORT: Record<string, { key: Key; dir: 'asc' | 'desc' }> = {
  enlivraison: { key: (r) => r.shippedAt ?? null, dir: 'asc' },
  bloques: { key: (r) => r.shippedAt ?? null, dir: 'asc' },
  alertes: { key: (r) => r.updatedAt ?? null, dir: 'asc' },
  alertes_new: { key: (r) => r.updatedAt ?? null, dir: 'asc' },
  alertes_encours: { key: (r) => r.updatedAt ?? null, dir: 'asc' },
  // « Commandes sauvées »: the last delivered first
  traites: { key: (r) => r.deliveredAt ?? null, dir: 'desc' },
  resolus: { key: (r) => r.deliveredAt ?? null, dir: 'desc' },
  livres: { key: (r) => r.deliveredAt ?? null, dir: 'desc' },
  annules: { key: (r) => r.updatedAt ?? null, dir: 'desc' },
  swap: { key: (r) => r.updatedAt ?? null, dir: 'desc' },
  swapped: { key: (r) => r.updatedAt ?? null, dir: 'desc' },
};
/** Commandes: the columns the list sorts on. */
const ORDER_KEY: Record<string, Key> = {
  last_recorded_call_at: lastCallKey,
  created_at: (r) => r.createdAt ?? null,
  confirmed_at: (r) => r.confirmedAt ?? null,
  next_call_at: (r) => r.nextCallAt ?? null,
  updated_at: (r) => r.updatedAt ?? null,
  shipped_at: (r) => r.shippedAt ?? null,
  delivered_at: (r) => r.deliveredAt ?? null,
  total: (r) => r.total ?? null,
  wilaya_id: (r) => r.wilayaId ?? null,
  customer_name: (r) => (r.customerName ? String(r.customerName).toLowerCase() : null),
  ref: (r) => (r.ref ? String(r.ref) : null),
  conf_status: (r) => r.confStatus ?? null,
  follow_status: (r) => r.followStatus ?? null,
};

export interface Fan {
  /** what each shop is asked (a list: its first rows, up to the page asked) */
  input?: (i: any) => any;
  /** Read enough pages from each shop for the requested merged page, even beyond its own page limit. */
  paged?: { defaultSize: number; max: number };
  merge: (parts: Part[], i: any) => any;
}
export const sum: Fan = { merge: (parts) => sumDeep(parts.map((p) => p.out)) };

/** A marketer's ad sets in every seller's store, in one list (the most spent first), each with its seller. */
const mkAll: Fan = {
  merge: (parts) => {
    const rows = parts.flatMap((p) => (p.out?.rows ?? []).map((r: any) => ({ ...r, seller: { id: p.seller.id, name: p.seller.name } })));
    rows.sort((a, b) => (b.sp ?? 0) - (a.sp ?? 0));
    const first = parts[0]?.out ?? {};
    return {
      ...first,
      owner: false,
      admin: false,
      from: parts.map((p) => p.out?.from).filter(Boolean).sort()[0] ?? first.from,
      to: parts.map((p) => p.out?.to).filter(Boolean).sort().pop() ?? first.to,
      fxMissing: [...new Set(parts.flatMap((p) => p.out?.fxMissing ?? []))].sort(),
      marketers: parts.flatMap((p) => p.out?.marketers ?? []).filter((m: any, i: number, a: any[]) => a.findIndex((x) => x.id === m.id && x.name === m.name) === i),
      rows,
      // each seller's own rules (they judge the ad sets « réussi »)
      sellers: parts.map((p) => ({ id: p.seller.id, name: p.seller.name, rules: p.out?.rules ?? null })),
    };
  },
};

/** Commandes over several shops, in the order asked. */
export const ORDERS_FAN: Fan = {
  paged: { defaultSize: 50, max: 3000 },
  input: (i) => ({ ...i, page: 1, pageSize: Math.min(3000, (i?.page ?? 1) * (i?.pageSize ?? 50)) }),
  merge: (parts, i) => {
    const out = mergeRows(parts, ORDER_KEY[i?.sort ?? 'created_at'] ?? ORDER_KEY.created_at, i?.dir ?? 'desc', i?.page ?? 1, i?.pageSize ?? 50, undefined, i?.sort === 'last_recorded_call_at' ? lastCallTie : undefined);
    // Terminé's whole number (`totalAll`: the old finished orders too, not only the 30 days the list shows; left out
    // until 27 Nov 2026): a shop that does not count it (the seller sees every order) gives its own total
    const whole = parts.some((p) => p.out?.totalAll !== undefined);
    return whole ? { ...out, totalAll: parts.reduce((n, p) => n + num(p.out?.totalAll ?? p.out?.total), 0) } : out;
  },
};

/**
 * Each company's logo name, for its small badge (delivery.icons): every shop's companies together. Two shops' ids are
 * not the same company when their logos differ: that id is left out (its badge shows its letters, never a wrong icon).
 */
export const ICONS_FAN: Fan = {
  merge: (parts) => {
    const seen = new Map<number, string | null>();
    const clash = new Set<number>();
    const kinds: Record<string, string> = {};
    for (const p of parts) {
      for (const c of (p.out?.companies ?? []) as { id: number; logo: string | null }[]) {
        if (seen.has(c.id) && seen.get(c.id) !== c.logo) clash.add(c.id);
        seen.set(c.id, c.logo);
      }
      Object.assign(kinds, p.out?.kinds ?? {});
    }
    return { companies: [...seen].filter(([id]) => !clash.has(id)).map(([id, logo]) => ({ id, logo })), kinds };
  },
};

// ---------------------------------------------------------------- Confirmation › Statistiques of an agency (28 Nov 2026)
// « Tous les vendeurs » of an agency's chief (owner's choice, 28 Nov 2026: the statistics for every view): every
// seller's numbers added up, each agent once (his id in the agency, the same in every store), and each seller side by
// side (« Par vendeur »). A median is made again from every first call's minutes (`ds`), never an average of medians.

/** The middle value (as confirmation.ts: the upper one of two). */
const middle = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
/** Lines of several shops added up, key by key; with each call's minutes (`ds`), their median again (left out after). */
function addUp(list: any[], keys: readonly string[]): any {
  const got = list.filter((x) => x && typeof x === 'object');
  const out: any = Object.fromEntries(keys.map((k) => [k, got.reduce((n, x) => n + num(x[k]), 0)]));
  if (got.some((x) => 'median' in x)) out.median = got.length === 1 && !Array.isArray(got[0].ds) ? got[0].median : middle(got.flatMap((x) => (Array.isArray(x.ds) ? x.ds : [])));
  return out;
}
/** Each agent over every seller: one person (his id in the agency) is one line. */
function addAgents(parts: Part[], keys: readonly string[], first: string): any[] {
  const m = new Map<number, any[]>();
  for (const p of parts)
    for (const a of p.out?.agents ?? []) {
      if (!m.has(a.id)) m.set(a.id, []);
      m.get(a.id)!.push(a);
    }
  return [...m.values()].map((xs) => ({ id: xs[0].id, name: xs[0].name, ...addUp(xs, keys) })).sort((a, b) => b[first] - a[first] || String(a.name).localeCompare(String(b.name)));
}
/** The load: the orders added up ÷ the agents who worked, each once over every seller. */
function loadOver(list: any[], orders: 'orders' | 'leads'): any {
  const got = list.filter(Boolean);
  if (!got.length) return null;
  return { [orders]: got.reduce((n, x) => n + num(x[orders]), 0), agents: new Set(got.flatMap((x) => (Array.isArray(x.ids) ? x.ids : []))).size };
}
const NV_SUM = ['received', 'called', 'under5', 'onTime', 'reached', 'converted'] as const;
const EC_SUM = ['inProgress', 'wait', 'old', 'oldValue', 'called', 'left'] as const;
const ED_SUM = ['entered', 'saved', 'lost', 'pending', 'never'] as const;
const CF_SUM = ['leads', 'qualified', 'confirmed', 'cancelled', 'fake', 'pending', 'upsell', 'shipped', 'delivered'] as const;
const sellerLine = (p: Part) => ({ key: `s${p.seller.id}`, id: p.seller.id, kind: 'seller' as const, name: p.seller.name });

/** Nouvelles › Statistiques. */
export const NV_FAN: Fan = {
  merge: (parts) => {
    const outs = parts.map((p) => p.out).filter(Boolean);
    const today = addUp(outs.map((o) => o.today), NV_SUM);
    const live = sumDeep(outs.map((o) => o.live)) ?? { waiting: 0, late: 0, noAgent: 0 };
    const perAgent = loadOver(outs.map((o) => o.perAgent), 'orders');
    return {
      firstMinutes: outs[0]?.firstMinutes ?? null,
      today,
      prev: addUp(outs.map((o) => o.prev), NV_SUM),
      live,
      agents: addAgents(parts, [...NV_SUM.filter((k) => k !== 'received'), 'late'], 'called'),
      agentsTotal: addUp(outs.map((o) => o.agentsTotal), NV_SUM),
      director: false,
      team: null,
      perAgent,
      perAgentPrev: loadOver(outs.map((o) => o.perAgentPrev), 'orders'),
      teams: null,
      allTeams: null,
      agency: outs.some((o) => o.agency),
      sellers: parts.map((p) => ({ ...sellerLine(p), ...addUp([p.out.today], NV_SUM), agents: p.out.perAgent?.agents ?? null, late: num(p.out.live?.late), unassigned: num(p.out.live?.noAgent) })),
      allSellers: { key: 'all', kind: 'seller', name: '', ...today, agents: perAgent?.agents ?? null, late: num(live.late), unassigned: num(live.noAgent) },
    };
  },
};

/** Lists of numbers added up, place by place (the 4 ages; how many answered at each call). */
const addLists = (xs: unknown[]): number[] => {
  const got = xs.filter((x): x is number[] => Array.isArray(x));
  return Array.from({ length: Math.max(0, ...got.map((x) => x.length)) }, (_, k) => got.reduce((n, x) => n + num(x[k]), 0));
};
/** What waits in En cours, and what became of its orders (confirmation.ts › EcSum, EdSum), added up. */
const addEc = (xs: any[]) => ({ ...addUp(xs, EC_SUM), ages: addLists(xs.map((x) => x?.ages)), ageValue: addLists(xs.map((x) => x?.ageValue)) });
const addEd = (xs: any[]) => ({ ...addUp(xs, ED_SUM), at: addLists(xs.map((x) => x?.at)) });
/** The table's lines over every seller: the same person (his id in the agency) and the same team are one line; a product
 *  is one store's, a line of its own, with its seller's name (`of`) when there are several. */
function addEcLines(parts: Part[], add: (xs: any[]) => any): any[] {
  const m = new Map<string, any[]>();
  for (const p of parts)
    for (const x of p.out?.lines ?? []) {
      const l = x.kind === 'product' ? { ...x, key: `s${p.seller.id}${x.key}`, ...(parts.length > 1 ? { of: p.seller.name } : {}) } : x;
      if (!m.has(l.key)) m.set(l.key, []);
      m.get(l.key)!.push(l);
    }
  return [...m.values()].map(([x, ...more]) => ({ key: x.key, kind: x.kind, ...(x.id === undefined ? {} : { id: x.id }), name: x.name, ...(x.of ? { of: x.of } : {}), team: x.team ?? null, ...add([x, ...more]) }));
}

/** What its filters offer over every seller: an agent once, each product with its seller (two stores' ids are not the same). */
const ecChoices = (parts: Part[]) => {
  const agents = new Map<number, string>();
  for (const p of parts) for (const a of p.out?.agents ?? []) if (!agents.has(a.id)) agents.set(a.id, a.name);
  return {
    agents: [...agents].map(([id, name]) => ({ id, name })).sort((a, b) => String(a.name).localeCompare(String(b.name))),
    products: parts.flatMap((p) => (p.out?.products ?? []).map((x: any) => ({ ...x, seller: { id: p.seller.id, name: p.seller.name } }))),
  };
};
/** The agency's teams, the same in every seller's store. */
const ecTeams = (outs: any[]) => [...new Map<string, any>(outs.flatMap((o) => o.teams ?? []).map((t: any) => [t.key, t])).values()];

/** En cours › Statistiques, what waits now: the orders add up, each agent once, each seller side by side. */
export const EC_FAN: Fan = {
  merge: (parts) => {
    const outs = parts.map((p) => p.out).filter(Boolean);
    // each seller has its own hours: the ones of the first that has orders over them
    const hours = outs.find((o) => num(o.live?.old) > 0) ?? outs[0];
    const first = parts.flatMap((p) => (p.out?.first ?? []).map((r: any) => ({ ...r, seller: { id: p.seller.id, name: p.seller.name } }))).sort(byCallFirst);
    return {
      live: addEc(outs.map((o) => o.live)),
      ages: hours?.ages ?? [],
      oldHours: hours?.oldHours ?? 0,
      first: first.slice(0, EC_FIRST),
      by: outs[0]?.by ?? 'people',
      lines: addEcLines(parts, addEc),
      teams: ecTeams(outs),
      ...ecChoices(parts),
      director: false,
      team: outs.find((o) => o.team)?.team ?? null,
      agency: outs.some((o) => o.agency),
      sellers: parts.map((p) => ({ ...sellerLine(p), team: null, ...addEc([p.out?.live]) })),
    };
  },
};

/** En cours › Statistiques over the days picked: « Joints », « Appels pour joindre », « Sauvées ». */
export const ED_FAN: Fan = {
  merge: (parts) => {
    const outs = parts.map((p) => p.out).filter(Boolean);
    return {
      sum: addEd(outs.map((o) => o.sum)),
      hours: addHours(outs.map((o) => o.hours)),
      by: outs[0]?.by ?? 'people',
      lines: addEcLines(parts, addEd),
      ...ecChoices(parts),
      sellers: parts.map((p) => ({ ...sellerLine(p), team: null, ...addEd([p.out?.sum]) })),
    };
  },
};

/**
 * The orders behind a number of En cours › Statistiques over every seller (an agency's « Tous les vendeurs »): each
 * seller's first ones, up to the page asked, in the window's own order — « à appeler »: the customers to call first; what
 * waits: the oldest first; over the days picked: the latest first.
 */
export const ECO_FAN: Fan = {
  input: (i) => ({ ...i, offset: 0, limit: Math.min(2000, num(i?.offset) + (i?.limit ?? 30)) }),
  merge: (parts, i) => {
    const off = num(i?.offset);
    const rows = parts.flatMap((p) => (p.out?.rows ?? []).map((r: any) => ({ ...r, seller: { id: p.seller.id, name: p.seller.name } })));
    rows.sort((a, b) => (i?.set === 'left' ? byCallFirst({ ...a.why, total: a.total }, { ...b.why, total: b.total }) : (Date.parse(a.at) - Date.parse(b.at)) * (a.since ? 1 : -1)) || a.id - b.id);
    return { total: parts.reduce((n, p) => n + num(p.out?.total), 0), rows: rows.slice(off, off + (i?.limit ?? 30)) };
  },
};

/**
 * The red box « plus de 36 h » over every seller: each person once (an agency's agent by his id in the agency), with his
 * orders seller by seller — « Donner à… » gives them in each store.
 */
export const OLD_FAN: Fan = {
  merge: (parts) => {
    const outs = parts.filter((p) => p.out);
    const people = new Map<string, any>();
    for (const p of outs)
      for (const x of p.out.people ?? []) {
        const cur = people.get(x.key) ?? { ...x, id: x.aid ?? x.id, n: 0, value: 0, since: x.since, ids: [], at: [] };
        cur.n += num(x.n);
        cur.value += num(x.value);
        cur.since = Math.min(cur.since, x.since);
        cur.at.push({ seller: { id: p.seller.id, name: p.seller.name }, ids: x.ids });
        people.set(x.key, cur);
      }
    return {
      hours: outs.find((p) => num(p.out.n) > 0)?.out.hours ?? outs[0]?.out.hours ?? 0,
      n: outs.reduce((s, p) => s + num(p.out.n), 0),
      value: outs.reduce((s, p) => s + num(p.out.value), 0),
      people: [...people.values()].sort((a, b) => b.n - a.n || a.since - b.since),
    };
  },
};

/**
 * Confirmées › Statistiques: the table per agent (each person once), per product (each seller's own products, named
 * with their seller) or per seller. The product filter needs one seller (a product is one store's).
 */
export const CF_FAN: Fan = {
  input: (i) => ({ ...i, by: i?.by === 'seller' ? 'people' : i?.by, product: undefined }),
  merge: (parts, i) => {
    const outs = parts.map((p) => p.out).filter(Boolean);
    const reasons = new Map<string, number>();
    for (const o of outs) for (const r of o.reasons ?? []) reasons.set(String(r.code), (reasons.get(String(r.code)) ?? 0) + num(r.n));
    const by = i?.agent ? 'product' : i?.by === 'seller' ? 'seller' : i?.by === 'product' ? 'product' : 'people';
    let table: any[];
    if (by === 'seller') table = parts.map((p) => ({ ...sellerLine(p), agents: p.out.perAgent?.agents ?? null, ...addUp([p.out.sum], CF_SUM) }));
    else if (by === 'product') table = parts.flatMap((p) => (p.out.table ?? []).map((r: any) => ({ ...r, key: `s${p.seller.id}${r.key}`, name: `${r.name} · ${p.seller.name}` })));
    else {
      const m = new Map<string, any[]>();
      for (const o of outs)
        for (const r of o.table ?? []) {
          if (!m.has(r.key)) m.set(r.key, []);
          m.get(r.key)!.push(r);
        }
      table = [...m.values()].map((xs) => ({ key: xs[0].key, name: xs[0].name, ...(xs[0].kind ? { kind: xs[0].kind } : {}), ...addUp(xs, CF_SUM) }));
    }
    table.sort((a, b) => (a.kind === 'none' ? 1 : 0) - (b.kind === 'none' ? 1 : 0) || b.leads - a.leads || String(a.name).localeCompare(String(b.name)));
    const agents = new Map<number, string>();
    for (const o of outs) for (const a of o.agents ?? []) if (!agents.has(a.id)) agents.set(a.id, a.name);
    return {
      director: false,
      teams: null,
      team: null,
      agents: [...agents].map(([id, name]) => ({ id, name })).sort((a, b) => String(a.name).localeCompare(String(b.name))),
      products: [],
      sum: addUp(outs.map((o) => o.sum), CF_SUM),
      perAgent: loadOver(outs.map((o) => o.perAgent), 'leads'),
      reasons: [...reasons].map(([code, n]) => ({ code, n })).sort((a, b) => b.n - a.n),
      by,
      table,
      agency: outs.some((o) => o.agency),
      bySeller: true,
    };
  },
};

/**
 * The orders behind a number of Confirmées › Statistiques over every seller (an agency's « Tous les vendeurs »): each
 * seller's newest, up to the page asked, merged newest first; the boxes and the numbers add up.
 */
export const CFO_FAN: Fan = {
  input: (i) => ({ ...i, by: i?.by === 'seller' ? 'people' : i?.by, product: undefined, offset: 0, limit: Math.min(2000, num(i?.offset) + (i?.limit ?? 30)) }),
  merge: (parts, i) => {
    const off = num(i?.offset);
    const lim = i?.limit ?? 30;
    const rows = parts.flatMap((p) => (p.out?.rows ?? []).map((r: any) => ({ ...r, seller: { id: p.seller.id, name: p.seller.name } })));
    rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id - a.id);
    const boxes = new Map<string, number>();
    for (const p of parts) for (const b of p.out?.boxes ?? []) boxes.set(String(b.k), (boxes.get(String(b.k)) ?? 0) + num(b.n));
    const order: readonly string[] = CF_KINDS[i?.set as CfSet] ?? [];
    return {
      total: parts.reduce((n, p) => n + num(p.out?.total), 0),
      boxes: [...boxes].map(([k, n]) => ({ k, n })).sort((a, b) => order.indexOf(a.k) - order.indexOf(b.k)),
      count: parts.reduce((n, p) => n + num(p.out?.count), 0),
      rows: rows.slice(off, off + lim),
    };
  },
};

/**
 * The Pilotix bubble on ZR's « Swaps » page (apps/extension/zr.js) over several stores (« Tous les vendeurs », « Toutes
 * les boutiques »): a tracking number is one parcel, in one store — that store's answer, with its seller (the bubble's
 * next actions go there: the page, ExtBridgeHost); none has it: not found.
 */
export const ZR_CARD_FAN: Fan = {
  merge: (parts) => {
    const hit = parts.find((p) => p.out?.found && p.out.allowed) ?? parts.find((p) => p.out?.found);
    return hit ? { ...hit.out, seller: { id: hit.seller.id, name: hit.seller.name } } : { found: false };
  },
};

/** The lines of ZR's « Swaps » list (zrSwapRows) in every seller or boutique: each tracking number where its parcel is —
 *  where Pilotix lets it swap first, as the bubble's ZR_CARD_FAN — with that seller (the extension's « Relire » goes there). */
export const ZR_ROWS_FAN: Fan = {
  merge: (parts) => {
    const best = new Map<string, any>();
    const rank = (r: any) => (r?.found ? (r.allowed ? 2 : 1) : 0);
    for (const p of parts)
      for (const r of (p.out?.rows ?? []) as any[]) {
        const seen = best.get(r.t);
        if (!seen || rank(r) > rank(seen)) best.set(r.t, r.found ? { ...r, seller: { id: p.seller.id, name: p.seller.name } } : r);
      }
    return { rows: [...best.values()] };
  },
};

/** The calls of each hour, added up. */
function addHours(hs: any[]): CallHours {
  return { calls: addLists(hs.map((h) => h?.calls)), ok: addLists(hs.map((h) => h?.ok)) };
}

export const FANOUT: Record<string, Fan> = {
  // Commandes › Toutes les commandes, Livré, Annulé of an agency's « Tous les vendeurs »: every seller's orders in one list
  'orders.list': ORDERS_FAN,
  // Suivi › Swap › « Continuer dans ZR »: the bubble finds the parcel in the seller that has it
  'suivi.zrSwapCard': ZR_CARD_FAN,
  // the Pilotix mark on each line of ZR's « Swaps » list: each line where its parcel is
  'suivi.zrSwapRows': ZR_ROWS_FAN,
  // the « Agent » filters of an agency's « Tous les vendeurs » (the owner's rule, 30 Nov 2026: its chiefs pick in their
  // own people): each person once, by their id in the agency (the same in every seller's store) — a list's request
  // names them by it, and each store reads its own account of them (agencywork.ts › sellerCall); the other lists stay
  // a seller's own
  'filters.options': {
    merge: (parts) => {
      const people = new Map<string, any>();
      let on = false;
      for (const p of parts) {
        const f = p.out?.agentFilter;
        if (!f) continue;
        on = true;
        for (const a of f.agents ?? []) {
          if (!a.key) continue;
          const seen = people.get(a.key);
          people.set(a.key, seen ? { ...seen, active: seen.active || a.active, roles: [...new Set([...seen.roles, ...a.roles])] } : { ...a, id: Number(String(a.key).slice(1)) });
        }
      }
      const agents = [...people.values()].sort((a, b) => Number(b.active) - Number(a.active) || String(a.name).localeCompare(String(b.name)));
      return {
        agents: [],
        agentFilter: on ? { agents, agencies: [] } : null,
        teams: [],
        products: [],
        companies: [],
        livreurs: [],
        reasons: { conf: [], back: [] },
        // each seller's own lists (products, companies, livreurs: each store has its own ids), for the filters that pick
        // them seller by seller (`byShop`, agencywork.ts › sellerCall) — Suivi's alerts (the owner, 1 Dec 2026: « same
        // as admin »), as a seller's « Toutes les boutiques » (layout/AllBoutiques.tsx)
        boutiques: parts.map((p) => ({ id: p.seller.id, name: p.seller.name, options: p.out })),
      };
    },
  },
  // the delivery companies' badges (their own icons) on « Tous les vendeurs »
  'delivery.icons': ICONS_FAN,
  // Produits & stock › Guide de vente: every shop's products in one list, by name
  'catalog.guides': { merge: (parts) => mergeRows(parts, (r) => String(r.name).toLowerCase(), 'asc', 1, 3000) },
  'catalog.assigned': {
    paged: { defaultSize: 50, max: 3000 },
    input: (i) => ({ ...i, page: 1, pageSize: Math.min(3000, (i?.page ?? 1) * (i?.pageSize ?? 50)) }),
    merge: (parts, i) => mergeRows(parts, (r) => String(r.name).toLowerCase(), 'asc', i?.page ?? 1, i?.pageSize ?? 50),
  },
  'orders.counts': sum,
  'confirmation.counts': sum,
  'confirmation.mine': sum,
  'suivi.counts': sum,
  'suivi.statsOn': { merge: (parts) => ({on:parts.some(p=>p.out?.on===true)}) },
  // each seller's products, companies and teams apart (« · seller » after the name), the period's rows and « Argent dehors »
  // (the boutiques that sent it: only where the person is the seller or the administrator; none of them: null, hidden)
  'suivi.stats': { merge: (parts) => {
    const tag=(p:any,r:any)=>({...r,product:{key:p.seller.id+':'+r.product.key,name:r.product.name+' · '+p.seller.name},company:{...r.company,key:p.seller.id+':'+r.company.key,name:r.company.name+' · '+p.seller.name},team:{key:p.seller.id+':'+r.team.key,name:r.team.name+' · '+p.seller.name}});
    const money=parts.filter(p=>Array.isArray(p.out?.out));
    return {rows:parts.flatMap(p=>(p.out?.rows??[]).map((r:any)=>tag(p,r))),out:money.length?money.flatMap(p=>p.out.out.map((r:any)=>tag(p,r))):null};
  } },
  // Suivi › each tab's statistics of « Tous les vendeurs » / « Toutes les boutiques » (the owner, 1 Dec 2026): each line
  // (an agent: his id in the agency, the same in every store) added up once, the companies by name, the money added
  'suivi.tabStats': { merge: (parts) => {
    const outs = parts.map((p) => p.out).filter(Boolean);
    const lines = new Map<string, any>();
    for (const o of outs) for (const l of o.lines ?? []) { const old = lines.get(l.key); lines.set(l.key, old ? { ...old, n: addSuiviNums(old.n, l.n) } : l); }
    const byName = (rows: any[], addRow: (a: any, b: any) => any) => { const m = new Map<string, any>(); for (const r of rows) { const old = m.get(r.name); m.set(r.name, old ? addRow(old, r) : { ...r, key: r.name }); } return [...m.values()]; };
    const claimsAll = outs.filter((o) => Array.isArray(o.claims)).flatMap((o) => o.claims);
    const money = outs.filter((o) => o.money).map((o) => o.money);
    return {
      tab: outs[0]?.tab, firstMinutes: outs[0]?.firstMinutes, solveHours: outs[0]?.solveHours,
      lines: [...lines.values()],
      claims: outs.some((o) => Array.isArray(o.claims)) ? byName(claimsAll, (a, b) => ({ ...a, total: a.total + b.total, open: a.open + b.open, silent48: a.silent48 + b.silent48, answerMin: [...a.answerMin, ...b.answerMin], delivered: a.delivered + b.delivered, closed: a.closed + b.closed, reasons: sumDeep([a.reasons, b.reasons]) })) : null,
      money: money.length ? sumDeep(money) : null,
      courier: byName(outs.flatMap((o) => o.courier ?? []), (a, b) => ({ ...a, min: [...a.min, ...b.min] })),
    };
  } },
  'sav.kpis': {
    merge: (parts) => ({ ...sumDeep(parts.map((p) => p.out)), avgMs: null }),
  },
  'sav.list': {
    paged: { defaultSize: 100, max: 500 },
    input: (i) => ({ ...i, page: 1, pageSize: Math.min(500, (i?.page ?? 1) * (i?.pageSize ?? 100)) }),
    merge: (parts, i) => {
      const finished = ['livres', 'annules', 'termines'].includes(i?.view);
      const satisfaction = i?.view === 'satisfaction';
      const key: Key = (r) => satisfaction ? r.resolvedAt : finished ? r.updatedAt : r.createdAt;
      return {
        ...mergeRows(parts, key, satisfaction ? 'asc' : 'desc', i?.page ?? 1, i?.pageSize ?? 100),
        counts: sumDeep(parts.map((p) => p.out.counts)) ?? { todo: 0, all: 0, mine: 0, nobody: 0, view: 0 },
      };
    },
  },
  'mk.overview': mkAll,
  // Suivi › Réclamation of an agency's « Tous les vendeurs » (the owner, 30 Nov 2026): every seller's réclamations in
  // one list, each line with its seller (its buttons then work in that seller's store), the filters' numbers added up
  'suivi.claims': {
    paged: { defaultSize: 100, max: 500 },
    input: (i) => ({ ...i, page: 1, pageSize: Math.min(500, (i?.page ?? 1) * (i?.pageSize ?? 100)) }),
    merge: (parts, i) => {
      // « À relancer », « Réponse reçue », « Manager »: the oldest first, as each shop gives them; the others the newest first
      const oldFirst = ['todo', 'manager', 'answered'].includes(i?.status);
      return {
        ...mergeRows(parts, (r) => String(r.createdAt ?? ''), oldFirst ? 'asc' : 'desc', i?.page ?? 1, i?.pageSize ?? 100),
        counts: sumDeep(parts.map((p) => p.out?.counts)) ?? {},
        // « Vendeur »: the list shows one seller's lines, with that seller's numbers
        bySeller: parts.map((p) => ({ id: p.seller.id, name: p.seller.name, counts: p.out?.counts ?? {} })),
      };
    },
  },
  // its contacts: each seller's delivery companies and livreurs, with their seller (a company has its own id in each shop)
  'suivi.contacts': {
    merge: (parts) => ({
      shopName: parts[0]?.out?.shopName ?? '',
      companies: parts.flatMap((p) => (p.out?.companies ?? []).map((c: any) => ({ ...c, seller: { id: p.seller.id, name: p.seller.name } }))),
      livreurs: parts.flatMap((p) => (p.out?.livreurs ?? []).map((l: any) => ({ ...l, seller: { id: p.seller.id, name: p.seller.name } }))),
    }),
  },
  'confirmation.list': {
    paged: { defaultSize: 50, max: 3000 },
    input: (i) => ({ ...i, page: 1, pageSize: Math.min(3000, (i?.page ?? 1) * (i?.pageSize ?? 50)) }),
    merge: (parts, i) => {
      const sub = (i?.sub ?? 'nouvelles') as keyof typeof DEFAULT_SORT;
      const def = DEFAULT_SORT[sub] ?? DEFAULT_SORT.nouvelles;
      let sort: string = i?.sort ?? def.sort;
      if (sort === 'deadline' && sub !== 'nouvelles' && sub !== 'attente') sort = 'created_at';
      const dir = i?.dir ?? (i?.sort ? (i.sort === 'total' || i.sort === 'score' ? 'desc' : 'asc') : def.dir);
      // each row keeps its shop's number of tries (En cours' dots); the list's own is the first shop's (old pages)
      const tries = parts.find((p) => p.out?.tries)?.out.tries ?? null;
      return {
        ...mergeRows(parts, CONF_KEY[sort] ?? CONF_KEY.created_at, dir, i?.page ?? 1, i?.pageSize ?? 50, (r, p) => ({ ...r, tries: r.tries ?? p.out?.tries ?? null }), sort === 'last_recorded_call_at' ? lastCallTie : undefined),
        assign: sumAssign(parts),
        buckets: sumBuckets(parts),
        tries,
        // En cours: the shops' « plus de N heures » (the first that has such orders), and the calls missed, added up
        oldHours: parts.find((p) => num(p.out?.buckets?.old) > 0)?.out.oldHours ?? parts.find((p) => p.out?.oldHours)?.out.oldHours ?? null,
        missed: parts.some((p) => typeof p.out?.missed === 'number') ? parts.reduce((n, p) => n + num(p.out?.missed), 0) : null,
      };
    },
  },
  'confirmation.banner': BANNER_FAN,
  // the best hours to call (over an agent's En cours): every seller's calls added up
  'confirmation.callHours': { merge: (parts) => ({ hours: addHours(parts.map((p) => p.out?.hours)) }) },
  // Confirmation › Statistiques of an agency's chief, every seller together
  'confirmation.nouvelles': NV_FAN,
  'confirmation.enCours': EC_FAN,
  'confirmation.enCoursDays': ED_FAN,
  'confirmation.enCoursOrders': ECO_FAN,
  'confirmation.old': OLD_FAN,
  'confirmation.confirmees': CF_FAN,
  'confirmation.confirmeesOrders': CFO_FAN,
  // Terminé › Annulé: « Raisons des annulations » of every seller together
  'orders.cancelReport': CANCEL_REPORT_FAN,
  'suivi.list': {
    paged: { defaultSize: 300, max: 500 },
    input: (i) => ({ ...i, page: 1, pageSize: Math.min(500, (i?.page ?? 1) * (i?.pageSize ?? 300)) }),
    merge: (parts, i) => {
      const o = SUIVI_SORT[i?.tab] ?? SUIVI_SORT.alertes;
      // each row carries its shop's extra details (ids repeat from one shop to another)
      const out = mergeRows(parts, o.key, o.dir, i?.page ?? 1, i?.pageSize ?? 300, (r, p) => ({ ...r, extra: p.out?.extra?.[r.id] ?? null }));
      // Suivi · Clair's counters (En retard, À appeler vite, À temps) added up over the sellers
      return { ...out, extra: {}, assign: sumAssign(parts), buckets: sumBuckets(parts) };
    },
  },
};


/** Asks every shop, then puts the answers together; a shop that cannot answer is left out (none can: the first reason). */
export async function fanOut(name: string, fan: Fan, raw: unknown, targets: Target[], run: Runner): Promise<unknown> {
  if (fan.paged && !z.object({ page: z.number().int().positive().optional(), pageSize: z.number().int().positive().max(fan.paged.max).optional() }).safeParse(raw ?? {}).success)
    throw bad('Pagination invalide');
  const done = await Promise.allSettled(
    targets.map(async (tg) => {
      const sc = await tg.ctx();
      const own = tg.input ?? raw;
      const asked = fan.input ? fan.input(own) : own;
      let out: any = await run(sc, name, asked);
      if (fan.paged) {
        const r = raw as any;
        const wanted = (r?.page ?? 1) * (r?.pageSize ?? fan.paged.defaultSize);
        let nextPage = 2;
        while (out.rows.length < Math.min(wanted, out.total)) {
          const more: any = await run(sc, name, { ...(asked as any), page: nextPage++ });
          if (!more.rows.length) break;
          out = { ...out, rows: [...out.rows, ...more.rows], extra: { ...out.extra, ...more.extra } };
        }
      }
      return { seller: tg.source, out };
    }),
  );
  const parts = done.flatMap((d) => (d.status === 'fulfilled' ? [d.value] : []));
  if (!parts.length && done.length) throw (done[0] as PromiseRejectedResult).reason;
  return fan.merge(parts, raw);
}

/**
 * « Commande suivante » over several shops: the shop whose customer waits the most gives its next order (callbacks due
 * first, then the oldest new orders), taken there as usual. `skipAll`: orders passed already, with their shop.
 */
export async function nextAcross(targets: Target[], input: any, run: Runner): Promise<{ id: number | null; seller: number | null }> {
  const skipAll: { s: number; id: number }[] = Array.isArray(input?.skipAll)
    ? input.skipAll.filter((k: any) => Number.isSafeInteger(k?.s) && Number.isSafeInteger(k?.id)).slice(-400)
    : [];
  const cands: { sc: Ctx; store: number; skip: number[]; due: boolean; at: string }[] = [];
  for (const tg of targets) {
    const sc = await tg.ctx().catch(() => null);
    if (!sc || !sc.session.roles.includes('confirmation')) continue;
    const store = tg.source.id;
    const skip = skipAll.filter((k) => k.s === store).map((k) => k.id).slice(-200);
    const c = await peekNext(sc, skip);
    if (c) cands.push({ sc, store, skip, due: c.nextCallAt !== null, at: c.nextCallAt ?? c.createdAt });
  }
  cands.sort((a, b) => Number(b.due) - Number(a.due) || a.at.localeCompare(b.at));
  for (const c of cands) {
    const r = (await run(c.sc, 'orders.next', { skip: c.skip })) as { id: number | null };
    if (r.id) return { id: r.id, seller: c.store };
  }
  return { id: null, seller: null };
}
