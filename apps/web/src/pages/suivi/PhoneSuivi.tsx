import { parcelKey, type ParcelRow } from './index';
import { OrderNotes } from '../orders/OrderNotes';
// Suivi on phones: each parcel as a card with its journey (Expédiée › En route › the alert › Livrée);
// a tap opens the parcel full screen: the alert and what to do, call / message, the open réclamation,
// the order, the journey with the notes — and at the bottom the actions and a note field that is always there.
import type { Order, OrderEvent } from '@pilotix/shared';
import { ORDER_LIMITS } from '@pilotix/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/backend';
import { da, when, wilayaName } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { Icon, SwapTag } from '../../ui/kit';
import { CoChip } from '../../ui/CoIcon';
import { Sheet, Tiles } from '../../ui/Sheet';
import { Modal } from '../../ui/modal';
import { StuckChips } from './Stuck';
import { toast } from '../../ui/toast';
import { eventText } from '../orders/OrderCard';
import { ClaimRow, RemindApiModal, SendModal, useTarget } from './Claims';
import { daysSince } from './common';
import { LastCallCell } from '../../ui/LastCallCell';
import { AskCall, AskMsg } from '../confirmation/History';
import { RotateChip } from '../confirmation/Countdown';
import '../confirmation/phone.css';
import './phone.css';
import { ChangeKind, ChangeSheet, CourierPanel, useParcelInfo } from './CourierPanel';
import { ModifyMenu } from './ModifyMenu';
import { useBackLayer } from '../../lib/backLayer';
import { ScoreChip } from '../../ui/clientScore';
import { PhoneOf } from '../../ui/PhoneOf';

export type AlertClock = { kind: 'call' | 'solve'; dueAt: string; left: number; state: 'ok' | 'soon' | 'late' };
export type PExtra = {
  rotateAt?: number | null;
  stuck?: import('./Stuck').StuckInfo | null;
  motif?: { outcome: 'resolved' | 'lost'; label: string } | null;
  clock?: AlertClock | null;
  tries?: AlertTries | null;
  companyKind: string | null;
  livreurPhone: string | null;
  alertReason: string | null;
  claim: PClaim | null;
  /** at least one call saved since the parcel became an alert: « Annuler » opens only then (the owner, 3 Dec 2026) */
  called?: boolean;
} & PSaved;
/** « Commandes sauvées » (the owner, 30 Nov 2026): who saved the order and how (« Relivrer », or a swap from `swapFrom`);
 *  `swapBlock`: ZR would take a swap of it, but the owner's rule says not yet (the customer did not cancel, the calls are
 *  not all made) */
export type PSaved = { savedBy?: string | null; savedHow?: 'relivrer' | 'swap' | null; swapFrom?: string | null; swapBlock?: string | null; msgSent?: boolean };
/** the parcel's last réclamation; `extStatus`: the company's own words for where it stands (ZR: « Traitée »…) */
export type PClaim = { id: number; status: string; createdAt: string; sentAt: string | null; reason?: string; extStatus?: string | null; company?: string | null };

/** Where the parcel is: 0 shipped, 1 on the road, 2 stopped (alert, failed, return…), 3 delivered. */
function stageOf(o: Order): { at: number; stop: boolean } {
  switch (o.followStatus) {
    case 'delivered':
    case 'exchanged':
      return { at: 3, stop: false };
    case 'out_for_delivery':
    case 'in_exchange':
      return { at: 1, stop: false };
    case 'alert':
    case 'failed':
    case 'returning':
    case 'returned':
    case 'lost':
    case 'cancelled':
      return { at: 2, stop: true };
    default:
      return { at: 0, stop: false };
  }
}

/** The company's little badge: its own icon, else its first letters (ui/CoIcon.tsx). */
export function CoBadge({ o, x }: { o: Order; x?: PExtra }) {
  const k = x?.companyKind ?? '';
  const name = o.companyName || o.livreurName || '';
  const short = k === 'own' ? name.slice(0, 2) : name.replace(/express|livraison/gi, '').trim().slice(0, 3);
  return (
    <CoChip companyId={o.companyId} kind={k} className={`pxs-co k-${k || 'other'}`} title={name} aria-label={name}>
      {short.toUpperCase() || '—'}
    </CoChip>
  );
}

export function Journey({ o, label }: { o: Order; label: string | null }) {
  const { t } = useTranslation();
  const s = stageOf(o);
  const steps = [t('suivi.ph.shipped'), t('suivi.ph.onRoad'), s.stop ? label || t(`status.follow.${o.followStatus}`) : t('suivi.ph.attempt'), t('suivi.ph.delivered')];
  return (
    <div className="pxs-jr" aria-label={steps.slice(0, s.at + 1).join(' › ')}>
      <div className="pxs-jl">
        {steps.map((_, i) => (
          <span key={i} className="pxs-js">
            <b className={i < s.at || (i === s.at && !s.stop) ? 'on' : i === s.at && s.stop ? 'al' : ''} />
            {i < 3 && <i className={i < s.at ? 'on' : ''} />}
          </span>
        ))}
      </div>
      <div className="pxs-jt">
        {steps.map((x, i) => (
          <span key={i} className={i === s.at && s.stop ? 'al' : ''}>
            {x}
          </span>
        ))}
      </div>
    </div>
  );
}


/** The parcels as cards; a tap opens one. `act`: the buttons on a card itself (Réclamation on an alert, Swap on a parcel
 *  coming back), usable without opening it. */
export function ParcelCards({ rows, extra, reasonOf, empty, onOpen, act }: { rows: ParcelRow[]; extra: Record<number, PExtra>; reasonOf: (o: Order, x?: PExtra) => string | null; empty: string; onOpen: (order: ParcelRow) => void; act?: (o: ParcelRow) => ReactNode }) {
  const { t } = useTranslation();
  if (!rows.length) return <p className="pxp-empty muted">{empty}</p>;
  return (
    <ul className="pxp-list pxs-list">
      {rows.map((o) => {
        const x = o.seller ? o.extra ?? undefined : extra[o.id];
        const buttons = act?.(o);
        return (
          <li key={parcelKey(o)}>
            <div className="pxs-card" role="button" tabIndex={0} onClick={() => onOpen(o)} onKeyDown={(e) => e.key === 'Enter' && onOpen(o)}>
              <div className="pxs-top">
                <b className="pxp-name">{o.customerName}</b>
                <SwapTag sub={o.subStatus} />
                <SavedTag x={x} />
                {o.clientScore && <ScoreChip s={o.clientScore} short />}
                <CoBadge o={o} x={x} />
              </div>
              <Journey o={o} label={reasonOf(o, x)} />
              <div className="pxs-bot">
                <span>
                  <span className="ltr">{o.tracking || o.ref}</span> · {o.seller && <>{o.seller.name} · </>}{o.items.map((i) => i.name).join(' + ')} · <b className="ltr">{da(o.total)}</b>
                </span>
                <LastCallCell at={o.lastRecordedCallAt} labelled />
              </div>
              {x?.motif && o.followStatus !== 'alert' && (
                <div className="pxs-clk">
                  <MotifChip m={x.motif} />
                  <ClaimAnswer o={o} c={x.claim} />
                </div>
              )}
              {x?.savedHow && (
                <div className="pxs-clk">
                  <SavedChip x={x} />
                </div>
              )}
              {x?.stuck && (
                <div className="pxs-clk">
                  <StuckChips s={x.stuck} />
                </div>
              )}
              {x?.clock && (
                <div className="pxs-clk">
                  <ClockChip c={x.clock} />
                  <TriesChip tr={x.tries} />
                  <RotateChip at={x.rotateAt} />
                </div>
              )}
              {buttons && (
                // its own buttons: they act, they don't open the card
                <div className="pxs-act" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                  {buttons}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** « Appeler · 1 h 20 » / « Régler · 5 h » / « En retard · 40 min »: the alert's clock, in working time. */
export function ClockChip({ c, short }: { c?: AlertClock | null; short?: boolean }) {
  const { t } = useTranslation();
  if (!c) return null;
  const m = Math.abs(c.left);
  const dur = m >= 60 ? t('suivi.clock.h', { h: Math.floor(m / 60), m: String(Math.round(m % 60)).padStart(2, '0') }) : t('suivi.clock.m', { m: Math.max(1, Math.round(m)) });
  // Suivi « Clair » (short): « En retard · 1 h 10 », so the three chips stay on one line of a phone
  const what = c.state === 'late' ? (short ? t('suivi.clair.k.alertes_new.late') : t(`suivi.clock.late_${c.kind}`)) : t(`suivi.clock.${c.kind}`);
  return (
    <span className={`sv-clock ${c.state}`} title={t(`suivi.clock.tip_${c.kind}`)}>
      <Icon name="clock" />
      {what} · <span dir="auto">{dur}</span>
    </span>
  );
}

/** What to do for this alert, from the courier's words. */
export function tipKey(reason: string | null): string {
  const r = (reason ?? '').toLowerCase();
  if (/bureau|stop ?desk|agence/.test(r)) return 'desk';
  if (/commune|desservi|zone/.test(r)) return 'zone';
  if (/num[eé]ro|faux|erron|wrong/.test(r)) return 'number';
  if (/refus|annul|ne veut/.test(r)) return 'refused';
  if (/adresse|introuvable|address/.test(r)) return 'address';
  if (/absent|injoign|r[ée]pond|ferm|[ée]teint/.test(r)) return 'absent';
  return 'other';
}

/** At ZR the fix is one tap: the alert's tip opens the right request (or « Relivrer »: the réclamation to deliver again). */
export const TIP_FIX: Record<string, { change?: ChangeKind; claim?: boolean }> = { number: { change: 'phone' }, desk: { change: 'delivery' }, zone: { change: 'delivery' }, address: { change: 'address' }, absent: { claim: true } };

/** where the office box shows: a parcel still with its company (as core › parcels.ts › OFFICE_WHEN) */
const OFFICE_WHEN: readonly string[] = ['shipped', 'out_for_delivery', 'failed', 'alert', 'returning'];

/** where the livreur's line shows: the parcel with its livreur (out for delivery, a failed try, an alert) */
const LIVREUR_WHEN: readonly string[] = ['out_for_delivery', 'failed', 'alert'];

/** the office box shows this parcel's livreur (ZR, while he has it): the phone's « Chez … » card below then leaves him
 *  out (the owner, 2 Dec 2026: never twice on the phone) */
const livreurInBox = (o: Order, x?: PExtra) => x?.companyKind === 'zr' && LIVREUR_WHEN.includes(o.followStatus ?? '');

/** The company's office holding the parcel, with its phones (the owner, 2 Dec 2026: « when alerting it should give me the
 *  number of the ZR office where it is, to call them », his choice 1), and its livreur with his number (« add livreur
 *  phone number on all screen »): under the customer in the opened alert (Suivi · Clair) and on the phone's parcel page.
 *  ZR only (it gives them); nothing while they are not known. */
export function OfficeBox({ o, x }: { o: Order; x?: PExtra }) {
  const { t } = useTranslation();
  const zr = x?.companyKind === 'zr';
  const info = useParcelInfo(o, zr).data?.info;
  // ZR only (the phone's « Chez … » card reads every company's parcel into the same place: never another company's
  // livreur here), and only a parcel still with it (never once delivered or back at the shop: the server asks only then)
  if (!zr || !OFFICE_WHEN.includes(o.followStatus ?? '')) return null;
  const office = info?.office && (info.office.name || info.office.phones.length) ? info.office : null;
  const lv = info?.livreur && livreurInBox(o, x) ? info.livreur : null;
  if (!office && !lv) return null;
  const co = o.companyName || '';
  const first = office?.phones[0];
  const call = office ? t('suivi.clair.officeCall', { name: office.name || co, phone: first ?? '' }) : '';
  const lvPhone = lv?.phone?.trim() || null;
  // his own office, as « Chez … » showed it, when it is not the parcel's office just above (ZR's names may differ by a
  // space or a capital letter: never the same office twice)
  const sameName = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
  const lvHub = lv?.hub?.trim() && !sameName(lv.hub, office?.name) ? lv.hub.trim() : null;
  return (
    <div className="svc-office">
      {office && (
        <div className="svc-orow">
          <span className="svc-office-ic" aria-hidden="true">
            <Icon name="store" />
          </span>
          <span className="svc-office-tx">
            <small>{t('suivi.clair.office', { co })}</small>
            {office.name && (
              <b>
                <bdi>{office.name}</bdi>
              </b>
            )}
            {office.phones.length > 0 && (
              <span className="svc-office-ph">
                {office.phones.map((ph) => (
                  <a key={ph} className="ltr" href={`tel:${ph}`}>
                    {ph}
                  </a>
                ))}
              </span>
            )}
          </span>
          {first && (
            <a className="svc-ib call" href={`tel:${first}`} aria-label={call} title={call}>
              <Icon name="phone" />
            </a>
          )}
        </div>
      )}
      {lv && (
        <div className="svc-orow">
          <span className="svc-office-ic lv" aria-hidden="true">
            <Icon name="bike" />
          </span>
          <span className="svc-office-tx">
            <small>
              {t('suivi.courier.ph.livreurOf', { name: co })}
              {lvHub ? (
                <>
                  {' · '}
                  <bdi>{lvHub}</bdi>
                </>
              ) : null}
            </small>
            <b>
              <bdi>{lv.name}</bdi>
            </b>
            {lvPhone && (
              <span className="svc-office-ph">
                <a className="ltr" href={`tel:${lvPhone.replace(/\s/g, '')}`}>
                  {lvPhone}
                </a>
              </span>
            )}
          </span>
          {lvPhone && (
            <AskCall phone={lvPhone.replace(/\s/g, '')} className="svc-ib call" label={t('suivi.courier.ph.callLivreur', { name: lv.name })}>
              <Icon name="phone" />
            </AskCall>
          )}
        </div>
      )}
    </div>
  );
}

/** « À faire »: what to do for this alert, from the courier's words, and at ZR the fix in one tap (a modification
 *  request, or `onAgain`: « Relivrer » in Suivi · Clair, the réclamation elsewhere). Used by the phone's parcel page and
 *  by Suivi · Clair's opened alert. */
export function AlertTodo({ o, x, reason, onAgain }: { o: Order; x?: PExtra; reason: string | null; onAgain?: () => void }) {
  const { t } = useTranslation();
  const [change, setChange] = useState<ChangeKind | null | false>(false);
  const zr = useParcelInfo(o, x?.companyKind === 'zr').data;
  if (o.followStatus !== 'alert') return null;
  const tk = tipKey(reason);
  const co = o.companyName || o.livreurName || '';
  const fix = zr?.info ? TIP_FIX[tk] : undefined;
  const fixOk = fix?.claim || (fix?.change && (fix.change === 'phone' ? zr?.info?.canChangePhone : zr?.info?.canModify && !zr.info.pendingChange));
  return (
    <>
      <div className={`pxs-tip${fix && fixOk ? ' act' : ''}`}>
        <p>
          <span aria-hidden="true">💡</span> <b>{t('suivi.ph.todo')}</b> {t(`suivi.ph.tip.${tk}`, { co })}
        </p>
        {fix && fixOk && (!fix.claim || onAgain) && (
          <button type="button" className="pxs-fix" onClick={() => (fix.claim ? onAgain?.() : setChange(fix.change!))}>
            <Icon name={fix.claim ? 'send' : fix.change === 'phone' ? 'phone' : fix.change === 'address' ? 'navigation' : 'building'} />
            {t(`suivi.ph.fix.${tk}`, { co })}
          </button>
        )}
      </div>
      {change !== false && <ChangeSheet o={o} kind={change} onClose={() => setChange(false)} />}
    </>
  );
}

/** The phone's bottom bar: one row up to two buttons, two rows from three (three: the last one takes its whole row). */
const barClass = (n: number) => (n >= 3 ? ` two${n === 3 ? ' odd' : ''}` : '');

/** Suivi · Clair's way on the opened alert (phone): call and WhatsApp in the header, the chips with « Historique », and
 *  at the bottom « Statut » (an alert only, its menu above it), « Relivrer », « Annuler » and « Modifier » (the owner,
 *  1 Dec 2026: the réclamation always goes with « Relivrer », no button of its own). */
export interface ClairPage {
  statusLabel: string;
  menuOpen: boolean;
  onStatus: () => void;
  menu: ReactNode;
  onRelivrer?: () => void;
  /** « Annuler » (it was « Client annule » in the « Statut » menu): who is at fault, then Annulés */
  onCancel?: () => void;
  /** « Recommander » (the owner, 8 Dec 2026): the customer refused the parcel — a new order or a cancel, the fault */
  onReorder?: () => void;
  /** « Livré mais annulé » (the owner, 2 Dec 2026, choice 5): the customer received and paid — its réclamation, then Bloqué */
  onPaid?: () => void;
  onHistory: () => void;
  /** « Modifier »: address, home ↔ bureau, price, phone at the parcel's delivery company */
  modify?: boolean;
}

export interface ParcelAction {
  key: string;
  label: string;
  tone?: 'main' | 'ok' | 'bad';
  run: () => void;
}

export function ParcelPage({ o, x, reason, actions, onClaim, onClose, onSkip, clair }: { o: Order; x?: PExtra; reason: string | null; actions: ParcelAction[]; onClaim?: () => void; onClose: () => void; onSkip?: () => void; clair?: ClairPage }) {
  const { t } = useTranslation();
  // Suivi · Clair's « Statut »: an alert, for who can work it (its menu)
  const clairStatus = !!clair && o.followStatus === 'alert' && !!clair.menu;
  const qc = useQueryClient();
  const meta = useRpc('orders.uiMeta', {}, { staleTime: 5 * 60_000 });
  const names = new Map(Object.entries(meta.data?.names ?? {}));
  const ev = useRpc('orders.events', { id: o.id }, { staleTime: 15_000 });
  const claims = useRpc('suivi.claims', { target: 'all', status: 'open', orderId: o.id });
  const claim = ((claims.data?.rows ?? []) as ClaimRow[])[0] ?? null;
  const upd = useAction('suivi.claimUpdate', { success: t('suivi.rec.updated') });
  const push = useAction('suivi.claimPush', {
    onDone: (c) => toast(c.extId ? t('suivi.rec.apiSent', { ref: c.ref, name: c.companyName ?? '', n: c.extRef ?? '' }) : c.extError ?? t('suivi.rec.apiFailed', { name: c.companyName ?? '' }), c.extId ? 'ok' : 'bad'),
  });
  const sync = useAction('suivi.claimSync', { silent: true });
  const [remindApi, setRemindApi] = useState(false);
  // a claim created at ZR: read back its state and answer when the parcel opens
  const claimExt = claim?.extId ? claim.id : null;
  useEffect(() => {
    if (claimExt) sync.mutate({ id: claimExt });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claimExt]);
  const { target, shop } = useTarget(o, x?.companyKind === 'own');
  const [send, setSend] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // the request to ZR (from its block or from the alert's tip)
  const [change, setChange] = useState<ChangeKind | null | false>(false);
  const zr = useParcelInfo(o, x?.companyKind === 'zr').data;
  const d = daysSince(o.shippedAt);

  // the page behind does not scroll; Échap / the phone's back closes (a sheet above closes first)
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useBackLayer(onClose);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const key = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('dialog[open], .modal-wrap, .pxk-sheet, .svc-menu') && closeRef.current();
    window.addEventListener('keydown', key);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', key);
    };
  }, []);

  const addNote = async () => {
    const v = note.trim();
    if (!v) return;
    setBusy(true);
    try {
      await rpc('orders.note', { id: o.id, note: v, field: 'event' });
      setNote('');
      toast(t('suivi.ph.noteSaved'), 'ok');
      qc.invalidateQueries();
    } catch (e: any) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const user = (v: string | null) => (v ? names.get(v) ?? v : '—');
  const company = (v: string | null) => (v ? names.get(`c${v}`) ?? v : '—');
  const list: OrderEvent[] = ev.data ? [...ev.data].reverse() : [];
  const tk = tipKey(reason);
  const co = o.companyName || o.livreurName || '';
  const fix = zr?.info && o.followStatus === 'alert' ? TIP_FIX[tk] : undefined;
  const fixOk = fix?.claim || (fix?.change && (fix.change === 'phone' ? zr?.info?.canChangePhone : zr?.info?.canModify && !zr.info.pendingChange));
  const waText = t('suivi.ph.waText', { nom: o.customerName, ref: o.ref });
  const claimDays = claim ? Math.floor((Date.now() - Date.parse(claim.createdAt)) / 86_400_000) : 0;

  const section = (title: ReactNode, body: ReactNode, cls = '') => (
    <section className={`pxs-sec ${cls}`}>
      <h4>{title}</h4>
      {body}
    </section>
  );

  return (
    <div className="pxp-order pxs-page" role="dialog" aria-modal="true" aria-label={`${o.ref} · ${o.customerName}`}>
      <header className="pxp-oh">
        <button type="button" className="pxp-back" aria-label={t('common.back')} onClick={onClose}>
          <Icon name="chevl" />
        </button>
        <div className="pxp-ot">
          <b>
            <span className="ltr">{o.ref}</span> · {o.customerName}
          </b>
          <small>
            {o.companyName || o.livreurName || '—'} · <span className="ltr">{o.tracking || '—'}</span>
            {d !== null ? ` · ${t('suivi.ph.since', { n: d })}` : ''}
          </small>
        </div>
        {onSkip && (
          <button type="button" className="pxs-skip" onClick={onSkip}>
            {t('suivi.skipNext')}
          </button>
        )}
        {clair && !o.phoneHidden ? (
          <span className="svc-hd-act">
            <AskCall phone={o.phone} className="svc-ib call" label={`${t('suivi.act.call')} ${o.customerName} ${o.phone}`} onCall={() => rpc('orders.logCall', { id: o.id }).then(() => qc.invalidateQueries(), () => {})}>
              <Icon name="phone" />
            </AskCall>
            <AskMsg order={o} ready={waText} className="svc-ib wa" label={`${t('suivi.ph.message')} ${o.phone}`}>
              <Icon name="message" />
            </AskMsg>
          </span>
        ) : (
          <CoBadge o={o} x={x} />
        )}
      </header>
      {(((x?.clock && o.followStatus === 'alert') || x?.stuck) || clair) && (
        <div className="pxs-clkbar">
          <StuckChips s={x?.stuck} />
          <ClockChip c={x?.clock} short={!!clair} />
          <TriesChip tr={x?.tries} />
          {o.followStatus === 'alert' && <RotateChip at={x?.rotateAt} />}
          {clair && (
            <button type="button" className="sv-clock svc-histchip" onClick={clair.onHistory}>
              <Icon name="history" /> {t('suivi.clair.history')}
            </button>
          )}
        </div>
      )}

      <div className="pxp-ob pxs-ob">
        {/* the alert, where the parcel stopped, and what to do */}
        <section className={`pxs-sec pxs-alert${o.followStatus === 'alert' ? ' on' : ''}`}>
          {reason && (
            <span className="pxs-rs">
              <Icon name="alert" />
              {reason}
              {o.deliveryAttempts > 1 ? ` · ${t('suivi.ph.try', { n: o.deliveryAttempts })}` : ''}
            </span>
          )}
          <Journey o={o} label={reason} />
          <AlertTodo o={o} x={x} reason={reason} onAgain={clair ? clair.onRelivrer : onClaim} />
        </section>
        {/* the ZR office holding the parcel, to call it (the owner, 2 Dec 2026, choice 1) */}
        <OfficeBox o={o} x={x} />

        {/* 3 days after the order is over its number is hidden (only the seller and the admins): no call, no message */}
        {!o.phoneHidden && !clair && <div className="pxs-cm">
          {/* both ask first, phone or WhatsApp / SMS or WhatsApp, like Confirmation */}
          <AskCall phone={o.phone} className="pxs-call" label={`${t('suivi.act.call')} ${o.customerName} ${o.phone}`} onCall={() => rpc('orders.logCall', { id: o.id }).then(() => qc.invalidateQueries(), () => {})}>
            <Icon name="phone" /> {t('suivi.act.call')}
          </AskCall>
          <AskMsg order={o} ready={waText} className="pxs-wa" label={`${t('suivi.ph.message')} ${o.phone}`}>
            <Icon name="message" /> {t('suivi.ph.message')}
          </AskMsg>
        </div>}

        {/* the réclamation: the open one with Relancer / Réglée, or a way to make one */}
        {claim ? (
          <section className="pxs-rc">
            <div className="pxs-rch">
              <Icon name="copy" />
              <b>
                {t('suivi.ph.claim', { ref: claim.ref })} · {claim.companyName || claim.livreurName || '—'}
              </b>
              <span className={`badge ${claimDays >= 2 ? 't-warn' : 't-info'}`}>{t('suivi.ph.waiting', { n: claimDays })}</span>
            </div>
            <p className="xs muted">
              {claim.sentAt ? t('suivi.ph.sentOn', { d: when(claim.sentAt) }) : t('suivi.ph.notSent')}
              {claim.details ? ` · « ${claim.details} »` : ''}
            </p>
            {claim.extId ? (
              <p className="xs pxs-rc-api">
                {t('suivi.rec.apiNo', { name: claim.companyName ?? '', n: claim.extRef || '✓' })}
                {claim.extStatus && ` · ${claim.extStatus}`}
              </p>
            ) : (
              claim.viaApi &&
              claim.extError && (
                <p className="xs pxs-rc-api bad">
                  {t('suivi.rec.apiRefusedShort', { name: claim.companyName ?? '' })} · {claim.extError}
                </p>
              )
            )}
            {claim.extAnswer && (
              <div className="bjr-ans">
                <b>{t('suivi.rec.apiLastAnswer', { name: claim.companyName ?? '' })}</b>
                {claim.extAnswer}
              </div>
            )}
            <div className="pxs-rca">
              {claim.viaApi && !claim.extId && (claim.extError || !claim.sentAt) && (
                <button type="button" className="pxs-chip or" disabled={push.isPending} onClick={() => push.mutate({ id: claim.id })}>
                  <Icon name="send" /> {t(claim.extError ? 'suivi.rec.apiRetry' : 'suivi.rec.apiSend', { name: claim.companyName ?? '' })}
                </button>
              )}
              {claim.extId ? (
                <button type="button" className="pxs-chip" onClick={() => setRemindApi(true)}>
                  <Icon name="chat" /> {t('suivi.rec.apiRemind', { name: claim.companyName ?? '' })}
                </button>
              ) : (
                <button type="button" className="pxs-chip" disabled={!target} onClick={() => setSend(true)}>
                  <Icon name="refresh" /> {t('suivi.act.remind')}
                </button>
              )}
              <button type="button" className="pxs-chip ok" disabled={upd.isPending} onClick={() => upd.mutate({ id: claim.id, status: 'resolved' })}>
                <Icon name="check" /> {t('suivi.ph.resolved')}
              </button>
            </div>
          </section>
        ) : !onClaim || clair ? null : (
          <button type="button" className="pxs-rc pxs-rc0" onClick={onClaim}>
            <Icon name="copy" />
            <span>
              <b>{t('suivi.act.claim')}</b>
              <small>{t('suivi.ph.noClaim')}</small>
            </span>
            <span className="pxs-chip or">+ {t('suivi.ph.create')}</span>
          </button>
        )}

        {/* the parcel at its courier (ZR): journey, livreur (unless the office box above has him), return risk,
            modification requests */}
        <CourierPanel o={o} phone noLivreur={livreurInBox(o, x)} onModify={(k) => setChange(k)} />

        {/* the order */}
        {section(
          <>
            <Icon name="receipt" /> {t('suivi.ph.order', { ref: o.ref })}
          </>,
          <>
            {o.items.map((i, k) => (
              <div key={k} className="pxs-line">
                <span className="pxs-th" aria-hidden="true">
                  <Icon name="package" />
                </span>
                <span className="pxs-ln">
                  <b>{i.name}</b>
                  <small>
                    {i.variantTitle ? `${i.variantTitle} · ` : ''}×{i.qty}
                  </small>
                </span>
                <b className="ltr">{da(i.qty * i.unitPrice)}</b>
              </div>
            ))}
            <div className="pxs-g2">
              <div>
                <small>{t('suivi.col.client')}</small>
                <b>{o.customerName}</b>
                <PhoneOf o={o} />
              </div>
              <div>
                <small>{o.isStopdesk ? t('suivi.ph.desk') : t('suivi.ph.home')}</small>
                <b>
                  {wilayaName(o.wilayaId)}
                  {o.commune ? `, ${o.commune}` : ''}
                </b>
                <span>{o.address || '—'}</span>
              </div>
            </div>
            <div className="pxs-tot">
              <span>
                {da(o.subtotal)} + {t('suivi.ph.fee')} {da(o.deliveryFee)}
                {o.discount ? ` − ${da(o.discount)}` : ''}
              </span>
              <b className="ltr">{da(o.total)}</b>
            </div>
          </>,
        )}

        <OrderNotes key={o.id} order={o} />
        {/* the journey and the notes, newest first (Suivi · Clair: the « Historique » chip) */}
        {!clair && section(
          <>
            <Icon name="history" /> {t('suivi.ph.journey')}
          </>,
          !ev.data ? (
            <p className="muted small">…</p>
          ) : (
            <ol className="pxs-tl">
              {list.map((e) => {
                const isNote = e.kind === 'note';
                const bad = e.kind === 'follow_status' && ['alert', 'failed', 'returning', 'returned', 'cancelled', 'lost'].includes(e.toValue ?? '');
                return (
                  <li key={e.id} className={isNote ? 'nt' : bad ? 'al' : ''}>
                    <b>{isNote ? t('suivi.ph.noteBy', { name: e.userName || '—' }) : eventText(t, e, user, company)}</b>
                    <small>
                      {when(e.at)}
                      {!isNote && e.userName ? ` · ${e.userName}` : ''}
                    </small>
                    {e.note && <q className={isNote ? 'n' : bad ? '' : 'm'}>{e.note}</q>}
                  </li>
                );
              })}
            </ol>
          ),
        )}
      </div>

      {/* Suivi · Clair: « Statut » (its menu above), « Relivrer », « Annuler », « Modifier »; else always there: the actions,
          then the note field */}
      {clair ? (
        // more than two buttons: two rows (« Statut », « Relivrer » over « Annuler », « Modifier »); « Statut » only for who
        // can work it, and no bar at all with nothing to press (the owner, 10 Dec 2026)
        !(clairStatus || clair.onRelivrer || clair.onCancel || clair.modify || clair.onReorder || clair.onPaid) ? null :
        <div className={`pxs-bar svc-pbar${barClass([clairStatus, clair.onRelivrer, clair.onCancel, clair.modify].filter(Boolean).length)}`}>
          {clair.menuOpen && clair.menu}
          {clairStatus && (
            <button type="button" className="svc-stat" aria-haspopup="menu" aria-expanded={clair.menuOpen} onClick={clair.onStatus}>
              {clair.statusLabel} <Icon name="chevron" />
            </button>
          )}
          {clair.onRelivrer && (
            <button type="button" className="svc-reliv" onClick={clair.onRelivrer}>
              <Icon name="refresh" /> {t('suivi.clair.relivrer')}
            </button>
          )}
          {/* « Annuler » only after a call saved in Pilotix (the owner, 3 Dec 2026): greyed with a lock, a tap says why */}
          {clair.onCancel &&
            (o.followStatus === 'alert' && x?.called === false ? (
              <button type="button" className="svc-sec rd locked" aria-disabled onClick={() => toast(t('suivi.clair.cancelLocked'), 'info', 6000)}>
                <Icon name="lock" /> {t('suivi.clair.cancel')}
              </button>
            ) : (
              <button type="button" className="svc-sec rd" onClick={clair.onCancel}>
                <Icon name="xcircle" /> {t('suivi.clair.cancel')}
              </button>
            ))}
          {clair.modify && <ModifyMenu o={o} phone />}
          {/* « Recommander »: its own line, the whole width; locked like « Annuler » until a call (the owner, 8 Dec 2026) */}
          {clair.onReorder &&
            (o.followStatus === 'alert' && x?.called === false ? (
              <button type="button" className="svc-sec rco-btn svc-wide locked" aria-disabled onClick={() => toast(t('suivi.clair.cancelLocked'), 'info', 6000)}>
                <Icon name="lock" /> {t('suivi.reorder.button')}
              </button>
            ) : (
              <button type="button" className="svc-sec rco-btn svc-wide" onClick={clair.onReorder}>
                <Icon name="refresh" /> {t('suivi.reorder.button')}
              </button>
            ))}
          {/* « Livré mais annulé »: its own line under the others, the whole width */}
          {clair.onPaid && (
            <button type="button" className="svc-sec gr svc-wide" onClick={clair.onPaid}>
              <Icon name="checkcircle" /> {t('suivi.clair.paid')}
            </button>
          )}
        </div>
      ) : (
      <div className="pxs-bar">
        {actions.length > 0 && (
          <div className="pxs-acts">
            {actions.map((a) => (
              <button key={a.key} type="button" className={`pxs-chip ${a.tone ?? ''}`} onClick={a.run}>
                {a.label}
              </button>
            ))}
          </div>
        )}
        <form
          className="pxs-comp"
          onSubmit={(e) => {
            e.preventDefault();
            addNote();
          }}
        >
          <input value={note} maxLength={ORDER_LIMITS.orderNoteMax} placeholder={t('suivi.ph.notePh')} aria-label={t('suivi.ph.notePh')} onChange={(e) => setNote(e.target.value)} />
          <button type="submit" className="pxs-send" disabled={busy || !note.trim()} aria-label={t('suivi.ph.addNote')}>
            <Icon name="send" />
          </button>
        </form>
      </div>
      )}
      {change !== false && <ChangeSheet o={o} kind={change} onClose={() => setChange(false)} />}
      {send && claim && target && <SendModal claim={claim} order={o} target={target} shop={shop} again onClose={() => setSend(false)} />}
      {remindApi && claim && <RemindApiModal c={claim} onClose={() => setRemindApi(false)} />}
    </div>
  );
}

const isoDay = (plus: number) => {
  const d = new Date();
  d.setDate(d.getDate() + plus);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** « Traiter » on a phone: what was done in four tiles, the new date in one tap, a note; at ZR a new address goes
 *  straight to ZR as a modification request. */

/** « Client annule » on a phone: what happens to the parcel, then the red button; « Garder » keeps it. */
export type AlertTries = { done: number; need: number; nextAt: string | null };

/**
 * « Client annule » on an alert. After the seller's calls: one tap. Before: the customer himself cancels (always), or
 * « Annuler quand même » with a reason — it shows as « annulé trop tôt » to the managers.
 */
export function CancelSheet({ o, tries, busy, onOk, onClose }: { o: Order; tries?: AlertTries | null; busy: boolean; onOk: (by?: 'client' | 'early', note?: string) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const [early, setEarly] = useState(false);
  const [why, setWhy] = useState('');
  const short = !!tries && tries.done < tries.need;
  const left = short ? tries!.need - tries!.done : 0;
  return (
    <Modal
      sheet
      title={t('suivi.cancelAsk', { ref: o.ref })}
      onClose={onClose}
      footer={
        !short ? (
          <>
            <button type="button" className="btn ghost" onClick={onClose}>
              {t('suivi.ph.keep')}
            </button>
            <button type="button" className="btn danger" disabled={busy} onClick={() => onOk()}>
              <Icon name="x" /> {t('suivi.act.cancel')}
            </button>
          </>
        ) : early ? (
          <>
            <button type="button" className="btn ghost" onClick={() => setEarly(false)}>
              {t('common.back')}
            </button>
            <button type="button" className="btn danger" disabled={busy || why.trim().length < 3} onClick={() => onOk('early', why.trim())}>
              {t('suivi.tries.cancelAnyway')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn ghost" onClick={onClose}>
              {t('suivi.tries.keepCalling')}
            </button>
            <button type="button" className="btn danger" disabled={busy} onClick={() => onOk('client')}>
              {t('suivi.tries.clientSaid')}
            </button>
          </>
        )
      }
    >
      <p className="muted small">
        {o.customerName} · <span className="ltr">{o.tracking || o.ref}</span>
      </p>
      {tries && (
        <div className={`sv-tries ${short ? 'short' : 'ok'}`}>
          <span className="sv-dots" aria-hidden="true">
            {Array.from({ length: tries.need }, (_, k) => (
              <i key={k} className={k < tries.done ? 'on' : ''} />
            ))}
          </span>
          <b>{t('suivi.tries.count', { done: tries.done, need: tries.need })}</b>
          {short && <small>{tries.nextAt ? t('suivi.tries.nextAt', { count: left, at: when(tries.nextAt) }) : t('suivi.tries.left', { count: left })}</small>}
        </div>
      )}
      {short && !early && (
        <>
          <p className="pxk-info">
            <Icon name="info" /> {t('suivi.tries.why')}
          </p>
          <button type="button" className="linklike sv-early" onClick={() => setEarly(true)}>
            {t('suivi.tries.earlyLink')}
          </button>
        </>
      )}
      {short && early && (
        <label className="sv-why">
          <span>{t('suivi.tries.whyLabel')}</span>
          <textarea rows={3} maxLength={500} value={why} autoFocus placeholder={t('suivi.tries.whyPh')} onChange={(e) => setWhy(e.target.value)} />
          <small className="muted">{t('suivi.tries.earlyNote')}</small>
        </label>
      )}
      {!short && (
        <p className="pxk-info">
          <Icon name="undo" /> {t('suivi.cancelText')}
        </p>
      )}
    </Modal>
  );
}

/**
 * A parcel sent back with « Relivrer », still on the road, says where its réclamation stands at the company, in the
 * company's words (ZR: « En attente de traitement », « Réclamation en traitement », « Traitée ») — the owner, 30 Nov 2026.
 */
export function ClaimAnswer({ o, c }: { o: Order; c?: PClaim | null }) {
  const { t } = useTranslation();
  if (!c || o.subStatus !== 'alert_traitee' || !['out_for_delivery', 'shipped', 'failed'].includes(o.followStatus ?? '')) return null;
  const words = c.extStatus?.trim() || t(`suivi.rec.status.${c.status}`, { defaultValue: c.status });
  const tone = c.status === 'lost' ? 'late' : c.status === 'resolved' ? '' : 'soon';
  return (
    <span className={`sv-clock ${tone}`} title={t('suivi.traites.claimTip')}>
      <Icon name="refresh" />
      {c.company ? t('suivi.traites.claim', { co: c.company, v: words }) : words}
    </span>
  );
}

/** « Commandes sauvées »: its tag — « Réclamation » (saved by « Relivrer ») or « Swap » (the parcel of another customer) —
 *  the owner, 30 Nov 2026: « treat commande sauvée per swap or réclamation, put tags on them ». */
export function SavedTag({ x }: { x?: PSaved | null }) {
  const { t } = useTranslation();
  if (!x?.savedHow) return null;
  const swap = x.savedHow === 'swap';
  return (
    <span className={`px-savetag ${swap ? 'swap' : 'rec'}`} title={t(swap ? 'suivi.saved.tagSwapTip' : 'suivi.saved.tagRecTip')}>
      {t(swap ? 'suivi.saved.tagSwap' : 'suivi.saved.tagRec')}
    </span>
  );
}

/** « Commandes sauvées »: who saved it (« Sauvée par » the agent, the one paid), and for a swap whose parcel it was. */
export function SavedChip({ x }: { x?: PSaved | null }) {
  const { t } = useTranslation();
  if (!x?.savedHow || (!x.savedBy && !x.swapFrom)) return null;
  const parts = [x.savedHow === 'swap' && x.swapFrom ? t('suivi.saved.from', { ref: x.swapFrom }) : '', x.savedBy ? t('suivi.saved.by', { name: x.savedBy }) : ''].filter(Boolean);
  return (
    <span className="sv-clock ok" title={t('suivi.saved.tip')}>
      <Icon name={x.savedHow === 'swap' ? 'swap' : 'refresh'} />
      <span dir="auto">{parts.join(' · ')}</span>
    </span>
  );
}

export function MotifChip({ m }: { m?: { outcome: 'resolved' | 'lost'; label: string } | null }) {
  const { t } = useTranslation();
  if (!m) return null;
  return (
    <span className={`sv-clock ${m.outcome === 'resolved' ? 'ok' : 'late'}`}>
      <Icon name={m.outcome === 'resolved' ? 'checkcircle' : 'undo'} />
      {t(`suivi.tr.${m.outcome}`)} · {m.label}
    </span>
  );
}

/** « Appels 1 / 3 » next to the alert's clock. */
export function TriesChip({ tr }: { tr?: AlertTries | null }) {
  const { t } = useTranslation();
  if (!tr) return null;
  return (
    <span className={`sv-clock ${tr.done >= tr.need ? 'ok' : 'tries'}`}>
      <Icon name="phone" />
      {t('suivi.tries.count', { done: tr.done, need: tr.need })}
    </span>
  );
}
