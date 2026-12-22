import { Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as core from '@pilotix/core';
import { type Job, type JobsOptions, Queue, Worker } from 'bullmq';
import IORedis, { type RedisOptions } from 'ioredis';
import { config } from './config';
import { CoreService, intake, ShopRef } from './core.service';
import { doctorState, setHookProbe } from './doctor';
import { oldestWait } from './queuewait';

/**
 * S-11c: what Meta, TikTok, the couriers and the SMS gateway send (messages, comments, lead forms, statuses…) is saved in
 * Redis first, answered 200, then worked from there, with retries. Before, it was worked in the request's background: a restart in the middle lost
 * it (Meta had its 200 and never sent it again).
 *
 *  - `pilotix-hooks`: one job per shop and kind of a webhook. An item that failed for a passing reason (the database
 *    away…) is tried again, alone, HOOK_TRIES times over about 17 minutes; one the core refuses is logged and left, as
 *    before. A job cut by a restart is worked again whole: every action knows an id it has already seen (S-12c).
 *  - `pilotix-couriers`: the couriers' « a parcel changed », apart: reading a parcel at the courier can take minutes, and
 *    must never hold a customer's message. Every try reads the courier again, so none does anything twice (S-12b).
 *  - `pilotix-answers`: Dellal's answer to a message, 2 s after it (once the customer stops typing). Another try only when
 *    the cut one had not acted yet (core › answerActed): never two answers, never two orders.
 *
 * The jobs run where the background jobs run (PROCESS_ROLE all or worker, S-11a). Redis away or not configured: worked in
 * the request's background, once, as before; a courier's or SMS call is worked before its answer, so a failure makes the
 * sender send it again, as before.
 */
export const HOOK_QUEUE = 'pilotix-hooks';
export const COURIER_QUEUE = 'pilotix-couriers';
export const ANSWER_QUEUE = 'pilotix-answers';

export type HookKind = 'incoming' | 'comments' | 'commentChanges' | 'statuses' | 'leads' | 'edits' | 'adIssues' | 'echoes' | 'sms' | 'courier';
export interface HookJob {
  shop: number;
  kind: HookKind;
  list: any[];
  /** came by a shop's own public link: worked on the public pages' connections, as the request itself */
  pub?: boolean;
}
export interface AnswerJob {
  shop: number;
  conv: number;
  msg: number;
  pub?: boolean;
}

/**
 * How long a kind waits before it is worked.
 *  - echoes, a reply written outside Pilotix: Pilotix's own sending has written its message by then (its copy from Meta is
 *    told apart), and the customer's message sent just before it has arrived;
 *  - commentChanges, a comment hidden or deleted on Facebook: Pilotix's own « Masquer » is written first, so it is never
 *    taken for one made on Facebook.
 */
export const HOOK_WAIT_MS: Partial<Record<HookKind, number>> = { echoes: 4000, commentChanges: 5000 };
/** Dellal answers once the customer stops typing. */
export const ANSWER_WAIT_MS = 2000;
/** 2 s, 4 s, 8 s… : about 17 minutes in all. */
const HOOK_TRIES = 10;
const ANSWER_TRIES = 3;
/** Redis does not answer: the webhook is worked at once instead (Meta waits for its 200). */
const SAVE_MS = 2000;
/** A stop does not wait longer than this for the work in progress: it is taken up again at the start. */
const STOP_MS = 5000;
/** The failed ones are kept a week (the customers' words are in them), the done ones not at all. */
const KEPT_S = 7 * 86_400;
const KEPT: JobsOptions = { removeOnComplete: true, removeOnFail: { age: KEPT_S, count: 1000 } };
/** A job cut by this many restarts in a row is given up (BullMQ's own limit is 1: two updates close together). */
const CUTS = 5;
/** The work of a process that died is looked for this often (BullMQ: 30 s, so a customer could wait a minute). */
const LOOK_MS = 10_000;

/** The items of a webhook for one shop, as jobs (none for an empty list). */
export function hookJobs(ref: ShopRef, lists: Partial<Record<HookKind, any[]>>, pub = false): HookJob[] {
  return (Object.entries(lists) as Array<[HookKind, any[]]>).filter(([, list]) => list.length > 0).map(([kind, list]) => ({ shop: ref.shop.id, kind, list, ...(pub ? { pub } : {}) }));
}

/** Two items of the same customer keep their order: when the first has to wait, so do the next ones. */
const whose = (x: any): string | null => (x?.externalId ? `${x.channel}:${x.externalId}` : null);

@Injectable()
export class HookQueue implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Webhooks');
  private conns: IORedis[] = [];
  private hooks?: Queue<HookJob>;
  private couriers?: Queue<HookJob>;
  private answers?: Queue<AnswerJob>;
  private workers: Worker[] = [];
  /** Dellal: newest message per conversation and the answer running for it (per shop). */
  private readonly latest = new Map<string, number>();
  private readonly running = new Map<string, Promise<unknown>>();
  /** CM AI agent: one answer at a time per shop (comments arrive in bursts under an ad). */
  private readonly cmQueues = new Map<number, Promise<unknown>>();
  private awayAt = 0;

  constructor(private readonly core: CoreService) {}

  onModuleInit() {
    this.start(config.redisUrl, core.roleParts(config.processRole).jobs);
  }

  /** `works`: this process works the jobs too (else it only saves them for the worker). */
  start(redisUrl: string | undefined, works: boolean) {
    if (!redisUrl) return;
    const open = (o: RedisOptions) => {
      const c = new IORedis(redisUrl, o);
      c.on('error', (e: Error) => this.away(e.message));
      this.conns.push(c);
      return c;
    };
    // saving: said within SAVE_MS when Redis is away
    const save = open({ maxRetriesPerRequest: 1, enableOfflineQueue: false });
    this.hooks = new Queue<HookJob>(HOOK_QUEUE, { connection: save });
    this.couriers = new Queue<HookJob>(COURIER_QUEUE, { connection: save });
    this.answers = new Queue<AnswerJob>(ANSWER_QUEUE, { connection: save });
    for (const q of [this.hooks, this.couriers, this.answers]) q.on('error', (e) => this.away(e.message));
    // S-11d: the Doctor shows each queue's backlog (in the website too: it reads the same queues)
    const read = [
      ['hooks', this.hooks],
      ['couriers', this.couriers],
      ['answers', this.answers],
    ] as const;
    setHookProbe(() =>
      Promise.all(
        read.map(async ([name, q]) => {
          const c = await q.getJobCounts('waiting', 'active', 'delayed');
          return { name, waiting: c.waiting ?? 0, active: c.active ?? 0, delayed: c.delayed ?? 0, oldestWaitMs: c.waiting ? await oldestWait(q, doctorState.startedAt) : null };
        }),
      ),
    );
    if (!works) return;
    const take = open({ maxRetriesPerRequest: null });
    this.workers = [
      new Worker<HookJob>(HOOK_QUEUE, (job) => this.hookJob(job), { connection: take, concurrency: 25, maxStalledCount: CUTS, stalledInterval: LOOK_MS }),
      new Worker<HookJob>(COURIER_QUEUE, (job) => this.hookJob(job), { connection: take, concurrency: 25, maxStalledCount: CUTS, stalledInterval: LOOK_MS }),
      // an answer waits for the AI: many at once, so a slow one never holds another customer's
      new Worker<AnswerJob>(ANSWER_QUEUE, (job) => this.answerJob(job), { connection: take, concurrency: 30, maxStalledCount: CUTS, stalledInterval: LOOK_MS }),
    ];
    // Redis forgets the old given-up ones only when a new one comes: done at each start too
    for (const q of [this.hooks, this.couriers, this.answers]) void q.clean(KEPT_S * 1000, 1000, 'failed').catch(() => null);
    for (const w of this.workers) {
      w.on('error', (e) => this.away(e.message));
      w.on('failed', (job, e) => {
        if (!job) {
          doctorState.hookFailed(w.name === ANSWER_QUEUE ? 'answer' : w.name === COURIER_QUEUE ? 'courier' : 'message', null, e.message, 1);
          return this.log.error(`${w.name}: ${e.message}`);
        }
        const last = job.attemptsMade >= (job.opts.attempts ?? 1) || !!job.finishedOn;
        const what = `[shop ${job.data.shop}] ${w.name !== ANSWER_QUEUE ? (job.data as HookJob).kind : `answer in conversation ${(job.data as AnswerJob).conv}`}`;
        if (last) void this.givenUp(w.name === ANSWER_QUEUE ? 'answer' : (job.data as HookJob).kind, job.data.shop, e.message, job.attemptsMade);
        if (last) this.log.error(`${what} given up after ${job.attemptsMade} tries: ${e.message}`);
        else this.log.warn(`${what}: ${e.message} (try ${job.attemptsMade}, again soon)`);
      });
    }
  }

  /** S-11d: kept in the Doctor with its shop, its reason and its tries. */
  private async givenUp(kind: HookKind | 'answer', shop: number, why: string, tries: number) {
    // the number is enough when the shop cannot be read (the database away)
    const slug = await this.core.shop({ id: shop }).then((r) => r?.shop.slug, () => null);
    doctorState.hookFailed(kind, slug ?? `shop-${shop}`, why, tries);
  }

  /** One line a minute while Redis is away. */
  private away(why: string) {
    if (Date.now() - this.awayAt < 60_000) return;
    this.awayAt = Date.now();
    this.log.warn(`redis: ${why}`);
  }

  async onModuleDestroy() {
    setHookProbe(null);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(this.workers.map((w) => w.close())), new Promise((r) => (timer = setTimeout(r, STOP_MS)))]).catch(() => null);
    clearTimeout(timer);
    await Promise.all([this.hooks?.close(), this.couriers?.close(), this.answers?.close()]).catch(() => null);
    for (const c of this.conns) c.disconnect();
  }

  /** Written in Redis (all of them or none), or false: not configured, away, or too slow. */
  private async saved(write: (() => Promise<Job | Job[]>) | null): Promise<boolean> {
    if (!write) return false;
    let timer: NodeJS.Timeout | undefined;
    let late = false;
    try {
      const writing = write();
      // Redis answered after all, once the work was done without it: taken back
      writing.then((j) => late && [j].flat().forEach((x) => void x.remove().catch(() => null))).catch(() => null);
      await Promise.race([writing, new Promise((_, no) => (timer = setTimeout(() => no(new Error('no answer')), SAVE_MS)))]);
      return true;
    } catch (e: any) {
      late = true;
      this.away(`${e?.message ?? e}: worked without the queue`);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------------------------------------------------------------- taking a webhook
  /** A webhook's jobs in their queue, all or none (one webhook is all couriers' or none of it is). */
  private put(jobs: HookJob[]): Promise<boolean> {
    const q = jobs[0].kind === 'courier' ? this.couriers : this.hooks;
    return this.saved(q ? () => q.addBulk(jobs.map((data) => ({ name: data.kind, data, opts: { ...KEPT, attempts: HOOK_TRIES, backoff: { type: 'exponential', delay: 2000 }, delay: HOOK_WAIT_MS[data.kind] ?? 0 } }))) : null);
  }

  /**
   * A courier's or the SMS gateway's call: saved, or (Redis away) worked now, before the answer. A passing failure is then
   * thrown: the sender gets an error and sends it again, so nothing is lost.
   */
  async takeOrWork(jobs: HookJob[]): Promise<void> {
    if (!jobs.length || (await this.put(jobs))) return;
    for (const j of jobs) {
      const left = await this.work(j, { again: false, last: true });
      if (left.length) throw new Error(`[shop ${j.shop}] ${j.kind}: ${left[0].why}`);
    }
  }

  /** Saves a webhook's items; the caller answers 200 after it. */
  async take(jobs: HookJob[]): Promise<void> {
    if (!jobs.length || (await this.put(jobs))) return;
    for (const j of jobs) {
      const go = () =>
        void this.work(j, { again: false, last: true })
          .then((left) =>
            left.forEach((x) => {
              this.log.warn(`[shop ${j.shop}] ${j.kind} lost: ${x.why}`);
              void this.givenUp(j.kind, j.shop, x.why, 1);
            }),
          )
          .catch((e: any) => {
            // the shop itself could not be read (the database away too): the whole webhook is lost
            this.log.warn(`[shop ${j.shop}] ${j.kind}: ${e?.message ?? e}`);
            void this.givenUp(j.kind, j.shop, String(e?.message ?? e), 1);
          });
      const wait = HOOK_WAIT_MS[j.kind];
      if (wait) setTimeout(go, wait);
      else go();
    }
  }

  private async shopOf(id: number, pub?: boolean): Promise<ShopRef | null> {
    const ref = await this.core.shop({ id });
    if (!ref || ref.shop.status !== 'active') return null;
    return pub ? this.core.forPublic(ref) : ref;
  }

  private async hookJob(job: Job<HookJob>) {
    const left = await this.work(job.data, { again: job.attemptsStarted > 1, last: job.attemptsMade + 1 >= (job.opts.attempts ?? 1) });
    if (!left.length) return;
    // only what is left is tried again
    if (left.length < job.data.list.length) await job.updateData({ ...job.data, list: left.map((x) => x.item) });
    throw new Error(`${left.length} not done: ${left[0].why}`);
  }

  /**
   * Works a job's items one after the other. Gives back those to try again (a passing failure), with why. `again`: an
   * earlier try was cut or failed. `last`: no try after this one.
   */
  async work(j: HookJob, t: { again: boolean; last: boolean }): Promise<Array<{ item: any; why: string }>> {
    const ref = await this.shopOf(j.shop, j.pub);
    if (!ref) return [];
    const session = await this.core.systemSession(ref);
    const left: Array<{ item: any; why: string }> = [];
    const waits = new Set<string>();
    for (const item of j.list) {
      const who = whose(item);
      if (who && waits.has(who)) {
        left.push({ item, why: 'after the one before it' });
        continue;
      }
      try {
        await this.item(ref, session, j, item, t);
      } catch (e: any) {
        const why = String(e?.message ?? e);
        if (core.hookRefused(e)) {
          // a boutique whose plan does not have the feature: not taken, without a line in the log each time
          if (!why.includes(core.FEATURE_OFF)) this.log.warn(`[${ref.shop.slug}] ${j.kind} refused: ${why}`);
          continue;
        }
        left.push({ item, why });
        // (the last try: the next ones are worked anyway, never left without a try)
        if (who && !t.last) waits.add(who);
      }
    }
    return left;
  }

  private async item(ref: ShopRef, session: any, j: HookJob, x: any, t: { again: boolean; last: boolean }): Promise<void> {
    const call = (proc: string, input: unknown): Promise<any> => this.core.call(ref, proc, session, input);
    /** A helper before the real work: tried again with it, and left out when there is no other try (as before). */
    const first = (p: Promise<any>) =>
      p.catch((e) => {
        if (!t.last && !core.hookRefused(e)) throw e;
        return null;
      });
    switch (j.kind) {
      case 'incoming':
        return this.incoming(ref, session, x, first, t.again, j.pub);
      case 'comments':
        return this.comment(ref, session, x);
      // a comment deleted, hidden or shown again directly on Facebook (the owner, 12 Dec 2026, his choice 5): it leaves
      // Pilot Comments, or goes to « Masqués » (cm › commentChanged)
      case 'commentChanges':
        return void (await call('cm.changed', x));
      case 'statuses': {
        // a campaign's message (Marketing › Campagnes), else Delivery AI's
        const c = await first(call('campaigns.waStatus', x));
        if (!c?.ok) await call('notify.waStatus', x);
        return;
      }
      // Marketing › Formulaires: each lead is read from Meta and becomes an order (or waits on the page), one after the other
      case 'leads':
        return void (await call('leads.receive', x));
      // Edited messages and reactions: the conversation shows them. An edited message nobody answered yet is answered with
      // its new text (the waiting answer reads it); one already answered changes what Dellal reads next time. A message the
      // customer took back (unsend) loses its words, photo and voice note; a waiting answer to it does not go.
      case 'edits': {
        const { did, ...input } = x;
        return void (await call(did === 'edited' ? 'dellal.edited' : did === 'reacted' ? 'dellal.reacted' : 'dellal.unsent', input));
      }
      // Co-Pilot › Publicités: what Meta said about the boutique's ads (rejected, a problem, fine again)
      case 'adIssues':
        return void (await call('ads.issue', x));
      // Delivery AI agent: what became of an SMS, or a customer's SMS answer
      case 'sms':
        return void (await call('notify.smsEvent', x));
      // a courier says parcels changed: read again at the courier. An unpaid shop's parcels keep moving, as at the door
      case 'courier':
        return void (await this.core.call(intake(ref), 'delivery.hookWork', session, x));
      // the replies the shop wrote outside Pilotix (Meta Business Suite, the Messenger / Instagram app): each one shows in
      // its chat on every open screen and Dellal stops there, so nobody answers the customer twice (dellal › outsideReply)
      case 'echoes':
        return void (await call('dellal.outside', x));
    }
  }

  // ---------------------------------------------------------------- messages: stored, then answered by Dellal
  private async incoming(ref: ShopRef, session: any, raw: any, first: (p: Promise<any>) => Promise<any>, again: boolean, pub?: boolean) {
    const log = new Logger('Dellal');
    let msg = raw;
    // Marketing › Campagnes: « Stop » ends the offers (said back to the customer, nothing for Dellal); « Je commande »
    // goes to Dellal with the campaign's product; any answer counts for the campaign
    if (msg?.channel === 'whatsapp') {
      const c = await first(this.core.call(ref, 'campaigns.reply', session, { phone: String(msg.externalId), payload: msg.payload ?? null, text: msg.text ?? null, accountId: msg.accountId ?? null, messageId: msg.messageId ?? null }));
      if (c?.stop) return;
      if (c?.text) msg = { ...msg, text: c.text };
    }
    // Referral › Code promo: someone opened the chat again from an ad or an m.me ?ref= link, without a message
    // (where they come from is kept; the welcome code goes by itself when that ad is « Awareness 🎁 »)
    if (msg?.referral) {
      await this.core.call(ref, 'dellal.referral', session, { channel: msg.channel, externalId: msg.externalId, accountId: msg.accountId ?? null, source: msg.source ?? null });
      return;
    }
    // null: this message is already there. After a try that was cut, it may be there without its answer planned
    const r: any = (await this.core.call(ref, 'dellal.receive', session, msg)) ?? (again ? await core.unansweredMessage(ref.db, msg) : null);
    if (!r) return;
    // a Messenger or Instagram chat: Meta's user profile gives the customer's name and photo (in the background:
    // Dellal's answer does not wait for it; dellal.metaName says when to ask). Meta's « no » goes in the log, so we
    // know why a chat has none.
    if (msg?.channel === 'messenger' || msg?.channel === 'instagram')
      void this.core
        .call(ref, 'dellal.metaName', session, { id: r.conversationId })
        .then((n: any) => {
          if (n?.error) log.warn(`[${ref.shop.slug}] conversation ${r.conversationId}: Meta gave no name or photo: ${n.error}`);
        })
        .catch((e: any) => log.warn(`[${ref.shop.slug}] conversation ${r.conversationId}, name: ${e?.message ?? e}`));
    await this.planAnswer({ shop: ref.shop.id, conv: Number(r.conversationId), msg: Number(r.messageId), ...(pub ? { pub } : {}) });
  }

  private async planAnswer(a: AnswerJob) {
    this.latest.set(`${a.shop}:${a.conv}`, a.msg);
    const q = this.answers;
    // the same message planned twice (a try cut just after this line) is one job
    const ok = await this.saved(q ? () => q.add('answer', a, { ...KEPT, jobId: `a-${a.shop}-${a.conv}-${a.msg}`, attempts: ANSWER_TRIES, backoff: { type: 'exponential', delay: 15_000 }, delay: ANSWER_WAIT_MS }) : null);
    if (ok) return;
    const failed = (e: any) => {
      new Logger('Dellal').warn(`[shop ${a.shop}] conversation ${a.conv}: ${e?.message ?? e}`);
      if (!core.hookRefused(e)) void this.givenUp('answer', a.shop, String(e?.message ?? e), 1);
    };
    setTimeout(() => void this.answer(a, false).catch(failed), ANSWER_WAIT_MS);
  }

  private async answerJob(job: Job<AnswerJob>) {
    try {
      await this.answer(job.data, job.attemptsStarted > 1);
    } catch (e: any) {
      if (!core.hookRefused(e)) throw e;
      new Logger('Dellal').warn(`[shop ${job.data.shop}] conversation ${job.data.conv}: ${e.message}`);
    }
  }

  /** Lets Dellal answer a message, one answer at a time per conversation. `again`: an earlier try was cut or failed. */
  async answer(a: AnswerJob, again: boolean): Promise<void> {
    const conv = `${a.shop}:${a.conv}`;
    if ((this.latest.get(conv) ?? 0) > a.msg) return; // a newer message will be answered instead
    const next = (this.running.get(conv) ?? Promise.resolve())
      .catch(() => null)
      .then(async () => {
        const ref = await this.shopOf(a.shop, a.pub);
        if (!ref) return;
        if (again && (await core.answerActed(ref.db, a.conv, a.msg))) return new Logger('Dellal').warn(`[${ref.shop.slug}] conversation ${a.conv}: the answer cut in the middle had already acted, not run again`);
        await this.core.call(ref, 'dellal.answer', await this.core.systemSession(ref), { id: a.conv });
      });
    this.running.set(conv, next);
    try {
      await next;
    } finally {
      if (this.running.get(conv) === next) this.running.delete(conv);
      if (this.latest.get(conv) === a.msg) this.latest.delete(conv);
    }
  }

  // ---------------------------------------------------------------- comments: stored, then handled by the CM AI agent
  /** The CM AI agent handles a comment after the shop's delay (the sweep job catches the missed ones, a restart's too). */
  private async comment(ref: ShopRef, session: any, c: any) {
    const r: any = await this.core.call(ref, 'cm.receive', session, c);
    if (!r?.enabled) return;
    setTimeout(() => {
      const prev = this.cmQueues.get(ref.shop.id) ?? Promise.resolve();
      const next = prev.then(() => this.core.call(ref, 'cm.run', session, { id: r.commentId })).catch((e) => new Logger('CM').warn(`[${ref.shop.slug}] comment ${r.commentId}: ${e?.message ?? e}`));
      this.cmQueues.set(ref.shop.id, next);
      void next.finally(() => this.cmQueues.get(ref.shop.id) === next && this.cmQueues.delete(ref.shop.id));
    }, Math.max(0, Number(r.delaySec) || 0) * 1000);
  }
}

@Module({ providers: [HookQueue], exports: [HookQueue] })
export class HookModule {}
