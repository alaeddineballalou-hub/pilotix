// Suivi › « Recommander » (the owner, 8 Dec 2026, his design 1 « Fenêtre simple »: everything on one screen). The customer
// refused his parcel at the door: does he still want his order (a new one, changed, straight to the depot), why did he
// refuse, what is really in the parcel (wrong quantity, colour or article: the swap follows it; damaged: never swapped),
// which team is at fault (Pilotix proposes, the agent may pick another), and whom the new order pays. The rules and every
// check: packages/core/src/modules/reorder.ts.
import type { Order, ReorderReason, ReorderTeam } from '@pilotix/shared';
import { itemsKey, needsRealContent, REORDER_LIMITS, REORDER_REASONS, REORDER_TEAMS } from '@pilotix/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/backend';
import { da } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { Icon } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';
import './reorder.css';

type Variant = { id: number; title: string; price: number; active: boolean };
type Product = { id: number; name: string; price: number; variants: Variant[] };
type Line = { key: number; productId: number; variantId: number | null; qty: number };

let seq = 1;
const lineOf = (x: { productId: number; variantId: number | null; qty: number }): Line => ({ key: seq++, productId: x.productId, variantId: x.variantId, qty: x.qty });

/** The lines of one list (what is in the parcel, or the new order): colour, pieces, remove, add a product. */
function Lines({ lines, setLines, products, addProduct, label }: { lines: Line[]; setLines: (l: Line[]) => void; products: Map<number, Product>; addProduct: (p: Product) => void; label: string }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const found = useRpc('suivi.reorderCatalog', { q: q.trim() }, { enabled: open && q.trim().length >= 2, staleTime: 60_000 });
  const set = (key: number, patch: Partial<Line>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  return (
    <div className="rco-lines" aria-label={label}>
      {lines.map((l) => {
        const p = products.get(l.productId);
        return (
          <div key={l.key} className="rco-line">
            <span className="rco-pic" aria-hidden="true">
              <Icon name="package" />
            </span>
            <span className="rco-name">
              <b>{p?.name ?? '…'}</b>
              {p && p.variants.length > 0 && (
                <select value={l.variantId ?? ''} aria-label={t('suivi.reorder.colour')} onChange={(e) => set(l.key, { variantId: e.target.value ? Number(e.target.value) : null })}>
                  {p.variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.title || t('suivi.reorder.noColour')}
                      {v.active ? '' : ` (${t('suivi.reorder.off')})`}
                    </option>
                  ))}
                </select>
              )}
            </span>
            <span className="svc-wq-step" role="group" aria-label={`${t('suivi.reorder.pieces')} · ${p?.name ?? ''}`}>
              <button type="button" aria-label="−" disabled={l.qty <= 1} onClick={() => set(l.key, { qty: l.qty - 1 })}>
                <Icon name="minus" />
              </button>
              <b className="ltr">{l.qty}</b>
              <button type="button" aria-label="+" disabled={l.qty >= REORDER_LIMITS.qtyMax} onClick={() => set(l.key, { qty: l.qty + 1 })}>
                <Icon name="plus" />
              </button>
            </span>
            <button type="button" className="rco-del" aria-label={t('suivi.reorder.remove')} disabled={lines.length <= 1} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>
              <Icon name="trash" />
            </button>
          </div>
        );
      })}
      {lines.length < REORDER_LIMITS.linesMax &&
        (open ? (
          <div className="rco-add">
            <input autoFocus value={q} placeholder={t('suivi.reorder.searchPh')} aria-label={t('suivi.reorder.add')} onChange={(e) => setQ(e.target.value)} />
            {q.trim().length >= 2 && (
              <ul>
                {(found.data ?? []).map((p: Product) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => {
                        addProduct(p);
                        setLines([...lines, lineOf({ productId: p.id, variantId: p.variants.find((v) => v.active)?.id ?? p.variants[0]?.id ?? null, qty: 1 })]);
                        setOpen(false);
                        setQ('');
                      }}
                    >
                      {p.name} <small className="ltr">{da(p.price)}</small>
                    </button>
                  </li>
                ))}
                {found.data && !found.data.length && <li className="muted small">{t('suivi.reorder.none')}</li>}
              </ul>
            )}
          </div>
        ) : (
          <button type="button" className="rco-plus" onClick={() => setOpen(true)}>
            <Icon name="plus" /> {t('suivi.reorder.add')}
          </button>
        ))}
    </div>
  );
}

export function Reorder({ o, onClose, onDone }: { o: Order; onClose: () => void; onDone?: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const info = useRpc('suivi.reorderInfo', { id: o.id }, { staleTime: 0 });
  const d = info.data;
  const [products, setProducts] = useState<Map<number, Product>>(new Map());
  const [want, setWant] = useState(true);
  const [reason, setReason] = useState<ReorderReason>('wrong_qty');
  const [real, setReal] = useState<Line[]>([]);
  const [items, setItems] = useState<Line[]>([]);
  const [badlyPacked, setBadlyPacked] = useState(false);
  const [team, setTeam] = useState<ReorderTeam | null>(null);
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // the window's first state: the order's pieces, its address; a relaunched order can only be cancelled
  useEffect(() => {
    if (!d) return;
    setProducts(new Map(d.products.map((p: Product) => [p.id, p])));
    const pieces = d.items.filter((i: any) => i.piece);
    setReal(pieces.map(lineOf));
    setItems(pieces.map(lineOf));
    setAddress(d.address ?? '');
    if (!d.canReorder) setWant(false);
  }, [d]);
  const addProduct = (p: Product) => setProducts((m) => new Map(m).set(p.id, p));

  const realNeeded = needsRealContent(reason);
  const realLines = realNeeded ? real.map((l) => ({ productId: l.productId, variantId: l.variantId, qty: l.qty })) : undefined;
  // the team Pilotix proposes, from what the agent says (the same rules as the problems report)
  const fault = useRpc('suivi.reorderFault', { id: o.id, reason, real: realLines, badlyPacked: reason === 'broken' ? badlyPacked : undefined }, { enabled: !!d, staleTime: 30_000 });
  const proposed = (fault.data?.team ?? null) as string | null;
  const chosen = team ?? (proposed && proposed !== 'unknown' ? (proposed as ReorderTeam) : null);
  useEffect(() => setTeam(null), [reason]);

  const pieces = useMemo(() => (d ? d.items.filter((i: any) => i.piece) : []), [d]);
  const sameAsOrder = realNeeded && itemsKey(real) === itemsKey(pieces);
  const sameItems = d ? itemsKey(items) === itemsKey(d.items) : true;
  // the new order's total as the server will make it: the old order's price for the same product and colour, the
  // catalogue's for a new one; the old discount only when nothing changed
  const priceOf = (l: Line) => {
    const old = d?.items.find((i: any) => i.productId === l.productId && (i.variantId ?? null) === l.variantId);
    if (old) return old.unitPrice;
    const p = products.get(l.productId);
    return p?.variants.find((v) => v.id === l.variantId)?.price ?? p?.price ?? 0;
  };
  const subtotal = items.reduce((s, l) => s + priceOf(l) * l.qty, 0);
  const discount = sameItems ? d?.discount ?? 0 : 0;
  const total = subtotal + (d?.deliveryFee ?? 0) - discount;
  const noPay = chosen === 'confirmation';

  const why = !d
    ? null
    : !d.called
      ? t('suivi.reorder.callFirst')
      : realNeeded && !real.length
        ? t('suivi.reorder.realNeeded')
        : sameAsOrder
          ? t('suivi.reorder.realSame')
          : want && !items.length
            ? t('suivi.reorder.itemsNeeded')
            : !chosen
              ? t('suivi.reorder.teamNeeded')
              : note.trim().length < REORDER_LIMITS.noteMin
                ? t('suivi.reorder.noteNeeded')
                : null;

  const send = async () => {
    setBusy(true);
    setErr('');
    try {
      const r: any = await rpc('suivi.reorder', {
        id: o.id,
        want,
        reason,
        real: realLines,
        badlyPacked: reason === 'broken' ? badlyPacked : undefined,
        team: chosen!,
        items: want ? items.map((l) => ({ productId: l.productId, variantId: l.variantId, qty: l.qty })) : undefined,
        address: want && address.trim() !== (d?.address ?? '') ? address.trim() : undefined,
        note: note.trim(),
      });
      toast(r.made ? t(r.made.confStatus === 'to_check' ? 'suivi.reorder.doneCheck' : 'suivi.reorder.done', { old: r.cancelled, ref: r.made.ref }) : t('suivi.reorder.doneCancel', { old: r.cancelled }), 'ok', 7000);
      void qc.invalidateQueries();
      onDone?.();
      onClose();
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      sheet
      className="svc-wq rco"
      title={t('suivi.reorder.title', { ref: o.ref })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            {t('common.close')}
          </button>
          <button type="button" className="btn primary rco-go" disabled={busy || !d || !!why} onClick={send}>
            <Icon name={want ? 'send' : 'xcircle'} /> {busy ? '…' : want ? <>{t('suivi.reorder.button')}<span className="rco-to"> → {t('suivi.reorder.toDepot')}</span></> : t('suivi.reorder.okCancel')}
          </button>
        </>
      }
    >
      {!d ? (
        <p className="muted small">{info.error ? info.error.message : '…'}</p>
      ) : (
        <>
          <p className="svc-wq-who">
            {d.customerName} · {t('suivi.reorder.oldCancelled')}
          </p>

          <div className="rco-q">
            <span className="rco-lab">{t('suivi.reorder.reasonQ')}</span>
            <div className="rco-chips" role="radiogroup" aria-label={t('suivi.reorder.reasonQ')}>
              {REORDER_REASONS.map((r) => (
                <button key={r} type="button" role="radio" aria-checked={reason === r} className={`rco-chip${reason === r ? ' on' : ''}`} onClick={() => setReason(r)}>
                  {t(`suivi.reorder.reason.${r}`)}
                </button>
              ))}
            </div>
          </div>

          <div className="rco-q">
            <span className="rco-lab">{t('suivi.reorder.wantQ')}</span>
            <div className="rco-chips" role="radiogroup" aria-label={t('suivi.reorder.wantQ')}>
              <button type="button" role="radio" aria-checked={want} disabled={!d.canReorder} className={`rco-chip${want ? ' on' : ''}`} onClick={() => setWant(true)}>
                {t('suivi.reorder.wantYes')}
              </button>
              <button type="button" role="radio" aria-checked={!want} className={`rco-chip${!want ? ' on' : ''}`} onClick={() => setWant(false)}>
                {t('suivi.reorder.wantNo')}
              </button>
            </div>
            {!d.canReorder && <small className="rco-warn">{t('suivi.reorder.onceOnly', { ref: d.reorderedFrom ?? '' })}</small>}
          </div>

          {realNeeded && (
            <div className="rco-real">
              <span className="rco-lab">
                <Icon name="package" /> {t('suivi.reorder.realQ')}
              </span>
              <small className="rco-was">
                {t('suivi.reorder.label')} : {pieces.map((i: any) => `${i.qty} × ${i.name}${i.variantTitle ? ` (${i.variantTitle})` : ''}`).join(' + ')}
              </small>
              <Lines lines={real} setLines={setReal} products={products} addProduct={addProduct} label={t('suivi.reorder.realQ')} />
              <span className="rco-tag ok">
                <Icon name="swap" /> {t('suivi.reorder.swapReal')}
              </span>
            </div>
          )}
          {reason === 'broken' && (
            <div className="rco-real bad">
              <span className="rco-lab">{t('suivi.reorder.packedQ')}</span>
              <div className="rco-chips" role="radiogroup" aria-label={t('suivi.reorder.packedQ')}>
                <button type="button" role="radio" aria-checked={!badlyPacked} className={`rco-chip${!badlyPacked ? ' on' : ''}`} onClick={() => setBadlyPacked(false)}>
                  {t('suivi.reorder.packedNo')}
                </button>
                <button type="button" role="radio" aria-checked={badlyPacked} className={`rco-chip${badlyPacked ? ' on' : ''}`} onClick={() => setBadlyPacked(true)}>
                  {t('suivi.reorder.packedYes')}
                </button>
              </div>
              <span className="rco-tag bad">
                <Icon name="alert" /> {t('suivi.reorder.noSwap')}
              </span>
            </div>
          )}

          {want && (
            <div className="rco-q">
              <span className="rco-lab">{t('suivi.reorder.newQ')}</span>
              <Lines lines={items} setLines={setItems} products={products} addProduct={addProduct} label={t('suivi.reorder.newQ')} />
              <label className="field">
                <span className="lab">{t('suivi.reorder.address')}</span>
                <input value={address} maxLength={REORDER_LIMITS.addressMax} onChange={(e) => setAddress(e.target.value)} />
              </label>
              <div className="svc-wq-sum">
                <div>
                  <span>{t('suivi.wq.products')}</span>
                  <span className="ltr">{da(subtotal)}</span>
                </div>
                <div>
                  <span>{t('suivi.wq.fee')}</span>
                  <span className="ltr">{da(d.deliveryFee)}</span>
                </div>
                {discount > 0 && (
                  <div>
                    <span>{t('suivi.wq.discount')}</span>
                    <span className="ltr">− {da(discount)}</span>
                  </div>
                )}
                <div className="svc-wq-total">
                  <span>{t('suivi.reorder.newTotal')}</span>
                  <span className="ltr">
                    {total !== d.total && <s>{da(d.total)}</s>} {da(total)}
                  </span>
                </div>
              </div>
            </div>
          )}

          <div className="rco-q">
            <span className="rco-lab">
              {t('suivi.reorder.teamQ')} <span className="rco-req">*</span>{' '}
              {proposed && proposed !== 'unknown' && <span className="rco-tag or">{t('suivi.reorder.proposed', { team: t(`suivi.reorder.team.${proposed}`, { defaultValue: proposed }) })}</span>}
            </span>
            <div className="rco-chips" role="radiogroup" aria-label={t('suivi.reorder.teamQ')}>
              {REORDER_TEAMS.map((x) => (
                <button key={x} type="button" role="radio" aria-checked={chosen === x} className={`rco-chip${chosen === x ? ' on' : ''}`} onClick={() => setTeam(x)}>
                  {t(`suivi.reorder.team.${x}`)}
                </button>
              ))}
            </div>
          </div>

          {want && (
            <div className="rco-pay">
              <span className="muted">{t('suivi.reorder.countsFor')}</span>
              <span>
                <b>{d.confirmer ?? '—'}</b> <span className={`rco-tag ${noPay ? 'bad' : 'ok'}`}>{noPay ? t('suivi.reorder.notPaid') : t('suivi.reorder.paid')}</span>
              </span>
            </div>
          )}

          {/* required, with the team (the owner, 9 Dec 2026: « la faute est obligatoire avec note ») */}
          <label className="field">
            <span className="lab">
              {t('suivi.reorder.note')} <span className="rco-req">*</span>
            </span>
            <textarea rows={2} required value={note} maxLength={REORDER_LIMITS.noteMax} placeholder={t('suivi.reorder.notePh')} aria-required="true" onChange={(e) => setNote(e.target.value)} />
          </label>
          {(why || err) && <p className="svc-err">{err || why}</p>}
        </>
      )}
    </Modal>
  );
}
