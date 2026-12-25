import { askInGroups, type Order, REQUEST_LIMITS } from '@pilotix/shared';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/backend';
import { da, n } from '../../lib/format';
import { openOrder } from '../../lib/modals';
import { useAction, useRpc } from '../../lib/query';
import { refusedText } from '../../lib/refused';
import { Card, ErrorBox, Icon, Loading, StatusBadge } from '../../ui/kit';
import { PageSkeleton } from '../../ui/Skeleton';
import { toast } from '../../ui/toast';
import type { PageProps } from '../registry';
import { DepotOrderList, itemsLine } from './OrderList';
import { ScanCard } from './ScanCard';
import { trackOf } from '../../lib/items';
import { CopyCode } from '../../ui/CopyCode';
import { useIsPhone } from '../../lib/useMedia';
import { useViewMode, ViewSwitch } from '../../ui/ViewSwitch';
import { PhonePrep } from './PhonePrep';
import { DispatchAlerts } from './DispatchAlerts';
import { PhoneDispatch, PhoneReturns, PhoneRoad } from './PhoneStages';
import { LabelAction, LabelsBar, PrintSelected } from './Labels';
import { BagBulk, BagsCard } from './Bags';
import { depotStage, DepotStageBar } from './StageNav';
import { DepotSettings } from './Settings';
import { tabOn } from '../../lib/rights';
import { useAllMode } from '../../layout/AllBoutiques';
import { DepotErrors } from '../faults/DepotErrors';
import { DepotStats } from './DepotStats';
import { Reclamation } from '../suivi/Reclamation';

/** « Dépôt »: this boutique's, or every boutique's with « Toutes les boutiques ». */
export function Depot(p: PageProps) {
  const all = useAllMode();
  if (!all.on) return <DepotOne {...p} />;
  return (
    <Suspense fallback={<PageSkeleton page="depot" />}>
      <AllDepotPage {...p} />
    </Suspense>
  );
}
const AllDepotPage = lazy(() => import('../boutiques/all').then((m) => ({ default: m.BoutiquesDepot })));

function DepotOne({ sub }: PageProps) {
  const stage = depotStage(sub);
  const counts = useRpc('depot.counts', {}, { refetchInterval: 60_000 });
  // « Statistiques »: its tab only for those who see the depot's names (its managers, the administrators, the seller)
  const statsOn = useRpc('depot.statsOn', {}, { staleTime: 300_000, retry: false });
  const stats = !!statsOn.data?.on;
  // phones: the first stage is products first (pick), then the orders that have everything (pack, partner, dispatch)
  const phone = useIsPhone();
  // computers too: the phone's cards laid out wide (« Tableau » goes back to the big tables)
  const [mode, setMode] = useViewMode('depot');
  const cards = phone || mode === 'cards';
  // « Réglages »: every setting of the depot
  if (sub === 'reglages' && tabOn('depot', 'reglages'))
    return (
      <>
        <DepotStageBar stage={stage} counts={counts.data} phone={phone} stats={stats} cfgOn />
        <DepotSettings />
      </>
    );
  return (
    <>
      <DepotStageBar stage={stage} counts={counts.data} phone={phone} stats={stats} />
      {/* the first stage is always cards (picking by variant); the switch is for the other stages */}
      {!phone && stage !== 'preparer' && stage !== 'erreurs' && stage !== 'reclamation' && stage !== 'stats' && (
        <div className="px-vsw-row">
          <ViewSwitch mode={mode} onChange={setMode} />
        </div>
      )}
      <div className={(cards || stage === 'preparer' || stage === 'erreurs' || stage === 'stats') && !phone ? 'px-wide' : undefined}>
        {stage === 'preparer' && <PhonePrep />}
        {stage === 'prepares' && <DispatchAlerts />}
        {stage === 'prepares' && (cards ? <PhoneDispatch /> : <Prepares />)}
        {stage === 'dispatchees' && (cards ? <PhoneRoad stage="dispatchees" /> : <Dispatchees />)}
        {stage === 'retours' && (cards ? <PhoneReturns /> : <Retours />)}
        {stage === 'erreurs' && <DepotErrors />}
        {/* the depot's own réclamations: returns not given back, parcels damaged or lost (the owner, 30 Nov 2026) */}
        {stage === 'reclamation' && <Reclamation space="depot" />}
        {stage === 'stats' && <DepotStats />}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- En préparation
/**
 * "Quantité à acheter": a small foldable table of the variants that are missing for the orders
 * (available < 0), under their minimum stock (available < alert quantity) or exactly at it.
 */
function ToBuy() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const q = useRpc('catalog.stock', { missingOnly: true });
  // missing for the orders, or under / at the minimum; sorted by product, then variant (16, 20, 24… in natural order)
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const rows = (q.data ?? [])
    .filter((r) => r.available < 0 || (r.alertQty > 0 && r.available <= r.alertQty))
    .sort((a, b) => byName(a.productName, b.productName) || byName(a.variantTitle ?? '', b.variantTitle ?? '') || byName(a.warehouseName, b.warehouseName));
  const missing = rows.filter((r) => r.available < 0).length;
  const under = rows.filter((r) => r.available >= 0 && r.available < r.alertQty).length;
  const atMin = rows.length - missing - under;
  const depots = new Set(rows.map((r) => r.warehouseId)).size > 1;
  return (
    <Card
      title={
        <button type="button" className="linklike" aria-expanded={open} onClick={() => setOpen(!open)} style={{ all: 'unset', cursor: 'pointer' }}>
          {open ? '▾' : '▸'} {t('depot.toBuy.title')}
        </button>
      }
      badge={
        q.data && (
          <>
            {missing > 0 && <span className="badge t-bad">{t('depot.toBuy.missingN', { count: missing })}</span>}{' '}
            {under > 0 && <span className="badge t-warn">{t('depot.toBuy.underN', { count: under })}</span>}{' '}
            {atMin > 0 && <span className="badge t-info">{t('depot.toBuy.lowN', { count: atMin })}</span>}
            {!rows.length && <span className="badge t-ok">✓ {t('depot.toBuy.none')}</span>}
          </>
        )
      }
      actions={
        <button type="button" className="btn small ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('depot.toBuy.hide') : t('depot.toBuy.show')}
        </button>
      }
    >
      {open &&
        (q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <ErrorBox error={q.error} onRetry={() => q.refetch()} />
        ) : !rows.length ? (
          <p className="muted">✓ {t('depot.toBuy.none')}</p>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th className="wide">{t('depot.picking.product')}</th>
                  <th>{t('depot.toBuy.variant')}</th>
                  <th className="num">{t('depot.toBuy.stock')}</th>
                  <th className="num">{t('depot.toBuy.reserved')}</th>
                  <th className="num">{t('depot.toBuy.min')}</th>
                  <th className="num">{t('depot.toBuy.buy')}</th>
                  <th>{t('depot.toBuy.state')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const miss = r.available < 0;
                  const below = !miss && r.available < r.alertQty;
                  const buy = Math.max(0, r.alertQty - r.available);
                  const same = i > 0 && rows[i - 1].productId === r.productId;
                  return (
                    <tr key={`${r.variantId}-${r.warehouseId}`}>
                      <td className="wide px-cw" data-l={t('depot.picking.product')}>
                        <div className={`px-clamp ${same ? 'muted' : ''}`}>{same ? r.productName : <b>{r.productName}</b>}</div>
                      </td>
                      <td data-l={t('depot.toBuy.variant')}>
                        {r.variantTitle || '—'}
                        {depots && <small>{r.warehouseName}</small>}
                      </td>
                      <td className="num ltr" data-l={t('depot.toBuy.stock')}>
                        {n(r.qty)}
                      </td>
                      <td className="num ltr" data-l={t('depot.toBuy.reserved')}>
                        {n(r.reserved)}
                      </td>
                      <td className="num ltr" data-l={t('depot.toBuy.min')}>
                        {r.alertQty ? n(r.alertQty) : '—'}
                      </td>
                      <td className="num" data-l={t('depot.toBuy.buy')}>
                        <b className="ltr">{n(buy)}</b>
                      </td>
                      <td data-l={t('depot.toBuy.state')}>
                        <span className={`badge ${miss ? 't-bad' : below ? 't-warn' : 't-info'}`}>
                          {miss ? t('depot.toBuy.missing', { n: -r.available }) : below ? t('depot.toBuy.under', { n: r.alertQty - r.available }) : t('depot.toBuy.atMin')}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))}
    </Card>
  );
}

/** « Société… » in En dispatch: another delivery company for the selection; a company with an API gets the parcels
 *  right away (a parcel already at another company is cancelled there first). */
function CompanyBulk({ ids, done }: { ids: number[]; done: (ids: number[]) => void }) {
  const { t } = useTranslation();
  const companies = useRpc('depot.companies', {});
  const go = useToDispatch();
  return (
    <select
      aria-label={t('depot.setCompany')}
      value=""
      style={{ width: 'auto' }}
      disabled={go.busy}
      onChange={(e) => e.target.value && go.run(ids, Number(e.target.value), done, t('depot.companySet'))}
    >
      <option value="">{t('depot.setCompany')}</option>
      {companies.data?.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  );
}

/** Assign a delivery partner to the orders and push them to "En dispatch": a partner with an API gets the parcels
 *  right away, and its own tracking number replaces the Pilotix one (the labels can be printed then). Over the limit of
 *  one request: group after group (`onDone` gets the orders that had an answer). */
export function useToDispatch() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = async (ids: number[], companyId: number | null, onDone?: (ids: number[]) => void, okText?: string) => {
    if (!ids.length || running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const done: number[] = [];
      const { answers, refused } = await askInGroups(ids, REQUEST_LIMITS.dispatch, async (group) => {
        const r = await rpc('depot.dispatch', companyId ? { ids: group, companyId } : { ids: group });
        done.push(...group);
        return r;
      });
      if (answers.length) {
        const got = answers.reduce((s, r) => s + r.sent, 0);
        const sent = got ? ` · ${t('depot.labels.sent', { count: got })}` : '';
        toast(`${okText ?? t('depot.toDispatch.done', { count: answers.reduce((s, r) => s + r.moved, 0) })}${sent}`, 'ok');
        const failed = answers.flatMap((r) => r.failed);
        if (failed.length) toast(`${t('depot.labels.notSent', { count: failed.length })} : ${failed.map((f) => `${f.ref} ${f.error}`).join(' · ')}`, 'bad', 9000);
        onDone?.(done);
      }
      if (refused.length) toast(refusedText(t, refused, answers.length), 'bad', answers.length ? 9000 : undefined);
    } finally {
      running.current = false;
      setBusy(false);
      qc.invalidateQueries();
    }
  };
  return { run, busy };
}

// ---------------------------------------------------------------- En dispatch
function Prepares() {
  const { t } = useTranslation();
  return (
    <>
      <ScanCard mode="dispatch" />
      <DepotOrderList
        id="prepares"
        title={t('depot.lists.prepares')}
        follow={['prepared']}
        sort="updated_at"
        hide={['conf', 'follow']}
        compact
        labels
        top={<LabelsBar />}
        bulk={(ids, clear) => (
          <>
            <PrintSelected ids={ids} />
            <CompanyBulk ids={ids} done={clear} />
          </>
        )}
        actions={(o) => <LabelAction o={o} />}
      />
    </>
  );
}

// ---------------------------------------------------------------- Dispatchées / En livraison
function Dispatchees() {
  const { t } = useTranslation();
  return (
    <>
      <DepotOrderList
        id="dispatchees"
        title={t('depot.lists.dispatchees')}
        help={t('depot.help.dispatchees')}
        follow={['shipped']}
        taken={false}
        sort="shipped_at"
        hide={['conf', 'follow']}
        compact
        top={<BagsCard />}
        bulk={(ids, clear) => <BagBulk ids={ids} done={clear} />}
        extra={[
          {
            key: 'handed',
            label: t('depot.cols.handedSince'),
            num: true,
            cell: (o) => {
              if (!o.shippedAt) return '—';
              const h = (Date.now() - Date.parse(o.shippedAt)) / 3_600_000;
              return (
                <span className={`badge ${h >= 48 ? 't-bad' : h >= 24 ? 't-warn' : 't-ok'}`}>
                  {h < 1 ? t('depot.lessThanHour') : h < 48 ? t('depot.hours', { n: Math.floor(h) }) : t('depot.days', { n: Math.floor(h / 24) })}
                </span>
              );
            },
          },
        ]}
      />
    </>
  );
}

// ---------------------------------------------------------------- Retours / Échanges
function Retours() {
  const { t } = useTranslation();
  return (
    <>
      {/* the return scan (it was Scanner › « Retour / Échange »): douchette, camera or the code typed */}
      <ScanCard mode="back" />
      <DepotOrderList
        id="returning"
        title={t('depot.lists.returning')}
        follow={['returning']}
        confirmedOnly={false}
        sort="updated_at"
        hide={['conf', 'follow']}
        compact
        actions={(o) => <ReceiveButton o={o} />}
      />
      <DepotOrderList id="exchange" title={t('depot.lists.exchange')} follow={['in_exchange']} confirmedOnly={false} sort="updated_at" hide={['conf', 'follow']} compact />
    </>
  );
}

/** « Reçu au dépôt » on a return still on its way: the stock comes back. */
function ReceiveButton({ o }: { o: Order }) {
  const { t } = useTranslation();
  const recv = useAction('depot.receiveReturn', { success: (r) => t('depot.receive.done', { ref: r.ref }) });
  return (
    <button type="button" className="btn small ok" disabled={!o.shippedAt || recv.isPending} onClick={(e) => (e.stopPropagation(), recv.mutate({ id: o.id }))}>
      <Icon name="check" />
      {t('depot.receive.button')}
    </button>
  );
}
