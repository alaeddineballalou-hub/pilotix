// Trap alarm (ledger P1-01): a request carrying one of the fake keys or calling one of the fake addresses of
// `@pilotix/shared › TRAP_KEYS / TRAP_PATHS` comes from someone who took a downloaded copy of Pilotix apart (Pilotix
// itself never sends them). The first `onRequest` hook (main.ts) answers it a plain « not found », like any unknown
// address, before the shield, the limits or any route; the control room's journal gets one line (time, address,
// browser, which copy, key or address: `platform.audit`, action `trap.hit`) and the Doctor's « trap » alarm turns red
// at once, with the address, so the owner can close a door from Boucliers (P1-00) or block the address in Cloudflare.
// Its red goes out by e-mail and WhatsApp like the others (watchers.ts › alertStaff, P0-07).
//   - A robot trying the key in a loop writes one journal line per address and copy every 10 min, 20 lines a minute
//     at most in all (TRAP_LIMITS); the rest is counted in memory.
//   - The journal never gets the key, the query or the request's headers: the copy, the trap's own path, the method.
//   - Rollback: remove `guardTrap(...)` in main.ts (the fake keys left in the files then only answer what any unknown
//     address answers).
import * as core from '@pilotix/core';
import { TRAP_LIMITS, TRAP_PATHS, trapHit, type DoctorItem, type DoctorLine, type TrapCopy, type TrapHit } from '@pilotix/shared';

export interface TrapEvent extends TrapHit {
  at: string;
  /** the address the request came from (as the server sees it, behind Cloudflare: the visitor's) */
  ip: string;
  /** its browser (user-agent), 160 characters at most */
  browser: string;
  method: string;
  /** the trap's own path (never the request's address: the key could sit in its query) */
  path: string;
}

/** One journal line, or false when it could not be written (the alarm still shows from memory). */
export type TrapWriter = (e: TrapEvent) => Promise<unknown>;

interface Seen {
  copy: TrapCopy;
  how: TrapHit['how'];
  ip: string;
  /** requests since this process started */
  n: number;
  last: number;
}

export class TrapAlarm {
  /** per address and copy: what this process saw (the Doctor's fallback when the database does not answer) */
  private seen = new Map<string, Seen>();
  private lastLine = new Map<string, number>();
  private minute = 0;
  private linesThisMinute = 0;
  constructor(private write: TrapWriter | null = null) {}

  setWriter(w: TrapWriter | null) {
    this.write = w;
  }

  /** Counts the hit and writes its journal line when one is due. Never throws. */
  note(hit: TrapHit, req: { ip?: string; method?: string; headers?: Record<string, unknown> }, now = Date.now()): TrapEvent {
    const ip = String(req.ip ?? '').slice(0, 64) || 'unknown';
    const ua = req.headers?.['user-agent'];
    const e: TrapEvent = {
      ...hit,
      at: new Date(now).toISOString(),
      ip,
      browser: (typeof ua === 'string' ? ua : '').slice(0, 160),
      method: String(req.method ?? 'GET').toUpperCase().slice(0, 10),
      path: TRAP_PATHS[hit.copy],
    };
    const k = `${hit.copy}|${core.ipNet(ip) || ip}`;
    const s = this.seen.get(k) ?? { copy: hit.copy, how: hit.how, ip, n: 0, last: now };
    s.n++;
    s.last = now;
    s.how = hit.how;
    this.seen.delete(k); // newest last: the oldest are dropped first
    this.seen.set(k, s);
    while (this.seen.size > 500) this.seen.delete(this.seen.keys().next().value as string);
    const m = Math.floor(now / 60_000);
    if (m !== this.minute) {
      this.minute = m;
      this.linesThisMinute = 0;
    }
    const last = this.lastLine.get(k);
    if (this.write && (last === undefined || now - last >= TRAP_LIMITS.journalEveryMs) && this.linesThisMinute < TRAP_LIMITS.journalPerMinute) {
      this.lastLine.set(k, now);
      this.linesThisMinute++;
      if (this.lastLine.size > 2000) for (const [kk, t] of this.lastLine) if (now - t >= TRAP_LIMITS.journalEveryMs) this.lastLine.delete(kk);
      try {
        void Promise.resolve(this.write(e)).catch(() => this.lastLine.delete(k));
      } catch {
        this.lastLine.delete(k);
      }
    }
    return e;
  }

  /** What this process saw in the last 24 h (the Doctor's fallback). */
  recent(now = Date.now()): Seen[] {
    return [...this.seen.values()].filter((s) => now - s.last < TRAP_LIMITS.doctorWindowMs).sort((a, b) => b.last - a.last);
  }

  clear() {
    this.seen.clear();
    this.lastLine.clear();
    this.linesThisMinute = 0;
  }
}

/** The server's one alarm (main.ts gives it its journal writer, the Doctor reads it). */
export const trapAlarm = new TrapAlarm();

/** The journal line, in the control room's journal (`platform.audit`), written by « Pilotix ». */
export function journalWriter(t: core.Tenancy): TrapWriter {
  return (e) =>
    t.platform.query(`INSERT INTO platform.audit (staff_id, staff_name, shop_id, action, details) VALUES (NULL, 'Pilotix', NULL, 'trap.hit', $1)`, [
      JSON.stringify({ copy: e.copy, how: e.how, ip: e.ip, browser: e.browser, method: e.method, path: e.path }),
    ]);
}

/** The answer any unknown address gets on this server (the ErrorFilter's « not found »: the message alone), so the trap
 *  looks like any other unknown address. */
export function notFoundBody(method: string, url: string) {
  const path = String(url ?? '').split('?')[0];
  return { message: `Cannot ${String(method ?? 'GET').toUpperCase()} ${path}` };
}

/** The Fastify hook, placed first (main.ts): a trap answers 404 before anything else runs. Never breaks a request. */
export function guardTrap(fastify: { addHook: (name: 'onRequest', fn: (req: any, reply: any, done: (e?: Error) => void) => void) => unknown }, alarm: TrapAlarm = trapAlarm) {
  fastify.addHook('onRequest', (req: any, reply: any, done: (e?: Error) => void) => {
    let hit: TrapHit | null = null;
    try {
      hit = trapHit(req.url, req.headers, core.shieldRequestPath(req.url));
    } catch {
      hit = null;
    }
    if (!hit) return done();
    try {
      alarm.note(hit, req);
    } catch {
      /* the answer still leaves */
    }
    reply.code(404).send(notFoundBody(req.method, req.url));
  });
}

export interface TrapRow {
  copy: string;
  how: string;
  ip: string;
  /** journal lines in the last 24 h (one per 10 min at most per address and copy) */
  lines: number;
  last: string;
}

/** The journal's trap lines of the last 24 h, per address and copy (every server copy's, kept across a restart). */
export async function readTrapRows(t: core.Tenancy, now = Date.now()): Promise<TrapRow[]> {
  const rows = await t.platform.query<{ copy: string; how: string; ip: string; lines: number; last: Date | string }>(
    `SELECT details->>'copy' AS copy, max(details->>'how') AS how, details->>'ip' AS ip, count(*)::int AS lines, max(at) AS last
       FROM platform.audit WHERE action = 'trap.hit' AND at >= $1
      GROUP BY 1, 3 ORDER BY max(at) DESC LIMIT 50`,
    [new Date(now - TRAP_LIMITS.doctorWindowMs).toISOString()],
  );
  return rows.map((r) => ({ copy: String(r.copy ?? ''), how: String(r.how ?? ''), ip: String(r.ip ?? ''), lines: Number(r.lines) || 0, last: new Date(r.last).toISOString() }));
}

/**
 * The Doctor's « trap » line: red while someone used a trap in the last 24 h (e-mail + WhatsApp, P0-07), each address
 * with its copy; green otherwise. `rows` = the journal's (null: the database did not answer → this process's memory).
 */
export function trapItem(rows: TrapRow[] | null, alarm: TrapAlarm = trapAlarm, now = Date.now()): DoctorItem {
  const list: TrapRow[] =
    rows ??
    alarm.recent(now).map((s) => ({ copy: s.copy, how: s.how, ip: s.ip, lines: s.n, last: new Date(s.last).toISOString() }));
  if (!list.length) return { id: 'trap', level: 'ok', area: 'server', params: { count: 0 } };
  const lines: DoctorLine[] = list.slice(0, 8).map((r) => ({ label: `${r.ip} · ${r.copy} · ${r.how === 'key' ? 'clé' : 'adresse'}`, n: r.lines, unit: 'n' }));
  return {
    id: 'trap',
    level: 'bad',
    area: 'server',
    // last: the newest journal line, so « Résolu » (hidden while the alert stays the same) ends at the next line, even
    // from the same address and copy (P1-01a review)
    params: { count: new Set(list.map((r) => r.ip)).size, copies: [...new Set(list.map((r) => r.copy))].join(', '), last: list.map((r) => r.last).sort().at(-1) ?? '' },
    href: '#/platform/shields',
    list: lines,
  };
}
