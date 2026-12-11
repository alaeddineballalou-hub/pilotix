// Caisse › Paie (the owner): everyone paid here — the red alerts first (someone without a plan for one of his jobs, a
// payment someone says he did not get), what is ready to pay and the « Payer » that takes it from a caisse, the acomptes
// asked (pay or refuse), each person's plans (one per job), the pay days and acompte rules. The livreurs keep their old
// calculation below for now.
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { CAISSE_LIMITS, payPeriodAt, type PayCalendar } from '@pilotix/shared';
import type { Out } from '../../lib/backend';
import { da, daKeep, when } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { ErrorBox, Help, Icon, Loading } from '../../ui/kit';
import { Sheet } from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { Paie as OldPaie } from '../admin/Paie';
import { Corrections, Orders, PlansCard, ReadyLine, Summary } from './MaPaie';
import { algiersDay, algiersDayStart, boardWithPlans, fromChoices, fromDay } from './paieChange';
import { caisseText, calendarText, PaymentRows, period, PayPayment, payDay, payWhat, shortDay } from './paieParts';
import { inFilter, MonthCard, NO_FILTER, PayFilter, PayFilters, teamOfFn } from './PaieMonth';
import './paie.css';

type Board = Out<'pay.board'>;
/** Where the plans are made: Management › Plans (a store), Facturation › Plans (an agency). */
const plansHref = (b: Board) => (b.cashless ? '#/equipe/paie' : '#/management/plans');
type Person = Board['people'][number];
type PayFor = { kind: 'pay'; person: Person } | { kind: 'acompte'; person: Person; request: NonNullable<Person['request']> };
/**
 * His plans on a job he no longer does (Paie step 1, 11 Dec 2026): they still count — Belkis, Yakoub and Amandine kept a
 * 5 000 DA suivi salary nobody could see, because the board showed only the plans of their jobs. Shown in red, to stop.
 */
const offJob = (p: Person) => p.plans.filter((x) => !p.allowed.includes(x.task));
/**
 * Nothing at all for this person (the owner, 11 Dec 2026: « always people with 0 pay we do not show them »): 0 DA ready
 * and 0 DA running — acomptes counted: one paid above what he earned is money he owes, and he stays —, no acompte
 * asked, no payment waiting for his answer, no plan missing nor left on a job he no longer does (those stay: they are
 * alerts). Hidden from « À payer », behind « Afficher ».
 */
const atZero = (p: Person) => p.ready.total === 0 && p.open.earned === 0 && p.open.net === 0 && !p.request && !p.waiting.length && !p.missing.length && !offJob(p).length;
/** A pay that can be corrected (« Corriger »): a pay ready, or a plan counting now (or money in the period running). */
const fixable = (p: Person) => p.ready.periods.length > 0 || p.plans.length > 0 || p.open.earned !== 0;
/** +1 200 DA / −5 000 DA */
const signed = (v: number) => (v < 0 ? `−${da(-v)}` : `+${da(v)}`);

/** « Salaire fixe »: a whole month, in the pay that holds the 1st of the month (pay.ts › payRows), written on the board. */
function salaryRule(b: Board, lang: string): { month: string; d: string } | null {
  if (b.calendar.every === 'days' && !b.calendar.days.length) return null;
  const first = algiersDayStart(`${algiersDay(Date.parse(b.now)).slice(0, 8)}01`);
  const month = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'Africa/Algiers' }).format(first);
  return { month, d: payDay(new Date(payPeriodAt(b.calendar, first).to).toISOString()) };
}

export function PaieBoard() {
  const { t, i18n } = useTranslation();
  const q = useRpc('pay.board', {});
  const [payFor, setPayFor] = useState<PayFor | null>(null);
  const [plansFor, setPlansFor] = useState<Person | null>(null);
  const [refuse, setRefuse] = useState<Person | null>(null);
  const [settings, setSettings] = useState(false);
  const [open, setOpen] = useState<{ id: number; name: string } | null>(null);
  const [fixFor, setFixFor] = useState<Person | null>(null);
  const [showZero, setShowZero] = useState(false);
  // Mois · Équipe · Agent (the owner, 10 Dec 2026): the month card, and the people to pay below by team and agent
  const [f, setF] = useState<PayFilter>(NO_FILTER);
  const mq = useRpc('pay.month', { month: f.month, ...(f.team ? { teamId: f.team } : {}), ...(f.agent ? { personId: Number(f.agent) } : {}) });
  const b = q.data;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!b) return <Loading />;
  const teamOf = teamOfFn(mq.data?.teams ?? []);
  // the team, then the people turned off whose pay still counts (Paie step 1: listed apart, never in the totals)
  const team = b.people.filter((p) => !p.off);
  const people = team.filter((p) => inFilter(f, teamOf, p.id));
  // the people at 0 DA: counted, not listed (unless « Afficher »)
  const zero = people.filter(atZero);
  const listed = showZero ? people : people.filter((p) => !atZero(p));
  const gone = b.people.filter((p) => !!p.off && inFilter(f, teamOf, p.id));
  const filtered = people.length !== team.length;
  const ready = people.reduce((s, p) => s + Math.max(0, p.ready.total), 0);
  const asks = people.filter((p) => p.request);
  const waiting = people.reduce((s, p) => s + p.waiting.filter((w) => w.status === 'paid').length, 0);
  const running = people.reduce((s, p) => s + p.open.earned, 0);
  const hidden = team.map((p) => ({ p, list: offJob(p) })).filter((x) => x.list.length > 0);
  const rule = salaryRule(b, i18n.language);
  const byId = (id: number) => b.people.find((p) => p.id === id) ?? null;
  const see = (id: number) => setOpen({ id, name: byId(id)?.name ?? mq.data?.everyone.find((p) => p.id === id)?.name ?? '' });
  const readyCell = (p: Person) => {
    // what « Corriger » changed in the pay ready (shown on the line, so nobody wonders where the money went)
    const fixed = p.ready.periods.reduce((s, x) => s + (x.corrected ?? 0), 0);
    return (
      <div className="pb-ready">
        {p.ready.total > 0 ? (
          <>
            <b className="ltr">{da(p.ready.total)}</b>
            <small>
              {period(p.ready.periods[0].from, p.ready.periods[p.ready.periods.length - 1].to)} · {t('paie.board.since', { d: shortDay(p.ready.periods[p.ready.periods.length - 1].to) })}
            </small>
            <button type="button" className="btn primary small" onClick={() => setPayFor({ kind: 'pay', person: p })}>
              {t('paie.board.payBtn', { v: da(p.ready.total) })}
            </button>
          </>
        ) : (
          <span className="pp-muted">{t('paie.board.nothingReady')}</span>
        )}
        {fixed !== 0 && <small className="pb-fixed ltr">{t('paie.board.fix.tag', { v: signed(fixed) })}</small>}
        {fixable(p) && (
          <button type="button" className="pp-link small pb-fix" onClick={() => setFixFor(p)}>
            <Icon name="pencil" /> {t('paie.board.fix.btn')}
          </button>
        )}
      </div>
    );
  };
  const stateCell = (p: Person) => (
    <div className="pb-state">
      {p.waiting.length ? (
        p.waiting.map((w) => (
          <span key={w.id} className={`pp-pill ${w.status === 'not_received' ? 'bad' : 'warn'}`}>
            <Icon name={w.status === 'not_received' ? 'alert' : 'hourglass'} />
            {w.status === 'not_received' ? t('paie.board.notRec', { v: da(w.amount) }) : t('paie.board.waiting', { v: da(w.amount) })}
          </span>
        ))
      ) : p.lastPaid ? (
        <span className="pp-pill ok">
          <Icon name="check" />
          {t('paie.board.allGood')}
        </span>
      ) : (
        <span className="pp-pill off">{t('paie.board.notYet')}</span>
      )}
    </div>
  );
  return (
    <div className="pp pb">
      <div className="pb-top">
        <h2>
          {t('paie.board.title')}
          <Help text={t('paie.board.help')} label={t('paie.board.title')} />
        </h2>
        <span className="pp-muted">{calendarText(b.calendar)}</span>
        <span className="pp-grow" />
        <button type="button" className="btn" onClick={() => setSettings(true)}>
          <Icon name="settings" /> {t('paie.board.settings')}
        </button>
      </div>
      {rule && <p className="pp-muted pb-rule">{t('paie.board.salaryRule', rule)}</p>}

      {b.alerts.noPlan.length > 0 && (
        <section className="pb-alert" role="alert">
          <Icon name="alert" />
          <div className="pp-grow">
            <b>{t('paie.board.noPlan', { count: b.alerts.noPlan.length })}</b>
            <span>{t('paie.board.noPlanSub')}</span>
            <ul>
              {b.alerts.noPlan.map((x) => (
                <li key={x.id}>
                  <b>{x.name}</b> · {x.missing.map((k) => t(`paie.tasks.${k}`)).join(', ')}
                  <button type="button" className="btn small" onClick={() => byId(x.id) && setPlansFor(byId(x.id))}>
                    {t('paie.board.givePlan')}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {hidden.length > 0 && (
        <section className="pb-alert" role="alert">
          <Icon name="alert" />
          <div className="pp-grow">
            <b>{t('paie.board.offJob', { count: hidden.length })}</b>
            <span>{t('paie.board.offJobSub')}</span>
            <ul>
              {hidden.map(({ p, list }) => (
                <li key={p.id}>
                  <b>{p.name}</b> · {list.map((x) => `${t(`paie.tasks.${x.task}`)} : ${x.name}`).join(', ')}
                  <button type="button" className="btn small" onClick={() => setPlansFor(p)}>
                    {t('paie.board.offJobBtn')}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {b.alerts.notReceived.map((x) => (
        <section key={x.id} className="pb-alert" role="alert">
          <Icon name="alert" />
          <div className="pp-grow">
            <b>{t('paie.board.notReceived', { name: x.name, v: da(x.amount) })}</b>
            <span>{t('paie.board.notReceivedSub', { d: when(x.at) })}</span>
          </div>
          <button type="button" className="btn" onClick={() => see(x.personId)}>
            {t('paie.board.see')}
          </button>
        </section>
      ))}

      <PayFilters f={f} onChange={setF} data={mq.data} />
      {mq.error ? (
        <ErrorBox error={mq.error} onRetry={() => mq.refetch()} />
      ) : !mq.data ? (
        <Loading />
      ) : (
        <MonthCard data={mq.data} loading={mq.isPlaceholderData} onOpen={(id, name) => setOpen({ id, name })} />
      )}

      <div className="pb-sec">
        <h2>{t('paie.month.toPay')}</h2>
        <span className="pp-muted">{filtered ? t('paie.month.toPayFiltered', { count: people.length }) : t('paie.month.toPaySub')}</span>
      </div>
      <section className="pp-sum four" aria-label={t('paie.month.toPay')}>
        <div className="pp-cell lead">
          <span>{t('paie.board.kpi.ready')}</span>
          <b className="ltr">{da(ready)}</b>
          <small>{t('paie.board.kpi.readySub', { count: people.filter((p) => p.ready.total > 0).length })}</small>
        </div>
        <div className="pp-cell">
          <span>{t('paie.board.kpi.requests')}</span>
          <b className="ltr">{asks.length}</b>
          <small className="ltr">{da(asks.reduce((s, p) => s + (p.request?.amount ?? 0), 0))}</small>
        </div>
        <div className="pp-cell">
          <span>{t('paie.board.kpi.waiting')}</span>
          <b className="ltr">{waiting}</b>
          <small>{t('paie.board.kpi.waitingSub')}</small>
        </div>
        <div className="pp-cell">
          <span>{t('paie.board.kpi.open')}</span>
          <b className="ltr">{da(running)}</b>
          <small>{t('paie.board.kpi.openSub')}</small>
        </div>
      </section>

      {!listed.length ? (
        <section className="pp-card">
          <p className="pp-empty">{!team.length ? t('paie.board.empty') : people.length ? t('paie.board.allZero') : t('paie.month.noneHere')}</p>
        </section>
      ) : (
        <section className="pp-card pb-list">
          <div className="pb-row pb-th" aria-hidden="true">
            <span>{t('paie.board.col.person')}</span>
            <span>{t('paie.board.col.plans')}</span>
            <span>{t('paie.board.col.ready')}</span>
            <span>{t('paie.board.col.request')}</span>
            <span>{t('paie.board.col.state')}</span>
          </div>
          {listed.map((p) => (
            <div key={p.id} className={`pb-row${atZero(p) ? ' pb-zero' : ''}`}>
              <div className="pb-who">
                <button type="button" className="pp-link" onClick={() => see(p.id)}>
                  {p.name}
                </button>
                <small>{p.plans.length ? t('paie.board.openLine', { v: da(p.open.earned), d: payDay(p.open.to) }) : t('paie.board.noCount')}</small>
              </div>
              <div className="pb-plans">
                {p.allowed.map((k) => {
                  const pl = p.plans.find((x) => x.task === k);
                  const need = p.required.includes(k);
                  if (!pl && !need) return null;
                  return (
                    <span key={k} className={`pp-pill ${pl ? '' : 'bad'}`} title={t(`paie.tasks.${k}`)}>
                      {pl ? <Icon name="receipt" /> : <Icon name="alert" />}
                      {pl ? pl.name : t('paie.board.missing', { task: t(`paie.tasks.${k}`) })}
                    </span>
                  );
                })}
                {offJob(p).map((pl) => (
                  <span key={`off-${pl.task}`} className="pp-pill bad" title={t('paie.board.offJobTitle', { task: t(`paie.tasks.${pl.task}`) })}>
                    <Icon name="alert" />
                    {pl.name} · {t('paie.board.offJobShort')}
                  </span>
                ))}
                <button type="button" className="pp-link small" onClick={() => setPlansFor(p)}>
                  {t('paie.board.change')}
                </button>
              </div>
              {readyCell(p)}
              <div className={`pb-req${p.request ? '' : ' empty'}`}>
                {p.request ? (
                  <>
                    <span className="pb-ph">{t('paie.board.col.request')}</span>
                    <b className="ltr">{da(p.request.amount)}</b>
                    <small>
                      {when(p.request.askedAt)}
                      {p.request.note ? ` · « ${p.request.note} »` : ''}
                    </small>
                    <span className="pb-btns">
                      <button type="button" className="btn primary small" onClick={() => setPayFor({ kind: 'acompte', person: p, request: p.request! })}>
                        {t('paie.board.payShort')}
                      </button>
                      <button type="button" className="btn small" onClick={() => setRefuse(p)}>
                        {t('paie.board.refuse')}
                      </button>
                    </span>
                  </>
                ) : (
                  <span className="pp-muted">—</span>
                )}
              </div>
              {stateCell(p)}
            </div>
          ))}
        </section>
      )}
      {zero.length > 0 && (
        <p className="pp-muted pb-zero-line">
          {t('paie.board.zero', { count: zero.length })} ·{' '}
          <button type="button" className="pp-link small" aria-expanded={showZero} onClick={() => setShowZero((x) => !x)}>
            {showZero ? t('paie.board.zeroHide') : t('paie.board.zeroShow')}
          </button>
        </p>
      )}

      {gone.length > 0 && (
        <>
          <div className="pb-sec">
            <h2>{t('paie.board.gone.title')}</h2>
            <span className="pp-muted">{t('paie.board.gone.sub')}</span>
          </div>
          <section className="pp-card pb-list pb-gone" aria-label={t('paie.board.gone.title')}>
            {gone.map((p) => (
              <div key={p.id} className="pb-row">
                <div className="pb-who">
                  <button type="button" className="pp-link" onClick={() => see(p.id)}>
                    {p.name}
                  </button>
                  <small>
                    {p.off?.archived && <span className="pb-arch">{t('paie.board.gone.archived')}</span>}
                    {p.off?.leftAt ? t('paie.board.gone.left', { d: shortDay(p.off.leftAt) }) : t('paie.board.gone.unknown')}
                  </small>
                </div>
                <div className="pb-plans">
                  {p.plans.length ? (
                    p.plans.map((pl) => (
                      <span key={pl.task} className="pp-pill bad" title={t(`paie.tasks.${pl.task}`)}>
                        <Icon name="alert" />
                        {pl.name}
                      </span>
                    ))
                  ) : (
                    <span className="pp-pill off">{t('paie.board.gone.noPlan')}</span>
                  )}
                  {p.plans.length > 0 && (
                    <button type="button" className="pp-link small" onClick={() => setPlansFor(p)}>
                      {t('paie.board.gone.stop')}
                    </button>
                  )}
                </div>
                {readyCell(p)}
                <div className="pb-req empty">
                  <span className="pp-muted">—</span>
                </div>
                {stateCell(p)}
              </div>
            ))}
          </section>
        </>
      )}

      {!b.cashless && (
        <details className="pp-card pb-livreurs">
          <summary>
            <b>{t('paie.board.livreurs')}</b> <span className="pp-muted">{t('paie.board.livreursHelp')}</span>
          </summary>
          <OldPaie only="livreurs" />
        </details>
      )}

      {payFor && <PaySheet b={b} f={payFor} onClose={() => setPayFor(null)} />}
      {fixFor && <CorrectSheet p={fixFor} onClose={() => setFixFor(null)} />}
      {plansFor && <PlansSheet b={b} p={plansFor} onClose={() => setPlansFor(null)} />}
      {refuse && refuse.request && <RefuseSheet p={refuse} onClose={() => setRefuse(null)} />}
      {settings && <SettingsSheet b={b} onClose={() => setSettings(false)} />}
      {open !== null && <PersonSheet id={open.id} name={open.name} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Pays what is ready (or the acompte asked) from a caisse the owner picks. */
function PaySheet({ b, f, onClose }: { b: Board; f: PayFor; onClose: () => void }) {
  const { t } = useTranslation();
  const p = f.person;
  const max = f.kind === 'pay' ? p.ready.total : f.request.amount;
  const [caisse, setCaisse] = useState(b.caisses.find((c) => c.balance >= max)?.key ?? b.caisses[0]?.key ?? 'main');
  const [v, setV] = useState(String(max));
  const amount = f.kind === 'pay' ? max : Math.round(Number(v) || 0);
  const box = b.caisses.find((c) => c.key === caisse);
  const pay = useAction('pay.pay', { success: t('paie.board.pay.done', { name: p.name }), onDone: onClose });
  // an agency keeps no caisse here: what it pays is only written down
  const short = !b.cashless && !!box && box.balance < amount;
  const last = f.kind === 'pay' ? p.ready.periods[p.ready.periods.length - 1] : null;
  return (
    <Sheet title={t('paie.board.pay.title', { name: p.name })} sub={f.kind === 'pay' && last ? t('paie.board.pay.what', { period: period(p.ready.periods[0].from, last.to) }) : f.kind === 'acompte' ? t('paie.board.pay.whatAcompte', { d: when(f.request.askedAt) }) : undefined} onClose={onClose}>
      <div className="pp-form">
        {f.kind === 'pay' ? (
          <ul className="pp-rows">
            {p.ready.periods.map((x) => (
              <li key={x.from}>
                <div className="pp-grow">
                  <b>{period(x.from, x.to)}</b>
                  <small>
                    {t('paie.earnedSub', { count: x.orders, upsells: x.upsells })}
                    {x.back > 0 ? ` · ${t('paie.minusBack', { v: daKeep(x.back) })}` : ''}
                    {x.acomptes > 0 ? ` · ${t('paie.minusAcompte', { v: daKeep(x.acomptes) })}` : ''}
                    {x.corrected ? ` · ${t('paie.fixIn', { v: signed(x.corrected) })}` : ''}
                  </small>
                </div>
                <b className="ltr pp-amt">{da(x.net)}</b>
              </li>
            ))}
          </ul>
        ) : (
          <label className="pp-field">
            <span>{t('paie.board.pay.amount')}</span>
            <span className="pp-amount">
              <input type="number" inputMode="numeric" min={1} max={max} value={v} onChange={(e) => setV(e.target.value)} />
              <em>DA</em>
            </span>
          </label>
        )}
        {!b.cashless && <div className="pp-field">
          <span>{t('paie.board.pay.from')}</span>
          <div className="pp-choice" role="radiogroup">
            {b.caisses.map((c) => (
              <button key={c.key} type="button" role="radio" aria-checked={caisse === c.key} className={caisse === c.key ? 'on' : ''} onClick={() => setCaisse(c.key)}>
                <b>{caisseText({ caisse: c.key, caisseName: c.name })}</b>
                <small className="ltr">{t('paie.board.pay.balance', { v: da(c.balance) })}</small>
              </button>
            ))}
          </div>
        </div>}
        {short && <p className="pp-err">{t('paie.board.pay.short')}</p>}
        <button type="button" className="btn primary big" disabled={pay.isPending || short || amount < 1 || amount > max} onClick={() => pay.mutate(f.kind === 'pay' ? { kind: 'pay', personId: p.id, caisse, amount } : { kind: 'acompte', requestId: f.request.id, caisse, amount })}>
          <Icon name="check" /> {t('paie.board.pay.confirm', { v: da(amount) })}
        </button>
        <p className="pp-muted small">{t(b.cashless ? 'paie.board.pay.afterAgency' : 'paie.board.pay.after', { name: p.name })}</p>
      </div>
    </Sheet>
  );
}

/** One plan per job for this person (the first plan of a job counts from the start of the pay period). */
type FromKind = 'now' | 'unpaid' | 'month' | 'other';

/**
 * Each job's plan for this person: change it, stop it, or move the day it counts from (« Changer ce jour », Paie step 1:
 * the same plan and prices, only its first day moves). A plan on a job he no longer does, and every plan of someone
 * turned off, can only be stopped.
 */
function PlansSheet({ b, p, onClose }: { b: Board; p: Person; onClose: () => void }) {
  const { t } = useTranslation();
  const gone = !!p.off;
  // his jobs, then the plans he still has on a job he no longer does
  const tasks = useMemo(() => [...p.allowed, ...p.plans.map((x) => x.task).filter((k) => !p.allowed.includes(k))], [p]);
  const start = useMemo(() => Object.fromEntries(tasks.map((k) => [k, p.plans.find((x) => x.task === k)?.planId ?? null])) as Record<string, number | null>, [p, tasks]);
  const [pick, setPick] = useState<Record<string, number | null>>(start);
  // « Compte à partir du » (the owner's design 5): a changed plan counts from today unless he picks a day not paid yet
  const [from, setFrom] = useState<Record<string, { kind: FromKind; day: string }>>({});
  const [redate, setRedate] = useState<Record<string, boolean>>({});
  const days = useMemo(() => fromChoices(p.paidUntil ?? null, b.now), [p.paidUntil, b.now]);
  const assign = useAction('pay.assign', { silent: false });
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const changed = (k: string) => pick[k] !== start[k];
  // the plan stays, its first day moves
  const moving = (k: string) => !gone && !changed(k) && start[k] !== null && !!redate[k];
  // a change of a plan he already has (his first plan counts from the start of the period, as before), or a move
  const asks = (k: string) => (changed(k) && start[k] !== null) || moving(k);
  const fromOf = (k: string): string | undefined => {
    const f = from[k];
    if (!asks(k) || !f || f.kind === 'now') return undefined;
    if (f.kind === 'unpaid') return days.unpaid ?? undefined;
    if (f.kind === 'month') return days.month ?? undefined;
    return f.day ? fromDay(f.day, p.paidUntil ?? null) : undefined;
  };
  const dayMissing = tasks.some((k) => (moving(k) && !fromOf(k)) || (asks(k) && from[k]?.kind === 'other' && !from[k]?.day));
  const toggleMove = (k: string) => {
    setRedate((x) => ({ ...x, [k]: !x[k] }));
    // no day chosen for him (second review: a default 1st of the month moved an 8 Nov plan later without a word)
    setFrom((x) => {
      const next = { ...x };
      delete next[k];
      return next;
    });
  };
  const save = async () => {
    setBusy(true);
    try {
      for (const k of tasks) {
        const at = fromOf(k);
        if (moving(k)) {
          if (at) await assign.mutateAsync({ personId: p.id, task: k, planId: start[k], from: at, redate: true });
          continue;
        }
        if (!changed(k)) continue;
        await assign.mutateAsync({ personId: p.id, task: k, planId: pick[k], ...(at ? { from: at } : {}) });
        // on the line at once: reading the board again takes seconds (paieChange.ts)
        qc.setQueriesData<Board>({ queryKey: ['pay.board'] }, (old) => (old ? boardWithPlans(old, p.id, { [k]: pick[k] }, at ?? new Date().toISOString()) : old));
      }
      toast(t('paie.board.plans.saved'), 'ok');
      onClose();
    } catch {
      /* the error is shown by useAction */
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={t(gone ? 'paie.board.plans.titleGone' : 'paie.board.plans.title', { name: p.name })} sub={gone ? t('paie.board.plans.helpGone', { name: p.name }) : t('paie.board.plans.help')} onClose={onClose}>
      <div className="pp-form">
        {tasks.map((k) => {
          const off = gone || !p.allowed.includes(k);
          const held = p.plans.find((x) => x.task === k);
          // off his jobs: the plan he has, or none (stopped)
          const list = off ? b.plans.filter((x) => x.id === start[k]) : b.plans.filter((x) => x.task === k);
          const f = from[k] ?? { kind: 'now' as FromKind, day: '' };
          const set = (kind: FromKind) => setFrom((x) => ({ ...x, [k]: { kind, day: x[k]?.day ?? '' } }));
          const pill = (kind: FromKind, label: string) => (
            <button key={kind} type="button" className={`pp-from-pill${f.kind === kind ? ' on' : ''}`} aria-pressed={f.kind === kind} onClick={() => set(kind)}>
              {label}
            </button>
          );
          const move = moving(k);
          return (
            <div key={k} className="pp-task">
              <label className="pp-field">
                <span>
                  {t(`paie.tasks.${k}`)}{' '}
                  {off ? (
                    <em className="pp-req">{gone ? t('paie.board.plans.gone') : t('paie.board.plans.offJob')}</em>
                  ) : (
                    <em className={p.required.includes(k) ? 'pp-req' : 'pp-muted'}>{p.required.includes(k) ? t('paie.board.plans.required') : t('paie.board.plans.optional')}</em>
                  )}
                </span>
                {list.length || off ? (
                  <select value={pick[k] ?? ''} onChange={(e) => setPick((x) => ({ ...x, [k]: e.target.value ? Number(e.target.value) : null }))}>
                    <option value="">{off ? t('paie.board.plans.stop') : t('paie.board.plans.none')}</option>
                    {list.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                    {/* a plan archived since: still his, shown by its name */}
                    {start[k] !== null && !list.some((x) => x.id === start[k]) && <option value={start[k]!}>{held?.name ?? ''}</option>}
                  </select>
                ) : (
                  <span className="pp-note warn">
                    {t('paie.board.plans.noPlans')} <a href={plansHref(b)}>{t('paie.board.plans.create')}</a>
                  </span>
                )}
              </label>
              {held && !changed(k) && !gone && !(p.paidUntil && Date.parse(held.since) < Date.parse(p.paidUntil)) && (
                <div className="pp-since">
                  <small>{t('paie.board.plans.since', { d: shortDay(held.since) })}</small>
                  <button type="button" className="pp-link small" aria-expanded={move} onClick={() => toggleMove(k)}>
                    {move ? t('paie.board.plans.redateCancel') : t('paie.board.plans.redate')}
                  </button>
                </div>
              )}
              {asks(k) && (
                <>
                  {!move && <small className="pp-before">{t('paie.board.plans.before', { name: held?.name ?? '' })}</small>}
                  <div className="pp-from" role="group" aria-label={move ? t('paie.board.plans.redateFrom') : pick[k] === null ? t('paie.board.plans.stopFrom') : t('paie.board.plans.from')}>
                    <b>{move ? t('paie.board.plans.redateFrom') : pick[k] === null ? t('paie.board.plans.stopFrom') : t('paie.board.plans.from')}</b>
                    <div className="pp-from-pills">
                      {!move && pill('now', t('paie.board.plans.fromNow'))}
                      {/* moving: never the day it already counts from */}
                      {days.unpaid && !(move && held && Date.parse(days.unpaid) === Date.parse(held.since)) && pill('unpaid', shortDay(days.unpaid))}
                      {days.month && !(move && held && Date.parse(days.month) === Date.parse(held.since)) && pill('month', shortDay(days.month))}
                      {days.min < days.max && pill('other', t('paie.board.plans.fromOther'))}
                    </div>
                    {f.kind === 'other' && (
                      <input
                        type="date"
                        className="pp-from-day"
                        aria-label={t('paie.board.plans.fromOther')}
                        min={days.min}
                        max={days.max}
                        value={f.day}
                        onChange={(e) => setFrom((x) => ({ ...x, [k]: { kind: 'other', day: e.target.value } }))}
                      />
                    )}
                    {move && held && (() => {
                      const at = fromOf(k);
                      if (!at) return <small>{t('paie.board.plans.redatePick')}</small>;
                      if (Date.parse(at) === Date.parse(held.since)) return null;
                      return Date.parse(at) < Date.parse(held.since) ? (
                        <p className="pp-note">{t('paie.board.plans.redateEarlier', { from: shortDay(at), to: shortDay(held.since) })}</p>
                      ) : (
                        <p className="pp-note warn">{t('paie.board.plans.redateLater', { from: shortDay(held.since), to: shortDay(at) })}</p>
                      );
                    })()}
                    <small>{move ? t('paie.board.plans.redateNote') : t('paie.board.plans.fromNote')}</small>
                  </div>
                </>
              )}
            </div>
          );
        })}
        <button type="button" className="btn primary big" disabled={busy || dayMissing || tasks.every((k) => !changed(k) && !moving(k))} onClick={save}>
          {t('paie.board.plans.save')}
        </button>
        {!gone && (
          <p className="pp-muted small">
            {t('paie.board.plans.more')}{' '}
            <a href={plansHref(b)}>{b.cashless ? `${t('agency.nav.equipe')} › ${t('agency.teamTabs.paie')}` : `${t('nav.management')} › ${t('admin.subs.plans')}`}</a>
          </p>
        )}
      </div>
    </Sheet>
  );
}

/**
 * « Corriger » (the owner, 11 Dec 2026: « remove any payment for rayan make it 0 the payment should be editable »): the pay
 * ready (or the one running) set to the amount typed, with a reason. The server writes the difference as its own line
 * (pay.correct); undone from the person's page while that pay is not paid.
 */
function CorrectSheet({ p, onClose }: { p: Person; onClose: () => void }) {
  const { t } = useTranslation();
  const hasReady = p.ready.periods.length > 0;
  // the period running: someone with a plan counting now, or money already in it
  const hasOpen = p.plans.length > 0 || p.open.earned !== 0;
  const [part, setPart] = useState<'ready' | 'open'>(hasReady ? 'ready' : 'open');
  const nowOf = (k: 'ready' | 'open') => (k === 'ready' ? p.ready.total : p.open.earned);
  const [v, setV] = useState(String(Math.max(0, nowOf(part))));
  const [why, setWhy] = useState('');
  const amount = Math.round(Number(v));
  const valid = v.trim() !== '' && Number.isFinite(amount) && amount >= 0 && amount <= 10_000_000;
  const diff = valid ? amount - nowOf(part) : 0;
  const save = useAction('pay.correct', { success: t('paie.board.fix.done', { name: p.name }), onDone: onClose });
  const last = hasReady ? p.ready.periods[p.ready.periods.length - 1] : null;
  const pick = (k: 'ready' | 'open') => {
    setPart(k);
    setV(String(Math.max(0, nowOf(k))));
  };
  const choice = (k: 'ready' | 'open', label: string, span: string, value: number) => (
    <button key={k} type="button" role="radio" aria-checked={part === k} className={part === k ? 'on' : ''} onClick={() => pick(k)}>
      <b>{label}</b>
      <small>
        {span} · <span className="ltr">{da(value)}</span>
      </small>
    </button>
  );
  return (
    <Sheet title={t('paie.board.fix.title', { name: p.name })} sub={t('paie.board.fix.sub')} onClose={onClose}>
      <div className="pp-form">
        <div className="pp-field">
          <span>{t('paie.board.fix.which')}</span>
          <div className="pp-choice" role="radiogroup">
            {hasReady && last && choice('ready', t('paie.board.fix.ready'), period(p.ready.periods[0].from, last.to), p.ready.total)}
            {hasOpen && choice('open', t('paie.board.fix.open'), period(p.open.from, p.open.to), p.open.earned)}
          </div>
        </div>
        <label className="pp-field">
          <span>{t('paie.board.fix.amount')}</span>
          <span className="pp-amount">
            <input type="number" inputMode="numeric" min={0} max={10_000_000} value={v} onChange={(e) => setV(e.target.value)} autoFocus />
            <em>DA</em>
          </span>
        </label>
        {valid && <p className={`pp-note ${diff === 0 ? '' : diff < 0 ? 'warn' : 'ok'}`}>{diff === 0 ? t('paie.board.fix.same') : t('paie.board.fix.diff', { v: signed(diff) })}</p>}
        <label className="pp-field">
          <span>{t('paie.board.fix.reason')}</span>
          <input maxLength={CAISSE_LIMITS.payNoteMax} value={why} placeholder={t('paie.board.fix.reasonPh')} onChange={(e) => setWhy(e.target.value)} />
        </label>
        <p className="pp-muted small">{t('paie.board.fix.seen', { name: p.name })}</p>
        <button type="button" className="btn primary big" disabled={save.isPending || !valid || diff === 0 || why.trim().length < 2} onClick={() => save.mutate({ personId: p.id, part, amount, reason: why.trim() })}>
          <Icon name="check" /> {t('paie.board.fix.save')}
        </button>
      </div>
    </Sheet>
  );
}

function RefuseSheet({ p, onClose }: { p: Person; onClose: () => void }) {
  const { t } = useTranslation();
  const [r, setR] = useState('');
  const refuse = useAction('pay.refuse', { success: t('paie.board.refuseSheet.done'), onDone: onClose });
  return (
    <Sheet title={t('paie.board.refuseSheet.title', { name: p.name, v: da(p.request!.amount) })} onClose={onClose}>
      <div className="pp-form">
        <label className="pp-field">
          <span>{t('paie.board.refuseSheet.reason')}</span>
          <input maxLength={CAISSE_LIMITS.payNoteMax} value={r} onChange={(e) => setR(e.target.value)} />
        </label>
        <button type="button" className="btn big danger" disabled={refuse.isPending} onClick={() => refuse.mutate({ requestId: p.request!.id, reason: r.trim() || undefined })}>
          {t('paie.board.refuseSheet.send')}
        </button>
      </div>
    </Sheet>
  );
}

/** The pay days (every week, 15 days, month, or chosen days) and the acompte rule. */
function SettingsSheet({ b, onClose }: { b: Board; onClose: () => void }) {
  const { t } = useTranslation();
  const [cal, setCal] = useState<PayCalendar>(b.calendar);
  const [max, setMax] = useState(String(b.acompte.max));
  const [fromDay, setFromDay] = useState(b.acompte.fromDay);
  const save = useAction('pay.settings', { success: t('paie.board.set.saved'), onDone: onClose });
  const days = Array.from({ length: 28 }, (_, i) => i + 1);
  const week = t('paie.weekdays', { returnObjects: true }) as string[];
  const next = cal.every === 'days' && !cal.days.length ? null : payPeriodAt(cal, Date.now()).to;
  const kinds: PayCalendar['every'][] = ['week', 'half', 'month', 'days'];
  const pickKind = (k: PayCalendar['every']) => setCal(k === 'week' ? { every: 'week', weekday: 6 } : k === 'half' ? { every: 'half' } : k === 'month' ? { every: 'month', day: 1 } : { every: 'days', days: [1, 15] });
  return (
    <Sheet title={t('paie.board.set.title')} onClose={onClose} tall>
      <div className="pp-form">
        <div className="pp-field">
          <span>{t('paie.board.set.every')}</span>
          <div className="pp-choice" role="radiogroup">
            {kinds.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={cal.every === k} className={cal.every === k ? 'on' : ''} onClick={() => pickKind(k)}>
                <b>{t(`paie.board.set.${k}`)}</b>
              </button>
            ))}
          </div>
        </div>
        {cal.every === 'week' && (
          <label className="pp-field">
            <span>{t('paie.board.set.weekday')}</span>
            <select value={cal.weekday} onChange={(e) => setCal({ every: 'week', weekday: Number(e.target.value) })}>
              {week.map((w, i) => (
                <option key={i} value={i}>
                  {w}
                </option>
              ))}
            </select>
          </label>
        )}
        {cal.every === 'month' && (
          <label className="pp-field">
            <span>{t('paie.board.set.day')}</span>
            <select value={cal.day} onChange={(e) => setCal({ every: 'month', day: Number(e.target.value) })}>
              {days.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </label>
        )}
        {cal.every === 'days' && (
          <div className="pp-field">
            <span>{t('paie.board.set.daysPick')}</span>
            <div className="pp-days">
              {days.map((x) => {
                const on = cal.days.includes(x);
                return (
                  <button key={x} type="button" aria-pressed={on} className={on ? 'on' : ''} onClick={() => setCal({ every: 'days', days: on ? cal.days.filter((y) => y !== x) : [...cal.days, x].sort((a, c) => a - c) })}>
                    {x}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {next && (
          <p className="pp-note">
            <Icon name="calendar" /> {t('paie.board.set.next', { d: payDay(new Date(next).toISOString()) })}
          </p>
        )}
        <div className="pp-field">
          <span>{t('paie.board.set.acompte')}</span>
          <div className="pp-two">
            <label className="pp-field">
              <span className="pp-muted">{t('paie.board.set.max')}</span>
              <span className="pp-amount">
                <input type="number" inputMode="numeric" min={0} value={max} onChange={(e) => setMax(e.target.value)} />
                <em>DA</em>
              </span>
            </label>
            <label className="pp-field">
              <span className="pp-muted">{t('paie.board.set.fromDay')}</span>
              <select value={fromDay} onChange={(e) => setFromDay(Number(e.target.value))}>
                {days.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <button type="button" className="btn primary big" disabled={save.isPending || (cal.every === 'days' && !cal.days.length)} onClick={() => save.mutate({ calendar: cal, acompte: { max: Math.max(0, Math.round(Number(max) || 0)), fromDay } })}>
          {t('paie.board.set.save')}
        </button>
      </div>
    </Sheet>
  );
}

/** One person, as he sees his Ma caisse — plus cancelling a payment (an acompte, or his last pay). */
function PersonSheet({ id, name, onClose }: { id: number; name: string; onClose: () => void }) {
  const { t } = useTranslation();
  const q = useRpc('pay.person', { personId: id });
  const cancel = useAction('pay.cancel', { success: t('paie.board.person.cancelled') });
  const undo = useAction('pay.correctUndo', { success: t('paie.fixes.undone') });
  const d = q.data;
  const onUndo = (c: NonNullable<typeof d>['corrections'][number]) => {
    if (!window.confirm(t('paie.fixes.undoAsk', { v: signed(c.amount) }))) return;
    undo.mutate({ correctionId: c.id });
  };
  const lastPay = d?.payments.find((p) => p.kind === 'pay' && p.status !== 'cancelled');
  const onCancel = (p: PayPayment) => {
    if (p.kind === 'pay' && p.id !== lastPay?.id) return alertLast();
    if (window.confirm(t('paie.board.person.cancelAsk', { v: da(p.amount), what: payWhat(p) }))) cancel.mutate({ paymentId: p.id });
  };
  const alertLast = () => window.alert(t('paie.board.person.lastOnly'));
  return (
    <Sheet title={name} sub={t('paie.board.person.sub')} onClose={onClose} tall className="pp-sheet-wide">
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !d ? (
        <Loading />
      ) : (
        <div className="pp">
          {d.toConfirm.map((p) => (
            <div key={p.id} className="pp-note warn">
              <Icon name={p.status === 'not_received' ? 'alert' : 'hourglass'} /> {p.status === 'not_received' ? t('paie.board.notRec', { v: da(p.amount) }) : t('paie.board.waiting', { v: da(p.amount) })} · {payWhat(p)}
            </div>
          ))}
          {d.plans.length ? <Summary d={d} /> : null}
          <section className="pp-card">
            <div className="pp-head">
              <h2>{t('paie.payments.title')}</h2>
            </div>
            <ReadyLine d={d} />
            <PaymentRows items={d.payments} onCancel={onCancel} />
          </section>
          <Corrections d={d} onUndo={onUndo} />
          {d.plans.length || d.rows.length ? <Orders d={d} /> : null}
          {d.plans.length ? <PlansCard d={d} /> : null}
          <PlanHistory id={id} />
        </div>
      )}
    </Sheet>
  );
}

/**
 * Every plan this person was given, newest first: which job, from which day, why, who and when (Paie step 1, 11 Dec 2026:
 * Mohamed's confirmation plan was given again at 120/150 on 11 Dec and nobody could say by whom). A line replaced since
 * (a plan changed again, a first day moved) stays, greyed. Lines written before 11 Dec 2026 have no day or reason.
 */
function PlanHistory({ id }: { id: number }) {
  const { t } = useTranslation();
  const q = useRpc('pay.history', { personId: id });
  const items = q.data?.items ?? [];
  return (
    <section className="pp-card">
      <div className="pp-head">
        <h2>{t('paie.board.history.title')}</h2>
      </div>
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : !items.length ? (
        <p className="pp-empty">{t('paie.board.history.empty')}</p>
      ) : (
        <>
        {q.data.more && <p className="pp-muted small">{t('paie.board.history.more')}</p>}
        <ul className="pp-rows pb-hist">
          {items.map((x) => (
            <li key={x.id} className={x.voidedAt ? 'off' : ''}>
              <div className="pp-grow">
                <b>
                  {t(`paie.tasks.${x.task}`)} · {x.planId === null ? t('paie.board.history.stopped') : x.name}
                </b>
                <small>
                  {t('paie.board.history.since', { d: shortDay(x.since) })} · {t(`paie.board.history.why.${x.reason ?? 'old'}`)}
                  {x.by ? ` · ${x.by}` : ''}
                  {x.createdAt ? ` · ${when(x.createdAt)}` : ''}
                </small>
                {x.voidedAt && <small>{t('paie.board.history.replaced', { d: when(x.voidedAt) })}</small>}
              </div>
            </li>
          ))}
        </ul>
        </>
      )}
    </section>
  );
}

