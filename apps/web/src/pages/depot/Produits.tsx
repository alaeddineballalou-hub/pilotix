// Produits & stock, in tabs: Stock · Inventaire · Produits (prices, margin and maximum discount included) ·
// Mouvements · Alertes · Prévisions · Achats (and suppliers) · Dépôts (and transfers). The header is the one of the Pilot AI pages: an icon, a name, a sentence
// about the current tab, and the tabs underneath.
import { MENU_TABS, menuTabName, menuTabOf } from '@pilotix/shared';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { da, dateTime, n } from '../../lib/format';
import { featureIsOn, pageIsOn } from '../../lib/features';
import { openOrder } from '../../lib/modals';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { Empty, ErrorBox, Icon, Kpi, Kpis, Loading, Pager } from '../../ui/kit';
import { Filters, SearchBox, SectionHeader } from '../ai/agent';
import type { PageProps } from '../registry';
import { Achats } from './Achats';
import { Alertes } from './Alertes';
import { Prevision } from './Prevision';
import { Lots } from './Lots';
import { Fabrication } from './Fabrication';
import { Depots } from './Depots';
import { Inventaire } from './Inventaire';
import { useDebounced } from './OrderList';
import { ImportDialog } from './ImportDialog';
import { FormFocus, ProductForm } from './ProductForm';
import { PurchaseForm } from './PurchaseForm';
import { AlertDialog, BrokenDialog, MoveDialog, TransferDialog } from './StockDialogs';
import { bidi, Delta, DepotSelect, LevelBar, matches, nameOf, RowMenu, StockRowT, Toolbar, useDepots } from './stockui';
import './produits.css';
import { AssignedCatalog } from './AssignedCatalog';
import { Guides } from './Guides';
import { rightOn, tabOn } from '../../lib/rights';
import { Approvals } from './Approvals';
import { ProduitsSettings } from './ProduitsSettings';

/** the page's tabs: the menu's list (packages/shared/src/menu.ts), shared with Utilisateurs › Rôles */
const TABS = MENU_TABS.produits;
type Tab = (typeof TABS)[number];
const ICONS: Record<Tab, string> = { stock: 'package', inventaire: 'clipboard', produits: 'tag', guides: 'book', mouvements: 'swap', alertes: 'alert', prevision: 'chart', lots: 'calendar', fabrication: 'box', achats: 'receipt', depots: 'building', reglages: 'settings' };

export function Produits(props: PageProps) {
  const { session, has } = useSession();
  return !session?.profile.agencyId && has('depot') ? <DepotProduits {...props} /> : <AssignedCatalog {...props} />;
}

function DepotProduits({ sub, rest }: PageProps) {
  const { t } = useTranslation();
  // (the former « Prix » tab lives in Produits now: the menu's alias)
  const asked = menuTabOf('produits', sub ?? '');
  // « Réglages »: the gear, last and set apart (each page keeps its own settings, owner's ask of 24 Nov 2026)
  const cfgOn = tabOn('produits', 'reglages');
  const tab: Tab = (TABS as readonly string[]).includes(asked) && (asked !== 'reglages' || cfgOn) ? (asked as Tab) : 'stock';
  const alerts = useRpc('catalog.alerts', {});
  const lotsCfg = useRpc('stock.batchConfig', {});
  const makeCfg = useRpc('stock.makingConfig', {});
  const tabs = TABS.filter((k) => k !== 'reglages' && pageIsOn('produits', k) && tabOn('produits', k) && (k !== 'lots' || !!lotsCfg.data?.on) && (k !== 'fabrication' || !!makeCfg.data?.on)).map((k) => ({ key: k, label: t(menuTabName('produits', k)), icon: ICONS[k], href: `#/produits/${k}`, count: k === 'alertes' ? alerts.data?.length : undefined, alert: k === 'alertes' }));
  const cfg = cfgOn ? { key: 'reglages', label: t(menuTabName('produits', 'reglages')), icon: ICONS.reglages, href: '#/produits/reglages' } : null;
  const arg = rest?.[0] ? decodeURIComponent(rest[0]) : undefined;
  return (
    <div className="pd">
      <SectionHeader icon="layers" title={t('produits.title')} about={t(`produits.about.${tab}`)} tabs={tabs} current={tab} end={cfg} />
      {tab === 'stock' && <StockTab key={arg ?? ''} valider={arg === 'valider'} />}
      {tab === 'inventaire' && <Inventaire />}
      {tab === 'produits' && <ProductsTab />}
      {tab === 'guides' && <Guides manager initial={arg && /^\d+$/.test(arg) ? Number(arg) : undefined} />}
      {tab === 'mouvements' && <MovesTab key={arg ?? ''} initial={arg} />}
      {tab === 'alertes' && <Alertes />}
      {tab === 'prevision' && <Prevision />}
      {tab === 'lots' && <Lots />}
      {tab === 'fabrication' && <Fabrication />}
      {tab === 'achats' && <Achats open={arg && /^\d+$/.test(arg) ? Number(arg) : undefined} />}
      {tab === 'depots' && <Depots />}
      {tab === 'reglages' && <ProduitsSettings />}
    </div>
  );
}

// ---------------------------------------------------------------- Stock
type Dialog = { kind: 'entry' | 'count' | 'loss' | 'alert' | 'transfer' | 'broken'; row: StockRowT } | null;
type StockFilter = 'all' | 'low' | 'out' | 'hidden' | 'broken';
const isHidden = (r: StockRowT) => !r.productActive || !r.variantActive;
/** shown in « Tout »: on sale, or still physically in a depot, promised to an order, with the company or coming back
 *  (all of the line's « Total ») */
const isListed = (r: StockRowT) => !isHidden(r) || r.qty !== 0 || r.reserved !== 0 || r.broken !== 0 || (r.onRoad ?? 0) !== 0 || (r.returning ?? 0) !== 0;
const isLow = (r: StockRowT) => !isHidden(r) && r.available <= r.alertQty;
const isOut = (r: StockRowT) => !isHidden(r) && r.available <= 0;
/** pieces that came back broken, kept apart (never sold) */
const isBroken = (r: StockRowT) => r.broken > 0;

type StockSort = 'name' | 'new' | 'value' | 'soon' | 'sleep';
const STOCK_SORTS: StockSort[] = ['name', 'new', 'value', 'soon', 'sleep'];
/** « Total » of a line (the owner's Stock columns, 1 Dec 2026): all its stock — at the depot (Disponible + Réservé), with
 *  the company or the livreur (« En cours ») and on the way back (« Retour ») */
const totalOf = (r: StockRowT) => r.qty + (r.onRoad ?? 0) + (r.returning ?? 0);
/** a product's line in « Stock »: where its pieces are (Disponible · Réservé · En cours · Retour, and their Total), what was
 *  delivered since the start (Vendu), what the depot's pieces are worth at the purchase price — and, kept for the colour of
 *  Disponible and the sorting, how long what is left lasts at the last 30 days' speed: « out » (nothing left), « sleep »
 *  (none sold in 30 days), « low » (2 weeks or less), « ok » */
function groupStats(productId: number, productName: string, rows: StockRowT[]) {
  const sum = (fn: (r: StockRowT) => number) => rows.reduce((v, r) => v + fn(r), 0);
  const available = sum((r) => r.available);
  const sold30 = sum((r) => r.sold30 ?? 0);
  const days = sold30 > 0 ? Math.floor(Math.max(0, available) / (sold30 / 30)) : null;
  const state = available <= 0 ? 'out' : sold30 === 0 ? 'sleep' : (days ?? 0) <= 14 ? 'low' : 'ok';
  return {
    productId,
    productName,
    rows,
    available,
    reserved: sum((r) => r.reserved),
    onRoad: sum((r) => r.onRoad ?? 0),
    returning: sum((r) => r.returning ?? 0),
    total: sum(totalOf),
    delivered: sum((r) => r.delivered ?? 0),
    broken: sum((r) => r.broken),
    value: sum((r) => Math.max(0, r.qty) * r.cost),
    sold30,
    days,
    state,
    hidden: rows.every(isHidden),
  };
}
type GroupStats = ReturnType<typeof groupStats>;
function sortGroups(gs: GroupStats[], sort: StockSort): GroupStats[] {
  // newest product first: a product's number grows with each one added (products keep no date of their own)
  if (sort === 'new') return [...gs].sort((a, b) => b.productId - a.productId);
  if (sort === 'value') return [...gs].sort((a, b) => b.value - a.value);
  // runs out soonest: nothing left first, then the fewest days; never sold last
  if (sort === 'soon') return [...gs].sort((a, b) => (a.state === 'out' ? -1 : a.days ?? 1e9) - (b.state === 'out' ? -1 : b.days ?? 1e9));
  // money asleep: what did not sell in 30 days, worth the most first, then the rest by value
  if (sort === 'sleep') return [...gs].sort((a, b) => Number(b.state === 'sleep') - Number(a.state === 'sleep') || b.value - a.value);
  return gs;
}

function StockTab({ valider }: { valider?: boolean }) {
  const { t } = useTranslation();
  const { depots, many } = useDepots();
  const [q, setQ] = useState('');
  const [f, setF] = useState<StockFilter>('all');
  const [wh, setWh] = useState('');
  const [dlg, setDlg] = useState<Dialog>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [sort, setSort] = useState<StockSort>('name');
  // a phone: the 4 number boxes fold into one line (open on a tap), and « + Produit » · « Acheter » sit under it (the
  // owner's phone design, 7 Dec 2026)
  const [sumOpen, setSumOpen] = useState(false);
  const [quick, setQuick] = useState<'product' | 'buy' | null>(null);
  // Double vérification (7 Dec 2026): what waits for a manager's « OK, j'accepte », and the buyer's own sent back
  const [apv, setApv] = useState(!!valider);
  const apvCount = useRpc('approval.count', {});
  const approver = rightOn('act:stock.approve');
  const st = useRpc('catalog.stock', { withHidden: true });
  const prods = useRpc('catalog.products', {});
  const photoOf = useMemo(() => new Map((prods.data ?? []).map((p) => [p.id, p.photo])), [prods.data]);
  const inDepot = (st.data ?? []).filter((r) => !wh || r.warehouseId === Number(wh));
  const found = inDepot.filter((r) => !q.trim() || matches(q, nameOf(r), r.sku));
  const test: Record<StockFilter, (r: StockRowT) => boolean> = { all: isListed, low: isLow, out: isOut, hidden: isHidden, broken: isBroken };
  const list = found.filter(test[f]);
  const groups = sortGroups(
    [...new Map(list.map((r) => [r.productId, r.productName])).entries()].map(([productId, productName]) => groupStats(productId, productName, list.filter((r) => r.productId === productId))),
    sort,
  );
  const sum = (fn: (r: StockRowT) => number) => inDepot.reduce((s, r) => s + fn(r), 0);
  const value = sum((r) => Math.max(0, r.qty) * r.cost);
  const pieces = sum((r) => Math.max(0, r.qty));
  const reserved = sum((r) => r.reserved);
  const toBuy = inDepot.filter(isLow).length;
  const canProduct = tabOn('produits', 'produits');
  const canBuy = tabOn('produits', 'achats');
  return (
    <>
      <button type="button" className="pd-ksum" aria-expanded={sumOpen} onClick={() => setSumOpen((o) => !o)}>
        <span>
          <b className="ltr">{da(value)}</b> · {t('produits.stock.sumPieces', { n: n(pieces) })}
          {toBuy > 0 && <b className="bad"> · {t('produits.stock.sumToBuy', { n: n(toBuy) })}</b>}
        </span>
        <Icon name="chevron" className={`pd-chev ${sumOpen ? 'open' : ''}`} />
      </button>
      <Kpis>
        <Kpi label={t('produits.stock.kValue')} value={da(value)} sub={t('produits.stock.kValueSub')} icon="coins" />
        <Kpi label={t('produits.stock.kPieces')} value={n(pieces)} sub={t('produits.stock.kPiecesSub', { count: inDepot.filter((r) => r.qty > 0).length })} icon="package" />
        <Kpi label={t('produits.stock.kReserved')} value={n(reserved)} sub={t('produits.stock.kReservedSub')} icon="clock" />
        <Kpi label={t('produits.stock.kToBuy')} value={n(toBuy)} sub={t('produits.stock.kToBuySub')} icon="alert" tone={toBuy ? 'bad' : undefined} href="#/produits/alertes" />
      </Kpis>
      {(canProduct || canBuy) && (
        <div className="pd-quick">
          {canProduct && (
            <button type="button" className="btn primary" onClick={() => setQuick('product')}>
              <Icon name="plus" />
              {t('produits.stock.quickProduct')}
            </button>
          )}
          {canBuy && (
            <button type="button" className="btn pd-quick-buy" onClick={() => setQuick('buy')}>
              <Icon name="receipt" />
              {t('produits.stock.quickBuy')}
            </button>
          )}
        </div>
      )}
      {(() => {
        const c = apvCount.data;
        const waiting = approver ? (c?.purchases ?? 0) + (c?.products ?? 0) : 0;
        const back = c?.refusedMine ?? 0;
        if (!waiting && !back) return null;
        return (
          <button type="button" className={`pd-apv-banner ${waiting ? '' : 'back'}`} onClick={() => setApv(true)}>
            <Icon name={waiting ? 'clock' : 'alert'} />
            <span>
              <b>{waiting ? t('produits.approve.banner', { count: waiting }) : t('produits.approve.bannerBack', { count: back })}</b>
              <small>{waiting ? t('produits.approve.bannerSub', { pu: c?.purchases ?? 0, pr: c?.products ?? 0 }) : t('produits.approve.bannerBackSub')}</small>
            </span>
            <Icon name="chevron" className="pd-chev" />
          </button>
        );
      })()}
      {apv && (
        <Approvals
          onClose={() => {
            setApv(false);
            if (valider) history.replaceState(null, '', '#/produits/stock');
          }}
        />
      )}
      {quick === 'product' && <ProductForm id={null} tab="product" onClose={() => setQuick(null)} />}
      {quick === 'buy' && <PurchaseForm onClose={() => setQuick(null)} />}
      <section className="card pd-card pd-stockcard">
        <Toolbar action={many ? <DepotSelect value={wh} onChange={setWh} all={t('produits.ui.allDepots')} label={t('produits.stock.depot')} /> : undefined}>
          <SearchBox value={q} onChange={setQ} placeholder={t('produits.stock.searchPh')} />
          <Filters<StockFilter>
            value={f}
            onChange={setF}
            label={t('produits.stock.filters')}
            items={[
              { value: 'all', label: t('produits.stock.fAll'), count: found.filter(isListed).length },
              { value: 'low', label: t('produits.stock.fLow'), count: found.filter(isLow).length, alert: true },
              { value: 'out', label: t('produits.stock.fOut'), count: found.filter(isOut).length, alert: true },
              { value: 'hidden', label: t('produits.stock.fHidden'), count: found.filter(isHidden).length },
              ...(found.some(isBroken) || f === 'broken' ? [{ value: 'broken' as const, label: t('produits.stock.fBroken'), count: found.filter(isBroken).length, alert: true }] : []),
            ]}
          />
          <label className="pd-sort">
            <span>{t('produits.stock.sortBy')}</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as StockSort)}>
              {STOCK_SORTS.map((x) => (
                <option key={x} value={x}>
                  {t(`produits.stock.sort_${x}`)}
                </option>
              ))}
            </select>
          </label>
        </Toolbar>
        {st.isLoading ? (
          <Loading />
        ) : st.error ? (
          <ErrorBox error={st.error} onRetry={() => st.refetch()} />
        ) : !list.length ? (
          <Empty>{q.trim() ? t('produits.ui.noMatch') : t(`produits.stock.empty_${f}`)}</Empty>
        ) : (
          <div className="pd-list">
            <div className="pd-ghead" aria-hidden="true">
              <span>{t('produits.stock.product')}</span>
              <span className="num">{t('produits.stock.available')}</span>
              <span className="num">{t('produits.stock.reserved')}</span>
              <span className="num">{t('produits.stock.onRoad')}</span>
              <span className="num">{t('produits.stock.returning')}</span>
              <span className="num">{t('produits.stock.total')}</span>
              <span className="num">{t('produits.stock.sold')}</span>
              <span className="num">{t('produits.stock.value')}</span>
            </div>
            <div className="pd-rows pd-grows">
              {groups.map((group) => (
                <div key={group.productId}>
                  {(() => {
                    const open = expanded.has(group.productId);
                    const photo = photoOf.get(group.productId);
                    return (
                      <button
                        type="button"
                        className={`pd-group pd-g2 ${group.hidden ? 'dim' : ''}`}
                        aria-expanded={open}
                        onClick={() =>
                          setExpanded((old) => {
                            const next = new Set(old);
                            next.has(group.productId) ? next.delete(group.productId) : next.add(group.productId);
                            return next;
                          })
                        }
                      >
                        <span className="pd-gwho">
                          <Icon name="chevron" className={`pd-chev ${open ? 'open' : ''}`} />
                          <span className="pd-thumb">{photo ? <img src={photo} alt="" loading="lazy" /> : <Icon name="package" />}</span>
                          <span className="pd-gtitle">
                            <b className="pd-gname">{group.productName}</b>
                            <small className="pd-gcount">
                              {t('produits.stock.groupVariants', { count: group.rows.length })}
                              <span className="pd-gval"> · <span className="ltr">{da(group.value)}</span></span>
                              {group.broken > 0 && <span className="bk"> · {t('produits.stock.brokenChip', { n: n(group.broken) })}</span>}
                            </small>
                          </span>
                        </span>
                        <span className={`pd-gq num ${group.state}`} data-l={t('produits.stock.availableShort')}>
                          <b className="ltr">{n(group.available)}</b>
                        </span>
                        <span className="pd-gr num" data-l={t('produits.stock.reserved')}>
                          <span className="ltr">{n(group.reserved)}</span>
                        </span>
                        <span className="pd-go num" data-l={t('produits.stock.onRoad')}>
                          <span className="ltr">{n(group.onRoad)}</span>
                        </span>
                        <span className="pd-gb num" data-l={t('produits.stock.returning')}>
                          <span className="ltr">{n(group.returning)}</span>
                        </span>
                        <span className="pd-gt num" data-l={t('produits.stock.total')}>
                          <b className="ltr">{n(group.total)}</b>
                        </span>
                        <span className="pd-gs num" data-l={t('produits.stock.sold')}>
                          <span className="ltr">{n(group.delivered)}</span>
                        </span>
                        <span className="pd-gv num" data-l={t('produits.stock.value')}>
                          <span className="ltr">{da(group.value)}</span>
                        </span>
                      </button>
                    );
                  })()}
                  {expanded.has(group.productId) && (
                    <div className={`pd-row pd-head pd-stock pd-s7 pd-vhead ${many ? 'many' : ''}`} aria-hidden="true">
                      <span>{t('produits.stock.variant')}</span>
                      {many && <span>{t('produits.stock.depot')}</span>}
                      <span className="num">{t('produits.stock.available')}</span>
                      <span className="num">{t('produits.stock.reserved')}</span>
                      <span className="num">{t('produits.stock.onRoad')}</span>
                      <span className="num">{t('produits.stock.returning')}</span>
                      <span className="num">{t('produits.stock.total')}</span>
                      <span className="num">{t('produits.stock.sold')}</span>
                      <span className="num">{t('produits.stock.value')}</span>
                      <span />
                    </div>
                  )}
                  {expanded.has(group.productId) && group.rows.map((r) => (
                <div key={`${r.variantId}-${r.warehouseId}`} className={`pd-row pd-stock pd-s7 ${many ? 'many' : ''} ${isHidden(r) ? 'dim' : ''}`}>
                  <span className="pd-name">
                    <b>{nameOf(r)}</b>
                    <small>
                      <span className="ltr">{r.sku}</span>
                      {isHidden(r) && <span className="chip">{t('produits.products.hidden')}</span>}
                      {r.broken > 0 && (
                        <button type="button" className="chip pd-broken" onClick={() => setDlg({ kind: 'broken', row: r })}>
                          {t('produits.stock.brokenChip', { n: n(r.broken) })}
                        </button>
                      )}
                    </small>
                  </span>
                  {many && <span className="pd-depot">{r.warehouseName}</span>}
                  <span className="num pd-avail" data-l={t('produits.stock.available')}>
                    <b className={`ltr ${r.available <= 0 ? 'out' : r.available <= r.alertQty ? 'low' : ''}`}>{n(r.available)}</b>
                    <LevelBar available={r.available} alert={r.alertQty} />
                    {r.alertQty > 0 && <small>{t('produits.stock.alertAt', { n: r.alertQty })}</small>}
                  </span>
                  <span className="num pd-c pd-r" data-l={t('produits.stock.reserved')}>
                    <span className="ltr">{n(r.reserved)}</span>
                  </span>
                  <span className="num pd-c pd-o" data-l={t('produits.stock.onRoad')}>
                    <span className="ltr">{n(r.onRoad ?? 0)}</span>
                  </span>
                  <span className="num pd-c pd-b" data-l={t('produits.stock.returning')}>
                    <span className="ltr">{n(r.returning ?? 0)}</span>
                  </span>
                  <span className="num pd-c pd-t" data-l={t('produits.stock.total')}>
                    <b className="ltr">{n(totalOf(r))}</b>
                  </span>
                  <span className="num pd-c pd-s" data-l={t('produits.stock.sold')}>
                    <span className="ltr">{n(r.delivered ?? 0)}</span>
                  </span>
                  <span className="num pd-c pd-v" data-l={t('produits.stock.value')}>
                    <span className="ltr">{da(Math.max(0, r.qty) * r.cost)}</span>
                  </span>
                  <span className="pd-acts">

                    <button className="btn small" onClick={() => setDlg({ kind: 'entry', row: r })}>
                      <Icon name="plus" />
                      {t('produits.stock.entry')}
                    </button>
                    <RowMenu
                      label={t('produits.ui.moreFor', { name: nameOf(r) })}
                      items={[
                        { label: t('produits.stock.loss'), icon: 'minus', onClick: () => setDlg({ kind: 'loss', row: r }) },
                        ...(r.broken > 0 ? [{ label: t('produits.stock.brokenMenu', { n: n(r.broken) }), icon: 'wrench', onClick: () => setDlg({ kind: 'broken', row: r }) }] : []),
                        { label: t('produits.stock.count'), icon: 'clipboard', onClick: () => setDlg({ kind: 'count', row: r }) },
                        { label: t('produits.stock.alertTitle'), icon: 'alert', onClick: () => setDlg({ kind: 'alert', row: r }) },
                        ...(many ? [{ label: t('produits.stock.transfer'), icon: 'swap', onClick: () => setDlg({ kind: 'transfer', row: r }) }] : []),
                        { label: t('produits.stock.history'), icon: 'history', onClick: () => (location.hash = `#/produits/mouvements/${encodeURIComponent(r.sku)}`) },
                      ]}
                    />
                  </span>
                </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}
        <p className="pd-note">{t('produits.stock.help')}</p>
      </section>
      {dlg &&
        (dlg.kind === 'alert' ? (
          <AlertDialog row={dlg.row} onClose={() => setDlg(null)} />
        ) : dlg.kind === 'transfer' ? (
          <TransferDialog row={dlg.row} warehouses={depots} onClose={() => setDlg(null)} />
        ) : dlg.kind === 'broken' ? (
          <BrokenDialog row={dlg.row} onClose={() => setDlg(null)} />
        ) : (
          <MoveDialog kind={dlg.kind} row={dlg.row} onClose={() => setDlg(null)} />
        ))}
    </>
  );
}

// ---------------------------------------------------------------- Produits
type ProdFilter = 'active' | 'todo' | 'hidden' | 'service' | 'all';
/** Produits › « Prêt »: the four things a product needs to be sold, in the order the chips show them (its description is
 *  its Guide de vente: one text since 20 Nov 2026). */
const READY_STEPS = ['photo', 'prices', 'landing', 'guide'] as const;

function ProductsTab() {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [f, setF] = useState<ProdFilter>('active');
  const [openProduct, setOpenProduct] = useState<Set<number>>(new Set());
  const availability = useAction('catalog.setAvailability', { success: 'Disponibilité mise à jour' });
  const prods = useRpc('catalog.products', {});
  // Produits › « Prêt »: what each product still misses (a product missing something is in « À faire », not sold)
  const ready = useRpc('catalog.readiness', {});
  const missingOf = useMemo(() => new Map((ready.data?.products ?? []).map((x) => [x.id, x.missing])), [ready.data]);
  // kept off by Pilotix only until it is Ready (wanted on sale): the others off are the seller's own choice (« Hidden »)
  const waiting = useMemo(() => new Set((ready.data?.products ?? []).filter((x) => x.waiting).map((x) => x.id)), [ready.data]);
  // what this shop's products need (a shop without landing pages in its plan is not asked for one)
  const checks: readonly string[] = ready.data?.checks ?? READY_STEPS;
  const st = useRpc('catalog.stock', { withHidden: true });
  const [edit, setEdit] = useState<number | 'new' | null>(null);
  // the product form opens on its Guide de vente tab from the list's « Guide » chip, on a part from a « À faire » chip
  const [editTab, setEditTab] = useState<'product' | 'guide'>('product');
  const [editFocus, setEditFocus] = useState<FormFocus | undefined>();
  const [importing, setImporting] = useState(false);
  // landing pages: which products have one (a product just created without one gets a banner)
  const { session } = useSession();
  const marketer = !!session && (session.isAdmin || session.roles.includes('marketer'));
  // landing pages are not in every plan
  const cov = useRpc('landing.coverage', {}, { enabled: featureIsOn('landing') });
  const pages = useMemo(() => new Map((cov.data?.pages ?? []).map((x) => [x.productId, x])), [cov.data]);
  const ignored = useMemo(() => new Set(cov.data?.ignored ?? []), [cov.data]);
  const [fresh, setFresh] = useState<{ id: number; name: string } | null>(null);
  const stock = useMemo(() => {
    const m = new Map<number, number>();
    for (const r of st.data ?? []) m.set(r.productId, (m.get(r.productId) ?? 0) + r.available);
    return m;
  }, [st.data]);
  const all = prods.data ?? [];
  const found = all.filter((p) => !q.trim() || matches(q, p.name, p.sku, ...p.variants.map((v) => `${v.title} ${v.sku}`)));
  const todo = (p: (typeof all)[number]) => !p.isService && (missingOf.get(p.id)?.length ?? 0) > 0 && (p.active || waiting.has(p.id));
  const test: Record<ProdFilter, (p: (typeof all)[number]) => boolean> = { active: (p) => p.active, todo, hidden: (p) => !p.active && !todo(p), service: (p) => p.isService, all: () => true };
  const rows = found.filter(test[f]);
  const stockByVariant = new Map<number, number>();
  for (const r of st.data ?? []) stockByVariant.set(r.variantId, (stockByVariant.get(r.variantId) ?? 0) + r.available);
  const toggleOpen = (id: number) => setOpenProduct((prev) => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; });
  return (
    <section className="card pd-card">
      <Toolbar
        action={
          <div className="pd-acts-top">
            <button className="btn" onClick={() => setImporting(true)}>
              <Icon name="upload" />
              {t('produits.import.button')}
            </button>
            <button className="btn primary" onClick={() => setEdit('new')}>
              <Icon name="plus" />
              {t('produits.products.new')}
            </button>
          </div>
        }
      >
        <SearchBox value={q} onChange={setQ} placeholder={t('produits.products.searchPh')} />
        <Filters<ProdFilter>
          value={f}
          onChange={setF}
          label={t('produits.products.filters')}
          items={(['active', 'todo', 'hidden', 'service', 'all'] as const).map((k) => ({ value: k, label: t(`produits.products.f_${k}`), count: found.filter(test[k]).length }))}
        />
      </Toolbar>
      {fresh && !cov.isFetching && !pages.has(fresh.id) && (
        <div className="lp-fresh" role="status">
          <Icon name="globe" />
          <span>
            <b>{t('produits.landing.freshTitle', { name: fresh.name })}</b>
            <small>{marketer ? t('produits.landing.freshHelp') : t('produits.landing.freshMarketer')}</small>
          </span>
          {marketer && (
            <a className="btn small primary" href={`#/landing/pages/new/${fresh.id}`}>
              {t('produits.landing.create')}
            </a>
          )}
          <button className="icon-btn" aria-label={t('common.close')} onClick={() => setFresh(null)}>
            <Icon name="x" />
          </button>
        </div>
      )}
      {f === 'todo' && rows.length > 0 && (
        <div className="pd-ready-banner" role="status">
          <Icon name="info" />
          <span>
            <b>{t('produits.ready.bannerTitle', { count: rows.length })}</b> {t('produits.ready.bannerText', { steps: checks.map((c) => t(`produits.ready.step.${c}`)).join(' · ') })}
          </span>
        </div>
      )}
      {prods.isLoading ? (
        <Loading />
      ) : prods.error ? (
        <ErrorBox error={prods.error} onRetry={() => prods.refetch()} />
      ) : !rows.length ? (
        <Empty>{q.trim() ? t('produits.ui.noMatch') : t('produits.products.empty')}</Empty>
      ) : (
        <div className="pd-list">
          <div className="pd-row pd-head pd-prows" aria-hidden="true">
            <span className="a-name">{t('produits.products.product')}</span>
            <span className="a-vars">{t('produits.products.variants')}</span>
            <span className="a-price num">{t('produits.products.price')}</span>
            <span className="a-cost num">{t('produits.products.cost')}</span>
            <span className="a-margin num">{t('produits.products.margin')}</span>
            <span className="a-disc num">{t('produits.prices.discountShort')}</span>
            <span className="a-avail num">{t('produits.products.available')}</span>
            <span className="a-state">{t('produits.products.state')}</span>
          </div>
          {rows.map((p) => {
            const detailed = p.variants.filter((v) => v.title);
            const missing = p.isService ? [] : (missingOf.get(p.id) ?? []);
            return (
              <div key={p.id} className="pd-product-group">
              <div
                className={`pd-row pd-prows pd-click ${p.active || todo(p) ? '' : 'dim'}`}
                role="button"
                tabIndex={0}
                aria-label={t('produits.form.editTitle', { name: p.name })}
                onClick={() => (setEditTab('product'), setEditFocus(undefined), setEdit(p.id))}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setEditTab('product'), setEditFocus(undefined), setEdit(p.id))}
              >
                <span className="a-name pd-prod">
                  {detailed.length > 0 && <button type="button" className="btn small ghost" aria-label={openProduct.has(p.id) ? `Collapse ${p.name} variants` : `Expand ${p.name} variants`} aria-expanded={openProduct.has(p.id)} onClick={(e) => { e.stopPropagation(); toggleOpen(p.id); }}>{openProduct.has(p.id) ? '▾' : '▸'}</button>}
                  <span className="pd-thumb" aria-hidden="true">
                    {p.photo ? <img src={p.photo} alt="" loading="lazy" /> : <Icon name={p.isService ? 'sparkles' : 'package'} />}
                  </span>
                  <span className="pd-name">
                    <b>{p.name}</b>
                    <small>
                      {detailed.length === 0 && <span className="ltr">{p.sku}</span>}
                      {p.isService && <span className="chip">{t('produits.products.service')}</span>}
                      {p.approval && <span className={`pd-pill ${p.approval === 'pending' ? 'low' : 'out'}`}>{t(`produits.approve.state_${p.approval}`)}</span>}
                      {p.parts.length > 0 && <span className="chip">{t('produits.products.parts', { n: p.parts.length })}</span>}
                      {missing.length > 0 &&
                        READY_STEPS.filter((m) => missing.includes(m)).map((m) =>
                          m === 'landing' && marketer ? (
                            <a key={m} className="chip pd-miss" href={`#/landing/pages/new/${p.id}`} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                              + {t(`produits.ready.step.${m}`)}
                            </a>
                          ) : m === 'landing' ? (
                            // the marketers make the pages: said, not a button
                            <span key={m} className="chip pd-miss is-static" title={t('produits.landing.freshMarketer')}>
                              + {t(`produits.ready.step.${m}`)}
                            </span>
                          ) : (
                            <button
                              key={m}
                              type="button"
                              className="chip pd-miss"
                              onClick={(e) => (e.stopPropagation(), setEditTab(m === 'guide' ? 'guide' : 'product'), setEditFocus(m === 'guide' ? undefined : m), setEdit(p.id))}
                              onKeyDown={(e) => e.stopPropagation()}
                            >
                              + {t(`produits.ready.step.${m}`)}
                            </button>
                          ),
                        )}
                      {missing.length === 0 && cov.data && p.active && !p.isService && !pages.has(p.id) && !ignored.has(p.id) &&
                        (marketer ? (
                          <a className="chip lp-nolp" href={`#/landing/pages/new/${p.id}`} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                            {t('produits.landing.none')} · {t('produits.landing.create')}
                          </a>
                        ) : (
                          <span className="chip lp-nolp">{t('produits.landing.none')}</span>
                        ))}
                      {!p.isService && missing.length === 0 && (
                        <button
                          type="button"
                          className={`chip gd-chip ${p.hasGuide ? 'on' : 'off'}`}
                          title={p.hasGuide ? t('produits.guide.hasHint') : t('produits.guide.noneHint')}
                          onClick={(e) => (e.stopPropagation(), setEditTab('guide'), setEditFocus(undefined), setEdit(p.id))}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          {p.hasGuide && <Icon name="book" />}
                          {p.hasGuide ? t('produits.guide.has') : t('produits.guide.none')}
                        </button>
                      )}
                    </small>
                  </span>
                </span>
                <span className="a-vars pd-vars">
                  {detailed.length > 0 && <span className="pd-variant-count">{detailed.length} variants</span>}
                  {detailed.length === 0 && <span className="pd-none">—</span>}
                </span>
                <span className="pd-sub">
                  <span className="a-price num" data-l={t('produits.prices.sale')}>
                    <b className="ltr">{da(p.price)}</b>
                  </span>
                  <span className="a-cost num" data-l={t('produits.prices.cost')}>
                    <span className="ltr">{p.isService ? '—' : da(p.cost)}</span>
                  </span>
                  <span className="a-margin num" data-l={t('produits.prices.margin')}>
                    <span className="ltr">{p.isService ? '—' : da(p.price - p.cost)}</span>
                  </span>
                  <span className="a-disc num pd-disc" data-l={t('produits.prices.discountShort')}>
                    {p.maxDiscount === null ? (
                      <span className="pd-none">{t('produits.prices.noLimit')}</span>
                    ) : (
                      <>
                        <span className="ltr">{da(p.maxDiscount)}</span>
                        <small>{t('produits.prices.floor', { price: bidi(da(Math.max(0, p.price - p.maxDiscount))) })}</small>
                      </>
                    )}
                  </span>
                  <span className="a-avail num" data-l={t('produits.products.available')}>
                    <span className="ltr">{p.isService ? '—' : n(stock.get(p.id) ?? 0)}</span>
                  </span>
                </span>
                <span className="a-state">
                  {missing.length > 0 ? (
                    <span className="pd-notready">
                      <span className="pd-miss-count">{t('produits.ready.missingCount', { n: missing.length, total: checks.length })}</span>
                      <span className="pd-availability is-locked" title={t('produits.ready.lockedHint')}>
                        <input type="checkbox" checked={false} disabled aria-label={t('produits.ready.lockedAria', { name: p.name })} />
                        <span className="pd-switch-track" aria-hidden="true" /> <span className="pd-switch-state">{t('produits.ready.notSold')}</span>
                      </span>
                    </span>
                  ) : (
                    <label className="pd-availability" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={p.active} disabled={availability.isPending} aria-label={`Product ${p.name} available for orders`} onChange={(e) => availability.mutate({ productId: p.id, active: e.target.checked })} />
                      <span className="pd-switch-track" aria-hidden="true" /> <span className="pd-switch-state">{p.active ? "ON" : "OFF"}</span>
                    </label>
                  )}
                </span>
              </div>
              {openProduct.has(p.id) && detailed.length > 0 && (
                <div className="pd-variant-detail" aria-label={`Variants of ${p.name}`}>
                  <div className="pd-variant-head">
                    <span>Variant / Photo</span><span>SKU</span><span>Weight</span><span>Purchase</span><span>Sale</span><span>Margin</span><span>Max. discount</span><span>Stock</span><span>Status</span>
                  </div>
                  {detailed.map((v) => {
                    // each line at its own prices (an empty one sells at the product's), as the orders charge it
                    const price = v.price ?? p.price, cost = v.cost ?? p.cost, maxDiscount = v.maxDiscount ?? p.maxDiscount;
                    return (
                    <div key={v.id} className="pd-variant-line">
                      <b style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{(v.photo || p.photo) ? <img src={v.photo || p.photo || ''} alt="" className="pd-variant-photo" /> : <Icon name="package" />}{v.title}</b>
                      <span className="ltr">{v.sku}</span>
                      <span>{v.weightKg == null ? '—' : `${v.weightKg} kg`}</span>
                      <span className="ltr">{da(cost)}</span>
                      <span className="ltr">{da(price)}</span>
                      <span className="ltr">{da(price - cost)}</span>
                      <span className="ltr">{maxDiscount == null ? '—' : da(maxDiscount)}</span>
                      <span>{n(stockByVariant.get(v.id) ?? 0)}</span>
                      <label className="pd-availability">
                        <input type="checkbox" checked={v.active} disabled={availability.isPending || !p.active} aria-label={`Variant ${v.title} available for orders`} onChange={(e) => availability.mutate({ variantId: v.id, active: e.target.checked })} />
                        <span className="pd-switch-track" aria-hidden="true" /> <span className="pd-switch-state">{v.active && p.active ? "ON" : "OFF"}</span>
                      </label>
                    </div>
                    );
                  })}
                </div>
              )}
              </div>
            );
          })}
        </div>
      )}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
      {edit !== null && <ProductForm id={edit === 'new' ? null : edit} tab={edit === 'new' ? 'product' : editTab} focus={edit === 'new' ? undefined : editFocus} waiting={edit !== 'new' && waiting.has(edit)} onClose={() => setEdit(null)} onCreated={(r) => r.active && !r.isService && setFresh({ id: r.id, name: r.name })} />}
    </section>
  );
}

// ---------------------------------------------------------------- Mouvements de stock
const REASONS = ['purchase', 'entry', 'count', 'loss', 'transfer_in', 'transfer_out', 'production_in', 'production_out', 'shipped', 'returned', 'exchange_in', 'broken_return', 'repaired', 'scrapped'];

function MovesTab({ initial }: { initial?: string }) {
  const { t } = useTranslation();
  const [q, setQ] = useState(initial ?? '');
  const [reason, setReason] = useState('');
  const [wh, setWh] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(50);
  const dq = useDebounced(q);
  useEffect(() => setPage(1), [dq, reason, wh, size]);
  const { many } = useDepots();
  const mv = useRpc('catalog.movements', { q: dq || undefined, reason: reason || undefined, warehouseId: wh ? Number(wh) : undefined, page, pageSize: size });
  const reasonLabel = (r: string) => t(`produits.moves.reasons.${r}`, { defaultValue: r });
  return (
    <section className="card pd-card">
      <Toolbar>
        <SearchBox value={q} onChange={setQ} placeholder={t('produits.moves.searchPh')} />
        <div className="pd-sels">
          <select className={`pd-sel ${reason ? 'on' : ''}`} aria-label={t('produits.moves.kind')} value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">{t('produits.moves.allKinds')}</option>
            {REASONS.map((r) => (
              <option key={r} value={r}>
                {reasonLabel(r)}
              </option>
            ))}
          </select>
          <DepotSelect value={wh} onChange={setWh} all={t('produits.ui.allDepots')} label={t('produits.moves.depot')} />
        </div>
      </Toolbar>
      {mv.isLoading ? (
        <Loading />
      ) : mv.error ? (
        <ErrorBox error={mv.error} onRetry={() => mv.refetch()} />
      ) : !mv.data?.rows.length ? (
        <Empty>{t('produits.moves.empty')}</Empty>
      ) : (
        <>
          <div className="pd-list">
            <div className={`pd-row pd-head pd-mv ${many ? 'many' : ''}`} aria-hidden="true">
              <span className="a-when">{t('produits.moves.when')}</span>
              <span className="a-name">{t('produits.moves.product')}</span>
              {many && <span className="a-depot">{t('produits.moves.depot')}</span>}
              <span className="a-kind">{t('produits.moves.kind')}</span>
              <span className="a-qty num">{t('produits.moves.qty')}</span>
              <span className="a-ref">{t('produits.moves.ref')}</span>
              <span className="a-note">{t('produits.moves.note')}</span>
            </div>
            {mv.data.rows.map((m) => (
              <div key={m.id} className={`pd-row pd-mv ${many ? 'many' : ''}`}>
                <span className="a-name pd-name">
                  <b>{m.label}</b>
                  <small className="ltr">{m.sku}</small>
                </span>
                <span className="a-qty num">
                  <Delta v={m.delta} />
                  {m.brokenDelta !== 0 && <small className="pd-bk ltr">{t('produits.moves.brokenDelta', { n: `${m.brokenDelta > 0 ? '+' : '−'}${n(Math.abs(m.brokenDelta))}` })}</small>}
                </span>
                <span className="pd-sub">
                  <span className="a-kind">
                    <span className={`pd-reason r-${m.reason}`}>{reasonLabel(m.reason)}</span>
                  </span>
                  <span className={`a-ref ${m.orderRef || m.purchaseRef || m.inventoryRef ? '' : 'pd-empty'}`}>
                    {m.orderRef ? (
                      <button type="button" className="pd-ref ltr" onClick={() => openOrder(m.orderId!)}>
                        {m.orderRef}
                      </button>
                    ) : m.purchaseRef ? (
                      <a className="pd-ref ltr" href={`#/produits/achats/${m.purchaseId}`}>
                        {m.purchaseRef}
                      </a>
                    ) : m.inventoryRef ? (
                      <button type="button" className="pd-ref ltr" onClick={() => setQ(m.inventoryRef!)}>
                        {m.inventoryRef}
                      </button>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </span>
                  {many && <span className="a-depot pd-muted">{m.warehouseName}</span>}
                  <span className="a-when pd-muted">
                    <span className="ltr">{dateTime(m.at)}</span>
                    {m.userName && <small>{m.userName}</small>}
                  </span>
                </span>
                {m.note ? <span className="a-note pd-mnote">{m.note}</span> : null}
              </div>
            ))}
          </div>
          <Pager page={page} pageSize={size} total={mv.data.total} onPage={setPage} onSize={setSize} />
        </>
      )}
    </section>
  );
}
