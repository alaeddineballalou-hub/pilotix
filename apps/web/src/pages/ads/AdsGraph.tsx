// Marketing › Publicité › Pro: one graph for every number (the owner, 22 Dec 2026: « we can change the graph per cost final
// per any kpi and we have all filters in it, something easy to use and contain everything in », his design « 1 » with every
// KPI he uses, then « put it as drop down and we choose the KPI tracked »). A KPI chosen in the list: its graph, by day, product, campaign or video, against
// the days before when « Comparer » is on. The rates are worked out in shared/adskpis.ts, by the products table's rules.
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ADS_KPI, ADS_KPIS, type AdsKpi, kpiLimit, kpiOpen, type KpiFacts, sumKpiFacts } from '@pilotix/shared';
import type { Out } from '../../lib/backend';
import { da, dec2, n, pct, usd } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { store } from '../../lib/store';
import { labelStep, shortDayIn, useBox, useLoc } from '../../ui/chart';
import { daysText } from '../../ui/DateRange';
import { ErrorBox, Icon } from '../../ui/kit';
import { bucketsOf, openFrom, type Point, scaleOf } from './graphData';
import { type CardKind, type CardLine, SponsorCard } from './SponsorCard';
import './adsGraph.css';

type Ov = Out<'ads.overview'>;
type By = 'day' | 'product' | 'campaign' | 'video';
const GROUPS = ['sponsor', 'video', 'conf', 'del', 'final'] as const;
const ROWS = 12;
/** The orders a pressed day opens, by the number shown. */
const KIND: Partial<Record<AdsKpi, CardKind>> = { quality: 'fake', confirmed: 'confirmed', confRate: 'confirmed', cpc: 'confirmed', delivered: 'delivered', delRate: 'delivered', returns: 'returns', cpd: 'delivered', finalRate: 'delivered', finalCost: 'delivered', net: 'delivered' };

export interface GraphScope {
  range: { from: string; to: string };
  before: { from: string; to: string };
  compare: boolean;
  productId: number | null;
  marketerId: number | null;
  accountId: string;
  /** false: the page's own numbers are not there yet (Meta is read with them) */
  ready: boolean;
  /** the same for the days before (ads.chart does not read Meta itself) */
  oldReady: boolean;
}
export type Graph = ReturnType<typeof useAdsGraph>;

/** The graph's own filters (a campaign, a video) and what the ads know (ads.chart), now and before. */
export function useAdsGraph(s: GraphScope) {
  const [pick, setPick] = useState<{ of: number | null; campaign: string | null; adId: string | null }>({ of: null, campaign: null, adId: null });
  // another product: its own campaigns and videos
  const mine = pick.of === s.productId ? pick : { of: s.productId, campaign: null, adId: null };
  const input = { productId: s.productId, marketerId: s.marketerId, accountId: s.accountId, campaign: mine.campaign, adId: mine.adId };
  const now = useRpc('ads.chart', { ...s.range, ...input }, { enabled: s.ready });
  const old = useRpc('ads.chart', { ...s.before, ...input }, { enabled: s.oldReady && s.compare, placeholderData: undefined });
  return {
    scope: s,
    now,
    old,
    campaign: mine.campaign,
    adId: mine.adId,
    setCampaign: (campaign: string | null) => setPick({ of: s.productId, campaign, adId: null }),
    setAd: (adId: string | null) => setPick({ of: s.productId, campaign: mine.campaign, adId }),
  };
}

/** The two filters only the ads know, in the row of the page's own filters. */
export function GraphFilters({ g, className = 'field' }: { g: Graph; className?: string }) {
  const { t } = useTranslation();
  const ads = g.now.data?.ads ?? [];
  const campaigns = [...new Set(ads.map((a) => a.campaign).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b));
  if (g.campaign && !campaigns.includes(g.campaign)) campaigns.unshift(g.campaign);
  const videos = ads.filter((a) => !g.campaign || a.campaign === g.campaign);
  return (
    <>
      <label className={className}>
        <span className="lab">{t('ads.graph.campaign')}</span>
        <select value={g.campaign ?? ''} aria-label={t('ads.graph.campaign')} onChange={(e) => g.setCampaign(e.target.value || null)}>
          <option value="">{t('ads.graph.allCampaigns')}</option>
          {campaigns.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
      <label className={className}>
        <span className="lab">{t('ads.graph.video')}</span>
        <select value={g.adId ?? ''} aria-label={t('ads.graph.video')} onChange={(e) => g.setAd(e.target.value || null)}>
          <option value="">{t('ads.graph.allVideos')}</option>
          {g.adId && !videos.some((a) => a.id === g.adId) && <option value={g.adId}>{g.adId}</option>}
          {videos.map((a) => (
            <option key={a.id} value={a.id}>
              {`${a.name} · ${a.adset}`}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

const META = ['imp', 'clicks', 'reach', 'vreach', 'v3', 'rimp', 'rv3', 'tp', 'pclicks', 'lpv', 'pn'] as const;
const metaOf = (f: Partial<KpiFacts> | undefined) => Object.fromEntries(META.map((k) => [k, f?.[k] ?? 0])) as Partial<KpiFacts>;
/** An overview's money as facts (a product's row, a group's, the totals). */
const moneyFacts = (m: Partial<Ov['totals']>, spendUsd: number): Partial<KpiFacts> => ({ usd: spendUsd, dzd: m.pub ?? 0, n: m.n, dup: m.dup, att: m.att, c: m.c, ref: m.ref, d: m.d, r: m.r, run: m.run, ret: m.ret, avant: m.avant });

type ChartOut = Out<'ads.chart'>;
/** The whole period: the page's totals (or the campaign's, the video's), with Meta's counts of the ads. */
function wholeOf(d: Ov | null | undefined, c: ChartOut | undefined, g: Graph): KpiFacts | null {
  const ads = (c?.ads ?? []).filter((a) => (!g.campaign || a.campaign === g.campaign) && (!g.adId || a.id === g.adId)).map((a) => a.facts);
  if (g.campaign || g.adId) return c ? sumKpiFacts(ads) : null;
  return d ? sumKpiFacts([moneyFacts(d.totals, d.totals.spendUsd), metaOf(sumKpiFacts(ads))]) : null;
}
/** Each day of the period, in order. */
function daysOf(d: Ov | null | undefined, c: ChartOut | undefined, g: Graph): KpiFacts[] | null {
  if (!d) return null;
  const by = new Map((c?.days ?? []).map((x) => [x.day, x.facts]));
  if (g.campaign || g.adId) return c ? d.days.map((x) => sumKpiFacts([by.get(x.day) ?? {}])) : null;
  return d.days.map((x) => sumKpiFacts([{ ...x.facts, usd: x.spendUsd, dzd: x.spendDzd ?? 0 }, metaOf(by.get(x.day))]));
}
interface Line {
  key: string;
  name: string;
  sub?: string;
  facts: KpiFacts;
}
/** The lines of « by product », « by campaign » and « by video ». */
function linesOf(by: Exclude<By, 'day'>, d: Ov | null | undefined, c: ChartOut | undefined, g: Graph): Line[] {
  const ads = (c?.ads ?? []).filter((a) => (!g.campaign || a.campaign === g.campaign) && (!g.adId || a.id === g.adId));
  // (many ads have the same name, « ad copie 02 »: their ad set tells them apart, the owner, 22 Dec 2026)
  if (by === 'video') return ads.map((a) => ({ key: a.id, name: a.name, sub: a.adset, facts: sumKpiFacts([a.facts]) }));
  if (by === 'campaign') {
    const m = new Map<string, Partial<KpiFacts>[]>();
    for (const a of ads) (m.get(a.campaign ?? '—') ?? m.set(a.campaign ?? '—', []).get(a.campaign ?? '—')!).push(a.facts);
    return [...m].map(([name, l]) => ({ key: name, name, facts: sumKpiFacts(l) }));
  }
  if (!d) return [];
  const of = (pid: number) => sumKpiFacts(ads.filter((a) => a.productId === pid).map((a) => a.facts));
  if (g.campaign || g.adId) {
    const names = new Map(d.catalog.map((p) => [p.id, p.name]));
    return [...new Set(ads.map((a) => a.productId).filter((p): p is number => p !== null))].map((p) => ({ key: String(p), name: names.get(p) ?? `#${p}`, facts: of(p) }));
  }
  return [
    ...d.products.map((p) => ({ key: String(p.productId), name: p.name, facts: sumKpiFacts([moneyFacts(p.money, p.spendUsd), metaOf(of(p.productId))]) })),
    ...d.groups.map((x) => ({ key: `g${x.groupId}`, name: x.name, facts: sumKpiFacts([moneyFacts(x.money, x.spendUsd)]) })),
  ];
}

export function kpiText(k: AdsKpi, v: number | null, fxOk = true): string {
  if (v === null || !isFinite(v)) return '—';
  switch (ADS_KPI[k].unit) {
    case 'usd':
      return usd(v);
    case 'da':
      return fxOk ? da(Math.round(v)) : '—';
    case 'pct':
      return pct(v, Math.abs(v) < 0.1 ? 1 : 0);
    case 'x':
      return dec2(v);
    default:
      return n(Math.round(v));
  }
}
const axisText = (k: AdsKpi, v: number): string => {
  switch (ADS_KPI[k].unit) {
    case 'pct':
      return pct(v, v !== 0 && Math.abs(v) < 0.1 ? 1 : 0);
    case 'n':
      return n(v);
    default:
      return dec2(v);
  }
};

const algToday = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);

export function AdsGraph({ g, d, old, onProduct }: { g: Graph; d: Ov; old: Ov | null; onProduct?: (id: number) => void }) {
  const { t, i18n } = useTranslation();
  const loc = useLoc();
  const [view, setView] = useState<{ k: AdsKpi; by: By }>(() => {
    const [k, by] = (store.get('ads-graph') ?? '').split('|');
    return { k: ADS_KPIS.includes(k as AdsKpi) ? (k as AdsKpi) : 'finalCost', by: ['day', 'product', 'campaign', 'video'].includes(by) ? (by as By) : 'day' };
  });
  const show = (v: Partial<typeof view>) => {
    const x = { ...view, ...v };
    setView(x);
    setAll(false);
    store.set('ads-graph', `${x.k}|${x.by}`);
  };
  const [all, setAll] = useState(false);
  const [card, setCard] = useState<{ line: CardLine; kind: CardKind; from: string; to: string } | null>(null);
  const { k } = view;
  const rule = ADS_KPI[k];
  const s = g.scope;
  // while another campaign, video or period loads, the last answer is another choice's: never shown under this one
  const c = g.now.isPlaceholderData ? undefined : g.now.data;
  const cOld = s.compare ? g.old.data : undefined;
  const fxOk = !!d.fx.rate && !d.fx.missing;
  const oldFx = !!old?.fx.rate && !old.fx.missing;
  const own = !!(g.campaign || g.adId);
  // what can be compared: a product alone has no « by product », a video alone is only a line
  const bys: By[] = g.adId ? ['day'] : (['day', ...(s.productId ? [] : ['product']), ...(g.campaign ? [] : ['campaign']), 'video'] as By[]);
  const by = bys.includes(view.by) ? view.by : 'day';

  const whole = useMemo(() => wholeOf(d, c, g), [d, c, g.campaign, g.adId]);
  const wholeOld = useMemo(() => (s.compare ? wholeOf(old, cOld, g) : null), [old, cOld, s.compare, g.campaign, g.adId]);
  const days = useMemo(() => daysOf(d, c, g), [d, c, g.campaign, g.adId]);
  const daysOld = useMemo(() => (s.compare ? daysOf(old, cOld, g) : null), [old, cOld, s.compare, g.campaign, g.adId]);
  const val = (kk: AdsKpi, f: KpiFacts | null, ok = fxOk) => (f && (ADS_KPI[kk].unit !== 'da' || ok) ? ADS_KPI[kk].of(f) : null);

  const change = (kk: AdsKpi) => {
    const now = val(kk, whole);
    const was = val(kk, wholeOld, oldFx);
    if (now === null || was === null) return null;
    const { unit, up } = ADS_KPI[kk];
    const open = !!whole && kpiOpen(kk, whole);
    // a rate: in points (30 % → 33 % is +3 pts, never « +10 % »); the profit: in dinars; the rest in %
    const x = unit === 'pct' ? (now - was) * 100 : kk === 'net' ? now - was : was ? ((now - was) / Math.abs(was)) * 100 : null;
    if (x === null) return null;
    const r = unit === 'pct' ? Math.round(x * 10) / 10 : Math.round(x);
    const size = unit === 'pct' ? t('ads.graph.pts', { v: dec2(Math.abs(r)) }) : kk === 'net' ? da(Math.abs(r)) : `${n(Math.abs(r))} %`;
    return { text: r ? `${r > 0 ? '▲' : '▼'} ${size}` : '=', tone: !r || !up || open ? '' : r * up > 0 ? 'good' : 'bad' };
  };

  const ch = change(k);

  const buckets = bucketsOf(d.from, d.to, algToday());
  const limit = whole && (rule.unit !== 'da' || fxOk) ? kpiLimit(k, whole) : null;
  const canList = d.owner && !s.marketerId;
  const openList = (f: KpiFacts, from: string, to: string, name: string, only: { productId: number | null; adId?: string; campaign?: string }) => {
    const nums: CardLine['nums'] = { leads: f.n, fake: f.att, confirmed: f.c, toCall: Math.max(0, f.n - f.c - f.ref - f.att), cancelled: f.ref, delivered: f.d, run: f.run, returns: f.r, dup: f.dup };
    const want = KIND[k] ?? 'leads';
    setCard({ line: { ...only, name, nums }, kind: nums[want] ? want : 'leads', from, to });
  };
  const scopeName = g.adId ? (g.now.data?.ads.find((a) => a.id === g.adId)?.name ?? g.adId) : (g.campaign ?? d.catalog.find((p) => p.id === s.productId)?.name ?? t('ads.allProducts'));

  const lines = by === 'day' ? [] : linesOf(by, d, c, g);
  const linesOld = by === 'day' || !s.compare ? null : new Map(linesOf(by, old, cOld, g).map((l) => [l.key, l.facts]));
  // the leads no ad is known for (a chat, a call, a link without its ad): in no campaign and no video
  const noAd = d.owner && !s.marketerId && (own || by === 'campaign' || by === 'video') && c ? Math.max(0, d.totals.n - c.ads.reduce((x, a) => x + a.facts.n, 0)) : 0;
  const busy = !c && !g.now.error;
  // the ads' numbers are missing: what needs them waits (or says the error), the shop's own numbers do not
  const needsAds = own || rule.from === 'meta' || by === 'campaign' || by === 'video';
  const open = !!whole && kpiOpen(k, whole);

  return (
    <div className="agx">
      <div className="agx-head">
        <label className="agx-pick">
          <span className="lab">{t('ads.graph.kpi')}</span>
          <select value={k} onChange={(e) => show({ k: e.target.value as AdsKpi })}>
            {GROUPS.map((gr) => (
              <optgroup key={gr} label={t(`ads.graph.g.${gr}`)}>
                {ADS_KPIS.filter((x) => ADS_KPI[x].group === gr).map((x) => (
                  <option key={x} value={x}>
                    {t(`ads.graph.k.${x}`)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <div className={`agx-now${k === 'net' && (val(k, whole) ?? 0) < 0 ? ' neg' : ''}`}>
          <b className="ltr">{kpiText(k, val(k, whole))}</b>
          {ch && <small className={`ltr ${ch.tone}`}>{ch.text}</small>}
          <span className="note">{t(`ads.graph.how.${k}`)}</span>
        </div>
        {own && (
          <div className="agx-own">
            {g.campaign && (
              <button type="button" title={t('ads.graph.clear')} onClick={() => g.setCampaign(null)}>
                <bdi>{g.campaign}</bdi> <Icon name="x" />
              </button>
            )}
            {g.adId && (
              <button type="button" title={t('ads.graph.clear')} onClick={() => g.setAd(null)}>
                <bdi>{[scopeName, g.now.data?.ads.find((a) => a.id === g.adId)?.adset].filter(Boolean).join(' · ')}</bdi> <Icon name="x" />
              </button>
            )}
          </div>
        )}
        {bys.length > 1 && <div className="agx-by" role="group" aria-label={t('ads.graph.by')}>
          {bys.map((b) => (
            <button key={b} type="button" aria-pressed={b === by} className={b === by ? 'on' : ''} onClick={() => show({ by: b })}>
              {t(`ads.graph.b.${b}`)}
            </button>
          ))}
        </div>}
      </div>

      {g.now.error && needsAds ? (
        <ErrorBox error={g.now.error} onRetry={() => g.now.refetch()} />
      ) : by === 'day' ? (
        <LineChart
          key={`${k}|${d.from}|${d.to}`}
          k={k}
          fxOk={fxOk}
          limit={limit}
          wait={busy && needsAds}
          loc={loc}
          points={buckets.map((b) => {
            const f = days ? sumKpiFacts(days.slice(b.a, b.b)) : null;
            const o = daysOld ? sumKpiFacts(daysOld.slice(b.a, b.b)) : null;
            return { ...b, f, v: val(k, f), open: !!f && kpiOpen(k, f), was: o ? val(k, o, oldFx) : null };
          })}
          before={s.compare && daysOld ? s.before : null}
          range={{ from: d.from, to: d.to }}
          onOpen={canList ? (p) => p.f && p.f.n + p.f.dup > 0 && openList(p.f, p.from, p.to, scopeName, { productId: s.productId, ...(g.adId ? { adId: g.adId } : {}), ...(g.campaign ? { campaign: g.campaign } : {}) }) : undefined}
        />
      ) : (
        <Bars
          k={k}
          fxOk={fxOk}
          all={all}
          onAll={() => setAll(true)}
          lines={lines.map((l) => {
            const o = linesOld?.get(l.key) ?? null;
            const lim = kpiLimit(k, l.facts);
            const v = val(k, l.facts);
            const op = kpiOpen(k, l.facts);
            return { ...l, v, open: op, was: o ? val(k, o, oldFx) : null, over: v !== null && !op && lim !== null && (rule.up > 0 ? v < lim : v > lim) };
          })}
          compared={!!linesOld}
          wait={busy && needsAds}
          onPick={(l) => (by === 'video' ? g.setAd(l.key) : by === 'campaign' ? l.key !== '—' && g.setCampaign(l.key) : !l.key.startsWith('g') && onProduct?.(Number(l.key)))}
          canPick={(l) => by === 'video' || (by === 'campaign' ? l.key !== '—' : !!onProduct && !l.key.startsWith('g'))}
        />
      )}
      <ul className="agx-notes note">
        {open && <li>{t(rule.waits === 'call' ? 'ads.graph.openCall' : 'ads.graph.openRoad')}</li>}
        {(k === 'hook' || k === 'freq') && by === 'day' && <li>{t('ads.graph.people')}</li>}
        {noAd > 0 && <li>{t('ads.graph.noAd', { n: n(noAd), of: n(d.totals.n) })}</li>}
        {own && <li>{t('ads.graph.onlyGraph')}</li>}
        {rule.unit === 'da' && !fxOk && <li>{t('ads.fxMissing')}</li>}
        {s.compare && !!old && <li>{t('ads.cmpWith', { days: daysText(s.before, i18n.language) })}</li>}
      </ul>
      {card && <SponsorCard line={card.line} kind={card.kind} from={card.from} to={card.to} accountId={s.accountId} onClose={() => setCard(null)} />}
    </div>
  );
}

type Pt = Point & { a: number; from: string; to: string; f: KpiFacts | null; was: number | null };

function LineChart({ k, wait, points, limit, before, range, loc, fxOk, onOpen }: { k: AdsKpi; wait: boolean; points: Pt[]; limit: number | null; before: { from: string; to: string } | null; range: { from: string; to: string }; loc: string; fxOk: boolean; onOpen?: (p: Pt) => void }) {
  const { t, i18n } = useTranslation();
  const [ref, box] = useBox();
  const [at, setAt] = useState<number | null>(null);
  const touch = useRef(false);
  const W = Math.max(260, box.w);
  const H = box.h || 300;
  const small = W < 520;
  const { min, max, ticks } = scaleOf(points, points.map((p) => p.was), limit, ADS_KPI[k].unit === 'n');
  const labels = ticks.map((v) => axisText(k, v));
  const L = 14 + Math.max(...labels.map((x) => x.length)) * 7.2;
  const R = 14;
  const T = 22;
  const B = 28;
  const count = points.length;
  const x = (i: number) => (count < 2 ? (L + W - R) / 2 : L + ((W - R - L) * i) / (count - 1));
  const y = (v: number) => T + (1 - (Math.min(max, Math.max(min, v)) - min) / (max - min)) * (H - T - B);
  const day = (p: { from: string; to: string }) =>
    p.from === p.to
      ? new Intl.DateTimeFormat(loc, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC', numberingSystem: 'latn' } as Intl.DateTimeFormatOptions).format(Date.parse(p.from))
      : daysText(p, i18n.language);
  const shift = before ? Math.round((Date.parse(range.from) - Date.parse(before.from)) / 86_400_000) : 0;
  const dayBefore = (d: string) => new Date(Date.parse(d) - shift * 86_400_000).toISOString().slice(0, 10);
  if (!points.some((p) => p.v !== null || p.was !== null))
    return (
      <>
        {/* the same place in the page as the drawing below: its size is measured on this one box (a graph drawn late was 16 px high) */}
        {null}
        <div key="chart" className="agx-chart none" ref={ref}>
          <p className="agx-none">{t(wait ? 'ads.graph.loading' : 'ads.graph.none')}</p>
        </div>
        {null}
      </>
    );
  // the line, in pieces: full where it is final, dashed where orders are still open; a day without a number breaks it
  const seg: { d: string; open: boolean }[] = [];
  const dots: number[] = [];
  points.forEach((p, i) => {
    if (p.v === null) return;
    const q = points[i + 1];
    if (q && q.v !== null) seg.push({ d: `M${x(i)} ${y(p.v)}L${x(i + 1)} ${y(q.v)}`, open: p.open || q.open });
    if ((!q || q.v === null) && (i === 0 || points[i - 1].v === null)) dots.push(i);
  });
  const was = points.map((p, i) => (p.was === null ? '' : `${i && points[i - 1].was !== null ? 'L' : 'M'}${x(i)} ${y(p.was)}`)).join('');
  const grey = openFrom(points);
  const gx = grey < count ? Math.max(L, count < 2 ? L : x(grey) - (x(1) - x(0)) / 2) : 0;
  const step = labelStep(count, W - L - R);
  const p = at === null ? null : (points[at] ?? null);
  const find = (cx: number, el: Element) => {
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.min(count - 1, count < 2 ? 0 : Math.round(((cx - r.left - L) / (W - R - L)) * (count - 1))));
  };
  const orders = p?.f ? p.f.n : 0;
  return (
    <>
      <div className="agx-leg">
        <span>
          <i className="now" />
          {daysText(range, i18n.language)}
        </span>
        {before && (
          <span>
            <i className="was" />
            {daysText(before, i18n.language)}
          </span>
        )}
        {limit !== null && (
          <span>
            <i className={ADS_KPI[k].up > 0 ? 'lim goal' : 'lim'} />
            {t(ADS_KPI[k].up > 0 ? 'ads.graph.goal' : 'ads.graph.limit', { v: kpiText(k, limit) })}
          </span>
        )}
      </div>
      <div
        key="chart"
        className={`agx-chart${onOpen ? ' press' : ''}`}
        ref={ref}
        tabIndex={0}
        role="group"
        aria-label={`${t(`ads.graph.k.${k}`)} · ${daysText(range, i18n.language)}`}
        onPointerDown={(e) => (touch.current = e.pointerType !== 'mouse')}
        onPointerMove={(e) => setAt(find(e.clientX, e.currentTarget))}
        onPointerLeave={(e) => e.pointerType === 'mouse' && setAt(null)}
        onClick={(e) => {
          const i = find(e.clientX, e.currentTarget);
          setAt(i);
          // a finger: the first press shows the day, its orders are the button under the graph
          if (!touch.current) onOpen?.(points[i]);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            setAt((v) => Math.max(0, Math.min(count - 1, (v ?? count - 1) + (e.key === 'ArrowRight' ? 1 : -1))));
          } else if (e.key === 'Enter' && p) onOpen?.(p);
          else if (e.key === 'Escape') setAt(null);
        }}
      >
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
          {grey < count && (
            <g className="open">
              <rect x={gx} y={T - 14} width={W - R - gx} height={H - T - B + 14} />
              {W - R - gx > 90 && (
                <text x={W - R - 6} y={T - 2} textAnchor="end">
                  {t('ads.graph.notFinal')}
                </text>
              )}
            </g>
          )}
          {ticks.map((v, i) => (
            <g key={v}>
              <line className={Math.abs(v) < 1e-9 ? 'base' : 'g'} x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
              <text className="ax" x={L - 8} y={y(v) + 4} textAnchor="end">
                {labels[i]}
              </text>
            </g>
          ))}
          {points.map((q, i) =>
            (count - 1 - i) % step === 0 ? (
              <text key={q.from} className="ax" x={x(i)} y={H - 8} textAnchor={count < 2 ? 'middle' : x(i) < L + 24 ? 'start' : x(i) > W - R - 24 ? 'end' : 'middle'}>
                {shortDayIn(loc, q.from)}
              </text>
            ) : null,
          )}
          {limit !== null && <line className={ADS_KPI[k].up > 0 ? 'lim goal' : 'lim'} x1={L} x2={W - R} y1={y(limit)} y2={y(limit)} />}
          <path className="was" d={was} />
          {seg.map((q) => (
            <path key={q.d} className={q.open ? 'now o' : 'now'} d={q.d} />
          ))}
          {dots.map((i) => (
            <circle key={i} className="pt" cx={x(i)} cy={y(points[i].v!)} r={4} />
          ))}
          {points.map((q, i) => (q.v !== null && q.v > max ? <path key={`t${i}`} className="cut" d={`M${x(i) - 5} ${T - 2}L${x(i)} ${T - 9}L${x(i) + 5} ${T - 2}Z`} /> : q.was !== null && q.was > max ? <path key={`w${i}`} className="cut w" d={`M${x(i) - 5} ${T - 2}L${x(i)} ${T - 9}L${x(i) + 5} ${T - 2}Z`} /> : null))}
          {p && (
            <g>
              <line className="cross" x1={x(at!)} x2={x(at!)} y1={T - 8} y2={H - B} />
              {p.was !== null && <circle className="ptw" cx={x(at!)} cy={y(p.was)} r={4} />}
              {p.v !== null && <circle className="pt" cx={x(at!)} cy={y(p.v)} r={5.5} />}
            </g>
          )}
        </svg>
        {p && !small && (
          <div className={`agx-tip${x(at!) > W / 2 ? ' left' : ''}`} style={{ left: x(at!) }} role="status">
            <Words p={p} k={k} fxOk={fxOk} day={day} old={before ? { from: dayBefore(p.from), to: dayBefore(p.to) } : null} />
            {onOpen && orders > 0 && <em>{t('ads.graph.press', { count: orders })}</em>}
          </div>
        )}
      </div>
      {small && (
        <div className="agx-day" role="status">
          {p ? (
            <>
              <div>
                <Words p={p} k={k} fxOk={fxOk} day={day} old={before ? { from: dayBefore(p.from), to: dayBefore(p.to) } : null} />
              </div>
              {onOpen && orders > 0 && (
                <button type="button" className="btn small" onClick={() => onOpen(p)}>
                  {t('ads.graph.see', { count: orders })}
                </button>
              )}
            </>
          ) : (
            <span className="note">{t('ads.graph.touch')}</span>
          )}
        </div>
      )}
    </>
  );
}

function Words({ p, k, fxOk, day, old }: { p: Pt; k: AdsKpi; fxOk: boolean; day: (p: { from: string; to: string }) => string; old: { from: string; to: string } | null }) {
  const { t } = useTranslation();
  return (
    <>
      <span className="d">{day(p)}</span>
      <b className="ltr">{kpiText(k, p.v, fxOk)}</b>
      {old && (
        <span>
          {day(old)} : <span className="ltr">{kpiText(k, p.was)}</span>
        </span>
      )}
      {p.open && <span>{t('ads.graph.notFinal')}</span>}
    </>
  );
}

type BarLine = Line & { v: number | null; was: number | null; open: boolean; over: boolean };

function Bars({ k, wait, lines, compared, fxOk, all, onAll, onPick, canPick }: { k: AdsKpi; wait: boolean; lines: BarLine[]; compared: boolean; fxOk: boolean; all: boolean; onAll: () => void; onPick: (l: BarLine) => void; canPick: (l: BarLine) => boolean }) {
  const { t } = useTranslation();
  // a product or a video that spent nothing and sold nothing says nothing
  const sorted = lines.filter((l) => l.facts.usd > 0 || l.facts.n > 0).sort((a, b) => (b.v ?? -Infinity) - (a.v ?? -Infinity) || b.facts.usd - a.facts.usd);
  if (!sorted.length || wait) return <p className="agx-none">{t(wait ? 'ads.graph.loading' : 'ads.graph.none')}</p>;
  const shown = all ? sorted : sorted.slice(0, ROWS);
  const vals = sorted.flatMap((l) => [l.v, compared ? l.was : null]).filter((x): x is number => x !== null);
  const hi = Math.max(0, ...vals);
  const lo = Math.min(0, ...vals);
  const span = hi - lo || 1;
  const at = (v: number) => ((v - lo) / span) * 100;
  return (
    <>
      <div className="agx-leg">
        <span>
          <i className="bar" />
          {t('ads.graph.now')}
        </span>
        {compared && (
          <span>
            <i className="tick" />
            {t('ads.graph.was')}
          </span>
        )}
        {sorted.some((l) => l.open) && (
          <span>
            <i className="bar o" />
            {t('ads.graph.notFinal')}
          </span>
        )}
      </div>
      <ol className="agx-bars">
        {shown.map((l) => {
          const inside = (
            <>
              <span className="nm">
                <b title={l.name}>
                  <bdi>{l.name}</bdi>
                </b>
                {l.sub && (
                  <small className="set" title={l.sub}>
                    <bdi>{l.sub}</bdi>
                  </small>
                )}
                <small>
                  <span className="ltr">{usd(l.facts.usd, 0)}</span> · {t('ads.graph.leads', { count: l.facts.n })}
                </small>
              </span>
              <span className="tr" aria-hidden="true">
                {l.v !== null && <i className={`${l.open ? 'o' : ''}${l.over || l.v < 0 ? ' neg' : ''}`} style={{ left: `${at(Math.min(0, l.v))}%`, width: `${(Math.abs(l.v) / span) * 100}%` }} />}
                {compared && l.was !== null && <u style={{ left: `${at(l.was)}%` }} />}
              </span>
              <span className="vl">
                <b className="ltr">{kpiText(k, l.v, fxOk)}</b>
                {l.over ? <small className="neg">{t(`ads.graph.over.${ADS_KPI[k].unit === 'da' ? 'cost' : 'low'}`)}</small> : compared && <small className="ltr">{kpiText(k, l.was)}</small>}
              </span>
            </>
          );
          return (
            <li key={l.key}>
              {canPick(l) ? (
                <button type="button" onClick={() => onPick(l)} title={t('ads.graph.pick')}>
                  {inside}
                  <Icon name="chevron" />
                </button>
              ) : (
                <div>{inside}</div>
              )}
            </li>
          );
        })}
      </ol>
      {sorted.length > shown.length && (
        <button type="button" className="btn small agx-more" onClick={onAll}>
          {t('ads.graph.more', { count: sorted.length - shown.length })}
        </button>
      )}
    </>
  );
}
