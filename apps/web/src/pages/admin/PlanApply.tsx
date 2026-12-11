// New prices for a plan given to people in Paie (Paie step 1, 11 Dec 2026). Before, such a plan was locked
// (« Dupliquez-le »): to change a price the owner made a copy, gave it to each person again, and the old plan stayed
// « Affecté ». Now he picks from which day the new prices count and for whom, and sees each person's money before and
// after first (management.planPreview). Days already paid never change: the server refuses them.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ManagementPlanConfig } from '@pilotix/shared';
import { da } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { ErrorBox, Icon, Loading } from '../../ui/kit';
import { Sheet } from '../../ui/Sheet';
import { algiersDay, algiersDayStart } from '../caisse/paieChange';
import { shortDay } from '../caisse/paieParts';
import '../caisse/paie.css';

/** What management.planSave › apply takes: from when (none: now), and whether the people who have the plan get it. */
export type PlanApplyChoice = { from?: string; people: boolean };
type FromKind = 'now' | 'month' | 'other';

export function PlanApply({ id, name, configuration, busy, onCancel, onConfirm }: { id: number; name: string; configuration: ManagementPlanConfig; busy: boolean; onCancel: () => void; onConfirm: (apply: PlanApplyChoice) => void }) {
  const { t } = useTranslation();
  const today = algiersDay(Date.now());
  const month = `${today.slice(0, 8)}01`;
  const [kind, setKind] = useState<FromKind>('now');
  const [day, setDay] = useState('');
  const [people, setPeople] = useState(true);
  const from = kind === 'month' ? new Date(algiersDayStart(month)).toISOString() : kind === 'other' && day ? new Date(algiersDayStart(day)).toISOString() : undefined;
  const waitingDay = kind === 'other' && !day;
  const q = useRpc('management.planPreview', { id, configuration, ...(from ? { from } : {}) }, { enabled: !waitingDay });
  const list = q.data?.people ?? [];
  // a day already paid for one of them: nothing is written (the server says for whom and from which day)
  const refused = people && !!q.data?.error;
  const pill = (k: FromKind, label: string) => (
    <button key={k} type="button" className={`pp-from-pill${kind === k ? ' on' : ''}`} aria-pressed={kind === k} onClick={() => setKind(k)}>
      {label}
    </button>
  );
  return (
    <Sheet title={t('paie.apply.title', { name })} sub={q.data ? (list.length ? t('paie.apply.sub', { count: list.length }) : t('paie.apply.subNone')) : undefined} onClose={onCancel}>
      <div className="pp pp-form">
        <div className="pp-from" role="group" aria-label={t('paie.apply.from')}>
          <b>{t('paie.apply.from')}</b>
          <div className="pp-from-pills">
            {pill('now', t('paie.apply.fromNow'))}
            {month < today && pill('month', shortDay(new Date(algiersDayStart(month)).toISOString()))}
            {pill('other', t('paie.apply.fromOther'))}
          </div>
          {kind === 'other' && <input type="date" className="pp-from-day" aria-label={t('paie.apply.fromOther')} max={today} value={day} onChange={(e) => setDay(e.target.value)} />}
          <small>{t('paie.apply.fromNote')}</small>
        </div>
        {list.length > 0 && <div className="pp-field">
          <span>{t('paie.apply.who')}</span>
          <div className="pp-choice" role="radiogroup" aria-label={t('paie.apply.who')}>
            <button type="button" role="radio" aria-checked={people} className={people ? 'on' : ''} onClick={() => setPeople(true)}>
              <b>{t('paie.apply.whoPeople', { count: list.length })}</b>
              <small>{t('paie.apply.whoPeopleSub')}</small>
            </button>
            <button type="button" role="radio" aria-checked={!people} className={people ? '' : 'on'} onClick={() => setPeople(false)}>
              <b>{t('paie.apply.whoNobody')}</b>
              <small>{t('paie.apply.whoNobodySub')}</small>
            </button>
          </div>
        </div>}
        {q.error ? (
          <ErrorBox error={q.error} onRetry={() => q.refetch()} />
        ) : waitingDay ? null : !q.data ? (
          <Loading />
        ) : (
          <>
            {refused && (
              <p className="pp-err" role="alert">
                {q.data.error}
              </p>
            )}
            {q.data.kept.length > 0 && <p className="pp-note">{t('paie.apply.kept', { names: q.data.kept.join(', '), count: q.data.kept.length })}</p>}
            {list.length > 0 && (
              <div className="pp-field">
                <span>{t('paie.apply.money')}</span>
                <ul className="pp-rows pa-list">
                  {list.map((x) => (
                    <li key={x.id}>
                      <div className="pp-grow">
                        <b>{x.name}</b>
                        {people && x.from && from && Date.parse(x.from) > Date.parse(from) && <small>{t('paie.apply.fromHim', { d: shortDay(x.from) })}</small>}
                        <small>
                          {t('paie.apply.ready')} <Change a={x.before.ready} b={people ? x.after.ready : x.before.ready} />
                        </small>
                        <small>
                          {t('paie.apply.open')} <Change a={x.before.open} b={people ? x.after.open : x.before.open} />
                        </small>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
        <button type="button" className="btn primary big" disabled={busy || waitingDay || refused || (!q.data && !q.error)} onClick={() => onConfirm({ ...(from ? { from } : {}), people })}>
          <Icon name="check" /> {t('paie.apply.confirm')}
        </button>
        <button type="button" className="btn big" disabled={busy} onClick={onCancel}>
          {t('paie.apply.cancel')}
        </button>
      </div>
    </Sheet>
  );
}

/** An amount, and what it becomes when it changes. */
function Change({ a, b }: { a: number; b: number }) {
  if (a === b) return <span className="ltr">{da(a)}</span>;
  return (
    <span className="ltr pa-change">
      <s>{da(a)}</s> → <b className={b > a ? 'up' : 'down'}>{da(b)}</b>
    </span>
  );
}
