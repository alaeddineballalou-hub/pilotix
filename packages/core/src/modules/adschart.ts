// Marketing › Publicité › Pro, the graph (the owner, 22 Dec 2026: « we can change the graph per cost final per any kpi and
// we have all filters in it », his design « 1 »). The shop's orders day by day come with ads.overview (days[].facts); this
// gives what only the ads know: Meta's numbers (hook, hold, CTR…) and the orders of each ad, for the whole page, one
// product, one campaign or one video. It gives counts, never rates: the page divides them (adsKpis.ts).
import { z } from 'zod';
import { num } from '../db';
import { proc } from '../rpc';
import { getSetting } from '../settings';
import { accountSets, addDays, addFacts, adsIn, dayStart, daySpend, fxTable, moneyOf, moneyRows, NO_FACTS, orderDay, reachOf, type AdIn, type OrderFacts } from './ads';

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Meta's counts of some ads, over a day or a period. */
export interface MetaFacts {
  usd: number;
  /** dinars; the dollar's rate of a month not known: that month is left out (the page says « enter the rate ») */
  dzd: number;
  imp: number;
  clicks: number;
  /** people reached, each ad's added up (somebody who saw two ads: two) */
  reach: number;
  /** the videos alone: people, views of 3 s, ThruPlay (Meta counts « 3 s views » on photos too) */
  vreach: number;
  v3: number;
  /** impressions and 3 s views of the ads whose people Meta gave: an unknown one never makes the hook or the frequency too high */
  rimp: number;
  rv3: number;
  tp: number;
  /** the ads that send to a page (a message ad opens a chat): their clicks, pages opened and leads */
  pclicks: number;
  lpv: number;
  pn: number;
}
export type ChartFacts = MetaFacts & OrderFacts;
const zero = (): ChartFacts => ({ usd: 0, dzd: 0, imp: 0, clicks: 0, reach: 0, vreach: 0, v3: 0, rimp: 0, rv3: 0, tp: 0, pclicks: 0, lpv: 0, pn: 0, ...NO_FACTS() });

export const adsChartProcs = {
  /**
   * `ads`: every ad of the page (of the product, when one is chosen) with its counts over the period: the lines of « by
   * campaign » and « by video », and the two filters' lists. `days`: the counts of each day, of the campaign or the video
   * chosen only. An order belongs to the ad named in its link: one with no known ad (a chat, a call) is in none of them.
   */
  'ads.chart': proc(
    ['marketer'],
    z.object({
      from: Day,
      to: Day,
      productId: z.number().int().positive().nullable().optional(),
      marketerId: z.number().int().positive().nullable().optional(),
      accountId: z.string().regex(/^(all|(act_)?\d{3,25})$/).nullable().optional(),
      campaign: z.string().min(1).max(300).nullable().optional(),
      adId: z.string().min(1).max(40).nullable().optional(),
    }),
    async (ctx, i) => {
      // every ad, whatever campaign is chosen: the lists keep the others to choose (only `days` follow the choice)
      const ads = await adsIn(ctx, { ...i, campaign: null });
      const A = new Map(ads.map((a) => [a.id, a]));
      const ids = [...A.keys()];
      const per = new Map<string, ChartFacts>();
      const days = new Map<string, ChartFacts>();
      const chosen = (a: AdIn) => (!i.campaign || a.campaign === i.campaign) && (!i.adId || a.id === i.adId);
      const of = (m: Map<string, ChartFacts>, k: string) => m.get(k) ?? m.set(k, zero()).get(k)!;
      if (ids.length && i.to >= i.from && Date.parse(i.to) - Date.parse(i.from) <= 400 * 86_400_000) {
        const fx = await fxTable(ctx.db);
        const daily = await ctx.db.query(
          `SELECT d.day::text AS dtext, d.ad_id, d.spend_cents, d.impressions, d.reach, d.clicks, d.lpv, d.video_3s, d.thruplays, s.currency
             FROM ad_daily d LEFT JOIN adsets s ON s.id = d.adset_id WHERE d.ad_id = ANY($1) AND d.day BETWEEN $2 AND $3`,
          [ids, i.from, i.to],
        );
        // an ad that opened no page over the whole period sends to a chat
        const paged = new Set<string>();
        for (const r of daily) if (num(r.lpv) > 0) paged.add(String(r.ad_id));
        for (const r of daily) {
          const a = A.get(String(r.ad_id))!;
          const day = String(r.dtext).slice(0, 10);
          const sp = daySpend(fx, day, num(r.spend_cents), r.currency);
          const rate = fx(day.slice(0, 7));
          const x: Partial<MetaFacts> = {
            usd: sp.spendCents / 100,
            dzd: sp.dzdCents != null ? sp.dzdCents / 100 : rate === null ? 0 : (sp.spendCents / 100) * rate,
            imp: num(r.impressions),
            clicks: num(r.clicks),
            reach: num(r.reach),
            rimp: num(r.impressions),
            ...(a.isVideo ? { vreach: num(r.reach), v3: num(r.video_3s), rv3: num(r.video_3s), tp: num(r.thruplays) } : {}),
            ...(paged.has(a.id) ? { pclicks: num(r.clicks), lpv: num(r.lpv) } : {}),
          };
          for (const f of [of(per, a.id), ...(chosen(a) ? [of(days, day)] : [])]) for (const [k, v] of Object.entries(x)) f[k as keyof MetaFacts] += v as number;
        }
        // a person who saw a video on three days is one person: Meta's own count of the period (the demo has no Meta)
        if (ctx.server) {
          const people = await reachOf(ctx, i.from, i.to, (await accountSets(ctx.db, i.accountId)).pick);
          for (const [id, f] of per) {
            f.reach = people?.ads[id] ?? 0;
            f.vreach = A.get(id)!.isVideo ? f.reach : 0;
            if (!f.reach) f.rimp = f.rv3 = 0;
          }
        }
        const plans = await getSetting(ctx.db, 'payPlans');
        const span = [ids, dayStart(i.from), dayStart(addDays(i.to, 1))];
        const mine = new Map<string, any[]>();
        const byDay = new Map<string, any[]>();
        const push = (m: Map<string, any[]>, k: string, o: any) => (m.get(k) ?? m.set(k, []).get(k)!).push(o);
        for (const o of await moneyRows(ctx.db, `o.utm->>'ad_id' = ANY($1) AND o.created_at >= $2 AND o.created_at < $3`, span, `, o.utm->>'ad_id' AS ad`)) {
          const a = A.get(String(o.ad))!;
          const day = orderDay(o.created_at);
          push(mine, a.id, o);
          if (paged.has(a.id)) of(per, a.id).pn++;
          if (!chosen(a)) continue;
          push(byDay, day, o);
          if (paged.has(a.id)) of(days, day).pn++;
        }
        for (const [k, list] of mine) addFacts(of(per, k), await moneyOf(ctx.db, list, 0, 1, plans));
        for (const [k, list] of byDay) addFacts(of(days, k), await moneyOf(ctx.db, list, 0, 1, plans));
        for (const o of await ctx.db.query(
          `SELECT o.utm->>'ad_id' AS ad, o.created_at FROM sales o WHERE o.utm->>'ad_id' = ANY($1) AND o.created_at >= $2 AND o.created_at < $3 AND o.conf_status = 'duplicate'`,
          span,
        )) {
          of(per, String(o.ad)).dup++;
          if (chosen(A.get(String(o.ad))!)) of(days, orderDay(o.created_at)).dup++;
        }
      }
      return {
        // (an ad with nothing in the period: neither money spent nor an order)
        ads: ads
          .filter((a) => per.has(a.id))
          .map((a) => ({ ...a, facts: per.get(a.id)! }))
          .sort((a, b) => b.facts.usd - a.facts.usd || a.name.localeCompare(b.name)),
        days: [...days].map(([day, facts]) => ({ day, facts })).sort((a, b) => a.day.localeCompare(b.day)),
      };
    },
  ),
};
