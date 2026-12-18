// Confirmation › En cours: the orders there for more than the shop's hours (36 at the start) — the owner, 18 Dec 2026:
// « when order is beyond 36h it goes red and goes to the top … our team stuck with the encours … superviseur will know and
// get involved ». Over the list, for who leads (the owner, the agent managers, an agency's chief and chefs d'équipe), the
// red box: each person, his number first, what it is worth and since when the oldest one waits; « Voir » shows his orders
// in the list, « Donner à… » passes them to someone else (the same people as « Assigner » over the list). No such order:
// no box. In the list those orders are red and first, with « Depuis 2 j 5 h » next to their chrono.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { da, n } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { store } from '../../lib/store';
import { PickList, type PickOption } from '../../ui/assignOptions';
import { Icon } from '../../ui/kit';
import { cdText } from './Countdown';
import './old.css';

export type OldPerson = Out<'confirmation.old'>['people'][number];

/** « 8 j 17 h » since `at`, in one piece inside a sentence: from left to right, or from right to left in Arabic (its first
 *  letter decides: FSI) */
const ageOf = (at: number) => `\u2068${cdText(Date.now() - at).replace(/ /g, '\u00a0')}\u2069`;

/** « Depuis 8 j 17 h »: how long an order has been in En cours (a table row, a phone card). */
export function SinceTag({ at }: { at: number | null | undefined }) {
  const { t } = useTranslation();
  if (!at) return null;
  const d = ageOf(at);
  return (
    <span className="cfo-since" title={t('confirmation.old.sinceTitle', { d })} data-g="conf-since">
      {t('confirmation.old.since', { d })}
    </span>
  );
}

/** people shown before « Voir N autres personnes » */
const FIRST = 5;

export function OldBox({ options, onGive, onSee, seeing, onLoaded }: {
  /** who can receive this person's orders */
  options: (p: OldPerson) => PickOption[];
  onGive: (p: OldPerson, value: string) => void;
  onSee: (p: OldPerson) => void;
  /** the list shows this person's orders now */
  seeing: (p: OldPerson) => boolean;
  /** each time its numbers come */
  onLoaded: (people: OldPerson[]) => void;
}) {
  const { t } = useTranslation();
  const q = useRpc('confirmation.old', {}, { refetchInterval: 60_000 });
  // folded by hand: its line stays (the number is never out of sight), remembered on this device
  const [open, setOpen] = useState(() => store.get('conf-old') !== '0');
  const [all, setAll] = useState(false);
  const D = q.data;
  useEffect(() => {
    if (D) onLoaded(D.people);
  }, [D]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!D?.n) return null;
  const people = all ? D.people : D.people.slice(0, D.people.length > FIRST + 1 ? FIRST : FIRST + 1);
  const rest = D.people.length - people.length;
  return (
    <section className={`cfo${open ? '' : ' folded'}`} data-g="conf-old" aria-label={t('confirmation.old.title', { count: D.n, h: D.hours })}>
      <button
        type="button"
        className="cfo-h"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          store.set('conf-old', open ? '0' : '1');
        }}
      >
        <span className="cfo-ic">
          <Icon name="alert" />
        </span>
        <span className="cfo-t">
          <b>{t('confirmation.old.title', { count: D.n, h: D.hours })}</b>
          <small>{t('confirmation.old.worth', { v: da(D.value) })}</small>
        </span>
        <svg className="cfo-ch" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
        </svg>
      </button>
      {open && (
        <ul className="cfo-l">
          {people.map((p) => {
            const name = p.kind === 'none' ? t('confirmation.old.none') : p.name;
            const opts = options(p);
            const on = seeing(p);
            return (
              <li key={p.key} className={on ? 'on' : undefined}>
                <b className="cfo-n ltr">{n(p.n)}</b>
                <span className="cfo-who">
                  <b>
                    {p.kind === 'agency' && <Icon name="briefcase" />}
                    {name}
                  </b>
                  <small>
                    <span className="ltr">{da(p.value)}</span> · {t('confirmation.old.oldest', { d: ageOf(p.since) })}
                  </small>
                </span>
                <span className="cfo-b">
                  <button type="button" className="btn small" aria-pressed={on} onClick={() => onSee(p)}>
                    {t(on ? 'confirmation.old.seeAll' : 'confirmation.old.see')}
                  </button>
                  {opts.length > 0 && (
                    <label className="btn small cfo-give">
                      <Icon name="userplus" />
                      <span>{t('confirmation.old.give')}</span>
                      <select value="" aria-label={t('confirmation.old.giveOf', { name })} onChange={(e) => e.target.value && onGive(p, e.target.value)}>
                        <option value="" hidden>
                          {t('confirmation.old.give')}
                        </option>
                        <PickList options={opts} />
                      </select>
                    </label>
                  )}
                </span>
              </li>
            );
          })}
          {(rest > 0 || all) && D.people.length > FIRST + 1 && (
            <li className="cfo-more">
              <button type="button" onClick={() => setAll(!all)}>
                {all ? t('confirmation.old.less') : t('confirmation.old.more', { count: rest })}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
