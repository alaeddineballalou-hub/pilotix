// RDV › Agenda: 7 days from today (‹ › for the weeks before and after), day by day: the training's sessions and every
// RDV with where it stands (waiting, came, paid, absent). A column per day on a computer, the days one under the other on
// a phone.
import { algiersParts } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { clock, weekday } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { ErrorBox, Icon, Loading } from '../../ui/kit';

const DAY = 86_400_000;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function Agenda() {
  const { t } = useTranslation();
  const [shift, setShift] = useState(0);
  const from = algiersParts(new Date(Date.now() + shift * 7 * DAY).toISOString()).date;
  const q = useRpc('pipeline.agenda', { from });
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const data = q.data;
  const start = Date.parse(data.from);
  const days = Array.from({ length: 7 }, (_, k) => new Date(start + k * DAY + 12 * 3_600_000).toISOString());
  const today = algiersParts(new Date().toISOString()).date;
  const dayOf = (iso: string) => algiersParts(iso).date;
  return (
    <section className="ldf-agenda">
      <header className="ldf-ag-nav">
        <button type="button" className="btn small" onClick={() => setShift(shift - 1)} aria-label={t('leadsflow.agenda.prev')}>
          <Icon name="chevl" />
        </button>
        <b>
          <span className="ldf-ag-long">{cap(t('leadsflow.agenda.range', { from: weekday(days[0]), to: weekday(days[6]) }))}</span>
          <span className="ldf-ag-short">{cap(t('leadsflow.agenda.range', { from: weekday(days[0], true), to: weekday(days[6], true) }))}</span>
        </b>
        <button type="button" className="btn small" onClick={() => setShift(shift + 1)} aria-label={t('leadsflow.agenda.next')}>
          <Icon name="chevr" />
        </button>
        {shift !== 0 && (
          <button type="button" className="btn ghost small" onClick={() => setShift(0)}>
            {t('leadsflow.agenda.today')}
          </button>
        )}
      </header>
      <div className="ldf-ag-grid">
        {days.map((d) => {
          const key = dayOf(d);
          const ses = data.sessions.filter((s) => dayOf(s.startsAt) === key);
          const shown = new Set(ses.map((s) => s.id));
          // a person under their session's block that day; else on their own line (a session put away, or moved after
          // they came: they stay on the day they came)
          const rdv = data.rdv.filter((r) => dayOf(r.at) === key && !(r.session && shown.has(r.session.id)));
          const bySession = (id: number) => data.rdv.filter((r) => r.session?.id === id && dayOf(r.at) === key);
          const empty = !ses.length && !rdv.length;
          return (
            <div key={key} className={`ldf-ag-day ${key === today ? 'today' : ''}`}>
              <p className="ldf-ag-dh">{weekday(d, true)}</p>
              {empty && <p className="ldf-sub ldf-ag-none">{t('leadsflow.agenda.none')}</p>}
              {ses.map((s) => {
                const who = bySession(s.id);
                return (
                  <div key={s.id} className="ldf-ag-ses">
                    <b dir="auto">{s.title}</b>
                    <span className="ldf-sub">
                      <bdi>{clock(s.startsAt)}</bdi>
                      {s.city ? (
                        <>
                          {' · '}
                          <bdi>{s.city}</bdi>
                        </>
                      ) : null}
                      {' · '}
                      <bdi>{t('leadsflow.agenda.seats', { n: who.length, of: s.seats })}</bdi>
                    </span>
                    <ul className="ldf-ag-who">
                      {who.map((r) => (
                        <li key={r.id} className={`s-${r.state}`}>
                          <i aria-hidden="true" />
                          <span dir="auto">{r.name}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
              {rdv.map((r) => (
                <div key={r.id} className={`ldf-ag-rdv s-${r.state}`}>
                  <span className="ldf-ag-t">{clock(r.at)}</span>
                  <span dir="auto">{r.name}</span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <p className="ldf-ag-legend">
        {(['waiting', 'came', 'paid', 'absent'] as const).map((s) => (
          <span key={s} className={`s-${s}`}>
            <i aria-hidden="true" />
            {t(`leadsflow.door.st.${s}`)}
          </span>
        ))}
      </p>
    </section>
  );
}
