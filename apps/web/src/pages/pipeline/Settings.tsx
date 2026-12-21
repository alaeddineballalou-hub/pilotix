// Réglages of the leads. À filtrer: the filter questions (asked on the phone, their column's short name), each answer's
// points, the green bar (with every answer: to the closer by itself) and the red one (out by itself), the calls before
// « Injoignable ». Qualifiés: the closer's script. Each business starts with its own questions; « Questions de départ »
// puts them back. Who may change them: Utilisateurs › Rôles (the managers by default).
import { defaultLeadsSettings, LEADS_LIMITS, type LeadQuestion } from '@pilotix/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { currentShop } from '../../lib/features';
import { useAction } from '../../lib/query';
import { Icon } from '../../ui/kit';
import type { Settings } from './bits';

const best = (qs: LeadQuestion[]) => qs.reduce((s, q) => s + Math.max(0, ...q.answers.map((a) => a.points)), 0);

export function FilterSettings({ settings }: { settings: Settings }) {
  const { t } = useTranslation();
  const [qs, setQs] = useState<LeadQuestion[]>(settings.questions);
  const [green, setGreen] = useState(settings.green);
  const [red, setRed] = useState(settings.red);
  const [tries, setTries] = useState(settings.maxTries);
  useEffect(() => {
    setQs(settings.questions);
    setGreen(settings.green);
    setRed(settings.red);
    setTries(settings.maxTries);
  }, [settings]);
  const save = useAction('pipeline.filterSave', { success: t('leadsflow.set.saved') });
  const top = best(qs);
  const setQ = (k: number, q: Partial<LeadQuestion>) => setQs(qs.map((x, i) => (i === k ? { ...x, ...q } : x)));
  const setA = (k: number, j: number, a: Partial<LeadQuestion['answers'][number]>) => setQ(k, { answers: qs[k].answers.map((x, i) => (i === j ? { ...x, ...a } : x)) });
  const ok = red <= green && qs.every((q) => q.label.trim() && q.answers.filter((a) => a.label.trim()).length >= 2);
  const reset = () => {
    const d = defaultLeadsSettings(currentShop()?.business ?? 'formation');
    setQs(d.questions);
    setGreen(d.green);
    setRed(d.red);
  };
  return (
    <div className="ldf-set">
      <section className="ldf-set-card">
        <h2>{t('leadsflow.set.bars')}</h2>
        <p className="ldf-set-help">{t('leadsflow.set.barsHelp', { top })}</p>
        <div className="ldf-bars">
          <label className="field">
            <span className="lab">
              <span className="ldf-dot green" /> {t('leadsflow.set.green')}
            </span>
            <input type="number" min={1} max={1000} value={green} onChange={(e) => setGreen(Number(e.target.value))} />
          </label>
          <label className="field">
            <span className="lab">
              <span className="ldf-dot red" /> {t('leadsflow.set.red')}
            </span>
            <input type="number" min={0} max={1000} value={red} onChange={(e) => setRed(Number(e.target.value))} />
          </label>
          <label className="field">
            <span className="lab">{t('leadsflow.set.tries')}</span>
            <input type="number" min={1} max={LEADS_LIMITS.maxTries} value={tries} onChange={(e) => setTries(Number(e.target.value))} />
          </label>
        </div>
        {red > green && <p className="ldf-bad">{t('leadsflow.set.redOver')}</p>}
      </section>
      {qs.map((q, k) => (
        <section key={k} className="ldf-set-card">
          <div className="ldf-set-qh">
            <label className="field ldf-grow">
              <span className="lab">{t('leadsflow.set.question', { n: k + 1 })}</span>
              <input value={q.label} maxLength={LEADS_LIMITS.label} onChange={(e) => setQ(k, { label: e.target.value })} dir="auto" />
            </label>
            <label className="field ldf-short">
              <span className="lab">{t('leadsflow.set.short')}</span>
              <input value={q.short} maxLength={LEADS_LIMITS.short} onChange={(e) => setQ(k, { short: e.target.value })} dir="auto" />
            </label>
            <button type="button" className="btn ghost small" aria-label={t('leadsflow.set.removeQ')} title={t('leadsflow.set.removeQ')} onClick={() => setQs(qs.filter((_, i) => i !== k))}>
              <Icon name="trash" />
            </button>
          </div>
          <div className="ldf-set-as">
            {q.answers.map((a, j) => (
              <div key={j} className="ldf-set-a">
                <input value={a.label} maxLength={LEADS_LIMITS.label} aria-label={t('leadsflow.set.answer')} onChange={(e) => setA(k, j, { label: e.target.value })} dir="auto" />
                <label className="ldf-pts">
                  <input type="number" min={0} max={LEADS_LIMITS.points} value={a.points} aria-label={t('leadsflow.set.points')} onChange={(e) => setA(k, j, { points: Number(e.target.value) })} />
                  <span>{t('leadsflow.set.pts')}</span>
                </label>
                <button type="button" className="btn ghost small" aria-label={t('leadsflow.set.removeA')} disabled={q.answers.length <= 2} onClick={() => setQ(k, { answers: q.answers.filter((_, i) => i !== j) })}>
                  <Icon name="x" />
                </button>
              </div>
            ))}
            {q.answers.length < LEADS_LIMITS.answers && (
              <button type="button" className="btn ghost small ldf-addl" onClick={() => setQ(k, { answers: [...q.answers, { id: '', label: '', points: 0 }] })}>
                <Icon name="plus" />
                {t('leadsflow.set.addA')}
              </button>
            )}
          </div>
        </section>
      ))}
      <div className="ldf-set-foot">
        {qs.length < LEADS_LIMITS.questions && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              setQs([
                ...qs,
                {
                  id: '',
                  label: '',
                  short: '',
                  answers: [
                    { id: '', label: t('leadsflow.set.yes'), points: 20 },
                    { id: '', label: t('leadsflow.set.no'), points: 0 },
                  ],
                },
              ])
            }
          >
            <Icon name="plus" />
            {t('leadsflow.set.addQ')}
          </button>
        )}
        <button type="button" className="btn ghost" onClick={reset}>
          <Icon name="undo" />
          {t('leadsflow.set.reset')}
        </button>
        <button
          type="button"
          className="btn primary ldf-save"
          disabled={!ok || save.isPending}
          onClick={() =>
            save.mutate({
              questions: qs.map((q) => ({ ...(q.id ? { id: q.id } : {}), label: q.label, short: q.short, answers: q.answers.filter((a) => a.label.trim()).map((a) => ({ ...(a.id ? { id: a.id } : {}), label: a.label, points: a.points })) })),
              green,
              red,
              maxTries: tries,
            })
          }
        >
          {t('common.save')}
        </button>
      </div>
    </div>
  );
}

export function ScriptSettings({ settings }: { settings: Settings }) {
  const { t } = useTranslation();
  const [text, setText] = useState(settings.script);
  useEffect(() => setText(settings.script), [settings.script]);
  const save = useAction('pipeline.scriptSave', { success: t('leadsflow.set.saved') });
  return (
    <div className="ldf-set">
      <section className="ldf-set-card">
        <h2>{t('leadsflow.set.script')}</h2>
        <p className="ldf-set-help">{t('leadsflow.set.scriptHelp')}</p>
        <textarea className="ldf-scriptin" rows={10} maxLength={LEADS_LIMITS.script} value={text} onChange={(e) => setText(e.target.value)} dir="auto" placeholder={t('leadsflow.set.scriptPh')} />
        <div className="ldf-set-foot">
          <button type="button" className="btn primary ldf-save" disabled={save.isPending || text === settings.script} onClick={() => save.mutate({ script: text })}>
            {t('common.save')}
          </button>
        </div>
      </section>
    </div>
  );
}
