// The Doctor reads how the database's change log (WAL) leaves the server (ledger S-07a3): the status files that
// deploy/wal-ship.sh copies into /opt/pilotix-backups (here /backups, read only) and PostgreSQL's own archiver.
// The judgment itself is plain rules in @pilotix/shared › judgeWal (tested there).
import { readFile } from "node:fs/promises";
import { judgeWal, type WalCheck, type WalPgArchiver, type WalShipStatus } from "@pilotix/shared";
import { config } from "./config";
import type { CoreService } from "./core.service";

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** One status file, or null (absent, half written, not ours). Never throws. */
export async function readWalStatus(name: string): Promise<WalShipStatus | null> {
  try {
    const j = JSON.parse(await readFile(`${config.backupsDir}/${name}`, "utf8")) as Record<string, unknown>;
    if (!j || typeof j !== "object" || typeof j.ok !== "boolean") return null;
    return {
      at: str(j.at),
      ok: j.ok,
      waiting: Number.isFinite(Number(j.waiting)) ? Number(j.waiting) : 0,
      oldestWaiting: str(j.oldestWaiting),
      lastSent: str(j.lastSent),
      error: str(j.error).slice(0, 300),
      ...(typeof j.archive === "string" ? { archive: j.archive } : {}),
    };
  } catch {
    return null;
  }
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/** PostgreSQL's own view: archive_mode and pg_stat_archiver (any user may read both). Null when it cannot answer. */
export async function readPgArchiver(c: CoreService): Promise<WalPgArchiver | null> {
  try {
    const r = (
      await c.t.platform.query(
        `SELECT current_setting('archive_mode') AS mode, last_archived_time, last_failed_time, last_failed_wal
           FROM pg_stat_archiver`,
      )
    )[0] as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      mode: String(r.mode ?? ""),
      lastArchivedAt: iso(r.last_archived_time),
      lastFailedAt: iso(r.last_failed_time),
      failedWal: r.last_failed_wal ? String(r.last_failed_wal) : null,
    };
  } catch {
    return null; // PGlite in tests and local runs has no archiver
  }
}

export async function walCheck(c: CoreService, now = Date.now()): Promise<WalCheck | null> {
  const [ship, base, pg] = await Promise.all([
    readWalStatus("wal-status.json"),
    readWalStatus("wal-base-status.json"),
    readPgArchiver(c),
  ]);
  return judgeWal({ ship, base, pg, now });
}
