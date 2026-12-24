// What Pilotix costs each month (control room › Doctor › « La facture du mois », ledger R-12). A plain system, no AI:
//   - the AI lines are read from what the server counted (platform.ai_usage, Pilotix's own key only: a shop that uses
//     its own key pays it itself);
//   - the other lines (server, Cloudflare, Backblaze, SMS, e-mail) are typed by the owner once a month, because no
//     number can be read for them;
//   - each line may have a limit; the Doctor warns when a line passes it, or when it doubles in a week (the AI lines,
//     counted day by day) or from one month to the next (a line typed by hand: it has one number a month).
// Money is never a float here: every amount is in cents (minor units) of its own currency, USD or DZD, never converted.
import type { DoctorItem, DoctorLine } from './doctor';

/** The lines of the bill, in the order the page shows them. */
export const BILL_LINES = ['server', 'ai_claude', 'ai_openai', 'ai_gemini', 'ai_higgsfield', 'cloudflare', 'backblaze', 'sms', 'email'] as const;
export type BillLineId = (typeof BILL_LINES)[number];
/** Read by the server (never typed). */
export const BILL_READ_LINES: readonly BillLineId[] = ['ai_claude', 'ai_openai', 'ai_gemini', 'ai_higgsfield'];
export const BILL_CURRENCIES = ['USD', 'DZD'] as const;
export type BillCurrency = (typeof BILL_CURRENCIES)[number];
/** The biggest amount one line may hold: 100,000,000.00 (cents). */
export const BILL_MAX_CENTS = 10_000_000_000;
/** « Doubled » is not judged under this (cents, 5.00): 0.10 → 0.30 is no news. */
export const BILL_DOUBLE_FROM = 500;

export interface CostLine {
  line: BillLineId;
  /** read = counted by the server · hand = typed by the owner · none = nothing typed yet this month */
  source: 'read' | 'hand' | 'none';
  currency: BillCurrency;
  /** this month so far (cents) */
  cents: number;
  /** the limit for one month (cents, same currency), or none */
  limitCents: number | null;
  /** read lines: the last 7 days and the 7 days before (cents) */
  week: number | null;
  weekBefore: number | null;
  /** hand lines: last month's amount (cents), when it was typed in the same currency */
  monthBefore: number | null;
  note: string | null;
}

export interface CostMonth {
  /** YYYY-MM (Algeria) */
  month: string;
  lines: CostLine[];
  /** shops that worked in the last 30 days (stores, not demos, not suspended) */
  activeShops: number;
  totals: Record<BillCurrency, number>;
  /** the month's total per active shop (cents, rounded); null when no shop is active */
  perShop: Record<BillCurrency, number | null>;
}

/** USD (a float as the AI counter keeps it) → cents, rounded to the nearest cent. */
export const usdToCents = (usd: number): number => (Number.isFinite(usd) && usd > 0 ? Math.round(usd * 100) : 0);

/** A whole number of cents in range, or null. */
export function cleanCents(x: unknown): number | null {
  const n = Number(x);
  return Number.isInteger(n) && n >= 0 && n <= BILL_MAX_CENTS ? n : null;
}

export type BillFlag = 'limit' | 'double';

/** What is wrong with one line: over its limit, doubled (or both), or nothing. */
export function billFlags(l: CostLine): BillFlag[] {
  const out: BillFlag[] = [];
  if (l.limitCents !== null && l.cents > l.limitCents) out.push('limit');
  const [now, before] = l.source === 'read' ? [l.week, l.weekBefore] : [l.cents, l.monthBefore];
  if (now !== null && before !== null && before > 0 && now >= BILL_DOUBLE_FROM && now >= 2 * before) out.push('double');
  return out;
}

/** The totals of the month, per currency, and per active shop. */
export function billTotals(lines: CostLine[], activeShops: number): Pick<CostMonth, 'totals' | 'perShop'> {
  const totals: Record<BillCurrency, number> = { USD: 0, DZD: 0 };
  for (const l of lines) totals[l.currency] += l.cents;
  const per = (c: number) => (activeShops > 0 ? Math.round(c / activeShops) : null);
  return { totals, perShop: { USD: per(totals.USD), DZD: per(totals.DZD) } };
}

/**
 * The Doctor's « bill » line: red when a line is over its limit (an alert through P0-07), yellow when one doubled, green
 * otherwise; « info » while nothing is counted or typed yet.
 */
export function billDoctorItem(b: CostMonth): DoctorItem {
  const over: DoctorLine[] = [];
  const doubled: DoctorLine[] = [];
  for (const l of b.lines) {
    const f = billFlags(l);
    // the list shows the amount in units of the currency (text: the app shows the label as it is)
    const label = `${l.line} · ${(l.cents / 100).toFixed(2)} ${l.currency}`;
    if (f.includes('limit')) over.push({ label: `${label} > ${((l.limitCents ?? 0) / 100).toFixed(2)}`, n: 0, unit: 'text' });
    else if (f.includes('double')) doubled.push({ label: `${label} ×2`, n: 0, unit: 'text' });
  }
  const params = {
    month: b.month,
    usd: (b.totals.USD / 100).toFixed(2),
    dzd: (b.totals.DZD / 100).toFixed(2),
    shops: b.activeShops,
    over: over.length,
    doubled: doubled.length,
  };
  const list = [...over, ...doubled];
  if (!b.lines.some((l) => l.source !== 'none' && (l.cents > 0 || l.source === 'hand'))) return { id: 'bill', level: 'info', area: 'server', params };
  return { id: 'bill', level: over.length ? 'bad' : doubled.length ? 'warn' : 'ok', area: 'server', params, ...(list.length ? { list } : {}) };
}
