// The Doctor's line « Journal des changements hors du serveur » (ledger S-07a3, idea 7: lose at most 15 minutes).
// deploy/wal-ship.sh sends the database's change log (WAL) to the bucket every minute and writes what it did into
// /opt/pilotix-backups/wal-status.json (and wal-base-status.json for the nightly full copy); the server reads those
// files (read only, /backups) and PostgreSQL's own archiver (pg_stat_archiver, archive_mode). This file only judges:
// plain rules, no AI, the same answer for the same numbers (tested in packages/core/src/test/walcheck.test.ts).
//
// A quiet server makes no new WAL (archive_timeout switches a file only after a write), so « the newest file sent is
// 3 hours old » is NOT a loss by itself: the risk is the age of the oldest write that is not in the bucket yet —
// the oldest file waiting on the server, or a file PostgreSQL archived after the last send, or a file PostgreSQL
// cannot archive at all. That age turns the line red above 15 minutes.

/** What deploy/wal-ship.sh wrote (all times ISO UTC; empty string = never). */
export interface WalShipStatus {
  /** when the run wrote this file */
  at: string;
  ok: boolean;
  /** WAL files waiting on the server, not sent yet */
  waiting: number;
  /** when the oldest of them was archived by PostgreSQL ('' when none wait) */
  oldestWaiting?: string;
  /** the last good send to the bucket */
  lastSent: string;
  error: string;
  /** PG_ARCHIVE_MODE read in deploy/.env by that run ('on' / 'off'; absent in files written before S-07a3) */
  archive?: string;
}

/** PostgreSQL's own view (pg_stat_archiver + current_setting('archive_mode')). */
export interface WalPgArchiver {
  mode: string;
  lastArchivedAt: string | null;
  lastFailedAt: string | null;
  failedWal: string | null;
}

export interface WalCheckInput {
  ship: WalShipStatus | null;
  base: WalShipStatus | null;
  pg: WalPgArchiver | null;
  now: number;
}

export type WalProblem =
  /** deploy/.env says on, PostgreSQL still runs without archiving (an install during a database step, or not rerun) */
  | 'envOnPgOff'
  /** PostgreSQL archives but deploy/.env says off: nothing sends, the files pile up on the database's disk */
  | 'envOffPgOn'
  /** PostgreSQL cannot copy its change log into the folder */
  | 'pgFailing'
  /** the last minute's send failed (its error is shown) */
  | 'shipFailing'
  /** the minute's sending has not run for over 5 minutes (cron, lock) */
  | 'shipStopped'
  /** no status file while PostgreSQL archives (the sending never ran) */
  | 'shipMissing'
  /** the nightly full copy failed or is older than 26 h */
  | 'baseLate';

export interface WalCheck {
  level: 'ok' | 'warn' | 'bad';
  /** minutes since the newest WAL reached the bucket (null: never) */
  sentMinutes: number | null;
  /** minutes since the oldest write that is not in the bucket yet (0: everything written is there) */
  riskMinutes: number;
  /** hours since the last good nightly full copy (null: none yet) */
  baseHours: number | null;
  problems: WalProblem[];
  /** the sending's own words when it failed (never a secret: wal-ship.sh writes no key) */
  error: string | null;
}

/** RPO of idea 7: above this many minutes of writes outside the bucket the line is red. */
export const WAL_RPO_MINUTES = 15;
/** The minute's sending is late after this many minutes without a run. */
export const WAL_SHIP_LATE_MINUTES = 5;
/** A file PostgreSQL archived may wait this long for the next minute's send before it counts as stuck. */
const WAL_PICKUP_MINUTES = 3;

const time = (s: string | null | undefined) => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};
const minutes = (now: number, t: number) => Math.max(0, Math.floor((now - t) / 60_000));
const isOn = (mode: string | null | undefined) => mode === 'on' || mode === 'always';

/**
 * The judgment, or null when the change log is off everywhere (nothing to show: the nightly copy has its own line).
 */
export function judgeWal(i: WalCheckInput): WalCheck | null {
  const { ship, base, pg, now } = i;
  const envOn = ship?.archive === undefined ? null : ship.archive === 'on';
  const pgOn = pg ? isOn(pg.mode) : null;
  if (!pgOn && envOn !== true) return null;

  const problems: WalProblem[] = [];
  let level: WalCheck['level'] = 'ok';
  const worse = (l: 'warn' | 'bad') => {
    if (l === 'bad' || level === 'ok') level = l;
  };

  const lastSent = time(ship?.lastSent);
  const shipAt = time(ship?.at);
  const archived = time(pg?.lastArchivedAt);
  const failed = time(pg?.lastFailedAt);

  // the two settings disagree (S-07a2 review: an install during a database step keeps the old one)
  if (envOn === true && pgOn === false) {
    problems.push('envOnPgOff');
    worse('bad');
  }
  if (envOn === false && pgOn === true) {
    problems.push('envOffPgOn');
    worse('bad');
  }

  // the oldest write not in the bucket yet
  let riskSince: number | null = null;
  const older = (t: number | null) => {
    if (t !== null && (riskSince === null || t < riskSince)) riskSince = t;
  };
  if (ship && ship.waiting > 0) older(time(ship.oldestWaiting) ?? (lastSent ?? shipAt));
  // archived by PostgreSQL after the sending's last run: waits for the next minute (a few minutes allowed)
  if (archived !== null && shipAt !== null && archived > shipAt && minutes(now, archived) >= WAL_PICKUP_MINUTES)
    older(archived);
  // PostgreSQL cannot archive (still failing: its last failure is newer than its last success)
  if (failed !== null && (archived === null || failed > archived)) {
    problems.push('pgFailing');
    // the file it cannot copy holds writes up to 5 minutes (archive_timeout) older than the first failure seen;
    // only the last failure is known, so the risk counts from the older of the last success and 5 min before it
    older(archived !== null ? Math.min(archived, failed - 5 * 60_000) : failed - 5 * 60_000);
    worse('bad');
  }
  const riskMinutes = riskSince === null ? 0 : minutes(now, riskSince);

  if (pgOn && !ship) {
    problems.push('shipMissing');
    worse('warn'); // the server's code can be live minutes before the host script writes its first file
  }
  if (ship && !ship.ok) {
    problems.push('shipFailing');
    worse('warn');
  }
  if (shipAt !== null && minutes(now, shipAt) > WAL_SHIP_LATE_MINUTES && envOn !== false) {
    problems.push('shipStopped');
    worse('warn');
  }
  if (riskMinutes > WAL_RPO_MINUTES) worse('bad');

  // the nightly full copy (its own file: a quiet minute never hides it)
  // (a failed run's file says when it failed, not when the last good copy was: amber, the WAL itself is unaffected;
  // a good copy over 48 h old is red, like the nightly backup's own line)
  const baseGood = base && base.ok ? time(base.at) : null;
  const baseHours = baseGood !== null ? Math.floor((now - baseGood) / 3_600_000) : null;
  if (base && (!base.ok || (baseHours !== null && baseHours >= 26))) {
    problems.push('baseLate');
    worse(baseHours !== null && baseHours >= 48 ? 'bad' : 'warn');
  }

  return {
    level,
    sentMinutes: lastSent === null ? null : minutes(now, lastSent),
    riskMinutes,
    baseHours,
    problems,
    error: (ship && !ship.ok && ship.error) || (base && !base.ok && base.error) || null,
  };
}
