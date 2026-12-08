// « À valider » — Double vérification (the owner, 7 Dec 2026): the purchases and new products an Acheteur entered wait
// here for the manager's « OK, j'accepte » (with « J'ai vérifié… » ticked) or « Refuser » with a reason. The one who
// entered them sees his own: waiting, or sent back with the reason, to correct and send again (or drop).
// Opened from the Stock page's banner and from the bell (#/produits/stock/valider).
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/backend';
import { da, dateTime, n } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { Empty, ErrorBox, Icon, Loading } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';
import { Filters } from '../ai/agent';
import { ProductForm } from './ProductForm';
import { PurchaseForm, type PurchasePrefill } from './PurchaseForm';
import { bidi } from './stockui';
import { rightOn } from '../../lib/rights';

type Tab = 'purchases' | 'products';

/** The Stock page's line: « N choses à valider » for a manager, « N saisies refusées » for the buyer; a tap opens the list. */
export function ApprovalBanner({ open }: { open?: boolean }) {
  const { t } = useTranslation();
  const [show, setShow] = useState(!!open);
  const count = useRpc('approval.count', {});
  const approver = rightOn('act:stock.approve');
  const c = count.data;
  const waiting = approver ? (c?.purchases ?? 0) + (c?.products ?? 0) : 0;
  const back = c?.refusedMine ?? 0;
  const close = () => {
    setShow(false);
    if (location.hash.endsWith('/valider')) history.replaceState(null, '', location.hash.replace(/\/valider$/, ''));
  };
  return (
    <>
      {(waiting > 0 || back > 0) && (
        <button type="button" className={`pd-apv-banner ${waiting ? '' : 'back'}`} onClick={() => setShow(true)}>
          <Icon name={waiting ? 'clock' : 'alert'} />
          <span>
            <b>{waiting ? t('produits.approve.banner', { count: waiting }) : t('produits.approve.bannerBack', { count: back })}</b>
            <small>{waiting ? [c?.purchases ? t('produits.approve.subPu', { count: c.purchases }) : '', c?.products ? t('produits.approve.subPr', { count: c.products }) : ''].filter(Boolean).join(' · ') : t('produits.approve.bannerBackSub')}</small>
          </span>
          <Icon name="chevron" className="pd-chev" />
        </button>
      )}
      {show && <Approvals onClose={close} />}
    </>
  );
}

export function Approvals({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const myId = session?.profile.id ?? 0;
  const list = useRpc('approval.list', {});
  const [tab, setTab] = useState<Tab>('purchases');
  const [fix, setFix] = useState<PurchasePrefill | null>(null);
  const [fixProduct, setFixProduct] = useState<number | null>(null);
  const canApprove = !!list.data?.canApprove;
  // a buyer sees his own; a manager sees everything
  const purchases = (list.data?.purchases ?? []).filter((p) => canApprove || p.createdBy === myId);
  const products = (list.data?.products ?? []).filter((p) => canApprove || p.createdBy === myId);
  const waitingPu = purchases.filter((p) => p.approval === 'pending').length;
  const waitingPr = products.filter((p) => p.approval === 'pending').length;

  const openFix = async (id: number) => {
    try {
      const d = await rpc('purchases.get', { id });
      setFix({ resendOf: d.id, supplierId: d.supplierId, warehouseId: d.warehouseId, note: d.note, lines: d.lineItems.map((l) => ({ variantId: l.variantId, qty: l.qty, unitCost: l.unitCost })) });
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };

  return (
    <Modal title={canApprove ? t('produits.approve.title') : t('produits.approve.titleMine')} onClose={onClose} wide className="pd-sheet" sheet>
      <div className="pd-apv">
        <p className="pd-note">{canApprove ? t('produits.approve.about') : t('produits.approve.aboutMine')}</p>
        <Filters<Tab>
          value={tab}
          onChange={setTab}
          label={t('produits.approve.title')}
          items={[
            { value: 'purchases', label: t('produits.approve.tabPurchases'), count: purchases.length, alert: waitingPu > 0 },
            { value: 'products', label: t('produits.approve.tabProducts'), count: products.length, alert: waitingPr > 0 },
          ]}
        />
        {list.isLoading ? (
          <Loading />
        ) : list.error ? (
          <ErrorBox error={list.error} onRetry={() => list.refetch()} />
        ) : tab === 'purchases' ? (
          !purchases.length ? (
            <Empty>{t('produits.approve.emptyPurchases')}</Empty>
          ) : (
            purchases.map((p) => <PurchaseCard key={p.id} p={p} canApprove={canApprove} mine={p.createdBy === myId} onFix={() => openFix(p.id)} />)
          )
        ) : !products.length ? (
          <Empty>{t('produits.approve.emptyProducts')}</Empty>
        ) : (
          products.map((p) => <ProductCard key={p.id} p={p} canApprove={canApprove} mine={p.createdBy === myId} onFix={() => setFixProduct(p.id)} />)
        )}
      </div>
      {fix && <PurchaseForm prefill={fix} onClose={() => setFix(null)} />}
      {fixProduct !== null && <ProductForm id={fixProduct} onClose={() => setFixProduct(null)} />}
    </Modal>
  );
}

type PurchaseT = { id: number; ref: string; total: number; pieces: number; at: string; supplierName: string | null; warehouseName: string; userName: string | null; approval: 'pending' | 'refused'; note: string; paidAtOk: number; lines: { label: string; qty: number; each: number | null; photo: string | null }[] };

/** One purchase: who, where, what, how much — and the manager's two buttons (or the buyer's). */
function PurchaseCard({ p, canApprove, mine, onFix }: { p: PurchaseT; canApprove: boolean; mine: boolean; onFix: () => void }) {
  const { t } = useTranslation();
  const [checked, setChecked] = useState(false);
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState('');
  const ok = useAction('purchases.approve', { success: t('produits.approve.okDone', { ref: bidi(p.ref) }) });
  const no = useAction('purchases.refuse', { success: t('produits.approve.refusedDone'), onDone: () => setRefusing(false) });
  const drop = useAction('purchases.drop', { success: t('produits.approve.dropped') });
  return (
    <article className={`pd-apv-card ${p.approval}`}>
      <header className="pd-apv-h">
        <span>
          <b>
            <span className="ltr">{p.ref}</span> · {p.supplierName ?? t('produits.buy.noSupplier')}
          </b>
          <small>
            {p.userName ?? '—'} · {dateTime(p.at)} · {p.warehouseName}
          </small>
        </span>
        <span className={`pd-pill ${p.approval === 'pending' ? 'low' : 'out'}`}>{t(`produits.approve.state_${p.approval}`)}</span>
      </header>
      <ul className="pd-apv-lines">
        {p.lines.map((l, k) => (
          <li key={k}>
            <span className="pd-thumb">{l.photo ? <img src={l.photo} alt="" loading="lazy" /> : <Icon name="package" />}</span>
            <b>{l.label}</b>
            <span className="ltr">
              {n(l.qty)} × {l.each === null ? '—' : da(l.each)}
            </span>
          </li>
        ))}
      </ul>
      <div className="pd-apv-tot">
        <span>
          {t('produits.buy.total', { count: p.pieces })}
          {p.paidAtOk > 0 && <small> · {t('produits.approve.paidAtOkShort', { paid: bidi(da(p.paidAtOk)) })}</small>}
        </span>
        <b className="ltr">{da(p.total)}</b>
      </div>
      {p.approval === 'refused' && p.note && (
        <p className="pd-apv-note refused">
          <Icon name="alert" />
          <span>
            <b>{t('produits.approve.reason')}</b> {p.note}
          </span>
        </p>
      )}
      {canApprove && p.approval === 'pending' ? (
        refusing ? (
          <div className="pd-apv-refuse">
            <textarea value={reason} rows={2} maxLength={300} autoFocus placeholder={t('produits.approve.reasonPh')} onChange={(e) => setReason(e.target.value)} />
            <div className="pd-apv-btns">
              <button type="button" className="btn" onClick={() => setRefusing(false)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="btn danger" disabled={reason.trim().length < 2 || no.isPending} onClick={() => no.mutate({ id: p.id, reason: reason.trim() })}>
                {t('produits.approve.sendRefusal')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <label className="pd-apv-check">
              <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
              <span>{t('produits.approve.checkedPurchase')}</span>
            </label>
            <div className="pd-apv-btns">
              <button type="button" className="btn pd-apv-no" onClick={() => setRefusing(true)}>
                <Icon name="x" />
                {t('produits.approve.refuse')}
              </button>
              <button type="button" className="btn primary pd-apv-ok" disabled={!checked || ok.isPending} onClick={() => ok.mutate({ id: p.id, checked: true })}>
                <Icon name="check" />
                {t('produits.approve.ok')}
              </button>
            </div>
          </>
        )
      ) : (
        (mine || canApprove) && (
          <div className="pd-apv-btns">
            <button type="button" className="btn pd-apv-no" disabled={drop.isPending} onClick={() => confirm(t('produits.approve.dropAsk')) && drop.mutate({ id: p.id })}>
              {t('produits.approve.drop')}
            </button>
            {p.approval === 'refused' && (
              <button type="button" className="btn primary" onClick={onFix}>
                <Icon name="edit" />
                {t('produits.approve.fix')}
              </button>
            )}
          </div>
        )
      )}
    </article>
  );
}

type ProductT = { id: number; name: string; photo: string | null; price: number; buyPrice: number | null; userName: string | null; approval: 'pending' | 'refused'; note: string; variants: { title: string; price: number | null }[] };

function ProductCard({ p, canApprove, mine, onFix }: { p: ProductT; canApprove: boolean; mine: boolean; onFix: () => void }) {
  const { t } = useTranslation();
  const [checked, setChecked] = useState(false);
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState('');
  const ok = useAction('catalog.approveProduct', { success: t('produits.approve.okProduct', { name: bidi(p.name) }) });
  const no = useAction('catalog.refuseProduct', { success: t('produits.approve.refusedDone'), onDone: () => setRefusing(false) });
  return (
    <article className={`pd-apv-card ${p.approval}`}>
      <header className="pd-apv-h">
        <span className="pd-apv-who">
          <span className="pd-thumb big">{p.photo ? <img src={p.photo} alt="" loading="lazy" /> : <Icon name="package" />}</span>
          <span>
            <b>{p.name}</b>
            <small>
              {p.userName ?? '—'} · {t('produits.approve.priceLine', { price: bidi(da(p.price)), cost: bidi(p.buyPrice === null ? '—' : da(p.buyPrice)) })}
            </small>
          </span>
        </span>
        <span className={`pd-pill ${p.approval === 'pending' ? 'low' : 'out'}`}>{t(`produits.approve.state_${p.approval}`)}</span>
      </header>
      {p.variants.length > 0 && (
        <div className="pd-apv-vars">
          {p.variants.map((v) => (
            <span key={v.title} className="chip">
              {v.title}
            </span>
          ))}
        </div>
      )}
      {p.approval === 'refused' && p.note && (
        <p className="pd-apv-note refused">
          <Icon name="alert" />
          <span>
            <b>{t('produits.approve.reason')}</b> {p.note}
          </span>
        </p>
      )}
      {canApprove && p.approval === 'pending' ? (
        refusing ? (
          <div className="pd-apv-refuse">
            <textarea value={reason} rows={2} maxLength={300} autoFocus placeholder={t('produits.approve.reasonPh')} onChange={(e) => setReason(e.target.value)} />
            <div className="pd-apv-btns">
              <button type="button" className="btn" onClick={() => setRefusing(false)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="btn danger" disabled={reason.trim().length < 2 || no.isPending} onClick={() => no.mutate({ id: p.id, reason: reason.trim() })}>
                {t('produits.approve.sendRefusal')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <label className="pd-apv-check">
              <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
              <span>{t('produits.approve.checkedProduct')}</span>
            </label>
            <div className="pd-apv-btns">
              <button type="button" className="btn pd-apv-no" onClick={() => setRefusing(true)}>
                <Icon name="x" />
                {t('produits.approve.refuse')}
              </button>
              <button type="button" className="btn primary pd-apv-ok" disabled={!checked || ok.isPending} onClick={() => ok.mutate({ id: p.id, checked: true })}>
                <Icon name="check" />
                {t('produits.approve.ok')}
              </button>
            </div>
          </>
        )
      ) : (
        p.approval === 'refused' &&
        (mine || canApprove) && (
          <div className="pd-apv-btns">
            <button type="button" className="btn primary" onClick={onFix}>
              <Icon name="edit" />
              {t('produits.approve.fixProduct')}
            </button>
          </div>
        )
      )}
    </article>
  );
}
