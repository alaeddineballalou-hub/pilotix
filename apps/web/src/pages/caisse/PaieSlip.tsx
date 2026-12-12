// A person's payslip for one month (the owner, 12 Dec 2026, choice 3 « Fiche de paie »: « can we make this more details
// if we press on somone it givce us all details »): why he earns what he earns — each price step × its amount, each
// agent of his team, each upsell and take-back, his salary — then the month's total, the same as his line in the month
// table (core: modules/pay.ts › pay.slip, the same rows as pay.month). On a computer it stands beside the tables; on a
// tablet or a phone it opens in a sheet (PaieBoard). « Imprimer · PDF » prints it alone (paie.css › @media print).
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PayTask } from '@pilotix/shared';
import type { Out } from '../../lib/backend';
import { da, when } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { ErrorBox, Icon, Loading } from '../../ui/kit';
import { monthLabel } from '../agency/parts';

type Slip = Out<'pay.slip'>;
type T = ReturnType<typeof useTranslation>['t'];
type Row = Slip['rows'][number];
type Tone = 'up' | 'back';
type Line = { label: string; amount: number; tone?: Tone };
type Group = { key: string; title: string; plans: string; lines: Line[]; total: number; orders: number | null };

/** The jobs, in the order of the payslip (the owner's words: his confirmations, his team, the suivi…). */
const TASKS: PayTask[] = ['confirmation', 'superviseur', 'suivi', 'depot', 'sav', 'reclamation', 'client_manager', 'directeur'];
const n = (v: number) => v.toLocaleString('fr-FR').replace(/\s/g, ' ');
const keyOf = (r: Row) => `${r.store ?? ''}#${r.orderId ?? ''}`;

/** « 2 001 – 5 000 DA » for a plan by price steps; null for a fixed amount or a percentage. */
export function stepText(t: T, from: number | null | undefined, to: number | null | undefined): string | null {
  if (from === null || from === undefined) return null;
  if (from === 0 && to !== null && to !== undefined) return String(t('paie.plan.upTo', { v: da(to) }));
  if (to === null || to === undefined) return String(t('paie.plan.from', { v: da(from - 1) }));
  return String(t('paie.plan.between', { a: n(from), b: da(to) }));
}

/** The payslip's lines, job by job. */
function groupsOf(rows: Row[], self: string, t: T): Group[] {
  const out: Group[] = [];
  for (const task of TASKS) {
    const rs = rows.filter((r) => r.task === task && (r.kind === 'order' || r.kind === 'correction'));
    if (!rs.length) continue;
    const orders = rs.filter((r) => r.kind === 'order');
    const lines: Line[] = [];
    if (task === 'superviseur') {
      // his team, agent by agent (an order of his own: « Ses propres commandes »)
      const by = new Map<string, { n: number; base: number; up: number; pcs: number }>();
      for (const r of orders) {
        const k = r.agent && r.agent !== self ? r.agent : '';
        const e = by.get(k) ?? { n: 0, base: 0, up: 0, pcs: 0 };
        e.n++;
        e.base += r.base;
        e.up += r.upsell;
        if (r.upsell > 0) e.pcs += r.extra;
        by.set(k, e);
      }
      for (const [k, e] of [...by].sort((a, b) => b[1].base - a[1].base)) {
        lines.push({ label: String(k ? t('paie.slip.agent', { name: k, count: e.n }) : t('paie.slip.self', { count: e.n })), amount: e.base });
        if (e.up) lines.push({ label: String(k ? t('paie.slip.upsellOf', { name: k, count: e.pcs }) : t('paie.slip.upsell', { count: e.pcs })), amount: e.up, tone: 'up' });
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
      lines.push({ label: `${String(t('paie.slip.back', { ref: r.ref ?? '' }))}${r.agent && r.agent !== self ? ` · ${r.agent}` : ''}`, amount: r.amount, tone: 'back' });
    }
    out.push({
      key: task,
      title: String(t(`paie.slip.task.${task}`)),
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

export function PaySlip({ month, personId, onClose, onCaisse, inSheet = false }: { month: string; personId: number; onClose?: () => void; onCaisse?: () => void; inSheet?: boolean }) {
  const { t, i18n } = useTranslation();
  const q = useRpc('pay.slip', { month, personId });
  const [orders, setOrders] = useState(false);
  const d = q.data;
  const groups = useMemo(() => (d ? groupsOf(d.rows, d.person.name, t) : []), [d, t]);
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!d) return <Loading />;
  const total = d.rows.reduce((s, r) => s + r.amount, 0);
  const who = d.person.lead ? t('paie.month.chefOf', { team: d.person.team ?? '', count: d.person.agents }) : (d.person.team ?? t('paie.month.noTeam'));
  const sub = [who, monthLabel(d.month, i18n.language), d.running ? t('paie.slip.running') : null].filter(Boolean).join(' · ');
  const list = d.rows.filter((r) => r.kind === 'order' || r.kind === 'correction');
  return (
    <section className={`pm-slip${inSheet ? ' in-sheet' : ''}`} aria-label={t('paie.slip.title', { name: d.person.name })}>
      <div className="pm-slip-head">
        <div>
          {!inSheet && <h3>{t('paie.slip.title', { name: d.person.name })}</h3>}
          <p>{sub}</p>
        </div>
        {onClose && (
          <button type="button" className="pm-x" aria-label={t('paie.slip.close')} onClick={onClose}>
            <Icon name="x" />
          </button>
        )}
      </div>
      {!groups.length ? (
        <p className="pp-empty">{t('paie.slip.empty')}</p>
      ) : (
        groups.map((g) => (
          <div key={g.key} className="pm-slip-g">
            <h4>
              {g.title}
              {g.plans && <span>{g.plans}</span>}
            </h4>
            {g.lines.map((l, i) => (
              <div key={i} className={`pm-line${l.tone ? ` ${l.tone}` : ''}`}>
                <span>{l.label}</span>
                <span className="ltr">{money(l.amount, l.tone)}</span>
              </div>
            ))}
            <div className="pm-line sub">
              <span>{g.orders !== null ? `${g.title} · ${t('paie.slip.orders', { count: g.orders })}` : g.title}</span>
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
            return (
              <li key={`${r.kind}-${r.task}-${keyOf(r)}-${i}`} className={r.kind === 'correction' ? 'pp-back' : undefined}>
                <div className="pp-grow">
                  <b>
                    {r.product || r.ref} <span className="pp-muted ltr pp-ref">{r.ref}</span>
                  </b>
                  <small>
                    {r.kind === 'correction' ? (
                      <>
                        <em className="pp-down">{t('paie.orders.backTag')}</em> · {t('paie.orders.back', { d: when(r.at), was: when(r.was ?? r.at) })}
                      </>
                    ) : (
                      <>
                        <span className="ltr">
                          {da(r.price)}
                          {r.qty > 1 ? ` ×${r.qty}` : ''}
                        </span>{' '}
                        · {t(`paie.orders.event.${r.event}`, { d: when(r.at) })} · {t(`paie.slip.task.${r.task}`)}
                      </>
                    )}
                    {r.agent && r.agent !== d.person.name ? ` · ${t('paie.orders.team', { name: r.agent })}` : ''}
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
