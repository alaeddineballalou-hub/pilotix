// An agency's jobs (shared/agency-jobs.ts, the owner, 9 Dec 2026): Équipe › Rôles (its administrator turns each job on
// or off), the « Poste » field of a person's form, and the pyramid on Équipe › Personnes (who is whose boss). The server
// decides what each job may do (agencyjobs.ts): these screens only show it. A marketing agency (a marketer's space, the
// owner's choice 1 of 17 Dec 2026) has the same screens with its own jobs (JOBS_OF.marketer).
import { AGENCY_JOB_LEVEL, AGENCY_JOB_LEVELS, type AgencyJob, fitsUnder, JOB_ALSO, JOBS_OF, type PartnerKind, type Profile, type Role, rolesOfJobIn, UNDER_OF } from '@pilotix/shared';
import { useState } from 'react';

/** On a narrow screen the chart is wider than the page: start with the Directeur in the middle. */
function centerTop(el: HTMLDivElement | null) {
  if (!el || el.dataset.centered) return;
  el.dataset.centered = '1';
  requestAnimationFrame(() => {
    const top = el.querySelector<HTMLElement>('.agx-org-card');
    if (!top) return;
    const a = el.getBoundingClientRect();
    const b = top.getBoundingClientRect();
    el.scrollLeft += b.left + b.width / 2 - (a.left + a.width / 2);
  });
}
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { Card, Empty, ErrorBox, Field, Loading } from '../../ui/kit';
import { usePartnerKind, useTp } from './parts';
import './jobs.css';

/** The agency's jobs: off, « Bientôt », each active person's job (a confirmation or a marketing agency). */
export function useJobs() {
  const kind = usePartnerKind();
  const { session } = useSession();
  const partner = session?.shop?.kind === kind;
  return useRpc('agency.jobs.get', {}, { enabled: partner, staleTime: 30_000 });
}

/** A job's name, in the agency's words. */
export function useJobName() {
  const tp = useTp();
  return (j: AgencyJob) => tp(`jobs.names.${j}`);
}

/** Équipe › Rôles: each job on or off, by level, with how many people hold it. Its administrator only changes them. */
export function JobsPage() {
  const tp = useTp();
  const kind = usePartnerKind();
  const { session } = useSession();
  const q = useJobs();
  const turn = useAction('agency.jobs.turn', { success: tp('jobs.on') });
  const admin = !!session?.isAdmin;
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data!;
  return (
    <Card title={tp('jobs.title')} help={tp('jobs.help')} className="agx-jobs">
      {AGENCY_JOB_LEVELS.map((lv, n) => (
        <section key={lv} className="agx-jobs-level">
          <h3>
            <span className="agx-jobs-n">{n + 1}</span> {tp(`jobs.levels.${lv}`)}
          </h3>
          <ul>
            {JOBS_OF[kind].filter((j) => AGENCY_JOB_LEVEL[j] === lv).map((j) => {
              const soon = d.soon.includes(j);
              const on = !soon && !d.off.includes(j);
              const n = d.count[j] ?? 0;
              return (
                <li key={j} className={`agx-job${on ? ' is-on' : ''}${soon ? ' is-soon' : ''}`}>
                  <div className="agx-job-main">
                    <b>{tp(`jobs.names.${j}`)}</b>
                    <small>{tp(`jobs.base.${j}`)}</small>
                  </div>
                  {soon ? (
                    <span className="chip agx-job-soon">{tp('jobs.soon')}</span>
                  ) : (
                    <span className="muted small">{tp('jobs.people', { count: n })}</span>
                  )}
                  <span className="agx-job-switch">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={tp(`jobs.names.${j}`)}
                      checked={on}
                      disabled={!admin || soon || turn.isPending}
                      onChange={(e) => turn.mutate({ job: j, on: e.target.checked })}
                    />
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </Card>
  );
}

/** The value of the « Poste » field: a job, or the agency's administrator (all rights, no job). */
export type JobPick = AgencyJob | 'admin';

/** The roles a pick gives (the server sets the same from the job). */
export const rolesOfPick = (p: JobPick, kind: PartnerKind = 'agency'): Role[] => (p === 'admin' ? ['admin'] : rolesOfJobIn(kind, p));

/** The « Poste » field: the jobs turned on, by level (and the one the person has, even turned off since). */
export function JobField({
  value,
  onChange,
  canAdmin,
  had,
  allowed,
}: {
  value: JobPick | null;
  onChange: (v: JobPick) => void;
  canAdmin: boolean;
  had: JobPick | null;
  /** the jobs that fit under the chef (choice 5): only these are offered; undefined: every job */
  allowed?: readonly AgencyJob[];
}) {
  const tp = useTp();
  const kind = usePartnerKind();
  const q = useJobs();
  const d = q.data;
  // one Directeur per agency: taken once someone else holds it
  const taken = (j: AgencyJob) => j === 'directeur' && had !== 'directeur' && (d?.count.directeur ?? 0) > 0;
  const open = (j: AgencyJob) => !!d && !d.soon.includes(j) && (!d.off.includes(j) || had === j) && !taken(j);
  const shown = (j: AgencyJob) => !allowed || allowed.includes(j) || had === j;
  return (
    <Field label={tp('jobs.field')} hint={tp('jobs.fieldHint')}>
      <select value={value ?? ''} required onChange={(e) => onChange(e.target.value as JobPick)}>
        <option value="" disabled>
          …
        </option>
        {canAdmin && !allowed && <option value="admin">{tp('jobs.admin')}</option>}
        {AGENCY_JOB_LEVELS.filter((lv) => JOBS_OF[kind].some((j) => AGENCY_JOB_LEVEL[j] === lv && shown(j))).map((lv) => (
          <optgroup key={lv} label={tp(`jobs.levels.${lv}`)}>
            {JOBS_OF[kind].filter((j) => AGENCY_JOB_LEVEL[j] === lv && shown(j)).map((j) => (
              <option key={j} value={j} disabled={!open(j)}>
                {tp(`jobs.names.${j}`)}
                {d?.soon.includes(j) ? ` · ${tp('jobs.soon')}` : ''}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </Field>
  );
}

/**
 * « Fait aussi » (the owner, 10 Dec 2026: « any one with two roles agent de confirmation and agent de suivi will need to
 * enter both plan »): an agent of confirmation who does the suivi too, or the other way round. Its role is added to his
 * (the server keeps it: agencyjobs.ts › rolesForJob) and his pay asks for both plans.
 */
export function JobAlso({ job, roles, onChange }: { job: JobPick | null; roles: Role[]; onChange: (roles: Role[]) => void }) {
  const tp = useTp();
  const also = job && job !== 'admin' ? JOB_ALSO[job] : undefined;
  if (!also) return null;
  const on = roles.includes(also);
  return (
    <label className="agx-also">
      <input type="checkbox" checked={on} onChange={() => onChange(on ? roles.filter((r) => r !== also) : [...roles, also])} />
      <span>
        <b>{tp(`jobs.also.${also}`)}</b>
        <small>{tp('jobs.alsoHint')}</small>
      </span>
    </label>
  );
}

/** A job that sits right under the Directeur (a Client manager). */
const fitsUnderDir = (j: AgencyJob | null, kind: PartnerKind) => !!j && fitsUnder(j, 'directeur', kind);

/** The jobs that may sit right under a chef with this job (null: at the top), in this kind of agency. */
export const jobsUnder = (boss: AgencyJob | null, kind: PartnerKind = 'agency'): readonly AgencyJob[] => UNDER_OF[kind][boss ?? 'top'];

/**
 * « Son chef » (choice 5): only the people whose job sits right above his job, each named by their job; a Directeur has
 * nobody above him. `fixed`: added from a chef's card, his chef is that chef.
 */
export function BossField({ userId, job, value, onChange, fixed }: { userId: number | null; job: AgencyJob | null; value: number | null; onChange: (v: number | null) => void; fixed?: { name: string; job: AgencyJob } | null }) {
  const tp = useTp();
  const kind = usePartnerKind();
  const jobName = useJobName();
  const jobs = useJobs();
  const tree = useRpc('teams.of', { id: userId }, { staleTime: 30_000 });
  if (fixed)
    return (
      <Field label={tp('jobs.boss')}>
        <span className="chip agx-boss-chip">
          {fixed.name} · {jobName(fixed.job)}
        </span>
      </Field>
    );
  if (!tree.data || !jobs.data || !job) return null;
  const under = new Set(tree.data.under);
  const jobOf = (id: number) => (jobs.data!.people[String(id)] ?? null) as AgencyJob | null;
  const bosses = tree.data.all.filter((p) => p.id !== userId && !under.has(p.id) && p.mine && (() => { const bj = jobOf(p.id); return !!bj && fitsUnder(job, bj, kind); })());
  const top = fitsUnder(job, null, kind);
  const wrong = value !== null && !bosses.some((b) => b.id === value);
  return (
    <Field label={tp('jobs.boss')} hint={top ? tp('jobs.bossTop') : bosses.length ? (wrong ? <span className="form-err">{tp('jobs.bossWrong')}</span> : undefined) : tp('jobs.bossNone')}>
      <select value={wrong ? '' : (value ?? '')} required={!top && bosses.length > 0} disabled={top} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
        <option value="">{top ? tp('jobs.noBoss') : '…'}</option>
        {bosses.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name} · {jobName(jobOf(b.id)!)}
          </option>
        ))}
      </select>
    </Field>
  );
}

type Node = { id: number; name: string; boss: number | null };

/**
 * Équipe › Personnes: the pyramid, from the agency's boss tree (teams.of) and each person's job. A Client manager's
 * team is closed until opened (the owner's « open full diagram, then only client manager 2 and 3 »).
 */
export function Pyramid({
  users,
  sellerName,
  onEdit,
  onAdd,
}: {
  users: Profile[];
  sellerName: (id: number) => string;
  onEdit: (u: Profile) => void;
  /** « + Ajouter sous lui » (choice 5): a new person under this chef (null: at the top); undefined: cannot add */
  onAdd?: (under: { id: number; name: string; job: AgencyJob } | null) => void;
}) {
  const tp = useTp();
  const kind = usePartnerKind();
  const jobName = useJobName();
  const jobs = useJobs();
  const { session } = useSession();
  const meDir = useAction('agency.jobs.meDirecteur', { success: (r) => (r.on ? tp('jobs.meTopDone') : tp('jobs.meLeaveDone')) });
  const tree = useRpc('teams.of', { id: null }, { staleTime: 30_000 });
  const [opened, setOpened] = useState<Set<number>>(new Set());
  if (!jobs.data || !tree.data) return null;
  const byId = new Map(users.filter((u) => u.active && !u.archived).map((u) => [u.id, u] as const));
  const nodes: Node[] = tree.data.all.filter((p) => byId.has(p.id)).map((p) => ({ id: p.id, name: p.name, boss: p.boss !== null && byId.has(p.boss) ? p.boss : null }));
  const kids = (id: number | null) => nodes.filter((n) => n.boss === id).sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name, 'fr'));
  const jobOf = (id: number) => (jobs.data!.people[String(id)] ?? null) as AgencyJob | null;
  const rank = (id: number) => {
    const j = jobOf(id);
    return j ? JOBS_OF[kind].indexOf(j) : 99;
  };
  // the first Client manager stays open, the others closed until opened
  const managers = nodes.filter((n) => jobOf(n.id) === 'client_manager').map((n) => n.id);
  const isOpen = (id: number) => (jobOf(id) !== 'client_manager' ? true : opened.has(id) || (!opened.size && id === managers[0]));
  const flip = (id: number) =>
    setOpened((cur) => {
      const next = new Set(cur.size ? cur : managers.slice(0, 1));
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // the agency's administrator named the Directeur (agency.jobs.meDirecteur, the owner, 10 Dec 2026): he has no place in
  // the boss tree (he leads everyone already); drawn at the top, over the jobs that sit right under the Directeur
  const adminDir = users.find((u) => u.active && !u.archived && u.roles.includes('admin') && jobs.data!.people[String(u.id)] === 'directeur') ?? null;
  const top = kids(null);
  const underDir = adminDir ? top.filter((n) => fitsUnderDir(jobOf(n.id), kind)) : [];
  const isMe = (id: number) => !!session?.isAdmin && session.profile.id === id;

  const draw = (n: Node): JSX.Element => {
    const u = byId.get(n.id) ?? (adminDir && n.id === adminDir.id ? adminDir : null)!;
    const j = jobOf(n.id);
    const self = !!adminDir && n.id === adminDir.id;
    const under = self ? underDir : kids(n.id);
    const open = isOpen(n.id);
    const client = j === 'client_manager' && u.agencySellers?.length === 1 ? sellerName(u.agencySellers[0].store) : null;
    return (
      <li key={n.id}>
        <div className="agx-org-box">
          <button type="button" className={`agx-org-card lv-${j ? AGENCY_JOB_LEVEL[j] : 'agents'}${j === 'client_manager' ? ' is-client' : ''}`} onClick={() => onEdit(u)}>
            <b>{j ? jobName(j) : '—'}</b>
            <span>{n.name}</span>
            {client && <em>{client}</em>}
          </button>
          <div className="agx-org-acts">
            {self && isMe(n.id) && (
              <button type="button" className="agx-org-toggle" disabled={meDir.isPending} onClick={() => meDir.mutate({ on: false })}>
                {tp('jobs.meLeave')}
              </button>
            )}
            {onAdd && !self && j && jobsUnder(j, kind).length > 0 && (
              <button type="button" className="agx-org-add" onClick={() => onAdd({ id: n.id, name: n.name, job: j })} aria-label={`${tp('jobs.addUnder')} · ${n.name}`}>
                + {tp('jobs.addUnder')}
              </button>
            )}
            {under.length > 0 && j === 'client_manager' && (
              <button type="button" className="agx-org-toggle" aria-expanded={open} onClick={() => flip(n.id)}>
                {open ? tp('jobs.close') : `${tp('jobs.open')} (${under.length})`}
              </button>
            )}
          </div>
        </div>
        {under.length > 0 && open && <ul>{under.map((c) => draw(c))}</ul>}
      </li>
    );
  };

  // the pyramid from the top down: the Directeur first, then each level below; people without a chef yet, apart
  const roots = adminDir ? [{ id: adminDir.id, name: adminDir.name, boss: null }] : top.filter((n) => jobOf(n.id) === 'directeur');
  const loose = top.filter((n) => jobOf(n.id) !== 'directeur' && !underDir.includes(n));
  const hasDirecteur = (jobs.data.count.directeur ?? 0) > 0;
  return (
    <Card
      title={tp('jobs.pyramid')}
      help={tp('jobs.pyramidHelp')}
      className="agx-pyr"
      actions={
        !hasDirecteur && (onAdd || session?.isAdmin) ? (
          <span className="agx-pyr-acts">
            {session?.isAdmin && (
              <button type="button" className="btn small primary" disabled={meDir.isPending} onClick={() => meDir.mutate({ on: true })}>
                {tp('jobs.meTop')}
              </button>
            )}
            {onAdd && (
              <button type="button" className="btn small" onClick={() => onAdd(null)}>
                + {tp('jobs.addTop')}
              </button>
            )}
          </span>
        ) : undefined
      }
    >
      {roots.length ? (
        <div className="agx-org-scroll" ref={centerTop}>
          <ul className="agx-org">{roots.map((n) => draw(n))}</ul>
        </div>
      ) : (
        <Empty>{tp('jobs.nobody')}</Empty>
      )}
      {loose.length > 0 && (
        <div className="agx-org-loose">
          <p className="muted small">{tp('jobs.loose')}</p>
          <div className="agx-org-loose-list">
            {loose.map((n) => {
              const j = jobOf(n.id);
              return (
                <button key={n.id} type="button" className="agx-org-card" onClick={() => onEdit(byId.get(n.id)!)}>
                  <b>{j ? jobName(j) : '—'}</b>
                  <span>{n.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
}
