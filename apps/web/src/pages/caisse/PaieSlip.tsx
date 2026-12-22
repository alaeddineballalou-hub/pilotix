// A person's payslip for one month (the owner, 12 Dec 2026, choice 3 « Fiche de paie »: « can we make this more details
// if we press on somone it givce us all details »): why he earns what he earns — each price step × its amount, each
// agent of his team, each upsell and take-back, his salary — then the month's total, the same as his line in the month
// table (core: modules/pay.ts › slipOf, the same rows as pay.month). The admin's (PaySlip): on a computer it stands
// beside the tables, on a tablet or a phone it opens in a sheet (PaieBoard). The person's own (MySlip, the same day: «
// build this as well for gain so each one see its gain with details »): « Mes gains » › « Fiche de paie », month by
// month. « Imprimer · PDF » prints it alone (paie.css › @media print).
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PayTask } from '@pilotix/shared';
import type { Out } from '../../lib/backend';
import { da, n, when } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { ErrorBox, Icon, Loading } from '../../ui/kit';
import { monthLabel } from '../agency/parts';
import { period, shortDay } from './paieParts';

type Slip = Out<'pay.slip'>;
type T = ReturnType<typeof useTranslation>['t'];
type Row = Slip['rows'][number];
type Tone = 'up' | 'back';
type Line = { label: string; amount: number; tone?: Tone };
type Group = { key: string; title: string; plans: string; lines: Line[]; total: number; orders: number | null; adsets?: boolean };
type MonthPay = Slip['pay'];
type PayStatus = MonthPay['status'];

/** A month's pay status as a pill (paie.css › .pp-pill): paid green, owed orange, the rest grey. */
const TONE: Record<PayStatus, string> = { paid: 'ok', partly: 'warn', unpaid: 'warn', running: 'off', nothing: 'off' };
/** « Payés » / « Pas encore payés » (the owner, 12 Dec 2026: « filter … to see per month and if its paid or not »). */
type Filter = 'all' | 'paid' | 'unpaid';
const inFilter = (f: Filter, s: PayStatus) => f === 'all' || (f === 'paid' ? s === 'paid' : s === 'unpaid' || s === 'partly' || s === 'running');

/** The jobs, in the order of the payslip (the owner's words: his confirmations, his team, the suivi…). */
const TASKS: PayTask[] = ['sponsor', 'confirmation', 'superviseur', 'suivi', 'depot', 'sav', 'reclamation', 'client_manager', 'directeur'];
const keyOf = (r: Row) => `${r.store ?? ''}#${r.orderId ?? ''}`;

/** « 2 001 – 5 000 DA » for a plan by price steps; null for a fixed amount or a percentage. */
export function stepText(t: T, from: number | null | undefined, to: number | null | undefined): string | null {
  if (from === null || from === undefined) return null;
  if (from === 0 && to !== null && to !== undefined) return String(t('paie.plan.upTo', { v: da(to) }));
  if (to === null || to === undefined) return String(t('paie.plan.from', { v: da(from - 1) }));
  return String(t('paie.plan.between', { a: n(from), b: da(to) }));
}

/**
 * Whose work a team row is (« Son équipe »): the person himself (an order in his box he did, 11 Dec 2026), an agent
 * of his team, or nobody known here. Its agentId is that agent as this space knows him; an agency's other rows name
 * their seller's store in `agent`, never a person.
 */
function whoOf(r: Row, selfId: number): { key: string; name: string | null } {
  if (r.task !== 'superviseur') return { key: '', name: null };
  if (r.agentId === selfId) return { key: 'self', name: null };
  if (r.agentId === null || r.agentId === undefined) return { key: 'unknown', name: null };
  return { key: `p${r.agentId}`, name: r.agent ?? null };
}

/** A job's title: « Ses confirmations » for the admin, « Mes confirmations » for the person himself (« Ses ad sets »,
 *  a marketing agency's Agent sponsor). */
const taskTitle = (t: T, task: PayTask, mine: boolean) => String(mine && (task === 'confirmation' || task === 'superviseur' || task === 'sponsor') ? t(`paie.slip.mine.${task}`) : t(`paie.slip.task.${task}`));

/**
 * A marketing agency's lines of one job (the owner's choices of 17 Dec 2026): its ad sets réussis — by price, or person by
 * person for a chef —, then the bonus of the month.
 */
function adsetLines(rows: Row[], task: PayTask, t: T): Line[] {
  const lines: Line[] = [];
  const wins = rows.filter((r) => r.kind === 'adset');
  const chef = task !== 'sponsor';
  const by = new Map<string, { name: string; n: number; fee: number; amount: number }>();
  for (const r of wins) {
    const k = chef ? `${r.agent ?? ''}|${r.base}` : `${r.base}`;
    const e = by.get(k) ?? { name: r.agent ?? '', n: 0, fee: r.base, amount: 0 };
    e.n++;
    e.amount += r.amount;
    by.set(k, e);
  }
  for (const e of [...by.values()].sort((a, b) => b.amount - a.amount))
    lines.push({ label: String(chef && e.name ? t('paie.mk.slip.winsOf', { name: e.name, count: e.n, fee: da(e.fee) }) : t('paie.mk.slip.wins', { count: e.n, fee: da(e.fee) })), amount: e.amount });
  for (const r of rows.filter((x) => x.kind === 'bonus')) lines.push({ label: String(t('paie.mk.slip.bonus', { count: r.qty })), amount: r.amount, tone: 'up' });
  return lines;
}

/** The payslip's lines, job by job. */
function groupsOf(rows: Row[], selfId: number, t: T, mine: boolean): Group[] {
  const out: Group[] = [];
  const nameOf = (w: { key: string; name: string | null }) => (w.key === 'unknown' ? String(t('paie.team.unknown')) : (w.name ?? ''));
  for (const task of TASKS) {
    const rs = rows.filter((r) => r.task === task && (r.kind === 'order' || r.kind === 'correction'));
    // (a marketing agency's: its ad sets réussis and the bonus — no order)
    const ads = rows.filter((r) => r.task === task && (r.kind === 'adset' || r.kind === 'bonus'));
    if (!rs.length && ads.length) {
      out.push({
        key: task,
        title: taskTitle(t, task, mine),
        plans: [...new Set(ads.map((r) => r.plan).filter(Boolean))].join(' · '),
        lines: adsetLines(ads, task, t),
        total: ads.reduce((s, r) => s + r.amount, 0),
        orders: new Set(ads.filter((r) => r.kind === 'adset').map((r) => `${r.store ?? ''}#${r.adsetId ?? ''}`)).size,
        adsets: true,
      });
      continue;
    }
    if (!rs.length) continue;
    const orders = rs.filter((r) => r.kind === 'order');
    const lines: Line[] = [];
    if (task === 'superviseur') {
      // his team, agent by agent (an order of his own: « Ses propres commandes »)
      const by = new Map<string, { who: { key: string; name: string | null }; n: number; base: number; up: number; pcs: number }>();
      for (const r of orders) {
        const who = whoOf(r, selfId);
        const e = by.get(who.key) ?? { who, n: 0, base: 0, up: 0, pcs: 0 };
        e.n++;
        e.base += r.base;
        e.up += r.upsell;
        if (r.upsell > 0) e.pcs += r.extra;
        by.set(who.key, e);
      }
      for (const e of [...by.values()].sort((a, b) => b.base - a.base)) {
        const self = e.who.key === 'self';
        lines.push({ label: String(self ? t(mine ? 'paie.slip.mine.self' : 'paie.slip.self', { count: e.n }) : t('paie.slip.agent', { name: nameOf(e.who), count: e.n })), amount: e.base });
        if (e.up) lines.push({ label: String(self ? t('paie.slip.upsell', { count: e.pcs }) : t('paie.slip.upsellOf', { name: nameOf(e.who), count: e.pcs })), amount: e.up, tone: 'up' });
      }
    } else {
      // price step by price step (a plan changed in the month: each plan's steps apart)
      const by = new Map<string, { step: string | null; from: number; n: number; base: number; fee: number }>();
      let up = 0;
      let pcs = 0;
      for (const r of orders) {
        const k = `${r.plan}|${r.stepFrom ?? ''}|${r.stepTo ?? ''}|${r.base}`;
        const e = by.get(k) ?? { step: stepText(t, r.stepFrom, r.stepTo), from: r.stepFrom ?? Number.MAX_SAFE_INTEGER, n: 0, base: 0, fee: r.base };
        e.n++;
        e.base += r.base;
        by.set(k, e);
        up += r.upsell;
        if (r.upsell > 0) pcs += r.extra;
      }
      // the lowest price step first
      for (const e of [...by.values()].sort((a, b) => a.from - b.from || b.fee - a.fee)) {
        if (!e.base && !e.n) continue;
        const label = String(e.step ? t('paie.slip.step', { step: e.step, count: e.n, fee: da(e.fee) }) : t('paie.slip.count', { count: e.n, fee: da(e.fee) }));
        lines.push({ label, amount: e.base });
      }
      if (up) lines.push({ label: String(t('paie.slip.upsell', { count: pcs })), amount: up, tone: 'up' });
    }
    for (const r of rs.filter((x) => x.kind === 'correction')) {
      const who = whoOf(r, selfId);
      lines.push({ label: `${String(t(r.moved ? 'paie.slip.backMoved' : 'paie.slip.back', { ref: r.ref ?? '' }))}${who.key && who.key !== 'self' ? ` · ${nameOf(who)}` : ''}`, amount: r.amount, tone: 'back' });
    }
    out.push({
      key: task,
      title: taskTitle(t, task, mine),
      plans: [...new Set(rs.map((r) => r.plan).filter(Boolean))].join(' · '),
      lines,
      total: rs.reduce((s, r) => s + r.amount, 0),
      orders: new Set(orders.map(keyOf)).size,
    });
  }
  const salary = rows.filter((r) => r.kind === 'salary');
  if (salary.length) out.push({ key: 'salary', title: String(t('paie.slip.task.salary')), plans: '', lines: salary.map((r) => ({ label: String(t('paie.slip.salary', { plan: r.plan })), amount: r.amount })), total: salary.reduce((s, r) => s + r.amount, 0), orders: null });
  const profit = rows.filter((r) => r.kind === 'profit');
  if (profit.length) out.push({ key: 'profit', title: String(t('paie.slip.task.profit')), plans: '', lines: profit.map((r) => ({ label: String(t('paie.slip.profit', { plan: r.plan })), amount: r.amount })), total: profit.reduce((s, r) => s + r.amount, 0), orders: null });
  return out;
}

const money = (v: number, tone?: Tone) => (tone === 'up' ? `+${da(v)}` : v < 0 ? `−${da(-v)}` : da(v));

/** The admin's payslip of one person (Paie › Mois, a name pressed). */
export function PaySlip({ month, personId, onClose, onCaisse, inSheet = false }: { month: string; personId: number; onClose?: () => void; onCaisse?: () => void; inSheet?: boolean }) {
  const q = useRpc('pay.slip', { month, personId });
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  return <SlipView d={q.data} onClose={onClose} onCaisse={onCaisse} inSheet={inSheet} loading={q.isPlaceholderData} />;
}

/**
 * « Mes gains » › « Fiche de paie »: my own payslip, month by month (the owner, 12 Dec 2026: « build this as well for
 * gain so each one see its gain with details »). The very slip the admin opens on my name, so the same total.
 */
export function MySlip() {
  const { t, i18n } = useTranslation();
  const [month, setMonth] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const q = useRpc('pay.mySlip', month ? { month } : {});
  const d = q.data;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!d) return <Loading />;
  const shown = month ?? d.month;
  const months = d.months.filter((m) => inFilter(filter, m.status));
  const count = (f: Filter) => d.months.filter((m) => inFilter(f, m.status)).length;
  return (
    <div className="pp-narrow pm-mine">
      <p className="pp-muted pm-mine-help">{t('paie.slip.mine.help')}</p>
      {d.months.length > 1 && (
        <>
          <div className="pp-chips pm-filter" role="group" aria-label={t('paie.slip.filter.label')}>
            {(['all', 'paid', 'unpaid'] as Filter[]).map((f) => (
              <button
                key={f}
                type="button"
                className={filter === f ? 'on' : ''}
                aria-pressed={filter === f}
                onClick={() => {
                  setFilter(f);
                  // the month shown leaves the list: the first one of the list instead
                  const list = d.months.filter((m) => inFilter(f, m.status));
                  if (list.length && !list.some((m) => m.month === shown)) setMonth(list[0].month);
                }}
              >
                {t(`paie.slip.filter.${f}`)} <span className="ltr">{count(f)}</span>
              </button>
            ))}
          </div>
          {months.length ? (
            <div className="pp-chips pm-months" role="group" aria-label={t('paie.slip.mine.months')}>
              {months.map((m) => (
                <button key={m.month} type="button" className={m.month === shown ? 'on' : ''} aria-pressed={m.month === shown} onClick={() => setMonth(m.month)}>
                  <i className={`pm-dot ${TONE[m.status]}`} aria-hidden="true" />
                  {monthLabel(m.month, i18n.language)}
                  <span className="pm-vh">· {t(`paie.slip.pay.status.${m.status}`)}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="pp-empty">{t('paie.slip.filter.none')}</p>
          )}
        </>
      )}
      {/* (a new month: its orders list closed again; a filter with no month: no payslip under it) */}
      {(d.months.length <= 1 || months.length > 0) && <SlipView key={d.month} d={d} mine loading={q.isPlaceholderData} />}
    </div>
  );
}

/**
 * Whether the month is paid, period by period (a shop paid every 15 days has two): paid on which day, from which caisse,
 * received or not; else ready since its day, or ready on its day; and the acomptes taken in the month.
 */
function PayState({ pay }: { pay: MonthPay }) {
  const { t } = useTranslation();
  if (pay.status === 'nothing' && !pay.acomptes) return null;
  const many = pay.periods.length > 1;
  const line = (p: MonthPay['periods'][number]) => {
    const head = many ? `${period(p.from, p.to)} · ` : '';
    if (p.status === 'paid')
      return head + [p.paidAt ? t('paie.slip.pay.paid', { d: shortDay(p.paidAt) }) : t('paie.slip.pay.status.paid'), p.caisse, p.answer ? t(`paie.slip.pay.answer.${p.answer}`) : null].filter(Boolean).join(' · ');
    if (p.status === 'ready') return head + t('paie.slip.pay.ready', { d: shortDay(p.readyAt) });
    if (p.status === 'waiting') return head + t('paie.slip.pay.waiting', { d: shortDay(p.readyAt) });
    return head + t('paie.slip.pay.open', { d: shortDay(p.readyAt) });
  };
  return (
    <div className={`pm-pay ${TONE[pay.status]}`}>
      <span className={`pp-pill ${TONE[pay.status]}`}>
        {pay.status === 'paid' && <Icon name="check" />}
        {t(`paie.slip.pay.status.${pay.status}`)}
      </span>
      <ul>
        {pay.periods.map((p) => (
          <li key={p.from} className={`${p.status}${p.answer === 'not_received' ? ' bad' : ''}`}>
            {line(p)}
          </li>
        ))}
        {pay.acomptes > 0 && <li className="acompte">{t('paie.slip.pay.acomptes', { v: da(pay.acomptes) })}</li>}
      </ul>
    </div>
  );
}

function SlipView({ d, mine = false, onClose, onCaisse, inSheet = false, loading = false }: { d: Slip; mine?: boolean; onClose?: () => void; onCaisse?: () => void; inSheet?: boolean; loading?: boolean }) {
  const { t, i18n } = useTranslation();
  const [orders, setOrders] = useState(false);
  const groups = useMemo(() => groupsOf(d.rows, d.person.id, t, mine), [d, t, mine]);
  const total = d.rows.reduce((s, r) => s + r.amount, 0);
  const month = monthLabel(d.month, i18n.language);
  const who = d.person.lead ? t('paie.month.chefOf', { team: d.person.team ?? '', count: d.person.agents }) : (d.person.team ?? t('paie.month.noTeam'));
  const sub = (mine ? [who, d.running ? t('paie.slip.running') : null] : [who, month, d.running ? t('paie.slip.running') : null]).filter(Boolean).join(' · ');
  const list = d.rows.filter((r) => r.kind === 'order' || r.kind === 'correction');
  const title = mine ? t('paie.slip.mine.title', { month }) : t('paie.slip.title', { name: d.person.name });
  return (
    <section className={`pm-slip${inSheet ? ' in-sheet' : ''}${loading ? ' is-loading' : ''}`} aria-label={title} aria-busy={loading || undefined}>
      <div className="pm-slip-head">
        <div>
          {mine ? <h3>{month}</h3> : !inSheet && <h3>{title}</h3>}
          <p>{sub}</p>
        </div>
        {onClose && (
          <button type="button" className="pm-x" aria-label={t('paie.slip.close')} onClick={onClose}>
            <Icon name="x" />
          </button>
        )}
      </div>
      <PayState pay={d.pay} />
      {!groups.length ? (
        <p className="pp-empty">{t('paie.slip.empty')}</p>
      ) : (
        groups.map((g) => (
          <div key={g.key} className="pm-slip-g">
            <h4>
              <b>{g.title}</b>
              {g.plans && <span>{g.plans}</span>}
            </h4>
            {g.lines.map((l, i) => (
              <div key={i} className={`pm-line${l.tone ? ` ${l.tone}` : ''}`}>
                <span>{l.label}</span>
                <span className="ltr">{money(l.amount, l.tone)}</span>
              </div>
            ))}
            <div className="pm-line sub">
              <span>{g.orders !== null ? `${g.title} · ${t(g.adsets ? 'paie.mk.slip.count' : 'paie.slip.orders', { count: g.orders })}` : g.title}</span>
              <span className="ltr">{money(g.total)}</span>
            </div>
          </div>
        ))
      )}
      <div className="pm-grand">
        <span>{t('paie.slip.total')}</span>
        <b className="ltr">{money(total)}</b>
      </div>
      <div className="pm-slip-acts">
        <button type="button" className="btn primary" onClick={() => window.print()}>
          <Icon name="printer" /> {t('paie.slip.print')}
        </button>
        {list.length > 0 && (
          <button type="button" className="btn" aria-expanded={orders} onClick={() => setOrders((x) => !x)}>
            <Icon name="list" /> {orders ? t('paie.slip.ordersHide') : t('paie.slip.ordersShow', { count: list.length })}
          </button>
        )}
        {onCaisse && (
          <button type="button" className="pp-link pm-caisse" onClick={onCaisse}>
            {t('paie.slip.caisse')}
          </button>
        )}
      </div>
      {orders && (
        <ul className="pp-rows pm-slip-orders">
          {list.map((r, i) => {
            const step = r.kind === 'order' ? stepText(t, r.stepFrom, r.stepTo) : null;
            const who = whoOf(r, d.person.id);
            return (
              <li key={`${r.kind}-${r.task}-${keyOf(r)}-${i}`} className={r.kind === 'correction' ? 'pp-back' : undefined}>
                <div className="pp-grow">
                  <b>
                    {r.product || r.ref} <span className="pp-muted ltr pp-ref">{r.ref}</span>
                  </b>
                  <small>
                    {r.kind === 'correction' ? (
                      <>
                        <em className="pp-down">{t('paie.orders.backTag')}</em> · {t(r.moved ? 'paie.orders.backMoved' : 'paie.orders.back', { d: when(r.at), was: when(r.was ?? r.at) })}
                      </>
                    ) : (
                      <>
                        <span className="ltr">
                          {da(r.price)}
                          {r.qty > 1 ? ` ×${r.qty}` : ''}
                        </span>{' '}
                        · {r.moved ? t('paie.orders.gotMoved', { d: when(r.at), was: when(r.was ?? r.at) }) : t(`paie.orders.event.${r.event}`, { d: when(r.at) })} · {taskTitle(t, r.task, mine)}
                      </>
                    )}
                    {who.key && who.key !== 'self' ? ` · ${t('paie.orders.team', { name: who.key === 'unknown' ? t('paie.team.unknown') : (who.name ?? '') })}` : ''}
                    {r.store ? ` · ${r.store}` : ''}
                  </small>
                </div>
                {step && <span className="pp-step">{step}</span>}
                <span className="pp-amtc">
                  {r.amount < 0 ? <b className="ltr pp-amt minus">−{da(-r.amount)}</b> : <b className="ltr pp-amt">+{da(r.amount)}</b>}
                  {r.upsell > 0 && <small className="ltr pm-up-in">{t('paie.slip.upIn', { v: da(r.upsell), count: r.extra })}</small>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
