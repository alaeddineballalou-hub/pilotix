// AI Spy › a competitor's profile pressed (the owner, 1 Dec 2026: « when I press a profile it automatically shows me all
// his ads, and I can watch the video from Pilotix directly, no need to save it on our server »). His ads are read at once
// on his Facebook page by the user's Chrome (the extension, like a search: extensionShop), shaped by core (spy.shopLive:
// copies together, prices, where AI Spy already has each one) and shown over the page. Nothing is kept: a picture and a
// video are Facebook's own links (just read, so they work), closing the panel forgets them, the next press reads again.
// The demo has no extension: it shows the shop's example ads (spy.shop) the same way.
import type { SpyLiveAd, SpyShopAd } from '@pilotix/core';
import { cleanRawAd, SPY_MARKET_DEFAULT, type SpyMarket, type SpyRawAdClean } from '@pilotix/shared';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DEMO_BUILD, rpc } from '../../lib/backend';
import { useBackLayer } from '../../lib/backLayer';
import { clock, da, dateOnly, n } from '../../lib/format';
import { adUrl, detectExtension, EXT_SHOP_VERSION, EXT_ZIP, extensionShop, olderThan, pageLibraryUrl, type ExtStep } from '../../lib/spyExtension';
import { Icon } from '../../ui/kit';
import { closeShopLive, useShopLive, type LiveShop } from './spyLooks';
import { arLang, firstLine, LandLine, useOwnTags, useTagLabel } from './spyShared';
import { PageLikes, ShopMark } from './SpyTous';
import { demoVideo } from './SpyVideo';

type Status = 'all' | 'on' | 'off';
const STATUS: Status[] = ['all', 'on', 'off'];
type Step = ExtStep | 'check' | 'shape';
type State =
  | { kind: 'reading'; step: Step }
  | { kind: 'need'; why: 'install' | 'update' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; ads: SpyLiveAd[]; count: number | null; at: number; demo: boolean };

/**
 * « Toutes ses pubs » over the page, for the competitor pressed (one at a time). His page is read in the shop's market
 * (AI Spy › Réglages, Algeria by default), like the searches.
 */
export function ShopLiveHost({ market }: { market?: SpyMarket }) {
  const shop = useShopLive();
  return shop ? <ShopLive key={shop.pageKey} shop={shop} market={market ?? SPY_MARKET_DEFAULT} onClose={closeShopLive} /> : null;
}

/** The demo's example ads of this shop, as the extension would bring them (pictures and films come with the demo). */
const demoLive = (a: SpyShopAd): SpyLiveAd => ({
  id: a.adId,
  adIds: a.adIds,
  copies: a.copies,
  active: a.active,
  startedAt: a.startedAt,
  days: a.days,
  body: a.body,
  title: a.title,
  linkUrl: a.linkUrl,
  linkType: a.linkType,
  platform: a.platform,
  cta: a.cta,
  platforms: a.platforms,
  isVideo: a.isVideo,
  picture: a.media,
  video: a.video,
  price: a.price,
  oldPrice: a.oldPrice,
  inSpy: { productId: a.productId, product: a.product, gkey: a.gkey, tag: a.tag, tagBy: a.tagBy },
});

function ShopLive({ shop, market, onClose }: { shop: LiveShop; market: SpyMarket; onClose: () => void }) {
  const { t } = useTranslation();
  useBackLayer(onClose);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.pxk-sheet, .px-float') && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const [round, setRound] = useState(0);
  const [state, setState] = useState<State>({ kind: 'reading', step: 'check' });
  const [status, setStatus] = useState<Status>('all');
  const [video, setVideo] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    let live = true;
    setState({ kind: 'reading', step: 'check' });
    (async () => {
      try {
        if (DEMO_BUILD) {
          const r = await rpc('spy.shop', { pageKey: shop.pageKey });
          const ads = r.ads.map(demoLive).sort((x, y) => Number(y.active) - Number(x.active) || (y.startedAt ?? '').localeCompare(x.startedAt ?? ''));
          if (live) setState({ kind: 'done', ads, count: ads.length, at: Date.now(), demo: true });
          return;
        }
        const ext = await detectExtension();
        if (!live) return;
        if (!ext.installed) return setState({ kind: 'need', why: 'install' });
        if (olderThan(ext.version ?? '1', EXT_SHOP_VERSION)) return setState({ kind: 'need', why: 'update' });
        const got = await extensionShop(shop.pageKey, { country: market, signal: ctrl.signal, onProgress: (step) => live && setState({ kind: 'reading', step }) });
        if (!live) return;
        setState({ kind: 'reading', step: 'shape' });
        // each ad kept inside spy.shopLive's limits (shared: cleanRawAd), so one odd field never refuses the whole panel;
        // no pictures sent: the panel shows Facebook's own links
        const ads = got.ads
          .map((a) => cleanRawAd({ ...(a as unknown as Record<string, unknown>), media: null, pagePic: null }))
          .filter((a): a is SpyRawAdClean => a !== null)
          .slice(0, 120);
        const r = await rpc('spy.shopLive', { pageKey: shop.pageKey, ads });
        if (live) setState({ kind: 'done', ads: r.ads, count: got.count, at: Date.now(), demo: false });
      } catch (e) {
        if (live && !(e instanceof DOMException && e.name === 'AbortError')) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      live = false;
      ctrl.abort();
    };
  }, [shop.pageKey, market, round]);

  const ads = state.kind === 'done' ? state.ads : [];
  const byStatus = (s: Status) => ads.filter((a) => s === 'all' || (s === 'on' ? a.active : !a.active));
  const shown = useMemo(() => byStatus(status).filter((a) => !video || a.isVideo), [ads, status, video]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = ads.filter((a) => a.active).length;

  return (
    <>
      <div className="drawer-scrim" onClick={onClose} />
      <aside className="drawer spy-drawer spy-shoplive" role="dialog" aria-modal="true" aria-label={t('spy.live.title', { page: shop.pageName })}>
        <div className="drawer-head">
          <ShopMark name={shop.pageName} pageKey={shop.pageKey} />
          <div className="grow spy-sl-h">
            <b dir="auto">{shop.pageName}</b>
            <PageLikes pageKey={shop.pageKey} />
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
            <Icon name="x" />
          </button>
        </div>
        <div className="drawer-body">
          <div className="spy-sl-bar">
            {state.kind === 'reading' ? (
              <p className="spy-sl-st" role="status">
                <span className="spy-sl-spin" aria-hidden="true" /> {t(`spy.live.step.${state.step}`)}
              </p>
            ) : state.kind === 'done' ? (
              <p className="spy-sl-st ok" role="status">
                <i aria-hidden="true" />
                <b>{t(state.demo ? 'spy.live.demo' : 'spy.live.fromFb')}</b>
                <span>
                  {' · '}
                  {t('spy.live.count', { count: ads.length })} ({t('spy.shops.online', { count: on })} · {t('spy.comp.stopped', { count: ads.length - on })}) · {t('spy.live.at', { time: clock(new Date(state.at).toISOString()) })} · {t('spy.live.nothing')}
                </span>
              </p>
            ) : (
              <p className="spy-sl-st bad" role="status">
                <Icon name="alert" /> {state.kind === 'need' ? t(`spy.live.need.${state.why}`, { v: EXT_SHOP_VERSION }) : state.message}
              </p>
            )}
            <div className="spy-sl-acts">
              {state.kind === 'need' && (
                <a className="btn small" href={EXT_ZIP} download>
                  <Icon name="download" /> {t('spy.live.download')}
                </a>
              )}
              {state.kind !== 'reading' && state.kind !== 'need' && !DEMO_BUILD && (
                <button type="button" className="btn small" onClick={() => setRound((x) => x + 1)}>
                  <Icon name="refresh" /> {t('spy.live.again')}
                </button>
              )}
              {!DEMO_BUILD && (
                <a className="btn small ghost" href={pageLibraryUrl(shop.pageKey, market)} target="_blank" rel="noopener noreferrer">
                  <Icon name="external" /> {t('spy.shops.fb')}
                </a>
              )}
            </div>
          </div>

          {state.kind === 'done' && (
            <>
              {state.count !== null && state.count > ads.length && <p className="note">{t('spy.live.more', { shown: n(ads.length), total: n(state.count) })}</p>}
              {ads.length ? (
                <div className="spy-toolbar spy-shop-bar">
                  <div className="px-seg spy-dest" role="group" aria-label={t('spy.shops.status')}>
                    {STATUS.map((s) => (
                      <button key={s} type="button" className={status === s ? 'on' : ''} aria-pressed={status === s} onClick={() => setStatus(s)}>
                        {t(`spy.shops.st.${s}`)} <b className="ltr">{n(byStatus(s).length)}</b>
                      </button>
                    ))}
                  </div>
                  <div className="spy-fchips" role="group" aria-label={t('spy.res.filters')}>
                    <button type="button" className={`spy-fchip ${video ? 'on' : ''}`} aria-pressed={video} onClick={() => setVideo((x) => !x)}>
                      {t('spy.f.video')}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="note">{t('spy.live.none')}</p>
              )}
              <div className="spy-tiles spy-sl-tiles">
                {shown.map((a) => (
                  <LiveTile key={a.id} ad={a} page={shop.pageName} />
                ))}
              </div>
            </>
          )}
        </div>
      </aside>
    </>
  );
}

/** One of his ads: its picture (or its video, played here from Facebook's link), where AI Spy has it, its price and dates. */
function LiveTile({ ad, page }: { ad: SpyLiveAd; page: string }) {
  const { t } = useTranslation();
  const own = useOwnTags();
  const tagLabel = useTagLabel(own);
  const [play, setPlay] = useState(false);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [broken, setBroken] = useState(false);
  const line = firstLine(ad);

  // the video: Facebook's link as it is, or the demo's own film
  useEffect(() => {
    if (!play || !ad.video) return;
    if (!ad.video.startsWith('demo://')) {
      setSrc(ad.video);
      return;
    }
    let live = true;
    demoVideo(ad.video)
      .then((s) => live && (s ? setSrc(s) : setFailed(true)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [play, ad.video]);

  const where = ad.inSpy;
  const kind = !where ? null : where.tagBy !== 'person' ? 'todo' : where.tag === 'same' ? 'same' : where.tag === 'like' ? 'like' : where.tag === 'nohave' ? 'nohave' : 'own';
  const label = !where
    ? null
    : kind === 'same'
      ? t('spy.shops.lab.same', { product: where.product })
      : kind === 'like'
        ? t('spy.shops.lab.like', { product: where.product })
        : kind === 'nohave'
          ? t('spy.shops.lab.nohave')
          : kind === 'own'
            ? `${tagLabel(where.tag) ?? ''} · ${where.product}`
            : t('spy.shops.lab.todo', { product: where.product });
  const icon = { same: 'check', like: 'link', nohave: 'ban', own: 'tag', todo: 'sparkles' }[kind ?? 'todo'];

  return (
    <article className="spy-tile">
      <div className="spy-tile-media spy-sl-media">
        {play && src && !failed ? (
          <video className="spy-video" src={src} poster={ad.picture ?? undefined} controls autoPlay playsInline preload="auto" onError={() => setFailed(true)} />
        ) : (
          <span className="spy-cr">
            {ad.picture && !broken ? (
              <img src={ad.picture} alt={t('spy.cr.alt', { page })} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
            ) : (
              <span className="spy-mock" aria-hidden="true">
                {line && (
                  <span className="spy-mock-t" dir="auto" lang={arLang(line)}>
                    {line}
                  </span>
                )}
              </span>
            )}
            <span className="spy-cr-top">
              <span className="spy-st">
                <span className="spy-st-kind">{t(ad.isVideo ? 'spy.video' : 'spy.image')}</span>
                <span className={ad.active ? 'spy-st-on' : 'spy-st-off'}>
                  <i aria-hidden="true" />
                  {t(ad.active ? 'spy.st.on' : 'spy.st.off')}
                </span>
              </span>
            </span>
            <span className="spy-cr-bot">
              <span className="spy-pill ltr">{t('spy.copies', { count: ad.copies })}</span>
            </span>
            {failed ? (
              <span className="spy-sl-gone">{t('spy.live.gone')}</span>
            ) : (
              ad.video && (
                <button type="button" className="spy-vid-play" onClick={() => setPlay(true)} aria-label={t('spy.d.play')} title={t('spy.d.play')}>
                  {play ? (
                    <span className="spy-vid-wait" aria-hidden="true" />
                  ) : (
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M7 4l13 8-13 8z" />
                    </svg>
                  )}
                </button>
              )
            )}
          </span>
        )}
      </div>
      <div className="spy-tile-b">
        {label && (
          <p className={`spy-lab spy-lab-${kind}`}>
            <Icon name={icon} />
            <bdi>{label}</bdi>
          </p>
        )}
        <p className="spy-tc-price">
          {ad.oldPrice ? <s className="ltr">{da(ad.oldPrice)}</s> : null}
          <b className="ltr">{ad.price ? da(ad.price) : t('spy.tous.noPrice')}</b>
        </p>
        <p className="spy-tc-when">
          {ad.startedAt ? `${t('spy.tous.launched', { date: dateOnly(ad.startedAt) })} · ` : ''}
          <b>{t(ad.active ? 'spy.tous.daysOn' : 'spy.shops.ran', { count: ad.days })}</b>
        </p>
        {line && (
          <p className="spy-tile-line" dir="auto" lang={arLang(line)}>
            {line}
          </p>
        )}
        <LandLine ad={ad} />
        {!DEMO_BUILD && (
          <a className="btn small ghost spy-sl-fb" href={adUrl(ad.id)} target="_blank" rel="noopener noreferrer">
            <Icon name="external" /> {t('spy.live.onFb')}
          </a>
        )}
      </div>
    </article>
  );
}
