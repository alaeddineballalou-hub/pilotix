// AI Spy › one product › one competitor's tab (the owner's design 1, 30 Nov 2026): his ads for this product, never another
// product's — the new ones to sort first (the 4 buttons), then « Identiques », then « Similaires » (close products the
// shop does not sell), then the shop's own tags; « Garder » saves one. Every number comes from core (spy.*).
import type { SpyAd, SpyComp } from '@pilotix/core';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { da, dateOnly, n } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { store } from '../../lib/store';
import { Empty, ErrorBox, Icon, Loading } from '../../ui/kit';
import { Creative, firstLine, LandLine, useOwnTags, useTagLabel, type View } from './spyShared';
import { AdState, daysRun, destCounts, DestSeg, inDest, KeepButton, LiveButton, PageLikes, ShopPhoto, TousCard, useSorter, type Dest } from './SpyTous';

type Product = Out<'spy.products'>[number];
const DAY = 86_400_000;
const SORTS = ['score', 'days', 'copies', 'recent'] as const;
type Sort = (typeof SORTS)[number];
const BY: Record<Sort, (a: SpyAd, b: SpyAd) => number> = {
  score: (a, b) => b.score - a.score || b.days - a.days,
  days: (a, b) => b.days - a.days || b.score - a.score,
  copies: (a, b) => b.copies - a.copies || b.score - a.score,
  recent: (a, b) => a.days - b.days || Date.parse(b.firstSeen) - Date.parse(a.firstSeen),
};

export function CompPanel({ v, comp, products, dest, onDest, onOpen, onLeft }: { v: View; comp: SpyComp; products: Product[]; dest: Dest; onDest: (d: Dest) => void; onOpen: (a: SpyAd) => void; onLeft: () => void }) {
  const { t } = useTranslation();
  const own = useOwnTags();
  const tagLabel = useTagLabel(own);
  const productId = v.product.id;
  const [video, setVideo] = useState(false);
  const [kept, setKept] = useState(false);
  const [sort, setSort] = useState<Sort>(() => {
    const s = store.get('spy-sort');
    return (SORTS as readonly string[]).includes(s ?? '') ? (s as Sort) : 'score';
  });
  const remove = useAction('spy.compRemove', { success: t('spy.comp.removed', { page: comp.pageName }), onDone: onLeft });
  const leave = () => window.confirm(t('spy.comp.removeAsk', { page: comp.pageName })) && remove.mutate({ productId, pageKey: comp.pageKey });
  const { run, busy } = useSorter(productId);
  const [working, setWorking] = useState<string | null>(null);

  // his ads for this product (the shop's own never), then the filters
  const all = useMemo(() => v.ads.filter((a) => !a.own && a.pageKey === comp.pageKey), [v, comp]);
  const shown = useMemo(() => all.filter((a) => inDest(a, dest) && (!video || a.isVideo) && (!kept || !!a.keptAt)).sort(BY[sort]), [all, dest, video, kept, sort]);
  // new ones to sort (nobody sorted them: the AI's guess at most), Identiques, Similaires, the shop's own tags
  const todo = shown.filter((a) => a.tagBy !== 'person');
  const same = shown.filter((a) => a.tagBy === 'person' && a.tag === 'same');
  const like = shown.filter((a) => a.tagBy === 'person' && a.tag === 'like');
  const tags = [...new Set(shown.filter((a) => a.tagBy === 'person' && a.tag !== 'same' && a.tag !== 'like').map((a) => a.tag as string))];
  const online = all.filter((a) => a.active).length;

  return (
    <section className="card spy-comp" role="tabpanel" aria-labelledby="spy-comp-h">
      <div className="spy-comp-head">
        <ShopPhoto name={comp.pageName} pageKey={comp.pageKey} pic={comp.pic} />
        <div className="spy-comp-t">
          <h2 id="spy-comp-h">
            <bdi>{comp.pageName}</bdi>
            <PageLikes pageKey={comp.pageKey} likes={comp.likes} />
          </h2>
          <p className="note">
            {t('spy.comp.sub', { count: online })}
            {all.length > online ? ` · ${t('spy.comp.stopped', { count: all.length - online })}` : ''}
          </p>
          <p className="note">{t('spy.comp.since', { date: dateOnly(comp.since), how: t(`spy.comp.how.${comp.how}`) })}</p>
        </div>
        <div className="spy-comp-acts">
          <LiveButton name={comp.pageName} pageKey={comp.pageKey} />
          <button type="button" className="btn small ghost" disabled={remove.isPending} onClick={leave}>
            <Icon name="x" /> {t('spy.comp.remove')}
          </button>
        </div>
      </div>

      <div className="spy-toolbar">
        <DestSeg value={dest} onChange={onDest} counts={destCounts(all)} />
        <div className="spy-fchips" role="group" aria-label={t('spy.res.filters')}>
          <button type="button" className={`spy-fchip ${video ? 'on' : ''}`} aria-pressed={video} onClick={() => setVideo((x) => !x)}>
            {t('spy.f.video')}
          </button>
          <button type="button" className={`spy-fchip spy-fchip-tag ${kept ? 'on' : ''}`} aria-pressed={kept} onClick={() => setKept((x) => !x)}>
            <Icon name="bookmark" /> {t('spy.keep.filter')}
          </button>
        </div>
        <select
          className="spy-sort"
          aria-label={t('spy.res.sort')}
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as Sort);
            store.set('spy-sort', e.target.value);
          }}
        >
          {SORTS.map((s) => (
            <option key={s} value={s}>
              {t(`spy.sort.${s}`)}
            </option>
          ))}
        </select>
      </div>

      {!all.length ? (
        <Empty>{t('spy.comp.empty')}</Empty>
      ) : !shown.length ? (
        <Empty>
          <p>{t('spy.res.noneFiltered')}</p>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setVideo(false);
              setKept(false);
              onDest('all');
            }}
          >
            {t('spy.res.clear')}
          </button>
        </Empty>
      ) : (
        <>
          {todo.length > 0 && (
            <Group kind="todo" icon="sparkles" title={t('spy.grp.todo')} count={todo.length} note={t('spy.grp.todoNote')}>
              <div className="spy-tgrid">
                {todo.map((a) => (
                  <TousCard
                    key={a.gkey}
                    ad={a}
                    productId={productId}
                    products={products}
                    busy={busy && working === a.gkey}
                    locked={busy}
                    onSort={async (as, to) => {
                      setWorking(a.gkey);
                      await run([a], as, to);
                      setWorking(null);
                    }}
                    onOpen={() => onOpen(a)}
                  />
                ))}
              </div>
            </Group>
          )}
          {same.length > 0 && (
            <Group kind="same" icon="check" title={t('spy.grp.same', { product: v.product.name })} count={same.length}>
              <Tiles ads={same} productId={productId} onOpen={onOpen} />
            </Group>
          )}
          {like.length > 0 && (
            <Group kind="like" icon="link" title={t('spy.grp.like')} count={like.length}>
              <Tiles ads={like} productId={productId} onOpen={onOpen} />
            </Group>
          )}
          {tags.map((k) => {
            const list = shown.filter((a) => a.tagBy === 'person' && a.tag === k);
            return (
              <Group key={k} kind="own" icon="tag" title={tagLabel(k) ?? k} count={list.length}>
                <Tiles ads={list} productId={productId} onOpen={onOpen} />
              </Group>
            );
          })}
        </>
      )}
      <Removed productId={productId} pageKey={comp.pageKey} />
    </section>
  );
}

function Group({ kind, icon, title, count, note, children }: { kind: 'todo' | 'same' | 'like' | 'own'; icon: string; title: string; count: number; note?: string; children: ReactNode }) {
  return (
    <section className={`spy-grp spy-grp-${kind}`} aria-label={title}>
      <h3>
        <Icon name={icon} /> <bdi>{title}</bdi> <span className="ltr">{n(count)}</span>
      </h3>
      {note && <p className="note">{note}</p>}
      {children}
    </section>
  );
}

/** A sorted ad: its picture (opens it), its price, since when, where it sends, « Garder ». */
function Tiles({ ads, productId, onOpen }: { ads: SpyAd[]; productId: number; onOpen: (a: SpyAd) => void }) {
  const { t } = useTranslation();
  return (
    <div className="spy-tiles">
      {ads.map((a) => (
        <article key={a.gkey} className={`spy-tile ${a.keptAt ? 'kept' : ''}`}>
          <button type="button" className="spy-tile-media" onClick={() => onOpen(a)} aria-label={t('spy.tous.open', { page: a.pageName })}>
            <Creative ad={a} top={<AdState ad={a} fresh={false} kind />} />
          </button>
          <div className="spy-tile-b">
            <p className="spy-tc-price">
              {a.oldPrice ? <s className="ltr">{da(a.oldPrice)}</s> : null}
              <b className="ltr">{a.price ? da(a.price) : t('spy.tous.noPrice')}</b>
            </p>
            <p className="spy-tc-when">
              {a.startedAt ? t('spy.tous.launched', { date: dateOnly(a.startedAt) }) : t('spy.tous.seen', { date: dateOnly(a.firstSeen) })} ·{' '}
              <b>{t(a.active ? 'spy.tous.daysOn' : 'spy.tous.daysRan', { count: daysRun(a) })}</b>
            </p>
            {a.changed && Date.now() - Date.parse(a.changed.at) < 7 * DAY && (
              <p className="spy-tile-chg">
                <Icon name="pencil" /> {t('spy.st.changed')}
              </p>
            )}
            <LandLine ad={a} />
            <KeepButton ad={a} productId={productId} wide />
          </div>
        </article>
      ))}
    </div>
  );
}

/** This competitor's ads taken out (« Pas intéressé », or the AI's « pas le même »), to bring one back. */
function Removed({ productId, pageKey }: { productId: number; pageKey: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const q = useRpc('spy.hidden', { productId }, { enabled: open });
  const back = useAction('spy.hide', { success: t('spy.hid.restored') });
  const rows = q.data && open ? q.data.filter((a) => a.pageKey === pageKey) : [];
  return (
    <details className="spy-hidden" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t('spy.hid.title')}</summary>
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
                <span className="ltr">{a.price ? da(a.price) : '—'}</span> · <span dir="auto">{firstLine(a) || '—'}</span>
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
