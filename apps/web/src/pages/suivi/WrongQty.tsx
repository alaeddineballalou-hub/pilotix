// « Mauvaise quantité » (Suivi › Modifier, the owner, 30 Nov 2026: « mark if something was sent with a wrong quantity:
// we minus the qty and the price so we do not mismatch the calculation in Pilotix »). The agent says how many pieces the
// customer really got; Pilotix proposes the total less the missing pieces (he can change it: the owner's choice) and
// sends it to the delivery company. The fault goes to the Dépôt, which is asked to recount the product (Dépôt › Erreurs
// de livraison); the order's pieces and price change when the company accepts (core › parcels.ts › wrongQty).
import type { Order } from '@pilotix/shared';
import { PARCEL_LIMITS } from '@pilotix/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/backend';
import { da } from '../../lib/format';
import { Icon } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';

/** The lines whose pieces can be counted (a « Montage » line is a service, not a piece). */
const piecesOf = (o: Order) => o.items.filter((i) => !i.forProductId && i.id);

/** Can the order lose pieces at all (two pieces or more)? */
export const canWrongQty = (o: Order) => piecesOf(o).reduce((t, i) => t + i.qty, 0) >= 2;

export function WrongQty({ o, company, onClose }: { o: Order; company: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const lines = piecesOf(o);
  const [got, setGot] = useState<Record<number, number>>(() => Object.fromEntries(lines.map((l) => [l.id!, l.qty])));
  const missing = lines.reduce((t2, l) => t2 + (l.qty - (got[l.id!] ?? l.qty)), 0);
  const missingValue = lines.reduce((t2, l) => t2 + (l.qty - (got[l.id!] ?? l.qty)) * l.unitPrice, 0);
  const pieces = o.items.reduce((t2, i) => t2 + (i.id && got[i.id] !== undefined ? got[i.id] : i.qty), 0);
  // the server's limits (parcels.ts › wrongQty): never more than the pieces received + the delivery, never under the
  // delivery (the discount is kept, up to the products' price) — unless the order already asked less than its delivery
  const newSub = o.subtotal - missingValue;
  const floor = o.total >= o.deliveryFee ? o.deliveryFee : 0;
  const ceil = newSub + o.deliveryFee;
  const proposed = Math.min(ceil, Math.max(floor, o.total - missingValue));
  const [typed, setTyped] = useState<string | null>(null);
  const amount = typed === null ? proposed : Number(typed);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const bad =
    missing === 0
      ? t('suivi.wq.noneMissing')
      : pieces < 1
        ? t('suivi.wq.oneLeft')
        : !Number.isFinite(amount) || amount < 0 || (typed !== null && typed.trim() === '')
          ? t('suivi.wq.amountBad')
          : amount > o.total
            ? t('suivi.wq.amountUp')
            : amount === o.total && missingValue > 0
              ? t('suivi.wq.amountSame')
              : amount > ceil
                ? t('suivi.wq.amountCeil', { v: da(ceil) })
                : amount < floor
                  ? t('suivi.wq.amountFloor', { v: da(o.deliveryFee) })
                  : null;
  const set = (id: number, max: number, v: number) => setGot((g) => ({ ...g, [id]: Math.max(0, Math.min(max, v)) }));
  const send = async () => {
    setBusy(true);
    try {
      const items = lines.filter((l) => (got[l.id!] ?? l.qty) < l.qty).map((l) => ({ id: l.id!, qty: got[l.id!] }));
      const r = await rpc('parcel.wrongQty', { orderId: o.id, items, amount: Math.round(amount), note: note.trim() || null });
      toast(r.status === 'approved' ? t('suivi.wq.doneNow', { ref: o.ref }) : t('suivi.wq.sent', { name: company }), 'ok', 6000);
      void qc.invalidateQueries();
      onClose();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'bad', 8000);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      sheet
      className="svc-wq"
      title={t('suivi.wq.title', { ref: o.ref })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            {t('common.close')}
          </button>
          <button type="button" className="btn primary" disabled={busy || !!bad} onClick={send}>
            <Icon name="send" /> {busy ? '…' : amount === o.total ? t('suivi.wq.okSame') : t('suivi.wq.ok', { name: company })}
          </button>
        </>
      }
    >
      <p className="svc-wq-who">
        {o.customerName} · {company} · {t('suivi.wq.who')}
      </p>
      {lines.map((l) => {
        const v = got[l.id!] ?? l.qty;
        return (
          <div key={l.id} className={`svc-wq-item${v < l.qty ? ' on' : ''}`}>
            <span className="svc-wq-pic" aria-hidden="true">
              <Icon name="package" />
            </span>
            <span className="svc-wq-name">
              <b>{l.name}</b>
              <small>
                {l.variantTitle ? `${l.variantTitle} · ` : ''}
                {t('suivi.wq.ordered', { n: l.qty, p: da(l.unitPrice) })}
              </small>
            </span>
            <span className="svc-wq-got">
              <small>{t('suivi.wq.got')}</small>
              <span className="svc-wq-step" role="group" aria-label={`${t('suivi.wq.got')} · ${l.name}`}>
                <button type="button" aria-label="−" disabled={v <= 0} onClick={() => set(l.id!, l.qty, v - 1)}>
                  <Icon name="minus" />
                </button>
                <b className="ltr" aria-live="polite">
                  {v}
                </b>
                <button type="button" aria-label="+" disabled={v >= l.qty} onClick={() => set(l.id!, l.qty, v + 1)}>
                  <Icon name="plus" />
                </button>
              </span>
            </span>
          </div>
        );
      })}
      <div className="svc-wq-sum">
        <div>
          <span>{t('suivi.wq.products')}</span>
          <span className="ltr">{missingValue ? <><s>{da(o.subtotal)}</s> → {da(newSub)}</> : da(o.subtotal)}</span>
        </div>
        <div>
          <span>{t('suivi.wq.fee')}</span>
          <span className="ltr">{da(o.deliveryFee)}</span>
        </div>
        {o.discount > 0 && (
          <div>
            <span>{t('suivi.wq.discount')}</span>
            <span className="ltr">− {da(o.discount)}</span>
          </div>
        )}
        <label className="svc-wq-total">
          <span>{t('suivi.wq.collect')}</span>
          <span className="svc-wq-amt">
            <s className="ltr">{da(o.total)}</s> →
            <input type="number" inputMode="numeric" min={0} max={o.total} value={typed ?? String(proposed)} aria-label={t('suivi.wq.collect')} onChange={(e) => setTyped(e.target.value)} />
            <b>DA</b>
          </span>
        </label>
        {typed !== null && Number(typed) !== proposed && (
          <button type="button" className="svc-wq-back" onClick={() => setTyped(null)}>
            {t('suivi.wq.proposed', { v: da(proposed) })}
          </button>
        )}
      </div>
      <ul className="svc-wq-notes">
        <li>
          <span className="bl">
            <Icon name="send" />
          </span>
          <span>{amount === o.total ? t('suivi.wq.nSame') : t('suivi.wq.nSend', { name: company })}</span>
        </li>
        <li>
          <span className="ok">
            <Icon name="check" />
          </span>
          <span>{t('suivi.wq.nApply', { count: pieces })}</span>
        </li>
        <li>
          <span className="or">
            <Icon name="package" />
          </span>
          <span>{t('suivi.wq.nDepot', { count: missing })}</span>
        </li>
        <li>
          <span className="or">
            <Icon name="alert" />
          </span>
          <span>{t('suivi.wq.nFault')}</span>
        </li>
        {/* « Modifier » on an alert: back « En livraison » (the owner, 1 Dec 2026) */}
        {o.followStatus === 'alert' && (
          <li>
            <span className="ok">
              <Icon name="truck" />
            </span>
            <span>{t('suivi.courier.backOnRoad', { name: company })}</span>
          </li>
        )}
      </ul>
      <label className="field">
        <span className="lab">{t('suivi.wq.note')}</span>
        <input value={note} maxLength={PARCEL_LIMITS.wrongQtyNoteMax} placeholder={t('suivi.wq.notePh')} onChange={(e) => setNote(e.target.value)} />
      </label>
      {bad && missing > 0 && <p className="svc-err">{bad}</p>}
    </Modal>
  );
}
