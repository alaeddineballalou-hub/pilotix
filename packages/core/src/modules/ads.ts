// Publicité (marketer): Meta spend face to the shop's real orders, with Pilotix's own Meta connection.
// On the server, results come from Meta through ctx.server.meta('insights') (see ../meta.ts) and are stored in
// adsets / ads / ad_insights / ad_daily; in the browser demo (no ctx.server) the seeded tables are used as they are.
//
// Attribution rules (documented here, shown in the page notes):
//  - An order belongs to a product by its FIRST product line (non-upsell first), as in the original
//    ("comptées pour le produit commandé au départ"). Duplicates are not counted as orders.
//  - Ad sets are linked to products by the marketer ("Quel produit vend cet ad set ?"). An ad set linked to several
//    products splits its spend equally between them.
//  - Admins / vendeurs see every ad set. A marketer only sees the ad sets assigned to him (adsets.marketer_id); his share of a
//    product's orders is his share of that product's ad spend over the period.
//  - Spend is stored in the ad account currency, in cents (adsets.currency; empty = USD). A dollar account's day is
//    turned into dinars with the rate of its month (fx_rates), or the latest earlier rate when the month has none; a
//    dinar account's day counts in dinars as it is, and in dollars with that same rate. Any other currency is taken as
//    dollars (Pilot AI › Comptes › « Tester » says so).
//  - The ads count confirmed orders only (the owner's rule, 24 Nov 2026: « in ads we count the confirmed only »). Every
//    order count the pages show (Confirmées, coût par confirmée, livrées sur confirmées, par jour, par mois) is the orders
//    the team confirmed (confirmed, or confirmed waiting for stock), on the day the order came in, like Meta's Purchase.
//    The leads (every order received) make the ratio « Qualité des leads » (Pilot Checks Q2: confirmed ÷ real leads),
//    and since 27 Nov 2026 the products table shows them: « Leads » (every order of the product, its abandoned carts
//    in it — Pilotix makes each cart an order: landing.ts › sweepAbandoned) and « Coût / lead ». The costs the rules
//    judge stay on the confirmed ones. `n` (received) stays for the rules that still read it (productAdvice, the ad
//    sets' target).
//  - An ad set's spend goes to its products by its ads (the owner's choice, 27 Nov 2026): each ad's spend counts for
//    the product of the landing page it sends people to (adlinks.ts), an ad with no known page shares its spend
//    equally between the ad set's products, as before.
import { z } from 'zod';
import { Db, isoOrNull, num } from '../db';
import { bad, Ctx, forbidden, hasRole, notFound, proc } from '../rpc';
import { getSetting } from '../settings';
import { feeWilayaSql } from '../newwilayas';
import { getRaw, setRaw } from './admin';
import { leadOf } from './leadkind';
import { type CardFact, cardOf } from './adscard';
import { knownKg, ruleFee, swapFeeSql, weightRuleOf, type WeightRule } from './courierfees';
import { checkRules, checkSettings } from './pilotchecks';
import { adDaySpend, productShares } from './adlinks';
import { ADS_LIMITS, adsDeliveryRate, budgetUsed, CONF_NEEDS_REASON, FOLLOW_ON_ROAD } from '@pilotix/shared';

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Ym = z.string().regex(/^\d{4}-\d{2}$/);
const SYNC_KEY = 'ads_last_sync';
const SYNC_EVERY_MS = 30 * 60_000;
/** Meta still moves purchases into a day for a week (the 7-day click): read this many days after it, a day is final */
const SETTLED_DAYS = 8;
/** how far back the night job looks for days a cut left out */
const HEAL_DAYS = 35;
/** the marks kept (a period is 400 days at most) */
const MARKS_DAYS = 430;

export const isOwner = (ctx: Ctx) => hasRole(ctx.session, 'vendeur');
/** A marketer partner's person given some products only (the store chose them): those products, else null. */
const givenProducts = (ctx: Ctx): Set<number> | null => (ctx.session.profile.agencyId && ctx.session.profile.agencyProducts ? new Set(ctx.session.profile.agencyProducts) : null);
/**
 * May this person see this ad set's numbers? A marketer partner's person: only ad sets on the products the store gives
 * (all of them; one not linked to a product yet too, to link it). A product the store takes back takes its ad sets'
 * numbers with it, even if they are still in the person's name.
 */
export function adsetInScope(ctx: Ctx): (s: { productIds: number[] }) => boolean {
  const g = givenProducts(ctx);
  return (s) => !g || s.productIds.every((p) => g.has(p));
}
/**
 * A marketer partner's chief (or manager) inside the store: the partner's id — they see the ad sets of every person of
 * their team here, not only their own. null for anyone else.
 */
export function partnerLead(ctx: Ctx): number | null {
  const p = ctx.session.profile;
  if (p.agencyId === null || p.agencyId === undefined || !p.agencyLead || !p.roles.includes('marketer')) return null;
  const n = Number(p.agencyId);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
/**
 * A marketing agency's chef inside the store (agencywork.ts › marketerChefCtx): the people of his tree here (their ids
 * in this store), whose ad sets he leads — never the rest of the team's. null: the partner's chief (every person of
 * the partner), or not a partner's chef at all.
 */
export function partnerTeam(ctx: Ctx): number[] | null {
  if (partnerLead(ctx) === null) return null;
  const t = ctx.session.profile.agencyTeam;
  return Array.isArray(t) ? t.map(Number).filter((x) => Number.isSafeInteger(x) && x > 0) : null;
}
/** Algiers midnight of a YYYY-MM-DD day, as ISO (UTC+1). */
export const dayStart = (d: string) => new Date(Date.parse(d + 'T00:00:00Z') - 3_600_000).toISOString();
export const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
/** Dates are selected as text (day::text) so no time zone can shift them. */
const dayStr = (v: unknown) => String(v).slice(0, 10);
const div = (a: number, b: number) => (b ? a / b : null);

/** the day in Algiers (UTC+1) */
const algDay = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 10);

// ---------------------------------------------------------------- Meta sync (server only)
/**
 * What was read from Meta: the last read (`at`, the widest span), and since 18 Dec 2026 each day's own last read
 * (`days`; « …|p »: an ad account did not answer then) with the ad accounts read. Before, one day read marked the whole
 * span as fresh: the days missed while the link was cut (15 and 16 Dec 2026) stayed empty.
 */
interface SyncMarks {
  at: string;
  from: string;
  to: string;
  days?: Record<string, string>;
  accounts?: string[];
}
/**
 * Which days Meta must give (again): « fresh » (a page opened) those never read, or that Meta may still change and read
 * more than 30 minutes ago; « final » (the night job) every day not read for good yet; « gaps » (Pilote auto, every 15
 * minutes) only those never read at all.
 */
export type ReadMode = 'fresh' | 'final' | 'gaps';
function dayMissing(mark: string | undefined, day: string, now: number, mode: ReadMode): boolean {
  if (!mark) return true;
  if (mode === 'gaps') return false;
  const [at, part] = mark.split('|');
  if (!part && Date.parse(at) >= Date.parse(dayStart(addDays(day, SETTLED_DAYS)))) return false;
  return mode === 'final' || now - Date.parse(at) >= SYNC_EVERY_MS;
}
/** The part of [from, to] Meta must give (again): from the first day to read to the last one. null: everything is there. */
export function daysToRead(days: Record<string, string>, from: string, to: string, now: number, mode: ReadMode = 'fresh'): { from: string; to: string } | null {
  const today = algDay(now);
  const end = to > today ? today : to;
  let a: string | null = null;
  let b: string | null = null;
  for (let d = from; d <= end; d = addDays(d, 1)) {
    if (!dayMissing(days[d], d, now, mode)) continue;
    a ??= d;
    b = d;
  }
  return a && b ? { from: a, to: b } : null;
}
/**
 * The days' marks as they stand for these ad accounts. Saved before 18 Dec 2026 (the span alone): its days older than
 * HEAL_DAYS are taken as read, the others are read again once. An ad account ticked since: every day is read again.
 */
function marksOf(last: SyncMarks | null, accounts: string[], now: number): Record<string, string> {
  if (!last) return {};
  if (last.accounts && accounts.some((a) => !last.accounts!.includes(a))) return {};
  if (last.days) return last.days;
  const out: Record<string, string> = {};
  const stop = addDays(algDay(now), -HEAL_DAYS);
  const first = addDays(algDay(now), -MARKS_DAYS);
  for (let d = last.from > first ? last.from : first; d < stop && d <= last.to; d = addDays(d, 1)) out[d] = last.at;
  return out;
}

/** Pulls daily results from Meta into the tables. Returns null when there is no server (demo) or no connection. */
export async function syncMeta(ctx: Ctx, from: string, to: string, force = false): Promise<{ at: string; adsets: number; days: number; missing: number; why: string | null } | null> {
  if (!ctx.server) return null;
  const meta = await getSetting(ctx.db, 'meta');
  if (!meta.adAccountId || !meta.hasToken) return null;
  const last = await getRaw<SyncMarks | null>(ctx.db, SYNC_KEY, null);
  const accounts = [...new Set((meta.adAccountIds?.length ? meta.adAccountIds : [meta.adAccountId]).map((x) => String(x).replace(/^act_/, '')))].sort();
  const days = marksOf(last, accounts, ctx.now());
  // only the days that are missing, or that Meta may still change: never a whole period for one new day
  if (!force) {
    const want = daysToRead(days, from, to, ctx.now());
    if (!want) return null;
    ({ from, to } = want);
  }
  const r = (await ctx.server.meta('insights', { from, to }, ctx)) as {
    adsets: { id: string; name: string; campaign: string; status: string | null; currency?: string; accountId?: string }[];
    ads: { id: string; adsetId: string; name: string; status: string | null; isVideo: boolean }[];
    adsetDays: any[];
    adDays: any[];
    failed?: string[];
    failedWhy?: string | null;
  };
  // an ad account Meta did not let Pilotix read this time keeps its saved days: only the ad sets of the accounts read
  // are replaced (all of them when every account was read)
  const partial = !!r.failed?.length;
  const readSets = [...new Set([...r.adsets.map((s) => s.id), ...r.ads.map((a) => a.adsetId), ...r.adsetDays.map((d) => String(d.adsetId))])];
  await ctx.db.tx(async (tx) => {
    for (const s of r.adsets)
      await tx.query(
        `INSERT INTO adsets (id, name, campaign, status, currency, account_id, updated_at) VALUES ($1,$2,$3,$4,$5,$6,now())
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, campaign = EXCLUDED.campaign, status = EXCLUDED.status,
           currency = coalesce(EXCLUDED.currency, adsets.currency), account_id = coalesce(EXCLUDED.account_id, adsets.account_id), updated_at = now()`,
        [s.id, s.name, s.campaign, s.status, s.currency ?? null, s.accountId ?? null],
      );
    for (const a of r.ads)
      await tx.query(
        `INSERT INTO ads (id, adset_id, name, status, is_video, updated_at) VALUES ($1,$2,$3,$4,$5,now())
         ON CONFLICT (id) DO UPDATE SET adset_id = EXCLUDED.adset_id, name = EXCLUDED.name, status = EXCLUDED.status, is_video = EXCLUDED.is_video, updated_at = now()`,
        [a.id, a.adsetId, a.name, a.status, a.isVideo],
      );
    if (partial) {
      await tx.query('DELETE FROM ad_insights WHERE day BETWEEN $1 AND $2 AND adset_id = ANY($3)', [from, to, readSets]);
      await tx.query('DELETE FROM ad_daily WHERE day BETWEEN $1 AND $2 AND adset_id = ANY($3)', [from, to, readSets]);
    } else {
      await tx.query('DELETE FROM ad_insights WHERE day BETWEEN $1 AND $2', [from, to]);
      await tx.query('DELETE FROM ad_daily WHERE day BETWEEN $1 AND $2', [from, to]);
    }
    for (const d of r.adsetDays)
      await tx.query(
        `INSERT INTO adsets (id, name, campaign, currency, account_id) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (id) DO UPDATE SET currency = coalesce(EXCLUDED.currency, adsets.currency), account_id = coalesce(EXCLUDED.account_id, adsets.account_id)`,
        [d.adsetId, d.adsetName || d.adsetId, d.campaign || null, d.currency ?? null, d.accountId ?? null],
      );
    for (const d of r.adsetDays)
      await tx.query(
        `INSERT INTO ad_insights (day, adset_id, spend_cents, impressions, reach, clicks, lpv, purchases, video_3s, thruplays) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (day, adset_id) DO UPDATE SET spend_cents = EXCLUDED.spend_cents, impressions = EXCLUDED.impressions, reach = EXCLUDED.reach, clicks = EXCLUDED.clicks,
           lpv = EXCLUDED.lpv, purchases = EXCLUDED.purchases, video_3s = EXCLUDED.video_3s, thruplays = EXCLUDED.thruplays`,
        [d.day, d.adsetId, d.spendCents, d.impressions, d.reach, d.clicks, d.lpv, d.purchases, d.video3s, d.thruplays],
      );
    for (const d of r.adDays)
      await tx.query(
        `INSERT INTO ad_daily (day, ad_id, adset_id, spend_cents, impressions, reach, clicks, lpv, purchases, video_3s, thruplays) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (day, ad_id) DO UPDATE SET spend_cents = EXCLUDED.spend_cents, impressions = EXCLUDED.impressions, reach = EXCLUDED.reach, clicks = EXCLUDED.clicks,
           lpv = EXCLUDED.lpv, purchases = EXCLUDED.purchases, video_3s = EXCLUDED.video_3s, thruplays = EXCLUDED.thruplays`,
        [d.day, d.adId, d.adsetId, d.spendCents, d.impressions, d.reach, d.clicks, d.lpv, d.purchases, d.video3s, d.thruplays],
      );
  });
  const at = new Date(ctx.now()).toISOString();
  const today = algDay(ctx.now());
  const kept = addDays(today, -MARKS_DAYS);
  const marks: Record<string, string> = Object.fromEntries(Object.entries(days).filter(([d]) => d >= kept));
  for (let d = from < kept ? kept : from; d <= to && d <= today; d = addDays(d, 1)) marks[d] = partial ? `${at}|p` : at;
  const span = last ? { from: last.from < from ? last.from : from, to: last.to > to ? last.to : to } : { from, to };
  await setRaw(ctx.db, SYNC_KEY, { at, ...span, days: marks, accounts } satisfies SyncMarks);
  return { at, adsets: r.adsets.length, days: r.adsetDays.length, missing: r.failed?.length ?? 0, why: r.failedWhy ?? null };
}

/** Where an automatic reading starts: `from`, or the oldest day a cut left out (35 days back at most). */
export async function syncFrom(ctx: Ctx, from: string, mode: ReadMode): Promise<string> {
  const last = await getRaw<SyncMarks | null>(ctx.db, SYNC_KEY, null);
  const today = algDay(ctx.now());
  const gap = daysToRead(marksOf(last, last?.accounts ?? [], ctx.now()), addDays(today, 1 - HEAL_DAYS), today, ctx.now(), mode);
  return gap && gap.from < from ? gap.from : from;
}

const REACH_KEY = 'ads_reach';
/** the windows kept (one a period and an ad account) */
const REACH_KEPT = 24;
export interface Reach {
  at: string;
  /** people reached, by ad set and by ad */
  sets: Record<string, number>;
  ads: Record<string, number>;
}
/**
 * How many people Meta reached over a whole window, as Meta counts them: somebody who saw an ad on three days is one
 * person. The daily reach added up counts three, so until 18 Dec 2026 the frequency was too low (1.21 here, 1.76 at
 * Meta) and so was the hook (3 s views ÷ people). Kept 30 minutes, for good once the window is settled. null: the demo
 * (it has no Meta), or Meta did not answer and nothing was kept: not known. `adset`: that ad set and its ads alone.
 */
export async function reachOf(ctx: Ctx, from: string, to: string, account: string | null, adset: string | null = null): Promise<Reach | null> {
  if (!ctx.server) return null;
  const today = algDay(ctx.now());
  const end = to > today ? today : to;
  if (end < from) return null;
  const key = `${adset ? `s${adset}` : (account ?? 'all')}|${from}|${end}`;
  const all = await getRaw<Record<string, Reach>>(ctx.db, REACH_KEY, {});
  const have = all[key] ?? null;
  if (have && (ctx.now() - Date.parse(have.at) < SYNC_EVERY_MS || Date.parse(have.at) >= Date.parse(dayStart(addDays(end, SETTLED_DAYS))))) return have;
  const meta = await getSetting(ctx.db, 'meta');
  if (!meta.adAccountId || !meta.hasToken) return have;
  try {
    const r = (await ctx.server.meta('reach', { from, to: end, account, adset }, ctx)) as { sets?: Record<string, number>; ads?: Record<string, number> } | null;
    if (!r?.sets || !r.ads) return have;
    const now: Reach = { at: new Date(ctx.now()).toISOString(), sets: r.sets, ads: r.ads };
    const kept = Object.entries({ ...(await getRaw<Record<string, Reach>>(ctx.db, REACH_KEY, {})), [key]: now })
      .sort((a, b) => b[1].at.localeCompare(a[1].at))
      .slice(0, REACH_KEPT);
    await setRaw(ctx.db, REACH_KEY, Object.fromEntries(kept));
    return now;
  } catch {
    // Meta does not answer: the last count of this window, else nothing (never a wrong one)
    return have;
  }
}

// ---------------------------------------------------------------- data access
export interface AdsetRow {
  id: string;
  name: string;
  campaign: string | null;
  status: string | null;
  productIds: number[];
  /** Lancer une pub › a group: the group of Landing pages › Groupes it sells (its products are the group's) */
  groupId: number | null;
  marketerId: number | null;
  marketerName: string | null;
  /** its products (or group) follow the landing pages its ads send people to (adlinks.ts): never chosen by hand */
  linkAuto: boolean;
  /** the Meta ad account it comes from (digits, no act_); null = not read since 7 Dec 2026 */
  accountId: string | null;
}

export async function visibleAdsets(ctx: Ctx, marketerId?: number | null): Promise<AdsetRow[]> {
  const mine = !isOwner(ctx);
  // a marketer partner's chief: every ad set of the partner's people (one of its pyramid's chefs: his tree's only)
  const lead = mine ? partnerLead(ctx) : null;
  const team = mine ? partnerTeam(ctx) : null;
  const who = mine ? (lead ? null : ctx.session.profile.id) : marketerId ?? null;
  const rows = await ctx.db.query(
    `SELECT a.*, p.name AS marketer_name FROM adsets a LEFT JOIN profiles p ON p.id = a.marketer_id
     WHERE ($1::bigint IS NULL OR a.marketer_id = $1) AND ($2::bigint IS NULL OR p.agency_id = $2) AND ($3::bigint[] IS NULL OR a.marketer_id = ANY($3::bigint[])) ORDER BY a.name`,
    [who, lead, team],
  );
  return rows
    .map((r: any) => ({
      id: String(r.id),
      name: r.name,
      campaign: r.campaign,
      status: r.status,
      productIds: (r.product_ids ?? []).map(num),
      groupId: r.group_id === null || r.group_id === undefined ? null : num(r.group_id),
      marketerId: r.marketer_id === null ? null : num(r.marketer_id),
      marketerName: r.marketer_name ?? null,
      linkAuto: !!r.link_auto,
      accountId: r.account_id ? String(r.account_id).replace(/^act_/, '') : null,
    }))
    .filter(mine ? adsetInScope(ctx) : () => true);
}

/**
 * The ad account Publicité shows: only its ad sets count (nothing = the main one; 'all' or no account = every one).
 * `scope`: the suffix of a closed month's key for it (none when the shop has one ad account or shows them all, so the
 * months closed before 7 Dec 2026 stay where they were).
 */
async function pickAccount(db: Db, accountId: string | null | undefined) {
  const meta = await getSetting(db, 'meta');
  const accounts = await adAccounts(db, meta);
  const main = String(meta.adAccountId ?? '').replace(/^act_/, '');
  const pick = accountId === 'all' ? null : accountId ? accountId.replace(/^act_/, '') : accounts.length ? main || accounts[0].id : null;
  return { accounts, pick, scope: pick && accounts.length > 1 ? `:a${pick}` : '' };
}

/** An ad this person sees, with the product its page sells (its ad set's only product when the page is not known). */
export interface AdIn {
  id: string;
  name: string;
  status: string | null;
  isVideo: boolean;
  adsetId: string;
  adset: string;
  campaign: string | null;
  productId: number | null;
}
/** The ads of the ad sets this person sees, of the ad account picked: a product's (as in productAds), a campaign's. */
export async function adsIn(ctx: Ctx, i: { accountId?: string | null; marketerId?: number | null; productId?: number | null; campaign?: string | null }): Promise<AdIn[]> {
  const acct = await accountSets(ctx.db, i.accountId);
  const sets = new Map((await visibleAdsets(ctx, i.marketerId)).filter(acct.has).map((s) => [s.id, s]));
  if (!sets.size) return [];
  const rows = await ctx.db.query('SELECT id, name, status, is_video, adset_id, link_product_id, link_group_id FROM ads WHERE adset_id = ANY($1)', [[...sets.keys()]]);
  const out: AdIn[] = [];
  for (const r of rows) {
    const s = sets.get(String(r.adset_id))!;
    const link = r.link_product_id === null || r.link_product_id === undefined ? null : num(r.link_product_id);
    const loose = link === null && (r.link_group_id === null || r.link_group_id === undefined);
    if (i.productId && link !== i.productId && !(loose && s.productIds.includes(i.productId))) continue;
    if (i.campaign && s.campaign !== i.campaign) continue;
    out.push({ id: String(r.id), name: String(r.name), status: r.status ?? null, isVideo: !!r.is_video, adsetId: s.id, adset: s.name, campaign: s.campaign, productId: link ?? (loose && s.productIds.length === 1 ? s.productIds[0] : null) });
  }
  return out;
}

/**
 * The same choice, and which ad sets it holds. An ad set whose account is not known: kept while the shop has one ad
 * account, or before Meta was read again (no ad set knows its account yet: else the page would be empty); with several,
 * it is an unticked account's. With no account given: the main one, the only one Pilotix's own buttons and Pilote auto
 * touch (« Look only » for the others, the owner, 7 Dec 2026).
 */
export async function accountSets(db: Db, accountId?: string | null) {
  const { accounts, pick } = await pickAccount(db, accountId);
  const labeled = (await db.query('SELECT 1 FROM adsets WHERE account_id IS NOT NULL LIMIT 1')).length > 0;
  return { accounts, pick, has: (s: { accountId: string | null }) => pick === null || s.accountId === pick || (!s.accountId && (accounts.length <= 1 || !labeled)) };
}

/** The shop's ad accounts with their names (Pilot AI › Comptes), main one first. */
async function adAccounts(db: Db, meta: { adAccountId: string; adAccountIds?: string[] }): Promise<{ id: string; name: string }[]> {
  const ids = [...new Set((meta.adAccountIds?.length ? meta.adAccountIds : meta.adAccountId ? [meta.adAccountId] : []).map((x) => String(x).replace(/^act_/, '')))];
  const v = (await getRaw<any>(db, 'social_ads', null)) ?? {};
  const named = new Map<string, string>((Array.isArray(v.accounts) ? v.accounts : []).map((x: any) => [String(x.adAccountId).replace(/^act_/, ''), String(x.name ?? '')]));
  return ids.map((id) => ({ id, name: named.get(id) || id }));
}

/** DZD per USD for each month (latest earlier rate when a month has none). */
export async function fxTable(db: Db): Promise<(ym: string) => number | null> {
  const rows = (await db.query('SELECT ym, rate FROM fx_rates ORDER BY ym')).map((r: any) => ({ ym: String(r.ym), rate: Number(r.rate) }));
  return (ym: string) => {
    let best: number | null = null;
    for (const r of rows) if (r.ym <= ym) best = r.rate;
    return best ?? rows[0]?.rate ?? null;
  };
}

/**
 * A day's spend in dollar cents, from what is stored (cents in the ad account's own currency): a dinar account's spend
 * is divided by the dollar rate of its month and kept in dinars as it is (dzdCents); no rate at all yet: its dollars are
 * not known (0, noRate). Any other currency is taken as dollars.
 */
export function daySpend(fx: (ym: string) => number | null, day: string, cents: number, currency: string | null | undefined): { spendCents: number; dzdCents: number | null; noRate: boolean } {
  if (String(currency ?? '').toUpperCase() !== 'DZD') return { spendCents: cents, dzdCents: null, noRate: false };
  const rate = fx(day.slice(0, 7));
  // not rounded: × the same rate gives the dinars back exactly (marketers' pay, month by month)
  return { spendCents: rate ? cents / rate : 0, dzdCents: cents, noRate: !rate && cents > 0 };
}

export interface DayRow {
  day: string;
  adsetId: string;
  /** dollar cents */
  spendCents: number;
  /** a dinar ad account: the day's spend in dinar cents, as Meta gave it (a dollar account: null, it is × the month's rate) */
  dzdCents?: number | null;
  /** a dinar ad account's day with spend and no dollar rate at all yet */
  noRate?: boolean;
  impressions: number;
  reach: number;
  clicks: number;
  lpv: number;
  purchases: number;
  video3s: number;
  thruplays: number;
}
export async function insights(db: Db, ids: string[], from: string, to: string): Promise<DayRow[]> {
  if (!ids.length) return [];
  const rows = await db.query(
    'SELECT i.*, i.day::text AS dtext, s.currency FROM ad_insights i LEFT JOIN adsets s ON s.id = i.adset_id WHERE i.adset_id = ANY($1) AND i.day BETWEEN $2 AND $3 ORDER BY i.day',
    [ids, from, to],
  );
  const fx = rows.some((r: any) => String(r.currency ?? '').toUpperCase() === 'DZD') ? await fxTable(db) : () => null;
  return rows.map((r: any) => ({
    day: dayStr(r.dtext),
    adsetId: String(r.adset_id),
    ...daySpend(fx, dayStr(r.dtext), num(r.spend_cents), r.currency),
    impressions: num(r.impressions),
    reach: num(r.reach),
    clicks: num(r.clicks),
    lpv: num(r.lpv),
    purchases: num(r.purchases),
    video3s: num(r.video_3s),
    thruplays: num(r.thruplays),
  }));
}

/** What moneyOf reads of each order (on `o`, an order of the `sales` view). */
const MONEY_COLS = `o.id, o.ref, o.created_at, o.conf_status, o.follow_status, o.total, o.delivery_cost, o.has_upsell, o.company_id, o.wilaya_id,
            (SELECT COALESCE(sum(i.qty * i.purchase_price), 0) FROM order_items i WHERE i.order_id = o.id) AS achat,
            (SELECT COALESCE(sum(i.qty), 0) FROM order_items i WHERE i.order_id = o.id) AS qty,
            -- the return fee the company itself counted (its API: price + weight fee), else its price list
            COALESCE(
              CASE WHEN o.courier_fees->>'ret' IS NOT NULL
                   THEN (o.courier_fees->>'ret')::numeric + COALESCE((o.courier_fees->>'weight')::numeric, (o.courier_fees->>'estRet')::numeric, 0) END,
              (SELECT df.return_fee FROM delivery_fees df WHERE df.company_id = o.company_id AND df.wilaya_id = ${feeWilayaSql('o.company_id', 'o.wilaya_id')}), 0) AS return_fee,
            -- a return priced by the price list: the weight declared, for the company's « Surpoids » on the return
            CASE WHEN o.follow_status IN ('returned', 'lost') AND o.courier_fees->>'ret' IS NULL AND o.livreur_id IS NULL
                 THEN (SELECT COALESCE(sum(p.weight_kg * i.qty), 0) FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = o.id) END AS ret_kg,
            -- a cancel's last note: an attack (no answer after N calls, « n'a pas commandé ») or a real client's no
            CASE WHEN o.conf_status = 'cancelled'
                 THEN (SELECT e.note FROM order_events e WHERE e.order_id = o.id AND e.kind = 'conf_status' ORDER BY e.at DESC, e.id DESC LIMIT 1) END AS conf_note,
            -- a parcel its company gave to another customer: its swap fee, counted here like a return fee
            ${swapFeeSql()} AS swap_fee,
            -- an abandoned cart (carts.ts): one of the leads, said apart in the products table (older orders: their source)
            (o.came IN ('abandoned', 'recovered') OR (o.came IS NULL AND o.source ~ '·\\s*abandonnée$')) AS is_cart,
            o.courier_fees AS cf`;

/** Orders by their first product, for some products, created in [from, to] (Algiers days). */
export async function ordersOf(db: Db, productIds: number[], from: string, to: string) {
  if (!productIds.length) return [];
  const rows = await db.query(
    `WITH firsts AS (
       SELECT DISTINCT ON (i.order_id) i.order_id, i.product_id FROM order_items i ORDER BY i.order_id, i.is_upsell, i.id
     )
     SELECT ${MONEY_COLS}, f.product_id, o.utm->>'g' AS g
     FROM sales o JOIN firsts f ON f.order_id = o.id
     WHERE f.product_id = ANY($1) AND o.created_at >= $2 AND o.created_at < $3 AND o.conf_status <> 'duplicate'`,
    [productIds, dayStart(from), dayStart(addDays(to, 1))],
  );
  return withReturnWeight(db, rows);
}

/**
 * The duplicates (« doublon ») among the orders of these products (first product, the period): left out of the money and
 * of « Leads », but a bad lead for « Qualité » (the owner, 10 Dec 2026: « yes », doublons count as bad, as in
 * Confirmation › Statistiques). With `g`: the group page an order came from.
 */
export async function dupsOf(db: Db, productIds: number[], from: string, to: string): Promise<{ id: number; product_id: number; g: string | null; ref: string | null; created_at: string }[]> {
  if (!productIds.length) return [];
  return db.query(
    `WITH firsts AS (
       SELECT DISTINCT ON (i.order_id) i.order_id, i.product_id FROM order_items i ORDER BY i.order_id, i.is_upsell, i.id
     )
     SELECT o.id, f.product_id, o.utm->>'g' AS g, o.ref, o.created_at
     FROM sales o JOIN firsts f ON f.order_id = o.id
     WHERE f.product_id = ANY($1) AND o.created_at >= $2 AND o.created_at < $3 AND o.conf_status = 'duplicate'`,
    [productIds, dayStart(from), dayStart(addDays(to, 1))],
  );
}

/** The same rows as ordersOf, for the orders `where` picks (SQL on `o`, its parameters from $1); `extra`: more columns. */
export async function moneyRows(db: Db, where: string, params: unknown[], extra = '') {
  return withReturnWeight(db, await db.query(`SELECT ${MONEY_COLS}${extra} FROM sales o WHERE (${where}) AND o.conf_status <> 'duplicate'`, params));
}

async function withReturnWeight(db: Db, rows: any[]) {
  // the companies' « Surpoids » (Tarifs): it is taken on the return too, as on the delivery (in its cost already)
  if (rows.some((o: any) => o.ret_kg !== null && o.ret_kg !== undefined && o.company_id)) {
    const rules = new Map<number, { kind: string; rule: WeightRule }>();
    for (const c of await db.query('SELECT id, kind, config FROM delivery_companies')) rules.set(num(c.id), { kind: c.kind, rule: weightRuleOf(c.kind, c.config) });
    for (const o of rows) {
      const c = o.company_id ? rules.get(num(o.company_id)) : undefined;
      if (o.ret_kg === null || o.ret_kg === undefined || !c?.rule.onReturn) continue;
      o.return_fee = num(o.return_fee) + ruleFee(c.kind, c.rule, knownKg(o.cf, o.ret_kg));
    }
  }
  return rows;
}

// ---------------------------------------------------------------- money
export interface Money {
  n: number; // orders received (leads): the products table's « Leads », and the rules that still read it
  /** duplicates, not in `n`: a bad lead for « Qualité » ((n − att) ÷ (n + dup)), the products table only */
  dup?: number;
  /** abandoned carts among the leads (`n`): « dont X paniers » */
  cart?: number;
  c: number; // confirmed (confirmed, or confirmed waiting for stock): what the ads count
  /** cancelled by a real client: « Qualité des leads » = c ÷ (c + ref) */
  ref: number;
  /** attacks (fake, wrong number, no answer after N calls, « n'a pas commandé »): never a real lead, never the team */
  att: number;
  /** the attacks' order numbers (the products table's « Fake », pressed: the list), at most ATT_REFS_MAX */
  attRefs?: string[];
  d: number; // delivered
  /** « Retour »: back, lost, or on its way back (« Retour en cours », the owner 12 Dec 2026); its fee counts once back */
  r: number;
  enRoute: number; // on the road to the customer (not counted yet)
  /** « En cours »: confirmed and not finished yet — in the depot or on the road, never a cancelled order nor a return */
  run?: number;
  /** confirmed, then cancelled before it was delivered (most of them: the parcel given to another customer, a swap) */
  gone?: number;
  x?: number; // cancelled (by the customer or as fake / wrong number)
  /** parcels their company gave to another customer (swap): their swap fee is in `ret`, like a return fee */
  sw?: number;
  qty: number;
  rev: number;
  achat: number;
  liv: number;
  conf: number;
  ret: number;
  avant: number; // profit before ads
  pub: number; // ads (DZD)
  net: number;
}

/** A confirmed order with one of these delivery statuses is no longer « En cours » (delivered, back, on its way back, cancelled). */
const RUN_DONE = ['delivered', 'exchanged', 'returned', 'lost', 'cancelled', 'returning'];

/** An order the team confirmed (confirmed, or confirmed waiting for stock): what the ads count. A row of MONEY_COLS. */
export const confirmedOrder = (o: { conf_status: unknown; conf_note?: string | null }) => leadOf(String(o.conf_status), o.conf_note ?? null) === 'confirmed';

export type PayPlans = Awaited<ReturnType<typeof getSetting<'payPlans'>>>;

/** Profit of a set of orders, line by line (the original "Bénéfice réel · ligne par ligne"). share = fraction counted (marketer share). */
export async function moneyOf(db: Db, orders: any[], pubDzd: number, share = 1, payPlans?: PayPlans): Promise<Money> {
  // (called once a day or once an ad: the caller reads the pay plans one time)
  const plans = payPlans ?? (await getSetting(db, 'payPlans'));
  const attRefs: string[] = [];
  let n = 0, cart = 0, run = 0, gone = 0, c = 0, ref = 0, att = 0, d = 0, r = 0, x = 0, sw = 0, enRoute = 0, qty = 0, rev = 0, achat = 0, liv = 0, conf = 0, ret = 0;
  for (const o of orders) {
    n++;
    if (o.is_cart === true) cart++;
    // what became of the lead (Confirmation › Statistiques' own rule): confirmed, refused by a real client, an attack
    const lead = leadOf(String(o.conf_status), o.conf_note ?? null);
    if (lead === 'confirmed') c++;
    // « En cours » (the owner, 27 Nov 2026: « to know how much is still delivering »): confirmed, not delivered yet,
    // not cancelled, not on its way back
    if (lead === 'confirmed' && o.follow_status === 'cancelled') gone++;
    else if (lead === 'confirmed' && !RUN_DONE.includes(String(o.follow_status ?? ''))) run++;
    else if (lead === 'refused') ref++;
    else if (lead === 'attack') {
      att++;
      if (o.ref && attRefs.length < ATT_REFS_MAX) attRefs.push(String(o.ref));
    }
    const fs = o.follow_status as string | null;
    if (fs === 'delivered' || fs === 'exchanged') {
      d++;
      qty += num(o.qty);
      rev += num(o.total);
      achat += num(o.achat);
      liv += num(o.delivery_cost);
      conf += (num(o.total) >= plans.agent.threshold ? plans.agent.above : plans.agent.below) + (o.has_upsell ? plans.agent.upsellBonus : 0);
    } else if (fs === 'returned' || fs === 'lost' || fs === 'returning') {
      // « Retour »: back, lost, or on its way back (« Retour en cours »: never « en route », the owner 12 Dec 2026);
      // its return fee counts once the parcel is back
      r++;
      if (fs !== 'returning') ret += num(o.return_fee);
    } else if (fs === 'cancelled' || (CONF_NEEDS_REASON as readonly string[]).includes(o.conf_status)) {
      x++;
      // its parcel given to another customer: the swap fee, like a return fee (the owner's rule, 25 Nov 2026)
      if (num(o.swap_fee) > 0) {
        sw++;
        ret += num(o.swap_fee);
      }
    } else if (fs && (FOLLOW_ON_ROAD as readonly string[]).includes(fs)) enRoute++;
  }
  const k = (v: number) => Math.round(v * share);
  const m = { n: k(n), cart: k(cart), run: k(run), gone: k(gone), c: k(c), ref: k(ref), att: k(att), d: k(d), r: k(r), x: k(x), sw: k(sw), enRoute: k(enRoute), qty: k(qty), rev: k(rev), achat: k(achat), liv: k(liv), conf: k(conf), ret: k(ret) };
  const avant = m.rev - m.achat - m.liv - m.conf - m.ret;
  const pub = Math.round(pubDzd);
  return { ...m, attRefs, avant, pub, net: avant - pub };
}

/**
 * What the graph of Publicité › Pro reads of one day, one product or one ad: the counts and dinars its rates are made
 * from (adsKpis.ts), never a rate already divided, so days added into a week keep a right rate.
 */
export interface OrderFacts {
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
export const NO_FACTS = (): OrderFacts => ({ n: 0, dup: 0, att: 0, c: 0, ref: 0, d: 0, r: 0, run: 0, ret: 0, avant: 0 });
/** Adds a set of orders' money to `f`; `share`: a marketer's part of them (not rounded: the days add up to the total). */
export function addFacts(f: OrderFacts, m: Money, share = 1): OrderFacts {
  for (const k of ['n', 'att', 'c', 'ref', 'd', 'r', 'ret', 'avant'] as const) f[k] += m[k] * share;
  f.dup += (m.dup ?? 0) * share;
  f.run += (m.run ?? 0) * share;
  return f;
}
/** The Algiers day an order came in. */
export const orderDay = (createdAt: unknown) => algDay(new Date(createdAt as string).getTime());

/** How many fake order numbers a product row carries (the list behind its « Fake »). */
export const ATT_REFS_MAX = 50;

// ---------------------------------------------------------------- advice and diagnostics (simple rules)
export type Advice = { k: 'scale' | 'keep' | 'price' | 'cutdel' | 'cut' | 'loss' | 'wait'; tone: 'ok' | 'mid' | 'bad' | 'off' };
/**
 * Product advice, same rule as the original "Que faire ?":
 *  - fewer than 15 orders or 5 delivered → wait (not enough data);
 *  - profit before ads <= 0 → loss (cut: the product loses money even without ads);
 *  - ratio = cost per order ÷ profit before ads per order: <= 0.7 → scale ("Augmenter le budget"); <= 1 → keep;
 *  - above 1: delivery rate < 35 % → cut (too few delivered); price rise needed <= 15 % of the price → raise the price; else cut.
 */
export function productAdvice(m: Money, unitPrice: number | null): Advice & { ratio: number | null; rise: number | null } {
  const { n, d } = m;
  if (n < 15 || d < 5) return { k: 'wait', tone: 'off', ratio: null, rise: null };
  if (m.avant <= 0) return { k: 'loss', tone: 'bad', ratio: null, rise: null };
  const cpo = m.pub / n;
  const cap = m.avant / n;
  const ratio = cpo / cap;
  const piecesPerDelivered = m.qty && d ? Math.max(1, m.qty / d) : 1;
  const rise = cpo > cap ? Math.ceil((((cpo - cap) * n) / d / piecesPerDelivered) / 100) * 100 : 0;
  if (ratio <= 0.7) return { k: 'scale', tone: 'ok', ratio, rise };
  if (ratio <= 1) return { k: 'keep', tone: 'mid', ratio, rise };
  if (d / n < 0.35) return { k: 'cutdel', tone: 'bad', ratio, rise };
  if (unitPrice && rise / unitPrice <= 0.15) return { k: 'price', tone: 'mid', ratio, rise };
  return { k: 'cut', tone: 'bad', ratio, rise };
}

export type DiagKey = 'scale' | 'cut' | 'part' | 'hook' | 'fatigue' | 'audience' | 'page' | 'wait' | 'ok' | 'off' | 'trim' | 'deliver' | 'confirm';
export interface Diag {
  k: DiagKey;
  tone: 'ok' | 'mid' | 'bad' | 'off';
  /** measured values used by the rule (for the explanation shown in the page) */
  v: Record<string, number | null>;
  /** « part »: the products of this ad set that lose (the others do not) */
  names?: string[];
}
/** What the ad set rules need beside Meta's days (diagFacts, below). A field left out: judged on the days alone, as the demo. */
export interface DiagFacts {
  /** people reached over the last 7 days, as Meta counts them (reachOf); null: not known, no rule reads the frequency */
  reach?: number | null;
  /**
   * its videos alone: 3 s views, impressions and people over the last 7 days, and the 7 before. Meta also counts 3 s
   * views on photos, which have no hook. null: it has no video
   */
  video?: { v3: number; imp: number; reach: number | null; prevV3: number; prevImp: number } | null;
  /** full days since its first spend, and how many an ad runs before it is judged (Pilot Checks › judgeDays: 2) */
  daysOn?: number | null;
  judgeDays?: number;
  /** it spends nearly all its daily budget (its campaign's, when the campaign holds it); left out: not known */
  used?: boolean;
  /** it sells several products and only these lose */
  losers?: string[];
}
export const sumDays = (rows: DayRow[]) =>
  rows.reduce(
    (s, r) => ({ spend: s.spend + r.spendCents / 100, imp: s.imp + r.impressions, reach: s.reach + r.reach, clicks: s.clicks + r.clicks, lpv: s.lpv + r.lpv, pur: s.pur + r.purchases, v3: s.v3 + r.video3s, tp: s.tp + r.thruplays }),
    { spend: 0, imp: 0, reach: 0, clicks: 0, lpv: 0, pur: 0, v3: 0, tp: 0 },
  );

/**
 * Ad set diagnostics. Compares the last 7 days with the 7 days before (ending at `to`). Rules, first match wins:
 *  0. Pas assez de données — its first 2 full days (Pilot Checks), or < $5 spent.
 *  1. Couper — spent >= 3× the target cost per purchase (or $25 without target) with no purchase, or the product advice says cut / loss.
 *     Couper un produit — it sells several products and only some of them lose.
 *  2. Audience épuisée — frequency >= 2.5, CPM up >= 20 %, while hook and CTR held (dropped < 20 %): always the same people.
 *  3. Fatigue des vidéos — hook rate dropped >= 30 %, or CTR dropped >= 25 %, or frequency >= 2.2 with cost per purchase up >= 40 %.
 *  4. Augmenter le budget — the product advice says "scale", frequency < 2.2, and it spends nearly all its budget. A product
 *     that earns well is never told its hook or its page is bad (18 Dec 2026: one ad set got three opposite advices).
 *  5. Hook faible — fewer than 20 % of the people its videos reached watched 3 s (the owner's rule: 3 s views ÷ people).
 *  6. La page ne convertit pas — >= 100 landing page views and < 1.5 % of them buy (or < 60 % of clicks reach the page).
 *  7. Augmenter le budget — cost per purchase down >= 15 %, frequency < 2.2, nearly all its budget spent.
 *  8. otherwise: ok (stable).
 */
export function adsetDiagnostic(last: DayRow[], prev: DayRow[], product: Advice['k'] | null, targetCpa: number | null, f: DiagFacts = {}): Diag {
  const a = sumDays(last);
  const b = sumDays(prev);
  const cpa = div(a.spend, a.pur);
  const cpaPrev = div(b.spend, b.pur);
  const freq = f.reach === undefined ? div(a.imp, a.reach) : f.reach ? a.imp / f.reach : null;
  const video = f.video;
  // how many of the people reached watched 3 s (the weak hook); the drop from one week to the next: per impression, the
  // same base for both
  const hook = video === undefined ? (a.v3 ? div(a.v3, a.imp) : null) : video?.reach ? video.v3 / video.reach : null;
  const hookImp = video === undefined ? hook : video ? div(video.v3, video.imp) : null;
  const hookPrev = video === undefined ? (b.v3 ? div(b.v3, b.imp) : null) : video ? div(video.prevV3, video.prevImp) : null;
  const ctr = div(a.clicks, a.imp);
  const ctrPrev = div(b.clicks, b.imp);
  const cpm = a.imp ? (a.spend / a.imp) * 1000 : null;
  const cpmPrev = b.imp ? (b.spend / b.imp) * 1000 : null;
  const drop = (x: number | null, y: number | null) => (x !== null && y ? (y - x) / y : 0);
  const rise = (x: number | null, y: number | null) => (x !== null && y ? (x - y) / y : 0);
  const conv = div(a.pur, a.lpv);
  const lpvRate = div(a.lpv, a.clicks);
  const v = { spend: a.spend, cpa, cpaPrev, freq, hook, hookPrev, ctr, ctrPrev, cpm, cpmPrev, conv, lpvRate };
  if (f.daysOn !== undefined && f.daysOn !== null && f.daysOn < (f.judgeDays ?? 0)) return { k: 'wait', tone: 'off', v };
  if (a.spend < 5 && b.spend < 5) return { k: 'wait', tone: 'off', v };
  const limit = targetCpa ? 3 * targetCpa : 25;
  if ((a.pur === 0 && a.spend >= limit) || product === 'cut' || product === 'loss' || product === 'cutdel') return { k: 'cut', tone: 'bad', v };
  if (f.losers?.length) return { k: 'part', tone: 'bad', v, names: f.losers };
  if ((freq ?? 0) >= 2.5 && rise(cpm, cpmPrev) >= 0.2 && drop(hookImp, hookPrev) < 0.2 && drop(ctr, ctrPrev) < 0.2) return { k: 'audience', tone: 'bad', v };
  if (drop(hookImp, hookPrev) >= 0.3 || drop(ctr, ctrPrev) >= 0.25 || ((freq ?? 0) >= 2.2 && rise(cpa, cpaPrev) >= 0.4)) return { k: 'fatigue', tone: 'bad', v };
  const room = (freq ?? 0) < 2.2 && f.used !== false;
  if (product === 'scale') return room ? { k: 'scale', tone: 'ok', v } : { k: 'ok', tone: 'ok', v };
  if (hook !== null && hook < 0.2) return { k: 'hook', tone: 'mid', v };
  if ((a.lpv >= 100 && (conv ?? 0) < 0.015) || (a.clicks >= 50 && lpvRate !== null && a.lpv > 0 && lpvRate < 0.6)) return { k: 'page', tone: 'mid', v };
  if (cpa !== null && cpaPrev !== null && cpa <= cpaPrev * 0.85 && room) return { k: 'scale', tone: 'ok', v };
  return { k: 'ok', tone: 'ok', v };
}

const BAD: readonly string[] = ['cut', 'cutdel', 'loss'];
/**
 * The verdict of an ad set's products together (18 Dec 2026: it was its first product's alone). `parts`: each product's
 * advice and its share of the ad set's spend (one it barely spends on, under 10 %, does not count). All of them lose:
 * cut. Some of them: those only (`losers`), the others keep running. All of them to scale: scale. Else no verdict.
 */
export function setVerdict(parts: { productId: number; advice: Advice['k'] | null; share: number }[]): { product: Advice['k'] | null; losers: number[] } {
  const real = parts.filter((p) => p.share >= 0.1);
  const xs = real.length ? real : parts;
  const lose = xs.filter((p) => p.advice !== null && BAD.includes(p.advice));
  if (lose.length && lose.length === xs.length) return { product: lose[0].advice, losers: [] };
  if (lose.length) return { product: null, losers: lose.map((p) => p.productId) };
  const first = xs[0]?.advice ?? null;
  return { product: xs.every((p) => p.advice === first) ? first : null, losers: [] };
}

/**
 * One ad set's frequency and hook over a window, the people as Meta counts them (the demo: its days added up). The hook
 * is its videos' alone (a photo has none). Null: not known.
 */
export async function peopleRates(ctx: Ctx, adsetId: string, from: string, to: string): Promise<{ freq: number | null; hook: number | null }> {
  const live = !!ctx.server;
  const r = live ? await reachOf(ctx, from, to, null, adsetId) : null;
  const t = (await ctx.db.query('SELECT sum(impressions)::bigint AS imp, sum(reach)::bigint AS reach FROM ad_insights WHERE adset_id = $1 AND day BETWEEN $2 AND $3', [adsetId, from, to]))[0];
  const people = live ? (r?.sets[adsetId] ?? null) : num(t?.reach) || null;
  const vids = await ctx.db.query(
    `SELECT d.ad_id, sum(d.video_3s)::bigint AS v3, sum(d.reach)::bigint AS reach FROM ad_daily d JOIN ads a ON a.id = d.ad_id
      WHERE d.adset_id = $1 AND d.day BETWEEN $2 AND $3 AND a.is_video GROUP BY 1 HAVING sum(d.impressions) > 0`,
    [adsetId, from, to],
  );
  const seen = vids.map((x: any) => (live ? (r?.ads[String(x.ad_id)] ?? null) : num(x.reach) || null));
  const viewers = seen.length && seen.every((x) => x !== null) ? seen.reduce<number>((a, x) => a + (x ?? 0), 0) : null;
  return { freq: people && num(t?.imp) ? num(t.imp) / people : null, hook: viewers ? vids.reduce((a: number, x: any) => a + num(x.v3), 0) / viewers : null };
}

/** An ad set's facts for its rules, and what the page says of its budget. */
export interface SetFacts extends DiagFacts {
  daysOn: number | null;
  judgeDays: number;
  used: boolean;
  /** dollars it spends a day (its last 3 full days; null: not one full day yet) */
  perDayUsd: number | null;
}
/** What the ad set rules need beside Meta's days, for these ad sets and the week ending at `to`. */
export async function diagFacts(ctx: Ctx, ids: string[], to: string, account: string | null): Promise<Map<string, SetFacts>> {
  const out = new Map<string, SetFacts>();
  if (!ids.length) return out;
  const weekFrom = addDays(to, -6);
  const reach = await reachOf(ctx, weekFrom, to, account);
  const live = !!ctx.server;
  // the videos apart, ad by ad (the demo: its days' people added up, it has no Meta to ask)
  const ads = await ctx.db.query(
    `SELECT d.adset_id, d.ad_id, a.is_video,
            sum(d.video_3s) FILTER (WHERE d.day >= $3)::bigint AS v3, sum(d.impressions) FILTER (WHERE d.day >= $3)::bigint AS imp, sum(d.reach) FILTER (WHERE d.day >= $3)::bigint AS reach,
            sum(d.video_3s) FILTER (WHERE d.day < $3)::bigint AS v3b, sum(d.impressions) FILTER (WHERE d.day < $3)::bigint AS impb
       FROM ad_daily d JOIN ads a ON a.id = d.ad_id
      WHERE d.adset_id = ANY($1) AND d.day BETWEEN $2 AND $4 GROUP BY 1, 2, 3`,
    [ids, addDays(to, -13), weekFrom, to],
  );
  const perSet = new Map<string, any[]>();
  for (const r of ads) (perSet.get(String(r.adset_id)) ?? perSet.set(String(r.adset_id), []).get(String(r.adset_id))!).push(r);

  // the budgets: an ad set's own, else its campaign's (then what the whole campaign spends counts)
  const today = algDay(ctx.now());
  const rate = (await fxTable(ctx.db))(today.slice(0, 7));
  const B = new Map<string, { own: number | null; campaign: string | null; campaignBudget: number | null }>();
  for (const r of await ctx.db.query(
    `SELECT s.id, s.currency, s.daily_budget_cents, s.campaign_id, c.daily_budget_cents AS campaign_budget FROM adsets s LEFT JOIN ad_campaigns c ON c.id = s.campaign_id WHERE s.id = ANY($1)`,
    [ids],
  )) {
    const usd = (c: unknown) => (c === null || c === undefined ? null : String(r.currency ?? '').toUpperCase() === 'DZD' ? (rate ? num(c) / 100 / rate : null) : num(c) / 100);
    B.set(String(r.id), { own: usd(r.daily_budget_cents), campaign: r.daily_budget_cents === null && r.campaign_id ? String(r.campaign_id) : null, campaignBudget: usd(r.campaign_budget) });
  }
  const camps = [...new Set([...B.values()].map((b) => b.campaign).filter((c): c is string => !!c))];
  const sisters = new Map<string, string>(
    camps.length ? (await ctx.db.query('SELECT id, campaign_id FROM adsets WHERE campaign_id = ANY($1)', [camps])).map((r: any): [string, string] => [String(r.id), String(r.campaign_id)]) : [],
  );
  // what each spends a day: its last 3 full days (today is not over), from its first day with spend
  const last = to >= today ? addDays(today, -1) : to;
  const everyone = [...new Set([...ids, ...sisters.keys()])];
  const days = await insights(ctx.db, everyone, addDays(last, -2), last);
  const first = new Map<string, string>(
    (await ctx.db.query('SELECT adset_id, min(day)::text AS d FROM ad_insights WHERE adset_id = ANY($1) AND spend_cents > 0 GROUP BY 1', [everyone])).map((r: any): [string, string] => [String(r.adset_id), dayStr(r.d)]),
  );
  const daysFrom = (id: string, until: string) => (first.has(id) ? Math.round((Date.parse(until) - Date.parse(first.get(id)!)) / 86_400_000) : null);
  const perDay = (id: string) => {
    const k = daysFrom(id, last);
    return k === null || k < 0 ? null : days.filter((d) => d.adsetId === id).reduce((t, d) => t + d.spendCents / 100, 0) / Math.min(3, k + 1);
  };
  const judgeDays = (await checkSettings(ctx.db)).find((x) => x.key === 'judgeDays')?.v ?? 2;
  for (const id of ids) {
    const mine = perSet.get(id);
    const vids = (mine ?? []).filter((r) => r.is_video);
    const sum = (k: string) => vids.reduce((t, r) => t + num(r[k]), 0);
    // each video's own people (somebody who saw two of them counts in both); one Meta did not give: not known
    const seen = vids.filter((r) => num(r.imp) > 0).map((r) => (live ? (reach?.ads[String(r.ad_id)] ?? null) : num(r.reach)));
    const people = seen.length && seen.every((x) => x !== null) ? seen.reduce<number>((t, x) => t + (x ?? 0), 0) : null;
    const b = B.get(id);
    const campDay = b?.campaign ? [...sisters].filter(([, c]) => c === b.campaign).reduce<number | null>((t, [x]) => (perDay(x) === null ? t : (t ?? 0) + perDay(x)!), null) : null;
    const on = daysFrom(id, to > today ? today : to);
    out.set(id, {
      ...(live ? { reach: reach?.sets[id] ?? null } : {}),
      // no ad known for it (older numbers): judged on the ad set's own
      ...(mine ? { video: vids.length ? { v3: sum('v3'), imp: sum('imp'), reach: people, prevV3: sum('v3b'), prevImp: sum('impb') } : null } : {}),
      daysOn: on === null ? null : Math.max(0, on),
      judgeDays,
      used: b?.campaign ? budgetUsed(campDay, b.campaignBudget) : budgetUsed(perDay(id), b?.own),
      perDayUsd: perDay(id),
    });
  }
  return out;
}

/**
 * One ad ("Pubs de cet ad set"), rules from the original: fatigue (7-day cost per purchase >= 1.4× its lifetime one with frequency >= 2.2),
 * weak hook (< 20 % of the people reached watch 3 s), weak presentation (< 15 % of them stay), clicks lost before the page (< 60 % arrive),
 * page does not convert (< 1.5 % of visitors buy), good ad (cost per purchase <= ad set average × 1.05), else to watch.
 */
export function adAdvice(life: ReturnType<typeof sumDays>, week: ReturnType<typeof sumDays>, isVideo: boolean, adsetCpa: number | null, people: number | null = life.reach) {
  const cpa = div(life.spend, life.pur);
  const cpa7 = div(week.spend, week.pur);
  // `people`: those it reached over its whole life, as Meta counts them (null: not known, no rule reads them)
  const freq = people ? life.imp / people : null;
  const hook = isVideo && life.v3 && people ? life.v3 / people : null;
  const hold = isVideo && life.v3 ? div(life.tp, life.v3) : null;
  const lpvRate = div(life.lpv, life.clicks);
  const conv = div(life.pur, life.lpv);
  if (life.spend < 3 && life.pur < 3) return { k: 'nodata', tone: 'off' as const };
  if (cpa && week.spend >= 2 && (cpa7 === null || cpa7 >= 1.4 * cpa) && (freq ?? 0) >= 2.2) return { k: 'fatigue', tone: 'bad' as const };
  if (hook !== null && hook < 0.2) return { k: 'hook', tone: 'bad' as const };
  if (hold !== null && hold < 0.15) return { k: 'hold', tone: 'bad' as const };
  if (lpvRate !== null && life.clicks >= 50 && life.lpv > 0 && lpvRate < 0.6) return { k: 'lpv', tone: 'mid' as const };
  if (conv !== null && life.lpv >= 100 && conv < 0.015) return { k: 'page', tone: 'mid' as const };
  if (cpa && adsetCpa && cpa <= adsetCpa * 1.05) return { k: 'good', tone: 'ok' as const };
  return { k: 'watch', tone: 'mid' as const };
}

// ---------------------------------------------------------------- the overview
const Period = z.object({
  from: Day,
  to: Day,
  productId: z.number().int().positive().nullable().optional(),
  marketerId: z.number().int().positive().nullable().optional(),
  // the account picker (7 Dec 2026, the owner: « it show all adset from all accounts »): an ad account's digits, 'all'
  // for every ad account, nothing = the shop's main ad account
  accountId: z.string().regex(/^(all|(act_)?\d{3,25})$/).nullable().optional(),
});
const AccountPick = z.string().regex(/^(all|(act_)?\d{3,25})$/).nullable().optional();
const ACCOUNT_LABELS_KEY = 'ads_account_labels';
/** The numbers of « Résultats par produit » that open their list of orders (ads.productOrders), and the list's length. */
export const LIST_KINDS = ['leads', 'fake', 'confirmed', 'toCall', 'cancelled', 'delivered', 'run', 'returns', 'dup'] as const;
const LIST_MAX = 200;

/** Who reads the overview: the page (Meta read first, each ad set judged with Pilote auto's word), a month's row or Pilote auto. */
interface OverviewHow {
  /** false: Meta was read just before (Pilote auto) */
  sync?: boolean;
  /** false: the numbers alone (a month's row) */
  judge?: boolean;
  /** false: without Pilote auto's open suggestions (it judges by itself) */
  pilot?: boolean;
}
/**
 * Pilote auto's open suggestion on an ad set, in the words of « Que faire ? »: the Diagnosis column, « Que faire ? »,
 * the phone and Pilote auto say one thing (18 Dec 2026: one ad set had three opposite advices).
 */
const PILOT_DIAG: Record<string, { k: DiagKey; tone: Diag['tone'] }> = {
  stop: { k: 'cut', tone: 'bad' },
  deliver: { k: 'deliver', tone: 'bad' },
  confirm: { k: 'confirm', tone: 'mid' },
  trim: { k: 'trim', tone: 'mid' },
  fatigue: { k: 'fatigue', tone: 'bad' },
  audience: { k: 'audience', tone: 'bad' },
  hook: { k: 'hook', tone: 'mid' },
  scale: { k: 'scale', tone: 'ok' },
};
const NO_DIAG = (k: 'off' | 'wait'): Diag => ({ k, tone: 'off', v: {} });

export async function overview(ctx: Ctx, i: z.infer<typeof Period>, how: OverviewHow = {}) {
  if (i.to < i.from) throw bad('La date de fin est avant la date de début');
  if (Date.parse(i.to) - Date.parse(i.from) > 400 * 86_400_000) throw bad('Période trop longue (400 jours au plus)');
  let syncWarning: string | null = null;
  if (how.sync !== false)
    try {
      // once: read Meta again so every ad set gets its ad account (the picker needs it)
      const labeled = await getRaw<boolean>(ctx.db, ACCOUNT_LABELS_KEY, false);
      const synced = await syncMeta(ctx, i.from, i.to, !labeled);
      if (synced && !synced.missing && !labeled) await setRaw(ctx.db, ACCOUNT_LABELS_KEY, true);
      // some ad accounts read, others not: their numbers are the ones saved before, and the page says so
      if (synced?.missing)
        syncWarning = `Meta n’a pas donné les chiffres de ${synced.missing} compte${synced.missing > 1 ? 's' : ''} pub cette fois${synced.why ? ` (${synced.why.replace(/[.\s]+$/, '')})` : ''} : leurs chiffres sont ceux d’avant.`;
    } catch (e: any) {
      syncWarning = e?.message ?? 'Meta indisponible';
    }
  const owner = isOwner(ctx);
  const fx = await fxTable(ctx.db);
  const { accounts, pick, has: inAccount } = await accountSets(ctx.db, i.accountId);
  const sets = (await visibleAdsets(ctx, i.marketerId)).filter(inAccount);
  const all = owner && !i.marketerId ? sets : (await visibleAdsets({ ...ctx, session: { ...ctx.session, isAdmin: true } } as Ctx)).filter(inAccount);
  const ids = sets.map((s) => s.id);
  const prevFrom = addDays(i.to, -13);
  const rows = await insights(ctx.db, all.map((s) => s.id), i.from < prevFrom ? i.from : prevFrom, i.to);
  const inPeriod = rows.filter((r) => r.day >= i.from && r.day <= i.to);
  // in dinars: a dinar account's day as it is, a dollar account's day × the rate of its month
  const dzd = (r: DayRow) => {
    if (r.dzdCents != null) return r.dzdCents / 100;
    const rate = fx(r.day.slice(0, 7));
    return rate === null ? null : (r.spendCents / 100) * rate;
  };
  const fxMissing = inPeriod.some((r) => (r.spendCents > 0 || !!r.noRate) && fx(r.day.slice(0, 7)) === null);

  const products = (await ctx.db.query('SELECT id, name, sku, price, active FROM products ORDER BY name')).map((p: any) => ({ id: num(p.id), name: p.name as string, sku: p.sku as string, price: num(p.price), active: !!p.active }));
  const P = new Map(products.map((p) => [p.id, p]));

  // spend per product (all ad sets, to share orders between marketers) and mine. A group's ad sets are the group's own
  // (its card below): never shared out between its products. An ad set's day goes to its products by its ads: each
  // ad's spend to the product of its page (adlinks.ts › productShares; the owner's choice, 27 Nov 2026).
  const adDays = await adDaySpend(ctx.db, all.map((s) => s.id), i.from < prevFrom ? i.from : prevFrom, i.to);
  const shareMemo = new Map<string, Map<number, number>>();
  const sharesOf = (r: DayRow, s: AdsetRow) => {
    const k = `${r.adsetId}|${r.day}`;
    let m = shareMemo.get(k);
    if (!m) shareMemo.set(k, (m = productShares(s.productIds, adDays.get(k) ?? [])));
    return m;
  };
  const spendBy = (filter: (s: AdsetRow) => boolean) => {
    const out = new Map<number, { usd: number; dzd: number }>();
    const S = new Map(all.map((s) => [s.id, s]));
    for (const r of inPeriod) {
      const s = S.get(r.adsetId);
      if (!s || s.groupId !== null || !filter(s) || !s.productIds.length) continue;
      for (const [pid, k] of sharesOf(r, s)) {
        const o = out.get(pid) ?? { usd: 0, dzd: 0 };
        o.usd += (r.spendCents / 100) * k;
        o.dzd += (dzd(r) ?? 0) * k;
        out.set(pid, o);
      }
    }
    return out;
  };
  const visible = new Set(ids);
  const mySpend = spendBy((s) => visible.has(s.id));
  const allSpend = spendBy(() => true);
  const myProducts = [...new Set(sets.filter((s) => s.groupId === null).flatMap((s) => s.productIds))].filter((p) => !i.productId || p === i.productId);

  // Lancer une pub › a group (20 Nov 2026): one card per group. Its orders are the ones that came through its page (utm
  // « g »: its address now and its former ones). They leave its products' cards, so no order counts twice.
  const groupIds = [...new Set(all.map((s) => s.groupId).filter((g): g is number => g !== null))];
  const groupInfo = groupIds.length ? await ctx.db.query('SELECT id, slug, title FROM landing_groups WHERE id = ANY($1)', [groupIds]) : [];
  const formerSlugs = groupIds.length ? await ctx.db.query('SELECT slug, group_id FROM landing_old_slugs WHERE group_id = ANY($1)', [groupIds]).catch(() => []) : [];
  const groupOfSlug = new Map<string, number>();
  for (const x of groupInfo) groupOfSlug.set(String(x.slug), num(x.id));
  for (const f of formerSlugs) if (!groupOfSlug.has(String(f.slug))) groupOfSlug.set(String(f.slug), num(f.group_id));
  const fromGroup = (o: any) => o.g !== null && o.g !== undefined && groupOfSlug.has(String(o.g));

  const orders = (await ordersOf(ctx.db, myProducts, i.from, i.to)).filter((o: any) => !fromGroup(o));
  const byProduct = new Map<number, any[]>();
  for (const o of orders) {
    const pid = num(o.product_id);
    (byProduct.get(pid) ?? byProduct.set(pid, []).get(pid)!).push(o);
  }
  const shareOf = (pid: number) => {
    if (owner && !i.marketerId) return 1;
    const a = allSpend.get(pid)?.usd ?? 0;
    return a ? (mySpend.get(pid)?.usd ?? 0) / a : 0;
  };

  const dups = new Map<number, number>();
  const dupRows = (await dupsOf(ctx.db, myProducts, i.from, i.to)).filter((o) => !fromGroup(o));
  for (const o of dupRows) dups.set(num(o.product_id), (dups.get(num(o.product_id)) ?? 0) + 1);

  const productRows: { productId: number; name: string; spendUsd: number; spendDzd: number; money: Money; advice: ReturnType<typeof productAdvice> }[] = [];
  for (const pid of myProducts) {
    const sp = mySpend.get(pid) ?? { usd: 0, dzd: 0 };
    const m: Money = { ...(await moneyOf(ctx.db, byProduct.get(pid) ?? [], sp.dzd, shareOf(pid))), dup: Math.round((dups.get(pid) ?? 0) * shareOf(pid)) };
    const adv = productAdvice(m, P.get(pid)?.price ?? null);
    productRows.push({ productId: pid, name: P.get(pid)?.name ?? `#${pid}`, spendUsd: sp.usd, spendDzd: Math.round(sp.dzd), money: m, advice: adv });
  }
  productRows.sort((a, b) => b.spendUsd - a.spendUsd);

  // the groups' cards (not on one product's page): spend of the group's ad sets, orders through its page, what sold
  const groupRows: {
    groupId: number;
    name: string;
    slug: string | null;
    /** how many products its ad sets sell */
    count: number;
    spendUsd: number;
    spendDzd: number;
    money: Money;
    advice: ReturnType<typeof productAdvice>;
    /** what sold through the group's page, product by product (orders received, confirmed, delivered) */
    sold: { productId: number; name: string; n: number; c: number; d: number }[];
  }[] = [];
  const groupOrders = new Map<number, any[]>();
  const groupShare = new Map<number, number>();
  const myGroups = i.productId ? [] : [...new Set(sets.map((s) => s.groupId).filter((g): g is number => g !== null))];
  if (myGroups.length) {
    const slugs = [...groupOfSlug.entries()].filter(([, g]) => myGroups.includes(g)).map(([s]) => s);
    const list = slugs.length
      ? await moneyRows(
          ctx.db,
          `o.utm->>'g' = ANY($1) AND o.created_at >= $2 AND o.created_at < $3`,
          [slugs, dayStart(i.from), dayStart(addDays(i.to, 1))],
          `, o.utm->>'g' AS g, (SELECT i.product_id FROM order_items i WHERE i.order_id = o.id ORDER BY i.is_upsell, i.id LIMIT 1) AS product_id`,
        )
      : [];
    for (const o of list) {
      const g = groupOfSlug.get(String(o.g));
      if (g !== undefined) (groupOrders.get(g) ?? groupOrders.set(g, []).get(g)!).push(o);
    }
    const spendOf = (g: number, filter: (s: AdsetRow) => boolean) => {
      const S = new Set(all.filter((s) => s.groupId === g && filter(s)).map((s) => s.id));
      return inPeriod.filter((r) => S.has(r.adsetId)).reduce((o, r) => ({ usd: o.usd + r.spendCents / 100, dzd: o.dzd + (dzd(r) ?? 0) }), { usd: 0, dzd: 0 });
    };
    for (const g of myGroups) {
      const mine = spendOf(g, (s) => visible.has(s.id));
      const everyone = spendOf(g, () => true);
      // a marketer: his share of the group's ad spend, as for a product
      const share = owner && !i.marketerId ? 1 : everyone.usd ? mine.usd / everyone.usd : 0;
      groupShare.set(g, share);
      const gl = groupOrders.get(g) ?? [];
      const m = await moneyOf(ctx.db, gl, mine.dzd, share);
      const by = new Map<number, { n: number; c: number; d: number }>();
      for (const o of gl) {
        const x = by.get(num(o.product_id)) ?? { n: 0, c: 0, d: 0 };
        x.n++;
        if (confirmedOrder(o)) x.c++;
        if (o.follow_status === 'delivered' || o.follow_status === 'exchanged') x.d++;
        by.set(num(o.product_id), x);
      }
      const info = groupInfo.find((x: any) => num(x.id) === g);
      groupRows.push({
        groupId: g,
        name: info ? String(info.title || info.slug) : `#${g}`,
        slug: info ? String(info.slug) : null,
        count: new Set(all.filter((s) => s.groupId === g).flatMap((s) => s.productIds)).size,
        spendUsd: mine.usd,
        spendDzd: Math.round(mine.dzd),
        money: m,
        // no one price for a group: never « raise the price »
        advice: productAdvice(m, null),
        sold: [...by.entries()]
          .map(([pid, x]) => ({ productId: pid, name: P.get(pid)?.name ?? `#${pid}`, n: Math.round(x.n * share), c: Math.round(x.c * share), d: Math.round(x.d * share) }))
          .filter((x) => x.n > 0)
          .sort((a, b) => b.c - a.c || b.n - a.n),
      });
    }
    groupRows.sort((a, b) => b.spendUsd - a.spendUsd);
  }

  // totals
  const scopeOrders = i.productId ? byProduct.get(i.productId) ?? [] : orders;
  const tot = productRows.filter((p) => !i.productId || p.productId === i.productId);
  const setOf = new Map(all.map((s) => [s.id, s]));
  // one product's page: its share of its ad sets (by their ads), the same as its row in the products table
  const totalUsd = i.productId ? mySpend.get(i.productId)?.usd ?? 0 : inPeriod.filter((r) => visible.has(r.adsetId)).reduce((s, r) => s + r.spendCents / 100, 0);
  const money: Money = [...tot, ...groupRows].reduce(
    (s, p) => {
      const m = p.money;
      return { n: s.n + m.n, cart: (s.cart ?? 0) + (m.cart ?? 0), run: (s.run ?? 0) + (m.run ?? 0), gone: (s.gone ?? 0) + (m.gone ?? 0), c: s.c + m.c, ref: s.ref + m.ref, att: s.att + m.att, d: s.d + m.d, r: s.r + m.r, x: (s.x ?? 0) + (m.x ?? 0), sw: (s.sw ?? 0) + (m.sw ?? 0), dup: (s.dup ?? 0) + (m.dup ?? 0), enRoute: s.enRoute + m.enRoute, qty: s.qty + m.qty, rev: s.rev + m.rev, achat: s.achat + m.achat, liv: s.liv + m.liv, conf: s.conf + m.conf, ret: s.ret + m.ret, avant: s.avant + m.avant, pub: s.pub + m.pub, net: s.net + m.net };
    },
    { n: 0, cart: 0, run: 0, gone: 0, c: 0, ref: 0, att: 0, d: 0, r: 0, x: 0, sw: 0, dup: 0, enRoute: 0, qty: 0, rev: 0, achat: 0, liv: 0, conf: 0, ret: 0, avant: 0, pub: 0, net: 0 },
  );
  // spend of unlinked ad sets still counts as ads spend for the shop total (a group's ad sets are the group's)
  const unlinked = inPeriod.filter((r) => {
    const s = setOf.get(r.adsetId);
    return visible.has(r.adsetId) && !s?.productIds.length && !(s && s.groupId !== null);
  });
  const unlinkedDzd = i.productId ? 0 : Math.round(unlinked.reduce((s, r) => s + (dzd(r) ?? 0), 0));
  money.pub += unlinkedDzd;
  money.net -= unlinkedDzd;
  void scopeOrders;

  // ad sets (the pages their ads send people to: Ad sets › Produit, linked by Pilotix, adlinks.ts)
  const pagesOf = new Map<string, string[]>();
  for (const r of ids.length ? await ctx.db.query('SELECT DISTINCT adset_id, link_slug FROM ads WHERE adset_id = ANY($1) AND link_slug IS NOT NULL ORDER BY link_slug', [ids]) : []) {
    const k = String(r.adset_id);
    (pagesOf.get(k) ?? pagesOf.set(k, []).get(k)!).push(String(r.link_slug));
  }
  const rowOf = new Map(productRows.map((p) => [p.productId, p]));
  // one product's page: its own ad sets (a group's are on the group's card)
  const shown = sets.filter((s) => !i.productId || (s.groupId === null && s.productIds.includes(i.productId)));
  // judged: the ad sets that run (a paused one has nothing to decide)
  const running = (s: AdsetRow) => !s.status || s.status === 'ACTIVE';
  const judged = how.judge === false ? [] : shown.filter(running).map((s) => s.id);
  const facts = await diagFacts(ctx, judged, i.to, pick);
  const asked = new Map<string, { id: number; rule: string; op: string; value: number | null; why: Record<string, any> }>();
  if (how.pilot !== false && judged.length)
    for (const r of await ctx.db.query(`SELECT id, rule_key, object_id, op, value, why FROM ad_suggestions WHERE status = 'open' AND object_id = ANY($1) ORDER BY id`, [judged]))
      asked.set(String(r.object_id), { id: num(r.id), rule: String(r.rule_key), op: String(r.op), value: r.value === null ? null : Number(r.value), why: r.why ?? {} });
  // an ad set that sells several products: its ads still on, each with the product its page sells (« Mettre en pause »
  // on one product's card stops that product's ads only, 18 Dec 2026)
  const several = shown.filter((s) => s.groupId === null && s.productIds.length > 1 && running(s)).map((s) => s.id);
  const adsOn = new Map<string, { id: string; name: string; productId: number | null }[]>(several.map((id) => [id, []]));
  if (several.length)
    for (const r of await ctx.db.query(`SELECT id, name, adset_id, link_product_id FROM ads WHERE adset_id = ANY($1) AND coalesce(status, '') NOT IN ('PAUSED', 'DELETED', 'ARCHIVED') ORDER BY name`, [several]))
      adsOn.get(String(r.adset_id))?.push({ id: String(r.id), name: String(r.name), productId: r.link_product_id === null || r.link_product_id === undefined ? null : num(r.link_product_id) });
  const adsetRows = shown
    .map((s) => {
      const mine = inPeriod.filter((r) => r.adsetId === s.id);
      const t = sumDays(mine);
      const last = rows.filter((r) => r.adsetId === s.id && r.day > addDays(i.to, -7));
      const prev = rows.filter((r) => r.adsetId === s.id && r.day <= addDays(i.to, -7) && r.day > addDays(i.to, -14));
      // a group's ad set: judged on its group's numbers; another's on all its products, each by its share of what the
      // ad set spent (its last 7 days, else the period)
      const gr = s.groupId !== null ? groupRows.find((g) => g.groupId === s.groupId) : undefined;
      const shares = new Map<number, number>();
      for (const r of last.some((x) => x.spendCents > 0) ? last : mine) for (const [pid, k] of sharesOf(r, s)) shares.set(pid, (shares.get(pid) ?? 0) + r.spendCents * k);
      const spent = [...shares.values()].reduce((x, y) => x + y, 0);
      const parts = gr ? [] : s.productIds.map((pid) => ({ productId: pid, advice: rowOf.get(pid)?.advice.k ?? null, share: spent ? (shares.get(pid) ?? 0) / spent : 1 / s.productIds.length }));
      const verdict = gr ? { product: gr.advice.k, losers: [] as number[] } : setVerdict(parts);
      // target cost per purchase (USD): what one order can pay for ads (profit before ads per order ÷ rate), each
      // product by its share
      const rate = fx(i.to.slice(0, 7));
      const canPay = (m: Money | undefined) => (m?.n && rate ? m.avant / m.n / rate : null);
      const pays = gr ? [{ v: canPay(gr.money), w: 1 }] : parts.map((x) => ({ v: canPay(rowOf.get(x.productId)?.money), w: x.share }));
      const known = pays.filter((x): x is { v: number; w: number } => x.v !== null);
      const weight = known.reduce((x, y) => x + y.w, 0);
      const target = known.length ? (weight ? known.reduce((x, y) => x + y.v * y.w, 0) / weight : known[0].v) : null;
      const f = facts.get(s.id);
      const own = f ? adsetDiagnostic(last, prev, verdict.product, target && target > 0 ? target : null, { ...f, losers: verdict.losers.map((pid) => P.get(pid)?.name ?? `#${pid}`) }) : NO_DIAG(running(s) ? 'wait' : 'off');
      // Pilote auto's open suggestion says it first; never « raise » on an ad set these numbers call bad
      const sug = asked.get(s.id);
      const word = sug ? PILOT_DIAG[sug.rule === 'tired' ? String(sug.why.diag ?? 'fatigue') : sug.rule] : undefined;
      const diag: Diag = word && !(word.k === 'scale' && own.tone === 'bad') ? { ...own, ...word, names: undefined } : own;
      return {
        ...s,
        linkPages: pagesOf.get(s.id) ?? [],
        spendUsd: t.spend,
        spendDzd: Math.round(mine.reduce((x, r) => x + (dzd(r) ?? 0), 0)),
        purchases: t.pur,
        cpa: div(t.spend, t.pur),
        ctr: div(t.clicks, t.imp),
        cpm: t.imp ? (t.spend / t.imp) * 1000 : null,
        impressions: t.imp,
        diag,
        /** Pilote auto's open suggestion (« Pilote auto » applies it) */
        pilot: sug ?? null,
        /** dollars it spends a day (its last 3 full days; null: not one yet, or paused) and whether that is nearly all its budget */
        perDayUsd: f?.perDayUsd ?? null,
        budgetUsed: f?.used ?? null,
        daysOn: f?.daysOn ?? null,
        /** several products: its ads still on, each with its page's product (null: not known). Else null. */
        adsOn: adsOn.get(s.id) ?? null,
      };
    })
    .sort((a, b) => b.spendUsd - a.spendUsd);

  /**
   * « Augmenter de 20 % » of a product's (or a group's) card: the ad set to raise. Among those that run, the one that
   * spends the most a day, its own before one it shares with other products — and only one that nothing is wrong with
   * and that spends nearly all its budget: raising another changes nothing (18 Dec 2026: it was the one with the biggest
   * budget, another product's campaign). None: `why` says it (none is on · too new · its own advice first · budget left).
   */
  const raiseOf = (on: typeof adsetRows): { adsetId: string | null; why: 'off' | 'new' | 'diag' | 'room' | null; diag: DiagKey | null } => {
    const shares = (a: (typeof on)[number]) => Number(a.groupId === null && a.productIds.length > 1);
    const live = on.filter(running).sort((a, b) => shares(a) - shares(b) || (b.perDayUsd ?? 0) - (a.perDayUsd ?? 0) || b.spendUsd - a.spendUsd);
    if (!live.length) return { adsetId: null, why: 'off', diag: null };
    const ready = live.filter((a) => a.diag.k !== 'wait' && a.perDayUsd !== null);
    if (!ready.length) return { adsetId: null, why: 'new', diag: null };
    const fit = ready.filter((a) => a.diag.k === 'scale' || a.diag.k === 'ok');
    if (!fit.length) return { adsetId: null, why: 'diag', diag: ready[0].diag.k };
    const full = fit.find((a) => a.budgetUsed !== false);
    return full ? { adsetId: full.id, why: null, diag: null } : { adsetId: null, why: 'room', diag: null };
  };

  // day by day
  // (confirmed: the orders that came in that day and that the team confirmed, as Meta's Purchase counts them)
  const days: { day: string; spendUsd: number; spendDzd: number | null; impressions: number; clicks: number; purchases: number; confirmed: number; facts: OrderFacts | null }[] = [];
  const shownSets = new Set(adsetRows.map((s) => s.id));
  // the graph's day (22 Dec 2026): the page's own orders and shares, one day at a time; not for a month's row
  const dayFacts = new Map<string, OrderFacts>();
  if (how.judge !== false) {
    const plans = await getSetting(ctx.db, 'payPlans');
    const parts = new Map<string, { day: string; share: number; list: any[] }>();
    const put = (o: any, share: number) => {
      const day = orderDay(o.created_at);
      const k = `${day}|${share}`;
      (parts.get(k) ?? parts.set(k, { day, share, list: [] }).get(k)!).list.push(o);
    };
    const factsOf = (day: string) => dayFacts.get(day) ?? dayFacts.set(day, NO_FACTS()).get(day)!;
    for (const o of orders) if (!i.productId || num(o.product_id) === i.productId) put(o, shareOf(num(o.product_id)));
    for (const [g, gl] of groupOrders) for (const o of gl) put(o, groupShare.get(g) ?? 0);
    for (const x of parts.values()) addFacts(factsOf(x.day), await moneyOf(ctx.db, x.list, 0, 1, plans), x.share);
    for (const o of dupRows) factsOf(orderDay(o.created_at)).dup += shareOf(num(o.product_id));
  }
  for (let d = i.from; d <= i.to; d = addDays(d, 1)) {
    const rs = inPeriod.filter((r) => r.day === d && shownSets.has(r.adsetId));
    const t = sumDays(rs);
    // one product's page: its share of each ad set's spend (by their ads), as in the products table
    const part = (r: DayRow) => {
      const s = i.productId ? setOf.get(r.adsetId) : undefined;
      return s ? sharesOf(r, s).get(i.productId!) ?? 0 : 1;
    };
    if (i.productId) t.spend = rs.reduce((x, r) => x + (r.spendCents / 100) * part(r), 0);
    const dz = rs.reduce((x, r) => x + (dzd(r) ?? 0) * part(r), 0);
    const onDay = (x: any) => confirmedOrder(x) && new Date(new Date(x.created_at).getTime() + 3_600_000).toISOString().slice(0, 10) === d;
    const o = orders.filter((x: any) => (!i.productId || num(x.product_id) === i.productId) && onDay(x));
    // the groups' orders that day (only on the whole page: myGroups is empty for one product)
    const go = [...groupOrders.entries()].reduce((s, [g, gl]) => s + gl.filter(onDay).length * (groupShare.get(g) ?? 0), 0);
    const sh = (o.length ? o.reduce((s: number, x: any) => s + shareOf(num(x.product_id)), 0) : 0) + go;
    days.push({ day: d, spendUsd: t.spend, spendDzd: fxMissing ? null : Math.round(dz), impressions: t.imp, clicks: t.clicks, purchases: t.pur, confirmed: Math.round(sh), facts: how.judge === false ? null : (dayFacts.get(d) ?? NO_FACTS()) });
    if (days.length > 400) break;
  }

  const lastSync = await getRaw<{ at: string } | null>(ctx.db, SYNC_KEY, null);
  const meta = await getSetting(ctx.db, 'meta');
  // « Qualité des leads » (confirmed ÷ real leads) is judged with Pilot Checks Q2, the owner's own limits; the ads keep
  // its wait (so many real leads before judging)
  const q2 = (await checkRules(ctx.db)).find((r) => r.id === 'Q2');
  return {
    from: i.from,
    to: i.to,
    owner,
    connected: meta.hasToken && !!meta.adAccountId,
    demo: !ctx.server,
    lastSync: isoOrNull(lastSync?.at ?? null),
    syncWarning,
    // own: this month has its own rate; else the last known one is used until the owner writes it
    fx: { rate: fx(i.to.slice(0, 7)), month: i.to.slice(0, 7), missing: fxMissing, own: (await ctx.db.query('SELECT 1 FROM fx_rates WHERE ym = $1', [i.to.slice(0, 7)])).length > 0 },
    totals: { spendUsd: totalUsd, ...money, unlinkedDzd, toScale: productRows.filter((p) => p.advice.k === 'scale').length },
    leadsLimits: { good: q2?.g ?? 65, alert: q2?.v ?? 60, stop: q2?.s ?? 55, wait: q2?.wait ?? 30 },
    products: productRows.map((p) => ({ ...p, raise: raiseOf(adsetRows.filter((a) => a.groupId === null && a.productIds.includes(p.productId))) })),
    /** Lancer une pub › a group: one card per group (its spend and its page's orders are not in `products`) */
    groups: groupRows.map((g) => ({ ...g, raise: raiseOf(adsetRows.filter((a) => a.groupId === g.groupId)) })),
    adsets: adsetRows,
    days,
    // a marketer partner's person: only the products the store gave the marketer
    catalog: givenProducts(ctx) ? products.filter((p) => givenProducts(ctx)!.has(p.id)) : products,
    /** the account picker: the shop's ad accounts (Pilot AI › Comptes) and the one shown */
    accounts,
    accountId: pick,
    marketers: owner ? (await ctx.db.query(`SELECT id, name FROM profiles WHERE ('marketer' = ANY(roles) OR 'vendeur' = ANY(roles)) AND active ORDER BY name`)).map((r: any) => ({ id: num(r.id), name: r.name as string })) : [],
  };
}

/** Month-by-month table (6 months ending with `to`'s month), with closed months frozen. */
async function months(ctx: Ctx, to: string, marketerId: number | null, accountId: string | null) {
  const scope = (isOwner(ctx) && !marketerId ? 'all' : `m${isOwner(ctx) ? marketerId : ctx.session.profile.id}`) + (await pickAccount(ctx.db, accountId)).scope;
  const closes = new Map((await ctx.db.query('SELECT ym, data, closed_at FROM ad_month_closes WHERE scope = $1', [scope])).map((r: any) => [String(r.ym), { data: r.data, at: isoOrNull(r.closed_at) }]));
  const out: ({ ym: string; closed: boolean; closedAt: string | null } & MonthRow)[] = [];
  const end = new Date(Date.parse(to.slice(0, 7) + '-01T00:00:00Z'));
  for (let k = 5; k >= 0; k--) {
    const d = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - k, 1));
    const ym = d.toISOString().slice(0, 7);
    const closed = closes.get(ym);
    if (closed) {
      // the row ads.closeMonth froze (JSON of monthRow(o)); typed so the web reads Out<'ads.months'> without its own copy
      // (C-06a). A month frozen by older code may lack a newer field: the page shows « — » for it (unchecked, as before).
      out.push({ ym, closed: true, closedAt: closed.at, ...(closed.data as MonthRow) });
      continue;
    }
    const from = `${ym}-01`;
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    const o = await overview(ctx, { from, to: last, marketerId, accountId }, { judge: false });
    out.push({ ym, closed: false, closedAt: null, ...monthRow(o) });
  }
  return out.reverse();
}
type MonthRow = ReturnType<typeof monthRow>;
const monthRow = (o: Awaited<ReturnType<typeof overview>>) => {
  const t = o.totals;
  const pur = o.adsets.reduce((s, a) => s + a.purchases, 0);
  // confirmed orders only (24 Nov 2026); a month closed before that keeps its old figures and shows « — » there
  return { spendUsd: t.spendUsd, spendDzd: t.pub, metaCpa: div(t.spendUsd, pur), confirmed: t.c, delivered: t.d, rateC: adsDeliveryRate(t), cpc: div(t.pub, t.c), cpd: div(t.pub, t.d), profit: t.net, fx: o.fx.rate };
};

// ---------------------------------------------------------------- procedures
export const adsProcs = {
  'ads.overview': proc(['marketer'], Period, (ctx, i) => overview(ctx, i)),
  'ads.months': proc(['marketer'], z.object({ to: Day, marketerId: z.number().int().positive().nullable().optional(), accountId: AccountPick }), (ctx, i) =>
    months(ctx, i.to, i.marketerId ?? null, i.accountId ?? null),
  ),
  /** Freezes a month's figures as they are now ("clôturer"); reopening deletes the freeze. */
  'ads.closeMonth': proc(['marketer'], z.object({ ym: Ym, close: z.boolean().default(true), marketerId: z.number().int().positive().nullable().optional(), accountId: AccountPick }), async (ctx, i) => {
    const owner = isOwner(ctx);
    const scope = (owner && !i.marketerId ? 'all' : `m${owner ? i.marketerId : ctx.session.profile.id}`) + (await pickAccount(ctx.db, i.accountId)).scope;
    if (!i.close) {
      if (!owner) throw forbidden('Seul le propriétaire peut rouvrir un mois');
      await ctx.db.query('DELETE FROM ad_month_closes WHERE ym = $1 AND scope = $2', [i.ym, scope]);
      return { ok: true };
    }
    const now = new Date(ctx.now()).toISOString().slice(0, 7);
    if (i.ym >= now) throw bad('Un mois se clôture une fois terminé');
    const last = new Date(Date.UTC(Number(i.ym.slice(0, 4)), Number(i.ym.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const o = await overview(ctx, { from: `${i.ym}-01`, to: last, marketerId: i.marketerId ?? null, accountId: i.accountId ?? null }, { judge: false });
    await ctx.db.query(
      `INSERT INTO ad_month_closes (ym, scope, data, closed_by) VALUES ($1,$2,$3,$4) ON CONFLICT (ym, scope) DO UPDATE SET data = EXCLUDED.data, closed_by = EXCLUDED.closed_by, closed_at = now()`,
      [i.ym, scope, JSON.stringify(monthRow(o)), ctx.session.profile.id],
    );
    return { ok: true };
  }),
  /**
   * A product's videos (the owner, 9 Dec 2026: « when pressed a product it shows me all videos with its own statistique »):
   * every ad whose page sells the product, in the ad sets this person sees (and the ad account picked), with where it runs
   * (campaign › ad set) and its rates over the period — Hook (3 s views ÷ unique views), Hold (ThruPlay ÷ 3 s views),
   * Frequency (impressions ÷ unique views), lead quality (its orders that are not fakes),
   * LPV (landing page views ÷ clicks), Conversion (Pilotix's own orders from that ad ÷ landing page views; not Meta's
   * purchases, which count fakes).
   */
  /**
   * The card a number of « Résultats par produit » opens (the owner, 10 Dec 2026: « en cours and annulées and other is not
   * clickable »; 12 Dec 2026, his design « 3 »: a few sentences that say what matters, a bar that splits the number, the
   * orders): adscard.ts › cardOf. The same orders and the same rule as the number: a product's line (ordersOf, the group
   * pages' orders apart as in overview › fromGroup; dupsOf) or one video's (its orders by the ad in their link, as
   * productAds counts them). The store's owner only: a marketer's numbers are his share of the product, not a list of
   * the shop's orders.
   */
  'ads.productOrders': proc(
    ['marketer'],
    z.object({
      /** null: every product of the page (a day of the graph pressed) */
      productId: z.number().int().positive().nullable(),
      /** one video's line (its ad's id) */
      adId: z.string().min(1).max(40).optional(),
      /** the graph's campaign: the orders of its ads */
      campaign: z.string().min(1).max(300).optional(),
      from: Day,
      to: Day,
      accountId: AccountPick,
      kind: z.enum(LIST_KINDS),
      /** a part of the bar (only its orders) */
      part: z.string().max(40).nullable().optional(),
      limit: z.number().int().min(1).max(LIST_MAX).default(60),
    }),
    async (ctx, i) => {
      if (!isOwner(ctx)) return { hidden: true as const, total: 0, facts: [] as CardFact[], bar: [] as { k: string; n: number }[], count: 0, rows: [] as Awaited<ReturnType<typeof cardOf>>['rows'] };
      const span = [dayStart(i.from), dayStart(addDays(i.to, 1))];
      let line: any[];
      let dups: any[];
      if (i.adId || i.campaign) {
        // one video: every order that came from it (its numbers in productAds); a campaign: those of its ads (ads.chart)
        const ids = i.adId ? [i.adId] : (await adsIn(ctx, { accountId: i.accountId, productId: i.productId, campaign: i.campaign })).map((a) => a.id);
        line = await moneyRows(ctx.db, `o.utm->>'ad_id' = ANY($1) AND o.created_at >= $2 AND o.created_at < $3`, [ids, ...span]);
        dups = await ctx.db.query(`SELECT o.id FROM sales o WHERE o.utm->>'ad_id' = ANY($1) AND o.created_at >= $2 AND o.created_at < $3 AND o.conf_status = 'duplicate'`, [ids, ...span]);
      } else {
        // the orders that came through a group's page are the group's, as in overview › fromGroup
        const acct = await accountSets(ctx.db, i.accountId);
        const sets = (await visibleAdsets(ctx)).filter(acct.has);
        const groupIds = [...new Set(sets.map((s) => s.groupId).filter((g): g is number => g !== null))];
        const slugs = new Set<string>();
        if (groupIds.length) {
          for (const x of await ctx.db.query('SELECT slug FROM landing_groups WHERE id = ANY($1)', [groupIds])) slugs.add(String(x.slug));
          for (const f of await ctx.db.query('SELECT slug FROM landing_old_slugs WHERE group_id = ANY($1)', [groupIds]).catch(() => [])) slugs.add(String(f.slug));
        }
        const mine = (o: any) => !(o.g !== null && o.g !== undefined && slugs.has(String(o.g)));
        const pids = i.productId ? [i.productId] : [...new Set(sets.filter((s) => s.groupId === null).flatMap((s) => s.productIds))];
        line = (await ordersOf(ctx.db, pids, i.from, i.to)).filter(mine);
        dups = (await dupsOf(ctx.db, pids, i.from, i.to)).filter(mine);
        // the whole page: the groups' orders are in its numbers too (overview › totals)
        if (!i.productId && slugs.size) line.push(...(await moneyRows(ctx.db, `o.utm->>'g' = ANY($1) AND o.created_at >= $2 AND o.created_at < $3`, [[...slugs], ...span])));
      }
      return cardOf(ctx, { kind: i.kind, part: i.part ?? null, limit: i.limit, video: !!i.adId }, line, dups);
    },
  ),
  'ads.productAds': proc(['marketer'], z.object({ productId: z.number().int().positive(), from: Day, to: Day, accountId: AccountPick }), async (ctx, i) => {
    const acct = await accountSets(ctx.db, i.accountId);
    const sets = new Map((await visibleAdsets(ctx)).filter(acct.has).map((s) => [s.id, s]));
    if (!sets.size) return { ads: [] };
    // the people each ad reached over the period, as Meta counts them (the demo has no Meta: its days added up)
    const people = await reachOf(ctx, i.from, i.to, acct.pick);
    const rows = await ctx.db.query(
      `SELECT a.id, a.name, a.status, a.is_video, a.adset_id,
              COALESCE(sum(d.impressions), 0)::bigint AS imp, COALESCE(sum(d.clicks), 0)::bigint AS clicks,
              COALESCE(sum(d.lpv), 0)::bigint AS lpv, COALESCE(sum(d.video_3s), 0)::bigint AS v3,
              COALESCE(sum(d.thruplays), 0)::bigint AS tp, COALESCE(sum(d.spend_cents), 0)::bigint AS cents,
              COALESCE(sum(d.reach), 0)::bigint AS reach
         FROM ads a LEFT JOIN ad_daily d ON d.ad_id = a.id AND d.day BETWEEN $3 AND $4
        WHERE a.adset_id = ANY($2)
          -- its page sells the product; an ad whose page Pilotix does not know yet: its ad set sells the product
          AND (a.link_product_id = $1 OR (a.link_product_id IS NULL AND a.link_group_id IS NULL AND a.adset_id = ANY($5)))
        GROUP BY a.id, a.name, a.status, a.is_video, a.adset_id`,
      [i.productId, [...sets.keys()], i.from, i.to, [...sets.values()].filter((x) => x.productIds.includes(i.productId)).map((x) => x.id)],
    );
    const ids = rows.map((r: any) => String(r.id));
    // the orders that came from each ad (duplicates left out) and its lead quality, the Confirmation statistics' own rule
    // (the owner, 9 Dec 2026: « it comes from my team statistique lead qualifié / lead »): qualified = confirmed, refused
    // by a real client or still to call — never a fake, a competitor, a wrong number, « never answered » or a duplicate
    const orders = new Map<string, { n: number; leads: number; qualified: number; conf: number; refused: number }>();
    // each ad's orders, for its whole line as a product's (the owner, 10 Dec 2026: « I want it to be like this for video
    // as well », the products table's row: Sponsor, Confirmation, Livraison, Taux final, Bénéfice) and its duplicates
    const rowsOf = new Map<string, any[]>();
    const dups = new Map<string, number>();
    if (ids.length) {
      const span = [ids, dayStart(i.from), dayStart(addDays(i.to, 1))];
      const of = (k: string) => orders.get(k) ?? orders.set(k, { n: 0, leads: 0, qualified: 0, conf: 0, refused: 0 }).get(k)!;
      for (const o of await moneyRows(ctx.db, `o.utm->>'ad_id' = ANY($1) AND o.created_at >= $2 AND o.created_at < $3`, span, `, o.utm->>'ad_id' AS ad`)) {
        const c = of(String(o.ad));
        c.n++;
        c.leads++;
        const lead = leadOf(String(o.conf_status), o.conf_note ?? null);
        if (lead === 'confirmed' || lead === 'refused' || lead === 'pending') c.qualified++;
        if (lead === 'confirmed') c.conf++;
        if (lead === 'refused') c.refused++;
        (rowsOf.get(String(o.ad)) ?? rowsOf.set(String(o.ad), []).get(String(o.ad))!).push(o);
      }
      for (const r of await ctx.db.query(
        `SELECT o.utm->>'ad_id' AS ad, count(*)::int AS n FROM sales o
          WHERE o.utm->>'ad_id' = ANY($1) AND o.created_at >= $2 AND o.created_at < $3 AND o.conf_status = 'duplicate' GROUP BY 1`,
        span,
      )) {
        of(String(r.ad)).leads += num(r.n);
        dups.set(String(r.ad), num(r.n));
      }
    }
    // each ad's spend in dollars and in dinars, day by day as the products table counts it: a dinar ad account's day as
    // Meta gave it (its dollars: ÷ the rate of its month), a dollar account's day × the rate of its month
    const fx = await fxTable(ctx.db);
    const spend = new Map<string, { usd: number; dzd: number }>();
    if (ids.length)
      for (const r of await ctx.db.query(
        `SELECT d.ad_id, d.day::text AS dtext, d.spend_cents, s.currency FROM ad_daily d LEFT JOIN adsets s ON s.id = d.adset_id
          WHERE d.ad_id = ANY($1) AND d.day BETWEEN $2 AND $3`,
        [ids, i.from, i.to],
      )) {
        const day = dayStr(r.dtext);
        const sp = daySpend(fx, day, num(r.spend_cents), r.currency);
        const rate = fx(day.slice(0, 7));
        const o = spend.get(String(r.ad_id)) ?? spend.set(String(r.ad_id), { usd: 0, dzd: 0 }).get(String(r.ad_id))!;
        o.usd += sp.spendCents / 100;
        o.dzd += sp.dzdCents != null ? sp.dzdCents / 100 : rate === null ? 0 : (sp.spendCents / 100) * rate;
      }
    // its money, as a product's: the product's own price for « Prix + »
    const price = num((await ctx.db.query('SELECT price FROM products WHERE id = $1', [i.productId]))[0]?.price) || null;
    const money = new Map<string, Money>();
    for (const id of ids) {
      const m = await moneyOf(ctx.db, rowsOf.get(id) ?? [], spend.get(id)?.dzd ?? 0);
      money.set(id, { ...m, attRefs: undefined, dup: dups.get(id) ?? 0 });
    }
    // message ads (the owner, 9 Dec 2026: « conversion rate for message converted / message entered », « for message lpv is
    // - only »): the chats each ad started (Messenger / Instagram / WhatsApp name it: « pub <id> ») and those that ordered
    const chats = new Map<string, { in: number; won: number }>();
    if (ids.length)
      for (const r of await ctx.db.query(
        `SELECT substring(c.source from '^pub ([0-9]+)') AS ad, count(*)::int AS n, count(*) FILTER (WHERE c.orders_count > 0 OR c.order_id IS NOT NULL)::int AS won
           FROM conversations c
          WHERE c.source ~ '^pub [0-9]+' AND substring(c.source from '^pub ([0-9]+)') = ANY($1) AND c.created_at >= $2 AND c.created_at < $3
          GROUP BY 1`,
        [ids, dayStart(i.from), dayStart(addDays(i.to, 1))],
      ))
        chats.set(String(r.ad), { in: num(r.n), won: num(r.won) });
    const ads = rows.map((r: any) => {
      const s = sets.get(String(r.adset_id))!;
      const [imp, clicks, lpv, v3, tp] = [num(r.imp), num(r.clicks), num(r.lpv), num(r.v3), num(r.tp)];
      const reach = ctx.server ? (people?.ads[String(r.id)] ?? 0) : num(r.reach);
      const { n, leads, qualified, conf, refused } = orders.get(String(r.id)) ?? { n: 0, leads: 0, qualified: 0, conf: 0, refused: 0 };
      const chat = chats.get(String(r.id)) ?? { in: 0, won: 0 };
      // a message ad: it opens chats, not a page
      const message = chat.in > 0 && lpv === 0;
      return {
        id: String(r.id),
        name: String(r.name),
        status: (r.status as string | null) ?? null,
        isVideo: !!r.is_video,
        campaign: (s.campaign as string | null) ?? null,
        adset: s.name as string,
        // (its ad set: whose budget its « − / + » change, the owner, 10 Dec 2026)
        adsetId: String(r.adset_id),
        // (dollar cents: the order of the list)
        spendCents: Math.round((spend.get(String(r.id))?.usd ?? 0) * 100),
        // the owner, 10 Dec 2026: « add cost with dollar for each video and how much order and taux de confirmation of
        // it »: its spend ($), its orders, and its taux conf. as the products table counts it (confirmed ÷ confirmed +
        // cancelled by a real client: the ones still to call left out)
        spendUsd: spend.get(String(r.id))?.usd ?? 0,
        spendDzd: Math.round(spend.get(String(r.id))?.dzd ?? 0),
        /** its line as a product's (Money: leads, fakes, confirmed, delivered, returns, profit…) and its advice */
        money: money.get(String(r.id))!,
        advice: (({ k, tone }) => ({ k, tone }))(productAdvice(money.get(String(r.id))!, price)),
        orders: n,
        confirmed: conf,
        confRate: div(conf, conf + refused),
        // the owner, 9 Dec 2026: « hook rate 3second / unique views above 30, hold should be above 40 thruplays / 3
        // seconnd play, and frequency and lead quality from that ad ». Unique views: the people Meta reached over the
        // whole period (reachOf), never its days added up. Not known (Meta did not answer): « — ».
        hook: r.is_video && reach ? div(v3, reach) : null,
        hold: r.is_video && v3 ? div(tp, v3) : null,
        frequency: div(imp, reach),
        quality: div(qualified, leads),
        message,
        messages: chat.in,
        messagesWon: chat.won,
        lpvRate: message ? null : div(lpv, clicks),
        conv: message ? div(chat.won, chat.in) : div(n, lpv),
      };
    });
    ads.sort((a, b) => b.spendCents - a.spendCents);
    return { ads };
  }),
  /** Ad set detail: Meta day by day and its ads (copies) with advice. */
  'ads.adset': proc(['marketer'], z.object({ id: z.string().min(1).max(40), from: Day, to: Day }), async (ctx, i) => {
    const s = (await visibleAdsets(ctx)).find((x) => x.id === i.id);
    if (!s) throw notFound('Ad set introuvable');
    const days = await insights(ctx.db, [i.id], i.from, i.to);
    const t = sumDays(days);
    const adsetCpa = div(t.spend, t.pur);
    const ads = await ctx.db.query('SELECT * FROM ads WHERE adset_id = $1 ORDER BY name', [i.id]);
    const daily = await ctx.db.query('SELECT *, day::text AS dtext FROM ad_daily WHERE adset_id = $1 AND day <= $2 ORDER BY day', [i.id, i.to]);
    const wk = addDays(i.to, -6);
    // the ad set's account currency: a dinar account's ads are in dinars too
    const currency = ((await ctx.db.query('SELECT currency FROM adsets WHERE id = $1', [i.id]))[0] as any)?.currency ?? null;
    const fx = await fxTable(ctx.db);
    // the people each ad reached since its first day here, as Meta counts them (the demo has no Meta: its days added up)
    const reach = daily.length ? await reachOf(ctx, dayStr(daily[0].dtext), i.to, null, i.id) : null;
    const toRow = (r: any): DayRow => {
      const day = dayStr(r.dtext);
      return { day, adsetId: String(r.adset_id), ...daySpend(fx, day, num(r.spend_cents), currency), impressions: num(r.impressions), reach: num(r.reach), clicks: num(r.clicks), lpv: num(r.lpv), purchases: num(r.purchases), video3s: num(r.video_3s), thruplays: num(r.thruplays) };
    };
    return {
      adset: s,
      days: days.map((d) => ({ day: d.day, spendUsd: d.spendCents / 100, impressions: d.impressions, clicks: d.clicks, purchases: d.purchases, hook: d.reach && d.video3s ? d.video3s / d.reach : null })),
      ads: ads.map((a: any) => {
        const mine = daily.filter((r: any) => String(r.ad_id) === String(a.id)).map(toRow);
        const life = sumDays(mine);
        const week = sumDays(mine.filter((r) => r.day >= wk));
        const people = ctx.server ? (reach?.ads[String(a.id)] ?? null) : life.reach;
        return {
          id: String(a.id),
          name: a.name as string,
          status: a.status as string | null,
          isVideo: !!a.is_video,
          spendUsd: life.spend,
          purchases: life.pur,
          cpa: div(life.spend, life.pur),
          cpa7: div(week.spend, week.pur),
          // the owner's hook: 3 s views ÷ the people who saw the video
          hook: a.is_video && life.v3 && people ? life.v3 / people : null,
          hold: a.is_video && life.v3 ? div(life.tp, life.v3) : null,
          ctr: div(life.clicks, life.imp),
          lpvRate: div(life.lpv, life.clicks),
          conv: div(life.pur, life.lpv),
          advice: adAdvice(life, week, !!a.is_video, adsetCpa, people),
        };
      }),
    };
  }),
  /** "Quel produit vend cet ad set ?" — the marketer links his ad set to one or more products. */
  'ads.link': proc(['marketer'], z.object({ adsetId: z.string().min(1).max(40), productIds: z.array(z.number().int().positive()).max(20) }), async (ctx, i) => {
    const s = (await ctx.db.query('SELECT marketer_id, product_ids, group_id, link_auto FROM adsets WHERE id = $1', [i.adsetId]))[0];
    if (!s) throw notFound('Ad set introuvable');
    // its ads' landing pages decide (adlinks.ts; « the link wins », the owner, 27 Nov 2026): change the ad's link in Meta
    if (s.link_auto) throw bad('Cet ad set suit la landing page de ses pubs : pour changer son produit, changez le lien de la pub dans Meta.');
    // a group's ad set sells the group's products (Lancer une pub › a group): they follow the group, not a person
    if (s.group_id !== null && s.group_id !== undefined) throw bad('Cet ad set vend un groupe : ses produits sont ceux du groupe.');
    if (!isOwner(ctx) && (s.marketer_id === null || num(s.marketer_id) !== ctx.session.profile.id)) {
      // a marketer partner's chief: also the ad sets of the partner's people (one of its pyramid's chefs: his tree's)
      const lead = partnerLead(ctx);
      const tree = partnerTeam(ctx);
      const team =
        lead !== null &&
        s.marketer_id !== null &&
        (!tree || tree.includes(num(s.marketer_id))) &&
        (await ctx.db.query('SELECT 1 FROM profiles WHERE id = $1 AND agency_id = $2', [s.marketer_id, lead])).length > 0;
      if (!team) throw forbidden('Cet ad set n’est pas à vous');
    }
    // the products of an ad set decide the marketer's share of their profit: he says it once, then only the owner
    // changes it (no moving an ad set onto the best seller at the end of the month)
    if (!isOwner(ctx) && (s.product_ids ?? []).length) throw forbidden('Produits déjà choisis : demandez au propriétaire de les changer');
    if (i.productIds.length) {
      const n = num((await ctx.db.query('SELECT count(*) AS n FROM products WHERE id = ANY($1)', [i.productIds]))[0].n);
      if (n !== new Set(i.productIds).size) throw bad('Produit inconnu');
      // a marketer partner's person: only the products the store gave the marketer
      const given = givenProducts(ctx);
      if (given && i.productIds.some((p) => !given.has(p))) throw forbidden('Ce produit n’est pas confié à votre espace marketer');
    }
    await ctx.db.query('UPDATE adsets SET product_ids = $2, updated_at = now() WHERE id = $1', [i.adsetId, [...new Set(i.productIds)]]);
    return { ok: true };
  }),
  /** Owner gives an ad set to a marketer (or takes it back). */
  'ads.setMarketer': proc(['vendeur'], z.object({ adsetId: z.string().min(1).max(40), marketerId: z.number().int().positive().nullable() }), async (ctx, i) => {
    if (i.marketerId) {
      const p = (await ctx.db.query('SELECT roles FROM profiles WHERE id = $1', [i.marketerId]))[0];
      if (!p || !(p.roles as string[]).some((r) => ['marketer', 'vendeur', 'admin'].includes(r))) throw bad('Cette personne n’a pas le rôle Marketeur');
    }
    const r = await ctx.db.query('UPDATE adsets SET marketer_id = $2, updated_at = now() WHERE id = $1 RETURNING id', [i.adsetId, i.marketerId]);
    if (!r.length) throw notFound('Ad set introuvable');
    return { ok: true };
  }),
  /** Dollar rate (DZD for 1 USD) of a month. */
  // the dollar rate turns ad spend into dinars, and so the marketers' pay: set by the owner, never by a marketer
  'ads.setFx': proc(['vendeur'], z.object({ ym: Ym, rate: z.number().min(ADS_LIMITS.fxRateMin).max(ADS_LIMITS.fxRateMax) }), async (ctx, i) => {
    await ctx.db.query('INSERT INTO fx_rates (ym, rate) VALUES ($1,$2) ON CONFLICT (ym) DO UPDATE SET rate = EXCLUDED.rate', [i.ym, i.rate]);
    return { ok: true };
  }),
  /**
   * "Actualiser": pulls Meta now (server). In the demo there is nothing to pull. A marketer partner's person refreshes
   * no more often than the automatic refresh (every 30 minutes): the Meta connection, and its limits, are the store's.
   */
  // `auto`: the night job (meta-sync). A shop that never linked Meta has nothing to pull: skipped, not an error (the
  // owner, 9 Dec 2026, choice 1: meta-review-3 sent a red alert every night for a job it can never do). A person who
  // presses « Actualiser » without Meta still gets the sentence that says how to link it.
  'ads.sync': proc(['marketer'], z.object({ from: Day, to: Day, auto: z.boolean().optional() }), async (ctx, i) => {
    if (!ctx.server) return { ok: true, demo: true, at: null as string | null };
    const partner = !!ctx.session.profile.agencyId;
    const meta = await getSetting(ctx.db, 'meta');
    if (i.auto && (!meta.adAccountId || !meta.hasToken)) return { ok: true, demo: false, at: null as string | null, skipped: 'no-meta' as const };
    if (!meta.adAccountId || !meta.hasToken)
      throw bad(partner ? 'Meta n’est pas connecté chez ce vendeur : il lie son compte Facebook dans Pilot AI › Comptes.' : 'Meta n’est pas connecté : l’administrateur lie le compte Facebook dans Pilot AI › Comptes (et coche le compte pub).');
    // the night job: also the days a cut left out, and those Meta may still change
    const r = await syncMeta(ctx, i.auto ? await syncFrom(ctx, i.from, 'final') : i.from, i.to, !partner);
    if (r) return { ok: true, demo: false, at: r.at };
    // a partner's person within the 30 minutes: the last refresh stands
    const last = await getRaw<{ at: string } | null>(ctx.db, SYNC_KEY, null);
    return { ok: true, demo: false, at: last?.at ?? null };
  }),
};
