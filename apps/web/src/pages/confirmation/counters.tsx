// Confirmation: the counters over each list (the owner's design, 25 Nov 2026). Each one is a filter: a tap shows only
// those orders (it stays highlighted), a tap again shows them all; the numbers stay the whole list's.
// - Nouvelles « En retard · À appeler vite · À temps », En cours « Plus de 36 h · À rappeler · Plus tard · Reportées »:
//   counted by the server over the whole list with its search, filters and switch (confirmation.list › buckets).
// - Confirmées: where the orders are in the dépôt, in the owner's words (« À préparer · Préparées · Parties », and
//   « Sans stock » when there is one), the numbers of confirmation.counts › stages.
// On a phone they replace the small « N en retard · N à traiter » badges.
import { useTranslation } from 'react-i18next';
import { callWhen, dateTime, n } from '../../lib/format';
import './counters.css';

export type CounterTone = 'fire' | 'late' | 'soon' | 'ok' | 'off' | 'info';
export interface CounterItem<K extends string> {
  k: K;
  n: number;
  tone: CounterTone;
  label: string;
  /** a small line under it (« dont 3 ratés ») */
  sub?: string;
}

export function Counters<K extends string>({ items, value, onChange, className }: { items: CounterItem<K>[]; value: K | null; onChange: (k: K | null) => void; className?: string }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <div className={`cfk n${items.length}${className ? ` ${className}` : ''}`} role="group" aria-label={t('confirmation.counters.label')} data-g="conf-counters">
      {items.map((x) => (
        <button key={x.k} type="button" className={`cfk2 ${x.tone}${value === x.k ? ' on' : ''}`} aria-pressed={value === x.k} onClick={() => onChange(value === x.k ? null : x.k)}>
          <b className="ltr">{n(x.n)}</b>
          <small>{x.label}</small>
          {x.sub && <em>{x.sub}</em>}
        </button>
      ))}
    </div>
  );
}

/**
 * What happens next to an order of En cours (the owner's rule, 25 Nov 2026: its only status is its try, « Tentative
 * 0N »; « Rappel » and « Occupé » are actions): « Rappel 18:00 » (red once its time passed: to call now), « Reportée 27
 * nov. », « Occupé » (its last call). Nothing for a plain try: it comes back in the next call slot.
 */
export function NextAction({ status, nextCallAt, lastBusy }: { status: string; nextCallAt: string | null | undefined; lastBusy?: boolean }) {
  const { t } = useTranslation();
  if (nextCallAt) {
    const postponed = status === 'postponed';
    const late = Date.parse(nextCallAt) <= Date.now();
    return (
      <span className={`cfnext ${late ? 'late' : postponed ? 'off' : 'soon'}`} title={late ? t('confirmation.nextAct.late') : dateTime(nextCallAt)} data-g="conf-next">
        {t(postponed ? 'confirmation.nextAct.postponed' : 'confirmation.nextAct.callback', { when: callWhen(nextCallAt, postponed) })}
      </span>
    );
  }
  if (lastBusy || status === 'busy')
    return (
      <span className="cfnext off" data-g="conf-next">
        {t('confirmation.nextAct.busy')}
      </span>
    );
  return null;
}

/** The tries of an order of En cours: one dot per try the shop allows (« annuler après N tentatives »), filled for
 *  those made, then « 2/5 ». */
export function TryDots({ made, max }: { made: number; max: number }) {
  const { t } = useTranslation();
  const m = Math.max(1, max);
  return (
    <span className="cfdots" title={t('confirmation.tries.title', { count: made, max: m })} aria-label={t('confirmation.tries.title', { count: made, max: m })}>
      {Array.from({ length: m }, (_, k) => (
        <b key={k} className={k < made ? 'on' : ''} aria-hidden="true" />
      ))}
      <small className="ltr" aria-hidden="true">
        {made}/{m}
      </small>
    </span>
  );
}
