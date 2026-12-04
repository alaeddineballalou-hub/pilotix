// Boucliers (ledger P1-00): close one dangerous door of the server in a minute, with no deploy and no restart. The
// server decides everything (core platform/shields.ts, server shields.ts); this page only asks and shows.
import { FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dateTime } from '../../lib/format';
import { POut, usePAction, usePRpc } from '../../lib/platform';
import { ErrorBox, Field, Loading } from '../../ui/kit';
import { Empty } from './bits';

type Row = POut<'p.shields.list'>['active'][number];
const METHODS = ['*', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
/** the end times offered: 15 min … 24 h (the server refuses more) */
const DURATIONS = [15, 30, 60, 120, 240, 480, 720, 1440];

export function ShieldsPage({ demo }: { demo?: boolean }) {
  const { t } = useTranslation();
  const q = usePRpc('p.shields.list', {}, { refetchInterval: 10_000, enabled: !demo });
  const data = demo ? DEMO : q.data;
  if (!demo && q.isLoading) return <Loading />;
  if (!demo && q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="pp-stack">
      <div className="pp-head">
        <div>
          <h1>{t('platform.nav.shields')}</h1>
          <p className="muted">{t('platform.sh.sub')}</p>
        </div>
      </div>
      <div className="card">
        <p>{t('platform.sh.how')}</p>
        <p className="muted small">{t('platform.sh.never')}</p>
      </div>
      <NewShield demo={demo} />
      <div className="card">
        <h3>{t('platform.sh.active')}</h3>
        {data?.active.length ? (
          <ul className="pp-log pp-log-full">
            {data.active.map((s) => (
              <ShieldLine key={s.id} s={s} live demo={demo} />
            ))}
          </ul>
        ) : (
          <Empty>{t('platform.sh.none')}</Empty>
        )}
      </div>
      {!!data?.ended.length && (
        <div className="card">
          <h3>{t('platform.sh.ended')}</h3>
          <ul className="pp-log pp-log-full">
            {data.ended.map((s) => (
              <ShieldLine key={s.id} s={s} demo={demo} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function NewShield({ demo }: { demo?: boolean }) {
  const { t } = useTranslation();
  const [method, setMethod] = useState<(typeof METHODS)[number]>('*');
  const [path, setPath] = useState('');
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState(60);
  const [mode, setMode] = useState<'watch' | 'block'>('watch');
  const add = usePAction('p.shields.add', {
    success: t('platform.sh.done'),
    onDone: () => {
      setPath('');
      setReason('');
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!demo) add.mutate({ method, path: path.trim(), reason: reason.trim(), minutes, mode });
  };
  return (
    <form className="card" onSubmit={submit}>
      <h3>{t('platform.sh.add')}</h3>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Field label={t('platform.sh.method')}>
          <select value={method} onChange={(e) => setMethod(e.target.value as (typeof METHODS)[number])}>
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {m === '*' ? t('platform.sh.any') : m}
              </option>
            ))}
          </select>
        </Field>
        <div style={{ flex: 1, minWidth: 260 }}>
          <Field label={t('platform.sh.path')} hint={t('platform.sh.pathHint')} wide>
            <input dir="ltr" required maxLength={200} placeholder="/api/hooks/orders/*" value={path} onChange={(e) => setPath(e.target.value)} style={{ width: '100%' }} />
          </Field>
        </div>
      </div>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <Field label={t('platform.sh.reason')} wide>
            <input required minLength={3} maxLength={300} placeholder={t('platform.sh.reasonHint')} value={reason} onChange={(e) => setReason(e.target.value)} style={{ width: '100%' }} />
          </Field>
        </div>
        <Field label={t('platform.sh.duration')}>
          <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {DURATIONS.map((m) => (
              <option key={m} value={m}>
                {m < 60 ? t('platform.sh.mins', { count: m }) : t('platform.sh.hours', { count: m / 60 })}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="row" style={{ gap: 8, marginTop: 12 }}>
        <div className="tabs">
          {(['watch', 'block'] as const).map((m) => (
            <button type="button" key={m} className={`tab ${mode === m ? 'on' : ''}`} onClick={() => setMode(m)}>
              {m === 'watch' ? '👁 ' : '⛔ '}
              {t(`platform.sh.${m}`)}
            </button>
          ))}
        </div>
        <span className="grow" />
        <button className={`btn ${mode === 'block' ? 'danger' : 'primary'}`} disabled={add.isPending}>
          {add.isPending ? '…' : t('platform.sh.create')}
        </button>
      </div>
    </form>
  );
}

function ShieldLine({ s, live, demo }: { s: Row; live?: boolean; demo?: boolean }) {
  const { t } = useTranslation();
  const mode = usePAction('p.shields.mode');
  const lift = usePAction('p.shields.lift');
  const left = Math.max(0, Math.round((Date.parse(s.endsAt) - Date.now()) / 60_000));
  const busy = mode.isPending || lift.isPending;
  return (
    <li>
      <span className="muted small">{dateTime(s.createdAt)}</span>
      <span>
        <b>
          {s.mode === 'block' ? '⛔ ' : '👁 '}
          {t(`platform.sh.${s.mode}`)}
        </b>{' '}
        <code dir="ltr">
          {s.method === '*' ? '' : `${s.method} `}
          {s.path}
        </code>{' '}
        — {s.reason}
        <br />
        <span className="muted small">
          {live ? `${t('platform.sh.endsAt', { date: dateTime(s.endsAt) })} · ${t('platform.sh.left', { min: left })}` : s.liftedAt ? t('platform.sh.lifted', { name: s.liftedBy ?? '' }) : t('platform.sh.expired')}
          {' · '}
          {t('platform.sh.hits', { n: s.hits })} · {t('platform.sh.by', { name: s.createdBy })}
        </span>
      </span>
      {live && (
        <span className="row" style={{ gap: 6 }}>
          <button type="button" className="btn small" disabled={busy || demo} onClick={() => mode.mutate({ id: s.id, mode: s.mode === 'block' ? 'watch' : 'block' })}>
            {t(s.mode === 'block' ? 'platform.sh.toWatch' : 'platform.sh.toBlock')}
          </button>
          <button type="button" className="btn small danger" disabled={busy || demo} onClick={() => window.confirm(t('platform.sh.liftConfirm')) && lift.mutate({ id: s.id })}>
            {t('platform.sh.lift')}
          </button>
        </span>
      )}
    </li>
  );
}

/** The demo site (no server): what the page looks like with two shields. */
const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const DEMO: POut<'p.shields.list'> = {
  active: [
    { id: 2, method: 'POST', path: '/api/hooks/orders/*', mode: 'block', reason: 'Commandes en masse depuis un faux site', endsAt: at(170), createdAt: at(-10), createdBy: 'Pilotix', liftedAt: null, liftedBy: null, hits: 412, lastHitAt: at(0) },
    { id: 3, method: '*', path: '/api/lp/geo/*', mode: 'watch', reason: 'Trop de requêtes, à vérifier', endsAt: at(50), createdAt: at(-10), createdBy: 'Pilotix', liftedAt: null, liftedBy: null, hits: 37, lastHitAt: at(0) },
  ],
  ended: [{ id: 1, method: 'GET', path: '/api/hooks/cron', mode: 'watch', reason: 'Test', endsAt: at(-60), createdAt: at(-120), createdBy: 'Pilotix', liftedAt: at(-90), liftedBy: 'Pilotix', hits: 0, lastHitAt: null }],
};
