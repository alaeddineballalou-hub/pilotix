// AI Pilot › AI Spy (#/spy; it was Marketing's tab): the competitors' Facebook ads in Algeria for the shop's own products, one
// product at a time (30 Nov 2026: niche › product, then the product's own competitors as tabs and « Tous », the other
// shops' new ads to sort with 4 buttons; never mixed with another product) — the creative, the page, days online,
// copies, the site and its price, a 0–100 score, Claude's reading, a « Comment battre la concurrence » brief, a price
// strip and the competitors' alerts. Everything comes from core (spy.*): the free
// Chrome extension reads Facebook's Ad Library in the user's own Chrome (one keyword at a time, then spy.ingest), or a
// paid key searches on the server (spy.search). Facebook does not publish ad spend for Algeria: none is shown or guessed.
// #/spy/reglages opens the settings (SpySettings.tsx).
import type { RawAd, SpyAd, SpyFinding, SpyKeyword } from '@pilotix/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc, type Out } from '../../lib/backend';
import { da, n, when } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { store } from '../../lib/store';
import { adLibraryUrl, detectExtension, extensionSearch, type ExtStatus, type ExtStep } from '../../lib/spyExtension';
import { setSpyScreen } from '../../lib/extBridge';
import { copyText, Empty, ErrorBox, Icon, KpiBody, Loading } from '../../ui/kit';
import { toast } from '../../ui/toast';
import type { PageProps } from '../registry';
import { ExtensionCard, SpySettingsView } from './SpySettings';
import { arLang, isAr, Rich, type View } from './spyShared';
import { CompPanel } from './SpyComp';
import { ShopsView } from './SpyShops';
import { useRememberLooks } from './spyLooks';
import { AdDrawer, CompTabs, NicheEdit, nichesOf, TousPanel, useNicheLabel, type Dest } from './SpyTous';
import './spy.css';

/** an ad (or a page's ads) to open once its product is on screen */
type Want = { productId: number; gkey?: string | null; pageKey?: string | null };
type Product = Out<'spy.products'>[number];
type FollowedEvent = Out<'spy.followed'>['events'][number];
/** the product's tab: one of its competitors (its page key), or « Tous » */
const TOUS = 'tous';
/** « Par produit » (niche › product › its competitors) or « Par concurrent » (each competitor, all products together) */
type Vue = 'produit' | 'concurrent';

/** AI Spy, or its settings (rest: ['reglages']). */
export function Spy({ rest }: { rest?: string[] }) {
  return rest?.[0] === 'reglages' ? <SpySettingsView /> : <SpyMain />;
}

/** AI Pilot › AI Spy (#/spy), or its settings (#/spy/reglages): a page of its own (it was a tab of Marketing). */
export function SpyPage({ sub }: PageProps) {
  return <Spy rest={sub ? [sub] : []} />;
}

// ---------------------------------------------------------------- the search (extension or paid source)
type Prog = { k: 'kw'; i: number; n: number; q: string; step: ExtStep | 'save' } | { k: 'finish' | 'analyze' | 'brief' | 'paid' };
type KwError = { q: string; message: string };

const cut = (s: string | null | undefined, max: number): string | null => (typeof s === 'string' ? s.slice(0, max) : null);
/** What the extension hands over, kept inside spy.ingest's limits (one oversized field must not refuse the keyword). */
function cleanAd(a: RawAd): RawAd | null {
  const id = String(a.id ?? '').trim();
  if (id.length < 3 || id.length > 40) return null;
  const num = (x: unknown) => (typeof x === 'number' && isFinite(x) ? x : null);
  const copies = num(a.copies);
  const started = num(a.startedAt);
  return {
    id,
    collationId: cut(a.collationId, 40),
    copies: copies === null ? null : Math.max(1, Math.min(1000, Math.round(copies))),
    pageId: cut(a.pageId, 40),
    pageName: (a.pageName || '—').slice(0, 200),
    pageUrl: cut(a.pageUrl, 500),
    startedAt: started === null ? null : Math.round(started),
    active: typeof a.active === 'boolean' ? a.active : null,
    platforms: Array.isArray(a.platforms) ? a.platforms.slice(0, 12).map((p) => String(p).slice(0, 40)) : null,
    body: cut(a.body, 6000),
    title: cut(a.title, 600),
    linkUrl: cut(a.linkUrl, 3000),
    cta: cut(a.cta, 100),
    isVideo: typeof a.isVideo === 'boolean' ? a.isVideo : null,
    mediaUrl: cut(a.mediaUrl, 4000),
    media: typeof a.media === 'string' && a.media.length <= 600_000 ? a.media : null,
  };
}

function useSearch() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [prog, setProg] = useState<Prog | null>(null);
  const [errors, setErrors] = useState<KwError[]>([]);
  const [needExt, setNeedExt] = useState(false);
  const busy = useRef(false);
  const ctrl = useRef<AbortController | null>(null);
  // leaving AI Spy stops the extension's search
  useEffect(() => () => ctrl.current?.abort(), []);

  /** Extension: each keyword in the user's Chrome, then spy.ingest; at the end spy.finish, Claude and the brief. */
  /** the ads of other countries left out (the shop's market, AI Spy › Réglages): said after the search */
  const skippedNote = (skipped: number, market: View['market']) => (skipped > 0 ? ` ${t('spy.search.skipped', { count: skipped, n: n(skipped), market: t(`spy.set.markets.${market}`) })}` : '');

  const viaExtension = async (v: View, max: number) => {
    const productId = v.product.id;
    const ext = await detectExtension();
    if (!ext.installed) {
      if (v.demo) toast(t('spy.demoNote'), 'info', 6000);
      else setNeedExt(true);
      return;
    }
    const kws = v.keywords;
    if (!kws.length) {
      toast(t('spy.kw.empty'), 'info');
      return;
    }
    const ac = new AbortController();
    ctrl.current = ac;
    const since = new Date().toISOString();
    const errs: KwError[] = [];
    let found = 0;
    let added = 0;
    let skipped = 0;
    let done = 0;
    for (let i = 0; i < kws.length && !ac.signal.aborted; i++) {
      const q = kws[i].q;
      const at = (step: ExtStep | 'save') => setProg({ k: 'kw', i: i + 1, n: kws.length, q, step });
      at('open');
      try {
        const r = await extensionSearch(q, { country: v.market, max, signal: ac.signal, onProgress: at });
        at('save');
        const ads = r.ads.map(cleanAd).filter((a): a is RawAd => a !== null).slice(0, 200);
        const count = r.count === null || !isFinite(r.count) ? null : Math.max(0, Math.round(r.count));
        const ing = await rpc('spy.ingest', { productId, keyword: q, count, ads });
        found += ads.length - ing.skipped;
        added += ing.added;
        skipped += ing.skipped;
        done++;
        void qc.invalidateQueries({ queryKey: ['spy.view'] });
      } catch (e) {
        if (ac.signal.aborted) break;
        errs.push({ q, message: (e as Error).message });
      }
    }
    if (ac.signal.aborted) {
      setErrors(errs);
      toast(t('spy.search.stopped'), 'info');
      return;
    }
    if (done) {
      // every keyword was read again: what was not seen has stopped (a failed keyword would mark its ads stopped by mistake)
      if (!errs.length) {
        setProg({ k: 'finish' });
        await rpc('spy.finish', { productId, since }).catch((e: Error) => errs.push({ q: t('spy.prog.finish'), message: e.message }));
      }
      setProg({ k: 'analyze' });
      await rpc('spy.analyze', { productId }).catch((e: Error) => errs.push({ q: t('spy.prog.analyze'), message: e.message }));
      setProg({ k: 'brief' });
      await rpc('spy.brief', { productId, refresh: true }).catch((e: Error) => errs.push({ q: t('spy.prog.brief'), message: e.message }));
    }
    setErrors(errs);
    if (done) toast(t('spy.search.done', { found: n(found), added: n(added), count: done }) + skippedNote(skipped, v.market), errs.length ? 'info' : 'ok', 6000);
    else toast(t('spy.search.failed'), 'bad', 6000);
  };

  /**
   * The server searches every keyword (pictures, sites and Claude included), then the brief: with « Recherche Pilotix »
   * (Pilotix's key: the shop's searches of the day are counted, the day's limit can stop it), or a single shop's own key.
   */
  const viaServer = async (v: View) => {
    const productId = v.product.id;
    if (v.demo) {
      toast(t('spy.demoNote'), 'info', 6000);
      return;
    }
    if (!v.hasKey) {
      toast(t(v.source === 'pilotix' ? 'spy.pilotixOff' : 'spy.noKey'), 'bad', 6000);
      return;
    }
    setProg({ k: 'paid' });
    const r = await rpc('spy.search', { productId });
    setProg({ k: 'brief' });
    await rpc('spy.brief', { productId, refresh: true }).catch(() => null);
    if (r.limited) toast(t('spy.search.limited', { count: r.keywords, found: n(r.found), max: n(r.quota?.max ?? 0) }), 'info', 9000);
    else toast(t('spy.search.donePaid', { found: n(r.found), added: n(r.added), stopped: n(r.stopped) }) + skippedNote(r.skipped, v.market), 'ok', 6000);
  };

  const run = async (v: View, max: number) => {
    if (busy.current) return;
    busy.current = true;
    setErrors([]);
    setNeedExt(false);
    try {
      if (v.source === 'extension') await viaExtension(v, max);
      else await viaServer(v);
    } catch (e) {
      toast((e as Error).message, 'bad', 6000);
    } finally {
      busy.current = false;
      ctrl.current = null;
      setProg(null);
      void qc.invalidateQueries();
    }
  };
  const stop = () => ctrl.current?.abort();
  return { prog, errors, needExt, run, stop, closeExt: () => setNeedExt(false), clearErrors: () => setErrors([]) };
}
type Search = ReturnType<typeof useSearch>;

// ---------------------------------------------------------------- the page
function SpyMain() {
  const { t } = useTranslation();
  const products = useRpc('spy.products', {});
  const findings = useRpc('spy.findings', {});
  const settings = useRpc('spy.settings.get', {});
  const [pid, setPid] = useState<number | null>(() => Number(store.get('spy-product')) || null);
  const list = products.data ?? [];
  const productId = pid !== null && list.some((p) => p.id === pid) ? pid : list[0]?.id ?? null;
  const view = useRpc('spy.view', { productId: productId ?? 0 }, { enabled: productId !== null });
  useRememberLooks(view.data?.pages);
  // the previous product's data stays on screen while the next one loads: never show it under the new product
  const v = view.data && view.data.product.id === productId ? view.data : null;
  const compsQ = useRpc('spy.comps', { productId: productId ?? 0 }, { enabled: productId !== null });
  const cd = compsQ.data && !compsQ.isPlaceholderData ? compsQ.data : null;
  // each product its own tab (a competitor, or « Tous »): « Tous » first when new ads wait there
  const [tabs, setTabs] = useState<Record<number, string>>({});
  const chosen = productId !== null ? tabs[productId] : undefined;
  const tab = chosen && (chosen === TOUS || !cd || cd.comps.some((c) => c.pageKey === chosen)) ? chosen : !cd ? TOUS : cd.tous > 0 || !cd.comps.length ? TOUS : cd.comps[0].pageKey;
  const comp = cd?.comps.find((c) => c.pageKey === tab) ?? null;
  const setTab = (k: string) => productId !== null && setTabs((x) => ({ ...x, [productId]: k }));
  // the first tab shown stays (sorting the last ad of « Tous » does not jump to a competitor)
  useEffect(() => {
    if (productId !== null && cd && !chosen) setTabs((x) => ({ ...x, [productId]: tab }));
  }, [productId, cd, chosen, tab]);
  const [dest, setDest] = useState<Dest>('all');
  const [vue, setVueState] = useState<Vue>(() => (store.get('spy-vue') === 'concurrent' ? 'concurrent' : 'produit'));
  // an ad opened over the page (its video starts at once)
  const [drawer, setDrawer] = useState<SpyAd | null>(null);
  const [want, setWant] = useState<Want | null>(null);
  const [ext, setExt] = useState<ExtStatus | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const search = useSearch();
  const source = v?.source ?? settings.data?.settings.source ?? 'extension';

  useEffect(() => {
    if (source === 'extension') void detectExtension().then(setExt);
  }, [source]);

  const pick = (id: number) => {
    setPid(id);
    store.set('spy-product', String(id));
    setDrawer(null);
  };
  const setVue = (x: Vue) => {
    setVueState(x);
    store.set('spy-vue', x);
    setDrawer(null);
  };
  /** « Concurrent de : » a product → that product, on this competitor's tab. */
  const goComp = (pid: number, pageKey: string) => {
    setVue('produit');
    if (pid !== productId) pick(pid);
    setTabs((x) => ({ ...x, [pid]: pageKey }));
    requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const openAt = (w: Want) => {
    if (!list.some((p) => p.id === w.productId)) {
      toast(t('spy.productGone'), 'info');
      return;
    }
    if (w.productId !== productId) pick(w.productId);
    setWant(w);
  };
  /** An ad over the page; a competitor's opens his tab under it. */
  const openAd = (a: SpyAd) => {
    if (!a.own && cd?.comps.some((c) => c.pageKey === a.pageKey)) setTab(a.pageKey);
    setDrawer(a);
  };
  // a finding or an alert: once its product (and its competitors) are loaded, open the ad, or the competitor's tab
  useEffect(() => {
    if (!want || !v || !cd || v.product.id !== want.productId) return;
    const target = want.gkey ? v.ads.find((a) => a.gkey === want.gkey) : null;
    if (target) openAd(target);
    else if (want.pageKey && cd.comps.some((c) => c.pageKey === want.pageKey)) setTab(want.pageKey);
    setWant(null);
    if (!target || cd.comps.some((c) => c.pageKey === target.pageKey)) requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, v, cd]);

  // a competitor's page read by the user's Chrome (the extension's « Lire la page », ui/ExtBridgeHost): saved on the ads
  // of that page; the ad on screen (opened, or the first of the competitor's tab) is used when the page's address
  // matches none (a redirect, a short link)
  const screenGkey = drawer?.gkey ?? (v && comp ? v.ads.find((a) => !a.own && a.pageKey === comp.pageKey)?.gkey : null) ?? null;
  useEffect(() => {
    setSpyScreen(screenGkey && productId !== null ? { productId, gkey: screenGkey } : null);
    return () => setSpyScreen(null);
  }, [productId, screenGkey]);

  const openGkey = (gkey: string) => {
    const a = v?.ads.find((x) => x.gkey === gkey);
    if (a) openAd(a);
  };

  return (
    <div className="spy view">
      <SearchCard products={list} loading={products.isLoading} productId={productId} onPick={pick} v={v} ext={ext} search={search} source={source} settings={settings.data ?? null} vue={vue} onVue={setVue} />
      {search.needExt && <ExtensionCard onClose={search.closeExt} />}
      {vue === 'concurrent' ? (
        <ShopsView products={list} onGo={goComp} />
      ) : products.error ? (
        <ErrorBox error={products.error} onRetry={() => products.refetch()} />
      ) : productId === null ? (
        products.isLoading ? <Loading /> : <Empty>{t('spy.noProducts')}</Empty>
      ) : !v ? (
        view.error ? <ErrorBox error={view.error} onRetry={() => view.refetch()} /> : <Loading />
      ) : (
        <>
          <KpiRow v={v} comps={cd?.comps.length ?? null} />
          <div className="spy-work" ref={resultsRef}>
            {compsQ.error ? (
              <ErrorBox error={compsQ.error} onRetry={() => compsQ.refetch()} />
            ) : !cd ? (
              <Loading />
            ) : (
              <CompTabs productId={productId} comps={cd.comps} tous={cd.tous} tab={tab} onTab={setTab} />
            )}
            {tab === TOUS || !comp ? (
              <TousPanel productId={productId} products={list} dest={dest} onDest={setDest} onOpen={(a) => setDrawer(a)} />
            ) : (
              <CompPanel v={v} comp={comp} products={list} dest={dest} onDest={setDest} onOpen={setDrawer} onLeft={() => setTab(TOUS)} />
            )}
          </div>
          <div className="spy-two">
            <Brief v={v} busy={!!search.prog} />
            <PriceStrip v={v} onOpen={openGkey} />
          </div>
          <Findings q={findings} productId={productId} onOpen={(x) => openAt({ productId: x.productId, gkey: 'gkey' in x ? x.gkey : null })} />
          <Alerts productId={productId} onOpen={openAt} />
        </>
      )}
      <Sources v={v} source={source} />
      {drawer && v && <AdDrawer key={drawer.gkey} ad={drawer} v={v} products={list} onClose={() => setDrawer(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- search card: niche › product, source, keywords
function SearchCard({ products, loading, productId, onPick, v, ext, search, source, settings, vue, onVue }: { products: Product[]; loading: boolean; productId: number | null; onPick: (id: number) => void; v: View | null; ext: ExtStatus | null; search: Search; source: string; settings: Out<'spy.settings.get'> | null; vue: Vue; onVue: (v: Vue) => void }) {
  const { t } = useTranslation();
  const p = v?.product ?? products.find((x) => x.id === productId) ?? null;
  const row = products.find((x) => x.id === productId) ?? null;
  const niches = useMemo(() => nichesOf(products), [products]);
  const nicheLabel = useNicheLabel();
  const inNiche = row ? products.filter((x) => x.niche === row.niche) : products;
  const watch = useAction('spy.watch', { success: t('spy.watchSaved') });
  const paid = source !== 'extension';
  const demo = !!(v?.demo ?? settings?.demo);
  const busy = !!search.prog;
  // « Recherche Pilotix »: ready or not, and the searches left today (1 search = 1 keyword)
  const quota = source === 'pilotix' ? (v?.quota ?? settings?.pilotix ?? null) : null;
  const full = !!quota?.ready && quota.used >= quota.max;
  const pilotixText = !quota ? '…' : quota.ready ? t('spy.quota', { used: n(quota.used), max: n(quota.max) }) : t('spy.pilotixOffShort');
  const srcState = source === 'pilotix' ? (quota ? (!quota.ready ? 'bad' : full ? 'mid' : 'ok') : '') : paid ? (v ? (v.hasKey ? 'ok' : 'bad') : '') : ext ? (ext.installed ? 'ok' : demo ? '' : 'bad') : '';
  const srcText = source === 'pilotix' ? pilotixText : paid ? (v ? (v.hasKey ? t('spy.keyOk') : t('spy.keyMissing')) : '…') : !ext ? '…' : ext.installed ? t('spy.extOn') : demo ? t('spy.extDemo') : t('spy.extOff');
  return (
    <section className="card spy-search" aria-labelledby="spy-t">
      <div className="spy-head">
        <div className="spy-title">
          <h2 id="spy-t">
            <span className="spy-face" aria-hidden="true">
              <Icon name="sparkles" />
            </span>
            AI Spy
          </h2>
          <p className="note">{t('spy.intro')}</p>
        </div>
        <div className="row">
          <span className={`spy-live ${demo ? 'demo' : ''}`}>
            <i aria-hidden="true" />
            {demo ? t('spy.liveDemo') : p?.scannedAt ? t('spy.liveAt', { when: when(p.scannedAt) }) : t('spy.liveNever')}
          </span>
          <a className="btn small" href="#/spy/reglages">
            <Icon name="settings" /> {t('spy.settings')}
          </a>
        </div>
      </div>

      <div className="spy-vue">
        <span className="lab">{t('spy.vue.label')}</span>
        <div className="px-seg" role="group" aria-label={t('spy.vue.label')}>
          {(['produit', 'concurrent'] as const).map((x) => (
            <button key={x} type="button" className={vue === x ? 'on' : ''} aria-pressed={vue === x} disabled={busy && x !== vue} onClick={() => onVue(x)}>
              <Icon name={x === 'produit' ? 'package' : 'users'} /> {t(`spy.vue.${x}`)}
            </button>
          ))}
        </div>
        {vue === 'concurrent' && (
          <span className="spy-vue-note">
            <Icon name="check" /> {t('spy.vue.note')}
          </span>
        )}
      </div>

      {vue === 'produit' && (
        <div className="spy-ctrl">
          <div className="field spy-niche">
            <span className="lab">
              <label htmlFor="spy-niche">{t('spy.niche.label')}</label>
              {row && <NicheEdit product={row} niches={niches} disabled={busy} />}
            </span>
            <select
              id="spy-niche"
              value={row?.niche ?? ''}
              disabled={busy || !products.length}
              onChange={(e) => {
                // the niche's first product (its best seller)
                const first = products.find((x) => x.niche === e.target.value);
                if (first) onPick(first.id);
              }}
            >
              {!products.length && <option value="">{loading ? t('common.loading') : '—'}</option>}
              {niches.map((x) => (
                <option key={x} value={x}>
                  {nicheLabel(x)} · {n(products.filter((y) => y.niche === x).length)}
                </option>
              ))}
            </select>
          </div>
          <span className="spy-path-ar spy-flip" aria-hidden="true">
            <Icon name="chevr" />
          </span>
          <label className="field spy-prod">
            <span className="lab">{t('spy.product')}</span>
            <select value={productId ?? ''} disabled={busy || !products.length} onChange={(e) => e.target.value && onPick(Number(e.target.value))}>
              {!products.length && <option value="">{loading ? t('common.loading') : '—'}</option>}
              {inNiche.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} · {t('spy.orders30', { n: n(x.orders30) })}
                  {x.ads ? ` · ${t('spy.adsN', { n: n(x.ads) })}` : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="field">
            <span className="lab">{t('spy.source')}</span>
            <a className={`spy-srcpill ${srcState}`} href="#/spy/reglages" title={t('spy.sourceTip')}>
              <i aria-hidden="true" />
              <b>{t(`spy.set.src.${source}.name`)}</b>
              <span>{srcText}</span>
            </a>
          </div>
          <div className="spy-go">
            {busy && search.prog?.k === 'kw' ? (
              <button type="button" className="btn" onClick={search.stop}>
                <Icon name="x" /> {t('spy.search.stop')}
              </button>
            ) : (
              <button type="button" className="btn primary" disabled={!v || busy || (!paid && !v.keywords.length)} onClick={() => v && search.run(v, settings?.settings.maxPerKeyword ?? 30)}>
                <Icon name="search" /> {busy ? t('spy.search.running') : t('spy.search.go')}
              </button>
            )}
          </div>
        </div>
      )}

      {demo && (
        <p className="spy-demo" role="note">
          <Icon name="info" /> {t('spy.demoNote')}
        </p>
      )}
      {paid && v && !v.hasKey && !demo && (
        <div className="warnbox">
          {t(source === 'pilotix' ? 'spy.pilotixOff' : 'spy.noKey')}{' '}
          <a href="#/spy/reglages" className="spy-a">
            {t('spy.settings')}
          </a>
        </div>
      )}
      {full && !demo && <div className="warnbox">{t('spy.limitToday', { max: n(quota!.max) })}</div>}
      {search.prog && <ProgressLine p={search.prog} source={source} />}
      {search.errors.length > 0 && (
        <div className="spy-errs" role="alert">
          <div className="spy-errs-h">
            <b>{t('spy.search.errors', { count: search.errors.length })}</b>
            <button type="button" className="btn small ghost" onClick={search.clearErrors} aria-label={t('spy.close')}>
              <Icon name="x" />
            </button>
          </div>
          <ul>
            {search.errors.map((e, i) => (
              <li key={i}>
                <bdi>{e.q}</bdi> : {e.message}
              </li>
            ))}
          </ul>
          <p className="note">{t('spy.search.partial')}</p>
        </div>
      )}
      {v && vue === 'produit' && <Keywords v={v} disabled={busy} />}
      {v && paid && vue === 'produit' && (
        <label className="spy-switch">
          <input type="checkbox" checked={v.product.watch} disabled={watch.isPending} onChange={(e) => watch.mutate({ productId: v.product.id, on: e.target.checked })} />
          <span>
            <b>{t('spy.watch')}</b>
            <small>{settings?.settings.dailyScan ? t('spy.watchHelp', { h: String(settings.settings.scanHour).padStart(2, '0') }) : t('spy.watchOff')}</small>
          </span>
        </label>
      )}
    </section>
  );
}

const STEP_FRAC: Record<ExtStep | 'save', number> = { open: 0.15, read: 0.45, pictures: 0.75, save: 0.92 };
function ProgressLine({ p, source }: { p: Prog; source: string }) {
  const { t } = useTranslation();
  const frac = p.k === 'kw' ? (p.i - 1 + STEP_FRAC[p.step]) / p.n : p.k === 'paid' ? 0.45 : p.k === 'finish' ? 0.94 : p.k === 'analyze' ? 0.97 : 0.99;
  return (
    <div className="spy-prog" role="status" aria-live="polite">
      <span>
        {p.k === 'kw' ? (
          <Rich k="spy.prog.kw" v={{ i: p.i, n: p.n, q: p.q, step: t(`spy.prog.${p.step}`) }} />
        ) : (
          t(`spy.prog.${p.k}`, { source: t(`spy.set.src.${source}.name`) })
        )}
      </span>
      <span className="spy-prog-bar" aria-hidden="true">
        <i style={{ width: `${Math.round(frac * 100)}%` }} />
      </span>
    </div>
  );
}

const langOf = (q: string): SpyKeyword['lang'] => (/\d/.test(q) && /(دج|د\.ج|\bda\b|dzd)/i.test(q) ? 'price' : isAr(q) ? 'ar' : 'fr');

function Keywords({ v, disabled }: { v: View; disabled: boolean }) {
  const { t } = useTranslation();
  const productId = v.product.id;
  const save = useAction('spy.keywords.save');
  const suggest = useAction('spy.keywords.suggest', { success: (r) => t('spy.kw.suggested', { count: r.length }) });
  const [q, setQ] = useState('');
  const list = v.keywords;
  const full = list.length >= 12;
  const payload = (l: SpyKeyword[]) => l.map((k) => ({ q: k.q, lang: k.lang }));
  const add = () => {
    const s = q.trim().replace(/\s+/g, ' ').slice(0, 60);
    if (s.length < 2 || full) return;
    if (list.some((k) => k.q.toLowerCase() === s.toLowerCase())) return setQ('');
    save.mutate({ productId, keywords: [...payload(list), { q: s, lang: langOf(s) }] }, { onSuccess: () => setQ('') });
  };
  const remove = (k: SpyKeyword) => save.mutate({ productId, keywords: payload(list.filter((x) => x !== k)) });
  const propose = () => (!list.length || window.confirm(t('spy.kw.replaceAsk'))) && suggest.mutate({ productId });
  return (
    <div className="spy-kw">
      <div className="spy-kw-top">
        <Icon name="search" />
        <b>{t('spy.kw.title')}</b>
        <span className="note">{t('spy.kw.help')}</span>
      </div>
      {list.length ? (
        <ul className="spy-kw-list">
          {list.map((k) => (
            <li key={k.q} className="spy-chip">
              <a href={adLibraryUrl(k.q)} target="_blank" rel="noopener noreferrer" title={k.at ? t('spy.kw.at', { when: when(k.at) }) : t('spy.kw.open')}>
                <span dir="auto" lang={arLang(k.q)}>
                  {k.q}
                </span>
                {k.count !== null && <b className="ltr">{n(k.count)}</b>}
                <Icon name="external" />
              </a>
              <button type="button" aria-label={t('spy.kw.remove', { q: k.q })} title={t('spy.kw.remove', { q: k.q })} disabled={disabled || save.isPending} onClick={() => remove(k)}>
                <Icon name="x" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="spy-kw-empty">
          <span>{t('spy.kw.empty')}</span>
        </div>
      )}
      <div className="spy-kw-add">
        <input
          type="text"
          dir="auto"
          value={q}
          maxLength={60}
          placeholder={t('spy.kw.addPh')}
          aria-label={t('spy.kw.addPh')}
          disabled={disabled || full}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="btn small" disabled={disabled || full || q.trim().length < 2 || save.isPending} onClick={add}>
          <Icon name="plus" /> {t('spy.kw.add')}
        </button>
        <button type="button" className={`btn small ${list.length ? '' : 'primary'}`} disabled={disabled || suggest.isPending} onClick={propose}>
          <Icon name="sparkles" /> {suggest.isPending ? t('spy.kw.suggesting') : t('spy.kw.suggest')}
        </button>
      </div>
      {full && <p className="note">{t('spy.kw.full')}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- what the scans found (this product only)
const FIND_ICON: Record<SpyFinding['kind'], string> = { scaling: 'trend', longest: 'clock', yourBest: 'trophy', cheaper: 'tag', noOwnAd: 'alert', newcomer: 'userplus' };

function FindingText({ f }: { f: SpyFinding }) {
  switch (f.kind) {
    case 'scaling':
      return <Rich k={f.price ? 'spy.find.scalingPrice' : 'spy.find.scaling'} count={f.days} v={{ page: f.page, copies: n(f.copies), days: n(f.days), product: f.product, price: f.price ? da(f.price) : '' }} />;
    case 'longest':
      return <Rich k="spy.find.longest" count={f.days} v={{ page: f.page, days: n(f.days), product: f.product }} />;
    case 'yourBest':
      return <Rich k="spy.find.yourBest" count={f.days} v={{ copies: n(f.copies), days: n(f.days), product: f.product }} />;
    case 'cheaper':
      return <Rich k="spy.find.cheaper" v={{ page: f.page, price: da(f.price), yours: da(f.yours), product: f.product }} />;
    case 'noOwnAd':
      return <Rich k="spy.find.noOwnAd" count={f.competitors} v={{ product: f.product, orders: n(f.orders), competitors: n(f.competitors) }} />;
    case 'newcomer':
      return <Rich k="spy.find.newcomer" count={f.creatives} v={{ page: f.page, creatives: n(f.creatives), product: f.product }} />;
  }
}

function Findings({ q, productId, onOpen }: { q: ReturnType<typeof useRpc<'spy.findings'>>; productId: number; onOpen: (f: SpyFinding) => void }) {
  const { t } = useTranslation();
  // never another product's (each product its own competitors)
  const list = (q.data ?? []).filter((f) => f.productId === productId);
  return (
    <section className="card" aria-labelledby="spy-find-h">
      <div className="card-head">
        <h2 id="spy-find-h">
          <Icon name="sparkles" /> {t('spy.find.title')}
        </h2>
        <span className="note">{t('spy.find.note')}</span>
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !list.length ? (
        <p className="note">{t('spy.find.none')}</p>
      ) : (
        <div className="spy-finds">
          {list.map((f, i) => (
            <button key={`${f.kind}-${i}`} type="button" className="spy-find" onClick={() => onOpen(f)}>
              <Icon name={FIND_ICON[f.kind]} />
              <span>
                <FindingText f={f} />
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- KPIs of the product
function KpiRow({ v, comps }: { v: View; comps: number | null }) {
  const { t } = useTranslation();
  const comp = v.ads.filter((a) => !a.own);
  const own = v.ads.filter((a) => a.own && a.active);
  const pages = new Set(comp.map((a) => a.pageKey)).size;
  const oldest = comp.reduce<SpyAd | null>((m, a) => (!m || a.days > m.days ? a : m), null);
  const prices = comp
    .filter((a) => a.same !== false && a.price)
    .map((a) => a.price as number)
    .sort((a, b) => a - b);
  const p = v.product;
  return (
    <div className="kpis spy-kpis" aria-label={t('spy.k.title')}>
      <div className="kpi">
        <KpiBody label={t('spy.k.comps')} value={comps === null ? '…' : n(comps)} sub={pages ? t('spy.k.compsSub', { count: pages }) : t('spy.k.none')} icon="users" />
      </div>
      <div className="kpi">
        <KpiBody label={t('spy.k.oldest')} value={oldest ? t('spy.daysN', { n: n(oldest.days) }) : '—'} sub={<bdi>{oldest?.pageName ?? t('spy.k.none')}</bdi>} icon="clock" />
      </div>
      <div className="kpi">
        <KpiBody
          label={t('spy.k.prices')}
          value={!prices.length ? '—' : prices.length === 1 || prices[0] === prices[prices.length - 1] ? da(prices[0]) : `${n(prices[0])} – ${da(prices[prices.length - 1])}`}
          sub={prices.length ? t('spy.k.pricesSub', { count: prices.length }) : t('spy.k.noPrice')}
          icon="tag"
        />
      </div>
      <div className="kpi spy-net">
        <KpiBody label={t('spy.k.yours')} value={p.price ? da(p.price) : '—'} sub={p.cost ? t('spy.k.cost', { cost: da(p.cost) }) : t('spy.k.noCost')} icon="wallet" />
      </div>
      <div className="kpi">
        <KpiBody
          label={t('spy.k.own')}
          value={n(own.length)}
          sub={
            own.length
              ? own
                  .slice(0, 3)
                  .map((a) => `×${a.copies} · ${t('spy.daysN', { n: n(a.days) })}`)
                  .join(', ')
              : t('spy.k.ownNone')
          }
          icon="megaphone"
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- « Comment battre la concurrence »
function Brief({ v, busy }: { v: View; busy: boolean }) {
  const { t } = useTranslation();
  const productId = v.product.id;
  const auto = useAction('spy.brief', { silent: true });
  const regen = useAction('spy.brief', { success: t('spy.brief.done') });
  const asked = useRef(new Set<number>());
  const b = v.brief;
  const has = v.ads.length > 0;
  const autoRun = auto.mutate;
  // a product with ads and no brief yet: prepared once when it is opened (then kept until the next search)
  useEffect(() => {
    if (b || !has || busy || asked.current.has(productId)) return;
    asked.current.add(productId);
    autoRun({ productId });
  }, [b, has, busy, productId, autoRun]);
  const pending = auto.isPending || regen.isPending;
  const copy = async (text: string) => ((await copyText(text)) ? toast(t('spy.brief.copied'), 'ok') : toast(t('spy.copyFail'), 'bad'));
  return (
    <section className="card spy-brief" aria-labelledby="spy-brief-h" aria-busy={pending}>
      <div className="card-head">
        <h2 id="spy-brief-h">
          <Icon name="sparkles" /> {t('spy.brief.title')}
        </h2>
        <div className="row">
          {b && <span className="note">{t(b.demo ? 'spy.brief.atPlain' : 'spy.brief.at', { when: when(b.at) })}</span>}
          {has && (
            <button type="button" className="btn small" disabled={pending || busy} onClick={() => regen.mutate({ productId, refresh: true })}>
              <Icon name="refresh" /> {pending ? t('spy.brief.working') : t('spy.brief.regen')}
            </button>
          )}
        </div>
      </div>
      {!has ? (
        <Empty>{t('spy.brief.empty')}</Empty>
      ) : !b ? (
        pending ? (
          <Loading />
        ) : (
          <Empty>
            <p>{t('spy.brief.none')}</p>
            <button type="button" className="btn small primary" onClick={() => regen.mutate({ productId })}>
              <Icon name="sparkles" /> {t('spy.brief.make')}
            </button>
          </Empty>
        )
      ) : (
        <>
          <div className="spy-callout" dir="auto">
            {b.summary}
          </div>
          {b.hooks.length > 0 && (
            <div className="spy-hooks">
              <h3 className="spy-sub-h">{t('spy.brief.hooks')}</h3>
              {b.hooks.map((h, i) => (
                <div key={i} className="spy-hook">
                  <span className="spy-hook-n ltr">{i + 1}</span>
                  <p>
                    <span className="spy-hook-ar" lang="ar" dir="rtl">
                      {h.ar}
                    </span>
                    {h.fr && <small dir="auto">{h.fr}</small>}
                  </p>
                  <button type="button" className="spy-iconbtn" aria-label={t('spy.brief.copy', { n: i + 1 })} title={t('spy.brief.copy', { n: i + 1 })} onClick={() => copy(h.ar)}>
                    <Icon name="copy" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {(b.offer || b.page) && (
            <dl className="spy-kv">
              {b.offer && (
                <>
                  <dt>{t('spy.brief.offer')}</dt>
                  <dd dir="auto">{b.offer}</dd>
                </>
              )}
              {b.page && (
                <>
                  <dt>{t('spy.brief.page')}</dt>
                  <dd dir="auto">{b.page}</dd>
                </>
              )}
            </dl>
          )}
          {b.demo && (
            <p className="note">
              {t(v.platform ? 'spy.brief.plainPilot' : 'spy.brief.plain')}
              {!v.platform && (
                <>
                  {' '}
                  <a className="spy-a" href="#/spy/reglages">
                    {t('spy.settings')}
                  </a>
                </>
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- the price strip
const kfmt = (v: number) => `${(v / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} k`;

function PriceStrip({ v, onOpen }: { v: View; onOpen: (gkey: string) => void }) {
  const { t } = useTranslation();
  const p = v.product;
  const pts = v.ads.filter((a) => !a.own && a.price);
  const head = (
    <div className="card-head">
      <h2 id="spy-price-h">
        <Icon name="wallet" /> {t('spy.price.title')}
      </h2>
      <span className="note">{t('spy.price.note')}</span>
    </div>
  );
  if (!pts.length)
    return (
      <section className="card spy-price" aria-labelledby="spy-price-h">
        {head}
        <Empty>
          <p>{t('spy.price.none')}</p>
          <small>{t('spy.price.noneHelp')}</small>
        </Empty>
      </section>
    );
  const vals = [...pts.map((a) => a.price as number), p.price, p.cost].filter((x) => x > 0);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const pad = (hi - lo) * 0.06 || 500;
  lo = Math.max(0, lo - pad);
  hi = hi + pad;
  const x = (val: number) => `${(((val - lo) / (hi - lo)) * 100).toFixed(2)}%`;
  const step = [500, 1000, 2000, 5000, 10000, 20000, 50000].find((s) => (hi - lo) / s <= 8) ?? 100000;
  const ticks: number[] = [];
  for (let tk = Math.ceil(lo / step) * step; tk <= hi; tk += step) ticks.push(tk);
  const used = new Map<number, number>();
  const below = pts.filter((a) => p.cost > 0 && (a.price as number) < p.cost).length;
  return (
    <section className="card spy-price" aria-labelledby="spy-price-h">
      {head}
      <div className="spy-strip-wrap">
        <div className="spy-strip" dir="ltr">
          {p.cost > 0 && <span className="spy-zone" style={{ width: x(p.cost) }} aria-hidden="true" />}
          <span className="spy-axis" aria-hidden="true" />
          {pts.map((a) => {
            const k = Math.round((a.price as number) / ((hi - lo) / 40));
            const nth = (used.get(k) ?? 0) + 1;
            used.set(k, nth);
            const label = `${a.pageName} · ${da(a.price)}${a.same === false ? ` (${t('spy.near')})` : ''}`;
            return <button key={a.gkey} type="button" className={`spy-pdot ${a.same === false ? 'near' : ''}`} style={{ left: x(a.price as number), marginTop: (nth - 1) * -20 }} title={label} aria-label={label} onClick={() => onOpen(a.gkey)} />;
          })}
          {p.price > 0 && (
            <span className="spy-pmark you" style={{ left: x(p.price) }}>
              <span>{t('spy.price.you', { v: da(p.price) })}</span>
            </span>
          )}
          {p.cost > 0 && (
            <span className="spy-pmark cost" style={{ left: x(p.cost) }}>
              <span>{t('spy.price.cost', { v: da(p.cost) })}</span>
            </span>
          )}
          {ticks.map((tk) => (
            <span key={tk} className="spy-tick" style={{ left: x(tk) }} aria-hidden="true">
              {kfmt(tk)}
            </span>
          ))}
        </div>
      </div>
      <div className="spy-legend">
        <span>
          <i className="spy-ldot" /> {t('spy.price.same')}
        </span>
        <span>
          <i className="spy-ldot near" /> {t('spy.near')}
        </span>
        {p.cost > 0 && (
          <span>
            <i className="spy-ldot zone" /> {t('spy.price.under')}
          </span>
        )}
      </div>
      <p className="note">
        {t('spy.price.foot', { count: pts.length })}
        {below ? ` ${t('spy.price.below', { count: below })}` : ''}
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- the competitors' alerts (this product)
const EV_ICON: Record<FollowedEvent['kind'], string> = { new_ad: 'plus', stopped: 'ban', price: 'tag' };

function EventText({ e }: { e: FollowedEvent }) {
  if (e.kind === 'price') return <Rich k="spy.ev.price" v={{ page: e.page, from: e.data.from ? da(e.data.from) : '—', to: e.data.to ? da(e.data.to) : '—' }} />;
  if (e.kind === 'new_ad') return <Rich k={e.data.price ? 'spy.ev.newAdPrice' : 'spy.ev.newAd'} v={{ page: e.page, price: e.data.price ? da(e.data.price) : '' }} />;
  return <Rich k="spy.ev.stopped" v={{ page: e.page }} />;
}

/** The alerts of this product's competitors (new ads, stopped ads, prices): never another product's. */
function Alerts({ productId, onOpen }: { productId: number; onOpen: (w: Want) => void }) {
  const { t } = useTranslation();
  const q = useRpc('spy.followed', { productId });
  const events = q.data && !q.isPlaceholderData ? q.data.events : null;
  return (
    <section className="card" aria-labelledby="spy-fol-h">
      <div className="card-head">
        <h2 id="spy-fol-h">
          <Icon name="bell" /> {t('spy.fol.alerts')} {events && events.length > 0 && <span className="count ltr">{events.length}</span>}
        </h2>
        <span className="note">{t('spy.fol.note')}</span>
      </div>
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !events ? (
        <Loading />
      ) : events.length ? (
        <ul className="spy-events">
          {events.map((e) => (
            <li key={e.id}>
              <button type="button" className="spy-ev" onClick={() => onOpen({ productId, gkey: e.gkey })}>
                <span className={`spy-ev-i ${e.kind}`} aria-hidden="true">
                  <Icon name={EV_ICON[e.kind] ?? 'info'} />
                </span>
                <span className="spy-ev-t">
                  <span>
                    <EventText e={e} />
                  </span>
                  <small>{when(e.at)}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="note">{t('spy.fol.noAlerts')}</p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- where the data comes from
function Sources({ v, source }: { v: View | null; source: string }) {
  const { t } = useTranslation();
  return (
    <section className="card" aria-labelledby="spy-srcs-h">
      <div className="card-head">
        <h2 id="spy-srcs-h">
          <Icon name="info" /> {t('spy.src.title')}
        </h2>
        {v?.product.scannedAt && <span className="note">{t('spy.src.scanned', { when: when(v.product.scannedAt) })}</span>}
      </div>
      <div className="spy-src-note">
        <div className="spy-src-box">
          <h3>
            <i className="spy-fbdot" aria-hidden="true" /> {t('spy.src.fbTitle')}
          </h3>
          <p>{t('spy.src.fb')}</p>
          <p className="note">{t('spy.src.noSpend')}</p>
        </div>
        <div className="spy-src-box">
          <h3>
            <Icon name={source === 'extension' ? 'puzzle' : 'globe'} /> {t(`spy.set.src.${source}.name`)}
          </h3>
          <p>{t(`spy.src.via.${source}`)}</p>
          <p className="note">{v?.platform ? t(v.ai ? 'spy.src.aiOnPilot' : 'spy.src.aiOffPilot') : v?.ai ? t('spy.src.aiOn') : t('spy.src.aiOff')}</p>
          <a className="spy-a" href="#/spy/reglages">
            {t('spy.src.change')}
          </a>
        </div>
      </div>
    </section>
  );
}
