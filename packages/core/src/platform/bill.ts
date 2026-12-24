// What Pilotix costs each month (control room › Doctor › « La facture du mois », ledger R-12): the AI lines read from
// platform.ai_usage (Pilotix's own key), the others typed by the owner once a month, each line's limit, and the number
// of active shops. The rules (flags, totals, the Doctor's line) are in @pilotix/shared › bill.ts.
// Rollback: remove the `billItem` line of apps/server/src/doctor.ts and the card of the Doctor page; the two tables of
// p048_bill stay (unused) — a later step may drop them.
import { BILL_LINES, BILL_READ_LINES, billTotals, cleanCents, usdToCents } from '@pilotix/shared';
import type { BillCurrency, CostLine, BillLineId, CostMonth } from '@pilotix/shared';
import type { Tenancy } from './tenancy';

export const BILL_SQL = `
CREATE TABLE IF NOT EXISTS platform.bill_costs (
  month date NOT NULL,
  line text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('USD', 'DZD')),
  cents bigint NOT NULL CHECK (cents >= 0),
  note text,
  set_by text NOT NULL,
  set_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (month, line)
);
CREATE TABLE IF NOT EXISTS platform.bill_limits (
  line text PRIMARY KEY,
  currency text NOT NULL CHECK (currency IN ('USD', 'DZD')),
  cents bigint NOT NULL CHECK (cents >= 0),
  set_by text NOT NULL,
  set_at timestamptz NOT NULL DEFAULT now()
);
`;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = 86_400_000;

/** Today in Algeria (YYYY-MM-DD). */
const algiersDay = (now: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Algiers' }).format(new Date(now));

/** The month before a YYYY-MM. */
export function monthBefore(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

const PROVIDER_SQL = `CASE WHEN model LIKE 'gemini:%' THEN 'ai_gemini' WHEN model LIKE 'openai:%' THEN 'ai_openai' WHEN model LIKE 'higgsfield:%' THEN 'ai_higgsfield' ELSE 'ai_claude' END`;

/** The month's bill (this month when none is given). */
export async function readBill(t: Tenancy, now = Date.now(), month?: string): Promise<CostMonth> {
  const today = algiersDay(now);
  const m = month ?? today.slice(0, 7);
  if (!MONTH.test(m)) throw new Error('mois invalide');
  const prev = monthBefore(m);
  // the last 7 days (today included) and the 7 before, Algeria's days
  const weekFrom = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * DAY).toISOString().slice(0, 10);
  const beforeFrom = new Date(Date.parse(`${today}T00:00:00Z`) - 13 * DAY).toISOString().slice(0, 10);
  const [ai, typed, limits, shops] = await Promise.all([
    t.platform.query<{ line: string; month: unknown; week: unknown; before: unknown }>(
      `SELECT ${PROVIDER_SQL} AS line,
              coalesce(sum(usd) FILTER (WHERE day >= ($1 || '-01')::date AND day < (($1 || '-01')::date + interval '1 month')), 0) AS month,
              coalesce(sum(usd) FILTER (WHERE day >= $2::date AND day <= $3::date), 0) AS week,
              coalesce(sum(usd) FILTER (WHERE day >= $4::date AND day < $2::date), 0) AS before
         FROM platform.ai_usage
        WHERE payer = 'pilotix' AND day >= least(($1 || '-01')::date, $4::date)
        GROUP BY 1`,
      [m, weekFrom, today, beforeFrom],
    ),
    t.platform.query<{ month: string; line: string; currency: string; cents: unknown; note: string | null }>(
      `SELECT to_char(month, 'YYYY-MM') AS month, line, currency, cents, note FROM platform.bill_costs WHERE month IN (($1 || '-01')::date, ($2 || '-01')::date)`,
      [m, prev],
    ),
    t.platform.query<{ line: string; currency: string; cents: unknown }>(`SELECT line, currency, cents FROM platform.bill_limits`),
    t.platform.query<{ n: unknown }>(
      `SELECT count(*)::int AS n FROM platform.shops WHERE status = 'active' AND kind = 'store' AND NOT is_demo AND last_active_at >= now() - interval '30 days'`,
    ),
  ]);
  const aiOf = new Map(ai.map((r) => [r.line, r]));
  const lines: CostLine[] = BILL_LINES.map((line) => {
    const lim = limits.find((x) => x.line === line);
    if (BILL_READ_LINES.includes(line)) {
      const r = aiOf.get(line);
      return {
        line,
        source: 'read',
        currency: 'USD',
        cents: usdToCents(Number(r?.month) || 0),
        // a limit typed in another currency than the line's is not compared
        limitCents: lim && lim.currency === 'USD' ? Number(lim.cents) : null,
        week: usdToCents(Number(r?.week) || 0),
        weekBefore: usdToCents(Number(r?.before) || 0),
        monthBefore: null,
        note: null,
      };
    }
    const cur = typed.find((x) => x.month === m && x.line === line);
    const old = typed.find((x) => x.month === prev && x.line === line);
    const currency = (cur?.currency ?? lim?.currency ?? 'USD') as BillCurrency;
    return {
      line,
      source: cur ? 'hand' : 'none',
      currency,
      cents: cur ? Number(cur.cents) : 0,
      limitCents: lim && lim.currency === currency ? Number(lim.cents) : null,
      week: null,
      weekBefore: null,
      monthBefore: old && old.currency === currency ? Number(old.cents) : null,
      note: cur?.note ?? null,
    };
  });
  const activeShops = Number(shops[0]?.n) || 0;
  return { month: m, lines, activeShops, ...billTotals(lines, activeShops) };
}

function typedLine(line: string): BillLineId {
  if (!(BILL_LINES as readonly string[]).includes(line) || BILL_READ_LINES.includes(line as BillLineId)) throw new Error('Cette ligne se lit toute seule');
  return line as BillLineId;
}

/** « Enregistrer » a line typed by hand for a month (cents null = remove it). */
export async function setBillCost(t: Tenancy, a: { month: string; line: string; currency: BillCurrency; cents: number | null; note?: string | null; by: string }): Promise<void> {
  if (!MONTH.test(a.month)) throw new Error('mois invalide');
  const line = typedLine(a.line);
  if (a.cents === null) {
    await t.platform.query(`DELETE FROM platform.bill_costs WHERE month = ($1 || '-01')::date AND line = $2`, [a.month, line]);
    return;
  }
  const cents = cleanCents(a.cents);
  if (cents === null) throw new Error('Montant invalide');
  await t.platform.query(
    `INSERT INTO platform.bill_costs (month, line, currency, cents, note, set_by) VALUES (($1 || '-01')::date, $2, $3, $4, $5, $6)
     ON CONFLICT (month, line) DO UPDATE SET currency = EXCLUDED.currency, cents = EXCLUDED.cents, note = EXCLUDED.note, set_by = EXCLUDED.set_by, set_at = now()`,
    [a.month, line, a.currency, cents, a.note || null, a.by],
  );
}

/** A line's limit for one month (cents null = no limit). */
export async function setBillLimit(t: Tenancy, a: { line: string; currency: BillCurrency; cents: number | null; by: string }): Promise<void> {
  if (!(BILL_LINES as readonly string[]).includes(a.line)) throw new Error('Ligne inconnue');
  if (a.cents === null) {
    await t.platform.query(`DELETE FROM platform.bill_limits WHERE line = $1`, [a.line]);
    return;
  }
  const cents = cleanCents(a.cents);
  if (cents === null) throw new Error('Montant invalide');
  await t.platform.query(
    `INSERT INTO platform.bill_limits (line, currency, cents, set_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (line) DO UPDATE SET currency = EXCLUDED.currency, cents = EXCLUDED.cents, set_by = EXCLUDED.set_by, set_at = now()`,
    [a.line, a.currency, cents, a.by],
  );
}
