// Caisse agence (owner's choice, 7 Dec 2026: design 1 « Cartes »): three live cards — Prix (what the sellers pay),
// Frais (what the agents are paid), Profit — then the money split per seller, product, agent or team, with filters.
// A chef d'équipe sees his own gains and his team's fees only (owner's choice 1); the server decides (agency.caisse).
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { da, n } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { ErrorBox, Kpis, Loading, StageBar } from '../../ui/kit';
import { KpiBox } from '../dashboard/util';
import type { PageProps } from '../registry';
import { MonthPicker } from './parts';
import './stats.css';
import './caisse.css';

type Caisse = Out<'agency.caisse'>;
type By = 'seller' | 'product' | 'agent' | 'team';
const BY: By[] = ['seller', 'product', 'agent', 'team'];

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
  const { t } = useTranslation();
  const L = (k: string) => t(`agency.caisse.${k}`);
  const max = monthNow();
  const [month, setMonth] = useState(max);
  const [by, setBy] = useState<By>('seller');
  const [f, setF] = useState<{ sellerId?: number; product?: string; agentId?: number; teamId?: string }>({});
  // live: the current month is read again every minute
  const q = useRpc('agency.caisse', { month, ...f }, { refetchInterval: month === max ? 60_000 : false });
  const c = q.data;
  return (
    <section className="card agx-money">
      <div className="card-head">
        {month === max && <span className="acx-live">{L('live')}</span>}
        <MonthPicker value={month} max={max} onChange={setMonth} />
      </div>
      {q.error ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : !c ? <Loading /> : (
        <>
          <Cards c={c} />
          {!c.admin && <p className="muted small">{L('chefNote')}</p>}
          <Filters c={c} f={f} setF={setF} />
          <div className="acx-by" role="tablist">
            {BY.filter((k) => c.admin || k !== 'team' || c.choices.teams.length > 1).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={by === k} className={`chip${by === k ? ' on' : ''}`} onClick={() => setBy(k)}>
                {L(`by.${k}`)}
              </button>
            ))}
          </div>
          <Lines c={c} by={by} />
        </>
      )}
    </section>
  );
}

function Cards({ c }: { c: Caisse }) {
  const { t } = useTranslation();
  const L = (k: string) => t(`agency.caisse.${k}`);
  if (!c.admin)
    return (
      <Kpis>
        <KpiBox icon="wallet" label={L('myGains')} value={da(c.myGains)} href="#/gains" />
        <KpiBox icon="users" label={L('teamFees')} value={da(c.totals.fees)} sub={c.totals.salaries ? `${L('fixedSalary')} : ${da(c.totals.salaries)}` : undefined} />
      </Kpis>
    );
  return (
    <Kpis>
      <KpiBox icon="receipt" label={L('price')} value={da(c.totals.price)} sub={c.totals.sellerFixed ? `${L('fixedSeller')} : ${da(c.totals.sellerFixed)}` : undefined} />
      <KpiBox icon="users" label={L('fees')} value={da(c.totals.fees)} sub={c.totals.salaries ? `${L('fixedSalary')} : ${da(c.totals.salaries)}` : undefined} />
      <KpiBox icon="coins" className={`acx-profit${c.totals.profit < 0 ? ' acx-neg' : ''}`} label={L('profit')} value={da(c.totals.profit)} />
    </Kpis>
  );
}

function Filters({ c, f, setF }: { c: Caisse; f: { sellerId?: number; product?: string; agentId?: number; teamId?: string }; setF: (v: typeof f) => void }) {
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
      {c.admin && c.choices.sellers.length > 1 && sel(L('seller'), f.sellerId ? String(f.sellerId) : '', c.choices.sellers.map((s) => ({ v: String(s.id), l: s.name })), (v) => setF({ ...f, sellerId: v ? Number(v) : undefined }))}
      {sel(L('product'), f.product ?? '', c.choices.products.map((p) => ({ v: p.key, l: p.sub ? `${p.name} · ${p.sub}` : p.name })), (v) => setF({ ...f, product: v || undefined }))}
      {sel(L('agent'), f.agentId ? String(f.agentId) : '', c.choices.agents.map((a) => ({ v: String(a.id), l: a.name })), (v) => setF({ ...f, agentId: v ? Number(v) : undefined }))}
      {c.choices.teams.length > 0 && sel(L('team'), f.teamId ?? '', [...c.choices.teams.map((x) => ({ v: x.id, l: x.name })), ...(c.admin ? [{ v: 'none', l: t('agency.caisse.by.team') + ' : —' }] : [])], (v) => setF({ ...f, teamId: v || undefined }))}
      {any && <button type="button" className="btn small" onClick={() => setF({})}>{L('clear')}</button>}
    </div>
  );
}

function Lines({ c, by }: { c: Caisse; by: By }) {
  const { t } = useTranslation();
  const L = (k: string) => t(`agency.caisse.${k}`);
  const rows = c.by[by];
  if (!rows.length) return <p className="tb-calm">{L('empty')}</p>;
  return (
    <div className="tbl-wrap">
      <table className="tbl agx-st-tbl agx-money-tbl acx-tbl">
        <thead>
          <tr>
            <th>{L(`col.name`)}</th>
            <th className="num">{L('col.orders')}</th>
            {c.admin && <th className="num">{L('col.price')}</th>}
            <th className="num">{L('col.fees')}</th>
            {c.admin && <th className="num">{L('col.profit')}</th>}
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
              {c.admin && <td className="num" data-l={L('col.price')}>{da(r.price)}</td>}
              <td className="num acx-fee" data-l={L('col.fees')}>{da(r.fees)}</td>
              {c.admin && (
                <td className="num" data-l={L('col.profit')}>
                  <b className={r.profit < 0 ? 'agx-neg' : 'acx-pos'}>{da(r.profit)}</b>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
