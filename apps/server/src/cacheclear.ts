// S-03b: a change made in one copy of the server clears what the other copies and the worker keep in memory (sessions,
// shops, settings, role rights, the control room's staff, tokens ended by « Se déconnecter », wrong passwords counted
// before a good one), so nobody goes on with an old role, plan or price until the caches end by themselves.
//   - A few words on Redis « pilotix:cacheclear »: what to forget, never the data itself; each copy reads the database
//     again. The team boards (late on purpose, 20 s) are not in it.
//   - Told once the change is saved. A copy never does its own word twice, and never passes on what it hears (no loop).
//   - Whatever the PROCESS_ROLE (two copies may both be `all`), on two Redis connections of its own.
//   - Redis away: the word is lost, each cache ends by itself after its few seconds (@pilotix/core › CACHE_MS), as before.
import { randomUUID } from 'node:crypto';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { rightsNews } from '@pilotix/core';
import IORedis from 'ioredis';
import { config } from './config';
import { CoreService } from './core.service';
import { forgetLogin, LIMIT_KEY, limitNews } from './limits';
import type { Bus } from './liverelay';

export const CACHE_CLEAR_CHANNEL = 'pilotix:cacheclear';

/** all: shops, settings, system accounts, sessions · sessions · rights: the roles' rights · revoked: this token ended ·
 *  login (S-05c): this counter of failed logins was cleared (its fingerprint, limits.ts) */
export type CacheClear = { k: 'all' } | { k: 'sessions' } | { k: 'rights' } | { k: 'login'; key: string } | { k: 'revoked'; jti: string; exp: number };

export function encodeClear(from: string, c: CacheClear): string {
  return JSON.stringify({ from, c });
}

/** A word read back; anything of another shape is dropped. */
export function decodeClear(raw: string): { from: string; c: CacheClear } | null {
  let m: { from?: unknown; c?: { k?: unknown; key?: unknown; jti?: unknown; exp?: unknown } | null } | null;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  const c = m?.c;
  if (typeof m?.from !== 'string' || !c || typeof c !== 'object') return null;
  if (c.k === 'all' || c.k === 'sessions' || c.k === 'rights') return { from: m.from, c: { k: c.k } };
  if (c.k === 'login' && typeof c.key === 'string' && LIMIT_KEY.test(c.key)) return { from: m.from, c: { k: 'login', key: c.key } };
  if (c.k === 'revoked' && typeof c.jti === 'string' && c.jti && c.jti.length <= 100 && typeof c.exp === 'number' && Number.isFinite(c.exp))
    return { from: m.from, c: { k: 'revoked', jti: c.jti, exp: c.exp } };
  return null;
}

/** Wires this process: its clears are told, the others' are done here. Returns what stops it. */
export function wireCacheClear(core: Pick<CoreService, 'tellCopies' | 'clearFromCopy'>, pub: Bus, sub: Bus, me: string = randomUUID()): () => void {
  const tell = (c: CacheClear) => {
    pub.publish(CACHE_CLEAR_CHANNEL, encodeClear(me, c)).catch(() => null);
  };
  const rights = () => tell({ k: 'rights' });
  const login = (key: string) => tell({ k: 'login', key });
  core.tellCopies = tell;
  rightsNews.changed = rights;
  limitNews.cleared = login;
  sub.on('message', (channel, message) => {
    if (channel !== CACHE_CLEAR_CHANNEL) return;
    const d = decodeClear(message);
    if (!d || d.from === me) return;
    if (d.c.k === 'login') forgetLogin(d.c.key);
    else core.clearFromCopy(d.c);
  });
  // never awaited, as the live relay: the start never hangs on Redis
  Promise.resolve(sub.subscribe(CACHE_CLEAR_CHANNEL)).catch(() => null);
  return () => {
    core.tellCopies = null;
    if (rightsNews.changed === rights) rightsNews.changed = null;
    if (limitNews.cleared === login) limitNews.cleared = null;
  };
}

/** In the website and in the worker (liverelay.ts › LiveRelayModule). No Redis: nothing runs, one copy only. */
@Injectable()
export class CacheClearLink implements OnModuleInit, OnModuleDestroy {
  private pub: IORedis | null = null;
  private sub: IORedis | null = null;
  private off: () => void = () => {};

  constructor(private readonly core: CoreService) {}

  onModuleInit() {
    if (!config.redisUrl) return;
    // with Redis away a word is dropped, never piled up in memory
    this.pub = new IORedis(config.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    this.sub = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
    // (the Doctor says « Redis arrêté »: not one more line every 2 seconds here)
    this.pub.on('error', () => null);
    this.sub.on('error', () => null);
    this.off = wireCacheClear(this.core, this.pub, this.sub);
  }

  onModuleDestroy() {
    this.off();
    this.pub?.disconnect();
    this.sub?.disconnect();
  }
}
