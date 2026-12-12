// « Désactiver » / « Archiver » someone who has pay plans (the owner, 11 Dec 2026, about an agent: « I should be able to delete
// him », his choice 1): from which day his plans stop — today, the start of the time not paid yet, the 1st of the month or
// another day — and, turning someone off, « Les garder » (he comes back: no salary counts while he is away anyway).
// Days already paid never change (the server refuses them); what is still owed to him stays in Paie › Partis.
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fromChoices, fromDay } from '../caisse/paieChange';
import { shortDay } from '../caisse/paieParts';
import '../caisse/paie.css';

type Kind = 'now' | 'unpaid' | 'month' | 'other' | 'keep';
export type LeavePlan = { task: string; name: string };

export function LeaveConfirm({ label, question, yes, plans, paidUntil, keep, busy, className = 'btn small danger', onConfirm }: {
  label: string;
  question: string;
  yes: string;
  plans: readonly LeavePlan[];
  paidUntil: string | null;
  /** turning off (not archiving): his plans may be kept */
  keep: boolean;
  busy: boolean;
  className?: string;
  /** the instant his plans stop from, or undefined: kept */
  onConfirm: (plansFrom: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const [ask, setAsk] = useState(false);
  const [kind, setKind] = useState<Kind>('now');
  const [day, setDay] = useState('');
  const days = useMemo(() => fromChoices(paidUntil, new Date().toISOString()), [paidUntil]);
  if (!ask)
    return (
      <button type="button" className={className} disabled={busy} onClick={() => setAsk(true)}>
        {label}
      </button>
    );
  const from = kind === 'keep' ? undefined : kind === 'now' ? new Date().toISOString() : kind === 'unpaid' ? days.unpaid ?? undefined : kind === 'month' ? days.month ?? undefined : day ? fromDay(day, paidUntil) : undefined;
  const pill = (k: Kind, text: string) => (
    <button key={k} type="button" className={`pp-from-pill${kind === k ? ' on' : ''}`} aria-pressed={kind === k} onClick={() => setKind(k)}>
      {text}
    </button>
  );
  return (
    <div className="pp-leave" role="group" aria-label={label}>
      <span className="small">{question}</span>
      <div className="pp-from">
        <b>{t('admin.users.leave.stopFrom', { count: plans.length })}</b>
        <small>{plans.map((p) => `${t(`paie.tasks.${p.task}`)} : ${p.name}`).join(' · ')}</small>
        <div className="pp-from-pills">
          {pill('now', t('paie.board.plans.fromNow'))}
          {days.unpaid && pill('unpaid', shortDay(days.unpaid))}
          {days.month && pill('month', shortDay(days.month))}
          {days.min < days.max && pill('other', t('paie.board.plans.fromOther'))}
          {keep && pill('keep', t('admin.users.leave.keep'))}
        </div>
        {kind === 'other' && <input type="date" className="pp-from-day" aria-label={t('paie.board.plans.fromOther')} min={days.min} max={days.max} value={day} onChange={(e) => setDay(e.target.value)} />}
        <small>{kind === 'keep' ? t('admin.users.leave.keepNote') : t('admin.users.leave.note')}</small>
      </div>
      <span className="pp-leave-btns">
        <button type="button" className="btn small danger" disabled={busy || (kind === 'other' && !day)} onClick={() => onConfirm(from)}>
          {yes}
        </button>
        <button type="button" className="btn small" onClick={() => setAsk(false)}>
          {t('admin.users.leave.cancel')}
        </button>
      </span>
    </div>
  );
}
