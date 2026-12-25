import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import IORedis from 'ioredis';
import type { LiveEvent, ProcessRole } from '@pilotix/core';
import { CacheClearLink } from './cacheclear';
import { config } from './config';
import { CoreService } from './core.service';
import { DOCTOR_CMD_CHANNEL, resolveFromPeer } from './doctor';

/**
 * S-11b: the website and the worker (PROCESS_ROLE=web / worker, S-11a) as one for the screens and the Doctor.
 *
 *  - a job's live update (`CoreService.emitLive` in the worker: a new order from a sheet, a parcel moved by the courier
 *    sync…) goes through Redis to the website, which sends it to the shop's screens over Socket.IO (live.ts), as if it
 *    happened there;
 *  - S-05a: with 2+ copies of the website, a change made on one copy goes the same way to the screens connected to the
 *    others. A copy never does its own word twice, and never passes on what it hears (no loop);
 *  - « Résolu » pressed in the Doctor (doctor.ts › dismissDoctor) is done in the other process too.
 *
 * PROCESS_ROLE unset (`all`): nothing here runs, the live updates stay in the process as before.
 */
export const LIVE_CHANNEL = 'pilotix:live';

/** The smallest a pub/sub connection needs (ioredis; a test gives its own). */
export interface Bus {
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(...channels: string[]): Promise<unknown>;
  on(event: 'message', fn: (channel: string, message: string) => void): unknown;
}

/** Every type of `LiveEvent`: one missing here does not compile. */
const EVERY_TYPE: Record<LiveEvent['type'], true> = { order: true, orderNote: true, orders: true, presence: true, chat: true, sav: true, stock: true, settings: true, inbox: true, rdv: true, lead: true };
const LIVE_TYPES = new Set(Object.keys(EVERY_TYPE));

/** `from`: the process that says it (its own word comes back to it too, and is left aside). */
export function encodeLive(shopId: number, e: LiveEvent, from?: string): string {
  return JSON.stringify({ from, shop: shopId, e });
}

/** A message read back: a shop (a whole number above 0) and an event of a known type; anything else is dropped. */
export function decodeLive(raw: string): { from?: string; shop: number; e: LiveEvent } | null {
  let m: { from?: unknown; shop?: unknown; e?: unknown };
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  const shop = m?.shop;
  const e = m?.e as LiveEvent | undefined;
  if (typeof shop !== 'number' || !Number.isSafeInteger(shop) || shop <= 0) return null;
  if (!e || typeof e !== 'object' || !LIVE_TYPES.has(e.type)) return null;
  return { from: typeof m.from === 'string' ? m.from : undefined, shop, e };
}

/**
 * Wires one process. Every live update made here is published. web: those of the worker and of the other copies of the
 * website are given to this process's listeners (the Socket.IO gateway); the worker has no screens and listens to none.
 * Both: « Résolu » from the other process is done here. Returns what to stop.
 */
export async function wireRelay(
  core: Pick<CoreService, 'onLive' | 'emitLive'>,
  role: ProcessRole,
  pub: Bus,
  sub: Bus,
  onResolve: (raw: string) => unknown = (raw) => resolveFromPeer(raw, role),
  me: string = randomUUID(),
): Promise<() => void> {
  if (role === 'all') return () => {};
  // an update heard from another process is being given to the listeners here (emitLive calls them at once, never later)
  let heard = false;
  const gone = core.onLive((shopId, e) => {
    if (!heard) pub.publish(LIVE_CHANNEL, encodeLive(shopId, e, me)).catch(() => null);
  });
  sub.on('message', (channel, message) => {
    if (channel === LIVE_CHANNEL && role === 'web') {
      const d = decodeLive(message);
      if (!d || d.from === me) return;
      heard = true;
      try {
        core.emitLive(d.shop, d.e);
      } finally {
        heard = false;
      }
    } else if (channel === DOCTOR_CMD_CHANNEL) {
      Promise.resolve(onResolve(message)).catch(() => null);
    }
  });
  // never awaited: with Redis away at the start the subscription waits for it (ioredis subscribes again at each
  // reconnection) and the process starts anyway (S-11b review: the website must never hang on it)
  Promise.resolve(sub.subscribe(...(role === 'web' ? [LIVE_CHANNEL, DOCTOR_CMD_CHANNEL] : [DOCTOR_CMD_CHANNEL]))).catch(() => null);
  return () => void gone();
}

@Injectable()
export class LiveRelay implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('LiveRelay');
  private pub: IORedis | null = null;
  private sub: IORedis | null = null;
  private off: () => void = () => {};

  constructor(private readonly core: CoreService) {}

  async onModuleInit() {
    const role = config.processRole;
    if (role === 'all' || !config.redisUrl) return;
    // a live update is a small « refresh » ping: with Redis away it is dropped, never piled up in memory
    this.pub = new IORedis(config.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    this.sub = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
    this.pub.on('error', (e) => this.log.warn(`redis (publish): ${e.message}`));
    this.sub.on('error', (e) => this.log.warn(`redis (listen): ${e.message}`));
    this.off = await wireRelay(this.core, role, this.pub, this.sub);
    this.log.log(`PROCESS_ROLE=${role}: ${role === 'web' ? 'the live updates of the worker and of the other copies reach the screens here' : 'live updates sent to the website'} (Redis)`);
  }

  onModuleDestroy() {
    this.off();
    this.pub?.disconnect();
    this.sub?.disconnect();
  }
}

// CacheClearLink (S-03b): a cache cleared in one copy is cleared in the others, whatever the role
@Module({ providers: [LiveRelay, CacheClearLink] })
export class LiveRelayModule {}
