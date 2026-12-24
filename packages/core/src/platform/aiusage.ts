// What each shop's AI costs Pilotix (control room › Pilot AI › AI cost per shop), so the owner can bill it.
// Every answer Claude gives on the server (Dellal, Pilot Comments, AI Spy) goes through dellal-server › complete(), which
// adds its tokens here: one row per day, shop, feature, model and payer (Pilotix's key or the shop's own), so the table
// stays small. The price is worked out at that moment from Anthropic's list price (USD per million tokens).
import type { Tenancy } from './tenancy';

export const AI_USAGE_SQL = `
CREATE TABLE IF NOT EXISTS platform.ai_usage (
  day date NOT NULL,
  shop_id integer NOT NULL,
  feature text NOT NULL,
  model text NOT NULL,
  payer text NOT NULL,
  calls integer NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cache_read bigint NOT NULL DEFAULT 0,
  cache_write bigint NOT NULL DEFAULT 0,
  usd double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (day, shop_id, feature, model, payer)
);
CREATE INDEX IF NOT EXISTS ai_usage_shop ON platform.ai_usage (shop_id, day);
`;

export const AI_FEATURES = ['dellal', 'cm', 'spy', 'other'] as const;
/** Pilot AI's own work in the control room (the test chat, the lessons chat): Pilotix's cost, never billed to a shop */
export const LAB_FEATURE = 'pilot';
export type AiFeature = (typeof AI_FEATURES)[number];
export type AiPayer = 'pilotix' | 'shop';
/** Anthropic's usage block (as the Messages API returns it). */
export type AiUsage = { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };

type Price = { in: number; out: number; read: number; write: number };
/**
 * Anthropic's list prices, USD per million tokens (live answers, not the half-price night batches). Cache write = the
 * 5-minute cache (1.25 × input), cache read = a hit. Haiku 5.5 costs 5 × more when one prompt is over 100,000 tokens.
 */
const PRICES: Record<string, Price> = {
  'claude-haiku-5-5': { in: 0.1, out: 0.5, read: 0.01, write: 0.125 },
  'claude-sonnet-5-5': { in: 2, out: 10, read: 0.1, write: 2.5 },
  'claude-opus-5-5': { in: 4, out: 20, read: 0.2, write: 5 },
};
const HAIKU_LONG: Price = { in: 0.5, out: 2.5, read: 0.05, write: 0.625 };
const HAIKU_LONG_FROM = 100_000;

const tok = (x: unknown) => Math.max(0, Math.round(Number(x) || 0));

/** The price list of a model (an unknown one is counted at the dearest family it names, never at zero). */
export function aiPrice(model: string, promptTokens = 0): Price {
  const m = String(model || '').toLowerCase();
  if (m.includes('haiku')) return promptTokens > HAIKU_LONG_FROM ? HAIKU_LONG : PRICES['claude-haiku-5-5'];
  if (PRICES[m]) return PRICES[m];
  if (m.includes('opus')) return PRICES['claude-opus-5-5'];
  return PRICES['claude-sonnet-5-5'];
}

/** What one answer cost, in USD. */
export function aiCostUsd(model: string, u: AiUsage | null | undefined): number {
  const inp = tok(u?.input_tokens);
  const out = tok(u?.output_tokens);
  const read = tok(u?.cache_read_input_tokens);
  const write = tok(u?.cache_creation_input_tokens);
  const p = aiPrice(model, inp + read + write);
  return (inp * p.in + out * p.out + read * p.read + write * p.write) / 1e6;
}

/** Adds one answer to the shop's day (Algeria's date). Never throws: counting must not stop an answer. */
export async function recordAiUsage(
  t: Tenancy,
  a: { shopId: number; feature?: string | null; model: string; payer: AiPayer; usage: AiUsage | null | undefined; at?: Date; /** the cost already worked out (another AI than Claude: Gemini for voice notes) */ usd?: number },
): Promise<void> {
  try {
    const lab = a.feature === LAB_FEATURE;
    // shop 0: Pilot AI's own questions that belong to no shop (the lessons chat)
    if (!Number.isInteger(a.shopId) || a.shopId < 0 || (a.shopId === 0 && !lab)) return;
    const feature = lab ? LAB_FEATURE : (AI_FEATURES as readonly string[]).includes(String(a.feature)) ? String(a.feature) : 'other';
    const u = a.usage ?? {};
    await t.platform.query(
      `INSERT INTO platform.ai_usage (day, shop_id, feature, model, payer, calls, input_tokens, output_tokens, cache_read, cache_write, usd)
       VALUES ((($1::timestamptz) AT TIME ZONE 'Africa/Algiers')::date, $2, $3, $4, $5, 1, $6, $7, $8, $9, $10)
       ON CONFLICT (day, shop_id, feature, model, payer) DO UPDATE SET
         calls = platform.ai_usage.calls + 1,
         input_tokens = platform.ai_usage.input_tokens + EXCLUDED.input_tokens,
         output_tokens = platform.ai_usage.output_tokens + EXCLUDED.output_tokens,
         cache_read = platform.ai_usage.cache_read + EXCLUDED.cache_read,
         cache_write = platform.ai_usage.cache_write + EXCLUDED.cache_write,
         usd = platform.ai_usage.usd + EXCLUDED.usd`,
      [
        (a.at ?? new Date()).toISOString(),
        a.shopId,
        feature,
        String(a.model || 'unknown').slice(0, 60),
        a.payer,
        tok(u.input_tokens),
        tok(u.output_tokens),
        tok(u.cache_read_input_tokens),
        tok(u.cache_creation_input_tokens),
        a.usd !== undefined && Number.isFinite(a.usd) ? Math.max(0, a.usd) : aiCostUsd(a.model, u),
      ],
    );
  } catch {
    /* the table may not exist yet (an update half done): the answer still goes out */
  }
}

/** YYYY-MM of a date in Algeria. */
export function monthOf(at: Date | number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Algiers', year: 'numeric', month: '2-digit' }).format(new Date(at)).slice(0, 7);
}

export type AiCostRow = {
  shopId: number;
  feature: AiFeature;
  payer: AiPayer;
  calls: number;
  usd: number;
};

/** The month's answers per shop, feature and payer (Algeria's days); Pilot AI's own work (the lab) is apart. */
export async function aiUsageOfMonth(t: Tenancy, month: string): Promise<AiCostRow[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('mois invalide');
  const rows = await t.platform.query(
    `SELECT shop_id, feature, payer, sum(calls)::bigint AS calls, sum(usd) AS usd
       FROM platform.ai_usage
      WHERE day >= ($1 || '-01')::date AND day < (($1 || '-01')::date + interval '1 month') AND feature <> $2
      GROUP BY shop_id, feature, payer`,
    [month, LAB_FEATURE],
  );
  return rows.map((r: any) => ({
    shopId: Number(r.shop_id),
    feature: ((AI_FEATURES as readonly string[]).includes(r.feature) ? r.feature : 'other') as AiFeature,
    payer: (r.payer === 'shop' ? 'shop' : 'pilotix') as AiPayer,
    calls: Number(r.calls) || 0,
    usd: Number(r.usd) || 0,
  }));
}

/** What Pilot AI's own work cost in the month (the test chat and the lessons chat of the control room): Pilotix's. */
export async function aiLabOfMonth(t: Tenancy, month: string): Promise<{ calls: number; usd: number }> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('mois invalide');
  const r = await t.platform
    .query(
      `SELECT coalesce(sum(calls), 0)::bigint AS calls, coalesce(sum(usd), 0) AS usd FROM platform.ai_usage
        WHERE feature = $2 AND day >= ($1 || '-01')::date AND day < (($1 || '-01')::date + interval '1 month')`,
      [month, LAB_FEATURE],
    )
    .catch(() => [{ calls: 0, usd: 0 }]);
  return { calls: Number(r[0]?.calls) || 0, usd: Number(r[0]?.usd) || 0 };
}

/** The first day anything was counted (the counter started with this version). */
export async function aiUsageSince(t: Tenancy): Promise<string | null> {
  const r = await t.platform.query(`SELECT min(day)::text AS d FROM platform.ai_usage`);
  return r[0]?.d ?? null;
}

// ---------------------------------------------------------------- the owner's billing rate (DA for 1 $)
const BILL_ROW = 'ai_bill';
export type AiBill = { rate: number };

export async function aiBill(t: Tenancy): Promise<AiBill> {
  const r = await t.platform.query(`SELECT value FROM platform.settings WHERE key = $1`, [BILL_ROW]);
  const rate = Number(r[0]?.value?.rate) || 0;
  return { rate: rate > 0 ? rate : 0 };
}

export async function saveAiBill(t: Tenancy, b: AiBill): Promise<AiBill> {
  const rate = Math.min(Math.max(Number(b.rate) || 0, 0), 10_000);
  await t.platform.query(
    `INSERT INTO platform.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [BILL_ROW, JSON.stringify({ rate })],
  );
  return { rate };
}

/** Which company an AI line was paid to, from its model's name (« gemini:… », « openai:… », the rest is Claude). */
export const AI_PROVIDERS = ['claude', 'openai', 'gemini', 'higgsfield'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
const PROVIDER_SQL = `CASE WHEN model LIKE 'gemini:%' THEN 'gemini' WHEN model LIKE 'openai:%' THEN 'openai' WHEN model LIKE 'higgsfield:%' THEN 'higgsfield' ELSE 'claude' END`;

/**
 * What each AI company cost, day by day for the last `days` days (Algeria's days), Pilotix's part and the part paid by
 * shops with their own keys apart; with today and this month's totals.
 */
export async function aiProviderSpend(t: Tenancy, days = 30) {
  const rows = await t.platform
    .query<{ provider: string; day: string; payer: string; calls: unknown; usd: unknown }>(
      `SELECT ${PROVIDER_SQL} AS provider, to_char(day, 'YYYY-MM-DD') AS day, payer, sum(calls) AS calls, sum(usd) AS usd
         FROM platform.ai_usage
        WHERE day > (now() AT TIME ZONE 'Africa/Algiers')::date - $1::int
        GROUP BY 1, 2, 3`,
      [Math.max(days, 31)],
    )
    .catch(() => []);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Algiers' }).format(new Date());
  const month = today.slice(0, 7);
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const out = {} as Record<AiProvider, { today: number; month: number; days30: number; calls30: number; shopsOwn30: number; byDay: Record<string, number> }>;
  for (const p of AI_PROVIDERS) out[p] = { today: 0, month: 0, days30: 0, calls30: 0, shopsOwn30: 0, byDay: {} };
  for (const r of rows) {
    const p = (AI_PROVIDERS as readonly string[]).includes(r.provider) ? (r.provider as AiProvider) : 'claude';
    const usd = Number(r.usd) || 0;
    if (r.payer !== 'pilotix') {
      if (r.day >= from) out[p].shopsOwn30 += usd;
      continue;
    }
    if (r.day === today) out[p].today += usd;
    if (r.day.startsWith(month)) out[p].month += usd;
    if (r.day < from) continue;
    out[p].days30 += usd;
    out[p].calls30 += Number(r.calls) || 0;
    out[p].byDay[r.day] = (out[p].byDay[r.day] ?? 0) + usd;
  }
  return { today, days, providers: out };
}
