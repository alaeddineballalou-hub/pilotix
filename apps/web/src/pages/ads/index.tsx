// Publicité (marketer): Meta spend against the shop's real orders. Everything is computed in core (ads.*);
// this page only shows it, with the original layout (#ads: header controls, KPIs, products, ad sets, days, months).
import { ADS_LIMITS, adsDeliveryRate, MENU_TABS, menuTabName } from '@pilotix/shared';
import { Fragment, ReactNode, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PageProps } from '../registry';
import { da, n, pct, usd, when } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { store } from '../../lib/store';
import { useAdsAccount } from './account';
import { useCompare } from './compare';
import { DateRange, daysBefore, daysText, shortcutDays } from '../../ui/DateRange';
import { Empty, ErrorBox, Help, Icon, Loading, StageBar } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { AdsGraph, GraphFilters, useAdsGraph } from './AdsGraph';
import { Marketer } from './Marketer';
import { PhoneMarketing } from './PhoneAds';
import { Formulaires } from './Formulaires';
import { Campagnes } from './Campagnes';
import { Catalogue } from './Catalogue';
import { Strategies } from './Strategies';
import { featureIsOn } from '../../lib/features';
import { useIsPhone } from '../../lib/useMedia';
import { AdsetButtons, PubHub, useControls } from './pilot/Hub';
import { adStatusLabel } from './adStatus';
import { asksMove, diagDo } from './diag';
import { metaText } from './metaText';
import { freqText, freqTone, RATE_LIMITS, rateTone } from './videoRates';
import type { Out } from '../../lib/backend';
import { VideoActions } from './VideoActions';
import { type CardKind, type CardLine, SponsorCard } from './SponsorCard';
import './ads.css';
import { tabOn } from '../../lib/rights';

/** Marketing: Publicité (Meta spend face to the real orders), Formulaires (the ads' lead forms become orders,
 *  Formulaires.tsx), Campagnes (WhatsApp offers to the customers who said yes, Campagnes.tsx), Catalogue (the shop's
 *  lists of products sent to its Meta and TikTok catalogs, Catalogue.tsx, and what they bring, CatalogueResults.tsx)
 *  and Marketer (paying marketers per ad set). AI Spy (competitors' Facebook ads in Algeria, Spy.tsx) is a page of AI
 *  Pilot (#/spy), Influenceurs (ads in the shop's name and a creator's, Influenceurs.tsx) a page of Partenaires
 *  (#/influenceurs); old links go there (main.tsx). */
export function Marketing({ sub, rest }: PageProps) {
  const { t } = useTranslation();
  // phones: every KPI to decide (won / lost, where the money goes, what to do), then products and ad sets
  const phone = useIsPhone();
  // Stratégies: the same page on every screen
  if (phone && sub !== 'strategies') return <PhoneMarketing sub={sub} rest={rest} />;
  return <MarketingDesktop sub={sub} rest={rest} t={t} />;
}

function MarketingDesktop({ sub, rest, t }: { sub?: string; rest?: string[]; t: (k: string) => string }) {
  // the page's tabs: the menu's list (packages/shared/src/menu.ts), shared with Utilisateurs › Rôles
  const cur = MENU_TABS.marketing.find((k) => k === sub) ?? 'publicite';
  // Formulaires: the leads waiting for a person (a wilaya, a number, a product), on its tab
  const todo = useLeadsTodo();
  return (
    <>
      <StageBar
        flow={false}
        current={cur}
        items={MENU_TABS.marketing.filter((k) => tabOn('marketing', k)).map((k) => ({ key: k, label: t(menuTabName('marketing', k)), href: `#/marketing/${k}`, ...(k === 'formulaires' && todo ? { count: todo } : {}) }))}
      />
      {cur === 'marketer' ? (
        <Marketer rest={rest} />
      ) : cur === 'strategies' ? (
        <Strategies />
      ) : cur === 'formulaires' ? (
        <Formulaires />
      ) : cur === 'campagnes' ? (
        <Campagnes />
      ) : cur === 'catalogue' ? (
        <Catalogue rest={rest} />
      ) : (
        <PubHub rest={rest} pro={(campaigns) => <Publicite campaigns={campaigns} />} />
      )}
    </>
  );
}

/** How many leads wait for a person (À compléter + En attente), when the plan has Formulaires. */
export function useLeadsTodo(): number {
  const on = featureIsOn('marketing/formulaires');
  const q = useRpc('leads.feed', { limit: 1 }, { enabled: on, refetchInterval: 60_000, retry: false });
  return on && q.data ? q.data.counts.fix + q.data.counts.waiting : 0;
}

type PeriodKey = 'today' | 'yesterday' | 'thisweek' | 'lastweek' | 'month' | 'lastmonth' | 'custom';
const PERIODS: PeriodKey[] = ['today', 'yesterday', 'thisweek', 'lastweek', 'month', 'lastmonth', 'custom'];
const SHORTCUTS = PERIODS.filter((p): p is Exclude<PeriodKey, 'custom'> => p !== 'custom');

/** Day in Algiers (UTC+1) as YYYY-MM-DD, k days from today. */
const algDay = (k = 0) => new Date(Date.now() + 3_600_000 + k * 86_400_000).toISOString().slice(0, 10);
const rangeOf = (p: PeriodKey) => shortcutDays(p === 'custom' ? 'month' : p);
const dz = (v: number | null | undefined) => (v === null || v === undefined || !isFinite(v) ? '—' : da(Math.round(v)));
const monthLabel = (ym: string, lang: string) => new Date(ym + '-15T00:00:00Z').toLocaleDateString(lang === 'ar' ? 'ar-DZ' : lang, { month: 'long', year: 'numeric' });
const dayLabel = (d: string, lang: string) => new Date(d + 'T12:00:00Z').toLocaleDateString(lang === 'ar' ? 'ar-DZ' : lang, { weekday: 'short', day: 'numeric', month: 'short' });

/** `campaigns`: « Vos campagnes », between the graph and the tables (outside #ads, whose styles are not its own). */
export function Publicite({ campaigns }: Partial<PageProps> & { campaigns?: ReactNode } = {}) {
  const { t, i18n } = useTranslation();
  const { has, session } = useSession();
  // opened from a marketer's space: Meta is connected (or not) at the seller's
  const atSeller = session?.shop?.kind === 'marketer';
  const owner = has('vendeur');
  const [period, setPeriod] = useState<PeriodKey>(() => {
    const s = store.get('ads-period') as PeriodKey | null;
    return s && PERIODS.includes(s) && s !== 'custom' ? s : 'month';
  });
  const [range, setRange] = useState(() => rangeOf(period));
  const [productId, setProductId] = useState<number | null>(null);
  const [marketerId, setMarketerId] = useState<number | null>(null);
  // the ad account shown (7 Dec 2026): nothing = the shop's main one, 'all' = every ad account
  const [accountId, chooseAccount] = useAdsAccount();
  const [pick, setPick] = useState<{ id: string; name: string; productIds: number[] } | null>(null);
  const [adset, setAdset] = useState<{ id: string; name: string } | null>(null);
  const input = { from: range.from, to: range.to, productId, marketerId, accountId };
  const q = useRpc('ads.overview', input);
  // « Comparer » (22 Dec 2026): the same numbers for the same number of days just before; never an older answer
  const [compare, setCompare] = useCompare();
  const before = daysBefore(range);
  const old = useRpc('ads.overview', { ...input, ...before }, { enabled: compare, placeholderData: undefined });
  const g = useAdsGraph({ range, before, compare, productId, marketerId, accountId: q.data?.accountId ?? 'all', ready: !!q.data && !q.isPlaceholderData, oldReady: !!old.data });
  const sync = useAction('ads.sync', { success: t('ads.refreshed') });

  const choosePeriod = (p: PeriodKey) => {
    setPeriod(p);
    if (p !== 'custom') {
      store.set('ads-period', p);
      setRange(rangeOf(p));
    }
  };
  const d = q.data;
  const fxOk = !!d?.fx.rate && !d.fx.missing;

  const head = (
      <section className="card ad-head">
        <div className="ad-head-top">
          <div className="ad-title">
            <h2>{t('ads.title')}</h2>
            {d?.lastSync && <span className="note">{t('ads.stamp', { when: when(d.lastSync) })}</span>}
          </div>
          <span className="ad-live" title={d?.demo ? t('ads.demoTip') : t('ads.liveTip')}>
            {d?.demo ? t('ads.demo') : t('ads.live')}
          </span>
        </div>
        <div className="ad-ctrl">
          <div className="field ad-dates">
            <span className="lab">{t('ads.period')}</span>
            <DateRange
              days={range}
              period={period}
              shortcuts={SHORTCUTS.map((k) => ({ k, label: t(`ads.periods.${k}`) }))}
              max={algDay()}
              onShortcut={choosePeriod}
              onDays={(v) => (setPeriod('custom'), setRange(v))}
              compare={compare}
              onCompare={setCompare}
            />
          </div>
          <FxField ym={range.to.slice(0, 7)} rate={d?.fx.rate ?? null} own={d?.fx.own ?? true} />
          <label className="field ad-fprod">
            <span className="lab">{t('ads.product')}</span>
            <select value={productId ?? ''} onChange={(e) => setProductId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">{t('ads.allProducts')}</option>
              {d?.catalog.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {d && !d.demo && (
            <button className="btn primary ad-refresh" type="button" disabled={sync.isPending} onClick={() => sync.mutate({ from: range.from, to: range.to })}>
              {t('ads.refresh')}
            </button>
          )}
        </div>
        <div className="ad-sel2">
        {!!d?.accounts.length && (
          <label className="field">
            <span className="lab">{t('ads.account')}</span>
            <select value={d.accountId ?? 'all'} onChange={(e) => chooseAccount(e.target.value)}>
              {d.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
              {d.accounts.length > 1 && <option value="all">{t('ads.allAccounts')}</option>}
            </select>
          </label>
        )}
        {owner && !!d?.marketers.length && (
          <label className="field">
            <span className="lab">{t('ads.marketer')}</span>
            <select value={marketerId ?? ''} onChange={(e) => setMarketerId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">{t('ads.allMarketers')}</option>
              {d.marketers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
          <GraphFilters g={g} />
        </div>
        {/* the graph of the KPI chosen in its list (22 Dec 2026) */}
        {d && !q.error && (
          <div className={q.isPlaceholderData ? 'agx-old' : undefined}>
            <AdsGraph g={g} d={d} old={compare && !q.isPlaceholderData ? (old.data ?? null) : null} onProduct={setProductId} />
          </div>
        )}
      </section>
  );
  return (
    <>
    {campaigns && (
      <>
        {/* in two parts, the same id on both on purpose: every style of the page is written for #ads (nothing looks the
            id up), and « Vos campagnes » between them must not take them */}
        <div id="ads" className="view">{head}</div>
        {campaigns}
      </>
    )}
    <div id="ads" className="view">
      {!campaigns && head}
      {q.isLoading && !d ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : d ? (
        <>
          {!d.connected && !d.demo && (
            <div className="warnbox ads-connect">
              <span>{t(atSeller ? 'ads.notConnectedSeller' : 'ads.notConnected')}</span>
              {/* the door to the one place where Meta is connected: straight to its « Publicité Meta » part (the admin's page) */}
              {!atSeller && has() && (
                <a className="btn small primary" href="#/comptes/pub">
                  <Icon name="link" /> {t('ads.connectBtn')}
                </a>
              )}
            </div>
          )}
          {d.syncWarning && <div className="error">{metaText(t, d.syncWarning)}</div>}
          {!fxOk && <div className="fxcard warnbox">{t('ads.fxMissing')}</div>}
          {productId && (
            <button className="back" type="button" onClick={() => setProductId(null)}>
              {t('ads.back')}
            </button>
          )}
          <section className="card">
            <div className="card-head">
              <h2>
                {productId ? d.catalog.find((p) => p.id === productId)?.name : t('ads.products')}
                {!productId && <span className="count">{d.products.length}</span>}
              </h2>
              {!productId && <span className="note">{t('ads.productsClick')}</span>}
            </div>
            {compare && old.data && (
              <p className="note ad-cmpnote">
                {[t('ads.cmpWith', { days: daysText(before, i18n.language) }), ...(d.totals.enRoute > 0 ? [t('ads.cmpRoad')] : [])].join(' · ')}
              </p>
            )}
            <Kpis d={d} fxOk={fxOk} old={compare && !q.isPlaceholderData ? (old.data ?? null) : null} />
            <Diagnostics adsets={d.adsets} />
            {productId ? (
              <>
                <ProfitLines d={d} owner={owner && !marketerId} />
                <ProductVideos productId={productId} from={range.from} to={range.to} accountId={d.accountId ?? 'all'} />
              </>
            ) : !d.products.length ? (
              <Empty>{t('ads.noProducts')}</Empty>
            ) : (
              <>
                <ProductsTable d={d} fxOk={fxOk} from={range.from} to={range.to} onOpen={setProductId} />
                <p className="note">{t('ads.productsNote')}</p>
              </>
            )}
          </section>

          <AdsetsCard d={d} owner={owner} onPick={setPick} onOpen={setAdset} />
          <DaysCard d={d} lang={i18n.language} />
          <MonthsCard to={range.to} marketerId={marketerId} owner={owner} lang={i18n.language} onOpen={(ym) => {
            setPeriod('custom');
            const last = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);
            setRange({ from: `${ym}-01`, to: last });
          }} who={owner && !marketerId ? (d.accounts.length > 1 && d.accountId ? (d.accounts.find((a) => a.id === d.accountId)?.name ?? d.accountId) : t('ads.monthsWho')) : t('ads.monthsMine')} />
          {pick && <PickProduct adset={pick} catalog={d.catalog} onClose={() => setPick(null)} />}
          {adset && <AdsetDetail adset={adset} from={range.from} to={range.to} lang={i18n.language} onClose={() => setAdset(null)} />}
        </>
      ) : null}
    </div>
    </>
  );
}

/** `own`: the month has its own rate; else another month's is shown, and « Enregistrer » is there at once to keep it. */
function FxField({ ym, rate, own }: { ym: string; rate: number | null; own: boolean }) {
  const { t } = useTranslation();
  const { has } = useSession();
  const [v, setV] = useState(rate ? String(rate) : '');
  useEffect(() => setV(rate ? String(rate) : ''), [rate, ym]);
  const save = useAction('ads.setFx', { success: t('ads.fxSaved') });
  const borrowed = !own && !!rate;
  const changed = (borrowed || v !== (rate ? String(rate) : '')) && Number(v) >= 1;
  // only the owner sets the rate (it decides the marketers' pay); a marketer sees it
  if (!has('vendeur'))
    return (
      <label className="field">
        <span className="lab">{t('ads.fx', { month: ym })}</span>
        <span className="fxrow">{rate ? `${rate} DA` : t('ads.fxOwnerOnly')}</span>
      </label>
    );
  return (
    <label className="field">
      <span className="lab">{t('ads.fx', { month: ym })}</span>
      <span className="fxrow">
        <input type="number" inputMode="decimal" min={ADS_LIMITS.fxRateMin} step={0.5} placeholder="ex. 250" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && changed && save.mutate({ ym, rate: Number(v) })} />
        {changed && (
          <button type="button" className="btn small" disabled={save.isPending} onClick={() => save.mutate({ ym, rate: Number(v) })}>
            {t('ads.fxSave')}
          </button>
        )}
      </span>
      {borrowed && <small className="ad-fxlent">{t('ads.fxBorrowed')}</small>}
    </label>
  );
}

type Overview = NonNullable<ReturnType<typeof useRpc<'ads.overview'>>['data']>;

/**
 * Résultats par produit (the owner, 9 Dec 2026): five groups — Sponsor (leads, their quality, the fakes, cost per lead),
 * Confirmation (confirmed, still to call, cancelled, rate, cost), Livraison (delivered, on the way, returns, rate, cost),
 * Taux final (delivered of all leads, cost per delivered with the return fees), Bénéfice — and the totals at the end.
 * Each rate leaves out what is still going on (to call, on the road), so a good product is not shown as bad.
 */
/**
 * « Qualité » of the products table (the owner, 10 Dec 2026): the leads Confirmation did not mark Fake (also « n'a pas
 * commandé », concurrent), Faux numéro or Ne répond pas, and not a doublon, ÷ every lead with the doublons; red under 90 %.
 */
function QualityCell({ good, leads, dup, onDup, dupOn }: { good: number; leads: number; dup: number; onDup?: () => void; dupOn?: boolean }) {
  const { t } = useTranslation();
  const v = leads > 0 ? good / leads : null;
  return (
    <td className={`num ${v === null ? '' : v >= RATE_LIMITS.quality[0] ? 'pos' : 'neg'}`} data-l={t('ads.colQuality')}>
      {pct(v)}
      {dup > 0 &&
        (onDup ? (
          <button type="button" className={`ad-cart ad-numlink${dupOn ? ' on' : ''}`} onClick={(e) => (e.stopPropagation(), onDup())}>
            {t('ads.dupCount', { count: dup })}
          </button>
        ) : (
          <small className="ad-cart">{t('ads.dupCount', { count: dup })}</small>
        ))}
    </td>
  );
}

type Opened = { pid: number; kind: 'videos' };

function ProductsTable({ d, fxOk, from, to, onOpen }: { d: Overview; fxOk: boolean; from: string; to: string; onOpen: (id: number) => void }) {
  const { t } = useTranslation();
  // the owner, 10 Dec 2026: a product pressed opens its videos under its row, pressed again closes them; the page itself:
  // the button. Every number opens its card (12 Dec 2026, his design « 3 »: SponsorCard), a product's or a video's
  const [open, setOpen] = useState<Opened | null>(null);
  const [card, setCard] = useState<{ line: CardLine; kind: CardKind; part?: string } | null>(null);
  const accountId = d.accountId ?? 'all';
  const toggle = (pid: number) => setOpen((o) => (o && o.pid === pid ? null : { pid, kind: 'videos' }));
  const lineKey = (l: CardLine) => `${l.productId}|${l.adId ?? ''}`;
  // a count that opens its card (0: nothing to open); the totals row: no card
  const cnt = (line: CardLine | null, kind: CardKind, v: number, cls = 'ad-numlink'): ReactNode =>
    line === null || v <= 0 ? (
      n(v)
    ) : (
      <button
        type="button"
        className={`${cls}${card && card.kind === kind && lineKey(card.line) === lineKey(line) ? ' on' : ''}`}
        onClick={(e) => (e.stopPropagation(), setCard({ line, kind }))}
      >
        {n(v)}
      </button>
    );
  // a line's numbers, as its card's tabs count them
  const numsOf = (m: Overview['products'][number]['money'], toCall: number, run: number): CardLine['nums'] => ({
    leads: m.n,
    fake: m.att,
    confirmed: m.c,
    toCall,
    cancelled: m.ref,
    delivered: m.d,
    run,
    returns: m.r,
    dup: m.dup ?? 0,
  });
  // « Retour », and under it the orders confirmed then cancelled (a parcel given to another customer…): they are in
  // « Confirmées » and were nowhere else (18 Dec 2026). Pressed: « Confirmées », these orders alone
  const back = (line: CardLine | null, x: { r: number; gone: number }): ReactNode => (
    <>
      {cnt(line, 'returns', x.r)}
      {x.gone > 0 &&
        (line ? (
          <button type="button" className="ad-cart ad-numlink" title={t('ads.goneTip')} onClick={(e) => (e.stopPropagation(), setCard({ line, kind: 'confirmed', part: 'cancelled' }))}>
            {t('ads.goneAfter', { count: x.gone })}
          </button>
        ) : (
          <small className="ad-cart" title={t('ads.goneTip')}>
            {t('ads.goneAfter', { count: x.gone })}
          </small>
        ))}
    </>
  );
  const r = (a: number, b: number) => (b > 0 ? a / b : null);
  const money = (v: number | null) => (fxOk ? dz(v) : '—');
  const rows = d.products.map((p) => {
    const m = p.money;
    const toCall = Math.max(0, m.n - m.c - m.ref - m.att);
    const run = m.run ?? 0;
    return { p, m, toCall, run };
  });
  const tot = rows.reduce(
    (s, { m, toCall, run }) => ({
      usd: s.usd, n: s.n + m.n, att: s.att + m.att, c: s.c + m.c, toCall: s.toCall + toCall, ref: s.ref + m.ref,
      d: s.d + m.d, run: s.run + run, r: s.r + m.r, gone: s.gone + (m.gone ?? 0), ret: s.ret + m.ret, pub: s.pub + m.pub, dup: s.dup + (m.dup ?? 0),
      gain: s.gain + Math.max(0, m.net), loss: s.loss + Math.min(0, m.net),
    }),
    { usd: d.products.reduce((s, p) => s + p.spendUsd, 0), n: 0, att: 0, c: 0, toCall: 0, ref: 0, d: 0, run: 0, r: 0, gone: 0, ret: 0, pub: 0, dup: 0, gain: 0, loss: 0 },
  );
  type X = { n: number; att: number; c: number; toCall: number; ref: number; d: number; run: number; r: number; gone: number; ret: number; pub: number };
  // the columns after « Fake », in order: [label key, value, class]
  const cols = (x: X, line: CardLine | null): [string, ReactNode, string][] => [
    ['colCpl', money(r(x.pub, x.n)), ''],
    ['colConfirmed', cnt(line, 'confirmed', x.c), 'ad-g'],
    ['colToCall', cnt(line, 'toCall', x.toCall), ''],
    ['colCancelled', cnt(line, 'cancelled', x.ref), ''],
    ['colConfRate', pct(r(x.c, x.c + x.ref)), ''],
    ['colCpc', money(r(x.pub, x.c)), ''],
    ['colDelivered', cnt(line, 'delivered', x.d), 'ad-g'],
    ['colRun', cnt(line, 'run', x.run), ''],
    ['colReturns', back(line, x), ''],
    ['colRate', pct(adsDeliveryRate(x)), ''],
    ['colCpd', money(r(x.pub, x.d)), ''],
    ['colFinal', pct(r(x.d, x.n)), 'ad-g ad-strong'],
    ['colFinalCost', money(r(x.pub + x.ret, x.d)), 'ad-strong'],
  ];
  const tds = (x: X, line: CardLine | null) =>
    cols(x, line).map(([k, v, c]) => (
      <td key={k} className={`num ${c}`} data-l={t(`ads.${k}`)}>
        {v}
      </td>
    ));
  // a video's line (the owner, 10 Dec 2026: « I want it to be like this for video as well »): the product's own columns,
  // counted on the orders that came from that ad (its link), and its advice by the products' rule
  const videoCells = (pid: number) => (a: VideoAd) => {
    const m = a.money;
    const toCall = Math.max(0, m.n - m.c - m.ref - m.att);
    const line: CardLine = { productId: pid, adId: a.id, name: a.name, nums: numsOf(m, toCall, m.run ?? 0) };
    return (
      <>
        <td data-l={t('ads.vColAd')}>
          <span className="ad-vname">
            <Icon name={a.isVideo ? 'play' : 'image'} />
            <span className="ad-pn" title={a.name}>
              {a.name}
            </span>
            {a.message && <span className="ad-msg">{t('ads.vMessage')}</span>}
          </span>
          <small className="ad-vsrc" title={`${a.campaign || '—'} › ${a.adset}`}>
            {a.status && a.status !== 'ACTIVE' ? `${adStatusLabel(a.status, t)} · ` : ''}
            {a.campaign || '—'} › {a.adset}
          </small>
        </td>
        <td className="num ad-g" data-l={t('ads.colSpend')}>{usd(a.spendUsd)}</td>
        <td className="num" data-l={t('ads.colLeads')}>
          {cnt(line, 'leads', m.n)}
          {!!m.cart && <small className="ad-cart">{t('ads.leadsCarts', { count: m.cart })}</small>}
        </td>
        <QualityCell good={m.n - m.att} leads={m.n + (m.dup ?? 0)} dup={m.dup ?? 0} onDup={() => setCard({ line, kind: 'dup' })} />
        <td className="num" data-l={t('ads.colFake')}>
          {cnt(line, 'fake', m.att, 'ad-fake')}
        </td>
        {tds({ n: m.n, att: m.att, c: m.c, toCall, ref: m.ref, d: m.d, run: m.run ?? 0, r: m.r, gone: m.gone ?? 0, ret: m.ret, pub: m.pub }, line)}
        <td className={`num ad-g ${m.net < 0 ? 'neg' : 'pos'}`} data-l={t('ads.colProfit')}>{money(m.net)}</td>
        <td data-l={t('ads.colAdvice')}>
          <span className={`badge t-${a.advice.tone}`} title={t(`ads.adviceLong.${a.advice.k}`)}>
            {t(`ads.advice.${a.advice.k}`)}
          </span>
        </td>
      </>
    );
  };
  return (
    <>
      <div className="tbl-wrap ad-prod-wrap">
        <table className="ad-prod">
          <thead>
            <tr className="ad-grp">
              <th />
              <th colSpan={5} className="g1">{t('ads.grpSponsor')}</th>
              <th colSpan={5} className="g2">{t('ads.grpConf')}</th>
              <th colSpan={5} className="g3">{t('ads.grpDel')}</th>
              <th colSpan={2} className="g4">{t('ads.grpFinal')}</th>
              <th colSpan={2} className="g5">{t('ads.grpProfit')}</th>
            </tr>
            <tr>
              <th>{t('ads.colProduct')}</th>
              <th className="num ad-g">{t('ads.colSpend')}</th>
              <th className="num">{t('ads.colLeads')}</th>
              <th className="num" title={t('ads.colQualityTip')}>{t('ads.colQuality')}</th>
              <th className="num" title={t('ads.colFakeTip')}>{t('ads.colFake')}</th>
              <th className="num">{t('ads.colCpl')}</th>
              <th className="num ad-g">{t('ads.colConfirmed')}</th>
              <th className="num" title={t('ads.colToCallTip')}>{t('ads.colToCall')}</th>
              <th className="num">{t('ads.colCancelled')}</th>
              <th className="num" title={t('ads.colConfRateTip')}>{t('ads.colConfRate')}</th>
              <th className="num">{t('ads.colCpc')}</th>
              <th className="num ad-g">{t('ads.colDelivered')}</th>
              <th className="num" title={t('ads.colRunTip')}>{t('ads.colRun')}</th>
              <th className="num" title={t('ads.colReturnsTip')}>{t('ads.colReturns')}</th>
              <th className="num" title={t('ads.colRateTip')}>{t('ads.colRate')}</th>
              <th className="num">{t('ads.colCpd')}</th>
              <th className="num ad-g" title={t('ads.colFinalTip')}>{t('ads.colFinal')}</th>
              <th className="num" title={t('ads.colFinalCostTip')}>{t('ads.colFinalCost')}</th>
              <th className="num ad-g">{t('ads.colProfit')}</th>
              <th>{t('ads.colAdvice')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ p, m, toCall, run }) => {
              const pid = p.productId;
              const here = open?.pid === pid ? open : null;
              const line: CardLine = { productId: pid, name: p.name, nums: numsOf(m, toCall, run) };
              return (
                <Fragment key={pid}>
                  <tr
                    className={`ov-row ad-prow${here ? ' open' : ''}`}
                    tabIndex={0}
                    aria-expanded={here?.kind === 'videos'}
                    title={t('ads.rowVideosTip')}
                    onClick={() => toggle(pid)}
                    onKeyDown={(e) => e.key === 'Enter' && toggle(pid)}
                  >
                    <td data-l={t('ads.colProduct')}>
                      <span className="ad-pname">
                        <span className={`ad-chev${here?.kind === 'videos' ? ' on' : ''}`}>
                          <Icon name="chevron" />
                        </span>
                        <span className="ad-pn" title={p.name}>
                          {p.name}
                        </span>
                        <button type="button" className="ad-popen" title={t('ads.openProduct')} aria-label={t('ads.openProduct')} onClick={(e) => (e.stopPropagation(), onOpen(pid))}>
                          <Icon name="external" />
                        </button>
                      </span>
                    </td>
                    <td className="num ad-g" data-l={t('ads.colSpend')}>{usd(p.spendUsd)}</td>
                    {/* every order of the product, its abandoned carts in it (said under the number) */}
                    <td className="num" data-l={t('ads.colLeads')}>
                      {cnt(line, 'leads', m.n)}
                      {!!m.cart && (
                        <small className="ad-cart" title={t('ads.leadsCartsTip')}>
                          {t('ads.leadsCarts', { count: m.cart })}
                        </small>
                      )}
                    </td>
                    <QualityCell
                      good={m.n - m.att}
                      leads={m.n + (m.dup ?? 0)}
                      dup={m.dup ?? 0}
                      onDup={() => setCard({ line, kind: 'dup' })}
                      dupOn={!!card && card.kind === 'dup' && lineKey(card.line) === lineKey(line)}
                    />
                    <td className="num" data-l={t('ads.colFake')}>
                      {cnt(line, 'fake', m.att, 'ad-fake')}
                    </td>
                    {tds({ n: m.n, att: m.att, c: m.c, toCall, ref: m.ref, d: m.d, run, r: m.r, gone: m.gone ?? 0, ret: m.ret, pub: m.pub }, line)}
                    <td className={`num ad-g ${m.net < 0 ? 'neg' : 'pos'}`} data-l={t('ads.colProfit')}>{money(m.net)}</td>
                    <td data-l={t('ads.colAdvice')}>
                      <span className={`badge t-${p.advice.tone}`} title={t(`ads.adviceLong.${p.advice.k}`)}>
                        {t(`ads.advice.${p.advice.k}`)}
                      </span>
                    </td>
                  </tr>
                  {here?.kind === 'videos' && <VideoRows productId={pid} from={from} to={to} accountId={accountId} cells={videoCells(pid)} />}
                </Fragment>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="ad-tot">
              <td data-l="">{t('ads.total')}</td>
              <td className="num ad-g" data-l={t('ads.colSpend')}>{usd(tot.usd)}</td>
              <td className="num" data-l={t('ads.colLeads')}>{n(tot.n)}</td>
              <QualityCell good={tot.n - tot.att} leads={tot.n + tot.dup} dup={tot.dup} />
              <td className="num" data-l={t('ads.colFake')}>{n(tot.att)}</td>
              {tds(tot, null)}
              <td className={`num ad-g ${tot.gain + tot.loss < 0 ? 'neg' : 'pos'}`} data-l={t('ads.colProfit')}>{money(tot.gain + tot.loss)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      {card && <SponsorCard line={card.line} kind={card.kind} part={card.part} from={from} to={to} accountId={accountId} onClose={() => setCard(null)} />}
      {fxOk && (
        <div className="ad-sums">
          <div>
            <span>{t('ads.totalGain')}</span>
            <b className="pos">{dz(tot.gain)}</b>
          </div>
          <div>
            <span>{t('ads.totalLoss')}</span>
            <b className="neg">{dz(tot.loss)}</b>
          </div>
          <div>
            <span>{t('ads.totalNet')}</span>
            <b className={tot.gain + tot.loss < 0 ? 'neg' : 'pos'}>{dz(tot.gain + tot.loss)}</b>
          </div>
        </div>
      )}
    </>
  );
}

type VideoAd = Out<'ads.productAds'>['ads'][number];

/**
 * A product's videos as lines of the products table, under its row (the owner, 10 Dec 2026: « I want it to be like this
 * for video as well but under it the hook hold frequency lpv conversion »): each ad with the product's columns, then its
 * Meta rates on a line under it.
 */
function VideoRows({ productId, from, to, accountId, cells }: { productId: number; from: string; to: string; accountId: string; cells: (a: VideoAd) => ReactNode }) {
  const { t } = useTranslation();
  const q = useRpc('ads.productAds', { productId, from, to, accountId });
  const ads = q.data?.ads ?? [];
  const sub = (x: ReactNode, cls = '') => (
    <tr className={`ad-sub ${cls}`}>
      <td colSpan={20}>
        <div className="ad-sub-in">{x}</div>
      </td>
    </tr>
  );
  if (q.isLoading) return sub(<Loading />);
  if (q.error) return sub(<ErrorBox error={q.error} onRetry={() => q.refetch()} />);
  if (!ads.length) return sub(<Empty>{t('ads.videosNone')}</Empty>);
  return (
    <>
      {ads.map((a, k) => (
        <Fragment key={a.id}>
          <tr className="ad-vrow">{cells(a)}</tr>
          {sub(<VideoRates a={a} />, `ad-vrates${k === ads.length - 1 ? ' last' : ''}`)}
        </Fragment>
      ))}
    </>
  );
}

/** A video's Meta rates, under its line: Hook, Hold, Fréquence, LPV, Conversion, coloured by videoRates.ts. */
function VideoRates({ a }: { a: VideoAd }) {
  const { t } = useTranslation();
  const items: [string, string, string, string][] = [
    [t('ads.vHook'), pct(a.hook), rateTone('hook', a.hook), t('ads.vHookTip')],
    [t('ads.vHold'), pct(a.hold), rateTone('hold', a.hold), t('ads.vHoldTip')],
    [t('ads.vFreq'), freqText(a.frequency), freqTone(a.frequency), t('ads.vFreqTip')],
    [t('ads.vLpv'), a.message ? '—' : pct(a.lpvRate), a.message ? '' : rateTone('lpvRate', a.lpvRate), a.message ? t('ads.vMessageTip') : t('ads.vLpvTip')],
    [t('ads.vConv'), pct(a.conv, 1), rateTone('conv', a.conv), t('ads.vConvTip')],
  ];
  return (
    <div className="ad-vr">
      {items.map(([l, v, c, tip]) => (
        <span key={l} className="ad-vr-c" title={tip}>
          <small>{l}</small>
          <b className={`ltr ${c}`}>{v}</b>
        </span>
      ))}
      {a.message && <small className="ad-vr-m">{t('ads.vChats', { won: a.messagesWon, count: a.messages })}</small>}
      <span className="ad-vr-act">
        <VideoActions ad={a} />
      </span>
    </div>
  );
}

function Kpis({ d, fxOk, old }: { d: Overview; fxOk: boolean; old: Overview | null }) {
  const { t } = useTranslation();
  const m = d.totals;
  const o = old?.totals;
  const money = fxOk && !!old?.fx.rate && !old.fx.missing;
  const road = m.enRoute > 0; // parcels not delivered yet: delivered, its cost and the profit are not final, so no colour
  const per = (a: number, b: number) => (b ? a / b : null);
  /** The change since the days before, in %; `up`: more is good (1), bad (-1), or neither (0). */
  const change = (now: number | null, was: number | null | undefined, up: 1 | -1 | 0) => {
    if (now === null || !was) return null;
    const x = Math.round(((now - was) / Math.abs(was)) * 100);
    return { text: x ? `${x > 0 ? '▲' : '▼'} ${n(Math.abs(x))} %` : '= 0 %', tone: !x || !up ? '' : x * up > 0 ? 'good' : 'bad' };
  };
  const net = o && money ? Math.round(m.net - o.net) : null;
  const K = ({ l, v, s, cls = '', c }: { l: string; v: string; s?: string; cls?: string; c?: { text: string; tone: string } | null }) => (
    <div className={`kpi ${cls}`}>
      <span className="lab">{l}</span>
      <span className="val ltr">{v}</span>
      <span className="sub">{s || ' '}</span>
      {c && <span className={`cmp ltr ${c.tone}`}>{c.text}</span>}
    </div>
  );
  const noFx = t('ads.kpi.noFx');
  return (
    <div className="kpis" aria-label={t('ads.title')}>
      <K l={t('ads.kpi.spend')} v={usd(m.spendUsd)} s={fxOk ? dz(m.pub) : noFx} c={change(m.spendUsd, o?.spendUsd, 0)} />
      <K l={t('ads.kpi.confirmed')} v={n(m.c)} s={m.enRoute ? t('ads.kpi.ordersSub', { n: m.enRoute }) : ''} c={change(m.c, o?.c, 1)} />
      <K l={t('ads.kpi.delivered')} v={n(m.d)} s={t('ads.kpi.deliveredSub', { rate: pct(adsDeliveryRate(m)) })} c={change(m.d, o?.d, road ? 0 : 1)} />
      <K l={t('ads.kpi.cpc')} v={fxOk ? dz(m.c ? m.pub / m.c : null) : '—'} c={o && money ? change(per(m.pub, m.c), per(o.pub, o.c), -1) : null} />
      <K l={t('ads.kpi.cpd')} v={fxOk ? dz(m.d ? m.pub / m.d : null) : '—'} cls="warn" c={o && money ? change(per(m.pub, m.d), per(o.pub, o.d), road ? 0 : -1) : null} />
      <K l={t('ads.kpi.scale')} v={n(m.toScale)} s={t('ads.kpi.scaleSub')} />
      <K l={t('ads.kpi.net')} v={fxOk ? dz(m.net) : '—'} s={fxOk ? (m.d ? t('ads.kpi.netSub', { per: dz(m.net / m.d) }) : '') : noFx} cls={`net wide ${m.net < 0 ? 'loss' : ''}`} c={net === null ? null : { text: `${net > 0 ? '▲ +' : net < 0 ? '▼ ' : '= '}${dz(net)}`, tone: '' }} />
    </div>
  );
}

function Diagnostics({ adsets }: { adsets: Overview['adsets'] }) {
  const { t } = useTranslation();
  const act = adsets.filter((a) => asksMove(a.diag));
  const bad = act.some((a) => a.diag.tone === 'bad');
  return (
    <details className={`fixcard ${bad ? 'bad' : act.length ? '' : 'good'}`} open={act.length > 0}>
      <summary>
        <span className="fx-t">{t('ads.diagTitle')}</span>
        <span className="fx-s">{act.length ? act.map((a) => t(`ads.diag.${a.diag.k}`)).filter((x, i, l) => l.indexOf(x) === i).join(' · ') : t('ads.diagNone')}</span>
      </summary>
      <div className="fx-body">
        {act.length > 0 && (
          <ul className="diag-list">
            {act.map((a) => (
              <li key={a.id}>
                <span className={`badge t-${a.diag.tone}`}>{t(`ads.diag.${a.diag.k}`)}</span> <b>{a.name}</b> — {diagDo(t, a.diag)}
              </li>
            ))}
          </ul>
        )}
        <details>
          <summary className="small">{t('ads.diagRules')}</summary>
          <ul className="small muted">
            {(t('ads.diagRulesText', { returnObjects: true }) as string[]).map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </details>
      </div>
    </details>
  );
}

/**
 * A product's videos (the owner, 9 Dec 2026, his choice 1 « but showing the ad set and campaign source »): one line per
 * ad, where it runs (campaign, ad set) and its rates, coloured by videoRates.ts.
 */
function ProductVideos({ productId, from, to, accountId }: { productId: number; from: string; to: string; accountId: string }) {
  const { t } = useTranslation();
  return (
    <section className="card" id="ad-videos">
      <div className="card-head">
        <h2>{t('ads.videos')}</h2>
        <span className="note">{t('ads.videosNote')}</span>
      </div>
      <VideosTable productId={productId} from={from} to={to} accountId={accountId} />
    </section>
  );
}

/** A product's videos, one line per ad (ads.productAds): under its row in « Résultats par produit », and on its page. */
function VideosTable({ productId, from, to, accountId }: { productId: number; from: string; to: string; accountId: string }) {
  const { t } = useTranslation();
  const q = useRpc('ads.productAds', { productId, from, to, accountId });
  const tone = rateTone;
  const ads = q.data?.ads ?? [];
  return (
    <>
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !ads.length ? (
        <Empty>{t('ads.videosNone')}</Empty>
      ) : (
        <div className="tbl-wrap">
          <table className="ad-vids">
            <thead>
              <tr>
                <th>{t('ads.vColAd')}</th>
                <th>{t('ads.vColCampaign')}</th>
                <th>{t('ads.vColAdset')}</th>
                <th className="num">{t('ads.colSpend')}</th>
                <th className="num">{t('ads.vOrdersCol')}</th>
                <th className="num" title={t('ads.vConfRateTip')}>{t('ads.colConfRate')}</th>
                <th className="num" title={t('ads.vHookTip')}>{t('ads.vHook')}</th>
                <th className="num" title={t('ads.vHoldTip')}>{t('ads.vHold')}</th>
                <th className="num" title={t('ads.vFreqTip')}>{t('ads.vFreq')}</th>
                <th className="num" title={t('ads.vLpvTip')}>{t('ads.vLpv')}</th>
                <th className="num" title={t('ads.vConvTip')}>{t('ads.vConv')}</th>
                <th className="num" title={t('ads.vQualityTip')}>{t('ads.colQuality')}</th>
                <th>{t('pilotads.btn.col')}</th>
              </tr>
            </thead>
            <tbody>
              {ads.map((a) => (
                <tr key={a.id}>
                  <td data-l={t('ads.vColAd')}>
                    <span className="ad-vname">
                      <Icon name={a.isVideo ? 'play' : 'image'} />
                      {a.name}
                    </span>
                    {a.status && a.status !== 'ACTIVE' && <small className="ad-cart">{adStatusLabel(a.status, t)}</small>}
                  </td>
                  <td data-l={t('ads.vColCampaign')}>{a.campaign || '—'}</td>
                  <td data-l={t('ads.vColAdset')}>{a.adset}</td>
                  <td className="num" data-l={t('ads.colSpend')}>{usd(a.spendUsd)}</td>
                  <td className="num" data-l={t('ads.vOrdersCol')}>{n(a.orders)}</td>
                  <td className="num" data-l={t('ads.colConfRate')}>
                    {pct(a.confRate)}
                    {a.confirmed > 0 && <small className="ad-cart">{t('ads.vConfirmed', { count: a.confirmed })}</small>}
                  </td>
                  <td className={`num ${tone('hook', a.hook)}`} data-l={t('ads.vHook')}>{pct(a.hook)}</td>
                  <td className={`num ${tone('hold', a.hold)}`} data-l={t('ads.vHold')}>{pct(a.hold)}</td>
                  <td className={`num ${freqTone(a.frequency)}`} data-l={t('ads.vFreq')}>
                    {freqText(a.frequency)}
                  </td>
                  <td className={`num ${tone('lpvRate', a.lpvRate)}`} data-l={t('ads.vLpv')} title={a.message ? t('ads.vMessageTip') : undefined}>
                    {a.message ? '—' : pct(a.lpvRate)}
                    {a.message && <small className="ad-cart">{t('ads.vMessage')}</small>}
                  </td>
                  <td className={`num ${tone('conv', a.conv)}`} data-l={t('ads.vConv')}>
                    {pct(a.conv, 1)}
                    {a.message && <small className="ad-cart">{t('ads.vChats', { won: a.messagesWon, count: a.messages })}</small>}
                  </td>
                  <td className={`num ${tone('quality', a.quality)}`} data-l={t('ads.colQuality')}>{pct(a.quality)}</td>
                  <td data-l={t('pilotads.btn.col')}>
                    <VideoActions ad={a} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ProfitLines({ d, owner }: { d: Overview; owner: boolean }) {
  const { t } = useTranslation();
  const m = d.totals;
  const per = (v: number) => (m.d ? t('ads.plRows.perDelivered', { v: dz(v / m.d) }) : '');
  const rows: [string, string, number, string?][] = [
    [t('ads.plRows.rev', { d: m.d }), '', m.rev],
    [t('ads.plRows.achat', { qty: m.qty }), '', -m.achat],
    [t('ads.plRows.liv', { d: m.d }), '', -m.liv],
    [t('ads.plRows.conf', { d: m.d }), '', -m.conf],
    // (with the swap fees of the parcels given to another customer, like a return)
    [m.sw ? t('ads.plRows.retSw', { r: m.r, s: m.sw }) : t('ads.plRows.ret', { r: m.r }), '', -m.ret],
    [t('ads.plRows.avant'), per(m.avant), m.avant, 'sub'],
    [t('ads.plRows.pub'), t('ads.plRows.pubDetail', { usd: usd(m.spendUsd) }), -m.pub],
    [t('ads.plRows.net'), per(m.net), m.net, 'tot'],
  ];
  return (
    <section className="card" id="ad-pl">
      <div className="card-head">
        <h2>{t('ads.pl')}</h2>
        <span className="note">{t('ads.plNote')}</span>
      </div>
      <div className="tbl-wrap">
        <table className="pl">
          <tbody>
            {rows.map(([l, s, v, cls]) => (
              <tr key={l} className={cls}>
                <td>
                  {l}
                  {s && <small className="muted"> · {s}</small>}
                </td>
                <td className="num ltr">{v < 0 ? `− ${dz(-v)}` : `+ ${dz(v)}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note">
        {t('ads.plFoot', { from: d.from, to: d.to, n: m.c, enRoute: m.enRoute })} {!owner && t('ads.plShare')}
      </p>
    </section>
  );
}

function AdsetsCard({ d, owner, onPick, onOpen }: { d: Overview; owner: boolean; onPick: (a: { id: string; name: string; productIds: number[] }) => void; onOpen: (a: { id: string; name: string }) => void }) {
  const { t } = useTranslation();
  const setOwner = useAction('ads.setMarketer', { success: t('ads.ownerSaved') });
  // Pilot Ads: pause, start again, a new budget, a copy, right on the row (none in the demo's old ad sets without a state)
  const { ctl, byId } = useControls();
  const P = useMemo(() => new Map(d.catalog.map((p) => [p.id, p.name])), [d.catalog]);
  // the ad sets that run or spent on these dates; the stopped ones with nothing: on demand (80 empty lines hid the others)
  const [all, setAll] = useState(false);
  const main = d.adsets.filter((a) => a.status === 'ACTIVE' || a.spendUsd > 0);
  const rest = d.adsets.length - main.length;
  const rows = all ? d.adsets : main;
  return (
    <section className="card">
      <div className="card-head">
        <h2>
          {owner ? t('ads.adsets') : t('ads.adsetsMine')}
          <span className="count">{main.length}</span>
          <Help text={(t('ads.diagRulesText', { returnObjects: true }) as string[]).join(' ')} />
        </h2>
        <span className="note">
          <Icon name="link" /> {t('ads.autoHelp')}
        </span>
      </div>
      {!d.adsets.length ? (
        <Empty>{t('ads.noAdsets')}</Empty>
      ) : !rows.length ? (
        <Empty>{t('ads.restOnly')}</Empty>
      ) : (
        <div className="tbl-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ minWidth: 190 }}>{t('ads.colAdset')}</th>
                <th>{t('ads.colStatus')}</th>
                {!!byId.size && <th>{t('pilotads.btn.col')}</th>}
                <th className="num">{t('ads.colSpend')}</th>
                <th className="num">{t('ads.colPurchases')}</th>
                <th className="num">{t('ads.colCpa')}</th>
                <th className="num">{t('ads.colCtr')}</th>
                <th className="num">{t('ads.colCpm')}</th>
                <th>{t('ads.colDiag')}</th>
                <th>{t('ads.colLinked')}</th>
                {owner && <th>{t('ads.colOwner')}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id} className="ov-row" onClick={() => onOpen({ id: a.id, name: a.name })}>
                  <td data-l={t('ads.colAdset')}>
                    {a.name}
                    <small className="muted ltr" style={{ display: 'block' }}>
                      {a.campaign ? `${a.campaign} · ` : ''}
                      {a.id}
                    </small>
                  </td>
                  <td data-l={t('ads.colStatus')}>
                    <span className={`badge t-${a.status === 'ACTIVE' ? 'ok' : 'off'}`}>{adStatusLabel(a.status, t)}</span>
                  </td>
                  {!!byId.size && (
                    <td data-l={t('pilotads.btn.col')} onClick={(e) => e.stopPropagation()}>
                      {byId.get(a.id) ? <AdsetButtons o={byId.get(a.id)!} ctl={ctl} /> : null}
                    </td>
                  )}
                  <td className="num" data-l={t('ads.colSpend')}>
                    {usd(a.spendUsd)}
                  </td>
                  <td className="num" data-l={t('ads.colPurchases')}>
                    {n(a.purchases)}
                  </td>
                  <td className="num" data-l={t('ads.colCpa')}>
                    {usd(a.cpa)}
                  </td>
                  <td className="num" data-l={t('ads.colCtr')}>
                    {pct(a.ctr, 2)}
                  </td>
                  <td className="num" data-l={t('ads.colCpm')}>
                    {usd(a.cpm)}
                  </td>
                  <td data-l={t('ads.colDiag')}>
                    <span className={`badge t-${a.diag.tone}`} title={diagDo(t, a.diag)}>
                      {t(`ads.diag.${a.diag.k}`)}
                    </span>
                  </td>
                  <td data-l={t('ads.colLinked')} onClick={(e) => e.stopPropagation()}>
                    {/* linked by Pilotix from the landing pages its ads send people to (the link wins): no hand choice */}
                    {a.productIds.map((p) => (
                      <span key={p} className={`chip cp${a.linkAuto ? ' ad-auto' : ''}`} title={a.linkAuto ? t('ads.autoTip', { pages: a.linkPages.join(', ') || '—' }) : undefined}>
                        {a.linkAuto && <Icon name="link" />}
                        {P.get(p) ?? `#${p}`}
                      </span>
                    ))}{' '}
                    {a.linkAuto ? (
                      <small className="ad-autonote">{t('ads.autoNote')}</small>
                    ) : (
                      <button type="button" className="btn-mini" onClick={() => onPick({ id: a.id, name: a.name, productIds: a.productIds })}>
                        {t('ads.pick')}
                      </button>
                    )}
                  </td>
                  {owner && (
                    <td data-l={t('ads.colOwner')} onClick={(e) => e.stopPropagation()}>
                      <select value={a.marketerId ?? ''} aria-label={t('ads.colOwner')} onChange={(e) => setOwner.mutate({ adsetId: a.id, marketerId: e.target.value ? Number(e.target.value) : null })}>
                        <option value="">{t('ads.noOwner')}</option>
                        {d.marketers.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rest > 0 && (
        <button type="button" className="btn small ad-rest" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('ads.restHide') : t('ads.restShow', { count: rest })}
        </button>
      )}
    </section>
  );
}

function DaysCard({ d, lang }: { d: Overview; lang: string }) {
  const { t } = useTranslation();
  const max = Math.max(1, ...d.days.map((x) => x.spendUsd));
  return (
    <section className="card">
      <div className="card-head">
        <h2>{t('ads.days')}</h2>
        <span className="note">{t('ads.daysNote')}</span>
      </div>
      <div className="tbl-wrap">
        <table>
          <thead>
            <tr>
              <th>{t('ads.colDay')}</th>
              <th className="num">{t('ads.colSpend')}</th>
              <th />
              <th className="num">{t('ads.colImp')}</th>
              <th className="num">{t('ads.colClicks')}</th>
              <th className="num">{t('ads.colPurchases')}</th>
              <th className="num">{t('ads.colConfirmed')}</th>
              <th className="num">{t('ads.colCpc')}</th>
            </tr>
          </thead>
          <tbody>
            {[...d.days].reverse().map((x) => (
              <tr key={x.day}>
                <td data-l={t('ads.colDay')}>{dayLabel(x.day, lang)}</td>
                <td className="num" data-l={t('ads.colSpend')}>
                  {usd(x.spendUsd)}
                </td>
                <td style={{ width: '22%' }} aria-hidden="true">
                  <span className="ad-bar" style={{ width: `${(x.spendUsd / max) * 100}%` }} />
                </td>
                <td className="num" data-l={t('ads.colImp')}>
                  {n(x.impressions)}
                </td>
                <td className="num" data-l={t('ads.colClicks')}>
                  {n(x.clicks)}
                </td>
                <td className="num" data-l={t('ads.colPurchases')}>
                  {n(x.purchases)}
                </td>
                <td className="num" data-l={t('ads.colConfirmed')}>
                  {n(x.confirmed)}
                </td>
                <td className="num" data-l={t('ads.colCpc')}>
                  {x.spendDzd !== null && x.confirmed ? dz(x.spendDzd / x.confirmed) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function MonthsCard({ to, marketerId, owner, who, lang, onOpen }: { to: string; marketerId: number | null; owner: boolean; who: string; lang: string; onOpen: (ym: string) => void }) {
  const [accountId] = useAdsAccount();
  const { t } = useTranslation();
  const q = useRpc('ads.months', { to, marketerId, accountId });
  const close = useAction('ads.closeMonth', { success: (r) => (r ? t('ads.closedOk') : '') });
  const reopen = useAction('ads.closeMonth', { success: t('ads.reopened') });
  const nowYm = new Date(Date.now() + 3_600_000).toISOString().slice(0, 7);
  return (
    <section className="card">
      <div className="card-head">
        <h2>
          {t('ads.months')} · <span>{who}</span>
        </h2>
        <span className="note">{t('ads.monthsNote')}</span>
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="tbl-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('ads.colMonth')}</th>
                <th className="num">{t('ads.colSpend')}</th>
                <th className="num">{t('ads.colMetaCpa')}</th>
                <th className="num">{t('ads.colConfirmed')}</th>
                <th className="num">{t('ads.colDelivered')}</th>
                <th className="num">{t('ads.colRate')}</th>
                <th className="num">{t('ads.colCpc')}</th>
                <th className="num">{t('ads.colCpd')}</th>
                <th className="num">{t('ads.colProfit')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {q.data?.map((m: any) => (
                <tr key={m.ym} className="ov-row" onClick={() => onOpen(m.ym)}>
                  <td data-l={t('ads.colMonth')}>{monthLabel(m.ym, lang)}</td>
                  <td className="num" data-l={t('ads.colSpend')}>
                    {usd(m.spendUsd)}
                  </td>
                  <td className="num" data-l={t('ads.colMetaCpa')}>
                    {usd(m.metaCpa)}
                  </td>
                  {/* confirmed orders only; a month closed before 24 Nov 2026 has none saved: « — » */}
                  <td className="num" data-l={t('ads.colConfirmed')}>
                    {n(m.confirmed)}
                  </td>
                  <td className="num" data-l={t('ads.colDelivered')}>
                    {n(m.delivered)}
                  </td>
                  <td className="num" data-l={t('ads.colRate')}>
                    {pct(m.rateC)}
                  </td>
                  <td className="num" data-l={t('ads.colCpc')}>
                    {dz(m.cpc)}
                  </td>
                  <td className="num" data-l={t('ads.colCpd')}>
                    {dz(m.cpd)}
                  </td>
                  <td className={`num ${m.profit < 0 ? 'neg' : ''}`} data-l={t('ads.colProfit')}>
                    {dz(m.profit)}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {m.closed ? (
                      <span className="row nowrap" style={{ gap: 6 }}>
                        <span className="badge t-off">{t('ads.closed')}</span>
                        {owner && (
                          <button type="button" className="btn-ghost" onClick={() => reopen.mutate({ ym: m.ym, close: false, marketerId, accountId })}>
                            {t('ads.reopen')}
                          </button>
                        )}
                      </span>
                    ) : m.ym < nowYm ? (
                      <button type="button" className="btn-mini" onClick={() => close.mutate({ ym: m.ym, close: true, marketerId, accountId })}>
                        {t('ads.fakeClose')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function PickProduct({ adset, catalog, onClose }: { adset: { id: string; name: string; productIds: number[] }; catalog: { id: number; name: string; sku: string; active: boolean }[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<number[]>(adset.productIds);
  const save = useAction('ads.link', { success: t('ads.pickSaved'), onDone: onClose });
  const s = q.trim().toLowerCase();
  const list = catalog.filter((p) => !s || p.name.toLowerCase().includes(s) || p.sku.toLowerCase().includes(s) || String(p.id) === s);
  return (
    <Modal
      title={t('ads.pickTitle')}
      onClose={onClose}
      footer={
        <>
          {adset.productIds.length > 0 && (
            <button className="btn ghost" onClick={() => save.mutate({ adsetId: adset.id, productIds: [] })}>
              {t('ads.pickReset')}
            </button>
          )}
          <span className="grow" />
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={save.isPending || !sel.length} onClick={() => save.mutate({ adsetId: adset.id, productIds: sel })}>
            {t('ads.pickSave')}
          </button>
        </>
      }
    >
      <div className="adpick-who">
        <b>{adset.name}</b> <span className="muted ltr">{adset.id}</span>
      </div>
      <input type="search" aria-label={t('ads.pickSearch')} placeholder={t('ads.pickSearch')} value={q} onChange={(e) => setQ(e.target.value)} style={{ margin: '8px 0' }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 320, overflowY: 'auto' }}>
        {list.map((p) => (
          <label key={p.id} className="row nowrap" style={{ gap: 8 }}>
            <input type="checkbox" checked={sel.includes(p.id)} onChange={(e) => setSel(e.target.checked ? [...sel, p.id] : sel.filter((x) => x !== p.id))} />
            <span className="grow">{p.name}</span>
            <small className="muted ltr">{p.sku}</small>
          </label>
        ))}
      </div>
      <p className="muted small">{t('ads.pickNote')}</p>
    </Modal>
  );
}

function AdsetDetail({ adset, from, to, lang, onClose }: { adset: { id: string; name: string }; from: string; to: string; lang: string; onClose: () => void }) {
  const { t } = useTranslation();
  const q = useRpc('ads.adset', { id: adset.id, from, to });
  // Referral › Code promo: « 🎁 Awareness: gives a code » on an ad (a chat started from it gets the welcome code)
  const marks = useRpc('promo.marks', {});
  const mark = useAction('promo.mark', { success: t('ads.awareSaved') });
  const aware = new Set((marks.data?.marks ?? []).filter((m) => m.kind === 'ad').map((m) => m.id));
  const max = Math.max(1, ...(q.data?.days.map((x) => x.spendUsd) ?? [1]));
  return (
    <Modal
      wide
      title={adset.name}
      onClose={onClose}
      footer={
        <>
          <a className="btn" href={`https://adsmanager.facebook.com/adsmanager/manage/adsets?selected_adset_ids=${encodeURIComponent(adset.id)}`} target="_blank" rel="noopener noreferrer">
            {t('ads.adsManager')}
          </a>
          <button className="btn primary" onClick={onClose}>
            {t('ads.detailClose')}
          </button>
        </>
      }
    >
      <div id="ads">
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <ErrorBox error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            <h3>{t('ads.days')}</h3>
            <div className="ad-spark" aria-label={t('ads.days')}>
              {q.data!.days.map((x) => (
                <span key={x.day} title={`${dayLabel(x.day, lang)} · ${usd(x.spendUsd)} · ${x.purchases} ${t('ads.colPurchases')}`} style={{ height: `${Math.max(4, (x.spendUsd / max) * 100)}%` }} />
              ))}
            </div>
            <h3>
              {t('ads.adsTitle')} <span className="count">{q.data!.ads.length}</span>
            </h3>
            <p className="note">{t('ads.adsNote')}</p>
            {!q.data!.ads.length ? (
              <Empty>{t('ads.noAds')}</Empty>
            ) : (
              <div className="tbl-wrap">
                <table className="sv-ads">
                  <thead>
                    <tr>
                      <th>{t('ads.colAd')}</th>
                      <th className="num">{t('ads.colSpend')}</th>
                      <th className="num">{t('ads.colPurchases')}</th>
                      <th className="num">{t('ads.colCpa')}</th>
                      <th className="num">{t('ads.col7d')}</th>
                      <th className="num">{t('ads.colHook')}</th>
                      <th className="num">{t('ads.colHold')}</th>
                      <th className="num">{t('ads.colCtr')}</th>
                      <th>{t('ads.colAdvice')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {q.data!.ads.map((a) => (
                      <tr key={a.id}>
                        <td data-l={t('ads.colAd')}>
                          {a.name}
                          <label className={`ad-aware${aware.has(String(a.id)) ? ' on' : ''}`} title={t('ads.awareHelp')}>
                            <input type="checkbox" checked={aware.has(String(a.id))} disabled={mark.isPending || !marks.data} onChange={(e) => mark.mutate({ kind: 'ad', id: String(a.id), on: e.target.checked, label: a.name })} />
                            {t('ads.aware')}
                          </label>
                        </td>
                        <td className="num">{usd(a.spendUsd)}</td>
                        <td className="num">{n(a.purchases)}</td>
                        <td className="num">{usd(a.cpa)}</td>
                        <td className="num">{usd(a.cpa7)}</td>
                        <td className="num">{pct(a.hook)}</td>
                        <td className="num">{pct(a.hold)}</td>
                        <td className="num">{pct(a.ctr, 2)}</td>
                        <td>
                          <span className={`badge t-${a.advice.tone}`}>{t(`ads.adAdvice.${a.advice.k}`)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
