// Paie et tarifs › the profit (the owner, 18 Dec 2026: « in agency account in pai and tarif we should see the profit »).
//   - ProfitBand: the month in one line, prix vendeurs − paie = profit, at the top of Personnes and Prix vendeurs. The
//     Caisse's own numbers (core: `agency.caisse`), never counted again here.
//   - OrderProfit (Prix vendeurs): what one delivered order leaves at each price step, seller by seller: his price − what
//     each job is paid — the owner's « Plan de paie » sheet, its LEFT column (core: `agency.orderProfit`).
//   - DraftProfit: the same for a price being written, before it is saved.
// A confirmation agency's admin only (12 Dec 2026: « each user see only his team or himself he can not see the benefits
// »): not the people he gave the pay to (« Accès »), who open these pages too. The server refuses them the same way.
import { type ManagementPlanConfig, orderProfitSteps, type OrderProfitStep, type PlanSpan } from '@pilotix/shared';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { inAgency } from '../../lib/features';
import { da, n, pct } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { ErrorBox, Help, Icon, Loading } from '../../ui/kit';
import { addMonth, monthLabel } from '../agency/parts';
import { monthNow } from '../caisse/PaieMonth';
import { signed, toneOf } from '../caisse/paieParts';
import { stepText } from '../caisse/PaieSlip';
import '../caisse/paie.css';
import './profit.css';

export type CaisseMonth = Out<'agency.caisse'>;
type CaisseLine = CaisseMonth['people'][number];
type Money = Pick<CaisseLine, 'price' | 'pay' | 'profit' | 'orders'>;
type OrderData = Out<'agency.orderProfit'>;
type SellerOrders = OrderData['sellers'][number];
type Fee = OrderData['fees'][number];

/** Does this person see the profit here? */
export function useSeesProfit() {
  const admin = !!useSession().session?.isAdmin;
  return admin && inAgency();
}

/** profit ÷ price (null: nothing sold) */
const marginOf = (x: { price: number; profit: number }) => (x.price > 0 ? x.profit / x.price : null);

/** The month's line: prix vendeurs − paie = profit. `who`: the team or the person picked in the filters. */
export function ProfitBand({ month, money, loading = false, who, one = false, picker }: { month: string; money: Money | null; loading?: boolean; who?: string | null; one?: boolean; picker?: ReactNode }) {
  const { t, i18n } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`paie.profit.${k}`, o);
  const m = monthLabel(month, i18n.language);
  // (a month that can be picked here is written in its list, not twice)
  const title = who ? L('titleWho', { m, who }) : picker ? L('titleMonth') : L('title', { m });
  const p = money?.profit ?? 0;
  const v = (x: number | undefined) => (money ? da(x ?? 0) : '…');
  return (
    <section className={`pp-card pf${loading ? ' is-loading' : ''}`} aria-busy={loading || !money}>
      <div className="pp-head pf-head">
        <h2>
          {title}
          <Help text={L('help')} label={title} />
        </h2>
        {month === monthNow() && (
          <span className="pp-pill warn">
            <Icon name="hourglass" /> {t('paie.month.running')}
          </span>
        )}
        <span className="pp-grow" />
        {picker}
        <a className="pp-link pf-more" href="#/caisse">
          {L('caisse')}
        </a>
      </div>
      <div className="pf-eq">
        <div className="pf-cell">
          <span>{L('price')}</span>
          <b className="ltr">{v(money?.price)}</b>
          <small>{L('orders', { count: money?.orders ?? 0 })}</small>
        </div>
        <i className="pf-op" aria-hidden="true">
          −
        </i>
        <div className="pf-cell">
          <span>{L(one ? 'payOne' : 'pay')}</span>
          <b className="ltr">{v(money?.pay)}</b>
          <small>{L('paySub')}</small>
        </div>
        <i className="pf-op" aria-hidden="true">
          =
        </i>
        <div className={`pf-cell pf-result${p < 0 ? ' neg' : ''}`}>
          <span>{L(p < 0 ? 'loss' : 'profit')}</span>
          <b className="ltr">{v(p)}</b>
          <small>{money && money.orders > 0 && money.price > 0 ? L('profitSub', { p: pct(marginOf(money)), v: da(Math.round(p / money.orders)) }) : L('none')}</small>
        </div>
      </div>
    </section>
  );
}

/** Prix vendeurs: the month's line (a month can be picked), then what one order leaves, seller by seller. */
export function SellersProfit() {
  const { t, i18n } = useTranslation();
  const now = monthNow();
  const [month, setMonth] = useState(now);
  const c = useRpc('agency.caisse', { month });
  const months = Array.from({ length: 12 }, (_, i) => addMonth(now, -i));
  return (
    <div className="pp pf-page">
      {c.error ? (
        <ErrorBox error={c.error} onRetry={() => c.refetch()} />
      ) : (
        <ProfitBand
          month={month}
          money={c.data?.totals ?? null}
          loading={c.isPlaceholderData}
          picker={
            <select className="pf-month" aria-label={t('paie.month.month')} value={month} onChange={(e) => setMonth(e.target.value)}>
              {months.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m, i18n.language)}
                </option>
              ))}
            </select>
          }
        />
      )}
      <OrderProfit month={month} sellers={c.data && !c.isPlaceholderData ? c.data.sellers : null} />
    </div>
  );
}

/** One seller at a time (a chip each): his price − each job's pay = the profit, per price step of the product. */
function OrderProfit({ month, sellers }: { month: string; sellers: CaisseLine[] | null }) {
  const { t, i18n } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`paie.profit.order.${k}`, o);
  const q = useRpc('agency.orderProfit', {});
  const [pick, setPick] = useState<number | null>(null);
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const list = q.data.sellers;
  const s = list.find((x) => x.id === pick) ?? list[0];
  // his month, the Caisse's line (the salaries are in no seller's line)
  const line = s ? (sellers?.find((x) => x.key === `s${s.id}`) ?? null) : null;
  return (
    <section className="pp-card pf-orders pf-cards">
      <div className="pp-head pf-head">
        <h2>
          {L('title')}
          <Help text={L('help')} label={L('title')} />
        </h2>
        <span className="pp-grow" />
        {list.length > 1 && (
          <div className="pp-chips" role="group" aria-label={L('seller')}>
            {list.map((x) => (
              <button key={x.id} type="button" className={x.id === s.id ? 'on' : ''} aria-pressed={x.id === s.id} onClick={() => setPick(x.id)}>
                {x.name}
              </button>
            ))}
          </div>
        )}
      </div>
      {!s ? (
        <p className="pp-empty">{L('noSeller')}</p>
      ) : (
        <>
          {s.plans.map((p, i) => (
            <PlanSteps key={i} s={s} p={p} alone={list.length === 1} />
          ))}
          {line && (
            <p className="pf-line">
              {/* (each amount alone: one `.ltr` around the sum mixes it up in Arabic) */}
              <b>{s.name}</b> · {L('month', { m: monthLabel(month, i18n.language), count: line.orders })} · <span className="ltr">{da(line.price)}</span> − <span className="ltr">{da(line.pay)}</span> = <b className={`ltr${toneOf(line.profit)}`}>{signed(line.profit)}</b>
            </p>
          )}
          {/* (what the steps count: nothing to say when he has none) */}
          {s.plans.some((p) => p.steps.length > 0) && <p className="pp-muted pm-foot">{L(s.jobs.includes('superviseur') ? 'footSup' : 'foot')}</p>}
        </>
      )}
    </section>
  );
}

/** One price of a seller: the contract's own, or the one of some products. */
function PlanSteps({ s, p, alone }: { s: SellerOrders; p: SellerOrders['plans'][number]; alone: boolean }) {
  const { t } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`paie.profit.order.${k}`, o);
  return (
    <div className="pf-plan">
      <p className="pf-plan-h">
        {alone && <b>{s.name}</b>}
        <span className="pp-pill">
          <Icon name="receipt" /> {p.name ?? L('contract')}
        </span>
        {p.products && <span className="pp-muted">{L('only', { list: p.products.join(', ') })}</span>}
        {p.monthly > 0 && p.steps.length > 0 && <span className="pp-muted">{L('monthly', { v: da(p.monthly) })}</span>}
      </p>
      {p.steps.length ? (
        <Steps steps={p.steps} jobs={s.jobs} />
      ) : p.monthly > 0 && !p.confirmOnly ? (
        <p className="pp-empty">{L('nothing', { v: da(p.monthly) })}</p>
      ) : (
        <p className="pp-note warn">
          <Icon name="alert" /> {L(p.confirmOnly ? 'confirmOnly' : 'noPrice')}
        </p>
      )}
    </div>
  );
}

/** « 80 DA », or « 80 – 100 DA » (two agents on two plans, a % of the price) */
const spanText = (x: PlanSpan) => (x.min === x.max ? da(x.min) : `${n(x.min)} – ${da(x.max)}`);
/** « +60 DA », or « -60 à +90 DA » (in words: a dash beside a minus cannot be read) */
const profitText = (t: ReturnType<typeof useTranslation>['t'], x: PlanSpan) => (x.min === x.max ? signed(x.min) : t('paie.profit.order.span', { a: `${x.min > 0 ? '+' : ''}${n(x.min)}`, b: signed(x.max) }));
/** its colour is its worst case: a step that can lose money is red */
const spanTone = (x: PlanSpan) => toneOf(x.min);
/** « 2 001 – 5 000 DA »; « À 20 001 DA » when a % goes on moving above it */
const stepLabel = (t: ReturnType<typeof useTranslation>['t'], x: OrderProfitStep) => (x.from === 0 && x.to === null ? t('paie.profit.order.all') : x.atFrom ? t('paie.profit.order.at', { v: da(x.from) }) : stepText(t, x.from, x.to));
const spanMargin = (s: OrderProfitStep) => (s.price.min > 0 && s.price.min === s.price.max && s.profit.min === s.profit.max ? s.profit.min / s.price.min : null);

function Steps({ steps, jobs }: { steps: OrderProfitStep[]; jobs: SellerOrders['jobs'] }) {
  const { t } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`paie.profit.order.${k}`, o);
  const label = (x: OrderProfitStep) => stepLabel(t, x);
  const margin = steps.some((x) => spanMargin(x) !== null);
  const loss = steps.some((x) => x.profit.min < 0);
  return (
    <>
      <div className="pm-scroll">
        <table className="pm-table pf-steps">
          <thead>
            <tr>
              <th scope="col">{L('step')}</th>
              <th scope="col" className="num">{L('pays')}</th>
              {jobs.map((k) => (
                <th key={k} scope="col" className="num">{`− ${t(`paie.tasks.${k}`)}`}</th>
              ))}
              <th scope="col" className="num pf-sep">{`= ${t('paie.profit.profit')}`}</th>
              {margin && <th scope="col" className="num">{L('margin')}</th>}
            </tr>
          </thead>
          <tbody>
            {steps.map((x) => (
              <tr key={x.from}>
                <th scope="row">
                  <span className="ltr">{label(x)}</span>
                </th>
                <td className="num">
                  <span className="ltr">{spanText(x.price)}</span>
                </td>
                {x.fees.map((f, i) => (
                  <td key={jobs[i]} className={`num${f.max ? '' : ' zero'}`}>
                    <span className="ltr">{f.max ? spanText(f) : '—'}</span>
                  </td>
                ))}
                <td className={`num pf-sep pf-p${spanTone(x.profit)}`}>
                  <b className="ltr">{profitText(t, x.profit)}</b>
                </td>
                {margin && (
                  <td className={`num${x.profit.min < 0 ? ' pf-down' : ''}`}>
                    <span className="ltr">{pct(spanMargin(x))}</span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* phones: one card per step, the profit first */}
      <ul className="pm-cards">
        {steps.map((x) => (
          <li key={x.from}>
            <div className="pm-c-top">
              <span className="ltr">{label(x)}</span>
              <b className={`ltr${spanTone(x.profit)}`}>{profitText(t, x.profit)}</b>
            </div>
            <div className="pm-c-parts">
              <span className="pm-part">
                <span>{L('pays')}</span>
                <b className="ltr">{spanText(x.price)}</b>
              </span>
              {x.fees.map(
                (f, i) =>
                  f.max > 0 && (
                    <span key={jobs[i]} className="pm-part">
                      <span>{`− ${t(`paie.tasks.${jobs[i]}`)}`}</span>
                      <b className="ltr">{spanText(f)}</b>
                    </span>
                  ),
              )}
            </div>
          </li>
        ))}
      </ul>
      {loss && (
        <p className="pp-note warn">
          <Icon name="alert" /> {L('loss')}
        </p>
      )}
    </>
  );
}

/** Prix vendeurs › a plan being written: what it leaves per order, moving as the amounts are typed. */
export function DraftProfit({ config }: { config: ManagementPlanConfig }) {
  const { t } = useTranslation();
  const q = useRpc('agency.orderProfit', {});
  const fees: Fee[] | undefined = q.data?.fees;
  if (!fees || config.method === 'none') return null;
  const steps = orderProfitSteps(config, fees.map((f) => f.plans));
  return (
    <div className="pp pf-draft" aria-live="polite">
      <b>{t('paie.profit.order.draft')}</b>
      <ul>
        {steps.map((x) => (
          <li key={x.from} className={x.profit.min < 0 ? 'neg' : undefined}>
            <span className="ltr">{stepLabel(t, x)}</span>
            <b className={`ltr${spanTone(x.profit)}`}>{profitText(t, x.profit)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}
