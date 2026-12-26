// Pilotix server: runs the shared core (all business rules) on PostgreSQL and exposes it over HTTP. One server hosts
// several shops, each in its own PostgreSQL schema (see packages/core/src/platform); the public links below also exist
// as /api/s/<shop>/… for every shop but the first (the old links without /s/… lead to shop #1).
//   POST /api/auth/login            → { token, session } (the e-mail tells which shop)
//   POST /api/platform/…            → the control room (Pilotix staff: shops, trials, payments, plans), see platform.ts
//   POST /api/rpc/:name             → runs one core action for the logged-in user (role checks in the core)
//   POST /api/hooks/orders/:channel → orders from a website / store (key in ?key= or x-webhook-key)
//   POST /api/hooks/cron            → courier status sync, called by an external scheduler (header x-webhook-key, or ?key=)
//   POST /api/hooks/courier/:id     → a courier's status change (ZR webhook, ?key= set when it was turned on)
//   GET|POST /api/hooks/meta        → Dellal: WhatsApp, Messenger and Instagram messages (Meta webhook)
//   POST /api/hooks/tiktok          → Dellal: TikTok messages (?key= or x-webhook-key: the Dellal verify token)
//   POST /api/hooks/sms             → Delivery AI agent: SMS gateway reports and SMS answers (?key= or x-webhook-key: the SMS hook key)
//   GET  /api/lp/:slug              → a product's landing page (public HTML); POST /api/lp/:slug/order, GET /api/lp/geo/:w, /api/lp/img/:id/:w.webp
//   POST /api/mcp (the site's /mcp)  → an AI assistant (Claude, ChatGPT) linked to a person's account, see mcp.ts
//   GET  /api/health
//   Socket.IO at /live              → "something changed" events for open screens
import 'reflect-metadata';
import { Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiModule } from './api';
import { keepAppBuilds, stopKeepingAppBuilds } from './appbuilds';
import { keepApiStats, newRequestId, stopKeepingApiStats, tagConsole, watchRequests } from './apistats';
import { keepCacheStats, stopKeepingCacheStats } from './cachestats';
import { config } from './config';
import { DoctorLogger, keepDoctor, stopKeepingDoctor, watchProcess, WORKER_DOCTOR_KEY } from './doctor';
import * as core from '@pilotix/core';
import { keepBothLock, stopBothLock } from './bothlock';
import { CoreModule, CoreService } from './core.service';
import { JobsModule } from './jobs';
import { keepOnlyWhatIsSaid } from './keeprule';
import { LiveRelayModule } from './liverelay';
import { keepLimits, stopKeepingLimits } from './limits';
import { guardPublicDoors, keepRateLimits, stopRateLimits } from './ratelimit';
import { LiveModule } from './live';
import { McpModule } from './mcp';
import { keepSealed } from './keychange';
import { startSecretBox } from './secretbox';
import { guardRequests, shieldGate, startShields } from './shields';
import { guardTrap, journalWriter, trapAlarm } from './trap';
import { startWorkerWatch, stopWorkerWatch } from './watchers';
import { waitForSite } from './workerwait';
import { keepZrShared, stopZrShared } from './zrshare';

/**
 * The login counters and the Doctor's errors and jobs, written down when the server stops (read back at the start: see
 * keepLimits and keepDoctor below).
 */
@Injectable()
class LimitsKeeper implements OnApplicationShutdown {
  async onApplicationShutdown() {
    await stopKeepingLimits();
    await stopKeepingDoctor();
    await stopKeepingApiStats();
    await stopKeepingAppBuilds();
    await stopKeepingCacheStats();
    await stopRateLimits();
    await shieldGate.stop();
    stopWorkerWatch();
    stopZrShared();
    stopBothLock();
  }
}

@Module({ imports: [CoreModule, LiveModule, LiveRelayModule, ApiModule, McpModule, JobsModule], providers: [LimitsKeeper] })
class AppModule {}

/** S-11a: the worker's Doctor lines, written down when it stops (its own key: never over the website's). */
@Injectable()
class WorkerKeeper implements OnApplicationShutdown {
  async onApplicationShutdown() {
    await stopKeepingDoctor();
    await stopKeepingCacheStats();
    stopZrShared();
    stopBothLock();
  }
}

/** S-11a: the worker process (PROCESS_ROLE=worker): the shops' core and the background jobs, no HTTP, no screens. */
@Module({ imports: [CoreModule, LiveRelayModule, JobsModule], providers: [WorkerKeeper] })
class WorkerModule {}

/** S-11a: PROCESS_ROLE=worker — the same code with the jobs only (the queue lives in Redis: REDIS_URL is needed). */
async function bootstrapWorker() {
  if (!config.redisUrl) throw new Error('PROCESS_ROLE=worker needs REDIS_URL (the jobs are planned and taken from Redis)');
  if (config.serverRole === 'all') {
    // SERVER_ROLE=all: the server's box runs the jobs (one box again, no update needed); this one stays up and does nothing
    new Logger('Pilotix').log('Worker at rest (SERVER_ROLE=all: the background jobs run in the server)');
    setInterval(() => undefined, 3_600_000);
    return;
  }
  // the database steps are the server's: no job before they are done
  await waitForSite(config.workerWaitsFor, (m) => new Logger('Pilotix').log(m));
  startSecretBox(process.env.DATA_KEY, process.env.DATA_KEY_OLD);
  const logger = new DoctorLogger();
  logger.setLogLevels(['error', 'warn', 'log']);
  watchProcess();
  // every 10 s (when something changed): the website's Doctor reads the jobs from this copy (S-11b)
  await keepDoctor(config.redisUrl, undefined, WORKER_DOCTOR_KEY, 10_000);
  // its caches' reads, added to the website's (S-03a)
  await keepCacheStats(config.redisUrl);
  // ZR's speed limits, one budget for both processes (S-11e1)
  await keepZrShared();
  // and what must run once at a time, whichever process runs it (S-11f)
  await keepBothLock();
  const app = await NestFactory.createApplicationContext(WorkerModule, { logger });
  app.enableShutdownHooks();
  new Logger('Pilotix').log('Worker ready (PROCESS_ROLE=worker: background jobs only, no HTTP port)');
}

async function bootstrap() {
  if (config.processRole === 'worker') return bootstrapWorker();
  // S-01: the second copy of the website starts once the first one answers (the database steps are done)
  await waitForSite(config.waitsForSite, (m) => new Logger('Pilotix').log(m), undefined, 'second copy');
  // the saved secrets (couriers' keys, tokens): sealed as they are written, opened as they are read (DATA_KEY)
  const sealing = startSecretBox(process.env.DATA_KEY, process.env.DATA_KEY_OLD);
  // the Doctor (control room) keeps every error and warning the server writes
  const logger = new DoctorLogger();
  logger.setLogLevels(['error', 'warn', 'log']);
  watchProcess();
  // and the lines written with console.* during a request carry its id too (S-15b)
  tagConsole();
  // every request gets a random id of its own (never the caller's): `x-request-id`, and `req=<id>` on its log lines
  const adapter = new FastifyAdapter({ trustProxy: config.trustProxy as any, bodyLimit: 5 * 1024 * 1024, genReqId: newRequestId, requestIdHeader: false });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    logger,
    rawBody: true, // Meta webhooks are signed over the raw body
  });
  // the request id and the time and result of every request, per route and per day (S-15b, apistats.ts)
  watchRequests(app.getHttpAdapter().getInstance());
  // an answer that does not say how long it may be kept is kept by nobody, Cloudflare included (S-02a, keeprule.ts)
  keepOnlyWhatIsSaid(app.getHttpAdapter().getInstance());
  // what anyone can send without being logged in stays small: logins and sign-ups, landing page forms, webhooks
  // (the rest — the app's own actions, its pictures and imports — keeps the 5 MB above)
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRoute', (route: { url?: string; bodyLimit?: number }) => {
      const url = String(route.url ?? '');
      if (/^\/api\/(auth|platform\/auth)\//.test(url)) route.bodyLimit = 64 * 1024;
      // a photo an assistant sends for a product (mcp.ts › photo): the file itself, 15 MB at most (and a little room)
      else if (/^\/api\/mcp\/upload\//.test(url)) route.bodyLimit = 16 * 1024 * 1024;
      // an AI assistant's link and its sign-in door (mcp.ts): short messages only
      else if (/^\/api\/mcp(\/|$)/.test(url)) route.bodyLimit = 256 * 1024;
      else if (/^\/api\/(s\/[^/]+\/)?lp\//.test(url)) route.bodyLimit = 64 * 1024;
      else if (/^\/api\/(s\/[^/]+\/)?hooks\//.test(url)) route.bodyLimit = 1024 * 1024;
      // a planned post's video comes in pieces of 8 MB (CM AI agent › Planner)
      else if (/^\/api\/(s\/[^/]+\/)?cm\/video\//.test(url)) route.bodyLimit = 9 * 1024 * 1024;
    })
    // and what a request carries is counted before anything checks it: a list of millions of tiny items fits in 5 MB,
    // and checking each of them one by one would fill the memory (core.inputTooBig)
    .addHook('preValidation', async (req: { body?: unknown }, reply: any) => {
      if (!req.body || typeof req.body !== 'object' || Buffer.isBuffer(req.body)) return;
      const big = core.inputTooBig(req.body);
      if (big) return reply.code(413).send({ statusCode: 413, error: 'Payload Too Large', message: big });
    });
  // the pieces of a planned post's video arrive as they are (bytes, not JSON): PUT /api/cm/video/…
  app
    .getHttpAdapter()
    .getInstance()
    .addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 9 * 1024 * 1024 }, (_req: unknown, body: Buffer, done: (e: Error | null, b?: Buffer) => void) => done(null, body));
  // and a photo an assistant sends for a product (POST /api/mcp/upload/…, mcp.ts › photo): the file as it is (its
  // route's own limit above, 16 MB; anywhere else the server's 5 MB)
  app
    .getHttpAdapter()
    .getInstance()
    .addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer' }, (_req: unknown, body: Buffer, done: (e: Error | null, b?: Buffer) => void) => done(null, body));
  app.setGlobalPrefix('api');
  // the backup door (direct.<platform>) asks the main address whether it answers again (web lib/door.ts): one more origin
  const origins = [...config.corsOrigins];
  try {
    const host = new URL(config.publicUrl).hostname;
    if (host && origins.includes(`https://${host}`) && !origins.includes(`https://direct.${host}`)) origins.push(`https://direct.${host}`);
  } catch {
    /* no public address (development): as configured */
  }
  // trap alarm (P1-01, trap.ts): a fake key or a fake address from a downloaded copy answers « not found » first, and the
  // Doctor raises its alarm with the address
  trapAlarm.setWriter(journalWriter(app.get(CoreService).t));
  guardTrap(app.getHttpAdapter().getInstance());
  // Pilotix shield (P1-00, shields.ts): a door switched off from the control room answers 503 here, right after the
  // request id's hook, before the body is read and before any route runs
  guardRequests(app.getHttpAdapter().getInstance(), undefined, origins);
  // then the public pages, their pictures and the webhooks: above their limits, 429 before the body is read (S-04c,
  // ratelimit.ts; the numbers: @pilotix/shared › DOOR_RATE_LIMITS)
  guardPublicDoors(app.getHttpAdapter().getInstance(), origins);
  // the phone app's renewed session comes back in a header the page must be able to read (P1-07c, core appsession.ts)
  app.enableCors({ origin: origins, credentials: true, exposedHeaders: [core.APP_SESSION.header] });
  app.enableShutdownHooks();
  // the failed logins counted before an update still count after it
  await keepLimits(config.redisUrl);
  // and the Doctor's last 24 h of errors and the jobs' last runs too (S-15a)
  // a website with PROCESS_ROLE=web writes them every 10 s: the worker and the other copies read them (S-05b)
  await keepDoctor(config.redisUrl, undefined, undefined, config.processRole === 'web' ? 10_000 : 60_000);
  // and the API's counts per route and per day (S-15b)
  await keepApiStats(config.redisUrl);
  // and which phone app each login session has (R-07b)
  await keepAppBuilds(config.redisUrl);
  // and what each small memory cache answers (S-03a)
  await keepCacheStats(config.redisUrl);
  // the landing pages' rate limits, shared by every copy of the server (S-04a)
  await keepRateLimits(config.redisUrl);
  // ZR's speed limits, one budget for both processes, and the red alerts when the worker is silent (S-11e1; one process:
  // neither does anything)
  await keepZrShared();
  // and what must run once at a time, whichever process runs it (S-11f)
  await keepBothLock();
  startWorkerWatch(app.get(CoreService));
  // the live shields, read now and every 10 s
  await startShields(app.get(CoreService));
  await app.listen(config.port, '0.0.0.0');
  new Logger('Pilotix').log(`Server ready on port ${config.port}`);
  // R-11a: a planned change of JWT_SECRET is going on (or its two lines are wrong: the Doctor keeps the warning)
  const { key: oldKey, why } = config.oldLoginKey;
  if (oldKey) new Logger('Logins').log(`JWT_SECRET_OLD still reads the logins made before the change, until ${new Date(oldKey.untilMs).toISOString()}`);
  else if (why) new Logger('Logins').warn(`JWT_SECRET_OLD is not used: ${why}`);
  // what was saved readable before (an older version, no DATA_KEY yet), or sealed with the old key during its change
  // (R-11b): sealed now, in the background
  if (sealing) keepSealed(app.get(CoreService).t);
}

bootstrap();
