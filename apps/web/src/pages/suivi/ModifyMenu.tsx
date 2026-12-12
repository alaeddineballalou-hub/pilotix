// Suivi · the opened alert's « Modifier » (the owner, 30 Nov 2026: « be able to do modification directly from here of
// address or for price »): next to « Relivrer » and « Réclamation », a menu like « Changer le statut » — the parcel's
// address, home ↔ bureau, price and phone, each one a modification request to its delivery company (CourierPanel's
// dialog on a computer, its sheet on a phone) — and « Mauvaise quantité » (fewer pieces than the order: WrongQty.tsx).
// The company is asked what it still accepts only when the menu opens.
import type { Order } from '@pilotix/shared';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../ui/kit';
import { ChangeAsk, changeOff, useParcelInfo, type ChangeKind } from './CourierPanel';
import { canWrongQty, WrongQty } from './WrongQty';

const ITEMS: { k: ChangeKind; icon: string }[] = [
  { k: 'address', icon: 'navigation' },
  { k: 'delivery', icon: 'home' },
  { k: 'amount', icon: 'coins' },
  { k: 'phone', icon: 'phone' },
];

/** `phone`: the menu opens over the whole bottom bar (like « Statut »), else over its button. */
export function ModifyMenu({ o, phone }: { o: Order; phone?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<ChangeKind | 'qty' | null>(null);
  // a computer or a tablet: the menu grows towards the side with room (a tablet's « Modifier » can sit near the edge)
  const btn = useRef<HTMLButtonElement>(null);
  const [side, setSide] = useState<'left' | 'right'>('left');
  const toggle = () => {
    const r = btn.current?.getBoundingClientRect();
    if (r && !phone) setSide(window.innerWidth - r.left >= Math.min(340, window.innerWidth - 24) + 8 ? 'left' : 'right');
    setOpen((v) => !v);
  };
  const q = useParcelInfo(o, open);
  const d = q.data;
  const co = d?.companyName ?? o.companyName ?? '';
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);
  /** why this one can not be asked now (null: it can); `undefined` while the company is asked */
  const off = (k: ChangeKind): string | null | undefined => (!d ? (q.error ? q.error.message : undefined) : !d.supported ? t('suivi.courier.noChange', { name: co }) : d.error ? d.error : changeOff(t, o, d, k));
  // fewer pieces: a price change at the company (its own rule), and two pieces or more on the order
  const qtyOff = (): string | null | undefined => (canWrongQty(o) ? off('amount') : t('suivi.clair.mod.qtyOne'));
  const qtyWhy = qtyOff();
  return (
    <span className={`svc-modw${phone ? ' ph' : ''}`}>
      {open && (
        <>
          <div className="svc-menu-bg" onClick={() => setOpen(false)} />
          <div className="svc-menu svc-modm" role="menu" aria-label={t('suivi.clair.modify')} style={phone ? undefined : side === 'left' ? { left: 0, right: 'auto' } : { right: 0, left: 'auto' }}>
            {ITEMS.map((it) => {
              const why = off(it.k);
              return (
                <button key={it.k} type="button" role="menuitem" className="svc-mi" disabled={why !== null} onClick={() => (setOpen(false), setAsk(it.k))}>
                  <Icon name={it.icon} />
                  <b>{t(`suivi.clair.mod.${it.k}`)}</b>
                  <small>{why === undefined ? '…' : why ?? t(`suivi.clair.mod.${it.k}Sub`, { co })}</small>
                </button>
              );
            })}
            <span className="svc-msep" role="separator" />
            <button type="button" role="menuitem" className="svc-mi or" disabled={qtyWhy !== null} onClick={() => (setOpen(false), setAsk('qty'))}>
              <Icon name="boxminus" />
              <b>{t('suivi.clair.mod.qty')}</b>
              <small>{qtyWhy === undefined ? '…' : qtyWhy ?? t('suivi.clair.mod.qtySub')}</small>
            </button>
          </div>
        </>
      )}
      <button ref={btn} type="button" className="svc-sec svc-modb" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        <Icon name="pencil" /> {t('suivi.clair.modify')} <Icon name="chevron" />
      </button>
      {/* the window on the page itself, not inside the opened alert: that one is « sticky » (Clair › .svc-openin), and
          the list's own buttons (‹ › of its pages) were drawn over the window's « Envoyer » on a tablet (PX2636) */}
      {ask && createPortal(ask === 'qty' ? <WrongQty o={o} company={co} onClose={() => setAsk(null)} /> : <ChangeAsk o={o} kind={ask} onClose={() => setAsk(null)} />, document.body)}
    </span>
  );
}
