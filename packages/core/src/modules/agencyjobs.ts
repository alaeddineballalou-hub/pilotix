// An agency's jobs (shared/agency-jobs.ts): its administrator turns each job on or off; a person is given one job, which
// sets the one Pilotix role the server checks for them (AGENCY_JOB_ROLE). The job itself is kept in the agency's
// `agencyJobs` setting (profile id → job); a person saved before jobs existed reads as the job of their role.
import {
  AGENCY_JOB_ROLE,
  AGENCY_JOBS,
  AGENCY_JOBS_SOON,
  type AgencyJob,
  type AgencyJobSetup,
  cleanJobSetup,
  jobFromRoles,
  jobIsOpen,
  ONE_CLIENT_JOBS,
  type Role,
} from '@pilotix/shared';
import { z } from 'zod';
import type { Db } from '../db';
import { num } from '../db';
import { bad, type Ctx, forbidden, proc } from '../rpc';
import { getSetting, setSetting } from '../settings';

/** The agency's jobs setting, cleaned. */
export async function jobSetup(db: Db): Promise<AgencyJobSetup> {
  return cleanJobSetup(await getSetting(db, 'agencyJobs'));
}

/** This person's job: the one saved, else the one their role reads as (null: an administrator). */
export const jobOf = (setup: AgencyJobSetup, id: number, roles: readonly string[]): AgencyJob | null =>
  roles.includes('admin') ? null : (setup.people[String(id)] ?? jobFromRoles(roles));

const isAgency = (ctx: Ctx) => ctx.shop?.kind === 'agency';

/**
 * Before a person of an agency is saved with a job: the job must be open here (built, turned on), it sets the role, and
 * a Client manager works for exactly one client. Returns the roles to save. `sellers`: what the form sends (undefined:
 * unchanged, then `had` is what the person has).
 */
export async function rolesForJob(
  ctx: Ctx,
  job: AgencyJob,
  sellers: readonly { store: number }[] | null | undefined,
  had: readonly { store: number }[] | null | undefined,
): Promise<Role[]> {
  if (!isAgency(ctx)) throw bad('Les postes sont ceux d’une agence de confirmation');
  const setup = await jobSetup(ctx.db);
  if (AGENCY_JOBS_SOON.includes(job)) throw bad('Ce poste arrive bientôt : il ne peut pas encore être donné');
  if (!jobIsOpen(setup, job)) throw bad('Ce poste est désactivé dans votre agence (Équipe › Rôles)');
  if (ONE_CLIENT_JOBS.includes(job)) {
    const s = sellers !== undefined ? sellers : had;
    if (!s || s.length !== 1) throw bad('Un Client manager travaille pour un seul client : choisissez-en exactement un');
  }
  return [AGENCY_JOB_ROLE[job]];
}

/** A person's clients changed without a new job: a Client manager still works for exactly one client. */
export async function keepOneClient(ctx: Ctx, id: number, roles: readonly string[], sellers: readonly { store: number }[] | null): Promise<void> {
  if (!isAgency(ctx)) return;
  const job = jobOf(await jobSetup(ctx.db), id, roles);
  if (job && ONE_CLIENT_JOBS.includes(job) && (!sellers || sellers.length !== 1)) throw bad('Un Client manager travaille pour un seul client : choisissez-en exactement un');
}

/** Saves (or takes back: null) a person's job, once the person is saved. */
export async function writeJob(ctx: Ctx, id: number, job: AgencyJob | null): Promise<void> {
  if (!isAgency(ctx)) return;
  const setup = await jobSetup(ctx.db);
  const k = String(id);
  if (job === null) {
    if (!(k in setup.people)) return;
    delete setup.people[k];
  } else {
    if (setup.people[k] === job) return;
    setup.people[k] = job;
  }
  await setSetting(ctx.db, 'agencyJobs', setup, ctx.session.profile.id || undefined);
  ctx.emit({ type: 'settings', data: { key: 'agencyJobs' } });
}

export const agencyJobProcs = {
  /** Équipe › Rôles and Personnes: the jobs turned off, the « Bientôt » ones, each active person's job, how many hold each. */
  'agency.jobs.get': proc(null, z.object({}), async (ctx) => {
    if (!isAgency(ctx)) throw forbidden('Les postes sont ceux d’une agence de confirmation');
    const setup = await jobSetup(ctx.db);
    const rows = await ctx.db.query('SELECT id, roles FROM profiles WHERE active AND archived_at IS NULL');
    const people: Record<string, AgencyJob> = {};
    const count = Object.fromEntries(AGENCY_JOBS.map((j) => [j, 0])) as Record<AgencyJob, number>;
    for (const r of rows as any[]) {
      const j = jobOf(setup, num(r.id), (r.roles ?? []) as string[]);
      if (!j) continue;
      people[String(num(r.id))] = j;
      count[j] += 1;
    }
    return { off: setup.off, soon: [...AGENCY_JOBS_SOON], people, count };
  }),

  /** Équipe › Rôles: the agency's administrator turns a job on or off (off: once nobody active holds it). */
  'agency.jobs.turn': proc([], z.object({ job: z.enum(AGENCY_JOBS), on: z.boolean() }), async (ctx, i) => {
    if (!isAgency(ctx)) throw forbidden('Les postes sont ceux d’une agence de confirmation');
    if (i.on && AGENCY_JOBS_SOON.includes(i.job)) throw bad('Ce poste arrive bientôt : il ne peut pas encore être activé');
    const setup = await jobSetup(ctx.db);
    if (!i.on) {
      const rows = await ctx.db.query('SELECT id, name, roles FROM profiles WHERE active AND archived_at IS NULL ORDER BY name');
      const holders = (rows as any[]).filter((r) => jobOf(setup, num(r.id), (r.roles ?? []) as string[]) === i.job).map((r) => String(r.name ?? ''));
      if (holders.length) throw bad(`Ce poste est encore donné à ${holders.join(', ')} : donnez-leur d’abord un autre poste`);
    }
    const off = new Set(setup.off);
    if (i.on) off.delete(i.job);
    else off.add(i.job);
    const next = cleanJobSetup({ ...setup, off: [...off] });
    await setSetting(ctx.db, 'agencyJobs', next, ctx.session.profile.id || undefined);
    ctx.emit({ type: 'settings', data: { key: 'agencyJobs' } });
    return { off: next.off };
  }),
};
