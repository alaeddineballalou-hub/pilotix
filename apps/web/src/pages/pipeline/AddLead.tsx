// « + Nouveau lead »: a lead taken on the phone, in a message or in person. Its answers, when known, give its place at
// once (green: Qualifiés, red: out, orange: À filtrer); « Je ne sais pas » leaves the question for the filter agent.
import { scoreLead } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAction, useRpc } from '../../lib/query';
import { ErrorBox, Loading } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import './pipeline.css';

export default function AddLead({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const set = useRpc('pipeline.settings', {});
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const add = useAction('pipeline.add', {
    success: (r) => t(`leadadd.added.${r.color}`, { name: r.lead.name }),
    onDone: onClose,
  });
  const s = set.data?.settings;
  const sc = s ? scoreLead(answers, s) : null;
  return (
    <Modal
      sheet
      title={t('leadadd.title')}
      onClose={onClose}
      className="ldf-dlg"
      footer={
        <div className="ldf-foot">
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={add.isPending || name.trim().length < 2 || phone.replace(/\D/g, '').length < 9}
            onClick={() => add.mutate({ name, phone, answers, ...(note.trim() ? { note } : {}) })}
          >
            {t('leadadd.save')}
          </button>
        </div>
      }
    >
      {set.error ? (
        <ErrorBox error={set.error} onRetry={() => set.refetch()} />
      ) : !s ? (
        <Loading />
      ) : (
        <div className="ldf-form">
          <label className="field">
            <span className="lab">{t('leadadd.name')}</span>
            <input value={name} maxLength={120} autoFocus onChange={(e) => setName(e.target.value)} dir="auto" />
          </label>
          <label className="field">
            <span className="lab">{t('leadadd.phone')}</span>
            <input value={phone} inputMode="tel" maxLength={30} placeholder="0550 12 34 56" onChange={(e) => setPhone(e.target.value)} className="ltr" />
          </label>
          {s.questions.map((q) => (
            <label key={q.id} className="field">
              <span className="lab" dir="auto">
                {q.label}
              </span>
              <select value={answers[q.id] ?? ''} onChange={(e) => setAnswers((a) => ({ ...Object.fromEntries(Object.entries(a).filter(([k]) => k !== q.id)), ...(e.target.value ? { [q.id]: e.target.value } : {}) }))}>
                <option value="">{t('leadadd.unknown')}</option>
                {q.answers.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className="field">
            <span className="lab">{t('leadadd.note')}</span>
            <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={t('leadadd.notePh')} dir="auto" />
          </label>
          {sc && (
            <p className={`ldf-goes ${sc.color}`}>
              <span className={`ldf-score ${sc.color}`}>{sc.score}</span>
              {t(`leadadd.goes.${sc.color}`)}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
