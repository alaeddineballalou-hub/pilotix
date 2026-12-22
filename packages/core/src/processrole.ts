/**
 * S-11a: which part of Pilotix one server process runs (`PROCESS_ROLE`, apps/server/src/main.ts and jobs.ts).
 *
 *  - `all` (the default, today's live server): the website and the background jobs in the same process, as before;
 *  - `web`: the website only (HTTP, Socket.IO); its Doctor still reads the queue's backlog, no job runs there;
 *  - `worker`: the background jobs only (the BullMQ worker and the jobs' timers), no HTTP port.
 *
 * The same code in both processes, one switch (ROADMAP Systems track, idea 11). Going back = `PROCESS_ROLE` unset.
 * S-11b (apps/server/src/liverelay.ts, doctor.ts › doctorView): a job's live updates (`CoreService.emitLive`) reach the
 * website's screens through Redis, and each process's Doctor judges from both (the jobs from the worker).
 * S-11e2: `deploy/docker-compose.yml` runs both: `server` (web) and `worker`. Back to one: `SERVER_ROLE=all` in deploy/.env.
 */
export type ProcessRole = 'all' | 'web' | 'worker';

export const PROCESS_ROLES: readonly ProcessRole[] = ['all', 'web', 'worker'];

/** `PROCESS_ROLE` read: empty = `all`; any other word stops the start (a typo must never run the jobs twice). */
export function processRole(raw: string | undefined): ProcessRole {
  const v = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (!v) return 'all';
  if ((PROCESS_ROLES as readonly string[]).includes(v)) return v as ProcessRole;
  throw new Error(`PROCESS_ROLE must be one of ${PROCESS_ROLES.join(', ')} (or unset): got « ${raw} »`);
}

/** What a process of that role starts. */
export function roleParts(role: ProcessRole): { http: boolean; jobs: boolean } {
  return { http: role !== 'worker', jobs: role !== 'web' };
}
