// The Accueil of a seller of a service (the owner, 21 Dec 2026): not the products' (stock, delivery) but its leads' road
// — how many wait at each step (and how many to call now), this period's closed and lost ones, and the new leads by the
// colour they came with (green: straight to the closer, orange: called by the filter, red: out).
import { negotiates } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { currentShop } from '../../lib/features';
import { da } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { ErrorBox, Icon, Loading } from '../../ui/kit';
import './pipeline.css';
import { LastDays } from '../../ui/DateRange';

const PERIODS = [1, 7, 30] as const;

export function ServicesHome() {
  const { t } = useTranslation();
  const { session } = useSession();
  const [days, setDays] = useState<(typeof PERIODS)[number]>(7);
  const q = useRpc('pipeline.home', { days });
  const nego = negotiates(currentShop()?.business);
  const first = (session?.profile.name ?? '').split(' ')[0];
  const h = q.data;
  const steps: { id: string; href: string; icon: string; n: number; now?: number; sub?: string; tone: string }[] = h
    ? [
        { id: 'filtre', href: '#/filtre/nouveaux', icon: 'filter', n: h.steps.filtre, now: h.toCall.filtre, tone: 'orange' },
        { id: 'qualifies', href: '#/qualifies/nouveaux', icon: 'userplus', n: h.steps.qualifie, now: h.toCall.qualifie, tone: 'green' },
        { id: 'rdvs', href: h.toMark ? '#/rdvs/aujourdhui' : '#/rdvs/avenir', icon: 'calendar', n: h.steps.rdv, sub: h.toMark ? t('leadsflow.home.toMark', { count: h.toMark }) : undefined, tone: 'blue' },
        ...(nego ? [{ id: 'nego', href: h.toFollow ? '#/nego/relancer' : '#/nego/encours', icon: 'handshake', n: h.steps.nego, sub: h.toFollow ? t('leadsflow.home.toFollow', { count: h.toFollow }) : undefined, tone: 'violet' }] : []),
        { id: 'closes', href: '#/closes/closes', icon: 'checkcircle', n: h.steps.closed, sub: h.paid ? t('leadsflow.home.paidSum', { amount: da(h.paid) }) : undefined, tone: 'ok' },
      ]
    : [];
  const arr = h?.arrived;
  const pct = (n: number) => (arr && arr.all ? Math.round((n / arr.all) * 100) : 0);
  return (
    <div className="ldf-home">
      <div className="ldf-home-head">
        <div>
          <h1>{t('leadsflow.home.hello', { name: first })}</h1>
          <p className="ldf-sub">{t('leadsflow.home.sub')}</p>
        </div>
        <div className="ldf-home-tools">
          <LastDays value={days} options={PERIODS.map((d) => ({ d, label: t(`leadsflow.home.p${d}`) }))} onChange={setDays} />
        </div>
      </div>
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !h ? (
        <Loading />
      ) : (
        <>
          <ol className="ldf-road" aria-label={t('leadsflow.home.road')}>
            {steps.map((s) => (
              <li key={s.id}>
                <a href={s.href} className={`ldf-step t-${s.tone}`}>
                  <span className="ldf-step-ic">
                    <Icon name={s.icon} />
                  </span>
                  <span className="ldf-step-l">{t(`nav.${s.id}`)}</span>
                  <b className="ldf-step-n">{s.n}</b>
                  <span className="ldf-step-s">
                    {s.now !== undefined ? (s.now > 0 ? t('leadsflow.home.toCall', { count: s.now }) : t('leadsflow.home.none')) : (s.sub ?? t(`leadsflow.home.under.${s.id}`))}
                  </span>
                </a>
              </li>
            ))}
          </ol>
          <section className="ldf-arrived">
            <div className="ldf-arrived-h">
              <h2>{t('leadsflow.home.arrived', { count: arr!.all })}</h2>
              <span className="ldf-sub">{t('leadsflow.home.lost', { count: h.steps.lost })}</span>
            </div>
            {arr!.all > 0 ? (
              <>
                <div className="ldf-split" role="img" aria-label={t('leadsflow.home.splitAria', { g: arr!.green, o: arr!.orange, r: arr!.red })}>
                  {(['green', 'orange', 'red'] as const).map((c) => (arr![c] > 0 ? <span key={c} className={c} style={{ flexGrow: arr![c] }} /> : null))}
                </div>
                <ul className="ldf-legend">
                  {(['green', 'orange', 'red'] as const).map((c) => (
                    <li key={c}>
                      <span className={`ldf-dot ${c}`} />
                      <b>{arr![c]}</b> <span>{t(`leadsflow.home.c.${c}`)}</span> <small>{pct(arr![c])} %</small>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="ldf-sub">{t('leadsflow.home.noneYet')}</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
