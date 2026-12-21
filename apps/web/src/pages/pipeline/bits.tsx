// The small pieces the Leads pages share: an answer's chip, the calls' dots, the score, the time since, the « Rappeler… »
// and « Pourquoi ? » sheets, the WhatsApp link of a booked RDV.
import { algiersParts, answerTone, type LeadQuestion, phoneIntl } from '@pilotix/shared';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { callWhen, since, when } from '../../lib/format';
import { useAction } from '../../lib/query';
import { Icon } from '../../ui/kit';
import { Modal } from '../../ui/modal';

export type Lead = Out<'pipeline.list'>['rows'][number];
export type Settings = Out<'pipeline.settings'>['settings'];

/** « 05 50 12 34 56 » */
export const phoneShown = (p: string) => p.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})$/, '$1 $2 $3 $4');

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
