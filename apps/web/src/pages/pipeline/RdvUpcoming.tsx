// RDV › À venir (the owner's design, 21 Dec 2026: grouped by session, « Envoyer N rappels »): the RDV to come, a group per
// session of a training (or per day for a day and an hour), with who still needs the day-before reminder. The reminders
// go one tap each (the owner's choice 4, 22 Dec 2026: « one tap now, automatic later »): WhatsApp opens with the
// boutique's message (RDV › Réglages) and Pilotix writes down who sent it.
import { algiersParts } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { clock, da } from '../../lib/format';
import { useAction } from '../../lib/query';
import { rightOn } from '../../lib/rights';
import { useSession } from '../../lib/session';
import { Icon } from '../../ui/kit';
import { CallLink, dayName, type Lead, phoneShown, RebookSheet, reminderUrl, type Settings, Sheet } from './bits';

interface Group {
  key: string;
  title: string;
  sub: string;
  at: string;
  rows: Lead[];
  /** its reminders go now: the RDV is tomorrow or the day after (a day off before it) */
  due: boolean;
}

const DAY = 86_400_000;
/** Days from today to that day, in Algiers: 1 = tomorrow. */
const daysTo = (iso: string) => Math.round((Date.parse(algiersParts(iso).date) - Date.parse(algiersParts(new Date().toISOString()).date)) / DAY);

/** A session's group (its title, its place), or a day's (its date). */
function groupsOf(rows: Lead[]): Group[] {
  const out = new Map<string, Group>();
  for (const l of rows) {
    const at = l.rdvSession?.startsAt ?? l.rdvAt ?? '';
    const day = at.slice(0, 10);
    const key = l.rdvSession ? `s${l.rdvSession.id}` : `d${day}`;
    let g = out.get(key);
    if (!g) {
      const due = !!at && daysTo(at) <= 2;
      g = l.rdvSession
        ? { key, title: l.rdvSession.title, sub: [dayName(at), clock(at), l.rdvSession.city, l.rdvSession.place].filter(Boolean).join(' · '), at, rows: [], due }
        : { key, title: dayName(at), sub: '', at, rows: [], due };
      out.set(key, g);
    }
    g.rows.push(l);
  }
  return [...out.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function RdvUpcoming({ rows, settings }: { rows: Lead[]; settings: Settings }) {
  const { t } = useTranslation();
  const [send, setSend] = useState<Group | null>(null);
  const can = rightOn('act:pipeline.close');
  return (
    <div className="ldf-groups">
      {groupsOf(rows).map((g) => {
        const left = g.rows.filter((l) => !l.remindedAt).length;
        return (
          <section key={g.key} className="ldf-group">
            <header className="ldf-group-h">
              <div className="ldf-group-t">
                <b dir="auto">{g.title}</b>
                {g.sub && (
                  <span className="ldf-sub" dir="auto">
                    {g.sub}
                  </span>
                )}
              </div>
              <span className="ldf-group-n">{t('leadsflow.remind.people', { count: g.rows.length })}</span>
              {can &&
                (!left ? (
                  <span className="ldf-done">
                    <Icon name="check" />
                    {t('leadsflow.remind.allSent')}
                  </span>
                ) : g.due ? (
                  <button type="button" className="btn primary small" onClick={() => setSend(g)}>
                    <Icon name="whatsapp" />
                    {t('leadsflow.remind.send', { count: left })}
                  </button>
                ) : (
                  <span className="ldf-later">
                    <Icon name="clock" />
                    {t('leadsflow.remind.later', { day: dayName(new Date(Date.parse(g.at) - DAY).toISOString()) })}
                  </span>
                ))}
            </header>
            <ul className="ldf-glist">
              {g.rows.map((l) => (
                <UpRow key={l.id} l={l} showTime={!l.rdvSession} due={g.due} />
              ))}
            </ul>
          </section>
        );
      })}
      {send && <RemindSheet group={send} tpl={settings.reminder} onClose={() => setSend(null)} />}
    </div>
  );
}

function UpRow({ l, showTime, due }: { l: Lead; showTime: boolean; due: boolean }) {
  const { t } = useTranslation();
  const [move, setMove] = useState(false);
  const at = l.rdvSession?.startsAt ?? l.rdvAt;
  return (
    <li className="ldf-uprow">
      {showTime && at && <span className="ldf-gtime">{clock(at)}</span>}
      <div className="ldf-sid">
        <b dir="auto">{l.name}</b>
        <span className="ldf-sub">
          <span className="ltr">{phoneShown(l.phone)}</span>
          {l.price ? ` · ${da(l.price)}` : ''}
          {l.closer ? ` · ${t('leadsflow.closerX', { name: l.closer })}` : ''}
        </span>
      </div>
      {l.remindedAt ? (
        <span className="ldf-st came">
          <Icon name="check" />
          {t('leadsflow.remind.sent')}
        </span>
      ) : due ? (
        <span className="ldf-st waiting">{t('leadsflow.remind.todo')}</span>
      ) : null}
      <div className="ldf-sacts">
        <CallLink l={l} onOpen={() => undefined} small label={false} />
        {rightOn('act:pipeline.close') && (
          <button type="button" className="btn small" onClick={() => setMove(true)} aria-label={t('leadsflow.absent.moveX', { name: l.name })}>
            <Icon name="calendar" />
            <span className="ldf-call-l">{t('leadsflow.absent.move')}</span>
          </button>
        )}
      </div>
      {move && <RebookSheet l={l} onClose={() => setMove(false)} />}
    </li>
  );
}

/** « Envoyer N rappels »: each person's WhatsApp, one tap each; the ones sent are ticked. */
function RemindSheet({ group, tpl, onClose }: { group: Group; tpl: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const shop = session?.shop?.name ?? '';
  const mark = useAction('pipeline.reminded', { silent: true });
  const [sent, setSent] = useState<Set<number>>(() => new Set(group.rows.filter((l) => l.remindedAt).map((l) => l.id)));
  const done = sent.size;
  return (
    <Sheet
      title={t('leadsflow.remind.title', { title: group.title })}
      onClose={onClose}
      foot={
        <button type="button" className="btn primary" onClick={onClose}>
          {t('leadsflow.remind.close', { done, count: group.rows.length })}
        </button>
      }
    >
      <p className="ldf-sub">{t('leadsflow.remind.help')}</p>
      <ul className="ldf-rlist">
        {group.rows.map((l) => {
          const ok = sent.has(l.id);
          return (
            <li key={l.id} className={ok ? 'ok' : ''}>
              <div className="ldf-sid">
                <b dir="auto">{l.name}</b>
                <span className="ldf-sub ltr">{phoneShown(l.phone)}</span>
              </div>
              <a
                className={`btn small ${ok ? '' : 'primary'}`}
                href={reminderUrl(l, shop, tpl)}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('leadsflow.remind.sendX', { name: l.name })}
                onClick={() => {
                  if (ok) return;
                  setSent((s) => new Set(s).add(l.id));
                  mark.mutate({ id: l.id });
                }}
              >
                <Icon name={ok ? 'check' : 'whatsapp'} />
                {ok ? t('leadsflow.remind.sent') : t('leadsflow.remind.one')}
              </a>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
