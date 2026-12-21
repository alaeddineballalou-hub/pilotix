// Qualifiés (the owner's design 1, 21 Dec 2026): the closer gets only the qualified leads — what the filter found out,
// who qualified it (a filter agent, or « Automatique (tout vert) »), its score. « Appeler » opens its panel: a session of
// the training to pick (its free seats) or a day and an hour, the script, then « Fixer le RDV », « Pas de réponse »,
// « Rappeler… », « Perdu ». A booked RDV offers its WhatsApp message (the day, the hour, the place) right away.
import { type LeadQuestion } from '@pilotix/shared';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { when } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { rightOn } from '../../lib/rights';
import { useSession } from '../../lib/session';
import { useIsPhone } from '../../lib/useMedia';
import { Icon } from '../../ui/kit';
import { AnswerChip, CallbackSheet, CallLink, type Lead, Origin, ReasonSheet, Score, type Settings, Tries, waRdvUrl } from './bits';

export function CloserList({ rows, settings }: { rows: Lead[]; settings: Settings }) {
  const { t } = useTranslation();
  const phone = useIsPhone();
  const [open, setOpen] = useState<number | null>(null);
  const [booked, setBooked] = useState<Lead | null>(null);
  const qs = settings.questions;
  const by = (l: Lead) => (l.qualifiedAuto ? t('leadsflow.auto') : (l.qualifiedBy ?? '—'));
  const panel = (l: Lead) => <BookPanel l={l} script={settings.script} onClose={() => setOpen(null)} onBooked={(x) => (setOpen(null), setBooked(x))} />;
  return (
    <>
      {booked && <Booked l={booked} onClose={() => setBooked(null)} />}
      {phone ? (
        <ul className="ldf-cards">
          {rows.map((l) => (
            <li key={l.id} className={`ldf-card ${open === l.id ? 'is-live' : ''}`}>
              <div className="ldf-r1">
                <button type="button" className="ldf-who" onClick={() => setOpen(open === l.id ? null : l.id)} aria-expanded={open === l.id}>
                  <b dir="auto">{l.name}</b>
                  <span className="ldf-sub">
                    <Origin l={l} /> · {by(l)}
                  </span>
                </button>
                <Score l={l} />
                <CallLink l={l} onOpen={() => setOpen(l.id)} label={false} />
              </div>
              <div className="ldf-r2">
                <Answers l={l} qs={qs} mini />
              </div>
              {(l.tries > 0 || l.callAt) && <Tries l={l} max={settings.maxTries} />}
              {open === l.id && panel(l)}
            </li>
          ))}
        </ul>
      ) : (
        <div className="ldf-panel">
          <table className="ldf-tbl">
            <thead>
              <tr>
                <th>{t('leadsflow.col.lead')}</th>
                <th className="ldf-col-ans">{t('leadsflow.col.answers')}</th>
                <th>{t('leadsflow.col.by')}</th>
                <th className="r">{t('leadsflow.col.score')}</th>
                <th className="r">
                  <span className="sr-only">{t('leadsflow.col.act')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => (
                <FragmentRow key={l.id} l={l} qs={qs} by={by(l)} open={open === l.id} setOpen={(v) => setOpen(v ? l.id : null)} panel={panel(l)} maxTries={settings.maxTries} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function FragmentRow({ l, qs, by, open, setOpen, panel, maxTries }: { l: Lead; qs: LeadQuestion[]; by: string; open: boolean; setOpen: (v: boolean) => void; panel: ReactNode; maxTries: number }) {
  return (
    <>
      <tr className={open ? 'is-live' : ''} onClick={(e) => !(e.target as HTMLElement).closest('a,button') && setOpen(!open)}>
        <td className="ldf-whotd">
          <b dir="auto">{l.name}</b>
          <Origin l={l} />
          <span className="ldf-ans-sub">
            <Answers l={l} qs={qs} />
          </span>
          {(l.tries > 0 || l.callAt) && <Tries l={l} max={maxTries} />}
        </td>
        <td className="ldf-col-ans">
          <Answers l={l} qs={qs} />
        </td>
        <td className="ldf-by">{by}</td>
        <td className="r">
          <Score l={l} />
        </td>
        <td className="r ldf-act">
          <CallLink l={l} onOpen={() => setOpen(true)} small />
        </td>
      </tr>
      {open && (
        <tr className="ldf-xp">
          <td colSpan={5}>{panel}</td>
        </tr>
      )}
    </>
  );
}

/** What the filter found out (the answered questions only). */
function Answers({ l, qs, mini = false }: { l: Lead; qs: LeadQuestion[]; mini?: boolean }) {
  return (
    <span className="ldf-answers">
      {qs
        .filter((q) => l.answers[q.id])
        .map((q) => (
          <AnswerChip key={q.id} q={q} l={l} mini={mini} />
        ))}
    </span>
  );
}

/** The closer's panel: when (a session or a day and an hour), the script, the outcomes. */
function BookPanel({ l, script, onClose, onBooked }: { l: Lead; script: string; onClose: () => void; onBooked: (l: Lead) => void }) {
  const { t } = useTranslation();
  const can = rightOn('act:pipeline.close');
  const sessions = useRpc('pipeline.sessions', {});
  const list = sessions.data?.sessions ?? [];
  const [pick, setPick] = useState<number | null>(null);
  const [own, setOwn] = useState('');
  const [wa, setWa] = useState(true);
  const book = useAction('pipeline.book', { success: t('leadsflow.done.booked', { name: l.name }), onDone: (r) => (wa ? onBooked(r) : onClose()) });
  const call = useAction('pipeline.call', { success: t('leadsflow.done.noAnswer', { name: l.name }), onDone: onClose });
  const note = useAction('pipeline.note', { silent: true });
  const [text, setText] = useState(l.note);
  const [dlg, setDlg] = useState<null | 'callback' | 'lose'>(null);
  const chosen = pick ?? (own ? -1 : null);
  const go = () => (pick ? book.mutate({ id: l.id, sessionId: pick }) : own && book.mutate({ id: l.id, at: new Date(`${own}:00+01:00`).toISOString() }));
  return (
    <div className="ldf-callp">
      {script.trim() && (
        <details className="ldf-form-a">
          <summary>{t('leadsflow.script')}</summary>
          <p className="ldf-script" dir="auto">
            {script}
          </p>
        </details>
      )}
      <div className="ldf-lineb">
        <span className="ldf-ql">{list.length ? t('leadsflow.session') : t('leadsflow.when')}</span>
        <div className="ldf-ses" role="radiogroup" aria-label={t('leadsflow.session')}>
          {list.map((s) => (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={pick === s.id}
              className={`ldf-so ${pick === s.id ? 'on' : ''}`}
              disabled={s.free <= 0}
              onClick={() => (setOwn(''), setPick(pick === s.id ? null : s.id))}
            >
              <b>{when(s.startsAt)}</b>
              <span>
                {[s.city, s.free > 0 ? t('leadsflow.freeSeats', { count: s.free }) : t('leadsflow.full')].filter(Boolean).join(' · ')}
              </span>
            </button>
          ))}
          <label className={`ldf-so own ${own ? 'on' : ''}`}>
            <span>{list.length ? t('leadsflow.otherDay') : t('leadsflow.dayHour')}</span>
            <input type="datetime-local" value={own} onChange={(e) => (setPick(null), setOwn(e.target.value))} aria-label={t('leadsflow.dayHour')} />
          </label>
        </div>
      </div>
      <div className="ldf-lineb">
        <label className="ldf-chk">
          <input type="checkbox" checked={wa} onChange={(e) => setWa(e.target.checked)} />
          {t('leadsflow.waConfirm')}
        </label>
        <input
          className="ldf-note"
          value={text}
          maxLength={500}
          placeholder={t('leadsflow.notePh')}
          aria-label={t('leadsflow.note')}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => text !== l.note && note.mutate({ id: l.id, note: text })}
        />
      </div>
      {can && (
        <div className="ldf-acts">
          <button type="button" className="btn primary" disabled={chosen === null || book.isPending} onClick={go}>
            <Icon name="calendar" />
            {t('leadsflow.act.book')}
          </button>
          <button type="button" className="btn" disabled={call.isPending} onClick={() => call.mutate({ id: l.id, step: 'qualifies', result: 'no_answer' })}>
            <Icon name="phoneoff" />
            {t('leadsflow.act.noAnswer')}
          </button>
          <button type="button" className="btn" onClick={() => setDlg('callback')}>
            <Icon name="clock" />
            {t('leadsflow.act.callback')}
          </button>
          <button type="button" className="btn" onClick={() => setDlg('lose')}>
            {t('leadsflow.act.lose')}
          </button>
          <button type="button" className="btn ghost ldf-close" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      )}
      {dlg === 'callback' && <CallbackSheet l={l} step="qualifies" onClose={() => setDlg(null)} />}
      {dlg === 'lose' && <ReasonSheet l={l} kind="lose" onClose={() => setDlg(null)} />}
    </div>
  );
}

/** Just booked: the WhatsApp message with the day, the hour and the place, one tap away. */
function Booked({ l, onClose }: { l: Lead; onClose: () => void }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const at = l.rdvSession?.startsAt ?? l.rdvAt;
  return (
    <div className="ldf-booked" role="status">
      <Icon name="checkcircle" />
      <span>{t('leadsflow.bookedFor', { name: l.name, when: at ? when(at) : '' })}</span>
      <a className="btn small ldf-wa" href={waRdvUrl(l, session?.shop?.name ?? '', t)} target="_blank" rel="noopener noreferrer" onClick={onClose}>
        <Icon name="whatsapp" />
        {t('leadsflow.sendWa')}
      </a>
      <button type="button" className="btn ghost small" onClick={onClose} aria-label={t('common.close')}>
        <Icon name="x" />
      </button>
    </div>
  );
}
