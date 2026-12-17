// Paie et tarifs › Modèles of a marketing agency (a marketer's own space; the owner, 17 Dec 2026: choice 5 « you choose
// per person », choice 2 « month total, the loss is carried »). Its plans sit by job, as its pyramid (Directeur, Client
// manager, Superviseur, Agent sponsor), each any mix of four pieces: the monthly salary, an amount per ad set judged
// « réussi », a % of the net profit (a loss carried to the next months) and a bonus once a month after N réussis. A
// plan is given to each person in Personnes (or in his card, Équipe › Personnes); a Superviseur has two (his team's ad
// sets, and his own as Agent sponsor). Its example counts a month with the plan (shared marketingPlanMonth).
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { agentPlanTask, DEFAULT_MANAGEMENT_PLAN, type ManagementPlanConfig, MARKETING_PAY_TASKS, marketingPlanMonth, type PayTask, PLAN_LIMITS } from '@pilotix/shared';
import { rpc } from '../../lib/backend';
import { da } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { ErrorBox, Loading } from '../../ui/kit';
import { PlanApply, type PlanApplyChoice } from '../admin/PlanApply';
import './mkplans.css';

type Plan = { id: number; kind: 'billing' | 'agent'; name: string; configuration: ManagementPlanConfig; active: boolean };
type Piece = 'salary' | 'wins' | 'profit' | 'bonus';
const PIECES: readonly Piece[] = ['salary', 'wins', 'profit', 'bonus'];
/** The jobs from the top of the pyramid down (as Équipe › Rôles). */
const JOBS: readonly PayTask[] = ['directeur', 'client_manager', 'superviseur', 'sponsor'];
const nn = (v: string) => Math.max(0, Math.round(Number(v) || 0));

/** A marketing plan as saved: it pays no order (method « none », no upsell, no order bonus). */
function planOf(task: PayTask, c: Partial<ManagementPlanConfig>): ManagementPlanConfig {
  return {
    ...structuredClone(DEFAULT_MANAGEMENT_PLAN),
    agentTask: task,
    method: 'none',
    trigger: 'delivered',
    rate: 0,
    monthly: Math.round(c.monthly ?? 0),
    perSuccess: Math.round(c.perSuccess ?? 0),
    profitRate: Math.round(c.profitRate ?? 0),
    successBonus: c.successBonus ? { after: Math.max(1, Math.round(c.successBonus.after)), amount: Math.round(c.successBonus.amount) } : null,
    bonus: { enabled: false, threshold: 100, amount: 0 },
    upsell: { enabled: false, method: 'double', rate: 0, trigger: 'delivered', ruleVersion: 2 },
  };
}
const piecesOn = (c: ManagementPlanConfig): Set<Piece> =>
  new Set<Piece>([...(c.monthly > 0 ? (['salary'] as const) : []), ...((c.perSuccess ?? 0) > 0 ? (['wins'] as const) : []), ...((c.profitRate ?? 0) > 0 ? (['profit'] as const) : []), ...(c.successBonus ? (['bonus'] as const) : [])]);

/** The plan in a few words (its card): « 30 000 DA / mois · 10 000 DA / réussi · 10 % · bonus ». */
export function MarketingPlanChips({ c }: { c: ManagementPlanConfig }) {
  const { t } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`paie.mk.chip.${k}`, o);
  const chips = [
    c.monthly > 0 ? L('salary', { v: da(c.monthly) }) : null,
    (c.perSuccess ?? 0) > 0 ? L('wins', { v: da(c.perSuccess ?? 0) }) : null,
    (c.profitRate ?? 0) > 0 ? L(agentPlanTask(c) === 'directeur' ? 'profitAgency' : 'profit', { p: c.profitRate }) : null,
    c.successBonus ? L('bonus', { v: da(c.successBonus.amount), n: c.successBonus.after }) : null,
  ].filter(Boolean) as string[];
  return <span className="mkp-chips">{chips.length ? chips.map((x) => <span key={x} className="mkp-chip">{x}</span>) : <span className="mkp-chip none">{L('empty')}</span>}</span>;
}

export function MarketingPlans() {
  const { t } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`paie.mk.${k}`, o);
  const q = useRpc('management.plans', {});
  // Pilotix makes one plan for each open job that has none (its Superviseur's two), then the list shows it
  const made = useRef(false);
  const refetch = q.refetch;
  const listed = q.isSuccess && !q.isFetching;
  useEffect(() => {
    if (!listed || made.current) return;
    made.current = true;
    rpc('management.rolePlans', {})
      .then((r) => r.made && void refetch())
      .catch(() => 0);
  }, [listed, refetch]);
  const save = useAction('management.planSave', { success: (r) => ('people' in r && typeof r.people === 'number' && r.people > 0 ? t('paie.apply.saved', { count: r.people }) : L('saved')) });
  const clone = useAction('management.planClone', { success: L('cloned') });
  const remove = useAction('management.planDelete', { success: (r) => (r.archived ? L('archived') : L('deleted')) });
  const [editing, setEditing] = useState<{ id: number | null; name: string; task: PayTask; c: ManagementPlanConfig; on: Set<Piece> } | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);
  const [ex, setEx] = useState({ wins: 3, profit: 200000 });
  const editor = useRef<HTMLElement | null>(null);
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const plans = (q.data.plans as Plan[]).filter((p) => p.kind === 'agent' && p.active && (MARKETING_PAY_TASKS as readonly string[]).includes(agentPlanTask(p.configuration)));
  const held = new Set(q.data.heldPlanIds ?? []);
  const inUse = new Set(q.data.blockedPlanIds ?? []);
  const open = (e: NonNullable<typeof editing>) => {
    setEditing(e);
    setApplyOpen(false);
    requestAnimationFrame(() => editor.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const pick = (p: Plan) => open({ id: p.id, name: p.name, task: agentPlanTask(p.configuration), c: planOf(agentPlanTask(p.configuration), p.configuration), on: piecesOn(p.configuration) });
  const fresh = (task: PayTask) => open({ id: null, name: L(`newName.${task}`), task, c: planOf(task, {}), on: new Set(task === 'directeur' ? ['salary', 'profit'] : ['salary', 'wins']) });
  const patch = (c: Partial<ManagementPlanConfig>) => setEditing((e) => (e ? { ...e, c: planOf(e.task, { ...e.c, ...c }) } : e));
  const turn = (k: Piece, on: boolean) =>
    setEditing((e) => {
      if (!e) return e;
      const s = new Set(e.on);
      if (on) s.add(k);
      else s.delete(k);
      // a piece turned off counts 0; turned on, the bonus starts at « 2 réussis »
      const off: Partial<ManagementPlanConfig> = k === 'salary' ? { monthly: 0 } : k === 'wins' ? { perSuccess: 0 } : k === 'profit' ? { profitRate: 0 } : { successBonus: null };
      const c = on ? (k === 'bonus' ? { successBonus: e.c.successBonus ?? { after: 2, amount: 0 } } : {}) : off;
      return { ...e, on: s, c: planOf(e.task, { ...e.c, ...c }) };
    });
  const ready = editing ? editing.name.trim().length > 0 && !(editing.on.has('bonus') && !(editing.c.successBonus?.amount ?? 0)) && !(editing.on.has('profit') && !(editing.c.profitRate ?? 0)) : false;
  const doSave = (apply?: PlanApplyChoice) => {
    if (!editing || !ready) return;
    save.mutate({ ...(editing.id ? { id: editing.id } : {}), kind: 'agent', name: editing.name.trim(), configuration: editing.c, ...(apply ? { apply } : {}) }, { onSuccess: (r) => (setApplyOpen(false), setEditing((e) => (e ? { ...e, id: r.id } : e)), void q.refetch()) });
  };
  const month = editing ? marketingPlanMonth(editing.c, ex) : null;
  return (
    <div className="mkp">
      <section className="mkp-jobs" aria-label={L('title')}>
        {JOBS.map((task) => {
          const list = plans.filter((p) => agentPlanTask(p.configuration) === task);
          return (
            <div key={task} className={`card mkp-job mkp-job-${task}`}>
              <div className="mkp-job-head">
                <b>{L(`job.${task}`)}</b>
                <small>{L(`counts.${task}`)}</small>
              </div>
              <div className="mkp-cards">
                {list.map((p) => (
                  <button key={p.id} type="button" className={`mkp-card${editing?.id === p.id ? ' on' : ''}`} onClick={() => pick(p)}>
                    <span className="mkp-card-top">
                      <b>{p.name}</b>
                      <span className={`ppm-pill${held.has(p.id) ? '' : ' clear'}`}>{held.has(p.id) ? L('given') : L('free')}</span>
                    </span>
                    <MarketingPlanChips c={p.configuration} />
                  </button>
                ))}
                <button type="button" className="mkp-add" onClick={() => fresh(task)}>
                  + {L('add')}
                </button>
              </div>
            </div>
          );
        })}
      </section>
      <p className="mkp-rule">{L('rule')}</p>
      {editing && (
        <section ref={editor} className="card mkp-edit" aria-label={L('editTitle')}>
          <div className="mkp-edit-head">
            <div>
              <h3>{editing.id ? L('editTitle') : L('newTitle')}</h3>
              <p className="muted">{L(`what.${editing.task}`)}</p>
            </div>
            {editing.id && held.has(editing.id) && <span className="ppm-pill">{L('given')}</span>}
          </div>
          <div className="mkp-edit-grid">
            <div className="mkp-fields">
              <label className="field">
                <span className="lab">{L('name')}</span>
                <input maxLength={PLAN_LIMITS.nameMax} value={editing.name} onChange={(e) => setEditing((x) => (x ? { ...x, name: e.target.value } : x))} />
              </label>
              <div className="mkp-pieces" role="group" aria-label={L('pieces')}>
                {PIECES.map((k) => {
                  const on = editing.on.has(k);
                  return (
                    <div key={k} className={`mkp-piece${on ? ' on' : ''}`}>
                      <label className="mkp-piece-head">
                        <input type="checkbox" checked={on} onChange={(e) => turn(k, e.target.checked)} />
                        <span>
                          <b>{L(`piece.${k}`)}</b>
                          <small>{k === 'profit' && editing.task === 'directeur' ? L('pieceHint.profitAgency') : L(`pieceHint.${k}`)}</small>
                        </span>
                      </label>
                      {on && k === 'salary' && (
                        <label className="field mkp-in">
                          <span className="lab">{L('in.salary')}</span>
                          <input type="number" inputMode="numeric" min={0} max={PLAN_LIMITS.amountMax} value={editing.c.monthly || ''} placeholder="0" onChange={(e) => patch({ monthly: nn(e.target.value) })} />
                        </label>
                      )}
                      {on && k === 'wins' && (
                        <label className="field mkp-in">
                          <span className="lab">{L('in.wins')}</span>
                          <input type="number" inputMode="numeric" min={0} max={PLAN_LIMITS.amountMax} value={editing.c.perSuccess || ''} placeholder="0" onChange={(e) => patch({ perSuccess: nn(e.target.value) })} />
                        </label>
                      )}
                      {on && k === 'profit' && (
                        <label className="field mkp-in">
                          <span className="lab">{editing.task === 'directeur' ? L('in.profitAgency') : L('in.profit')}</span>
                          <input type="number" inputMode="numeric" min={1} max={PLAN_LIMITS.percentMax} value={editing.c.profitRate || ''} placeholder="10" onChange={(e) => patch({ profitRate: Math.min(100, nn(e.target.value)) })} />
                        </label>
                      )}
                      {on && k === 'bonus' && (
                        <div className="mkp-in two">
                          <label className="field">
                            <span className="lab">{L('in.bonusAfter')}</span>
                            <input type="number" inputMode="numeric" min={1} max={PLAN_LIMITS.bonusThresholdMax} value={editing.c.successBonus?.after ?? 2} onChange={(e) => patch({ successBonus: { after: Math.max(1, nn(e.target.value)), amount: editing.c.successBonus?.amount ?? 0 } })} />
                          </label>
                          <label className="field">
                            <span className="lab">{L('in.bonusAmount')}</span>
                            <input type="number" inputMode="numeric" min={0} max={PLAN_LIMITS.amountMax} value={editing.c.successBonus?.amount || ''} placeholder="0" onChange={(e) => patch({ successBonus: { after: editing.c.successBonus?.after ?? 2, amount: nn(e.target.value) } })} />
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            {month && (
              <aside className="mkp-example" aria-label={L('ex.title')}>
                <b className="mkp-ex-title">{L('ex.title')}</b>
                <div className="mkp-ex-in">
                  <label className="field">
                    <span className="lab">{L('ex.wins')}</span>
                    <input type="number" inputMode="numeric" min={0} max={999} value={ex.wins} onChange={(e) => setEx((x) => ({ ...x, wins: Math.min(999, nn(e.target.value)) }))} />
                  </label>
                  <label className="field">
                    <span className="lab">{editing.task === 'directeur' ? L('ex.profitAgency') : L('ex.profit')}</span>
                    <input type="number" inputMode="numeric" value={ex.profit} onChange={(e) => setEx((x) => ({ ...x, profit: Math.round(Number(e.target.value) || 0) }))} />
                  </label>
                </div>
                <ul className="mkp-ex-lines">
                  <li>
                    <span>{L('piece.salary')}</span>
                    <span className="num">{da(month.salary)}</span>
                  </li>
                  <li>
                    <span>{L('ex.winsLine', { n: ex.wins, v: da(editing.c.perSuccess ?? 0) })}</span>
                    <span className="num">{da(month.wins)}</span>
                  </li>
                  <li>
                    <span>{L('piece.bonus')}</span>
                    <span className="num">{da(month.bonus)}</span>
                  </li>
                  <li>
                    <span>{L('ex.shareLine', { p: editing.c.profitRate ?? 0 })}</span>
                    <span className="num">{da(month.share)}</span>
                  </li>
                  <li className="mkp-ex-total">
                    <span>{L('ex.total')}</span>
                    <span className="num">{da(month.total)}</span>
                  </li>
                </ul>
                <small className="muted">{L('ex.loss')}</small>
              </aside>
            )}
          </div>
          {editing.id && held.has(editing.id) && <p className="agx-note">{t('paie.apply.held')}</p>}
          {!ready && <p className="form-err">{L('incomplete')}</p>}
          <div className="row mkp-actions">
            <button type="button" className="btn primary" disabled={!ready || save.isPending} onClick={() => (editing.id && held.has(editing.id) ? setApplyOpen(true) : doSave())}>
              {L('save')}
            </button>
            {editing.id && (
              <button type="button" className="btn" disabled={clone.isPending} onClick={() => clone.mutate({ id: editing.id! }, { onSuccess: () => (setEditing(null), void q.refetch()) })}>
                {L('clone')}
              </button>
            )}
            {editing.id && !inUse.has(editing.id) && (
              <button type="button" className="btn mkp-del" disabled={remove.isPending} onClick={() => confirm(L('deleteAsk')) && remove.mutate({ id: editing.id! }, { onSuccess: () => (setEditing(null), void q.refetch()) })}>
                {L('delete')}
              </button>
            )}
            <button type="button" className="btn ghost" onClick={() => setEditing(null)}>
              {L('close')}
            </button>
          </div>
          {applyOpen && editing.id && <PlanApply id={editing.id} name={editing.name} configuration={editing.c} busy={save.isPending} onCancel={() => setApplyOpen(false)} onConfirm={(a) => doSave(a)} />}
        </section>
      )}
    </div>
  );
}
