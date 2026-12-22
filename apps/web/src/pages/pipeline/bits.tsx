// The small pieces the Leads pages share: an answer's chip, the calls' dots, the score, the time since, the « Rappeler… »
// and « Pourquoi ? » sheets, the WhatsApp link of a booked RDV.
import { algiersParts, answerTone, fillReminder, type LeadQuestion, LEADS_LIMITS, phoneIntl, type ReminderLang, reminderLang } from '@pilotix/shared';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { callWhen, clock, da, since, weekday, when } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { Icon } from '../../ui/kit';
import { Modal } from '../../ui/modal';

export type Lead = Out<'pipeline.list'>['rows'][number];
export type Settings = Out<'pipeline.settings'>['settings'];

/** « 05 50 12 34 56 » */
export const phoneShown = (p: string) => p.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})$/, '$1 $2 $3 $4');
/** At the door, the number half hidden: « 0661 •• •• 42 ». */
export const phoneMasked = (p: string) => p.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})$/, '$1 •• •• $4');

/** A day's name for a group: « Aujourd’hui », « Demain », else « mardi 23 décembre ». */
export function dayName(iso: string): string {
  const near = callWhen(iso, true);
  const s = /\d/.test(near) ? weekday(iso) : near;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The RDV's day in the person's words: where it stands (waiting, came, paid, absent). */
export type DoorState = 'waiting' | 'came' | 'paid' | 'absent';
export const doorState = (l: Lead): DoorState => (l.paidAt ? 'paid' : l.cameAt ? 'came' : l.absentAt ? 'absent' : 'waiting');

/** Where it came from and when: « Formulaire Meta · il y a 4 min ». */
export function Origin({ l }: { l: Lead }) {
  const { t } = useTranslation();
  const recent = Date.now() - Date.parse(l.createdAt) < 86_400_000;
  return (
    <span className="ldf-sub">
      {t(`leadsflow.src.${l.source}`)} · {recent ? t('leadsflow.ago', { d: since(l.createdAt) }) : when(l.createdAt)}
    </span>
  );
}

/** An answer: ✓ good, ~ in between, ✗ a no, or « À demander » (tablet: « ? »). */
export function AnswerChip({ q, l, mini = false }: { q: LeadQuestion; l: Lead; mini?: boolean }) {
  const { t } = useTranslation();
  const a = q.answers.find((x) => x.id === l.answers[q.id]);
  const tone = answerTone(q, l.answers[q.id]);
  if (tone === 'ask')
    return (
      <span className={`ldf-ask ${mini ? 'mini' : ''}`} title={q.label}>
        {mini ? (
          `${q.short} ?`
        ) : (
          <>
            <span className="ldf-ask-l">{t('leadsflow.ask')}</span>
            <span className="ldf-ask-q" aria-hidden="true">
              ?
            </span>
          </>
        )}
      </span>
    );
  return (
    <span className={`ldf-a ${tone} ${mini ? 'mini' : ''}`} title={`${q.label} ${a?.label ?? ''}`}>
      <Icon name={tone === 'no' ? 'x' : tone === 'mid' ? 'minus' : 'check'} />
      <span dir="auto">{mini ? `${q.short} · ${a?.label ?? ''}` : a?.label}</span>
    </span>
  );
}

/** The calls without an answer, as dots (3 by default), and a call back's time. */
export function Tries({ l, max }: { l: Lead; max: number }) {
  const { t } = useTranslation();
  const due = l.callAt && Date.parse(l.callAt) <= Date.now();
  return (
    <span className="ldf-tries-w">
      <span className="ldf-tries" title={t('leadsflow.triesN', { count: l.tries })} aria-label={t('leadsflow.triesN', { count: l.tries })}>
        {Array.from({ length: Math.max(max, l.tries) }, (_, i) => (
          <i key={i} className={i < l.tries ? 'f' : ''} />
        ))}
      </span>
      {l.callAt && <span className={`ldf-cb ${due ? 'due' : ''}`}>{due ? t('leadsflow.callNow') : t('leadsflow.callAt', { when: callWhen(l.callAt) })}</span>}
    </span>
  );
}

/** The score, in its colour (green: to the closer, orange: to call, red: out). */
export function Score({ l }: { l: Lead }) {
  const { t } = useTranslation();
  return (
    <span className={`ldf-score ${l.color}`} title={t(`leadsflow.color.${l.color}`)}>
      {l.score}
    </span>
  );
}

/** A sheet's frame: its title, its body, its two buttons at the thumb on a phone. */
export function Sheet({ title, onClose, children, foot }: { title: string; onClose: () => void; children: ReactNode; foot: ReactNode }) {
  return (
    <Modal sheet title={title} onClose={onClose} footer={<div className="ldf-foot">{foot}</div>} className="ldf-dlg">
      <div className="ldf-form">{children}</div>
    </Modal>
  );
}

/** « Rappeler… »: in 1 h, in 3 h, tomorrow 10:00 or 18:00, or a day and an hour. */
export function CallbackSheet({ l, step, onClose }: { l: Lead; step: 'filtre' | 'qualifies'; onClose: () => void }) {
  const { t } = useTranslation();
  const call = useAction('pipeline.call', { success: t('leadsflow.done.callback'), onDone: onClose });
  const now = Date.now();
  const at = (h: number) => {
    const p = algiersParts(new Date(now + 86_400_000).toISOString());
    return new Date(`${p.date}T${String(h).padStart(2, '0')}:00:00+01:00`).toISOString();
  };
  const quick = [
    { k: 'in1h', v: new Date(now + 3_600_000).toISOString() },
    { k: 'in3h', v: new Date(now + 3 * 3_600_000).toISOString() },
    { k: 'tomorrow10', v: at(10) },
    { k: 'tomorrow18', v: at(18) },
  ];
  const [pick, setPick] = useState(quick[0].v);
  const [own, setOwn] = useState('');
  const value = own ? new Date(`${own}:00+01:00`).toISOString() : pick;
  return (
    <Sheet
      title={t('leadsflow.cb.title', { name: l.name })}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={call.isPending || Date.parse(value) <= Date.now()} onClick={() => call.mutate({ id: l.id, step, result: 'callback', callAt: value })}>
            {t('leadsflow.cb.save')}
          </button>
        </>
      }
    >
      <div className="ldf-opts" role="radiogroup" aria-label={t('leadsflow.cb.title', { name: l.name })}>
        {quick.map((x) => (
          <button key={x.k} type="button" role="radio" aria-checked={!own && pick === x.v} className={`ldf-opt ${!own && pick === x.v ? 'on' : ''}`} onClick={() => (setOwn(''), setPick(x.v))}>
            <b>{t(`leadsflow.cb.${x.k}`)}</b>
            <small>{when(x.v)}</small>
          </button>
        ))}
      </div>
      <label className="field">
        <span className="lab">{t('leadsflow.cb.other')}</span>
        <input type="datetime-local" value={own} onChange={(e) => setOwn(e.target.value)} />
      </label>
    </Sheet>
  );
}

/** « Pourquoi ? » before « Non qualifié » or « Perdu »: a usual reason in one tap, or one's own words. */
export function ReasonSheet({ l, kind, onClose }: { l: Lead; kind: 'unqualify' | 'lose'; onClose: () => void }) {
  const { t } = useTranslation();
  const unq = useAction('pipeline.unqualify', { success: t('leadsflow.done.unqualified', { name: l.name }), onDone: onClose });
  const lose = useAction('pipeline.lose', { success: t('leadsflow.done.lost', { name: l.name }), onDone: onClose });
  const reasons = (t(`leadsflow.reasons.${kind}`, { returnObjects: true }) as string[]) ?? [];
  const [pick, setPick] = useState(reasons[0] ?? '');
  const [own, setOwn] = useState('');
  const reason = own.trim() || pick;
  const busy = unq.isPending || lose.isPending;
  const go = () => (kind === 'unqualify' ? unq.mutate({ id: l.id, reason }) : lose.mutate({ id: l.id, reason }));
  return (
    <Sheet
      title={t(`leadsflow.why.${kind}`, { name: l.name })}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn danger" disabled={busy || !reason} onClick={go}>
            {t(`leadsflow.act.${kind}`)}
          </button>
        </>
      }
    >
      <div className="ldf-opts" role="radiogroup" aria-label={t(`leadsflow.why.${kind}`, { name: l.name })}>
        {reasons.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={!own && pick === r} className={`ldf-opt ${!own && pick === r ? 'on' : ''}`} onClick={() => (setOwn(''), setPick(r))}>
            <b>{r}</b>
          </button>
        ))}
      </div>
      <label className="field">
        <span className="lab">{t('leadsflow.why.own')}</span>
        <input value={own} maxLength={200} onChange={(e) => setOwn(e.target.value)} />
      </label>
    </Sheet>
  );
}

const LOCALE: Record<ReminderLang, string> = { fr: 'fr-FR', en: 'en-GB', ar: 'ar-DZ' };
const NEAR: Record<ReminderLang, [today: string, tomorrow: string]> = { fr: ['aujourd’hui', 'demain'], en: ['today', 'tomorrow'], ar: ['اليوم', 'غدًا'] };
/** The RDV's day and hour in the message's own language (never the screen's): « demain », « samedi 2 janvier »; 09:00. */
export function rdvWords(at: string, lang: ReminderLang): { jour: string; heure: string } {
  const p = algiersParts(at);
  const days = Math.round((Date.parse(p.date) - Date.parse(algiersParts(new Date().toISOString()).date)) / 86_400_000);
  const jour = days === 0 || days === 1 ? NEAR[lang][days] : new Intl.DateTimeFormat(LOCALE[lang], { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Algiers' }).format(Date.parse(at));
  return { jour, heure: p.time };
}

/** The day-before reminder on WhatsApp, with the boutique's words (RDV › Réglages) and this person's RDV. */
export function reminderUrl(l: Lead, shop: string, tpl: string): string {
  const at = l.rdvSession?.startsAt ?? l.rdvAt ?? '';
  const lang = reminderLang(tpl);
  const text = fillReminder(
    tpl,
    {
      prenom: l.name.split(' ')[0] ?? '',
      boutique: shop,
      ...(at ? rdvWords(at, lang) : { jour: '', heure: '' }),
      lieu: l.rdvSession ? [l.rdvSession.city, l.rdvSession.place].filter(Boolean).join(', ') : '',
      session: l.rdvSession?.title ?? '',
    },
    lang,
  );
  return `https://wa.me/${phoneIntl(l.phone)}?text=${encodeURIComponent(text)}`;
}

/** An amount typed in DA: « 25 000 », « 25.000 », « 25 000,00 DA » all give 25000 (cents dropped, never ×100). */
export const amountOf = (typed: string) => Math.round(Number((typed.replace(/[^\d.,]/g, '').split(/[.,](?=\d{1,2}$)/)[0] ?? '').replace(/[^\d]/g, '')) || 0);

/** « Payé »: what the person paid (the session's price, or another amount), marked by the boutique's own staff. */
export function PaidSheet({ l, onClose }: { l: Lead; onClose: () => void }) {
  const { t } = useTranslation();
  const paid = useAction('pipeline.paid', { success: t('leadsflow.done.paid', { name: l.name }), onDone: onClose });
  const due = l.due;
  const [own, setOwn] = useState(due ? String(due) : '');
  const amount = amountOf(own);
  const ok = amount > 0 && amount <= LEADS_LIMITS.amount;
  return (
    <Sheet
      title={t('leadsflow.door.paidTitle', { name: l.name })}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={!ok || paid.isPending} onClick={() => paid.mutate({ id: l.id, amount })}>
            {ok ? t('leadsflow.door.paidSave', { amount: da(amount) }) : t('leadsflow.door.paid')}
          </button>
        </>
      }
    >
      {due ? (
        <div className="ldf-opts" role="radiogroup" aria-label={t('leadsflow.door.amount')}>
          <button type="button" role="radio" aria-checked={amount === due} className={`ldf-opt ${amount === due ? 'on' : ''}`} onClick={() => setOwn(String(due))}>
            <b>{da(due)}</b>
            <small>{l.offer && l.offer.parts > 1 ? t('leadsflow.door.firstOf', { total: da(l.offer.price), count: l.offer.parts }) : l.offer ? t('leadsflow.door.agreed') : t('leadsflow.door.full')}</small>
          </button>
        </div>
      ) : null}
      <label className="field">
        <span className="lab">{t('leadsflow.door.amount')}</span>
        <input inputMode="numeric" value={own} onChange={(e) => setOwn(e.target.value)} placeholder="25 000" />
      </label>
      <p className="ldf-sub">{t('leadsflow.door.paidHelp')}</p>
    </Sheet>
  );
}

/** Came, nothing paid after 2 days: the agent asks the person and writes down what they said. */
export function AskPaidSheet({ l, onClose }: { l: Lead; onClose: () => void }) {
  const { t } = useTranslation();
  const said = useAction('pipeline.paySaid', { success: t('leadsflow.done.paySaid'), onDone: onClose });
  const [pick, setPick] = useState<'paid' | 'not_paid' | null>(null);
  return (
    <Sheet
      title={t('leadsflow.venus.askTitle', { name: l.name })}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className={`btn ${pick === 'paid' ? 'danger' : 'primary'}`} disabled={!pick || said.isPending} onClick={() => pick && said.mutate({ id: l.id, said: pick })}>
            {t('leadsflow.venus.askSave')}
          </button>
        </>
      }
    >
      <div className="ldf-opts" role="radiogroup" aria-label={t('leadsflow.venus.askTitle', { name: l.name })}>
        {(['not_paid', 'paid'] as const).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={pick === k} className={`ldf-opt ${pick === k ? 'on' : ''}`} onClick={() => setPick(k)}>
            <b>{t(`leadsflow.venus.said.${k}`)}</b>
            <small>{t(`leadsflow.venus.saidHelp.${k}`)}</small>
          </button>
        ))}
      </div>
    </Sheet>
  );
}

/** Another RDV (an « Absent », or a day that must move): a session with a free seat, or a day and an hour. */
export function RebookSheet({ l, onClose }: { l: Lead; onClose: () => void }) {
  const { t } = useTranslation();
  const ses = useRpc('pipeline.sessions', {});
  const book = useAction('pipeline.book', { success: t('leadsflow.done.booked', { name: l.name }), onDone: onClose });
  const [pick, setPick] = useState<number | null>(null);
  const [own, setOwn] = useState('');
  const at = own ? new Date(`${own}:00+01:00`).toISOString() : null;
  const can = (pick !== null || (at !== null && Date.parse(at) > Date.now())) && !book.isPending;
  return (
    <Sheet
      title={t('leadsflow.absent.rebookTitle', { name: l.name })}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={!can} onClick={() => book.mutate(pick !== null ? { id: l.id, sessionId: pick } : { id: l.id, at: at! })}>
            {t('leadsflow.act.book')}
          </button>
        </>
      }
    >
      {!!ses.data?.sessions.length && (
        <div className="ldf-opts" role="radiogroup" aria-label={t('leadsflow.session')}>
          {ses.data.sessions.map((x) => (
            <button key={x.id} type="button" role="radio" disabled={x.free <= 0} aria-checked={pick === x.id} className={`ldf-opt ${pick === x.id ? 'on' : ''}`} onClick={() => (setOwn(''), setPick(x.id))}>
              <b>{when(x.startsAt)}</b>
              <small dir="auto">{[x.title, x.city, x.free > 0 ? t('leadsflow.freeSeats', { count: x.free }) : t('leadsflow.full')].filter(Boolean).join(' · ')}</small>
            </button>
          ))}
        </div>
      )}
      <label className="field">
        <span className="lab">{t('leadsflow.dayHour')}</span>
        <input type="datetime-local" value={own} onChange={(e) => (setPick(null), setOwn(e.target.value))} />
      </label>
    </Sheet>
  );
}

/** WhatsApp, with the RDV's message ready (the person keeps the day, the hour and the place). */
export function waRdvUrl(l: Lead, shop: string, t: (k: string, o?: Record<string, unknown>) => string): string {
  const at = l.rdvSession?.startsAt ?? l.rdvAt;
  const where = l.rdvSession ? [l.rdvSession.city, l.rdvSession.place].filter(Boolean).join(', ') : '';
  const text = t(where ? 'leadsflow.wa.rdvAt' : 'leadsflow.wa.rdv', { name: l.name.split(' ')[0], shop, when: at ? when(at) : '', where, title: l.rdvSession?.title || shop });
  return `https://wa.me/${phoneIntl(l.phone)}?text=${encodeURIComponent(text)}`;
}

/** A call button: the phone opens, and the lead's panel too. */
export function CallLink({ l, onOpen, small = false, label = true }: { l: Lead; onOpen: () => void; small?: boolean; label?: boolean }) {
  const { t } = useTranslation();
  return (
    <a className={`btn ${small ? 'small' : ''} ldf-call`} href={`tel:${l.phone}`} onClick={onOpen} aria-label={t('leadsflow.callX', { name: l.name })}>
      <Icon name="phone" />
      {label && <span className="ldf-call-l">{t('leadsflow.call')}</span>}
    </a>
  );
}
