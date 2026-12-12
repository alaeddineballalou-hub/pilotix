import { OrderNotes } from './OrderNotes';
// The order card of the original app: a drawer on the right with Client, Produits, Livraison, Historique and every action.
import { API_COURIER_KINDS, canSetFollow, CANCEL_REASONS, CONF_NEEDS_WHY, WHY_MIN_WORDS, whyOk, CONF_DONE_BAD, CONF_TONE, FAKE_REASONS, CONF_NEEDS_DATE, CONF_NEEDS_REASON, ConfStatus, FAIL_REASONS, FOLLOW_FINAL, FOLLOW_STATUSES, FollowStatus, Order, ORDER_LIMITS, OrderEvent, RETURN_REASONS, CONF_CONFIRMED, FOLLOW_DELIVERED, SUB_SWAP_OUT } from '@pilotix/shared';
import { WhyBox } from '../confirmation/WhyBox';
import { useQueryClient } from '@tanstack/react-query';
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/backend';
import { callWhen, da, dateOnly, fromLocalInput, toLocalInput, when, wilaya } from '../../lib/format';
import { closeModal, openOrder, openOrderForm } from '../../lib/modals';
import { startTicketFor } from '../sav/NewTicket';
import { useAction, useRpc } from '../../lib/query';
import { featureIsOn } from '../../lib/features';
import { useSession } from '../../lib/session';
import { ErrorBox, Field, Icon, Loading, StatusBadge, TicketTag } from '../../ui/kit';
import { askDoublon, DoublonFlag } from '../../ui/doublon';
import { askRisk, ScoreCard } from '../../ui/clientScore';
import { dropActions, toast } from '../../ui/toast';
import { Modal } from '../../ui/modal';
import { toastUndo } from '../../lib/undo';
import { UnswapButton } from '../suivi/Unswap';
import { AttemptMessageLock, finalAttempt, messageAttempt } from '../confirmation/AttemptMessage';
import { confLabel, printOrder, telHref, waHref } from './shared';
import './orders.css';
import { trackOf } from '../../lib/items';
import { CopyCode } from '../../ui/CopyCode';
import { useLabelPrinter } from '../depot/Labels';
import { CourierPanel } from '../suivi/CourierPanel';
import { useIsPhone } from '../../lib/useMedia';
import { TrustFlags } from './TrustFlags';
import { AgencyRouting } from './AgencyRouting';
import { useAgentName } from '../../lib/agentName';
import { PathSection, PilotixMark, pilotixLine } from './OrderPath';
import { rightOn } from '../../lib/rights';
import { PhoneOf } from '../../ui/PhoneOf';
import { CallRecordings } from '../../ui/CallRecordings';

/** Courier kinds with an API (send / label / status / cancel go through the delivery procedures). */
export const API_KINDS: readonly string[] = API_COURIER_KINDS;
const SHIPPED: (FollowStatus | null)[] = ['shipped', 'out_for_delivery', 'delivered', 'returning', 'returned', 'exchanged', 'lost', 'in_exchange'];
const CONF_CHOICES: ConfStatus[] = ['confirmed', 'callback', 'postponed', 'no_stock', 'cancelled', 'wrong_number', 'fake', 'duplicate'];

/** Calls a procedure that another feature provides (may not exist yet): errors are returned, not thrown. */
export async function callOptional(name: string, input: unknown): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  try {
    return { ok: true, data: await (rpc as unknown as (n: string, i: unknown) => Promise<unknown>)(name, input) };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}

type Panel = null | { kind: 'conf'; status: ConfStatus } | { kind: 'follow'; status: FollowStatus } | { kind: 'company' } | { kind: 'note' } | { kind: 'blacklist' } | { kind: 'cancelParcel' };

/**
 * What the company itself charges for this parcel, from its API (ZR): its delivery price — or its return price for a
 * parcel coming back — and its weight fee for the weight it counted; « retenu au paiement » once it paid (exact). A
 * company without that API whose « Surpoids » is set: its price list + its weight fee on the weight declared.
 */
/** The blacklist changed: said once, with the owner's other boutiques that followed (« Liste noire partagée »). */
function blacklistToast(t: (k: string, o?: any) => string, r: { shared?: string[] }, msg: string) {
  toast(r.shared?.length ? `${msg} · ${t('clients.alsoIn', { list: r.shared.join(', ') })}` : msg, 'ok');
}

function CourierFeesRow({ o }: { o: Order }) {
  const { t } = useTranslation();
  const f = o.courierFees!;
  // its parcel given to another customer: the company's swap fee, counted on this order like a return fee
  if (f.swap)
    return (
      <>
        <dt>{t('orders.card.courierFees', { name: o.companyName ?? '' })}</dt>
        <dd>
          <span className="px-cfees">
            <b className="ltr">{da(f.swap.fee)}</b>
            <small className="muted">{t(f.swap.same ? 'orders.card.feesSwapSame' : 'orders.card.feesSwapOther')}</small>
          </span>
        </dd>
      </>
    );
  const back = o.followStatus === 'returning' || o.followStatus === 'returned';
  const base = back ? f.ret : f.delivery;
  if (base === null) return null;
  const w = back ? f.weightRet : f.weight;
  const name = o.companyName ?? '';
  const kg = f.kg !== null ? String(Math.round(f.kg * 10) / 10).replace('.', ',') : null;
  const parts = [
    t(back ? 'orders.card.feesReturn' : 'orders.card.feesDelivery', { v: da(base) }),
    w ? t('orders.card.feesWeight', { v: da(w), kg: kg ?? '?' }) : kg ? t('orders.card.feesKg', { kg }) : null,
    t(f.byRule ? 'orders.card.feesRule' : f.exact ? 'orders.card.feesPaid' : 'orders.card.feesApi', { name }),
  ].filter(Boolean);
  // the company weighed it and took a weight fee for it (only its weight counts, not the products')
  const heavier = w > 0 && f.kg !== null;
  return (
    <>
      <dt>{t('orders.card.courierFees', { name })}</dt>
      <dd>
        <span className="px-cfees">
          <b className="ltr">{da(base + w)}</b>
          <small className="muted">{parts.join(' · ')}</small>
          {heavier && (
            <span className="px-heavier">
              <Icon name="alert" /> {t('orders.card.feesHeavier', { name, kg: f.kg, declared: f.declaredKg })}
            </span>
          )}
        </span>
      </dd>
    </>
  );
}

/** The payment of a delivered parcel: waiting (grey) → the company has it (blue) → paid, to pick up (orange) → received (green). */
const PAY_TONE = { waiting: 'off', collected: 'info', ready: 'warn', received: 'ok' } as const;

export default function OrderCard({ id, onClose }: { id: number; onClose: () => void }) {
  const { t } = useTranslation();
  // the seller sees his agency on its orders, never its agents
  const who = useAgentName();
  const q = useRpc('orders.get', { id }, { placeholderData: undefined });
  const ev = useRpc('orders.events', { id }, { placeholderData: undefined });
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.modal-wrap') && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const o = q.data;
  return (
    <>
      <div className="drawer-scrim" onClick={onClose} />
      <aside className="drawer oc-drawer" role="dialog" aria-modal="true" aria-label={o?.ref ?? ''}>
        <div className="drawer-head">
          <div className="grow">
            {o && (
              <>
                <div className="ord-head">
                  <span className="ord-ref ltr">{o.ref}</span>
                  <span className={`badge t-${o.confStatus === 'no_answer' ? 'mid' : CONF_TONE[o.confStatus]}`}>{confLabel(t, o)}</span>
                  {o.followStatus ? <StatusBadge kind="follow" status={o.followStatus} sub={o.subStatus} /> : <span className="muted">—</span>}
                  {o.possibleDuplicate && <DoublonFlag o={o} label={t('orders.flag.dup')} />}
                  {o.blacklisted && <span className="flag">{t('orders.flag.black')}</span>}
            <TrustFlags o={o} />
                </div>
                <div className="muted small">
                  {t('orders.card.created', { when: when(o.createdAt) })} · {t(`status.channel.${o.channel}`)}
                  {o.awareness && <span className="badge t-warn" title={o.promoCode ?? ''}> 🎁 {t('orders.awareness')}{o.promoCode ? ` · ${o.promoCode}` : ''}</span>}
                  {who.conf(o) ? ` · ${t('orders.card.agent', { name: who.conf(o) })}` : ''}
                </div>
              </>
            )}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
            <Icon name="x" />
          </button>
        </div>
        <div className="drawer-body">{q.error ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : !o ? <Loading /> : <Body o={o} events={ev.data} onClose={onClose} />}</div>
      </aside>
    </>
  );
}

function Body({ o, events, onClose }: { o: Order; events?: OrderEvent[]; onClose: () => void }) {
  const { t } = useTranslation();
  const isPhone = useIsPhone();
  const { has, session } = useSession();
  const qc = useQueryClient();
  const look = useRpc('orders.lookups', {}, { staleTime: 5 * 60_000 });
  const limits = useRpc('orders.uiMeta', {}, { staleTime: 60_000 });
  const users = useRpc('users.list', {}, { staleTime: 5 * 60_000 });
  const hist = useRpc('customers.history', { id: o.customerId }, { enabled: has('confirmation', 'suivi'), placeholderData: undefined });
  const [panel, setPanel] = useState<Panel>(null);
  const [showHist, setShowHist] = useState(false);
  const [busy, setBusy] = useState(false);
  const [askDelete, setAskDelete] = useState(false);
  // the company's own label (a parcel sent to it), opened in a new tab
  const printer = useLabelPrinter();
  const companies = look.data?.companies ?? [];
  const company = companies.find((c) => c.id === o.companyId);
  const apiKind = !!company && API_KINDS.includes(company.kind);
  const sent = !!o.tracking && apiKind;
  const shipped = SHIPPED.includes(o.followStatus);
  const roles = session!.roles;

  const refresh = () => qc.invalidateQueries();
  /** `undoable`: a status change — its message carries « ↶ Annuler » */
  const run = async (fn: () => Promise<unknown>, ok?: string, undoable = false) => {
    setBusy(true);
    try {
      await fn();
      if (ok && undoable) toastUndo(ok, [o.id], refresh);
      else if (ok) toast(ok, 'ok');
      setPanel(null);
      refresh();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'bad');
    } finally {
      setBusy(false);
    }
  };
  const optional = async (name: string, input: unknown, ok: (d: any) => string | null, fail: (m: string) => string) => {
    setBusy(true);
    const r = await callOptional(name, input);
    setBusy(false);
    if (r.ok) {
      const m = ok(r.data);
      if (m) toast(m, 'ok');
      refresh();
    } else toast(fail(r.error), 'bad');
    return r;
  };
  const send = () =>
    optional(
      'delivery.send',
      { ids: [o.id] },
      (d) => {
        const res = (d?.results ?? []) as { ok: boolean; error?: string }[];
        const bad = res.filter((x) => !x.ok);
        if (bad.length) {
          toast(`${t('orders.bulk.notSent', { count: bad.length })} : ${bad[0].error ?? ''}`, 'bad');
          return null;
        }
        return t('orders.bulk.sent', { count: res.length || 1 });
      },
      (m) => t('orders.bulk.unavailable', { msg: m }),
    );

  const followChoices = (FOLLOW_STATUSES as readonly FollowStatus[]).filter((s) => s !== o.followStatus && canSetFollow(roles, s));
  const userName = (v: string | null) => (v ? users.data?.find((u) => String(u.id) === v)?.name ?? v : '—');
  const companyName = (v: string | null) => (v ? companies.find((c) => String(c.id) === v)?.name ?? v : '—');

  const actions: ReactNode[] = [];
  if (has('confirmation', 'suivi') && !shipped && (rightOn('act:orders.customer') || rightOn('act:orders.items')))
    actions.push(
      <button key="edit" className="btn small" onClick={() => openOrderForm({ orderId: o.id, onSaved: (id) => openOrder(id) })}>
        {t('orders.card.edit')}
      </button>,
    );
  if (has('confirmation') && !shipped)
    actions.push(
      <select
        key="conf"
        className="oc-sel"
        value=""
        aria-label={t('orders.card.changeConf')}
        onChange={(e) => {
          const s = e.target.value as ConfStatus;
          if (!s) return;
          if (s === 'confirmed' && !o.commune && !o.isStopdesk) {
            toast(t('orders.card.needAddress'), 'bad');
            return;
          }
          if (CONF_NEEDS_DATE.includes(s) || CONF_NEEDS_REASON.includes(s) || (s === 'no_answer' && (messageAttempt(o.attempts, limits.data?.messageAtTry ?? 3) || finalAttempt(o.attempts, limits.data?.cancelAfterNoAnswer ?? 0)))) setPanel({ kind: 'conf', status: s });
          // « Doublon »: the agent compares and chooses in its window (it confirms there)
          else if (s === 'confirmed' && o.possibleDuplicate) askDoublon(o);
          else if (s === 'confirmed' || s === 'no_stock') askRisk(o).then((ok) => {
              if (ok) run(() => rpc('orders.setConf', { ids: [o.id], status: s }), t(`status.conf.${s}`), true);
            });
          else run(() => rpc('orders.setConf', { ids: [o.id], status: s }), t(`status.conf.${s}`), s !== 'busy');
        }}
      >
        <option value="">{t('orders.card.changeConf')}</option>
        {CONF_CHOICES.filter((s) => (s !== o.confStatus || s === 'no_answer' || s === 'busy') && (rightOn('act:orders.cancel') || !CONF_DONE_BAD.includes(s))).map((s) => (
          <option key={s} value={s}>
            {t(`status.conf.${s}`)}
          </option>
        ))}
      </select>,
    );
  if (has('confirmation', 'suivi', 'depot') && o.confStatus === 'confirmed' && ['to_prepare', 'prepared', 'failed'].includes(o.followStatus ?? '') && !sent)
    actions.push(
      <button key="co" className="btn small primary" onClick={() => setPanel({ kind: 'company' })}>
        {o.companyId ? t('orders.card.changeCompany') : t('orders.card.chooseCompany')}
      </button>,
    );
  // (a « Swappé » order: its parcel went to another customer, there is nothing to send — the server refuses it too)
  if (has('suivi', 'depot') && apiKind && !sent && o.confStatus === 'confirmed' && o.subStatus !== SUB_SWAP_OUT && rightOn('act:orders.send'))
    actions.push(
      <button key="send" className="btn small ok" disabled={busy} onClick={send}>
        {t('orders.card.sendTo', { name: company!.name })}
      </button>,
    );
  if (sent && has('suivi', 'depot')) {
    actions.push(
      <button key="label" className="btn small" disabled={busy || printer.busy} onClick={() => printer.printOne(o)}>
        {t('orders.card.label')}
      </button>,
      <button
        key="st"
        className="btn small"
        disabled={busy}
        onClick={() => optional('delivery.sync', { ids: [o.id] }, (d) => (d?.changed ? t('orders.card.updated') : t('orders.card.noChange')), (m) => t('orders.syncUnavailable', { msg: m }))}
      >
        {t('orders.card.statusAt', { name: company!.name })}
      </button>,
    );
    if (has('suivi') && ['to_prepare', 'prepared', 'shipped'].includes(o.followStatus ?? '') && rightOn('act:orders.parcelCancel'))
      actions.push(
        <button key="cx" className="btn small danger ghost" onClick={() => setPanel({ kind: 'cancelParcel' })}>
          {t('orders.card.cancelParcel')}
        </button>,
      );
  }
  if ((CONF_CONFIRMED as readonly string[]).includes(o.confStatus) && followChoices.length && (has('suivi', 'depot') || roles.includes('livreur')))
    actions.push(
      <select
        key="follow"
        className="oc-sel"
        value=""
        aria-label={t('orders.card.changeFollow')}
        onChange={(e) => {
          const s = e.target.value as FollowStatus;
          if (!s) return;
          // a finished order (livrée, retournée…) only changes with a reason: the panel asks for it
          const finished = !!o.followStatus && o.followStatus !== 'cancelled' && FOLLOW_FINAL.includes(o.followStatus);
          if (finished || ['failed', 'returning', 'alert', 'lost'].includes(s)) setPanel({ kind: 'follow', status: s });
          else run(() => rpc('orders.setFollow', { ids: [o.id], status: s }), t(`status.follow.${s}`), true);
        }}
      >
        <option value="">{t('orders.card.changeFollow')}</option>
        {followChoices.map((s) => (
          <option key={s} value={s}>
            {t(`status.follow.${s}`)}
          </option>
        ))}
      </select>,
    );
  actions.push(
    <button key="note" className="btn small" onClick={() => setPanel({ kind: 'note' })}>
      {t('orders.card.note')}
    </button>,
  );
  if (has('confirmation', 'suivi') && rightOn('act:orders.blacklist'))
    actions.push(
      <button
        key="bl"
        className={`btn small ${o.blacklisted ? '' : 'warn'}`}
        disabled={busy}
        onClick={() => (o.blacklisted ? run(async () => blacklistToast(t, await rpc('customers.setBlacklist', { id: o.customerId, on: false }), t('orders.card.blOff'))) : setPanel({ kind: 'blacklist' }))}
      >
        {o.blacklisted ? t('orders.card.unblacklist') : t('orders.card.blacklist')}
      </button>,
    );
  if (has('confirmation', 'suivi') && (FOLLOW_DELIVERED as readonly string[]).includes(o.followStatus ?? ''))
    actions.push(
      <button key="ex" className="btn small" onClick={() => (closeModal(), startTicketFor(o.id))}>
        {t('orders.card.exchange')}
      </button>,
    );
  if (o.isExchange)
    actions.push(
      o.savRef ? (
        <TicketTag key="exc" savRef={o.savRef} />
      ) : (
        <span key="exc" className="chip">
          {t('orders.card.exchangeOf', { ref: o.originalOrderId ? `#${o.originalOrderId}` : '' })}
        </span>
      ),
    );
  actions.push(
    <button key="print" className="btn small" onClick={() => printOrder(t, o, look.data?.shopName ?? '', look.data?.logo ?? null)}>
      {t('orders.card.print')}
    </button>,
  );
  // the administrator deletes an order that never left (the server checks again: no SAV ticket, claim or exchange)
  const deletable = !!session?.isAdmin && !o.isExchange && (!o.followStatus || o.followStatus === 'cancelled' || (o.followStatus === 'to_prepare' && !o.tracking));

  const tpl = look.data?.whatsappTemplate ?? '';
  const wa = waHref(o.phone, tpl, { nom: o.customerName, boutique: look.data?.shopName ?? '', ref: o.ref });
  const h = hist.data?.customer;

  return (
    <>
      <UndoBar o={o} refresh={refresh} />
      {session?.isAdmin && (session.shop?.kind ?? 'store') === 'store' && !o.isExchange && <AgencyRouting key={o.id} orderId={o.id} />}
      <div className="statusbar oc-acts">
        {actions}
        {deletable && (
          <button key="delete" type="button" className="btn small danger ghost oc-del" disabled={busy} onClick={() => setAskDelete(true)}>
            <Icon name="trash" /> {t('orders.card.delete')}
          </button>
        )}
      </div>
      {askDelete && (
        <Modal
          title={t('orders.card.deleteT', { ref: o.ref })}
          onClose={() => setAskDelete(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setAskDelete(false)}>
                {t('orders.undo.no')}
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={busy}
                onClick={() => {
                  setAskDelete(false);
                  run(async () => {
                    await rpc('orders.delete', { ids: [o.id] });
                    onClose();
                  }, t('orders.card.deleted'));
                }}
              >
                <Icon name="trash" /> {t('orders.card.deleteOk')}
              </button>
            </>
          }
        >
          <p>{t('orders.card.deleteAsk')}</p>
        </Modal>
      )}
      {panel && (
        <ActionPanel
          o={o}
          panel={panel}
          busy={busy}
          companies={companies}
          onCancel={() => setPanel(null)}
          run={run}
          onSendAfter={async () => {
            await send();
          }}
        />
      )}

      <section className="card">
        <h3>{t('orders.card.client')}</h3>
        {o.phoneHidden ? (
          // 3 days after the order is over, only the seller and the admins see the number (owner, 25 Nov 2026)
          <div className="phone-row">
            <PhoneOf o={o} className="phone-big" />
            <span className="muted small">{t('orders.phoneHiddenS')}</span>
          </div>
        ) : (
          <div className="phone-row">
            <span className="phone-big ltr">{o.phone}</span>
            <a className="btn small primary" href={telHref(o.phone)} onClick={() => has('confirmation', 'suivi') && rpc('orders.logCall', { id: o.id }).catch(() => {})}>
              {t('orders.card.call')}
            </a>
            <a className="btn small" href={wa} target="_blank" rel="noopener noreferrer">
              {t('orders.card.message')}
            </a>
          </div>
        )}
        {o.phone2 && (
          <div className="phone-row">
            <span className="ltr">{o.phone2}</span>
            <a className="btn small" href={telHref(o.phone2)}>
              {t('orders.card.call')}
            </a>
          </div>
        )}
        <dl className="kv">
          <dt>{t('orders.card.name')}</dt>
          <dd>{o.customerName || '—'}</dd>
          <dt>{t('orders.card.address')}</dt>
          <dd>{[wilaya(o.wilayaId), o.commune, o.address].filter(Boolean).join(' · ') || '—'}</dd>
          {o.isStopdesk && (
            <>
              <dt>{t('orders.card.desk')}</dt>
              <dd>{t('common.yes')}</dd>
            </>
          )}
        </dl>
        {h && featureIsOn('marketing/campagnes') && <WaOffers customerId={h.id} state={h.waOffers} />}
        {h && (
          <div className="oc-score">
            <ScoreCard s={h.score} compact />
          </div>
        )}
        {h && h.orders > 1 && (
          <>
            <div className={h.returned > 0 ? 'badbox' : 'okbox'} style={{ marginTop: 10, cursor: 'default' }}>
              {t('orders.card.history', { orders: h.orders, delivered: h.delivered, returned: h.returned, cancelled: h.cancelled })}
            </div>
            <button type="button" className="linkish oc-histmore" onClick={() => setShowHist((v) => !v)} aria-expanded={showHist}>
              {showHist ? t('orders.card.historyLess') : t('orders.card.historyMore', { n: hist.data?.orders.length ?? h.orders })}
              <Icon name="chevron" className={showHist ? 'flip' : ''} />
            </button>
            {showHist && (
              <ul className="oc-hist">
                {(hist.data?.orders ?? []).map((x) => (
                  <li key={x.id}>
                    <button type="button" className={x.id === o.id ? 'on' : ''} disabled={x.id === o.id} onClick={() => openOrder(x.id)}>
                      <span className="oc-hist-top">
                        <b className="ltr">{x.ref}</b>
                        <span className="muted small">{when(x.createdAt)}</span>
                        {x.id === o.id && <span className="chip">{t('orders.card.historyThis')}</span>}
                        <span className="grow" />
                        <span className="ltr">{da(x.total)}</span>
                      </span>
                      <span className="oc-hist-items small">{[x.itemsText, x.variantsText].filter(Boolean).join(' — ')}</span>
                      <span className="oc-hist-st">
                        <StatusBadge kind="conf" status={x.confStatus} />
                        {x.followStatus && <StatusBadge kind="follow" status={x.followStatus} />}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <section className="card">
        <h3>{t('orders.card.products')}</h3>
        <div className="tbl-wrap">
          <table className="tbl oc-items">
            <tbody>
              {o.items.map((i) => (
                <tr key={i.id ?? `${i.productId}-${i.variantId}`}>
                  <td>
                    {i.name}
                    {i.variantTitle ? ` ${i.variantTitle}` : ''}
                    {i.isUpsell && <span className="chip" style={{ marginInlineStart: 6 }}>{t('orders.card.upsell')}</span>}
                  </td>
                  <td className="num ltr">
                    {i.qty} × {da(i.unitPrice)}
                  </td>
                  <td className="num ltr">{da(i.qty * i.unitPrice)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="totals">
          <span className="muted">
            {t('orders.card.sum', { sub: da(o.subtotal), fee: da(o.deliveryFee) })}
            {o.discount ? t('orders.card.sumDiscount', { v: da(o.discount) }) : ''}
          </span>
          <span className="grand">{t('orders.card.toCollect', { v: da(o.total) })}</span>
        </div>
      </section>

      <PathSection o={o} />

      <section className="card">
        <h3>{t('orders.card.delivery')}</h3>
        <dl className="kv">
          <dt>{t('orders.card.company')}</dt>
          <dd>{o.companyName ?? t('orders.card.noCompany')}</dd>
          {o.livreurName && (
            <>
              <dt>{t('orders.card.livreur')}</dt>
              <dd>{o.livreurName}</dd>
            </>
          )}
          <dt>{t('orders.card.tracking')}</dt>
          <dd>
            {/* « Swappé »: the tracking its parcel had at the company (the order itself lost it with the parcel) */}
            <CopyCode code={o.swapOut?.tracking ?? trackOf(o)} />
          </dd>
          {o.swapOut?.toRef && (
            <>
              <dt>{t('orders.card.swapTo')}</dt>
              <dd>
                <button type="button" className="linkish ltr" onClick={() => o.swapOut?.toId && openOrder(o.swapOut.toId)}>
                  {o.swapOut.toRef}
                  {o.swapOut.toTracking ? ` · ${o.swapOut.toTracking}` : ''}
                </button>
              </dd>
            </>
          )}
          {o.extStatus && (
            <>
              <dt>{t('orders.card.extStatus')}</dt>
              <dd>{o.extStatus}</dd>
            </>
          )}
          {o.courierFees && <CourierFeesRow o={o} />}
          {o.pay && (
            <>
              <dt>{t('orders.card.pay')}</dt>
              <dd>
                <span className="px-pay">
                  <span className={`badge t-${PAY_TONE[o.pay.step]}`}>{t(`orders.pay.${o.pay.step}`, { name: o.companyName ?? '' })}</span>
                  {(o.pay.at || o.pay.ref) && <small className="muted">{[o.pay.at ? dateOnly(o.pay.at) : null, o.pay.ref ? t('orders.pay.ref', { ref: o.pay.ref }) : null].filter(Boolean).join(' · ')}</small>}
                </span>
              </dd>
            </>
          )}
          {o.deliveryAttempts > 0 && (
            <>
              <dt>{t('orders.card.attempts')}</dt>
              <dd>{o.deliveryAttempts}</dd>
            </>
          )}
        </dl>
      </section>

      <OrderNotes key={o.id} order={o} />
      {sent && <CourierPanel o={o} phone={isPhone} />}

      <section className="card">
        <h3>{t('orders.card.timeline')}</h3>
        {/* its calls' recordings, for the administrator and the chefs d'équipe (call recording, step 2) */}
        <CallRecordings orderId={o.id} place="card" />
        {!events ? (
          <Loading />
        ) : (
          <ul className="timeline">
            {[...events].reverse().map((e) => (
              <li key={e.id}>
                <span className="t">{when(e.at)}</span>
                <span>
                  {eventText(t, e, userName, companyName)}
                  {e.userName ? (
                    <span className="muted"> — {e.userName}</span>
                  ) : (
                    // what Pilotix did by itself (a landing page, a webhook, the courier's statuses): its mark, never a person
                    pilotixLine(e) && (
                      <>
                        <span className="muted"> — </span>
                        <span className="muted px-by">
                          <PilotixMark />
                          {t('orders.path.maker.pilotix')}
                        </span>
                      </>
                    )
                  )}
                  {e.note && <div className="muted">{e.note}</div>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function eventText(t: (k: string, o?: any) => string, e: OrderEvent, user: (v: string | null) => string, company: (v: string | null) => string): string {
  const conf = (v: string | null) => (v ? t(`status.conf.${v}`, { defaultValue: v }) : '');
  const fol = (v: string | null) => (v ? t(`status.follow.${v}`, { defaultValue: v }) : '');
  switch (e.kind) {
    case 'created':
      return t('orders.card.ev.created');
    case 'call':
      return e.toValue === 'busy' ? t('status.conf.busy') : t('orders.card.ev.call');
    case 'conf_status':
      // (« Occupé » on a « Nouvelle » order: « Nouvelle → Occupé · Tentative 01 », not « Pas de réponse »; a « Rappel »:
      // « → À rappeler · demain 10:00 · Tentative 02 »)
      return t('orders.card.ev.conf_status') + (e.fromValue ? `${conf(e.fromValue)} → ` : '') +
        (e.busyTry
          ? `${conf('busy')} · ${t('confirmation.try', { n: String(e.busyTry).padStart(2, '0') })}`
          : e.callbackTry
            ? `${conf('callback')} · ${callWhen(e.callbackTry.at)} · ${t('confirmation.try', { n: String(e.callbackTry.n).padStart(2, '0') })}`
            : conf(e.toValue));
    case 'follow_status':
      return t('orders.card.ev.follow_status') + (e.fromValue ? `${fol(e.fromValue)} → ` : '') + fol(e.toValue);
    case 'assign':
      return `${t('orders.card.ev.assign')} : ${user(e.toValue)}`;
    case 'undo': {
      const lab = e.undo?.area === 'follow' ? fol : conf;
      return t('orders.card.ev.undo', { what: lab(e.fromValue), back: lab(e.toValue), by: e.undo?.by ?? t('orders.undo.system') });
    }
    case 'rotate':
      return `${t('orders.card.ev.rotate')} : ${user(e.fromValue)} → ${user(e.toValue)}`;
    case 'company':
      return `${t('orders.card.ev.company')} : ${e.fromValue ? `${company(e.fromValue)} → ` : ''}${company(e.toValue)}`;
    case 'sub_status':
      return t('orders.card.ev.sub_status') + (e.toValue ?? '—');
    case 'suivi_stuck':
      return e.note ?? t('orders.card.ev.suivi_stuck');
    case 'suivi_swap':
      // « Envoyer au Swap » (the owner, 12 Dec 2026): sent to Suivi › Swap by the team, with its reason
      return t('orders.card.ev.suivi_swap', { m: e.note ?? '' });
    case 'suivi_motif':
      return t(`orders.card.ev.motif_${e.fromValue === 'lost' ? 'lost' : 'resolved'}`, { m: e.note ?? e.toValue ?? '' });
    case 'chat': {
      // Pilot Automations: what was sent to the customer (channel → case), or the customer's answer
      if (!e.fromValue) return t('orders.card.ev.chat');
      const via = t(`notify.via.${e.fromValue}`, { defaultValue: e.fromValue });
      return e.toValue === 'reply' ? t('notify.ev.reply', { via }) : t('notify.ev.sent', { via, kind: t(`notify.kind.${e.toValue}`, { defaultValue: e.toValue ?? '' }) });
    }
    default:
      return t(`orders.card.ev.${e.kind}`, { defaultValue: e.kind });
  }
}

/**
 * « ↶ Annuler » the last status change (confirmation or delivery): who made it and when; what going back will do,
 * said before it is done. Shown when this person may undo it, or — the last 24 h — why they cannot.
 */
function UndoBar({ o, refresh }: { o: Order; refresh: () => void }) {
  const { t } = useTranslation();
  const q = useRpc('orders.lastChange', { id: o.id }, { placeholderData: undefined });
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const c = q.data;
  if (!c || !c.to) return null;
  const recent = Date.now() - Date.parse(c.at) < 24 * 3_600_000;
  // a swap made in Pilotix alone: « Annuler le swap » stays offered (a wrong swap can be seen days later)
  if (c.why && !c.swapUndo && (!recent || c.why === 'nothing' || c.why === 'moved')) return null;
  const lab = (s: string | null) => (s ? t(`status.${c.area === 'follow' ? 'follow' : 'conf'}.${s}`, { defaultValue: s }) : '—');
  const what = lab(c.to);
  const fx = (e: (typeof c.effects)[number]) =>
    e.k === 'back' ? t('orders.undo.fx.back', { s: t(`status.${e.area === 'follow' ? 'follow' : 'conf'}.${e.s}`, { defaultValue: e.s }) }) : t(`orders.undo.fx.${e.k}`, { n: 'n' in e ? e.n : 0 });
  const go = async () => {
    setBusy(true);
    try {
      await rpc('orders.undo', { id: o.id, eventId: c.eventId });
      dropActions();
      toast(t('orders.undo.done'), 'ok');
      setAsk(false);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'bad', 6000);
    } finally {
      setBusy(false);
      refresh();
    }
  };
  return (
    <div className={`oc-undo${c.why && !c.swapUndo ? ' off' : ''}`}>
      <Icon name="undo" />
      <span className="oc-undo-t">
        <b>{t('orders.undo.last', { what })}</b>
        <small>
          {c.by ?? t('orders.undo.system')} · {when(c.at)}
        </small>
        {c.why && !c.swapUndo && <small className="oc-undo-why">{t(`orders.undo.why.${c.why}`, { by: c.by ?? t('orders.undo.system'), holder: c.holder ?? '' })}</small>}
        {c.swapUndo && <small className="oc-undo-why">{t('suivi.unswap.why')}</small>}
      </span>
      {c.swapUndo && <UnswapButton id={o.id} onDone={refresh} />}
      {!c.why && (
        <button type="button" className="btn small" disabled={busy} onClick={() => setAsk(true)}>
          ↶ {t('orders.undo.do')}
        </button>
      )}
      {ask && (
        <Modal
          title={t('orders.undo.askT', { what })}
          onClose={() => setAsk(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setAsk(false)}>
                {t('orders.undo.no')}
              </button>
              <button type="button" className="btn primary" disabled={busy} onClick={go}>
                ↶ {t('orders.undo.yes')}
              </button>
            </>
          }
        >
          <p className="muted">{t('orders.undo.askBy', { by: c.by ?? t('orders.undo.system'), when: when(c.at) })}</p>
          <ul className="oc-undo-fx">
            {c.effects.map((e, k) => (
              <li key={k}>{fx(e)}</li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}

/** The small step shown under the action bar (date, reason, company, note…), instead of a browser prompt. */
function ActionPanel({ o, panel, busy, companies, onCancel, run, onSendAfter }: {
  o: Order;
  panel: Exclude<Panel, null>;
  busy: boolean;
  companies: { id: number; name: string; kind: string; active: boolean }[];
  onCancel: () => void;
  run: (fn: () => Promise<unknown>, ok?: string, undoable?: boolean) => Promise<void>;
  onSendAfter: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [date, setDate] = useState(() => {
    if (panel.kind === 'conf' && panel.status === 'callback') return toLocalInput(Date.now() + 2 * 3_600_000);
    return `${toLocalInput(Date.now() + 86_400_000).slice(0, 10)}T10:00`;
  });
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [messageError, setMessageError] = useState('');
  const limits = useRpc('orders.uiMeta', {}, { staleTime: 60_000 });
  const [co, setCo] = useState<string>(o.companyId ? String(o.companyId) : '');
  const [sendNow, setSendNow] = useState(true);
  const coKind = companies.find((c) => String(c.id) === co)?.kind;
  const reasons = useMemo(() => {
    if (panel.kind === 'conf' && panel.status === 'cancelled') return CANCEL_REASONS.map((r) => t(`status.cancelReason.${r}`));
    if (panel.kind === 'conf' && panel.status === 'fake') return FAKE_REASONS.map((r) => t(`status.fakeReason.${r}`));
    if (panel.kind === 'follow' && panel.status === 'failed') return FAIL_REASONS.map((r) => t(`status.failReason.${r}`));
    if (panel.kind === 'follow' && panel.status === 'returning') return RETURN_REASONS.map((r) => t(`status.returnReason.${r}`));
    return [];
  }, [panel, t]);

  let title = '';
  let body: ReactNode = null;
  let submit: (() => void) | null = null;
  let okLabel = t('common.save');
  let danger = false;
  if (panel.kind === 'conf') {
    title = `${t(`status.conf.${panel.status}`)} — ${o.ref}`;
    const needsDate = CONF_NEEDS_DATE.includes(panel.status);
    const needsWhy = CONF_NEEDS_WHY.includes(panel.status);
    const cancelling = panel.status === 'no_answer' && finalAttempt(o.attempts, limits.data?.cancelAfterNoAnswer ?? 0);
    const needsMessage = panel.status === 'no_answer' && (messageAttempt(o.attempts, limits.data?.messageAtTry ?? 3) || cancelling);
    if (needsMessage && o.phone) return <AttemptMessageLock
      phone={o.phone} orderId={o.id} message={note} onMessage={setNote} cancelling={cancelling} busy={busy} error={messageError}
      onFinish={({ text, channel, reorderToken }) => {
        setMessageError('');
        void run(async () => {
          try {
            return await rpc('orders.setConf', { ids: [o.id], status: 'no_answer', note: text, messageSentVia: channel, reorderToken });
          } catch (error) {
            setMessageError(error instanceof Error ? error.message : t('common.error'));
            throw error;
          }
        }, t('status.conf.no_answer'), true);
      }} />;
    body = (
      <>
        {needsDate && (
          <Field label={t(`orders.card.when.${panel.status}`)}>
            <input type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} required />
          </Field>
        )}
        {reasons.length > 0 && (
          <Field label={t('orders.card.cancelReason')}>
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">{t('orders.card.choose')}</option>
              {reasons.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </Field>
        )}
        {needsWhy ? (
          // a cancel or a fake says why, in a few words (the owner, 1 Dec 2026)
          <WhyBox fake={panel.status === 'fake'} note={note} onNote={setNote} max={ORDER_LIMITS.statusNoteMax} />
        ) : (
          <Field label={t('common.note')}>
            <input value={note} maxLength={ORDER_LIMITS.statusNoteMax} onChange={(e) => setNote(e.target.value)} placeholder={needsDate ? t('orders.card.notePh') : t('orders.card.detail')} />
          </Field>
        )}
      </>
    );
    danger = !needsDate && !needsMessage;
    okLabel = needsDate ? t('common.save') : t(`status.conf.${panel.status}`);
    submit = () => {
      if (reasons.length && !reason) return toast(t('orders.card.cancelReason'), 'bad');
      if (needsWhy && !whyOk(note)) return toast(t('confirmation.d6.whyNeed', { n: WHY_MIN_WORDS }), 'bad');
      if (needsMessage) return toast(t('confirmation.attemptMessageOneOrder'), 'bad');
      const r = reason || (CONF_NEEDS_REASON.includes(panel.status) ? note.trim() || t(`status.conf.${panel.status}`) : null);
      run(() => rpc('orders.setConf', { ids: [o.id], status: panel.status, nextCallAt: needsDate ? fromLocalInput(date) : null, reason: r, note: reason ? note.trim() || null : null }), t(`status.conf.${panel.status}`), true);
    };
  } else if (panel.kind === 'follow') {
    title = `${t(`status.follow.${panel.status}`)} — ${o.ref}`;
    body = (
      <>
        {reasons.length > 0 && (
          <Field label={t('orders.card.reason')}>
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">{t('orders.card.choose')}</option>
              {reasons.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </Field>
        )}
        <Field label={t('common.note')}>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('orders.card.detail')} />
        </Field>
      </>
    );
    submit = () => {
      const finished = !!o.followStatus && o.followStatus !== 'cancelled' && FOLLOW_FINAL.includes(o.followStatus);
      if (finished && !reason && !note.trim()) return toast(t('orders.card.finishedReason'), 'bad');
      run(() => rpc('orders.setFollow', { ids: [o.id], status: panel.status, reason: reason || null, note: note.trim() || null }), t(`status.follow.${panel.status}`), true);
    };
  } else if (panel.kind === 'company') {
    title = t('orders.card.companyTitle');
    okLabel = t('orders.card.assign');
    body = (
      <>
        <Field label={t('orders.card.companyField')}>
          <select value={co} onChange={(e) => setCo(e.target.value)}>
            <option value="">{t('orders.card.choose')}</option>
            {companies
              .filter((c) => c.active)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        </Field>
        {coKind && API_KINDS.includes(coKind) && (
          <label className="check">
            <input type="checkbox" checked={sendNow} onChange={(e) => setSendNow(e.target.checked)} />
            {t('orders.card.sendNow')}
          </label>
        )}
      </>
    );
    submit = () => {
      if (!co) return;
      run(async () => {
        await rpc('orders.assignCompany', { ids: [o.id], companyId: Number(co) });
        if (coKind && API_KINDS.includes(coKind) && sendNow) await onSendAfter();
      }, t('orders.bulk.assigned', { count: 1 }));
    };
  } else if (panel.kind === 'note') {
    title = t('orders.card.addNote');
    okLabel = t('orders.card.add');
    body = (
      <Field label={t('common.note')}>
        <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
      </Field>
    );
    submit = () => note.trim() && run(() => rpc('orders.note', { id: o.id, note: note.trim() }), t('orders.card.noteSaved'));
  } else if (panel.kind === 'blacklist') {
    title = `${t('orders.card.blacklist')} — ${o.phone}`;
    okLabel = t('orders.card.blacklist');
    danger = true;
    body = (
      <Field label={t('orders.card.blReason')}>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('orders.card.blReasonPh')} autoFocus />
      </Field>
    );
    submit = () => run(async () => blacklistToast(t, await rpc('customers.setBlacklist', { id: o.customerId, on: true, reason: note.trim() || null }), t('orders.card.blOn')));
  } else if (panel.kind === 'cancelParcel') {
    const name = o.companyName ?? '';
    title = `${t('orders.card.cancelParcel')} ${o.tracking ?? ''} ?`;
    okLabel = t('orders.card.cancelParcel');
    danger = true;
    body = <p className="muted">{t('orders.card.cancelConfirm', { co: name })}</p>;
    submit = () =>
      run(async () => {
        const r = await callOptional('delivery.cancel', { orderId: o.id });
        if (!r.ok) throw new Error(t('orders.bulk.unavailable', { msg: r.error }));
        const first = (r.data?.results ?? [])[0];
        if (first && !first.ok) throw new Error(first.error);
      }, t('orders.card.cancelled', { co: name }));
  }

  return (
    <section className="card" style={{ borderColor: 'var(--navy)' }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit?.();
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        <h3 style={{ margin: 0 }}>{title}</h3>
        {body}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn small" onClick={onCancel}>
            {t('orders.card.back')}
          </button>
          <button type="submit" className={`btn small ${danger ? 'danger' : 'primary'}`} disabled={busy}>
            {okLabel}
          </button>
        </div>
      </form>
    </section>
  );
}

/** The agent asked during the call: the customer wants the shop's offers on WhatsApp (Marketing › Campagnes). */
function WaOffers({ customerId, state }: { customerId: number; state: 'yes' | 'stop' | null }) {
  const { t } = useTranslation();
  const save = useAction('campaigns.optin', { onDone: (r) => toast(r.on ? t('orders.card.waOffersOn') : t('orders.card.waOffersOff'), 'ok') });
  return (
    <label className={`oc-offers ${state === 'yes' ? 'on' : ''}`}>
      <input type="checkbox" checked={state === 'yes'} disabled={save.isPending} onChange={(e) => save.mutate({ customerId, on: e.target.checked })} />
      <span>
        {t('orders.card.waOffers')}
        {state === 'stop' && <small>{t('orders.card.waOffersStop')}</small>}
      </span>
    </label>
  );
}
