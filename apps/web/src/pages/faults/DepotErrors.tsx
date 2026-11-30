// Dépôt › Erreurs de livraison (the owner's request, 25 Nov 2026): the depot's errors — a parcel that came back for
// them (Commandes › Annulé) and a problem after delivery (SAV) — each error as a card, who prepared it (the depot's
// managers and the chiefs see the names). Since Dépôt › Statistiques (28 Nov 2026, the owner's choice) the numbers live
// there: this tab keeps the filters, the « Pas moi » waiting for a decision and the cards; a tap there opens this tab
// with the same filters, the type or the person tapped, and « ‹ Statistiques ». A depot agent sees his own errors only
// (« Mes erreurs », with his one line: how many and his rate), with « Pas moi ». A « Mauvaise quantité » sent from the
// Suivi asks the depot to count the product again (the owner, 30 Nov 2026): « Recompter » on its card sets the stock to
// what is on the shelf.
import type { FaultReason } from '@pilotix/shared';
import { useState } from 'react';
import { rightOn } from '../../lib/rights';
import { useTranslation } from 'react-i18next';
import { da, dateOnly, n, pct, wilayaName } from '../../lib/format';
import { openOrder } from '../../lib/modals';
import { useAction, useRpc } from '../../lib/query';
import { CoChip } from '../../ui/CoIcon';
import { ErrorBox, Icon, Loading, RemovableChip } from '../../ui/kit';
import { DepotF, DepotFilters, depotIn, loadDepotF, saveDepotF, takeDepotTap } from '../depot/DepotStats';
import { ContestButton } from './parts';
import './faults.css';

export function DepotErrors() {
  const { t } = useTranslation();
  // a tap from Statistiques: its filters, read once, and the way back
  const [tap] = useState(takeDepotTap);
  const [f, setF0] = useState<DepotF>(() => ({ ...loadDepotF(), agent: tap?.agent ?? null, product: tap?.product ?? null }));
  const [reason, setReason] = useState<FaultReason | null>(tap?.reason ?? null);
  const [none, setNone] = useState(!!tap?.none);
  const setF = (p: Partial<DepotF>) => {
    // one person picked: « Sans nom » no longer applies
    if (p.agent) setNone(false);
    setF0((x) => {
      const nx = { ...x, ...p };
      saveDepotF(nx);
      return nx;
    });
  };
  const q = useRpc('faults.depot', { ...depotIn(f), ...(reason ? { reason } : {}), ...(none ? { none: true } : {}) }, { refetchInterval: 120_000 });
  const d = q.data;
  const boss = d?.scope === 'team';
  return (
    <div className="pxfa-dp2">
      {/* the chiefs: dates, agent and product; an agent: his dates */}
      <DepotFilters f={f} setF={setF} agents={boss ? d?.agents : null} products={boss ? d?.products : null} />
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !d ? (
        <Loading />
      ) : (
        <>
          {boss ? (
            <div className="px-sx-sec first pxfa-head">
              {tap && (
                <button type="button" className="px-sx-back" onClick={() => (location.hash = '#/depot/stats')}>
                  ‹ {t('faults.depot.back')}
                </button>
              )}
              <span>{t('faults.depot.errTitle', { count: d.n })}</span>
              {reason && <RemovableChip name={t(`faults.reason.${reason}`)} onRemove={() => setReason(null)} />}
              {none && <RemovableChip name={t('faults.depot.chipNone')} onRemove={() => setNone(false)} />}
            </div>
          ) : (
            <p className="pxfa-big pxfa-mine">
              <b className="ltr">{n(d.n)}</b>
              <span>
                {d.mineRate !== null ? t('faults.depot.mineRate', { count: d.n, v: pct(d.mineRate, 1) }) : t('faults.depot.countMine', { count: d.n })}
              </span>
            </p>
          )}
          {boss &&
            d.list
              .filter((x) => x.contested)
              .map((w) => (
                <div key={w.id} className="pxfa-w">
                  <b>
                    <Icon name="flag" />
                    {w.order?.ref} · {w.who ?? t('faults.team.depot')} · {t('faults.contest.button')}
                  </b>
                  {/* the person's own words, in their own direction (a French note in Arabic) */}
                  {w.contestNote && (
                    <q>
                      <bdi>« {w.contestNote} »</bdi>
                    </q>
                  )}
                  <span className="pxfa-note">{t('faults.depot.sentToSeller')}</span>
                </div>
              ))}
          {d.toCount > 0 && (
            <p className="pxfa-tocount">
              <Icon name="package" /> {t('faults.recount.toCount', { count: d.toCount })}
            </p>
          )}
          {d.n === 0 ? (
            <p className="pxn-empty">{t('faults.depot.noneP')}</p>
          ) : (
            <div className="pxfa-ecs">
              {d.list.map((x) => (
                <div key={x.id} className="pxfa-ec" role="button" tabIndex={0} onClick={() => openOrder(x.orderId)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openOrder(x.orderId))}>
                  <span className="l1">
                    <CoChip companyId={x.order?.companyId} kind={x.order?.companyKind} className={`pxn-co k-${x.order?.companyKind || 'other'}`} role="img" aria-label={x.order?.company ?? '—'}>
                      {(x.order?.company ?? '').slice(0, 2).toUpperCase() || '—'}
                    </CoChip>
                    <b>{x.order?.customer}</b>
                    <b className="ltr">{da(x.order?.total ?? null)}</b>
                  </span>
                  <span className="l2">
                    <span className="ltr">{x.order?.ref}</span> · {wilayaName(x.order?.wilayaId)} · {x.order?.items}
                  </span>
                  <span className="why" dir="auto">
                    « {t(`faults.reason.${x.reason}`)} »
                  </span>
                  <span className="l3">
                    <span className={`pxfa-pill ${x.viaSuivi ? 'suivi' : x.moment}`}>{t(x.viaSuivi ? 'faults.moment.suivi' : `faults.moment.${x.moment}`)}</span>
                    {boss && x.who && (
                      <span className="pxfa-chip">
                        <Icon name="package" /> {t('faults.depot.preparedBy', { who: x.who })}
                      </span>
                    )}
                    <span>{dateOnly(x.at)}</span>
                    {x.mine && <ContestButton id={x.id} sent={x.contested} />}
                  </span>
                  {x.recounts.length > 0 && (
                    // (inside the card that opens the order: its own clicks stay here)
                    <div className="pxfa-rcs" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                      {x.recounts.map((r) => (
                        <Recount key={r.id} r={r} />
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="pxfa-note">
            <Icon name="lock" /> {boss ? t('faults.depot.noteTeam') : t('faults.depot.noteMine')}
          </p>
        </>
      )}
    </div>
  );
}

type RecountRow = { id: number; name: string; why: string; missing: number; counted: number | null; before: number | null; at: string | null };

/** « Recompter »: the depot counts the product on its shelf; Pilotix sets its stock to that number (once). */
function Recount({ r }: { r: RecountRow }) {
  const { t } = useTranslation();
  const [v, setV] = useState('');
  const save = useAction('depot.recount', { success: t('faults.recount.done', { name: r.name }) });
  if (r.counted !== null)
    return (
      <p className="pxfa-rc done">
        <Icon name="check" /> <span>{t('faults.recount.counted', { name: r.name, before: r.before ?? 0, counted: r.counted })}</span>
      </p>
    );
  const can = rightOn('act:stock.move');
  const count = Number(v);
  return (
    <div className="pxfa-rc">
      <p>
        <Icon name="package" /> <b>{t('faults.recount.ask', { name: r.name })}</b>
        <small>{r.why === 'returned' ? t('faults.recount.whyBack') : t('faults.recount.why', { count: r.missing })}</small>
      </p>
      {can && (
        <form
          className="pxfa-rcf"
          onSubmit={(e) => {
            e.preventDefault();
            if (v.trim() !== '' && Number.isInteger(count) && count >= 0) save.mutate({ id: r.id, counted: count });
          }}
        >
          <input type="number" inputMode="numeric" min={0} value={v} placeholder={t('faults.recount.ph')} aria-label={t('faults.recount.ph')} onChange={(e) => setV(e.target.value)} />
          <button type="submit" className="btn small primary" disabled={save.isPending || v.trim() === '' || !Number.isInteger(count) || count < 0}>
            {t('faults.recount.ok')}
          </button>
        </form>
      )}
    </div>
  );
}
