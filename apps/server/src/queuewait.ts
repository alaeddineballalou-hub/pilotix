import type { Job, Queue } from 'bullmq';

type Waiting = Pick<Job, 'timestamp' | 'opts' | 'attemptsMade' | 'processedOn'>;

/**
 * When a waiting job became ready to run: the time it was due, not the time it was planned (a repeat job, a webhook's
 * wait). One waiting for another try is ready from the end of its pause after the last one, never since its first try.
 */
export function readyAt(j: Waiting): number {
  const b = j.opts?.backoff;
  if (j.attemptsMade > 0 && j.processedOn && b && typeof b === 'object') {
    const pause = Number(b.delay ?? 0) * (b.type === 'exponential' ? 2 ** (j.attemptsMade - 1) : 1);
    return j.processedOn + pause;
  }
  return j.timestamp + Math.max(0, Number(j.opts?.delay ?? 0));
}

/**
 * How long the oldest waiting job has waited (ms; null: none). A job due before `startedAt` counts from it: a long stop
 * is not a backlog (S-15a). The 200 oldest are enough: above the red line anyway.
 */
export async function oldestWait(queue: Pick<Queue, 'getJobs'>, startedAt: number, now = Date.now()): Promise<number | null> {
  let oldest: number | null = null;
  for (const j of await queue.getJobs(['waiting', 'prioritized'], 0, 199, true)) {
    // (gone between the list and its reading)
    if (j) oldest = Math.max(oldest ?? 0, now - Math.max(startedAt, readyAt(j)));
  }
  return oldest;
}
