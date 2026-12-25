import type { FollowStatus, Order } from '@pilotix/shared';
import { API_COURIER_KINDS, SUB_TAKEN_UNSCANNED } from '@pilotix/shared';
import { ReactNode, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { da, wilaya, when } from '../../lib/format';
import { openOrder } from '../../lib/modals';
import { useAction, useRpc } from '../../lib/query';
import { BulkBar, Card, ErrorBox, Icon, RemovableChip, StatusBadge, TicketTag } from '../../ui/kit';
import { Skeleton } from '../../ui/Skeleton';
import { useAgentName } from '../../lib/agentName';
import { PhoneOf } from '../../ui/PhoneOf';
import { namesOf, variantsOf, trackOf } from '../../lib/items';
import { CopyCode } from '../../ui/CopyCode';
import { Modal } from '../../ui/modal';
import { stateOf, useCouriers } from './Labels';
import './stages.css';
import { useDepotFilters } from './filters';
import { TableColumnMenu, useTableColumns } from '../../ui/ColumnMenu';

export interface ExtraCol {
  /** its name in the column menu (each user's columns are saved with his account) */
  key: string;
  label: string;
  num?: boolean;
  cell: (o: Order) => ReactNode;
}

/** The products of an order with their variant in grey, on up to two lines: "2 × Écharpe de portage Gris chiné + Biberon". */
function ItemsCell({ o }: { o: Order }) {
  if (!o.items.length) return <>—</>;
  return (
    <>
      {o.items.map((i, k) => (
        <span key={k}>
          {k > 0 && ' + '}
          {i.qty > 1 && `${i.qty} × `}
          {i.name}
          {i.variantTitle && <span className="muted"> {i.variantTitle}</span>}
        </span>
      ))}
    </>
  );
}

/** Products of an order on one line: "1 × VELO 16P BLEU + 1 × montage". */
export const itemsLine = (o: Order) => o.items.map((i) => `${i.qty} × ${i.variantTitle ? `${i.name} ${i.variantTitle}` : i.name}`).join(' + ');

/** Debounced value (search boxes). */
export function useDebounced<T>(v: T, ms = 300): T {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

/**
 * The order list of the depot stages (same columns as the original "Commandes à préparer"):
 * search, Société and Wilaya filters, checkboxes, extra columns and bulk actions.
 * `hide` drops the columns that say the same thing on every row of a stage (all confirmed, all shipped…), and
 * `compact` (the stages after « En préparation ») puts the variant next to its product and leaves out the agent,
 * so the columns that matter there (the partner, how long the parcel has waited, the button) fit on a laptop.
 * `labels` (En dispatch): a parcel whose company has an API shows « Suivi en attente » until the company gives its
 * number (the Pilotix one would be replaced); `top` goes above the filters (the labels bar).
 * Every user chooses the columns he sees (the column menu, as in every order list); `id` names the list's choice.
 */
export function DepotOrderList({
  id,
  title,
  help,
  follow,
  confirmedOnly = true,
  sort,
  extra = [],
  bulk,
  actions,
  hide = [],
  compact = false,
  labels = false,
  top,
  taken,
}: {
  /** the list, for the column menu (« prepares », « dispatchees »…) */
  id: string;
  title: string;
  help?: string;
  follow: FollowStatus[];
  /** false: only the parcels their company has not taken yet (Dispatchées) */
  taken?: boolean;
  confirmedOnly?: boolean;
  sort: 'confirmed_at' | 'shipped_at' | 'updated_at' | 'created_at';
  extra?: ExtraCol[];
  /** `clear`: unticks these orders, or all of them */
  bulk?: (ids: number[], clear: (ids?: number[]) => void) => ReactNode;
  actions?: (o: Order) => ReactNode;
  hide?: ('conf' | 'follow')[];
  compact?: boolean;
  labels?: boolean;
  top?: ReactNode;
}) {
  const { t } = useTranslation();
  // the seller sees his agency on its orders, never its agents
  const who = useAgentName();
  const unCompany = useAction('orders.assignCompany', { success: t('depot.partnerRemoved') });
  const unDispatch = useAction('depot.unassign', { success: (o) => t('depot.removed', { ref: o.ref }) });
  const couriers = useCouriers();
  // « Retirer » on a parcel the company already has (its own number): the parcel is cancelled there, asked first
  const [ask, setAsk] = useState<Order | null>(null);
  const atCompany = (o: Order) => !!o.tracking && !!o.companyId && !!couriers && API_COURIER_KINDS.includes(couriers.kindOf(o.companyId) ?? '');
  const waiting = (o: Order) => {
    if (!labels || !couriers) return false;
    const s = stateOf(o, couriers);
    return !s.ok && s.why === 'waiting';
  };
  const [q, setQ] = useState('');
  const df = useDepotFilters();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const dq = useDebounced(q);
  const pageSize = 50;
  const list = useRpc('orders.list', {
    follow,
    taken,
    conf: confirmedOnly ? ['confirmed'] : undefined,
    q: dq || undefined,
    ...df.input,
    sort,
    dir: 'asc',
    page,
    pageSize,
    tickets: 'include',
  });
  useEffect(() => setPage(1), [dq, df.key]);
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const allOn = rows.length > 0 && rows.every((o) => sel.has(o.id));
  const toggle = (id: number) => {
    const s = new Set(sel);
    s.has(id) ? s.delete(id) : s.add(id);
    setSel(s);
  };
  const clear = (ids?: number[]) => setSel((s) => new Set(ids ? [...s].filter((x) => !ids.includes(x)) : []));
  const showConf = !hide.includes('conf');
  const showFollow = !hide.includes('follow');
  // the list's columns (`compact`: the variant goes with its product, no agent), then the screen's own
  const keys = [
    'order',
    'name',
    'wilaya',
    'product',
    ...(compact ? [] : ['variant']),
    'total',
    ...(showConf ? ['conf'] : []),
    ...(showFollow ? ['follow'] : []),
    'partner',
    ...(compact ? [] : ['agent']),
    ...extra.map((c) => c.key),
  ];
  const tc = useTableColumns<string>(`depot-${id}`, keys);
  const [menu, setMenu] = useState(false);
  const shown = tc.order.filter((k) => keys.includes(k) && tc.visible.has(k));
  const xOf = (k: string) => extra.find((c) => c.key === k);
  const label: Record<string, string> = {
    order: t('depot.cols.order'),
    name: t('depot.cols.client'),
    wilaya: t('depot.cols.address'),
    product: t('depot.cols.products'),
    variant: t('depot.cols.variant'),
    total: t('depot.cols.total'),
    conf: t('depot.cols.conf'),
    follow: t('depot.cols.follow'),
    partner: t('depot.cols.company'),
    agent: t('depot.cols.agent'),
  };
  const th = (k: string) => {
    const x = xOf(k);
    if (x)
      return (
        <th key={k} className={`${x.num ? 'num' : ''} ${compact ? 'px-dl-x' : ''}`}>
          {x.label}
        </th>
      );
    const cls = k === 'wilaya' ? (compact ? 'px-dl-addr' : undefined) : k === 'product' ? 'wide' : k === 'total' ? `num ${compact ? 'px-dl-tot' : ''}` : k === 'agent' ? 'hide-m' : undefined;
    return (
      <th key={k} className={cls}>
        {label[k]}
      </th>
    );
  };
  const td = (k: string, o: Order): ReactNode => {
    const x = xOf(k);
    if (x)
      return (
        <td key={k} className={x.num ? 'num' : undefined} data-l={x.label}>
          {x.cell(o)}
        </td>
      );
    switch (k) {
      case 'order':
        return (
          <td key={k} data-l={label[k]}>
            <b className="ltr">{o.ref}</b> <TicketTag savRef={o.savRef} />
            <small>{when(o.createdAt)}</small>
          </td>
        );
      case 'name':
        return (
          <td key={k} data-l={label[k]}>
            {o.customerName}
            <PhoneOf o={o} small />
            {/* the address under the customer: on a narrow screen (compact lists), or when its column is not shown */}
            {(compact || !shown.includes('wilaya')) && (
              <small className={shown.includes('wilaya') ? 'px-dl-where' : undefined}>
                {wilaya(o.wilayaId)}
                {o.commune ? ` · ${o.commune}` : ''}
              </small>
            )}
          </td>
        );
      case 'wilaya':
        return (
          <td key={k} className={compact ? 'px-dl-addr' : undefined} data-l={label[k]}>
            {wilaya(o.wilayaId)}
            <small>{o.commune}</small>
          </td>
        );
      case 'product':
        return (
          <td key={k} className="wide px-cw" data-l={label[k]}>
            <div className="px-clamp">{compact ? <ItemsCell o={o} /> : namesOf(o.items)}</div>
            {compact && shown.includes('total') && <small className="px-dl-sum ltr">{da(o.total)}</small>}
          </td>
        );
      case 'variant':
        return (
          <td key={k} data-l={label[k]}>
            <div className="px-clamp">{variantsOf(o.items)}</div>
          </td>
        );
      case 'total':
        return (
          <td key={k} className={`num ltr ${compact ? 'px-dl-tot' : ''}`} data-l={label[k]}>
            {da(o.total)}
          </td>
        );
      case 'conf':
        return (
          <td key={k} data-l={label[k]}>
            <StatusBadge kind="conf" status={o.confStatus} />
          </td>
        );
      case 'follow':
        return (
          <td key={k} data-l={label[k]}>
            <StatusBadge kind="follow" status={o.followStatus} sub={o.subStatus} />
          </td>
        );
      case 'partner':
        return (
          <td key={k} data-l={label[k]}>
            <RemovableChip
              name={o.companyName}
              removeLabel={t('depot.removePartner')}
              disabled={unCompany.isPending || unDispatch.isPending}
              onRemove={
                o.followStatus === 'to_prepare'
                  ? () => unCompany.mutate({ ids: [o.id], companyId: null, livreurId: null })
                  : o.followStatus === 'prepared'
                    ? () => (atCompany(o) ? setAsk(o) : unDispatch.mutate({ id: o.id }))
                    : undefined
              }
            />
            {waiting(o) ? (
              <small className="px-wait">
                <Icon name="clock" /> {t('depot.labels.waiting')}
              </small>
            ) : (
              <CopyCode code={trackOf(o) || o.ref} small />
            )}
            {o.followStatus === 'prepared' && o.subStatus === SUB_TAKEN_UNSCANNED && (
              <small className="px-taken">
                <Icon name="alert" /> {t('depot.labels.courierTook', { name: o.companyName || t('depot.filters.company') })}
              </small>
            )}
          </td>
        );
      case 'agent':
        return (
          <td key={k} className="hide-m" data-l={label[k]}>
            {who.conf(o) ?? '—'}
          </td>
        );
    }
    return null;
  };

  return (
    <Card title={title} help={help}>
      {top}
      <div className={`filters ${open ? 'open' : ''}`}>
        <label className="field search-f">
          <span className="lab">{t('depot.filters.search')}</span>
          <input type="search" aria-label={t('depot.filters.searchPh')} placeholder={t('depot.filters.searchPh')} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <button type="button" className="btn filters-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t('common.filters')}
        </button>
        {df.fields}
      </div>
      {bulk && (
        <BulkBar count={sel.size} onClear={() => clear()}>
          {bulk([...sel], clear)}
        </BulkBar>
      )}
      {list.isLoading ? (
        <Skeleton kind="table" />
      ) : list.error ? (
        <ErrorBox error={list.error} onRetry={() => list.refetch()} />
      ) : (
        <>
          <div className="px-scols">
            <TableColumnMenu tc={tc} cols={keys.map((k) => ({ k, label: xOf(k)?.label ?? label[k] }))} open={menu} onToggle={() => setMenu((v) => !v)} />
          </div>
          <div className={`tbl-wrap ${compact ? 'px-dlw' : ''}`}>
            <table className={`tbl ${compact ? 'px-dl' : ''}`}>
              <thead>
                <tr>
                  <th className="ck">
                    <input type="checkbox" aria-label={t('depot.selectAll')} checked={allOn} onChange={() => setSel(allOn ? new Set() : new Set(rows.map((o) => o.id)))} />
                  </th>
                  {shown.map(th)}
                  {actions && <th className="px-act" />}
                </tr>
              </thead>
              <tbody>
                {!rows.length && (
                  <tr>
                    <td colSpan={1 + shown.length + (actions ? 1 : 0)} className="muted" style={{ textAlign: 'center', padding: 24 }}>
                      {t('depot.empty')}
                    </td>
                  </tr>
                )}
                {rows.map((o) => (
                  <tr key={o.id} className="clickable" onClick={() => openOrder(o.id)}>
                    <td className="ck" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={t('depot.select')} checked={sel.has(o.id)} onChange={() => toggle(o.id)} />
                    </td>
                    {shown.map((k) => td(k, o))}
                    {actions && (
                      <td className="px-act" data-l="" onClick={(e) => e.stopPropagation()}>
                        {actions(o)}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="pager">
        <span className="muted">{t('depot.results', { count: total })}</span>
        <span className="grow" />
        <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label={t('common.prev')}>
          ‹
        </button>
        <span className="ltr">
          {page} / {pages}
        </span>
        <button className="btn small" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label={t('common.next')}>
          ›
        </button>
      </div>
      {ask && (
        <Modal
          title={t('depot.labels.cancelTitle', { name: ask.companyName ?? '' })}
          onClose={() => setAsk(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setAsk(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={unDispatch.isPending}
                onClick={() => {
                  unDispatch.mutate({ id: ask.id });
                  setAsk(null);
                }}
              >
                {t('depot.labels.cancelOk')}
              </button>
            </>
          }
        >
          <p>{t('depot.labels.cancelText', { name: ask.companyName ?? '', tracking: ask.tracking ?? '', ref: ask.ref })}</p>
        </Modal>
      )}
    </Card>
  );
}
