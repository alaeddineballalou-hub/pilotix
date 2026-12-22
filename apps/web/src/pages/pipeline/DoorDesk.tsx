// The door (the owner's design 5, 22 Dec 2026: « Chercher le nom »): the boutique's staff finds the person by name or
// number, marks « Venu », « Absent », and « Payé » with what they paid. Below the search, today's RDV with where each
// stands. RDV › Aujourd'hui, and Point de vente for a service seller (the door's tablet). « Payé » is the boutique's own
// staff only: the proof The Closer is paid on (core pipeline.ts › pipeline.paid).
import { algiersParts } from '@pilotix/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { clock, da } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { rightOn } from '../../lib/rights';
import { ErrorBox, Icon, Loading } from '../../ui/kit';
import { dayName, doorState, type Lead, PaidSheet, phoneMasked } from './bits';
import './pipeline.css';

const ORDER: Record<string, number> = { waiting: 0, came: 1, paid: 2, absent: 3 };

export function DoorDesk() {
  const { t } = useTranslation();
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const k = window.setTimeout(() => setQ(typed.trim()), 300);
    return () => window.clearTimeout(k);
  }, [typed]);
  const door = useRpc('pipeline.door', q.length >= 2 ? { q } : {});
  // who the door still waits for first, then who came and has to pay, then who paid, the absent last (by hour in each)
  const today = [...(door.data?.today ?? [])].sort((a, b) => ORDER[doorState(a)] - ORDER[doorState(b)]);
  const n = (s: string) => today.filter((l) => doorState(l) === s).length;
  const searching = q.length >= 2;
  return (
    <div className="ldf ldf-door">
      <label className="ldf-door-search">
        <Icon name="search" />
        <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t('leadsflow.door.search')} aria-label={t('leadsflow.door.search')} autoFocus />
      </label>
      {door.error ? (
        <ErrorBox error={door.error} onRetry={() => door.refetch()} />
      ) : !door.data ? (
        <Loading />
      ) : searching ? (
        <section className="ldf-door-sec">
          <h3 className="ldf-door-h">{t('leadsflow.door.found')}</h3>
          {door.data.found.length ? (
            <div className="ldf-door-grid">
              {door.data.found.map((l) => (
                <DoorCard key={l.id} l={l} other />
              ))}
            </div>
          ) : (
            <p className="ldf-empty-t ldf-door-none">{t('leadsflow.door.noneFound')}</p>
          )}
        </section>
      ) : (
        <section className="ldf-door-sec">
          <div className="ldf-door-top">
            <h3 className="ldf-door-h">{t('leadsflow.door.today')}</h3>
            <span className="ldf-sub">{t('leadsflow.door.counts', { came: n('came') + n('paid'), paid: n('paid'), waiting: n('waiting') })}</span>
          </div>
          {today.length ? (
            <div className="ldf-door-grid">
              {today.map((l) => (
                <DoorCard key={l.id} l={l} />
              ))}
            </div>
          ) : (
            <p className="ldf-empty-t ldf-door-none">{t('leadsflow.door.noneToday')}</p>
          )}
        </section>
      )}
    </div>
  );
}

/** One person at the door: who, when, what they owe, where they stand, and the buttons that fit. */
function DoorCard({ l, other = false }: { l: Lead; other?: boolean }) {
  const { t } = useTranslation();
  const [pay, setPay] = useState(false);
  const came = useAction('pipeline.came', { success: t('leadsflow.done.came', { name: l.name }) });
  const absent = useAction('pipeline.absent', { success: t('leadsflow.done.absent', { name: l.name }) });
  const st = doorState(l);
  const at = l.rdvSession?.startsAt ?? l.rdvAt;
  const busy = came.isPending || absent.isPending;
  const door = rightOn('act:pipeline.door');
  const cash = rightOn('act:pipeline.paid');
  // « Absent » is marked on the RDV's day (a person found for a later day can only come early)
  const later = !!at && algiersParts(at).date > algiersParts(new Date().toISOString()).date;
  return (
    <article className={`ldf-dcard s-${st}`}>
      <div className="ldf-dcard-h">
        <div className="ldf-sid">
          <b dir="auto">{l.name}</b>
          <span className="ldf-sub ltr">{phoneMasked(l.phone)}</span>
        </div>
        <span className={`ldf-st ${st}`}>{t(`leadsflow.door.st.${st}`)}</span>
      </div>
      <p className="ldf-dcard-w" dir="auto">
        <Icon name="calendar" />
        <span>{[at ? (other ? `${dayName(at)} ${clock(at)}` : clock(at)) : '', l.rdvSession?.title].filter(Boolean).join(' · ')}</span>
      </p>
      {st === 'paid' ? (
        <p className="ldf-dcard-paid">{t('leadsflow.door.paidX', { amount: da(l.paidAmount), by: l.paidBy ?? '—' })}</p>
      ) : (
        <>
          {l.due ? (
            <p className="ldf-dcard-due">
              {l.offer && l.offer.parts > 1 ? t('leadsflow.door.dueFirst', { amount: da(l.due), total: da(l.offer.price), count: l.offer.parts }) : t('leadsflow.door.due', { amount: da(l.due) })}
            </p>
          ) : null}
          <div className="ldf-dcard-acts">
            {door && st !== 'came' && (
              <button type="button" className="btn" disabled={busy} onClick={() => came.mutate({ id: l.id })}>
                <Icon name="check" />
                {t('leadsflow.door.came')}
              </button>
            )}
            {cash && (
              <button type="button" className="btn primary" disabled={busy} onClick={() => setPay(true)}>
                <Icon name="wallet" />
                {t('leadsflow.door.paid')}
              </button>
            )}
            {door && st === 'waiting' && !later && (
              <button type="button" className="btn ghost small" disabled={busy} onClick={() => absent.mutate({ id: l.id })}>
                {t('leadsflow.door.absent')}
              </button>
            )}
          </div>
        </>
      )}
      {pay && <PaidSheet l={l} onClose={() => setPay(false)} />}
    </article>
  );
}
