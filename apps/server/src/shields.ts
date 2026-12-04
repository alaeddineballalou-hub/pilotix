// Pilotix shield (P1-00): every server process applies the live shields (packages/core/src/platform/shields.ts) early in
// each request, an `onRequest` Fastify hook placed right after the request id's (main.ts), before the body is read.
// The list is read again from the database every 10 s (a new shield, a change, « Lever »: everywhere within 10 s, no
// deploy, no restart); an end time is checked on each request, so a shield lifts itself on the second. What each
// process caught is added to the shield's count at the same time.
import { Logger } from '@nestjs/common';
import * as core from '@pilotix/core';
import type { Shield } from '@pilotix/core';
import type { DoctorItem } from '@pilotix/shared';
import type { CoreService } from './core.service';

type Live = Pick<Shield, 'id' | 'method' | 'path' | 'mode' | 'endsAt' | 'liftedAt' | 'reason'>;

export class ShieldGate {
  private list: Live[] = [];
  private counts = new Map<number, number>();
  /** « Surveiller »: one log line per shield and per 10 s, with how many it would have blocked */
  private watched = new Map<number, { n: number; sample: string }>();
  private timer: NodeJS.Timeout | null = null;
  private failing = false;
  private t: core.Tenancy | null = null;
  private readonly log = new Logger('Shield');
  /** when the list was last read (null: never yet) */
  loadedAt: number | null = null;

  /** The live shields this process applies now (Doctor). */
  live(now = Date.now()): Live[] {
    return this.list.filter((s) => !s.liftedAt && Date.parse(s.endsAt) > now);
  }

  /** For tests and the first read: the list as given. */
  set(list: Live[], now = Date.now()) {
    this.list = list;
    this.loadedAt = now;
  }

  /** What to do with this request: null = let it through. */
  check(method: string, url: string, now = Date.now()): Live | null {
    const s = core.shieldFor(this.list, method, url, now);
    if (!s) return null;
    this.counts.set(s.id, (this.counts.get(s.id) ?? 0) + 1);
    if (s.mode === 'watch') {
      // the shield's own path, never the request's (a webhook key could sit in it)
      const w = this.watched.get(s.id) ?? { n: 0, sample: `${String(method).toUpperCase()} ${s.path}` };
      w.n++;
      this.watched.set(s.id, w);
    }
    return s;
  }

  /** Writes the counts, logs what « Surveiller » saw, reads the live shields again. A database that does not answer keeps the last list. */
  async refresh(t: core.Tenancy, now = Date.now()) {
    const counts = this.counts;
    this.counts = new Map();
    for (const [id, w] of this.watched) this.log.log(`#${id} « Surveiller » : ${w.n} requête(s) auraient été bloquées (ex. ${w.sample})`);
    this.watched.clear();
    try {
      await core.addShieldHits(t, counts, now);
    } catch {
      // not written this time: added to the next write
      for (const [id, n] of counts) this.counts.set(id, (this.counts.get(id) ?? 0) + n);
    }
    try {
      this.set(await core.activeShields(t, now), now);
      if (this.failing) this.log.log('Boucliers relus');
      this.failing = false;
    } catch (e) {
      if (!this.failing) this.log.warn(`Boucliers non relus (la liste d’avant reste appliquée) : ${(e as Error).message}`);
      this.failing = true;
    }
  }

  /** Reads the shields now (before the server opens) and every 10 s after. */
  async start(t: core.Tenancy) {
    if (this.timer) return;
    this.t = t;
    this.timer = setInterval(() => void this.refresh(t), core.SHIELD_LIMITS.refreshMs);
    this.timer.unref?.();
    await this.refresh(t);
  }

  async stop(t: core.Tenancy | null = this.t) {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (t) await core.addShieldHits(t, this.counts, Date.now()).catch(() => undefined);
    this.counts.clear();
  }
}

/** The server's one gate (main.ts starts it, the Doctor reads it). */
export const shieldGate = new ShieldGate();

/** The Fastify hook: a « Bloquer » shield answers 503 with Retry-After; « Surveiller » only counts. */
export function guardRequests(fastify: any, gate: ShieldGate = shieldGate, origins: readonly string[] = []) {
  fastify.addHook('onRequest', (req: any, reply: any, done: (e?: Error) => void) => {
    let s: Live | null = null;
    try {
      s = gate.check(req.method, req.url);
    } catch {
      s = null; // the shield never breaks a request
    }
    if (!s || s.mode !== 'block') return done();
    // the answer leaves before the CORS hook runs: the site's own pages still get to read its message
    const origin = String(req.headers?.origin ?? '');
    if (origin && origins.includes(origin)) reply.header('access-control-allow-origin', origin).header('access-control-allow-credentials', 'true').header('vary', 'Origin');
    reply
      .code(503)
      .header('retry-after', String(core.shieldRetryAfter(s, Date.now())))
      .header('cache-control', 'no-store')
      .send({ statusCode: 503, error: 'Service Unavailable', message: core.SHIELD_MESSAGE });
  });
}

/** The Doctor's line: every live shield (« Bloquer » = warn, « Surveiller » only = info), minutes left for each. */
export function shieldItem(live: Live[], now: number): DoctorItem {
  if (!live.length) return { id: 'shields', level: 'ok', area: 'server', params: { count: 0 }, href: '#/platform/shields' };
  return {
    id: 'shields',
    level: live.some((s) => s.mode === 'block') ? 'warn' : 'info',
    area: 'server',
    params: { count: live.length, blocked: live.filter((s) => s.mode === 'block').length },
    href: '#/platform/shields',
    list: live.map((s) => ({ label: `${s.mode === 'block' ? '⛔' : '👁'} ${s.method === '*' ? '' : `${s.method} `}${s.path}`, n: Math.max(0, Math.round((Date.parse(s.endsAt) - now) / 60_000)), unit: 'min' as const })),
  };
}

/** main.ts: the gate reads the shields now and every 10 s. */
export function startShields(svc: CoreService, gate: ShieldGate = shieldGate): Promise<void> {
  return gate.start(svc.t);
}
