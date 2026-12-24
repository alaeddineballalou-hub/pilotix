// The server's small memory caches (ledger S-03, docs/ROADMAP.md idea 3): how long each one keeps an answer, in one
// place, and one line per read (found, or read again), so the Doctor can say what each cache is worth. The counting
// itself is the server's (apps/server/src/cachestats.ts): in the tests and in the browser preview nothing is counted.
import type { CacheName } from '@pilotix/shared';

/** How long each cache keeps an answer, in ms (`boards`: the server may set another, board.ts › boardCache). */
export const CACHE_MS: Record<CacheName, number> = {
  sessions: 30_000,
  shops: 15_000,
  settings: 15_000,
  boards: 20_000,
  rights: 10_000,
  system: 30_000,
};

/** Where the reads are counted (null: nowhere). */
export const cacheMeter: { count: ((name: CacheName, hit: boolean) => void) | null } = { count: null };

/** A cache was asked: `hit` = answered from memory. Never fails the read. */
export function noteCache(name: CacheName, hit: boolean) {
  try {
    cacheMeter.count?.(name, hit);
  } catch {
    /* counting never breaks an answer */
  }
}
