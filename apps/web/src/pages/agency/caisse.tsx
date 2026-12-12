// Caisse agence. The server decides who sees what (agency.caisse):
//   - the admin and the Directeur (the owner, 12 Dec 2026, design 1 « Comme la Paie »: « in caisse we do the same as
//     this table just one we add profit »; « visible only to the admin and directeur »): Paie's table — each person's
//     pay cut by job — plus what the sellers pay for the orders he brought, the profit and the margin, per person, team,
//     product or seller;
//   - a chef d'équipe (the owner, 12 Dec 2026: « same for agent manager … only his profit how much he made from each
//     person »): the same table, his own money only, never a price, the profit or anyone else's pay.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { da, n, pct } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { ErrorBox, Help, Icon, Loading, StageBar } from '../../ui/kit';
import type { PageProps } from '../registry';
import { addMonth, monthLabel } from './parts';
import '../caisse/paie.css';
import './stats.css';
import './caisse.css';

type Caisse = Out<'agency.caisse'>;
type Profit = Extract<Caisse, { view: 'profit' }>;
type Chef = Extract<Caisse, { view: 'chef' }>;
type Line = Profit['people'][number];
type Filter = { sellerId?: number; teamId?: string };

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
  return <ChefView c={c} month={month} max={max} setMonth={setMonth} f={f} setF={setF} loading={q.isPlaceholderData} />;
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

// ---------------------------------------------------------------- a chef d'équipe: what he earned, from each person

type ChefTab = 'people' | 'products' | 'sellers';
const CHEF_TABS: ChefTab[] = ['people', 'products', 'sellers'];
type ChefLine = Chef['people'][number];

/**
 * A chef d'équipe (the owner, 12 Dec 2026: « he see this view but only his profit how much he made from each person »):
 * the same table, his own money only — what he earned from each person of his team (« Son équipe »), from his own work,
 * his salary. Never a seller's price, the profit or anyone else's pay (the server sends none).
 */
function ChefView(p: { c: Chef; month: string; max: string; setMonth: (m: string) => void; f: Filter; setF: (f: Filter) => void; loading: boolean }) {
  const { c, month, max, setMonth, f, setF, loading } = p;
  const { t, i18n } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`agency.caisse.c.${k}`, o);
  const [tab, setTab] = useState<ChefTab>('people');
  const rows = c[tab];
  const tot = c.totals;
  const months = Array.from({ length: 12 }, (_, i) => addMonth(max, -i));
  const changed = !!f.sellerId || month !== max;
  const own = tot.confirmation + tot.suivi + tot.autres;
  const fixed = tot.salaire + tot.part;
  // his team's orders that paid him (each agent's line counts its own)
  const teamOrders = c.people.filter((r) => r.kind === 'person').reduce((n, r) => n + r.orders, 0);
  const cols = PARTS.filter((k) => k === 'confirmation' || k === 'salaire' || rows.some((r) => r[k] !== 0));
  const head = (k: Part) => (
    <span className="pm-th" title={k === 'autres' || k === 'part' || k === 'equipe' ? t(`paie.month.hint.${k}`) : undefined}>
      {t(`paie.month.col.${k}`)}
    </span>
  );
  const name = (r: ChefLine) => r.name || L(`row.${r.kind}`);
  const sub = (r: ChefLine) => {
    if (r.kind === 'me') return L('row.meSub');
    if (r.kind === 'person') return r.sub ?? t('paie.month.noTeam');
    if (r.kind === 'product') return r.sub;
    if (r.kind === 'salaries') return L(tab === 'sellers' ? 'row.salariesSeller' : 'row.salariesProduct');
    if (r.kind === 'unknown') return L('row.unknownSub');
    return null;
  };
  const plain = (r: ChefLine) => r.kind === 'me' || r.kind === 'person' || r.kind === 'product' || r.kind === 'seller';
  const title = L('title', { m: monthLabel(month, i18n.language) });
  return (
    <div className={`pp acp${loading ? ' is-loading' : ''}`} aria-busy={loading}>
      <div className="pm-filters" role="group" aria-label={t('agency.caisse.p.filters')}>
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
            <span className="lab">{t('agency.caisse.p.seller')}</span>
            <select value={f.sellerId ? String(f.sellerId) : ''} onChange={(e) => setF({ ...f, sellerId: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">{t('agency.caisse.p.allSellers')}</option>
              {c.choices.sellers.map((x) => (
                <option key={x.id} value={String(x.id)}>
                  {x.name}
                </option>
              ))}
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
        <div className="pp-cell acp-profit">
          <span>{L('kpi.total')}</span>
          <b className="ltr">{da(tot.total)}</b>
          <small>
            <a href="#/gains">{L('kpi.totalSub')}</a>
          </small>
        </div>
        <div className="pp-cell">
          <span>{L('kpi.team')}</span>
          <b className="ltr">{da(tot.equipe)}</b>
          <small>{L('kpi.teamSub', { count: teamOrders })}</small>
        </div>
        <div className="pp-cell">
          <span>{L('kpi.own')}</span>
          <b className="ltr">{da(own)}</b>
          <small>{L('kpi.ownSub')}</small>
        </div>
        <div className="pp-cell">
          <span>{L('kpi.fixed')}</span>
          <b className="ltr">{da(fixed)}</b>
          <small>{L('kpi.fixedSub')}</small>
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
          <div className="pp-tabs acp-tabs acp-tabs3" role="tablist" aria-label={t('agency.caisse.p.by')}>
            {CHEF_TABS.map((k) => (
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
                    <th scope="col" className="num">{t('agency.caisse.p.col.orders')}</th>
                    {cols.map((k) => (
                      <th key={k} scope="col" className="num">
                        {head(k)}
                      </th>
                    ))}
                    <th scope="col" className="num acp-sep">{L('col.total')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key} className={plain(r) ? undefined : 'acp-other'}>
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
                        <b className="ltr">{da(r.total)}</b>
                        {r.upsell > 0 && <small>{t('paie.month.upsellIn', { v: da(r.upsell) })}</small>}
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
                        <b className="ltr">{da(tot.total)}</b>
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {/* phones (and a narrow card): one card per line, what he earned first, then only the parts he has */}
            <ul className="pm-cards acp-cards">
              {rows.map((r) => (
                <li key={r.key} className={plain(r) ? undefined : 'acp-other'}>
                  <div className="pm-c-top">
                    <span className="acp-name">{name(r)}</span>
                    <b className="ltr">{da(r.total)}</b>
                  </div>
                  {sub(r) && <small>{sub(r)}</small>}
                  <div className="pm-c-parts">
                    {r.orders > 0 && (
                      <span className="pm-part">
                        <span>{t('agency.caisse.p.col.orders')}</span>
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
                    {r.upsell > 0 && <span className="pm-up">{t('paie.month.upsellIn', { v: da(r.upsell) })}</span>}
                  </div>
                </li>
              ))}
              {rows.length > 1 && (
                <li className="acp-total">
                  <div className="pm-c-top">
                    <span className="acp-name">{t('paie.month.col.all')}</span>
                    <b className="ltr">{da(tot.total)}</b>
                  </div>
                </li>
              )}
            </ul>
          </>
        )}

        <div className="acp-notes">
          <p>{L('note')}</p>
        </div>
        <p className="pp-muted pm-foot">{t(`agency.caisse.p.${month === max ? 'footRunning' : 'foot'}`)}</p>
      </section>
    </div>
  );
}
