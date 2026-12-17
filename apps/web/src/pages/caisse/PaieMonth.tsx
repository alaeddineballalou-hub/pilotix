// Paie by month, team and agent (the owner, 10 Dec 2026: « make sure in pai we have filter per team per agent per
// month »; « if he is manager we have two plans the confirmation he confirm and what he takes from his team and if he
// is doing suivi he has suivi as well »). The filters (Mois · Équipe · Agent) sit at the top of the pay board, and
// Équipe and Agent filter the people to pay below too. The month card: each person's calendar month cut by job, the
// same lines as his pay (core: modules/pay.ts › pay.month); the paying itself keeps the pay days. Since 12 Dec 2026
// (the owner, choice 3: « we have table to put agent alone and superviseur alone »): three tables — the agents, the
// superviseurs, the others —, the upsell beside what it was earned on (Confirmation + Son équipe + Upsell = Total), and
// a name pressed shows his payslip (PaieSlip.tsx) beside them.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { da } from '../../lib/format';
import { inMarketer } from '../../lib/features';
import { Help, Icon } from '../../ui/kit';
import { addMonth, monthLabel } from '../agency/parts';

export type Month = Out<'pay.month'>;
type Row = Month['people'][number];
/** The three tables: the agents (paid on the orders they confirm), the superviseurs (their confirmations and their
 *  team's orders), the others (suivi, dépôt, SAV, Directeur…). */
type Sec = 'agents' | 'sups' | 'others';
const SECS: Sec[] = ['agents', 'sups', 'others'];
const secOf = (r: Row): Sec => (r.jobs.includes('superviseur') || r.equipe !== 0 ? 'sups' : r.jobs.includes('confirmation') || r.jobs.includes('sponsor') || r.confirmation !== 0 ? 'agents' : 'others');
/** a column; the money ones add up to the Total (the upsell taken out of Confirmation and Son équipe, beside them) */
type Col = 'orders' | 'conf' | 'own' | 'team' | 'upsell' | 'job' | 'suivi' | 'autres' | 'salaire' | 'part';
const FIRST: Record<Sec, Col[]> = { agents: ['orders', 'conf', 'upsell'], sups: ['own', 'team', 'upsell'], others: ['job', 'orders'] };
/** the other parts, shown in a table only when someone in it has them */
const MORE: Col[] = ['suivi', 'autres', 'salaire', 'part'];
const MONEY = new Set<Col>(['conf', 'own', 'team', 'upsell', 'suivi', 'autres', 'salaire', 'part']);
function valueOf(r: Row, c: Col): number {
  if (c === 'orders') return r.orders;
  if (c === 'conf' || c === 'own') return r.confirmation - r.confirmationUp;
  if (c === 'team') return r.equipe - r.equipeUp;
  if (c === 'upsell') return r.upsell;
  if (c === 'suivi' || c === 'autres' || c === 'salaire' || c === 'part') return r[c];
  return 0;
}
/** the jobs written in « Travail » (the others' table) */
const JOB_ORDER = ['suivi', 'depot', 'sav', 'reclamation', 'client_manager', 'directeur'] as const;

/** This month, Algiers time. */
export function monthNow() {
  const d = new Date(Date.now() + 3_600_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Mois (AAAA-MM), Équipe ('' every team, 'none' the people in none, else its id), Agent ('' everyone, else his id). */
export type PayFilter = { month: string; team: string; agent: string };
export const NO_FILTER = (): PayFilter => ({ month: monthNow(), team: '', agent: '' });

/** A person's team, as the server says it: the team he leads, else the one he is in. */
export function teamOfFn(teams: Month['teams']) {
  return (id: number): string | null => teams.find((t) => t.managerId === id)?.id ?? teams.find((t) => t.agentIds.includes(id))?.id ?? null;
}

/** Is this person in what the filters ask (Équipe, Agent)? */
export function inFilter(f: PayFilter, teamOf: (id: number) => string | null, id: number) {
  if (f.agent && Number(f.agent) !== id) return false;
  if (!f.team) return true;
  return f.team === 'none' ? teamOf(id) === null : teamOf(id) === f.team;
}

export function PayFilters({ f, onChange, data }: { f: PayFilter; onChange: (f: PayFilter) => void; data: Month | undefined }) {
  const { t, i18n } = useTranslation();
  const now = monthNow();
  const months = Array.from({ length: 12 }, (_, i) => addMonth(now, -i));
  const teams = data?.teams ?? [];
  const everyone = data?.everyone ?? [];
  const teamOf = teamOfFn(teams);
  const noTeam = everyone.some((p) => teamOf(p.id) === null);
  const agents = everyone.filter((p) => inFilter({ ...f, agent: '' }, teamOf, p.id));
  const setTeam = (team: string) => onChange({ ...f, team, agent: f.agent && !inFilter({ ...f, team, agent: '' }, teamOf, Number(f.agent)) ? '' : f.agent });
  const changed = f.team || f.agent || f.month !== now;
  return (
    <div className="pm-filters" role="group" aria-label={t('paie.month.filters')}>
      <label className="field pm-f-month">
        <span className="lab">{t('paie.month.month')}</span>
        <select value={f.month} onChange={(e) => onChange({ ...f, month: e.target.value })}>
          {months.map((m) => (
            <option key={m} value={m}>
              {m === now ? t('paie.month.current', { m: monthLabel(m, i18n.language) }) : monthLabel(m, i18n.language)}
            </option>
          ))}
        </select>
      </label>
      {teams.length > 0 && (
        <label className="field">
          <span className="lab">{t('filters.team')}</span>
          <select value={f.team} onChange={(e) => setTeam(e.target.value)}>
            <option value="">{t('filters.allF')}</option>
            {teams.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
            {noTeam && <option value="none">{t('paie.month.noTeam')}</option>}
          </select>
        </label>
      )}
      <label className="field">
        <span className="lab">{t('filters.agent')}</span>
        <select value={f.agent} onChange={(e) => onChange({ ...f, agent: e.target.value })}>
          <option value="">{t('filters.all')}</option>
          {agents.map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.active ? p.name : `${p.name} ${t('filters.off')}`}
            </option>
          ))}
        </select>
      </label>
      {changed && (
        <button type="button" className="btn small pm-clear" onClick={() => onChange(NO_FILTER())}>
          <Icon name="xcircle" /> {t('paie.month.clear')}
        </button>
      )}
    </div>
  );
}

export function MonthCard({ data, loading, onOpen, selected = null, side = null }: { data: Month; loading: boolean; onOpen: (id: number, name: string) => void; selected?: number | null; side?: ReactNode }) {
  const { t, i18n } = useTranslation();
  // a marketing agency (the owner's choices of 17 Dec 2026): the same table, its words (ad sets réussis, its jobs)
  const mk = inMarketer();
  const K = (k: string) => (mk && (i18n.exists(`paie.mk.month.${k}`) || i18n.exists(`paie.mk.month.${k}_other`)) ? `paie.mk.month.${k}` : `paie.month.${k}`);
  const rows = data.people;
  const tot = data.totals;
  const byOrders = tot.confirmation + tot.equipe + tot.suivi + tot.autres;
  /** a table's total line: the sums of its people (an order in two tables is in each, as it pays each) */
  const totalOf = (list: Row[]): Row => {
    const z = { ...list[0] };
    for (const k of ['orders', 'ordersConf', 'ordersEquipe', 'confirmation', 'confirmationUp', 'equipe', 'equipeUp', 'suivi', 'autres', 'salaire', 'part', 'upsell', 'upsells', 'total'] as const) (z as Record<string, unknown>)[k] = list.reduce((n, r) => n + r[k], 0);
    return z;
  };
  const secs = SECS.map((k) => {
    const list = rows.filter((r) => secOf(r) === k);
    // (a marketing agency has no upsell: its column is left out)
    const cols = [...FIRST[k], ...MORE.filter((c) => list.some((r) => valueOf(r, c) !== 0))].filter((c) => !mk || c !== 'upsell');
    return { k, list, cols, sum: list.length > 1 ? totalOf(list) : null };
  }).filter((x) => x.list.length > 0);
  const subOf = (r: Row, k: Sec) => (k === 'sups' && r.lead ? t(K('chefOf'), { team: r.team ?? '', count: r.agents }) : (r.team ?? t(K('noTeam'))));
  const jobs = (r: Row) => JOB_ORDER.filter((j) => r.jobs.includes(j)).map((j) => t(K(`job.${j}`))).join(', ') || '—';
  const head = (c: Col) => (
    <span className="pm-th" title={c === 'autres' || c === 'part' || c === 'team' || c === 'upsell' ? t(K(`hint.${c === 'team' ? 'equipe' : c}`)) : undefined}>
      {t(K(`col.${c === 'team' ? 'equipe' : c === 'conf' ? 'confirmation' : c}`))}
    </span>
  );
  const cell = (r: Row, c: Col, sum = false) => {
    const v = valueOf(r, c);
    if (c === 'job') return <td key={c}>{sum ? '' : jobs(r)}</td>;
    if (c === 'upsell')
      return (
        <td key={c} className={`num pm-upcol${v || r.upsells ? '' : ' zero'}`}>
          <span className="ltr">{v ? da(v) : '—'}</span>
          {r.upsells > 0 && <small>{t(K('pieces'), { count: r.upsells })}</small>}
        </td>
      );
    if (!MONEY.has(c)) return <td key={c} className={`num${v ? '' : ' zero'}`}>{v || '—'}</td>;
    const count = c === 'own' ? r.ordersConf : c === 'team' ? r.ordersEquipe : 0;
    return (
      <td key={c} className={`num${v ? '' : ' zero'}`}>
        <span className="ltr">{v ? da(v) : '—'}</span>
        {!sum && v !== 0 && count > 0 && <small>{t(K('cmd'), { count })}</small>}
      </td>
    );
  };
  return (
    <section className={`pp-card pm-card${loading ? ' is-loading' : ''}`} aria-busy={loading}>
      <div className="pp-head pm-head">
        <h2>
          {t(K('title'), { m: monthLabel(data.month, i18n.language) })}
          <Help text={t(K('help'))} label={t(K('title'), { m: monthLabel(data.month, i18n.language) })} />
        </h2>
        {data.running && (
          <span className="pp-pill warn">
            <Icon name="hourglass" /> {t(K('running'))}
          </span>
        )}
      </div>

      <div className="pp-sum four pm-sum">
        <div className="pp-cell lead pm-total">
          <span>{t(K('kpi.total'))}</span>
          <b className="ltr">{da(tot.total)}</b>
          <small>{t(K('kpi.people'), { count: rows.length })}</small>
        </div>
        <div className="pp-cell">
          <span>{t(K('kpi.orders'))}</span>
          <b className="ltr">{da(byOrders)}</b>
          <small>{tot.upsell > 0 ? t(K('kpi.upsell'), { v: da(tot.upsell) }) : t(K('kpi.ordersSub'))}</small>
        </div>
        <div className="pp-cell">
          <span>{t(K('kpi.salaries'))}</span>
          <b className="ltr">{da(tot.salaire)}</b>
          <small>{tot.part > 0 ? t(K('kpi.part'), { v: da(tot.part) }) : t(K('kpi.salariesSub'))}</small>
        </div>
        <div className="pp-cell">
          <span>{t(K('kpi.count'))}</span>
          <b className="ltr">{tot.orders}</b>
          <small>{t(K('kpi.countSub'))}</small>
        </div>
      </div>

      {!rows.length ? (
        <p className="pp-empty">{t(K('empty'))}</p>
      ) : (
        <div className={`pm-split${side ? ' on' : ''}`}>
          <div className="pm-tables">
            {secs.map(({ k, list, cols, sum }) => (
              <div key={k} className="pm-sec">
                <h3>
                  {t(K(`sec.${k}`))}
                  <small>
                    {t(K('kpi.people'), { count: list.length })} · {t(K(`sec.${k}Sub`))}
                  </small>
                </h3>
                <div className="pm-scroll">
                  <table className="pm-table">
                    <thead>
                      <tr>
                        <th scope="col">{t(K('col.person'))}</th>
                        {cols.map((c) => (
                          <th key={c} scope="col" className={c === 'job' ? undefined : c === 'upsell' ? 'num pm-upcol' : 'num'}>
                            {head(c)}
                          </th>
                        ))}
                        <th scope="col" className="num">
                          {t(K('col.total'))}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((r) => (
                        <tr key={r.id} className={selected === r.id ? 'pm-sel' : undefined}>
                          <th scope="row">
                            <button type="button" className="pp-link" aria-pressed={selected === r.id} onClick={() => onOpen(r.id, r.name)}>
                              {r.name}
                            </button>
                            <small>{subOf(r, k)}</small>
                          </th>
                          {cols.map((c) => cell(r, c))}
                          <td className="num pm-tot">
                            <b className="ltr">{da(r.total)}</b>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    {sum && (
                      <tfoot>
                        <tr>
                          <th scope="row">{t(K('col.all'))}</th>
                          {cols.map((c) => cell(sum, c, true))}
                          <td className="num pm-tot">
                            <b className="ltr">{da(sum.total)}</b>
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>

                {/* phones: one card per person, the total first, then only the parts he has */}
                <ul className="pm-cards">
                  {list.map((r) => (
                    <li key={r.id}>
                      <div className="pm-c-top">
                        <button type="button" className="pp-link" onClick={() => onOpen(r.id, r.name)}>
                          {r.name}
                        </button>
                        <b className="ltr">{da(r.total)}</b>
                      </div>
                      <small>{[subOf(r, k), r.orders ? t(K('orders'), { count: r.orders }) : null].filter(Boolean).join(' · ')}</small>
                      <div className="pm-c-parts">
                        {cols
                          .filter((c) => MONEY.has(c) && c !== 'upsell' && valueOf(r, c) !== 0)
                          .map((c) => (
                            <span key={c} className="pm-part">
                              <span>{t(K(`col.${c === 'team' ? 'equipe' : c === 'conf' ? 'confirmation' : c}`))}</span>
                              <b className="ltr">{da(valueOf(r, c))}</b>
                            </span>
                          ))}
                        {(r.upsell !== 0 || r.upsells > 0) && (
                          <span className="pm-part pm-part-up">
                            <span>{t(K('col.upsell'))}</span>
                            <b className="ltr">{da(r.upsell)}</b>
                            {r.upsells > 0 && <span>{t(K('pieces'), { count: r.upsells })}</span>}
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          {side && <aside className="pm-side">{side}</aside>}
        </div>
      )}
      <p className="pp-muted pm-foot">{t(data.running ? 'paie.month.footRunning' : 'paie.month.foot')}</p>
    </section>
  );
}
