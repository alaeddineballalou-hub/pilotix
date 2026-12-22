// RDV › Réglages (the boutique's owners): the training's sessions (a day, its hours, a place, its seats, its price: the
// closer books on them, the door reads the price) and the day-before reminder's words, with a preview.
import { algiersParts, type Business, fillReminder, LEADS_LIMITS, RDV_LIMITS, reminderLang } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { clock, da, weekday } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { ErrorBox, Icon, Loading } from '../../ui/kit';
import { ConfirmButton } from '../admin/bits';
import { rdvWords, type Settings, Sheet } from './bits';

type Ses = Out<'pipeline.sessionsAll'>['sessions'][number];

export function RdvSettings({ settings, business }: { settings: Settings; business: Business }) {
  const sessions = business === 'formation' || business === 'ecole';
  return (
    <div className="ldf-set">
      {sessions ? <Sessions /> : <NoSessions />}
      <Reminder settings={settings} />
    </div>
  );
}

function NoSessions() {
  const { t } = useTranslation();
  return (
    <section className="ldf-set-card">
      <h2>{t('leadsflow.sess.title')}</h2>
      <p className="ldf-set-help">{t('leadsflow.sess.dayHour')}</p>
    </section>
  );
}

function Sessions() {
  const { t } = useTranslation();
  const q = useRpc('pipeline.sessionsAll', {});
  const [edit, setEdit] = useState<Ses | 'new' | null>(null);
  const archive = useAction('pipeline.sessionArchive', { success: t('leadsflow.sess.archived') });
  const open = useAction('pipeline.sessionSave', { success: t('leadsflow.sess.saved') });
  const coming = q.data?.sessions.filter((s) => !s.past) ?? [];
  const past = q.data?.sessions.filter((s) => s.past) ?? [];
  const row = (s: Ses) => (
    <li key={s.id} className={`ldf-sess ${s.past ? 'past' : ''}`}>
      <div className="ldf-sess-d">
        <b>{weekday(s.startsAt, true)}</b>
        <span className="ldf-sub">
          {clock(s.startsAt)}
          {s.end ? `–${s.end}` : ''}
        </span>
      </div>
      <div className="ldf-sid">
        <b dir="auto">{s.title}</b>
        <span className="ldf-sub" dir="auto">
          {[s.city, s.place].filter(Boolean).join(' · ') || '—'}
        </span>
      </div>
      <span className="ldf-sess-n">{t('leadsflow.sess.taken', { n: s.held, of: s.seats })}</span>
      <span className="ldf-sess-p">{s.price ? da(s.price) : t('leadsflow.sess.free')}</span>
      {!s.past && (
        <button
          type="button"
          className={`ldf-st ${s.open ? 'open' : 'shut'}`}
          aria-pressed={s.open}
          disabled={open.isPending}
          onClick={() => open.mutate({ id: s.id, title: s.title, city: s.city, place: s.place, date: s.date, start: s.start, end: s.end, seats: s.seats, price: s.price, open: !s.open })}
          title={t('leadsflow.sess.toggle')}
        >
          {s.open ? t('leadsflow.sess.open') : t('leadsflow.sess.closed')}
        </button>
      )}
      <div className="ldf-sacts">
        <button type="button" className="btn small" onClick={() => setEdit(s)} aria-label={t('leadsflow.sess.editX', { title: s.title })}>
          <Icon name="pencil" />
        </button>
        <ConfirmButton disabled={archive.isPending} question={t('leadsflow.sess.archiveQ', { title: s.title })} onConfirm={() => archive.mutate({ id: s.id })}>
          <Icon name="archive" />
          <span className="sr-only">{t('leadsflow.sess.archiveX', { title: s.title })}</span>
        </ConfirmButton>
      </div>
    </li>
  );
  return (
    <section className="ldf-set-card">
      <div className="ldf-set-top">
        <div>
          <h2>{t('leadsflow.sess.title')}</h2>
          <p className="ldf-set-help">{t('leadsflow.sess.help')}</p>
        </div>
        <button type="button" className="btn primary" onClick={() => setEdit('new')}>
          <Icon name="plus" />
          {t('leadsflow.sess.new')}
        </button>
      </div>
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : !q.data.sessions.length ? (
        <p className="ldf-sub ldf-sess-none">{t('leadsflow.sess.none')}</p>
      ) : (
        <>
          <ul className="ldf-sesslist">{coming.map(row)}</ul>
          {!!past.length && (
            <details className="ldf-sess-past">
              <summary>{t('leadsflow.sess.past', { count: past.length })}</summary>
              <ul className="ldf-sesslist">{past.map(row)}</ul>
            </details>
          )}
        </>
      )}
      {edit && <SessionSheet s={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </section>
  );
}

function SessionSheet({ s, onClose }: { s: Ses | null; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useAction('pipeline.sessionSave', { success: t('leadsflow.sess.saved'), onDone: onClose });
  const [f, setF] = useState({ title: s?.title ?? '', city: s?.city ?? '', place: s?.place ?? '', date: s?.date ?? '', start: s?.start ?? '09:00', end: s?.end ?? '', seats: String(s?.seats ?? 20), price: String(s?.price ?? ''), open: s?.open ?? true });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const seats = Math.round(Number(f.seats) || 0);
  const price = Math.round(Number(f.price.replace(/[^\d]/g, '')) || 0);
  const ok = f.title.trim() && /^\d{4}-\d{2}-\d{2}$/.test(f.date) && /^\d{2}:\d{2}$/.test(f.start) && seats >= 1 && seats <= RDV_LIMITS.sessionSeatsMax;
  return (
    <Sheet
      title={s ? t('leadsflow.sess.editTitle') : t('leadsflow.sess.new')}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!ok || save.isPending}
            onClick={() => save.mutate({ ...(s ? { id: s.id } : {}), title: f.title.trim(), city: f.city.trim(), place: f.place.trim(), date: f.date, start: f.start, end: f.end, seats, price, open: f.open })}
          >
            {t('leadsflow.sess.save')}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="lab">{t('leadsflow.sess.f.title')}</span>
        <input value={f.title} maxLength={RDV_LIMITS.sessionTitleMax} onChange={set('title')} placeholder={t('leadsflow.sess.f.titlePh')} />
      </label>
      <div className="ldf-2">
        <label className="field">
          <span className="lab">{t('leadsflow.sess.f.city')}</span>
          <input value={f.city} maxLength={RDV_LIMITS.sessionCityMax} onChange={set('city')} />
        </label>
        <label className="field">
          <span className="lab">{t('leadsflow.sess.f.place')}</span>
          <input value={f.place} maxLength={RDV_LIMITS.sessionPlaceMax} onChange={set('place')} />
        </label>
      </div>
      <div className="ldf-3">
        <label className="field">
          <span className="lab">{t('leadsflow.sess.f.date')}</span>
          <input type="date" value={f.date} onChange={set('date')} />
        </label>
        <label className="field">
          <span className="lab">{t('leadsflow.sess.f.start')}</span>
          <input type="time" value={f.start} onChange={set('start')} />
        </label>
        <label className="field">
          <span className="lab">{t('leadsflow.sess.f.end')}</span>
          <input type="time" value={f.end} onChange={set('end')} />
        </label>
      </div>
      <div className="ldf-2">
        <label className="field">
          <span className="lab">{t('leadsflow.sess.f.seats')}</span>
          <input type="number" min={1} max={RDV_LIMITS.sessionSeatsMax} value={f.seats} onChange={set('seats')} />
        </label>
        <label className="field">
          <span className="lab">{t('leadsflow.sess.f.price')}</span>
          <input inputMode="numeric" value={f.price} onChange={set('price')} placeholder="25 000" />
        </label>
      </div>
      <label className="ldf-check">
        <input type="checkbox" checked={f.open} onChange={(e) => setF({ ...f, open: e.target.checked })} />
        <span>{t('leadsflow.sess.f.open')}</span>
      </label>
    </Sheet>
  );
}

/** The day-before reminder: its words, the person's RDV in them, and what the person will read. */
function Reminder({ settings }: { settings: Settings }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const [text, setText] = useState(settings.reminder);
  const save = useAction('pipeline.reminderSave', { success: t('leadsflow.remindSet.saved') });
  const changed = text.trim() !== settings.reminder.trim();
  // an RDV tomorrow at 09:00, in the message's own language (what the person reads the day before)
  const lang = reminderLang(text);
  const tomorrow = algiersParts(new Date(Date.now() + 86_400_000).toISOString()).date;
  const sample = fillReminder(text, { prenom: 'Rania', boutique: session?.shop?.name ?? 'Centre', ...rdvWords(`${tomorrow}T08:00:00.000Z`, lang), lieu: 'Alger, Hydra', session: 'E-commerce de zéro' }, lang);
  const vars = ['{prenom}', '{boutique}', '{rdv}', '{jour}', '{heure}', '{lieu}'];
  return (
    <section className="ldf-set-card">
      <h2>{t('leadsflow.remindSet.title')}</h2>
      <p className="ldf-set-help">{t('leadsflow.remindSet.help')}</p>
      <textarea className="ldf-scriptin" rows={4} value={text} maxLength={LEADS_LIMITS.reminder} onChange={(e) => setText(e.target.value)} aria-label={t('leadsflow.remindSet.title')} dir="auto" />
      <div className="ldf-vars">
        {vars.map((v) => (
          <button key={v} type="button" className="ldf-var" onClick={() => setText(`${text}${text.endsWith(' ') || !text ? '' : ' '}${v}`)}>
            {v}
          </button>
        ))}
      </div>
      <div className="ldf-preview">
        <span className="ldf-sub">{t('leadsflow.remindSet.preview')}</span>
        <p dir="auto">{sample}</p>
      </div>
      <div className="ldf-set-foot">
        <button type="button" className="btn primary" disabled={!changed || save.isPending} onClick={() => save.mutate({ reminder: text })}>
          {t('leadsflow.remindSet.save')}
        </button>
      </div>
    </section>
  );
}
