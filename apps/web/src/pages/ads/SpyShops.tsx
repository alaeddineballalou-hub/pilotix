// AI Spy › « Par concurrent » (the owner's design 3, 30 Nov 2026): each competitor once, with all his ads seen in AI Spy,
// running and stopped, all products together. Each ad still belongs to one product and says how it is sorted there:
// « Identique à … », « Similaire à … », « On ne l'a pas », or not sorted yet (then the 4 buttons, for that product).
// Every number comes from core (spy.shops, spy.shop); nothing here invents data.
import type { SpyShop, SpyShopAd } from '@pilotix/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { da, dateOnly, n } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { pageLibraryUrl } from '../../lib/spyExtension';
import { store } from '../../lib/store';
import { Empty, ErrorBox, Icon, Loading } from '../../ui/kit';
import { arLang, Creative, firstLine, LandLine, useOwnTags, useTagLabel } from './spyShared';
import { useRememberLooks } from './spyLooks';
import { AdDrawer, AdState, aiPick, daysRun, destCounts, DestSeg, inDest, KeepButton, PageLikes, ShopMark, SortButtons, useSorter, type Dest } from './SpyTous';

type Product = Out<'spy.products'>[number];
type Status = 'all' | 'on' | 'off';
const STATUS: Status[] = ['all', 'on', 'off'];
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

export function ShopsView({ products, onGo }: { products: Product[]; onGo: (productId: number, pageKey: string) => void }) {
  const { t } = useTranslation();
  const q = useRpc('spy.shops', {});
  const shops = q.data ?? [];
  const [pick, setPick] = useState<string | null>(() => store.get('spy-shop'));
  const shop = shops.find((s) => s.pageKey === pick) ?? shops[0] ?? null;
  const choose = (k: string) => {
    setPick(k);
    store.set('spy-shop', k);
  };
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  if (!shops.length)
    return (
      <section className="card">
        <Empty>
          <p>{t('spy.shops.none')}</p>
          <small>{t('spy.shops.noneHelp')}</small>
        </Empty>
      </section>
    );
  return (
    <div className="spy-shops">
      <ShopList shops={shops} cur={shop?.pageKey ?? null} onPick={choose} />
      {shop && <ShopSheet key={shop.pageKey} shop={shop} products={products} onGo={onGo} />}
    </div>
  );
}

/** « Mes concurrents »: a list on a computer, a row to slide on a phone. */
function ShopList({ shops, cur, onPick }: { shops: SpyShop[]; cur: string | null; onPick: (k: string) => void }) {
  const { t } = useTranslation();
  const row = useRef<HTMLDivElement>(null);
  // the chosen one stays in view in the phone's row
  useEffect(() => {
    const r = row.current;
    const on = r?.querySelector<HTMLElement>('.on');
    if (r && on && r.scrollWidth > r.clientWidth) r.scrollLeft += on.getBoundingClientRect().left - r.getBoundingClientRect().left - (r.clientWidth - on.offsetWidth) / 2;
  }, [cur]);
  return (
    <aside className="card spy-shoplist" aria-labelledby="spy-shops-h">
      <h2 id="spy-shops-h">
        {t('spy.shops.title')} <span className="count ltr">{n(shops.length)}</span>
      </h2>
      <div ref={row} className="spy-shoplist-in" role="list">
        {shops.map((s) => (
          <button key={s.pageKey} type="button" role="listitem" className={`spy-shopbtn ${s.pageKey === cur ? 'on' : ''}`} aria-current={s.pageKey === cur} onClick={() => onPick(s.pageKey)}>
            <ShopMark name={s.pageName} pageKey={s.pageKey} pic={s.pic} />
            <span className="spy-shopbtn-t">
              <bdi>{s.pageName}</bdi>
              <small>{s.products.length ? s.products.map((p) => p.name).join(' · ') : t('spy.shops.noProduct')}</small>
              <small>
                {t('spy.shops.online', { count: s.online })} · {t('spy.comp.stopped', { count: s.stopped })}
              </small>
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}

function ShopSheet({ shop, products, onGo }: { shop: SpyShop; products: Product[]; onGo: (productId: number, pageKey: string) => void }) {
  const { t } = useTranslation();
  const q = useRpc('spy.shop', { pageKey: shop.pageKey });
  useRememberLooks(q.data?.pages);
  const ads = q.data && !q.isPlaceholderData ? q.data.ads : null;
  const [status, setStatus] = useState<Status>('all');
  const [dest, setDest] = useState<Dest>('all');
  const [text, setText] = useState('');
  const [open, setOpen] = useState<SpyShopAd | null>(null);
  const all = ads ?? [];
  const byStatus = (s: Status) => all.filter((a) => s === 'all' || (s === 'on' ? a.active : !a.active));
  const shown = useMemo(() => {
    const w = fold(text.trim());
    return byStatus(status).filter((a) => inDest(a, dest) && (!w || fold(`${a.title ?? ''} ${a.body} ${a.product}`).includes(w)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, status, dest, text]);
  // demo ads have invented page ids: no link out of Pilotix for them
  const fb = /^\d{5,}$/.test(shop.pageKey) && all.some((a) => a.source !== 'demo');
  return (
    <section className="card spy-shop" aria-labelledby="spy-shop-h">
      <div className="spy-comp-head">
        <ShopMark name={shop.pageName} pageKey={shop.pageKey} pic={shop.pic} />
        <div className="spy-comp-t">
          <h2 id="spy-shop-h">
            <bdi>{shop.pageName}</bdi>
            <PageLikes pageKey={shop.pageKey} likes={shop.likes} />
          </h2>
          <p className="note">
            {t('spy.shops.seen', { count: shop.online + shop.stopped })} : {t('spy.shops.online', { count: shop.online })} · {t('spy.comp.stopped', { count: shop.stopped })}
            {shop.oldest ? ` · ${t('spy.shops.oldest', { count: shop.oldest })}` : ''}
          </p>
          <div className="spy-shop-of">
            <span className="note">{shop.products.length ? t('spy.shops.compOf') : t('spy.shops.noProduct')}</span>
            {shop.products.map((p) => (
              <button key={p.id} type="button" className="spy-prodchip" title={t('spy.shops.goTab', { product: p.name })} onClick={() => onGo(p.id, shop.pageKey)}>
                {p.name}
              </button>
            ))}
          </div>
        </div>
        {fb && (
          <a className="btn small" href={pageLibraryUrl(shop.pageKey)} target="_blank" rel="noopener noreferrer">
            <Icon name="external" /> {t('spy.shops.fb')}
          </a>
        )}
      </div>

      <div className="spy-toolbar spy-shop-bar">
        <div className="px-seg spy-dest" role="group" aria-label={t('spy.shops.status')}>
          {STATUS.map((s) => (
            <button key={s} type="button" className={status === s ? 'on' : ''} aria-pressed={status === s} onClick={() => setStatus(s)}>
              {t(`spy.shops.st.${s}`)} <b className="ltr">{n(byStatus(s).length)}</b>
            </button>
          ))}
        </div>
        <DestSeg value={dest} onChange={setDest} counts={destCounts(byStatus(status))} />
      </div>
      <label className="spy-mv-q spy-shop-q">
        <Icon name="search" />
        <input type="search" dir="auto" value={text} placeholder={t('spy.shops.search')} aria-label={t('spy.shops.search')} onChange={(e) => setText(e.target.value)} />
      </label>

      {!ads ? (
        q.error ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : <Loading />
      ) : !all.length ? (
        <Empty>{t('spy.shops.noAds')}</Empty>
      ) : !shown.length ? (
        <Empty>
          <p>{t('spy.res.noneFiltered')}</p>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setStatus('all');
              setDest('all');
              setText('');
            }}
          >
            {t('spy.res.clear')}
          </button>
        </Empty>
      ) : (
        <div className="spy-tiles spy-shop-tiles">
          {shown.map((a) => (
            <ShopTile key={a.gkey} ad={a} products={products} onOpen={() => setOpen(a)} />
          ))}
        </div>
      )}
      {open && <ShopAdDrawer ad={open} products={products} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** One of his ads: where it belongs (product and sorting), its price, its dates, where it sends. */
function ShopTile({ ad, products, onOpen }: { ad: SpyShopAd; products: Product[]; onOpen: () => void }) {
  const { t } = useTranslation();
  const own = useOwnTags();
  const tagLabel = useTagLabel(own);
  const { run, busy } = useSorter(ad.productId);
  const sorted = ad.tagBy === 'person';
  const kind = !sorted ? 'todo' : ad.tag === 'same' ? 'same' : ad.tag === 'like' ? 'like' : ad.tag === 'nohave' ? 'nohave' : 'own';
  const label =
    kind === 'same'
      ? t('spy.shops.lab.same', { product: ad.product })
      : kind === 'like'
        ? t('spy.shops.lab.like', { product: ad.product })
        : kind === 'nohave'
          ? t('spy.shops.lab.nohave')
          : kind === 'own'
            ? `${tagLabel(ad.tag) ?? ''} · ${ad.product}`
            : t('spy.shops.lab.todo', { product: ad.product });
  const icon = { same: 'check', like: 'link', nohave: 'ban', own: 'tag', todo: 'sparkles' }[kind];
  const line = firstLine(ad);
  return (
    <article className={`spy-tile ${ad.keptAt ? 'kept' : ''}`} aria-busy={busy}>
      <button type="button" className="spy-tile-media" onClick={onOpen} aria-label={t('spy.tous.open', { page: ad.pageName })}>
        <Creative ad={ad} top={<AdState ad={ad} fresh={false} kind />} />
      </button>
      <div className="spy-tile-b">
        <p className={`spy-lab spy-lab-${kind}`}>
          <Icon name={icon} />
          <bdi>{label}</bdi>
        </p>
        <p className="spy-tc-price">
          {ad.oldPrice ? <s className="ltr">{da(ad.oldPrice)}</s> : null}
          <b className="ltr">{ad.price ? da(ad.price) : t('spy.tous.noPrice')}</b>
        </p>
        <p className="spy-tc-when">
          {ad.active ? (
            <>
              {ad.startedAt ? t('spy.tous.launched', { date: dateOnly(ad.startedAt) }) : t('spy.tous.seen', { date: dateOnly(ad.firstSeen) })} ·{' '}
              <b>{t('spy.tous.daysOn', { count: daysRun(ad) })}</b>
            </>
          ) : (
            <>
              {dateOnly(ad.startedAt ?? ad.firstSeen)} → {dateOnly(ad.lastSeen)} · <b>{t('spy.shops.ran', { count: daysRun(ad) })}</b>
            </>
          )}
        </p>
        {!line ? null : (
          <p className="spy-tile-line" dir="auto" lang={arLang(line)}>
            {line}
          </p>
        )}
        <LandLine ad={ad} />
        {!sorted ? (
          <SortButtons ad={ad} ai={aiPick(ad)} productId={ad.productId} products={products} disabled={busy} onSort={(as, to) => void run([ad], as, to)} />
        ) : (
          <KeepButton ad={ad} productId={ad.productId} wide />
        )}
      </div>
    </article>
  );
}

/** An ad opened over the page: its own product's view (the detail needs it), then the drawer. */
function ShopAdDrawer({ ad, products, onClose }: { ad: SpyShopAd; products: Product[]; onClose: () => void }) {
  const v = useRpc('spy.view', { productId: ad.productId });
  useRememberLooks(v.data?.pages);
  const view = v.data && v.data.product.id === ad.productId ? v.data : null;
  if (!view) return null;
  return <AdDrawer ad={ad} v={view} products={products} onClose={onClose} />;
}
