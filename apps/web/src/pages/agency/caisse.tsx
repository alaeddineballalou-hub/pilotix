// Caisse agence. The server decides who sees what (agency.caisse):
//   - the admin and the Directeur (the owner, 12 Dec 2026, design 1 « Comme la Paie »: « in caisse we do the same as
//     this table just one we add profit »; « visible only to the admin and directeur »): Paie's table — each person's
//     pay cut by job — plus what the sellers pay for the orders he brought, the profit and the margin, per person, team,
//     product or seller;
//   - a chef d'équipe (owner's choice 1, 7 Dec 2026): his own gains and his team's fees, never a price or the profit.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { da, n, pct } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { ErrorBox, Help, Icon, Kpis, Loading, StageBar } from '../../ui/kit';
import { KpiBox } from '../dashboard/util';
import type { PageProps } from '../registry';
import { addMonth, monthLabel, MonthPicker } from './parts';
import '../caisse/paie.css';
import './stats.css';
import './caisse.css';

type Caisse = Out<'agency.caisse'>;
type Profit = Extract<Caisse, { view: 'profit' }>;
type Chef = Extract<Caisse, { view: 'chef' }>;
type Line = Profit['people'][number];
type Filter = { sellerId?: number; product?: string; agentId?: number; teamId?: string };

/** This month, Algiers time. */
function monthNow() {
  const d = new Date(Date.now() + 3_600_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function AgencyCaisse({ sub }: PageProps) {
  const { t } = useTranslation();
  const { session } = useSession();
  const admin = !!session?.isAdmin;
  const tab = admin && sub === 'tarifs' ? 'tarifs' : 'caisse';
  const L = (k: string) => t(`agency.caisse.${k}`);
  return (
    <>
      {admin && (
        <StageBar flow={false} current={tab} items={[
          { key: 'tarifs', label: L('tabTarifs'), href: '#/caisse/tarifs' },
          { key: 'caisse', label: L('tabCaisse'), href: '#/caisse' },
        ]} />
      )}
      <div className="agx-page acx">{tab === 'tarifs' ? <Tarifs /> : <CaisseBody />}</div>
    </>
  );
}

/** Step 2 (to come): the one Tarifs page. For now, where the prices and the fees are set. */
function Tarifs() {
  const { t } = useTranslation();
  const L = (k: string) => t(`agency.caisse.${k}`);
  return (
    <section className="card">
      <p className="muted">{L('tarifsText')}</p>
      <div className="acx-links">
        <a className="btn" href="#/vendeurs/plans">{L('tarifsSellers')}</a>
        <a className="btn" href="#/equipe/paie">{L('tarifsAgents')}</a>
      </div>
    </section>
  );
}

function CaisseBody() {
  const max = monthNow();
  const [month, setMonth] = useState(max);
  const [f, setF] = useState<Filter>({});
  // live: the current month is read again every minute
  const q = useRpc('agency.caisse', { month, ...f }, { refetchInterval: month === max ? 60_000 : false });
  const c = q.data;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!c) return <Loading />;
  if (c.view === 'profit') return <ProfitView c={c} month={month} max={max} setMonth={setMonth} f={f} setF={setF} loading={q.isPlaceholderData} />;
  return <ChefView c={c} month={month} max={max} setMonth={setMonth} f={f} setF={setF} />;
}

// ---------------------------------------------------------------- the admin and the Directeur

type Tab = 'people' | 'teams' | 'products' | 'sellers';
const TABS: Tab[] = ['people', 'teams', 'products', 'sellers'];
/** Paie's columns, in its order (Paie › Mois: PaieMonth.tsx) */
const PARTS = ['confirmation', 'equipe', 'suivi', 'autres', 'salaire', 'part'] as const;
type Part = (typeof PARTS)[number];
/** profit ÷ price (null: nothing sold) */
const marginOf = (x: Pick<Line, 'price' | 'profit'>) => (x.price > 0 ? x.profit / x.price : null);
const tone = (v: number) => (v > 0 ? ' acp-up' : v < 0 ? ' acp-down' : '');

function ProfitView(p: { c: Profit; month: string; max: string; setMonth: (m: string) => void; f: Filter; setF: (f: Filter) => void; loading: boolean }) {
  const { c, month, max, setMonth, f, setF, loading } = p;
  const { t, i18n } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`agency.caisse.p.${k}`, o);
  const [tab, setTab] = useState<Tab>('people');
  const rows = c[tab];
  const tot = c.totals;
  const m = marginOf(tot);
  const months = Array.from({ length: 12 }, (_, i) => addMonth(max, -i));
  const changed = !!(f.sellerId || f.teamId) || month !== max;
  // the pay columns someone has here (Confirmation and Salaire always, as Paie)
  const cols = PARTS.filter((k) => k === 'confirmation' || k === 'salaire' || rows.some((r) => r[k] !== 0));
  const head = (k: Part) => (
    <span className="pm-th" title={k === 'autres' || k === 'part' || k === 'equipe' ? t(`paie.month.hint.${k}`) : undefined}>
      {t(`paie.month.col.${k}`)}
    </span>
  );
  const name = (r: Line) => (r.kind === 'noTeam' ? t('paie.month.noTeam') : r.name || L(`row.${r.kind}`));
  const sub = (r: Line) => {
    if (r.kind === 'person') return r.sub ? (r.lead ? t('paie.month.lead', { team: r.sub }) : r.sub) : t('paie.month.noTeam');
    if (r.kind === 'product') return r.sub;
    if (r.kind === 'salaries') return L(tab === 'sellers' ? 'row.salariesSeller' : 'row.salariesProduct');
    if (r.kind === 'fixed' || r.kind === 'noAgent') return L(`row.${r.kind}Sub`);
    return null;
  };
  // a chef in red: his team's orders count on his agents' lines (the owner's design 1 note)
  const chefRed = tab === 'people' && rows.some((r) => r.kind === 'person' && r.lead && r.profit < 0);
  const title = L('title', { m: monthLabel(month, i18n.language) });
  return (
    <div className={`pp acp${loading ? ' is-loading' : ''}`} aria-busy={loading}>
      <div className="pm-filters" role="group" aria-label={L('filters')}>
        <label className="field pm-f-month">
          <span className="lab">{t('paie.month.month')}</span>
          <select value={month} onChange={(e) => setMonth(e.target.value)}>
            {months.map((x) => (
              <option key={x} value={x}>
                {x === max ? t('paie.month.current', { m: monthLabel(x, i18n.language) }) : monthLabel(x, i18n.language)}
              </option>
            ))}
          </select>
        </label>
        {!c.sellerLocked && c.choices.sellers.length > 1 && (
          <label className="field">
            <span className="lab">{L('seller')}</span>
            <select value={f.sellerId ? String(f.sellerId) : ''} onChange={(e) => setF({ ...f, sellerId: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">{L('allSellers')}</option>
              {c.choices.sellers.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {c.choices.teams.length > 0 && (
          <label className="field">
            <span className="lab">{t('filters.team')}</span>
            <select value={f.teamId ?? ''} onChange={(e) => setF({ ...f, teamId: e.target.value || undefined })}>
              <option value="">{t('filters.allF')}</option>
              {c.choices.teams.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
              {(c.choices.noTeam || f.teamId === 'none') && <option value="none">{t('paie.month.noTeam')}</option>}
            </select>
          </label>
        )}
        {changed && (
          <button type="button" className="btn small pm-clear" onClick={() => { setF({}); setMonth(max); }}>
            <Icon name="xcircle" /> {t('paie.month.clear')}
          </button>
        )}
      </div>

      <div className="pp-sum four acp-sum">
        <div className="pp-cell">
          <span>{L('kpi.price')}</span>
          <b className="ltr">{da(tot.price)}</b>
          <small>{L('kpi.priceSub', { count: tot.orders })}</small>
        </div>
        <div className="pp-cell">
          <span>{L('kpi.pay')}</span>
          <b className="ltr">{da(tot.pay)}</b>
          <small>{L('kpi.paySub')}</small>
        </div>
        <div className={`pp-cell acp-profit${tot.profit < 0 ? ' neg' : ''}`}>
          <span>{L('kpi.profit')}</span>
          <b className="ltr">{da(tot.profit)}</b>
          <small>{L('kpi.profitSub')}</small>
        </div>
        <div className="pp-cell">
          <span>{L('kpi.margin')}</span>
          <b className={`ltr${tot.profit < 0 ? ' acp-down' : ''}`}>{pct(m)}</b>
          <small>{tot.orders > 0 ? L('kpi.marginSub', { v: da(Math.round(tot.profit / tot.orders)) }) : L('kpi.marginNone')}</small>
        </div>
      </div>

      <section className="pp-card pm-card acp-card">
        <div className="pp-head pm-head acp-head">
          <h2>
            {title}
            <Help text={L('help')} label={title} />
          </h2>
          {month === max && <span className="acx-live">{t('agency.caisse.live')}</span>}
          <span className="pp-grow" />
          <div className="pp-tabs acp-tabs" role="tablist" aria-label={L('by')}>
            {TABS.map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                {L(`tab.${k}`)}
              </button>
            ))}
          </div>
        </div>

        {!rows.length ? (
          <p className="pp-empty">{L('empty')}</p>
        ) : (
          <>
            <div className="pm-scroll">
              <table className="pm-table acp-table">
                <thead>
                  <tr>
                    <th scope="col">{L(`col.${tab}`)}</th>
                    <th scope="col" className="num">{L('col.orders')}</th>
                    {cols.map((k) => (
                      <th key={k} scope="col" className="num">
                        {head(k)}
                      </th>
                    ))}
                    <th scope="col" className="num acp-sep">{L('col.pay')}</th>
                    <th scope="col" className="num">{L('col.price')}</th>
                    <th scope="col" className="num">{L('col.profit')}</th>
                    <th scope="col" className="num">{L('col.margin')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key} className={r.kind === 'person' || r.kind === 'team' || r.kind === 'product' || r.kind === 'seller' ? undefined : 'acp-other'}>
                      <th scope="row">
                        <span className="acp-name">{name(r)}</span>
                        {sub(r) && <small>{sub(r)}</small>}
                      </th>
                      <td className={`num${r.orders ? '' : ' zero'}`}>{r.orders ? n(r.orders) : '—'}</td>
                      {cols.map((k) => (
                        <td key={k} className={`num${r[k] ? '' : ' zero'}`}>
                          <span className="ltr">{r[k] ? da(r[k]) : '—'}</span>
                        </td>
                      ))}
                      <td className="num pm-tot acp-sep">
                        <b className="ltr">{da(r.pay)}</b>
                        {r.upsell > 0 && <small>{t('paie.month.upsellIn', { v: da(r.upsell) })}</small>}
                      </td>
                      <td className={`num${r.price ? '' : ' zero'}`}>
                        <span className="ltr">{r.price ? da(r.price) : '—'}</span>
                      </td>
                      <td className={`num acp-p${tone(r.profit)}`}>
                        <b className="ltr">{r.profit > 0 ? '+' : ''}{da(r.profit)}</b>
                      </td>
                      <td className={`num${marginOf(r) === null ? ' zero' : r.profit < 0 ? ' acp-down' : ''}`}>
                        <span className="ltr">{pct(marginOf(r))}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
                {rows.length > 1 && (
                  <tfoot>
                    <tr>
                      <th scope="row">{t('paie.month.col.all')}</th>
                      <td className="num">{n(tot.orders)}</td>
                      {cols.map((k) => (
                        <td key={k} className="num">
                          <span className="ltr">{da(tot[k])}</span>
                        </td>
                      ))}
                      <td className="num pm-tot acp-sep">
                        <b className="ltr">{da(tot.pay)}</b>
                      </td>
                      <td className="num">
                        <span className="ltr">{da(tot.price)}</span>
                      </td>
                      <td className={`num acp-p${tone(tot.profit)}`}>
                        <b className="ltr">{tot.profit > 0 ? '+' : ''}{da(tot.profit)}</b>
                      </td>
                      <td className={`num${tot.profit < 0 ? ' acp-down' : ''}`}>
                        <span className="ltr">{pct(m)}</span>
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {/* phones: one card per line, the profit first, then the money and only the pay parts it has */}
            <ul className="pm-cards acp-cards">
              {rows.map((r) => (
                <li key={r.key} className={r.kind === 'person' || r.kind === 'team' || r.kind === 'product' || r.kind === 'seller' ? undefined : 'acp-other'}>
                  <div className="pm-c-top">
                    <span className="acp-name">{name(r)}</span>
                    <b className={`ltr${tone(r.profit)}`}>{r.profit > 0 ? '+' : ''}{da(r.profit)}</b>
                  </div>
                  {sub(r) && <small>{sub(r)}</small>}
                  <div className="pm-c-parts">
                    <span className="pm-part">
                      <span>{L('col.price')}</span>
                      <b className="ltr">{da(r.price)}</b>
                    </span>
                    <span className="pm-part">
                      <span>{L('col.pay')}</span>
                      <b className="ltr">{da(r.pay)}</b>
                    </span>
                    {marginOf(r) !== null && (
                      <span className="pm-part">
                        <span>{L('col.margin')}</span>
                        <b className="ltr">{pct(marginOf(r))}</b>
                      </span>
                    )}
                    {r.orders > 0 && (
                      <span className="pm-part">
                        <span>{L('col.orders')}</span>
                        <b className="ltr">{n(r.orders)}</b>
                      </span>
                    )}
                    {cols
                      .filter((k) => r[k] !== 0)
                      .map((k) => (
                        <span key={k} className="pm-part">
                          <span>{t(`paie.month.col.${k}`)}</span>
                          <b className="ltr">{da(r[k])}</b>
                        </span>
                      ))}
                  </div>
                </li>
              ))}
              {rows.length > 1 && (
                <li className="acp-total">
                  <div className="pm-c-top">
                    <span className="acp-name">{t('paie.month.col.all')}</span>
                    <b className={`ltr${tone(tot.profit)}`}>{tot.profit > 0 ? '+' : ''}{da(tot.profit)}</b>
                  </div>
                </li>
              )}
            </ul>
          </>
        )}

        <div className="acp-notes">
          <p>{L('note')}</p>
          {chefRed && (
            <p className="warn">
              {L('chefRed')}{' '}
              <button type="button" className="pp-link" onClick={() => setTab('teams')}>
                {L('seeTeams')}
              </button>
            </p>
          )}
        </div>
        <p className="pp-muted pm-foot">{L(month === max ? 'footRunning' : 'foot')}</p>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- a chef d'équipe: his gains and his team's fees

type By = 'seller' | 'product' | 'agent' | 'team';
const BY: By[] = ['seller', 'product', 'agent', 'team'];

function ChefView({ c, month, max, setMonth, f, setF }: { c: Chef; month: string; max: string; setMonth: (m: string) => void; f: Filter; setF: (f: Filter) => void }) {
  const { t } = useTranslation();
  const L = (k: string) => t(`agency.caisse.${k}`);
  const [by, setBy] = useState<By>('seller');
  return (
    <section className="card agx-money">
      <div className="card-head">
        {month === max && <span className="acx-live">{L('live')}</span>}
        <MonthPicker value={month} max={max} onChange={setMonth} />
      </div>
      <Kpis>
        <KpiBox icon="wallet" label={L('myGains')} value={da(c.myGains)} href="#/gains" />
        <KpiBox icon="users" label={L('teamFees')} value={da(c.totals.fees)} sub={c.totals.salaries ? `${L('fixedSalary')} : ${da(c.totals.salaries)}` : undefined} />
      </Kpis>
      <p className="muted small">{L('chefNote')}</p>
      <ChefFilters c={c} f={f} setF={setF} />
      <div className="acx-by" role="tablist">
        {BY.filter((k) => k !== 'team' || c.choices.teams.length > 1).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={by === k} className={`chip${by === k ? ' on' : ''}`} onClick={() => setBy(k)}>
            {L(`by.${k}`)}
          </button>
        ))}
      </div>
      <ChefLines c={c} by={by} />
    </section>
  );
}

function ChefFilters({ c, f, setF }: { c: Chef; f: Filter; setF: (v: Filter) => void }) {
  const { t } = useTranslation();
  const L = (k: string) => t(`agency.caisse.${k}`);
  const any = !!(f.sellerId || f.product || f.agentId || f.teamId);
  const sel = (label: string, value: string, list: { v: string; l: string }[], on: (v: string) => void) => (
    <label className="acx-f">
      <span>{label}</span>
      <select value={value} onChange={(e) => on(e.target.value)}>
        <option value="">{L('all')}</option>
        {list.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
      </select>
    </label>
  );
  return (
    <div className="acx-filters">
      {sel(L('product'), f.product ?? '', c.choices.products.map((p) => ({ v: p.key, l: p.sub ? `${p.name} · ${p.sub}` : p.name })), (v) => setF({ ...f, product: v || undefined }))}
      {sel(L('agent'), f.agentId ? String(f.agentId) : '', c.choices.agents.map((a) => ({ v: String(a.id), l: a.name })), (v) => setF({ ...f, agentId: v ? Number(v) : undefined }))}
      {c.choices.teams.length > 0 && sel(L('team'), f.teamId ?? '', c.choices.teams.map((x) => ({ v: x.id, l: x.name })), (v) => setF({ ...f, teamId: v || undefined }))}
      {any && <button type="button" className="btn small" onClick={() => setF({})}>{L('clear')}</button>}
    </div>
  );
}

function ChefLines({ c, by }: { c: Chef; by: By }) {
  const { t } = useTranslation();
  const L = (k: string) => t(`agency.caisse.${k}`);
  const rows = c.by[by];
  if (!rows.length) return <p className="tb-calm">{L('empty')}</p>;
  return (
    <div className="tbl-wrap">
      <table className="tbl agx-st-tbl agx-money-tbl acx-tbl">
        <thead>
          <tr>
            <th>{L('col.name')}</th>
            <th className="num">{L('col.orders')}</th>
            <th className="num">{L('col.fees')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                <b>{r.name}</b>
                {r.sub && <small className="muted"> · {r.sub}</small>}
              </td>
              <td className="num" data-l={L('col.orders')}>{n(r.orders)}</td>
              <td className="num acx-fee" data-l={L('col.fees')}>{da(r.fees)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
