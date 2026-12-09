// An agency's jobs (shared/agency-jobs.ts, the owner, 9 Dec 2026): Équipe › Rôles (its administrator turns each job on
// or off), the « Poste » field of a person's form, and the pyramid on Équipe › Personnes (who is whose boss). The server
// decides what each job may do (agencyjobs.ts): these screens only show it.
import { AGENCY_JOB_LEVEL, AGENCY_JOB_LEVELS, AGENCY_JOB_ROLE, AGENCY_JOBS, type AgencyJob, type Profile, type Role } from '@pilotix/shared';
import { useState } from 'react';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { Card, Empty, ErrorBox, Field, Loading } from '../../ui/kit';
import { usePartnerKind, useTp } from './parts';
import './jobs.css';

/** The agency's jobs: off, « Bientôt », each active person's job (a confirmation agency only). */
export function useJobs() {
  const kind = usePartnerKind();
  const { session } = useSession();
  const agency = kind === 'agency' && session?.shop?.kind === 'agency';
  return useRpc('agency.jobs.get', {}, { enabled: agency, staleTime: 30_000 });
}

/** A job's name, in the agency's words. */
export function useJobName() {
  const tp = useTp();
  return (j: AgencyJob) => tp(`jobs.names.${j}`);
}

/** Équipe › Rôles: each job on or off, by level, with how many people hold it. Its administrator only changes them. */
export function JobsPage() {
  const tp = useTp();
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
            {AGENCY_JOBS.filter((j) => AGENCY_JOB_LEVEL[j] === lv).map((j) => {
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

/** The role a pick gives (the server sets the same from the job). */
export const rolesOfPick = (p: JobPick): Role[] => (p === 'admin' ? ['admin'] : [AGENCY_JOB_ROLE[p]]);

/** The « Poste » field: the jobs turned on, by level (and the one the person has, even turned off since). */
export function JobField({ value, onChange, canAdmin, had }: { value: JobPick | null; onChange: (v: JobPick) => void; canAdmin: boolean; had: JobPick | null }) {
  const tp = useTp();
  const q = useJobs();
  const d = q.data;
  const open = (j: AgencyJob) => !!d && !d.soon.includes(j) && (!d.off.includes(j) || had === j);
  return (
    <Field label={tp('jobs.field')} hint={tp('jobs.fieldHint')}>
      <select value={value ?? ''} required onChange={(e) => onChange(e.target.value as JobPick)}>
        <option value="" disabled>
          …
        </option>
        {canAdmin && <option value="admin">{tp('jobs.admin')}</option>}
        {AGENCY_JOB_LEVELS.map((lv) => (
          <optgroup key={lv} label={tp(`jobs.levels.${lv}`)}>
            {AGENCY_JOBS.filter((j) => AGENCY_JOB_LEVEL[j] === lv).map((j) => (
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

type Node = { id: number; name: string; boss: number | null };

/**
 * Équipe › Personnes: the pyramid, from the agency's boss tree (teams.of) and each person's job. A Client manager's
 * team is closed until opened (the owner's « open full diagram, then only client manager 2 and 3 »).
 */
export function Pyramid({ users, sellerName, onEdit }: { users: Profile[]; sellerName: (id: number) => string; onEdit: (u: Profile) => void }) {
  const tp = useTp();
  const jobName = useJobName();
  const jobs = useJobs();
  const tree = useRpc('teams.of', { id: null }, { staleTime: 30_000 });
  const [opened, setOpened] = useState<Set<number>>(new Set());
  if (!jobs.data || !tree.data) return null;
  const byId = new Map(users.filter((u) => u.active && !u.archived).map((u) => [u.id, u] as const));
  const nodes: Node[] = tree.data.all.filter((p) => byId.has(p.id)).map((p) => ({ id: p.id, name: p.name, boss: p.boss !== null && byId.has(p.boss) ? p.boss : null }));
  if (!nodes.length) return null;
  const kids = (id: number | null) => nodes.filter((n) => n.boss === id).sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name, 'fr'));
  const jobOf = (id: number) => (jobs.data!.people[String(id)] ?? null) as AgencyJob | null;
  const rank = (id: number) => {
    const j = jobOf(id);
    return j ? AGENCY_JOBS.indexOf(j) : 99;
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

  const draw = (n: Node, depth: number): JSX.Element => {
    const u = byId.get(n.id)!;
    const j = jobOf(n.id);
    const under = kids(n.id);
    const open = isOpen(n.id);
    const lead = j === 'directeur' || j === 'client_manager' || j === 'superviseur';
    const client = j === 'client_manager' && u.agencySellers?.length === 1 ? sellerName(u.agencySellers[0].store) : null;
    return (
      <li key={n.id} className={`agx-pyr-node lv-${j ? AGENCY_JOB_LEVEL[j] : 'agents'}`}>
        <div className="agx-pyr-row">
          <button type="button" className={`agx-pyr-card${lead ? ' is-lead' : ''}${j === 'client_manager' ? ' is-client' : ''}`} onClick={() => onEdit(u)}>
            <b>{j ? jobName(j) : '—'}</b>
            <span>
              {n.name}
              {client && <em> · {client}</em>}
            </span>
          </button>
          {under.length > 0 && j === 'client_manager' && (
            <button type="button" className="btn small agx-pyr-toggle" aria-expanded={open} onClick={() => flip(n.id)}>
              {open ? tp('jobs.close') : `${tp('jobs.open')} (${under.length})`}
            </button>
          )}
        </div>
        {under.length > 0 && open && <ul>{under.map((c) => draw(c, depth + 1))}</ul>}
      </li>
    );
  };

  const top = kids(null);
  return (
    <Card title={tp('jobs.pyramid')} help={tp('jobs.pyramidHelp')} className="agx-pyr">
      {top.length ? <ul className="agx-pyr-tree">{top.map((n) => draw(n, 0))}</ul> : <Empty>{tp('jobs.nobody')}</Empty>}
    </Card>
  );
}
