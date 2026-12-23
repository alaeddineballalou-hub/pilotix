// « Meilleures heures » over an agent's En cours list (the owner, 23 Dec 2026, his design 3): the hour of the morning, the
// afternoon and the evening when customers answer the most, over the last 7 days (shared › bestHours). Advice only: it
// changes nothing in the list, its order or what is late.
import { bestHours, hourState } from '@pilotix/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dur } from '../../lib/format';
import { useRpc } from '../../lib/query';
import './bestHours.css';

/** (`scope`: the sellers or the boutiques of a combined list) */
export function BestHours({ scope }: { scope?: Record<string, unknown> }) {
  const { t } = useTranslation();
  const q = useRpc('confirmation.callHours', (scope ?? {}) as Record<string, never>, { staleTime: 30 * 60_000, refetchInterval: 60 * 60_000 });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(id);
  }, []);
  // a part of the day with too few calls says nothing: it is left out (all three: nothing at all)
  const parts = q.data ? bestHours(q.data.hours).flatMap(({ key, best }) => (best && best.ok > 0 ? [{ key, hour: best.hour }] : [])) : [];
  if (!parts.length) return null;
  return (
    <section className="bhr" aria-label={t('confirmation.ecs.best')}>
      <h3>{t('confirmation.bhr.title')}</h3>
      <ul>
        {parts.map(({ key, hour }) => {
          const s = hourState(hour, now);
          return (
            <li key={key} className={s.state}>
              <span>{t(`confirmation.ecs.part.${key}`)}</span>
              <b className="ltr">{t('confirmation.ecs.hourRange', { a: hour, b: hour + 1 })}</b>
              <em>{s.state === 'next' ? t('confirmation.bhr.next', { d: dur(s.inMs) }) : t(`confirmation.bhr.${s.state}`)}</em>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
