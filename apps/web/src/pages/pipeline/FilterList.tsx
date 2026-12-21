// À filtrer (the owner's design 5 « Matrice », 21 Dec 2026): each filter question is a column; what the lead already
// answered (the form, a first call) shows ✓ / ✗, what is missing shows « À demander » (a tablet: « ? »). « Appeler » opens
// the lead's panel under its line: the missing questions as buttons, what the person said, then « Qualifié · au closer »,
// « Non qualifié », « Pas de réponse », « Rappeler… ». A phone: one card per lead, the same panel inside.
import { type LeadQuestion } from '@pilotix/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAction } from '../../lib/query';
import { rightOn } from '../../lib/rights';
import { useIsPhone } from '../../lib/useMedia';
import { Icon } from '../../ui/kit';
import { AnswerChip, CallbackSheet, CallLink, type Lead, Origin, ReasonSheet, Score, type Settings, Tries } from './bits';

type Tab = 'nouveaux' | 'encours' | 'nonqualifies';

export function FilterList({ rows, tab, settings }: { rows: Lead[]; tab: Tab; settings: Settings }) {
  const { t } = useTranslation();
  const phone = useIsPhone();
  const [open, setOpen] = useState<number | null>(null);
  const qs = settings.questions;
  const out = tab === 'nonqualifies';
  if (phone)
    return (
      <ul className="ldf-cards">
        {rows.map((l) => (
          <li key={l.id} className={`ldf-card ${open === l.id ? 'is-live' : ''}`}>
            <div className="ldf-r1">
              <button type="button" className="ldf-who" onClick={() => setOpen(open === l.id ? null : l.id)} aria-expanded={open === l.id}>
                <b dir="auto">{l.name}</b>
                <Origin l={l} />
              </button>
              <Score l={l} />
              {out ? <Reopen l={l} /> : <CallLink l={l} onOpen={() => setOpen(l.id)} label={false} />}
            </div>
            <div className="ldf-r2">
              {qs.map((q) => (
                <AnswerChip key={q.id} q={q} l={l} mini />
              ))}
            </div>
            {(l.tries > 0 || l.callAt) && <Tries l={l} max={settings.maxTries} />}
            {out && l.lostReason && <span className="ldf-why">{l.lostReason}</span>}
            {open === l.id && !out && <CallPanel l={l} qs={qs} onClose={() => setOpen(null)} />}
          </li>
        ))}
      </ul>
    );
  return (
    <div className="ldf-panel">
      <table className="ldf-tbl">
        <thead>
          <tr>
            <th>{t('leadsflow.col.lead')}</th>
            {qs.map((q) => (
              <th key={q.id} title={q.label}>
                {q.short}
              </th>
            ))}
            <th className="ldf-col-tries">{out ? t('leadsflow.col.why') : t('leadsflow.col.calls')}</th>
            <th className="r">{t('leadsflow.col.score')}</th>
            <th className="r">
              <span className="sr-only">{t('leadsflow.col.act')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((l) => (
            <Row key={l.id} l={l} qs={qs} out={out} maxTries={settings.maxTries} open={open === l.id} setOpen={(v) => setOpen(v ? l.id : null)} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({ l, qs, out, maxTries, open, setOpen }: { l: Lead; qs: LeadQuestion[]; out: boolean; maxTries: number; open: boolean; setOpen: (v: boolean) => void }) {
  return (
    <>
      <tr className={open ? 'is-live' : ''} onClick={(e) => !out && !(e.target as HTMLElement).closest('a,button') && setOpen(!open)}>
        <td className="ldf-whotd">
          <b dir="auto">{l.name}</b>
          <Origin l={l} />
          <span className="ldf-tries-sub">
            <Tries l={l} max={maxTries} />
          </span>
        </td>
        {qs.map((q) => (
          <td key={q.id}>
            <AnswerChip q={q} l={l} />
          </td>
        ))}
        <td className="ldf-col-tries">{out ? <span className="ldf-why">{l.lostReason}</span> : <Tries l={l} max={maxTries} />}</td>
        <td className="r">
          <Score l={l} />
        </td>
        <td className="r ldf-act">{out ? <Reopen l={l} /> : open ? <Live /> : <CallLink l={l} onOpen={() => setOpen(true)} small />}</td>
      </tr>
      {open && (
        <tr className="ldf-xp">
          <td colSpan={qs.length + 4}>
            <CallPanel l={l} qs={qs} onClose={() => setOpen(false)} />
          </td>
        </tr>
      )}
    </>
  );
}

/** « En appel 00:42 » since the panel opened. */
function Live() {
  const { t } = useTranslation();
  const start = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const k = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(k);
  }, []);
  const s = Math.max(0, Math.round((now - start.current) / 1000));
  return (
    <span className="ldf-live">
      <Icon name="phone" />
      <span className="ldf-live-l">{t('leadsflow.inCall')}</span> <span className="ltr">{`${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`}</span>
    </span>
  );
}

/** A « Non qualifié » back to call (who may filter). */
function Reopen({ l }: { l: Lead }) {
  const { t } = useTranslation();
  const reopen = useAction('pipeline.reopen', { success: t('leadsflow.done.reopened', { name: l.name }) });
  if (!rightOn('act:pipeline.filter')) return null;
  return (
    <button type="button" className="btn small" disabled={reopen.isPending} onClick={() => reopen.mutate({ id: l.id, from: 'nonqualifies' })}>
      <Icon name="undo" />
      <span className="ldf-call-l">{t('leadsflow.act.reopen')}</span>
    </button>
  );
}

/** The lead's panel during the call: the questions (missing ones first), the note, the four outcomes. */
function CallPanel({ l, qs, onClose }: { l: Lead; qs: LeadQuestion[]; onClose: () => void }) {
  const { t } = useTranslation();
  const can = rightOn('act:pipeline.filter');
  const answer = useAction('pipeline.answer', { silent: false });
  const note = useAction('pipeline.note', { silent: true });
  const qualify = useAction('pipeline.qualify', { success: t('leadsflow.done.qualified', { name: l.name }), onDone: onClose });
  const call = useAction('pipeline.call', { success: t('leadsflow.done.noAnswer', { name: l.name }), onDone: onClose });
  const [dlg, setDlg] = useState<null | 'callback' | 'unqualify'>(null);
  const [text, setText] = useState(l.note);
  // the questions still to ask first, then the ones already answered (to correct)
  const order = [...qs.filter((q) => !l.answers[q.id]), ...qs.filter((q) => l.answers[q.id])];
  return (
    <div className="ldf-callp">
      {l.formAnswers.length > 0 && (
        <details className="ldf-form-a">
          <summary>{t('leadsflow.formSaid', { count: l.formAnswers.length })}</summary>
          <dl>
            {l.formAnswers.map((a, k) => (
              <div key={k}>
                <dt dir="auto">{a.label}</dt>
                <dd dir="auto">{a.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      <div className="ldf-qs">
        {order.map((q) => (
          <div key={q.id} className={`ldf-q ${l.answers[q.id] ? 'done' : ''}`}>
            <span className="ldf-ql" dir="auto">
              {q.label}
            </span>
            <span className="ldf-seg" role="group" aria-label={q.label}>
              {q.answers.map((a) => {
                const on = l.answers[q.id] === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    className={on ? 'on' : ''}
                    aria-pressed={on}
                    disabled={!can || answer.isPending}
                    onClick={() => answer.mutate({ id: l.id, question: q.id, answer: on ? null : a.id })}
                  >
                    {a.label}
                  </button>
                );
              })}
            </span>
          </div>
        ))}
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
          <button type="button" className="btn primary" disabled={qualify.isPending} onClick={() => qualify.mutate({ id: l.id })}>
            <Icon name="arrow" />
            {t('leadsflow.act.qualify')}
          </button>
          <button type="button" className="btn" onClick={() => setDlg('unqualify')}>
            {t('leadsflow.act.unqualify')}
          </button>
          <button type="button" className="btn" disabled={call.isPending} onClick={() => call.mutate({ id: l.id, step: 'filtre', result: 'no_answer' })}>
            <Icon name="phoneoff" />
            {t('leadsflow.act.noAnswer')}
          </button>
          <button type="button" className="btn" onClick={() => setDlg('callback')}>
            <Icon name="clock" />
            {t('leadsflow.act.callback')}
          </button>
          <button type="button" className="btn ghost ldf-close" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      )}
      {dlg === 'callback' && <CallbackSheet l={l} step="filtre" onClose={() => setDlg(null)} />}
      {dlg === 'unqualify' && <ReasonSheet l={l} kind="unqualify" onClose={() => setDlg(null)} />}
    </div>
  );
}
