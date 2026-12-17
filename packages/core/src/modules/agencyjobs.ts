// A partner's jobs (shared/agency-jobs.ts): its administrator turns each job on or off; a person is given one job, which
// sets the Pilotix roles the server checks for them (a confirmation agency: AGENCY_JOB_ROLE; a marketing agency, the
// owner's choice 1 of 17 Dec 2026: MARKETING_JOB_ROLES). The job itself is kept in the partner's `agencyJobs` setting
// (profile id → job); a person saved before jobs existed reads as the job of their role.
import {
  ALL_JOBS,
  type AgencyJob,
  type AgencyJobSetup,
  cleanJobSetup,
  DEFAULT_AGENCY_JOB_SETUP,
  jobFromRoles,
  jobIsOpen,
  JOBS_OF,
  JOBS_SOON_OF,
  ONE_CLIENT_JOBS,
  ONE_PERSON_JOBS,
  type PartnerKind,
  type Role,
  rolesOfJobIn,
} from '@pilotix/shared';
import { z } from 'zod';
import type { Db } from '../db';
import { num } from '../db';
import { bad, type Ctx, forbidden, proc } from '../rpc';
import { getSetting } from '../settings';

/** The partner's jobs setting, cleaned (a confirmation agency's jobs unless `kind` says otherwise). */
export async function jobSetup(db: Db, kind: PartnerKind = 'agency'): Promise<AgencyJobSetup> {
  return cleanJobSetup(await getSetting(db, 'agencyJobs'), kind);
}

/**
 * Changes the setting under a lock on its row (two saves at once never lose a person's job): `change` gets the setting
 * as it is now and returns it changed, or null to write nothing.
 */
async function changeSetup(ctx: Ctx, change: (s: AgencyJobSetup, tx: Db) => Promise<AgencyJobSetup | null>): Promise<AgencyJobSetup> {
  const kind = kindOf(ctx) ?? 'agency';
  const out = await ctx.db.tx(async (tx) => {
    await tx.query(`INSERT INTO settings (key, value) VALUES ('agencyJobs', $1::jsonb) ON CONFLICT (key) DO NOTHING`, [JSON.stringify(DEFAULT_AGENCY_JOB_SETUP)]);
    const row = (await tx.query(`SELECT value FROM settings WHERE key = 'agencyJobs' FOR UPDATE`))[0];
    const next = await change(cleanJobSetup(row?.value, kind), tx);
    if (!next) return null;
    const clean = cleanJobSetup(next, kind);
    await tx.query(`UPDATE settings SET value = $1::jsonb, updated_at = now(), updated_by = $2 WHERE key = 'agencyJobs'`, [JSON.stringify(clean), ctx.session.profile.id || null]);
    return clean;
  });
  if (out) ctx.emit({ type: 'settings', data: { key: 'agencyJobs' } });
  return out ?? (await jobSetup(ctx.db, kind));
}

/** Who reads the agency's jobs: its administrators, its chefs (Directeur, Client manager, Superviseur), who manages accounts. */
const readsJobs = (ctx: Ctx) => ctx.session.isAdmin || ctx.session.roles.includes('agent_manager') || !!ctx.session.canManageUsers;

/**
 * This person's job: the one saved, else the one their role reads as. An administrator has none, unless he named
 * himself the Directeur (the owner, 10 Dec 2026: « why i can not put myself as directeur »; agency.jobs.meDirecteur).
 */
export const jobOf = (setup: AgencyJobSetup, id: number, roles: readonly string[], kind: PartnerKind = 'agency'): AgencyJob | null =>
  roles.includes('admin') ? (setup.people[String(id)] === 'directeur' ? 'directeur' : null) : (setup.people[String(id)] ?? jobFromRoles(roles, kind));

/** The kind of partner's space this is (a confirmation agency, a marketing agency), null for a store. */
const kindOf = (ctx: Ctx): PartnerKind | null => (ctx.shop?.kind === 'agency' || ctx.shop?.kind === 'marketer' ? ctx.shop.kind : null);
const NOT_PARTNER = 'Les postes sont ceux d’une agence (de confirmation ou de marketing)';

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
  person?: { id: number; roles: readonly string[] },
  sent?: readonly string[],
): Promise<Role[]> {
  const kind = kindOf(ctx);
  if (!kind) throw bad(NOT_PARTNER);
  // a job of the other kind of agency: never here (a marketing agency has no Agent de confirmation, and so on)
  if (!JOBS_OF[kind].includes(job)) throw bad('Ce poste n’existe pas dans votre agence');
  const setup = await jobSetup(ctx.db, kind);
  if (JOBS_SOON_OF[kind].includes(job)) throw bad('Ce poste arrive bientôt : il ne peut pas encore être donné');
  // a job turned off since: its holders keep it (their form still saves), nobody new gets it
  const keeps = !!person && jobOf(setup, person.id, person.roles, kind) === job;
  if (!jobIsOpen(setup, job, kind) && !keeps) throw bad('Ce poste est désactivé dans votre agence (Équipe › Rôles)');
  // one Directeur per agency (the owner, 9 Dec 2026: « directeur only one »)
  if (ONE_PERSON_JOBS.includes(job) && !keeps) {
    const rows = await ctx.db.query('SELECT id, name, roles FROM profiles WHERE active AND archived_at IS NULL');
    const other = (rows as any[]).find((r) => num(r.id) !== person?.id && jobOf(setup, num(r.id), (r.roles ?? []) as string[], kind) === job);
    if (other) throw bad(`Votre agence a déjà un Directeur (${String(other.name ?? '')}) : un seul Directeur par agence`);
  }
  if (ONE_CLIENT_JOBS.includes(job)) {
    const s = sellers !== undefined ? sellers : had;
    if (!s || s.length !== 1) throw bad('Un Client manager travaille pour un seul client : choisissez-en exactement un');
  }
  // its « Fait aussi » role when the form sends it (shared rolesOfJob: confirmation ↔ suivi; none in a marketing agency)
  return rolesOfJobIn(kind, job, sent ?? []);
}

/** A person's clients changed without a new job: a Client manager still works for exactly one client. */
export async function keepOneClient(ctx: Ctx, id: number, roles: readonly string[], sellers: readonly { store: number }[] | null, name?: string): Promise<void> {
  const kind = kindOf(ctx);
  if (!kind) return;
  const job = jobOf(await jobSetup(ctx.db, kind), id, roles, kind);
  if (job && ONE_CLIENT_JOBS.includes(job) && (!sellers || sellers.length !== 1))
    throw bad(`${name ? `${name} est Client manager : il` : 'Un Client manager'} travaille pour un seul client : choisissez-en exactement un${name ? ' dans sa fiche' : ''}`);
}

/**
 * Roles sent without a job (an older screen, the API), or a person opened again: the job they read as must be open here
 * (never a job turned off or « Bientôt » by the back door). A person who already holds that job keeps it.
 */
export async function needOpenJob(ctx: Ctx, roles: readonly string[], person?: { id: number; roles: readonly string[] }): Promise<void> {
  const kind = kindOf(ctx);
  if (!kind) return;
  const setup = await jobSetup(ctx.db, kind);
  const job = person && person.roles.join() === roles.join() ? jobOf(setup, person.id, roles, kind) : jobFromRoles(roles, kind);
  if (!job) return;
  const keeps = !!person && jobOf(setup, person.id, person.roles, kind) === job;
  if (!jobIsOpen(setup, job, kind) && !keeps) throw bad('Ce poste est désactivé dans votre agence (Équipe › Rôles)');
}

/** A person opened again: their job must still be open (turned off while they were closed: give another job first). */
export async function needOpenToReopen(ctx: Ctx, id: number, roles: readonly string[]): Promise<void> {
  const kind = kindOf(ctx);
  if (!kind) return;
  const setup = await jobSetup(ctx.db, kind);
  const job = jobOf(setup, id, roles, kind);
  if (job && !jobIsOpen(setup, job, kind)) throw bad('Le poste de cette personne est désactivé (Équipe › Rôles) : donnez-lui un autre poste pour la rouvrir');
}

/** Saves (or takes back: null) a person's job, once the person is saved. */
export async function writeJob(ctx: Ctx, id: number, job: AgencyJob | null): Promise<void> {
  if (!kindOf(ctx)) return;
  const k = String(id);
  await changeSetup(ctx, async (setup) => {
    if (job === null) {
      if (!(k in setup.people)) return null;
      delete setup.people[k];
    } else {
      if (setup.people[k] === job) return null;
      setup.people[k] = job;
    }
    return setup;
  });
}

export const agencyJobProcs = {
  /** Équipe › Rôles and Personnes: the jobs turned off, the « Bientôt » ones, each active person's job, how many hold each. */
  'agency.jobs.get': proc(null, z.object({}), async (ctx) => {
    const kind = kindOf(ctx);
    if (!kind) throw forbidden(NOT_PARTNER);
    if (!readsJobs(ctx)) throw forbidden();
    const setup = await jobSetup(ctx.db, kind);
    const rows = await ctx.db.query('SELECT id, roles FROM profiles WHERE active AND archived_at IS NULL');
    const people: Record<string, AgencyJob> = {};
    const count = Object.fromEntries(JOBS_OF[kind].map((j) => [j, 0])) as Record<AgencyJob, number>;
    for (const r of rows as any[]) {
      const j = jobOf(setup, num(r.id), (r.roles ?? []) as string[], kind);
      if (!j) continue;
      people[String(num(r.id))] = j;
      count[j] = (count[j] ?? 0) + 1;
    }
    // `jobs`: this kind of agency's jobs, in pyramid order (a marketing agency has its own)
    return { kind, jobs: [...JOBS_OF[kind]], off: setup.off, soon: [...JOBS_SOON_OF[kind]], people, count };
  }),

  /**
   * The agency's administrator names himself the Directeur, or stops being it (the owner, 10 Dec 2026: « why i can not
   * put myself as directeur »). His roles never change (he keeps every right); only his job is written, so Paie asks
   * for his Directeur plan. One Directeur per agency; when he stops, his Directeur plan stops too.
   */
  'agency.jobs.meDirecteur': proc([], z.object({ on: z.boolean() }), async (ctx, i) => {
    const kind = kindOf(ctx);
    if (!kind) throw forbidden(NOT_PARTNER);
    if (!ctx.session.isAdmin) throw forbidden('Seul l’administrateur de l’agence se nomme lui-même Directeur');
    const me = ctx.session.profile.id;
    const k = String(me);
    // leaving it: his Directeur plan stops first (pay.ts reads this module: loaded when needed) — if saving the job then
    // fails, he stays Directeur without its plan (a red alert), never paid as Directeur without the job (second review)
    if (!i.on && (await jobSetup(ctx.db, kind)).people[k] === 'directeur') await (await import('./pay')).stopJobPlans(ctx, me, null);
    await changeSetup(ctx, async (setup, tx) => {
      if (!i.on) {
        if (setup.people[k] !== 'directeur') return null;
        delete setup.people[k];
        return setup;
      }
      if (setup.people[k] === 'directeur') return null;
      if (!jobIsOpen(setup, 'directeur', kind)) throw bad('Le poste Directeur est désactivé dans votre agence (Équipe › Rôles)');
      const rows = await tx.query('SELECT id, name, roles FROM profiles WHERE active AND archived_at IS NULL');
      const other = (rows as any[]).find((r) => num(r.id) !== me && jobOf(setup, num(r.id), (r.roles ?? []) as string[], kind) === 'directeur');
      if (other) throw bad(`Votre agence a déjà un Directeur (${String(other.name ?? '')}) : un seul Directeur par agence`);
      setup.people[k] = 'directeur';
      return setup;
    });
    return { on: i.on };
  }),

  /** Équipe › Rôles: the agency's administrator turns a job on or off (off: once nobody active holds it). */
  'agency.jobs.turn': proc([], z.object({ job: z.enum(ALL_JOBS), on: z.boolean() }), async (ctx, i) => {
    const kind = kindOf(ctx);
    if (!kind) throw forbidden(NOT_PARTNER);
    if (!JOBS_OF[kind].includes(i.job)) throw bad('Ce poste n’existe pas dans votre agence');
    if (i.on && JOBS_SOON_OF[kind].includes(i.job)) throw bad('Ce poste arrive bientôt : il ne peut pas encore être activé');
    const next = await changeSetup(ctx, async (setup, tx) => {
      if (!i.on) {
        // the active people who hold it (a closed one is opened again only with an open job: needOpenToReopen)
        const rows = await tx.query('SELECT id, name, roles FROM profiles WHERE active AND archived_at IS NULL ORDER BY name');
        const holders = (rows as any[]).filter((r) => jobOf(setup, num(r.id), (r.roles ?? []) as string[], kind) === i.job).map((r) => String(r.name ?? ''));
        if (holders.length) throw bad(`Ce poste est encore donné à ${holders.join(', ')} : donnez-leur d’abord un autre poste`);
      }
      const off = new Set(setup.off);
      if (i.on) off.delete(i.job);
      else off.add(i.job);
      return { ...setup, off: [...off] };
    });
    return { off: next.off };
  }),
};
