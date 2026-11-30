// Suivi · the opened alert's « Modifier » (the owner, 30 Nov 2026: « be able to do modification directly from here of
// address or for price »): next to « Relivrer » and « Réclamation », a menu like « Changer le statut » — the parcel's
// address, home ↔ bureau, price and phone, each one a modification request to its delivery company (CourierPanel's
// dialog on a computer, its sheet on a phone). The company is asked what it still accepts only when the menu opens.
import type { Order } from '@pilotix/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../ui/kit';
import { ChangeAsk, changeOff, useParcelInfo, type ChangeKind } from './CourierPanel';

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
  const [ask, setAsk] = useState<ChangeKind | null>(null);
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
          </div>
        </>
      )}
      <button ref={btn} type="button" className="svc-sec svc-modb" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        <Icon name="pencil" /> {t('suivi.clair.modify')} <Icon name="chevron" />
      </button>
      {ask && <ChangeAsk o={o} kind={ask} onClose={() => setAsk(null)} />}
    </span>
  );
}
