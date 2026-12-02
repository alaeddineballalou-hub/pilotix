// AI Spy, one product at a time (the owner, 30 Nov 2026: « what I save I save per product, do not mix products with each
// other, even shops »): the product's competitors as tabs, « Tous » (the ads of the shops that are not its competitors
// yet, to sort with 4 buttons: Identique, Similaire, Autre produit, Pas intéressé), the niches of the shop's products,
// and an ad opened in a drawer. Every number comes from core (spy.*); nothing here invents data.
import type { SpyAd, SpyComp, SpySort } from '@pilotix/core';
import { ADS_LIMITS, SPY_NICHE_OTHER, SPY_NICHES } from '@pilotix/shared';
import { useEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { useBackLayer } from '../../lib/backLayer';
import { da, dateOnly, n, nShort, when } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { Empty, ErrorBox, Icon, Loading } from '../../ui/kit';
import { Float } from '../../ui/Float';
import { Sheet } from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { SpyDetail } from './SpyDetail';
import { fbPagePhoto, isFbPage, openShopLive, usePageLook, useRememberLooks } from './spyLooks';
import { Creative, LandLine, type View } from './spyShared';

type Product = Out<'spy.products'>[number];
const DAY = 86_400_000;

/** Days online: until today, or until it stopped (the last time it was seen). */
export const daysRun = (a: Pick<SpyAd, 'active' | 'days' | 'lastSeen' | 'startedAt' | 'firstSeen'>) =>
  a.active ? a.days : Math.max(0, Math.round((Date.parse(a.lastSeen) - Date.parse(a.startedAt ?? a.firstSeen)) / DAY));

// ---------------------------------------------------------------- destination (where the ad sends the customer)
export type Dest = 'all' | 'chat' | 'site';
const DESTS: Dest[] = ['all', 'chat', 'site'];
/** « Message » (Messenger, WhatsApp, Instagram) or « Site web »; a Facebook page or no link: only in « Tout ». */
export const destOf = (a: Pick<SpyAd, 'linkType'>): Dest | null =>
  a.linkType === 'site' ? 'site' : a.linkType === 'messenger' || a.linkType === 'whatsapp' || a.linkType === 'instagram' ? 'chat' : null;
export const inDest = (a: Pick<SpyAd, 'linkType'>, d: Dest) => d === 'all' || destOf(a) === d;
export const destCounts = (ads: Pick<SpyAd, 'linkType'>[]): Record<Dest, number> => ({
  all: ads.length,
  chat: ads.filter((a) => destOf(a) === 'chat').length,
  site: ads.filter((a) => destOf(a) === 'site').length,
});

export function DestSeg({ value, onChange, counts }: { value: Dest; onChange: (d: Dest) => void; counts: Record<Dest, number> }) {
  const { t } = useTranslation();
  return (
    <div className="px-seg spy-dest" role="group" aria-label={t('spy.dest.label')}>
      {DESTS.map((d) => (
        <button key={d} type="button" className={value === d ? 'on' : ''} aria-pressed={value === d} onClick={() => onChange(d)}>
          {t(`spy.dest.${d}`)} <b className="ltr">{n(counts[d])}</b>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- niches
/** The niches Pilotix gives from a product's name (shared: SPY_NICHES), shown in the page's language; a niche the shop
 *  wrote itself stays as written. */
const AUTO: readonly string[] = SPY_NICHES;
export function useNicheLabel() {
  const { t } = useTranslation();
  return (x: string) => (AUTO.includes(x) ? t(`spy.niche.n${AUTO.indexOf(x)}`) : x);
}
/** The shop's niches, « Autres » last. */
export function nichesOf(products: Pick<Product, 'niche'>[]): string[] {
  return [...new Set(products.map((p) => p.niche))].sort((a, b) => (a === SPY_NICHE_OTHER ? 1 : b === SPY_NICHE_OTHER ? -1 : a.localeCompare(b, 'fr')));
}

/** A product's niche as the shop chooses it, or Pilotix's again (« Automatique »). */
export function NicheEdit({ product, niches, disabled }: { product: Product; niches: string[]; disabled?: boolean }) {
  const { t } = useTranslation();
  const label = useNicheLabel();
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState('');
  const save = useAction('spy.niche', { success: t('spy.niche.saved'), onDone: () => setOpen(false) });
  const go = (niche: string | null) => save.mutate({ productId: product.id, niche });
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="spy-lab-btn"
        disabled={disabled}
        aria-label={t('spy.niche.edit', { name: product.name })}
        title={t('spy.niche.edit', { name: product.name })}
        onClick={() => {
          setVal(product.niche);
          setOpen((o) => !o);
        }}
      >
        <Icon name="pencil" />
      </button>
      {open && (
        <Float anchor={btn} onClose={() => setOpen(false)} className="spy-pop" minWidth={290}>
          <form
            className="spy-nform"
            onSubmit={(e) => {
              e.preventDefault();
              const v = val.trim().slice(0, ADS_LIMITS.spyNicheMax);
              if (v) go(v);
            }}
          >
            <b>{t('spy.niche.of', { name: product.name })}</b>
            <input type="text" value={val} maxLength={ADS_LIMITS.spyNicheMax} list="spy-niches" autoFocus aria-label={t('spy.niche.label')} onChange={(e) => setVal(e.target.value)} />
            <datalist id="spy-niches">
              {niches.map((x) => (
                <option key={x} value={x}>
                  {label(x)}
                </option>
              ))}
            </datalist>
            <small className="muted">{product.nicheSet ? t('spy.niche.yours') : t('spy.niche.auto')}</small>
            <div className="spy-nform-a">
              <button type="submit" className="btn small primary" disabled={save.isPending || !val.trim()}>
                <Icon name="check" /> {t('spy.niche.save')}
              </button>
              {product.nicheSet && (
                <button type="button" className="btn small ghost" disabled={save.isPending} onClick={() => go(null)}>
                  <Icon name="sparkles" /> {t('spy.niche.reset')}
                </button>
              )}
            </div>
          </form>
        </Float>
      )}
    </>
  );
}

// ---------------------------------------------------------------- the competitors' tabs
const hueOf = (s: string) => {
  let h = 7;
  for (const ch of s) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  return h;
};
/**
 * A shop's round mark: the profile photo of its Facebook page (Pilotix's copy, else Facebook's own link while Pilotix has
 * none: spyLooks), else its initials on its own colour (the owner, 1 Dec 2026). `pic`: the photo a competitor or a shop
 * already carries.
 */
export function ShopMark({ name, pageKey, pic }: { name: string; pageKey: string; pic?: string | null }) {
  const look = usePageLook(pageKey);
  const src = pic ?? look?.pic ?? fbPagePhoto(pageKey);
  // a photo that does not load (Facebook's link refused, say): the initials, until another photo comes
  const [broken, setBroken] = useState<string | null>(null);
  const photo = src && src !== broken ? src : null;
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  const ini = (words.length > 1 ? (Array.from(words[0])[0] ?? '') + (Array.from(words[1])[0] ?? '') : Array.from(words[0] ?? '?').slice(0, 2).join('')).toUpperCase();
  return (
    <span className={`spy-mark ${photo ? 'pic' : ''}`} aria-hidden="true" style={{ ['--h' as string]: hueOf(name) }}>
      {photo ? <img src={photo} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(photo)} /> : ini || '?'}
    </span>
  );
}

/**
 * A competitor's photo that can be pressed (the owner, 1 Dec 2026: « when I press a profile it shows me all his ads »):
 * « Toutes ses pubs », read now on his Facebook page (SpyLive). A page known by its name only: just its mark.
 * `before`: what to close first (an ad's drawer).
 */
export function ShopPhoto({ name, pageKey, pic, before }: { name: string; pageKey: string; pic?: string | null; before?: () => void }) {
  const { t } = useTranslation();
  if (!isFbPage(pageKey)) return <ShopMark name={name} pageKey={pageKey} pic={pic} />;
  const label = t('spy.live.open', { page: name });
  return (
    <button
      type="button"
      className="spy-pp"
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        before?.();
        openShopLive({ pageKey, pageName: name });
      }}
    >
      <ShopMark name={name} pageKey={pageKey} pic={pic} />
    </button>
  );
}

/** « Toutes ses pubs »: the button next to a competitor's name (the same as pressing his photo). */
export function LiveButton({ name, pageKey }: { name: string; pageKey: string }) {
  const { t } = useTranslation();
  if (!isFbPage(pageKey)) return null;
  return (
    <button type="button" className="btn small spy-sl-btn" onClick={() => openShopLive({ pageKey, pageName: name })}>
      <Icon name="play" /> {t('spy.live.btn')}
    </button>
  );
}

/** A page's likes next to its name (« 12,3 k J'aime »), when the library showed them (the owner, 1 Dec 2026). */
export function PageLikes({ pageKey, likes }: { pageKey: string; likes?: number | null }) {
  const { t } = useTranslation();
  const look = usePageLook(pageKey);
  const v = likes ?? look?.likes ?? null;
  if (!v) return null;
  return (
    <span className="spy-likes" title={t('spy.comp.likesTitle')}>
      <Icon name="thumbsup" />
      <bdi>{t('spy.comp.likes', { n: nShort(v) })}</bdi>
    </span>
  );
}

export function CompTabs({ productId, comps, tous, tab, onTab }: { productId: number; comps: SpyComp[]; tous: number; tab: string; onTab: (k: string) => void }) {
  const { t } = useTranslation();
  // the tab on screen stays in view when the row is wider than a phone
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = bar.current;
    const on = row?.querySelector<HTMLElement>('.bjm-p.on');
    if (row && on && row.scrollWidth > row.clientWidth) row.scrollLeft += on.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - on.offsetWidth) / 2;
  }, [tab, comps.length, productId]);
  return (
    <div ref={bar} className="bjm-bar flow spy-tabs" role="tablist" aria-label={t('spy.tabs.label')}>
      {comps.map((c) => (
        <button
          key={c.pageKey}
          type="button"
          role="tab"
          aria-selected={tab === c.pageKey}
          className={`bjm-p ${tab === c.pageKey ? 'on' : ''}`}
          title={t(`spy.comp.how.${c.how}`)}
          onClick={() => onTab(c.pageKey)}
        >
          <ShopMark name={c.pageName} pageKey={c.pageKey} pic={c.pic} />
          <bdi className="spy-tab-n">{c.pageName}</bdi>
          <span className="bjm-n ltr">{n(c.ads)}</span>
          {c.fresh > 0 && <i className="spy-fresh" title={t('spy.comp.fresh', { count: c.fresh })} />}
        </button>
      ))}
      <button type="button" role="tab" aria-selected={tab === 'tous'} className={`bjm-p spy-tab-tous ${tab === 'tous' ? 'on' : ''}`} onClick={() => onTab('tous')}>
        <Icon name="search" /> {t('spy.tabs.tous')} <span className="bjm-n ltr">{n(tous)}</span>
      </button>
      <AddComp productId={productId} onAdded={onTab} />
    </div>
  );
}

/** « + Ajouter »: a shop seen in « Tous » becomes a competitor of this product. */
function AddComp({ productId, onAdded }: { productId: number; onAdded: (k: string) => void }) {
  const { t } = useTranslation();
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const q = useRpc('spy.tous', { productId }, { enabled: open });
  useRememberLooks(q.data?.pages);
  const follow = useAction('spy.follow');
  const shops = useMemo(() => {
    const m = new Map<string, { pageKey: string; pageName: string; ads: number }>();
    for (const a of q.data?.ads ?? []) {
      const s = m.get(a.pageKey) ?? { pageKey: a.pageKey, pageName: a.pageName, ads: 0 };
      s.ads++;
      m.set(a.pageKey, s);
    }
    return [...m.values()].sort((a, b) => b.ads - a.ads || a.pageName.localeCompare(b.pageName));
  }, [q.data]);
  const add = (s: { pageKey: string; pageName: string }) =>
    follow.mutate(
      { pageKey: s.pageKey, pageName: s.pageName, productId, on: true },
      {
        onSuccess: () => {
          toast(t('spy.comp.added', { page: s.pageName }), 'ok');
          setOpen(false);
          onAdded(s.pageKey);
        },
      },
    );
  return (
    <>
      <button ref={btn} type="button" className="bjm-p spy-tab-add" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="plus" /> {t('spy.tabs.add')}
      </button>
      {open && (
        <Float anchor={btn} onClose={() => setOpen(false)} className="spy-pop" minWidth={300} maxHeight={380}>
          <div className="spy-add">
            <b>{t('spy.comp.addTitle')}</b>
            <small className="muted">{t('spy.comp.addHelp')}</small>
            {q.isLoading ? (
              <Loading />
            ) : q.error ? (
              <ErrorBox error={q.error} onRetry={() => q.refetch()} />
            ) : !shops.length ? (
              <p className="muted">{t('spy.comp.addNone')}</p>
            ) : (
              <ul>
                {shops.map((s) => (
                  <li key={s.pageKey}>
                    <button type="button" disabled={follow.isPending} onClick={() => add(s)}>
                      <ShopMark name={s.pageName} pageKey={s.pageKey} />
                      <bdi>{s.pageName}</bdi>
                      <small>{t('spy.comp.ads', { count: s.ads })}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Float>
      )}
    </>
  );
}

// ---------------------------------------------------------------- « Tous »
type Pick4 = 'same' | 'like' | 'move' | 'no';
/** The AI's advice on an ad nobody sorted yet (« IA » on one of the 4 buttons). */
export function aiPick(a: SpyAd): Pick4 | null {
  if (a.tagBy !== 'ai' && a.tag !== null) return null;
  if (a.ai?.other) return 'move';
  return a.tag === 'same' ? 'same' : a.tag === 'like' ? 'like' : a.tag === 'other' ? 'no' : null;
}

/** Sorts ads with the 4 buttons; says what happened. */
export function useSorter(productId: number, onDone?: () => void) {
  const { t } = useTranslation();
  const sort = useAction('spy.sort');
  const run = async (ads: SpyAd[], as: SpySort, to?: Product) => {
    const gkeys = ads.map((a) => a.gkey);
    const page = ads[0]?.pageName ?? '';
    try {
      for (let i = 0; i < gkeys.length; i += 200) await sort.mutateAsync({ productId, gkeys: gkeys.slice(i, i + 200), as, toProductId: to?.id ?? null });
    } catch {
      return; // the error is shown by useAction
    }
    const msg =
      as === 'same' || as === 'like'
        ? t(`spy.sorted.${as}`, { page })
        : as === 'move'
          ? t('spy.sorted.move', { page, product: to?.name ?? '' })
          : as === 'nohave'
            ? t('spy.sorted.nohave', { page })
            : t('spy.sorted.no', { count: ads.length });
    toast(msg, 'ok', 5000);
    onDone?.();
  };
  return { run, busy: sort.isPending };
}

export function TousPanel({ productId, products, dest, onDest, onOpen }: { productId: number; products: Product[]; dest: Dest; onDest: (d: Dest) => void; onOpen: (a: SpyAd) => void }) {
  const { t } = useTranslation();
  const q = useRpc('spy.tous', { productId });
  useRememberLooks(q.data?.pages);
  const ads = q.data && !q.isPlaceholderData ? q.data.ads : null;
  const all = ads ?? [];
  const shown = all.filter((a) => inDest(a, dest));
  const { run, busy } = useSorter(productId);
  const [working, setWorking] = useState<string | null>(null);
  const sortOne = async (a: SpyAd, as: SpySort, to?: Product) => {
    setWorking(a.gkey);
    await run([a], as, to);
    setWorking(null);
  };
  const removeAll = () => window.confirm(t('spy.tous.allAsk', { count: shown.length })) && void run(shown, 'no');
  return (
    <section className="card spy-tous" role="tabpanel" aria-labelledby="spy-tous-h">
      <div className="card-head">
        <h2 id="spy-tous-h">
          <Icon name="search" /> {t('spy.tous.title')} <span className="count ltr">{n(shown.length)}</span>
        </h2>
        <DestSeg value={dest} onChange={onDest} counts={destCounts(all)} />
      </div>
      <p className="note">{t('spy.tous.note')}</p>
      <ul className="spy-legend4" aria-label={t('spy.tous.legend')}>
        {(['same', 'like', 'move', 'no'] as const).map((k) => (
          <li key={k} className={`spy-l4-${k}`}>
            <b>{t(`spy.btn.${k}`)}</b> {t(`spy.tous.l.${k}`)}
          </li>
        ))}
      </ul>
      {!ads ? (
        q.error ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : <Loading />
      ) : !all.length ? (
        <Empty>
          <p>{t('spy.tous.empty')}</p>
          <small>{t('spy.tous.emptyHelp')}</small>
        </Empty>
      ) : !shown.length ? (
        <Empty>
          <p>{t('spy.tous.noneDest')}</p>
          <button type="button" className="btn small" onClick={() => onDest('all')}>
            {t('spy.tous.seeAll')}
          </button>
        </Empty>
      ) : (
        <div className="spy-tgrid">
          {shown.map((a) => (
            <TousCard key={a.gkey} ad={a} productId={productId} products={products} busy={busy && working === a.gkey} locked={busy} onSort={(as, to) => sortOne(a, as, to)} onOpen={() => onOpen(a)} />
          ))}
        </div>
      )}
      {shown.length > 1 && (
        <div className="spy-tous-foot">
          <button type="button" className="btn small ghost danger" disabled={busy} onClick={removeAll}>
            <Icon name="x" /> {t('spy.tous.removeAll', { count: shown.length })}
          </button>
          <small className="muted">{t('spy.tous.removeAllHelp')}</small>
        </div>
      )}
      <Removed productId={productId} />
    </section>
  );
}

/** What was changed in an ad since the search before (« Modifiée »). */
function ChangeLine({ c }: { c: NonNullable<SpyAd['changed']> }) {
  const { t } = useTranslation();
  const parts = [c.price ? t('spy.chg.price', { from: n(c.price.from), to: da(c.price.to) }) : null, c.text ? t('spy.chg.text') : null, c.link ? t('spy.chg.link') : null].filter(Boolean);
  return (
    <p className="spy-tc-chg">
      <Icon name="pencil" />
      <span>
        <b>{t('spy.chg.at', { when: when(c.at) })}</b> {parts.join(' · ')}
      </span>
    </p>
  );
}

export function TousCard({ ad, productId, products, busy, locked, onSort, onOpen }: { ad: SpyAd; productId: number; products: Product[]; busy: boolean; locked: boolean; onSort: (as: SpySort, to?: Product) => void; onOpen: () => void }) {
  const { t } = useTranslation();
  const ai = aiPick(ad);
  const fresh = !ad.changed && Date.now() - Date.parse(ad.firstSeen) < 7 * DAY;
  return (
    <article className={`spy-tc ${ad.changed ? 'chg' : ''}`} aria-busy={busy}>
      <button type="button" className="spy-tc-media" onClick={onOpen} aria-label={t('spy.tous.open', { page: ad.pageName })}>
        <Creative ad={ad} top={<AdState ad={ad} fresh={fresh} />} />
      </button>
      <div className="spy-tc-b">
        <div className="spy-tc-shop">
          <ShopPhoto name={ad.pageName} pageKey={ad.pageKey} />
          <bdi>{ad.pageName}</bdi>
        </div>
        <p className="spy-tc-price">
          {ad.oldPrice ? <s className="ltr">{da(ad.oldPrice)}</s> : null}
          <b className="ltr">{ad.price ? da(ad.price) : t('spy.tous.noPrice')}</b>
        </p>
        <p className="spy-tc-when">
          {ad.startedAt ? t('spy.tous.launched', { date: dateOnly(ad.startedAt) }) : t('spy.tous.seen', { date: dateOnly(ad.firstSeen) })} · <b>{t(ad.active ? 'spy.tous.daysOn' : 'spy.tous.daysRan', { count: daysRun(ad) })}</b>
        </p>
        {ad.changed && <ChangeLine c={ad.changed} />}
        <LandLine ad={ad} />
        <SortButtons ad={ad} ai={ai} productId={productId} products={products} disabled={locked} onSort={onSort} />
      </div>
    </article>
  );
}

/** « Nouvelle » or « Modifiée » (or the kind: image, video), and « En ligne » or « Arrêtée », on the ad's picture. */
export function AdState({ ad, fresh, kind }: { ad: SpyAd; fresh: boolean; kind?: boolean }) {
  const { t } = useTranslation();
  return (
    <span className="spy-st">
      {ad.changed ? (
        <span className="spy-st-chg">{t('spy.st.changed')}</span>
      ) : fresh ? (
        <span className="spy-st-new">{t('spy.st.new')}</span>
      ) : kind ? (
        <span className="spy-st-kind">{t(ad.isVideo ? 'spy.video' : 'spy.image')}</span>
      ) : null}
      <span className={ad.active ? 'spy-st-on' : 'spy-st-off'}>
        <i aria-hidden="true" />
        {t(ad.active ? 'spy.st.on' : 'spy.st.off')}
      </span>
    </span>
  );
}

const BTN_ICON: Record<Pick4, string> = { same: 'check', like: 'link', move: 'swap', no: 'x' };

/** The 4 buttons, the AI's advice marked « IA ». */
export function SortButtons({ ad, ai, productId, products, disabled, onSort }: { ad: SpyAd; ai: Pick4 | null; productId: number; products: Product[]; disabled: boolean; onSort: (as: SpySort, to?: Product) => void }) {
  const { t } = useTranslation();
  const moveBtn = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  const btn = (k: Pick4, onClick: () => void, ref?: Ref<HTMLButtonElement>) => (
    <button
      ref={ref}
      type="button"
      className={`spy-sb spy-sb-${k} ${ai === k ? 'ai' : ''}`}
      disabled={disabled}
      aria-expanded={k === 'move' ? picking : undefined}
      title={ai === k ? t('spy.btn.aiSays') : undefined}
      onClick={onClick}
    >
      <Icon name={BTN_ICON[k]} />
      <span>{t(`spy.btn.${k}`)}</span>
      {ai === k && <i className="spy-ia">{t('spy.btn.ia')}</i>}
    </button>
  );
  return (
    <div className="spy-sbs" role="group" aria-label={t('spy.tous.sortLabel', { page: ad.pageName })}>
      {btn('same', () => onSort('same'))}
      {btn('like', () => onSort('like'))}
      {btn('move', () => setPicking((p) => !p), moveBtn)}
      {btn('no', () => onSort('no'))}
      {picking && (
        <MovePicker
          anchor={moveBtn}
          products={products}
          current={productId}
          suggested={ad.ai?.other ?? null}
          onClose={() => setPicking(false)}
          onPick={(p) => {
            setPicking(false);
            onSort('move', p);
          }}
          onNoHave={() => {
            setPicking(false);
            onSort('nohave');
          }}
        />
      )}
    </div>
  );
}

const phone = () => window.matchMedia('(max-width: 640px)').matches;
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** « Autre produit »: one of the shop's products (by niche, or searched), or « On ne l'a pas ». A sheet on a phone. */
function MovePicker({ anchor, products, current, suggested, onClose, onPick, onNoHave }: { anchor: RefObject<HTMLElement>; products: Product[]; current: number; suggested: number | null; onClose: () => void; onPick: (p: Product) => void; onNoHave: () => void }) {
  const { t } = useTranslation();
  const [small] = useState(phone);
  const body = <MoveList products={products} current={current} suggested={suggested} onPick={onPick} onNoHave={onNoHave} />;
  return small ? (
    <Sheet title={t('spy.mv.title')} sub={t('spy.mv.sub')} onClose={onClose} className="spy-mv-sheet">
      {body}
    </Sheet>
  ) : (
    <Float anchor={anchor} onClose={onClose} className="spy-pop" minWidth={320} maxHeight={460}>
      <div className="spy-mv-h">
        <b>{t('spy.mv.title')}</b>
        <small className="muted">{t('spy.mv.sub')}</small>
      </div>
      {body}
    </Float>
  );
}

function MoveList({ products, current, suggested, onPick, onNoHave }: { products: Product[]; current: number; suggested: number | null; onPick: (p: Product) => void; onNoHave: () => void }) {
  const { t } = useTranslation();
  const label = useNicheLabel();
  const niches = useMemo(() => nichesOf(products), [products]);
  const start = products.find((p) => p.id === suggested)?.niche ?? products.find((p) => p.id === current)?.niche ?? niches[0] ?? '';
  const [niche, setNiche] = useState(start);
  const [q, setQ] = useState('');
  // the chosen niche in view (the AI's product's niche can be far in the row)
  const chips = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = chips.current?.querySelector<HTMLElement>('button.on');
    const row = chips.current;
    if (on && row) row.scrollLeft += on.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - on.offsetWidth) / 2;
  }, [niche]);
  const list = q.trim() ? products.filter((p) => fold(p.name).includes(fold(q.trim()))) : products.filter((p) => p.niche === niche);
  return (
    <div className="spy-mv">
      <label className="spy-mv-q">
        <Icon name="search" />
        <input type="search" value={q} placeholder={t('spy.mv.search')} aria-label={t('spy.mv.search')} onChange={(e) => setQ(e.target.value)} />
      </label>
      {!q.trim() && (
        <div ref={chips} className="spy-mv-niches" role="group" aria-label={t('spy.niche.label')}>
          {niches.map((x) => (
            <button key={x} type="button" className={x === niche ? 'on' : ''} aria-pressed={x === niche} onClick={() => setNiche(x)}>
              {label(x)}
            </button>
          ))}
        </div>
      )}
      <ul className="spy-mv-list">
        {list.map((p) => (
          <li key={p.id}>
            <button type="button" className={p.id === suggested ? 'sugg' : ''} disabled={p.id === current} onClick={() => onPick(p)}>
              <span>
                <bdi>{p.name}</bdi>
                {p.id === current && <small>{t('spy.mv.this')}</small>}
              </span>
              {p.id === suggested && <i className="spy-ia">{t('spy.btn.ia')}</i>}
            </button>
          </li>
        ))}
        {!list.length && <li className="muted spy-mv-none">{t('spy.mv.none')}</li>}
      </ul>
      <button type="button" className="spy-mv-nohave" onClick={onNoHave}>
        <Icon name="ban" />
        <span>
          <b>{t('spy.mv.nohave')}</b>
          <small>{t('spy.mv.nohaveSub')}</small>
        </span>
      </button>
    </div>
  );
}

/** The ads taken out with « Pas intéressé » (one can come back by mistake). */
function Removed({ productId }: { productId: number }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const q = useRpc('spy.hidden', { productId }, { enabled: open });
  const back = useAction('spy.hide', { success: t('spy.hid.restored') });
  const rows = open && q.data ? q.data.filter((a) => a.tagBy === 'person') : [];
  return (
    <details className="spy-hidden" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t('spy.tous.removed')}</summary>
      {!open ? null : q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !rows.length ? (
        <p className="note">{t('spy.hid.none')}</p>
      ) : (
        <ul>
          {rows.map((a) => (
            <li key={a.gkey}>
              <span>
                <b dir="auto">{a.pageName}</b> · <span className="ltr">{a.price ? da(a.price) : '—'}</span>
              </span>
              <button type="button" className="btn small" disabled={back.isPending} onClick={() => back.mutate({ productId, gkey: a.gkey, hidden: false })}>
                <Icon name="undo" /> {t('spy.hid.restore')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

// ---------------------------------------------------------------- « Garder »
/** Saves an ad for this product (or not any more): « Garder » / « Gardée ». */
export function KeepButton({ ad, productId, wide }: { ad: SpyAd; productId: number; wide?: boolean }) {
  const { t } = useTranslation();
  // the drawer's copy of the ad does not refresh: its state follows the click
  const [on, setOn] = useState(!!ad.keptAt);
  useEffect(() => setOn(!!ad.keptAt), [ad.keptAt]);
  const keep = useAction('spy.keep', { onDone: (r) => (setOn(!!r.keptAt), toast(t(r.keptAt ? 'spy.keep.saved' : 'spy.keep.removed'), 'ok')) });
  return (
    <button
      type="button"
      className={`btn small spy-keep ${on ? 'on' : ''} ${wide ? 'wide' : ''}`}
      aria-pressed={on}
      disabled={keep.isPending}
      title={t(on ? 'spy.keep.offTip' : 'spy.keep.onTip')}
      onClick={() => keep.mutate({ productId, gkey: ad.gkey, on: !on })}
    >
      <Icon name="bookmark" /> {t(on ? 'spy.keep.on' : 'spy.keep.off')}
    </button>
  );
}

// ---------------------------------------------------------------- an ad in a drawer (« Tous », a competitor's, your own)
export function AdDrawer({ ad, v, products, onClose }: { ad: SpyAd; v: View; products: Product[]; onClose: () => void }) {
  const { t } = useTranslation();
  useBackLayer(onClose);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.pxk-sheet, .px-float') && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const { run, busy } = useSorter(v.product.id, onClose);
  // an ad nobody sorted (« Tous », a competitor's new one): the 4 buttons on top; a sorted one or the shop's own: the detail
  const toSort = !ad.own && ad.tagBy !== 'person';
  return (
    <>
      <div className="drawer-scrim" onClick={onClose} />
      <aside className="drawer spy-drawer" role="dialog" aria-modal="true" aria-label={ad.pageName}>
        <div className="drawer-head">
          <ShopPhoto name={ad.pageName} pageKey={ad.pageKey} before={onClose} />
          <b className="grow" dir="auto">
            {ad.pageName}
          </b>
          {!ad.own && <KeepButton ad={ad} productId={v.product.id} />}
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
            <Icon name="x" />
          </button>
        </div>
        <div className="drawer-body">
          {toSort && (
            <div className="spy-drawer-sort">
              <span className="spy-sub-h">{t('spy.tous.sortThis')}</span>
              <SortButtons ad={ad} ai={aiPick(ad)} productId={v.product.id} products={products} disabled={busy} onSort={(as, to) => void run([ad], as, to)} />
            </div>
          )}
          <SpyDetail ad={ad} v={v} autoPlay noTags={toSort} />
        </div>
      </aside>
    </>
  );
}
