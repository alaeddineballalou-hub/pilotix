// Paie by month, team and agent (the owner, 10 Dec 2026: « make sure in pai we have filter per team per agent per
// month »; « if he is manager we have two plans the confirmation he confirm and what he takes from his team and if he
// is doing suivi he has suivi as well »). The filters (Mois · Équipe · Agent) sit at the top of the pay board, and
// Équipe and Agent filter the people to pay below too. The month card: each person's calendar month cut by job, the
// same lines as his pay (core: modules/pay.ts › pay.month); the paying itself keeps the pay days.
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { da } from '../../lib/format';
import { Help, Icon } from '../../ui/kit';
import { addMonth, monthLabel } from '../agency/parts';

export type Month = Out<'pay.month'>;
type Row = Month['people'][number];
/** The month's parts, in the order of the table (the owner's words: his confirmations, his team, the suivi…). */
const PARTS = ['confirmation', 'equipe', 'suivi', 'autres', 'salaire', 'part'] as const;
type Part = (typeof PARTS)[number];
/** a column: a part of the total, or the upsell — already inside Confirmation and Son équipe, never added again (the
 *  owner, 11 Dec 2026: « Show in the table upsell as well »: its money and its pieces, after the parts it is in) */
type Col = Part | 'upsell';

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

export function MonthCard({ data, loading, onOpen }: { data: Month; loading: boolean; onOpen: (id: number, name: string) => void }) {
  const { t, i18n } = useTranslation();
  const rows = data.people;
  const tot = data.totals;
  // the parts someone has this month (Confirmation, Salaire and Total always)
  const cols = PARTS.filter((k) => k === 'confirmation' || k === 'salaire' || rows.some((r) => r[k] !== 0));
  // the upsell column, always there, right after the order parts it is part of
  const at = cols.indexOf('equipe') >= 0 ? cols.indexOf('equipe') + 1 : cols.indexOf('confirmation') + 1;
  const view: Col[] = [...cols.slice(0, at), 'upsell', ...cols.slice(at)];
  const byOrders = tot.confirmation + tot.equipe + tot.suivi + tot.autres;
  const sub = (r: Row) =>
    [r.team ? (r.lead ? t('paie.month.lead', { team: r.team }) : r.team) : t('paie.month.noTeam'), r.orders ? t('paie.month.orders', { count: r.orders }) : null].filter(Boolean).join(' · ');
  const head = (k: Col) => (
    <span className="pm-th" title={k === 'autres' || k === 'part' || k === 'equipe' || k === 'upsell' ? t(`paie.month.hint.${k}`) : undefined}>
      {t(`paie.month.col.${k}`)}
    </span>
  );
  /** the upsell's cell: its money (green), then its pieces */
  const upCell = (money: number, pieces: number, key: string) => (
    <td key={key} className={`num pm-upcol${money || pieces ? '' : ' zero'}`}>
      <span className="ltr">{money ? da(money) : '—'}</span>
      {pieces > 0 && <small>{t('paie.month.pieces', { count: pieces })}</small>}
    </td>
  );
  return (
    <section className={`pp-card pm-card${loading ? ' is-loading' : ''}`} aria-busy={loading}>
      <div className="pp-head pm-head">
        <h2>
          {t('paie.month.title', { m: monthLabel(data.month, i18n.language) })}
          <Help text={t('paie.month.help')} label={t('paie.month.title', { m: monthLabel(data.month, i18n.language) })} />
        </h2>
        {data.running && (
          <span className="pp-pill warn">
            <Icon name="hourglass" /> {t('paie.month.running')}
          </span>
        )}
      </div>

      <div className="pp-sum four pm-sum">
        <div className="pp-cell lead pm-total">
          <span>{t('paie.month.kpi.total')}</span>
          <b className="ltr">{da(tot.total)}</b>
          <small>{t('paie.month.kpi.people', { count: rows.length })}</small>
        </div>
        <div className="pp-cell">
          <span>{t('paie.month.kpi.orders')}</span>
          <b className="ltr">{da(byOrders)}</b>
          <small>{tot.upsell > 0 ? t('paie.month.kpi.upsell', { v: da(tot.upsell) }) : t('paie.month.kpi.ordersSub')}</small>
        </div>
        <div className="pp-cell">
          <span>{t('paie.month.kpi.salaries')}</span>
          <b className="ltr">{da(tot.salaire)}</b>
          <small>{tot.part > 0 ? t('paie.month.kpi.part', { v: da(tot.part) }) : t('paie.month.kpi.salariesSub')}</small>
        </div>
        <div className="pp-cell">
          <span>{t('paie.month.kpi.count')}</span>
          <b className="ltr">{tot.orders}</b>
          <small>{t('paie.month.kpi.countSub')}</small>
        </div>
      </div>

      {!rows.length ? (
        <p className="pp-empty">{t('paie.month.empty')}</p>
      ) : (
        <>
          <div className="pm-scroll">
            <table className="pm-table">
              <thead>
                <tr>
                  <th scope="col">{t('paie.month.col.person')}</th>
                  {view.map((k) => (
                    <th key={k} scope="col" className={k === 'upsell' ? 'num pm-upcol' : 'num'}>
                      {head(k)}
                    </th>
                  ))}
                  <th scope="col" className="num">
                    {t('paie.month.col.total')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <th scope="row">
                      <button type="button" className="pp-link" onClick={() => onOpen(r.id, r.name)}>
                        {r.name}
                      </button>
                      <small>{sub(r)}</small>
                    </th>
                    {view.map((k) =>
                      k === 'upsell' ? (
                        upCell(r.upsell, r.upsells, k)
                      ) : (
                        <td key={k} className={`num${r[k] ? '' : ' zero'}`}>
                          <span className="ltr">{r[k] ? da(r[k]) : '—'}</span>
                        </td>
                      ),
                    )}
                    <td className="num pm-tot">
                      <b className="ltr">{da(r.total)}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
              {rows.length > 1 && (
                <tfoot>
                  <tr>
                    <th scope="row">{t('paie.month.col.all')}</th>
                    {view.map((k) =>
                      k === 'upsell' ? (
                        upCell(tot.upsell, tot.upsells, k)
                      ) : (
                        <td key={k} className="num">
                          <span className="ltr">{da(tot[k])}</span>
                        </td>
                      ),
                    )}
                    <td className="num pm-tot">
                      <b className="ltr">{da(tot.total)}</b>
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          {/* phones: one card per person, the total first, then only the parts he has */}
          <ul className="pm-cards">
            {rows.map((r) => (
              <li key={r.id}>
                <div className="pm-c-top">
                  <button type="button" className="pp-link" onClick={() => onOpen(r.id, r.name)}>
                    {r.name}
                  </button>
                  <b className="ltr">{da(r.total)}</b>
                </div>
                <small>{sub(r)}</small>
                <div className="pm-c-parts">
                  {cols
                    .filter((k) => r[k] !== 0)
                    .map((k) => (
                      <span key={k} className="pm-part">
                        <span>{t(`paie.month.col.${k}`)}</span>
                        <b className="ltr">{da(r[k])}</b>
                      </span>
                    ))}
                  {(r.upsell !== 0 || r.upsells > 0) && (
                    <span className="pm-part pm-part-up">
                      <span>{t('paie.month.col.upsell')}</span>
                      <b className="ltr">{da(r.upsell)}</b>
                      {r.upsells > 0 && <span>{t('paie.month.pieces', { count: r.upsells })}</span>}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="pp-muted pm-foot">{t(data.running ? 'paie.month.footRunning' : 'paie.month.foot')}</p>
    </section>
  );
}
