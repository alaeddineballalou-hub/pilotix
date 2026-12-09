import { CONF_CONFIRMED, type ConfStatus } from '@pilotix/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../lib/backend';
import { ambientSeller, type Seller, useScope } from '../lib/seller';
import { da, dateTime, wilayaName } from '../lib/format';
import { askRisk } from './clientScore';
import { Icon } from './kit';
import { toast } from './toast';
import './doublon.css';

// ---------------------------------------------------------------- « Doublon » (the owner's choice 3, 3 Dec 2026)
// The badge opens a window that puts the client's orders side by side, differences in red. Shared by every team of the
// seller; the other team is never named. The agent decides here, before confirming: « C'est un doublon » (this one is
// the real order: the others still being confirmed become « Doublon », the first team to confirm wins) or « Garder les
// deux ». The other order already confirmed with the same product (4 Dec 2026): it shows where that order is (shipped or
// not, its steps with dates) and the agent, after asking the client, either cancels this one or confirms it (both go on).

/** what an order carries (lists, orders.get) */
type DupOrder = { id: number; ref: string; possibleDuplicate?: boolean; seller?: { id: number } | null; clientScore?: Parameters<typeof askRisk>[0]['clientScore'] };
// `seller`: in a partner's space, the store this order belongs to (9 Dec 2026: the agency's people got « Pas dans
// l'espace d'une agence » because the window asked without it)
let asking: { o: DupOrder; seller: Seller | undefined; resolve: (done: boolean) => void } | null = null;
const listeners = new Set<() => void>();
const ping = () => listeners.forEach((f) => f());

/**
 * Opens the window for an order with the badge. Resolves true once the agent chose and Pilotix saved it (confirmed,
 * kept both, or cancelled as « Doublon »), false when he closed it. Resolves false at once for an order without twins.
 */
export function askDoublon(o: DupOrder, scope?: Seller | null): Promise<boolean> {
  if (!o.possibleDuplicate) return Promise.resolve(false);
  // the order's own store first (« Tous les vendeurs »), else the seller of the part of the screen it was opened from
  const at = scope ?? ambientSeller();
  const seller = o.seller?.id ?? (at === 'all' ? undefined : at);
  return new Promise((resolve) => {
    asking?.resolve(false);
    asking = { o, seller, resolve };
    ping();
  });
}

type Twins = Awaited<ReturnType<typeof loadTwins>>;
const loadTwins = (id: number, seller?: Seller) => rpc('orders.twins', { id }, seller);
type Row = Twins['order'];

const productsOf = (r: Row) => r.items.map((i) => `${i.name}${i.variantTitle ? ` · ${i.variantTitle}` : ''} ×${i.qty}`).join(', ') || '—';
const placeOf = (r: Row) => [wilayaName(r.wilayaId), r.commune].filter((x) => x && x !== '—').join(' · ') || '—';
const isConfirmed = (s: ConfStatus) => (CONF_CONFIRMED as ConfStatus[]).includes(s);

/** Mounted once (main.tsx), next to the « Risqué » question. */
export function DoublonHost() {
  const { t } = useTranslation();
  const [, setN] = useState(0);
  const [data, setData] = useState<Twins | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const f = () => setN((x) => x + 1);
    listeners.add(f);
    return () => {
      listeners.delete(f);
    };
  }, []);
  const cur = asking;
  const done = (ok: boolean) => {
    const a = asking;
    asking = null;
    setData(null);
    setErr(null);
    ping();
    a?.resolve(ok);
  };
  useEffect(() => {
    if (!cur) return;
    let live = true;
    setData(null);
    setErr(null);
    loadTwins(cur.o.id, cur.seller).then((d) => live && setData(d), (e) => live && setErr(e.message));
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      done(false);
    };
    window.addEventListener('keydown', k, true);
    return () => {
      live = false;
      window.removeEventListener('keydown', k, true);
    };
  }, [cur]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!cur) return null;

  const me = data?.order;
  const twins = data?.twins ?? [];
  const mine = new Set((me?.items ?? []).map((i) => i.productId).filter(Boolean));
  // case B: another order of the same product is already confirmed — this one can only be cancelled
  // the twins still being confirmed: « C'est un doublon » turns them into « Doublon » (one already confirmed stays)
  const pending = twins.filter((x) => !isConfirmed(x.confStatus));
  const locked = twins.some((x) => isConfirmed(x.confStatus) && x.items.some((i) => i.productId && mine.has(i.productId)));
  const act = async (fn: () => Promise<unknown>, msg: string, risk = false) => {
    if (risk && !(await askRisk(cur.o))) return;
    setBusy(true);
    setErr(null);
    try {
      await fn();
      toast(msg, 'ok');
      done(true);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const confirmAs = (dup: 'doublon' | 'both') =>
    act(() => rpc('orders.setConf', { ids: [cur.o.id], status: 'confirmed', dup }, cur.seller), t(dup === 'doublon' ? 'confirmation.dupw.doneDoublon' : 'confirmation.dupw.doneBoth', { ref: cur.o.ref }), true);
  const confirmThis = () => confirmAs('both');
  const cancelThis = () => act(() => rpc('orders.setConf', { ids: [cur.o.id], status: 'duplicate' }, cur.seller), t('confirmation.dupw.doneCancel', { ref: cur.o.ref }));

  const lines: { k: string; v: (r: Row) => string; diff?: boolean }[] = [
    { k: 'team', v: (r) => (r.id === me?.id ? t('confirmation.dupw.thisOne') : r.mine ? t('confirmation.dupw.you') : t('confirmation.dupw.other')) },
    { k: 'received', v: (r) => dateTime(r.createdAt) },
    { k: 'product', v: productsOf, diff: true },
    { k: 'place', v: placeOf, diff: true },
    { k: 'mode', v: (r) => t(r.isStopdesk ? 'confirmation.dupw.desk' : 'confirmation.dupw.home'), diff: true },
    { k: 'total', v: (r) => da(r.total), diff: true },
  ];
  const cols = me ? [me, ...twins] : [];
  return (
    <div className="modal-wrap dupw-wrap" onMouseDown={(e) => e.target === e.currentTarget && done(false)}>
      <div className="modal dupw" role="dialog" aria-modal="true" aria-labelledby="dupw-t">
        <div className="modal-head">
          <h2 id="dupw-t">
            <Icon name="copy" /> {t(locked ? 'confirmation.dupw.titleLocked' : 'confirmation.dupw.title')}
          </h2>
          <button type="button" className="icon-btn" onClick={() => done(false)} aria-label={t('common.close')}>
            <Icon name="x" />
          </button>
        </div>
        <div className="modal-body">
          <p className="muted small dupw-lead">{t(locked ? 'confirmation.dupw.leadLocked' : 'confirmation.dupw.lead')}</p>
          {!data && !err && <div className="muted small">{t('common.loading')}</div>}
          {data && !twins.length && <div className="muted small">{t('confirmation.dupw.none')}</div>}
          {data && !!twins.length && (
            <div className="dupw-scroll">
              <table className="dupw-table">
                <thead>
                  <tr>
                    <th />
                    {cols.map((r) => (
                      <th key={r.id} className={r.id === me!.id ? 'dupw-me' : ''}>
                        <span className="ltr">{r.ref}</span>{' '}
                        <span className={`dupw-st${isConfirmed(r.confStatus) ? ' ok' : ''}`}>
                          {t(`status.conf.${r.confStatus}`)}
                          {r.confStatus === 'no_answer' && r.attempts ? ` ${String(r.attempts).padStart(2, '0')}` : ''}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => {
                    const vals = cols.map(l.v);
                    const differs = !!l.diff && new Set(vals).size > 1;
                    return (
                      <tr key={l.k}>
                        <th scope="row">{t(`confirmation.dupw.k.${l.k}`)}</th>
                        {vals.map((v, i) => (
                          <td key={cols[i].id} className={`${differs ? 'dupw-diff' : ''}${cols[i].id === me!.id ? ' dupw-me' : ''}`}>
                            {v}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {data && twins.filter((x) => isConfirmed(x.confStatus)).map((x) => <Where key={x.id} r={x} />)}
          {data && !!twins.length && (
            <p className="muted small dupw-note">
              {locked
                ? t('confirmation.dupw.noteLocked')
                : pending.length
                  ? t('confirmation.dupw.note', { refs: pending.map((x) => x.ref).join(', ') })
                  : t('confirmation.dupw.noteKept', { refs: twins.map((x) => x.ref).join(', ') })}
            </p>
          )}
          {err && <div className="form-err">{err}</div>}
        </div>
        {data && (
          <div className="modal-foot dupw-foot">
            {!twins.length ? (
              <button type="button" className="btn" onClick={() => done(false)}>
                {t('common.close')}
              </button>
            ) : locked ? (
              <>
                <button type="button" className="btn" disabled={busy} onClick={cancelThis}>
                  {t('confirmation.dupw.cancelThis')}
                </button>
                <button type="button" className="btn primary" disabled={busy} onClick={confirmThis}>
                  {t('confirmation.dupw.confirmThis')}
                </button>
              </>
            ) : (
              <>
                {!!pending.length && (
                  <button type="button" className="btn primary" disabled={busy} onClick={() => confirmAs('doublon')}>
                    {t('confirmation.dupw.isDoublon')}
                  </button>
                )}
                <button type="button" className={`btn${pending.length ? '' : ' primary'}`} disabled={busy} onClick={() => confirmAs('both')}>
                  {t('confirmation.dupw.keepBoth')}
                </button>
                <button type="button" className="btn ghost" disabled={busy} onClick={cancelThis}>
                  {t('confirmation.dupw.cancelThis')}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Where the other order is: left the depot or not (banner), then its steps with their dates. */
function Where({ r }: { r: Row }) {
  const { t } = useTranslation();
  const back = !!r.returnedAt || r.followStatus === 'returning' || r.followStatus === 'returned';
  const gone = !!r.shippedAt;
  const tone = !gone ? 'ok' : r.deliveredAt && !back ? 'done' : 'bad';
  const msg = !gone
    ? t('confirmation.dupw.where.notGone', { ref: r.ref })
    : r.deliveredAt && !back
      ? t('confirmation.dupw.where.deliveredMsg', { ref: r.ref })
      : back
        ? t('confirmation.dupw.where.back', { ref: r.ref })
        : t('confirmation.dupw.where.gone', { ref: r.ref, company: r.companyName || t('confirmation.dupw.where.courier') });
  const steps: { k: string; at: string | null }[] = [
    { k: 'confirmed', at: r.confirmedAt },
    { k: 'prepared', at: r.preparedAt },
    { k: 'shipped', at: r.shippedAt },
    { k: 'delivered', at: r.deliveredAt },
  ];
  const last = steps.reduce((n, x, i) => (x.at ? i : n), -1);
  return (
    <div className="dupw-where">
      <div className={`dupw-banner ${tone}`}>
        <Icon name={gone ? 'truck' : 'package'} /> <span>{msg}</span>
      </div>
      <ol className="dupw-steps">
        {steps.map((x, i) => (
          <li key={x.k} className={`${x.at ? 'on' : ''}${i === last ? ' cur' : ''}`}>
            <span className="dupw-dot" aria-hidden="true" />
            <span className="dupw-sk">{t(`confirmation.dupw.where.${x.k}`)}</span>
            <span className="dupw-sd">{x.at ? dateTime(x.at) : '—'}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The badge itself: a button that opens the window (everywhere the badge shows). */
export function DoublonFlag({ o, label, after }: { o: DupOrder; label: string; after?: () => void }) {
  const scope = useScope();
  return (
    <button
      type="button"
      className="flag dup dup-btn"
      onClick={(e) => {
        e.stopPropagation();
        askDoublon(o, scope).then((ok) => ok && after?.());
      }}
    >
      {label}
    </button>
  );
}
