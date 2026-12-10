// An agency's jobs (the owner, 9 Dec 2026): a confirmation agency's people sit in a pyramid of 9 jobs on 3 levels —
// Administration (Directeur, Client manager), Superviseur (Agent superviseur), Agents (confirmation, suivi, cold calls,
// réclamation, SAV, CM seller). Each job stands on one Pilotix role (ROLES): that role, checked by the server as
// always, decides what the person sees and does; the job is its name and its place in the pyramid. The agency's
// administrator turns each job on or off for his agency.
//
// The owner's words: « AGENCY ADMIN » turns them on and off; the Directeur « can see everything and he only lead »
// (a Chef d'équipe at the top of the boss tree, no administrator rights); « AGENT RECLAMATION IN SAV »; cold calls
// « we choose this later » (Bientôt). CM seller needs the Community manager role in agencies, not built yet (Bientôt).
import type { Role } from './index';

export const AGENCY_JOBS = ['directeur', 'client_manager', 'superviseur', 'confirmation', 'suivi', 'cold_calls', 'reclamation', 'sav', 'cm_seller'] as const;
export type AgencyJob = (typeof AGENCY_JOBS)[number];

export const AGENCY_JOB_LEVELS = ['administration', 'superviseur', 'agents'] as const;
export type AgencyJobLevel = (typeof AGENCY_JOB_LEVELS)[number];

export const AGENCY_JOB_LEVEL: Record<AgencyJob, AgencyJobLevel> = {
  directeur: 'administration',
  client_manager: 'administration',
  superviseur: 'superviseur',
  confirmation: 'agents',
  suivi: 'agents',
  cold_calls: 'agents',
  reclamation: 'agents',
  sav: 'agents',
  cm_seller: 'agents',
};

/** The Pilotix role each job stands on (what the server lets the person see and do). */
export const AGENCY_JOB_ROLE: Record<AgencyJob, Role> = {
  directeur: 'agent_manager',
  client_manager: 'agent_manager',
  superviseur: 'agent_manager',
  confirmation: 'confirmation',
  suivi: 'suivi',
  cold_calls: 'confirmation',
  reclamation: 'sav',
  sav: 'sav',
  cm_seller: 'cm',
};

/**
 * The other job an agent may do too, beside his own (« Fait aussi », the owner, 10 Dec 2026: « any one with two roles
 * agent de confirmation and agent de suivi will need to enter both plan »): its role is added to his, and Paie asks for
 * both plans (pay.ts › payTasksOfJob). An agent manager does both already (ROLE_INCLUDES).
 */
export const JOB_ALSO: Partial<Record<AgencyJob, Role>> = { confirmation: 'suivi', suivi: 'confirmation' };

/** The roles of a job, with its « Fait aussi » role when the person has it (`roles`: what the form sends). */
export const rolesOfJob = (job: AgencyJob, roles: readonly string[] = []): Role[] => {
  const also = JOB_ALSO[job];
  return also && roles.includes(also) ? [AGENCY_JOB_ROLE[job], also] : [AGENCY_JOB_ROLE[job]];
};

/** Jobs shown « Bientôt »: never given, never turned on, until they are built. */
export const AGENCY_JOBS_SOON: readonly AgencyJob[] = ['cold_calls', 'cm_seller'];

/** Jobs held by one person only in an agency: its Directeur (the owner, 9 Dec 2026). */
export const ONE_PERSON_JOBS: readonly AgencyJob[] = ['directeur'];

/** A Client manager works for exactly one client (seller). */
export const ONE_CLIENT_JOBS: readonly AgencyJob[] = ['client_manager'];

/** The jobs that lead people (a Chef d'équipe underneath): they may have people under them. */
export const LEADING_JOBS: readonly AgencyJob[] = ['directeur', 'client_manager', 'superviseur'];

/** An agency's jobs setting: the jobs turned off, and each person's job (profile id → job). */
export type AgencyJobSetup = { off: AgencyJob[]; people: Record<string, AgencyJob> };
export const DEFAULT_AGENCY_JOB_SETUP: AgencyJobSetup = { off: [], people: {} };

export const isAgencyJob = (x: unknown): x is AgencyJob => typeof x === 'string' && (AGENCY_JOBS as readonly string[]).includes(x);

/** A job can be given in this agency: built, and not turned off by its administrator. */
export const jobIsOpen = (setup: AgencyJobSetup, job: AgencyJob): boolean => !AGENCY_JOBS_SOON.includes(job) && !setup.off.includes(job);

/** The setting as saved, cleaned: known jobs only, « Bientôt » jobs always off, person ids as whole numbers. */
export function cleanJobSetup(v: unknown): AgencyJobSetup {
  const x = (v && typeof v === 'object' ? v : {}) as Partial<AgencyJobSetup>;
  const off = new Set<AgencyJob>((Array.isArray(x.off) ? x.off : []).filter(isAgencyJob));
  const people: Record<string, AgencyJob> = {};
  if (x.people && typeof x.people === 'object')
    for (const [k, j] of Object.entries(x.people)) if (/^\d{1,12}$/.test(k) && isAgencyJob(j)) people[k] = j;
  return { off: AGENCY_JOBS.filter((j) => off.has(j)), people };
}

/** A person saved before jobs existed: the job their role reads as (null: an administrator, or no agency role). */
export function jobFromRoles(roles: readonly string[]): AgencyJob | null {
  if (roles.includes('admin')) return null;
  if (roles.includes('agent_manager')) return 'superviseur';
  if (roles.includes('sav')) return 'sav';
  if (roles.includes('suivi') && !roles.includes('confirmation')) return 'suivi';
  if (roles.includes('confirmation')) return 'confirmation';
  return null;
}

/**
 * The pyramid (the owner's choice 5, 9 Dec 2026: people are added under their chef): the jobs that may sit right under
 * each job. A Directeur leads Client managers; a Client manager leads a Superviseur, the réclamation, SAV and CM seller
 * agents (and agents directly when his client has no Superviseur); a Superviseur leads the confirmation, suivi and cold
 * calls agents. `top`: the jobs with nobody above them.
 */
export const AGENCY_UNDER: Record<AgencyJob | 'top', readonly AgencyJob[]> = {
  top: ['directeur'],
  directeur: ['client_manager'],
  client_manager: ['superviseur', 'reclamation', 'sav', 'cm_seller', 'confirmation', 'suivi', 'cold_calls'],
  superviseur: ['confirmation', 'suivi', 'cold_calls'],
  confirmation: [],
  suivi: [],
  cold_calls: [],
  reclamation: [],
  sav: [],
  cm_seller: [],
};

/** May a person with job `job` sit right under a chef with job `boss` (null: at the top)? */
export const fitsUnder = (job: AgencyJob, boss: AgencyJob | null): boolean => AGENCY_UNDER[boss ?? 'top'].includes(job);
