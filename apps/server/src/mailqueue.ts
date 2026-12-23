import { Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as core from '@pilotix/core';
import { type Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import IORedis, { type RedisOptions } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { config } from './config';
import { doctorState, setMailProbe } from './doctor';
import { type Mail, MailMaybeSent, mailForGood, sendMail } from './mail';
import { MAIL_PAUSES, oldestWait } from './queuewait';
import { openSealed } from './secretbox';

/**
 * R-02: every e-mail is saved in Redis first, then sent from there: 5 tries over about an hour. Before, it left once,
 * straight from the request: the mail server away for a minute, and a reset link or an invitation was lost.
 *
 *  - Never twice: an e-mail is claimed in Redis just before its text goes out. A try cut after that point (the mail server
 *    never said « received », the server stopped) may have arrived: it is not sent again, the Doctor says so.
 *  - Given up: a line in the Doctor (« Tâches en échec »), its address masked. The e-mail itself is not kept.
 *  - The e-mail waits sealed (DATA_KEY): a copy of Redis alone shows no reset link.
 *  - Both processes send (PROCESS_ROLE web and worker): one of them stopped holds no e-mail, not even « the worker is
 *    stopped ». A job is one process's at a time.
 *  - Redis away or not configured: sent at once, in the background, with one try, as before. Nothing is asked of a Redis
 *    that is not there (it would write the e-mail once back, and it would leave twice); one that stops answering in the
 *    middle of the saving may have it all the same: the e-mail is marked « gone », and its copy is dropped, by the other
 *    process too (S-11f): the mark and a try's claim are the same key, the first one wins. Already claimed: the queue has
 *    it, it is not sent here. Redis back after a cut: what was saved before waits a little, for the marks to arrive.
 *    Left open: Redis silent for the sender alone, longer than the mark is waited for, or the sender killed before its mark
 *    is written: the e-mail can then leave twice (a warning in the log for the first).
 *
 * Not here: the control room's login code (platform.ts), waited for on purpose so the person is told when it cannot leave.
 */
export const MAIL_QUEUE = 'pilotix-mails';

export type MailKind = 'reset' | 'verify' | 'signup' | 'password' | 'twostep' | 'stafftotp' | 'referral' | 'invite' | 'added' | 'receipt' | 'reward' | 'answer' | 'reminder' | 'quality' | 'coach' | 'ai-limit' | 'courier-watch' | 'alert';
interface MailJob {
  kind: MailKind;
  /** the e-mail (JSON), sealed */
  mail: string;
  /** useless after this time (a link that no longer opens): not sent */
  until?: number;
}

const log = new Logger('Mail');
/** Redis does not answer: the e-mail is sent without it (nobody waits for this). */
const SAVE_MS = 5000;
/** A stop does not wait longer than this for the e-mails leaving. */
const STOP_MS = 5000;
/** The claim outlives every try. */
const CLAIM_S = 86_400;
const GONE = 'gone';
/** The mark is waited for this long before the e-mail leaves without the queue. */
const MARK_MS = 1000;
/** After a cut, the marks of the other process arrive within this time (ioredis tries again every 2 s at most). */
const BACK_MS = 5000;
/** A try found the mark at the last moment. */
class SentAside extends Error {}
const claimKey = (id: string) => `pilotix:mail:claim:${id}`;

let conns: IORedis[] = [];
let queue: Queue<MailJob> | null = null;
let worker: Worker<MailJob> | null = null;
/** the connection that saves, and one that waits for Redis to be back */
let save: IORedis | null = null;
let patient: IORedis | null = null;
/** sent without the queue, though Redis may have them too (ids; for as long as this process lives) */
const gone = new Set<string>();
let pauses: readonly number[] = MAIL_PAUSES;
let awayAt = 0;
/** when Redis was last back (or first there) */
let backAt = 0;

/** One line a minute while Redis is away. */
function away(why: string) {
  if (Date.now() - awayAt < 60_000) return;
  awayAt = Date.now();
  log.warn(`redis: ${why}`);
}

/** Redis answers now, or within `ms` (a start, a short cut). */
async function ready(c: IORedis, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; c.status !== 'ready'; await new Promise((r) => setTimeout(r, 50))) if (Date.now() >= end || c.status === 'end') return false;
  return true;
}

/** `opts`: for the tests (shorter pauses; a process that only saves). */
export function startMails(redisUrl: string | undefined, opts: { pauses?: readonly number[]; works?: boolean } = {}): void {
  if (!redisUrl || queue) return;
  pauses = opts.pauses ?? MAIL_PAUSES;
  const open = (o: RedisOptions) => {
    const c = new IORedis(redisUrl, o);
    c.on('error', (e: Error) => away(e.message));
    conns.push(c);
    return c;
  };
  const s = (save = open({ maxRetriesPerRequest: 1, enableOfflineQueue: false }));
  s.on('ready', () => (backAt = Date.now()));
  patient = open({ maxRetriesPerRequest: null });
  const q = (queue = new Queue<MailJob>(MAIL_QUEUE, { connection: s }));
  q.on('error', (e) => away(e.message));
  setMailProbe(async () => {
    const c = await q.getJobCounts('waiting', 'active', 'delayed');
    return { name: 'mails', waiting: c.waiting ?? 0, active: c.active ?? 0, delayed: c.delayed ?? 0, oldestWaitMs: c.waiting ? await oldestWait(q, doctorState.startedAt) : null };
  });
  if (opts.works === false) return;
  const w = (worker = new Worker<MailJob>(MAIL_QUEUE, (job) => work(job, s), {
    connection: open({ maxRetriesPerRequest: null }),
    concurrency: 5,
    // cut by restarts: taken up again (the claim keeps it from leaving twice)
    maxStalledCount: 5,
    stalledInterval: 10_000,
    settings: { backoffStrategy: (made) => pauses[Math.min(made, pauses.length) - 1] },
  }));
  w.on('error', (e) => away(e.message));
  w.on('failed', (job, e) => {
    if (!job) return givenUp('alert', e.message, 1, 'an e-mail');
    if (job.finishedOn || job.attemptsMade >= (job.opts.attempts ?? 1)) return givenUp(job.data.kind, e.message, job.attemptsMade);
    log.warn(`${job.data.kind} e-mail: ${e.message} (try ${job.attemptsMade}, again soon)`);
  });
}

export async function stopMails(): Promise<void> {
  const [w, q, cs] = [worker, queue, conns];
  worker = queue = save = patient = null;
  conns = [];
  setMailProbe(null);
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([w?.close(), new Promise((r) => (timer = setTimeout(r, STOP_MS)))]).catch(() => null);
  clearTimeout(timer);
  await q?.close().catch(() => null);
  for (const c of cs) c.disconnect();
}

function givenUp(kind: MailKind, why: string, tries: number, what = `${kind} e-mail`) {
  doctorState.mailFailed(kind, why, tries);
  log.error(`${what} given up after ${tries} ${tries === 1 ? 'try' : 'tries'}: ${why}`);
}

/**
 * Sends an e-mail without making anyone wait for the mail server: returns once it is saved (or, without Redis, once it
 * was tried). Never throws. `null` (nothing to send) is fine.
 */
export async function queueMail(kind: MailKind, m: Mail | null, opts: { until?: number } = {}): Promise<void> {
  if (!m) return;
  if (await saved(kind, m, opts.until)) return;
  await sendMail(m).catch((e) => givenUp(kind, String(e?.message ?? e), 1));
}

async function saved(kind: MailKind, m: Mail, until?: number): Promise<boolean> {
  const [q, s, p] = [queue, save, patient];
  if (!q || !s) return false;
  if (!(await ready(s, SAVE_MS))) {
    away('no answer: e-mail sent without the queue');
    return false;
  }
  const id = `m-${randomUUID()}`;
  let timer: NodeJS.Timeout | undefined;
  try {
    const writing = q.add(
      kind,
      { kind, mail: core.sealString(JSON.stringify(m)), ...(until ? { until } : {}) },
      { jobId: id, attempts: pauses.length + 1, backoff: { type: 'mail' }, removeOnComplete: true, removeOnFail: true },
    );
    writing.catch(() => null);
    await Promise.race([writing, new Promise((_, no) => (timer = setTimeout(() => no(new Error('no answer')), SAVE_MS)))]);
    return true;
  } catch (e: any) {
    // Redis may have it all the same, now or once back: its copy must not leave too
    if (await taken(id, p)) return true;
    gone.add(id);
    away(`${e?.message ?? e}: e-mail sent without the queue`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Marks an e-mail as sent without the queue; true when a try of the queue already claimed it (then it is the queue's). */
async function taken(id: string, p: IORedis | null): Promise<boolean> {
  if (!p) return false;
  let late = false;
  const mark = p.set(claimKey(id), GONE, 'EX', CLAIM_S, 'NX').then(
    (r) => {
      if (r === null && late) log.warn('redis: an e-mail sent without the queue may have left from the queue too');
      return r === null;
    },
    () => false,
  );
  let timer: NodeJS.Timeout | undefined;
  const r = await Promise.race([mark, new Promise<false>((ok) => (timer = setTimeout(() => ok(false), MARK_MS)))]);
  clearTimeout(timer);
  late = !r;
  return r;
}

async function work(job: Job<MailJob>, redis: IORedis): Promise<void> {
  const { until } = job.data;
  const key = claimKey(job.id!);
  const wait = backAt + BACK_MS - Date.now();
  if (job.timestamp < backAt && wait > 0) await new Promise((r) => setTimeout(r, wait));
  if (gone.has(job.id!) || (await redis.get(key)) === GONE) return;
  if (until && Date.now() >= until) throw new UnrecoverableError('Trop tard : le lien de cet e-mail ne marche plus');
  let m: Mail;
  try {
    m = JSON.parse(openSealed(job.data.mail));
  } catch {
    throw new UnrecoverableError('E-mail illisible (DATA_KEY changée ?)');
  }
  let mine = false;
  try {
    await sendMail(m, {
      id: job.id!,
      beforeText: async () => {
        mine = (await redis.set(key, '1', 'EX', CLAIM_S, 'NX')) === 'OK';
        if (!mine && (await redis.get(key)) === GONE) throw new SentAside();
        if (!mine) throw new MailMaybeSent('un essai coupé juste avant la réponse');
      },
    });
  } catch (e: any) {
    if (e instanceof SentAside) return;
    const why = String(e?.message ?? e);
    if (e instanceof MailMaybeSent) throw new UnrecoverableError(`Peut-être déjà arrivé, pas renvoyé : ${why}`);
    // the mail server said no: nothing left, the next try may claim it again
    if (mine) await redis.del(key).catch(() => null);
    if (mailForGood(e)) throw new UnrecoverableError(why);
    const pause = pauses[job.attemptsMade];
    if (until && pause !== undefined && Date.now() + pause >= until) throw new UnrecoverableError(`${why} (le lien ne marcherait plus au prochain essai)`);
    throw e;
  }
}

@Injectable()
class MailQueue implements OnModuleInit, OnModuleDestroy {
  onModuleInit() {
    startMails(config.redisUrl);
  }
  onModuleDestroy() {
    return stopMails();
  }
}

@Module({ providers: [MailQueue] })
export class MailQueueModule {}
